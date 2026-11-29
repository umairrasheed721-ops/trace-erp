const cron = require('node-cron');
const { db, DB_DIR } = require('./db');
const { fetchShopifyOrders, refreshShopifyUpdates } = require('./engines/shopify');
const { syncPostEx, syncInstaworld } = require('./engines/tracking');
const { runWatchdog } = require('./engines/watchdog');
const tenantContext = require('./tenant-context');
const fs = require('fs');
const { sendReviewRequestEmail } = require('./services/reviewEmailService');
const { recordSyncEvent } = require('./services/syncHistoryService');

// Single source of truth for active syncable stores — excludes frozen stores & permanently frozen legacy domain
function getActiveSyncStores() {
  try {
    return db.prepare(`
      SELECT * FROM stores
      WHERE access_token IS NOT NULL AND access_token != '' AND access_token != 'PENDING'
        AND COALESCE(is_frozen, 0) = 0
        AND LOWER(COALESCE(shop_domain, '')) != '1i7tnb-bb.myshopify.com'
      ORDER BY id ASC
    `).all();
  } catch (_) {
    // Fallback if is_frozen column isn't added yet on first boot
    return db.prepare(`
      SELECT * FROM stores
      WHERE access_token IS NOT NULL AND access_token != '' AND access_token != 'PENDING'
        AND LOWER(COALESCE(shop_domain, '')) != '1i7tnb-bb.myshopify.com'
      ORDER BY id ASC
    `).all();
  }
}

function getAllTenants() {
  const tenants = ['default'];
  try {
    const files = fs.readdirSync(DB_DIR);
    for (const file of files) {
      if (file.startsWith('trace_erp_') && file.endsWith('.db')) {
        const tenantId = file.substring(10, file.length - 3);
        if (tenantId && !tenants.includes(tenantId)) {
          tenants.push(tenantId);
        }
      }
    }
  } catch (e) {
    console.error('⚠️ Failed to scan tenants in Scheduler:', e.message);
  }
  return tenants;
}

const activeLocks = new Set();

async function runMultiTenant(jobName, task) {
  const tenants = getAllTenants();
  const promises = tenants.map(async (tenantId) => {
    const lockKey = `${tenantId}:${jobName}`;
    if (activeLocks.has(lockKey)) {
      console.log(`[Scheduler] ⚠️ Lock active for ${lockKey}. Skipping execution.`);
      return;
    }
    activeLocks.add(lockKey);
    try {
      await tenantContext.run(tenantId, async () => {
        await task(tenantId);
      });
    } catch (err) {
      console.error(`[Scheduler] ❌ Error in job "${jobName}" for tenant "${tenantId}":`, err.message);
    } finally {
      activeLocks.delete(lockKey);
    }
  });
  await Promise.allSettled(promises);
}

async function syncStoreInventoryAndCosts(store) {
  console.log(`📦 [CRON] Background Inventory & Cost Sync starting for Store ${store.id}...`);
  try {
    const { syncFullCatalog } = require('./services/costSyncService');
    const res = await syncFullCatalog(store.id);
    if (res.success) {
      console.log(`✅ [CRON] Successfully synced ${res.count} catalog items for Store ${store.id}.`);
    } else {
      console.warn(`⚠️ [CRON] Catalog sync notice for Store ${store.id}:`, res.error || res.message);
    }
  } catch (e) {
    console.error(`❌ [CRON] Inventory sync failed for Store ${store.id}:`, e.message);
  }
}

