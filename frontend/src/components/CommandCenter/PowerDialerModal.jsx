import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useApp } from '../../context/AppContext'
import { copyOrderPhotoCard } from '../../utils/orderSummaryCard'

function toLocalPkPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('0092') && digits.length >= 14) return '0' + digits.slice(4, 14)
  if (digits.startsWith('92') && digits.length >= 12) return '0' + digits.slice(2, 12)
  if (digits.length === 10 && digits.startsWith('3')) return '0' + digits
  return digits
}

function toWaPkPhone(raw) {
  const local = toLocalPkPhone(raw)
  if (!local) return ''
  return local.startsWith('0') ? '92' + local.slice(1) : local
}

function fmtTimer(sec) {
  const s = Math.max(0, Number(sec) || 0)
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function parseLineItemsSafe(order) {
  try {
    if (order?.line_items) {
      const parsed = typeof order.line_items === 'string' ? JSON.parse(order.line_items) : order.line_items
      if (Array.isArray(parsed) && parsed.length > 0) return parsed
    }
  } catch (_) {}
  if (order?.product_titles) {
    return String(order.product_titles).split(',').map(s => s.trim()).filter(Boolean).map(t => ({ title: t, quantity: 1 }))
  }
  return []
}

const OUTCOME_BADGE = {
  confirmed: { label: 'Confirmed', color: '#059669', bg: 'rgba(16,185,129,0.12)' },
  no_answer: { label: 'No Answer', color: '#d97706', bg: 'rgba(245,158,11,0.12)' },
  phone_off: { label: 'Phone Off', color: '#64748b', bg: 'rgba(100,116,139,0.14)' },
  callback:  { label: 'Callback',  color: '#2563eb', bg: 'rgba(37,99,235,0.12)' },
  cancelled: { label: 'Cancelled', color: '#dc2626', bg: 'rgba(239,68,68,0.12)' },
}

export default function PowerDialerModal({
  show,
  onClose,
  orders = [],
  activeStoreId,
  activeStore,
  activeCallLocks = {},
  onOrderUpdated,
  onOpenMobileCompanion,
}) {
  const { user, addToast, token } = useApp()
  const authToken = token || localStorage.getItem('trace_token') || ''
  const authHeaders = useMemo(() => ({
    'Content-Type': 'application/json',
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
  }), [authToken])

  const [queueFilter, setQueueFilter] = useState('all') // 'all' | 'never' | 'retry'
  const [index, setIndex] = useState(0)
  const [doneView, setDoneView] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Dial settings
  const [waMode, setWaMode] = useState(() => localStorage.getItem('trace_dialer_wa_mode') || 'desktop') // 'desktop' | 'web'
  const [qrMode, setQrMode] = useState('sim') // 'sim' | 'wa'
  const [qrSvg, setQrSvg] = useState('')
  const [autoWaOnNoAnswer, setAutoWaOnNoAnswer] = useState(() => localStorage.getItem('trace_dialer_auto_wa') !== 'false')
  const [lastChannel, setLastChannel] = useState('sim')

  // Active order inline fields
  const [editAddress, setEditAddress] = useState('')
  const [editCity, setEditCity] = useState('')
  const [callNote, setCallNote] = useState('')
  const [subAction, setSubAction] = useState(null) // null | 'callback' | 'cancel'

  // Live Call Timer
  const [timerRunning, setTimerRunning] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)

  // Customer Intelligence & Team Stats
  const [custIntel, setCustIntel] = useState(null)
  const [lockConflict, setLockConflict] = useState(null)
  const [teamStats, setTeamStats] = useState(null)
  const [sessionStats, setSessionStats] = useState({
    called: 0, confirmed: 0, no_answer: 0, phone_off: 0, callback: 0, cancelled: 0, totalSec: 0,
  })

  const lockedOrderIdRef = useRef(null)

  const filteredQueue = useMemo(() => {
    if (queueFilter === 'never') return orders.filter(o => (Number(o.call_attempts) || 0) === 0)
    if (queueFilter === 'retry') return orders.filter(o => (Number(o.call_attempts) || 0) > 0)
    return orders
  }, [orders, queueFilter])

  const currentOrder = filteredQueue[index] || null
  const localPhone = currentOrder ? toLocalPkPhone(currentOrder.phone) : ''
  const waPhone = currentOrder ? toWaPkPhone(currentOrder.phone) : ''
  const lineItems = useMemo(() => parseLineItemsSafe(currentOrder), [currentOrder])

  useEffect(() => {
    localStorage.setItem('trace_dialer_wa_mode', waMode)
  }, [waMode])

  useEffect(() => {
    localStorage.setItem('trace_dialer_auto_wa', String(autoWaOnNoAnswer))
  }, [autoWaOnNoAnswer])

  // Reset modal state on open
  useEffect(() => {
    if (show) {
      setQueueFilter('all')
      setIndex(0)
      setDoneView(false)
      setSubAction(null)
      setSessionStats({ called: 0, confirmed: 0, no_answer: 0, phone_off: 0, callback: 0, cancelled: 0, totalSec: 0 })
    }
  }, [show])

  // Live call stopwatch
  useEffect(() => {
    if (!timerRunning) return
    const iv = setInterval(() => setElapsedSec(s => s + 1), 1000)
    return () => clearInterval(iv)
  }, [timerRunning])

  const releaseLock = useCallback((oid) => {
    if (!oid || !activeStoreId) return
    fetch('/api/orders/call-lock', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ store_id: activeStoreId, order_id: oid, active: false }),
    }).catch(() => {})
  }, [activeStoreId, authHeaders])

  const fetchTeamStats = useCallback(async () => {
    if (!activeStoreId) return
    try {
      const res = await fetch(`/api/orders/call-stats?store_id=${activeStoreId}&t=${Date.now()}`, { headers: authHeaders })
      if (res.ok) {
        const j = await res.json()
        if (j.success) setTeamStats(j)
      }
    } catch (_) {}
  }, [activeStoreId, authHeaders])

  // Hydrate fields, lock, customer intelligence & QR whenever active order changes
  useEffect(() => {
    if (!show || !currentOrder || doneView) {
      if (lockedOrderIdRef.current) {
        releaseLock(lockedOrderIdRef.current)
        lockedOrderIdRef.current = null
      }
      return
    }

    setEditAddress(currentOrder.address || '')
    setEditCity(currentOrder.city || '')
    setCallNote('')
    setSubAction(null)
    setTimerRunning(false)
    setElapsedSec(0)
    setCustIntel(null)
    setLockConflict(null)

    const prevId = lockedOrderIdRef.current
    if (prevId && prevId !== currentOrder.id) {
      releaseLock(prevId)
    }
    lockedOrderIdRef.current = currentOrder.id

    // Acquire live agent call lock
    fetch('/api/orders/call-lock', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ store_id: activeStoreId, order_id: currentOrder.id, active: true }),
    })
      .then(r => r.json())
      .then(j => {
        if (j?.lockedByOther && j.lock) setLockConflict(j.lock)
      })
      .catch(() => {})

    // Fetch customer past history / blacklist badge
    fetch(`/api/orders/${currentOrder.id}/customer-intelligence`, { headers: authHeaders })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setCustIntel(data) })
      .catch(() => {})

    return () => {
      if (lockedOrderIdRef.current === currentOrder.id) {
        releaseLock(currentOrder.id)
        lockedOrderIdRef.current = null
      }
    }
  }, [show, currentOrder?.id, doneView, activeStoreId, authHeaders, releaseLock])

  // Fetch offline ISO SVG QR code for instant phone camera scanning
  useEffect(() => {
    if (!show || !currentOrder || doneView) return
    const uri = qrMode === 'wa'
      ? (waPhone ? `https://wa.me/${waPhone}` : '')
      : (localPhone ? `tel:${localPhone}` : '')
    if (!uri) { setQrSvg(''); return }

    let cancelled = false
    fetch(`/api/orders/dial-qr?text=${encodeURIComponent(uri)}`, { headers: authHeaders })
      .then(r => r.ok ? r.json() : null)
      .then(j => {
        if (!cancelled && j?.svg) setQrSvg(j.svg)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [show, currentOrder?.id, qrMode, localPhone, waPhone, doneView, authHeaders])

  // Fetch team stats when entering doneView
  useEffect(() => {
    if (show && doneView) fetchTeamStats()
  }, [show, doneView, fetchTeamStats])

  const triggerSimCall = useCallback(() => {
    if (!localPhone) {
      addToast('No valid phone number on this order', 'warning')
      return
    }
    setLastChannel('sim')
    setTimerRunning(true)
    const a = document.createElement('a')
    a.href = `tel:${localPhone}`
    a.click()
  }, [localPhone, addToast])

  const triggerWhatsApp = useCallback(async (customMessage = '', withCollage = false) => {
    if (!waPhone || !currentOrder) {
      addToast('No valid WhatsApp number on this order', 'warning')
      return
    }
    setLastChannel('whatsapp')
    setTimerRunning(true)

    if (withCollage) {
      try {
        const res = await copyOrderPhotoCard(currentOrder, activeStore?.store_name || 'Store')
        if (res?.ok) addToast('📸 Product Collage copied — press Cmd/Ctrl+V in WhatsApp!', 'info', 2500)
      } catch (_) {}
    }

    const storeLabel = activeStore?.store_name || 'our store'
    const ref = currentOrder.ref_number || currentOrder.shopify_order_id || `#${currentOrder.id}`
    const price = Math.round(Number(currentOrder.price) || 0).toLocaleString()
    const defaultMsg = customMessage || `Assalam o Alaikum ${currentOrder.customer_name || ''}, hum ${storeLabel} se order ${ref} (Rs. ${price}) confirmation ke liye contact kar rahe hain. Kindly confirm kar dein.`
    const encoded = encodeURIComponent(defaultMsg)

    if (waMode === 'desktop') {
      const a = document.createElement('a')
      a.href = `whatsapp://send?phone=${waPhone}&text=${encoded}`
      a.click()
    } else {
      window.open(`https://wa.me/${waPhone}?text=${encoded}`, '_blank', 'noopener,noreferrer')
    }
  }, [waPhone, currentOrder, activeStore, waMode, addToast])

  const triggerPushToPhone = useCallback(async () => {
    if (!currentOrder) return
    setLastChannel('sim')
    setTimerRunning(true)
    try {
      const res = await fetch('/api/orders/call-push-phone', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ store_id: activeStoreId, order_id: currentOrder.id }),
      })
      const j = await res.json().catch(() => ({}))
      if (res.ok && j.success) {
        addToast(`📱 Sent ${currentOrder.ref_number || '#' + currentOrder.id} to your Mobile Companion!`, 'success', 2200)
      } else {
        addToast(j.error || 'Failed to push to phone', 'error')
      }
    } catch (err) {
      addToast(err.message, 'error')
    }
  }, [currentOrder, activeStoreId, authHeaders, addToast])

  const advanceNext = useCallback(() => {
    setTimerRunning(false)
    if (index + 1 < filteredQueue.length) {
      setIndex(i => i + 1)
    } else {
      setDoneView(true)
    }
  }, [index, filteredQueue.length])

  const submitOutcome = useCallback(async (outcome, extra = {}) => {
    if (!currentOrder || submitting) return
    setSubmitting(true)
    setTimerRunning(false)
    try {
      const payload = {
        outcome,
        channel: lastChannel,
        note: callNote,
        duration_sec: elapsedSec,
        address: editAddress !== (currentOrder.address || '') ? editAddress : undefined,
        city: editCity !== (currentOrder.city || '') ? editCity : undefined,
        callback_label: extra.callback_label || '',
        cancel_reason: extra.cancel_reason || '',
      }
      const res = await fetch(`/api/orders/${currentOrder.id}/call-outcome`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        addToast(data.error || 'Failed to save call outcome', 'error', 3500)
        return
      }

      if (data.order && typeof onOrderUpdated === 'function') {
        onOrderUpdated(data.order)
      }

      setSessionStats(prev => ({
        ...prev,
        called: prev.called + 1,
        [outcome]: (prev[outcome] || 0) + 1,
        totalSec: prev.totalSec + elapsedSec,
      }))

      // Smart Fallback: Auto-copy Product Photo Collage + open WhatsApp verification message on No Answer!
      if (outcome === 'no_answer' && autoWaOnNoAnswer && waPhone) {
        const ref = currentOrder.ref_number || `#${currentOrder.id}`
        const storeLabel = activeStore?.store_name || 'our store'
        const price = Math.round(Number(currentOrder.price) || 0).toLocaleString()
        const missedMsg = `Assalam o Alaikum ${currentOrder.customer_name || ''}, hum ne ${storeLabel} se aap ko order ${ref} (Rs. ${price}) confirmation ke liye call ki thi par answer nahi mila. Kindly yahan reply karke apna order confirm kar dein.`
        await triggerWhatsApp(missedMsg, true)
      } else {
        const msgMap = {
          confirmed: data.shopifyTagSynced ? '✅ Confirmed & Ready to Book tagged!' : '✅ Order Confirmed!',
          no_answer: '📵 Logged No Answer',
          phone_off: '🔇 Logged Phone Off',
          callback: `🕐 Callback saved (${extra.callback_label || 'Later'})`,
          cancelled: `❌ Order Cancelled (${extra.cancel_reason || 'CS Call'})`,
        }
        addToast(msgMap[outcome] || '✅ Call logged', outcome === 'confirmed' ? 'success' : 'info', 2000)
      }

      advanceNext()
    } finally {
      setSubmitting(false)
    }
  }, [currentOrder, submitting, lastChannel, callNote, elapsedSec, editAddress, editCity, authHeaders, onOrderUpdated, autoWaOnNoAnswer, waPhone, activeStore, triggerWhatsApp, addToast, advanceNext])

  // Keyboard-Only Speed Mode Hotkeys (auto-disabled when typing inside inputs/textareas)
  useEffect(() => {
    if (!show || doneView) return
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'escape') { e.preventDefault(); onClose(); return }
      if (key === 'c') { e.preventDefault(); triggerSimCall(); return }
      if (key === 'w') { e.preventDefault(); triggerWhatsApp('', false); return }
      if (key === 'p') { e.preventDefault(); triggerPushToPhone(); return }
      if (key === '1') { e.preventDefault(); submitOutcome('confirmed'); return }
      if (key === '2') { e.preventDefault(); submitOutcome('no_answer'); return }
      if (key === '3') { e.preventDefault(); submitOutcome('phone_off'); return }
      if (key === '4') { e.preventDefault(); setSubAction(prev => prev === 'callback' ? null : 'callback'); return }
      if (key === '5') { e.preventDefault(); setSubAction(prev => prev === 'cancel' ? null : 'cancel'); return }
      if (e.key === 'ArrowRight') { e.preventDefault(); advanceNext(); return }
      if (e.key === 'ArrowLeft' && index > 0) { e.preventDefault(); setIndex(i => Math.max(0, i - 1)); return }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [show, doneView, index, onClose, triggerSimCall, triggerWhatsApp, triggerPushToPhone, submitOutcome, advanceNext])

  if (!show) return null

  const liveLockFromSse = currentOrder ? activeCallLocks[String(currentOrder.id)] : null
  const otherAgentLock = lockConflict || (liveLockFromSse && String(liveLockFromSse.userId) !== String(user?.id || '') ? liveLockFromSse : null)
  const neverCalledCount = orders.filter(o => (Number(o.call_attempts) || 0) === 0).length
  const retryCount = orders.filter(o => (Number(o.call_attempts) || 0) > 0).length
  const isZeroCost = currentOrder && (!currentOrder.cost || Number(currentOrder.cost) <= 0)
  const avgSessionSec = sessionStats.called > 0 ? Math.round(sessionStats.totalSec / sessionStats.called) : 0
  const sessionConfRate = sessionStats.called > 0 ? Math.round((sessionStats.confirmed / sessionStats.called) * 100) : 0

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(5px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: 960, maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto',
          background: 'var(--bg-surface)', border: '1.5px solid var(--border)', borderRadius: 16,
          boxShadow: '0 24px 60px rgba(0,0,0,0.45)', display: 'flex', flexDirection: 'column',
        }}
      >
        {/* ── Top Cockpit Header ── */}
        <div style={{
          padding: '12px 18px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10,
          background: 'var(--bg-elevated)', borderRadius: '16px 16px 0 0',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              📞 CS Power Dialer
            </span>
            {!doneView && filteredQueue.length > 0 && (
              <span style={{ fontSize: '0.75rem', fontWeight: 800, padding: '3px 9px', borderRadius: 99, background: 'var(--brand-glow)', color: 'var(--brand)', border: '1px solid var(--brand)' }}>
                Order {Math.min(index + 1, filteredQueue.length)} of {filteredQueue.length}
              </span>
            )}
            {/* Smart Queue Filter Chips */}
            <div style={{ display: 'inline-flex', gap: 4, background: 'var(--bg-surface)', padding: 3, borderRadius: 8, border: '1px solid var(--border)' }}>
              {[
                { id: 'all', label: `All (${orders.length})` },
                { id: 'never', label: `Never Called (${neverCalledCount})` },
                { id: 'retry', label: `Retries (${retryCount})` },
              ].map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => { setQueueFilter(f.id); setIndex(0); setDoneView(false) }}
                  style={{
                    padding: '3px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', border: 'none',
                    background: queueFilter === f.id ? 'var(--brand)' : 'transparent',
                    color: queueFilter === f.id ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
              ✅ {sessionStats.confirmed} · 📵 {sessionStats.no_answer} · ❌ {sessionStats.cancelled}
            </span>
            {typeof onOpenMobileCompanion === 'function' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => { onClose(); onOpenMobileCompanion(); }}
                title="Switch to full-screen Mobile Companion SIM Dialer (open this on your phone!)"
                style={{ fontSize: '0.72rem', fontWeight: 700 }}
              >
                📱 Phone Mode
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setDoneView(d => !d)}
              style={{ fontSize: '0.72rem', fontWeight: 700 }}
            >
              {doneView ? '↩️ Back to Queue' : '📊 Scorecard'}
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{ background: 'none', border: 'none', fontSize: '1.2rem', color: 'var(--text-secondary)', cursor: 'pointer', padding: '0 4px' }}
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        {/* ── Progress Bar ── */}
        {filteredQueue.length > 0 && !doneView && (
          <div style={{ height: 3, background: 'var(--bg-elevated)', width: '100%' }}>
            <div style={{
              height: '100%', background: 'var(--brand)', transition: 'width 0.25s ease',
              width: `${Math.round(((index + 1) / filteredQueue.length) * 100)}%`,
            }} />
          </div>
        )}

        {/* ── BODY: Scorecard View OR Active Order Cockpit ── */}
        {doneView || !currentOrder ? (
          <div style={{ padding: '26px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '2.2rem', marginBottom: 4 }}>{filteredQueue.length === 0 ? '📭' : '🏆'}</div>
              <h3 style={{ margin: '0 0 4px', fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {filteredQueue.length === 0 ? 'No Orders Match This Call Filter' : 'Call Session Scorecard'}
              </h3>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                {filteredQueue.length === 0 ? 'Try switching to "All" filter above.' : `This session: ${sessionStats.called} calls · ${sessionConfRate}% confirmed · Avg ${fmtTimer(avgSessionSec)}/call`}
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
              {[
                { label: 'Called', value: sessionStats.called, color: 'var(--brand)' },
                { label: 'Confirmed', value: `${sessionStats.confirmed} (${sessionConfRate}%)`, color: '#059669' },
                { label: 'No Answer', value: sessionStats.no_answer, color: '#d97706' },
                { label: 'Phone Off', value: sessionStats.phone_off, color: '#64748b' },
                { label: 'Callbacks', value: sessionStats.callback, color: '#2563eb' },
                { label: 'Cancelled', value: sessionStats.cancelled, color: '#dc2626' },
              ].map(card => (
                <div key={card.label} style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--bg-elevated)', border: '1px solid var(--border)', textAlign: 'center' }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{card.label}</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 900, color: card.color, marginTop: 4 }}>{card.value}</div>
                </div>
              ))}
            </div>

            {teamStats && (
              <div style={{ padding: '14px 16px', borderRadius: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <strong style={{ fontSize: '0.82rem', color: 'var(--text-primary)' }}>📅 Today&apos;s Store CS Call Performance ({teamStats.date})</strong>
                  <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#059669' }}>
                    {teamStats.totalCalls} Total · {teamStats.confirmed} Confirmed ({teamStats.confirmRate}%) · Avg {fmtTimer(teamStats.avgDurationSec)}
                  </span>
                </div>
                {teamStats.byAgent?.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {teamStats.byAgent.map(a => (
                      <div key={a.agent_name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', padding: '6px 10px', borderRadius: 8, background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
                        <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>👤 {a.agent_name}</span>
                        <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                          {a.total_calls} calls · <b style={{ color: '#059669' }}>{a.confirmed} conf</b> · {a.no_answer} no ans · {a.cancelled} cancel · Avg {fmtTimer(a.avg_duration_sec)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>No calls logged today yet.</div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
            </div>
          </div>
        ) : (
          <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Live Agent Conflict Lock Banner */}
            {otherAgentLock && (
              <div style={{
                padding: '9px 14px', borderRadius: 10, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.4)',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
              }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 800, color: '#dc2626' }}>
                  🔴 {otherAgentLock.agent} is currently calling {currentOrder.ref_number || '#' + currentOrder.id} — skip to avoid duplicate call!
                </span>
                <button type="button" className="btn btn-danger btn-sm" onClick={advanceNext}>Skip to Next →</button>
              </div>
            )}

            {/* 2-Column Cockpit Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)', gap: 14 }}>
              {/* LEFT: Customer, Products & Inline Quick-Edit */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {/* Customer & Order Summary Card */}
                <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '1.05rem', fontWeight: 900, color: 'var(--text-primary)' }}>
                          {currentOrder.customer_name || 'Customer'}
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--brand)', background: 'var(--brand-glow)', padding: '2px 7px', borderRadius: 6 }}>
                          {currentOrder.ref_number || currentOrder.shopify_order_id}
                        </span>
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                          {currentOrder.delivery_status || 'Pending'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, flexWrap: 'wrap', fontSize: '0.74rem' }}>
                        <span style={{ fontWeight: 800, fontFamily: 'monospace', color: 'var(--text-primary)', fontSize: '0.84rem' }}>
                          📞 {localPhone || 'No Phone'}
                        </span>
                        {/* Past History / Risk Badge */}
                        {custIntel ? (
                          custIntel.isBlacklisted ? (
                            <span style={{ padding: '1px 7px', borderRadius: 99, fontWeight: 800, background: 'rgba(239,68,68,0.14)', color: '#dc2626', border: '1px solid rgba(239,68,68,0.35)' }}>
                              🚨 BLACKLISTED
                            </span>
                          ) : (
                            <span style={{
                              padding: '1px 7px', borderRadius: 99, fontWeight: 700,
                              background: custIntel.returned > 0 ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.12)',
                              color: custIntel.returned > 0 ? '#b45309' : '#059669',
                            }}>
                              {custIntel.totalOrders <= 1 ? '🆕 New Customer' : `📦 ${custIntel.delivered || 0} Del · ${custIntel.returned || 0} Ret`}
                            </span>
                          )
                        ) : null}
                        {/* Call Attempts Badge */}
                        <span style={{
                          padding: '1px 7px', borderRadius: 99, fontWeight: 700,
                          background: (Number(currentOrder.call_attempts) || 0) > 0 ? 'rgba(37,99,235,0.12)' : 'var(--bg-surface)',
                          color: (Number(currentOrder.call_attempts) || 0) > 0 ? '#2563eb' : 'var(--text-muted)',
                          border: '1px solid var(--border)',
                        }}>
                          Calls: {Number(currentOrder.call_attempts) || 0}
                          {currentOrder.last_call_outcome && OUTCOME_BADGE[currentOrder.last_call_outcome]
                            ? ` · Last: ${OUTCOME_BADGE[currentOrder.last_call_outcome].label}` : ''}
                        </span>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#059669' }}>
                        Rs {Math.round(Number(currentOrder.price) || 0).toLocaleString()}
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                        {currentOrder.order_date || ''}
                      </div>
                      {isZeroCost && (
                        <div style={{ fontSize: '0.65rem', fontWeight: 800, color: '#dc2626', marginTop: 2 }}>
                          🛑 Rs 0 Cost
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Line Items Strip */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                    {lineItems.map((it, idx) => (
                      <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem' }}>
                        {it.image_url ? (
                          <img src={it.image_url} alt="" style={{ width: 28, height: 28, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--border)', flexShrink: 0 }} />
                        ) : (
                          <span style={{ width: 28, height: 28, borderRadius: 6, background: 'var(--bg-surface)', border: '1px solid var(--border)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', flexShrink: 0 }}>🛍️</span>
                        )}
                        <span style={{ fontWeight: 700, color: 'var(--text-primary)', flex: 1 }}>
                          {it.title || it.name}{it.variant_title && it.variant_title !== 'Default Title' ? ` — ${it.variant_title}` : ''}
                        </span>
                        <span style={{ fontWeight: 800, color: 'var(--brand)', whiteSpace: 'nowrap' }}>×{it.quantity || 1}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Inline Quick-Edit: Address, City & Call Note */}
                <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 8 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 3 }}>
                        Shipping Address (Inline Edit)
                      </label>
                      <textarea
                        rows={2}
                        className="form-input"
                        value={editAddress}
                        onChange={e => setEditAddress(e.target.value)}
                        style={{ width: '100%', fontSize: '0.78rem', padding: '6px 8px', resize: 'vertical' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 3 }}>
                        City
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        value={editCity}
                        onChange={e => setEditCity(e.target.value)}
                        style={{ width: '100%', fontSize: '0.78rem', padding: '6px 8px' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 3 }}>
                      Quick Call Note (auto-appended with timestamp)
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Customer asked to call before delivery, confirmed size M..."
                      value={callNote}
                      onChange={e => setCallNote(e.target.value)}
                      style={{ width: '100%', fontSize: '0.78rem', padding: '6px 8px' }}
                    />
                  </div>

                  {currentOrder.notes && (
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', background: 'var(--bg-surface)', padding: '6px 9px', borderRadius: 7, border: '1px solid var(--border)', maxHeight: 72, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                      <strong style={{ color: 'var(--text-muted)', fontSize: '0.65rem', textTransform: 'uppercase' }}>Previous Notes:</strong>{' '}
                      {currentOrder.notes}
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT: Dual Dial + QR-to-SIM + 1-Click Outcome Quickies */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {/* Dual-Dial + QR Card */}
                <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                        ⚡ Instant Dial Triggers
                      </span>
                      <span style={{
                        fontSize: '0.78rem', fontWeight: 800, fontFamily: 'monospace',
                        padding: '2px 7px', borderRadius: 6,
                        background: timerRunning ? 'rgba(16,185,129,0.14)' : 'var(--bg-surface)',
                        color: timerRunning ? '#059669' : 'var(--text-secondary)',
                        border: '1px solid var(--border)',
                      }}>
                        ⏱ {fmtTimer(elapsedSec)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={triggerSimCall}
                      style={{
                        width: '100%', padding: '9px 12px', borderRadius: 9, border: 'none', cursor: 'pointer',
                        background: '#2563eb', color: '#fff', fontWeight: 800, fontSize: '0.84rem',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>📞 SIM Call ({localPhone || '—'})</span>
                      <kbd style={{ fontSize: '0.68rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.2)' }}>C</kbd>
                    </button>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => triggerWhatsApp('', false)}
                        style={{
                          flex: 1, padding: '8px 10px', borderRadius: 9, border: 'none', cursor: 'pointer',
                          background: '#059669', color: '#fff', fontWeight: 800, fontSize: '0.8rem',
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        }}
                      >
                        <span>💚 WhatsApp {waMode === 'desktop' ? 'App' : 'Web'}</span>
                        <kbd style={{ fontSize: '0.68rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.2)' }}>W</kbd>
                      </button>
                      <button
                        type="button"
                        onClick={() => setWaMode(m => m === 'desktop' ? 'web' : 'desktop')}
                        title="Toggle between native WhatsApp Desktop App (faster) and Browser WA Web"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0 8px', fontSize: '0.68rem', fontWeight: 700 }}
                      >
                        {waMode === 'desktop' ? 'App' : 'Web'}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={triggerPushToPhone}
                      style={{
                        width: '100%', padding: '7px 10px', borderRadius: 8, cursor: 'pointer',
                        background: 'var(--brand-glow)', color: 'var(--brand)', border: '1px solid var(--brand)',
                        fontWeight: 700, fontSize: '0.76rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>📱 Push to Mobile SIM Companion</span>
                      <kbd style={{ fontSize: '0.66rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(124,58,237,0.16)' }}>P</kbd>
                    </button>
                  </div>

                  {/* Instant Offline QR-to-SIM / WA Box */}
                  <div style={{ width: 122, flexShrink: 0, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <div
                      onClick={() => setTimerRunning(true)}
                      style={{
                        width: 112, height: 112, borderRadius: 10, background: '#fff', padding: 5,
                        border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                        overflow: 'hidden', cursor: 'pointer',
                      }}
                      title="Scan with mobile camera to dial instantly (zero typing!)"
                      dangerouslySetInnerHTML={{ __html: qrSvg || '<span style="font-size:11px;color:#64748b">QR...</span>' }}
                    />
                    <div style={{ display: 'inline-flex', gap: 3 }}>
                      <button
                        type="button"
                        onClick={() => setQrMode('sim')}
                        style={{
                          padding: '1px 6px', fontSize: '0.64rem', fontWeight: 700, borderRadius: 5, cursor: 'pointer',
                          border: '1px solid var(--border)',
                          background: qrMode === 'sim' ? '#2563eb' : 'var(--bg-surface)',
                          color: qrMode === 'sim' ? '#fff' : 'var(--text-secondary)',
                        }}
                      >
                        SIM QR
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrMode('wa')}
                        style={{
                          padding: '1px 6px', fontSize: '0.64rem', fontWeight: 700, borderRadius: 5, cursor: 'pointer',
                          border: '1px solid var(--border)',
                          background: qrMode === 'wa' ? '#059669' : 'var(--bg-surface)',
                          color: qrMode === 'wa' ? '#fff' : 'var(--text-secondary)',
                        }}
                      >
                        WA QR
                      </button>
                    </div>
                  </div>
                </div>

                {/* Smart Auto-WA Fallback Toggle */}
                <label style={{
                  display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 9, cursor: 'pointer',
                  background: autoWaOnNoAnswer ? 'rgba(16,185,129,0.08)' : 'var(--bg-elevated)',
                  border: `1px solid ${autoWaOnNoAnswer ? 'rgba(16,185,129,0.35)' : 'var(--border)'}`,
                  fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-primary)',
                }}>
                  <input
                    type="checkbox"
                    checked={autoWaOnNoAnswer}
                    onChange={e => setAutoWaOnNoAnswer(e.target.checked)}
                    style={{ accentColor: '#059669' }}
                  />
                  <span>🔁 On <b>No Answer</b>: Auto-copy Product Photo Collage + open WhatsApp fallback</span>
                </label>

                {/* 1-Click Call Outcome Quickies */}
                <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                    🎯 1-Click Outcome (Auto-Saves &amp; Next Order)
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
                    <button
                      type="button"
                      disabled={submitting || isZeroCost}
                      onClick={() => submitOutcome('confirmed')}
                      title={isZeroCost ? 'Fix Rs 0 cost in Cost Manager first' : 'Confirm + add Ready to Book tag + Next (Key: 1)'}
                      style={{
                        gridColumn: '1 / -1', padding: '10px 12px', borderRadius: 9, border: 'none',
                        cursor: (submitting || isZeroCost) ? 'not-allowed' : 'pointer',
                        opacity: (submitting || isZeroCost) ? 0.5 : 1,
                        background: '#059669', color: '#fff', fontWeight: 800, fontSize: '0.86rem',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>✅ Confirm + Tag &amp; Next</span>
                      <kbd style={{ fontSize: '0.7rem', padding: '1px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.22)' }}>1</kbd>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitOutcome('no_answer')}
                      style={{
                        padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                        background: 'rgba(245,158,11,0.12)', color: '#b45309', border: '1px solid rgba(245,158,11,0.4)',
                        fontWeight: 800, fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>📵 No Answer</span>
                      <kbd style={{ fontSize: '0.68rem', opacity: 0.75 }}>2</kbd>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitOutcome('phone_off')}
                      style={{
                        padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                        background: 'rgba(100,116,139,0.12)', color: 'var(--text-primary)', border: '1px solid var(--border-bright)',
                        fontWeight: 800, fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>🔇 Phone Off / No WA</span>
                      <kbd style={{ fontSize: '0.68rem', opacity: 0.75 }}>3</kbd>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setSubAction(s => s === 'callback' ? null : 'callback')}
                      style={{
                        padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                        background: subAction === 'callback' ? '#2563eb' : 'rgba(37,99,235,0.1)',
                        color: subAction === 'callback' ? '#fff' : '#2563eb',
                        border: '1px solid rgba(37,99,235,0.35)',
                        fontWeight: 800, fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>🕐 Callback</span>
                      <kbd style={{ fontSize: '0.68rem', opacity: 0.75 }}>4</kbd>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setSubAction(s => s === 'cancel' ? null : 'cancel')}
                      style={{
                        padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                        background: subAction === 'cancel' ? '#dc2626' : 'rgba(239,68,68,0.1)',
                        color: subAction === 'cancel' ? '#fff' : '#dc2626',
                        border: '1px solid rgba(239,68,68,0.35)',
                        fontWeight: 800, fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      }}
                    >
                      <span>❌ Cancel</span>
                      <kbd style={{ fontSize: '0.68rem', opacity: 0.75 }}>5</kbd>
                    </button>
                  </div>

                  {/* Callback Sub-Pills */}
                  {subAction === 'callback' && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                      {['+2 Hours', 'Evening 6 PM', 'Tomorrow Morning', 'Customer Will Call'].map(cb => (
                        <button
                          key={cb}
                          type="button"
                          disabled={submitting}
                          onClick={() => submitOutcome('callback', { callback_label: cb })}
                          style={{
                            padding: '4px 9px', borderRadius: 99, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                            background: 'rgba(37,99,235,0.12)', color: '#2563eb', border: '1px solid rgba(37,99,235,0.35)',
                          }}
                        >
                          🕐 {cb}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Cancel Reason Sub-Pills */}
                  {subAction === 'cancel' && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                      {['Fake / Mistake', 'High Price', 'Ordered Elsewhere', 'Duplicate Order', 'Changed Mind'].map(rsn => (
                        <button
                          key={rsn}
                          type="button"
                          disabled={submitting}
                          onClick={() => submitOutcome('cancelled', { cancel_reason: rsn })}
                          style={{
                            padding: '4px 9px', borderRadius: 99, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                            background: 'rgba(239,68,68,0.12)', color: '#dc2626', border: '1px solid rgba(239,68,68,0.35)',
                          }}
                        >
                          ❌ {rsn}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Bottom Prev / Skip Navigation + Hotkey Hint */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={index <= 0}
                    onClick={() => setIndex(i => Math.max(0, i - 1))}
                  >
                    ← Prev
                  </button>
                  <span style={{ fontSize: '0.67rem', color: 'var(--text-muted)' }}>
                    ⌨️ C=Call · W=WA · P=Phone · 1–5=Outcome · →=Skip
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={advanceNext}
                  >
                    Skip →
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * MobileDialerCompanionModal — Full-screen thumb-friendly Mobile SIM Dialer Companion.
 * Open this on your mobile browser (same TRACE ERP login) and click "📱 Push to Phone" on laptop!
 */
export function MobileDialerCompanionModal({
  show,
  onClose,
  pushedOrder,
  onPushedOrder,
  onOrderUpdated,
}) {
  const { addToast, token, user } = useApp()
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const lastPushedAtRef = useRef(0)
  const authToken = token || localStorage.getItem('trace_token') || ''

  const fetchLatestPush = useCallback(async (manual = false) => {
    if (!authToken) return
    if (manual) setChecking(true)
    try {
      const res = await fetch(`/api/orders/call-push-latest?since=${lastPushedAtRef.current}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })
      if (!res.ok) return
      const data = await res.json().catch(() => ({}))
      if (data?.success && data.push?.order) {
        lastPushedAtRef.current = Number(data.push.pushedAt) || Date.now()
        if (typeof onPushedOrder === 'function') onPushedOrder(data.push.order)
        try { navigator.vibrate?.([120, 60, 120]) } catch (_) {}
      } else if (manual) {
        addToast('No new push found yet — click 📱 Push to Phone on laptop', 'info', 2200)
      }
    } catch (_) {
      // silent retry on next tick
    } finally {
      if (manual) setChecking(false)
    }
  }, [authToken, onPushedOrder, addToast])

  // Instant + 2.5s backup sync ONLY while Mobile Companion modal is open (zero background load when closed)
  useEffect(() => {
    if (!show || !authToken) return
    fetchLatestPush(false)
    const timer = setInterval(() => fetchLatestPush(false), 2500)
    return () => clearInterval(timer)
  }, [show, authToken, fetchLatestPush])

  if (!show) return null

  const localPhone = pushedOrder ? toLocalPkPhone(pushedOrder.phone) : ''
  const waPhone = pushedOrder ? toWaPkPhone(pushedOrder.phone) : ''

  const logMobileOutcome = async (outcome, extra = {}) => {
    if (!pushedOrder || busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/orders/${pushedOrder.id}/call-outcome`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ outcome, channel: 'mobile_companion', ...extra }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success) {
        if (data.order && typeof onOrderUpdated === 'function') onOrderUpdated(data.order)
        addToast(`✅ Saved: ${outcome.replace('_', ' ')}`, 'success', 2000)
      } else {
        addToast(data.error || 'Failed to save', 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 10050, background: 'var(--bg-surface)',
      display: 'flex', flexDirection: 'column', padding: 18, overflowY: 'auto',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#10b981', boxShadow: '0 0 8px #10b981' }} />
          <strong style={{ fontSize: '1.05rem', color: 'var(--text-primary)' }}>📱 Mobile SIM Companion</strong>
          {user?.username && (
            <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
              👤 {user.username}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="btn btn-secondary btn-sm" disabled={checking} onClick={() => fetchLatestPush(true)}>
            {checking ? '⏳...' : '🔄 Check'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕ Exit</button>
        </div>
      </div>

      {!pushedOrder ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 10, padding: 24 }}>
          <div style={{ fontSize: '3rem' }}>📡</div>
          <h3 style={{ margin: 0, color: 'var(--text-primary)' }}>Listening for Laptop Pushes...</h3>
          <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)', maxWidth: 320 }}>
            Keep this open on your phone. Click <b>📱 Push to Phone</b> inside the laptop Power Dialer and the order will pop up here instantly for 1-tap SIM calling!
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 460, width: '100%', margin: '0 auto' }}>
          <div style={{ padding: 16, borderRadius: 14, background: 'var(--bg-elevated)', border: '1.5px solid var(--brand)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontWeight: 900, fontSize: '1.1rem', color: 'var(--text-primary)' }}>{pushedOrder.customer_name}</span>
              <span style={{ fontWeight: 900, fontSize: '1.05rem', color: '#059669' }}>Rs {Math.round(pushedOrder.price || 0).toLocaleString()}</span>
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--brand)', fontWeight: 800, marginBottom: 8 }}>
              {pushedOrder.ref_number} · {pushedOrder.city} · 📞 {localPhone}
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-primary)', marginBottom: 6 }}>
              <b>Items:</b> {pushedOrder.product_titles || '—'}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              <b>Address:</b> {pushedOrder.address || '—'}
            </div>
          </div>

          <a
            href={`tel:${localPhone}`}
            style={{
              display: 'block', textAlign: 'center', padding: '16px', borderRadius: 12,
              background: '#2563eb', color: '#fff', fontWeight: 900, fontSize: '1.05rem', textDecoration: 'none',
            }}
          >
            📞 DIAL SIM NOW ({localPhone})
          </a>

          <a
            href={`https://wa.me/${waPhone}`}
            target="_blank"
            rel="noreferrer"
            style={{
              display: 'block', textAlign: 'center', padding: '14px', borderRadius: 12,
              background: '#059669', color: '#fff', fontWeight: 900, fontSize: '1rem', textDecoration: 'none',
            }}
          >
            💚 OPEN WHATSAPP
          </a>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 4 }}>
            <button type="button" disabled={busy} onClick={() => logMobileOutcome('confirmed')} style={{ padding: 14, borderRadius: 10, border: 'none', background: '#059669', color: '#fff', fontWeight: 800, fontSize: '0.9rem' }}>
              ✅ Confirm
            </button>
            <button type="button" disabled={busy} onClick={() => logMobileOutcome('no_answer')} style={{ padding: 14, borderRadius: 10, border: '1px solid rgba(245,158,11,0.4)', background: 'rgba(245,158,11,0.14)', color: '#b45309', fontWeight: 800, fontSize: '0.9rem' }}>
              📵 No Answer
            </button>
            <button type="button" disabled={busy} onClick={() => logMobileOutcome('phone_off')} style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)', fontWeight: 800, fontSize: '0.9rem' }}>
              🔇 Phone Off
            </button>
            <button type="button" disabled={busy} onClick={() => logMobileOutcome('cancelled', { cancel_reason: 'Mobile CS Call' })} style={{ padding: 14, borderRadius: 10, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: '#dc2626', fontWeight: 800, fontSize: '0.9rem' }}>
              ❌ Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
