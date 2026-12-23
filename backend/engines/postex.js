const fetch = require('./fetch');
const { postexBreaker } = require('./circuit_breaker');
const API_TIMEOUT = 15000;

/**
 * Fetch registered merchant pickup locations from PostEx API
 * Official PostEx Merchant API v4.1.9: GET /services/integration/api/order/v1/get-merchant-address
 */
async function fetchPostExPickupAddresses(storeOrToken) {
  const token = typeof storeOrToken === 'string' ? storeOrToken.trim() : String(storeOrToken?.postex_token || '').trim();
  if (!token) throw new Error('PostEx Token missing for this store');

  const url = 'https://api.postex.pk/services/integration/api/order/v1/get-merchant-address';
  const response = await fetch(url, {
    method: 'GET',
    headers: { token },
    timeout: 8000,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || (String(data.statusCode) !== '200' && !Array.isArray(data.dist))) {
    throw new Error(data.statusMessage || `PostEx returned HTTP ${response.status}`);
  }

  const rawList = Array.isArray(data.dist) ? data.dist : [];
  return rawList
    .map((item) => ({
      addressCode: String(item.addressCode || item.pickupAddressCode || item.merchantAddressCode || item.code || '').trim(),
      address: String(item.address || item.pickupAddress || '').trim(),
      cityName: String(item.cityName || item.city || '').trim(),
      contactPersonName: String(item.contactPersonName || item.contactName || '').trim(),
      phone1: String(item.phone1 || item.phone || '').trim(),
      phone2: String(item.phone2 || '').trim(),
    }))
    .filter((loc) => loc.addressCode || loc.address);
}

const _defaultPickupCache = new Map(); // Bounded per-token 10-min cache for v3 mandatory pickupAddressCode

async function resolveFallbackPickupCode(postexToken) {
  const key = String(postexToken || '').slice(0, 16);
  const now = Date.now();
  const cached = _defaultPickupCache.get(key);
  if (cached && cached.exp > now) return cached.code;
  try {
    const list = await fetchPostExPickupAddresses(postexToken);
    const firstCode = list.find(l => l.addressCode)?.addressCode || '';
    if (firstCode) {
      if (_defaultPickupCache.size > 20) _defaultPickupCache.clear();
      _defaultPickupCache.set(key, { code: firstCode, exp: now + 10 * 60 * 1000 });
    }
    return firstCode;
  } catch (e) {
    console.warn('[PostEx v3] Auto-fetch pickupAddressCode failed:', e.message);
    return '';
  }
}

/**
 * Creates a real booking in PostEx via v3/create-order (supports Normal, Reversed, Replacement)
 * Supports pickupAddressCode (warehouse selector) & transactionNotes (courier slip remarks)
 */
async function createPostExOrder(store, order, options = {}) {
  return postexBreaker.execute(async () => {
    const { postex_token } = store;
    if (!postex_token) throw new Error('PostEx Token missing for this store');

    // v3/create-order is required by PostEx to honor orderType (Normal / Reversed / Replacement); v1 ignores orderType!
    const url = 'https://api.postex.pk/services/integration/api/order/v3/create-order';

    const city = (order.city || '').trim();
    let pickupCode = String(
      options.pickupAddressCode !== undefined
        ? options.pickupAddressCode
        : (order.pickup_address_code || store.postex_pickup_code || '')
    ).trim();

    if (!pickupCode) {
      pickupCode = await resolveFallbackPickupCode(postex_token);
    }

    const rawRemarks = options.remarks !== undefined
      ? options.remarks
      : (order.courier_remarks || store.default_courier_remarks || '');
    const transactionNotes = String(rawRemarks || '').trim().slice(0, 250);
    const itemsQty = Math.max(1, parseInt(order.items_count, 10) || 1);
    const hasCustomCod = options.codAmount !== undefined && options.codAmount !== null && options.codAmount !== '' && Number.isFinite(Number(options.codAmount));
    const invoicePayment = hasCustomCod
      ? Math.max(0, Math.round(Number(options.codAmount) * 100) / 100)
      : (parseFloat(order.price) || 0);

    // Verified against live PostEx /v1/get-order-types & /v3/create-order: Normal, Reversed, Replacement
    const VALID_ORDER_TYPES = ['Normal', 'Reversed', 'Replacement'];
    const rawOrderType = String(
      options.orderType !== undefined
        ? options.orderType
        : (order.postex_order_type || 'Normal')
    ).trim();
    const matchedOrderType = VALID_ORDER_TYPES.find(
      t => t.toLowerCase() === rawOrderType.toLowerCase()
    ) || (rawOrderType.toLowerCase() === 'reverse' ? 'Reversed' : 'Normal');

    const payload = {
      customerName: order.customer_name,
      customerPhone: order.phone,
      deliveryAddress: order.address,
      cityName: city,
      orderDetail: order.product_titles || 'General Items',
      orderRefNumber: order.ref_number || String(order.shopify_order_id),
      invoicePayment,
      invoiceDivision: 1,
      orderType: matchedOrderType,
      items: itemsQty,
      itemsCount: itemsQty,
      weight: parseFloat(options.weight || order.postex_weight) || 0.5
    };

    if (pickupCode) {
      payload.pickupAddressCode = pickupCode;
    }
    if (transactionNotes) {
      payload.transactionNotes = transactionNotes;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'token': postex_token,
        'Content-Type': 'application/json'
      },
      timeout: API_TIMEOUT,
      body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    console.log(`[PostEx v3 Book] ${payload.orderRefNumber} | type=${matchedOrderType} | pickup=${pickupCode || 'none'} -> status=${data.statusCode || response.status} ${data.dist?.trackingNumber || data.statusMessage || ''}`);

    if (String(data.statusCode) !== '200') {
      throw new Error(data.statusMessage || `PostEx Booking Failed (HTTP ${response.status})`);
    }

    // PostEx usually returns trackingNumber in dist.trackingNumber or similar
    return data.dist?.trackingNumber || data.dist;
  });
}

const POSTEX_FALLBACK_CITIES = [
  "Abbottabad","Adezai","Ali Bandar","Arifwala","Attock","Badin","Bahawalnagar",
  "Bahawalpur","Bannu","Batkhela","Bela","Bhakkar","Bhalwal","Bhimber","Burewala",
  "Chakwal","Chaman","Charsadda","Chichawatni","Chiniot","Chishtian","Dadu",
  "Daska","Daud Khel","Dera Ghazi Khan","Dera Ismail Khan","Dina","Dinga","Dipalpur",
  "Dunyapur","Faisalabad","Fateh Jang","Ghotki","Gilgit","Gojra","Gujar Khan",
  "Gujranwala","Gujrat","Hafizabad","Haripur","Haroonabad","Hasilpur",
  "Haveli Lakha","Hub","Hyderabad","Islamabad","Jacobabad","Jahania","Jampur",
  "Jamshoro","Jaranwala","Jatoi","Jauharabad","Jhelum","Jhang","Kamalia","Kamber",
  "Kamoke","Karachi","Kasur","Khairpur","Khanewal","Kharian","Khushab","Kohat",
  "Kotli","Kotri","Lahore","Layyah","Larkana","Lalamusa","Lodhran","Loralai",
  "Mandi Bahauddin","Mansehra","Mardan","Matiari","Mianwali","Mirpur","Mirpur Khas",
  "Mirpur Mathelo","Multan","Muridke","Muzaffarabad","Muzaffargarh","Narowal",
  "Nawabshah","Nowshera","Nankana Sahib","Okara","Pakpattan","Pasrur","Pattoki",
  "Peshawar","Quetta","Rahim Yar Khan","Rawalpindi","Sadiqabad","Sahiwal","Sambrial",
  "Sanghar","Sargodha","Sheikhupura","Shikarpur","Sialkot","Sillanwali","Sibi",
  "Sukkur","Swabi","Talagang","Taxila","Toba Tek Singh","Turbat","Umerkot","Vehari",
  "Wazirabad","Zhob"
];

function formatPostExCityName(raw) {
  const clean = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  // Keep mixed-case official names untouched (e.g. "Adda Plot", "Dina Nath")
  if (clean !== clean.toUpperCase()) return clean;
  const KEEP_UPPER = new Set(['AJK', 'DHA', 'KPK', 'GB', 'FATA', 'ICT', 'SITE', 'S.I.T.E', 'GT', 'G.T', 'G.T.', 'II', 'III', 'IV', 'R', 'M', 'A', 'B', 'C', 'D']);
  return clean.split(' ').map((word) => {
    const bare = word.replace(/[()]/g, '');
    if (KEEP_UPPER.has(bare)) return word;
    return word.replace(/[A-Z]+/g, (seg) => seg.charAt(0) + seg.slice(1).toLowerCase());
  }).join(' ');
}

function extractActiveDeliveryCities(data) {
  // v2 returns { statusCode: '200', dist: [...] }, v1 returns raw array [...]
  const list = Array.isArray(data) ? data : (Array.isArray(data?.dist) ? data.dist : []);
  const seen = new Map();
  for (const c of list) {
    if (!c) continue;
    // Strictly keep active delivery cities only
    if (c.isDeliveryCity === false || c.isDelivery === false) continue;
    const rawName = typeof c === 'string' ? c : (c.operationalCityName || c.cityName || c.name || '');
    const formatted = formatPostExCityName(rawName);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (!seen.has(key)) seen.set(key, formatted);
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * Fetches official live active PostEx operational delivery cities via v2/get-operational-city
 * (with v1 fallback). Returns { cities, source: 'live' | 'fallback', count }.
 */
async function fetchPostExCitiesDetailed(token) {
  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    const endpoints = [
      'https://api.postex.pk/services/integration/api/order/v2/get-operational-city',
      'https://api.postex.pk/services/integration/api/order/v1/get-operational-city',
    ];
    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: { token: cleanToken },
          timeout: 10000,
        });
        if (!res.ok) {
          console.warn(`⚠️ [PostEx Cities] ${url.split('/order/')[1]} returned HTTP ${res.status}`);
          continue;
        }
        const data = await res.json().catch(() => null);
        const names = extractActiveDeliveryCities(data);
        if (names.length >= 50) {
          return { cities: names, source: 'live', count: names.length };
        }
        console.warn(`⚠️ [PostEx Cities] ${url.split('/order/')[1]} returned ${names.length} cities (statusCode: ${data?.statusCode || 'n/a'})`);
      } catch (err) {
        console.warn(`⚠️ [PostEx Cities] Fetch failed (${url.split('/order/')[1]}):`, err.message);
      }
    }
  }
  return { cities: POSTEX_FALLBACK_CITIES, source: 'fallback', count: POSTEX_FALLBACK_CITIES.length };
}

