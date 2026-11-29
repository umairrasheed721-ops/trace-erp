/**
 * 📸 orderSummaryCard.js
 * Generates a high-res, multi-product order summary canvas card
 * and writes it directly to the OS clipboard as a PNG image for instant pasting into WhatsApp.
 *
 * Bulletproof Image Loading (Zero 🛍️ Fallbacks on Valid Products):
 * 1. Auto-resolves missing item images from `/api/orders/:id/details` if needed.
 * 2. Shrinks Shopify CDN images via `?width=600&_cors=1` (prevents 3s timeouts & Chrome non-CORS cache poisoning).
 * 3. Uses CORS fetch → Blob → ObjectURL with automatic same-origin `/api/orders/image-proxy` fallback.
 */

const DIRECT_IMG_TIMEOUT_MS = 7000
const PROXY_IMG_TIMEOUT_MS = 8500

const getItemImageUrl = (it) => (it?.image_url || it?.image || it?.src || it?.img || it?.variant_image_url || '').trim()

const normalizeShopifyImageUrl = (rawUrl) => {
  if (!rawUrl) return ''
  let url = String(rawUrl).trim()
  if (url.startsWith('//')) url = 'https:' + url
  if (url.startsWith('http://')) url = 'https://' + url.slice(7)
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() === 'cdn.shopify.com') {
      if (!parsed.searchParams.has('width')) parsed.searchParams.set('width', '600')
      // Cache-key isolation from non-CORS <img> tags (Shopify CDN sends `Vary: Accept`, not `Vary: Origin`)
      parsed.searchParams.set('_cors', '1')
    }
    return parsed.toString()
  } catch (_) {
    return url
  }
}

const blobToImage = (blob, objectUrlsToRevoke) => new Promise((resolve) => {
  if (!blob || blob.size === 0) return resolve(null)
  const objUrl = URL.createObjectURL(blob)
  objectUrlsToRevoke.push(objUrl)
  const img = new Image()
  const timer = setTimeout(() => resolve(null), 4000)
  img.onload = () => { clearTimeout(timer); resolve(img) }
  img.onerror = () => { clearTimeout(timer); resolve(null) }
  img.src = objUrl
})

