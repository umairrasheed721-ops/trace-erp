const crypto = require('crypto');
const fetch = globalThis.fetch || require('node-fetch');

const META_GRAPH_VERSION = 'v27.0';
const DEFAULT_META_PIXEL_ID = '420538950407981';

function sha256(value) {
  if (!value) return null;
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * Normalize Pakistani / international phone to Meta CAPI spec:
 * digits only with country code, no leading '+' or '00' (e.g. 923305696448).
 */
function normalizeMetaPhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0092')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('03') && digits.length === 11) {
    digits = '92' + digits.slice(1);
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = '92' + digits;
  }
  return digits;
}

function normalizeMetaEmail(raw) {
  if (!raw) return '';
  const cleaned = String(raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : '';
}

function normalizeMetaNameOrCity(raw) {
  if (!raw) return '';
  return String(raw).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractFbclidFromUrl(urlStr) {
  if (!urlStr) return '';
  try {
    const parsed = new URL(String(urlStr), 'https://tracepk.com');
    return (parsed.searchParams.get('fbclid') || '').trim();
  } catch (_) {
    const match = String(urlStr).match(/[?&]fbclid=([^&#]+)/i);
    return match ? decodeURIComponent(match[1]).trim() : '';
  }
}

function resolveFbc(fbc, fbclid, landingSite, timestampMs = Date.now()) {
  const cleanFbc = String(fbc || '').trim();
  if (cleanFbc && cleanFbc.startsWith('fb.')) return cleanFbc;
  const cleanClickId = String(fbclid || '').trim() || extractFbclidFromUrl(landingSite);
  if (cleanClickId) {
    return `fb.1.${timestampMs}.${cleanClickId}`;
  }
  return '';
}

function buildUserData({
  phone,
  email,
  firstName,
  lastName,
  city,
  country = 'pk',
  externalId,
  fbp,
  fbc,
  fbclid,
  landingSite,
  clientIp,
  clientUserAgent
}) {
  const userData = {};

  const normPhone = normalizeMetaPhone(phone);
  if (normPhone) userData.ph = [sha256(normPhone)];

  const normEmail = normalizeMetaEmail(email);
  if (normEmail) userData.em = [sha256(normEmail)];

  const normFn = normalizeMetaNameOrCity(firstName);
  if (normFn) userData.fn = [sha256(normFn)];

  const normLn = normalizeMetaNameOrCity(lastName);
  if (normLn && normLn !== '.') userData.ln = [sha256(normLn)];

  const normCt = normalizeMetaNameOrCity(city);
  if (normCt) userData.ct = [sha256(normCt)];

  const normCountry = normalizeMetaNameOrCity(country || 'pk');
  if (normCountry) userData.country = [sha256(normCountry)];

  const normExt = String(externalId || normPhone || '').trim();
  if (normExt) userData.external_id = [sha256(normExt)];

  const cleanFbp = String(fbp || '').trim();
  if (cleanFbp && cleanFbp.startsWith('fb.')) userData.fbp = cleanFbp;

  const resolvedFbc = resolveFbc(fbc, fbclid, landingSite);
  if (resolvedFbc) userData.fbc = resolvedFbc;

  const cleanIp = String(clientIp || '').trim();
  if (cleanIp && cleanIp !== '::1' && cleanIp !== '127.0.0.1') {
    userData.client_ip_address = cleanIp;
  }

  const cleanUa = String(clientUserAgent || '').trim();
  if (cleanUa) userData.client_user_agent = cleanUa;

  return userData;
}

/**
 * Sends a server-side Meta Conversions API (CAPI) event.
 * Non-blocking and safe: never throws uncaught errors and never logs secrets.
 */
async function sendMetaCapiEvent({
  eventName,
  eventId,
  eventTime = Math.floor(Date.now() / 1000),
  eventSourceUrl = 'https://tracepk.com/',
  actionSource = 'website',
  userDataParams = {},
  customData = {},
  pixelId = process.env.META_PIXEL_ID || DEFAULT_META_PIXEL_ID,
  accessToken = process.env.META_CAPI_ACCESS_TOKEN || '',
  testEventCode = process.env.META_CAPI_TEST_EVENT_CODE || null
}) {
  if (!accessToken || !pixelId) {
    return { sent: false, reason: 'missing_capi_credentials' };
  }

  const userData = buildUserData(userDataParams);
  const hasStrongMatcher = Boolean(userData.ph || userData.em || userData.fbp || userData.fbc);
  if (!hasStrongMatcher) {
    return { sent: false, reason: 'insufficient_user_data' };
  }

  const eventPayload = {
    event_name: eventName,
    event_time: eventTime,
    event_id: String(eventId || `${eventName.toLowerCase()}_${Date.now()}`),
    action_source: actionSource,
    event_source_url: eventSourceUrl,
    user_data: userData,
    custom_data: customData
  };

  const requestBody = { data: [eventPayload] };
  if (testEventCode) {
    requestBody.test_event_code = String(testEventCode);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      }
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      console.warn(`[Meta CAPI] ${eventName} (${eventPayload.event_id}) rejected: ${msg}`);
      return { sent: false, reason: msg, status: res.status };
    }

    console.log(
      `[Meta CAPI] ${eventName} sent (${eventPayload.event_id}) -> events_received=${data.events_received ?? 1}` +
      ` [matchers: ${Object.keys(userData).join(',')}]`
    );
    return {
      sent: true,
      event_id: eventPayload.event_id,
      events_received: data.events_received ?? 1,
      matchers: Object.keys(userData)
    };
  } catch (err) {
    console.warn(`[Meta CAPI] ${eventName} network error: ${err.message}`);
    return { sent: false, reason: err.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Identity-bridge InitiateCheckout event fired when a WhatsApp Draft Order is created.
 * Links the visitor's _fbc/_fbp/IP/UA to their WhatsApp phone + email in Meta's Identity Graph
 * BEFORE the draft order is completed as Paid in Shopify, so Shopify's native Meta CAPI
 * Purchase event attributes cleanly with ZERO purchase duplication.
 */
async function sendDraftOrderInitiateCheckout({
  draftOrderId,
  eventId,
  phone,
  email,
  firstName,
  lastName,
  city,
  fbp,
  fbc,
  fbclid,
  landingSite,
  clientIp,
  clientUserAgent,
  value,
  items = [],
  pixelId,
  accessToken,
  testEventCode
}) {
  const contentIds = (items || [])
    .map(i => String(i.variant_id || i.id || '').trim())
    .filter(Boolean);
  const numItems = (items || []).reduce((sum, i) => sum + (Number(i.quantity) || 1), 0) || 1;

  const customData = {
    currency: 'PKR',
    content_type: 'product_variant',
    num_items: numItems
  };
  if (Number(value) > 0) customData.value = Number(value);
  if (contentIds.length > 0) customData.content_ids = contentIds;

  return sendMetaCapiEvent({
    eventName: 'InitiateCheckout',
    eventId: eventId || `wa_ic_${draftOrderId}`,
    eventSourceUrl: landingSite && /^https?:\/\//i.test(landingSite) ? landingSite : 'https://tracepk.com/',
    actionSource: 'website',
    userDataParams: {
      phone,
      email,
      firstName,
      lastName,
      city,
      country: 'pk',
      externalId: normalizeMetaPhone(phone) || String(draftOrderId || ''),
      fbp,
      fbc,
      fbclid,
      landingSite,
      clientIp,
      clientUserAgent
    },
    customData,
    pixelId,
    accessToken,
    testEventCode
  });
}

module.exports = {
  normalizeMetaPhone,
  normalizeMetaEmail,
  normalizeMetaNameOrCity,
  extractFbclidFromUrl,
  resolveFbc,
  buildUserData,
  sendMetaCapiEvent,
  sendDraftOrderInitiateCheckout
};
