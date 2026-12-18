import React, { useState, useEffect, useMemo, useRef } from 'react'
import {
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  wsFetch,
  compressImageToBase64,
  uploadCompressedPhoto,
  incrementBillNumberHint,
  shareBillOnWhatsApp,
  matchesSmartSearch
} from './wholesaleHelpers'
import WholesaleBulkAiScanModal, { WholesaleMathBreakdownModal } from './WholesaleBulkAiScanModal'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import WholesaleSessionBar from './WholesaleSessionBar'

export default function WholesaleBillsSection({
  mode = 'sale', // 'sale' | 'purchase'
  selectedDate,
  isDayClosed,
  isAdmin,
  isSuperAdmin = false,
  token,
  addToast,
  bills = [],
  parties = [],
  sequenceCheck = null,
  aiReady = false,
  onRefresh,
  onOpenNewParty,
  onPreviewPhoto,
  externalVerifyJump = null
}) {
  const isSale = mode === 'sale'
  const billNoRef = useRef(null)
  const fileInputRef = useRef(null)
  const aiScanInputRef = useRef(null)

  const [billNumber, setBillNumber] = useState('')
  const [billDateOverride, setBillDateOverride] = useState('')
  const [billCategory, setBillCategory] = useState(isSale ? 'sale' : 'purchase')
  const [paymentTerms, setPaymentTerms] = useState(isSale ? 'cash' : 'credit')
  const [partyId, setPartyId] = useState('')
  const [walkinName, setWalkinName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [amount, setAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [photoUrl, setPhotoUrl] = useState('')
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [scanningAi, setScanningAi] = useState(false)
  const [aiScanResult, setAiScanResult] = useState(null)
  const draftStorageKey = `trace_ws_ai_draft_${isSale ? 'sale' : 'purchase'}`
  const openSessionKey = `trace_ws_bulk_ai_open_${isSale ? 'sale' : 'purchase'}`
  const readLocalDraftCount = () => {
    try {
      const raw = localStorage.getItem(draftStorageKey)
      if (!raw) return 0
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed?.rows) ? parsed.rows.length : 0
    } catch (_) {
      return 0
    }
  }
  const [showBulkAiModal, setShowBulkAiModal] = useState(() => {
    try { return sessionStorage.getItem(openSessionKey) === '1' } catch (_) { return false }
  })
  const [bulkDraftCount, setBulkDraftCount] = useState(() => readLocalDraftCount())
  useEffect(() => {
    try {
      if (showBulkAiModal) sessionStorage.setItem(openSessionKey, '1')
      else sessionStorage.removeItem(openSessionKey)
    } catch (_) {}
    setBulkDraftCount(readLocalDraftCount())
  }, [showBulkAiModal, openSessionKey])
  const [singleBreakdown, setSingleBreakdown] = useState(null)
  const [saving, setSaving] = useState(false)

  const [termsFilter, setTermsFilter] = useState('all')
  const [partyFilter, setPartyFilter] = useState('all')
  const [verifyFilter, setVerifyFilter] = useState('all')
  const [photoFilter, setPhotoFilter] = useState('all')
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (isSale && externalVerifyJump?.filter) {
      setVerifyFilter(externalVerifyJump.filter)
      setTermsFilter('all')
      setPartyFilter('all')
      setPhotoFilter('all')
      setSearch('')
    }
  }, [isSale, externalVerifyJump])
  const [editingBill, setEditingBill] = useState(null)
  const [viewingItemsBill, setViewingItemsBill] = useState(null)

  const eligibleParties = useMemo(() => {
    return parties.filter((p) =>
      isSale
        ? p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both'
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

  const filteredBills = useMemo(() => {
    return bills.filter((b) => {
      const catMatch = isSale
        ? b.bill_category === 'sale' || b.bill_category === 'sale_return'
        : b.bill_category === 'purchase' || b.bill_category === 'purchase_return'
      if (!catMatch) return false
      const isVoid = Number(b.is_void) === 1
      const isHold = Number(b.is_hold) === 1 && !isVoid
      if (termsFilter === 'void' && !isVoid) return false
      if (termsFilter === 'hold' && !isHold) return false
      if (termsFilter === 'cash' && (isVoid || isHold || b.payment_terms !== 'cash')) return false
      if (termsFilter === 'credit' && (isVoid || isHold || b.payment_terms !== 'credit')) return false
      if (partyFilter !== 'all' && String(b.party_id || '') !== partyFilter) return false
      if (isSale) {
        const isVer = Boolean(b.is_verified || b.verified_by)
        if (verifyFilter === 'verified' && !isVer) return false
        if (verifyFilter === 'pending' && isVer) return false
      }
      if (photoFilter === 'with' && !b.photo_url) return false
      if (photoFilter === 'without' && b.photo_url) return false
      if (search.trim()) {
        return matchesSmartSearch([b.bill_number, b.party_name, b.party_city, b.party_phone, b.notes], search)
      }
      return true
    })
  }, [bills, isSale, termsFilter, partyFilter, verifyFilter, photoFilter, search])

  const totals = useMemo(() => {
    let cashTotal = 0
    let creditTotal = 0
    let returnTotal = 0
    let cashCount = 0
    let creditCount = 0
    let voidCount = 0
    for (const b of filteredBills) {
      if (Number(b.is_void) === 1) {
        voidCount += 1
        continue
      }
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
    return { cashTotal, creditTotal, returnTotal, cashCount, creditCount, voidCount }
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

  const handleAiScanFile = async (file) => {
    if (!file) return
    setScanningAi(true)
    setAiScanResult(null)
    try {
      const b64 = await compressImageToBase64(file, 1400, 0.8)
      const res = await wsFetch('/bills/ai-scan', {
        method: 'POST',
        token,
        body: { image_base64: b64, mode }
      })
      const { photo_url, math_check, suggested_bill } = res.data || {}
      if (photo_url) setPhotoUrl(photo_url)
      if (suggested_bill) {
        if (suggested_bill.bill_number) setBillNumber(suggested_bill.bill_number)
        setBillDateOverride(suggested_bill.bill_date || '')
        if (suggested_bill.payment_terms) setPaymentTerms(suggested_bill.payment_terms)
        if (suggested_bill.party_id) {
          setPartyId(String(suggested_bill.party_id))
          const matched = eligibleParties.find((x) => String(x.id) === String(suggested_bill.party_id))
          setCustomerPhone(suggested_bill.phone || matched?.phone || '')
        } else {
          setPartyId('')
          if (suggested_bill.party_name_raw) {
            setWalkinName(suggested_bill.party_name_raw)
          }
          if (suggested_bill.phone) setCustomerPhone(suggested_bill.phone)
        }
        if (suggested_bill.total_amount > 0) setAmount(String(suggested_bill.total_amount))
        if (suggested_bill.notes) setNotes(suggested_bill.notes)
      }
      setAiScanResult({ math_check, suggested_bill })
      if (math_check?.math_ok) {
        addToast('🤖 Bill scan & math cross-check 100% verified!', 'success')
      } else {
        addToast('⚠️ AI scan complete — calculation ya party zaroor check karein', 'info')
      }
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setScanningAi(false)
    }
  }

  const handlePaste = (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (file) {
          if (aiReady && !isDayClosed && !editingBill) handleAiScanFile(file)
          else handlePhotoFile(file)
        }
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
          bill_date: billDateOverride || selectedDate,
          bill_number: billNumber.trim(),
          bill_category: billCategory,
          payment_terms: paymentTerms,
          party_id: partyId ? Number(partyId) : null,
          party_snapshot_name: !partyId ? walkinName.trim() : '',
          ai_raw_name: (aiScanResult?.suggested_bill?.party_name_raw || '').trim(),
          customer_phone: customerPhone.trim(),
          update_party_phone: true,
          line_items: Array.isArray(aiScanResult?.math_check?.line_checks) ? aiScanResult.math_check.line_checks : [],
          total_amount: Number(amount),
          paid_cash: paymentTerms === 'cash' ? (Number(aiScanResult?.math_check?.cash_paid_detected) || 0) : 0,
          paid_online: paymentTerms === 'cash' ? (Number(aiScanResult?.math_check?.online_paid_detected) || 0) : 0,
          paid_online_ref: paymentTerms === 'cash' ? (aiScanResult?.math_check?.online_ref_detected || '') : '',
          photo_url: photoUrl,
          notes: notes.trim()
        }
      })
      addToast(`✅ Bill #${billNumber.trim()} save ho gaya`, 'success')
      const nextHint = incrementBillNumberHint(billNumber)
      setBillNumber(nextHint)
      setBillDateOverride('')
      setAmount('')
      setNotes('')
      setPhotoUrl('')
      setAiScanResult(null)
      if (paymentTerms === 'cash' && !partyId) {
        setWalkinName('')
        setCustomerPhone('')
      }
      await onRefresh()
      if (billNoRef.current) billNoRef.current.focus()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleQuickRecordVoid = async (missingNo) => {
    const targetNo = missingNo || billNumber.trim()
    if (!targetNo) return addToast('Void mark karne ke liye pehle Bill # likhein', 'error')
    if (!window.confirm(`Kya physical Bill #${targetNo} cancelled / void hai? (Rs. 0 ke sath serial complete ho jayega)`)) return
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: selectedDate,
          bill_number: targetNo,
          bill_category: isSale ? 'sale' : 'purchase',
          payment_terms: 'cash',
          total_amount: 0,
          is_void: 1,
          notes: 'Cancelled / Spoiled physical bill'
        }
      })
      addToast(`🚫 Bill #${targetNo} VOID / Cancelled record ho gaya`, 'success')
      if (!missingNo) setBillNumber(incrementBillNumberHint(targetNo))
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleToggleVoid = async (bill) => {
    const actionLabel = Number(bill.is_void) ? 'Active restore' : 'VOID / Cancelled mark'
    if (!window.confirm(`Kya aap Bill #${bill.bill_number} ko ${actionLabel} karna chahte hain?`)) return
    try {
      await wsFetch(`/bills/${bill.id}/void`, { method: 'PUT', token })
      addToast('Bill status update ho gaya', 'success')
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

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
      {/* Hybrid Refresh-Safe Sales Recording Session Timer (Staff, Manager & Super Admin) */}
      {isSale && (
        <WholesaleSessionBar
          workDate={selectedDate}
          sessionType="sales"
          token={token}
          addToast={addToast}
          isDayClosed={isDayClosed}
          refreshSignal={bills.length}
        />
      )}

      {/* Bill Book Sequence Gap & Duplicate Detector Banner (Sales Bills Only) */}
      {isSale && sequenceCheck && sequenceCheck.total_sale_bills > 0 && (
        <div
          style={{
            background: sequenceCheck.has_issues ? 'rgba(239, 68, 68, 0.09)' : 'rgba(34, 197, 94, 0.08)',
            border: `1px solid ${sequenceCheck.has_issues ? 'rgba(239, 68, 68, 0.35)' : 'rgba(34, 197, 94, 0.28)'}`,
            borderRadius: 'var(--radius)',
            padding: '12px 16px',
            marginBottom: 14
          }}
        >
          {!sequenceCheck.has_issues ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: '0.82rem' }}>
              <span style={{ color: 'var(--green)', fontWeight: 700 }}>
                ✅ Bill Book Serial Sequence Complete:{' '}
                {sequenceCheck.series_ranges.map((r) => `#${r.min} → #${r.max} (${r.count} bills)`).join('  |  ')}
                {sequenceCheck.void_count > 0 ? ` • 🚫 ${sequenceCheck.void_count} Void` : ''}
              </span>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Zero Missing • Zero Duplicate Bills</span>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--red)' }}>
                🚨 Physical Bill Book Sequence Cross-Check Alert!
              </div>

              {sequenceCheck.missing_numbers?.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.79rem' }}>
                  <span style={{ fontWeight: 700, color: '#f59e0b' }}>
                    ⚠️ Missing Serial ({sequenceCheck.missing_numbers.length}):
                  </span>
                  {sequenceCheck.missing_numbers.slice(0, 20).map((mNo) => (
                    <span
                      key={mNo}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        background: 'var(--bg-elevated)',
                        border: '1px solid rgba(245, 158, 11, 0.4)',
                        borderRadius: 8,
                        padding: '2px 8px'
                      }}
                    >
                      <strong
                        onClick={() => { setBillNumber(mNo); billNoRef.current?.focus() }}
                        style={{ cursor: 'pointer', color: '#f59e0b' }}
                        title="Click to enter this missing bill #"
                      >
                        #{mNo}
                      </strong>
                      {!isDayClosed && (
                        <button
                          type="button"
                          onClick={() => handleQuickRecordVoid(mNo)}
                          title={`Mark Bill #${mNo} as Cancelled/Void in physical bill book`}
                          style={{
                            border: 'none', background: 'rgba(239,68,68,0.15)', color: 'var(--red)',
                            borderRadius: 4, padding: '1px 5px', fontSize: '0.66rem', fontWeight: 700, cursor: 'pointer'
                          }}
                        >
                          Void
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}

              {sequenceCheck.duplicates?.length > 0 && (
                <div style={{ fontSize: '0.79rem', color: 'var(--red)', fontWeight: 700 }}>
                  🔁 Duplicate Bill # (Isi Date Par 2 Dafa Enter Hua): {sequenceCheck.duplicates.map((d) => `#${d}`).join(', ')}
                </div>
              )}

              {sequenceCheck.cross_date_duplicates?.length > 0 && (
                <div style={{ fontSize: '0.78rem', color: '#f97316', fontWeight: 600 }}>
                  ⚠️ Purani Date Par Pehle Se Maujood Bill #:{' '}
                  {sequenceCheck.cross_date_duplicates.map((c) => `#${c.bill_number} (${fmtDate(c.other_date)})`).join(', ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Summary Strip (Amounts for Super Admin Only; Counts Only for CS/Operator) */}
      {isSuperAdmin ? (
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
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>
              🧾 NET TOTAL ({filteredBills.length - totals.voidCount} Active{totals.voidCount > 0 ? ` • ${totals.voidCount} Void` : ''})
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>
              {fmtRs(totals.cashTotal + totals.creditTotal - totals.returnTotal)}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', fontSize: '0.78rem' }}>
          {isSale && (
            <span style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 12px', fontWeight: 700 }}>
              💵 Cash Bills: <strong style={{ color: 'var(--green)' }}>{totals.cashCount}</strong>
            </span>
          )}
          <span style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 12px', fontWeight: 700 }}>
            📒 Credit Bills: <strong style={{ color: '#f59e0b' }}>{totals.creditCount}</strong>
          </span>
          {totals.voidCount > 0 && (
            <span style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 12px', fontWeight: 700, color: 'var(--red)' }}>
              🚫 Void: {totals.voidCount}
            </span>
          )}
        </div>
      )}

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

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                ref={aiScanInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handleAiScanFile(f)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const retCat = isSale ? 'sale_return' : 'purchase_return'
                  const normCat = isSale ? 'sale' : 'purchase'
                  if (billCategory === retCat) {
                    setBillCategory(normCat)
                  } else {
                    setBillCategory(retCat)
                    setPaymentTerms('credit')
                  }
                }}
                style={{
                  borderColor: billCategory.endsWith('_return') ? '#e11d48' : 'rgba(225,29,72,0.45)',
                  background: billCategory.endsWith('_return') ? '#e11d48' : 'rgba(225,29,72,0.1)',
                  color: billCategory.endsWith('_return') ? '#fff' : '#e11d48',
                  fontWeight: 800
                }}
                title="Maal Wapsi / Return Bill Mode toggle karein"
              >
                {billCategory.endsWith('_return') ? '↩️ Return Mode ON' : `↩️ Add ${isSale ? 'Sale' : 'Vendor'} Return`}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => aiScanInputRef.current?.click()}
                disabled={scanningAi}
                style={{
                  background: aiReady ? 'linear-gradient(135deg, #6366f1, #8b5cf6)' : 'var(--bg-elevated)',
                  borderColor: aiReady ? '#6366f1' : 'var(--border)',
                  color: aiReady ? '#fff' : 'var(--text-muted)'
                }}
                title={aiReady ? 'Handwritten bill photo scan karke Party, Amount, aur Math auto-verify karein' : 'Super Admin top par "⚙️ Setup AI Key" se Gemini Key lagayein'}
              >
                {scanningAi ? '🤖 Scanning Bill...' : '🤖 AI Scan Bill'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (!aiReady) return addToast('Pehle top bar se Gemini AI Key setup karein', 'error')
                  setShowBulkAiModal(true)
                }}
                style={{
                  borderColor: aiReady ? 'rgba(99,102,241,0.45)' : 'var(--border)',
                  color: aiReady ? '#818cf8' : 'var(--text-muted)'
                }}
                title="10–20 bill photos ek sath scan aur approve karein"
              >
                📚 Bulk AI Scan {bulkDraftCount > 0 ? `(Resume ${bulkDraftCount})` : '(10+)'}
              </button>
              {isSale && billNumber.trim() && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleQuickRecordVoid()}
                  style={{ color: 'var(--red)' }}
                >
                  🚫 Mark #{billNumber.trim()} Void
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenNewParty(
                  isSale ? (paymentTerms === 'cash' ? 'cash_customer' : 'customer') : 'vendor',
                  { name: walkinName.trim(), phone: customerPhone.trim() }
                )}
              >
                ➕ New {isSale ? (paymentTerms === 'cash' ? 'Cash Customer' : 'Customer') : 'Vendor'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12, alignItems: 'end' }}>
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
                    {selectedPartyObj.phone ? `📞 ${selectedPartyObj.phone} • ` : ''}Running Bal: {formatBalanceBadge(selectedPartyObj.net_balance).text}
                    {paymentTerms === 'credit' && Number(amount) > 0 && projectedBalance !== null && (
                      <span style={{ marginLeft: 6, color: 'var(--brand)' }}>
                        → New: {formatBalanceBadge(projectedBalance).text}
                      </span>
                    )}
                  </span>
                )}
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <WholesalePartySearchSelect
                  parties={eligibleParties}
                  value={partyId}
                  style={{ flex: '1 1 180px', minWidth: 165 }}
                  emptyLabel={paymentTerms === 'cash' ? '— Select Cash Customer (or New) —' : `— Select ${isSale ? 'Customer' : 'Vendor'} —`}
                  onChange={(val) => {
                    const prevParty = eligibleParties.find((x) => String(x.id) === String(partyId))
                    setPartyId(val)
                    if (val) {
                      const chosen = eligibleParties.find((x) => String(x.id) === String(val))
                      setPaymentTerms(chosen?.party_type === 'cash_customer' ? 'cash' : 'credit')
                      if (chosen?.phone) {
                        setCustomerPhone(chosen.phone)
                      } else if (prevParty?.phone && customerPhone === prevParty.phone) {
                        setCustomerPhone('')
                      }
                    } else if (prevParty?.phone && customerPhone === prevParty.phone) {
                      setCustomerPhone('')
                    }
                  }}
                />
                {paymentTerms === 'cash' && !partyId && (
                  <>
                    <input
                      className="form-input"
                      placeholder="Cash Customer name"
                      value={walkinName}
                      onChange={(e) => setWalkinName(e.target.value)}
                      style={{ flex: '1 1 120px', minWidth: 110 }}
                    />
                    <input
                      className="form-input"
                      placeholder="📞 Phone (opt)"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      style={{ flex: '1 1 110px', minWidth: 105 }}
                    />
                  </>
                )}
              </div>
              {paymentTerms === 'cash' && !partyId && walkinName.trim() && (
                <div style={{ marginTop: 6, fontSize: '0.73rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#f59e0b' }}>💡 "{walkinName.trim()}" ka Cash Profile banayein taake iski Worth track ho:</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '2px 8px', fontSize: '0.7rem', color: 'var(--green)', borderColor: 'rgba(34,197,94,0.4)' }}
                    onClick={() => onOpenNewParty('cash_customer', { name: walkinName.trim(), phone: customerPhone.trim() })}
                  >
                    ➕ Save as Cash Customer
                  </button>
                </div>
              )}
              {paymentTerms === 'cash' && partyId && selectedPartyObj?.party_type !== 'cash_customer' && (
                <div style={{ marginTop: 6, fontSize: '0.73rem', color: '#f59e0b', fontWeight: 600 }}>
                  ⚠️ Note: "💵 Cash" bill naqad paid hota hai is liye Party ke Running Balance mein add nahi hoga. Khate mein add karne ke liye "📒 Credit" select karein.
                </div>
              )}
            </div>

            {/* Total Amount */}
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', color: billCategory.endsWith('_return') ? '#e11d48' : undefined }}>
                {billCategory.endsWith('_return') ? '↩️ Return / Wapsi Amount (Rs) *' : 'Total Amount (Rs) *'}
              </label>
              <input
                type="number"
                min="1"
                step="any"
                className="form-input"
                placeholder="e.g. 24500"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                style={{ borderColor: billCategory.endsWith('_return') ? 'rgba(225,29,72,0.55)' : undefined }}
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
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  whiteSpace: 'nowrap',
                  background: billCategory.endsWith('_return') ? '#e11d48' : undefined,
                  borderColor: billCategory.endsWith('_return') ? '#e11d48' : undefined
                }}
              >
                {saving ? 'Saving...' : billCategory.endsWith('_return') ? '↩️ Save Return' : '➕ Save Bill'}
              </button>
            </div>
          </div>

          {/* AI Scan & Calculation Cross-Check Result Banner */}
          {aiScanResult && (
            <div
              style={{
                marginTop: 12,
                padding: '10px 14px',
                borderRadius: 8,
                background: aiScanResult.math_check?.math_ok ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                border: `1px solid ${aiScanResult.math_check?.math_ok ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)'}`,
                fontSize: '0.8rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8
              }}
            >
              <div>
                <div style={{ fontWeight: 800, color: aiScanResult.math_check?.math_ok ? 'var(--green)' : 'var(--red)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>{aiScanResult.math_check?.math_summary}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSingleBreakdown({
                      bill_number: billNumber,
                      bill_date: billDateOverride || aiScanResult.suggested_bill?.bill_date || selectedDate,
                      detected_date: aiScanResult.suggested_bill?.bill_date || '',
                      payment_terms: paymentTerms,
                      party_id: partyId,
                      party_name_raw: aiScanResult.suggested_bill?.party_name_raw || walkinName,
                      phone: customerPhone || aiScanResult.suggested_bill?.phone || '',
                      notes: notes,
                      party_label: aiScanResult.suggested_bill?.matched_party_name || aiScanResult.suggested_bill?.party_name_raw || 'Walk-in Cash',
                      photo_url: photoUrl,
                      math_check: aiScanResult.math_check
                    })}
                  >
                    🔍 Review & Edit Bill
                  </button>
                </div>
                <div style={{ color: 'var(--text-secondary)', fontSize: '0.75rem', marginTop: 3 }}>
                  Party Read: <strong>{aiScanResult.suggested_bill?.party_name_raw || '—'}</strong>
                  {aiScanResult.suggested_bill?.matched_party_name
                    ? ` → Matched: ✅ ${aiScanResult.suggested_bill.matched_party_name}`
                    : ' (⚠️ DB mein exact match nahi mili — dropdown se select karein ya "+ New" banayein)'}
                  {aiScanResult.suggested_bill?.bill_date ? ` • Parchi Date: ${fmtDate(aiScanResult.suggested_bill.bill_date)}` : ''}
                </div>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAiScanResult(null)}>✕ Dismiss</button>
            </div>
          )}
        </form>
      )}

      {/* Filter & Search Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {[
            { id: 'all', label: `All (${filteredBills.length})` },
            { id: 'cash', label: '💵 Cash Only' },
            { id: 'credit', label: '📒 Credit / Khata Only' },
            { id: 'hold', label: '⏳ Hold / Pending' },
            { id: 'void', label: '🚫 Void / Cancelled' }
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

          <WholesalePartySearchSelect
            parties={parties}
            value={partyFilter === 'all' ? '' : partyFilter}
            onChange={(val) => setPartyFilter(val || 'all')}
            emptyLabel="👤 All Parties"
            placeholder="Filter party (name/city)..."
            allowEmpty
            compact
            showBalance={false}
            style={{ flex: '0 1 200px', minWidth: 165, maxWidth: 230 }}
          />

          {isSale && (
            <select className="form-input" value={verifyFilter} onChange={(e) => setVerifyFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
              <option value="all">📋 All Status</option>
              <option value="verified">✅ Verified</option>
              <option value="pending">⏳ Pending</option>
            </select>
          )}

          <select className="form-input" value={photoFilter} onChange={(e) => setPhotoFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">🖼️ All Photos</option>
            <option value="with">📸 With Photo</option>
            <option value="without">⚠️ No Photo</option>
          </select>
        </div>

        <input
          className="form-input"
          placeholder="🔍 Search Bill #, Party, Note..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ maxWidth: 240 }}
        />
      </div>

      {isSale && verifyFilter === 'pending' && (
        <div
          style={{
            marginBottom: 10,
            padding: '8px 12px',
            borderRadius: 10,
            background: 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.42)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: '0.8rem'
          }}
        >
          <span style={{ fontWeight: 700, color: '#d97706' }}>
            ⏳ Sirf Unverified Sale Bills dikh rahe hain ({filtered.length}) — direct verify ya edit kar sakte hain
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setVerifyFilter('all')}
            style={{ fontSize: '0.72rem', fontWeight: 700 }}
          >
            Show All Bills
          </button>
        </div>
      )}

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
                {isSale && <th style={{ padding: '10px 14px', textAlign: 'center' }}>Cross-Check</th>}
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredBills.length === 0 ? (
                <tr>
                  <td colSpan={isSale ? 9 : 8} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
                    Is date par koi {isSale ? 'Sales Bill' : 'Vendor Bill'} enter nahi hua.
                  </td>
                </tr>
              ) : (
                filteredBills.map((b) => {
                  const isReturn = b.bill_category.endsWith('_return')
                  const isVoid = Number(b.is_void) === 1
                  const isDup = sequenceCheck?.duplicates?.includes(String(b.bill_number || '').trim().toUpperCase())
                  const linkedParty = b.party_id ? partyByIdMap.get(Number(b.party_id)) : null
                  const partyBalBadge = linkedParty ? formatBalanceBadge(linkedParty.net_balance) : null
                  return (
                    <tr
                      key={b.id}
                      style={{
                        borderTop: '1px solid var(--border)',
                        fontSize: '0.83rem',
                        opacity: isVoid ? 0.58 : 1
                      }}
                    >
                      <td style={{ padding: '10px 14px', fontWeight: 700, textDecoration: isVoid ? 'line-through' : 'none' }}>
                        <div>
                          #{b.bill_number}
                          {isDup && (
                            <span style={{ marginLeft: 6, fontSize: '0.65rem', background: 'rgba(239,68,68,0.18)', color: 'var(--red)', padding: '2px 5px', borderRadius: 4 }}>
                              DUP
                            </span>
                          )}
                          {isReturn && !isVoid && (
                            <span style={{ marginLeft: 6, fontSize: '0.66rem', background: 'rgba(239,68,68,0.14)', color: 'var(--red)', padding: '2px 6px', borderRadius: 4 }}>
                              RETURN
                            </span>
                          )}
                        </div>
                        {Array.isArray(b.line_items) && b.line_items.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setViewingItemsBill(b)}
                            style={{
                              marginTop: 4,
                              padding: '1px 7px',
                              fontSize: '0.66rem',
                              fontWeight: 700,
                              borderRadius: 5,
                              border: '1px solid rgba(99,102,241,0.35)',
                              background: 'rgba(99,102,241,0.1)',
                              color: '#6366f1',
                              cursor: 'pointer'
                            }}
                            title="Click kar ke bill ke saved items aur rates dekhein"
                          >
                            🧾 {b.line_items.length} Items
                          </button>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {isVoid ? (
                          <span style={{ padding: '3px 9px', borderRadius: 12, fontSize: '0.7rem', fontWeight: 800, background: 'rgba(239,68,68,0.16)', color: 'var(--red)' }}>
                            🚫 VOID / CANCELLED
                          </span>
                        ) : Number(b.is_hold) === 1 ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ padding: '3px 9px', borderRadius: 12, fontSize: '0.7rem', fontWeight: 800, background: 'rgba(245,158,11,0.18)', color: '#d97706' }}>
                              ⏳ HOLD / PENDING
                            </span>
                          </div>
                        ) : (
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
                        )}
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
                        {isVoid ? 'Rs. 0 (Void)' : fmtRs(b.total_amount)}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                        {b.photo_url ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => onPreviewPhoto(b.photo_url, `Bill #${b.bill_number} — ${b.party_name}`, b.all_photos, { bill: b, isDayClosed })}
                            title="Bill image dekhein, update karein ya extra page add karein"
                          >
                            🖼️ View{b.all_photos?.length > 1 ? ` (${b.all_photos.length})` : ''}
                          </button>
                        ) : !isVoid ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => onPreviewPhoto('', `Bill #${b.bill_number} — ${b.party_name}`, [], { bill: b, isDayClosed })}
                            title="Bill parchi image attach karein"
                            style={{ fontSize: '0.72rem', color: 'var(--brand)', borderColor: 'rgba(99,102,241,0.35)' }}
                          >
                            📷 + Photo
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>—</span>
                        )}
                      </td>
                      {isSale && (
                        <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => isSuperAdmin && handleToggleVerify(b)}
                            disabled={!isSuperAdmin}
                            title={isSuperAdmin ? 'Click to toggle Verified' : 'Super Admin Verification Only'}
                            style={{
                              border: 'none',
                              borderRadius: 12,
                              padding: '3px 9px',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              cursor: isSuperAdmin ? 'pointer' : 'default',
                              background: b.is_verified ? 'rgba(34,197,94,0.15)' : 'var(--bg-elevated)',
                              color: b.is_verified ? 'var(--green)' : 'var(--text-muted)'
                            }}
                          >
                            {b.is_verified ? '✅ Verified' : '⏳ Pending'}
                          </button>
                        </td>
                      )}
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
                          {!isVoid && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => shareBillOnWhatsApp(b, addToast)}
                              title="Customer ko Bill details & photo WhatsApp par bhejein"
                              style={{ color: '#22c55e', borderColor: 'rgba(34,197,94,0.4)' }}
                            >
                              📲 WA
                            </button>
                          )}
                          {!isDayClosed && (
                            <>
                              {!isVoid && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setEditingBill({ ...b })}
                                  title="Edit Bill"
                                >
                                  ✏️
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleToggleVoid(b)}
                              title={isVoid ? 'Restore Bill' : 'Mark Cancelled / Void'}
                            >
                              {isVoid ? '♻️' : '🚫'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDelete(b)}
                              title="Delete Bill"
                            >
                              🗑️
                            </button>
                          </>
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
                  <label className="form-label">Entry Type</label>
                  <select
                    className="form-select"
                    value={editingBill.bill_category || (isSale ? 'sale' : 'purchase')}
                    onChange={(e) => {
                      const nextCat = e.target.value
                      setEditingBill({
                        ...editingBill,
                        bill_category: nextCat,
                        ...(nextCat.endsWith('_return') ? { payment_terms: 'credit' } : {})
                      })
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

      {/* Bulk AI Scan & Review Queue Modal */}
      {showBulkAiModal && (
        <WholesaleBulkAiScanModal
          mode={mode}
          selectedDate={selectedDate}
          parties={parties}
          existingBills={bills}
          token={token}
          addToast={addToast}
          onClose={() => setShowBulkAiModal(false)}
          onSavedAny={onRefresh}
          onOpenNewParty={onOpenNewParty}
          onPreviewPhoto={onPreviewPhoto}
        />
      )}

      {singleBreakdown && (
        <WholesaleMathBreakdownModal
          data={singleBreakdown}
          parties={parties}
          isSale={isSale}
          onClose={() => setSingleBreakdown(null)}
          onOpenNewParty={onOpenNewParty}
          onApplyCorrection={(updatedMc, newTotal, headerFields) => {
            if (headerFields.bill_number) setBillNumber(headerFields.bill_number)
            if (headerFields.bill_date) setBillDateOverride(headerFields.bill_date)
            if (headerFields.payment_terms) setPaymentTerms(headerFields.payment_terms)
            if (headerFields.party_id) {
              setPartyId(String(headerFields.party_id))
            } else {
              setPartyId('')
              if (headerFields.party_name_raw) setWalkinName(headerFields.party_name_raw)
            }
            if (headerFields.phone !== undefined) setCustomerPhone(headerFields.phone)
            if (headerFields.photo_url !== undefined) setPhotoUrl(headerFields.photo_url)
            setNotes(headerFields.notes || '')
            setAmount(String(newTotal))
            setAiScanResult((prev) => (prev ? { ...prev, math_check: updatedMc } : prev))
            addToast(`✅ Bill #${headerFields.bill_number || billNumber} ki corrections apply ho gayin!`, 'success')
          }}
        />
      )}

      {/* Saved Line-Items Modal */}
      {viewingItemsBill && (
        <div
          onClick={() => setViewingItemsBill(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1250, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 680, maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          >
            <div style={{ padding: '14px 18px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '0.98rem' }}>
                  🧾 Bill #{viewingItemsBill.bill_number} — {viewingItemsBill.party_name}
                </h3>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: 2 }}>
                  Date: {fmtDate(viewingItemsBill.bill_date)} • Total: <strong>{fmtRs(viewingItemsBill.total_amount)}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    onPreviewPhoto(
                      viewingItemsBill.photo_url || '',
                      `Bill #${viewingItemsBill.bill_number}`,
                      viewingItemsBill.all_photos || [],
                      { bill: viewingItemsBill, isDayClosed }
                    )
                  }
                >
                  {viewingItemsBill.photo_url
                    ? `🖼️ ${viewingItemsBill.all_photos?.length > 1 ? `Photos (${viewingItemsBill.all_photos.length})` : 'Photo / Update'}`
                    : '📷 + Attach Photo'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewingItemsBill(null)}>✕ Close</button>
              </div>
            </div>
            <div style={{ overflowY: 'auto', padding: 16 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.71rem', textAlign: 'left' }}>
                    <th style={{ padding: '8px 10px' }}>#</th>
                    <th style={{ padding: '8px 10px' }}>Item / Description</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Qty</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Rate</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Formula Total</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Bill Likha</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewingItemsBill.line_items || []).map((it, idx) => (
                    <tr key={it.id || idx} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 10px', color: 'var(--text-muted)' }}>
                        {idx + 1}
                        {(it.page_no > 1 || (viewingItemsBill.all_photos?.length || 0) > 1) && (
                          <span style={{ marginLeft: 5, fontSize: '0.66rem', padding: '1px 4px', borderRadius: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', fontWeight: 700 }}>
                            P{it.page_no || 1}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '8px 10px', fontWeight: 600 }}>{it.label || '—'}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{it.qty ?? '—'}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{it.rate ? fmtRs(it.rate) : '—'}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700 }}>{fmtRs(it.expected_amount)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{fmtRs(it.written_amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