/**
 * Backwards-compatible wrapper returning array of active PostEx delivery city names.
 */
async function fetchPostExCities(token) {
  const res = await fetchPostExCitiesDetailed(token);
  return res.cities;
}

/**
 * Cancel a booking in PostEx
 */
async function cancelPostExOrder(store, trackingNumber) {
  return postexBreaker.execute(async () => {
    const { postex_token } = store;
    if (!postex_token) throw new Error('PostEx Token missing');

    const url = 'https://api.postex.pk/services/integration/api/order/v1/cancel-order';
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 
        'token': postex_token,
        'Content-Type': 'application/json'
      },
      timeout: API_TIMEOUT,
      body: JSON.stringify({ trackingNumber })
    });

    const data = await response.json().catch(() => ({}));
    if (String(data.statusCode) === '200') {
      return true;
    }
    const msg = String(data.statusMessage || data.message || '').trim();
    // Treat already-cancelled orders on PostEx as cleanly cancelled so ERP doesn't stay stuck
    if (/already\s+cancel/i.test(msg) || /order\s+cancelled/i.test(msg)) {
      console.log(`ℹ️ [PostEx Cancel] ${trackingNumber} already cancelled on PostEx (${msg}).`);
      return true;
    }
    throw new Error(msg || `PostEx rejected cancellation (statusCode: ${data.statusCode || response.status})`);
  });
}

