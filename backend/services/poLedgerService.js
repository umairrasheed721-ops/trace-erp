/**
 * services/poLedgerService.js
 *
 * Lean, Strictly Per-Store Isolated Engine for:
 * 1. Suppliers & Running Khata Statements (Opening Balance, PO Bills, Payments/Advances, Returns)
 * 2. Purchase Orders (PO-INITIAL-BASELINE, New PO, Partial Receiving, Moving Weighted Avg Cost,
 *    Opt-In Shopify Delta Push, Continue Selling Toggle, Opt-In Shared SKU Pool Mirror)
 * 3. Warehouse Stock Buckets (On Hand, Committed, Available, In-Transit) & Inventory Audit Log
 * 4. Per-Store Financial Accounts & Unified Non-Deletable Ledger (Void/Reverse Audit Trail)
 * 5. Auto-Post Hooks for Manual Expenses & CPR Courier Payouts + "Where Is My Money?" Executive Summary
 */

const db = require('../db');
const {
  adjustShopifyVariantInventoryDelta,
  setShopifyVariantOnHandQuantity,
  updateShopifyInventoryPolicy,
} = require('../engines/shopify_finance');

const PAYMENT_VARIANCE_TOLERANCE = 0.9; // Rule 22 standard tolerance (PKR)
const FROZEN_STORE_DOMAINS = ['1i7tnb-bb.myshopify.com']; // Rule 6 & 30: permanently frozen store

function isFrozenStore(store) {
  const dom = String(store?.shop_domain || store?.domain || '').trim().toLowerCase();
  return Boolean(dom && FROZEN_STORE_DOMAINS.includes(dom));
}

function isPoPaymentEntry(entryType, direction = 'out') {
  return direction === 'out' && (entryType === 'po_payment' || entryType === 'supplier_advance');
}

function todayPktDate() {
  const now = new Date(Date.now() + 5 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

let _tablesReady = false;
function ensurePoLedgerTables() {
  if (_tablesReady) return;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS suppliers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        contact_person TEXT DEFAULT '',
        city TEXT DEFAULT '',
        opening_balance REAL DEFAULT 0,
        notes TEXT DEFAULT '',
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now', '+5 hours'))
      );
      CREATE TABLE IF NOT EXISTS purchase_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id INTEGER NOT NULL,
        po_number TEXT NOT NULL,
        supplier_id INTEGER,
        status TEXT DEFAULT 'ordered',
        is_baseline INTEGER DEFAULT 0,
        order_date TEXT NOT NULL,
        received_date TEXT,
        subtotal_cost REAL DEFAULT 0,
        landing_cost REAL DEFAULT 0,
        total_cost REAL DEFAULT 0,
        billed_cost REAL DEFAULT 0,
        paid_amount REAL DEFAULT 0,
        notes TEXT DEFAULT '',
        created_by TEXT DEFAULT 'Admin',
        created_at TEXT DEFAULT (datetime('now', '+5 hours')),
        updated_at TEXT DEFAULT (datetime('now', '+5 hours')),
        UNIQUE(store_id, po_number)
      );
      CREATE TABLE IF NOT EXISTS purchase_order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        store_id INTEGER NOT NULL,
        product_cost_id INTEGER,
        shopify_variant_id TEXT DEFAULT '',
        sku TEXT DEFAULT '',
        parent_title TEXT NOT NULL,
        variant_title TEXT DEFAULT '',
        ordered_qty INTEGER NOT NULL DEFAULT 0,
        received_qty INTEGER NOT NULL DEFAULT 0,
        unit_cost REAL NOT NULL DEFAULT 0,
        landed_unit_cost REAL NOT NULL DEFAULT 0,
        line_total REAL NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now', '+5 hours'))
      );
      CREATE TABLE IF NOT EXISTS inventory_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id INTEGER NOT NULL,
        product_cost_id INTEGER,
        sku TEXT DEFAULT '',
        parent_title TEXT NOT NULL,
        variant_title TEXT DEFAULT '',
        movement_type TEXT NOT NULL,
        qty_delta INTEGER NOT NULL DEFAULT 0,
        unit_cost REAL DEFAULT 0,
        ref_type TEXT DEFAULT '',
        ref_id TEXT DEFAULT '',
        ref_label TEXT DEFAULT '',
        shopify_pushed INTEGER DEFAULT 0,
        shopify_error TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_by TEXT DEFAULT 'Admin',
        created_at TEXT DEFAULT (datetime('now', '+5 hours'))
      );
      CREATE TABLE IF NOT EXISTS financial_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        account_type TEXT DEFAULT 'bank',
        opening_balance REAL DEFAULT 0,
        is_default INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        notes TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now', '+5 hours'))
      );
      CREATE TABLE IF NOT EXISTS ledger_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id INTEGER NOT NULL,
        entry_date TEXT NOT NULL,
        entry_type TEXT NOT NULL,
        direction TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        account_id INTEGER,
        supplier_id INTEGER,
        po_id INTEGER,
        ref_type TEXT DEFAULT '',
        ref_id TEXT DEFAULT '',
        ref_label TEXT DEFAULT '',
        description TEXT DEFAULT '',
        is_void INTEGER DEFAULT 0,
        void_reason TEXT DEFAULT '',
        created_by TEXT DEFAULT 'Admin',
        created_at TEXT DEFAULT (datetime('now', '+5 hours'))
      );
    `);
    try { db.exec("ALTER TABLE product_master_costs ADD COLUMN shared_pool_key TEXT DEFAULT ''"); } catch (_) {}
    try { db.exec("ALTER TABLE manual_expenses ADD COLUMN account_id INTEGER"); } catch (_) {}
    try { db.exec('ALTER TABLE purchase_order_items ADD COLUMN remaining_qty INTEGER NOT NULL DEFAULT 0'); } catch (_) {}
    try { db.exec('ALTER TABLE product_master_costs ADD COLUMN committed_qty INTEGER NOT NULL DEFAULT 0'); } catch (_) {}
    try { db.exec('ALTER TABLE product_master_costs ADD COLUMN on_hand_qty INTEGER DEFAULT NULL'); } catch (_) {}
    try { db.exec('ALTER TABLE product_master_costs ADD COLUMN incoming_qty INTEGER NOT NULL DEFAULT 0'); } catch (_) {}
    try { db.exec('ALTER TABLE purchase_orders ADD COLUMN include_landing_in_supplier_bill INTEGER NOT NULL DEFAULT 0'); } catch (_) {}
    // Idempotent repair: restore packaging_cost into landed_cost if a prior FIFO sync stripped it
    try {
      db.exec(`
        UPDATE product_master_costs
        SET landed_cost = ROUND(unit_cost + packaging_cost, 2)
        WHERE COALESCE(unit_cost, 0) > 0
          AND COALESCE(packaging_cost, 0) > 0
          AND ABS(COALESCE(landed_cost, 0) - unit_cost) < 0.01
      `);
    } catch (_) {}
    _tablesReady = true;
  } catch (e) {
    console.error('[poLedgerService] ensurePoLedgerTables error:', e.message);
  }
}

/**
 * Lazily invokes healCostsForStore(storeId) after PO cost updates so Pending/unlocked orders
 * immediately pick up newly received PO costs (unblocking Zero-Cost Guard without manual intervention).
 */
function triggerStoreCostHeal(storeId) {
  try {
    const { healCostsForStore } = require('./costHealService');
    return healCostsForStore(Number(storeId) || 1);
  } catch (e) {
    console.warn('[poLedgerService] triggerStoreCostHeal notice:', e.message);
  }
  return 0;
}

/**
 * LEAN FIFO HELPERS:
 * Active FIFO Cost = landed_unit_cost of the OLDEST open PO batch (received_date/order_date ASC, po.id ASC, i.id ASC).
 * When that batch hits 0 remaining, active cost automatically flips to the next open PO batch.
 * NOTE: product_master_costs.landed_cost ALWAYS preserves packaging_cost: landed_cost = unit_cost + packaging_cost.
 */
function getActiveFifoUnitCost(storeId, productCostId) {
  const sid = Number(storeId) || 1;
  const pid = Number(productCostId);
  if (!pid) return 0;

  const oldestOpen = db.prepare(`
    SELECT i.landed_unit_cost, i.unit_cost
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND i.product_cost_id = ? AND COALESCE(i.remaining_qty, 0) > 0
      AND po.status != 'cancelled'
    ORDER BY COALESCE(po.received_date, po.order_date) ASC, po.id ASC, i.id ASC
    LIMIT 1
  `).get(sid, pid);
  if (oldestOpen) return parseFloat(oldestOpen.landed_unit_cost) || parseFloat(oldestOpen.unit_cost) || 0;

  const latestRec = db.prepare(`
    SELECT i.landed_unit_cost, i.unit_cost
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND i.product_cost_id = ? AND COALESCE(i.received_qty, 0) > 0
      AND po.status != 'cancelled'
    ORDER BY COALESCE(po.received_date, po.order_date) DESC, po.id DESC, i.id DESC
    LIMIT 1
  `).get(sid, pid);
  if (latestRec) return parseFloat(latestRec.landed_unit_cost) || parseFloat(latestRec.unit_cost) || 0;

  const pmc = db.prepare('SELECT unit_cost, landed_cost, packaging_cost FROM product_master_costs WHERE id = ? AND store_id = ?').get(pid, sid);
  if (!pmc) return 0;
  const u = parseFloat(pmc.unit_cost) || 0;
  if (u > 0) return u;
  return Math.max(0, (parseFloat(pmc.landed_cost) || 0) - (parseFloat(pmc.packaging_cost) || 0));
}

function syncSkuFifoCost(storeId, productCostId, changedBy = 'po_fifo') {
  const sid = Number(storeId) || 1;
  const pid = Number(productCostId);
  if (!pid) return 0;

  const pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(pid, sid);
  if (!pmc) return 0;

  const nextUnitCost = getActiveFifoUnitCost(sid, pid);
  const pkgCost = parseFloat(pmc.packaging_cost) || 0;
  const nextLandedCost = nextUnitCost > 0 ? Math.round((nextUnitCost + pkgCost) * 100) / 100 : 0;
  const oldUnitCost = parseFloat(pmc.unit_cost) || 0;
  const oldLandedCost = parseFloat(pmc.landed_cost) || 0;

  if (nextUnitCost > 0 && (Math.abs(nextUnitCost - oldUnitCost) >= 0.01 || Math.abs(nextLandedCost - oldLandedCost) >= 0.01)) {
    db.prepare("UPDATE product_master_costs SET unit_cost = ?, landed_cost = ?, updated_at = datetime('now') WHERE id = ?")
      .run(nextUnitCost, nextLandedCost, pid);
    if (Math.abs(nextUnitCost - oldUnitCost) >= 0.01) {
      try {
        db.prepare(`
          INSERT INTO cost_change_log (store_id, parent_title, variant_title, shopify_variant_id, old_cost, new_cost, old_shopify_cost, new_shopify_cost, changed_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(sid, pmc.parent_title, pmc.variant_title || '', pmc.shopify_variant_id || null, oldUnitCost, nextUnitCost, pmc.shopify_cost || 0, pmc.shopify_cost || 0, changedBy);
      } catch (_) {}
    }
  }
  return nextLandedCost || oldLandedCost || oldUnitCost;
}

/**
 * Consumes qty from oldest open FIFO PO batches (received_date/order_date ASC, po.id ASC, i.id ASC),
 * updates remaining_qty, rolls SKU's active FIFO cost forward if a batch closes, and returns exact split cost.
 */
function consumeFifoBatches(storeId, productCostId, qtyToConsume) {
  const sid = Number(storeId) || 1;
  const pid = Number(productCostId);
  let remainingToTake = Math.abs(parseInt(qtyToConsume, 10) || 0);
  if (!pid || remainingToTake <= 0) return { totalCost: 0, avgUnitCost: 0, allocations: [] };

  const openBatches = db.prepare(`
    SELECT i.id, i.remaining_qty, i.landed_unit_cost, i.unit_cost
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND i.product_cost_id = ? AND COALESCE(i.remaining_qty, 0) > 0
      AND po.status != 'cancelled'
    ORDER BY COALESCE(po.received_date, po.order_date) ASC, po.id ASC, i.id ASC
  `).all(sid, pid);

  let totalCost = 0;
  let consumedQty = 0;
  const allocations = [];
  const decStmt = db.prepare('UPDATE purchase_order_items SET remaining_qty = MAX(0, COALESCE(remaining_qty, 0) - ?) WHERE id = ?');

  for (const b of openBatches) {
    if (remainingToTake <= 0) break;
    const take = Math.min(remainingToTake, Number(b.remaining_qty) || 0);
    if (take <= 0) continue;
    const rate = parseFloat(b.landed_unit_cost) || parseFloat(b.unit_cost) || 0;
    decStmt.run(take, b.id);
    totalCost += take * rate;
    consumedQty += take;
    remainingToTake -= take;
    allocations.push({ poItemId: b.id, qty: take, unitCost: rate });
  }

  // Any leftover qty not covered by PO batches falls back strictly to verified active FIFO/SKU cost
  if (remainingToTake > 0) {
    const fallbackRate = getActiveFifoUnitCost(sid, pid);
    totalCost += remainingToTake * fallbackRate;
    consumedQty += remainingToTake;
    allocations.push({ poItemId: null, qty: remainingToTake, unitCost: fallbackRate });
  }

  // Flip SKU's active FIFO cost if oldest batch just hit 0
  syncSkuFifoCost(sid, pid, 'fifo_rollover');

  totalCost = Math.round(totalCost * 100) / 100;
  const avgUnitCost = consumedQty > 0 ? Math.round((totalCost / consumedQty) * 100) / 100 : 0;
  return { totalCost, avgUnitCost, allocations };
}

/**
 * Restores returned/cancelled qty cleanly into received PO batches (newest-first, capped at received_qty
 * so remaining_qty never overflows received_qty; any overflow beyond all batch capacities goes to newest batch).
 */
function restoreFifoBatch(storeId, productCostId, qtyToRestore) {
  const sid = Number(storeId) || 1;
  const pid = Number(productCostId);
  let leftToRestore = Math.abs(parseInt(qtyToRestore, 10) || 0);
  if (!pid || leftToRestore <= 0) return;

  const batches = db.prepare(`
    SELECT i.id, COALESCE(i.received_qty, 0) AS received_qty, COALESCE(i.remaining_qty, 0) AS remaining_qty
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND i.product_cost_id = ? AND COALESCE(i.received_qty, 0) > 0
      AND po.status != 'cancelled'
    ORDER BY COALESCE(po.received_date, po.order_date) DESC, po.id DESC, i.id DESC
    LIMIT 25
  `).all(sid, pid);

  if (batches.length === 0) return;

  const addStmt = db.prepare('UPDATE purchase_order_items SET remaining_qty = COALESCE(remaining_qty, 0) + ? WHERE id = ?');
  for (const b of batches) {
    if (leftToRestore <= 0) break;
    const headroom = Math.max(0, (Number(b.received_qty) || 0) - (Number(b.remaining_qty) || 0));
    if (headroom <= 0) continue;
    const addHere = Math.min(leftToRestore, headroom);
    addStmt.run(addHere, b.id);
    leftToRestore -= addHere;
  }
  // Last resort: if all batches were already full (e.g., manual recount/surplus), park remainder on newest batch
  if (leftToRestore > 0) {
    addStmt.run(leftToRestore, batches[0].id);
  }
  syncSkuFifoCost(sid, pid, 'fifo_restore');
}

/**
 * Ensures a store has default starter Bank + Cash accounts (Plug & Play, strictly per-store).
 */
function ensureDefaultAccounts(storeId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const countRow = db.prepare('SELECT COUNT(*) AS c FROM financial_accounts WHERE store_id = ?').get(sid);
  if ((countRow?.c || 0) === 0) {
    db.prepare(`
      INSERT INTO financial_accounts (store_id, name, account_type, opening_balance, is_default, notes)
      VALUES (?, 'Main Bank Account', 'bank', 0, 1, 'Default account for CPR payouts & supplier payments')
    `).run(sid);
    db.prepare(`
      INSERT INTO financial_accounts (store_id, name, account_type, opening_balance, is_default, notes)
      VALUES (?, 'Cash Drawer', 'cash', 0, 0, 'Daily petty cash & cash expenses')
    `).run(sid);
  }
}

function getDefaultAccountId(storeId, preferredType = 'bank') {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;
  if (preferredType === 'cash') {
    const cashAcc = db.prepare("SELECT id FROM financial_accounts WHERE store_id = ? AND is_active = 1 AND account_type = 'cash' ORDER BY id ASC LIMIT 1").get(sid);
    if (cashAcc) return cashAcc.id;
  }
  const defAcc = db.prepare('SELECT id FROM financial_accounts WHERE store_id = ? AND is_active = 1 ORDER BY is_default DESC, id ASC LIMIT 1').get(sid);
  return defAcc ? defAcc.id : null;
}

/**
 * Helper: push delta to a store's Shopify variant + any other linked stores sharing the same shared_pool_key.
 */