async function runDynamicScheduler() {
  await runMultiTenant('dynamic_sync', async (tenantId) => {
    try {
      const schedules = db.prepare('SELECT * FROM sync_schedules WHERE is_active = 1').all();
      const now = new Date();
      
      for (const s of schedules) {
        const nextRun = s.next_run_at ? new Date(s.next_run_at) : null;
        
        if (!nextRun || nextRun <= now) {
          console.log(`🚚 [DYNAMIC] Tenant [${tenantId}] - Triggering ${s.courier} (${s.sync_type}) sync...`);
          
          // Calculate and save next run time FIRST to prevent overlap if check runs again
          const intervalMs = (s.interval_minutes || 60) * 60000;
          const newNextRun = new Date(now.getTime() + intervalMs);
          
          db.prepare('UPDATE sync_schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?')
            .run(now.toISOString(), newNextRun.toISOString(), s.id);

          const stores = getActiveSyncStores();
          for (const store of stores) {
            try {
              const res = s.courier === 'PostEx'
                ? await syncPostEx(store, s.sync_type)
                : await syncInstaworld(store, s.sync_type);
              recordSyncEvent({
                storeId: store.id,
                storeName: store.store_name || store.shop_domain,
                type: `${s.courier} Auto-Sync`,
                category: 'courier',
                total: Number(res?.total || 0),
                success: Number(res?.updated || 0),
                failed: Number(res?.failed || 0),
                summary: `${res?.updated || 0} updated (${s.sync_type})`,
                details: res?.logs || [],
                onlyIfNonEmpty: true
              });
            } catch (e) {
              console.error(`Error in dynamic sync for ${s.courier} (Tenant: ${tenantId}):`, e.message);
              recordSyncEvent({
                storeId: store.id,
                storeName: store.store_name || store.shop_domain,
                type: `${s.courier} Auto-Sync`,
                category: 'courier',
                total: 1,
                success: 0,
                failed: 1,
                summary: e.message,
                details: [{ id: s.courier, status: 'FAILED', message: e.message }]
              });
            }
          }
        }
      }
    } catch (err) {
      // Ignore table not found errors for uninitialized/incomplete databases
    }
  });
}

