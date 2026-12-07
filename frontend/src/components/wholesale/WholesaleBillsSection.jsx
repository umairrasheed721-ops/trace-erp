import React, { useState, useMemo, useRef } from 'react'
import {
  fmtRs,
  formatBalanceBadge,
  wsFetch,
  uploadCompressedPhoto,
  incrementBillNumberHint
} from './wholesaleHelpers'

export default function WholesaleBillsSection({
  mode = 'sale', // 'sale' | 'purchase'
  selectedDate,
  isDayClosed,
  isAdmin,
  token,
  addToast,
  bills = [],
  parties = [],
  onRefresh,
  onOpenNewParty,
  onPreviewPhoto
}) {
  const isSale = mode === 'sale'
  const billNoRef = useRef(null)
  const fileInputRef = useRef(null)

  const [billNumber, setBillNumber] = useState('')
  const [billCategory, setBillCategory] = useState(isSale ? 'sale' : 'purchase')
  const [paymentTerms, setPaymentTerms] = useState(isSale ? 'cash' : 'credit')
  const [partyId, setPartyId] = useState('')
  const [walkinName, setWalkinName] = useState('')
  const [amount, setAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [photoUrl, setPhotoUrl] = useState('')
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [saving, setSaving] = useState(false)

  const [termsFilter, setTermsFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [editingBill, setEditingBill] = useState(null)

  const eligibleParties = useMemo(() => {
    return parties.filter((p) =>
      isSale
        ? p.party_type === 'customer' || p.party_type === 'both'
        : p.party_type === 'vendor' || p.party_type === 'both'
    )
  }, [parties, isSale])

  const selectedPartyObj = useMemo(
    () => eligibleParties.find((p) => String(p.id) === String(partyId)) || null,
    [eligibleParties, partyId]
  )

  const partyByIdMap = useMemo(() => {
    const map = new Map()
    for (const p of parties) map.set(Number(p.id), p)
    return map
  }, [parties])

  const projectedBalance = useMemo(() => {
    if (!selectedPartyObj) return null
    const current = Number(selectedPartyObj.net_balance) || 0
    const amt = Number(amount) || 0
    if (paymentTerms !== 'credit' || amt <= 0) return current
    if (billCategory === 'sale') return current + amt
    if (billCategory === 'purchase') return current - amt
    if (billCategory === 'sale_return') return current - amt
    if (billCategory === 'purchase_return') return current + amt
    return current
  }, [selectedPartyObj, amount, paymentTerms, billCategory])

  const handleQuickSwitchTerms = async (bill, nextTerms) => {
    try {
      await wsFetch(`/bills/${bill.id}`, {
        method: 'PUT',
        token,
        body: { payment_terms: nextTerms }
      })
      addToast(
        nextTerms === 'credit'
          ? `📒 Bill #${bill.bill_number} Credit mein shift ho gaya — Party Running Balance update ho gaya!`
          : `💵 Bill #${bill.bill_number} Cash mein shift ho gaya`,
        'success'
      )
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const filteredBills = useMemo(() => {
    return bills.filter((b) => {
      const catMatch = isSale
        ? b.bill_category === 'sale' || b.bill_category === 'sale_return'
        : b.bill_category === 'purchase' || b.bill_category === 'purchase_return'
      if (!catMatch) return false
      if (termsFilter !== 'all' && b.payment_terms !== termsFilter) return false
      if (search.trim()) {
        const q = search.trim().toLowerCase()
        return (
          String(b.bill_number || '').toLowerCase().includes(q) ||
          String(b.party_name || '').toLowerCase().includes(q) ||
          String(b.notes || '').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [bills, isSale, termsFilter, search])

  const totals = useMemo(() => {
    let cashTotal = 0
    let creditTotal = 0
    let returnTotal = 0
    let cashCount = 0
    let creditCount = 0
    for (const b of filteredBills) {
      const amt = Number(b.total_amount) || 0
      if (b.bill_category.endsWith('_return')) {
        returnTotal += amt
      } else if (b.payment_terms === 'cash') {
        cashTotal += amt
        cashCount += 1
      } else {
        creditTotal += amt
        creditCount += 1
      }
    }
    return { cashTotal, creditTotal, returnTotal, cashCount, creditCount }
  }, [filteredBills])

  const handlePhotoFile = async (file) => {
    if (!file) return
    setUploadingPhoto(true)
    try {
      const url = await uploadCompressedPhoto(file, isSale ? 'sale_bill' : 'vendor_bill', token)
      if (editingBill) {
        setEditingBill((prev) => ({ ...prev, photo_url: url }))
      } else {
        setPhotoUrl(url)
      }
      addToast('📷 Photo compress aur attach ho gayi', 'success')
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setUploadingPhoto(false)
    }
  }

  const handlePaste = (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (file) handlePhotoFile(file)
        break
      }
    }
  }

  const handleCreate = async (e) => {
    e.preventDefault()
    if (isDayClosed) {
      return addToast('Yeh date close ho chuki hai — naya bill enter karne ke liye Day Reopen karein', 'error')
    }
    if (!billNumber.trim()) return addToast('Bill # enter karein', 'error')
    if (paymentTerms === 'credit' && !partyId) {
      return addToast('Credit bill ke liye Party select karna zaroori hai', 'error')
    }
    if (!amount || Number(amount) <= 0) return addToast('Valid bill amount enter karein', 'error')

    setSaving(true)
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: selectedDate,
          bill_number: billNumber.trim(),
          bill_category: billCategory,
          payment_terms: paymentTerms,
          party_id: partyId ? Number(partyId) : null,
          party_snapshot_name: !partyId ? walkinName.trim() : '',
          total_amount: Number(amount),
          photo_url: photoUrl,
          notes: notes.trim()
        }
      })
      addToast(`✅ Bill #${billNumber.trim()} save ho gaya`, 'success')
      const nextHint = incrementBillNumberHint(billNumber)
      setBillNumber(nextHint)
      setAmount('')
      setNotes('')
      setPhotoUrl('')
      if (paymentTerms === 'cash' && !partyId) setWalkinName('')
      await onRefresh()
      if (billNoRef.current) billNoRef.current.focus()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveEdit = async (e) => {
    e.preventDefault()
    if (!editingBill) return
    setSaving(true)
    try {
      await wsFetch(`/bills/${editingBill.id}`, {
        method: 'PUT',
        token,
        body: {
          bill_date: editingBill.bill_date,
          bill_number: editingBill.bill_number,
          bill_category: editingBill.bill_category,
          payment_terms: editingBill.payment_terms,
          party_id: editingBill.party_id ? Number(editingBill.party_id) : null,
          party_snapshot_name: !editingBill.party_id ? editingBill.party_snapshot_name : '',
          total_amount: Number(editingBill.total_amount),
          photo_url: editingBill.photo_url,
          notes: editingBill.notes
        }
      })
      addToast('✅ Bill update ho gaya', 'success')
      setEditingBill(null)
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (bill) => {
    if (!window.confirm(`Kya aap Bill #${bill.bill_number} (${fmtRs(bill.total_amount)}) delete karna chahte hain?`)) return
    try {
      await wsFetch(`/bills/${bill.id}`, { method: 'DELETE', token })
      addToast('🗑️ Bill delete ho gaya', 'success')
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleToggleVerify = async (bill) => {
    try {
      await wsFetch(`/bills/${bill.id}/verify`, { method: 'PUT', token })
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  return (
    <div onPaste={handlePaste}>
      {/* Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 16 }}>
        {isSale && (
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>💵 CASH BILLS ({totals.cashCount})</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--green)', marginTop: 4 }}>{fmtRs(totals.cashTotal)}</div>
          </div>
        )}
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>
            {isSale ? `📒 CREDIT / KHATA BILLS (${totals.creditCount})` : `📦 VENDOR CREDIT BILLS (${totals.creditCount})`}
          </div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: isSale ? '#f59e0b' : 'var(--red)', marginTop: 4 }}>
            {fmtRs(totals.creditTotal)}
          </div>
        </div>
        {!isSale && totals.cashCount > 0 && (
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>💵 CASH VENDOR BILLS ({totals.cashCount})</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>{fmtRs(totals.cashTotal)}</div>
          </div>
        )}
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>🧾 TOTAL BILLS ({filteredBills.length})</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>
            {fmtRs(totals.cashTotal + totals.creditTotal - totals.returnTotal)}
          </div>
        </div>
      </div>

      {/* Fast Entry Form */}
      {!isDayClosed && (
        <form
          onSubmit={handleCreate}
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-bright)',
            borderRadius: 'var(--radius)',
            padding: 16,
            marginBottom: 18
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                {isSale ? '⚡ Fast Shop Bill Book Entry' : '📲 Add Vendor Stock Bill (WhatsApp Group)'}
              </span>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', background: 'var(--bg-elevated)', padding: '2px 8px', borderRadius: 12 }}>
                💡 Tip: Ctrl+V se WhatsApp screenshot direct paste karein
              </span>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenNewParty(isSale ? 'customer' : 'vendor')}
              >
                ➕ New {isSale ? 'Customer' : 'Vendor'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
            {/* Bill Number */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>
                {isSale ? 'Bill Book # *' : 'Supplier Bill / Builty # *'}
              </label>
              <input
                ref={billNoRef}
                className="form-input"
                placeholder={isSale ? 'e.g. 1042' : 'e.g. INV-88'}
                value={billNumber}
                onChange={(e) => setBillNumber(e.target.value)}
                required
              />
            </div>

            {/* Cash vs Credit Toggle */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Terms *</label>
              <div style={{ display: 'flex', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', padding: 3, border: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => {
                    setPaymentTerms('cash')
                    setBillCategory(isSale ? 'sale' : 'purchase')
                  }}
                  style={{
                    flex: 1, border: 'none', borderRadius: 4, padding: '6px 8px', cursor: 'pointer', fontSize: '0.76rem', fontWeight: 700,
                    background: paymentTerms === 'cash' ? 'var(--green)' : 'transparent',
                    color: paymentTerms === 'cash' ? '#fff' : 'var(--text-secondary)'
                  }}
                >
                  💵 Cash
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentTerms('credit')}
                  style={{
                    flex: 1, border: 'none', borderRadius: 4, padding: '6px 8px', cursor: 'pointer', fontSize: '0.76rem', fontWeight: 700,
                    background: paymentTerms === 'credit' ? '#f59e0b' : 'transparent',
                    color: paymentTerms === 'credit' ? '#111' : 'var(--text-secondary)'
                  }}
                >
                  📒 Credit
                </button>
              </div>
            </div>

            {/* Bill Type (Normal vs Return) */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Entry Type</label>
              <select
                className="form-select"
                value={billCategory}
                onChange={(e) => {
                  setBillCategory(e.target.value)
                  if (e.target.value.endsWith('_return')) setPaymentTerms('credit')
                }}
              >
                {isSale ? (
                  <>
                    <option value="sale">🧾 Sale Bill</option>
                    <option value="sale_return">↩️ Sale Return (Maal Wapsi)</option>
                  </>
                ) : (
                  <>
                    <option value="purchase">📦 Stock Purchase Bill</option>
                    <option value="purchase_return">↩️ Supplier Return</option>
                  </>
                )}
              </select>
            </div>

            {/* Party Selector */}
            <div style={{ gridColumn: 'span 2' }}>
              <label className="form-label" style={{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                <span>{isSale ? 'Customer / Party' : 'Vendor / Supplier'} {paymentTerms === 'credit' ? '*' : '(Walk-in Cash ya Select Party)'}</span>
                {selectedPartyObj && (
                  <span style={{ color: formatBalanceBadge(selectedPartyObj.net_balance).color, fontWeight: 800 }}>
                    Running Bal: {formatBalanceBadge(selectedPartyObj.net_balance).text}
                    {paymentTerms === 'credit' && Number(amount) > 0 && projectedBalance !== null && (
                      <span style={{ marginLeft: 6, color: 'var(--brand)' }}>
                        → New: {formatBalanceBadge(projectedBalance).text}
                      </span>
                    )}
                  </span>
                )}
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="form-select"
                  value={partyId}
                  onChange={(e) => {
                    const val = e.target.value
                    setPartyId(val)
                    // Auto-switch to Credit whenever a Khata Party is selected so Running Balance updates!
                    if (val && paymentTerms === 'cash') {
                      setPaymentTerms('credit')
                    }
                  }}
                  required={paymentTerms === 'credit'}
                  style={{ flex: 1 }}
                >
                  <option value="">
                    {paymentTerms === 'cash' ? '— Walk-in Cash —' : `— Select ${isSale ? 'Customer' : 'Vendor'} —`}
                  </option>
                  {eligibleParties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}{p.city ? ` (${p.city})` : ''} — Running Bal: {formatBalanceBadge(p.net_balance).text}
                    </option>
                  ))}
                </select>
                {paymentTerms === 'cash' && !partyId && (
                  <input
                    className="form-input"
                    placeholder="Customer name (optional)"
                    value={walkinName}
                    onChange={(e) => setWalkinName(e.target.value)}
                    style={{ width: 165 }}
                  />
                )}
              </div>
              {paymentTerms === 'cash' && partyId && (
                <div style={{ marginTop: 6, fontSize: '0.73rem', color: '#f59e0b', fontWeight: 600 }}>
                  ⚠️ Note: "💵 Cash" bill naqad paid hota hai is liye Party ke Running Balance mein add nahi hoga. Khate mein add karne ke liye "📒 Credit" select karein.
                </div>
              )}
            </div>

            {/* Total Amount */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Total Amount (Rs) *</label>
              <input
                type="number"
                min="1"
                step="any"
                className="form-input"
                placeholder="e.g. 24500"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>

            {/* Notes */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Note / Detail</label>
              <input
                className="form-input"
                placeholder={isSale ? 'e.g. 3 Toray' : 'e.g. WhatsApp group bill'}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            {/* Photo Upload + Submit */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handlePhotoFile(f)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingPhoto}
                title="Bill photo attach karein ya Ctrl+V paste karein"
                style={{
                  borderColor: photoUrl ? 'var(--green)' : undefined,
                  color: photoUrl ? 'var(--green)' : undefined,
                  whiteSpace: 'nowrap'
                }}
              >
                {uploadingPhoto ? '⏳...' : photoUrl ? '✅ Photo' : '📷 Photo'}
              </button>
              {photoUrl && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPhotoUrl('')}
                  title="Remove attached photo"
                >
                  ✕
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || uploadingPhoto}
                style={{ flex: 1, justifyContent: 'center', whiteSpace: 'nowrap' }}
              >
                {saving ? 'Saving...' : '➕ Save Bill'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Filter & Search Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {[
            { id: 'all', label: `All (${filteredBills.length})` },
            { id: 'cash', label: '💵 Cash Only' },
            { id: 'credit', label: '📒 Credit / Khata Only' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              className={`btn btn-sm ${termsFilter === t.id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setTermsFilter(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <input
          className="form-input"
          placeholder="🔍 Search Bill #, Party, Note..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ maxWidth: 280 }}
        />
      </div>

      {/* Bills Table */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.73rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px 14px' }}>Bill #</th>
                <th style={{ padding: '10px 14px' }}>Terms</th>
                <th style={{ padding: '10px 14px' }}>{isSale ? 'Customer / Party' : 'Vendor / Supplier'}</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Party Running Balance</th>
                <th style={{ padding: '10px 14px' }}>Note</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Bill Amount</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>Photo</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>Cross-Check</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredBills.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
                    Is date par koi {isSale ? 'Sales Bill' : 'Vendor Bill'} enter nahi hua.
                  </td>
                </tr>
              ) : (
                filteredBills.map((b) => {
                  const isReturn = b.bill_category.endsWith('_return')
                  const linkedParty = b.party_id ? partyByIdMap.get(Number(b.party_id)) : null
                  const partyBalBadge = linkedParty ? formatBalanceBadge(linkedParty.net_balance) : null
                  return (
                    <tr key={b.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.83rem' }}>
                      <td style={{ padding: '10px 14px', fontWeight: 700 }}>
                        #{b.bill_number}
                        {isReturn && (
                          <span style={{ marginLeft: 6, fontSize: '0.66rem', background: 'rgba(239,68,68,0.14)', color: 'var(--red)', padding: '2px 6px', borderRadius: 4 }}>
                            RETURN
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            style={{
                              padding: '3px 9px',
                              borderRadius: 12,
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              background: b.payment_terms === 'cash' ? 'rgba(34,197,94,0.14)' : 'rgba(245,158,11,0.15)',
                              color: b.payment_terms === 'cash' ? 'var(--green)' : '#f59e0b'
                            }}
                          >
                            {b.payment_terms === 'cash' ? '💵 CASH' : '📒 CREDIT'}
                          </span>
                          {!isDayClosed && b.party_id && b.payment_terms === 'cash' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleQuickSwitchTerms(b, 'credit')}
                              title="Is bill ko Party ke Credit Khata / Running Balance mein add karein"
                              style={{ padding: '2px 7px', fontSize: '0.68rem', color: '#f59e0b', borderColor: 'rgba(245,158,11,0.4)' }}
                            >
                              ⇄ Shift to Credit
                            </button>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '10px 14px', fontWeight: 600 }}>
                        {b.party_name}
                        {b.party_city ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({b.party_city})</span> : null}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        {partyBalBadge ? (
                          <span
                            style={{
                              padding: '3px 9px',
                              borderRadius: 8,
                              fontSize: '0.75rem',
                              fontWeight: 800,
                              background: partyBalBadge.bg,
                              color: partyBalBadge.color,
                              border: `1px solid ${partyBalBadge.border}`
                            }}
                          >
                            {partyBalBadge.text}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Walk-in</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                        {b.notes || '—'}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800 }}>
                        {fmtRs(b.total_amount)}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                        {b.photo_url ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => onPreviewPhoto(b.photo_url, `Bill #${b.bill_number} — ${b.party_name}`)}
                          >
                            🖼️ View
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => isAdmin && handleToggleVerify(b)}
                          disabled={!isAdmin}
                          title={isAdmin ? 'Click to toggle Verified' : 'Verified by Admin'}
                          style={{
                            border: 'none',
                            borderRadius: 12,
                            padding: '3px 9px',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            cursor: isAdmin ? 'pointer' : 'default',
                            background: b.is_verified ? 'rgba(34,197,94,0.15)' : 'var(--bg-elevated)',
                            color: b.is_verified ? 'var(--green)' : 'var(--text-muted)'
                          }}
                        >
                          {b.is_verified ? '✅ Verified' : '⏳ Pending'}
                        </button>
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        {!isDayClosed && (
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setEditingBill({ ...b })}
                            >
                              ✏️
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDelete(b)}
                            >
                              🗑️
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Bill Modal */}
      {editingBill && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.72)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16
          }}
        >
          <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 480 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>✏️ Edit Bill #{editingBill.bill_number}</h3>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditingBill(null)}>✕</button>
            </div>
            <form onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Bill Date</label>
                  <input
                    type="date"
                    className="form-input"
                    value={editingBill.bill_date}
                    onChange={(e) => setEditingBill({ ...editingBill, bill_date: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="form-label">Bill #</label>
                  <input
                    className="form-input"
                    value={editingBill.bill_number}
                    onChange={(e) => setEditingBill({ ...editingBill, bill_number: e.target.value })}
                    required
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Terms</label>
                  <select
                    className="form-select"
                    value={editingBill.payment_terms}
                    onChange={(e) => setEditingBill({ ...editingBill, payment_terms: e.target.value })}
                  >
                    <option value="cash">💵 Cash</option>
                    <option value="credit">📒 Credit</option>
                  </select>
                </div>
                <div>
                  <label className="form-label">Amount (Rs)</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    className="form-input"
                    value={editingBill.total_amount}
                    onChange={(e) => setEditingBill({ ...editingBill, total_amount: e.target.value })}
                    required
                  />
                </div>
              </div>

              <div>
                <label className="form-label">Party {editingBill.payment_terms === 'credit' ? '*' : '(Optional)'}</label>
                <select
                  className="form-select"
                  value={editingBill.party_id || ''}
                  onChange={(e) => setEditingBill({ ...editingBill, party_id: e.target.value ? Number(e.target.value) : null })}
                  required={editingBill.payment_terms === 'credit'}
                >
                  <option value="">— Walk-in Cash —</option>
                  {eligibleParties.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} {p.city ? `(${p.city})` : ''}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label">Notes</label>
                <input
                  className="form-input"
                  value={editingBill.notes || ''}
                  onChange={(e) => setEditingBill({ ...editingBill, notes: e.target.value })}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setEditingBill(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={saving}>
                  {saving ? 'Saving...' : '💾 Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
