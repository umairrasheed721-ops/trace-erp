import React, { useState, useMemo, useEffect } from 'react'
import {
  WEEKDAY_OPTIONS,
  todayPktDate,
  shiftPktDate,
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  wsFetch,
  openWhatsAppDirect,
  buildBalanceTallyText,
  DEFAULT_TALLY_TEMPLATE,
  printHtmlDocument,
  matchesSmartSearch,
  rankPartiesBySearch,
  highlightMatchSegments,
  recordRecentPartyId
} from './wholesaleHelpers'
import {
  savePartyLedgerSnapshot,
  readPartyLedgerSnapshot,
  isNetworkError,
  formatRelativeSyncTime
} from './wholesaleOfflineCache'

function HighlightMatch({ text, query }) {
  if (!query || !query.trim()) return text
  const segs = highlightMatchSegments(text, query)
  return segs.map((s, idx) =>
    s.hit ? (
      <mark key={idx} style={{ background: 'rgba(99, 102, 241, 0.24)', color: 'inherit', borderRadius: 3, padding: '0 1px', fontWeight: 800 }}>
        {s.text}
      </mark>
    ) : (
      <React.Fragment key={idx}>{s.text}</React.Fragment>
    )
  )
}

export function PartyFormModal({ initialParty, defaultType = 'customer', parties = [], token, addToast, onClose, onSaved }) {
  const isEdit = Boolean(initialParty?.id)
  const [form, setForm] = useState(() => ({
    name: initialParty?.name || '',
    phone: initialParty?.phone || '',
    city: initialParty?.city || '',
    party_type: initialParty?.party_type || defaultType,
    // Start EMPTY on create so operator MUST explicitly enter the party's Initial Balance
    opening_balance: isEdit ? (initialParty?.opening_balance ?? '') : (defaultType === 'cash_customer' ? 0 : ''),
    opening_balance_type: isEdit ? (initialParty?.opening_balance_type || 'receivable') : (defaultType === 'cash_customer' ? 'receivable' : ''),
    confirm_zero_balance: (isEdit && Number(initialParty?.opening_balance) === 0) || defaultType === 'cash_customer',
    vasooli_day: initialParty?.vasooli_day || '',
    credit_limit: initialParty?.credit_limit ?? '',
    assigned_manager_name: initialParty?.assigned_manager_name || '',
    assigned_manager_phone: initialParty?.assigned_manager_phone || '',
    secondary_manager_name: initialParty?.secondary_manager_name || '',
    secondary_manager_phone: initialParty?.secondary_manager_phone || '',
    notes: initialParty?.notes || ''
  }))
  const [saving, setSaving] = useState(false)
  const [savedManagers, setSavedManagers] = useState([])
  const [addingNewManagerSlot, setAddingNewManagerSlot] = useState(null) // null | 'primary' | 'secondary'
  const [newManagerName, setNewManagerName] = useState('')
  const [newManagerPhone, setNewManagerPhone] = useState('')
  const [savingManager, setSavingManager] = useState(false)

  useEffect(() => {
    let active = true
    if (!token) return () => { active = false }
    wsFetch('/managers', { token })
      .then((res) => {
        if (active && Array.isArray(res?.data)) setSavedManagers(res.data)
      })
      .catch(() => {})
    return () => { active = false }
  }, [token])

  // Merge saved roster + managers already assigned on loaded parties + current party value
  const managerOptions = useMemo(() => {
    const map = new Map()
    const upsert = (nameRaw, phoneRaw) => {
      const n = String(nameRaw || '').trim()
      if (!n) return
      const p = String(phoneRaw || '').trim()
      const k = n.toLowerCase()
      if (!map.has(k)) map.set(k, { name: n, phone: p })
      else if (!map.get(k).phone && p) map.get(k).phone = p
    }
    for (const m of savedManagers) upsert(m.name, m.phone)
    for (const p of (parties || [])) {
      upsert(p.assigned_manager_name, p.assigned_manager_phone)
      upsert(p.secondary_manager_name, p.secondary_manager_phone)
    }
    upsert(form.assigned_manager_name, form.assigned_manager_phone)
    upsert(form.secondary_manager_name, form.secondary_manager_phone)
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [savedManagers, parties, form.assigned_manager_name, form.assigned_manager_phone, form.secondary_manager_name, form.secondary_manager_phone])

  const handleSaveNewManager = async () => {
    const n = newManagerName.trim()
    const ph = newManagerPhone.trim()
    if (!n) return addToast('Manager ka naam likhein', 'error')
    setSavingManager(true)
    try {
      const res = await wsFetch('/managers', {
        method: 'POST',
        token,
        body: { name: n, phone: ph }
      })
      if (Array.isArray(res?.data)) setSavedManagers(res.data)
      if (addingNewManagerSlot === 'secondary') {
        setForm((prev) => ({ ...prev, secondary_manager_name: n, secondary_manager_phone: ph }))
      } else {
        setForm((prev) => ({ ...prev, assigned_manager_name: n, assigned_manager_phone: ph }))
      }
      setAddingNewManagerSlot(null)
      setNewManagerName('')
      setNewManagerPhone('')
      addToast(`✅ Manager "${n}" list mein save & select ho gaya!`, 'success')
    } catch (err) {
      addToast(err.message || 'Manager save fail', 'error')
    } finally {
      setSavingManager(false)
    }
  }

  const isCashCustomer = form.party_type === 'cash_customer'
  const rawBalStr = String(form.opening_balance ?? '').trim()
  const parsedBal = isCashCustomer ? 0 : (rawBalStr === '' ? NaN : Number(rawBalStr))
  const isZeroBal = !Number.isNaN(parsedBal) && parsedBal === 0

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) return addToast('Party name zaroori hai', 'error')
    if (!isCashCustomer) {
      if (rawBalStr === '' || Number.isNaN(parsedBal) || parsedBal < 0) {
        return addToast('Credit Party ka Initial Balance (Purana Khata Rs) likhna zaroori hai', 'error')
      }
      if (parsedBal > 0 && !['receivable', 'payable'].includes(form.opening_balance_type)) {
        return addToast('Initial Balance ke sath "Lene Hain" ya "Dene Hain" select karna zaroori hai', 'error')
      }
      if (parsedBal === 0 && !form.confirm_zero_balance) {
        return addToast('Agar purana khata Rs. 0 hai to Naya Khata confirmation tick karein', 'error')
      }
    }

    setSaving(true)
    try {
      const resolvedType = isCashCustomer
        ? 'receivable'
        : (['receivable', 'payable'].includes(form.opening_balance_type)
            ? form.opening_balance_type
            : (form.party_type === 'vendor' ? 'payable' : 'receivable'))
      const finalMgrName = addingNewManagerSlot === 'primary' && newManagerName.trim()
        ? newManagerName.trim()
        : String(form.assigned_manager_name || '').trim()
      const finalMgrPhone = addingNewManagerSlot === 'primary' && newManagerName.trim()
        ? (newManagerPhone.trim() || String(form.assigned_manager_phone || '').trim())
        : String(form.assigned_manager_phone || '').trim()
      let finalSecName = addingNewManagerSlot === 'secondary' && newManagerName.trim()
        ? newManagerName.trim()
        : String(form.secondary_manager_name || '').trim()
      let finalSecPhone = addingNewManagerSlot === 'secondary' && newManagerName.trim()
        ? (newManagerPhone.trim() || String(form.secondary_manager_phone || '').trim())
        : String(form.secondary_manager_phone || '').trim()
      if (finalSecName && finalMgrName && finalSecName.toLowerCase() === finalMgrName.toLowerCase()) {
        finalSecName = ''
        finalSecPhone = ''
      }
      const res = await wsFetch(isEdit ? `/parties/${initialParty.id}` : '/parties', {
        method: isEdit ? 'PUT' : 'POST',
        token,
        body: {
          ...form,
          assigned_manager_name: finalMgrName,
          assigned_manager_phone: finalMgrPhone,
          secondary_manager_name: finalSecName,
          secondary_manager_phone: finalSecPhone,
          opening_balance: isCashCustomer ? 0 : parsedBal,
          opening_balance_type: resolvedType,
          confirm_zero_balance: isCashCustomer ? true : Boolean(form.confirm_zero_balance)
        }
      })
      addToast(
        isEdit
          ? '✅ Party update ho gayi'
          : isCashCustomer
            ? '✅ Naya Cash Customer profile ban gaya!'
            : '✅ Nayi Credit Party Initial Balance ke sath add ho gayi',
        'success'
      )
      onSaved(res.data)
      onClose()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10060, background: 'rgba(0,0,0,0.74)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 20, width: '100%', maxWidth: 480, maxHeight: '92dvh', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{isEdit ? `✏️ Edit Party — ${initialParty.name}` : '➕ Add Wholesale Party (Khata)'}</h3>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="form-label">Party / Shop Name *</label>
            <input
              className="form-input"
              placeholder="e.g. Ali Cloth House"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              autoFocus
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="form-label">Party Type *</label>
              <select
                className="form-select"
                value={form.party_type}
                onChange={(e) => setForm({ ...form, party_type: e.target.value })}
              >
                <option value="customer">📗 Credit Customer (Khata)</option>
                <option value="cash_customer">💵 Cash Customer (Worth Tracking)</option>
                <option value="vendor">📕 Vendor / Supplier</option>
                <option value="both">🔄 Both (Customer + Vendor)</option>
              </select>
            </div>
            <div>
              <label className="form-label">City</label>
              <input
                className="form-input"
                placeholder="e.g. Faisalabad"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="form-label">WhatsApp / Phone Number</label>
              <input
                className="form-input"
                placeholder="e.g. 03001234567"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
            <div>
              <label className="form-label">Weekly Vasooli Day</label>
              <select
                className="form-select"
                value={form.vasooli_day}
                onChange={(e) => setForm({ ...form, vasooli_day: e.target.value })}
              >
                {WEEKDAY_OPTIONS.map((w) => (
                  <option key={w.value} value={w.value}>{w.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="form-label">Credit Limit Alert (Optional Rs)</label>
            <input
              type="number"
              min="0"
              step="any"
              className="form-input"
              placeholder="e.g. 500000 (0 = No Limit)"
              value={form.credit_limit}
              onChange={(e) => setForm({ ...form, credit_limit: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="form-label">Primary Manager (Optional)</label>
              <select
                className="form-select"
                value={
                  addingNewManagerSlot === 'primary'
                    ? '__add_new__'
                    : (managerOptions.find((m) => m.name.toLowerCase() === String(form.assigned_manager_name || '').trim().toLowerCase())?.name || '')
                }
                onChange={(e) => {
                  const val = e.target.value
                  if (val === '__add_new__') {
                    setAddingNewManagerSlot('primary')
                    setNewManagerName('')
                    setNewManagerPhone('')
                    return
                  }
                  if (addingNewManagerSlot === 'primary') setAddingNewManagerSlot(null)
                  if (!val) {
                    setForm({ ...form, assigned_manager_name: '', assigned_manager_phone: '' })
                    return
                  }
                  const matched = managerOptions.find((m) => m.name.toLowerCase() === val.toLowerCase())
                  const nextName = matched?.name || val
                  const clearDupSec = String(form.secondary_manager_name || '').trim().toLowerCase() === nextName.toLowerCase()
                  setForm({
                    ...form,
                    assigned_manager_name: nextName,
                    assigned_manager_phone: matched?.phone || '',
                    ...(clearDupSec ? { secondary_manager_name: '', secondary_manager_phone: '' } : {})
                  })
                }}
              >
                <option value="">— No Manager (Unassigned) —</option>
                {managerOptions.map((m) => (
                  <option key={m.name.toLowerCase()} value={m.name}>
                    👤 {m.name}{m.phone ? ` (${m.phone})` : ''}
                  </option>
                ))}
                <option value="__add_new__">➕ Add New Manager...</option>
              </select>
            </div>
            <div>
              <label className="form-label">Primary Manager WhatsApp #</label>
              <input
                className="form-input"
                placeholder="e.g. 03001234567"
                value={addingNewManagerSlot === 'primary' ? newManagerPhone : form.assigned_manager_phone}
                onChange={(e) => {
                  if (addingNewManagerSlot === 'primary') setNewManagerPhone(e.target.value)
                  else setForm({ ...form, assigned_manager_phone: e.target.value })
                }}
              />
            </div>
          </div>

          {/* 2nd / Support Manager (Dual-Manager Load Sharing & Gradual Handover) */}
          <div
            style={{
              background: 'rgba(14, 165, 233, 0.06)',
              border: '1px solid rgba(14, 165, 233, 0.25)',
              borderRadius: 'var(--radius-sm)',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.73rem', fontWeight: 800, color: '#0284c7' }}>
                🤝 2nd / Support Manager (Load Share — Optional)
              </span>
              {form.secondary_manager_name && (
                <button
                  type="button"
                  onClick={() => {
                    const nextPrimary = form.secondary_manager_name
                    const nextPhone = form.secondary_manager_phone
                    setForm((prev) => ({
                      ...prev,
                      assigned_manager_name: nextPrimary,
                      assigned_manager_phone: nextPhone,
                      secondary_manager_name: '',
                      secondary_manager_phone: ''
                    }))
                    addToast(`🔄 "${nextPrimary}" Primary ban gaya — Update Party click kar ke save karein!`, 'info')
                  }}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 7,
                    border: '1px solid rgba(14,165,233,0.45)',
                    background: 'rgba(14,165,233,0.14)',
                    color: '#0284c7',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  🔄 Shift to 2nd Manager
                </button>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <select
                  className="form-select"
                  value={
                    addingNewManagerSlot === 'secondary'
                      ? '__add_new__'
                      : (managerOptions.find((m) => m.name.toLowerCase() === String(form.secondary_manager_name || '').trim().toLowerCase())?.name || '')
                  }
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === '__add_new__') {
                      setAddingNewManagerSlot('secondary')
                      setNewManagerName('')
                      setNewManagerPhone('')
                      return
                    }
                    if (addingNewManagerSlot === 'secondary') setAddingNewManagerSlot(null)
                    if (!val) {
                      setForm({ ...form, secondary_manager_name: '', secondary_manager_phone: '' })
                      return
                    }
                    const matched = managerOptions.find((m) => m.name.toLowerCase() === val.toLowerCase())
                    setForm({
                      ...form,
                      secondary_manager_name: matched?.name || val,
                      secondary_manager_phone: matched?.phone || ''
                    })
                  }}
                >
                  <option value="">— No Support Manager —</option>
                  {managerOptions
                    .filter((m) => m.name.toLowerCase() !== String(form.assigned_manager_name || '').trim().toLowerCase())
                    .map((m) => (
                      <option key={`sec_${m.name.toLowerCase()}`} value={m.name}>
                        🤝 {m.name}{m.phone ? ` (${m.phone})` : ''}
                      </option>
                    ))}
                  <option value="__add_new__">➕ Add New Manager...</option>
                </select>
              </div>
              <div>
                <input
                  className="form-input"
                  placeholder="2nd Mgr WhatsApp #"
                  value={addingNewManagerSlot === 'secondary' ? newManagerPhone : form.secondary_manager_phone}
                  onChange={(e) => {
                    if (addingNewManagerSlot === 'secondary') setNewManagerPhone(e.target.value)
                    else setForm({ ...form, secondary_manager_phone: e.target.value })
                  }}
                />
              </div>
            </div>
            <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
              Payment aane par Primary aur 2nd dono managers ka weekly recovery automatically OK mark hoga (Shop total 1 baar hi count hoga).
            </div>
          </div>

          {addingNewManagerSlot && (
            <div
              style={{
                background: 'rgba(168, 85, 247, 0.08)',
                border: '1px solid rgba(168, 85, 247, 0.35)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ fontSize: '0.73rem', fontWeight: 800, color: '#a855f7' }}>
                ➕ Add New {addingNewManagerSlot === 'secondary' ? '2nd / Support ' : ''}Manager (Hamesha Dropdown Mein Save Ho Jaye Ga)
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="form-input"
                  placeholder="Manager Name (e.g. Bilal)"
                  value={newManagerName}
                  onChange={(e) => setNewManagerName(e.target.value)}
                  style={{ flex: 1 }}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingManager}
                  onClick={handleSaveNewManager}
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {savingManager ? '...' : '✅ Save'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setAddingNewManagerSlot(null)
                    setNewManagerName('')
                    setNewManagerPhone('')
                  }}
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {/* Mandatory Initial Balance Box (Skipped for Cash Customer) */}
          {!isCashCustomer ? (
            <div
              style={{
                background: 'rgba(245, 158, 11, 0.07)',
                border: '1px solid rgba(245, 158, 11, 0.32)',
                borderRadius: 'var(--radius-sm)',
                padding: 12
              }}
            >
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#f59e0b', marginBottom: 8 }}>
                ⚠️ Initial Balance / Purana Khata (Mandatory *)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Initial Balance (Rs) *</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="form-input"
                    placeholder="e.g. 145000 (ya 0)"
                    value={form.opening_balance}
                    onChange={(e) => setForm({ ...form, opening_balance: e.target.value, confirm_zero_balance: false })}
                    required
                  />
                </div>
                <div>
                  <label className="form-label">Balance Type {parsedBal > 0 ? '*' : ''}</label>
                  <select
                    className="form-select"
                    value={form.opening_balance_type}
                    onChange={(e) => setForm({ ...form, opening_balance_type: e.target.value })}
                    required={parsedBal > 0}
                  >
                    <option value="">— Select Lene / Dene —</option>
                    <option value="receivable">📗 Lene Hain (Receivable / Dr)</option>
                    <option value="payable">📕 Dene Hain (Payable / Cr)</option>
                  </select>
                </div>
              </div>

              {isZeroBal && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: '0.78rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={form.confirm_zero_balance}
                    onChange={(e) => setForm({ ...form, confirm_zero_balance: e.target.checked })}
                    required
                  />
                  <span>Confirm: Is credit party ka koi purana balance nahi hai (Naya Khata Rs. 0)</span>
                </label>
              )}
            </div>
          ) : (
            <div style={{ background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.28)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', fontSize: '0.77rem', color: 'var(--green)' }}>
              💵 <strong>Cash Customer Profile:</strong> Har cash bill is customer ki <strong>Worth</strong> mein track hoga (Initial Balance Rs. 0). Jab chahein Edit se Credit par upgrade kar sakte hain.
            </div>
          )}

          <div>
            <label className="form-label">Notes</label>
            <input
              className="form-input"
              placeholder="Optional shop address / detail"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
            <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={saving}>
              {saving ? 'Saving...' : isEdit ? '💾 Update Party' : '✅ Create Party'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function PartyLedgerModal({ partyId, token, addToast, onClose, onPreviewPhoto, isSuperAdmin = false, onChanged = null }) {
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const initialLedgerSnap = readPartyLedgerSnapshot(partyId)
  const [ledger, setLedger] = useState(() => initialLedgerSnap?.data || null)
  const [loading, setLoading] = useState(() => !initialLedgerSnap?.data)
  const [offlineLedgerMeta, setOfflineLedgerMeta] = useState(null) // { savedAt } | { uncached: true } | null
  const [deletingUid, setDeletingUid] = useState('')
  const [isMobile, setIsMobile] = useState(() => {
    try {
      return window.innerWidth <= 768 || document.body.classList.contains('ws-mobile-pwa-active')
    } catch (_) {
      return false
    }
  })
  const [showDateFilter, setShowDateFilter] = useState(false)
  const [mobileViewMode, setMobileViewMode] = useState('cards') // 'cards' | 'table'
  const [newestFirst, setNewestFirst] = useState(true)

  useEffect(() => {
    const syncMobile = () => {
      try {
        setIsMobile(window.innerWidth <= 768 || document.body.classList.contains('ws-mobile-pwa-active'))
      } catch (_) {}
    }
    syncMobile()
    window.addEventListener('resize', syncMobile)
    return () => window.removeEventListener('resize', syncMobile)
  }, [])

  const handleDeleteLedgerEntry = async (r) => {
    if (!r?.id || !isSuperAdmin) return
    const isBill = r.source === 'bill'
    const label = `${r.type_label}${r.ref_no ? ` #${r.ref_no}` : ''}`
    if (!window.confirm(`Kya aap "${label}" (${fmtDate(r.tx_date)}) ko permanently delete karna chahte hain?`)) return
    setDeletingUid(r.uid)
    try {
      await wsFetch(isBill ? `/bills/${r.id}` : `/daybook/${r.id}`, { method: 'DELETE', token })
      addToast(`🗑️ ${label} delete ho gaya!`, 'success')
      await loadLedger()
      if (onChanged) await onChanged()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setDeletingUid('')
    }
  }

  const loadLedger = async () => {
    const isUnfiltered = !fromDate && !toDate
    const cachedSnap = isUnfiltered ? readPartyLedgerSnapshot(partyId) : null
    if (cachedSnap?.data) {
      setLedger(cachedSnap.data)
      setLoading(false)
    } else {
      setLoading(true)
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (cachedSnap?.data) {
        setOfflineLedgerMeta({ savedAt: cachedSnap.savedAt })
      } else {
        setLedger(null)
        setOfflineLedgerMeta({ uncached: true })
      }
      setLoading(false)
      return
    }

    try {
      const qs = new URLSearchParams()
      if (fromDate) qs.set('from', fromDate)
      if (toDate) qs.set('to', toDate)
      const res = await wsFetch(`/parties/${partyId}/ledger?${qs.toString()}`, {
        token,
        timeoutMs: cachedSnap?.data ? 8000 : 14000
      })
      setLedger(res.data)
      setOfflineLedgerMeta(null)
      if (isUnfiltered && res.data) {
        savePartyLedgerSnapshot(partyId, res.data)
      }
    } catch (err) {
      if (isNetworkError(err)) {
        if (cachedSnap?.data) {
          setOfflineLedgerMeta({ savedAt: cachedSnap.savedAt })
        } else {
          setLedger(null)
          setOfflineLedgerMeta({ uncached: true })
        }
      } else {
        addToast(err.message, 'error')
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (partyId) loadLedger()
  }, [partyId, fromDate, toDate])

  const buildWhatsappStatementText = () => {
    if (!ledger) return ''
    const p = ledger.party
    const badge = formatBalanceBadge(ledger.closing_balance)
    const recent = ledger.entries.slice(-15)
    const lines = [
      `📒 *KHATA STATEMENT — ${p.name}${p.city ? ` (${p.city})` : ''}*`,
      `Current Balance: *${badge.text}*`,
      `━━━━━━━━━━━━━━━━━━━━`,
      ...recent.map((r) => {
        const amtStr = r.debit > 0 && r.credit === 0
          ? `+${fmtRs(r.debit)} Dr`
          : r.credit > 0 && r.debit === 0
          ? `-${fmtRs(r.credit)} Cr`
          : `${fmtRs(r.debit)} Cash`
        return `• ${fmtDate(r.tx_date)} | ${r.type_label}${r.ref_no ? ` #${r.ref_no}` : ''}: ${amtStr} → Bal: ${formatBalanceBadge(r.running_balance).text}`
      })
    ]
    return lines.join('\n')
  }

  const copyPartyWhatsappStatement = () => {
    const text = buildWhatsappStatementText()
    if (!text) return
    navigator.clipboard.writeText(text)
    addToast('📋 Party Khata statement WhatsApp ke liye copy ho gayi!', 'success')
  }

  const sendPartyWhatsappDirect = () => {
    if (!ledger) return
    const text = buildWhatsappStatementText()
    openWhatsAppDirect(ledger.party.phone, text, addToast)
  }

  const handlePrintPdf = () => {
    if (!ledger) return
    const p = ledger.party
    const closingBadge = formatBalanceBadge(ledger.closing_balance)
    const bfBadge = formatBalanceBadge(ledger.brought_forward)

    const rowsHtml = ledger.entries.map((r) => `
      <tr>
        <td>${fmtDate(r.tx_date)}</td>
        <td>${r.type_label}</td>
        <td>${r.ref_no ? `#${r.ref_no}` : '—'}</td>
        <td>${(r.description || '—').replace(/</g, '&lt;')}</td>
        <td class="right dr">${r.debit > 0 ? fmtRs(r.debit) : '—'}</td>
        <td class="right cr">${r.credit > 0 ? fmtRs(r.credit) : '—'}</td>
        <td class="right"><strong>${formatBalanceBadge(r.running_balance).text}</strong></td>
      </tr>
    `).join('')

    const bodyHtml = `
      <div class="header">
        <div>
          <div class="brand">🏪 TRACE WHOLESALE — KHATA STATEMENT</div>
          <div class="sub">Party: <strong>${p.name}</strong> ${p.city ? `(${p.city})` : ''} ${p.phone ? `• 📞 ${p.phone}` : ''}</div>
          <div class="sub">Period: ${fromDate || 'Start'} to ${toDate || 'Today'}</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:11px; color:#6b7280;">CURRENT CLOSING BALANCE</div>
          <div style="font-size:18px; font-weight:800; color:${ledger.closing_balance > 0 ? '#15803d' : ledger.closing_balance < 0 ? '#b91c1c' : '#374151'};">
            ${closingBadge.text}
          </div>
        </div>
      </div>

      <div class="cards">
        <div class="card"><div class="card-label">Opening / Brought Fwd</div><div class="card-val">${bfBadge.text}</div></div>
        <div class="card"><div class="card-label">Period Debit (+Lene)</div><div class="card-val dr">${fmtRs(ledger.period_debit)}</div></div>
        <div class="card"><div class="card-label">Period Credit (-Jama)</div><div class="card-val cr">${fmtRs(ledger.period_credit)}</div></div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Date</th><th>Transaction</th><th>Bill / Ref #</th><th>Note</th>
            <th class="right">Debit (+Lene)</th><th class="right">Credit (-Jama)</th><th class="right">Running Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr style="background:#f9fafb; font-weight:700;">
            <td>${fromDate || 'Opening'}</td>
            <td colspan="5">Opening / Brought Forward Balance</td>
            <td class="right">${bfBadge.text}</td>
          </tr>
          ${rowsHtml}
        </tbody>
      </table>

      <div class="footer">
        <span>Generated by TRACE WHOLESALE ERP</span>
        <span>Printed: ${new Date().toLocaleString()}</span>
      </div>
    `
    printHtmlDocument(`Khata Statement — ${p.name}`, bodyHtml)
  }

  const applyMobilePreset = (preset) => {
    const today = todayPktDate()
    if (preset === 'all') {
      setFromDate('')
      setToDate('')
    } else if (preset === '7d') {
      setFromDate(shiftPktDate(today, -6))
      setToDate(today)
    } else if (preset === '30d') {
      setFromDate(shiftPktDate(today, -29))
      setToDate(today)
    } else if (preset === 'month') {
      setFromDate(`${today.slice(0, 7)}-01`)
      setToDate(today)
    }
  }

  if (isMobile) {
    const closingBadge = ledger ? formatBalanceBadge(ledger.closing_balance) : null
    const openingBadge = ledger ? formatBalanceBadge(ledger.brought_forward) : null
    const rawEntries = ledger?.entries || []
    const displayEntries = newestFirst ? [...rawEntries].reverse() : rawEntries
    const cleanTel = String(ledger?.party?.phone || '').replace(/[^\d+]/g, '')
    const hasDateFilter = Boolean(fromDate || toDate)

    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          width: '100vw',
          height: '100dvh',
          zIndex: 1120,
          background: 'var(--bg-base)',
          color: 'var(--text-primary)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Sticky Mobile Native Header */}
        <div
          style={{
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            paddingTop: 'max(12px, env(safe-area-inset-top))',
            paddingLeft: 12,
            paddingRight: 12,
            paddingBottom: 11,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flexShrink: 0,
            boxShadow: '0 4px 16px rgba(0,0,0,0.22)'
          }}
        >
          {/* Row 1: Back + Party Name + Call + Close */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              aria-label="Back"
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                fontSize: '1.05rem',
                fontWeight: 900,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              ←
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 900,
                  fontSize: '1.02rem',
                  color: 'var(--text-primary)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
              >
                📒 {ledger?.party?.name || 'Loading Ledger...'}
              </div>
              {ledger?.party && (
                <div
                  style={{
                    fontSize: '0.72rem',
                    color: 'var(--text-muted)',
                    marginTop: 1,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {String(ledger.party.party_type || '').replace(/_/g, ' ').toUpperCase()}
                  {ledger.party.city ? ` · ${ledger.party.city}` : ''}
                  {ledger.party.phone ? ` · ${ledger.party.phone}` : ''}
                </div>
              )}
            </div>
            {cleanTel && (
              <a
                href={`tel:${cleanTel}`}
                title="Call Party"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  border: '1px solid rgba(59,130,246,0.4)',
                  background: 'rgba(59,130,246,0.14)',
                  color: '#60a5fa',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textDecoration: 'none',
                  fontSize: '0.95rem',
                  flexShrink: 0
                }}
              >
                📞
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                fontSize: '0.95rem',
                fontWeight: 800,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              ✕
            </button>
          </div>

          {/* Row 2: Hero Closing Balance + Period Totals */}
          {ledger && closingBadge && (
            <div
              style={{
                background: 'var(--bg-elevated)',
                border: `1px solid ${closingBadge.border}`,
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
                  CLOSING BALANCE
                </div>
                <div
                  className="tabular-nums"
                  style={{
                    fontSize: '1.22rem',
                    fontWeight: 900,
                    color: closingBadge.color,
                    marginTop: 2,
                    lineHeight: 1.15
                  }}
                >
                  {closingBadge.text}
                </div>
              </div>
              <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0 }}>
                <div className="tabular-nums" style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--green)' }}>
                  Dr (+): {fmtRs(ledger.period_debit)}
                </div>
                <div className="tabular-nums" style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--red)' }}>
                  Cr (-): {fmtRs(ledger.period_credit)}
                </div>
                <div className="tabular-nums" style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                  Opn: {openingBadge?.text}
                </div>
              </div>
            </div>
          )}

          {/* Row 3: Compact 1-Row Action Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 0.9fr 0.9fr auto', gap: 6 }}>
            <button
              type="button"
              onClick={sendPartyWhatsappDirect}
              disabled={loading || !ledger}
              style={{
                height: 38,
                borderRadius: 10,
                border: 'none',
                background: '#16a34a',
                color: '#fff',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                opacity: loading || !ledger ? 0.55 : 1
              }}
            >
              📲 WhatsApp
            </button>
            <button
              type="button"
              onClick={copyPartyWhatsappStatement}
              disabled={loading || !ledger}
              style={{
                height: 38,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                fontWeight: 800,
                fontSize: '0.76rem',
                cursor: 'pointer',
                opacity: loading || !ledger ? 0.55 : 1
              }}
            >
              📋 Copy
            </button>
            <button
              type="button"
              onClick={handlePrintPdf}
              disabled={loading || !ledger}
              style={{
                height: 38,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                fontWeight: 800,
                fontSize: '0.76rem',
                cursor: 'pointer',
                opacity: loading || !ledger ? 0.55 : 1
              }}
            >
              🖨️ PDF
            </button>
            <button
              type="button"
              onClick={() => setShowDateFilter((v) => !v)}
              title="Date Range Filter"
              style={{
                height: 38,
                padding: '0 11px',
                borderRadius: 10,
                border: `1px solid ${showDateFilter || hasDateFilter ? 'var(--brand)' : 'var(--border)'}`,
                background: showDateFilter || hasDateFilter ? 'rgba(99,102,241,0.18)' : 'var(--bg-elevated)',
                color: showDateFilter || hasDateFilter ? '#818cf8' : 'var(--text-primary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              📅{hasDateFilter ? ' •' : ''}
            </button>
          </div>

          {/* Collapsible Mobile Date Range Drawer */}
          {(showDateFilter || hasDateFilter) && (
            <div
              style={{
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border)',
                borderRadius: 11,
                padding: 9,
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
                {[
                  { id: 'all', label: 'All Time' },
                  { id: '7d', label: '7 Days' },
                  { id: '30d', label: '30 Days' },
                  { id: 'month', label: 'This Month' }
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyMobilePreset(p.id)}
                    style={{
                      flexShrink: 0,
                      padding: '4px 10px',
                      borderRadius: 99,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontWeight: 700, marginBottom: 3 }}>From</div>
                  <input
                    type="date"
                    className="form-input"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    style={{ width: '100%', padding: '6px 7px', fontSize: '0.78rem' }}
                  />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontWeight: 700, marginBottom: 3 }}>To</div>
                  <input
                    type="date"
                    className="form-input"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    style={{ width: '100%', padding: '6px 7px', fontSize: '0.78rem' }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Scrollable Passbook Statement */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            padding: '10px 12px max(26px, env(safe-area-inset-bottom)) 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 9
          }}
        >
          {/* Sub-bar: Count + Sort + View Toggle */}
          {!loading && ledger && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-muted)' }}>
                {rawEntries.length} {rawEntries.length === 1 ? 'Entry' : 'Entries'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setNewestFirst((v) => !v)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 99,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {newestFirst ? '↓ Latest First' : '↑ Oldest First'}
                </button>
                <button
                  type="button"
                  onClick={() => setMobileViewMode((v) => (v === 'cards' ? 'table' : 'cards'))}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 99,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {mobileViewMode === 'cards' ? '📊 Table' : '📱 Cards'}
                </button>
              </div>
            </div>
          )}

          {offlineLedgerMeta && !offlineLedgerMeta.uncached && (
            <div style={{ padding: '7px 10px', borderRadius: 9, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', color: '#d97706', fontSize: '0.74rem', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>📡 Offline Snapshot ({formatRelativeSyncTime(offlineLedgerMeta.savedAt)}) — Read-Only</span>
              <button type="button" className="btn btn-secondary btn-sm" style={{ padding: '2px 8px', fontSize: '0.7rem' }} onClick={loadLedger}>🔄</button>
            </div>
          )}

          {loading ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
              Loading Khata Statement...
            </div>
          ) : !ledger ? (
            <div style={{ padding: '36px 18px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem', background: 'var(--bg-surface)', borderRadius: 12, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '1.8rem', marginBottom: 8 }}>📡</div>
              <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 6 }}>
                Offline — Full Statement Cached Nahi Hai
              </div>
              <div>
                Is party ka net balance Parties list mein mojood hai. Full transaction statement dekhne ke liye internet aane par Retry dabayein (ek baar khulne ke baad phone mein cache ho jayega).
              </div>
              <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 14 }} onClick={loadLedger}>
                🔄 Retry
              </button>
            </div>
          ) : mobileViewMode === 'table' ? (
            <div style={{ overflowX: 'auto', background: 'var(--bg-surface)', borderRadius: 12, border: '1px solid var(--border)' }}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse' }}>
                <thead style={{ background: 'var(--bg-elevated)' }}>
                  <tr style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '8px 10px' }}>Date</th>
                    <th style={{ padding: '8px 10px' }}>Transaction</th>
                    <th style={{ padding: '8px 10px' }}>Ref #</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Dr (+)</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Cr (-)</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ background: 'rgba(168,85,247,0.08)', fontSize: '0.75rem', fontWeight: 700 }}>
                    <td style={{ padding: '8px 10px' }}>{fromDate || 'Opening'}</td>
                    <td colSpan={4} style={{ padding: '8px 10px' }}>Opening / Brought Forward</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', color: openingBadge?.color }}>{openingBadge?.text}</td>
                  </tr>
                  {displayEntries.map((r) => {
                    const rb = formatBalanceBadge(r.running_balance)
                    return (
                      <tr key={r.uid} style={{ borderTop: '1px solid var(--border)', fontSize: '0.76rem' }}>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{fmtDate(r.tx_date)}</td>
                        <td style={{ padding: '8px 10px', fontWeight: 700 }}>{r.type_label}</td>
                        <td style={{ padding: '8px 10px' }}>{r.ref_no ? `#${r.ref_no}` : '—'}</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--green)', fontWeight: 700 }}>
                          {r.debit > 0 ? fmtRs(r.debit) : '—'}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--red)', fontWeight: 700 }}>
                          {r.credit > 0 ? fmtRs(r.credit) : '—'}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: rb.color }}>{rb.text}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              {/* Opening Balance Strip at top if Oldest First */}
              {!newestFirst && openingBadge && (
                <div
                  style={{
                    background: 'rgba(139,92,246,0.12)',
                    border: '1px solid rgba(139,92,246,0.3)',
                    borderRadius: 12,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      🏁 Opening / Brought Forward
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 1 }}>
                      {fromDate ? fmtDate(fromDate) : 'Initial Balance'}
                    </div>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: '0.92rem', fontWeight: 900, color: openingBadge.color }}>
                    {openingBadge.text}
                  </div>
                </div>
              )}

              {displayEntries.length === 0 ? (
                <div
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 14,
                    padding: '32px 16px',
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    fontSize: '0.86rem'
                  }}
                >
                  Is period mein koi bill ya payment record nahi hai.
                </div>
              ) : (
                displayEntries.map((r) => {
                  const rb = formatBalanceBadge(r.running_balance)
                  const isBoth = r.debit > 0 && r.credit > 0
                  const isDebitOnly = r.debit > 0 && r.credit === 0
                  const accentColor = isBoth ? '#6366f1' : isDebitOnly ? '#22c55e' : '#ef4444'
                  const canDeleteNonDaybook =
                    isSuperAdmin &&
                    (r.source === 'bill' ||
                      (r.source === 'daybook' && (/^Bill #/i.test(String(r.ref_no || '')) || /^Bill #\S+\s+—/i.test(String(r.description || '')))))

                  return (
                    <div
                      key={r.uid}
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border)',
                        borderLeft: `4px solid ${accentColor}`,
                        borderRadius: 13,
                        padding: '11px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7
                      }}
                    >
                      {/* Top Row: Transaction + Amount */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--text-primary)', lineHeight: 1.25 }}>
                            {r.type_label}
                          </div>
                          {r.cross_pair_id && r.cross_counterpart_name && (
                            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#6366f1', marginTop: 2 }}>
                              {r.credit > 0 ? `→ Direct to Vendor: ${r.cross_counterpart_name}` : `← Direct from Customer: ${r.cross_counterpart_name}`}
                            </div>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                            <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                              📅 {fmtDate(r.tx_date)}
                            </span>
                            {r.ref_no && (
                              <span
                                style={{
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  padding: '1px 7px',
                                  borderRadius: 6,
                                  background: 'var(--bg-elevated)',
                                  border: '1px solid var(--border)',
                                  color: 'var(--text-secondary)',
                                  fontFamily: 'monospace'
                                }}
                              >
                                #{r.ref_no}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Bold Amount Block */}
                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                          {isBoth ? (
                            <>
                              <div className="tabular-nums" style={{ fontSize: '0.88rem', fontWeight: 900, color: 'var(--green)' }}>
                                +{fmtRs(r.debit)} <span style={{ fontSize: '0.64rem' }}>Dr</span>
                              </div>
                              <div className="tabular-nums" style={{ fontSize: '0.84rem', fontWeight: 800, color: 'var(--red)', marginTop: 1 }}>
                                -{fmtRs(r.credit)} <span style={{ fontSize: '0.64rem' }}>Cr</span>
                              </div>
                            </>
                          ) : isDebitOnly ? (
                            <>
                              <div className="tabular-nums" style={{ fontSize: '1.06rem', fontWeight: 900, color: 'var(--green)' }}>
                                +{fmtRs(r.debit)}
                              </div>
                              <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--green)', opacity: 0.85 }}>
                                DEBIT (+Lene)
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="tabular-nums" style={{ fontSize: '1.06rem', fontWeight: 900, color: 'var(--red)' }}>
                                -{fmtRs(r.credit)}
                              </div>
                              <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--red)', opacity: 0.85 }}>
                                CREDIT (-Jama)
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Optional Note */}
                      {r.description && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                          {r.description}
                        </div>
                      )}

                      {/* Bottom Row: Running Balance + Photo / Delete Actions */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          paddingTop: 7,
                          borderTop: '1px solid var(--border)',
                          flexWrap: 'wrap'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {(() => {
                            const rowPhotos = Array.isArray(r.all_photos) && r.all_photos.length > 0
                              ? r.all_photos
                              : (r.photo_url ? [r.photo_url] : [])
                            if (rowPhotos.length === 0) return null
                            return (
                              <button
                                type="button"
                                onClick={() =>
                                  onPreviewPhoto(
                                    rowPhotos[0],
                                    `${r.type_label} ${r.ref_no ? `#${r.ref_no}` : ''}`,
                                    rowPhotos,
                                    r.source === 'bill' && r.id
                                      ? { bill: { id: r.id, bill_number: r.ref_no, bill_date: r.tx_date }, onUpdated: loadLedger }
                                      : null
                                  )
                                }
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: 8,
                                  border: '1px solid var(--border)',
                                  background: 'var(--bg-elevated)',
                                  color: 'var(--text-primary)',
                                  fontSize: '0.73rem',
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                🖼️ {rowPhotos.length > 1 ? `View Slips (${rowPhotos.length})` : 'View Slip'}
                              </button>
                            )
                          })()}
                          {canDeleteNonDaybook && !offlineLedgerMeta && (
                            <button
                              type="button"
                              disabled={deletingUid === r.uid}
                              onClick={() => handleDeleteLedgerEntry(r)}
                              style={{
                                padding: '5px 9px',
                                borderRadius: 8,
                                border: '1px solid rgba(239,68,68,0.35)',
                                background: 'rgba(239,68,68,0.1)',
                                color: 'var(--red)',
                                fontSize: '0.73rem',
                                fontWeight: 800,
                                cursor: 'pointer'
                              }}
                            >
                              {deletingUid === r.uid ? '...' : '🗑️'}
                            </button>
                          )}
                        </div>

                        <span
                          className="tabular-nums"
                          style={{
                            marginLeft: 'auto',
                            fontSize: '0.75rem',
                            fontWeight: 900,
                            padding: '4px 10px',
                            borderRadius: 8,
                            background: rb.bg,
                            color: rb.color,
                            border: `1px solid ${rb.border}`
                          }}
                        >
                          Bal: {rb.text}
                        </span>
                      </div>
                    </div>
                  )
                })
              )}

              {/* Opening Balance Strip at bottom if Latest First */}
              {newestFirst && openingBadge && (
                <div
                  style={{
                    background: 'rgba(139,92,246,0.12)',
                    border: '1px solid rgba(139,92,246,0.3)',
                    borderRadius: 12,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      🏁 Opening / Brought Forward
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 1 }}>
                      {fromDate ? fmtDate(fromDate) : 'Initial Balance'}
                    </div>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: '0.92rem', fontWeight: 900, color: openingBadge.color }}>
                    {openingBadge.text}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1050, background: 'rgba(0,0,0,0.76)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 980, maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <div style={{ padding: '16px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
              📒 Khata Ledger — {ledger?.party?.name || 'Loading...'}
              {ledger?.party?.city ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({ledger.party.city})</span> : null}
            </h3>
            {ledger?.party && (
              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 3 }}>
                Type: {ledger.party.party_type.toUpperCase()} {ledger.party.phone ? `• 📞 ${ledger.party.phone}` : ''}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {ledger && (
              <span
                style={{
                  padding: '6px 12px',
                  borderRadius: 10,
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  background: formatBalanceBadge(ledger.closing_balance).bg,
                  color: formatBalanceBadge(ledger.closing_balance).color,
                  border: `1px solid ${formatBalanceBadge(ledger.closing_balance).border}`
                }}
              >
                Closing: {formatBalanceBadge(ledger.closing_balance).text}
              </span>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={handlePrintPdf} disabled={loading || !ledger}>
              🖨️ Print / PDF
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={sendPartyWhatsappDirect} disabled={loading || !ledger} style={{ background: '#16a34a', borderColor: '#16a34a' }}>
              📲 Send WhatsApp
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={copyPartyWhatsappStatement}>
              📋 Copy
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕ Close</button>
          </div>
        </div>

        {/* Date Range Filter Bar */}
        <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>From:</span>
            <input type="date" className="form-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={{ padding: '4px 8px' }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>To:</span>
            <input type="date" className="form-input" value={toDate} onChange={(e) => setToDate(e.target.value)} style={{ padding: '4px 8px' }} />
          </div>
          {(fromDate || toDate) && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFromDate(''); setToDate('') }}>
              Reset Dates
            </button>
          )}
          {ledger && (
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 16, fontSize: '0.78rem' }}>
              <span>Total Dr (+): <strong style={{ color: 'var(--green)' }}>{fmtRs(ledger.period_debit)}</strong></span>
              <span>Total Cr (-): <strong style={{ color: 'var(--red)' }}>{fmtRs(ledger.period_credit)}</strong></span>
            </div>
          )}
        </div>

        {/* Statement Table */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {offlineLedgerMeta && !offlineLedgerMeta.uncached && (
            <div style={{ padding: '8px 20px', background: 'rgba(245,158,11,0.12)', borderBottom: '1px solid rgba(245,158,11,0.35)', color: '#d97706', fontSize: '0.78rem', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>📡 Offline Snapshot ({formatRelativeSyncTime(offlineLedgerMeta.savedAt)}) — Read-Only</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadLedger}>🔄 Retry</button>
            </div>
          )}
          {loading ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-muted)' }}>Loading Khata Statement...</div>
          ) : !ledger ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.86rem' }}>
              <div style={{ fontSize: '1.8rem', marginBottom: 8 }}>📡</div>
              <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 4 }}>
                Offline — Is Party ka Full Ledger Cached Nahi Hai
              </div>
              <div>Signal aane par Retry dabayein (ek baar khulne ke baad automatically cache ho jayega).</div>
              <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 12 }} onClick={loadLedger}>
                🔄 Retry
              </button>
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-elevated)', zIndex: 2 }}>
                <tr style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 14px' }}>Date</th>
                  <th style={{ padding: '10px 14px' }}>Transaction</th>
                  <th style={{ padding: '10px 14px' }}>Bill / Ref #</th>
                  <th style={{ padding: '10px 14px' }}>Note</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Debit (+Lene)</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Credit (-Jama/Stock)</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Running Balance</th>
                  <th style={{ padding: '10px 14px', textAlign: 'center' }}>Photo</th>
                  {isSuperAdmin && <th style={{ padding: '10px 14px', textAlign: 'center' }}>Del</th>}
                </tr>
              </thead>
              <tbody>
                {/* Brought Forward / Opening Balance Row */}
                <tr style={{ background: 'rgba(168,85,247,0.06)', borderTop: '1px solid var(--border)', fontSize: '0.82rem', fontWeight: 700 }}>
                  <td style={{ padding: '10px 14px' }}>{fromDate || 'Opening'}</td>
                  <td colSpan={5} style={{ padding: '10px 14px' }}>Opening / Brought Forward Balance</td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: formatBalanceBadge(ledger.brought_forward).color }}>
                    {formatBalanceBadge(ledger.brought_forward).text}
                  </td>
                  <td />
                  {isSuperAdmin && <td />}
                </tr>

                {ledger.entries.length === 0 ? (
                  <tr>
                    <td colSpan={isSuperAdmin ? 9 : 8} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
                      Is period mein koi bill ya payment record nahi hai.
                    </td>
                  </tr>
                ) : (
                  ledger.entries.map((r) => {
                    const rb = formatBalanceBadge(r.running_balance)
                    return (
                      <tr key={r.uid} style={{ borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
                        <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>{fmtDate(r.tx_date)}</td>
                        <td style={{ padding: '10px 14px', fontWeight: 600 }}>
                          <div>{r.type_label}</div>
                          {r.cross_pair_id && r.cross_counterpart_name && (
                            <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#6366f1', marginTop: 2 }}>
                              {r.credit > 0 ? `→ To: ${r.cross_counterpart_name}` : `← From: ${r.cross_counterpart_name}`}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 14px', fontWeight: 700 }}>{r.ref_no ? `#${r.ref_no}` : '—'}</td>
                        <td style={{ padding: '10px 14px', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>{r.description || '—'}</td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: r.debit > 0 ? 'var(--green)' : 'var(--text-muted)', fontWeight: r.debit > 0 ? 700 : 400 }}>
                          {r.debit > 0 ? fmtRs(r.debit) : '—'}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: r.credit > 0 ? 'var(--red)' : 'var(--text-muted)', fontWeight: r.credit > 0 ? 700 : 400 }}>
                          {r.credit > 0 ? fmtRs(r.credit) : '—'}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800, color: rb.color }}>
                          {rb.text}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                          {(() => {
                            const rowPhotos = Array.isArray(r.all_photos) && r.all_photos.length > 0
                              ? r.all_photos
                              : (r.photo_url ? [r.photo_url] : [])
                            if (rowPhotos.length === 0) return '—'
                            return (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() =>
                                  onPreviewPhoto(
                                    rowPhotos[0],
                                    `${r.type_label} ${r.ref_no ? `#${r.ref_no}` : ''}`,
                                    rowPhotos,
                                    r.source === 'bill' && r.id
                                      ? { bill: { id: r.id, bill_number: r.ref_no, bill_date: r.tx_date }, onUpdated: loadLedger }
                                      : null
                                  )
                                }
                                title={rowPhotos.length > 1 ? `${rowPhotos.length} slips attached` : 'View slip photo'}
                              >
                                🖼️{rowPhotos.length > 1 ? ` ${rowPhotos.length}` : ''}
                              </button>
                            )
                          })()}
                        </td>
                        {isSuperAdmin && (() => {
                          const canDeleteNonDaybook =
                            r.source === 'bill' ||
                            (r.source === 'daybook' && (/^Bill #/i.test(String(r.ref_no || '')) || /^Bill #\S+\s+—/i.test(String(r.description || ''))))
                          return (
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              {canDeleteNonDaybook && !offlineLedgerMeta ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={deletingUid === r.uid}
                                  style={{ color: 'var(--red)' }}
                                  onClick={() => handleDeleteLedgerEntry(r)}
                                  title={r.source === 'bill' ? 'Super Admin: Delete Bill' : 'Super Admin: Delete Bill-Generated Payment'}
                                >
                                  {deletingUid === r.uid ? '...' : '🗑️'}
                                </button>
                              ) : (
                                <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }} title="Day Book entry — Day Book tab se delete karein">DB</span>
                              )}
                            </td>
                          )
                        })()}
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}

export default function WholesalePartiesTab({
  parties = [],
  isAdmin,
  isSuperAdmin = false,
  readOnly = false,
  tallyTemplate = '',
  onTallyTemplateSaved,
  token,
  addToast,
  onRefresh,
  onOpenNewParty,
  onEditParty,
  onPreviewPhoto
}) {
  const [filter, setFilter] = useState('all')
  const [cityFilter, setCityFilter] = useState('all')
  const [managerFilter, setManagerFilter] = useState('all')
  const [dayFilter, setDayFilter] = useState('all')
  const [phoneFilter, setPhoneFilter] = useState('all')
  const [sortBy, setSortBy] = useState('name')
  const [search, setSearch] = useState('')
  const [ledgerPartyId, setLedgerPartyId] = useState(null)
  const [showTallyModal, setShowTallyModal] = useState(false)
  const [tplDraft, setTplDraft] = useState('')
  const [savingTpl, setSavingTpl] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [showBulkWaModal, setShowBulkWaModal] = useState(false)
  const [bulkSentIds, setBulkSentIds] = useState(() => new Set())

  const summary = useMemo(() => {
    let totalLene = 0
    let leneCount = 0
    let totalDene = 0
    let deneCount = 0
    for (const p of parties) {
      if (p.net_balance > 0.01) {
        totalLene += p.net_balance
        leneCount += 1
      } else if (p.net_balance < -0.01) {
        totalDene += Math.abs(p.net_balance)
        deneCount += 1
      }
    }
    return { totalLene, leneCount, totalDene, deneCount }
  }, [parties])

  const { cities, managers } = useMemo(() => {
    const citySet = new Set()
    const mgrSet = new Set()
    for (const p of parties) {
      if (p.city && String(p.city).trim()) citySet.add(String(p.city).trim())
      const mName = String(p.assigned_manager_name || p.assigned_manager || '').trim()
      if (mName) mgrSet.add(mName)
      const sName = String(p.secondary_manager_name || '').trim()
      if (sName) mgrSet.add(sName)
    }
    return {
      cities: Array.from(citySet).sort((a, b) => a.localeCompare(b)),
      managers: Array.from(mgrSet).sort((a, b) => a.localeCompare(b))
    }
  }, [parties])

  const filtered = useMemo(() => {
    const list = parties.filter((p) => {
      if (filter === 'customer' && p.party_type !== 'customer' && p.party_type !== 'both') return false
      if (filter === 'cash_customer' && p.party_type !== 'cash_customer') return false
      if (filter === 'vendor' && p.party_type !== 'vendor' && p.party_type !== 'both') return false
      if (filter === 'receivable' && !(p.net_balance > 0.01)) return false
      if (filter === 'payable' && !(p.net_balance < -0.01)) return false
      if (cityFilter !== 'all' && String(p.city || '').trim() !== cityFilter) return false
      const mName = String(p.assigned_manager_name || p.assigned_manager || '').trim()
      const sName = String(p.secondary_manager_name || '').trim()
      if (managerFilter === '__unassigned__' && (mName || sName)) return false
      if (managerFilter !== 'all' && managerFilter !== '__unassigned__' && mName !== managerFilter && sName !== managerFilter) return false
      const vDay = String(p.vasooli_day || '').trim()
      if (dayFilter === '__flexible__' && vDay) return false
      if (dayFilter !== 'all' && dayFilter !== '__flexible__' && vDay.toLowerCase() !== dayFilter.toLowerCase()) return false
      if (phoneFilter === 'has' && !(p.phone && String(p.phone).trim())) return false
      if (phoneFilter === 'missing' && p.phone && String(p.phone).trim()) return false
      return true
    })
    const fallbackSort = (a, b) => {
      if (sortBy === 'highest_lene') return (Number(b.net_balance) || 0) - (Number(a.net_balance) || 0)
      if (sortBy === 'highest_cash') return (Number(b.cash_sales_total) || 0) - (Number(a.cash_sales_total) || 0)
      if (sortBy === 'oldest_activity') {
        const da = a.last_activity_date || ''
        const db = b.last_activity_date || ''
        return da.localeCompare(db)
      }
      return (a.name || '').localeCompare(b.name || '')
    }
    const ranked = rankPartiesBySearch(list, search, { fallbackSort })
    return ranked.map((r) => ({ ...r.party, __searchMeta: r }))
  }, [parties, filter, cityFilter, managerFilter, dayFilter, phoneFilter, sortBy, search])

  const handleDeleteParty = async (party) => {
    if (!window.confirm(`Kya aap "${party.name}" ko delete/archive karna chahte hain?`)) return
    try {
      const res = await wsFetch(`/parties/${party.id}`, { method: 'DELETE', token })
      addToast(res.message || 'Party removed', 'success')
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  return (
    <div>
      {/* Khata Grand Totals (Super Admin Only) */}
      {isSuperAdmin && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 16 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 'var(--radius)', padding: '14px 18px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 700 }}>📗 MARKET SE LENE HAIN ({summary.leneCount} Parties)</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--green)', marginTop: 4 }}>{fmtRs(summary.totalLene)}</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 'var(--radius)', padding: '14px 18px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 700 }}>📕 SUPPLIERS KO DENE HAIN ({summary.deneCount} Parties)</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--red)', marginTop: 4 }}>{fmtRs(summary.totalDene)}</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 18px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 700 }}>👥 TOTAL ACTIVE PARTIES</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>{parties.length}</div>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            { id: 'all', label: `All (${parties.length})` },
            { id: 'receivable', label: `📗 Lene Hain (${summary.leneCount})` },
            { id: 'payable', label: `📕 Dene Hain (${summary.deneCount})` },
            { id: 'customer', label: 'Credit Customers' },
            { id: 'cash_customer', label: `💵 Cash Customers (${parties.filter((p) => p.party_type === 'cash_customer').length})` },
            { id: 'vendor', label: 'Vendors / Suppliers' }
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-sm ${filter === f.id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="form-input" value={cityFilter} onChange={(e) => setCityFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">📍 All Cities</option>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="form-input" value={managerFilter} onChange={(e) => setManagerFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">👤 All Managers</option>
            {managers.map((m) => <option key={m} value={m}>{m}</option>)}
            <option value="__unassigned__">⚠️ Unassigned</option>
          </select>
          <select className="form-input" value={dayFilter} onChange={(e) => setDayFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">📅 All Vasooli Days</option>
            {WEEKDAY_OPTIONS.filter((d) => Boolean(d.value)).map((d) => <option key={d.value} value={d.value}>📅 {d.label}</option>)}
            <option value="__flexible__">🔄 Flexible / Unset</option>
          </select>
          <select className="form-input" value={phoneFilter} onChange={(e) => setPhoneFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">📞 All Phones</option>
            <option value="has">✅ Has Phone</option>
            <option value="missing">⚠️ Missing Phone</option>
          </select>
          <select className="form-input" value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="name">🔤 Name A–Z</option>
            <option value="highest_lene">📈 Highest Lene</option>
            <option value="highest_cash">💵 Highest Cash Worth</option>
            <option value="oldest_activity">🕒 Oldest Activity</option>
          </select>
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', minWidth: 235 }}>
            <input
              className="form-input"
              placeholder="🔍 Party, city (LHR/ISB/SGI), phone, alias..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && search.trim() && filtered.length === 1) {
                  e.preventDefault()
                  recordRecentPartyId(filtered[0].id)
                  setLedgerPartyId(filtered[0].id)
                }
              }}
              style={{ width: '100%', paddingRight: search ? 62 : 10 }}
            />
            {search && (
              <div style={{ position: 'absolute', right: 6, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', padding: '1px 5px', borderRadius: 6, background: 'var(--bg-elevated)' }}>
                  {filtered.length}
                </span>
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  style={{ border: 'none', background: 'var(--bg-elevated)', color: 'var(--text-muted)', borderRadius: 99, width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.66rem', cursor: 'pointer', padding: 0 }}
                >
                  ✕
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={filtered.length === 0}
            title="Filtered Parties & Balances ki Print / PDF sheet nikalein"
            onClick={() => {
              const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
              const filterTitle = filter === 'receivable'
                ? 'Market Receivables (Lene Hain)'
                : filter === 'payable'
                  ? 'Supplier Payables (Dene Hain)'
                  : `Parties Balance Sheet (${filter.toUpperCase()})`
              let sumLene = 0
              let sumDene = 0
              const rowsHtml = filtered.map((p, idx) => {
                const nb = Number(p.net_balance) || 0
                if (nb > 0) sumLene += nb
                else if (nb < 0) sumDene += Math.abs(nb)
                const balLabel = nb > 0 ? `${fmtRs(nb)} LENE` : nb < 0 ? `${fmtRs(Math.abs(nb))} DENE` : 'Rs. 0 (NIL)'
                const cls = nb > 0 ? 'dr' : nb < 0 ? 'cr' : ''
                return `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><strong>${esc(p.name)}</strong></td>
                    <td>${esc(p.city || '—')}</td>
                    <td>${esc(p.phone || '—')}</td>
                    <td>${esc(p.assigned_manager_name || p.assigned_manager || '—')}</td>
                    <td class="right ${cls}"><strong>${balLabel}</strong></td>
                    <td style="width:120px">☐</td>
                  </tr>
                `
              }).join('')
              printHtmlDocument(`${filterTitle} — ${fmtDate(todayPktDate())}`, `
                <div class="header">
                  <div>
                    <div class="brand">🏪 TRACE WHOLESALE — ${esc(filterTitle.toUpperCase())}</div>
                    <div class="sub">Printed Date: <strong>${fmtDate(todayPktDate())}</strong> • Parties: <strong>${filtered.length}</strong></div>
                  </div>
                </div>
                ${isSuperAdmin ? `
                  <div class="cards">
                    <div class="card"><div class="card-label">Filtered Lene (Receivable)</div><div class="card-val dr">${fmtRs(sumLene)}</div></div>
                    <div class="card"><div class="card-label">Filtered Dene (Payable)</div><div class="card-val cr">${fmtRs(sumDene)}</div></div>
                  </div>
                ` : ''}
                <table>
                  <thead>
                    <tr><th>#</th><th>Party / Shop</th><th>City</th><th>Phone</th><th>Manager</th><th class="right">Running Balance</th><th>✓ / Remarks</th></tr>
                  </thead>
                  <tbody>${rowsHtml}</tbody>
                </table>
              `)
            }}
          >
            🖨️ Print ({filtered.length})
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={filtered.length === 0}
            style={{ borderColor: 'rgba(34,197,94,0.45)', color: 'var(--green)', fontWeight: 700 }}
            title="Filtered Parties & Running Balances ko Excel (.xlsx) mein download karein"
            onClick={async () => {
              try {
                const XLSX = await import('xlsx')
                let sumLene = 0
                let sumDene = 0
                const rowsOut = filtered.map((p, idx) => {
                  const nb = Math.round(Number(p.net_balance) || 0)
                  if (nb > 0) sumLene += nb
                  else if (nb < 0) sumDene += Math.abs(nb)
                  return {
                    'Sr #': idx + 1,
                    'Party Name': p.name || '',
                    Type: p.party_type || '',
                    City: p.city || '',
                    Phone: p.phone || '',
                    Manager: p.assigned_manager_name || p.assigned_manager || '',
                    'Vasooli Day': p.vasooli_day || '',
                    'Balance Amount (Rs)': Math.abs(nb),
                    'Status (LENE/DENE)': nb > 0 ? 'LENE' : nb < 0 ? 'DENE' : 'NIL',
                    'Signed Balance (Rs)': nb,
                    Remarks: ''
                  }
                })
                if (isSuperAdmin) {
                  rowsOut.push({
                    'Sr #': '',
                    'Party Name': `TOTAL (LENE: ${sumLene} | DENE: ${sumDene})`,
                    Type: '',
                    City: '',
                    Phone: '',
                    Manager: '',
                    'Vasooli Day': '',
                    'Balance Amount (Rs)': filter === 'payable' ? sumDene : sumLene,
                    'Status (LENE/DENE)': filter === 'payable' ? 'TOTAL DENE' : 'TOTAL LENE',
                    'Signed Balance (Rs)': sumLene - sumDene,
                    Remarks: ''
                  })
                }
                const ws = XLSX.utils.json_to_sheet(rowsOut)
                ws['!cols'] = [
                  { wch: 6 }, { wch: 28 }, { wch: 14 }, { wch: 15 }, { wch: 15 },
                  { wch: 16 }, { wch: 12 }, { wch: 18 }, { wch: 16 }, { wch: 18 }, { wch: 20 }
                ]
                const wb = XLSX.utils.book_new()
                XLSX.utils.book_append_sheet(wb, ws, 'Party_Balances')
                XLSX.writeFile(wb, `TRACE_Parties_${filter}_${todayPktDate()}.xlsx`)
                addToast(`📥 Excel sheet (${filtered.length} parties) download ho gayi!`, 'success')
              } catch (err) {
                addToast(err.message || 'Excel export fail ho gaya', 'error')
              }
            }}
          >
            📥 Excel ({filtered.length})
          </button>
          {!readOnly && onOpenNewParty && (
            <button type="button" className="btn btn-primary" onClick={() => onOpenNewParty('customer')}>
              ➕ Add Party
            </button>
          )}
          {selectedIds.size > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
              onClick={() => {
                setBulkSentIds(new Set())
                setShowBulkWaModal(true)
              }}
            >
              📲 Bulk WA Tally ({selectedIds.size})
            </button>
          )}
          {isSuperAdmin && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setTplDraft(tallyTemplate || DEFAULT_TALLY_TEMPLATE)
                setShowTallyModal(true)
              }}
              title="Balance Tally WhatsApp message template edit karein (Super Admin Only)"
            >
              ✏️ Tally Msg
            </button>
          )}
        </div>
      </div>

      {/* Parties Table */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.7rem', color: 'var(--text-muted)', textAlign: 'left', whiteSpace: 'nowrap' }}>
                <th style={{ padding: '10px 8px', width: 30, textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && filtered.every((p) => selectedIds.has(p.id))}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedIds(new Set(filtered.map((p) => p.id)))
                      else setSelectedIds(new Set())
                    }}
                    title="Select all visible parties for Bulk WhatsApp"
                  />
                </th>
                <th style={{ padding: '10px 10px' }}>Party / Shop</th>
                <th style={{ padding: '10px 8px' }}>Type</th>
                <th style={{ padding: '10px 8px' }}>City / Phone</th>
                <th style={{ padding: '10px 8px', textAlign: 'right' }}>Opening</th>
                <th style={{ padding: '10px 8px', textAlign: 'right' }}>Cash Worth</th>
                <th style={{ padding: '10px 8px', textAlign: 'right' }}>Credit</th>
                <th style={{ padding: '10px 8px', textAlign: 'right' }}>Payments</th>
                <th style={{ padding: '10px 8px', textAlign: 'right' }}>Running Bal</th>
                <th style={{ padding: '10px 10px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
                    Koi party match nahi hui. "➕ Add Party" se nayi party shamil karein.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const badge = formatBalanceBadge(p.net_balance)
                  const totalCreditBills = (Number(p.total_credit_sales) || 0) + (Number(p.total_credit_purchases) || 0)
                  const totalCashBills = Number(p.total_cash_bills) || 0
                  const totalRec = Number(p.total_received) || 0
                  const totalPaid = Number(p.total_paid) || 0
                  return (
                    <tr key={p.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.84rem' }}>
                      <td style={{ padding: '10px 8px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(p.id)}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev)
                              if (e.target.checked) next.add(p.id)
                              else next.delete(p.id)
                              return next
                            })
                          }}
                        />
                      </td>
                      <td style={{ padding: '10px 10px', fontWeight: 700, maxWidth: 210 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span
                            onClick={() => {
                              recordRecentPartyId(p.id)
                              setLedgerPartyId(p.id)
                            }}
                            title={p.name}
                            style={{
                              display: 'block',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              cursor: 'pointer',
                              color: 'var(--text-primary)',
                              textDecoration: 'underline',
                              textDecorationColor: 'var(--border-bright)'
                            }}
                          >
                            <HighlightMatch text={p.name} query={search} />
                          </span>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 2 }}>
                            {search.trim() && p.__searchMeta?.fuzzy && (
                              <span style={{ fontSize: '0.62rem', background: 'rgba(245,158,11,0.16)', color: '#f59e0b', padding: '1px 5px', borderRadius: 5, fontWeight: 700 }}>
                                ≈ Close Match
                              </span>
                            )}
                            {search.trim() && !p.__searchMeta?.fuzzy && p.__searchMeta?.matchedOn === 'alias' && p.__searchMeta?.matchedAlias && (
                              <span style={{ fontSize: '0.62rem', background: 'rgba(139,92,246,0.14)', color: '#8b5cf6', padding: '1px 5px', borderRadius: 5, fontWeight: 700 }}>
                                Alias: {p.__searchMeta.matchedAlias}
                              </span>
                            )}
                            {p.last_activity_date && (
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 400 }}>
                                Last: {fmtDate(p.last_activity_date)}
                              </span>
                            )}
                            {p.assigned_manager_name && (
                              <span style={{ fontSize: '0.65rem', background: 'rgba(168,85,247,0.12)', color: '#a855f7', padding: '1px 6px', borderRadius: 6, fontWeight: 700 }}>
                                👤 {p.assigned_manager_name}
                              </span>
                            )}
                            {p.secondary_manager_name && (
                              <span style={{ fontSize: '0.65rem', background: 'rgba(14,165,233,0.12)', color: '#0284c7', padding: '1px 6px', borderRadius: 6, fontWeight: 700 }} title="2nd / Support Manager">
                                🤝 {p.secondary_manager_name}
                              </span>
                            )}
                            {p.vasooli_day && (
                              <span style={{ fontSize: '0.65rem', background: 'rgba(59,130,246,0.12)', color: '#3b82f6', padding: '1px 6px', borderRadius: 6, fontWeight: 700 }}>
                                📅 {p.vasooli_day}
                              </span>
                            )}
                            {p.over_credit_limit && (
                              <span style={{ fontSize: '0.65rem', background: 'rgba(239,68,68,0.14)', color: 'var(--red)', padding: '1px 6px', borderRadius: 6, fontWeight: 700 }}>
                                🚨 Over Limit
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            fontSize: '0.66rem',
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 10,
                            background: p.party_type === 'cash_customer' ? 'rgba(34,197,94,0.14)' : 'var(--bg-elevated)',
                            color: p.party_type === 'cash_customer' ? 'var(--green)' : 'var(--text-primary)'
                          }}
                        >
                          {p.party_type === 'cash_customer' ? '💵 CASH' : p.party_type.toUpperCase()}
                        </span>
                      </td>
                      <td style={{ padding: '10px 8px', color: 'var(--text-secondary)', fontSize: '0.75rem', maxWidth: 150 }}>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${p.city || ''} ${p.phone || ''}`}>
                          {p.city ? <HighlightMatch text={p.city} query={search} /> : '—'} {p.phone ? `• ${p.phone}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right', fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {Number(p.opening_balance) > 0
                          ? `${fmtRs(p.opening_balance)} ${p.opening_balance_type === 'payable' ? 'DENE' : 'LENE'}`
                          : 'Rs. 0 (New)'}
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {totalCashBills > 0 ? (
                          <div>
                            <div style={{ fontWeight: 800, color: 'var(--green)', fontSize: '0.78rem' }}>{fmtRs(totalCashBills)}</div>
                            <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{p.cash_bills_count} Cash</div>
                          </div>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Rs. 0</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.78rem', color: totalCreditBills > 0 ? '#f59e0b' : 'var(--text-muted)' }}>
                          {fmtRs(totalCreditBills)}
                        </div>
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
                        {totalRec === 0 && totalPaid === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>Rs. 0</span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {totalRec > 0 && <span style={{ color: 'var(--green)', fontWeight: 700 }}>IN: {fmtRs(totalRec)}</span>}
                            {totalPaid > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>OUT: {fmtRs(totalPaid)}</span>}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '4px 9px',
                            borderRadius: 10,
                            fontWeight: 800,
                            fontSize: '0.78rem',
                            background: badge.bg,
                            color: badge.color,
                            border: `1px solid ${badge.border}`
                          }}
                        >
                          {badge.text}
                        </span>
                      </td>
                      <td style={{ padding: '10px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                            onClick={() => setLedgerPartyId(p.id)}
                          >
                            📒 Khata
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openWhatsAppDirect(p.phone, buildBalanceTallyText(p, tallyTemplate), addToast)}
                            title="Customer ko Balance Tally (OK?) WhatsApp par bhejein"
                            style={{ padding: '4px 7px', fontSize: '0.72rem', color: '#22c55e', borderColor: 'rgba(34,197,94,0.4)' }}
                          >
                            📲 Tally
                          </button>
                          {!readOnly && onEditParty && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => onEditParty(p)}
                              title="Edit Party Profile (Name, Phone, City, Type, Initial Balance)"
                            >
                              ✏️
                            </button>
                          )}
                          {!readOnly && isAdmin && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDeleteParty(p)}
                              title="Delete / Archive Party (Manager & Admin)"
                            >
                              🗑️
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {ledgerPartyId && (
        <PartyLedgerModal
          partyId={ledgerPartyId}
          token={token}
          addToast={addToast}
          onClose={() => setLedgerPartyId(null)}
          onPreviewPhoto={onPreviewPhoto}
          isSuperAdmin={isSuperAdmin}
          onChanged={onRefresh}
        />
      )}

      {showTallyModal && isSuperAdmin && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 22, width: '100%', maxWidth: 520 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>✏️ Edit Balance Tally WhatsApp Message</h3>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowTallyModal(false)}>✕</button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8, fontSize: '0.72rem' }}>
              <span style={{ color: 'var(--text-muted)' }}>Variables:</span>
              {['{{party_name}}', '{{city}}', '{{balance}}'].map((v) => (
                <button
                  key={v}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '1px 7px', fontSize: '0.7rem' }}
                  onClick={() => setTplDraft((prev) => `${prev}${prev.endsWith(' ') || prev.endsWith('\n') ? '' : ' '}${v}`)}
                >
                  + {v}
                </button>
              ))}
            </div>
            <textarea
              className="form-input"
              rows={7}
              value={tplDraft}
              onChange={(e) => setTplDraft(e.target.value)}
              style={{ width: '100%', fontFamily: 'inherit', fontSize: '0.82rem', lineHeight: 1.5 }}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setTplDraft(DEFAULT_TALLY_TEMPLATE)}
              >
                ↺ Reset Default
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ marginLeft: 'auto' }}
                onClick={() => setShowTallyModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingTpl}
                onClick={async () => {
                  setSavingTpl(true)
                  try {
                    const res = await wsFetch('/tally-template', {
                      method: 'POST',
                      token,
                      body: { template: tplDraft }
                    })
                    if (onTallyTemplateSaved) onTallyTemplateSaved(res.data?.template || tplDraft)
                    addToast(res.message || '✅ Template saved!', 'success')
                    setShowTallyModal(false)
                  } catch (err) {
                    addToast(err.message, 'error')
                  } finally {
                    setSavingTpl(false)
                  }
                }}
              >
                {savingTpl ? 'Saving...' : '💾 Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showBulkWaModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 680, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>📲 Bulk WhatsApp Balance Tally ({bulkSentIds.size} / {selectedIds.size} Sent)</h3>
                <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
                  Har click par active WA Web / WA App mode se message open hoga aur row ✅ mark hoti jayegi.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {(() => {
                  const nextParty = parties.find((p) => selectedIds.has(p.id) && !bulkSentIds.has(p.id) && String(p.phone || '').trim())
                  return nextParty ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
                      onClick={async () => {
                        await openWhatsAppDirect(nextParty.phone, buildBalanceTallyText(nextParty, tallyTemplate), addToast)
                        setBulkSentIds((prev) => new Set(prev).add(nextParty.id))
                      }}
                    >
                      ▶ Send Next ({nextParty.name.slice(0, 18)})
                    </button>
                  ) : null
                })()}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowBulkWaModal(false)}>✕ Close</button>
              </div>
            </div>
            <div style={{ overflowY: 'auto', padding: 14 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.7rem', textAlign: 'left' }}>
                    <th style={{ padding: '8px 10px' }}>Party</th>
                    <th style={{ padding: '8px 10px' }}>Phone</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Balance</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {parties.filter((p) => selectedIds.has(p.id)).map((p) => {
                    const isSent = bulkSentIds.has(p.id)
                    const hasPhone = Boolean(String(p.phone || '').trim())
                    return (
                      <tr key={p.id} style={{ borderTop: '1px solid var(--border)', opacity: isSent ? 0.6 : 1 }}>
                        <td style={{ padding: '8px 10px', fontWeight: 700 }}>{p.name}</td>
                        <td style={{ padding: '8px 10px', color: hasPhone ? 'var(--text-secondary)' : 'var(--red)' }}>
                          {hasPhone ? p.phone : '⚠️ No Phone'}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700 }}>
                          {formatBalanceBadge(p.net_balance).text}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                          <button
                            type="button"
                            className={`btn btn-sm ${isSent ? 'btn-secondary' : 'btn-primary'}`}
                            disabled={!hasPhone}
                            style={!isSent && hasPhone ? { background: '#16a34a', borderColor: '#16a34a' } : undefined}
                            onClick={async () => {
                              await openWhatsAppDirect(p.phone, buildBalanceTallyText(p, tallyTemplate), addToast)
                              setBulkSentIds((prev) => new Set(prev).add(p.id))
                            }}
                          >
                            {isSent ? '✅ Sent (Resend)' : '📲 Send'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