async function sendReviewEmails(daysWindow = 7, targetStoreId = null) {
  try {
    const { getEmailProviderStatus, resolveOrderReviewItems } = require('./services/reviewEmailService');

    // Ensure column exists (idempotent)
    try { db.exec("ALTER TABLE orders ADD COLUMN review_email_sent INTEGER DEFAULT 0"); } catch (_) {}

    const windowDays = parseInt(daysWindow) || 7;
    const isManualSingleStore = Boolean(targetStoreId);

    // Resolve store list: either single requested store (manual button) or all active non-frozen stores (daily cron)
    const stores = isManualSingleStore
      ? [{ id: Number(targetStoreId), store_name: `Store #${targetStoreId}` }]
      : getActiveSyncStores();

    let totalProcessed = 0;
    let totalSent = 0;
    let totalFailed = 0;
    let lastError = null;
    let lastProviderLabel = '';

    for (const store of stores) {
      const sid = Number(store.id);
      const providerStatus = getEmailProviderStatus(sid);

      // Strict Per-Store Isolation: NEVER send if store isn't configured with its own key/sender
      if (!providerStatus.configured) {
        if (isManualSingleStore) {
          return { success: false, processed: 0, sent: 0, failed: 0, error: providerStatus.error };
        }
        console.log(`⏭️ [Reviews] Skipping Store #${sid} (${providerStatus.storeName}) — email not configured.`);
        continue;
      }

      // Daily cron respects per-store ON/OFF toggle strictly
      if (!isManualSingleStore && !providerStatus.enabled) {
        console.log(`⏸️ [Reviews] Skipping Store #${sid} (${providerStatus.storeName}) — auto-send toggle is OFF.`);
        continue;
      }

      lastProviderLabel = providerStatus.label;

      const orders = db.prepare(`
        SELECT id, store_id, ref_number, customer_name, email, phone, product_titles, line_items,
               delivery_status, status_date
        FROM orders
        WHERE store_id = ?
          AND delivery_status IN ('Delivered', 'delivered')
          AND (review_email_sent IS NULL OR review_email_sent = 0)
          AND status_date IS NOT NULL
          AND datetime(status_date) <= datetime('now', '-24 hours')
          AND datetime(status_date) >= datetime('now', '-${windowDays} days')
      `).all(sid);

      console.log(`⭐ [Reviews/Store #${sid}] Found ${orders.length} eligible delivered orders (Last ${windowDays}d, ${providerStatus.label}: ${providerStatus.fromEmail})`);

      let storeSent = 0;
      let storeFailed = 0;
      for (const order of orders) {
        totalProcessed++;
        try {
          let customerEmail = (order.email || '').trim();
          let productHandle = 'general';
          let productTitle = order.product_titles || 'your recent purchase';

          if (!customerEmail && order.line_items) {
            try {
              const items = JSON.parse(order.line_items);
              if (Array.isArray(items) && items.length > 0 && items[0].email) {
                customerEmail = items[0].email.trim();
              }
            } catch (_) {}
          }

          if (!customerEmail) {
            db.prepare("UPDATE orders SET review_email_sent = -1 WHERE id = ?").run(order.id);
            continue;
          }

          const resolvedItems = await resolveOrderReviewItems(order);
          if (resolvedItems.length > 0) {
            productHandle = resolvedItems[0].handle;
            productTitle = resolvedItems.length > 1
              ? `${resolvedItems[0].title} (+${resolvedItems.length - 1} more)`
              : resolvedItems[0].title;
          }

          const result = await sendReviewRequestEmail({
            storeId: sid,
            orderId: order.id,
            orderRef: order.ref_number || `#${order.id}`,
            customerName: order.customer_name,
            customerEmail,
            productHandle,
            productTitle,
          });

          if (result && result.ok) {
            db.prepare("UPDATE orders SET review_email_sent = 1 WHERE id = ?").run(order.id);
            storeSent++;
            totalSent++;
          } else {
            storeFailed++;
            totalFailed++;
            lastError = (result && result.error) || 'Email send failed';
            if (storeSent === 0 && storeFailed >= 3) {
              console.error(`❌ [Reviews/Store #${sid}] Aborting store scan after 3 consecutive failures: ${lastError}`);
              break;
            }
          }

          await new Promise(resolve => setTimeout(resolve, 400));
        } catch (e) {
          storeFailed++;
          totalFailed++;
          lastError = e.message;
          console.error(`[Review Email/Store #${sid}] Failed for order #${order.id}:`, e.message);
        }
      }
    }

    if (totalSent > 0 || totalFailed > 0) {
      recordSyncEvent({
        storeId: isManualSingleStore ? Number(targetStoreId) : null,
        type: 'Review Request Emails',
        category: 'email',
        total: totalProcessed,
        success: totalSent,
        failed: totalFailed,
        summary: `${totalSent} sent${totalFailed > 0 ? `, ${totalFailed} failed` : ''}`,
        details: lastError ? [{ id: 'Email', status: 'FAILED', message: lastError }] : []
      });
    }

    return { success: true, processed: totalProcessed, sent: totalSent, failed: totalFailed, lastError, provider: lastProviderLabel };
  } catch (e) {
    console.error('[Review Email Scan] Error:', e.message);
    return { success: false, error: e.message };
  }
}

