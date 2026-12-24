import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { fmtRs, fmtDate, todayPktDate, shiftPktDate, wsFetch, uploadCompressedPhoto, compressImageToBase64 } from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { WholesaleMathBreakdownModal } from './WholesaleBulkAiScanModal'
import { PartyLedgerModal } from './WholesalePartiesTab'
import WholesaleDayCloseModal from './WholesaleDayCloseModal'
import { fmtDurationShort, fmtClockTime } from './WholesaleSessionBar'

export default function WholesaleBillBookTab({
  parties = [],
  selectedDate,
  token,
  addToast,
  onRefreshAll,
  onPreviewPhoto,
  onOpenDayBook = null,
  onOpenNewParty,
  isAdmin = false,
  isSuperAdmin = false
}) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [fromNo, setFromNo] = useState('')
  const [toNo, setToNo] = useState('')
  const [fromDate, setFromDate] = useState(() => shiftPktDate(todayPktDate(), -29))
  const [toDate, setToDate] = useState(() => todayPktDate())
  const [rangePreset, setRangePreset] = useState('30d') // '7d' | '30d' | 'month' | 'all' | 'custom_date' | 'series'
  const [viewLayout, setViewLayout] = useState('date') // 'date' | 'flat'
  const [dateSort, setDateSort] = useState('asc') // 'asc' = Oldest -> Newest (08/12 -> 09/12 -> 10/12), 'desc' = Newest -> Oldest
  const [statusFilter, setStatusFilter] = useState('all') // 'all' | 'hold' | 'missing' | 'void' | 'final' | 'duplicate'
  const [expandedTimingDate, setExpandedTimingDate] = useState('')
  const [finalizingBill, setFinalizingBill] = useState(null) // bill object
  const [finForm, setFinForm] = useState({
    bill_date: '',
    bill_category: 'sale',
    payment_terms: 'credit',
    party_id: '',
    total_amount: '',
    paid_cash: '',
    paid_online: '',
    paid_online_ref: '',
    notes: '',
    photo_url: ''
  })
  const [savingFin, setSavingFin] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [holdingGap, setHoldingGap] = useState(null) // { bill_no, party_id, notes }
  const [directEntry, setDirectEntry] = useState(null) // { bill_no, bill_date, payment_terms, party_id, party_name_raw, phone, total_amount, discount_amount, return_amount, paid_cash, paid_online, paid_online_ref, notes, photo_url }
  const [savingDirect, setSavingDirect] = useState(false)
  const [scanningDirectAi, setScanningDirectAi] = useState(false)
  const [editingBill, setEditingBill] = useState(null)
  const [ledgerPartyId, setLedgerPartyId] = useState(null)
  const [dayCloseTargetDate, setDayCloseTargetDate] = useState(null)
  const [verifyingDate, setVerifyingDate] = useState('')
  const [verifyingBillId, setVerifyingBillId] = useState(null)

  const loadTracker = useCallback(async (opts = {}) => {
    const mode = opts.mode || rangePreset
    const fNo = opts.fromNo !== undefined ? opts.fromNo : fromNo
    const tNo = opts.toNo !== undefined ? opts.toNo : toNo
    const fDate = opts.fromDate !== undefined ? opts.fromDate : fromDate
    const tDate = opts.toDate !== undefined ? opts.toDate : toDate

    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (mode === 'series') {
        if (fNo) qs.set('from', fNo)
        if (tNo) qs.set('to', tNo)
      } else if (mode === 'all') {
        qs.set('all_dates', '1')
      } else {
        if (fDate) qs.set('from_date', fDate)
        if (tDate) qs.set('to_date', tDate)
      }
      const res = await wsFetch(`/bill-book-tracker${qs.toString() ? `?${qs.toString()}` : ''}`, { token })
      setData(res.data)
      if (res.data?.range?.from) setFromNo(String(res.data.range.from))
      if (res.data?.range?.to) setToNo(String(res.data.range.to))
      if (mode !== 'series' && mode !== 'all' && res.data?.date_range?.from_date && res.data?.date_range?.to_date) {
        setFromDate(res.data.date_range.from_date)
        setToDate(res.data.date_range.to_date)
      }
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }, [token, rangePreset, fromNo, toNo, fromDate, toDate, addToast])

  useEffect(() => {
    // Initial load: default Last 30 Days (backend also auto-anchors if latest bills are outside current 30d)
    ;(async () => {
      setLoading(true)
      try {
        const res = await wsFetch('/bill-book-tracker', { token })
        setData(res.data)
        if (res.data?.range?.from) setFromNo(String(res.data.range.from))
        if (res.data?.range?.to) setToNo(String(res.data.range.to))
        if (res.data?.date_range?.from_date) setFromDate(res.data.date_range.from_date)
        if (res.data?.date_range?.to_date) setToDate(res.data.date_range.to_date)
      } catch (err) {
        addToast(err.message, 'error')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const applyDatePreset = (preset) => {
    const today = todayPktDate()
    setRangePreset(preset)
    if (preset === '7d') {
      const fd = shiftPktDate(today, -6)
      setFromDate(fd)
      setToDate(today)
      loadTracker({ mode: '7d', fromDate: fd, toDate: today })
    } else if (preset === '30d') {
      const fd = shiftPktDate(today, -29)
      setFromDate(fd)
      setToDate(today)
      loadTracker({ mode: '30d', fromDate: fd, toDate: today })
    } else if (preset === 'month') {
      const fd = `${today.slice(0, 7)}-01`
      setFromDate(fd)
      setToDate(today)
      loadTracker({ mode: 'month', fromDate: fd, toDate: today })
    } else if (preset === 'all') {
      loadTracker({ mode: 'all' })
    }
  }

  const customerParties = useMemo(
    () => (parties || []).filter((p) => p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both'),
    [parties]
  )
  const vendorParties = useMemo(
    () => (parties || []).filter((p) => p.party_type === 'vendor' || p.party_type === 'both'),
    [parties]
  )

  const openFinalizeModal = (bill) => {
    const isVendRet = bill.bill_category === 'purchase_return'
    const isPureReturn = !isVendRet && (bill.bill_category === 'sale_return' || (Number(bill.total_amount) <= 0 && Number(bill.return_amount) > 0))
    const prefillAmt = Number(bill.total_amount) > 0
      ? String(bill.total_amount)
      : Number(bill.return_amount) > 0
        ? String(bill.return_amount)
        : ''
    setFinalizingBill(bill)
    setFinForm({
      bill_date: bill.bill_date || selectedDate,
      bill_category: isVendRet ? 'purchase_return' : (isPureReturn ? 'sale_return' : 'sale'),
      payment_terms: (isVendRet || isPureReturn) ? 'credit' : (bill.payment_terms === 'cash' ? 'cash' : 'credit'),
      party_id: bill.party_id ? String(bill.party_id) : '',
      total_amount: prefillAmt,
      paid_cash: '',
      paid_online: '',
      paid_online_ref: '',
      notes: bill.notes === 'Hold / Pending Finalization' ? '' : (bill.notes || ''),
      photo_url: bill.photo_url || ''
    })
  }

  const handleFinalizeSubmit = async (e) => {
    e.preventDefault()
    if (!finalizingBill) return
    const amt = Number(finForm.total_amount)
    if (!Number.isFinite(amt) || amt <= 0) {
      return addToast('Valid bill amount enter karein', 'error')
    }
    const isVendRet = finForm.bill_category === 'purchase_return'
    if ((isVendRet || finForm.payment_terms === 'credit') && !finForm.party_id) {
      return addToast(isVendRet ? 'Vendor Return finalize karne ke liye Vendor select karein' : 'Credit bill finalize karne ke liye Party select karein', 'error')
    }
    setSavingFin(true)
    try {
      const res = await wsFetch(`/bills/${finalizingBill.id}/finalize`, {
        method: 'POST',
        token,
        body: {
          bill_date: finForm.bill_date,
          bill_category: isVendRet ? 'purchase_return' : (finForm.bill_category === 'sale_return' ? 'sale_return' : 'sale'),
          from_sale_book: isVendRet,
          payment_terms: isVendRet ? 'credit' : finForm.payment_terms,
          party_id: finForm.party_id ? Number(finForm.party_id) : null,
          total_amount: amt,
          return_amount: 0,
          paid_cash: isVendRet ? 0 : (Number(finForm.paid_cash) || 0),
          paid_online: isVendRet ? 0 : (Number(finForm.paid_online) || 0),
          paid_online_ref: isVendRet ? '' : finForm.paid_online_ref.trim(),
          notes: finForm.notes.trim(),
          photo_url: finForm.photo_url
        }
      })
      addToast(res.message || 'Bill finalized!', 'success')
      setFinalizingBill(null)
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSavingFin(false)
    }
  }

  const handleMoveToHold = async (b) => {
    if (!b?.id) return
    if (!window.confirm(`Kya aap Bill #${b.bill_number} ko wapas ⏳ HOLD par shift karna chahte hain?`)) return
    try {
      await wsFetch(`/bills/${b.id}`, {
        method: 'PUT',
        token,
        body: { is_hold: true, is_void: false }
      })
      addToast(`⏳ Bill #${b.bill_number} Hold Queue mein shift ho gaya`, 'info')
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleDeleteBill = async (b) => {
    if (!b?.id) return
    if (!window.confirm(`Kya aap Bill #${b.bill_number} (${fmtDate(b.bill_date)} • ${fmtRs(b.total_amount)}) ko permanently delete karna chahte hain?`)) return
    try {
      await wsFetch(`/bills/${b.id}`, { method: 'DELETE', token })
      addToast(`🗑️ Bill #${b.bill_number} delete ho gaya — ab aap dubara scan kar sakte hain`, 'success')
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleToggleBillVerify = async (b) => {
    if (!b?.id || !isSuperAdmin) return
    setVerifyingBillId(b.id)
    try {
      const res = await wsFetch(`/bills/${b.id}/verify`, { method: 'PUT', token })
      const nextVerified = Boolean(res?.data?.is_verified)
      addToast(
        nextVerified
          ? `🛡️ Bill #${b.bill_number} Admin Verified mark ho gaya!`
          : `Bill #${b.bill_number} unverify ho gaya`,
        nextVerified ? 'success' : 'info'
      )
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setVerifyingBillId(null)
    }
  }

  const handleVerifyDateBills = async (dateStr, remainingCount = 0) => {
    if (!dateStr || dateStr === 'unassigned' || !isSuperAdmin) return
    const msg = remainingCount > 0
      ? `Kya aap ${fmtDate(dateStr)} ke baaqi ${remainingCount} unverified Sale Book bills ko 🛡️ Admin Verified mark karna chahte hain?`
      : `Kya aap ${fmtDate(dateStr)} ke tamam Sale Book bills ko 🛡️ Admin Verified mark karna chahte hain?`
    if (!window.confirm(msg)) return
    setVerifyingDate(dateStr)
    try {
      const res = await wsFetch('/verify-date', {
        method: 'POST',
        token,
        body: { date: dateStr }
      })
      const bv = res?.data?.bills_verified || 0
      addToast(`🛡️ ${fmtDate(dateStr)} verified! (${bv} Sale Book bills)`, 'success')
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setVerifyingDate('')
    }
  }

  const openEditModal = (b) => {
    if (!b?.id) return
    const items = Array.isArray(b.line_items) ? b.line_items : []
    const savedTotal = Number(b.total_amount) || 0
    const effExtra = Number(b.effective_extra_charges ?? b.extra_charges) || 0
    const effDiscount = Number(b.effective_discount_amount ?? b.discount_amount) || 0
    const effReturn = Number(b.effective_return_amount ?? b.return_amount) || 0
    let effPaidCash = Number(b.effective_paid_cash ?? b.paid_cash) || 0
    const effPaidOnline = Number(b.effective_paid_online ?? b.paid_online) || 0
    const effOnlineRef = String(b.effective_paid_online_ref ?? b.paid_online_ref ?? '').trim()

    // For settled Cash Sale bills with zero split Day Book entry, reflect full Cash Paid so Edit doesn't look unpaid
    const isSettledCashSale =
      (b.bill_category || 'sale') === 'sale' &&
      b.payment_terms === 'cash' &&
      !b.is_void &&
      !b.is_hold &&
      savedTotal > 0 &&
      effPaidCash === 0 &&
      effPaidOnline === 0
    if (isSettledCashSale) {
      effPaidCash = savedTotal
    }

    setEditingBill({
      bill_id: b.id,
      bill_number: String(b.bill_number || ''),
      bill_date: b.bill_date || selectedDate,
      bill_category: b.bill_category || 'sale',
      is_vendor_return: b.bill_category === 'purchase_return',
      payment_terms: b.payment_terms || 'credit',
      party_id: b.party_id ? String(b.party_id) : '',
      party_name_raw: b.party_snapshot_name || b.party_name || '',
      phone: b.customer_phone || b.party_phone || '',
      notes: b.notes || '',
      photo_url: b.photo_url || '',
      extra_photos: Array.isArray(b.extra_photos) ? b.extra_photos : [],
      all_photos: Array.isArray(b.all_photos) && b.all_photos.length > 0 ? b.all_photos : (b.photo_url ? [b.photo_url] : []),
      is_void: Boolean(b.is_void),
      is_hold: Boolean(b.is_hold),
      is_verified: Boolean(b.is_verified),
      verified_by: b.verified_by || '',
      saved_snapshot: {
        total_amount: savedTotal,
        lines_sum: Number(b.saved_lines_sum) || 0,
        extra_charges: effExtra,
        discount_amount: effDiscount,
        return_amount: effReturn,
        paid_cash: effPaidCash,
        paid_online: effPaidOnline,
        paid_online_ref: effOnlineRef,
        payment_terms: b.payment_terms || 'credit',
        bill_category: b.bill_category || 'sale',
        is_void: Boolean(b.is_void),
        is_hold: Boolean(b.is_hold),
        is_verified: Boolean(b.is_verified),
        verified_by: b.verified_by || '',
        settled_cash_auto: isSettledCashSale
      },
      math_check: {
        line_checks: items,
        extra_charges_detected: effExtra,
        discount_less_detected: effDiscount,
        return_less_detected: effReturn,
        cash_paid_detected: effPaidCash,
        online_paid_detected: effPaidOnline,
        online_ref_detected: effOnlineRef,
        written_new_bill_total: savedTotal,
        calculated_new_bill_total: savedTotal
      }
    })
  }

  const handleSaveEditedBill = async (updatedMc, newTotal, headerFields) => {
    if (!editingBill?.bill_id && !editingBill?.is_new_direct) return
    const isVendRet = Boolean(headerFields.is_vendor_return)
    const pCash = isVendRet ? 0 : (Number(headerFields.paid_cash) || 0)
    const pOnline = isVendRet ? 0 : (Number(headerFields.paid_online) || 0)
    const retAmt = isVendRet ? 0 : (Number(headerFields.return_amount) || 0)
    const isCreatingNew = Boolean(editingBill.is_new_direct)
    const isPureReturn = !isVendRet && Number(newTotal) <= 0 && retAmt > 0
    const effectiveCategory = isVendRet
      ? 'purchase_return'
      : isPureReturn
        ? 'sale_return'
        : (editingBill.bill_category === 'purchase_return' ? 'sale' : (editingBill.bill_category || 'sale'))
    const effectiveTotal = isPureReturn ? retAmt : (Number(newTotal) || 0)
    const effectiveRetAmt = (isVendRet || isPureReturn) ? 0 : retAmt
    const canFinalizeHold = editingBill.is_hold && effectiveTotal > 0 && (headerFields.party_id || (!isVendRet && headerFields.payment_terms === 'cash'))
    const payload = {
      bill_number: String(headerFields.bill_number || editingBill.bill_number || '').trim(),
      bill_date: headerFields.bill_date || editingBill.bill_date,
      bill_category: effectiveCategory,
      from_sale_book: isVendRet,
      payment_terms: isVendRet ? 'credit' : (headerFields.payment_terms || editingBill.payment_terms || 'credit'),
      party_id: headerFields.party_id ? Number(headerFields.party_id) : null,
      party_snapshot_name: !headerFields.party_id ? (headerFields.party_name_raw || '') : '',
      customer_phone: headerFields.phone || '',
      total_amount: effectiveTotal,
      extra_charges: Number(updatedMc?.extra_charges_detected) || 0,
      discount_amount: Number(updatedMc?.discount_less_detected) || 0,
      return_amount: effectiveRetAmt,
      paid_cash: pCash,
      paid_online: pOnline,
      paid_online_ref: headerFields.paid_online_ref || '',
      notes: headerFields.notes ?? '',
      line_items: Array.isArray(updatedMc?.line_checks) ? updatedMc.line_checks : [],
      photo_url: headerFields.photo_url !== undefined ? headerFields.photo_url : (editingBill.photo_url || ''),
      extra_photos: Array.isArray(headerFields.extra_photos) ? headerFields.extra_photos : (editingBill.extra_photos || []),
      is_void: false,
      is_hold: isCreatingNew ? false : (canFinalizeHold ? false : editingBill.is_hold)
    }
    try {
      await wsFetch(isCreatingNew ? '/bills' : `/bills/${editingBill.bill_id}`, {
        method: isCreatingNew ? 'POST' : 'PUT',
        token,
        body: payload
      })
      addToast(
        isPureReturn
          ? `↩️ Sales Return #${payload.bill_number} (-${fmtRs(effectiveTotal)}) Khate mein post ho gaya!`
          : isCreatingNew
            ? `✅ Bill #${payload.bill_number} save ho kar Ledger mein post ho gaya!`
            : canFinalizeHold
              ? `✅ Bill #${payload.bill_number} finalized aur Ledger mein post ho gaya!`
              : `✅ Bill #${payload.bill_number} & Ledger update ho gaya!`,
        'success'
      )
      setEditingBill(null)
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const openDirectEntryModal = (billNo, slotDate = '') => {
    setDirectEntry({
      bill_no: String(billNo),
      bill_date: slotDate || selectedDate,
      bill_category: 'sale',
      payment_terms: 'credit',
      party_id: '',
      party_name_raw: '',
      phone: '',
      total_amount: '',
      discount_amount: '',
      return_amount: '',
      paid_cash: '',
      paid_online: '',
      paid_online_ref: '',
      notes: '',
      photo_url: ''
    })
  }

  const handleDirectAiScanFile = async (file) => {
    if (!file || !directEntry) return
    setScanningDirectAi(true)
    try {
      const b64 = await compressImageToBase64(file, 1800, 0.85)
      const res = await wsFetch('/bills/ai-scan', {
        method: 'POST',
        token,
        body: { image_base64: b64, mode: 'sale' }
      })
      const d = res.data || {}
      const targetNo = String(directEntry.bill_no || d.bill_number || '')
      const targetDate = directEntry.bill_date || d.detected_date || selectedDate
      setDirectEntry(null)
      setEditingBill({
        is_new_direct: true,
        bill_id: null,
        bill_number: targetNo,
        bill_date: targetDate,
        detected_date: d.detected_date || '',
        payment_terms: d.payment_terms || (d.party_id ? 'credit' : 'cash'),
        party_id: d.party_id ? String(d.party_id) : '',
        party_name_raw: d.party_name_raw || '',
        phone: d.customer_phone || '',
        notes: d.notes || '',
        photo_url: d.photo_url || '',
        extra_photos: [],
        all_photos: d.photo_url ? [d.photo_url] : [],
        is_void: false,
        is_hold: false,
        math_check: d.math_check || {
          line_checks: [],
          written_new_bill_total: Number(d.total_amount) || 0,
          calculated_new_bill_total: Number(d.total_amount) || 0
        }
      })
      addToast(`🤖 Bill #${targetNo} AI scan tayyar — review kar ke Apply Changes dabayein`, 'success')
    } catch (err) {
      addToast(err.message || 'AI scan fail ho gaya', 'error')
    } finally {
      setScanningDirectAi(false)
    }
  }

  const handleDirectEntrySubmit = async (e) => {
    e.preventDefault()
    if (!directEntry) return
    const gross = Number(directEntry.total_amount)
    const disc = Math.max(0, Number(directEntry.discount_amount) || 0)
    const ret = Math.max(0, Number(directEntry.return_amount) || 0)
    const pCash = Math.max(0, Number(directEntry.paid_cash) || 0)
    const pOnline = Math.max(0, Number(directEntry.paid_online) || 0)
    const finalBillTotal = Math.round(Math.max(0, gross - disc) * 100) / 100

    if (!Number.isFinite(gross) || gross <= 0 || finalBillTotal <= 0) {
      return addToast('Valid Bill Amount enter karein', 'error')
    }
    const outstanding = Math.round((finalBillTotal - ret - pCash - pOnline) * 100) / 100
    const effectiveTerms = (ret > 0 || ((pCash > 0 || pOnline > 0) && Math.abs(outstanding) > 1))
      ? 'credit'
      : directEntry.payment_terms
    if (effectiveTerms === 'credit' && !directEntry.party_id) {
      return addToast('Credit / Baqaya bill ke liye Party select karna zaroori hai', 'error')
    }

    setSavingDirect(true)
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: directEntry.bill_date || selectedDate,
          bill_number: String(directEntry.bill_no).trim(),
          bill_category: directEntry.bill_category === 'sale_return' ? 'sale_return' : 'sale',
          payment_terms: effectiveTerms,
          party_id: directEntry.party_id ? Number(directEntry.party_id) : null,
          party_snapshot_name: !directEntry.party_id ? (directEntry.party_name_raw || '').trim() : '',
          customer_phone: (directEntry.phone || '').trim(),
          total_amount: finalBillTotal,
          discount_amount: disc,
          return_amount: ret,
          paid_cash: pCash,
          paid_online: pOnline,
          paid_online_ref: (directEntry.paid_online_ref || '').trim(),
          photo_url: directEntry.photo_url || '',
          notes: (directEntry.notes || '').trim(),
          is_hold: false,
          is_void: false
        }
      })
      addToast(`✅ Bill #${directEntry.bill_no} direct save ho gaya!`, 'success')
      setDirectEntry(null)
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSavingDirect(false)
    }
  }

  const handleQuickMarkVoid = async (billNo, slotDate = '') => {
    if (!window.confirm(`Kya aap Bill #${billNo} ko VOID / Cancelled mark karna chahte hain?`)) return
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: slotDate || selectedDate,
          bill_number: String(billNo),
          bill_category: 'sale',
          is_void: true,
          total_amount: 0,
          notes: 'Cancelled in physical bill book'
        }
      })
      addToast(`🚫 Bill #${billNo} VOID mark ho gaya`, 'info')
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleQuickHoldSubmit = async (e) => {
    e.preventDefault()
    if (!holdingGap) return
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: holdingGap.bill_date || selectedDate,
          bill_number: String(holdingGap.bill_no),
          bill_category: 'sale',
          payment_terms: 'credit',
          party_id: holdingGap.party_id ? Number(holdingGap.party_id) : null,
          is_hold: true,
          total_amount: Number(holdingGap.est_amount) || 0,
          photo_url: holdingGap.photo_url || '',
          notes: holdingGap.notes || 'Hold / Pending Finalization'
        }
      })
      addToast(`⏳ Bill #${holdingGap.bill_no} Hold / Pending queue mein add ho gaya`, 'success')
      setHoldingGap(null)
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleMoveBillToDate = async (bill, targetDate) => {
    if (!bill?.id || !targetDate) return
    if (!window.confirm(`Bill #${bill.bill_number} ko ${fmtDate(bill.bill_date)} se ${fmtDate(targetDate)} par move karein?`)) return
    try {
      await wsFetch(`/bills/${bill.id}`, {
        method: 'PUT',
        token,
        body: { bill_date: targetDate }
      })
      addToast(`✅ Bill #${bill.bill_number} ab ${fmtDate(targetDate)} par move ho gaya`, 'success')
      await Promise.all([loadTracker(), onRefreshAll?.()])
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const stats = data?.stats || {}
  const holdBills = data?.hold_bills || []
  const closedDateSet = useMemo(() => new Set(data?.closed_dates || []), [data?.closed_dates])
  const { verifyStats, dayVerifyMap } = useMemo(() => {
    const byDate = new Map()
    let totalVerified = 0
    let totalUnverified = 0
    for (const s of (data?.slots || [])) {
      if (s.status === 'other_date') continue
      const dKey = s.group_date || s.bills?.[0]?.bill_date || 'unassigned'
      if (!byDate.has(dKey)) {
        byDate.set(dKey, { verifiableCount: 0, verifiedCount: 0, verifiers: new Set() })
      }
      const bucket = byDate.get(dKey)
      for (const b of (s.bills || [])) {
        if (!b || Number(b.is_void) === 1 || Number(b.is_hold) === 1) continue
        bucket.verifiableCount += 1
        if (Number(b.is_verified) === 1) {
          bucket.verifiedCount += 1
          totalVerified += 1
          if (b.verified_by) bucket.verifiers.add(String(b.verified_by).trim())
        } else {
          totalUnverified += 1
        }
      }
    }
    return {
      verifyStats: { verified: totalVerified, unverified: totalUnverified, total: totalVerified + totalUnverified },
      dayVerifyMap: byDate
    }
  }, [data?.slots])

  const slots = useMemo(
    () => (data?.slots || []).filter((s) => {
      if (viewLayout === 'flat' && s.status === 'other_date') return false
      if (statusFilter === 'all') return true
      if (statusFilter === 'missing') return s.status === 'missing' || s.status === 'other_date'
      if (statusFilter === 'verified') {
        if (s.status === 'other_date') return false
        return (s.bills || []).some((b) => b && Number(b.is_void) === 0 && Number(b.is_hold) === 0 && Number(b.is_verified) === 1)
      }
      if (statusFilter === 'unverified') {
        if (s.status === 'other_date') return false
        return (s.bills || []).some((b) => b && Number(b.is_void) === 0 && Number(b.is_hold) === 0 && Number(b.is_verified) !== 1)
      }
      return s.status === statusFilter
    }),
    [data?.slots, statusFilter, viewLayout]
  )

  const dateGroups = useMemo(() => {
    const map = new Map()
    for (const s of slots) {
      const dKey = s.group_date || s.bills?.[0]?.bill_date || 'unassigned'
      if (!map.has(dKey)) {
        map.set(dKey, {
          date: dKey,
          slots: [],
          realBillCount: 0,
          finalCount: 0,
          returnCount: 0,
          returnAmount: 0,
          vendorReturnCount: 0,
          vendorReturnAmount: 0,
          holdCount: 0,
          missingCount: 0,
          otherDateCount: 0,
          voidCount: 0,
          dupCount: 0,
          totalAmount: 0
        })
      }
      const g = map.get(dKey)
      g.slots.push(s)
      if (s.status === 'final') { g.finalCount += 1; g.realBillCount += 1 }
      else if (s.status === 'return') { g.returnCount += 1; g.realBillCount += 1 }
      else if (s.status === 'vendor_return') { g.vendorReturnCount += 1; g.realBillCount += 1 }
      else if (s.status === 'hold') { g.holdCount += 1; g.realBillCount += 1 }
      else if (s.status === 'missing') g.missingCount += 1
      else if (s.status === 'other_date') g.otherDateCount += 1
      else if (s.status === 'void') { g.voidCount += 1; g.realBillCount += 1 }
      else if (s.status === 'duplicate') { g.dupCount += 1; g.realBillCount += 1 }

      const b = s.status !== 'other_date' ? s.bills?.[0] : null
      if (b && Number(b.is_void) === 0) {
        if (b.bill_category === 'purchase_return') {
          g.vendorReturnAmount += Number(b.total_amount) || 0
        } else if (b.bill_category === 'sale_return') {
          g.returnAmount += Number(b.total_amount) || 0
        } else {
          g.totalAmount += Number(b.total_amount) || 0
        }
      }
    }
    for (const g of map.values()) {
      g.slots.sort((a, b) => a.bill_no - b.bill_no)
    }
    const arr = Array.from(map.values()).sort((a, b) => {
      if (a.date === 'unassigned') return 1
      if (b.date === 'unassigned') return -1
      return dateSort === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)
    })
    return arr
  }, [slots, dateSort])

  const formatWeekday = (ymd) => {
    if (!ymd || ymd === 'unassigned' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ''
    try {
      const [y, m, d] = ymd.split('-').map(Number)
      const dt = new Date(Date.UTC(y, m - 1, d))
      return dt.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
    } catch (_) {
      return ''
    }
  }

  const slotColors = {
    final: { bg: 'rgba(34,197,94,0.14)', border: 'rgba(34,197,94,0.4)', color: 'var(--green)', icon: '✅' },
    return: { bg: 'rgba(225,29,72,0.12)', border: 'rgba(225,29,72,0.48)', color: '#e11d48', icon: '↩️' },
    vendor_return: { bg: 'rgba(124,58,237,0.13)', border: 'rgba(124,58,237,0.52)', color: '#7c3aed', icon: '📦' },
    hold: { bg: 'rgba(245,158,11,0.18)', border: 'rgba(245,158,11,0.55)', color: '#d97706', icon: '⏳' },
    missing: { bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.58)', color: 'var(--red)', icon: '⚠️', dashed: true },
    other_date: { bg: 'rgba(249,115,22,0.12)', border: 'rgba(249,115,22,0.65)', color: '#ea580c', icon: '🔀', dashed: true },
    void: { bg: 'rgba(148,163,184,0.15)', border: 'rgba(148,163,184,0.4)', color: 'var(--text-muted)', icon: '🚫' },
    duplicate: { bg: 'rgba(168,85,247,0.18)', border: 'rgba(168,85,247,0.5)', color: '#a855f7', icon: '🟣' }
  }

  return (
    <div>
      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12, marginBottom: 16 }}>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(245,158,11,0.4)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>⏳ PENDING / HOLD BILLS</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#f59e0b', marginTop: 4 }}>{stats.total_hold_all_dates || 0}</div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Khate mein post hone baaqi</div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>✅ FINALIZED IN SERIES</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--green)', marginTop: 4 }}>{stats.final_count || 0}</div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
            Range: #{data?.range?.from || 0} – #{data?.range?.to || 0} • 🛡️ {verifyStats.verified}/{verifyStats.total} Verified
          </div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>⚠️ MISSING SERIAL GAPS</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--red)', marginTop: 4 }}>{(stats.missing_count || 0) + (stats.other_date_count || 0)}</div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
            {stats.other_date_count > 0 ? `${stats.missing_count || 0} Missing • ${stats.other_date_count} Other Date` : 'Enter, Hold ya Void mark karein'}
          </div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '14px 16px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🚫 VOID / CANCELLED</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--text-secondary)', marginTop: 4 }}>{stats.void_count || 0}</div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Duplicates: {stats.duplicate_count || 0}</div>
        </div>
      </div>

      {/* Persistent Pending / Hold Bills Queue Across ALL Dates */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 'var(--radius)', marginBottom: 16, overflow: 'hidden' }}>
        <div style={{ padding: '12px 16px', background: 'rgba(245,158,11,0.08)', borderBottom: '1px solid rgba(245,158,11,0.2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <span style={{ fontWeight: 800, fontSize: '0.94rem', color: '#d97706' }}>
              ⏳ Pending Finalization Queue ({holdBills.length})
            </span>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: 10 }}>
              Pichli dates ke wo bills jo abhi final nahi hue — final hote hi "✅ Finalize & Post" dabayein
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setHoldingGap({ bill_no: '', bill_date: selectedDate, party_id: '', est_amount: '', notes: '' })}
          >
            ➕ Add Hold Bill
          </button>
        </div>
        {holdBills.length === 0 ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            ✅ Zabardast! Koi bhi Hold / Unfinalized bill pending nahi hai.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '9px 12px' }}>Bill #</th>
                  <th style={{ padding: '9px 12px' }}>Asal Date</th>
                  <th style={{ padding: '9px 12px' }}>Party / Customer</th>
                  <th style={{ padding: '9px 12px' }}>Note</th>
                  <th style={{ padding: '9px 12px', textAlign: 'right' }}>Est. Amount</th>
                  <th style={{ padding: '9px 12px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {holdBills.map((b) => (
                  <tr key={b.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
                    <td style={{ padding: '9px 12px', fontWeight: 800, color: b.bill_category === 'purchase_return' ? '#7c3aed' : '#d97706' }}>
                      #{b.bill_number}
                      {b.bill_category === 'purchase_return' && (
                        <span style={{ marginLeft: 6, fontSize: '0.64rem', padding: '1px 5px', borderRadius: 5, background: 'rgba(124,58,237,0.14)', color: '#7c3aed', fontWeight: 800 }}>
                          📦 Vendor Ret
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '9px 12px', whiteSpace: 'nowrap' }}>
                      {fmtDate(b.bill_date)}
                      {b.days_pending > 0 && (
                        <span style={{ marginLeft: 6, fontSize: '0.67rem', padding: '1px 6px', borderRadius: 6, background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontWeight: 700 }}>
                          {b.days_pending}d old
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '9px 12px', fontWeight: 600 }}>{b.party_name || '—'}</td>
                    <td style={{ padding: '9px 12px', color: 'var(--text-muted)' }}>{b.notes || '—'}</td>
                    <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700 }}>{b.total_amount > 0 ? fmtRs(b.total_amount) : 'Pending'}</td>
                    <td style={{ padding: '9px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        {onPreviewPhoto && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() =>
                              onPreviewPhoto(
                                b.photo_url || '',
                                `Hold Bill #${b.bill_number}`,
                                b.all_photos || [],
                                { bill: b, isDayClosed: closedDateSet.has(b.bill_date), onUpdated: loadTracker }
                              )
                            }
                            title={b.photo_url ? 'View / Update Hold Bill Photo' : 'Attach Hold Bill Photo'}
                          >
                            {b.photo_url ? `🖼️${b.all_photos?.length > 1 ? b.all_photos.length : ''}` : '📷'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
                          onClick={() => openFinalizeModal(b)}
                        >
                          ✅ Finalize & Post
                        </button>
                        {(isAdmin || isSuperAdmin) && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openEditModal(b)}
                            title="Edit Bill"
                          >
                            ✏️
                          </button>
                        )}
                        {isSuperAdmin && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ color: 'var(--red)' }}
                            onClick={() => handleDeleteBill(b)}
                            title="Super Admin: Delete Bill"
                          >
                            🗑️
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bill Book Series Visual Register */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '0.96rem' }}>📖 Physical Bill Book Series Register</h3>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
              {data?.date_range?.from_date && data?.date_range?.to_date ? (
                <span>
                  📅 <strong>{fmtDate(data.date_range.from_date)} – {fmtDate(data.date_range.to_date)}</strong> ({dateGroups.length} Dates) •{' '}
                </span>
              ) : null}
              DB Range: #{data?.range?.min_in_db || 0} – #{data?.range?.max_in_db || 0} • Missing slot par click kar ke Hold ya Void mark karein
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
            {/* Date Window & Presets Row (Default: Last 30 Days) */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {[
                { id: '7d', label: 'Last 7D' },
                { id: '30d', label: '📅 Last 30 Days' },
                { id: 'month', label: 'This Month' },
                { id: 'all', label: 'All Dates' }
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`btn btn-sm ${rangePreset === p.id ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => applyDatePreset(p.id)}
                  disabled={loading}
                >
                  {p.label}
                </button>
              ))}
              <input
                className="form-input"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                style={{ width: 132, padding: '4px 7px', fontSize: '0.75rem' }}
              />
              <span style={{ color: 'var(--text-muted)' }}>–</span>
              <input
                className="form-input"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                style={{ width: 132, padding: '4px 7px', fontSize: '0.75rem' }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loading}
                onClick={() => {
                  setRangePreset('custom_date')
                  loadTracker({ mode: 'custom_date', fromDate, toDate })
                }}
              >
                📅 Filter Dates
              </button>
            </div>

            {/* Series Range & Layout Toggle Row */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-sm ${viewLayout === 'date' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setViewLayout((v) => (v === 'date' ? 'flat' : 'date'))}
                title="Date-wise sections ya single flat series grid toggle karein"
              >
                {viewLayout === 'date' ? '📅 Date-Wise View' : '🔢 Flat Series View'}
              </button>
              {viewLayout === 'date' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setDateSort((s) => (s === 'asc' ? 'desc' : 'asc'))}
                  title="Dates ki tarteeb Oldest-to-Newest ya Newest-to-Oldest karein"
                >
                  {dateSort === 'asc' ? '⬇️ Oldest → Newest' : '⬆️ Newest → Oldest'}
                </button>
              )}
              <input className="form-input" type="number" placeholder="From #" value={fromNo} onChange={(e) => setFromNo(e.target.value)} style={{ width: 88, padding: '4px 7px', fontSize: '0.76rem' }} />
              <span>–</span>
              <input className="form-input" type="number" placeholder="To #" value={toNo} onChange={(e) => setToNo(e.target.value)} style={{ width: 88, padding: '4px 7px', fontSize: '0.76rem' }} />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setRangePreset('series')
                  loadTracker({ mode: 'series', fromNo, toNo })
                }}
                disabled={loading}
              >
                {loading ? '⏳' : '🔍 Load Series'}
              </button>
            </div>
          </div>
        </div>

        {/* Status Filter Pills */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {[
            { id: 'all', label: `All (${data?.slots?.length || 0})` },
            { id: 'unverified', label: `🔍 Unverified (${verifyStats.unverified || 0})`, accent: '#2563eb', softBg: 'rgba(59,130,246,0.12)', softBorder: 'rgba(59,130,246,0.45)' },
            { id: 'verified', label: `🛡️ Verified (${verifyStats.verified || 0})`, accent: '#10b981', softBg: 'rgba(16,185,129,0.12)', softBorder: 'rgba(16,185,129,0.45)' },
            { id: 'hold', label: `⏳ Hold (${stats.hold_count || 0})` },
            { id: 'missing', label: `⚠️ Missing / Gap (${(stats.missing_count || 0) + (stats.other_date_count || 0)})` },
            { id: 'final', label: `✅ Final (${stats.final_count || 0})` },
            ...(stats.return_count > 0 ? [{ id: 'return', label: `↩️ Return (${stats.return_count})`, accent: '#e11d48', softBg: 'rgba(225,29,72,0.12)', softBorder: 'rgba(225,29,72,0.45)' }] : []),
            ...(stats.vendor_return_count > 0 ? [{ id: 'vendor_return', label: `📦 Vendor Ret (${stats.vendor_return_count})`, accent: '#7c3aed', softBg: 'rgba(124,58,237,0.12)', softBorder: 'rgba(124,58,237,0.45)' }] : []),
            { id: 'void', label: `🚫 Void (${stats.void_count || 0})` },
            { id: 'duplicate', label: `🟣 Duplicate (${stats.duplicate_count || 0})` }
          ].map((f) => {
            const isActive = statusFilter === f.id
            const customStyle = f.accent
              ? isActive
                ? { background: f.accent, borderColor: f.accent, color: '#fff' }
                : { background: f.softBg, borderColor: f.softBorder, color: f.accent }
              : undefined
            return (
              <button
                key={f.id}
                type="button"
                className={`btn btn-sm ${isActive ? 'btn-primary' : 'btn-secondary'}`}
                style={customStyle}
                onClick={() => setStatusFilter(f.id)}
              >
                {f.label}
              </button>
            )
          })}
        </div>

        {/* Serial Grid (Date-Wise Grouped or Flat) */}
        {loading ? (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Loading series grid...</div>
        ) : slots.length === 0 ? (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Is filter/date range mein koi bill serial nahi mila.</div>
        ) : (() => {
          const renderSlotCard = (s, inferredDate = '') => {
            const baseSt = slotColors[s.status] || slotColors.final
            const b = s.bills?.[0]
            const isVendorReturnBill = s.status === 'vendor_return' || b?.bill_category === 'purchase_return'
            const isReturnBill = s.status === 'return' || b?.bill_category === 'sale_return'
            const isFinalUnverified = (s.status === 'final' || s.status === 'return' || s.status === 'vendor_return') && b && Number(b.is_verified) !== 1
            const st = isFinalUnverified
              ? {
                  bg: 'rgba(59,130,246,0.12)',
                  border: 'rgba(59,130,246,0.72)',
                  color: '#2563eb',
                  icon: isVendorReturnBill ? '📦' : isReturnBill ? '↩️' : '🔍',
                  dashed: true
                }
              : baseSt
            const targetGapDate = inferredDate && inferredDate !== 'unassigned' ? inferredDate : selectedDate
            const isOtherDate = s.status === 'other_date'
            return (
              <div
                key={`${s.bill_no}-${s.status}-${inferredDate || 'flat'}`}
                style={{
                  background: st.bg,
                  border: st.dashed ? `1.5px dashed ${st.border}` : `1px solid ${st.border}`,
                  borderRadius: 8,
                  padding: '8px 9px',
                  fontSize: '0.74rem',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 4
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800, color: st.color }}>
                  <span>#{s.bill_no}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {!isOtherDate && b?.party_id && (
                      <button
                        type="button"
                        onClick={() => setLedgerPartyId(b.party_id)}
                        title={`${b.party_name || 'Party'} ka Khata / Ledger dekhein`}
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontSize: '0.78rem', lineHeight: 1 }}
                      >
                        📒
                      </button>
                    )}
                    {b && Number(b.is_void) === 0 && onPreviewPhoto && (
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewPhoto(
                            b.photo_url || '',
                            `Bill #${s.bill_no} — ${b.party_name || ''}`,
                            b.all_photos || [],
                            { bill: b, isDayClosed: closedDateSet.has(b.bill_date), onUpdated: loadTracker }
                          )
                        }
                        title={b.photo_url ? 'View / Update Bill Photo' : 'Attach Bill Photo'}
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontSize: '0.78rem', lineHeight: 1 }}
                      >
                        {b.photo_url ? `🖼️${b.all_photos?.length > 1 ? b.all_photos.length : ''}` : '📷'}
                      </button>
                    )}
                    {!isOtherDate && b && Number(b.is_void) === 0 && Number(b.is_hold) === 0 && (
                      isSuperAdmin ? (
                        <button
                          type="button"
                          disabled={verifyingBillId === b.id}
                          onClick={() => handleToggleBillVerify(b)}
                          title={Number(b.is_verified) === 1
                            ? `Super Admin Verified${b.verified_by ? ` by ${b.verified_by}` : ''} — Click to Unverify`
                            : 'Unverified — Click to Super Admin Verify this bill'}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            cursor: 'pointer',
                            padding: 0,
                            fontSize: '0.78rem',
                            lineHeight: 1,
                            opacity: verifyingBillId === b.id ? 0.5 : Number(b.is_verified) === 1 ? 1 : 0.55
                          }}
                        >
                          {Number(b.is_verified) === 1 ? '🛡️' : '☑️'}
                        </button>
                      ) : Number(b.is_verified) === 1 ? (
                        <span title={`Admin Verified${b.verified_by ? ` by ${b.verified_by}` : ''}`} style={{ fontSize: '0.75rem', lineHeight: 1 }}>
                          🛡️
                        </span>
                      ) : null
                    )}
                    <span>{st.icon}</span>
                  </span>
                </div>
                {isOtherDate && b ? (
                  <div style={{ fontSize: '0.67rem', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ display: 'inline-block', fontSize: '0.61rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(249,115,22,0.18)', color: '#c2410c', fontWeight: 800 }}>
                      📅 On {fmtDate(s.actual_bill_date || b.bill_date).slice(0, 5)}
                    </span>
                    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 700, color: 'var(--text-primary)' }} title={`${b.party_name} • ${fmtDate(b.bill_date)} • ${fmtRs(b.total_amount)}`}>
                      {b.party_name || 'Walk-in'}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: '0.65rem', fontWeight: 800, color: '#ea580c' }}>
                      {Number(b.is_void) === 1 ? 'VOID' : fmtRs(b.total_amount)}
                    </div>
                  </div>
                ) : b ? (
                  <div style={{ fontSize: '0.67rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${b.party_name} • ${fmtDate(b.bill_date)} • ${fmtRs(b.total_amount)}`}>
                    {b.party_id ? (
                      <span
                        onClick={() => setLedgerPartyId(b.party_id)}
                        style={{ cursor: 'pointer', textDecoration: 'underline', fontWeight: 700, color: 'var(--text-primary)' }}
                        title="Click kar ke Khata / Ledger kholein"
                      >
                        {b.party_name || 'Walk-in'}
                      </span>
                    ) : (
                      b.party_name || 'Walk-in'
                    )}
                    <div style={{ color: isVendorReturnBill ? '#7c3aed' : isReturnBill ? '#e11d48' : 'var(--text-muted)', fontWeight: (isVendorReturnBill || isReturnBill) ? 800 : 600, fontSize: '0.66rem', display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                      <span>{fmtDate(b.bill_date).slice(0, 5)}</span>
                      <span className="tabular-nums" style={{ color: isVendorReturnBill ? '#7c3aed' : isReturnBill ? '#e11d48' : 'var(--text-primary)', fontWeight: 800 }}>
                        {b.total_amount > 0 ? `${(isReturnBill || isVendorReturnBill) ? '-' : ''}${fmtRs(b.total_amount)}` : s.status.toUpperCase()}
                      </span>
                    </div>
                    {!isReturnBill && !isVendorReturnBill && Number(b.effective_return_amount ?? b.return_amount) > 0 && (() => {
                      const wAmt = Number(b.effective_return_amount ?? b.return_amount) || 0
                      const netAmt = Math.max(0, (Number(b.total_amount) || 0) - wAmt)
                      return (
                        <div style={{ marginTop: 2 }} title={`Sale ${fmtRs(b.total_amount)} − Wapsi ${fmtRs(wAmt)} = Net ${fmtRs(netAmt)} Khate me`}>
                          <span style={{ display: 'inline-block', fontSize: '0.59rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(225,29,72,0.12)', color: '#e11d48', fontWeight: 800 }}>
                            ↩️ −{fmtRs(wAmt)} · Net {fmtRs(netAmt)}
                          </span>
                        </div>
                      )
                    })()}
                    {isVendorReturnBill && (
                      <div style={{ marginTop: 2 }}>
                        <span style={{ display: 'inline-block', fontSize: '0.6rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(124,58,237,0.15)', color: '#7c3aed', fontWeight: 800 }}>
                          📦 VENDOR RETURN
                        </span>
                      </div>
                    )}
                    {isReturnBill && (
                      <div style={{ marginTop: 2 }}>
                        <span style={{ display: 'inline-block', fontSize: '0.6rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(225,29,72,0.14)', color: '#e11d48', fontWeight: 800 }}>
                          ↩️ WAPSI / RETURN
                        </span>
                      </div>
                    )}
                    {isFinalUnverified && (
                      <div style={{ marginTop: 4 }}>
                        {isSuperAdmin ? (
                          <button
                            type="button"
                            disabled={verifyingBillId === b.id}
                            onClick={() => handleToggleBillVerify(b)}
                            style={{
                              width: '100%',
                              fontSize: '0.64rem',
                              padding: '2px 6px',
                              borderRadius: 5,
                              border: '1px solid rgba(37,99,235,0.55)',
                              background: 'rgba(37,99,235,0.16)',
                              color: '#2563eb',
                              cursor: 'pointer',
                              fontWeight: 800
                            }}
                          >
                            {verifyingBillId === b.id ? '⏳...' : '☑️ Verify Bill'}
                          </button>
                        ) : (
                          <span
                            style={{
                              display: 'inline-block',
                              fontSize: '0.62rem',
                              padding: '1px 6px',
                              borderRadius: 4,
                              background: 'rgba(37,99,235,0.15)',
                              color: '#2563eb',
                              fontWeight: 800
                            }}
                          >
                            🔍 Unverified
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: '0.67rem', color: 'var(--red)', fontWeight: 600 }}>Not Entered</div>
                )}
                {s.status === 'missing' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => openDirectEntryModal(s.bill_no, targetGapDate)}
                      style={{ width: '100%', fontSize: '0.65rem', padding: '3px 6px', borderRadius: 4, border: 'none', background: '#16a34a', color: '#fff', cursor: 'pointer', fontWeight: 800 }}
                      title={`Bill #${s.bill_no} (${fmtDate(targetGapDate)}) yahin se direct enter ya AI scan karein`}
                    >
                      ➕ Enter Bill
                    </button>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        onClick={() => setHoldingGap({ bill_no: s.bill_no, bill_date: targetGapDate, party_id: '', est_amount: '', notes: '' })}
                        style={{ flex: 1, fontSize: '0.63rem', padding: '2px 4px', borderRadius: 4, border: '1px solid rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.16)', color: '#b45309', cursor: 'pointer', fontWeight: 700 }}
                      >
                        ⏳ Hold
                      </button>
                      <button
                        type="button"
                        onClick={() => handleQuickMarkVoid(s.bill_no, targetGapDate)}
                        style={{ flex: 1, fontSize: '0.63rem', padding: '2px 4px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-surface)', color: 'var(--text-muted)', cursor: 'pointer', fontWeight: 700 }}
                      >
                        🚫 Void
                      </button>
                    </div>
                  </div>
                )}
                {isOtherDate && b && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => handleMoveBillToDate(b, targetGapDate)}
                      style={{ width: '100%', fontSize: '0.64rem', padding: '3px 5px', borderRadius: 4, border: 'none', background: '#ea580c', color: '#fff', cursor: 'pointer', fontWeight: 800 }}
                      title={`Bill #${s.bill_no} ko ${fmtDate(b.bill_date)} se ${fmtDate(targetGapDate)} par shift karein`}
                    >
                      📅 Move → {fmtDate(targetGapDate).slice(0, 5)}
                    </button>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {(isAdmin || isSuperAdmin) && (
                        <button
                          type="button"
                          onClick={() => openEditModal(b)}
                          style={{ flex: 1, fontSize: '0.62rem', padding: '2px 4px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-surface)', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 700 }}
                        >
                          ✏️ Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openDirectEntryModal(s.bill_no, targetGapDate)}
                        style={{ flex: 1, fontSize: '0.62rem', padding: '2px 4px', borderRadius: 4, border: '1px solid rgba(22,163,74,0.45)', background: 'rgba(22,163,74,0.12)', color: '#16a34a', cursor: 'pointer', fontWeight: 700 }}
                      >
                        ➕ New
                      </button>
                    </div>
                  </div>
                )}
                {s.status === 'hold' && b && (
                  <button
                    type="button"
                    onClick={() => openFinalizeModal(b)}
                    style={{ marginTop: 2, fontSize: '0.65rem', padding: '2px 6px', borderRadius: 4, border: 'none', background: '#16a34a', color: '#fff', cursor: 'pointer', fontWeight: 700 }}
                  >
                    ✅ Finalize
                  </button>
                )}
                {(isAdmin || isSuperAdmin) && b && !isOtherDate && (
                  <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => openEditModal(b)}
                      title="Edit Bill"
                      style={{ flex: 1, fontSize: '0.64rem', padding: '2px 4px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-surface)', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 700 }}
                    >
                      ✏️ Edit
                    </button>
                    {s.status !== 'hold' && (
                      <button
                        type="button"
                        onClick={() => handleMoveToHold(b)}
                        title="Payable clear nahi hai? Hold par shift karein"
                        style={{ flex: 1, fontSize: '0.64rem', padding: '2px 4px', borderRadius: 4, border: '1px solid rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.14)', color: '#d97706', cursor: 'pointer', fontWeight: 700 }}
                      >
                        ⏳ Hold
                      </button>
                    )}
                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteBill(b)}
                        title="Super Admin: Delete Bill (dubara scan ke liye)"
                        style={{ flex: 1, fontSize: '0.64rem', padding: '2px 4px', borderRadius: 4, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.1)', color: 'var(--red)', cursor: 'pointer', fontWeight: 700 }}
                      >
                        🗑️ Del
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          }

          if (viewLayout === 'flat') {
            return (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: 8 }}>
                {slots.map((s) => renderSlotCard(s, s.group_date))}
              </div>
            )
          }

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {dateGroups.map((g) => {
                const firstNo = g.slots[0]?.bill_no
                const lastNo = g.slots[g.slots.length - 1]?.bill_no
                const wkDay = formatWeekday(g.date)
                const vInfo = dayVerifyMap.get(g.date) || { verifiableCount: 0, verifiedCount: 0, verifiers: new Set() }
                const isDayFullyVerified = vInfo.verifiableCount > 0 && vInfo.verifiedCount >= vInfo.verifiableCount
                const isDayPartialVerified = vInfo.verifiedCount > 0 && vInfo.verifiedCount < vInfo.verifiableCount
                const remainingUnverified = Math.max(0, vInfo.verifiableCount - vInfo.verifiedCount)
                const verifierLabel = Array.from(vInfo.verifiers).join(', ')
                const timing = (isAdmin || isSuperAdmin) && g.date !== 'unassigned'
                  ? (data?.session_timings_by_date?.[g.date] || null)
                  : null
                const isTimingOpen = expandedTimingDate === g.date
                return (
                  <div
                    key={g.date}
                    style={{
                      border: isDayFullyVerified ? '1px solid rgba(16,185,129,0.45)' : vInfo.verifiableCount > 0 ? '1px solid rgba(59,130,246,0.38)' : '1px solid var(--border)',
                      borderLeft: isDayFullyVerified ? '4px solid #10b981' : vInfo.verifiableCount > 0 ? '4px solid #2563eb' : '1px solid var(--border)',
                      borderRadius: 10,
                      overflow: 'hidden',
                      background: 'rgba(255,255,255,0.01)'
                    }}
                  >
                    {/* Date Section Header */}
                    <div
                      style={{
                        padding: '9px 14px',
                        background: 'var(--bg-elevated)',
                        borderBottom: '1px solid var(--border)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                          📅 {g.date === 'unassigned' ? 'Unassigned Date' : fmtDate(g.date)}
                        </span>
                        {wkDay && (
                          <span style={{ fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                            ({wkDay})
                          </span>
                        )}
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 6, background: 'rgba(139,92,246,0.14)', color: '#8b5cf6' }}>
                          #{firstNo}{lastNo && lastNo !== firstNo ? ` – #${lastNo}` : ''}
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                          {g.realBillCount} Bills
                        </span>

                        {/* Team Session Timing Strip (Sales · Day Book · Total) — Visible to Super Admin & Manager */}
                        {timing && (
                          <button
                            type="button"
                            onClick={() => setExpandedTimingDate((cur) => (cur === g.date ? '' : g.date))}
                            title={`Start: ${fmtClockTime(timing.first_start) || '—'} → End: ${fmtClockTime(timing.last_end) || '—'} · Paused: ${fmtDurationShort(timing.paused_seconds)} · Operators: ${(timing.operators || []).join(', ') || '—'} (Click for round breakdown)`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '2px 8px',
                              borderRadius: 6,
                              border: `1px solid ${timing.has_live ? 'rgba(34,197,94,0.45)' : 'var(--border)'}`,
                              background: timing.has_live ? 'rgba(34,197,94,0.1)' : 'var(--bg-surface)',
                              color: 'var(--text-primary)',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                              cursor: 'pointer'
                            }}
                          >
                            {timing.has_live && (
                              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e', flexShrink: 0 }} />
                            )}
                            <span style={{ color: '#6366f1' }}>Sales {fmtDurationShort(timing.sales_seconds)}</span>
                            <span style={{ opacity: 0.4 }}>·</span>
                            <span style={{ color: '#0ea5e9' }}>Day Book {fmtDurationShort(timing.daybook_seconds)}</span>
                            <span style={{ opacity: 0.4 }}>·</span>
                            <span style={{ color: 'var(--text-primary)', fontWeight: 800 }}>Total {fmtDurationShort(timing.total_seconds)}</span>
                            <span style={{ fontSize: '0.62rem', opacity: 0.6 }}>{isTimingOpen ? '▴' : '▾'}</span>
                          </button>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.72rem', fontWeight: 700 }}>
                        {g.finalCount > 0 && <span style={{ color: 'var(--green)' }}>✅ {g.finalCount} Final</span>}
                        {g.returnCount > 0 && (
                          <span style={{ color: '#e11d48', padding: '2px 7px', borderRadius: 5, background: 'rgba(225,29,72,0.12)', border: '1px solid rgba(225,29,72,0.35)' }}>
                            ↩️ {g.returnCount} Return (-{fmtRs(g.returnAmount)})
                          </span>
                        )}
                        {g.vendorReturnCount > 0 && (
                          <span style={{ color: '#7c3aed', padding: '2px 7px', borderRadius: 5, background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.38)' }}>
                            📦 {g.vendorReturnCount} Vendor Ret (-{fmtRs(g.vendorReturnAmount)})
                          </span>
                        )}
                        {g.holdCount > 0 && <span style={{ color: '#d97706' }}>⏳ {g.holdCount} Hold</span>}
                        {g.missingCount > 0 && (
                          <span style={{ color: 'var(--red)', padding: '2px 7px', borderRadius: 5, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)' }}>
                            ⚠️ {g.missingCount} Missing
                          </span>
                        )}
                        {g.otherDateCount > 0 && (
                          <span style={{ color: '#ea580c', padding: '2px 7px', borderRadius: 5, background: 'rgba(249,115,22,0.12)', border: '1px solid rgba(249,115,22,0.35)' }}>
                            🔀 {g.otherDateCount} Other Date
                          </span>
                        )}
                        {g.voidCount > 0 && <span style={{ color: 'var(--text-muted)' }}>🚫 {g.voidCount} Void</span>}
                        {g.dupCount > 0 && <span style={{ color: '#a855f7' }}>🟣 {g.dupCount} Dup</span>}

                        {/* Day-Wise Admin Verification Status / 1-Click Verify Action */}
                        {g.date !== 'unassigned' && vInfo.verifiableCount > 0 && (
                          isDayFullyVerified ? (
                            <span
                              title={verifierLabel ? `Admin Verified by ${verifierLabel}` : 'Is din ke tamam bills Admin Verified hain'}
                              style={{
                                padding: '3px 10px',
                                borderRadius: 6,
                                fontSize: '0.71rem',
                                fontWeight: 800,
                                border: '1px solid rgba(16,185,129,0.5)',
                                background: 'rgba(16,185,129,0.16)',
                                color: '#10b981'
                              }}
                            >
                              🛡️ Verified ({vInfo.verifiedCount}/{vInfo.verifiableCount})
                            </span>
                          ) : isSuperAdmin ? (
                            <button
                              type="button"
                              disabled={verifyingDate === g.date}
                              onClick={() => handleVerifyDateBills(g.date, remainingUnverified)}
                              title={`${fmtDate(g.date)} ke baaqi ${remainingUnverified} Sale Book bills ko 1 click me Super Admin Verified mark karein`}
                              style={{
                                padding: '3px 10px',
                                borderRadius: 6,
                                fontSize: '0.71rem',
                                fontWeight: 800,
                                cursor: verifyingDate === g.date ? 'wait' : 'pointer',
                                border: '1px solid rgba(37,99,235,0.55)',
                                background: 'rgba(59,130,246,0.15)',
                                color: '#2563eb'
                              }}
                            >
                              {verifyingDate === g.date
                                ? '⏳ Verifying...'
                                : isDayPartialVerified
                                  ? `🔍 ${vInfo.verifiedCount}/${vInfo.verifiableCount} • Verify ${remainingUnverified} Left`
                                  : `☑️ Verify Day (0/${vInfo.verifiableCount})`}
                            </button>
                          ) : (
                            <span
                              title={`Admin verification status: ${vInfo.verifiedCount} of ${vInfo.verifiableCount} bills verified`}
                              style={{
                                padding: '3px 10px',
                                borderRadius: 6,
                                fontSize: '0.71rem',
                                fontWeight: 800,
                                border: '1px solid rgba(59,130,246,0.45)',
                                background: 'rgba(59,130,246,0.12)',
                                color: '#2563eb'
                              }}
                            >
                              {isDayPartialVerified
                                ? `🔍 ${vInfo.verifiedCount}/${vInfo.verifiableCount} Verified`
                                : `🔍 Unverified (0/${vInfo.verifiableCount})`}
                            </span>
                          )
                        )}

                        <span style={{ padding: '2px 9px', borderRadius: 6, background: 'var(--bg-surface)', border: '1px solid var(--border)', fontWeight: 800, color: 'var(--text-primary)' }}>
                          Total: {fmtRs(g.totalAmount)}
                        </span>
                        {g.date !== 'unassigned' && onOpenDayBook && (
                          <button
                            type="button"
                            onClick={() => onOpenDayBook(g.date)}
                            title={`${fmtDate(g.date)} ki Day Book open karein`}
                            style={{
                              padding: '3px 10px',
                              borderRadius: 6,
                              fontSize: '0.71rem',
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: '1px solid rgba(14,165,233,0.45)',
                              background: 'rgba(14,165,233,0.13)',
                              color: '#0ea5e9'
                            }}
                          >
                            📒 Day Book
                          </button>
                        )}
                        {g.date !== 'unassigned' && (() => {
                          const isDateClosed = closedDateSet.has(g.date)
                          return (
                            <button
                              type="button"
                              onClick={() => setDayCloseTargetDate(g.date)}
                              title={isDateClosed ? `${fmtDate(g.date)} Closed hai — Report dekhein ya Reopen karein` : `${fmtDate(g.date)} ka Day Book Close & WhatsApp Report karein`}
                              style={{
                                padding: '3px 10px',
                                borderRadius: 6,
                                fontSize: '0.71rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                border: isDateClosed ? '1px solid rgba(34,197,94,0.45)' : '1px solid rgba(139,92,246,0.55)',
                                background: isDateClosed ? 'rgba(34,197,94,0.16)' : 'linear-gradient(135deg, #6366f1, #8b5cf6)',
                                color: isDateClosed ? 'var(--green)' : '#fff'
                              }}
                            >
                              {isDateClosed ? '✅ Day Closed • 📲' : '🔒 Close Day'}
                            </button>
                          )
                        })()}
                      </div>
                    </div>

                    {/* Expandable Session Round Breakdown (Start->End, Active vs Paused, Operator) */}
                    {isTimingOpen && timing && (
                      <div
                        style={{
                          padding: '8px 14px',
                          background: 'var(--bg-surface)',
                          borderBottom: '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: '0.72rem'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' }}>
                            <span>Wall-Clock: <strong>{fmtClockTime(timing.first_start) || '—'} → {fmtClockTime(timing.last_end) || '—'}</strong></span>
                            <span>Active: <strong style={{ color: 'var(--green)' }}>{fmtDurationShort(timing.total_seconds)}</strong></span>
                            <span>Paused: <strong style={{ color: '#f59e0b' }}>{fmtDurationShort(timing.paused_seconds)}</strong></span>
                            {timing.operators?.length > 0 && (
                              <span>Team: <strong>{timing.operators.join(', ')}</strong></span>
                            )}
                          </div>
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>
                            {timing.sales_rounds} Sales · {timing.daybook_rounds} Day Book round(s)
                          </span>
                        </div>
                        {Array.isArray(timing.sessions) && timing.sessions.length > 0 && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {timing.sessions.map((sr, sIdx) => (
                              <div
                                key={sr.id || sIdx}
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  border: '1px solid var(--border)',
                                  background: 'var(--bg-elevated)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                  fontSize: '0.68rem'
                                }}
                              >
                                <span style={{ fontWeight: 800, color: sr.session_type === 'daybook' ? '#0ea5e9' : '#6366f1' }}>
                                  {sr.session_type === 'daybook' ? 'Day Book' : 'Sales'}
                                </span>
                                <span>{fmtClockTime(sr.started_at)} → {sr.status === 'completed' ? fmtClockTime(sr.ended_at || sr.last_activity_at) : sr.status.toUpperCase()}</span>
                                <strong>{fmtDurationShort(sr.active_seconds)}</strong>
                                {sr.paused_seconds > 0 && <span style={{ color: '#f59e0b' }}>(+{fmtDurationShort(sr.paused_seconds)} pause)</span>}
                                <span style={{ color: 'var(--text-muted)' }}>· {sr.operator_username}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* This Date's Bill Cards Grid */}
                    <div style={{ padding: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: 8 }}>
                      {g.slots.map((s) => renderSlotCard(s, g.date))}
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })()}
      </div>

      {/* Direct Bill Entry Modal (from Missing Slot) */}
      {directEntry && (() => {
        const gross = Math.max(0, Number(directEntry.total_amount) || 0)
        const disc = Math.max(0, Number(directEntry.discount_amount) || 0)
        const ret = Math.max(0, Number(directEntry.return_amount) || 0)
        const pCash = Math.max(0, Number(directEntry.paid_cash) || 0)
        const pOnline = Math.max(0, Number(directEntry.paid_online) || 0)
        const netDue = Math.max(0, Math.round((gross - disc - ret) * 100) / 100)
        const outstanding = Math.round((netDue - pCash - pOnline) * 100) / 100
        return (
          <div onClick={() => !savingDirect && !scanningDirectAi && setDirectEntry(null)} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
            <form onSubmit={handleDirectEntrySubmit} onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 20, width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '1.02rem' }}>➕ Direct Bill Entry — #{directEntry.bill_no}</h3>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <label
                    className="btn btn-primary btn-sm"
                    style={{ cursor: scanningDirectAi ? 'wait' : 'pointer', background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1', fontWeight: 700 }}
                    title="Parchi ki photo select karein — AI khud Party, Items aur Total read kar lega"
                  >
                    {scanningDirectAi ? '🤖 AI Reading...' : '🤖 AI Scan Photo'}
                    <input
                      type="file"
                      accept="image/*"
                      disabled={scanningDirectAi || savingDirect}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) handleDirectAiScanFile(f)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={scanningDirectAi || savingDirect}
                    onClick={() => {
                      const cur = directEntry
                      setDirectEntry(null)
                      setEditingBill({
                        is_new_direct: true,
                        bill_id: null,
                        bill_number: String(cur.bill_no || ''),
                        bill_date: cur.bill_date || selectedDate,
                        bill_category: cur.bill_category || 'sale',
                        payment_terms: cur.payment_terms || 'credit',
                        party_id: cur.party_id || '',
                        party_name_raw: cur.party_name_raw || '',
                        phone: cur.phone || '',
                        notes: cur.notes || '',
                        photo_url: cur.photo_url || '',
                        extra_photos: [],
                        all_photos: cur.photo_url ? [cur.photo_url] : [],
                        is_void: false,
                        is_hold: false,
                        math_check: {
                          line_checks: [{ label: '', qty: 1, rate: Number(cur.total_amount) || 0, written_amount: Number(cur.total_amount) || 0, expected_amount: Number(cur.total_amount) || 0, line_ok: true }],
                          discount_less_detected: Number(cur.discount_amount) || 0,
                          return_less_detected: Number(cur.return_amount) || 0,
                          cash_paid_detected: Number(cur.paid_cash) || 0,
                          online_paid_detected: Number(cur.paid_online) || 0,
                          online_ref_detected: cur.paid_online_ref || '',
                          written_new_bill_total: Number(cur.total_amount) || 0,
                          calculated_new_bill_total: Number(cur.total_amount) || 0
                        }
                      })
                    }}
                  >
                    🔍 Line-Items Editor
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Bill Type *</label>
                  <select className="form-select" value={directEntry.bill_category || 'sale'} onChange={(e) => setDirectEntry({ ...directEntry, bill_category: e.target.value })}>
                    <option value="sale">🧾 Sales Bill (+Lene)</option>
                    <option value="sale_return">↩️ Sales Return / Wapsi (-Jama)</option>
                  </select>
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Terms *</label>
                  <select className="form-select" value={directEntry.payment_terms} onChange={(e) => setDirectEntry({ ...directEntry, payment_terms: e.target.value })}>
                    <option value="credit">📒 Credit / Khata</option>
                    <option value="cash">💵 Cash</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Bill # *</label>
                  <input className="form-input" required value={directEntry.bill_no} onChange={(e) => setDirectEntry({ ...directEntry, bill_no: e.target.value })} style={{ fontWeight: 800 }} />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Bill Date *</label>
                  <input type="date" className="form-input" required value={directEntry.bill_date} onChange={(e) => setDirectEntry({ ...directEntry, bill_date: e.target.value })} />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <label className="form-label" style={{ fontSize: '0.72rem', margin: 0 }}>
                    Party / Customer {directEntry.payment_terms === 'credit' ? '*' : '(Optional)'}
                  </label>
                  {onOpenNewParty && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.68rem', padding: '2px 8px' }}
                      onClick={() => onOpenNewParty(
                        directEntry.payment_terms === 'cash' ? 'cash_customer' : 'customer',
                        { name: directEntry.party_name_raw, phone: directEntry.phone },
                        (created) => {
                          if (created?.id) {
                            setDirectEntry((prev) => prev ? {
                              ...prev,
                              party_id: String(created.id),
                              payment_terms: created.party_type === 'cash_customer' ? 'cash' : 'credit',
                              phone: created.phone || prev.phone
                            } : prev)
                          }
                        }
                      )}
                    >
                      ➕ New Party
                    </button>
                  )}
                </div>
                <WholesalePartySearchSelect
                  parties={parties}
                  value={directEntry.party_id}
                  emptyLabel={directEntry.payment_terms === 'cash' ? '— Walk-in / Select Cash Customer —' : '— Select Party —'}
                  onChange={(val) => {
                    const p = parties.find((x) => String(x.id) === String(val))
                    setDirectEntry({
                      ...directEntry,
                      party_id: val,
                      payment_terms: p ? (p.party_type === 'cash_customer' ? 'cash' : 'credit') : directEntry.payment_terms,
                      phone: p?.phone || directEntry.phone
                    })
                  }}
                />
              </div>

              {!directEntry.party_id && directEntry.payment_terms === 'cash' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div>
                    <label className="form-label" style={{ fontSize: '0.72rem' }}>Walk-in Name (Optional)</label>
                    <input className="form-input" placeholder="Cash Customer Name" value={directEntry.party_name_raw} onChange={(e) => setDirectEntry({ ...directEntry, party_name_raw: e.target.value })} />
                  </div>
                  <div>
                    <label className="form-label" style={{ fontSize: '0.72rem' }}>Phone (Optional)</label>
                    <input className="form-input" placeholder="03XX-XXXXXXX" value={directEntry.phone} onChange={(e) => setDirectEntry({ ...directEntry, phone: e.target.value })} />
                  </div>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 0.85fr 0.85fr', gap: 8 }}>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>🧾 Bill Amount (Rs) *</label>
                  <input type="number" min="1" step="any" className="form-input" required value={directEntry.total_amount} onChange={(e) => setDirectEntry({ ...directEntry, total_amount: e.target.value })} style={{ fontWeight: 800 }} />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem', color: '#d97706' }}>🏷️ Discount (Rs)</label>
                  <input type="number" min="0" step="any" className="form-input" placeholder="0" value={directEntry.discount_amount} onChange={(e) => setDirectEntry({ ...directEntry, discount_amount: e.target.value })} />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem', color: 'var(--red)' }}>↩️ Return / Wapsi</label>
                  <input type="number" min="0" step="any" className="form-input" placeholder="0" value={directEntry.return_amount} onChange={(e) => setDirectEntry({ ...directEntry, return_amount: e.target.value })} />
                </div>
              </div>

              {directEntry.payment_terms === 'cash' ? (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.85fr', gap: 8 }}>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.72rem' }}>💵 Cash Paid</label>
                      <input type="number" min="0" step="any" className="form-input" placeholder="0" value={directEntry.paid_cash} onChange={(e) => setDirectEntry({ ...directEntry, paid_cash: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.72rem' }}>🏦 Online Paid</label>
                      <input type="number" min="0" step="any" className="form-input" placeholder="0" value={directEntry.paid_online} onChange={(e) => setDirectEntry({ ...directEntry, paid_online: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.72rem' }}>Ref (M/MR)</label>
                      <input className="form-input" placeholder="M/MR" value={directEntry.paid_online_ref} onChange={(e) => setDirectEntry({ ...directEntry, paid_online_ref: e.target.value })} />
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ padding: '7px 10px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.35)', fontSize: '0.73rem', fontWeight: 700, color: '#0284c7' }}>
                  📒 Credit Party Rule: Bill se sirf Sale (+Lene) Ledger me jaye ga — Credit party ki payment sirf Day Book se enter karein (Day Book me auto-entry nahi hogi).
                </div>
              )}

              {/* 1-Click Payment Quickies (Cash Bills only) */}
              {directEntry.payment_terms === 'cash' && netDue > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)' }}>⚡ Quickies:</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.69rem', padding: '2px 8px', borderColor: 'rgba(34,197,94,0.45)', color: 'var(--green)', fontWeight: 700 }}
                    onClick={() => setDirectEntry({ ...directEntry, paid_cash: String(netDue), paid_online: '', paid_online_ref: '' })}
                  >
                    💵 Full Cash ({fmtRs(netDue)})
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.69rem', padding: '2px 8px', borderColor: 'rgba(59,130,246,0.45)', color: '#3b82f6', fontWeight: 700 }}
                    onClick={() => setDirectEntry({ ...directEntry, paid_online: String(netDue), paid_cash: '' })}
                  >
                    🏦 Full Online ({fmtRs(netDue)})
                  </button>
                  {['M', 'MR', 'MA', 'H'].map((code) => (
                    <button
                      key={code}
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.68rem', padding: '2px 7px', fontWeight: 700, color: directEntry.paid_online_ref === code ? '#8b5cf6' : undefined }}
                      onClick={() => setDirectEntry({
                        ...directEntry,
                        paid_online: pOnline > 0 ? directEntry.paid_online : (outstanding > 0 ? String(outstanding) : directEntry.paid_online),
                        paid_online_ref: code
                      })}
                    >
                      {code}
                    </button>
                  ))}
                  {(pCash > 0 || pOnline > 0 || directEntry.paid_online_ref) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.68rem', padding: '2px 7px', color: 'var(--red)' }}
                      onClick={() => setDirectEntry({ ...directEntry, paid_cash: '', paid_online: '', paid_online_ref: '' })}
                    >
                      🧹 Clear
                    </button>
                  )}
                </div>
              )}

              {gross > 0 && (
                <div style={{
                  padding: '7px 11px',
                  borderRadius: 8,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '0.78rem',
                  fontWeight: 800,
                  background: outstanding === 0 ? 'rgba(34,197,94,0.1)' : 'rgba(245,158,11,0.12)',
                  color: outstanding === 0 ? 'var(--green)' : '#d97706',
                  border: `1px solid ${outstanding === 0 ? 'rgba(34,197,94,0.35)' : 'rgba(245,158,11,0.4)'}`
                }}>
                  <span>⏳ Remaining Baqaya:</span>
                  <span>{outstanding === 0 ? 'Rs. 0 (NIL)' : `${fmtRs(outstanding)} LENE`}</span>
                </div>
              )}

              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Note (Optional)</label>
                <input className="form-input" placeholder="Optional bill note / detail" value={directEntry.notes} onChange={(e) => setDirectEntry({ ...directEntry, notes: e.target.value })} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                  {uploadingPhoto ? 'Uploading...' : directEntry.photo_url ? '✅ Photo Attached' : '📷 Attach Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      if (!f) return
                      setUploadingPhoto(true)
                      try {
                        const url = await uploadCompressedPhoto(f, `bill_${directEntry.bill_no}`, token)
                        setDirectEntry((prev) => (prev ? { ...prev, photo_url: url } : prev))
                        addToast('📷 Bill photo attach ho gayi!', 'success')
                      } catch (err) {
                        addToast(err.message, 'error')
                      } finally {
                        setUploadingPhoto(false)
                      }
                    }}
                  />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-secondary" disabled={savingDirect || scanningDirectAi} onClick={() => setDirectEntry(null)}>Cancel</button>
                  <button type="submit" className="btn btn-primary" disabled={savingDirect || uploadingPhoto || scanningDirectAi} style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 800 }}>
                    {savingDirect ? 'Saving...' : `✅ Save Bill #${directEntry.bill_no}`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )
      })()}

      {/* Add Hold Bill Modal */}
      {holdingGap && (
        <div onClick={() => setHoldingGap(null)} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <form onSubmit={handleQuickHoldSubmit} onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 20, width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>⏳ Mark Bill as Hold / Unfinalized</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Bill # *</label>
                <input className="form-input" required value={holdingGap.bill_no} onChange={(e) => setHoldingGap({ ...holdingGap, bill_no: e.target.value })} placeholder="e.g. 4712" />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Parchi Date *</label>
                <input type="date" className="form-input" required value={holdingGap.bill_date} onChange={(e) => setHoldingGap({ ...holdingGap, bill_date: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Party (Optional)</label>
              <WholesalePartySearchSelect
                parties={parties}
                value={holdingGap.party_id}
                emptyLabel="— Select Party (Optional) —"
                onChange={(val) => setHoldingGap({ ...holdingGap, party_id: val })}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Note / Reason</label>
              <input className="form-input" placeholder="e.g. Rate confirm hona baaqi hai" value={holdingGap.notes} onChange={(e) => setHoldingGap({ ...holdingGap, notes: e.target.value })} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                {uploadingPhoto ? 'Uploading...' : holdingGap.photo_url ? '✅ Photo Attached' : '📷 Attach Bill Photo'}
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    setUploadingPhoto(true)
                    try {
                      const url = await uploadCompressedPhoto(f, `bill_${holdingGap.bill_no || 'hold'}`, token)
                      setHoldingGap((prev) => (prev ? { ...prev, photo_url: url } : prev))
                      addToast('📷 Hold bill photo attach ho gayi!', 'success')
                    } catch (err) {
                      addToast(err.message, 'error')
                    } finally {
                      setUploadingPhoto(false)
                    }
                  }}
                />
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setHoldingGap(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={uploadingPhoto} style={{ background: '#d97706', borderColor: '#d97706', fontWeight: 700 }}>⏳ Save Hold</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Finalize Hold Bill Modal */}
      {finalizingBill && (
        <div onClick={() => setFinalizingBill(null)} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <form onSubmit={handleFinalizeSubmit} onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 20, width: '100%', maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>
              {finForm.bill_category === 'purchase_return'
                ? `📦 Finalize & Post Vendor Return #${finalizingBill.bill_number}`
                : finForm.bill_category === 'sale_return'
                  ? `↩️ Finalize & Post Sales Return #${finalizingBill.bill_number}`
                  : `✅ Finalize & Post Bill #${finalizingBill.bill_number}`}
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Bill Type *</label>
                <select
                  className="form-select"
                  value={finForm.bill_category || 'sale'}
                  onChange={(e) => {
                    const nextCat = e.target.value
                    const switchedToVend = nextCat === 'purchase_return'
                    const allowedList = switchedToVend ? vendorParties : customerParties
                    const keepParty = allowedList.some((p) => String(p.id) === String(finForm.party_id))
                    setFinForm({
                      ...finForm,
                      bill_category: nextCat,
                      payment_terms: (switchedToVend || nextCat === 'sale_return') ? 'credit' : finForm.payment_terms,
                      party_id: keepParty ? finForm.party_id : ''
                    })
                  }}
                >
                  <option value="sale">🧾 Sales Bill (+Lene)</option>
                  <option value="sale_return">↩️ Sales Return / Wapsi (-Jama)</option>
                  <option value="purchase_return">📦 Vendor Return (Sale Book · -Dene)</option>
                </select>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Terms *</label>
                <select
                  className="form-select"
                  value={finForm.bill_category === 'purchase_return' ? 'credit' : finForm.payment_terms}
                  disabled={finForm.bill_category === 'purchase_return'}
                  onChange={(e) => setFinForm({ ...finForm, payment_terms: e.target.value })}
                >
                  <option value="credit">📒 Credit / Khata</option>
                  <option value="cash">💵 Cash</option>
                </select>
              </div>
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem' }}>Final Bill Date *</label>
              <input type="date" className="form-input" required value={finForm.bill_date} onChange={(e) => setFinForm({ ...finForm, bill_date: e.target.value })} />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.72rem', color: finForm.bill_category === 'purchase_return' ? '#7c3aed' : undefined }}>
                {finForm.bill_category === 'purchase_return' ? '📦 Vendor *' : `Party ${finForm.payment_terms === 'credit' ? '*' : '(Optional)'}`}
              </label>
              <WholesalePartySearchSelect
                parties={finForm.bill_category === 'purchase_return' ? vendorParties : customerParties}
                value={finForm.party_id}
                emptyLabel={finForm.bill_category === 'purchase_return' ? '— Select Vendor —' : '— Select Customer / Party —'}
                onChange={(val) => setFinForm({ ...finForm, party_id: val })}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: (finForm.bill_category !== 'sale' || finForm.payment_terms !== 'cash') ? '1fr' : '1fr 1fr 1fr', gap: 8 }}>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem', color: finForm.bill_category === 'purchase_return' ? '#7c3aed' : finForm.bill_category === 'sale_return' ? '#e11d48' : undefined }}>
                  {finForm.bill_category === 'purchase_return'
                    ? '📦 Vendor Return Amount * (−DENE)'
                    : finForm.bill_category === 'sale_return'
                      ? '↩️ Wapsi / Return Amount * (-Jama)'
                      : 'Total Amount *'}
                </label>
                <input type="number" min="1" step="any" className="form-input" required value={finForm.total_amount} onChange={(e) => setFinForm({ ...finForm, total_amount: e.target.value })} />
              </div>
              {finForm.bill_category === 'sale' && finForm.payment_terms === 'cash' && (
                <>
                  <div>
                    <label className="form-label" style={{ fontSize: '0.72rem' }}>Cash Paid</label>
                    <input type="number" min="0" step="any" className="form-input" value={finForm.paid_cash} onChange={(e) => setFinForm({ ...finForm, paid_cash: e.target.value })} />
                  </div>
                  <div>
                    <label className="form-label" style={{ fontSize: '0.72rem' }}>Online Paid</label>
                    <input type="number" min="0" step="any" className="form-input" value={finForm.paid_online} onChange={(e) => setFinForm({ ...finForm, paid_online: e.target.value })} />
                  </div>
                </>
              )}
            </div>
            {finForm.bill_category === 'sale' && finForm.payment_terms !== 'cash' && (
              <div style={{ padding: '6px 9px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.35)', fontSize: '0.71rem', fontWeight: 700, color: '#0284c7' }}>
                📒 Credit Party: Sirf Bill Ledger me post hoga — Payment sirf Day Book se enter/scan hogi.
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: (finForm.bill_category !== 'sale' || finForm.payment_terms !== 'cash') ? '1fr' : '1fr 1fr', gap: 8 }}>
              {finForm.bill_category === 'sale' && finForm.payment_terms === 'cash' && (
                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Online Ref (MR/MA)</label>
                  <input className="form-input" placeholder="Optional" value={finForm.paid_online_ref} onChange={(e) => setFinForm({ ...finForm, paid_online_ref: e.target.value })} />
                </div>
              )}
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Note</label>
                <input className="form-input" value={finForm.notes} onChange={(e) => setFinForm({ ...finForm, notes: e.target.value })} />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
              <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                {uploadingPhoto ? 'Uploading...' : finForm.photo_url ? '✅ Photo Attached' : '📷 Attach Photo'}
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    setUploadingPhoto(true)
                    try {
                      const url = await uploadCompressedPhoto(f, `bill_${finalizingBill.bill_number}`, token)
                      setFinForm((prev) => ({ ...prev, photo_url: url }))
                    } catch (err) {
                      addToast(err.message, 'error')
                    } finally {
                      setUploadingPhoto(false)
                    }
                  }}
                />
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setFinalizingBill(null)}>Cancel</button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingFin}
                  style={{
                    background: finForm.bill_category === 'purchase_return' ? '#7c3aed' : finForm.bill_category === 'sale_return' ? '#e11d48' : '#16a34a',
                    borderColor: finForm.bill_category === 'purchase_return' ? '#7c3aed' : finForm.bill_category === 'sale_return' ? '#e11d48' : '#16a34a',
                    fontWeight: 700
                  }}
                >
                  {savingFin
                    ? 'Posting...'
                    : finForm.bill_category === 'purchase_return'
                      ? '📦 Finalize Vendor Return'
                      : finForm.bill_category === 'sale_return'
                        ? '↩️ Finalize Return'
                        : '✅ Finalize & Post'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Super Admin Side-by-Side Full Bill Review & Editor */}
      {editingBill && (
        <WholesaleMathBreakdownModal
          data={editingBill}
          parties={parties}
          isSale
          onClose={() => setEditingBill(null)}
          onOpenNewParty={onOpenNewParty}
          onApplyCorrection={handleSaveEditedBill}
          onDeleteBill={isSuperAdmin && editingBill.bill_id ? async () => {
            await handleDeleteBill({
              id: editingBill.bill_id,
              bill_number: editingBill.bill_number,
              bill_date: editingBill.bill_date,
              total_amount: editingBill.math_check?.written_new_bill_total || 0
            })
            setEditingBill(null)
          } : null}
        />
      )}

      {ledgerPartyId && (
        <PartyLedgerModal
          partyId={ledgerPartyId}
          token={token}
          addToast={addToast}
          onClose={() => setLedgerPartyId(null)}
          onPreviewPhoto={onPreviewPhoto}
          isSuperAdmin={isSuperAdmin}
          onChanged={() => Promise.all([loadTracker(), onRefreshAll?.()])}
        />
      )}

      {dayCloseTargetDate && (
        <WholesaleDayCloseModal
          selectedDate={dayCloseTargetDate}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          onClose={() => setDayCloseTargetDate(null)}
          onDayStatusChanged={() => Promise.all([loadTracker(), onRefreshAll?.()])}
          onPreviewPhoto={onPreviewPhoto}
        />
      )}
    </div>
  )
}
