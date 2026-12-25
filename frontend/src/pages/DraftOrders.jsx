import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import useIsMobile from '../hooks/useIsMobile'

const STATUS_TABS = [
  { id: 'active', label: '🟢 Open & Active' },
  { id: 'open', label: '📝 Open Only' },
  { id: 'invoice_sent', label: '📧 Invoice Sent' },
  { id: 'completed', label: '✅ Completed' },
  { id: 'all', label: '📋 All' }
]

const FALLBACK_BANKS = [
  'Meezan Bank', 'SadaPay', 'NayaPay', 'JazzCash', 'EasyPaisa',
  'HBL', 'UBL', 'Bank Alfalah', 'Faysal Bank', 'Allied Bank', 'Raast', 'Cash'
]

function fmtRs(val) {
  const n = Math.round(Number(val) || 0)
  return `Rs. ${n.toLocaleString('en-PK')}`
}

function fmtRelativeTime(iso) {
  if (!iso) return ''
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })
}

function buildWaUrl(draft, storeName) {
  let clean = String(draft.phone || '').replace(/\D/g, '')
  if (clean.startsWith('03')) clean = '92' + clean.slice(1)
  else if (clean.startsWith('3') && clean.length === 10) clean = '92' + clean
  if (!clean) return null

  const itemsText = (draft.line_items || [])
    .map(li => `${li.title}${li.variant_title ? ` (${li.variant_title})` : ''} x${li.quantity}`)
    .join(', ')
  const dealAmt = fmtRs(draft.suggested_final_total || draft.current_shopify_total)
  const msg = `Assalam-o-Alaikum ${draft.customer_name || ''}! ${storeName || 'TRACE'} se rabta kar rahe hain.\n\nAap ka Draft Order *${draft.name}* (${itemsText}) total *${dealAmt}* ka pending hai. Payment receipt share kar dein taake order confirm aur dispatch kar sakein. Shukriya!`
  return `https://wa.me/${clean}?text=${encodeURIComponent(msg)}`
}

