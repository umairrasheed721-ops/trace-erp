const { instaworldFetch } = require('./instaworld_http');
const { instaworldBreaker } = require('./circuit_breaker');

const INSTAWORLD_CREATE_URL = 'https://one-be.instaworld.pk/logistics/v1/createShipment';
const INSTAWORLD_CANCEL_URL = 'https://one-be.instaworld.pk/logistics/v1/cancelShipment';

function formatDrfError(data, fallbackMsg) {
  if (!data || typeof data !== 'object') return fallbackMsg;
  if (typeof data.message === 'string' && data.message.trim()) return data.message.trim();
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail.trim();
  if (typeof data.error === 'string' && data.error.trim()) return data.error.trim();
  const parts = [];
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) {
      const flat = v.map(x => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
      parts.push(`${k}: ${flat}`);
    } else if (v !== null && v !== undefined && typeof v !== 'object') {
      parts.push(`${k}: ${v}`);
    }
  }
  return parts.length > 0 ? parts.join(' | ') : fallbackMsg;
}

function normalizePakPhone(rawPhone) {
  const raw = String(rawPhone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('92')) return `0${digits.slice(2)}`;
  if (digits.length === 10 && digits.startsWith('3')) return `0${digits}`;
  return digits || raw;
}

function buildInstaworldItems(order, totalWeight) {
  const safeWeight = Math.max(0.1, parseFloat(totalWeight) || 0.5);
  let parsed = [];
  if (order?.line_items) {
    try {
      const raw = typeof order.line_items === 'string' ? JSON.parse(order.line_items) : order.line_items;
      if (Array.isArray(raw)) parsed = raw.filter(it => it && typeof it === 'object');
    } catch (_) {}
  }

  if (parsed.length > 0) {
    const perLineKg = Math.max(0.1, Math.round((safeWeight / parsed.length) * 100) / 100);
    return parsed.map((it) => {
      const titleParts = [it.title || it.name, it.variant_title || it.variant].filter(Boolean);
      const title = (titleParts.join(' - ') || 'Order Item').slice(0, 150);
      const sku = String(it.sku || order.ref_number || 'ITEM').trim().slice(0, 60);
      const quantity = Math.max(1, parseInt(it.quantity, 10) || 1);
      return { title, sku, kg: perLineKg, quantity };
    });
  }

  return [{
    title: String(order?.product_titles || 'General Items').trim().slice(0, 150) || 'General Items',
    sku: String(order?.ref_number || order?.shopify_order_id || 'ITEM').trim().slice(0, 60),
    kg: safeWeight,
    quantity: Math.max(1, parseInt(order?.items_count, 10) || 1),
  }];
}

function extractTrackingNumber(data) {
  if (!data || typeof data !== 'object') return null;
  const candidates = [
    data.tracking_number,
    data.trackingNumber,
    data.cn,
    data.cn_number,
    data.awb,
    data.data?.tracking_number,
    data.data?.trackingNumber,
    data.shipment?.tracking_number,
    data.result?.tracking_number,
  ];
  for (const c of candidates) {
    if (c !== undefined && c !== null && String(c).trim() !== '') {
      return String(c).trim();
    }
  }
  return null;
}

async function postInstaworldJson(url, payload, proxyUrl, timeoutMs = 15000) {
  const response = await instaworldFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify(payload),
    proxyUrl,
    timeout: timeoutMs,
  });

  const rawText = await response.text();
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch (_) {
    throw new Error(`Instaworld API returned HTTP ${response.status} (non-JSON response)`);
  }
  return { response, data };
}

/**
 * Creates a booking in Instaworld via live Django DRF endpoint:
 * POST https://one-be.instaworld.pk/logistics/v1/createShipment
 * Required body fields: api_key, consignee_first_name, consignee_phone, consignee_address,
 * consignee_city, amount, financial_status ('cod' | 'paid'), items: [{ title, sku, kg, quantity }]
 */
