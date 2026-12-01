export const ERP_STATUSES = [
  'Pending', 'Booked', 'In Transit', 'Delivered',
  'Returned', 'Return Received', 'Cancelled'
];

export function formatCustomerName(name) {
  if (!name) return 'Customer'
  return name
    .toLowerCase()
    .split(' ')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

export function copyWithTooltip(text, event, label = 'Copied! ✓') {
  if (!text) return;
  const cleanText = String(text).trim();
  if (!cleanText) return;

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(cleanText).catch(() => {
      fallbackCopyTextToClipboard(cleanText);
    });
  } else {
    fallbackCopyTextToClipboard(cleanText);
  }

  const el = document.createElement('div');
  el.className = 'micro-copy-tooltip';
  el.innerText = label;

  const x = event && (event.clientX || event.pageX) ? event.clientX : window.innerWidth / 2;
  const y = event && (event.clientY || event.pageY) ? event.clientY : window.innerHeight / 2;

  el.style.left = `${Math.max(10, x - 30)}px`;
  el.style.top = `${Math.max(10, y - 32)}px`;

  document.body.appendChild(el);

  setTimeout(() => {
    el.classList.add('micro-copy-fadeout');
    setTimeout(() => {
      if (document.body.contains(el)) el.remove();
    }, 250);
  }, 900);
}

function fallbackCopyTextToClipboard(text) {
  try {
    const activeEl = document.activeElement;
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    textArea.style.top = '-999999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    document.execCommand('copy');
    textArea.remove();
    if (activeEl && typeof activeEl.focus === 'function') {
      activeEl.focus();
    }
  } catch (e) {
    console.warn('Fallback copy failed:', e.message);
  }
}

export function getStatusColor(status) {
  const s = (status || '').toLowerCase()
  // ✅ Success / Revenue
  if (s === 'delivered')                                        return { bg: 'var(--green-dim)',  color: 'var(--green)' }
  // 🔵 In-Progress / Active
  if (s === 'confirmed')                                        return { bg: 'rgba(99,102,241,0.15)', color: '#818cf8' }
  if (s === 'booked')                                           return { bg: 'var(--blue-dim)',   color: 'var(--blue)' }
  if (s.includes('transit') && !s.includes('return'))           return { bg: 'var(--blue-dim)',   color: 'var(--blue)' }
  if (s === 'out for delivery')                                  return { bg: 'rgba(34,197,94,0.15)', color: '#4ade80' }
  if (s === 'picked up' || s === 'pick up')                     return { bg: 'var(--blue-dim)',   color: 'var(--blue)' }
  // 🟡 Pending / Unknown
  if (s === 'pending' || s.includes('unfulfilled'))             return { bg: 'var(--yellow-dim)', color: 'var(--yellow)' }
  if (s === 'undelivered' || s === 'attempted' || s.includes('attempt')) return { bg: 'rgba(245,158,11,0.15)', color: '#fbbf24' }
  // 🔴 Problem / Loss / Returns
  if (s === 'return in transit')                                return { bg: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }
  if (s === 'return initiated')                                 return { bg: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b' }
  if (s === 'return received')                                  return { bg: 'var(--red-dim)',    color: 'var(--red)' }
  if (s === 'returned' || s.includes('rto'))                    return { bg: 'var(--red-dim)',    color: 'var(--red)' }
  if (s === 'refused')                                          return { bg: 'var(--red-dim)',    color: 'var(--red)' }
  if (s.includes('fake') || s.includes('fraud'))                return { bg: 'var(--red-dim)',    color: 'var(--red)' }
  // ⚠️ Hold / Advisory
  if (s.includes('advice') || s.includes('hold'))               return { bg: 'var(--orange-dim)', color: 'var(--orange)' }
  if (s.includes('stuck') || s.includes('failed'))              return { bg: 'var(--orange-dim)', color: 'var(--orange)' }
  // ⬛ Closed / Neutral
  if (s === 'cancelled' || s.includes('void'))                  return { bg: 'rgba(255,255,255,0.05)', color: 'var(--text-muted)' }
  return { bg: 'var(--bg-elevated)', color: 'var(--text-muted)' }
}

export function getDateRange(preset, customStart, customEnd) {
  const now = new Date(); now.setHours(0,0,0,0)
  const end = new Date(); end.setHours(23,59,59,999)
  if (preset === 'Today') return { start: now, end }
  if (preset === 'Yesterday') {
    const d = new Date(now); d.setDate(d.getDate()-1)
    const e = new Date(d); e.setHours(23,59,59,999)
    return { start: d, end: e }
  }
  if (preset === 'This Week') {
    const s = new Date(now);
    const day = s.getDay();
    const diff = s.getDate() - day + (day === 0 ? -6 : 1); // Monday start
    s.setDate(diff);
    return { start: s, end };
  }
  if (preset === 'Last 7 Days') { const s = new Date(now); s.setDate(s.getDate()-7); return { start: s, end } }
  if (preset === 'Last 30 Days') { const s = new Date(now); s.setDate(s.getDate()-30); return { start: s, end } }
  if (preset === 'This Month') { const s = new Date(now); s.setDate(1); return { start: s, end } }
  if (preset === 'Last Month') {
    const s = new Date(now.getFullYear(), now.getMonth()-1, 1)
    const e = new Date(now.getFullYear(), now.getMonth(), 0); e.setHours(23,59,59,999)
    return { start: s, end: e }
  }
  if (preset === 'This Year') { const s = new Date(now); s.setMonth(0); s.setDate(1); return { start: s, end } }
  if (preset === 'Last Year') {
    const s = new Date(now.getFullYear() - 1, 0, 1)
    const e = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999)
    return { start: s, end: e }
  }
  if (preset === '2025') {
    const s = new Date(2025, 0, 1)
    const e = new Date(2025, 11, 31, 23, 59, 59, 999)
    return { start: s, end: e }
  }
  if (preset === '2024') {
    const s = new Date(2024, 0, 1)
    const e = new Date(2024, 11, 31, 23, 59, 59, 999)
    return { start: s, end: e }
  }
  if (preset === '2023') {
    const s = new Date(2023, 0, 1)
    const e = new Date(2023, 11, 31, 23, 59, 59, 999)
    return { start: s, end: e }
  }
  if (preset === 'All Time') return null
  if (preset === 'Custom Range' && (customStart || customEnd)) {
    const parseLocalYMD = (str) => {
      if (!str) return null
      const m = String(str).trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
      if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      const d = new Date(str)
      return isNaN(d.getTime()) ? null : d
    }
    const s = parseLocalYMD(customStart)
    if (s) s.setHours(0, 0, 0, 0)
    const e = parseLocalYMD(customEnd) || (s && !customEnd && customStart === customEnd ? new Date(s) : null)
    if (e) e.setHours(23, 59, 59, 999)
    return { start: s, end: e }
  }
  return null
}

export const formatYMD = (d) => {
  if (!d || isNaN(d.getTime())) return ''
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
