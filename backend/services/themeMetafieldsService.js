const fetch = require('../engines/fetch');

const SHOPIFY_GQL_VERSION = '2024-10';
const METAFIELD_TIMEOUT_MS = 7000;
const SHOPIFY_MAX_PINNED_FALLBACK_KEYWORDS = ['pin', 'limit', 'maximum'];

// Permanently frozen Shopify stores — excluded from all theme & metafield pushes
const FROZEN_THEME_STORE_DOMAINS = ['1i7tnb-bb.myshopify.com'];

const isFrozenThemeStore = (shopDomain) =>
  FROZEN_THEME_STORE_DOMAINS.includes(String(shopDomain || '').trim().toLowerCase());

// Single source of truth for all 23 Product Metafield Definitions required by trace-dynamic-theme.zip
const THEME_METAFIELD_DEFINITIONS = [
  // Bundle Engine (11)
  { group: 'bundle', name: 'Show Buy Bundle Button', key: 'show_bundle_button', type: 'boolean', description: 'Enable CHOOSE BUNDLE button on collection card' },
  { group: 'bundle', name: 'Bundle Deal Target', key: 'bundle_deal_target', type: 'single_line_text_field', description: 'Target deal parameter (e.g. addon_3, addon_2) or custom URL' },
  { group: 'bundle', name: 'Bundle Button Text', key: 'bundle_button_text', type: 'single_line_text_field', description: 'Custom text for collection card bundle button (e.g. BUY BUNDLE)' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - 0. Addon Products', key: 'bundle_addon_products', type: 'list.product_reference', description: 'List of add-on products shown as combo tiers in CRO funnel' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 1 (2-in-1) Discount Code', key: 'bundle_2in1_discount_code', type: 'single_line_text_field', description: 'Discount code auto-applied at checkout for 2-in-1 combo' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 2 (3-Piece) Discount Code', key: 'bundle_3in1_discount_code', type: 'single_line_text_field', description: 'Discount code auto-applied at checkout for 3-piece set' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 3 (VIP 4-Piece) Discount Code', key: 'bundle_4in1_discount_code', type: 'single_line_text_field', description: 'Discount code auto-applied at checkout for VIP 4-piece mega pack' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 1 (2-in-1) Discount Amount (Rs)', key: 'bundle_2in1_discount_amount', type: 'number_integer', description: 'Discount amount subtracted for 2-in-1 combo' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 2 (3-Piece) Discount Amount (Rs)', key: 'bundle_3in1_discount_amount', type: 'number_integer', description: 'Discount amount subtracted for 3-piece set' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Tier 3 (VIP 4-Piece) Discount Amount (Rs)', key: 'bundle_4in1_discount_amount', type: 'number_integer', description: 'Discount amount subtracted for VIP 4-piece mega pack' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Hard Hide Pack of 1', key: 'hide_single_pack', type: 'boolean', description: 'Completely hide Pack of 1 option and force Pack of 2+ to boost AOV' },
  { group: 'bundle', name: '🎁 BUNDLE ENGINE - Use Native Sub-Product Pickers', key: 'use_shopify_bundle_pickers', type: 'boolean', description: 'Enable separate per-component variant option pickers while retaining TRACE CRO Master Funnel checkout' },

  // Checkout & Payment Rules (3)
  { group: 'payment', name: 'Advance Only', key: 'advance_only', type: 'boolean', description: 'Require 100% advance payment for this product' },
  { group: 'payment', name: 'COD Only', key: 'cod_only', type: 'boolean', description: 'Disable Advance Payment and allow Cash on Delivery only' },
  { group: 'payment', name: 'Hide Bundles', key: 'hide_bundles', type: 'boolean', description: 'Hide package bundle deals for this product' },

  // Media & Product UX (5)
  { group: 'media', name: 'Size Chart', key: 'size_chart', type: 'file_reference', description: 'Size Chart image displayed in product page modal' },
  { group: 'media', name: 'Product Video', key: 'product_video', type: 'file_reference', description: 'Product Video MP4 file rendered in gallery/CRO player' },
  { group: 'media', name: 'Linked Color Products', key: 'linked_color_products', type: 'list.product_reference', description: 'Linked Color Products for cross-product color swatches' },
  { group: 'media', name: 'Redirect Target Product', key: 'redirect_target_product', type: 'product_reference', description: 'Target Product to redirect customer to' },
  { group: 'media', name: 'Redirect Default Deal', key: 'redirect_default_deal', type: 'single_line_text_field', description: 'Default Deal to pre-select (addon_2, addon_3)' },

  // Collection & Variant Display (3)
  { group: 'collection', name: 'Hide Sold Out Variants & Images', key: 'hide_sold_out', type: 'boolean', description: 'Hide sold out variants and their corresponding images from swatches, modals, and gallery' },
  { group: 'collection', name: 'Show Variants as Individual Cards in Collection', key: 'show_variants_in_collection', type: 'boolean', description: 'Render product variants as separate cards in collection product grid' },
  { group: 'collection', name: 'Hide Sold Out Variants in Collection', key: 'hide_sold_out_variants_in_collection', type: 'boolean', description: 'Hide sold out variant cards from collection grid' },
];