module.exports = function schedulerInit() {
  console.log('⏰ Scheduler initialized (Dynamic Multi-Tenant Mode)');

  // 1. Every 1 minute: Check for due dynamic syncs
  cron.schedule('* * * * *', runDynamicScheduler);

  // 1b. Every 5 minutes: Automated background Shopify order ingestion (webhooks handle real-time; 5m fallback saves Railway CPU)
  cron.schedule('*/5 * * * *', async () => {
    await runMultiTenant('shopify_poll_5m', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try {
            const r = await fetchShopifyOrders(store);
            if ((r?.added || 0) > 0 || (r?.failed || 0) > 0) {
              recordSyncEvent({
                storeId: store.id,
                storeName: store.store_name || store.shop_domain,
                type: 'Shopify New Orders',
                category: 'shopify',
                total: Number(r?.total || r?.added || 0),
                success: Number(r?.added || 0),
                failed: Number(r?.failed || 0),
                summary: `${r?.added || 0} new order(s) ingested`,
                details: r?.logs || []
              });
            }
          } catch (e) {
            console.error(`[Shopify Poll Error] for store ${store.shop_domain} (Tenant: ${tenantId}):`, e.message);
          }
        }
      } catch (err) {}
    });
  });

  // 3. Every 10 minutes: Refresh recent Shopify updates (webhooks handle real-time; 10m fallback saves Railway CPU)
  cron.schedule('*/10 * * * *', async () => {
    await runMultiTenant('shopify_refresh_10m', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try { await refreshShopifyUpdates(store); } catch (e) { console.error(`[CRON] Refresh error for store ${store.shop_domain} (Tenant: ${tenantId}):`, e.message); }
        }
      } catch (err) {}
    });
  });

  // 3b. Every night at 2am: Deep reconcile — scan last 7 days to catch any missed webhook updates
  cron.schedule('0 2 * * *', async () => {
    console.log('🌙 [CRON] Nightly deep reconcile starting (7-day lookback)...');
    await runMultiTenant('shopify_deep_reconcile_nightly', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try {
            const r = await refreshShopifyUpdates(store, null, { deepReconcile: true });
            recordSyncEvent({
              storeId: store.id,
              storeName: store.store_name || store.shop_domain,
              type: 'Nightly Shopify Reconcile',
              category: 'shopify',
              total: Number(r?.updated || 0),
              success: Number(r?.updated || 0),
              failed: 0,
              summary: `7-day lookback: ${r?.updated || 0} orders checked`
            });
          } catch (e) {
            console.error(`[CRON] Deep reconcile error for store ${store.shop_domain}:`, e.message);
            recordSyncEvent({
              storeId: store.id,
              storeName: store.store_name || store.shop_domain,
              type: 'Nightly Shopify Reconcile',
              category: 'shopify',
              total: 1,
              success: 0,
              failed: 1,
              summary: e.message,
              details: [{ id: store.shop_domain, status: 'FAILED', message: e.message }]
            });
          }
        }
      } catch (err) {}
    });
  });

  // 4. Every 15 minutes: Watchdog & Courier audit (relaxed from 5m to save Railway CPU)
  cron.schedule('*/15 * * * *', async () => {
    await runMultiTenant('watchdog_audit_15m', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try { await runWatchdog(store); } catch (e) { console.error(`[CRON] Watchdog error for store ${store.shop_domain} (Tenant: ${tenantId}):`, e.message); }
        }
      } catch (err) {}
    });
  });

  // 5. Every 6 hours: Automated background inventory & cost sync (Hybrid Layer 2)
  cron.schedule('0 */6 * * *', async () => {
    console.log('📦 [CRON] Automated 6-hour inventory & cost sync starting...');
    await runMultiTenant('inventory_sync_6h', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try { await syncStoreInventoryAndCosts(store); } catch (e) { console.error(`[CRON] Catalog sync error for store ${store.shop_domain} (Tenant: ${tenantId}):`, e.message); }
        }
      } catch (err) {}
    });
  });

  // 5b. Every 4 hours: Run tracking reconciler script
  cron.schedule('0 */4 * * *', async () => {
    console.log('🔄 [CRON] Starting 4-hour tracking reconciliation...');
    await runMultiTenant('tracking_reconciler_4h', async (tenantId) => {
      try {
        const { runReconciliation } = require('./scripts/trackingReconciler');
        await runReconciliation();
      } catch (e) {
        console.error(`Reconciliation cron error (Tenant: ${tenantId}):`, e.message);
      }
    });
  });

  // 6. Every day at 1:00 AM: Pull full Shopify product catalog and sync to local cache (active non-frozen stores only)
  cron.schedule('0 1 * * *', async () => {
    console.log('🔄 [CRON] Starting daily full Shopify catalog pull & sync...');
    const { syncFullProductCatalog } = require('./engines/shopify');
    await runMultiTenant('full_catalog_sync_daily', async (tenantId) => {
      try {
        const stores = getActiveSyncStores();
        for (const store of stores) {
          try { await syncFullProductCatalog(store); } catch (e) { console.error(`Full catalog sync cron error for store ${store.shop_domain} (Tenant: ${tenantId}):`, e.message); }
        }
      } catch (err) {}
    });
  });

  // 7. Every day at 3:00 AM: Clean up sync_journal and report files older than 3 days
  cron.schedule('0 3 * * *', async () => {
    console.log('🗑️ [CRON] Sync journal auto-cleanup starting...');
    await runMultiTenant('journal_cleanup_daily', async (tenantId) => {
      try {
        const { runJournalCleanup } = require('./engines/shopify_sync');
        await runJournalCleanup();
      } catch (e) {
        console.error(`Sync journal cleanup cron error (Tenant: ${tenantId}):`, e.message);
      }
    });
  });

  // 8. Every day at 3:30 AM: Clean up reconciliation sessions older than 3 days & cap system_logs at 5,000 rows
  cron.schedule('30 3 * * *', async () => {
    console.log('🗑️ [CRON] Daily reconciliation & system_logs auto-cleanup starting...');
    await runMultiTenant('daily_log_retention', async () => {
      try {
        db.prepare("DELETE FROM recon_logs WHERE session_id IN (SELECT id FROM recon_sessions WHERE created_at < datetime('now', '+5 hours', '-3 days'))").run();
        db.prepare("DELETE FROM recon_sessions WHERE created_at < datetime('now', '+5 hours', '-3 days')").run();
        db.prepare("DELETE FROM system_logs WHERE id NOT IN (SELECT id FROM system_logs ORDER BY id DESC LIMIT 5000)").run();
      } catch (e) {
        console.error('Daily cleanup cron error:', e.message);
      }
    });
  });

  // 9. Every day at 4:00 AM: Safe Emergency Volume Cleaner
  cron.schedule('0 4 * * *', async () => {
    console.log('🧹 [CRON] Daily volume cleanup cycle starting...');
    try {
      const { cleanVolume } = require('./utils/volumeCleaner');
      cleanVolume();
    } catch (e) {
      console.error('Volume cleanup cron error:', e.message);
    }
  });

  // Fire initial tracking & courier cities refresh once on boot (after 5s delay)
  setTimeout(async () => {
    await runMultiTenant('boot_initial_checks', async () => {
      try { console.log('🚚 [BOOT] Running initial tracking sync on startup...'); await runDynamicScheduler(); } catch (e) { console.error('Boot tracking sync error:', e.message); }
      try {
        const { syncAllCouriersNow } = require('./engines/logistics');
        const cityRes = await syncAllCouriersNow({ onlyIfStale: true });
        if (!cityRes.postex?.skipped || !cityRes.instaworld?.skipped) {
          console.log(`🌍 [BOOT] Active courier cities refreshed (PostEx: ${cityRes.postex?.count || 0} [${cityRes.postex?.source}], Instaworld: ${cityRes.instaworld?.count || 0} [${cityRes.instaworld?.source}])`);
        }
      } catch (e) { console.warn('Boot courier cities sync notice:', e.message); }
    });
  }, 5000);

  // 16. Every day at 10:00 AM PKT (5:00 AM UTC): Send review request emails
  cron.schedule('0 5 * * *', async () => {
    console.log('⭐ [CRON] Review request email scan starting...');
    await runMultiTenant('review_emails_daily', async (tenantId) => {
      try {
        await sendReviewEmails();
      } catch (e) {
        console.error(`[Review Email Cron Error] (Tenant: ${tenantId}):`, e.message);
      }
    });
  }, { timezone: 'UTC' });

  // 17. Every 15 minutes: Primary-Inbox Remarketing Auto-Drip Queue (max 12 staggered emails/run, 0-cost no-op when idle)
  cron.schedule('*/15 * * * *', async () => {
    await runMultiTenant('remarketing_drip_15m', async (tenantId) => {
      try {
        const { processRemarketingDripQueue } = require('./services/remarketingEmailService');
        const res = await processRemarketingDripQueue(null, 12);
        if (res.sent > 0 || res.failed > 0) {
          console.log(`📨 [CRON] Remarketing Auto-Drip (Tenant: ${tenantId}): sent=${res.sent}, failed=${res.failed}`);
          recordSyncEvent({
            type: 'Remarketing Auto-Drip',
            category: 'email',
            total: (res.sent || 0) + (res.failed || 0),
            success: res.sent || 0,
            failed: res.failed || 0,
            summary: `${res.sent || 0} email(s) sent`
          });
        }
      } catch (e) {
        console.error(`[Remarketing Drip Cron Error] (Tenant: ${tenantId}):`, e.message);
      }
    });
  });

  // 18. Every day at 11:00 AM PKT (6:00 AM UTC): Day +10 Post-Delivery Repeat Buyer Check-In Autopilot
  cron.schedule('0 6 * * *', async () => {
    console.log('🔁 [CRON] Day +10 Post-Delivery Repeat Buyer Autopilot starting...');
    await runMultiTenant('post_delivery_repeat_daily', async (tenantId) => {
      try {
        const { runPostDeliveryAutopilot } = require('./services/remarketingEmailService');
        const res = await runPostDeliveryAutopilot();
        if (res.sent > 0) {
          console.log(`🔁 [CRON] Post-Delivery Check-In (Tenant: ${tenantId}): sent=${res.sent}`);
        }
      } catch (e) {
        console.error(`[Post-Delivery Autopilot Error] (Tenant: ${tenantId}):`, e.message);
      }
    });
  }, { timezone: 'UTC' });

  // 19. Every day at 6:00 AM PKT (1:00 AM UTC): Auto-sync active courier operational cities (PostEx v2 + Instaworld pool)
  cron.schedule('0 1 * * *', async () => {
    console.log('🌍 [CRON] Daily Active Courier Cities Sync starting...');
    await runMultiTenant('courier_cities_daily', async (tenantId) => {
      try {
        const { syncAllCouriersNow } = require('./engines/logistics');
        const res = await syncAllCouriersNow({ onlyIfStale: false });
        recordSyncEvent({
          type: 'Courier Active Cities Sync',
          category: 'courier',
          total: 2,
          success: (res.postex?.count >= 200 ? 1 : 0) + (res.instaworld?.count >= 200 ? 1 : 0),
          failed: (res.postex?.count < 200 ? 1 : 0) + (res.instaworld?.count < 200 ? 1 : 0),
          summary: `PostEx: ${res.postex?.count || 0} active · Instaworld: ${res.instaworld?.count || 0} active`,
        });
      } catch (e) {
        console.error(`[Courier Cities Cron Error] (Tenant: ${tenantId}):`, e.message);
      }
    });
  }, { timezone: 'UTC' });

  // 20. Every day at 4:00 AM PKT (11:00 PM UTC): Automated online SQLite DB backup snapshot (keeps latest 3)
  cron.schedule('0 23 * * *', async () => {
    console.log('🛡️ [CRON] Daily SQLite Database Backup starting...');
    await runMultiTenant('daily_db_backup', async (tenantId) => {
      try {
        const { createSafeBackup } = require('./services/dbBackupService');
        const snap = createSafeBackup(tenantId, 'daily_cron');
        recordSyncEvent({
          type: 'Daily DB Backup',
          category: 'system',
          total: 1,
          success: 1,
          failed: 0,
          summary: `Snapshot ${snap.filename} (${snap.sizeMB} MB)`,
        });
      } catch (e) {
        console.error(`[Daily DB Backup Error] (Tenant: ${tenantId}):`, e.message);
      }
    });
  }, { timezone: 'UTC' });
};

module.exports.sendReviewEmails = sendReviewEmails;