// ─── Complete / Discount Draft Modal ──────────────────────────────────────────
function CompleteDraftModal({ draft, initialMode, banks, isMobile, onClose, onCompleted, onDiscountSaved, token, activeStoreId, addToast }) {
  const gross = Number(draft.gross_total || 0)
  const defaultFinal = Number(draft.suggested_final_total || draft.current_shopify_total || gross)
  const defaultDisc = Math.max(0, Number((gross - defaultFinal).toFixed(2)))

  const [mode, setMode] = useState(initialMode || 'paid') // 'paid' | 'cod'
  const [finalTotalInput, setFinalTotalInput] = useState(String(Math.round(defaultFinal)))
  const [discountInput, setDiscountInput] = useState(String(Math.round(defaultDisc)))
  const [discountTitle, setDiscountTitle] = useState(draft.current_applied_discount_title || 'Advance Deal Discount')
  const [bankAccount, setBankAccount] = useState('')
  const [customBank, setCustomBank] = useState('')
  const [txRef, setTxRef] = useState('')
  const [advancePaidAmount, setAdvancePaidAmount] = useState('')
  const [extraNote, setExtraNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [savingDiscountOnly, setSavingDiscountOnly] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const parsedFinal = Math.max(0, parseFloat(finalTotalInput) || 0)
  const parsedDiscount = Math.max(0, Number((gross - parsedFinal).toFixed(2)))
  const discountPct = gross > 0 ? ((parsedDiscount / gross) * 100).toFixed(1) : '0.0'
  const resolvedBank = customBank.trim() || bankAccount.trim()

  const handleFinalChange = (val) => {
    setFinalTotalInput(val)
    const num = parseFloat(val)
    if (!isNaN(num) && num >= 0) {
      const disc = Math.max(0, Number((gross - num).toFixed(2)))
      setDiscountInput(String(Math.round(disc)))
    }
  }

  const handleDiscountChange = (val) => {
    setDiscountInput(val)
    const num = parseFloat(val)
    if (!isNaN(num) && num >= 0) {
      const fin = Math.max(0, Number((gross - num).toFixed(2)))
      setFinalTotalInput(String(Math.round(fin)))
    }
  }

  const applyQuickFinal = (targetVal) => {
    const clamped = Math.max(1, Math.min(gross, Math.round(targetVal)))
    handleFinalChange(String(clamped))
  }

  const applyQuickDiscountRs = (discRs) => {
    const clampedDisc = Math.max(0, Math.min(gross - 1, Math.round(discRs)))
    handleDiscountChange(String(clampedDisc))
  }

  const previewTags = useMemo(() => {
    const list = []
    if (resolvedBank) list.push(`Bank: ${resolvedBank}`)
    list.push(mode === 'paid' ? 'ERP-Draft-Paid' : 'ERP-Draft-COD')
    if (mode === 'cod' && parseFloat(advancePaidAmount) > 0) list.push('Partial-Advance')
    if (parsedDiscount > 0) list.push('ERP-Discounted')
    return list
  }, [resolvedBank, mode, advancePaidAmount, parsedDiscount])

  const validateBeforeSubmit = () => {
    if (!parsedFinal || parsedFinal <= 0) {
      setErrorMsg('Final payable amount Rs. 0 se zyada honi chahiye.')
      return false
    }
    if (parsedFinal > gross + 1) {
      setErrorMsg(`Final amount (${fmtRs(parsedFinal)}) Shopify full price (${fmtRs(gross)}) se zyada nahi ho sakti.`)
      return false
    }
    setErrorMsg('')
    return true
  }

  const handleComplete = async () => {
    if (!validateBeforeSubmit()) return
    setSubmitting(true)
    setErrorMsg('')
    try {
      const res = await fetch(`/api/draft-orders/${encodeURIComponent(draft.id)}/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          ...(activeStoreId ? { 'x-active-store-id': String(activeStoreId) } : {})
        },
        body: JSON.stringify({
          store_id: activeStoreId,
          mode,
          final_total: parsedFinal,
          discount_title: discountTitle,
          bank_account: resolvedBank,
          tx_ref: txRef.trim(),
          extra_note: extraNote.trim(),
          advance_paid_amount: mode === 'cod' ? (parseFloat(advancePaidAmount) || 0) : 0
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        setErrorMsg(data.error || `Request failed (HTTP ${res.status})`)
        addToast(data.error || 'Failed to complete draft order', 'error')
        return
      }
      addToast(data.message || 'Draft order placed successfully!', 'success')
      onCompleted(data)
    } catch (e) {
      setErrorMsg(`Network error: ${e.message}`)
      addToast(`Network error: ${e.message}`, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveDiscountOnly = async () => {
    if (!validateBeforeSubmit()) return
    setSavingDiscountOnly(true)
    setErrorMsg('')
    try {
      const res = await fetch(`/api/draft-orders/${encodeURIComponent(draft.id)}/update-discount`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          ...(activeStoreId ? { 'x-active-store-id': String(activeStoreId) } : {})
        },
        body: JSON.stringify({
          store_id: activeStoreId,
          final_total: parsedFinal,
          discount_title: discountTitle,
          bank_account: resolvedBank,
          tx_ref: txRef.trim(),
          extra_note: extraNote.trim()
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        setErrorMsg(data.error || `Failed to update discount (HTTP ${res.status})`)
        addToast(data.error || 'Failed to update discount', 'error')
        return
      }
      addToast(data.message || 'Discount saved on Shopify draft!', 'success')
      onDiscountSaved(data)
    } catch (e) {
      setErrorMsg(`Network error: ${e.message}`)
    } finally {
      setSavingDiscountOnly(false)
    }
  }

  const bankList = Array.isArray(banks) && banks.length > 0 ? banks : FALLBACK_BANKS

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 1100,
        background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(6px)',
        display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
      onClick={(e) => { if (e.target === e.currentTarget && !submitting && !savingDiscountOnly) onClose() }}
    >
      <div style={{
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border-bright)',
        borderRadius: isMobile ? '18px 18px 0 0' : 'var(--radius-lg)',
        width: '100%',
        maxWidth: 620,
        maxHeight: isMobile ? '94dvh' : '92vh',
        overflowY: 'auto',
        padding: isMobile ? '16px 14px 22px' : '24px 26px',
        boxShadow: '0 24px 80px rgba(0,0,0,0.6)'
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: isMobile ? '1rem' : '1.12rem', fontWeight: 800 }}>
                📝 Process Draft {draft.name}
              </h3>
              {draft.detected_deal_total ? (
                <span style={{
                  fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                  background: 'rgba(34,197,94,0.14)', color: '#22c55e', border: '1px solid rgba(34,197,94,0.3)'
                }}>
                  ⚡ Funnel Deal: {fmtRs(draft.detected_deal_total)}
                </span>
              ) : null}
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 3 }}>
              {draft.customer_name} • {draft.phone || 'No phone'} {draft.city ? `• ${draft.city}` : ''}
            </div>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={onClose}
            disabled={submitting || savingDiscountOnly}
            data-close-modal="true"
          >
            ✕
          </button>
        </div>

        {/* Mode Switcher */}
        <div style={{
          display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14,
          background: 'var(--bg-surface)', padding: 5, borderRadius: 12, border: '1px solid var(--border)'
        }}>
          <button
            type="button"
            onClick={() => setMode('paid')}
            style={{
              padding: '10px 8px', borderRadius: 9, border: 'none', cursor: 'pointer', fontWeight: 700,
              fontSize: isMobile ? '0.78rem' : '0.84rem',
              background: mode === 'paid' ? 'linear-gradient(135deg, #16a34a, #15803d)' : 'transparent',
              color: mode === 'paid' ? '#fff' : 'var(--text-secondary)'
            }}
          >
            💳 Mark as Paid (Prepaid)
          </button>
          <button
            type="button"
            onClick={() => setMode('cod')}
            style={{
              padding: '10px 8px', borderRadius: 9, border: 'none', cursor: 'pointer', fontWeight: 700,
              fontSize: isMobile ? '0.78rem' : '0.84rem',
              background: mode === 'cod' ? 'linear-gradient(135deg, #2563eb, #1d4ed8)' : 'transparent',
              color: mode === 'cod' ? '#fff' : 'var(--text-secondary)'
            }}
          >
            📦 Place as COD / Partial
          </button>
        </div>

        {/* Zero-Math Discount Calculator Box */}
        <div style={{
          background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 12, padding: isMobile ? 12 : 16, marginBottom: 14
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
              🧮 Auto Discount Calculator (Zero Math)
            </span>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
              Shopify Full Price: <strong style={{ color: 'var(--text-primary)' }}>{fmtRs(gross)}</strong>
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 1fr 1fr', gap: 10, marginBottom: 10 }}>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                Final Payable Price (Rs.) *
              </label>
              <input
                type="number"
                className="form-input"
                value={finalTotalInput}
                onChange={e => handleFinalChange(e.target.value)}
                min="1"
                max={gross}
                step="1"
                style={{ fontWeight: 800, fontSize: '1rem', color: '#22c55e', height: 42 }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                Discount Amount (Rs.)
              </label>
              <input
                type="number"
                className="form-input"
                value={discountInput}
                onChange={e => handleDiscountChange(e.target.value)}
                min="0"
                max={gross}
                step="1"
                style={{ fontWeight: 800, fontSize: '1rem', color: '#f59e0b', height: 42 }}
              />
            </div>
            <div style={{ gridColumn: isMobile ? '1 / -1' : undefined }}>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                Discount Label on Shopify
              </label>
              <input
                type="text"
                className="form-input"
                value={discountTitle}
                onChange={e => setDiscountTitle(e.target.value)}
                placeholder="Advance Deal Discount"
                style={{ height: 42, fontSize: '0.82rem' }}
              />
            </div>
          </div>

          {/* Quick Discount Chips */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {draft.detected_deal_total ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.72rem', borderColor: 'rgba(34,197,94,0.45)', color: '#22c55e' }}
                onClick={() => applyQuickFinal(draft.detected_deal_total)}
              >
                ⚡ Funnel Deal ({fmtRs(draft.detected_deal_total)})
              </button>
            ) : null}
            <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem' }} onClick={() => applyQuickDiscountRs(0)}>
              0% Full
            </button>
            {[100, 200, 500].map(amt => (
              <button key={amt} type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem' }} onClick={() => applyQuickDiscountRs(parsedDiscount + amt)}>
                -Rs.{amt}
              </button>
            ))}
            {[10, 15, 20].map(pct => (
              <button key={pct} type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem' }} onClick={() => applyQuickDiscountRs(gross * (pct / 100))}>
                -{pct}%
              </button>
            ))}
          </div>

          {/* Live Summary Bar */}
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8,
            padding: '10px 12px', borderRadius: 9,
            background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.25)'
          }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              {fmtRs(gross)} <span style={{ color: '#f59e0b', fontWeight: 700 }}>− {fmtRs(parsedDiscount)} ({discountPct}%)</span>
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#22c55e' }}>
              Shopify Order Total: {fmtRs(parsedFinal)}
            </div>
          </div>
        </div>

        {/* Bank / Wallet Tag Selector */}
        <div style={{
          background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 12, padding: isMobile ? 12 : 16, marginBottom: 14
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
              🏦 Bank / Wallet Tag {mode === 'paid' ? '(Recommended)' : '(Optional for Partial Advance)'}
            </span>
            {resolvedBank ? (
              <button
                type="button"
                onClick={() => { setBankAccount(''); setCustomBank('') }}
                style={{ background: 'none', border: 'none', color: '#f87171', fontSize: '0.72rem', cursor: 'pointer', fontWeight: 600 }}
              >
                Clear
              </button>
            ) : null}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {bankList.map(b => {
              const active = !customBank.trim() && bankAccount === b
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => { setCustomBank(''); setBankAccount(active ? '' : b) }}
                  style={{
                    padding: '6px 11px', borderRadius: 20, fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${active ? '#3b82f6' : 'var(--border)'}`,
                    background: active ? 'rgba(59,130,246,0.18)' : 'var(--bg-elevated)',
                    color: active ? '#60a5fa' : 'var(--text-secondary)'
                  }}
                >
                  {active ? '✓ ' : ''}{b}
                </button>
              )
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                Custom Bank / Account (Optional)
              </label>
              <input
                type="text"
                className="form-input"
                value={customBank}
                onChange={e => setCustomBank(e.target.value)}
                placeholder="e.g. Meezan Umair / Askari"
                style={{ height: 38, fontSize: '0.8rem' }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                TID / Receipt Ref (Optional)
              </label>
              <input
                type="text"
                className="form-input"
                value={txRef}
                onChange={e => setTxRef(e.target.value)}
                placeholder="e.g. TID-984312"
                style={{ height: 38, fontSize: '0.8rem' }}
              />
            </div>
          </div>

          {mode === 'cod' && (
            <div style={{ marginTop: 10 }}>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
                Partial Advance Already Received (Rs. — Optional)
              </label>
              <input
                type="number"
                className="form-input"
                value={advancePaidAmount}
                onChange={e => setAdvancePaidAmount(e.target.value)}
                placeholder="e.g. 500 (leave blank for full COD)"
                style={{ height: 38, fontSize: '0.82rem' }}
              />
            </div>
          )}

          <div style={{ marginTop: 10 }}>
            <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4, display: 'block' }}>
              Extra Note (Optional)
            </label>
            <input
              type="text"
              className="form-input"
              value={extraNote}
              onChange={e => setExtraNote(e.target.value)}
              placeholder="Any delivery or confirmation remark..."
              style={{ height: 38, fontSize: '0.8rem' }}
            />
          </div>

          {/* Live Shopify Tags Preview */}
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>Shopify Tags:</span>
            {previewTags.map(t => (
              <span key={t} style={{
                fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: 6,
                background: t.startsWith('Bank:') ? 'rgba(59,130,246,0.16)' : 'var(--bg-elevated)',
                color: t.startsWith('Bank:') ? '#60a5fa' : 'var(--text-secondary)',
                border: '1px solid var(--border)'
              }}>
                🏷️ {t}
              </span>
            ))}
          </div>
        </div>

        {/* Hard Total Verification Guard Notice */}
        <div style={{
          fontSize: '0.73rem', color: 'var(--text-muted)', lineHeight: 1.5,
          background: 'rgba(59,130,246,0.07)', border: '1px solid rgba(59,130,246,0.22)',
          borderRadius: 9, padding: '8px 11px', marginBottom: 14
        }}>
          🛡️ <strong>Safety Guard Active:</strong> ERP pehle Shopify par discount apply kar ke returned total verify karega. Agar total <strong>{fmtRs(parsedFinal)}</strong> match na hua to order place NAHI hoga.
        </div>

        {errorMsg && (
          <div style={{
            background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
            color: '#f87171', borderRadius: 9, padding: '10px 12px', fontSize: '0.8rem', marginBottom: 12, fontWeight: 600
          }}>
            ⚠️ {errorMsg}
          </div>
        )}

        {/* Action Buttons */}
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{
              flex: 2, justifyContent: 'center', minHeight: 44, fontWeight: 800,
              background: mode === 'paid' ? 'linear-gradient(135deg, #16a34a, #15803d)' : 'linear-gradient(135deg, #2563eb, #1d4ed8)',
              borderColor: 'transparent'
            }}
            onClick={handleComplete}
            disabled={submitting || savingDiscountOnly}
          >
            {submitting
              ? <><span className="loading-spinner" style={{ width: 15, height: 15 }} /> Verifying & Placing...</>
              : mode === 'paid'
                ? `✅ Apply Discount & Mark Paid (${fmtRs(parsedFinal)})`
                : `📦 Apply Discount & Place COD (${fmtRs(parsedFinal)})`
            }
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, justifyContent: 'center', minHeight: 44, fontSize: '0.8rem' }}
            onClick={handleSaveDiscountOnly}
            disabled={submitting || savingDiscountOnly}
            title="Save discounted price on Shopify draft without placing order yet"
          >
            {savingDiscountOnly ? 'Saving...' : '🏷️ Save Discount Only'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Main Draft Orders Page ───────────────────────────────────────────────────
export default function DraftOrders() {
  const { token, activeStoreId, stores, addToast } = useApp()
  const isMobile = useIsMobile(820)
  const navigate = useNavigate()

  const [statusTab, setStatusTab] = useState('active')
  const [search, setSearch] = useState('')
  const [onlyNeedsFix, setOnlyNeedsFix] = useState(false)
  const [drafts, setDrafts] = useState([])
  const [stats, setStats] = useState({
    total_count: 0, open_count: 0, needs_discount_count: 0,
    full_value: 0, deal_value: 0, total_discount: 0, completed_today: 0
  })
  const [banks, setBanks] = useState(FALLBACK_BANKS)
  const [storeInfo, setStoreInfo] = useState(null)
  const [loading, setLoading] = useState(true)
  const [errorState, setErrorState] = useState(null)
  const [modalDraft, setModalDraft] = useState(null)
  const [modalInitialMode, setModalInitialMode] = useState('paid')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [lastPlaced, setLastPlaced] = useState(null)

  const currentStore = useMemo(() => {
    return (stores || []).find(s => Number(s.id) === Number(activeStoreId)) || storeInfo
  }, [stores, activeStoreId, storeInfo])

  const fetchDrafts = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setErrorState(null)
    try {
      const params = new URLSearchParams({ status: statusTab, limit: '100' })
      if (activeStoreId) params.set('store_id', String(activeStoreId))

      const res = await fetch(`/api/draft-orders?${params.toString()}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          ...(activeStoreId ? { 'x-active-store-id': String(activeStoreId) } : {})
        }
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        setErrorState({
          message: data.error || `Failed to load draft orders (HTTP ${res.status})`,
          missingScope: Boolean(data.missing_scope)
        })
        setDrafts([])
        return
      }
      setDrafts(Array.isArray(data.drafts) ? data.drafts : [])
      if (data.stats) setStats(data.stats)
      if (Array.isArray(data.banks) && data.banks.length > 0) setBanks(data.banks)
      if (data.store) setStoreInfo(data.store)
    } catch (e) {
      setErrorState({ message: `Network error: ${e.message}` })
    } finally {
      setLoading(false)
    }
  }, [token, activeStoreId, statusTab])

  useEffect(() => {
    fetchDrafts()
  }, [fetchDrafts])

  const filteredDrafts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return drafts.filter(d => {
      if (onlyNeedsFix && !d.needs_discount_fix) return false
      if (!q) return true
      const hay = [
        d.name, d.id, d.customer_name, d.phone, d.city, d.address, d.email, d.note,
        d.completed_order_name,
        ...(d.tags || []),
        ...(d.line_items || []).map(li => `${li.title} ${li.variant_title} ${li.sku}`)
      ].join(' ').toLowerCase()
      return hay.includes(q)
    })
  }, [drafts, search, onlyNeedsFix])

  const handleDeleteDraft = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/draft-orders/${encodeURIComponent(deleteTarget.id)}?store_id=${activeStoreId || ''}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`,
          ...(activeStoreId ? { 'x-active-store-id': String(activeStoreId) } : {})
        }
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        addToast(data.error || 'Failed to delete draft', 'error')
      } else {
        addToast(`🗑️ Draft ${deleteTarget.name} deleted from Shopify`, 'success')
        setDeleteTarget(null)
        fetchDrafts()
      }
    } catch (e) {
      addToast(`Network error: ${e.message}`, 'error')
    } finally {
      setDeleting(false)
    }
  }

  const copyText = (txt, label) => {
    if (!txt) return
    navigator.clipboard?.writeText(txt).then(
      () => addToast(`📋 ${label} copied`, 'success'),
      () => addToast('Copy failed', 'error')
    )
  }

  return (
    <div className="page-container" style={{ paddingBottom: isMobile ? 84 : 28 }}>
      {/* Header */}
      <div
        className="page-header"
        style={{
          marginBottom: isMobile ? 12 : 20,
          flexDirection: isMobile ? 'column' : 'row',
          alignItems: isMobile ? 'stretch' : 'center',
          gap: 10
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: isMobile ? '1.15rem' : '1.35rem', fontWeight: 800 }}>
              📝 Draft Orders
            </h2>
            {currentStore && (
              <span style={{
                fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 20,
                background: 'var(--brand-glow)', color: 'var(--brand)', border: '1px solid var(--border)'
              }}>
                🏪 {currentStore.store_name || currentStore.shop_domain}
              </span>
            )}
          </div>
          <p style={{ margin: '4px 0 0', fontSize: isMobile ? '0.75rem' : '0.82rem', color: 'var(--text-muted)' }}>
            Auto-calculated Funnel Discounts, Bank Tags & 1-Click Verified Mark as Paid / COD
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn btn-primary"
            style={isMobile ? { flex: 1, justifyContent: 'center', minHeight: 40 } : undefined}
            onClick={fetchDrafts}
            disabled={loading}
          >
            {loading ? '⏳ Syncing...' : '🔄 Sync Live Drafts'}
          </button>
        </div>
      </div>

      {/* Recently Placed Order Banner */}
      {lastPlaced && (
        <div style={{
          background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.35)',
          borderRadius: 12, padding: '12px 14px', marginBottom: 14,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap'
        }}>
          <div style={{ fontSize: '0.84rem', color: '#22c55e', fontWeight: 700 }}>
            ✅ {lastPlaced.draft_order_name} → Shopify Order <strong>{lastPlaced.order_name || `#${lastPlaced.order_id}`}</strong> placed ({lastPlaced.mode === 'paid' ? 'PAID' : 'COD'}) at <strong>{fmtRs(lastPlaced.final_total)}</strong>
            {lastPlaced.discount_amount > 0 ? ` • Discount: ${fmtRs(lastPlaced.discount_amount)}` : ''}
            {lastPlaced.bank_account ? ` • 🏦 ${lastPlaced.bank_account}` : ''}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {lastPlaced.order_name && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => navigate('/search', { state: { keyword: lastPlaced.order_name, status: 'All Statuses', preset: 'All Time' } })}
              >
                🔍 Open in Command Center
              </button>
            )}
            <button className="btn btn-secondary btn-sm" onClick={() => setLastPlaced(null)}>✕</button>
          </div>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
        gap: isMobile ? 8 : 12,
        marginBottom: isMobile ? 12 : 18
      }}>
        {[
          {
            icon: '📝', label: 'Open Drafts',
            value: stats.open_count,
            sub: stats.needs_discount_count > 0 ? `${stats.needs_discount_count} need discount fix` : 'All totals matched',
            color: '#3b82f6'
          },
          {
            icon: '💰', label: 'Net Deal Value',
            value: fmtRs(stats.deal_value),
            sub: `Full: ${fmtRs(stats.full_value)}`,
            color: '#22c55e'
          },
          {
            icon: '🏷️', label: 'Auto Discount',
            value: fmtRs(stats.total_discount),
            sub: 'Calculated automatically',
            color: '#f59e0b'
          },
          {
            icon: '✅', label: 'Placed Today (ERP)',
            value: stats.completed_today,
            sub: 'Synced to Command Center',
            color: '#a855f7'
          }
        ].map(k => (
          <div key={k.label} style={{
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius)', padding: isMobile ? '10px 12px' : '14px 16px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>
              <span>{k.icon}</span> {k.label}
            </div>
            <div style={{ fontSize: isMobile ? '1.1rem' : '1.35rem', fontWeight: 800, color: k.color, marginTop: 4 }}>
              {k.value}
            </div>
            <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 2 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Filter & Status Bar */}
      <div style={{
        background: 'var(--bg-surface)', border: '1px solid var(--border)',
        borderRadius: 'var(--radius)', padding: isMobile ? 10 : 12, marginBottom: 14,
        display: 'flex', flexDirection: 'column', gap: 10
      }}>
        {/* Status Pills */}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', WebkitOverflowScrolling: 'touch', paddingBottom: 2 }}>
          {STATUS_TABS.map(tab => {
            const active = statusTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusTab(tab.id)}
                style={{
                  flexShrink: 0, padding: '7px 12px', borderRadius: 20, fontSize: '0.76rem', fontWeight: 700,
                  cursor: 'pointer',
                  border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`,
                  background: active ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                  color: active ? 'var(--brand)' : 'var(--text-secondary)'
                }}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        {/* Search + Needs Discount Toggle */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: '1 1 220px' }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}>🔍</span>
            <input
              className="form-input"
              style={{ paddingLeft: 32, height: 38, fontSize: '0.82rem', width: '100%' }}
              placeholder="Search #D ref, customer, phone, city, product, tag..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <label style={{
            display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer',
            padding: '7px 11px', borderRadius: 8, fontSize: '0.76rem', fontWeight: 600,
            background: onlyNeedsFix ? 'rgba(245,158,11,0.14)' : 'var(--bg-elevated)',
            border: `1px solid ${onlyNeedsFix ? 'rgba(245,158,11,0.4)' : 'var(--border)'}`,
            color: onlyNeedsFix ? '#f59e0b' : 'var(--text-secondary)'
          }}>
            <input type="checkbox" checked={onlyNeedsFix} onChange={e => setOnlyNeedsFix(e.target.checked)} />
            Only Needs Discount ({stats.needs_discount_count})
          </label>
          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
            Showing <strong>{filteredDrafts.length}</strong> drafts
          </span>
        </div>
      </div>

      {/* Error State */}
      {errorState && (
        <div style={{
          background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)',
          borderRadius: 12, padding: 16, marginBottom: 14, color: '#f87171'
        }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>⚠️ Could not load Shopify Draft Orders</div>
          <div style={{ fontSize: '0.82rem', lineHeight: 1.5 }}>{errorState.message}</div>
          {errorState.missingScope && (
            <div style={{ marginTop: 10 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate('/connect')}>
                🔌 Open Connect Store to Re-Authorize Scopes
              </button>
            </div>
          )}
        </div>
      )}

      {/* Draft List */}
      {loading ? (
        <div style={{ padding: 56, textAlign: 'center', color: 'var(--text-muted)' }}>
          <span className="loading-spinner" style={{ width: 26, height: 26, display: 'inline-block', marginBottom: 10 }} />
          <div>Fetching live Shopify Draft Orders...</div>
        </div>
      ) : filteredDrafts.length === 0 ? (
        <div className="empty-state" style={{
          background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius)', padding: 48
        }}>
          <div className="empty-icon">📝</div>
          <h3>No draft orders found</h3>
          <p>{search || onlyNeedsFix ? 'Try clearing search or filter.' : 'New Shopify / WhatsApp funnel draft orders will appear here automatically.'}</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {filteredDrafts.map(d => {
            const isCompleted = d.status === 'COMPLETED'
            const waUrl = buildWaUrl(d, currentStore?.store_name)
            const shopifyAdminUrl = currentStore?.shop_domain
              ? `https://${currentStore.shop_domain}/admin/draft_orders/${d.id}`
              : ''

            return (
              <div key={d.id} style={{
                background: 'var(--bg-surface)',
                border: `1px solid ${d.needs_discount_fix ? 'rgba(245,158,11,0.42)' : isCompleted ? 'rgba(34,197,94,0.3)' : 'var(--border)'}`,
                borderRadius: 14,
                padding: isMobile ? 12 : 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 12
              }}>
                {/* Card Top Bar */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      onClick={() => copyText(d.name, 'Draft Ref')}
                      title="Click to copy Draft Ref"
                      style={{ fontWeight: 800, fontSize: isMobile ? '0.96rem' : '1.02rem', cursor: 'pointer', color: 'var(--text-primary)' }}
                    >
                      {d.name}
                    </span>
                    <span style={{
                      fontSize: '0.68rem', fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                      background: isCompleted ? 'rgba(34,197,94,0.14)' : d.status === 'INVOICE_SENT' ? 'rgba(59,130,246,0.14)' : 'rgba(245,158,11,0.14)',
                      color: isCompleted ? '#22c55e' : d.status === 'INVOICE_SENT' ? '#60a5fa' : '#f59e0b'
                    }}>
                      {isCompleted ? `✅ Completed (${d.completed_order_name || 'Placed'})` : d.status === 'INVOICE_SENT' ? '📧 Invoice Sent' : '🟢 Open'}
                    </span>
                    {d.is_wa_funnel && (
                      <span style={{
                        fontSize: '0.68rem', fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                        background: 'rgba(16,185,129,0.12)', color: '#10b981', border: '1px solid rgba(16,185,129,0.28)'
                      }}>
                        ⚡ WA Funnel
                      </span>
                    )}
                    {d.needs_discount_fix && (
                      <span style={{
                        fontSize: '0.68rem', fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                        background: 'rgba(245,158,11,0.16)', color: '#f59e0b', border: '1px solid rgba(245,158,11,0.35)'
                      }}>
                        🧮 Auto-Discount Ready
                      </span>
                    )}
                    {d.already_discounted && !isCompleted && (
                      <span style={{
                        fontSize: '0.68rem', fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                        background: 'rgba(34,197,94,0.12)', color: '#22c55e'
                      }}>
                        ✓ Discount Applied
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                    <span>🕒 {fmtRelativeTime(d.created_at)}</span>
                    {shopifyAdminUrl && (
                      <a
                        href={shopifyAdminUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--brand)', textDecoration: 'none', fontWeight: 600 }}
                      >
                        Shopify ↗
                      </a>
                    )}
                  </div>
                </div>

                {/* Body Grid: Customer + Items + Pricing Math */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '1.15fr 1.25fr 1fr',
                  gap: 12,
                  alignItems: 'start'
                }}>
                  {/* Column 1: Customer & Shipping */}
                  <div style={{
                    background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                    borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 5
                  }}>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                      👤 {d.customer_name}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.78rem' }}>
                      <span
                        onClick={() => copyText(d.phone, 'Phone')}
                        style={{ fontWeight: 700, color: 'var(--brand)', cursor: 'pointer' }}
                      >
                        📞 {d.phone || '—'}
                      </span>
                      {d.phone && (
                        <>
                          <a href={`tel:${d.phone}`} className="btn btn-secondary btn-sm" style={{ padding: '2px 7px', fontSize: '0.68rem', textDecoration: 'none' }}>
                            Call
                          </a>
                          {waUrl && (
                            <a href={waUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" style={{ padding: '2px 7px', fontSize: '0.68rem', textDecoration: 'none', color: '#22c55e' }}>
                              💬 WA
                            </a>
                          )}
                        </>
                      )}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                      📍 {d.city ? <strong>{d.city}</strong> : 'No city'}{d.address ? ` — ${d.address}` : ''}
                    </div>
                    {d.note && (
                      <div style={{
                        fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: 2,
                        background: 'var(--bg-surface)', padding: '5px 8px', borderRadius: 6,
                        border: '1px solid var(--border)', lineHeight: 1.4, wordBreak: 'break-word'
                      }}>
                        🗒️ {d.note}
                      </div>
                    )}
                    {Array.isArray(d.tags) && d.tags.length > 0 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                        {d.tags.map(t => (
                          <span key={t} style={{
                            fontSize: '0.64rem', padding: '1px 6px', borderRadius: 5, fontWeight: 600,
                            background: t.startsWith('Bank:') ? 'rgba(59,130,246,0.16)' : 'var(--bg-surface)',
                            color: t.startsWith('Bank:') ? '#60a5fa' : 'var(--text-muted)',
                            border: '1px solid var(--border)'
                          }}>
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Column 2: Line Items */}
                  <div style={{
                    background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                    borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8
                  }}>
                    <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      📦 Items ({d.items_count})
                    </div>
                    {(d.line_items || []).map(li => (
                      <div key={li.id} style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        {li.image_url ? (
                          <img
                            src={li.image_url}
                            alt=""
                            style={{ width: 38, height: 38, borderRadius: 7, objectFit: 'cover', flexShrink: 0, border: '1px solid var(--border)' }}
                          />
                        ) : (
                          <div style={{
                            width: 38, height: 38, borderRadius: 7, flexShrink: 0,
                            background: 'var(--bg-surface)', border: '1px solid var(--border)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.9rem'
                          }}>
                            📦
                          </div>
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {li.title}
                          </div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            {li.variant_title ? `${li.variant_title} • ` : ''}{li.sku ? `SKU: ${li.sku} • ` : ''}Qty: <strong>{li.quantity}</strong> × {fmtRs(li.unit_price)}
                          </div>
                        </div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)', flexShrink: 0 }}>
                          {fmtRs(li.line_total)}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Column 3: Zero-Math Pricing Box */}
                  <div style={{
                    background: 'var(--bg-elevated)',
                    border: `1px solid ${d.needs_discount_fix ? 'rgba(245,158,11,0.38)' : 'var(--border)'}`,
                    borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      <span>Shopify Full Price:</span>
                      <span style={{ textDecoration: d.suggested_discount > 0 ? 'line-through' : 'none', fontWeight: 600 }}>
                        {fmtRs(d.gross_total)}
                      </span>
                    </div>
                    {d.detected_deal_total ? (
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#10b981' }}>
                        <span>Funnel Deal Total:</span>
                        <strong>{fmtRs(d.detected_deal_total)}</strong>
                      </div>
                    ) : null}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: '#f59e0b', fontWeight: 700 }}>
                      <span>Auto Discount:</span>
                      <span>− {fmtRs(d.suggested_discount)} ({d.suggested_discount_pct}%)</span>
                    </div>
                    <div style={{
                      borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 2,
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                    }}>
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                        {isCompleted ? 'Placed Total:' : 'Final Payable:'}
                      </span>
                      <span style={{ fontSize: '1.05rem', fontWeight: 800, color: '#22c55e' }}>
                        {fmtRs(isCompleted ? d.current_shopify_total : d.suggested_final_total)}
                      </span>
                    </div>
                    {d.last_erp_action?.bank_account && (
                      <div style={{ fontSize: '0.7rem', color: '#60a5fa', fontWeight: 600 }}>
                        🏦 Bank: {d.last_erp_action.bank_account} {d.last_erp_action.tx_ref ? `(${d.last_erp_action.tx_ref})` : ''}
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Footer */}
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  gap: 8, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)'
                }}>
                  {!isCompleted ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: isMobile ? '1 1 100%' : undefined }}>
                      <button
                        className="btn btn-primary btn-sm"
                        style={{
                          minHeight: 38, padding: '0 14px', fontWeight: 700,
                          background: 'linear-gradient(135deg, #16a34a, #15803d)', borderColor: 'transparent',
                          flex: isMobile ? '1 1 auto' : undefined, justifyContent: 'center'
                        }}
                        onClick={() => { setModalInitialMode('paid'); setModalDraft(d) }}
                      >
                        ✅ Mark Paid ({fmtRs(d.suggested_final_total)})
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{
                          minHeight: 38, padding: '0 12px', fontWeight: 700,
                          borderColor: 'rgba(59,130,246,0.4)', color: '#60a5fa',
                          flex: isMobile ? '1 1 auto' : undefined, justifyContent: 'center'
                        }}
                        onClick={() => { setModalInitialMode('cod'); setModalDraft(d) }}
                      >
                        📦 Place COD
                      </button>
                    </div>
                  ) : (
                    <button
                      className="btn btn-secondary btn-sm"
                      style={{ minHeight: 36 }}
                      onClick={() => navigate('/search', { state: { keyword: d.completed_order_name || d.phone, status: 'All Statuses', preset: 'All Time' } })}
                    >
                      🔍 View {d.completed_order_name || 'Order'} in Command Center
                    </button>
                  )}

                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginLeft: isMobile ? 0 : 'auto' }}>
                    {d.invoice_url && !isCompleted && (
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{ minHeight: 34 }}
                        onClick={() => copyText(d.invoice_url, 'Payment Link')}
                      >
                        🔗 Copy Link
                      </button>
                    )}
                    {!isCompleted && (
                      <button
                        className="btn btn-danger btn-sm"
                        style={{ minHeight: 34 }}
                        onClick={() => setDeleteTarget(d)}
                        title="Delete Draft from Shopify"
                      >
                        🗑️
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Complete / Discount Modal */}
      {modalDraft && (
        <CompleteDraftModal
          draft={modalDraft}
          initialMode={modalInitialMode}
          banks={banks}
          isMobile={isMobile}
          token={token}
          activeStoreId={activeStoreId}
          addToast={addToast}
          onClose={() => setModalDraft(null)}
          onCompleted={(result) => {
            setModalDraft(null)
            setLastPlaced(result)
            fetchDrafts()
          }}
          onDiscountSaved={() => {
            setModalDraft(null)
            fetchDrafts()
          }}
        />
      )}

      {/* Delete Confirm Modal */}
      {deleteTarget && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1100,
            background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(6px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16
          }}
          onClick={(e) => { if (e.target === e.currentTarget && !deleting) setDeleteTarget(null) }}
        >
          <div style={{
            background: 'var(--bg-elevated)', border: '1px solid rgba(239,68,68,0.35)',
            borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 400
          }}>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>🗑️ Delete Draft {deleteTarget.name}?</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', lineHeight: 1.5, marginBottom: 18 }}>
              Yeh draft order ({deleteTarget.customer_name} • {fmtRs(deleteTarget.gross_total)}) Shopify se permanently delete ho jayega.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </button>
              <button className="btn btn-danger" style={{ flex: 1, justifyContent: 'center' }} onClick={handleDeleteDraft} disabled={deleting}>
                {deleting ? 'Deleting...' : '🗑️ Delete Draft'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