async function pushDeltaToShopifyAndLinkedPools(storeId, productCostRow, deltaQty) {
  const sid = Number(storeId) || 1;
  const delta = parseInt(deltaQty, 10);
  if (!productCostRow || !delta) return { ok: false, error: 'Nothing to push', syncedStores: 0 };

  const targets = [];
  if (productCostRow.shopify_variant_id) {
    targets.push({ storeId: sid, variantId: productCostRow.shopify_variant_id, productCostId: productCostRow.id, isPrimary: true });
  }

  // Optional Shared SKU Pool Mirror across other connected stores
  const poolKey = (productCostRow.shared_pool_key || '').trim();
  if (poolKey) {
    const linked = db.prepare(`
      SELECT id, store_id, shopify_variant_id
      FROM product_master_costs
      WHERE shared_pool_key = ? AND store_id != ? AND shopify_variant_id IS NOT NULL AND shopify_variant_id != ''
    `).all(poolKey, sid);
    for (const l of linked) {
      targets.push({ storeId: Number(l.store_id), variantId: l.shopify_variant_id, productCostId: l.id, isPrimary: false });
    }
  }

  if (targets.length === 0) {
    return { ok: false, error: 'No Shopify variant ID linked to this SKU', syncedStores: 0 };
  }

  let syncedStores = 0;
  const errors = [];
  for (const t of targets) {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(t.storeId);
    if (!store) continue;
    if (isFrozenStore(store)) {
      if (t.isPrimary) errors.push(`Store ${store.shop_domain} is permanently FROZEN — Shopify push blocked`);
      continue;
    }
    const res = await adjustShopifyVariantInventoryDelta(store, t.variantId, delta);
    if (res.ok) {
      syncedStores++;
      if (!t.isPrimary) {
        // Keep linked shared-pool store's BOTH available & on_hand_qty mirrored so on_hand = avail + committed holds
        db.prepare(`
          UPDATE product_master_costs
          SET inventory_qty = COALESCE(inventory_qty, 0) + ?,
              on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?,
              updated_at = datetime('now')
          WHERE id = ?
        `).run(delta, delta, t.productCostId);
      }
    } else {
      errors.push(`Store #${t.storeId}: ${res.error}`);
    }
  }

  return {
    ok: syncedStores > 0 && errors.length === 0,
    partialOk: syncedStores > 0,
    syncedStores,
    error: errors.join(' | '),
  };
}

/**
 * Helper: set exact Shopify ON_HAND quantity (Physical Recount mode) for primary store + any linked shared-pool stores.
 */
