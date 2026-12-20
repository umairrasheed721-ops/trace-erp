import React, { useState, useEffect } from 'react'
import { wsFetch, fmtDate } from './wholesaleHelpers'
import WholesaleCrossSlipsModal from './WholesaleCrossSlipsModal'

export default function WholesaleDayCloseModal({
  selectedDate,
  token,
  addToast,
  isSuperAdmin = false,
  onClose,
  onDayStatusChanged,
  onPreviewPhoto = null
}) {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [includeZero, setIncludeZero] = useState(false)
  const [info, setInfo] = useState(null)
  const [phone, setPhone] = useState('')
  const [notes, setNotes] = useState('')
  const [slipOverrideReason, setSlipOverrideReason] = useState('')
  const [showOverrideInput, setShowOverrideInput] = useState(false)
  const [crossSlipsOpen, setCrossSlipsOpen] = useState(false)
  const [crossSlipsPrompt, setCrossSlipsPrompt] = useState('')

  const fetchInfo = async (incZero = includeZero) => {
    setLoading(true)
    try {
      const res = await wsFetch(`/day-close?date=${selectedDate}&include_zero=${incZero ? '1' : '0'}`, { token })
      setInfo(res.data)
      if (!phone && res.data?.remembered_phone) {
        setPhone(res.data.remembered_phone)
      }
      if (res.data?.closing?.closing_notes && !notes) {
        setNotes(res.data.closing.closing_notes)
      }
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchInfo(includeZero)
  }, [selectedDate, includeZero])

  const reportText = info?.is_closed && info?.closing?.report_text && !includeZero
    ? info.closing.report_text
    : (info?.live_report_text || '')

  const handleCloseDay = async () => {
    setBusy(true)
    try {
      const res = await wsFetch('/day-close', {
        method: 'POST',
        token,
        body: {
          date: selectedDate,
          whatsapp_phone: phone,
          closing_notes: notes,
          include_zero: includeZero,
          ...(isSuperAdmin && showOverrideInput && slipOverrideReason.trim()
            ? { slip_override_reason: slipOverrideReason.trim() }
            : {})
        }
      })
      setInfo(res.data)
      setShowOverrideInput(false)
      addToast('🔒 Aaj ka Day Close mukammal ho gaya! Ab WhatsApp report bhej dein.', 'success')
      onDayStatusChanged()
      return true
    } catch (err) {
      addToast(err.message, 'error')
      if (err?.code === 'CROSS_SLIPS_REQUIRED') {
        setCrossSlipsPrompt(err.message)
        setCrossSlipsOpen(true)
      }
      return false
    } finally {
      setBusy(false)
    }
  }

  const handleReopenDay = async () => {
    if (!window.confirm(`Kya aap ${fmtDate(selectedDate)} ko dubara Reopen karna chahte hain taake edits ho sakein?`)) return
    setBusy(true)
    try {
      const res = await wsFetch('/day-close/reopen', {
        method: 'POST',
        token,
        body: { date: selectedDate }
      })
      setInfo(res.data)
      addToast('🔓 Day dubara Open ho gaya hai', 'success')
      onDayStatusChanged()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(reportText)
      addToast('📋 Full Searchable WhatsApp Ledger Report copy ho gayi! Group ya chat mein paste kar dein.', 'success')
    } catch (_) {
      addToast('Copy fail ho gayi — manual select karke copy kar lein', 'error')
    }
  }

  const handleSendWhatsApp = async () => {
    // Normalize Pakistani mobile numbers: 0300... -> 92300...
    let cleanPhone = String(phone || '').replace(/[^\d]/g, '')
    if (cleanPhone.startsWith('03') && cleanPhone.length === 11) {
      cleanPhone = `92${cleanPhone.slice(1)}`
    }

    // Always copy full text to clipboard first so even huge 200-party reports never get cut off by URL limits
    try {
      await navigator.clipboard.writeText(reportText)
    } catch (_) {}

    if (reportText.length > 5500) {
      addToast('📋 Report badi hai is liye full report clipboard mein copy kar di gayi hai — WhatsApp khulte hi Paste (Ctrl+V) kar dein!', 'info')
      const baseWa = cleanPhone ? `https://wa.me/${cleanPhone}` : 'https://web.whatsapp.com/'
      window.open(baseWa, '_blank', 'noopener,noreferrer')
      return
    }

    const encoded = encodeURIComponent(reportText)
    const url = cleanPhone
      ? `https://wa.me/${cleanPhone}?text=${encoded}`
      : `https://wa.me/?text=${encoded}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const isMobile = (() => {
    try {
      return window.innerWidth <= 768 || document.body.classList.contains('ws-mobile-pwa-active')
    } catch (_) {
      return false
    }
  })()

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1150, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', padding: isMobile ? 0 : 16 }}>
      <div
        style={{
          background: 'var(--bg-surface)',
          border: isMobile ? 'none' : '1px solid var(--border-bright)',
          borderRadius: isMobile ? '18px 18px 0 0' : 'var(--radius-lg)',
          width: '100%',
          maxWidth: isMobile ? '100vw' : 760,
          height: isMobile ? '94dvh' : 'auto',
          maxHeight: isMobile ? '94dvh' : '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div style={{ padding: isMobile ? '14px 14px' : '16px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: isMobile ? '0.96rem' : '1.05rem', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              🔒 Day Close & WhatsApp Report
              {info?.is_closed && (
                <span style={{ fontSize: '0.68rem', background: 'rgba(34,197,94,0.16)', color: 'var(--green)', padding: '2px 8px', borderRadius: 12 }}>
                  ✅ CLOSED
                </span>
              )}
            </h3>
            <p style={{ margin: 0, marginTop: 3, fontSize: '0.74rem', color: 'var(--text-muted)' }}>
              Date: <strong>{fmtDate(selectedDate)}</strong> — Searchable WhatsApp digital balance report.
            </p>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={onClose} style={{ flexShrink: 0 }}>✕</button>
        </div>

        {/* Body */}
        <div style={{ padding: isMobile ? 14 : 20, flex: 1, overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>Generating live ledger report...</div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Shopkeeper WhatsApp Number (Auto-Saved)</label>
                  <input
                    className="form-input"
                    placeholder="e.g. 03001234567"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Closing Note (Optional)</label>
                  <input
                    className="form-input"
                    placeholder="e.g. All bill books #101-135 entered"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeZero}
                    onChange={(e) => setIncludeZero(e.target.checked)}
                  />
                  <span>Purane Rs. 0 (Nil) ledgers bhi message mein shamil karein</span>
                </label>

                {info?.counts && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    📗 {info.counts.receivables} Lene • 📕 {info.counts.payables} Dene • ⚪ {info.counts.settled} Nil
                  </span>
                )}
              </div>

              {/* Cross Slips Verification Gate Banner */}
              {(() => {
                const cs = info?.cross_slips
                const isOk = Boolean(cs?.is_verified || cs?.ready_to_close)
                const isOv = Boolean(cs?.is_override)
                return (
                  <div
                    style={{
                      padding: '10px 13px',
                      borderRadius: 10,
                      border: `1px solid ${isOk ? (isOv ? 'rgba(245,158,11,0.45)' : 'rgba(34,197,94,0.4)') : 'rgba(239,68,68,0.45)'}`,
                      background: isOk ? (isOv ? 'rgba(245,158,11,0.1)' : 'rgba(34,197,94,0.09)') : 'rgba(239,68,68,0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: isOk ? (isOv ? '#d97706' : 'var(--green)') : 'var(--red)' }}>
                        {isOk
                          ? (isOv
                              ? `⚠️ Cross Slips Override: ${cs.attached_slip_count}/${cs.expected_wa_slip_count ?? '?'} (${cs.override_reason})`
                              : cs?.is_verified
                                ? `✅ Cross Slips Verified: ${cs.attached_slip_count}/${cs.expected_wa_slip_count} slips matched${(cs.missing_slip_count || 0) > 0 ? ` (⚠️ ${cs.missing_slip_count} Slip Missing in WA)` : ''}`
                                : `✅ Cross Slips Ready: ${cs.attached_slip_count} Slips Attached${(cs.missing_slip_count || 0) > 0 ? ` + ${cs.missing_slip_count} Marked Missing` : ''} (All ${cs.paired_count} Pairs Accounted)`)
                          : (cs?.pending_pairs_count || 0) > 0
                            ? `🔒 ${cs.pending_pairs_count} Cross Pair(s) abhi pending hain — slip attach ya 'Slip Missing' mark karein`
                            : cs?.status === 'mismatch'
                              ? `🔒 Cross Slips Mismatch: WhatsApp ${cs.expected_wa_slip_count} vs Attached ${cs.attached_slip_count} — Close Day se pehle match karein`
                              : `🔒 Cross Slips Pending (${cs?.attached_slip_count || 0} attached) — Close Day se pehle WhatsApp slips count confirm karein`}
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setCrossSlipsPrompt('')
                            setCrossSlipsOpen(true)
                          }}
                          style={{ fontWeight: 700 }}
                        >
                          📎 {isOk ? 'View / Edit Cross Slips' : 'Verify Cross Slips'}
                        </button>
                        {!isOk && !info?.is_closed && isSuperAdmin && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setShowOverrideInput((v) => !v)}
                            style={{ color: '#d97706', borderColor: 'rgba(245,158,11,0.5)', fontWeight: 700 }}
                          >
                            {showOverrideInput ? 'Hide Override' : 'Admin Override'}
                          </button>
                        )}
                      </div>
                    </div>
                    {!isOk && !info?.is_closed && isSuperAdmin && showOverrideInput && (
                      <input
                        className="form-input"
                        placeholder="Super Admin Override Reason likhein (min 3 chars)..."
                        value={slipOverrideReason}
                        onChange={(e) => setSlipOverrideReason(e.target.value)}
                        style={{ fontSize: '0.78rem' }}
                      />
                    )}
                  </div>
                )
              })()}

              {/* WhatsApp Message Preview Box */}
              <div
                style={{
                  background: 'var(--wa-chat-bg)',
                  border: '1px solid var(--wa-border)',
                  borderRadius: 12,
                  padding: isMobile ? 10 : 14
                }}
              >
                <div
                  style={{
                    background: 'var(--wa-bubble-out)',
                    color: 'var(--wa-text-primary)',
                    borderRadius: 10,
                    padding: '12px 14px',
                    fontFamily: 'monospace, Inter, sans-serif',
                    fontSize: '0.76rem',
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    maxHeight: isMobile ? 260 : 310,
                    overflowY: 'auto'
                  }}
                >
                  {reportText}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div
          style={{
            padding: isMobile ? '10px 12px max(14px, env(safe-area-inset-bottom)) 12px' : '14px 20px',
            background: 'var(--bg-elevated)',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            flexDirection: isMobile ? 'column' : 'row',
            justifyContent: 'space-between',
            alignItems: isMobile ? 'stretch' : 'center',
            flexWrap: 'wrap',
            gap: 8
          }}
        >
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                if (!info?.is_closed) {
                  const ok = await handleCloseDay()
                  if (!ok) return
                }
                await handleSendWhatsApp()
              }}
              disabled={busy || loading}
              style={{ flex: isMobile ? 1 : undefined, justifyContent: 'center', background: '#16a34a', borderColor: '#16a34a' }}
            >
              📲 {info?.is_closed ? 'Send on WhatsApp' : 'Close Day & Send WhatsApp'}
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleCopyReport}
              disabled={loading}
              style={{ flex: isMobile ? 1 : undefined, justifyContent: 'center' }}
            >
              📋 Copy
            </button>
            {info?.is_closed ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleReopenDay}
                disabled={busy}
                style={{ flex: isMobile ? 1 : undefined, justifyContent: 'center' }}
              >
                🔓 Reopen Day
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleCloseDay}
                disabled={busy || loading}
                style={{ flex: isMobile ? 1 : undefined, justifyContent: 'center' }}
              >
                {busy ? 'Closing...' : '🔒 Close Only'}
              </button>
            )}
          </div>
        </div>
      </div>

      {crossSlipsOpen && (
        <WholesaleCrossSlipsModal
          selectedDate={selectedDate}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          promptBanner={crossSlipsPrompt}
          onClose={() => { setCrossSlipsOpen(false); setCrossSlipsPrompt('') }}
          onSaved={() => { fetchInfo(includeZero); onDayStatusChanged?.() }}
          onVerified={() => {
            setCrossSlipsOpen(false)
            setCrossSlipsPrompt('')
            fetchInfo(includeZero)
            onDayStatusChanged?.()
          }}
          onPreviewPhoto={onPreviewPhoto}
        />
      )}
    </div>
  )
}