/**
 * Submit Shipper Advice directly to PostEx Portal (Official Save Shipper Advice API)
 * statusId: 1 = Mark Return Requested, 2 = Mark Retry / Reattempt
 */
async function savePostExShipperAdvice(store, trackingNumber, statusId = 2, remarks = '') {
  const postexToken = store?.postex_token || store?.postex_api_key || store?.postex_api_token || process.env.POSTEX_API_KEY;
  if (!postexToken) {
    return { ok: false, statusCode: 'NO_TOKEN', message: 'PostEx API token not configured for this store' };
  }
  const cleanTracking = String(trackingNumber || '').trim();
  if (!cleanTracking) {
    return { ok: false, statusCode: 'NO_TRACKING', message: 'Tracking number missing' };
  }
  const cleanRemarks = String(remarks || (Number(statusId) === 1 ? 'Merchant requested return' : 'Please reattempt delivery')).trim().slice(0, 300);
  const endpoints = [
    'https://api.postex.pk/services/integration/api/order/v2/save-shipper-advice',
    'https://api.postex.pk/services/integration/api/order/v1/save-shipper-advice',
  ];

  let lastResult = { ok: false, statusCode: 'ERR', message: 'PostEx API unreachable' };
  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: {
          'token': postexToken,
          'Content-Type': 'application/json',
        },
        timeout: 5000,
        body: JSON.stringify({
          trackingNumber: cleanTracking,
          statusId: Number(statusId),
          remarks: cleanRemarks,
        }),
      });

      const data = await response.json().catch(() => ({}));
      const msg = String(data.statusMessage || data.message || data.dist || '').trim();
      const sc = String(data.statusCode || response.status || '');
      console.log(`[PostEx SaveShipperAdvice] ${url.includes('/v2/') ? 'v2' : 'v1'} ${cleanTracking} (statusId=${statusId}) -> HTTP ${response.status} | statusCode=${sc} | ${msg}`);

      if (sc === '200' || (response.ok && (!data.statusCode || sc === '200'))) {
        return { ok: true, statusCode: '200', message: msg || 'Saved on PostEx Portal', endpoint: url, raw: data };
      }

      lastResult = { ok: false, statusCode: sc || String(response.status), message: msg || `PostEx returned HTTP ${response.status}`, endpoint: url, raw: data };
      // Only fall back to v1 on 404/405/5xx — if PostEx returned a business validation error (400/422), return it immediately
      if (response.status >= 400 && response.status < 500 && response.status !== 404 && response.status !== 405) {
        return lastResult;
      }
    } catch (err) {
      lastResult = { ok: false, statusCode: 'TIMEOUT', message: err.message || 'PostEx API timeout', endpoint: url };
    }
  }
  return lastResult;
}