const LIST_DEFS_QUERY = `
  query ListProductCustomMetafields {
    metafieldDefinitions(ownerType: PRODUCT, namespace: "custom", first: 100) {
      nodes {
        id
        name
        namespace
        key
        pinnedPosition
        type { name }
      }
    }
  }
`;

const CREATE_DEF_MUTATION = `
  mutation CreateMetafieldDefinition($definition: MetafieldDefinitionInput!) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition { id name namespace key pinnedPosition type { name } }
      userErrors { field message code }
    }
  }
`;

async function runShopifyGql(store, query, variables = undefined, timeout = METAFIELD_TIMEOUT_MS) {
  const res = await fetch(`https://${store.shop_domain}/admin/api/${SHOPIFY_GQL_VERSION}/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': store.access_token,
    },
    timeout,
    retries: 2,
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function auditStoreMetafields(store, { timeout = METAFIELD_TIMEOUT_MS } = {}) {
  if (!store || !store.shop_domain || !store.access_token || store.access_token === 'PENDING') {
    return {
      ok: false,
      error: 'Store not authorized',
      total: THEME_METAFIELD_DEFINITIONS.length,
      installed_count: 0,
      missing_count: THEME_METAFIELD_DEFINITIONS.length,
      pinned_count: 0,
      items: THEME_METAFIELD_DEFINITIONS.map(d => ({ ...d, installed: false, pinned: false, shopify_id: null })),
    };
  }

  try {
    const gqlRes = await runShopifyGql(store, LIST_DEFS_QUERY, undefined, timeout);
    if (!gqlRes.ok || gqlRes.data?.errors?.length) {
      const errMsg = gqlRes.data?.errors?.[0]?.message || `Shopify HTTP ${gqlRes.status}`;
      return {
        ok: false,
        error: errMsg,
        total: THEME_METAFIELD_DEFINITIONS.length,
        installed_count: 0,
        missing_count: THEME_METAFIELD_DEFINITIONS.length,
        pinned_count: 0,
        items: THEME_METAFIELD_DEFINITIONS.map(d => ({ ...d, installed: false, pinned: false, shopify_id: null })),
      };
    }

    const nodes = gqlRes.data?.data?.metafieldDefinitions?.nodes || [];
    const existingByKey = new Map();
    for (const n of nodes) {
      if (n && n.key) existingByKey.set(String(n.key).toLowerCase(), n);
    }

    let installedCount = 0;
    let pinnedCount = 0;
    const items = THEME_METAFIELD_DEFINITIONS.map(def => {
      const match = existingByKey.get(def.key.toLowerCase());
      const installed = Boolean(match);
      const pinned = Boolean(match && match.pinnedPosition !== null && match.pinnedPosition !== undefined);
      if (installed) installedCount++;
      if (pinned) pinnedCount++;
      return {
        ...def,
        installed,
        pinned,
        shopify_id: match?.id || null,
        existing_type: match?.type?.name || null,
      };
    });

    return {
      ok: true,
      frozen: isFrozenThemeStore(store.shop_domain),
      total: THEME_METAFIELD_DEFINITIONS.length,
      installed_count: installedCount,
      missing_count: THEME_METAFIELD_DEFINITIONS.length - installedCount,
      pinned_count: pinnedCount,
      items,
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      total: THEME_METAFIELD_DEFINITIONS.length,
      installed_count: 0,
      missing_count: THEME_METAFIELD_DEFINITIONS.length,
      pinned_count: 0,
      items: THEME_METAFIELD_DEFINITIONS.map(d => ({ ...d, installed: false, pinned: false, shopify_id: null })),
    };
  }
}

async function syncStoreMetafields(store, { pin = true } = {}) {
  if (!store || !store.shop_domain || !store.access_token || store.access_token === 'PENDING') {
    return { success: false, error: 'Store is missing a valid Shopify access token.' };
  }

  if (isFrozenThemeStore(store.shop_domain)) {
    return {
      success: false,
      frozen: true,
      error: `Store ${store.shop_domain} is permanently FROZEN — metafield & theme pushes are strictly blocked.`,
    };
  }

  // First audit existing definitions in 1 GraphQL call so we only create what's missing
  const preAudit = await auditStoreMetafields(store);
  const existingKeys = new Set(
    (preAudit.ok ? preAudit.items : []).filter(it => it.installed).map(it => it.key.toLowerCase())
  );

  const registered = [];
  const skipped = [];
  const errors = [];
  let pinnedFallbackCount = 0;

  for (const def of THEME_METAFIELD_DEFINITIONS) {
    if (existingKeys.has(def.key.toLowerCase())) {
      skipped.push(`custom.${def.key}: Already registered`);
      continue;
    }

    const baseInput = {
      name: def.name,
      namespace: 'custom',
      key: def.key,
      type: def.type,
      ownerType: 'PRODUCT',
      description: def.description,
    };

    try {
      let attemptInput = pin ? { ...baseInput, pin: true } : baseInput;
      let gqlRes = await runShopifyGql(store, CREATE_DEF_MUTATION, { definition: attemptInput });
      let created = gqlRes.data?.data?.metafieldDefinitionCreate?.createdDefinition;
      let userErrors = gqlRes.data?.data?.metafieldDefinitionCreate?.userErrors || [];

      // If Shopify rejected pin:true (e.g. store reached Shopify's 20 pinned definitions limit), retry without pin
      if (!created && pin && userErrors.length > 0) {
        const msgLower = userErrors.map(e => String(e.message || '')).join(' ').toLowerCase();
        if (SHOPIFY_MAX_PINNED_FALLBACK_KEYWORDS.some(k => msgLower.includes(k))) {
          gqlRes = await runShopifyGql(store, CREATE_DEF_MUTATION, { definition: baseInput });
          created = gqlRes.data?.data?.metafieldDefinitionCreate?.createdDefinition;
          userErrors = gqlRes.data?.data?.metafieldDefinitionCreate?.userErrors || [];
          if (created) pinnedFallbackCount++;
        }
      }

      if (created) {
        registered.push(`custom.${def.key} (${created.name})`);
      } else if (userErrors.length > 0) {
        const msg = userErrors[0].message || 'Skipped';
        if (msg.toLowerCase().includes('already exists') || msg.toLowerCase().includes('in use') || msg.toLowerCase().includes('taken')) {
          skipped.push(`custom.${def.key}: ${msg}`);
        } else {
          errors.push(`custom.${def.key}: ${msg}`);
        }
      } else {
        errors.push(`custom.${def.key}: ${JSON.stringify(gqlRes.data?.errors || gqlRes.data || 'Unknown error').slice(0, 180)}`);
      }
    } catch (err) {
      errors.push(`custom.${def.key}: ${err.message}`);
    }
  }

  return {
    success: errors.length === 0,
    id: store.id,
    name: store.store_name || store.shop_domain,
    domain: store.shop_domain,
    total: THEME_METAFIELD_DEFINITIONS.length,
    registered,
    skipped,
    errors,
    pinned_fallback_count: pinnedFallbackCount,
  };
}

// Fire-and-forget auto-registration right after a store is connected (OAuth callback or Direct Token)
function triggerAutoMetafieldsOnConnect(store) {
  if (!store || !store.shop_domain || !store.access_token || store.access_token === 'PENDING') return false;
  if (isFrozenThemeStore(store.shop_domain)) return false;

  setImmediate(async () => {
    try {
      const result = await syncStoreMetafields(store, { pin: true });
      console.log(
        `🏷️ [Auto-Metafields] ${store.shop_domain}: created=${result.registered?.length || 0}, existing=${result.skipped?.length || 0}, errors=${result.errors?.length || 0}`
      );
    } catch (err) {
      console.warn(`⚠️ [Auto-Metafields] Background sync failed for ${store.shop_domain}:`, err.message);
    }
  });
  return true;
}

module.exports = {
  FROZEN_THEME_STORE_DOMAINS,
  THEME_METAFIELD_DEFINITIONS,
  isFrozenThemeStore,
  auditStoreMetafields,
  syncStoreMetafields,
  triggerAutoMetafieldsOnConnect,
};
