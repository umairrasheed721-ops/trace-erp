// Shared utilities, date helpers, client-side image compressor, and API wrapper for Trace Wholesale

export const todayPktDate = () =>
  new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10)

export const shiftPktDate = (ymd, deltaDays) => {
  const [y, m, d] = String(ymd || todayPktDate()).split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays))
  return dt.toISOString().slice(0, 10)
}

export const fmtRs = (val) => `Rs. ${Math.round(Number(val) || 0).toLocaleString('en-US')}`

export const formatBalanceBadge = (netBalance) => {
  const n = Number(netBalance) || 0
  if (n > 0.01) {
    return {
      text: `${fmtRs(n)} LENE`,
      sub: 'Receivable (Dr)',
      color: '#22c55e',
      bg: 'rgba(34, 197, 94, 0.12)',
      border: 'rgba(34, 197, 94, 0.28)'
    }
  }
  if (n < -0.01) {
    return {
      text: `${fmtRs(Math.abs(n))} DENE`,
      sub: 'Payable (Cr)',
      color: '#ef4444',
      bg: 'rgba(239, 68, 68, 0.12)',
      border: 'rgba(239, 68, 68, 0.28)'
    }
  }
  return {
    text: 'Rs. 0 NIL',
    sub: 'Settled',
    color: 'var(--text-muted)',
    bg: 'var(--bg-elevated)',
    border: 'var(--border)'
  }
}

export async function wsFetch(path, { method = 'GET', body, token } = {}) {
  const headers = {
    Authorization: `Bearer ${token || localStorage.getItem('trace_token') || ''}`
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`/api/wholesale${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.success === false) {
    throw new Error(json.message || json.error || `Request failed (HTTP ${res.status})`)
  }
  return json
}

// Client-side Canvas compressor -> max 1280px JPEG @ 0.74 quality (~100-220KB)
export function compressImageToBase64(file, maxDimension = 1280, quality = 0.74) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type?.startsWith('image/')) {
      return reject(new Error('Valid image file select karein'))
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Image read fail ho gayi'))
    reader.onload = (ev) => {
      const img = new Image()
      img.onerror = () => reject(new Error('Image decode fail ho gayi'))
      img.onload = () => {
        let { width, height } = img
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width)
            width = maxDimension
          } else {
            width = Math.round((width * maxDimension) / height)
            height = maxDimension
          }
        }
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(img, 0, 0, width, height)
        resolve(canvas.toDataURL('image/jpeg', quality))
      }
      img.src = ev.target.result
    }
    reader.readAsDataURL(file)
  })
}

export async function uploadCompressedPhoto(file, prefix, token) {
  const b64 = await compressImageToBase64(file)
  const res = await wsFetch('/upload-photo', {
    method: 'POST',
    token,
    body: { image_base64: b64, prefix }
  })
  return res.photo_url
}

export function incrementBillNumberHint(billNo) {
  const str = String(billNo || '').trim()
  if (!str) return ''
  const match = str.match(/^(.*?)(\d+)$/)
  if (!match) return ''
  const prefix = match[1]
  const numStr = match[2]
  const nextNum = String(Number(numStr) + 1).padStart(numStr.length, '0')
  return `${prefix}${nextNum}`
}