async function pushExactOnHandToShopifyAndLinkedPools(storeId, productCostRow, exactQty, locationCache = null) {
  const sid = Number(storeId) || 1;
  const targetQty = Math.max(0, parseInt(exactQty, 10) || 0);
  if (!productCostRow) return { ok: false, error: 'SKU row missing', syncedStores: 0 };

  const targets = [];
  if (productCostRow.shopify_variant_id) {
    targets.push({
      storeId: sid,
      variantId: productCostRow.shopify_variant_id,
      productCostId: productCostRow.id,
      committedQty: Math.max(0, Number(productCostRow.committed_qty) || 0),
      isPrimary: true,
    });
  }

  const poolKey = (productCostRow.shared_pool_key || '').trim();
  if (poolKey) {
    const linked = db.prepare(`
      SELECT id, store_id, shopify_variant_id, COALESCE(committed_qty, 0) AS committed_qty
      FROM product_master_costs
      WHERE shared_pool_key = ? AND store_id != ? AND shopify_variant_id IS NOT NULL AND shopify_variant_id != ''
    `).all(poolKey, sid);
    for (const l of linked) {
      targets.push({
        storeId: Number(l.store_id),
        variantId: l.shopify_variant_id,
        productCostId: l.id,
        committedQty: Math.max(0, Number(l.committed_qty) || 0),
        isPrimary: false,
      });
    }
  }

  if (targets.length === 0) {
    return { ok: false, error: 'No Shopify variant ID linked to this SKU', syncedStores: 0 };
  }

  let syncedStores = 0;
  let primaryAvailable = null;
  const errors = [];
  for (const t of targets) {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(t.storeId);
    if (!store) continue;
    if (isFrozenStore(store)) {
      if (t.isPrimary) errors.push(`Store ${store.shop_domain} is permanently FROZEN — Shopify push blocked`);
      continue;
    }
    const cachedLoc = locationCache ? locationCache.get(t.storeId) : null;
    const res = await setShopifyVariantOnHandQuantity(store, t.variantId, targetQty, cachedLoc, t.committedQty);
    if (res.ok) {
      if (locationCache && res.locationId) locationCache.set(t.storeId, res.locationId);
      syncedStores++;
      if (t.isPrimary) {
        const finalOnHand = res.onHand !== null && res.onHand !== undefined ? Number(res.onHand) : targetQty;
        if (res.available !== null && res.available !== undefined) {
          primaryAvailable = Number(res.available);
          const derivedCommitted = res.committed !== null && res.committed !== undefined
            ? Number(res.committed)
            : Math.max(0, finalOnHand - primaryAvailable);
          db.prepare("UPDATE product_master_costs SET inventory_qty = ?, on_hand_qty = ?, committed_qty = ?, updated_at = datetime('now') WHERE id = ?")
            .run(primaryAvailable, finalOnHand, derivedCommitted, t.productCostId);
        } else {
          db.prepare("UPDATE product_master_costs SET on_hand_qty = ?, updated_at = datetime('now') WHERE id = ?")
            .run(finalOnHand, t.productCostId);
        }
      } else {
        const finalOnHand = res.onHand !== null && res.onHand !== undefined ? Number(res.onHand) : targetQty;
        const nextLocal = res.available !== null && res.available !== undefined ? Number(res.available) : targetQty;
        const derivedCommitted = Math.max(0, finalOnHand - nextLocal);
        db.prepare("UPDATE product_master_costs SET inventory_qty = ?, on_hand_qty = ?, committed_qty = ?, updated_at = datetime('now') WHERE id = ?")
          .run(nextLocal, finalOnHand, derivedCommitted, t.productCostId);
      }
    } else {
      errors.push(`Store #${t.storeId}: ${res.error}`);
    }
  }

  return {
    ok: syncedStores > 0 && errors.length === 0,
    partialOk: syncedStores > 0,
    syncedStores,
    primaryAvailable,
    error: errors.join(' | '),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. EXECUTIVE SUMMARY ("WHERE IS MY MONEY?" + BALANCE SHEET)
// ─────────────────────────────────────────────────────────────────────────────

function listAccounts(storeId) {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;
  const accounts = db.prepare(`
    SELECT
      a.*,
      COALESCE((
        SELECT SUM(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END)
        FROM ledger_entries e
        WHERE e.store_id = a.store_id AND e.account_id = a.id AND e.is_void = 0
      ), 0) AS net_movement
    FROM financial_accounts a
    WHERE a.store_id = ? AND a.is_active = 1
    ORDER BY a.is_default DESC, a.id ASC
  `).all(sid);

  return accounts.map(a => ({
    ...a,
    opening_balance: Number(a.opening_balance) || 0,
    net_movement: Math.round((Number(a.net_movement) || 0) * 100) / 100,
    current_balance: Math.round(((Number(a.opening_balance) || 0) + (Number(a.net_movement) || 0)) * 100) / 100,
  }));
}

function listSuppliers(storeId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const rows = db.prepare(`
    SELECT
      s.*,
      COALESCE((
        SELECT SUM(CASE WHEN po.is_baseline = 0 AND po.status != 'cancelled' THEN COALESCE(po.billed_cost, 0) ELSE 0 END)
        FROM purchase_orders po
        WHERE po.store_id = s.store_id AND po.supplier_id = s.id
      ), 0) AS total_billed,
      COALESCE((
        SELECT SUM(e.amount)
        FROM ledger_entries e
        WHERE e.store_id = s.store_id AND e.supplier_id = s.id AND e.is_void = 0
          AND e.entry_type IN ('po_payment', 'supplier_advance')
      ), 0) AS total_paid,
      COALESCE((
        SELECT SUM(e.amount)
        FROM ledger_entries e
        WHERE e.store_id = s.store_id AND e.supplier_id = s.id AND e.is_void = 0
          AND e.entry_type = 'supplier_return'
      ), 0) AS total_returns,
      COALESCE((
        SELECT COUNT(*) FROM purchase_orders po
        WHERE po.store_id = s.store_id AND po.supplier_id = s.id AND po.status != 'cancelled'
      ), 0) AS po_count
    FROM suppliers s
    WHERE s.store_id = ? AND s.is_active = 1
    ORDER BY s.name ASC
  `).all(sid);

  return rows.map(r => {
    const opening = Number(r.opening_balance) || 0;
    const billed = Number(r.total_billed) || 0;
    const paid = Number(r.total_paid) || 0;
    const returns = Number(r.total_returns) || 0;
    // Positive = We owe Supplier (Payable); Negative = Supplier owes us (Advance / Peshgi)
    const netBalance = Math.round((opening + billed - paid - returns) * 100) / 100;
    return {
      ...r,
      opening_balance: opening,
      total_billed: Math.round(billed),
      total_paid: Math.round(paid),
      total_returns: Math.round(returns),
      net_balance: netBalance,
    };
  });
}

function getExecutiveSummary(storeId) {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;

  // 1. Cash & Bank Balance
  const accounts = listAccounts(sid);
  const cashBalance = Math.round(accounts.reduce((s, a) => s + a.current_balance, 0));

  // 2. Shelf Stock Valuation (Physical On-Hand units — includes Committed orders still on shelf, capped against FIFO batches)
  const activeSkus = db.prepare(`
    SELECT p.id,
           COALESCE(p.inventory_qty, 0) AS inventory_qty,
           COALESCE(p.committed_qty, 0) AS committed_qty,
           COALESCE(p.on_hand_qty, COALESCE(p.inventory_qty, 0) + COALESCE(p.committed_qty, 0)) AS on_hand_qty,
           COALESCE(NULLIF(p.unit_cost, 0), p.landed_cost, 0) AS fallback_unit_cost
    FROM product_master_costs p
    WHERE p.store_id = ? AND LOWER(COALESCE(p.status, 'active')) != 'archived'
      AND (TRIM(COALESCE(p.sku, '')) != '' OR TRIM(COALESCE(p.shopify_variant_id, '')) != '')
  `).all(sid);

  const openBatchesAll = db.prepare(`
    SELECT i.product_cost_id, i.remaining_qty, COALESCE(NULLIF(i.landed_unit_cost, 0), i.unit_cost, 0) AS rate
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND po.status != 'cancelled' AND COALESCE(i.remaining_qty, 0) > 0
    ORDER BY COALESCE(po.received_date, po.order_date) ASC, po.id ASC, i.id ASC
  `).all(sid);

  const batchesBySku = new Map();
  for (const b of openBatchesAll) {
    if (!b.product_cost_id) continue;
    let list = batchesBySku.get(b.product_cost_id);
    if (!list) { list = []; batchesBySku.set(b.product_cost_id, list); }
    list.push(b);
  }

  let shelfUnits = 0;
  let shelfValueRaw = 0;
  let backorderSkus = 0;
  let backorderUnits = 0;

  for (const p of activeSkus) {
    const avail = parseInt(p.inventory_qty, 10) || 0;
    const onHand = parseInt(p.on_hand_qty, 10) || 0;
    if (avail < 0) {
      backorderSkus++;
      backorderUnits += Math.abs(avail);
    }
    if (onHand <= 0) continue;

    shelfUnits += onHand;
    let unitsLeft = onHand;
    const batches = batchesBySku.get(p.id) || [];
    for (const b of batches) {
      if (unitsLeft <= 0) break;
      const take = Math.min(unitsLeft, Number(b.remaining_qty) || 0);
      shelfValueRaw += take * (parseFloat(b.rate) || 0);
      unitsLeft -= take;
    }
    if (unitsLeft > 0) {
      shelfValueRaw += unitsLeft * (parseFloat(p.fallback_unit_cost) || 0);
    }
  }
  const stockRow = { shelf_units: shelfUnits, shelf_value: shelfValueRaw, backorder_skus: backorderSkus, backorder_units: backorderUnits };

  // 3. Stock In-Transit with Couriers (Booked / In Transit / Returned — not yet Delivered or Return Received)
  const transitRow = db.prepare(`
    SELECT
      COUNT(*) AS transit_orders,
      COALESCE(SUM(COALESCE(cost, 0)), 0) AS transit_value
    FROM orders
    WHERE store_id = ?
      AND LOWER(COALESCE(delivery_status, '')) IN ('booked', 'in transit', 'returned')
  `).get(sid);

  // 4. Courier Pending COD Receivables (Delivered orders unpaid beyond 0.9 PKR tolerance)
  const courierRow = db.prepare(`
    SELECT
      COUNT(*) AS unpaid_orders,
      COALESCE(SUM(COALESCE(price, 0) - COALESCE(paid_amount, 0)), 0) AS unpaid_cod
    FROM orders
    WHERE store_id = ?
      AND LOWER(COALESCE(delivery_status, '')) = 'delivered'
      AND (COALESCE(price, 0) - COALESCE(paid_amount, 0)) > ?
  `).get(sid, PAYMENT_VARIANCE_TOLERANCE);

  // 5. Supplier Payables & Advances
  const suppliers = listSuppliers(sid);
  const supplierPayables = Math.round(suppliers.reduce((s, sup) => s + (sup.net_balance > 0 ? sup.net_balance : 0), 0));
  const supplierAdvances = Math.round(suppliers.reduce((s, sup) => s + (sup.net_balance < 0 ? Math.abs(sup.net_balance) : 0), 0));

  const shelfValue = Math.round(Number(stockRow?.shelf_value) || 0);
  const inTransitValue = Math.round(Number(transitRow?.transit_value) || 0);
  const courierReceivables = Math.round(Number(courierRow?.unpaid_cod) || 0);
  const netWorth = Math.round(cashBalance + shelfValue + inTransitValue + courierReceivables + supplierAdvances - supplierPayables);

  const baselineRow = db.prepare('SELECT id, po_number, received_date FROM purchase_orders WHERE store_id = ? AND is_baseline = 1 LIMIT 1').get(sid);

  return {
    storeId: sid,
    hasBaseline: Boolean(baselineRow),
    baselinePo: baselineRow || null,
    cashBalance,
    shelfUnits: Number(stockRow?.shelf_units) || 0,
    shelfValue,
    backorderSkus: Number(stockRow?.backorder_skus) || 0,
    backorderUnits: Number(stockRow?.backorder_units) || 0,
    inTransitOrders: Number(transitRow?.transit_orders) || 0,
    inTransitValue,
    unpaidDeliveredOrders: Number(courierRow?.unpaid_orders) || 0,
    courierReceivables,
    supplierPayables,
    supplierAdvances,
    netWorth,
    accountsCount: accounts.length,
    suppliersCount: suppliers.length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. SUPPLIERS CRUD & RUNNING KHATA STATEMENT
// ─────────────────────────────────────────────────────────────────────────────

function saveSupplier(storeId, payload = {}) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const name = (payload.name || '').trim();
  if (!name) throw new Error('Supplier name is required');

  const phone = (payload.phone || '').trim();
  const contactPerson = (payload.contact_person || '').trim();
  const city = (payload.city || '').trim();
  const openingBalance = parseFloat(payload.opening_balance) || 0;
  const notes = (payload.notes || '').trim();

  if (payload.id) {
    const upd = db.prepare(`
      UPDATE suppliers
      SET name = ?, phone = ?, contact_person = ?, city = ?, opening_balance = ?, notes = ?
      WHERE id = ? AND store_id = ?
    `).run(name, phone, contactPerson, city, openingBalance, notes, Number(payload.id), sid);
    if (!upd.changes) throw new Error('Supplier not found for this store');
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(payload.id));
  }

  const info = db.prepare(`
    INSERT INTO suppliers (store_id, name, phone, contact_person, city, opening_balance, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(sid, name, phone, contactPerson, city, openingBalance, notes);
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(info.lastInsertRowid));
}

function getSupplierStatement(storeId, supplierId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const supId = Number(supplierId);
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ? AND store_id = ?').get(supId, sid);
  if (!supplier) throw new Error('Supplier not found for this store');

  const events = [];

  // 1. Received PO bills (+)
  const pos = db.prepare(`
    SELECT id, po_number, COALESCE(received_date, order_date) AS event_date, billed_cost, status, notes, created_at
    FROM purchase_orders
    WHERE store_id = ? AND supplier_id = ? AND is_baseline = 0 AND status != 'cancelled' AND COALESCE(billed_cost, 0) > 0
  `).all(sid, supId);
  for (const po of pos) {
    events.push({
      date: po.event_date || todayPktDate(),
      sortTs: po.created_at || '',
      type: 'po_bill',
      label: `PO Bill · ${po.po_number}`,
      description: po.notes || `Stock received (${po.status})`,
      billAmount: Number(po.billed_cost) || 0,
      creditAmount: 0,
      refId: po.id,
    });
  }

  // 2. Payments, Advances & Supplier Returns (−)
  const entries = db.prepare(`
    SELECT e.*, a.name AS account_name
    FROM ledger_entries e
    LEFT JOIN financial_accounts a ON a.id = e.account_id
    WHERE e.store_id = ? AND e.supplier_id = ? AND e.is_void = 0
      AND e.entry_type IN ('po_payment', 'supplier_advance', 'supplier_return')
  `).all(sid, supId);
  for (const e of entries) {
    const labelMap = {
      po_payment: 'PO Payment',
      supplier_advance: 'Advance / Peshgi',
      supplier_return: 'Defective Return Credit',
    };
    events.push({
      date: e.entry_date || todayPktDate(),
      sortTs: e.created_at || '',
      type: e.entry_type,
      label: `${labelMap[e.entry_type] || e.entry_type}${e.ref_label ? ` · ${e.ref_label}` : ''}`,
      description: `${e.description || ''}${e.account_name ? ` (${e.account_name})` : ''}`.trim(),
      billAmount: 0,
      creditAmount: Number(e.amount) || 0,
      refId: e.id,
    });
  }

  events.sort((a, b) => (a.date === b.date ? a.sortTs.localeCompare(b.sortTs) : a.date.localeCompare(b.date)));

  let running = Number(supplier.opening_balance) || 0;
  const rows = events.map(ev => {
    running = Math.round((running + ev.billAmount - ev.creditAmount) * 100) / 100;
    return { ...ev, runningBalance: running };
  });

  return {
    supplier,
    openingBalance: Number(supplier.opening_balance) || 0,
    closingBalance: running,
    rows,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. PURCHASE ORDERS ENGINE (BASELINE, NEW PO, PARTIAL RECEIVE, WEIGHTED AVG)
// ─────────────────────────────────────────────────────────────────────────────

function generateNextPoNumber(storeId) {
  const sid = Number(storeId) || 1;
  const year = new Date().getFullYear();
  const countRow = db.prepare('SELECT COUNT(*) AS c FROM purchase_orders WHERE store_id = ? AND is_baseline = 0').get(sid);
  let seq = (countRow?.c || 0) + 1;
  while (true) {
    const candidate = `PO-${year}-${String(seq).padStart(3, '0')}`;
    const exists = db.prepare('SELECT id FROM purchase_orders WHERE store_id = ? AND po_number = ?').get(sid, candidate);
    if (!exists) return candidate;
    seq++;
  }
}

function listPurchaseOrders(storeId, limit = 500) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const safeLimit = Math.min(2000, Math.max(50, parseInt(limit, 10) || 500));
  const pos = db.prepare(`
    SELECT
      po.*,
      s.name AS supplier_name,
      COALESCE((SELECT SUM(ordered_qty) FROM purchase_order_items WHERE po_id = po.id), 0) AS total_ordered_qty,
      COALESCE((SELECT SUM(received_qty) FROM purchase_order_items WHERE po_id = po.id), 0) AS total_received_qty,
      COALESCE((SELECT COUNT(*) FROM purchase_order_items WHERE po_id = po.id), 0) AS line_count,
      (
        SELECT MAX(il.created_at)
        FROM inventory_ledger il
        WHERE il.store_id = po.store_id AND il.ref_type = 'po' AND il.ref_id = CAST(po.id AS TEXT)
          AND il.shopify_pushed = 1
      ) AS last_shopify_push_at,
      COALESCE((
        SELECT COUNT(*)
        FROM inventory_ledger il
        WHERE il.store_id = po.store_id AND il.ref_type = 'po' AND il.ref_id = CAST(po.id AS TEXT)
          AND il.shopify_pushed = 0
          AND il.movement_type IN ('PO_RECEIVE', 'PO_RECOUNT_SET', 'PO_EDIT')
          AND il.id > COALESCE((
            SELECT MAX(il2.id)
            FROM inventory_ledger il2
            WHERE il2.store_id = po.store_id AND il2.ref_type = 'po' AND il2.ref_id = CAST(po.id AS TEXT)
              AND il2.shopify_pushed = 1 AND il2.movement_type = 'SHOPIFY_PUSH'
          ), 0)
      ), 0) AS unpushed_qty_events
    FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.store_id = ?
    ORDER BY po.is_baseline ASC, po.id DESC
    LIMIT ?
  `).all(sid, safeLimit);

  return pos.map(p => {
    let shopifySyncStatus = 'none';
    if (!p.is_baseline && p.status !== 'cancelled' && (Number(p.total_received_qty) || 0) > 0) {
      if (p.last_shopify_push_at && (Number(p.unpushed_qty_events) || 0) === 0) {
        shopifySyncStatus = 'synced';
      } else if (p.last_shopify_push_at && (Number(p.unpushed_qty_events) || 0) > 0) {
        shopifySyncStatus = 'needs_resync';
      } else {
        shopifySyncStatus = 'not_pushed';
      }
    }
    return {
      ...p,
      shopify_sync_status: shopifySyncStatus,
      remaining_payable: (!p.is_baseline && p.supplier_id)
        ? Math.max(0, Math.round(((Number(p.billed_cost) || 0) - (Number(p.paid_amount) || 0)) * 100) / 100)
        : 0,
    };
  });
}

function getPurchaseOrder(storeId, poId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const po = db.prepare(`
    SELECT po.*, s.name AS supplier_name
    FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.id = ? AND po.store_id = ?
  `).get(Number(poId), sid);
  if (!po) throw new Error('Purchase order not found for this store');

  const items = db.prepare(`
    SELECT i.*, pmc.inventory_qty AS current_stock, pmc.landed_cost AS current_avg_cost, pmc.shared_pool_key
    FROM purchase_order_items i
    LEFT JOIN product_master_costs pmc ON pmc.id = i.product_cost_id
    WHERE i.po_id = ?
    ORDER BY i.id ASC
  `).all(po.id);

  return { ...po, items };
}

/**
 * 1-Click Shopify Baseline PO (PO-INITIAL-BASELINE):
 * Captures current shelf stock snapshot with Supplier Payable = 0, plus auto-notes In-Transit stock count.
 */
function createBaselinePo(storeId, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const existing = db.prepare('SELECT id, po_number FROM purchase_orders WHERE store_id = ? AND is_baseline = 1 LIMIT 1').get(sid);
  if (existing) {
    throw new Error(`Baseline already initialized (${existing.po_number}). Create a normal PO for new stock.`);
  }

  const catalog = db.prepare(`
    SELECT id, shopify_variant_id, sku, parent_title, variant_title,
           COALESCE(inventory_qty, 0) AS inventory_qty,
           COALESCE(NULLIF(landed_cost, 0), unit_cost, 0) AS effective_cost
    FROM product_master_costs
    WHERE store_id = ? AND COALESCE(inventory_qty, 0) > 0
      AND LOWER(COALESCE(status, 'active')) != 'archived'
      AND (TRIM(COALESCE(sku, '')) != '' OR TRIM(COALESCE(shopify_variant_id, '')) != '')
    ORDER BY parent_title ASC, variant_title ASC
  `).all(sid);

  if (catalog.length === 0) {
    throw new Error('No positive-stock SKUs found in Cost Manager catalog. Run Sync Shopify in Cost Manager first.');
  }

  const transitRow = db.prepare(`
    SELECT COUNT(*) AS c, COALESCE(SUM(COALESCE(cost, 0)), 0) AS val
    FROM orders
    WHERE store_id = ? AND LOWER(COALESCE(delivery_status, '')) IN ('booked', 'in transit', 'returned')
  `).get(sid);

  const today = todayPktDate();
  let subtotal = 0;
  for (const item of catalog) {
    subtotal += item.inventory_qty * item.effective_cost;
  }
  subtotal = Math.round(subtotal * 100) / 100;

  let poId = null;
  db.exec('BEGIN');
  try {
    const info = db.prepare(`
      INSERT INTO purchase_orders
        (store_id, po_number, supplier_id, status, is_baseline, order_date, received_date, subtotal_cost, landing_cost, total_cost, billed_cost, paid_amount, notes, created_by)
      VALUES (?, 'PO-INITIAL-BASELINE', NULL, 'received', 1, ?, ?, ?, 0, ?, 0, 0, ?, ?)
    `).run(
      sid, today, today, subtotal, subtotal,
      `Opening shelf baseline (${catalog.length} SKUs). Opening In-Transit with Couriers: ${transitRow?.c || 0} orders (Rs. ${Math.round(transitRow?.val || 0)}).`,
      createdBy
    );
    poId = Number(info.lastInsertRowid);

    const insertItem = db.prepare(`
      INSERT INTO purchase_order_items
        (po_id, store_id, product_cost_id, shopify_variant_id, sku, parent_title, variant_title, ordered_qty, received_qty, remaining_qty, unit_cost, landed_unit_cost, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertInv = db.prepare(`
      INSERT INTO inventory_ledger
        (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'BASELINE', ?, ?, 'po', ?, 'PO-INITIAL-BASELINE', 0, 'Initial opening stock snapshot', ?)
    `);

    for (const item of catalog) {
      const lineTotal = Math.round(item.inventory_qty * item.effective_cost * 100) / 100;
      insertItem.run(
        poId, sid, item.id, item.shopify_variant_id || '', item.sku || '',
        item.parent_title, item.variant_title || '',
        item.inventory_qty, item.inventory_qty, item.inventory_qty, item.effective_cost, item.effective_cost, lineTotal
      );
      insertInv.run(
        sid, item.id, item.sku || '', item.parent_title, item.variant_title || '',
        item.inventory_qty, item.effective_cost, String(poId), createdBy
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getPurchaseOrder(sid, poId);
}

function createPurchaseOrder(storeId, payload = {}, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const allowZeroQty = Boolean(payload.allowZeroQty);
  const items = Array.isArray(payload.items)
    ? payload.items.filter(i => {
        const q = parseInt(i.ordered_qty, 10);
        return Number.isFinite(q) && (allowZeroQty ? q >= 0 : q > 0);
      })
    : [];
  if (items.length === 0) throw new Error(allowZeroQty ? 'Add at least one SKU to recount' : 'Add at least one SKU with quantity > 0');

  const supplierId = payload.supplier_id ? Number(payload.supplier_id) : null;
  const poNumber = (payload.po_number || '').trim() || generateNextPoNumber(sid);
  const orderDate = (payload.order_date || '').trim() || todayPktDate();
  const landingCost = Math.max(0, parseFloat(payload.landing_cost) || 0);
  const includeLandingInBill = payload.include_landing_in_supplier_bill ? 1 : 0;
  const notes = (payload.notes || '').trim();

  const totalUnits = items.reduce((s, i) => s + (parseInt(i.ordered_qty, 10) || 0), 0);
  const landingPerUnit = totalUnits > 0 ? landingCost / totalUnits : 0;

  let subtotal = 0;
  const enrichedItems = items.map(raw => {
    const qty = parseInt(raw.ordered_qty, 10) || 0;
    const unitCost = Math.max(0, parseFloat(raw.unit_cost) || 0);
    const landedUnitCost = Math.round((unitCost + landingPerUnit) * 100) / 100;
    const lineTotal = Math.round(qty * unitCost * 100) / 100;
    subtotal += lineTotal;

    let pmc = null;
    if (raw.product_cost_id) {
      pmc = db.prepare('SELECT id, shopify_variant_id, sku, parent_title, variant_title FROM product_master_costs WHERE id = ? AND store_id = ?')
        .get(Number(raw.product_cost_id), sid);
    }
    const resolvedSku = pmc?.sku || (raw.sku || '').trim();
    const resolvedVarId = pmc?.shopify_variant_id || (raw.shopify_variant_id || '').trim();
    if (!resolvedSku && !resolvedVarId) {
      throw new Error(`SKU or Shopify Variant ID is strictly required for "${pmc?.parent_title || raw.parent_title || 'item'}"`);
    }
    return {
      product_cost_id: pmc?.id || null,
      shopify_variant_id: resolvedVarId,
      sku: resolvedSku,
      parent_title: pmc?.parent_title || (raw.parent_title || 'Custom Item').trim(),
      variant_title: pmc?.variant_title || (raw.variant_title || '').trim(),
      ordered_qty: qty,
      unit_cost: unitCost,
      landed_unit_cost: landedUnitCost,
      line_total: lineTotal,
    };
  });

  subtotal = Math.round(subtotal * 100) / 100;
  const totalCost = Math.round((subtotal + landingCost) * 100) / 100;

  let poId = null;
  db.exec('BEGIN');
  try {
    const info = db.prepare(`
      INSERT INTO purchase_orders
        (store_id, po_number, supplier_id, status, is_baseline, order_date, subtotal_cost, landing_cost, include_landing_in_supplier_bill, total_cost, billed_cost, paid_amount, notes, created_by)
      VALUES (?, ?, ?, 'ordered', 0, ?, ?, ?, ?, ?, 0, 0, ?, ?)
    `).run(sid, poNumber, supplierId, orderDate, subtotal, landingCost, includeLandingInBill, totalCost, notes, createdBy);
    poId = Number(info.lastInsertRowid);

    const insItem = db.prepare(`
      INSERT INTO purchase_order_items
        (po_id, store_id, product_cost_id, shopify_variant_id, sku, parent_title, variant_title, ordered_qty, received_qty, unit_cost, landed_unit_cost, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `);
    for (const it of enrichedItems) {
      insItem.run(
        poId, sid, it.product_cost_id, it.shopify_variant_id, it.sku,
        it.parent_title, it.variant_title, it.ordered_qty, it.unit_cost, it.landed_unit_cost, it.line_total
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getPurchaseOrder(sid, poId);
}

/**
 * Partial or Full PO Receiving:
 * - Updates received_qty per line
 * - Computes Moving Weighted Average Cost (handles negative Continue Selling stock cleanly!)
 * - Bills supplier strictly for ACTUALLY received qty (protects against short shipments)
 * - Optionally pushes +deltaQty to Shopify (+ linked Shared Pool stores)
 */
async function receivePurchaseOrder(storeId, poId, payload = {}, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const po = getPurchaseOrder(sid, poId);
  if (po.status === 'cancelled') throw new Error('Cannot receive a cancelled PO');
  if (po.is_baseline) throw new Error('Baseline PO is already received');

  // Normalize 3-Mode Shopify Sync: 'add_delta' | 'set_exact_on_hand' | 'erp_only'
  let syncMode = String(payload.shopifySyncMode || '').trim().toLowerCase();
  if (!['add_delta', 'set_exact_on_hand', 'erp_only'].includes(syncMode)) {
    syncMode = payload.pushToShopify ? 'add_delta' : 'erp_only';
  }
  // IMPORTANT: Separate recount behavior (ERP exact-set + close old FIFO batches) from Shopify push!
  // When user creates a Physical Recount with Push-to-Shopify UNCHECKED ('erp_only'), ERP still sets exact shelf qty without pushing to Shopify.
  const isRecountSetExact = syncMode === 'set_exact_on_hand' || Boolean(payload.isRecount);
  const pushToShopify = syncMode === 'add_delta' || syncMode === 'set_exact_on_hand';
  const receiveNotes = (payload.notes || '').trim();
  const closeShort = Boolean(payload.closeShort);
  const receiveMap = new Map();

  if (Array.isArray(payload.items) && payload.items.length > 0) {
    for (const entry of payload.items) {
      const q = Math.max(0, parseInt(entry.receiveNowQty, 10) || 0);
      if (q > 0 || (isRecountSetExact && entry.receiveNowQty !== '' && entry.receiveNowQty !== undefined && q === 0)) {
        receiveMap.set(Number(entry.itemId), q);
      }
    }
  } else {
    // Default: receive remaining qty of all items
    for (const item of po.items) {
      const rem = Math.max(0, (item.ordered_qty || 0) - (item.received_qty || 0));
      if (rem > 0) receiveMap.set(item.id, rem);
    }
  }

  if (receiveMap.size === 0 && !closeShort) {
    throw new Error('Enter received quantity (> 0) for at least one item');
  }

  const receivedWork = [];
  const today = todayPktDate();

  db.exec('BEGIN');
  try {
    for (const item of po.items) {
      if (!receiveMap.has(item.id)) continue;
      const addQty = receiveMap.get(item.id) || 0;
      if (addQty <= 0 && !isRecountSetExact) continue;

      let pmc = null;
      if (item.product_cost_id) {
        pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(item.product_cost_id, sid);
      }

      const oldQty = pmc ? (parseInt(pmc.inventory_qty, 10) || 0) : 0;
      const newReceivedQty = (item.received_qty || 0) + addQty;
      let movementType = 'PO_RECEIVE';
      let ledgerDelta = addQty;

      if (isRecountSetExact) {
        // PHYSICAL RECOUNT MODE: Close any older open FIFO batches for this SKU so THIS PO is the clean final shelf batch
        if (pmc) {
          db.prepare(`
            UPDATE purchase_order_items
            SET remaining_qty = 0
            WHERE store_id = ? AND product_cost_id = ? AND id != ? AND COALESCE(remaining_qty, 0) > 0
          `).run(sid, pmc.id, item.id);
        }
        db.prepare('UPDATE purchase_order_items SET received_qty = ?, remaining_qty = ? WHERE id = ?')
          .run(newReceivedQty, addQty, item.id);

        if (pmc) {
          const curCommitted = parseInt(pmc.committed_qty, 10) || 0;
          const nextAvail = addQty - curCommitted;
          db.prepare("UPDATE product_master_costs SET on_hand_qty = ?, inventory_qty = ?, updated_at = datetime('now') WHERE id = ?")
            .run(addQty, nextAvail, pmc.id);
          syncSkuFifoCost(sid, pmc.id, 'po_recount_fifo');
        }
        movementType = 'PO_RECOUNT_SET';
        const oldOnHand = pmc ? (pmc.on_hand_qty !== null && pmc.on_hand_qty !== undefined ? parseInt(pmc.on_hand_qty, 10) : oldQty + (parseInt(pmc.committed_qty, 10) || 0)) : 0;
        ledgerDelta = addQty - oldOnHand;
      } else {
        // STANDARD ADD (+DELTA) MODE: Incoming shipment adds on top of existing shelf stock
        const backorderAbsorbed = oldQty < 0 ? Math.min(addQty, Math.abs(oldQty)) : 0;
        const batchRemainingAdd = Math.max(0, addQty - backorderAbsorbed);
        const newRemainingQty = (item.remaining_qty || 0) + batchRemainingAdd;
        db.prepare('UPDATE purchase_order_items SET received_qty = ?, remaining_qty = ? WHERE id = ?')
          .run(newReceivedQty, newRemainingQty, item.id);

        if (pmc) {
          const nextQty = oldQty + addQty;
          const curOnHand = pmc.on_hand_qty !== null && pmc.on_hand_qty !== undefined ? parseInt(pmc.on_hand_qty, 10) : (oldQty + (parseInt(pmc.committed_qty, 10) || 0));
          db.prepare("UPDATE product_master_costs SET inventory_qty = ?, on_hand_qty = ?, updated_at = datetime('now') WHERE id = ?")
            .run(nextQty, curOnHand + addQty, pmc.id);
          syncSkuFifoCost(sid, pmc.id, 'po_receive_fifo');
        }
      }

      const invLog = db.prepare(`
        INSERT INTO inventory_ledger
          (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'po', ?, ?, 0, ?, ?)
      `).run(
        sid, pmc?.id || null, item.sku || '', item.parent_title, item.variant_title || '',
        movementType, ledgerDelta, item.landed_unit_cost || item.unit_cost || 0,
        String(po.id), po.po_number,
        receiveNotes || (isRecountSetExact ? `Recount Set Exact On-Hand = ${addQty} (${po.po_number})` : `Received against ${po.po_number}`),
        createdBy
      );

      receivedWork.push({
        invLedgerId: Number(invLog.lastInsertRowid),
        pmc,
        addQty,
        title: `${item.parent_title}${item.variant_title ? ` (${item.variant_title})` : ''}`,
      });
    }

    // Recalculate PO status & actual billed_cost based on received_qty (never over-bills short shipments!)
    const updatedItems = db.prepare('SELECT id, product_cost_id, ordered_qty, received_qty, unit_cost, landed_unit_cost FROM purchase_order_items WHERE po_id = ?').all(po.id);
    const totalOrdered = updatedItems.reduce((s, r) => s + (r.ordered_qty || 0), 0);
    const totalReceived = updatedItems.reduce((s, r) => s + (r.received_qty || 0), 0);

    // Bug #9 Fix: When closing short with landing/freight cost, re-spread total landing_cost over actual received units
    const poLanding = Math.max(0, parseFloat(po.landing_cost) || 0);
    if (closeShort && poLanding > 0 && totalReceived > 0 && totalReceived < totalOrdered) {
      const actualLandingPerUnit = poLanding / totalReceived;
      const updLanded = db.prepare('UPDATE purchase_order_items SET landed_unit_cost = ? WHERE id = ?');
      for (const r of updatedItems) {
        if ((r.received_qty || 0) <= 0) continue;
        const nextLanded = Math.round(((parseFloat(r.unit_cost) || 0) + actualLandingPerUnit) * 100) / 100;
        r.landed_unit_cost = nextLanded;
        updLanded.run(nextLanded, r.id);
        if (r.product_cost_id) syncSkuFifoCost(sid, r.product_cost_id, 'po_short_close_fifo');
      }
    }

    // Bug #4 Fix: Only include freight/landing in Supplier Khata billed_cost when explicitly flagged on PO
    const includeLandingInBill = Boolean(po.include_landing_in_supplier_bill);
    const billedCost = Math.round(updatedItems.reduce((s, r) => {
      const rate = includeLandingInBill ? (r.landed_unit_cost || r.unit_cost || 0) : (r.unit_cost || 0);
      return s + (r.received_qty || 0) * rate;
    }, 0) * 100) / 100;

    let nextStatus = po.status;
    if (closeShort || (totalReceived >= totalOrdered && (totalOrdered > 0 || isRecountSetExact))) {
      nextStatus = 'received';
    } else if (totalReceived > 0) {
      nextStatus = 'partial';
    }

    db.prepare(`
      UPDATE purchase_orders
      SET status = ?, billed_cost = ?, received_date = COALESCE(received_date, ?), updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `).run(nextStatus, billedCost, today, po.id);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Bug #3 Fix: Immediately heal Pending/unlocked orders so new PO costs take effect & unblock Zero-Cost Guard
  if (receivedWork.length > 0) {
    triggerStoreCostHeal(sid);
  }

  // Post-commit: Optional Shopify Push ('add_delta' OR 'set_exact_on_hand')
  const shopifyResults = { mode: syncMode, pushed: 0, failed: 0, errors: [] };
  if (pushToShopify && receivedWork.length > 0) {
    const locationCache = new Map();
    for (const work of receivedWork) {
      if (!work.pmc) continue;
      const res = isRecountSetExact
        ? await pushExactOnHandToShopifyAndLinkedPools(sid, work.pmc, work.addQty, locationCache)
        : await pushDeltaToShopifyAndLinkedPools(sid, work.pmc, work.addQty);
      if (res.ok || res.partialOk) {
        shopifyResults.pushed++;
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 1, shopify_error = ? WHERE id = ?')
          .run(res.error || '', work.invLedgerId);
      } else {
        shopifyResults.failed++;
        shopifyResults.errors.push(`${work.title}: ${res.error}`);
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 0, shopify_error = ? WHERE id = ?')
          .run(res.error || 'Push failed', work.invLedgerId);
      }
    }
  }

  return {
    po: getPurchaseOrder(sid, po.id),
    receivedLines: receivedWork.length,
    shopifyResults,
  };
}

function cancelPurchaseOrder(storeId, poId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const po = getPurchaseOrder(sid, poId);
  if (po.is_baseline) throw new Error('Baseline PO cannot be cancelled');
  const receivedSum = po.items.reduce((s, i) => s + (i.received_qty || 0), 0);
  if (receivedSum > 0) throw new Error('Cannot cancel a PO that already has received stock — use Undo / Reverse instead');
  db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = datetime('now', '+5 hours') WHERE id = ? AND store_id = ?").run(po.id, sid);
  return { success: true };
}

/**
 * Edit Purchase Order (Supports BOTH 'ordered' full edit AND 'received'/'partial' safe FIFO/Stock/Khata edit):
 * - Ordered PO: Full replace of supplier, date, landing cost, notes, and SKU line items.
 * - Received / Partial PO:
 *   • Updates supplier (including migrating any active po_payment ledger entries), date, landing cost & notes
 *   • Recalculates unit_cost, landed_unit_cost, billed_cost & syncs active FIFO SKU costs
 *   • Safely adjusts received_qty/remaining_qty/inventory_qty by exact delta (blocks reducing below already-consumed FIFO units)
 *   • Logs PO_EDIT audit entries in inventory_ledger & optionally pushes exact +/- qty deltas to Shopify
 */
async function updatePurchaseOrder(storeId, poId, payload = {}, updatedBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const po = getPurchaseOrder(sid, poId);
  if (po.is_baseline) throw new Error('Baseline PO cannot be edited');
  if (po.status === 'cancelled') throw new Error('Cancelled PO cannot be edited');

  const allowZeroQty = Boolean(payload.allowZeroQty) || po.status === 'received';
  const rawItems = Array.isArray(payload.items) ? payload.items : null;
  if (rawItems && rawItems.length === 0) {
    throw new Error('Purchase Order must have at least one SKU line');
  }

  const supplierId = payload.supplier_id !== undefined
    ? (payload.supplier_id ? Number(payload.supplier_id) : null)
    : po.supplier_id;
  const orderDate = (payload.order_date || '').trim() || po.order_date;
  const landingCost = payload.landing_cost !== undefined
    ? Math.max(0, parseFloat(payload.landing_cost) || 0)
    : (Number(po.landing_cost) || 0);
  const includeLandingInBill = payload.include_landing_in_supplier_bill !== undefined
    ? (payload.include_landing_in_supplier_bill ? 1 : 0)
    : (po.include_landing_in_supplier_bill ? 1 : 0);
  const notes = payload.notes !== undefined ? String(payload.notes || '').trim() : (po.notes || '');
  const pushToShopify = Boolean(payload.pushToShopify);

  const totalExistingReceived = (po.items || []).reduce((s, it) => s + (Number(it.received_qty) || 0), 0);
  const isUnreceived = po.status === 'ordered' && totalExistingReceived === 0;

  // Helper to resolve product_master_costs metadata
  const resolvePmc = (raw, fallback) => {
    const pid = raw.product_cost_id ? Number(raw.product_cost_id) : (fallback?.product_cost_id || null);
    let pmc = null;
    if (pid) {
      pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(pid, sid);
    }
    const resolvedSku = pmc?.sku || (raw.sku || fallback?.sku || '').trim();
    const resolvedVarId = pmc?.shopify_variant_id || (raw.shopify_variant_id || fallback?.shopify_variant_id || '').trim();
    if (!resolvedSku && !resolvedVarId) {
      throw new Error(`SKU or Shopify Variant ID is strictly required for "${pmc?.parent_title || raw.parent_title || fallback?.parent_title || 'item'}"`);
    }
    return {
      pmc,
      product_cost_id: pmc?.id || null,
      shopify_variant_id: resolvedVarId,
      sku: resolvedSku,
      parent_title: pmc?.parent_title || (raw.parent_title || fallback?.parent_title || 'Custom Item').trim(),
      variant_title: pmc?.variant_title || (raw.variant_title || fallback?.variant_title || '').trim(),
    };
  };

  // ── CASE A: Unreceived ('ordered') PO → Full Clean Edit ────────────────────
  if (isUnreceived) {
    const srcItems = rawItems || po.items;
    const validItems = srcItems.filter(i => {
      const q = parseInt(i.ordered_qty, 10);
      return Number.isFinite(q) && (allowZeroQty ? q >= 0 : q > 0);
    });
    if (validItems.length === 0) throw new Error('Add at least one SKU with quantity > 0');

    const totalUnits = validItems.reduce((s, i) => s + (parseInt(i.ordered_qty, 10) || 0), 0);
    const landingPerUnit = totalUnits > 0 ? landingCost / totalUnits : 0;

    let subtotal = 0;
    const enriched = validItems.map(raw => {
      const qty = Math.max(0, parseInt(raw.ordered_qty, 10) || 0);
      const unitCost = Math.max(0, parseFloat(raw.unit_cost) || 0);
      const landedUnitCost = Math.round((unitCost + landingPerUnit) * 100) / 100;
      const lineTotal = Math.round(qty * unitCost * 100) / 100;
      subtotal += lineTotal;
      const meta = resolvePmc(raw, null);
      return { ...meta, ordered_qty: qty, unit_cost: unitCost, landed_unit_cost: landedUnitCost, line_total: lineTotal };
    });

    subtotal = Math.round(subtotal * 100) / 100;
    const totalCost = Math.round((subtotal + landingCost) * 100) / 100;

    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM purchase_order_items WHERE po_id = ? AND store_id = ?').run(po.id, sid);
      const insItem = db.prepare(`
        INSERT INTO purchase_order_items
          (po_id, store_id, product_cost_id, shopify_variant_id, sku, parent_title, variant_title, ordered_qty, received_qty, remaining_qty, unit_cost, landed_unit_cost, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
      `);
      for (const it of enriched) {
        insItem.run(
          po.id, sid, it.product_cost_id, it.shopify_variant_id, it.sku,
          it.parent_title, it.variant_title, it.ordered_qty, it.unit_cost, it.landed_unit_cost, it.line_total
        );
      }
      db.prepare(`
        UPDATE purchase_orders
        SET supplier_id = ?, order_date = ?, subtotal_cost = ?, landing_cost = ?, include_landing_in_supplier_bill = ?, total_cost = ?, notes = ?, updated_at = datetime('now', '+5 hours')
        WHERE id = ? AND store_id = ?
      `).run(supplierId, orderDate, subtotal, landingCost, includeLandingInBill, totalCost, notes, po.id, sid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return {
      po: getPurchaseOrder(sid, po.id),
      adjustedLines: 0,
      shopifyResults: { pushed: 0, failed: 0, errors: [] },
    };
  }

  // ── CASE B: Received / Partial PO → Safe FIFO, Stock & Khata Edit ─────────
  const existingById = new Map((po.items || []).map(it => [Number(it.id), it]));
  const existingByPmc = new Map();
  for (const it of po.items || []) {
    if (it.product_cost_id && !existingByPmc.has(Number(it.product_cost_id))) {
      existingByPmc.set(Number(it.product_cost_id), it);
    }
  }

  const srcItems = rawItems || po.items.map(it => ({
    id: it.id,
    product_cost_id: it.product_cost_id,
    shopify_variant_id: it.shopify_variant_id,
    sku: it.sku,
    parent_title: it.parent_title,
    variant_title: it.variant_title,
    ordered_qty: it.ordered_qty,
    received_qty: it.received_qty,
    unit_cost: it.unit_cost,
  }));

  const isFullyReceived = po.status === 'received';
  const keptExistingIds = new Set();
  const planned = [];

  for (const raw of srcItems) {
    let existing = raw.id ? existingById.get(Number(raw.id)) : null;
    if (!existing && raw.product_cost_id) {
      const candidate = existingByPmc.get(Number(raw.product_cost_id));
      if (candidate && !keptExistingIds.has(Number(candidate.id))) existing = candidate;
    }

    const unitCost = Math.max(0, parseFloat(raw.unit_cost) || 0);
    const meta = resolvePmc(raw, existing);

    if (existing) {
      keptExistingIds.add(Number(existing.id));
      const oldReceived = Number(existing.received_qty) || 0;
      const oldRemaining = Number(existing.remaining_qty) || 0;
      const consumedQty = Math.max(0, oldReceived - oldRemaining);

      let newOrdered = Math.max(0, parseInt(raw.ordered_qty, 10) || 0);
      let newReceived = oldReceived;
      if (isFullyReceived) {
        // On a received PO, editing the line Qty directly updates ordered & received together
        newReceived = newOrdered;
      } else if (raw.received_qty !== undefined && raw.received_qty !== null && raw.received_qty !== '') {
        newReceived = Math.max(0, parseInt(raw.received_qty, 10) || 0);
        if (newOrdered < newReceived) newOrdered = newReceived;
      } else if (newOrdered < oldReceived) {
        newOrdered = oldReceived;
      }

      if (newReceived < consumedQty) {
        throw new Error(
          `Cannot reduce "${meta.parent_title}${meta.variant_title ? ` (${meta.variant_title})` : ''}" below ${consumedQty} unit(s) already consumed by dispatched orders.`
        );
      }

      const qtyDelta = newReceived - oldReceived;
      const newRemaining = Math.max(0, oldRemaining + qtyDelta);
      planned.push({
        kind: 'update',
        existingId: existing.id,
        ...meta,
        ordered_qty: newOrdered,
        received_qty: newReceived,
        remaining_qty: newRemaining,
        qtyDelta,
        unit_cost: unitCost,
      });
    } else {
      const newOrdered = Math.max(0, parseInt(raw.ordered_qty, 10) || 0);
      if (newOrdered <= 0 && !allowZeroQty) continue;
      // Newly added line on an already-received PO is immediately received; on a partial PO it stays pending receipt
      const newReceived = isFullyReceived ? newOrdered : 0;
      planned.push({
        kind: 'insert',
        existingId: null,
        ...meta,
        ordered_qty: newOrdered,
        received_qty: newReceived,
        remaining_qty: newReceived,
        qtyDelta: newReceived,
        unit_cost: unitCost,
      });
    }
  }

  if (planned.length === 0) {
    throw new Error('Purchase Order must keep at least one SKU line');
  }

  // Check removed lines for FIFO consumption guard
  const removedLines = [];
  for (const ex of po.items || []) {
    if (keptExistingIds.has(Number(ex.id))) continue;
    const oldReceived = Number(ex.received_qty) || 0;
    const oldRemaining = Number(ex.remaining_qty) || 0;
    const consumedQty = Math.max(0, oldReceived - oldRemaining);
    if (consumedQty > 0) {
      throw new Error(
        `Cannot remove "${ex.parent_title}${ex.variant_title ? ` (${ex.variant_title})` : ''}" — ${consumedQty} unit(s) already consumed by dispatched orders.`
      );
    }
    const pmc = ex.product_cost_id
      ? db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(ex.product_cost_id, sid)
      : null;
    removedLines.push({ existing: ex, pmc, qtyDelta: -oldReceived });
  }

  // Recompute landed cost distribution across total ordered units
  const totalOrderedUnits = planned.reduce((s, p) => s + p.ordered_qty, 0);
  const landingPerUnit = totalOrderedUnits > 0 ? landingCost / totalOrderedUnits : 0;

  let subtotal = 0;
  let billedCost = 0;
  let totalReceivedUnits = 0;
  for (const p of planned) {
    p.landed_unit_cost = Math.round((p.unit_cost + landingPerUnit) * 100) / 100;
    p.line_total = Math.round(p.ordered_qty * p.unit_cost * 100) / 100;
    subtotal += p.line_total;
    billedCost += p.received_qty * (includeLandingInBill ? p.landed_unit_cost : p.unit_cost);
    totalReceivedUnits += p.received_qty;
  }
  subtotal = Math.round(subtotal * 100) / 100;
  billedCost = Math.round(billedCost * 100) / 100;
  const totalCost = Math.round((subtotal + landingCost) * 100) / 100;

  let nextStatus = po.status;
  if (totalReceivedUnits >= totalOrderedUnits && totalOrderedUnits > 0) {
    nextStatus = 'received';
  } else if (totalReceivedUnits > 0) {
    nextStatus = 'partial';
  }

  const stockWork = [];
  const touchedPmcIds = new Set();

  db.exec('BEGIN');
  try {
    // 1. Delete removed lines & reverse their stock delta
    for (const rem of removedLines) {
      db.prepare('DELETE FROM purchase_order_items WHERE id = ? AND po_id = ?').run(rem.existing.id, po.id);
      if (rem.pmc) touchedPmcIds.add(rem.pmc.id);
      if (rem.qtyDelta !== 0) {
        if (rem.pmc) {
          db.prepare("UPDATE product_master_costs SET inventory_qty = COALESCE(inventory_qty, 0) + ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?, updated_at = datetime('now') WHERE id = ?")
            .run(rem.qtyDelta, rem.qtyDelta, rem.pmc.id);
        }
        const logInfo = db.prepare(`
          INSERT INTO inventory_ledger
            (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
          VALUES (?, ?, ?, ?, ?, 'PO_EDIT', ?, ?, 'po', ?, ?, 0, ?, ?)
        `).run(
          sid, rem.pmc?.id || null, rem.existing.sku || '', rem.existing.parent_title, rem.existing.variant_title || '',
          rem.qtyDelta, rem.existing.landed_unit_cost || rem.existing.unit_cost || 0,
          String(po.id), po.po_number, `Removed line during PO edit (${po.po_number})`, updatedBy
        );
        stockWork.push({
          invLedgerId: Number(logInfo.lastInsertRowid),
          pmc: rem.pmc,
          qtyDelta: rem.qtyDelta,
          title: `${rem.existing.parent_title}${rem.existing.variant_title ? ` (${rem.existing.variant_title})` : ''}`,
        });
      }
    }

    // 2. Apply updates & inserts
    const updItem = db.prepare(`
      UPDATE purchase_order_items
      SET ordered_qty = ?, received_qty = ?, remaining_qty = ?, unit_cost = ?, landed_unit_cost = ?, line_total = ?
      WHERE id = ? AND po_id = ?
    `);
    const insItem = db.prepare(`
      INSERT INTO purchase_order_items
        (po_id, store_id, product_cost_id, shopify_variant_id, sku, parent_title, variant_title, ordered_qty, received_qty, remaining_qty, unit_cost, landed_unit_cost, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const p of planned) {
      if (p.kind === 'update') {
        updItem.run(p.ordered_qty, p.received_qty, p.remaining_qty, p.unit_cost, p.landed_unit_cost, p.line_total, p.existingId, po.id);
      } else {
        insItem.run(
          po.id, sid, p.product_cost_id, p.shopify_variant_id, p.sku,
          p.parent_title, p.variant_title, p.ordered_qty, p.received_qty, p.remaining_qty,
          p.unit_cost, p.landed_unit_cost, p.line_total
        );
      }
      if (p.pmc) touchedPmcIds.add(p.pmc.id);

      if (p.qtyDelta !== 0) {
        if (p.pmc) {
          db.prepare("UPDATE product_master_costs SET inventory_qty = COALESCE(inventory_qty, 0) + ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?, updated_at = datetime('now') WHERE id = ?")
            .run(p.qtyDelta, p.qtyDelta, p.pmc.id);
        }
        const logInfo = db.prepare(`
          INSERT INTO inventory_ledger
            (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
          VALUES (?, ?, ?, ?, ?, 'PO_EDIT', ?, ?, 'po', ?, ?, 0, ?, ?)
        `).run(
          sid, p.pmc?.id || null, p.sku || '', p.parent_title, p.variant_title || '',
          p.qtyDelta, p.landed_unit_cost, String(po.id), po.po_number,
          `${p.kind === 'insert' ? 'Added line' : 'Qty adjusted'} during PO edit (${p.qtyDelta > 0 ? '+' : ''}${p.qtyDelta})`,
          updatedBy
        );
        stockWork.push({
          invLedgerId: Number(logInfo.lastInsertRowid),
          pmc: p.pmc,
          qtyDelta: p.qtyDelta,
          title: `${p.parent_title}${p.variant_title ? ` (${p.variant_title})` : ''}`,
        });
      }
    }

    // 3. Update PO header & migrate active PO payment ledger supplier if supplier changed
    db.prepare(`
      UPDATE purchase_orders
      SET supplier_id = ?, status = ?, order_date = ?, subtotal_cost = ?, landing_cost = ?, include_landing_in_supplier_bill = ?, total_cost = ?, billed_cost = ?, notes = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ? AND store_id = ?
    `).run(supplierId, nextStatus, orderDate, subtotal, landingCost, includeLandingInBill, totalCost, billedCost, notes, po.id, sid);

    if (supplierId !== po.supplier_id) {
      db.prepare(`
        UPDATE ledger_entries
        SET supplier_id = ?
        WHERE store_id = ? AND po_id = ? AND entry_type IN ('po_payment', 'supplier_advance') AND is_void = 0
      `).run(supplierId, sid, po.id);
    }

    // 4. Sync active FIFO SKU cost on all touched SKUs
    for (const pmcId of touchedPmcIds) {
      syncSkuFifoCost(sid, pmcId, 'po_edit_fifo');
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Propagate updated PO costs to Pending/unlocked orders automatically
  if (touchedPmcIds.size > 0) {
    triggerStoreCostHeal(sid);
  }

  // Post-commit: Optional Shopify Delta Push for changed lines
  const shopifyResults = { pushed: 0, failed: 0, errors: [] };
  if (pushToShopify && stockWork.length > 0) {
    for (const work of stockWork) {
      if (!work.pmc || !work.qtyDelta) continue;
      const res = await pushDeltaToShopifyAndLinkedPools(sid, work.pmc, work.qtyDelta);
      if (res.ok || res.partialOk) {
        shopifyResults.pushed++;
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 1, shopify_error = ? WHERE id = ?')
          .run(res.error || '', work.invLedgerId);
      } else {
        shopifyResults.failed++;
        shopifyResults.errors.push(`${work.title}: ${res.error}`);
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 0, shopify_error = ? WHERE id = ?')
          .run(res.error || 'Push failed', work.invLedgerId);
      }
    }
  }

  return {
    po: getPurchaseOrder(sid, po.id),
    adjustedLines: stockWork.length,
    shopifyResults,
  };
}

/**
 * Safely Reverse / Undo a Received or Partial PO (Unpaid & Unconsumed Only):
 * - Reverts received_qty & remaining_qty to 0
 * - Deducts stock back out of warehouse & logs PO_REVERSE in inventory_ledger
 * - Re-syncs active FIFO SKU costs & sets PO status='cancelled', billed_cost=0
 * - Optionally pushes negative delta back to Shopify
 */
async function reversePurchaseOrder(storeId, poId, payload = {}, actor = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const po = getPurchaseOrder(sid, poId);
  if (po.is_baseline) throw new Error('Baseline PO cannot be reversed');
  if (po.status === 'cancelled') throw new Error('PO is already cancelled');

  const paidAmount = Number(po.paid_amount) || 0;
  if (paidAmount > 0.01) {
    throw new Error(`Cannot undo ${po.po_number} because Rs. ${Math.round(paidAmount).toLocaleString()} is already paid. Void the payment in Ledger first.`);
  }

  const receivedLines = (po.items || []).filter(it => (Number(it.received_qty) || 0) > 0);
  if (receivedLines.length === 0) {
    return cancelPurchaseOrder(sid, poId);
  }

  for (const it of receivedLines) {
    const consumed = Math.max(0, (Number(it.received_qty) || 0) - (Number(it.remaining_qty) || 0));
    if (consumed > 0) {
      throw new Error(
        `Cannot undo ${po.po_number}: ${consumed} unit(s) of "${it.parent_title}${it.variant_title ? ` (${it.variant_title})` : ''}" were already consumed by dispatched orders. Use Edit PO instead.`
      );
    }
  }

  const pushToShopify = Boolean(payload.pushToShopify);
  const reason = (payload.reason || '').trim();
  const reverseWork = [];

  db.exec('BEGIN');
  try {
    for (const it of receivedLines) {
      const revQty = Number(it.received_qty) || 0;
      const pmc = it.product_cost_id
        ? db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(it.product_cost_id, sid)
        : null;

      db.prepare('UPDATE purchase_order_items SET received_qty = 0, remaining_qty = 0 WHERE id = ?').run(it.id);
      if (pmc) {
        db.prepare("UPDATE product_master_costs SET inventory_qty = COALESCE(inventory_qty, 0) - ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) - ?, updated_at = datetime('now') WHERE id = ?")
          .run(revQty, revQty, pmc.id);
        syncSkuFifoCost(sid, pmc.id, 'po_reverse_fifo');
      }
      const logInfo = db.prepare(`
        INSERT INTO inventory_ledger
          (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
        VALUES (?, ?, ?, ?, ?, 'PO_REVERSE', ?, ?, 'po', ?, ?, 0, ?, ?)
      `).run(
        sid, pmc?.id || null, it.sku || '', it.parent_title, it.variant_title || '',
        -revQty, it.landed_unit_cost || it.unit_cost || 0,
        String(po.id), po.po_number,
        reason || `Reversed & cancelled ${po.po_number}`,
        actor
      );
      reverseWork.push({
        invLedgerId: Number(logInfo.lastInsertRowid),
        pmc,
        qtyDelta: -revQty,
        title: `${it.parent_title}${it.variant_title ? ` (${it.variant_title})` : ''}`,
      });
    }

    const updatedNotes = [po.notes, `[Reversed by ${actor}${reason ? `: ${reason}` : ''}]`].filter(Boolean).join(' | ');
    db.prepare(`
      UPDATE purchase_orders
      SET status = 'cancelled', billed_cost = 0, notes = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ? AND store_id = ?
    `).run(updatedNotes, po.id, sid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (reverseWork.length > 0) {
    triggerStoreCostHeal(sid);
  }

  const shopifyResults = { pushed: 0, failed: 0, errors: [] };
  if (pushToShopify && reverseWork.length > 0) {
    for (const work of reverseWork) {
      if (!work.pmc || !work.qtyDelta) continue;
      const res = await pushDeltaToShopifyAndLinkedPools(sid, work.pmc, work.qtyDelta);
      if (res.ok || res.partialOk) {
        shopifyResults.pushed++;
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 1, shopify_error = ? WHERE id = ?')
          .run(res.error || '', work.invLedgerId);
      } else {
        shopifyResults.failed++;
        shopifyResults.errors.push(`${work.title}: ${res.error}`);
        db.prepare('UPDATE inventory_ledger SET shopify_pushed = 0, shopify_error = ? WHERE id = ?')
          .run(res.error || 'Push failed', work.invLedgerId);
      }
    }
  }

  return {
    po: getPurchaseOrder(sid, po.id),
    reversedLines: reverseWork.length,
    shopifyResults,
  };
}

function getBackorderDemands(storeId) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  return db.prepare(`
    SELECT id, shopify_variant_id, sku, parent_title, variant_title,
           COALESCE(variant_image_url, '') AS variant_image_url,
           COALESCE(inventory_qty, 0) AS inventory_qty,
           COALESCE(committed_qty, 0) AS committed_qty,
           COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) AS on_hand_qty,
           ABS(inventory_qty) AS needed_qty,
           COALESCE(NULLIF(unit_cost, 0), landed_cost, 0) AS suggested_cost,
           inventory_policy
    FROM product_master_costs
    WHERE store_id = ? AND COALESCE(inventory_qty, 0) < 0
      AND LOWER(COALESCE(status, 'active')) != 'archived'
      AND (TRIM(COALESCE(sku, '')) != '' OR TRIM(COALESCE(shopify_variant_id, '')) != '')
    ORDER BY inventory_qty ASC
    LIMIT 150
  `).all(sid);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. WAREHOUSE STOCK, ADJUSTMENTS, SUPPLIER RETURNS, CONTINUE SELLING & SHARED POOL
// ─────────────────────────────────────────────────────────────────────────────

function getWarehouseStock(storeId, search = '') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const q = (search || '').trim().toLowerCase();

  let sql = `
    SELECT p.id, p.store_id, p.shopify_variant_id, p.sku, p.parent_title, p.variant_title,
           COALESCE(p.variant_image_url, '') AS variant_image_url,
           COALESCE(p.inventory_qty, 0) AS inventory_qty,
           COALESCE(p.committed_qty, 0) AS committed_qty,
           COALESCE(p.on_hand_qty, COALESCE(p.inventory_qty, 0) + COALESCE(p.committed_qty, 0)) AS on_hand_qty,
           COALESCE(p.incoming_qty, 0) AS shopify_incoming_qty,
           COALESCE((
             SELECT SUM(MAX(0, COALESCE(i.ordered_qty, 0) - COALESCE(i.received_qty, 0)))
             FROM purchase_order_items i
             JOIN purchase_orders po ON po.id = i.po_id
             WHERE i.store_id = p.store_id AND i.product_cost_id = p.id AND po.status IN ('ordered', 'partial')
           ), 0) AS po_incoming_qty,
           COALESCE(p.unit_cost, 0) AS unit_cost,
           COALESCE(p.packaging_cost, 0) AS packaging_cost,
           COALESCE(NULLIF(p.landed_cost, 0), p.unit_cost, 0) AS avg_cost,
           COALESCE(p.selling_price, 0) AS selling_price,
           COALESCE(p.inventory_policy, 'deny') AS inventory_policy,
           COALESCE(p.shared_pool_key, '') AS shared_pool_key,
           p.status,
           COALESCE((
             SELECT COUNT(*) FROM purchase_order_items i
             JOIN purchase_orders po ON po.id = i.po_id
             WHERE i.store_id = p.store_id AND i.product_cost_id = p.id AND po.status != 'cancelled' AND COALESCE(i.remaining_qty, 0) > 0
           ), 0) AS open_batches,
           COALESCE((
             SELECT SUM(i.remaining_qty * COALESCE(NULLIF(i.landed_unit_cost, 0), i.unit_cost, 0))
             FROM purchase_order_items i
             JOIN purchase_orders po ON po.id = i.po_id
             WHERE i.store_id = p.store_id AND i.product_cost_id = p.id AND po.status != 'cancelled' AND COALESCE(i.remaining_qty, 0) > 0
           ), 0) AS fifo_batch_value,
           EXISTS (
             SELECT 1 FROM purchase_order_items poi
             JOIN purchase_orders po ON po.id = poi.po_id
             WHERE poi.store_id = p.store_id AND po.status != 'cancelled'
               AND (poi.product_cost_id = p.id OR (poi.sku IS NOT NULL AND poi.sku != '' AND poi.sku = p.sku))
           ) AS has_po
    FROM product_master_costs p
    WHERE p.store_id = ? AND LOWER(COALESCE(p.status, 'active')) != 'archived'
  `;
  const params = [sid];
  if (q) {
    sql += ' AND (LOWER(p.parent_title) LIKE ? OR LOWER(p.variant_title) LIKE ? OR LOWER(COALESCE(p.sku, \'\')) LIKE ? OR LOWER(COALESCE(p.shared_pool_key, \'\')) LIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY (CASE WHEN p.inventory_qty < 0 THEN 0 ELSE 1 END) ASC, p.parent_title ASC, p.variant_title ASC LIMIT 2500';

  const rows = db.prepare(sql).all(...params);
  // Batched open FIFO batches lookup so stock_value matches getExecutiveSummary() (physical on_hand capped against FIFO)
  const openBatches = db.prepare(`
    SELECT i.product_cost_id, i.remaining_qty, COALESCE(NULLIF(i.landed_unit_cost, 0), i.unit_cost, 0) AS rate
    FROM purchase_order_items i
    JOIN purchase_orders po ON po.id = i.po_id
    WHERE i.store_id = ? AND po.status != 'cancelled' AND COALESCE(i.remaining_qty, 0) > 0
    ORDER BY COALESCE(po.received_date, po.order_date) ASC, po.id ASC, i.id ASC
  `).all(sid);
  const batchesBySku = new Map();
  for (const b of openBatches) {
    if (!b.product_cost_id) continue;
    let list = batchesBySku.get(b.product_cost_id);
    if (!list) { list = []; batchesBySku.set(b.product_cost_id, list); }
    list.push(b);
  }

  return rows.map(r => {
    const incoming = Math.max(Number(r.po_incoming_qty) || 0, Number(r.shopify_incoming_qty) || 0);
    const onHand = Number(r.on_hand_qty) || 0;
    const unitRate = Number(r.unit_cost) || Number(r.avg_cost) || 0;
    let stockValue = 0;
    if (onHand > 0) {
      let left = onHand;
      const batches = batchesBySku.get(r.id) || [];
      for (const b of batches) {
        if (left <= 0) break;
        const take = Math.min(left, Number(b.remaining_qty) || 0);
        stockValue += take * (parseFloat(b.rate) || 0);
        left -= take;
      }
      if (left > 0) stockValue += left * unitRate;
    }
    return {
      ...r,
      committed_qty: Number(r.committed_qty) || 0,
      on_hand_qty: onHand,
      incoming_qty: incoming,
      stock_value: Math.round(stockValue),
    };
  });
}

async function recordManualStockAdjust(storeId, payload = {}, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const productCostId = Number(payload.product_cost_id);
  const qtyDelta = parseInt(payload.qty_delta, 10);
  const movementType = ['MANUAL_ADJUST', 'RETURN_RESTOCK', 'RETURN_DAMAGED'].includes(payload.movement_type)
    ? payload.movement_type
    : 'MANUAL_ADJUST';
  const notes = (payload.notes || '').trim();
  const pushToShopify = Boolean(payload.pushToShopify);

  if (!productCostId || !Number.isFinite(qtyDelta) || qtyDelta === 0) {
    throw new Error('Select a SKU and enter a non-zero quantity adjustment');
  }

  const pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(productCostId, sid);
  if (!pmc) throw new Error('SKU not found for this store');

  const newQty = (parseInt(pmc.inventory_qty, 10) || 0) + qtyDelta;
  let unitCost = parseFloat(pmc.landed_cost) || parseFloat(pmc.unit_cost) || 0;

  db.prepare("UPDATE product_master_costs SET inventory_qty = ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?, updated_at = datetime('now') WHERE id = ?")
    .run(newQty, qtyDelta, pmc.id);
  if (qtyDelta < 0) {
    const consumed = consumeFifoBatches(sid, pmc.id, Math.abs(qtyDelta));
    if (consumed.avgUnitCost > 0) unitCost = consumed.avgUnitCost;
  } else if (qtyDelta > 0) {
    restoreFifoBatch(sid, pmc.id, qtyDelta);
  }
  const invLog = db.prepare(`
    INSERT INTO inventory_ledger
      (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', '', 'Stock Adjust', 0, ?, ?)
  `).run(sid, pmc.id, pmc.sku || '', pmc.parent_title, pmc.variant_title || '', movementType, qtyDelta, unitCost, notes || 'Manual adjustment', createdBy);

  let shopifyResult = { ok: false, skipped: !pushToShopify };
  if (pushToShopify) {
    shopifyResult = await pushDeltaToShopifyAndLinkedPools(sid, pmc, qtyDelta);
    db.prepare('UPDATE inventory_ledger SET shopify_pushed = ?, shopify_error = ? WHERE id = ?')
      .run(shopifyResult.ok || shopifyResult.partialOk ? 1 : 0, shopifyResult.error || '', Number(invLog.lastInsertRowid));
  }

  return { newQty, shopifyResult };
}

/**
 * On-Demand Inventory Push to Shopify (Exact On-Hand):
 * Pushes exact ERP stock quantities (inventory_qty >= 0) to Shopify using GraphQL On-Hand set
 * (preserving pending Committed unfulfilled orders) + mirrors linked Shared Pool stores.
 * Supports single SKU, parent product batch, selected SKU IDs, or all SKUs from a PO.
 */
async function pushInventoryToShopify(storeId, payload = {}, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  let targetIds = [];

  if (payload.po_id) {
    const po = getPurchaseOrder(sid, payload.po_id);
    targetIds = [...new Set((po.items || []).map(i => Number(i.product_cost_id)).filter(Boolean))];
  } else if (Array.isArray(payload.product_cost_ids)) {
    targetIds = [...new Set(payload.product_cost_ids.map(Number).filter(Boolean))];
  } else if (payload.product_cost_id) {
    targetIds = [Number(payload.product_cost_id)].filter(Boolean);
  }

  if (targetIds.length === 0) {
    throw new Error('Select at least one SKU to push to Shopify');
  }
  if (targetIds.length > 250) {
    throw new Error('Maximum 250 SKUs can be pushed in one batch — select fewer products or filter by parent');
  }

  const placeholders = targetIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT * FROM product_master_costs
    WHERE store_id = ? AND id IN (${placeholders})
  `).all(sid, ...targetIds);

  if (rows.length === 0) {
    throw new Error('No matching SKUs found in this store');
  }

  const locationCache = new Map();
  let pushed = 0;
  let skippedNoVariant = 0;
  let failed = 0;
  const errors = [];
  const notesText = (payload.notes || '').trim();
  const refType = payload.po_id ? 'po' : 'manual';
  const refId = payload.po_id ? String(payload.po_id) : '';
  const refLabel = payload.ref_label || (payload.po_id ? `PO #${payload.po_id}` : 'Manual Shopify Push');

  const insLog = db.prepare(`
    INSERT INTO inventory_ledger
      (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, shopify_error, notes, created_by)
    VALUES (?, ?, ?, ?, ?, 'SHOPIFY_PUSH', 0, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const pmc of rows) {
    const label = `${pmc.parent_title}${pmc.variant_title ? ` (${pmc.variant_title})` : ''}`;
    if (!pmc.shopify_variant_id || !String(pmc.shopify_variant_id).trim()) {
      skippedNoVariant++;
      continue;
    }
    // Push exact ERP On-Hand (NOT Available) so Committed unfulfilled orders on Shopify stay 100% intact!
    const effectiveOnHand = pmc.on_hand_qty !== null && pmc.on_hand_qty !== undefined
      ? parseInt(pmc.on_hand_qty, 10)
      : ((parseInt(pmc.inventory_qty, 10) || 0) + (parseInt(pmc.committed_qty, 10) || 0));
    const targetQty = Math.max(0, effectiveOnHand || 0);
    const res = await pushExactOnHandToShopifyAndLinkedPools(sid, pmc, targetQty, locationCache);
    const ok = Boolean(res.ok || res.partialOk);
    if (ok) {
      pushed++;
    } else {
      failed++;
      errors.push(`${label}: ${res.error || 'Push failed'}`);
    }
    insLog.run(
      sid, pmc.id, pmc.sku || '', pmc.parent_title, pmc.variant_title || '',
      parseFloat(pmc.landed_cost) || parseFloat(pmc.unit_cost) || 0,
      refType, refId, refLabel,
      ok ? 1 : 0, ok ? (res.error || '') : (res.error || 'Push failed'),
      notesText || `Pushed Exact On-Hand = ${targetQty} to Shopify`,
      createdBy
    );
  }

  return {
    total: rows.length,
    pushed,
    skippedNoVariant,
    failed,
    errors: errors.slice(0, 10),
  };
}

/**
 * Returns exact open/unfulfilled ERP orders currently holding Committed stock
 * for one SKU (variant click) or multiple SKUs (parent product click).
 */
function getCommittedOrdersForSkus(storeId, options = {}) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const rawIds = Array.isArray(options.product_cost_ids)
    ? options.product_cost_ids
    : String(options.product_cost_ids || options.product_cost_id || '').split(',');
  const ids = [...new Set(rawIds.map(x => Number(String(x).trim())).filter(n => Number.isFinite(n) && n > 0))];
  const parentTitleFilter = String(options.parent_title || '').trim();

  let targetRows = [];
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    targetRows = db.prepare(`
      SELECT id, shopify_variant_id, sku, parent_title, variant_title,
             COALESCE(inventory_qty, 0) AS inventory_qty,
             COALESCE(committed_qty, 0) AS committed_qty,
             COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) AS on_hand_qty
      FROM product_master_costs
      WHERE store_id = ? AND id IN (${placeholders})
    `).all(sid, ...ids);
  } else if (parentTitleFilter) {
    targetRows = db.prepare(`
      SELECT id, shopify_variant_id, sku, parent_title, variant_title,
             COALESCE(inventory_qty, 0) AS inventory_qty,
             COALESCE(committed_qty, 0) AS committed_qty,
             COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) AS on_hand_qty
      FROM product_master_costs
      WHERE store_id = ? AND LOWER(TRIM(parent_title)) = LOWER(TRIM(?))
    `).all(sid, parentTitleFilter);
  }

  if (targetRows.length === 0) {
    return {
      title: parentTitleFilter || 'SKU',
      expectedCommitted: 0,
      matchedUnits: 0,
      orderCount: 0,
      orders: [],
    };
  }

  // When querying a parent product (multiple variants), restrict to variants that actually have committed_qty > 0
  // so 0-committed variants with legacy stale fulfillment_status don't pollute the popup.
  const committedOnlyRows = targetRows.filter(r => (Number(r.committed_qty) || 0) > 0);
  const effectiveTargetRows = targetRows.length > 1 && committedOnlyRows.length > 0 ? committedOnlyRows : targetRows;

  const varIdMap = new Map();
  const skuMap = new Map();
  const titleMap = new Map();
  let expectedCommitted = 0;

  for (const r of effectiveTargetRows) {
    expectedCommitted += Number(r.committed_qty) || 0;
    const rawVid = String(r.shopify_variant_id || '').trim();
    const numVid = rawVid.includes('/') ? rawVid.split('/').pop() : rawVid;
    if (numVid) varIdMap.set(numVid, r);
    const normSku = String(r.sku || '').trim().toLowerCase();
    if (normSku) skuMap.set(normSku, r);
    const pKey = String(r.parent_title || '').trim().toLowerCase();
    const vKey = String(r.variant_title || '').trim().toLowerCase();
    if (pKey) titleMap.set(`${pKey}|||${vKey}`, r);
  }

  // Scan ONLY truly open / pre-dispatch / unfulfilled orders (Pending or Confirmed, no tracking issued).
  // Dispatched orders (Booked, In Transit, Delivered, Returned, Return Received) and Cancelled orders are NEVER committed.
  const openOrders = db.prepare(`
    SELECT id, ref_number, shopify_order_id, customer_name, phone, city,
           COALESCE(NULLIF(price, 0), NULLIF(total_price, 0), 0) AS order_price,
           order_date, delivery_status, fulfillment_status, financial_status,
           courier, tracking_number, line_items
    FROM orders
    WHERE store_id = ?
      AND LOWER(COALESCE(delivery_status, 'pending')) IN ('', 'pending', 'confirmed')
      AND (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—'))
      AND LOWER(COALESCE(fulfillment_status, '')) NOT IN ('fulfilled', 'restocked')
      AND COALESCE(line_items, '') != ''
    ORDER BY (CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'confirmed' THEN 0 ELSE 1 END) ASC, order_date DESC, id DESC
    LIMIT 3000
  `).all(sid);

  const matchedOrders = [];
  let matchedUnits = 0;

  for (const ord of openOrders) {
    let items = [];
    try {
      items = JSON.parse(ord.line_items);
    } catch (_) {
      continue;
    }
    if (!Array.isArray(items) || items.length === 0) continue;

    let orderCommittedForTarget = 0;
    const matchedVariants = [];

    for (const li of items) {
      if (!li) continue;
      // Use fulfillable_quantity when Shopify provides it (exact unfulfilled count on partial orders!)
      const rawQty = li.fulfillable_quantity !== undefined && li.fulfillable_quantity !== null
        ? Number(li.fulfillable_quantity)
        : (li.current_quantity !== undefined && li.current_quantity !== null
            ? Number(li.current_quantity)
            : Number(li.quantity || 0));
      if (!Number.isFinite(rawQty) || rawQty <= 0) continue;

      const liVidRaw = String(li.variant_id || li.shopify_variant_id || '').trim();
      const liVid = liVidRaw.includes('/') ? liVidRaw.split('/').pop() : liVidRaw;
      const liSku = String(li.sku || '').trim().toLowerCase();
      const liTitle = String(li.title || li.name || '').trim().toLowerCase();
      const liVarTitle = (li.variant_title === 'Default Title' ? '' : String(li.variant_title || '')).trim().toLowerCase();

      const hit = (liVid && varIdMap.get(liVid))
        || (liSku && skuMap.get(liSku))
        || titleMap.get(`${liTitle}|||${liVarTitle}`);

      if (hit) {
        orderCommittedForTarget += rawQty;
        const vLabel = hit.variant_title || li.variant_title || 'Default';
        matchedVariants.push({
          sku: hit.sku || li.sku || '',
          variant_title: vLabel === 'Default Title' ? 'Default' : vLabel,
          qty: rawQty,
        });
      }
    }

    if (orderCommittedForTarget > 0) {
      matchedUnits += orderCommittedForTarget;
      matchedOrders.push({
        id: ord.id,
        ref_number: ord.ref_number || (ord.shopify_order_id ? `#${ord.shopify_order_id}` : `#${ord.id}`),
        shopify_order_id: ord.shopify_order_id || '',
        customer_name: ord.customer_name || 'Customer',
        phone: ord.phone || '',
        city: ord.city || '',
        order_date: ord.order_date || '',
        price: Math.round(Number(ord.order_price) || 0),
        delivery_status: ord.delivery_status || 'Pending',
        fulfillment_status: ord.fulfillment_status || 'unfulfilled',
        financial_status: ord.financial_status || '',
        courier: ord.courier || '',
        tracking_number: ord.tracking_number || '',
        committed_qty: orderCommittedForTarget,
        matched_variants: matchedVariants,
      });
    }
  }

  const labelTitle = targetRows.length === 1
    ? `${targetRows[0].parent_title}${targetRows[0].variant_title ? ` — ${targetRows[0].variant_title}` : ''}`
    : `${targetRows[0].parent_title} (${targetRows.length} variants)`;

  return {
    title: labelTitle,
    expectedCommitted,
    matchedUnits,
    orderCount: matchedOrders.length,
    orders: matchedOrders,
  };
}

/**
 * Supplier Defective Batch Return:
 * Reduces On Hand (-qty), logs inventory_ledger SUPPLIER_RETURN, and posts Supplier Credit in ledger_entries.
 */
async function recordSupplierReturn(storeId, payload = {}, createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const supplierId = Number(payload.supplier_id);
  const productCostId = payload.product_cost_id ? Number(payload.product_cost_id) : null;
  const qty = Math.abs(parseInt(payload.qty, 10) || 0);
  const unitCost = Math.max(0, parseFloat(payload.unit_cost) || 0);
  const entryDate = (payload.entry_date || '').trim() || todayPktDate();
  const notes = (payload.notes || '').trim();
  const pushToShopify = Boolean(payload.pushToShopify);

  if (!supplierId) throw new Error('Supplier is required');
  if (qty <= 0) throw new Error('Return quantity must be > 0');

  const supplier = db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND store_id = ?').get(supplierId, sid);
  if (!supplier) throw new Error('Supplier not found for this store');

  let pmc = null;
  if (productCostId) {
    pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(productCostId, sid);
  }
  // Default to factory unit_cost (exclude internal packaging_cost so supplier is never over-credited)
  const effectiveUnitCost = unitCost > 0 ? unitCost : (parseFloat(pmc?.unit_cost) || parseFloat(pmc?.landed_cost) || 0);
  const creditAmount = Math.round(qty * effectiveUnitCost * 100) / 100;
  if (creditAmount <= 0) throw new Error('Enter a valid unit cost (> 0) for supplier return credit');

  let invLedgerId = null;
  db.exec('BEGIN');
  try {
    if (pmc) {
      db.prepare("UPDATE product_master_costs SET inventory_qty = COALESCE(inventory_qty, 0) - ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) - ?, updated_at = datetime('now') WHERE id = ?")
        .run(qty, qty, pmc.id);
      consumeFifoBatches(sid, pmc.id, qty);
      const invInfo = db.prepare(`
        INSERT INTO inventory_ledger
          (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
        VALUES (?, ?, ?, ?, ?, 'SUPPLIER_RETURN', ?, ?, 'supplier', ?, ?, 0, ?, ?)
      `).run(sid, pmc.id, pmc.sku || '', pmc.parent_title, pmc.variant_title || '', -qty, effectiveUnitCost, String(supplier.id), supplier.name, notes || 'Returned defective stock to supplier', createdBy);
      invLedgerId = Number(invInfo.lastInsertRowid);
    }

    db.prepare(`
      INSERT INTO ledger_entries
        (store_id, entry_date, entry_type, direction, amount, account_id, supplier_id, po_id, ref_type, ref_id, ref_label, description, created_by)
      VALUES (?, ?, 'supplier_return', 'in', ?, NULL, ?, NULL, 'supplier_return', ?, ?, ?, ?)
    `).run(
      sid, entryDate, creditAmount, supplier.id,
      String(invLedgerId || ''), `${qty} pcs`,
      notes || `Returned ${qty} pcs (${pmc ? pmc.parent_title : 'Stock'}) to ${supplier.name}`,
      createdBy
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  let shopifyResult = { ok: false, skipped: !pushToShopify || !pmc };
  if (pushToShopify && pmc && invLedgerId) {
    shopifyResult = await pushDeltaToShopifyAndLinkedPools(sid, pmc, -qty);
    db.prepare('UPDATE inventory_ledger SET shopify_pushed = ?, shopify_error = ? WHERE id = ?')
      .run(shopifyResult.ok || shopifyResult.partialOk ? 1 : 0, shopifyResult.error || '', invLedgerId);
  }

  return { success: true, creditAmount, shopifyResult };
}

async function toggleContinueSelling(storeId, productCostId, enabled) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const pmc = db.prepare('SELECT * FROM product_master_costs WHERE id = ? AND store_id = ?').get(Number(productCostId), sid);
  if (!pmc) throw new Error('SKU not found for this store');
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(sid);
  if (!store) throw new Error('Store not found');

  const policy = enabled ? 'continue' : 'deny';
  const res = await updateShopifyInventoryPolicy(store, pmc.shopify_variant_id, policy);
  if (!res.ok) throw new Error(res.error);

  db.prepare("UPDATE product_master_costs SET inventory_policy = ?, updated_at = datetime('now') WHERE id = ?")
    .run(policy, pmc.id);
  return { ok: true, inventory_policy: policy };
}

function linkSharedPool(storeId, productCostId, poolKey = '') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const cleanKey = String(poolKey || '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 48);
  const upd = db.prepare("UPDATE product_master_costs SET shared_pool_key = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?")
    .run(cleanKey, Number(productCostId), sid);
  if (!upd.changes) throw new Error('SKU not found for this store');
  return { ok: true, shared_pool_key: cleanKey };
}

function listInventoryLedger(storeId, limit = 80) {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  return db.prepare(`
    SELECT * FROM inventory_ledger
    WHERE store_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(sid, Math.min(250, Number(limit) || 80));
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. FINANCIAL ACCOUNTS & UNIFIED NON-DELETABLE LEDGER + AUTO-POST HOOKS
// ─────────────────────────────────────────────────────────────────────────────

function saveAccount(storeId, payload = {}) {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;
  const name = (payload.name || '').trim();
  if (!name) throw new Error('Account name is required');
  const accountType = ['bank', 'cash', 'ad_wallet', 'mobile_wallet'].includes(payload.account_type)
    ? payload.account_type
    : 'bank';
  const openingBalance = parseFloat(payload.opening_balance) || 0;
  const isDefault = payload.is_default ? 1 : 0;
  const notes = (payload.notes || '').trim();

  if (isDefault) {
    db.prepare('UPDATE financial_accounts SET is_default = 0 WHERE store_id = ?').run(sid);
  }

  if (payload.id) {
    const upd = db.prepare(`
      UPDATE financial_accounts
      SET name = ?, account_type = ?, opening_balance = ?, is_default = ?, notes = ?
      WHERE id = ? AND store_id = ?
    `).run(name, accountType, openingBalance, isDefault, notes, Number(payload.id), sid);
    if (!upd.changes) throw new Error('Account not found for this store');
    return db.prepare('SELECT * FROM financial_accounts WHERE id = ?').get(Number(payload.id));
  }

  const info = db.prepare(`
    INSERT INTO financial_accounts (store_id, name, account_type, opening_balance, is_default, notes)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sid, name, accountType, openingBalance, isDefault, notes);
  return db.prepare('SELECT * FROM financial_accounts WHERE id = ?').get(Number(info.lastInsertRowid));
}

function listLedgerEntries(storeId, filters = {}) {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;
  const where = ['e.store_id = ?'];
  const params = [sid];

  if (!filters.includeVoid) where.push('e.is_void = 0');
  if (filters.account_id) { where.push('e.account_id = ?'); params.push(Number(filters.account_id)); }
  if (filters.supplier_id) { where.push('e.supplier_id = ?'); params.push(Number(filters.supplier_id)); }
  if (filters.entry_type && filters.entry_type !== 'all') { where.push('e.entry_type = ?'); params.push(filters.entry_type); }
  if (filters.startDate) { where.push('e.entry_date >= ?'); params.push(filters.startDate); }
  if (filters.endDate) { where.push('e.entry_date <= ?'); params.push(filters.endDate); }

  const limit = Math.min(300, parseInt(filters.limit, 10) || 120);
  return db.prepare(`
    SELECT
      e.*,
      a.name AS account_name,
      a.account_type,
      s.name AS supplier_name,
      po.po_number
    FROM ledger_entries e
    LEFT JOIN financial_accounts a ON a.id = e.account_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    LEFT JOIN purchase_orders po ON po.id = e.po_id
    WHERE ${where.join(' AND ')}
    ORDER BY e.entry_date DESC, e.id DESC
    LIMIT ?
  `).all(...params, limit);
}

/**
 * Records a financial ledger entry (supports single-sided payments/capital/drawings AND 2-sided transfers like Bank -> Ad Card).
 */
function recordLedgerEntry(storeId, payload = {}, createdBy = 'Admin') {
  ensureDefaultAccounts(storeId);
  const sid = Number(storeId) || 1;
  const entryType = (payload.entry_type || '').trim();
  const amount = Math.round((parseFloat(payload.amount) || 0) * 100) / 100;
  const entryDate = (payload.entry_date || '').trim() || todayPktDate();
  const description = (payload.description || '').trim();
  const refLabel = (payload.ref_label || '').trim();

  if (amount <= 0) throw new Error('Amount must be greater than 0');

  // 2-Sided Account Transfer (e.g., Bank -> Meta Ad Card, or Bank -> Cash Drawer)
  if (entryType === 'transfer') {
    const fromAccountId = Number(payload.from_account_id || payload.account_id);
    const toAccountId = Number(payload.to_account_id);
    if (!fromAccountId || !toAccountId || fromAccountId === toAccountId) {
      throw new Error('Select two different accounts (From & To) for a transfer');
    }
    const fromAcc = db.prepare('SELECT id, name FROM financial_accounts WHERE id = ? AND store_id = ?').get(fromAccountId, sid);
    const toAcc = db.prepare('SELECT id, name FROM financial_accounts WHERE id = ? AND store_id = ?').get(toAccountId, sid);
    if (!fromAcc || !toAcc) throw new Error('Invalid source or destination account');

    const transferRef = `TRF-${Date.now()}`;
    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO ledger_entries
          (store_id, entry_date, entry_type, direction, amount, account_id, ref_type, ref_id, ref_label, description, created_by)
        VALUES (?, ?, 'transfer_out', 'out', ?, ?, 'transfer', ?, ?, ?, ?)
      `).run(sid, entryDate, amount, fromAcc.id, transferRef, `To ${toAcc.name}`, description || `Transfer to ${toAcc.name}`, createdBy);

      db.prepare(`
        INSERT INTO ledger_entries
          (store_id, entry_date, entry_type, direction, amount, account_id, ref_type, ref_id, ref_label, description, created_by)
        VALUES (?, ?, 'transfer_in', 'in', ?, ?, 'transfer', ?, ?, ?, ?)
      `).run(sid, entryDate, amount, toAcc.id, transferRef, `From ${fromAcc.name}`, description || `Transfer from ${fromAcc.name}`, createdBy);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { success: true, transferRef };
  }

  const validTypes = ['po_payment', 'supplier_advance', 'capital_in', 'owner_drawing', 'cpr_deposit', 'expense', 'adjustment'];
  if (!validTypes.includes(entryType)) throw new Error(`Invalid entry type: ${entryType}`);

  const accountId = Number(payload.account_id) || getDefaultAccountId(sid, 'bank');
  if (!accountId) throw new Error('Select a Bank/Cash account');

  let direction = payload.direction;
  if (!['in', 'out'].includes(direction)) {
    direction = ['capital_in', 'cpr_deposit'].includes(entryType) ? 'in' : 'out';
  }

  const supplierId = payload.supplier_id ? Number(payload.supplier_id) : null;
  const poId = payload.po_id ? Number(payload.po_id) : null;

  let entryId = null;
  db.exec('BEGIN');
  try {
    let resolvedSupplierId = supplierId;
    let resolvedRefLabel = refLabel;
    if (poId) {
      const po = db.prepare('SELECT id, po_number, supplier_id FROM purchase_orders WHERE id = ? AND store_id = ?').get(poId, sid);
      if (!po) throw new Error('Purchase order not found for this store');
      if (!resolvedSupplierId && po.supplier_id) resolvedSupplierId = po.supplier_id;
      if (!resolvedRefLabel) resolvedRefLabel = po.po_number;
      // Strict symmetry with voidLedgerEntry: only outbound po_payment / supplier_advance updates po.paid_amount
      if (isPoPaymentEntry(entryType, direction)) {
        db.prepare("UPDATE purchase_orders SET paid_amount = COALESCE(paid_amount, 0) + ?, updated_at = datetime('now', '+5 hours') WHERE id = ?")
          .run(amount, po.id);
      }
    }

    const info = db.prepare(`
      INSERT INTO ledger_entries
        (store_id, entry_date, entry_type, direction, amount, account_id, supplier_id, po_id, ref_type, ref_id, ref_label, description, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sid, entryDate, entryType, direction, amount, accountId,
      resolvedSupplierId, poId,
      poId ? 'po' : (payload.ref_type || 'manual'),
      poId ? String(poId) : (payload.ref_id || ''),
      resolvedRefLabel,
      description || entryType.replace(/_/g, ' '),
      createdBy
    );
    entryId = Number(info.lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { success: true, id: entryId };
}

/**
 * Safe Non-Deletable Void (Audit Trail Protection):
 * Marks entry is_void = 1 (plus matching transfer pair if transfer) and reverses po.paid_amount if linked to a PO.
 */
function voidLedgerEntry(storeId, entryId, reason = '', createdBy = 'Admin') {
  ensurePoLedgerTables();
  const sid = Number(storeId) || 1;
  const entry = db.prepare('SELECT * FROM ledger_entries WHERE id = ? AND store_id = ?').get(Number(entryId), sid);
  if (!entry) throw new Error('Ledger entry not found for this store');
  if (entry.is_void) return { success: true, alreadyVoid: true };

  const voidReason = `${(reason || 'Voided by admin').trim()} (by ${createdBy})`;
  let restoredStock = false;

  db.exec('BEGIN');
  try {
    if (entry.ref_type === 'transfer' && entry.ref_id) {
      db.prepare('UPDATE ledger_entries SET is_void = 1, void_reason = ? WHERE store_id = ? AND ref_type = \'transfer\' AND ref_id = ?')
        .run(voidReason, sid, entry.ref_id);
    } else {
      db.prepare('UPDATE ledger_entries SET is_void = 1, void_reason = ? WHERE id = ?').run(voidReason, entry.id);
    }

    if (entry.po_id && isPoPaymentEntry(entry.entry_type, entry.direction)) {
      db.prepare("UPDATE purchase_orders SET paid_amount = MAX(0, COALESCE(paid_amount, 0) - ?), updated_at = datetime('now', '+5 hours') WHERE id = ? AND store_id = ?")
        .run(entry.amount, entry.po_id, sid);
    }

    // Reverse deducted warehouse stock & FIFO batch when a supplier_return ledger credit is voided
    if (entry.entry_type === 'supplier_return' && entry.ref_type === 'supplier_return' && entry.ref_id) {
      const invLog = db.prepare(
        "SELECT * FROM inventory_ledger WHERE id = ? AND store_id = ? AND movement_type = 'SUPPLIER_RETURN'"
      ).get(Number(entry.ref_id), sid);
      if (invLog && invLog.product_cost_id && (Number(invLog.qty_delta) || 0) < 0) {
        const restoreQty = Math.abs(Number(invLog.qty_delta));
        db.prepare(`
          UPDATE product_master_costs
          SET inventory_qty = COALESCE(inventory_qty, 0) + ?,
              on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?,
              updated_at = datetime('now')
          WHERE id = ? AND store_id = ?
        `).run(restoreQty, restoreQty, invLog.product_cost_id, sid);
        restoreFifoBatch(sid, invLog.product_cost_id, restoreQty);
        db.prepare(`
          INSERT INTO inventory_ledger
            (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
          VALUES (?, ?, ?, ?, ?, 'SUPPLIER_RETURN_VOID', ?, ?, 'ledger', ?, ?, 0, ?, ?)
        `).run(
          sid, invLog.product_cost_id, invLog.sku || '', invLog.parent_title || '', invLog.variant_title || '',
          restoreQty, Number(invLog.unit_cost) || 0, String(entry.id), invLog.ref_label || 'Supplier Return Void',
          `Stock restored on void: ${voidReason}`, createdBy
        );
        restoredStock = true;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (restoredStock) {
    triggerStoreCostHeal(sid);
  }
  return { success: true, restoredStock };
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. AUTOMATIC ZERO-EFFORT POSTING HOOKS (EXPENSES & CPR PAYOUTS)
// ─────────────────────────────────────────────────────────────────────────────

function autoPostExpenseToLedger(expense, createdBy = 'Admin') {
  if (!expense || !expense.id || !(parseFloat(expense.amount) > 0)) return;
  try {
    ensureDefaultAccounts(expense.store_id);
    const sid = Number(expense.store_id) || 1;
    const isCash = String(expense.payment_method || '').toLowerCase().includes('cash');
    const accountId = expense.account_id ? Number(expense.account_id) : getDefaultAccountId(sid, isCash ? 'cash' : 'bank');

    const existing = db.prepare("SELECT id FROM ledger_entries WHERE store_id = ? AND ref_type = 'manual_expense' AND ref_id = ? AND is_void = 0")
      .get(sid, String(expense.id));
    if (existing) {
      db.prepare('UPDATE ledger_entries SET entry_date = ?, amount = ?, account_id = ?, ref_label = ?, description = ? WHERE id = ?')
        .run(expense.expense_date || todayPktDate(), parseFloat(expense.amount) || 0, accountId, expense.category || 'Expense', expense.title || 'Expense', existing.id);
    } else {
      db.prepare(`
        INSERT INTO ledger_entries
          (store_id, entry_date, entry_type, direction, amount, account_id, ref_type, ref_id, ref_label, description, created_by)
        VALUES (?, ?, 'expense', 'out', ?, ?, 'manual_expense', ?, ?, ?, ?)
      `).run(sid, expense.expense_date || todayPktDate(), parseFloat(expense.amount) || 0, accountId, String(expense.id), expense.category || 'Expense', expense.title || 'Expense', createdBy);
    }
  } catch (err) {
    console.warn('[poLedgerService] autoPostExpenseToLedger warning:', err.message);
  }
}

function voidExpenseInLedger(expenseId, createdBy = 'Admin') {
  try {
    ensurePoLedgerTables();
    db.prepare("UPDATE ledger_entries SET is_void = 1, void_reason = ? WHERE ref_type = 'manual_expense' AND ref_id = ? AND is_void = 0")
      .run(`Expense deleted (by ${createdBy})`, String(expenseId));
  } catch (err) {
    console.warn('[poLedgerService] voidExpenseInLedger warning:', err.message);
  }
}

function autoPostCprToLedger(storeId, { courier, cpr, amount, settlementDate }, createdBy = 'Admin') {
  const cleanCpr = String(cpr || '').trim();
  const amt = Math.round((parseFloat(amount) || 0) * 100) / 100;
  if (!cleanCpr) return;
  try {
    ensureDefaultAccounts(storeId);
    const sid = Number(storeId) || 1;
    const accountId = getDefaultAccountId(sid, 'bank');
    const refId = `${courier || 'Courier'}:${cleanCpr}`;
    const desc = `${courier || 'Courier'} COD Settlement (${cleanCpr})`;
    const dateStr = (settlementDate || '').slice(0, 10) || todayPktDate();

    const existing = db.prepare(
      "SELECT id FROM ledger_entries WHERE store_id = ? AND ref_type = 'cpr_settlement' AND (ref_id = ? OR ref_label = ?) AND is_void = 0 ORDER BY id DESC LIMIT 1"
    ).get(sid, refId, cleanCpr);

    if (amt <= 0) {
      if (existing) {
        db.prepare("UPDATE ledger_entries SET is_void = 1, void_reason = ? WHERE id = ?")
          .run(`Net settlement <= 0 (by ${createdBy})`, existing.id);
      }
      return;
    }

    if (existing) {
      db.prepare('UPDATE ledger_entries SET entry_date = ?, amount = ?, ref_id = ?, description = ? WHERE id = ?')
        .run(dateStr, amt, refId, desc, existing.id);
    } else {
      db.prepare(`
        INSERT INTO ledger_entries
          (store_id, entry_date, entry_type, direction, amount, account_id, ref_type, ref_id, ref_label, description, created_by)
        VALUES (?, ?, 'cpr_deposit', 'in', ?, ?, 'cpr_settlement', ?, ?, ?, ?)
      `).run(sid, dateStr, amt, accountId, refId, cleanCpr, desc, createdBy);
    }
  } catch (err) {
    console.warn('[poLedgerService] autoPostCprToLedger warning:', err.message);
  }
}

function voidCprInLedger(storeId, { courier, cpr }, createdBy = 'Admin') {
  const cleanCpr = String(cpr || '').trim();
  if (!cleanCpr) return;
  try {
    ensurePoLedgerTables();
    const sid = Number(storeId) || 1;
    const refId = `${courier || 'Courier'}:${cleanCpr}`;
    db.prepare(`
      UPDATE ledger_entries
      SET is_void = 1, void_reason = ?
      WHERE store_id = ? AND ref_type = 'cpr_settlement' AND (ref_id = ? OR ref_label = ?) AND is_void = 0
    `).run(`Reconciliation undone (by ${createdBy})`, sid, refId, cleanCpr);
  } catch (err) {
    console.warn('[poLedgerService] voidCprInLedger warning:', err.message);
  }
}

/**
 * Strict line-item Master SKU lookup: 1. SKU -> 2. Shopify Variant ID -> 3. Explicit Alias.
 */
function resolveOrderLineItemMasterCost(storeId, item) {
  const sid = Number(storeId) || 1;
  const variantId = item?.variant_id ? String(item.variant_id).trim() : '';
  const numericVariantId = variantId.includes('/') ? variantId.split('/').pop() : variantId;
  const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
  const sku = item?.sku ? String(item.sku).trim() : '';
  const pName = item?.title ? String(item.title).trim() : '';
  const vName = item?.variant_title ? String(item.variant_title).trim() : '';

  const qSku = sku || '__NONE__';
  const qVar1 = numericVariantId || '__NONE__';
  const qVar2 = gidVariantId || '__NONE__';

  let pmc = db.prepare(`
    SELECT * FROM product_master_costs
    WHERE store_id = ?
      AND (
        (sku != '' AND LOWER(TRIM(sku)) = LOWER(?))
        OR shopify_variant_id = ?
        OR shopify_variant_id = ?
      )
    ORDER BY (CASE WHEN (sku != '' AND LOWER(TRIM(sku)) = LOWER(?)) THEN 0 ELSE 1 END) ASC,
             (CASE WHEN COALESCE(landed_cost, 0) > 0 THEN 0 ELSE 1 END) ASC
    LIMIT 1
  `).get(sid, qSku, qVar1, qVar2, qSku);

  if ((!pmc || (pmc.landed_cost || 0) <= 0) && pName) {
    try {
      const aliasTarget = db.prepare(`
        SELECT pmc.*
        FROM product_aliases pa
        JOIN product_master_costs pmc ON (
          pmc.id = pa.target_master_cost_id
          OR (pa.target_sku IS NOT NULL AND pa.target_sku != '' AND LOWER(TRIM(pmc.sku)) = LOWER(TRIM(pa.target_sku)) AND pmc.store_id = pa.store_id)
          OR (pa.target_variant_id IS NOT NULL AND pa.target_variant_id != '' AND pmc.shopify_variant_id = pa.target_variant_id AND pmc.store_id = pa.store_id)
        )
        WHERE pa.store_id = ?
          AND (
            (LOWER(pa.alias_title) = ? AND (LOWER(pa.alias_variant) = ? OR pa.alias_variant = ''))
            OR LOWER(pa.alias_title) = ?
            OR LOWER(pa.alias_title) = ?
          )
        LIMIT 1
      `).get(sid, pName.toLowerCase(), vName.toLowerCase(), `${pName} - ${vName}`.toLowerCase(), pName.toLowerCase());
      if (aliasTarget) pmc = aliasTarget;
    } catch (_) {}
  }

  return pmc || null;
}

/**
 * Safely parses order line_items JSON, with fallback parsing of legacy product_titles ("Title - Variant (xQty)")
 * so freshly polled or legacy orders with line_items=NULL still get FIFO deduction & return restoration.
 */
function parseOrderItemsWithFallback(order) {
  let items = [];
  if (order?.line_items) {
    try {
      const parsed = typeof order.line_items === 'string' ? JSON.parse(order.line_items) : order.line_items;
      if (Array.isArray(parsed) && parsed.length > 0) items = parsed;
    } catch (_) {}
  }
  if (items.length === 0 && order?.product_titles) {
    const regex = /(.*?)\s\(x(\d+)\)(?:,\s|$)/g;
    let match;
    while ((match = regex.exec(String(order.product_titles))) !== null) {
      const fullName = match[1].trim();
      const qty = parseInt(match[2], 10) || 1;
      const parts = fullName.split(' - ');
      items.push({
        title: parts[0].trim(),
        variant_title: parts.length > 1 ? parts.slice(1).join(' - ').trim() : '',
        quantity: qty,
        sku: '',
        variant_id: '',
      });
    }
  }
  return items;
}

/**
 * Automates FIFO batch consumption when an order is booked / dispatched:
 * - Strictly idempotent (never double-consumes the same order)
 * - Consumes remaining_qty from oldest open PO batch(es) if open batches exist
 * - Includes packaging_cost in locked CGS (matching product_master_costs.landed_cost = unit_cost + packaging_cost)
 * - Locks exact FIFO CGS onto orders.cost & rolls product_master_costs.landed_cost forward when a batch empties
 */
function allocateOrderFifoOnDispatch(orderId, actor = 'System') {
  ensurePoLedgerTables();
  const oid = Number(orderId);
  if (!oid) return { skipped: true };

  const order = db.prepare('SELECT id, store_id, ref_number, tracking_number, line_items, product_titles, delivery_status, cost, cost_locked FROM orders WHERE id = ?').get(oid);
  if (!order) return { skipped: true };

  const sid = Number(order.store_id) || 1;
  const items = parseOrderItemsWithFallback(order);
  if (!Array.isArray(items) || items.length === 0) return { skipped: true };

  // Idempotency check: count net active ORDER_DISPATCH entries for this order
  const netState = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN movement_type = 'ORDER_DISPATCH' THEN 1 ELSE 0 END), 0) AS dispatches,
      COALESCE(SUM(CASE WHEN movement_type = 'ORDER_CANCEL_RESTORE' THEN 1 ELSE 0 END), 0) AS cancels
    FROM inventory_ledger
    WHERE store_id = ? AND ref_type = 'order_dispatch' AND ref_id = ?
  `).get(sid, String(oid));
  if ((netState?.dispatches || 0) > (netState?.cancels || 0)) {
    return { skipped: true, reason: 'Already allocated' };
  }

  let totalFifoCost = 0;
  let totalPkg = 0;
  let allVerified = true;
  let allocatedLines = 0;
  const refLabel = order.ref_number || order.tracking_number || `#${oid}`;

  db.exec('BEGIN');
  try {
    const insLog = db.prepare(`
      INSERT INTO inventory_ledger
        (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'ORDER_DISPATCH', ?, ?, 'order_dispatch', ?, ?, 1, ?, ?)
    `);

    for (const item of items) {
      const qty = Math.abs(parseInt(item.current_quantity !== undefined ? item.current_quantity : item.quantity, 10) || 0);
      if (qty <= 0) continue;

      const pmc = resolveOrderLineItemMasterCost(sid, item);
      if (!pmc) {
        allVerified = false;
        continue;
      }

      const openRemRow = db.prepare(`
        SELECT COALESCE(SUM(i.remaining_qty), 0) AS rem
        FROM purchase_order_items i
        JOIN purchase_orders po ON po.id = i.po_id
        WHERE i.store_id = ? AND i.product_cost_id = ? AND COALESCE(i.remaining_qty, 0) > 0 AND po.status != 'cancelled'
      `).get(sid, pmc.id);

      const unitPkg = parseFloat(pmc.packaging_cost) || 0;
      const linePkg = unitPkg * qty;
      let lineLanded = 0;
      let lineAvgUnit = parseFloat(pmc.unit_cost) || Math.max(0, (parseFloat(pmc.landed_cost) || 0) - unitPkg);
      if ((openRemRow?.rem || 0) > 0) {
        const consumed = consumeFifoBatches(sid, pmc.id, qty);
        lineAvgUnit = consumed.avgUnitCost || lineAvgUnit;
        // Bug #1 Fix: Always include packaging_cost in locked CGS alongside FIFO unit landed cost
        lineLanded = consumed.totalCost + linePkg;
      } else {
        const effectiveLandedUnit = Math.max(parseFloat(pmc.landed_cost) || 0, lineAvgUnit + unitPkg);
        lineLanded = effectiveLandedUnit * qty;
      }

      if (lineLanded <= 0) {
        allVerified = false;
      } else {
        totalFifoCost += lineLanded;
        totalPkg += linePkg;
      }

      // Keep On-Hand & Committed in lockstep when an order leaves shelf on courier dispatch
      db.prepare(`
        UPDATE product_master_costs
        SET committed_qty = MAX(0, COALESCE(committed_qty, 0) - ?),
            on_hand_qty = MAX(0, COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) - ?),
            updated_at = datetime('now')
        WHERE id = ? AND store_id = ?
      `).run(qty, qty, pmc.id, sid);

      insLog.run(
        sid, pmc.id, pmc.sku || item.sku || '', pmc.parent_title, pmc.variant_title || '',
        -qty, lineAvgUnit, String(oid), refLabel,
        `Booked / dispatched order ${refLabel}`, actor
      );
      allocatedLines++;
    }

    if (allocatedLines > 0 && allVerified && totalFifoCost > 0 && !order.cost_locked) {
      db.prepare('UPDATE orders SET cost = ?, packaging_cost = ?, cost_locked = 1 WHERE id = ?')
        .run(Math.round(totalFifoCost * 100) / 100, Math.round(totalPkg * 100) / 100, oid);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { allocated: true, allocatedLines, totalFifoCost: Math.round(totalFifoCost * 100) / 100 };
}

/**
 * Reverses FIFO batch allocation when an already-booked order's booking is cancelled before dispatch,
 * or when the order itself is cancelled in Shopify.
 * Bug #5 Fix: Preserves `on_hand_qty = inventory_qty + committed_qty` invariant:
 * - Order Cancelled -> restores Available (`inventory_qty`) + `on_hand_qty`
 * - Courier Booking Reverted to Pending (order still open) -> restores `committed_qty` + `on_hand_qty`
 */
function reverseOrderFifoOnCancel(orderId, actor = 'System') {
  ensurePoLedgerTables();
  const oid = Number(orderId);
  if (!oid) return { skipped: true };

  const order = db.prepare('SELECT id, store_id, ref_number, delivery_status FROM orders WHERE id = ?').get(oid);
  if (!order) return { skipped: true };

  const sid = Number(order.store_id) || 1;
  const rows = db.prepare(`
    SELECT product_cost_id, sku, parent_title, variant_title, unit_cost,
           SUM(CASE WHEN movement_type = 'ORDER_DISPATCH' THEN ABS(qty_delta)
                    WHEN movement_type = 'ORDER_CANCEL_RESTORE' THEN -ABS(qty_delta)
                    ELSE 0 END) AS net_qty
    FROM inventory_ledger
    WHERE store_id = ? AND ref_type = 'order_dispatch' AND ref_id = ? AND product_cost_id IS NOT NULL
    GROUP BY product_cost_id
    HAVING net_qty > 0
  `).all(sid, String(oid));

  if (rows.length === 0) return { skipped: true };

  const isOrderCancelled = String(order.delivery_status || '').trim().toLowerCase() === 'cancelled';

  db.exec('BEGIN');
  try {
    const insLog = db.prepare(`
      INSERT INTO inventory_ledger
        (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'ORDER_CANCEL_RESTORE', ?, ?, 'order_dispatch', ?, ?, 1, ?, ?)
    `);
    for (const r of rows) {
      restoreFifoBatch(sid, r.product_cost_id, r.net_qty);
      if (isOrderCancelled) {
        db.prepare(`
          UPDATE product_master_costs
          SET inventory_qty = COALESCE(inventory_qty, 0) + ?,
              on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?,
              updated_at = datetime('now')
          WHERE id = ? AND store_id = ?
        `).run(r.net_qty, r.net_qty, r.product_cost_id, sid);
      } else {
        db.prepare(`
          UPDATE product_master_costs
          SET committed_qty = COALESCE(committed_qty, 0) + ?,
              on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?,
              updated_at = datetime('now')
          WHERE id = ? AND store_id = ?
        `).run(r.net_qty, r.net_qty, r.product_cost_id, sid);
      }
      insLog.run(
        sid, r.product_cost_id, r.sku || '', r.parent_title, r.variant_title || '',
        r.net_qty, r.unit_cost || 0, String(oid), order.ref_number || `#${oid}`,
        `${isOrderCancelled ? 'Order cancelled' : 'Booking cancelled'} on ${order.ref_number || `#${oid}`}`, actor
      );
    }
    db.prepare('UPDATE orders SET cost_locked = 0 WHERE id = ?').run(oid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { reversed: true, lines: rows.length };
}

/**
 * Restores stock to FIFO batches & inventory_qty when ReturnsManager scans Return Received (Good).
 */
function restoreOrderFifoOnReturn(storeId, order, specificItems = null, actor = 'System', partialRefKey = '') {
  ensurePoLedgerTables();
  if (!order || !order.id) return { skipped: true };
  const sid = Number(storeId || order.store_id) || 1;
  const refType = specificItems ? 'order_partial_return' : 'order_return';
  const refId = specificItems && partialRefKey ? `${order.id}:${partialRefKey}` : String(order.id);

  const already = db.prepare(`
    SELECT id FROM inventory_ledger
    WHERE store_id = ? AND ref_type = ? AND ref_id = ? AND movement_type = 'RETURN_RESTOCK'
    LIMIT 1
  `).get(sid, refType, refId);
  if (already) return { skipped: true, reason: 'Already restocked in FIFO ledger' };

  const items = Array.isArray(specificItems) ? specificItems : parseOrderItemsWithFallback(order);
  if (!Array.isArray(items) || items.length === 0) return { skipped: true };

  let restoredLines = 0;
  db.exec('BEGIN');
  try {
    const insLog = db.prepare(`
      INSERT INTO inventory_ledger
        (store_id, product_cost_id, sku, parent_title, variant_title, movement_type, qty_delta, unit_cost, ref_type, ref_id, ref_label, shopify_pushed, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'RETURN_RESTOCK', ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    for (const item of items) {
      const qty = Math.abs(parseInt(item.current_quantity !== undefined ? item.current_quantity : item.quantity, 10) || 0);
      if (qty <= 0) continue;

      const pmc = resolveOrderLineItemMasterCost(sid, item);
      if (!pmc) continue;

      db.prepare("UPDATE product_master_costs SET inventory_qty = COALESCE(inventory_qty, 0) + ?, on_hand_qty = COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) + ?, updated_at = datetime('now') WHERE id = ?")
        .run(qty, qty, pmc.id);
      restoreFifoBatch(sid, pmc.id, qty);

      insLog.run(
        sid, pmc.id, pmc.sku || item.sku || '', pmc.parent_title, pmc.variant_title || '',
        qty, parseFloat(pmc.landed_cost) || 0,
        refType, refId, order.ref_number || order.tracking_number || `#${order.id}`,
        `Return Received restock (${order.ref_number || order.tracking_number || order.id})`,
        actor
      );
      restoredLines++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { restored: true, restoredLines };
}

module.exports = {
  ensurePoLedgerTables,
  ensureDefaultAccounts,
  resolveOrderLineItemMasterCost,
  allocateOrderFifoOnDispatch,
  reverseOrderFifoOnCancel,
  restoreOrderFifoOnReturn,
  getActiveFifoUnitCost,
  syncSkuFifoCost,
  consumeFifoBatches,
  restoreFifoBatch,
  getExecutiveSummary,
  listSuppliers,
  saveSupplier,
  getSupplierStatement,
  listPurchaseOrders,
  getPurchaseOrder,
  createBaselinePo,
  createPurchaseOrder,
  updatePurchaseOrder,
  receivePurchaseOrder,
  cancelPurchaseOrder,
  reversePurchaseOrder,
  getBackorderDemands,
  getWarehouseStock,
  recordManualStockAdjust,
  pushInventoryToShopify,
  getCommittedOrdersForSkus,
  recordSupplierReturn,
  toggleContinueSelling,
  linkSharedPool,
  listInventoryLedger,
  listAccounts,
  saveAccount,
  listLedgerEntries,
  recordLedgerEntry,
  voidLedgerEntry,
  autoPostExpenseToLedger,
  voidExpenseInLedger,
  autoPostCprToLedger,
  voidCprInLedger,
};
