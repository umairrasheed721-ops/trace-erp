/**
 * services/costHealService.js
 * Pure, Express-free helper to propagate verified product_master_costs (SKU -> Variant ID -> Explicit Alias)
 * onto unlocked / zero-cost orders without importing Express routes or auth middleware.
 */
const db = require('../db');

function healCostsForStore(storeId) {
  const sid = Number(storeId);
  if (!sid) return 0;

  const catalog = db.prepare('SELECT id, shopify_variant_id, sku, parent_title, variant_title, landed_cost, packaging_cost, shopify_cost FROM product_master_costs WHERE store_id = ?').all(sid);
  const aliases = db.prepare('SELECT * FROM product_aliases WHERE store_id = ?').all(sid);
  const orders = db.prepare('SELECT id, cost, line_items, product_titles, delivery_status FROM orders WHERE store_id = ? AND (cost = 0 OR cost IS NULL OR cost_locked = 0) AND items_count > 0').all(sid);
  let healedCount = 0;

  const updateStmt = db.prepare("UPDATE orders SET cost = ?, packaging_cost = ?, cost_locked = (CASE WHEN delivery_status IN ('Delivered', 'Return Received') THEN 1 ELSE 0 END) WHERE id = ?");

  db.transaction(() => {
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

          // STRICT MATCHING: 1. SKU -> 2. Shopify Variant ID -> 3. Explicit Admin Alias
          if (sku) {
            const skuMatches = catalog.filter(c => c.sku && String(c.sku).trim().toLowerCase() === sku.toLowerCase());
            if (skuMatches.length > 0) {
              skuMatches.sort((a, b) => ((b.landed_cost > 0 ? 1 : 0) - (a.landed_cost > 0 ? 1 : 0)));
              matchRow = skuMatches[0];
            }
          }

          if (!matchRow && numericVariantId) {
            matchRow = catalog.find(c =>
              c.shopify_variant_id &&
              (String(c.shopify_variant_id).includes(numericVariantId) || String(c.shopify_variant_id) === gidVariantId)
            );
          }

          if (!matchRow && pName) {
            const alias = aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim() &&
              (!a.alias_variant || a.alias_variant.toLowerCase().trim() === vName.toLowerCase().trim())
            ) || aliases.find(a =>
              vName && a.alias_title.toLowerCase().trim() === `${pName} - ${vName}`.toLowerCase().trim()
            ) || aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim()
            );

            if (alias) {
              if (alias.target_master_cost_id) matchRow = catalog.find(c => c.id === alias.target_master_cost_id);
              if (!matchRow && alias.target_sku) matchRow = catalog.find(c => c.sku && c.sku.toLowerCase().trim() === alias.target_sku.toLowerCase().trim());
              if (!matchRow && alias.target_variant_id) matchRow = catalog.find(c => c.shopify_variant_id && String(c.shopify_variant_id).includes(String(alias.target_variant_id)));
            }
          }

          if (matchRow && (matchRow.landed_cost || 0) > 0) {
            totalLanded += matchRow.landed_cost * qty;
            totalPackaging += (matchRow.packaging_cost || 0) * qty;
          } else {
            hasMissingCostItem = true;
          }
        }
      } else if (order.product_titles) {
        const regex = /(.*?)\s\(x(\d+)\)(?:,\s|$)/g;
        let match;
        let titlesCount = 0;
        while ((match = regex.exec(order.product_titles)) !== null) {
          titlesCount++;
          const fullName = match[1].trim();
          const qty = parseInt(match[2], 10) || 0;
          const parts = fullName.split(' - ');
          const pName = parts[0].trim();
          const vName = parts.length > 1 ? parts.slice(1).join(' - ').trim() : '';

          let matchRow = null;
          if (pName) {
            const alias = aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim() &&
              (!a.alias_variant || a.alias_variant.toLowerCase().trim() === vName.toLowerCase().trim())
            ) || aliases.find(a =>
              vName && a.alias_title.toLowerCase().trim() === `${pName} - ${vName}`.toLowerCase().trim()
            ) || aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim()
            );

            if (alias) {
              if (alias.target_master_cost_id) matchRow = catalog.find(c => c.id === alias.target_master_cost_id);
              if (!matchRow && alias.target_sku) matchRow = catalog.find(c => c.sku && c.sku.toLowerCase().trim() === alias.target_sku.toLowerCase().trim());
              if (!matchRow && alias.target_variant_id) matchRow = catalog.find(c => c.shopify_variant_id && String(c.shopify_variant_id).includes(String(alias.target_variant_id)));
            }
          }

          if (matchRow && (matchRow.landed_cost || 0) > 0) {
            totalLanded += matchRow.landed_cost * qty;
            totalPackaging += (matchRow.packaging_cost || 0) * qty;
          } else {
            hasMissingCostItem = true;
          }
        }
        if (titlesCount === 0) hasMissingCostItem = true;
      } else {
        hasMissingCostItem = true;
      }

      const currentCost = order.cost || 0;
      const finalCost = hasMissingCostItem ? 0 : Math.round(totalLanded * 100) / 100;
      const finalPackaging = hasMissingCostItem ? 0 : Math.round(totalPackaging * 100) / 100;

      if (finalCost !== currentCost || (finalCost === 0 && currentCost > 0)) {
        updateStmt.run(finalCost, finalPackaging, order.id);
        healedCount++;
      }
    }
  })();

  return healedCount;
}

module.exports = { healCostsForStore };