async function createInstaworldOrder(store, order, courierName = null, targetKey = null, options = {}) {
  const apiKey = String(targetKey || store.instaworld_key || store.instaworld_key_backup || store.instaworld_key_3 || '').trim();
  if (!apiKey) throw new Error('Instaworld API Key missing — please configure it in Store Connect');

  const rawRemarks = options.remarks !== undefined
    ? options.remarks
    : (order.courier_remarks || store.default_courier_remarks || '');
  const refPrefix = order.ref_number ? `Order #${String(order.ref_number).replace(/^#/, '')}` : '';
  const combinedRemarks = [refPrefix, String(rawRemarks || '').trim()].filter(Boolean).join(' | ').slice(0, 250);

  const hasCustomCod = options.codAmount !== undefined && options.codAmount !== null && options.codAmount !== '' && Number.isFinite(Number(options.codAmount));
  const codAmount = hasCustomCod
    ? Math.max(0, Math.round(Number(options.codAmount) * 100) / 100)
    : Math.max(0, Math.round((parseFloat(order.price) || 0) * 100) / 100);

  const fullName = String(order.customer_name || 'Customer').trim() || 'Customer';
  const nameParts = fullName.split(/\s+/);
  const firstName = nameParts[0] || 'Customer';
  const lastName = nameParts.slice(1).join(' ');

  const totalWeight = parseFloat(options.weight || order.postex_weight) || 0.5;
  const items = buildInstaworldItems(order, totalWeight);

  const payload = {
    api_key: apiKey,
    consignee_first_name: firstName,
    consignee_phone: normalizePakPhone(order.phone),
    consignee_address: String(order.address || order.city || 'N/A').trim(),
    consignee_city: String(order.city || '').trim(),
    amount: codAmount,
    financial_status: codAmount > 0 ? 'cod' : 'paid',
    items,
  };

  if (lastName) payload.consignee_last_name = lastName;
  const emailClean = String(order.email || '').trim();
  if (emailClean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClean)) {
    payload.consignee_email = emailClean;
  }
  if (combinedRemarks) payload.remarks = combinedRemarks;

  // Only pass explicit sub-courier if explicitly specified (otherwise let Instaworld use the API key's assigned courier)
  const explicitCourier = options.explicitCourier || (courierName && !['instaworld', 'default', 'auto'].includes(String(courierName).toLowerCase().trim()) ? String(courierName).trim() : '');
  if (explicitCourier) {
    payload.courier = explicitCourier;
  }

  // Execute network call via circuit breaker (validation 4xx errors return inside without tripping breaker!)
  const result = await instaworldBreaker.execute(async () => {
    let { response, data } = await postInstaworldJson(INSTAWORLD_CREATE_URL, payload, store.gas_proxy_url);

    // Smart fallback: if account rejects explicit courier (e.g. Leopards key given 'TCS'), retry once without courier so key default applies
    if (!response.ok && payload.courier && response.status === 400) {
      const errStr = JSON.stringify(data || '').toLowerCase();
      if (errStr.includes('courier')) {
        const retryPayload = { ...payload };
        delete retryPayload.courier;
        ({ response, data } = await postInstaworldJson(INSTAWORLD_CREATE_URL, retryPayload, store.gas_proxy_url));
      }
    }

    // Only throw inside breaker on 5xx server faults; return 4xx/2xx cleanly so validation errors never trip breaker
    if (response.status >= 500) {
      throw new Error(formatDrfError(data, `Instaworld Server Error (HTTP ${response.status})`));
    }
    return { response, data };
  });

  const { response, data } = result;
  const trackingNumber = extractTrackingNumber(data);

  if (!response.ok || data?.success === false || !trackingNumber) {
    throw new Error(formatDrfError(data, `Instaworld Booking Failed (HTTP ${response.status})`));
  }

  return trackingNumber;
}

/**
 * Cancel a booking in Instaworld via live Django DRF endpoint:
 * POST https://one-be.instaworld.pk/logistics/v1/cancelShipment
 */
async function cancelInstaworldOrder(store, trackingNumber) {
  const keys = Array.from(new Set([store.instaworld_key, store.instaworld_key_backup, store.instaworld_key_3].filter(Boolean)));
  if (keys.length === 0) throw new Error('Instaworld API Key missing');

  let lastError = null;

  for (const key of keys) {
    try {
      const { response, data } = await postInstaworldJson(
        INSTAWORLD_CANCEL_URL,
        { api_key: String(key).trim(), tracking_number: String(trackingNumber).trim() },
        store.gas_proxy_url,
        10000
      );
      if (response.ok && data?.success !== false && !data?.error) {
        return true;
      }
      lastError = new Error(formatDrfError(data, `Instaworld Cancel Failed (HTTP ${response.status})`));
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) throw lastError;
  return false;
}

/**
 * Fetch Instaworld cities (returns empty array gracefully so logistics.js static city matcher handles normalization cleanly)
 */
async function fetchInstaworldCities() {
  return [];
}

module.exports = {
  createInstaworldOrder,
  cancelInstaworldOrder,
  fetchInstaworldCities,
  buildInstaworldItems,
  normalizePakPhone,
  extractTrackingNumber,
  formatDrfError,
};