const fetchImageBlob = async (url, { timeoutMs = DIRECT_IMG_TIMEOUT_MS, mode = 'cors', headers = {} } = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { mode, cache: 'no-store', headers, signal: controller.signal })
    if (!res.ok) return null
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) return null
    return await res.blob()
  } catch (_) {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function loadCanvasImageSafe(rawUrl, objectUrlsToRevoke = []) {
  if (!rawUrl) return null

  const cleanDirectUrl = normalizeShopifyImageUrl(rawUrl)
  const token = localStorage.getItem('trace_token') || localStorage.getItem('token') || ''

  // Tier 1: Direct CORS fetch (resized + cache-isolated to bypass Chrome's non-CORS disk cache)
  if (cleanDirectUrl.startsWith('https://') || cleanDirectUrl.startsWith('/')) {
    const blob = await fetchImageBlob(cleanDirectUrl, {
      timeoutMs: DIRECT_IMG_TIMEOUT_MS,
      mode: cleanDirectUrl.startsWith('/') ? 'same-origin' : 'cors',
      headers: cleanDirectUrl.startsWith('/') && token ? { Authorization: `Bearer ${token}` } : {}
    })
    if (blob) {
      const img = await blobToImage(blob, objectUrlsToRevoke)
      if (img && img.naturalWidth > 0) return img
    }
  }

  // Tier 2: Same-origin backend image proxy fallback (100% immune to third-party CORS/ISP issues)
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://') || rawUrl.startsWith('//')) {
    const absoluteUrl = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl.replace(/^http:\/\//i, 'https://')
    const proxyUrl = `/api/orders/image-proxy?url=${encodeURIComponent(absoluteUrl)}`
    const proxyBlob = await fetchImageBlob(proxyUrl, {
      timeoutMs: PROXY_IMG_TIMEOUT_MS,
      mode: 'same-origin',
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    })
    if (proxyBlob) {
      const img = await blobToImage(proxyBlob, objectUrlsToRevoke)
      if (img && img.naturalWidth > 0) return img
    }
  }

  return null
}

const parseItemsFromOrder = (order) => {
  const fromParsed = Array.isArray(order?.line_items_parsed) ? order.line_items_parsed : []
  let fromRaw = []
  if (Array.isArray(order?.line_items)) {
    fromRaw = order.line_items
  } else if (typeof order?.line_items === 'string' && order.line_items.trim()) {
    try { fromRaw = JSON.parse(order.line_items) } catch (_) {}
  }

  const rawHasImgs = fromRaw.some(it => Boolean(getItemImageUrl(it)))
  const parsedHasImgs = fromParsed.some(it => Boolean(getItemImageUrl(it)))

  if (rawHasImgs && !parsedHasImgs) return fromRaw
  if (parsedHasImgs) return fromParsed
  if (fromRaw.length > 0) return fromRaw
  if (fromParsed.length > 0) return fromParsed

  if (order?.product_titles) {
    return String(order.product_titles).split(',').map(raw => {
      const clean = raw.trim()
      const qtyMatch = clean.match(/\(x(\d+)\)$/i)
      const quantity = qtyMatch ? parseInt(qtyMatch[1], 10) : 1
      const title = clean.replace(/\s*\(x\d+\)$/i, '').trim()
      return { title, quantity }
    }).filter(it => it.title)
  }
  return []
}

export async function copyOrderPhotoCard(order, options = {}) {
  const isBool = typeof options === 'boolean'
  const showToast = isBool ? options : (options.showToast ?? false)
  const addToast = (!isBool && options?.addToast) ? options.addToast : null
  const storeName = (!isBool && options?.storeName) ? options.storeName : (order?.store_name || 'TRACE PK')
  const objectUrlsToRevoke = []

  try {
    if (!order) return false

    let items = parseItemsFromOrder(order)

    // Universal safety net: if items are missing or lack images and we have an order ID, resolve fresh details from backend
    const missingAnyImage = items.length === 0 || items.some(it => !getItemImageUrl(it))
    if (missingAnyImage && order.id) {
      try {
        const token = localStorage.getItem('trace_token') || localStorage.getItem('token') || ''
        const res = await fetch(`/api/orders/${order.id}/details`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        })
        if (res.ok) {
          const fresh = await res.json()
          const freshItems = parseItemsFromOrder(fresh)
          if (freshItems.length > 0) items = freshItems
        }
      } catch (err) {
        console.warn('Auto-resolve order details failed in collage generator:', err)
      }
    }

    if (!items || items.length === 0) {
      if (showToast && addToast) addToast('⚠️ No product items found for this order', 'warning')
      return false
    }

    const loadedImgs = await Promise.all(
      items.map(it => loadCanvasImageSafe(getItemImageUrl(it), objectUrlsToRevoke))
    )

    // Canvas Dimensions & Layout Setup
    const canvasW = 800
    const padding = 20
    const gap = 16
    const headerH = 82
    const footerH = 36

    const cols = items.length === 1 ? 1 : items.length <= 4 ? 2 : 3
    const rows = Math.ceil(items.length / cols)

    const cardW = Math.floor((canvasW - (padding * 2) - ((cols - 1) * gap)) / cols)
    const imgH = cols === 1 ? 260 : cols === 2 ? 220 : 170
    const textH = 75
    const cardH = imgH + textH

    const totalH = padding * 2 + headerH + (rows * cardH) + ((rows - 1) * gap) + footerH

    const canvas = document.createElement('canvas')
    canvas.width = canvasW
    canvas.height = totalH
    const ctx = canvas.getContext('2d')
    if (!ctx) return false

    // Safe rounded rectangle drawing helper
    const roundedRect = (x, y, w, h, r) => {
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.lineTo(x + w - r, y)
      ctx.quadraticCurveTo(x + w, y, x + w, y + r)
      ctx.lineTo(x + w, y + h - r)
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
      ctx.lineTo(x + r, y + h)
      ctx.quadraticCurveTo(x, y + h, x, y + h - r)
      ctx.lineTo(x, y + r)
      ctx.quadraticCurveTo(x, y, x + r, y)
      ctx.closePath()
    }

    // Base Canvas Fill (Clean solid white)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvasW, totalH)

    // Outer Card Border
    ctx.strokeStyle = '#e2e8f0'
    ctx.lineWidth = 2
    roundedRect(1, 1, canvasW - 2, totalH - 2, 16)
    ctx.stroke()

    // Header Bar (Slate Dark theme)
    ctx.fillStyle = '#0f172a'
    roundedRect(padding, padding, canvasW - (padding * 2), headerH, 12)
    ctx.fill()

    // Header Brand & Order #
    ctx.fillStyle = '#94a3b8'
    ctx.font = '700 11px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'left'
    const brandLabel = `${(storeName || 'TRACE PK').toUpperCase()} • ORDER VERIFICATION`
    ctx.fillText(brandLabel, padding + 16, padding + 28)

    ctx.fillStyle = '#ffffff'
    ctx.font = '800 22px system-ui, -apple-system, sans-serif'
    const rawRef = order.ref_number || order.shopify_order_id || order.id || ''
    const cleanRef = String(rawRef).startsWith('#') ? rawRef : `#${rawRef}`
    ctx.fillText(cleanRef, padding + 16, padding + 58)

    // Header Right (Customer Name & Price)
    ctx.textAlign = 'right'
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '600 13px system-ui, -apple-system, sans-serif'
    const custName = (order.customer_name || 'Customer').slice(0, 26)
    ctx.fillText(`Customer: ${custName}`, canvasW - padding - 16, padding + 30)

    const rawPrice = order.price ? parseInt(order.price, 10) : 0
    if (rawPrice > 0) {
      ctx.fillStyle = '#22c55e'
      ctx.font = '800 16px system-ui, -apple-system, sans-serif'
      ctx.fillText(`Total: Rs. ${rawPrice.toLocaleString()}`, canvasW - padding - 16, padding + 58)
    }

    // Draw Individual Product Item Cards
    items.forEach((it, idx) => {
      const c = idx % cols
      const r = Math.floor(idx / cols)
      const cx = padding + c * (cardW + gap)
      const cy = padding + headerH + gap + r * (cardH + gap)

      // Card Container Background
      ctx.fillStyle = '#f8fafc'
      roundedRect(cx, cy, cardW, cardH, 10)
      ctx.fill()
      ctx.strokeStyle = '#e2e8f0'
      ctx.lineWidth = 1
      ctx.stroke()

      // Inner Image Box
      const img = loadedImgs[idx]
      const imgBoxW = cardW - 20
      const imgBoxH = imgH - 16
      const imgBoxX = cx + 10
      const imgBoxY = cy + 10

      ctx.fillStyle = '#ffffff'
      roundedRect(imgBoxX, imgBoxY, imgBoxW, imgBoxH, 8)
      ctx.fill()

      if (img && img.naturalWidth && img.naturalHeight) {
        const scale = Math.min((imgBoxW - 12) / img.naturalWidth, (imgBoxH - 12) / img.naturalHeight)
        const dw = img.naturalWidth * scale
        const dh = img.naturalHeight * scale
        const dx = imgBoxX + (imgBoxW - dw) / 2
        const dy = imgBoxY + (imgBoxH - dh) / 2
        ctx.drawImage(img, dx, dy, dw, dh)
      } else {
        ctx.fillStyle = '#94a3b8'
        ctx.font = '28px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText('🛍️', imgBoxX + imgBoxW / 2, imgBoxY + imgBoxH / 2 + 10)
      }

      // Product Title
      ctx.textAlign = 'center'
      ctx.fillStyle = '#0f172a'
      ctx.font = '700 13px system-ui, -apple-system, sans-serif'
      const rawTitle = it.title || it.name || 'Product'
      const titleStr = rawTitle.length > 34 ? rawTitle.slice(0, 32) + '...' : rawTitle
      ctx.fillText(titleStr, cx + cardW / 2, cy + imgH + 20)

      // Variant Title (Color / Size — hide Shopify's boilerplate "Default Title")
      const rawVariant = it.variant_title || it.variant || ''
      const variantStr = rawVariant.toLowerCase() === 'default title' ? '' : rawVariant
      if (variantStr) {
        ctx.fillStyle = '#6366f1'
        ctx.font = '700 12px system-ui, -apple-system, sans-serif'
        const vText = variantStr.length > 30 ? variantStr.slice(0, 28) + '...' : variantStr
        ctx.fillText(vText, cx + cardW / 2, cy + imgH + 39)
      }

      // Quantity Badge
      ctx.fillStyle = '#64748b'
      ctx.font = '600 11px system-ui, -apple-system, sans-serif'
      ctx.fillText(`Qty: ${it.quantity || 1}`, cx + cardW / 2, cy + imgH + (variantStr ? 56 : 40))
    })

    // Footer
    ctx.textAlign = 'center'
    ctx.fillStyle = '#94a3b8'
    ctx.font = '500 11px system-ui, -apple-system, sans-serif'
    ctx.fillText('📦 Verified Order Summary • Customer Support', canvasW / 2, totalH - 14)

    // Convert Canvas to Blob and Write directly to System Clipboard
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (blob && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob })
      ])
      if (showToast && addToast) {
        addToast('📋 Order summary card copied to clipboard! Paste in WhatsApp with Ctrl+V', 'success')
      }
      return true
    }
    return false
  } catch (err) {
    console.warn('Failed to copy order photo card:', err)
    if (showToast && addToast) {
      addToast('⚠️ Could not copy image card to clipboard', 'warning')
    }
    return false
  } finally {
    objectUrlsToRevoke.forEach(u => { try { URL.revokeObjectURL(u) } catch (_) {} })
  }
}