/**
 * Fetch saved Shipper Advice remarks directly from PostEx Portal
 */
async function getPostExShipperAdvice(store, trackingNumber) {
  const postexToken = store?.postex_token || store?.postex_api_key || store?.postex_api_token || process.env.POSTEX_API_KEY;
  const cleanTracking = String(trackingNumber || '').trim();
  if (!postexToken || !cleanTracking) return { ok: false, items: [] };

  try {
    const url = `https://api.postex.pk/services/integration/api/order/v1/get-shipper-advice/${encodeURIComponent(cleanTracking)}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'token': postexToken, 'Content-Type': 'application/json' },
      timeout: 5000,
    });
    if (!response.ok) return { ok: false, items: [] };
    const data = await response.json().catch(() => ({}));
    const rawList = Array.isArray(data?.dist) ? data.dist : (data?.dist ? [data.dist] : (Array.isArray(data) ? data : []));
    const items = rawList
      .filter(it => it && (it.remarks || it.shipperAdvice || it.message || it.status))
      .map(it => ({
        remarks: it.remarks || it.shipperAdvice || it.message || '',
        remarksDate: it.remarksDate || it.createdDate || it.dateTime || it.date || '',
        username: it.username || it.Username || it.createdBy || 'PostEx Portal',
        status: it.status || it.statusDescription || '',
      }));
    return { ok: true, items };
  } catch (_) {
    return { ok: false, items: [] };
  }
}

module.exports = {
  createPostExOrder,
  fetchPostExCities,
  fetchPostExCitiesDetailed,
  cancelPostExOrder,
  fetchPostExPickupAddresses,
  savePostExShipperAdvice,
  getPostExShipperAdvice,
};
