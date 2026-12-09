// Shared utilities, date helpers, client-side image compressor, WhatsApp & PDF print helpers, and API wrapper for Trace Wholesale

export const WEEKDAY_OPTIONS = [
  { value: '', label: 'Flexible (Auto 7+ Days)' },
  { value: 'Monday', label: 'Monday (Peer)' },
  { value: 'Tuesday', label: 'Tuesday (Mangal)' },
  { value: 'Wednesday', label: 'Wednesday (Budh)' },
  { value: 'Thursday', label: 'Thursday (Jumerat)' },
  { value: 'Friday', label: 'Friday (Jumma)' },
  { value: 'Saturday', label: 'Saturday (Hafta)' },
  { value: 'Sunday', label: 'Sunday (Itwar)' },
  { value: 'Weekly', label: 'Every 7 Days (Weekly)' }
]

export const todayPktDate = () =>
  new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10)

export const shiftPktDate = (ymd, deltaDays) => {
  const [y, m, d] = String(ymd || todayPktDate()).split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays))
  return dt.toISOString().slice(0, 10)
}

export const fmtDate = (ymd) => {
  const s = String(ymd || '').trim()
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return s
  return `${m[3]}/${m[2]}/${m[1]}`
}

export const fmtDateTime = (dtStr) => {
  const s = String(dtStr || '').trim()
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{2}:\d{2}))?/)
  if (!m) return s
  return m[4] ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : `${m[3]}/${m[2]}/${m[1]}`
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

export function normalizePkPhone(rawPhone) {
  let clean = String(rawPhone || '').replace(/[^\d]/g, '')
  if (clean.startsWith('0092')) clean = clean.slice(2)
  if (clean.startsWith('03') && clean.length === 11) {
    clean = `92${clean.slice(1)}`
  }
  return clean
}

export async function openWhatsAppDirect(rawPhone, messageText, addToast) {
  const cleanPhone = normalizePkPhone(rawPhone)
  try {
    await navigator.clipboard.writeText(messageText)
  } catch (_) {}

  if (messageText.length > 5500) {
    if (addToast) addToast('📋 Message clipboard mein copy ho gaya hai — WhatsApp khulte hi Paste kar dein!', 'info')
    const base = cleanPhone ? `https://wa.me/${cleanPhone}` : 'https://web.whatsapp.com/'
    window.open(base, '_blank', 'noopener,noreferrer')
    return
  }

  const encoded = encodeURIComponent(messageText)
  const url = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function buildPartyReminderText(party) {
  const bal = fmtRs(Math.abs(Number(party.net_balance) || 0))
  const city = party.city ? ` (${party.city})` : ''
  const lastPay = party.last_payment_date
    ? `Last Payment: ${fmtDate(party.last_payment_date)} (${party.days_since_payment || 0} days ago)`
    : 'No recent payment recorded'

  return [
    `Assalam-o-Alaikum *${party.name}${city}*,`,
    ``,
    `🏪 *TRACE WHOLESALE — Weekly Khata Reminder*`,
    `• Aap ka current Running Balance: *${bal} (Wajib-ul-Ada)*`,
    `• ${lastPay}`,
    ``,
    `Baraye meharbani apni weekly payment bhijwa kar slip/screenshot share kar dein. Shukriya! 🙏`
  ].join('\n')
}

export function printHtmlDocument(title, bodyHtml) {
  const win = window.open('', '_blank', 'width=960,height=780')
  if (!win) {
    alert('Pop-up blocked! Browser mein pop-ups allow karein taake PDF/Print khul sake.')
    return
  }
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; }
    body { margin: 0; padding: 24px 28px; color: #111827; background: #fff; font-size: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111827; padding-bottom: 12px; margin-bottom: 16px; }
    .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; }
    .sub { color: #4b5563; font-size: 11px; margin-top: 3px; }
    .cards { display: flex; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; }
    .card { border: 1px solid #d1d5db; border-radius: 8px; padding: 10px 14px; min-width: 150px; }
    .card-label { font-size: 10px; color: #6b7280; text-transform: uppercase; font-weight: 700; }
    .card-val { font-size: 15px; font-weight: 800; margin-top: 3px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th { background: #f3f4f6; color: #374151; font-size: 10.5px; text-transform: uppercase; padding: 8px 10px; text-align: left; border-bottom: 1px solid #d1d5db; }
    td { padding: 7px 10px; border-bottom: 1px solid #e5e7eb; font-size: 11.5px; }
    .right { text-align: right; }
    .dr { color: #15803d; font-weight: 700; }
    .cr { color: #b91c1c; font-weight: 700; }
    .footer { margin-top: 20px; padding-top: 10px; border-top: 1px dashed #d1d5db; color: #6b7280; font-size: 10.5px; display: flex; justify-content: space-between; }
    @media print {
      body { padding: 10px; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  ${bodyHtml}
  <script>
    window.onload = function() { setTimeout(function() { window.print(); }, 250); };
  </script>
</body>
</html>`
  win.document.open()
  win.document.write(html)
  win.document.close()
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
