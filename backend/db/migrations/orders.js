/**
 * db/migrations/orders.js
 *
 * Core / Orders migrations and seeds.
 * Exports an array of migrations (SQL strings or functions).
 */

module.exports = [
  // 1. CREATE stores TABLE
  `CREATE TABLE IF NOT EXISTS stores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_domain TEXT UNIQUE NOT NULL,
    store_name TEXT NOT NULL DEFAULT 'My Store',
    access_token TEXT NOT NULL,
    shopify_client_id TEXT,
    postex_token TEXT,
    instaworld_key TEXT,
    instaworld_key_backup TEXT,
    postex_track_url TEXT DEFAULT 'https://api.postex.pk/services/integration/api/order/v1/track-order/',
    instaworld_track_url TEXT DEFAULT 'https://one-be.instaworld.pk/logistics/v1/trackShipment',
    last_synced_at TEXT,
    sync_start_date TEXT,
    sync_status TEXT DEFAULT 'idle',
    sync_progress TEXT,
    sync_total INTEGER DEFAULT 0,
    sync_processed INTEGER DEFAULT 0,
    meta_ad_account_id TEXT,
    meta_access_token TEXT,
    google_maps_key TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 2. CREATE orders TABLE
  `CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    shopify_order_id TEXT NOT NULL,
    ref_number TEXT,
    customer_name TEXT,
    order_date TEXT,
    phone TEXT,
    address TEXT,
    city TEXT,
    price REAL,
    tracking_number TEXT,
    items_count INTEGER,
    notes TEXT,
    product_titles TEXT,
    line_items TEXT, -- Store JSON data of items (title, qty, price, image)
    delivery_status TEXT DEFAULT 'Pending',
    payment_status TEXT DEFAULT 'Pending',
    postex_weight REAL DEFAULT 0.5,
    courier TEXT,
    cost REAL DEFAULT 0,
    packaging_cost REAL DEFAULT 0,
    courier_fee REAL DEFAULT 0,
    shipping_fee REAL DEFAULT 0,
    payment_ref TEXT,
    paid_amount REAL DEFAULT 0,
    payment_date TEXT,
    return_status TEXT,
    hold_reason TEXT,
    status_date TEXT,
    created_timestamp TEXT DEFAULT (datetime('now')),
    order_source TEXT DEFAULT 'Direct / Web',
    cost_locked INTEGER DEFAULT 0,
    courier_fee_locked INTEGER DEFAULT 0,
    confirmation_token TEXT,
    cs_notes TEXT,
    discount_amount REAL DEFAULT 0,
    wa_verification_status TEXT DEFAULT 'Pending',
    wa_message_id TEXT,
    wa_interaction_logs TEXT DEFAULT '[]',
    address_quality_score INTEGER DEFAULT 100,
    tracking_slug TEXT,
    customer_gps_lat REAL,
    customer_gps_lng REAL,
    customer_dispatch_instructions TEXT,
    rescue_submitted_at TEXT,
    courier_ticket_id TEXT,
    financial_status TEXT DEFAULT 'pending',
    fulfillment_status TEXT DEFAULT 'unfulfilled',
    total_price REAL DEFAULT 0,
    tenant_id TEXT DEFAULT 'default',
    tracking_history TEXT DEFAULT NULL,
    tags TEXT
  );`,

  // 3. CREATE products TABLE
  `CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    shopify_product_id TEXT,
    shopify_variant_id TEXT,
    sku TEXT,
    title TEXT,
    image_url TEXT,
    price REAL,
    inventory_qty INTEGER DEFAULT 0,
    inventory_policy TEXT DEFAULT 'deny',
    product_url TEXT DEFAULT '',
    status TEXT DEFAULT 'active',
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(store_id, shopify_variant_id)
  );`,

  // 4. CREATE blacklist TABLE
  `CREATE TABLE IF NOT EXISTS blacklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT UNIQUE NOT NULL,
    reason TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 5. CREATE watchdog_results TABLE
  `CREATE TABLE IF NOT EXISTS watchdog_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    tracking_number TEXT NOT NULL,
    request_time TEXT,
    latest_status TEXT,
    verdict TEXT,
    duration TEXT,
    evidence TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(store_id, tracking_number)
  );`,

  // 6. CREATE users TABLE
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff',
    can_override_erp_status INTEGER DEFAULT 0,
    email TEXT,
    allowed_stores TEXT DEFAULT '[]',
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 7. CREATE system_logs TABLE & INDEXES
  `CREATE TABLE IF NOT EXISTS system_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL DEFAULT 'INFO',
    message TEXT NOT NULL,
    module TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );`,
  `CREATE INDEX IF NOT EXISTS idx_syslogs_level ON system_logs(level);`,
  `CREATE INDEX IF NOT EXISTS idx_syslogs_created ON system_logs(created_at DESC);`,

  // 8. CREATE product_master_costs TABLE & INDEXES
  `CREATE TABLE IF NOT EXISTS product_master_costs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    shopify_variant_id TEXT,
    parent_title TEXT NOT NULL,
    variant_title TEXT NOT NULL DEFAULT '',
    sku TEXT,
    unit_cost REAL DEFAULT 0,
    previous_unit_cost REAL DEFAULT 0,
    packaging_cost REAL DEFAULT 0,
    landed_cost REAL DEFAULT 0,
    inventory_qty INTEGER DEFAULT 0,
    shopify_cost REAL DEFAULT 0,
    selling_price REAL DEFAULT 0,
    variant_image_url TEXT DEFAULT NULL,
    status TEXT DEFAULT 'active',
    inventory_policy TEXT DEFAULT 'deny',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(store_id, parent_title, variant_title)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_master_variant_id ON product_master_costs(shopify_variant_id);`,

  // 9. CREATE courier_cities TABLE
  `CREATE TABLE IF NOT EXISTS courier_cities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    courier TEXT,
    city_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(courier, city_name)
  );`,

  // 10. CREATE city_mappings TABLE
  `CREATE TABLE IF NOT EXISTS city_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_input TEXT NOT NULL UNIQUE,
    corrected_name TEXT NOT NULL,
    usage_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 11. CREATE role_permissions TABLE
  `CREATE TABLE IF NOT EXISTS role_permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role_name TEXT NOT NULL,
    page_id TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );`,

  // 12. CREATE order_history TABLE
  `CREATE TABLE IF NOT EXISTS order_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id INTEGER,
    change_type TEXT,
    old_value TEXT,
    new_value TEXT,
    created_at TEXT DEFAULT (datetime('now', '+5 hours'))
  );`,

  // 13. CREATE audit_logs TABLE
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER,
    order_id INTEGER,
    user_id INTEGER,
    action TEXT,
    details TEXT,
    snapshot TEXT,
    level TEXT DEFAULT 'INFO',
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 14. CREATE sync_audit TABLE
  `CREATE TABLE IF NOT EXISTS sync_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tracking_number TEXT,
    message TEXT NOT NULL,
    timestamp DATETIME DEFAULT (datetime('now')),
    store_id INTEGER,
    level TEXT DEFAULT 'INFO'
  );`,
  `CREATE INDEX IF NOT EXISTS idx_sync_audit_store ON sync_audit(store_id);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_audit_level ON sync_audit(level);`,

  // 15. CREATE saved_views TABLE
  `CREATE TABLE IF NOT EXISTS saved_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    view_name TEXT NOT NULL,
    view_type TEXT DEFAULT 'orders',
    column_config TEXT NOT NULL,
    is_locked INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  // 16. CREATE user_preferences TABLE
  `CREATE TABLE IF NOT EXISTS user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    store_id INTEGER NOT NULL,
    pref_key TEXT NOT NULL,
    pref_value TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  );`,

  // 13. INDEXES ON orders
  `CREATE INDEX IF NOT EXISTS idx_orders_store_id ON orders(store_id);`,
  `CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(phone);`,
  `CREATE INDEX IF NOT EXISTS idx_orders_order_date ON orders(order_date);`,
  `CREATE INDEX IF NOT EXISTS idx_orders_tenant ON orders(tenant_id);`,
  `CREATE INDEX IF NOT EXISTS idx_orders_phone_last10 ON orders(SUBSTR(phone, -10));`,
  `CREATE INDEX IF NOT EXISTS idx_orders_shopify_order_id ON orders(shopify_order_id);`,

  // 14. Idempotent Schema Alterations (Try-catch wrapper)
  (db) => {
    // Auto-fix role_permissions table if it was created with legacy columns
    try {
      const info = db.prepare("PRAGMA table_info(role_permissions)").all();
      const hasLegacyRole = info.some(col => col.name === 'role');
      if (hasLegacyRole) {
        console.log("⚠️ Legacy role_permissions table schema detected. Dropping and recreating table to match backend API schema.");
        db.exec("DROP TABLE role_permissions");
        db.exec(`CREATE TABLE role_permissions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          role_name TEXT NOT NULL,
          page_id TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );`);
      }
    } catch (e) {
      // Ignore if table does not exist
    }

    const alters = [
      "ALTER TABLE stores ADD COLUMN sync_total INTEGER DEFAULT 0",
      "ALTER TABLE stores ADD COLUMN sync_processed INTEGER DEFAULT 0",
      "ALTER TABLE users ADD COLUMN email TEXT",
      "ALTER TABLE audit_logs ADD COLUMN snapshot TEXT",
      "ALTER TABLE orders ADD COLUMN cost_locked INTEGER DEFAULT 0",
      "ALTER TABLE orders ADD COLUMN courier_fee_locked INTEGER DEFAULT 0",
      "ALTER TABLE orders ADD COLUMN packaging_cost REAL DEFAULT 0",
      "ALTER TABLE product_master_costs ADD COLUMN previous_unit_cost REAL DEFAULT 0",
      "ALTER TABLE sync_audit ADD COLUMN store_id INTEGER",
      "ALTER TABLE sync_audit ADD COLUMN level TEXT DEFAULT 'INFO'",
      "ALTER TABLE sync_audit ADD COLUMN tracking_number TEXT",
      "ALTER TABLE stores ADD COLUMN meta_ad_account_id TEXT",
      "ALTER TABLE stores ADD COLUMN meta_access_token TEXT",
      "ALTER TABLE stores ADD COLUMN instaworld_key_3 TEXT",
      "ALTER TABLE stores ADD COLUMN gas_proxy_url TEXT",
      "ALTER TABLE orders ADD COLUMN confirmation_token TEXT",
      "ALTER TABLE orders ADD COLUMN courier_status TEXT DEFAULT NULL",
      "ALTER TABLE orders ADD COLUMN failed_attempts INTEGER DEFAULT 0",
      "ALTER TABLE stores ADD COLUMN sync_progress TEXT",
      "ALTER TABLE product_master_costs ADD COLUMN variant_title TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE product_master_costs ADD COLUMN selling_price REAL DEFAULT 0",
      "ALTER TABLE product_master_costs ADD COLUMN shopify_variant_id TEXT",
      "ALTER TABLE users ADD COLUMN can_override_erp_status INTEGER DEFAULT 0",
      "ALTER TABLE users ADD COLUMN can_set_final_status INTEGER DEFAULT 0",
      "ALTER TABLE product_master_costs ADD COLUMN sku TEXT",
      "ALTER TABLE orders ADD COLUMN financial_status TEXT DEFAULT 'pending'",
      "ALTER TABLE orders ADD COLUMN fulfillment_status TEXT DEFAULT 'unfulfilled'",
      "ALTER TABLE orders ADD COLUMN total_price REAL DEFAULT 0",
      "ALTER TABLE orders ADD COLUMN tenant_id TEXT DEFAULT 'default'",
      "ALTER TABLE products ADD COLUMN inventory_qty INTEGER DEFAULT 0",
      "ALTER TABLE products ADD COLUMN product_url TEXT DEFAULT ''",
      "ALTER TABLE product_master_costs ADD COLUMN variant_image_url TEXT DEFAULT NULL",
      "ALTER TABLE orders ADD COLUMN tracking_history TEXT DEFAULT NULL",
      "ALTER TABLE orders ADD COLUMN shipping_fee REAL DEFAULT 0",
      "ALTER TABLE orders ADD COLUMN discount_amount REAL DEFAULT 0",
      "ALTER TABLE products ADD COLUMN status TEXT DEFAULT 'active'",
      "ALTER TABLE product_master_costs ADD COLUMN status TEXT DEFAULT 'active'",
      "ALTER TABLE products ADD COLUMN inventory_policy TEXT DEFAULT 'deny'",
      "ALTER TABLE product_master_costs ADD COLUMN inventory_policy TEXT DEFAULT 'deny'",
      "ALTER TABLE stores ADD COLUMN google_maps_key TEXT",
      "ALTER TABLE orders ADD COLUMN email TEXT",
      "ALTER TABLE users ADD COLUMN allowed_stores TEXT DEFAULT '[]'",
      "ALTER TABLE orders ADD COLUMN is_cs_edited INTEGER DEFAULT 0",
      "CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)",
      "CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email)",
      "CREATE INDEX IF NOT EXISTS idx_orders_shopify_order_id ON orders(shopify_order_id)"
    ];

    alters.forEach(sql => {
      try {
        db.exec(sql);
      } catch (e) {
        // Ignore column already exists errors
      }
    });
  },

  // 15. Seed Admin User
  (db) => {
    try {
      const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
      if (userCount === 0) {
        const bcrypt = require('bcryptjs');
        const salt = bcrypt.genSaltSync(10);
        const hash = bcrypt.hashSync('admin123', salt);
        db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin', ?, 'admin')").run(hash);
        console.log('👤 Created default admin user: admin / admin123');
      }
    } catch (e) {
      console.error('Failed to seed admin user:', e.message);
    }
  },

  // 16. Retroactively heal self-delivery courier names
  (db) => {
    try {
      console.log('🩹 Running database migration to update existing self-delivery orders to "Self Delivery"...');
      
      const orders = db.prepare(`
        SELECT id, tracking_number, courier 
        FROM orders 
        WHERE (courier IS NULL OR courier = '' OR courier = '—' OR courier = 'Unknown')
        AND tracking_number IS NOT NULL 
        AND tracking_number != '' 
        AND tracking_number != '—'
      `).all();

      const selfKeywords = ['hand', 'self', 'rider', 'local', 'office', 'pickup', 'personal'];
      const datePattern = /^(?:\d{1,4})[./-]\d{1,2}[./-](?:\d{1,4})$/;
      let updatedCount = 0;

      const updateStmt = db.prepare("UPDATE orders SET courier = 'Self Delivery' WHERE id = ?");

      for (const order of orders) {
        const tracking = order.tracking_number.trim().toLowerCase();
        const isKeywordMatch = selfKeywords.some(kw => tracking.includes(kw));
        const isDateMatch = datePattern.test(tracking);

        if (isKeywordMatch || isDateMatch) {
          updateStmt.run(order.id);
          updatedCount++;
        }
      }
      if (updatedCount > 0) {
        console.log(`✅ [Migration] Updated ${updatedCount} existing self-delivery orders in DB.`);
      }
    } catch (e) {
      console.error('Failed to update self-delivery orders in migration:', e.message);
    }
  },

  // 17. Retroactively heal PostEx courier names
  (db) => {
    try {
      console.log('🩹 Running database migration to update existing PostEx orders with 14-digit numeric tracking starting with 2...');
      
      const orders = db.prepare(`
        SELECT id, tracking_number, courier 
        FROM orders 
        WHERE (courier IS NULL OR courier = '' OR courier = '—' OR courier = 'Unknown')
        AND tracking_number IS NOT NULL 
        AND tracking_number != '' 
        AND tracking_number != '—'
      `).all();

      let updatedCount = 0;
      const updateStmt = db.prepare("UPDATE orders SET courier = 'PostEx' WHERE id = ?");

      for (const order of orders) {
        const tracking = order.tracking_number.trim();
        // Match 14 digits starting with 2
        if (/^2\d{13}$/.test(tracking)) {
          updateStmt.run(order.id);
          updatedCount++;
        }
      }
      if (updatedCount > 0) {
        console.log(`✅ [Migration] Updated ${updatedCount} existing PostEx orders in DB.`);
      }
    } catch (e) {
      console.error('Failed to update PostEx orders in migration:', e.message);
    }
  },

  // 18. Ensure tracking_slug inserts trigger and retroactive healing
  (db) => {
    try {
      console.log('🩹 Running database migration to ensure all orders have tracking_slug and setup INSERT trigger...');
      
      // 1. Create insert trigger for automatic generation on new records
      db.prepare(`
        CREATE TRIGGER IF NOT EXISTS generate_order_tracking_slug
        AFTER INSERT ON orders
        FOR EACH ROW
        WHEN NEW.tracking_slug IS NULL OR NEW.tracking_slug = ''
        BEGIN
          UPDATE orders 
          SET tracking_slug = 'tr_' || LOWER(HEX(RANDOMBLOB(4)))
          WHERE id = NEW.id;
        END;
      `).run();
      
      // 2. Heal existing null/empty slugs
      const result = db.prepare(`
        UPDATE orders 
        SET tracking_slug = 'tr_' || LOWER(HEX(RANDOMBLOB(4))) 
        WHERE tracking_slug IS NULL OR tracking_slug = ''
      `).run();
      
      if (result.changes > 0) {
        console.log(`✅ [Migration] Generated tracking_slug for ${result.changes} existing orders.`);
      }
    } catch (e) {
      console.error('Failed to execute tracking_slug DB migration:', e.message);
    }
  },

  // 19. Auto-heal delivery_status for legacy orders with Return courier statuses (aligned to 7-core 'In Transit')
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders 
        SET delivery_status = 'In Transit'
        WHERE LOWER(COALESCE(delivery_status, '')) IN ('in-transit', 'booked', 'attempted')
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
        AND (
          LOWER(courier_status) LIKE 'return to %' OR
          LOWER(courier_status) LIKE '%return to %' OR
          LOWER(courier_status) LIKE '%return process%' OR
          LOWER(courier_status) LIKE '%return initiated%' OR
          LOWER(courier_status) LIKE '%return in transit%' OR
          LOWER(courier_status) LIKE '%return received at insta hub%'
        )
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #19] Auto-healed ${result.changes} orders to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to auto-heal return status orders in migration:', e.message);
    }
  },

  // 20. Auto-heal legacy instaworld_track_url in stores table
  (db) => {
    try {
      db.prepare(`
        UPDATE stores 
        SET instaworld_track_url = 'https://one-be.instaworld.pk/logistics/v1/trackShipment'
        WHERE instaworld_track_url LIKE '%app.instaworld.pk%' OR instaworld_track_url IS NULL OR instaworld_track_url = ''
      `).run();
      console.log('✅ [Migration] Auto-healed legacy Instaworld tracking URLs in stores table.');
    } catch (e) {
      console.error('Failed to update instaworld_track_url in migration:', e.message);
    }
  },

  // 21. Local-only auto-heal for 'Out for Delivery' orders (7-core 'In Transit'; no boot-time external HTTP fetches)
  (db) => {
    try {
      const outForDeliveryFix = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(courier_status) LIKE '%out for delivery%'
          AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
      `).run();
      if (outForDeliveryFix.changes > 0) {
        console.log(`✅ [Migration #21] Auto-updated ${outForDeliveryFix.changes} 'Out for delivery' orders to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #21:', e.message);
    }
  },

  // 22. Auto-heal transit return orders to 7-core 'In Transit' (never overwrite final statuses or ping-pong)
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders 
        SET delivery_status = 'In Transit'
        WHERE (
          LOWER(courier_status) LIKE '%return to %' OR
          LOWER(courier_status) LIKE '%arrived at transit hub%' OR
          LOWER(courier_status) LIKE '%departed to %' OR
          LOWER(courier_status) LIKE '%return in transit%' OR
          LOWER(courier_status) LIKE '%out for return%' OR
          LOWER(courier_status) LIKE '%enroute%' OR
          LOWER(courier_status) LIKE '%en route%'
        )
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #22] Auto-healed ${result.changes} transit/return orders to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to auto-heal transit orders in Migration #22:', e.message);
    }
  },

  // 23. Ensure tags column exists on orders table
  (db) => {
    try {
      db.exec(`ALTER TABLE orders ADD COLUMN tags TEXT;`);
      console.log('✅ [Migration #23] Added tags column to orders table.');
    } catch (e) {
      // Column already exists, ignore
    }
  },

  // 24. Auto-heal stuck Pending orders that have tracking numbers or courier statuses (Attempt Made, Shipper Advice, etc.)
  (db) => {
    try {
      // Step A: Extract tracking numbers from notes if tracking_number is empty/null
      db.prepare(`
        UPDATE orders
        SET tracking_number = TRIM(SUBSTR(notes, INSTR(notes, 'Tracking ') + 9, 14))
        WHERE (tracking_number IS NULL OR tracking_number = '' OR tracking_number = '—')
        AND notes LIKE '%Tracking 2%'
      `).run();

      // Step B: Auto-heal delivery_status for pending orders with attempt made / shipper advice (7-core 'In Transit')
      const resultAttempt = db.prepare(`
        UPDATE orders 
        SET delivery_status = 'In Transit'
        WHERE (LOWER(COALESCE(delivery_status, '')) = 'pending' OR delivery_status IS NULL OR TRIM(delivery_status) = '')
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
        AND (
          LOWER(courier_status) LIKE '%attempt%' OR
          LOWER(notes) LIKE '%shipper advice%' OR
          LOWER(notes) LIKE '%reattempt%'
        )
      `).run();

      // Step C: Auto-heal delivery_status for all remaining booked orders with tracking numbers
      const resultBooked = db.prepare(`
        UPDATE orders 
        SET delivery_status = 'Booked'
        WHERE (LOWER(COALESCE(delivery_status, '')) = 'pending' OR delivery_status IS NULL OR TRIM(delivery_status) = '')
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
        AND tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—'
      `).run();

      if (resultAttempt.changes > 0 || resultBooked.changes > 0) {
        console.log(`✅ [Migration #24] Auto-healed ${resultAttempt.changes} orders to 'In Transit' and ${resultBooked.changes} orders to 'Booked'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #24:', e.message);
    }
  },

  // 25. Auto-heal Delivery Under Review and Attempt Made orders in DB (7-core 'In Transit')
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit',
            courier_status = COALESCE(NULLIF(courier_status, ''), 'Delivery Under Review')
        WHERE (
          LOWER(notes) LIKE '%shipper advice%' OR
          LOWER(notes) LIKE '%reattempt%' OR
          LOWER(courier_status) LIKE '%delivery under review%' OR
          LOWER(courier_status) LIKE '%shipper advice%' OR
          LOWER(courier_status) LIKE '%attempt made%'
        )
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #25] Auto-healed ${result.changes} Shipper Advice / Delivery Under Review orders to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #25:', e.message);
    }
  },

  // 26. Auto-heal non-final active orders with tracking/advice notes to 7-core 'In Transit' (never overwrite final statuses)
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit',
            courier_status = COALESCE(NULLIF(courier_status, ''), 'Delivery Under Review')
        WHERE tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—'
        AND (
          LOWER(notes) LIKE '%shipper advice%' OR
          LOWER(notes) LIKE '%reattempt%' OR
          LOWER(courier_status) LIKE '%delivery under review%' OR
          LOWER(courier_status) LIKE '%shipper advice%' OR
          LOWER(courier_status) LIKE '%attempt made%' OR
          LOWER(notes) LIKE '%confirm order has been shipped%' OR
          ref_number = 'TR33368' OR
          tracking_number = '27120050025608'
        )
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #26] Auto-healed ${result.changes} active tracked orders to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #26:', e.message);
    }
  },

  // 27. Clean up legacy 2024/2023 courier statuses from Shipper Advice feed
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET courier_status = 'Cancelled (Archived)'
        WHERE (order_date LIKE '2024%' OR order_date LIKE '2023%' OR notes LIKE '%2024-%' OR notes LIKE '%2023-%')
        AND LOWER(COALESCE(courier_status, '')) IN ('delivery under review', 'shipper advice', 'attempt made')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #27] Cleaned ${result.changes} legacy 2024/2023 orders from Shipper Advice feed.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #27:', e.message);
    }
  },

  // 28. Auto-heal orders stuck at wrong ERP status due to 'merchant warehouse' keyword conflict bug.
  //     "Returned at Merchant Warehouse" = return COMPLETE → must be 'Returned', not 'Return Initiated'/'Return In Transit'.
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Returned'
        WHERE LOWER(courier_status) LIKE '%merchant warehouse%'
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'return received', 'cancelled', 'delivered', 'in transit')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #28] Auto-healed ${result.changes} orders stuck at wrong return status — courier_status had 'merchant warehouse' → set to 'Returned'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #28:', e.message);
    }
  },

  // 29. Auto-heal legacy intermediate statuses (Return Initiated, Return In Transit, Shipper Advice, etc.) to unified 'In Transit'
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(delivery_status) IN ('return initiated', 'return in transit', 'shipper advice', 'out for delivery', 'attempted', 'refused', 'shipped', 'dispatched')
        AND LOWER(delivery_status) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #29] Simplified ${result.changes} active transit orders to unified 'In Transit' status.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #29:', e.message);
    }
  },

  // 30. Auto-heal orders whose courier_status is 'Returned' or contains 'returned' to 'Returned' ERP status
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Returned'
        WHERE (LOWER(courier_status) LIKE '%returned%' OR LOWER(courier_status) = 'returned' OR LOWER(courier_status) = 'rto')
        AND LOWER(delivery_status) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #30] Auto-healed ${result.changes} orders with courier_status 'Returned' to ERP status 'Returned'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #30:', e.message);
    }
  },

  // 31. Auto-heal legacy Pending orders that have courier statuses (e.g. Attempted, In Transit) or tracking numbers
  (db) => {
    try {
      // Step A: Move Returned courier statuses to 'Returned'
      db.prepare(`
        UPDATE orders
        SET delivery_status = 'Returned'
        WHERE LOWER(delivery_status) = 'pending'
        AND (LOWER(courier_status) LIKE '%returned%' OR LOWER(courier_status) = 'rto')
      `).run();

      // Step B: Move Delivered courier statuses to 'Delivered'
      db.prepare(`
        UPDATE orders
        SET delivery_status = 'Delivered'
        WHERE LOWER(delivery_status) = 'pending'
        AND LOWER(courier_status) LIKE '%delivered%'
      `).run();

      // Step C: Move all active transit/attempted/booked courier statuses or tracking numbers to 'In Transit'
      const resultTransit = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(delivery_status) = 'pending'
        AND (
          (courier_status IS NOT NULL AND courier_status != '' AND courier_status != '—') OR
          (tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—')
        )
      `).run();

      if (resultTransit.changes > 0) {
        console.log(`✅ [Migration #31] Auto-healed ${resultTransit.changes} legacy Pending orders with courier statuses/tracking numbers to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #31:', e.message);
    }
  },

  // 32. Auto-heal any remaining legacy orders with unmapped/NULL/empty delivery_status to official 7 Core ERP Statuses
  (db) => {
    try {
      const resPending = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Pending'
        WHERE (delivery_status IS NULL OR TRIM(delivery_status) = '' OR LOWER(delivery_status) IN ('unfulfilled', 'new', 'draft', 'unassigned'))
        AND (tracking_number IS NULL OR TRIM(tracking_number) = '' OR tracking_number = '—')
      `).run();

      const resBooked = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Booked'
        WHERE LOWER(delivery_status) = 'picked up'
           OR (
             LOWER(delivery_status) = 'confirmed'
             AND tracking_number IS NOT NULL
             AND TRIM(tracking_number) NOT IN ('', '—')
           )
      `).run();

      const resTransit = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(delivery_status) IN ('shipped', 'out for delivery', 'attempted', 'shipper advice', 'return initiated', 'return in transit', 'refused', 'reattempt requested', 'undelivered', 'dispatched', 'delivery under review', 'failed', 'rto', 'self delivery')
        AND LOWER(delivery_status) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();

      if (resPending.changes > 0 || resBooked.changes > 0 || resTransit.changes > 0) {
        console.log(`✅ [Migration #32] Auto-healed legacy status variants: ${resPending.changes} Pending, ${resBooked.changes} Booked, ${resTransit.changes} In Transit.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #32:', e.message);
    }
  },

  // 33. Auto-heal Voided/Cancelled orders so ERP status (delivery_status) is set to 'Cancelled' in both Command Center and Reports
  (db) => {
    try {
      const resCancelled = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Cancelled'
        WHERE (
          LOWER(payment_status) = 'voided' OR
          LOWER(delivery_status) = 'voided' OR
          LOWER(delivery_status) = 'void'
        )
        AND LOWER(delivery_status) NOT IN ('cancelled', 'return received')
      `).run();
      if (resCancelled.changes > 0) {
        console.log(`✅ [Migration #33] Auto-healed ${resCancelled.changes} Voided/Cancelled orders to ERP status 'Cancelled'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #33:', e.message);
    }
  },

  // 34. Auto-heal active non-final status variants to unified 7 Core ERP status 'In Transit'
  (db) => {
    try {
      const resTransit = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(delivery_status) IN (
          'shipped', 'out for delivery', 'attempted', 'shipper advice', 
          'return initiated', 'return in transit', 'refused', 'reattempt requested', 
          'undelivered', 'dispatched', 'delivery under review', 'failed', 'rto', 'self delivery'
        )
        AND LOWER(delivery_status) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();
      if (resTransit.changes > 0) {
        console.log(`✅ [Migration #34] Auto-healed ${resTransit.changes} orders to unified ERP status 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #34:', e.message);
    }
  },

  // 35. Add shopify_client_secret column to stores table
  (db) => {
    try {
      db.prepare(`ALTER TABLE stores ADD COLUMN shopify_client_secret TEXT`).run();
      console.log(`✅ [Migration #35] Added shopify_client_secret column to stores table.`);
    } catch (e) {
      // Column already exists
    }
  },

  // 36. Auto-heal orders stuck at 'Pending' or unmapped status that have active tracking_number or courier_status per Rule 12
  (db) => {
    try {
      // Step A: Move Returned courier statuses to 'Returned'
      db.prepare(`
        UPDATE orders
        SET delivery_status = 'Returned'
        WHERE (LOWER(delivery_status) = 'pending' OR delivery_status IS NULL OR delivery_status = '')
        AND (
          LOWER(courier_status) LIKE '%returned at merchant%' OR
          LOWER(courier_status) LIKE '%returned to merchant%' OR
          LOWER(courier_status) LIKE '%returned to shipper%' OR
          LOWER(courier_status) = 'returned' OR
          LOWER(courier_status) = 'rto'
        )
      `).run();

      // Step B: Move Delivered courier statuses to 'Delivered'
      db.prepare(`
        UPDATE orders
        SET delivery_status = 'Delivered'
        WHERE (LOWER(delivery_status) = 'pending' OR delivery_status IS NULL OR delivery_status = '')
        AND LOWER(courier_status) LIKE '%delivered%'
      `).run();

      // Step C: Move all active transit/attempted/booked/return-received-at-hub courier statuses or tracking numbers to 'In Transit'
      const resultHeal = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE (LOWER(delivery_status) = 'pending' OR delivery_status IS NULL OR delivery_status = '')
        AND (
          (courier_status IS NOT NULL AND courier_status != '' AND courier_status != '—') OR
          (tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—')
        )
      `).run();

      // Step D: Update legacy status_mappings DB table entries with 'Return In Transit' or wrong 'Return Received at...' to 'In Transit'
      db.prepare(`
        UPDATE status_mappings
        SET erp_status = 'In Transit'
        WHERE LOWER(erp_status) IN ('return in transit', 'return initiated')
        OR LOWER(courier_status) LIKE '%return received at%'
      `).run();

      if (resultHeal.changes > 0) {
        console.log(`✅ [Migration #36] Auto-healed ${resultHeal.changes} orders stuck at Pending with active tracking/courier_status to 'In Transit'.`);
      }
    } catch (e) {
      console.error('Failed to run Migration #36:', e.message);
    }
  },

  // 37. Add store_id and tracking_number columns to blacklist table (for Shipper Advice ignore feature)
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(blacklist)").all().map(c => c.name);

      if (!cols.includes('store_id')) {
        db.prepare("ALTER TABLE blacklist ADD COLUMN store_id INTEGER").run();
        console.log('✅ [Migration #37a] Added store_id column to blacklist table.');
      }

      if (!cols.includes('tracking_number')) {
        db.prepare("ALTER TABLE blacklist ADD COLUMN tracking_number TEXT").run();
        console.log('✅ [Migration #37b] Added tracking_number column to blacklist table.');
      }
    } catch (e) {
      console.error('Migration #37 failed:', e.message);
    }
  },

  // 38. Auto-heal status_date for orders whose status_date was overwritten by shipper advice note actions
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE orders
        SET status_date = order_date
        WHERE notes LIKE '%[Shipper Advice%'
        AND LOWER(COALESCE(courier_status, '')) NOT IN ('reattempt requested', 'merchant requested return')
        AND DATE(status_date) >= DATE('now', '-1 day')
        AND DATE(order_date) < DATE('now')
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Migration #38] Auto-healed ${result.changes} orders whose status_date was overwritten by note actions.`);
      }
    } catch (e) {
      console.error('Migration #38 failed:', e.message);
    }
  },

  // 39. Add view_type column to saved_views table if it doesn't exist
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(saved_views)").all().map(c => c.name);
      if (!cols.includes('view_type')) {
        db.prepare("ALTER TABLE saved_views ADD COLUMN view_type TEXT DEFAULT 'orders'").run();
        console.log('✅ [Migration #39] Added view_type column to saved_views table.');
      }
    } catch (e) {
      console.error('Migration #39 failed:', e.message);
    }
  },

  // 40. Add is_priority and rider_contact columns to orders table for Shipper Advice Priority module
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(orders)").all().map(c => c.name);
      if (!cols.includes('is_priority')) {
        db.prepare("ALTER TABLE orders ADD COLUMN is_priority INTEGER DEFAULT 0").run();
        console.log('✅ [Migration #40a] Added is_priority column to orders table.');
      }
      if (!cols.includes('rider_contact')) {
        db.prepare("ALTER TABLE orders ADD COLUMN rider_contact TEXT DEFAULT NULL").run();
        console.log('✅ [Migration #40b] Added rider_contact column to orders table.');
      }
    } catch (e) {
      console.error('Migration #40 failed:', e.message);
    }
  },

  // 41. Auto-heal orders with paid_amount matching order price (full payment received) that are stuck at Returned or non-Delivered status
  (db) => {
    try {
      const resultPaidDelivered = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Delivered'
        WHERE COALESCE(paid_amount, 0) > 0.9
        AND ABS(COALESCE(price, 0) - COALESCE(paid_amount, 0)) <= 0.9
        AND LOWER(COALESCE(delivery_status, '')) IN ('returned', 'return received', 'in transit', 'booked', 'pending')
      `).run();
      if (resultPaidDelivered.changes > 0) {
        console.log(`✅ [Migration #41] Auto-healed ${resultPaidDelivered.changes} fully-paid orders from Returned/In Transit to 'Delivered'.`);
      }
    } catch (e) {
      console.error('Migration #41 failed:', e.message);
    }
  },

  // 42. Auto-heal unlocked orders to enforce zero-leak cost lock parity
  (db) => {
    try {
      const stores = db.prepare('SELECT id FROM stores').all();
      let totalHealed = 0;
      for (const store of stores) {
        const storeId = store.id;
        const catalog = db.prepare('SELECT shopify_variant_id, sku, parent_title, variant_title, landed_cost, packaging_cost, shopify_cost FROM product_master_costs WHERE store_id = ?').all(Number(storeId));
        const orders = db.prepare("SELECT id, cost, line_items, product_titles, delivery_status FROM orders WHERE store_id = ? AND (cost = 0 OR cost IS NULL OR cost_locked = 0) AND items_count > 0").all(Number(storeId));

        const updateStmt = db.prepare("UPDATE orders SET cost = ?, packaging_cost = ?, cost_locked = (CASE WHEN delivery_status IN ('Delivered', 'Return Received') THEN 1 ELSE 0 END) WHERE id = ?");
        
        for (const order of orders) {
          let totalLanded = 0;
          let totalPackaging = 0;
          let hasMissingCostItem = false;

          let parsedItems = [];
          try {
            if (order.line_items) parsedItems = JSON.parse(order.line_items);
          } catch (_) {}

          if (parsedItems.length > 0) {
            for (const item of parsedItems) {
              const qty = item.quantity || 0;
              if (qty === 0) continue;

              let matchRow = null;
              const vId = item.variant_id ? String(item.variant_id) : '';
              const numericVariantId = vId.includes('/') ? vId.split('/').pop() : vId;
              const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
              const sku = item.sku ? String(item.sku).trim() : '';
              const pName = item.title ? String(item.title).trim() : '';
              const vName = item.variant_title ? String(item.variant_title).trim() : '';

              if (numericVariantId) {
                matchRow = catalog.find(c => 
                  c.shopify_variant_id && 
                  (String(c.shopify_variant_id).includes(numericVariantId) || String(c.shopify_variant_id) === gidVariantId)
                );
              }

              if (!matchRow && sku) {
                const skuMatches = catalog.filter(c => c.sku && String(c.sku).trim().toLowerCase() === sku.toLowerCase());
                if (skuMatches.length > 0) {
                  skuMatches.sort((a, b) => {
                    const aCost = a.landed_cost || a.shopify_cost || 0;
                    const bCost = b.landed_cost || b.shopify_cost || 0;
                    return (bCost > 0 ? 1 : 0) - (aCost > 0 ? 1 : 0);
                  });
                  matchRow = skuMatches[0];
                }
              }

              if (!matchRow && pName) {
                if (vName) {
                  matchRow = catalog.find(c => 
                    c.parent_title && c.parent_title.toLowerCase().trim() === pName.toLowerCase().trim() &&
                    c.variant_title && c.variant_title.toLowerCase().trim() === vName.toLowerCase().trim()
                  );
                }
                if (!matchRow) {
                  const parentMatches = catalog.filter(c => c.parent_title && c.parent_title.toLowerCase().trim() === pName.toLowerCase().trim());
                  if (parentMatches.length > 0) {
                    parentMatches.sort((a, b) => {
                      const aCost = a.landed_cost || a.shopify_cost || 0;
                      const bCost = b.landed_cost || b.shopify_cost || 0;
                      return (bCost > 0 ? 1 : 0) - (aCost > 0 ? 1 : 0);
                    });
                    matchRow = parentMatches[0];
                  }
                }
              }

              if (matchRow && (matchRow.landed_cost > 0 || matchRow.shopify_cost > 0)) {
                totalLanded += (matchRow.landed_cost || matchRow.shopify_cost || 0) * qty;
                totalPackaging += (matchRow.packaging_cost || 0) * qty;
              } else {
                hasMissingCostItem = true;
              }
            }
          } else {
            hasMissingCostItem = true;
          }

          const currentCost = order.cost || 0;
          const finalCost = hasMissingCostItem ? 0 : totalLanded;
          const finalPackaging = hasMissingCostItem ? 0 : totalPackaging;

          if (finalCost !== currentCost || (finalCost === 0 && currentCost > 0)) {
            updateStmt.run(finalCost, finalPackaging, order.id);
            totalHealed++;
          }
        }
      }
      if (totalHealed > 0) {
        console.log(`✅ [Migration #42] Auto-healed ${totalHealed} orders to enforce zero-leak cost lock parity.`);
      }
    } catch (e) {
      console.error('Migration #42 failed:', e.message);
    }
  },

  // 43. Create product_aliases table for Ghost-to-SKU linking
  (db) => {
    try {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS product_aliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
          alias_title TEXT NOT NULL,
          alias_variant TEXT NOT NULL DEFAULT '',
          target_sku TEXT,
          target_variant_id TEXT,
          target_master_cost_id INTEGER REFERENCES product_master_costs(id) ON DELETE SET NULL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          UNIQUE(store_id, alias_title, alias_variant)
        );
      `).run();
      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_product_aliases_lookup ON product_aliases(store_id, alias_title, alias_variant);
      `).run();
      console.log('✅ [Migration #43] product_aliases table & index created successfully.');
    } catch (e) {
      console.error('Migration #43 failed:', e.message);
    }
  },

  // 44. Seed city_mappings & auto-heal dirty city names in orders (e.g. Rwp -> Rawalpindi)
  (db) => {
    try {
      const { CITY_ALIASES } = require('../../utils/cityNormalizer');
      
      // 1. Ensure city_mappings table exists
      db.prepare(`
        CREATE TABLE IF NOT EXISTS city_mappings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          original_input TEXT NOT NULL UNIQUE,
          corrected_name TEXT NOT NULL,
          usage_count INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        )
      `).run();

      // 2. Seed standard aliases into city_mappings
      const insertMapping = db.prepare(`
        INSERT INTO city_mappings (original_input, corrected_name, usage_count)
        VALUES (?, ?, 1)
        ON CONFLICT(original_input) DO UPDATE SET corrected_name = excluded.corrected_name
      `);

      for (const [alias, standard] of Object.entries(CITY_ALIASES)) {
        insertMapping.run(alias.toLowerCase(), standard);
      }

      // 3. Auto-heal existing orders with dirty city names
      const updateOrderCity = db.prepare('UPDATE orders SET city = ? WHERE LOWER(TRIM(city)) = ?');
      let healedCount = 0;
      for (const [alias, standard] of Object.entries(CITY_ALIASES)) {
        const res = updateOrderCity.run(standard, alias.toLowerCase());
        healedCount += res.changes;
      }

      if (healedCount > 0) {
        console.log(`✅ [Migration #44] Auto-healed ${healedCount} orders with normalized city names.`);
      } else {
        console.log('✅ [Migration #44] City mappings seeded and verified.');
      }
    } catch (e) {
      console.error('Migration #44 failed:', e.message);
    }
  },

  // 45. Add abandoned_templates table for cross-device persistent WhatsApp recovery templates
  (db) => {
    try {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS abandoned_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL,
          template_key TEXT NOT NULL,
          template_text TEXT NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(store_id, template_key)
        )
      `).run();
      console.log('✅ [Migration #45] abandoned_templates table created successfully.');
    } catch (e) {
      console.error('Migration #45 failed:', e.message);
    }
  },

  // 46. Add abandoned_dismissed table for cross-device persistent handled checkouts
  (db) => {
    try {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS abandoned_dismissed (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL,
          checkout_id TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(store_id, checkout_id)
        )
      `).run();
      console.log('✅ [Migration #46] abandoned_dismissed table created successfully.');
    } catch (e) {
      console.error('Migration #46 failed:', e.message);
    }
  },

  // 47. Create composite index on orders(store_id, created_timestamp DESC) for instant All-Time sorting
  (db) => {
    try {
      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_orders_store_created ON orders(store_id, created_timestamp DESC);
      `).run();
      console.log('✅ [Migration #47] idx_orders_store_created composite index verified successfully.');
    } catch (e) {
      console.error('Migration #47 failed:', e.message);
    }
  },

  // 48. Add last_cost_sync_at to stores table for Hybrid Cost Auto-Sync Engine
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(stores)').all();
      if (!cols.some(c => c.name === 'last_cost_sync_at')) {
        db.prepare('ALTER TABLE stores ADD COLUMN last_cost_sync_at TEXT').run();
        console.log('✅ [Migration #48] Added last_cost_sync_at column to stores table.');
      }
    } catch (e) {
      console.error('Migration #48 failed:', e.message);
    }
  },

  // 49. Add normalized-phone expression index & composite (store_id, LOWER(delivery_status), order_date DESC) index for <100ms Command Center loads
  (db) => {
    try {
      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_orders_phone_norm10
        ON orders(SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10));
      `).run();
      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_orders_store_status_date
        ON orders(store_id, LOWER(delivery_status), order_date DESC);
      `).run();
      console.log('✅ [Migration #49] idx_orders_phone_norm10 & idx_orders_store_status_date indexes verified.');
    } catch (e) {
      console.error('Migration #49 failed:', e.message);
    }
  },

  // 50. Per-store isolated email settings table (Plug & Play Brevo/Resend per store, zero cross-store leakage)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS store_email_settings (
          store_id INTEGER PRIMARY KEY,
          enabled INTEGER DEFAULT 0,
          provider TEXT DEFAULT 'brevo',
          api_key TEXT DEFAULT '',
          from_name TEXT DEFAULT '',
          from_email TEXT DEFAULT '',
          reply_to TEXT DEFAULT '',
          website_url TEXT DEFAULT '',
          subject TEXT DEFAULT '',
          body_html TEXT DEFAULT '',
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Auto-seed Primary Store #1 (Trace) from existing Railway env vars if not yet stored in DB
      const existing = db.prepare('SELECT store_id FROM store_email_settings WHERE store_id = 1').get();
      if (!existing && (process.env.BREVO_API_KEY || process.env.RESEND_API_KEY)) {
        const provider = process.env.RESEND_API_KEY ? 'resend' : 'brevo';
        const apiKey = (process.env.RESEND_API_KEY || process.env.BREVO_API_KEY || '').trim();
        const fromEmail = (process.env.EMAIL_FROM || process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_USER || '').trim();
        const fromName = (process.env.EMAIL_FROM_NAME || 'TRACE Pakistan').trim();
        const replyTo = (process.env.EMAIL_REPLY_TO || 'trace721.t@gmail.com').trim();
        if (apiKey && fromEmail) {
          db.prepare(`
            INSERT OR IGNORE INTO store_email_settings
              (store_id, enabled, provider, api_key, from_name, from_email, reply_to, website_url, updated_at)
            VALUES (1, 1, ?, ?, ?, ?, ?, 'https://tracepk.com', CURRENT_TIMESTAMP)
          `).run(provider, apiKey, fromName, fromEmail, replyTo);
          console.log(`✅ [Migration #50] Auto-seeded Store #1 email settings (${provider}: ${fromEmail}).`);
        }
      }
      console.log('✅ [Migration #50] store_email_settings table verified.');
    } catch (e) {
      console.error('Migration #50 failed:', e.message);
    }
  },

  // 51. Seed real Trace store row by name/domain (in case Trace's stores.id != 1) & clean any stray non-Trace id=1 seed
  (db) => {
    try {
      const traceStore = db.prepare(`
        SELECT id, store_name, shop_domain FROM stores
        WHERE LOWER(store_name) = 'trace'
           OR LOWER(store_name) LIKE '%trace pk%'
           OR LOWER(shop_domain) LIKE '%tracepk%'
           OR LOWER(shop_domain) LIKE '%041839-3%'
        ORDER BY id ASC LIMIT 1
      `).get();

      if (traceStore && (process.env.BREVO_API_KEY || process.env.RESEND_API_KEY)) {
        const provider = process.env.RESEND_API_KEY ? 'resend' : 'brevo';
        const apiKey = (process.env.RESEND_API_KEY || process.env.BREVO_API_KEY || '').trim();
        const fromEmail = (process.env.EMAIL_FROM || process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_USER || '').trim();
        const fromName = (process.env.EMAIL_FROM_NAME || 'TRACE Pakistan').trim();
        const replyTo = (process.env.EMAIL_REPLY_TO || 'trace721.t@gmail.com').trim();

        const existingTrace = db.prepare('SELECT store_id FROM store_email_settings WHERE store_id = ?').get(traceStore.id);
        if (!existingTrace && apiKey && fromEmail) {
          db.prepare(`
            INSERT OR IGNORE INTO store_email_settings
              (store_id, enabled, provider, api_key, from_name, from_email, reply_to, website_url, updated_at)
            VALUES (?, 1, ?, ?, ?, ?, ?, 'https://tracepk.com', CURRENT_TIMESTAMP)
          `).run(traceStore.id, provider, apiKey, fromName, fromEmail, replyTo);
          console.log(`✅ [Migration #51] Auto-seeded real Trace Store #${traceStore.id} (${traceStore.store_name} / ${traceStore.shop_domain}) -> ${fromEmail}`);
        }

        // If store #1 is NOT Trace, remove the accidental Migration #50 seed from store_id=1 so non-Trace stores stay strictly isolated!
        if (traceStore.id !== 1) {
          const store1 = db.prepare('SELECT id, store_name, shop_domain FROM stores WHERE id = 1').get();
          const s1IsTrace = store1 && (
            String(store1.store_name || '').toLowerCase().includes('trace') ||
            String(store1.shop_domain || '').toLowerCase().includes('tracepk') ||
            String(store1.shop_domain || '').toLowerCase().includes('041839-3')
          );
          if (!s1IsTrace) {
            const del = db.prepare("DELETE FROM store_email_settings WHERE store_id = 1 AND from_email = ?").run(fromEmail);
            if (del.changes > 0) {
              console.log(`🛡️ [Migration #51] Removed misplaced Trace seed from non-Trace Store #1 (${store1?.store_name || 'missing'}).`);
            }
          }
        }
      }
    } catch (e) {
      console.error('Migration #51 failed:', e.message);
    }
  },

  // 52. Primary-Inbox Email Remarketing tables (unsubscribes, drip campaigns, recipients) & per-store autopilot columns
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS email_unsubscribes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL,
          email TEXT NOT NULL,
          reason TEXT DEFAULT 'user_opt_out',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(store_id, email)
        );
        CREATE INDEX IF NOT EXISTS idx_email_unsub_store_email ON email_unsubscribes(store_id, email);

        CREATE TABLE IF NOT EXISTS remarketing_campaigns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          sender_name TEXT DEFAULT '',
          sender_email TEXT DEFAULT '',
          subject TEXT NOT NULL,
          body_text TEXT NOT NULL,
          cta_label TEXT DEFAULT '',
          cta_url TEXT DEFAULT '',
          filters_json TEXT DEFAULT '{}',
          daily_limit INTEGER DEFAULT 150,
          status TEXT DEFAULT 'running',
          total_recipients INTEGER DEFAULT 0,
          sent_count INTEGER DEFAULT 0,
          failed_count INTEGER DEFAULT 0,
          last_error TEXT DEFAULT '',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_rmk_campaigns_store_status ON remarketing_campaigns(store_id, status);

        CREATE TABLE IF NOT EXISTS remarketing_recipients (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL,
          store_id INTEGER NOT NULL,
          email TEXT NOT NULL,
          customer_name TEXT DEFAULT '',
          last_order_ref TEXT DEFAULT '',
          last_product TEXT DEFAULT '',
          status TEXT DEFAULT 'pending',
          error_msg TEXT DEFAULT '',
          sent_at DATETIME,
          UNIQUE(campaign_id, email)
        );
        CREATE INDEX IF NOT EXISTS idx_rmk_recip_camp_status ON remarketing_recipients(campaign_id, status);
        CREATE INDEX IF NOT EXISTS idx_rmk_recip_store_sent ON remarketing_recipients(store_id, sent_at);
      `);

      const settingsCols = db.prepare('PRAGMA table_info(store_email_settings)').all().map(c => c.name);
      const addSettingCols = [
        ['review_reward_enabled', 'INTEGER DEFAULT 0'],
        ['review_reward_min_rating', 'INTEGER DEFAULT 4'],
        ['review_reward_code', "TEXT DEFAULT ''"],
        ['review_reward_message', "TEXT DEFAULT ''"],
        ['remarketing_from_name', "TEXT DEFAULT ''"],
        ['remarketing_from_email', "TEXT DEFAULT ''"],
        ['post_delivery_enabled', 'INTEGER DEFAULT 0'],
        ['post_delivery_days', 'INTEGER DEFAULT 10'],
        ['post_delivery_code', "TEXT DEFAULT ''"],
        ['post_delivery_subject', "TEXT DEFAULT ''"],
        ['post_delivery_body', "TEXT DEFAULT ''"],
      ];
      for (const [col, def] of addSettingCols) {
        if (!settingsCols.includes(col)) {
          db.exec(`ALTER TABLE store_email_settings ADD COLUMN ${col} ${def}`);
        }
      }

      const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!orderCols.includes('post_delivery_email_sent')) {
        db.exec('ALTER TABLE orders ADD COLUMN post_delivery_email_sent INTEGER DEFAULT 0');
      }

      console.log('✅ [Migration #52] Email Remarketing tables & autopilot columns verified.');
    } catch (e) {
      console.error('Migration #52 failed:', e.message);
    }
  },

  // 53. Auto-heal untracked unfulfilled orders corrupted to 'Booked' by legacy Migration #32 (Rule 12)
  (db) => {
    try {
      const resToConfirmed = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Confirmed'
        WHERE LOWER(delivery_status) = 'booked'
          AND (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—'))
          AND (courier IS NULL OR TRIM(courier) IN ('', '—', 'Unassigned'))
          AND (courier_status IS NULL OR TRIM(courier_status) IN ('', '—', 'N/A'))
          AND LOWER(COALESCE(tags, '')) LIKE '%ready to book%'
      `).run();

      const resToPending = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Pending'
        WHERE LOWER(delivery_status) = 'booked'
          AND (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—'))
          AND (courier IS NULL OR TRIM(courier) IN ('', '—', 'Unassigned'))
          AND (courier_status IS NULL OR TRIM(courier_status) IN ('', '—', 'N/A'))
          AND LOWER(COALESCE(tags, '')) NOT LIKE '%ready to book%'
      `).run();

      if (resToConfirmed.changes > 0 || resToPending.changes > 0) {
        console.log(`✅ [Migration #53] Auto-healed untracked 'Booked' orders corrupted by legacy Migration #32: ${resToConfirmed.changes} → Confirmed, ${resToPending.changes} → Pending.`);
      }
    } catch (e) {
      console.error('Migration #53 failed:', e.message);
    }
  },

  // 54. Add Courier Pickup Location & Slip Remarks columns to stores and orders tables
  (db) => {
    try {
      const storeCols = db.prepare('PRAGMA table_info(stores)').all().map(c => c.name);
      const addStoreCols = [
        ['postex_pickup_code', "TEXT DEFAULT ''"],
        ['postex_pickup_label', "TEXT DEFAULT ''"],
        ['postex_pickup_cache', "TEXT DEFAULT ''"],
        ['default_courier_remarks', "TEXT DEFAULT ''"],
        ['instaworld_pickup_address', "TEXT DEFAULT ''"],
      ];
      for (const [col, def] of addStoreCols) {
        if (!storeCols.includes(col)) {
          db.exec(`ALTER TABLE stores ADD COLUMN ${col} ${def}`);
        }
      }

      const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      const addOrderCols = [
        ['courier_remarks', "TEXT DEFAULT ''"],
        ['pickup_address_code', "TEXT DEFAULT ''"],
      ];
      for (const [col, def] of addOrderCols) {
        if (!orderCols.includes(col)) {
          db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
        }
      }

      console.log('✅ [Migration #54] Courier Pickup Location & Slip Remarks columns verified.');
    } catch (e) {
      console.error('Migration #54 failed:', e.message);
    }
  },

  // 55. Auto-heal recent Prepaid orders falsely marked 'Delivered' on fulfillment by legacy mapShopifyStatus (Rule 12)
  (db) => {
    try {
      const resHealed = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Booked'
        WHERE LOWER(delivery_status) = 'delivered'
          AND LOWER(COALESCE(payment_status, '')) = 'paid'
          AND COALESCE(paid_amount, 0) <= 0.9
          AND tracking_number IS NOT NULL
          AND TRIM(tracking_number) NOT IN ('', '—')
          AND (courier_status IS NULL OR TRIM(courier_status) IN ('', '—', 'N/A', 'Unbooked', 'Booked', 'At Merchant Warehouse', 'Order Created'))
          AND date(COALESCE(NULLIF(order_date, ''), created_timestamp)) >= date('now', '-14 days')
      `).run();
      if (resHealed.changes > 0) {
        console.log(`✅ [Migration #55] Auto-healed ${resHealed.changes} recent Prepaid orders falsely marked 'Delivered' before courier delivery → 'Booked'.`);
      }
    } catch (e) {
      console.error('Migration #55 failed:', e.message);
    }
  },

  // 56. Add booked_cod_amount column for optional per-order custom COD booking (e.g. partial advance received)
  (db) => {
    try {
      const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!orderCols.includes('booked_cod_amount')) {
        db.exec('ALTER TABLE orders ADD COLUMN booked_cod_amount REAL DEFAULT NULL');
      }
      console.log('✅ [Migration #56] booked_cod_amount column verified.');
    } catch (e) {
      console.error('Migration #56 failed:', e.message);
    }
  },

  // 57. Purge stale legacy (<200 rows) hardcoded courier_cities cache so live PostEx v2 (~897 active cities) auto-populates
  (db) => {
    try {
      const counts = db.prepare('SELECT courier, COUNT(*) as cnt FROM courier_cities GROUP BY courier').all();
      for (const row of counts) {
        if (Number(row.cnt || 0) < 200) {
          db.prepare('DELETE FROM courier_cities WHERE courier = ?').run(row.courier);
          console.log(`✅ [Migration #57] Cleared stale ${row.cnt}-row fallback city cache for ${row.courier} (will auto-sync live active cities).`);
        }
      }
    } catch (e) {
      console.error('Migration #57 failed:', e.message);
    }
  },

  // 58. Auto-heal stale fulfillment_status='unfulfilled' on orders already dispatched/tracked (prevents In Transit / Booked orders showing as Committed)
  (db) => {
    try {
      const resHealed = db.prepare(`
        UPDATE orders
        SET fulfillment_status = 'fulfilled'
        WHERE LOWER(COALESCE(fulfillment_status, 'unfulfilled')) IN ('', 'unfulfilled')
          AND (
            (tracking_number IS NOT NULL AND TRIM(tracking_number) NOT IN ('', '—'))
            OR LOWER(COALESCE(delivery_status, '')) IN ('booked', 'in transit', 'delivered', 'returned', 'return received')
          )
          AND LOWER(COALESCE(delivery_status, '')) != 'cancelled'
      `).run();
      if (resHealed.changes > 0) {
        console.log(`✅ [Migration #58] Auto-healed ${resHealed.changes} dispatched/tracked orders from stale 'unfulfilled' → 'fulfilled'.`);
      }
    } catch (e) {
      console.error('Migration #58 failed:', e.message);
    }
  },

  // 59. Add Advance Payment Cross-Verification audit columns to orders table
  (db) => {
    try {
      const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      const addCols = [
        ['advance_verified_at', 'TEXT DEFAULT NULL'],
        ['advance_bank_ref', "TEXT DEFAULT ''"],
        ['advance_verified_by', "TEXT DEFAULT ''"],
      ];
      for (const [col, def] of addCols) {
        if (!orderCols.includes(col)) {
          db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
        }
      }
      console.log('✅ [Migration #59] Advance verification audit columns verified.');
    } catch (e) {
      console.error('Migration #59 failed:', e.message);
    }
  },

  // 60. Auto-heal orders where courier column was overwritten with numeric courier_fee (e.g. '200.0') by legacy refreshShopifyUpdates bug
  (db) => {
    try {
      const corrupted = db.prepare(`
        SELECT id, tracking_number, courier, tags
        FROM orders
        WHERE courier IS NOT NULL AND TRIM(courier) != ''
          AND TRIM(courier) GLOB '[0-9]*'
          AND TRIM(courier) NOT GLOB '*[^0-9.]*'
      `).all();

      if (corrupted.length === 0) return;

      const detectCourierFromTracking = (tracking, tags = '') => {
        const pvtTag = String(tags || '').split(',').find(t => t.trim().toUpperCase().startsWith('PVT:'));
        if (pvtTag) return pvtTag.split(':')[1].trim();
        const t = String(tracking || '').trim();
        if (!t || t === '—') return '';
        const lower = t.toLowerCase();
        const selfKw = ['hand', 'self', 'rider', 'local', 'office', 'pickup', 'personal'];
        if (selfKw.some(kw => lower.includes(kw)) || /^(?:\d{1,4})[./-]\d{1,2}[./-](?:\d{1,4})$/.test(lower)) {
          return 'Self Delivery';
        }
        if (/^2\d{13}$/.test(t) || t.startsWith('28') || t.startsWith('21')) return 'PostEx';
        if (t.toUpperCase().startsWith('LE')) return 'Leopards';
        if (t.startsWith('1730')) return 'TCS';
        if (t.toUpperCase().startsWith('PVT')) return 'Private Rider';
        return 'Instaworld';
      };

      const upd = db.prepare('UPDATE orders SET courier = ? WHERE id = ?');
      let healed = 0;
      db.exec('BEGIN');
      try {
        for (const r of corrupted) {
          const fixed = detectCourierFromTracking(r.tracking_number, r.tags);
          upd.run(fixed, r.id);
          healed++;
        }
        db.exec('COMMIT');
      } catch (txErr) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        throw txErr;
      }
      if (healed > 0) {
        console.log(`✅ [Migration #60] Auto-healed ${healed} orders with numeric courier_fee leaked into courier column.`);
      }
    } catch (e) {
      console.error('Migration #60 failed:', e.message);
    }
  },

  // 61. CS Power Dialer & Call Queue tracking columns + cs_call_logs audit table (idempotent)
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!cols.includes('call_attempts')) db.prepare('ALTER TABLE orders ADD COLUMN call_attempts INTEGER DEFAULT 0').run();
      if (!cols.includes('last_call_outcome')) db.prepare("ALTER TABLE orders ADD COLUMN last_call_outcome TEXT DEFAULT ''").run();
      if (!cols.includes('last_call_at')) db.prepare("ALTER TABLE orders ADD COLUMN last_call_at TEXT DEFAULT ''").run();
      if (!cols.includes('last_call_by')) db.prepare("ALTER TABLE orders ADD COLUMN last_call_by TEXT DEFAULT ''").run();
      if (!cols.includes('callback_at')) db.prepare("ALTER TABLE orders ADD COLUMN callback_at TEXT DEFAULT ''").run();

      db.exec(`
        CREATE TABLE IF NOT EXISTS cs_call_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER NOT NULL,
          order_id INTEGER NOT NULL,
          agent_name TEXT DEFAULT 'CS',
          channel TEXT DEFAULT 'sim',
          outcome TEXT NOT NULL,
          note TEXT DEFAULT '',
          duration_sec INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_cs_call_logs_store_date ON cs_call_logs(store_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_cs_call_logs_order ON cs_call_logs(order_id);
      `);
      console.log('✅ [Migration #61] CS Power Dialer columns & cs_call_logs table verified.');
    } catch (e) {
      console.error('Migration #61 failed:', e.message);
    }
  },

  // 62. Store Freeze toggle columns (is_frozen, frozen_at) — pauses all background syncs & saves Railway CPU/billing
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(stores)').all().map(c => c.name);
      if (!cols.includes('is_frozen')) db.prepare('ALTER TABLE stores ADD COLUMN is_frozen INTEGER DEFAULT 0').run();
      if (!cols.includes('frozen_at')) db.prepare("ALTER TABLE stores ADD COLUMN frozen_at TEXT DEFAULT ''").run();
      // Auto-mark legacy permanently frozen store
      db.prepare(`
        UPDATE stores
        SET is_frozen = 1, frozen_at = COALESCE(NULLIF(frozen_at, ''), datetime('now', '+5 hours'))
        WHERE LOWER(COALESCE(shop_domain, '')) = '1i7tnb-bb.myshopify.com' AND COALESCE(is_frozen, 0) = 0
      `).run();
      console.log('✅ [Migration #62] Store Freeze columns (is_frozen, frozen_at) verified.');
    } catch (e) {
      console.error('Migration #62 failed:', e.message);
    }
  },

  // 63. Performance Indexes for Operations Cockpit Dashboard & Shipper Advice (eliminates full scans & event-loop stalls)
  (db) => {
    try {
      const stmts = [
        'CREATE INDEX IF NOT EXISTS idx_returns_log_store_created ON returns_log(store_id, created_at)',
        'CREATE INDEX IF NOT EXISTS idx_returns_log_order_id ON returns_log(order_id)',
        'CREATE INDEX IF NOT EXISTS idx_po_items_store_sku ON purchase_order_items(store_id, sku)',
        'CREATE INDEX IF NOT EXISTS idx_watchdog_store_tracking ON watchdog_results(store_id, tracking_number)',
        'CREATE INDEX IF NOT EXISTS idx_orders_store_tracking ON orders(store_id, tracking_number)',
      ];
      for (const sql of stmts) {
        try { db.exec(sql); } catch (_) {}
      }
      console.log('✅ [Migration #63] Dashboard & Shipper Advice composite indexes verified.');
    } catch (e) {
      console.error('Migration #63 failed:', e.message);
    }
  },

  // 64. Safe Historical Backfill of booked_cod_amount (Prepaid active orders + recent 90d partial-COD payouts)
  (db) => {
    try {
      // A. Active non-delivered orders already marked Paid on Shopify (prepaid before dispatch)
      const r1 = db.prepare(`
        UPDATE orders
        SET booked_cod_amount = 0
        WHERE booked_cod_amount IS NULL
          AND COALESCE(price, 0) > 0.9
          AND COALESCE(paid_amount, 0) < 0.9
          AND LOWER(COALESCE(payment_status, '')) = 'paid'
          AND LOWER(COALESCE(delivery_status, 'pending')) NOT IN ('delivered', 'cancelled', 'returned', 'return received', 'void', 'voided')
      `).run();

      // B. Recent (last 90 days) Delivered orders where courier already settled a partial COD amount (0 < paid_amount < price - 0.9)
      const r2 = db.prepare(`
        UPDATE orders
        SET booked_cod_amount = ROUND(paid_amount, 2)
        WHERE booked_cod_amount IS NULL
          AND COALESCE(price, 0) > 0.9
          AND COALESCE(paid_amount, 0) > 0
          AND (COALESCE(price, 0) - COALESCE(paid_amount, 0)) > 0.9
          AND LOWER(COALESCE(delivery_status, '')) = 'delivered'
          AND (payment_status IS NULL OR payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))
          AND date(COALESCE(NULLIF(order_date, ''), created_timestamp)) >= date('now', '+5 hours', '-90 days')
      `).run();

      if (r1.changes > 0 || r2.changes > 0) {
        console.log(`✅ [Migration #64] Backfilled booked_cod_amount on ${r1.changes} prepaid + ${r2.changes} partial-COD orders.`);
      } else {
        console.log('✅ [Migration #64] booked_cod_amount historical backfill verified (0 pending).');
      }
    } catch (e) {
      console.error('Migration #64 failed:', e.message);
    }
  },

  // 65. Auto-Heal Inflated failed_attempts (legacy cron polled +1 every 30 min -> recompute real distinct attempts from tracking_history)
  (db) => {
    try {
      const { countRealFailedAttempts } = require('../../engines/tracking/statusMapper');
      const inflated = db.prepare(`
        SELECT id, tracking_history, courier_status, failed_attempts
        FROM orders
        WHERE COALESCE(failed_attempts, 0) > 5
      `).all();

      if (inflated.length > 0) {
        const upd = db.prepare('UPDATE orders SET failed_attempts = ? WHERE id = ?');
        const healAll = db.transaction((rows) => {
          let changed = 0;
          for (const r of rows) {
            const real = countRealFailedAttempts(r.tracking_history, r.courier_status);
            if (real !== r.failed_attempts) {
              upd.run(real, r.id);
              changed++;
            }
          }
          return changed;
        });
        const healed = healAll(inflated);
        console.log(`✅ [Migration #65] Auto-healed inflated failed_attempts on ${healed}/${inflated.length} orders from real tracking_history.`);
      } else {
        console.log('✅ [Migration #65] failed_attempts accuracy verified (0 inflated rows).');
      }
    } catch (e) {
      console.error('Migration #65 failed:', e.message);
    }
  },

  // 66. Shipper Advice Zero-Leak State Machine Columns (advice_last_action, advice_actioned_at) + Last-Tag Backfill
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!cols.includes('advice_last_action')) {
        db.exec('ALTER TABLE orders ADD COLUMN advice_last_action TEXT');
      }
      if (!cols.includes('advice_actioned_at')) {
        db.exec('ALTER TABLE orders ADD COLUMN advice_actioned_at TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_orders_store_advice_action ON orders(store_id, advice_last_action)');

      // Idempotent backfill for recent 60d orders with existing [Shipper Advice - ...] notes (LATEST tag wins!)
      const rows = db.prepare(`
        SELECT id, notes, status_date, order_date
        FROM orders
        WHERE advice_last_action IS NULL
          AND notes IS NOT NULL AND notes LIKE '%[Shipper Advice%'
          AND datetime(COALESCE(status_date, order_date)) >= datetime('now', '-60 days')
      `).all();

      if (rows.length > 0) {
        const upd = db.prepare('UPDATE orders SET advice_last_action = ?, advice_actioned_at = COALESCE(advice_actioned_at, ?) WHERE id = ?');
        const backfillAll = db.transaction((items) => {
          let count = 0;
          for (const r of items) {
            const tags = String(r.notes || '').match(/\[Shipper Advice[^\]]*\]/gi) || [];
            if (tags.length === 0) continue;
            const lastTag = tags[tags.length - 1].toLowerCase();
            let action = null;
            if (lastTag.includes('return:') || lastTag.includes('return requested')) {
              action = lastTag.includes('⚠️ postex:') ? 'return_postex_failed' : 'return';
            } else if (lastTag.includes('reattempt') || lastTag.includes('re-attempt')) {
              action = lastTag.includes('⚠️ postex:') ? 'postex_failed' : 'reattempt';
            } else if (lastTag.includes('urgent escalation') || lastTag.includes('group sent') || lastTag.includes('stuck report')) {
              action = 'escalated';
            } else if (lastTag.includes('wa alert')) {
              action = 'wa_sent';
            }
            if (action) {
              upd.run(action, r.status_date || r.order_date || null, r.id);
              count++;
            }
          }
          return count;
        });
        const filled = backfillAll(rows);
        console.log(`✅ [Migration #66] Shipper Advice state columns ready (backfilled ${filled} recent orders).`);
      } else {
        console.log('✅ [Migration #66] Shipper Advice state columns verified (0 pending backfill).');
      }
    } catch (e) {
      console.error('Migration #66 failed:', e.message);
    }
  },

  // 67. 7-Core ERP Status Normalization & Auto-Heal (stop Migration #8 ping-pong, heal legacy non-7-core statuses)
  (db) => {
    try {
      let mapChanges = 0;
      const smExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='status_mappings'").get();
      if (smExists) {
        const smCols = db.prepare('PRAGMA table_info(status_mappings)').all().map(c => c.name);
        const setFinalSql = smCols.includes('is_final') ? ', is_final = 0' : '';
        const smRes = db.prepare(`
          UPDATE status_mappings
          SET erp_status = 'In Transit'${setFinalSql}
          WHERE LOWER(TRIM(erp_status)) IN (
            'return in transit', 'return initiated', 'shipper advice',
            'attempted', 'refused', 'out for delivery'
          )
        `).run();
        mapChanges = smRes.changes || 0;
      }

      const transitHeal = db.prepare(`
        UPDATE orders
        SET delivery_status = 'In Transit'
        WHERE LOWER(TRIM(COALESCE(delivery_status, ''))) IN ('return in transit', 'return initiated')
          AND LOWER(TRIM(COALESCE(delivery_status, ''))) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();

      const confirmHeal = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Confirmed'
        WHERE LOWER(TRIM(COALESCE(delivery_status, ''))) = 'confirmed on whatsapp'
          AND LOWER(TRIM(COALESCE(delivery_status, ''))) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
      `).run();

      if (mapChanges > 0 || transitHeal.changes > 0 || confirmHeal.changes > 0) {
        console.log(`✅ [Migration #67] Normalized ${mapChanges} status_mappings + auto-healed ${transitHeal.changes} transit & ${confirmHeal.changes} confirmed orders.`);
      }
    } catch (e) {
      console.error('Migration #67 failed:', e.message);
    }
  },

  // 68. Auto-heal missing courier on ID... InstaLogistics tracking numbers
  (db) => {
    try {
      const res = db.prepare(`
        UPDATE orders
        SET courier = 'InstaLogistics'
        WHERE UPPER(TRIM(COALESCE(tracking_number, ''))) GLOB 'ID[0-9][0-9][0-9][0-9][0-9][0-9]*'
          AND LOWER(TRIM(COALESCE(courier, ''))) IN ('', '—', 'other', 'unassigned')
      `).run();
      if (res.changes > 0) {
        console.log(`✅ [Migration #68] Auto-healed ${res.changes} orders with ID... tracking to InstaLogistics.`);
      }
    } catch (e) {
      console.error('Migration #68 failed:', e.message);
    }
  },

  // 69. Inbound & CS Confirmation Source Attribution (confirm_source, confirmed_at) + safe backfill
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!cols.includes('confirm_source')) {
        db.exec('ALTER TABLE orders ADD COLUMN confirm_source TEXT');
      }
      if (!cols.includes('confirmed_at')) {
        db.exec('ALTER TABLE orders ADD COLUMN confirmed_at TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_orders_store_confirm_source ON orders(store_id, confirm_source)');

      // Idempotent backfill from cs_call_logs (CS Power Dialer confirmed orders)
      let csHealed = 0;
      const hasCsLogs = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cs_call_logs'").get();
      if (hasCsLogs) {
        const csRes = db.prepare(`
          UPDATE orders
          SET confirm_source = 'cs_call',
              confirmed_at = COALESCE(
                NULLIF(confirmed_at, ''),
                (SELECT MIN(cl.created_at) FROM cs_call_logs cl WHERE cl.order_id = orders.id AND cl.outcome = 'confirmed')
              )
          WHERE COALESCE(TRIM(confirm_source), '') = ''
            AND id IN (SELECT DISTINCT order_id FROM cs_call_logs WHERE outcome = 'confirmed')
        `).run();
        csHealed = csRes.changes || 0;
      }

      // Idempotent backfill for explicit Inbound Email / WhatsApp Verified / Inbound tags
      const emailRes = db.prepare(`
        UPDATE orders
        SET confirm_source = 'inbound_email',
            confirmed_at = COALESCE(NULLIF(confirmed_at, ''), NULLIF(status_date, ''), order_date)
        WHERE COALESCE(TRIM(confirm_source), '') = ''
          AND LOWER(COALESCE(tags, '')) LIKE '%email confirm%'
      `).run();

      const waRes = db.prepare(`
        UPDATE orders
        SET confirm_source = 'inbound_wa',
            confirmed_at = COALESCE(NULLIF(confirmed_at, ''), NULLIF(status_date, ''), order_date)
        WHERE COALESCE(TRIM(confirm_source), '') = ''
          AND (
            LOWER(COALESCE(wa_verification_status, '')) = 'verified'
            OR LOWER(COALESCE(tags, '')) LIKE '%inbound confirm%'
            OR LOWER(COALESCE(tags, '')) LIKE '%wa inbound%'
            OR LOWER(COALESCE(tags, '')) LIKE '%whatsapp confirm%'
          )
      `).run();

      const totalBackfilled = csHealed + (emailRes.changes || 0) + (waRes.changes || 0);
      if (totalBackfilled > 0) {
        console.log(`✅ [Migration #69] Backfilled confirm_source on ${totalBackfilled} orders (CS: ${csHealed}, Email: ${emailRes.changes || 0}, WA: ${waRes.changes || 0}).`);
      }
    } catch (e) {
      console.error('Migration #69 failed:', e.message);
    }
  },

  // 70. Inbound Confirmation Bridge Clicks queue (handles early Thank-You clicks before Shopify webhook sync)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS inbound_confirm_clicks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id INTEGER,
          shop_domain TEXT,
          shopify_order_id TEXT,
          order_ref TEXT,
          source TEXT NOT NULL,
          clicked_at TEXT NOT NULL,
          matched_order_id INTEGER,
          user_agent TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_inbound_clicks_unmatched
          ON inbound_confirm_clicks(matched_order_id, store_id, shopify_order_id);
        CREATE INDEX IF NOT EXISTS idx_inbound_clicks_ref
          ON inbound_confirm_clicks(matched_order_id, order_ref);
      `);
    } catch (e) {
      console.error('Migration #70 failed:', e.message);
    }
  },

  // 71. Persist PostEx Order Type (Normal / Reversed / Replacement / Overland) on orders for booking & shipping labels
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
      if (!cols.includes('postex_order_type')) {
        db.exec(`ALTER TABLE orders ADD COLUMN postex_order_type TEXT DEFAULT 'Normal'`);
        console.log('✅ [Migration #71] Added postex_order_type column to orders.');
      }
    } catch (e) {
      console.error('Migration #71 failed:', e.message);
    }
  }
];



