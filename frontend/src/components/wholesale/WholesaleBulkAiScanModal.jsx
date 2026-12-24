import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useApp } from '../../context/AppContext'
import {
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  wsFetch,
  compressImageToBase64,
  uploadCompressedPhoto
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { WholesaleZoomableImage } from './WholesalePhotoViewer'
import { useIsCompactViewport } from './useCompactViewport'

function countSameLenDigitDiff(a, b) {
  const sa = String(Math.round(Number(a) || 0))
  const sb = String(Math.round(Number(b) || 0))
  if (!sa || !sb || sa === sb || sa.length !== sb.length) return 99
  let diffs = 0
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) diffs += 1
  }
  return diffs
}

export function WholesaleMathBreakdownModal({ data, parties = [], isSale = true, token: tokenProp = '', addToast: addToastProp = null, onClose, onApplyCorrection, onOpenNewParty, onDeleteBill = null }) {
  const isMobile = useIsCompactViewport(768)
  const [showMobilePhoto, setShowMobilePhoto] = useState(true)
  const appCtx = useApp()
  const activeToken = tokenProp || appCtx?.token || ''
  const notify = addToastProp || appCtx?.addToast
  const mc = data?.math_check || {}
  const [allPhotos, setAllPhotos] = useState(() => {
    const out = []
    const seen = new Set()
    const rawList = Array.isArray(data?.all_photos) && data.all_photos.length > 0
      ? data.all_photos
      : [data?.photo_url || data?.previewUrl, ...(Array.isArray(data?.extra_photos) ? data.extra_photos : [])]
    for (const u of rawList) {
      const s = String(u || '').trim()
      if (s && !seen.has(s)) {
        seen.add(s)
        out.push(s)
      }
    }
    return out
  })
  const [activePageIdx, setActivePageIdx] = useState(0)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const photo = allPhotos[Math.min(activePageIdx, Math.max(0, allPhotos.length - 1))] || ''

  const handlePhotoUpload = async (fileList, mode = 'append') => {
    const files = Array.from(fileList || []).filter(Boolean)
    if (files.length === 0) return
    if (!activeToken) {
      notify?.('Upload ke liye session token nahi mila — page reload karein', 'error')
      return
    }
    setUploadingPhoto(true)
    try {
      const uploadedUrls = []
      for (let i = 0; i < files.length; i++) {
        const suffix = `${String(billNumber || 'bill').replace(/[^\w-]/g, '')}_${Date.now()}_${i + 1}`
        const url = await uploadCompressedPhoto(files[i], `bill_${suffix}`, activeToken)
        if (url) uploadedUrls.push(url)
      }
      if (uploadedUrls.length > 0) {
        setAllPhotos((prev) => {
          if (mode === 'replace' && prev.length > 0) {
            const next = [...prev]
            const idx = Math.min(activePageIdx, next.length - 1)
            next[idx] = uploadedUrls[0]
            for (let k = 1; k < uploadedUrls.length; k++) next.push(uploadedUrls[k])
            return next
          }
          const merged = [...prev]
          for (const u of uploadedUrls) {
            if (!merged.includes(u)) merged.push(u)
          }
          setActivePageIdx(Math.max(0, merged.length - 1))
          return merged
        })
        notify?.(`📷 ${uploadedUrls.length > 1 ? `${uploadedUrls.length} parchi photos` : 'Parchi photo'} attach ho gayi! Save karne ke liye Apply Changes dabayein.`, 'success')
      }
    } catch (err) {
      notify?.(err.message || 'Photo upload fail ho gayi', 'error')
    } finally {
      setUploadingPhoto(false)
    }
  }

  const handleRemoveCurrentPhoto = () => {
    if (allPhotos.length === 0) return
    if (!window.confirm(`Page ${activePageIdx + 1} ki photo is bill se hatani hai?`)) return
    setAllPhotos((prev) => {
      const next = prev.filter((_, i) => i !== activePageIdx)
      setActivePageIdx((cur) => Math.max(0, Math.min(cur, next.length - 1)))
      return next
    })
  }

  const [billNumber, setBillNumber] = useState(() => data?.bill_number || '')
  const [billDate, setBillDate] = useState(() => data?.bill_date || data?.detected_date || '')
  const [isVendorReturn, setIsVendorReturn] = useState(() => Boolean(isSale && (data?.is_vendor_return || data?.bill_category === 'purchase_return')))
  const [paymentTerms, setPaymentTerms] = useState(() => (
    (isSale && (data?.is_vendor_return || data?.bill_category === 'purchase_return'))
      ? 'credit'
      : (data?.payment_terms === 'cash' ? 'cash' : 'credit')
  ))
  const [partyId, setPartyId] = useState(() => (data?.party_id ? String(data.party_id) : ''))
  const [partyNameRaw, setPartyNameRaw] = useState(() => data?.party_name_raw || '')
  const [phone, setPhone] = useState(() => {
    if (data?.phone) return data.phone
    if (data?.party_id) {
      const matched = (parties || []).find((p) => String(p.id) === String(data.party_id))
      if (matched?.phone) return matched.phone
    }
    return ''
  })
  const [notes, setNotes] = useState(() => data?.notes || '')

  const eligibleParties = useMemo(() => {
    return (parties || []).filter((p) =>
      isSale
        ? p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both'
        : p.party_type === 'vendor' || p.party_type === 'both'
    )
  }, [parties, isSale])

  const vendorParties = useMemo(() => {
    return (parties || []).filter((p) => p.party_type === 'vendor' || p.party_type === 'both')
  }, [parties])

  const activeParties = isSale && isVendorReturn ? vendorParties : eligibleParties

  const handleToggleVendorReturn = () => {
    if (!isSale) return
    const next = !isVendorReturn
    setIsVendorReturn(next)
    if (next) {
      setPaymentTerms('credit')
      setCashPaid(0)
      setOnlinePaid(0)
      setOnlineRef('')
      const curIsVendor = vendorParties.some((p) => String(p.id) === String(partyId))
      if (!curIsVendor) {
        setPartyId('')
        setPhone('')
      }
    } else {
      const curIsCustomer = eligibleParties.some((p) => String(p.id) === String(partyId))
      if (!curIsCustomer) {
        setPartyId('')
        setPhone('')
      }
    }
  }

  const [lines, setLines] = useState(() => {
    const raw = Array.isArray(mc.line_checks) ? mc.line_checks : []
    return raw.map((l, idx) => ({
      id: `ln_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      page_no: Math.max(1, Math.floor(Number(l.page_no) || 1)),
      label: l.label || `Line ${idx + 1}`,
      qty: l.qty ?? '',
      rate: l.rate ?? '',
      written_amount: l.written_amount ?? l.expected_amount ?? 0
    }))
  })
  const [extraCharges, setExtraCharges] = useState(() => Number(mc.extra_charges_detected) || 0)
  const [discountLess, setDiscountLess] = useState(() => Number(mc.discount_less_detected) || 0)
  const [returnLess, setReturnLess] = useState(() => Number(mc.return_less_detected) || 0)
  const [prevBalance, setPrevBalance] = useState(() => Number(mc.previous_balance_detected) || 0)
  const [writtenOnBill, setWrittenOnBill] = useState(() => Number(mc.written_new_bill_total) || 0)
  const [cashPaid, setCashPaid] = useState(() => Number(mc.cash_paid_detected) || 0)
  const [onlinePaid, setOnlinePaid] = useState(() => Number(mc.online_paid_detected) || 0)
  const [onlineRef, setOnlineRef] = useState(() => mc.online_ref_detected || '')
  const [writtenBaqaya, setWrittenBaqaya] = useState(() => Number(mc.written_balance_after_payment) || 0)

  const computed = useMemo(() => {
    const mismatches = []
    let sumCalculated = 0
    let sumWritten = 0

    const evaluatedLines = lines.map((l, idx) => {
      const q = Number(l.qty)
      const r = Number(l.rate)
      const w = Number(l.written_amount) || 0
      const hasQtyRate = Number.isFinite(q) && Number.isFinite(r) && q > 0 && r > 0
      const expected = hasQtyRate ? Math.round(q * r * 100) / 100 : w
      const lineOk = !hasQtyRate || Math.abs(expected - w) <= 1
      if (!lineOk) {
        mismatches.push(`${l.label || `Line ${idx + 1}`}: ${q} × ${fmtNumLocal(r)} = ${fmtNumLocal(expected)} (likha ${fmtNumLocal(w)})`)
      }
      sumCalculated += expected
      sumWritten += w
      return {
        line_no: idx + 1,
        page_no: Math.max(1, Math.floor(Number(l.page_no) || 1)),
        id: l.id,
        label: l.label,
        qty: hasQtyRate ? q : null,
        rate: hasQtyRate ? r : null,
        expected_amount: expected,
        written_amount: w,
        line_ok: lineOk
      }
    })

    const extra = Math.max(0, Number(extraCharges) || 0)
    const disc = Math.max(0, Number(discountLess) || 0)
    const ret = Math.max(0, Number(returnLess) || 0)
    const prev = Math.max(0, Number(prevBalance) || 0)
    const parchiTotal = Math.max(0, Number(writtenOnBill) || 0)
    const nonReturnSum = evaluatedLines.reduce((acc, ev) => {
      const isReturnLine = ret > 0 && /\b(wapsi|return)\b|واپسی/i.test(String(ev.label || ''))
      return isReturnLine ? acc : acc + (Number(ev.expected_amount) || 0)
    }, 0)
    const hasSplitReturnLine = ret > 0 && nonReturnSum < sumCalculated - 1
    const baseSum = evaluatedLines.length > 0 ? (hasSplitReturnLine ? nonReturnSum : sumCalculated) : (Number(mc.written_new_bill_total || mc.calculated_new_bill_total) || 0)
    const grossSaleTotal = Math.max(0, Math.round((baseSum + extra - disc) * 100) / 100)
    const newBillTotal = grossSaleTotal
    const netAfterReturn = Math.round((grossSaleTotal - ret) * 100) / 100
    const grandTotal = Math.round((newBillTotal + prev) * 100) / 100

    const totalDiff = Math.round((newBillTotal - parchiTotal) * 100) / 100
    const totalMismatch = evaluatedLines.length > 0 && parchiTotal > 0 && Math.abs(totalDiff) > 1
    const cPaid = Math.max(0, Number(cashPaid) || 0)
    const oPaid = Math.max(0, Number(onlinePaid) || 0)
    const wBaqaya = Math.max(0, Number(writtenBaqaya) || 0)
    const remainingAfterPayment = Math.round((netAfterReturn - cPaid - oPaid) * 100) / 100
    const minusMismatch = (cPaid > 0 || oPaid > 0) && wBaqaya > 0 && Math.abs(remainingAfterPayment - wBaqaya) > 1
    let suspectCount = 0
    const linesWithSuspects = evaluatedLines.map((ev) => {
      const suspectClues = []
      if (totalMismatch && ev.line_ok) {
        const targetAmount = Math.round((ev.expected_amount - totalDiff) * 100) / 100
        if (ev.expected_amount > 0 && Math.abs(ev.expected_amount - totalDiff) <= 1) {
          suspectClues.push({
            type: 'remove',
            label: `Line Skip/Duplicate (${fmtNumLocal(ev.expected_amount)})`,
            expected: 0
          })
        }
        if (ev.qty > 0 && ev.rate > 0 && targetAmount > 0) {
          const candRate = Math.round((targetAmount / ev.qty) * 100) / 100
          if (Number.isInteger(candRate) && candRate > 0 && countSameLenDigitDiff(ev.rate, candRate) === 1) {
            suspectClues.push({
              type: 'rate',
              label: `Rate ${fmtNumLocal(candRate)}`,
              value: candRate,
              expected: targetAmount
            })
          }
          const candQty = Math.round((targetAmount / ev.rate) * 100) / 100
          if (Number.isInteger(candQty) && candQty > 0 && countSameLenDigitDiff(ev.qty, candQty) === 1) {
            suspectClues.push({
              type: 'qty',
              label: `Qty ${candQty}`,
              value: candQty,
              expected: targetAmount
            })
          }
        }
      }
      if (suspectClues.length > 0) suspectCount += 1
      return { ...ev, suspectClues }
    })

    if (totalMismatch) {
      mismatches.push(
        `Parchi Total Farq: Lines ka sahi total Rs. ${fmtNumLocal(newBillTotal)} banta hai, parchi par Rs. ${fmtNumLocal(parchiTotal)} likha hai (Farq: Rs. ${fmtNumLocal(Math.abs(totalDiff))})`
      )
    }
    if (minusMismatch) {
      mismatches.push(
        `Minus Farq: ${fmtNumLocal(newBillTotal)} − ${fmtNumLocal(cPaid + oPaid)} = Rs. ${fmtNumLocal(remainingAfterPayment)} banta hai (parchi par ${fmtNumLocal(wBaqaya)} likha hai)`
      )
    }

    const mathOk = mismatches.length === 0 && (grossSaleTotal > 0 || ret > 0)

    let mathSummary = ''
    if (mismatches.length > 0) {
      mathSummary = mismatches.join(' | ')
    } else if (grossSaleTotal > 0 || ret > 0) {
      const parts = []
      if (evaluatedLines.length > 0) parts.push(`${evaluatedLines.length} lines = Rs. ${fmtNumLocal(baseSum)}`)
      if (extra > 0) parts.push(`+ Add Rs. ${fmtNumLocal(extra)}`)
      if (disc > 0) parts.push(`− Disc Rs. ${fmtNumLocal(disc)}`)
      if (ret > 0) parts.push(`| ↩️ Wapsi Rs. ${fmtNumLocal(ret)} (Net ${netAfterReturn >= 0 ? `Rs. ${fmtNumLocal(netAfterReturn)}` : `−Rs. ${fmtNumLocal(Math.abs(netAfterReturn))} Payable`})`)
      if (prev > 0) parts.push(`(P-B Rs. ${fmtNumLocal(prev)} alag)`)
      mathSummary = `✅ Calculation 100% Verified${parts.length ? `: ${parts.join(' ')}` : ''}`
    } else {
      mathSummary = '⚠️ Total amount 0 se bari honi chahiye'
    }

    return {
      evaluatedLines: linesWithSuspects,
      mismatches,
      totalMismatch,
      totalDiff,
      suspectCount,
      parchiTotal,
      sumCalculated: Math.round(sumCalculated * 100) / 100,
      sumWritten: Math.round(sumWritten * 100) / 100,
      extra,
      disc,
      ret,
      prev,
      cPaid,
      oPaid,
      wBaqaya,
      remainingAfterPayment,
      minusMismatch,
      grossSaleTotal,
      netAfterReturn,
      newBillTotal,
      grandTotal,
      mathOk,
      mathSummary
    }
  }, [lines, extraCharges, discountLess, returnLess, prevBalance, writtenOnBill, cashPaid, onlinePaid, writtenBaqaya, mc.written_new_bill_total, mc.calculated_new_bill_total])

  if (!data) return null

  function fmtNumLocal(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US')
  }

  const updateLine = (id, field, val) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l
        const next = { ...l, [field]: val }
        if (field === 'qty' || field === 'rate') {
          const q = Number(next.qty)
          const r = Number(next.rate)
          if (Number.isFinite(q) && Number.isFinite(r) && q > 0 && r > 0) {
            next.written_amount = Math.round(q * r * 100) / 100
          }
        }
        return next
      })
    )
  }

  const addLine = () => {
    setLines((prev) => [
      ...prev,
      {
        id: `ln_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        page_no: activePageIdx + 1,
        label: `Line ${prev.length + 1}`,
        qty: 1,
        rate: '',
        written_amount: 0
      }
    ])
  }

  const removeLine = (id) => {
    setLines((prev) => prev.filter((l) => l.id !== id))
  }

  const handleApply = () => {
    const updatedMathCheck = {
      ...mc,
      math_ok: computed.mathOk,
      mismatches: computed.mismatches,
      line_checks: computed.evaluatedLines.map(({ id, ...rest }) => rest),
      sum_line_totals: computed.sumCalculated,
      written_subtotal: computed.sumWritten,
      calculated_new_bill_total: computed.newBillTotal,
      written_new_bill_total: computed.parchiTotal > 0 ? computed.parchiTotal : computed.newBillTotal,
      extra_charges_detected: computed.extra,
      discount_less_detected: computed.disc,
      return_less_detected: computed.ret,
      previous_balance_detected: computed.prev,
      written_grand_total: computed.grandTotal,
      cash_paid_detected: computed.cPaid,
      online_paid_detected: computed.oPaid,
      online_ref_detected: onlineRef.trim(),
      written_balance_after_payment: computed.wBaqaya,
      math_summary: computed.mathSummary
    }
    const selectedPartyObj = activeParties.find((p) => String(p.id) === String(partyId)) || null
    const saveSaleAmount = computed.ret > 0 ? computed.grossSaleTotal : computed.newBillTotal
    if (onApplyCorrection) {
      onApplyCorrection(updatedMathCheck, saveSaleAmount, {
        bill_number: billNumber.trim(),
        bill_date: billDate,
        is_vendor_return: Boolean(isSale && isVendorReturn),
        payment_terms: (isSale && isVendorReturn) ? 'credit' : paymentTerms,
        party_id: partyId,
        matched_party_name: selectedPartyObj ? selectedPartyObj.name : '',
        party_name_raw: partyNameRaw.trim(),
        phone: phone.trim(),
        gross_sale_total: computed.grossSaleTotal,
        return_amount: (isSale && isVendorReturn) ? 0 : computed.ret,
        paid_cash: (isSale && isVendorReturn) ? 0 : computed.cPaid,
        paid_online: (isSale && isVendorReturn) ? 0 : computed.oPaid,
        paid_online_ref: (isSale && isVendorReturn) ? '' : onlineRef.trim(),
        notes: notes.trim(),
        photo_url: allPhotos[0] || '',
        extra_photos: allPhotos.slice(1),
        all_photos: allPhotos
      })
    }
    onClose()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1380, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isMobile ? 0 : 16 }}>
      <div style={{ background: 'var(--bg-surface)', border: isMobile ? 'none' : '1px solid var(--border-bright)', borderRadius: isMobile ? 0 : 'var(--radius-lg)', width: '100%', maxWidth: isMobile ? '100%' : (photo ? 1120 : 720), height: isMobile ? '100dvh' : 'auto', maxHeight: isMobile ? '100dvh' : '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ flexShrink: 0, padding: isMobile ? '10px 12px' : '14px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: isMobile ? '0.92rem' : '1rem', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {isMobile ? '🔍 Edit Bill' : '🔍 Side-by-Side Bill Review & Calculation Editor'}
              <span
                style={{
                  fontSize: '0.68rem',
                  padding: '2px 8px',
                  borderRadius: 10,
                  background: computed.mathOk ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)',
                  color: computed.mathOk ? 'var(--green)' : 'var(--red)'
                }}
              >
                {computed.mathOk ? '✅ MATH OK' : '🔴 MISMATCH'}
              </span>
            </h3>
            {!isMobile && (
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
                Parchi dekh kar Bill #, Date, Party, Cash/Credit, aur Qty/Price sab yahin se correct karein.
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label
              className="btn btn-secondary btn-sm"
              style={{
                cursor: uploadingPhoto ? 'wait' : 'pointer',
                borderColor: allPhotos.length > 0 ? 'rgba(34,197,94,0.5)' : 'rgba(99,102,241,0.55)',
                background: allPhotos.length > 0 ? 'rgba(34,197,94,0.12)' : 'rgba(99,102,241,0.14)',
                color: allPhotos.length > 0 ? 'var(--green)' : '#6366f1',
                fontWeight: 800,
                padding: isMobile ? '5px 8px' : undefined
              }}
              title="Bill parchi ki image attach ya extra page add karein"
            >
              {uploadingPhoto ? '⏳...' : isMobile ? `📷 (${allPhotos.length})` : (allPhotos.length > 0 ? `➕ Add Photo (${allPhotos.length})` : '📷 Attach Photo')}
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={uploadingPhoto}
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) handlePhotoUpload(e.target.files, 'append')
                  e.target.value = ''
                }}
              />
            </label>
            <button type="button" className="btn btn-secondary btn-sm" style={{ padding: isMobile ? '5px 9px' : undefined }} onClick={onClose}>✕{isMobile ? '' : ' Close'}</button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, padding: isMobile ? 10 : 18, overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'grid', gridTemplateColumns: isMobile ? '1fr' : (photo ? 'minmax(260px, 38%) 1fr' : '1fr'), gap: isMobile ? 12 : 16, alignItems: 'start' }}>
          {photo && (
            <div style={{ position: isMobile ? 'static' : 'sticky', top: 0 }}>
              {isMobile && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)' }}>📄 Parchi Photo ({activePageIdx + 1}/{allPhotos.length})</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '3px 9px' }}
                    onClick={() => setShowMobilePhoto((v) => !v)}
                  >
                    {showMobilePhoto ? '🙈 Hide Photo' : '👁️ Show Photo'}
                  </button>
                </div>
              )}
              {(!isMobile || showMobilePhoto) && (
              <>
              <WholesaleZoomableImage
                src={photo}
                alt={`Bill Parchi Page ${activePageIdx + 1}`}
                maxHeight={isMobile ? '34vh' : '66vh'}
                headerLeft={
                  allPhotos.length > 1 ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" style={{ padding: '2px 7px', fontSize: '0.7rem' }} disabled={activePageIdx <= 0} onClick={() => setActivePageIdx((i) => Math.max(0, i - 1))}>◀</button>
                      {allPhotos.map((_, pIdx) => (
                        <button
                          key={pIdx}
                          type="button"
                          onClick={() => setActivePageIdx(pIdx)}
                          style={{
                            padding: '2px 7px',
                            borderRadius: 5,
                            fontSize: '0.68rem',
                            fontWeight: activePageIdx === pIdx ? 800 : 600,
                            cursor: 'pointer',
                            border: activePageIdx === pIdx ? '1px solid #8b5cf6' : '1px solid var(--border)',
                            background: activePageIdx === pIdx ? '#8b5cf6' : 'var(--bg-card)',
                            color: activePageIdx === pIdx ? '#fff' : 'var(--text-secondary)'
                          }}
                        >
                          Pg {pIdx + 1}
                        </button>
                      ))}
                      <button type="button" className="btn btn-secondary btn-sm" style={{ padding: '2px 7px', fontSize: '0.7rem' }} disabled={activePageIdx >= allPhotos.length - 1} onClick={() => setActivePageIdx((i) => Math.min(allPhotos.length - 1, i + 1))}>▶</button>
                    </div>
                  ) : (
                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)' }}>📄 Page 1/1</span>
                  )
                }
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <label className="btn btn-secondary btn-sm" style={{ flex: 1, justifyContent: 'center', cursor: uploadingPhoto ? 'wait' : 'pointer', fontSize: '0.72rem', fontWeight: 700 }}>
                  {uploadingPhoto ? '⏳...' : '➕ Add Page'}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    disabled={uploadingPhoto}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files?.length) handlePhotoUpload(e.target.files, 'append')
                      e.target.value = ''
                    }}
                  />
                </label>
                <label className="btn btn-secondary btn-sm" style={{ flex: 1, justifyContent: 'center', cursor: uploadingPhoto ? 'wait' : 'pointer', fontSize: '0.72rem', fontWeight: 700 }}>
                  🔄 Replace
                  <input
                    type="file"
                    accept="image/*"
                    disabled={uploadingPhoto}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files?.length) handlePhotoUpload(e.target.files, 'replace')
                      e.target.value = ''
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRemoveCurrentPhoto}
                  disabled={uploadingPhoto}
                  style={{ color: 'var(--red)', fontSize: '0.72rem', fontWeight: 700 }}
                  title="Current page ki photo hatayein"
                >
                  ✕
                </button>
              </div>
              </>
              )}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Saved / Already Posted Working Summary Banner (when editing an existing DB bill) */}
            {data?.bill_id && data?.saved_snapshot && (() => {
              const snap = data.saved_snapshot
              const isVendRet = snap.bill_category === 'purchase_return'
              const isRet = snap.bill_category === 'sale_return' || isVendRet
              const isHoldBill = Boolean(snap.is_hold)
              const isVoidBill = Boolean(snap.is_void)
              const netAfterRet = Math.max(0, (snap.total_amount || 0) - (snap.return_amount || 0))
              const totalPaid = (snap.paid_cash || 0) + (snap.paid_online || 0)
              const baqaya = Math.max(0, Math.round((netAfterRet - totalPaid) * 100) / 100)
              const bannerTheme = isVoidBill
                ? { bg: 'rgba(148,163,184,0.12)', border: 'rgba(148,163,184,0.45)', titleColor: 'var(--text-secondary)', title: '🚫 VOID / CANCELLED BILL' }
                : isHoldBill
                  ? { bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.48)', titleColor: '#d97706', title: '⏳ CURRENTLY ON HOLD (Khate mein post nahi hua)' }
                  : isVendRet
                    ? { bg: 'rgba(124,58,237,0.12)', border: 'rgba(124,58,237,0.48)', titleColor: '#7c3aed', title: '📦 ALREADY POSTED AS VENDOR RETURN (Sale Book • −DENE)' }
                    : isRet
                      ? { bg: 'rgba(225,29,72,0.1)', border: 'rgba(225,29,72,0.42)', titleColor: '#e11d48', title: '↩️ ALREADY POSTED AS SALES RETURN / WAPSI' }
                      : { bg: 'rgba(16,185,129,0.1)', border: 'rgba(16,185,129,0.42)', titleColor: '#10b981', title: '✅ ALREADY SAVED & POSTED IN KHATA' }
              return (
                <div
                  style={{
                    background: bannerTheme.bg,
                    border: `1px solid ${bannerTheme.border}`,
                    borderRadius: 10,
                    padding: '10px 13px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ fontSize: '0.77rem', fontWeight: 900, color: bannerTheme.titleColor }}>
                      {bannerTheme.title}
                    </span>
                    {!isVoidBill && !isHoldBill && (
                      <span
                        style={{
                          fontSize: '0.68rem',
                          fontWeight: 800,
                          padding: '2px 8px',
                          borderRadius: 99,
                          background: snap.is_verified ? 'rgba(16,185,129,0.18)' : 'rgba(59,130,246,0.16)',
                          color: snap.is_verified ? '#10b981' : '#2563eb',
                          border: `1px solid ${snap.is_verified ? 'rgba(16,185,129,0.45)' : 'rgba(59,130,246,0.45)'}`
                        }}
                      >
                        {snap.is_verified ? `🛡️ Admin Verified${snap.verified_by ? ` (${snap.verified_by})` : ''}` : '🔍 Unverified'}
                      </span>
                    )}
                  </div>

                  {!isVoidBill && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: '0.72rem', fontWeight: 700 }}>
                      <span style={{ padding: '2px 8px', borderRadius: 6, background: 'var(--bg-surface)', border: '1px solid var(--border)', color: isRet ? '#e11d48' : 'var(--text-primary)' }}>
                        {isRet ? `Return: -${fmtRs(snap.total_amount)}` : `Saved Bill: ${fmtRs(snap.total_amount)}`}
                      </span>
                      <span style={{ padding: '2px 8px', borderRadius: 6, background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                        {snap.payment_terms === 'cash' ? '💵 Cash Bill' : '📒 Credit / Khata'}
                      </span>
                      {snap.discount_amount > 0 && (
                        <span style={{ padding: '2px 8px', borderRadius: 6, background: 'rgba(245,158,11,0.14)', color: '#d97706' }}>
                          🏷️ Discount: -{fmtRs(snap.discount_amount)}
                        </span>
                      )}
                      {snap.extra_charges > 0 && (
                        <span style={{ padding: '2px 8px', borderRadius: 6, background: 'rgba(99,102,241,0.14)', color: '#6366f1' }}>
                          ➕ Extra: +{fmtRs(snap.extra_charges)}
                        </span>
                      )}
                      {snap.return_amount > 0 && (
                        <span style={{ padding: '2px 8px', borderRadius: 6, background: 'rgba(225,29,72,0.12)', color: '#e11d48' }}>
                          ↩️ Wapsi: -{fmtRs(snap.return_amount)}
                        </span>
                      )}
                      {snap.paid_cash > 0 && (
                        <span style={{ padding: '2px 8px', borderRadius: 6, background: 'rgba(34,197,94,0.14)', color: 'var(--green)' }}>
                          💵 Cash Paid: {fmtRs(snap.paid_cash)}
                        </span>
                      )}
                      {snap.paid_online > 0 && (
                        <span style={{ padding: '2px 8px', borderRadius: 6, background: 'rgba(59,130,246,0.14)', color: '#2563eb' }}>
                          🏦 Online Paid: {fmtRs(snap.paid_online)}{snap.paid_online_ref ? ` (${snap.paid_online_ref})` : ''}
                        </span>
                      )}
                      {!isRet && !isHoldBill && (
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: baqaya <= 1 ? 'rgba(16,185,129,0.15)' : 'rgba(245,158,11,0.15)',
                            color: baqaya <= 1 ? '#10b981' : '#d97706'
                          }}
                        >
                          {baqaya <= 1 ? '✅ Rs. 0 Settled' : `⏳ Baqaya: ${fmtRs(baqaya)} Lene`}
                        </span>
                      )}
                    </div>
                  )}

                  <div style={{ fontSize: '0.69rem', color: 'var(--text-muted)' }}>
                    {isHoldBill
                      ? 'Yeh bill abhi Hold par hai — details verify kar ke neeche se Finalize / Save karein.'
                      : 'Pehlay ki saved working neeche loaded hai — dubara entry ki zaroorat nahi, sirf koi change karna ho tab Save dabayein.'}
                  </div>
                </div>
              )
            })()}

            {/* Editable Bill Header Details */}
            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10 }}>
              <div>
                <label className="form-label" style={{ fontSize: '0.7rem' }}>Bill # *</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.8rem', fontWeight: 700 }}
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  placeholder="Bill #"
                />
              </div>

              <div>
                <label className="form-label" style={{ fontSize: '0.7rem' }}>Bill Date</label>
                <input
                  type="date"
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.8rem' }}
                  value={billDate}
                  onChange={(e) => setBillDate(e.target.value)}
                />
                {data?.detected_date && data.detected_date !== billDate && (
                  <div
                    onClick={() => setBillDate(data.detected_date)}
                    style={{ fontSize: '0.67rem', color: '#f59e0b', marginTop: 2, cursor: 'pointer', textDecoration: 'underline' }}
                    title="Click to apply date read from bill"
                  >
                    Parchi Date: {fmtDate(data.detected_date)} (Use)
                  </div>
                )}
              </div>

              <div>
                <label className="form-label" style={{ fontSize: '0.7rem' }}>
                  {isSale && isVendorReturn ? 'Bill Type (Manual)' : 'Cash / Credit *'}
                </label>
                {isSale && isVendorReturn ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '6px 8px', borderRadius: 6, background: 'rgba(124,58,237,0.16)', border: '1px solid rgba(124,58,237,0.45)', color: '#7c3aed', fontSize: '0.73rem', fontWeight: 800 }}>
                    📦 Vendor Return (−DENE)
                  </div>
                ) : (
                  <div style={{ display: 'flex', background: 'var(--bg-surface)', borderRadius: 6, padding: 2, border: '1px solid var(--border)' }}>
                    <button
                      type="button"
                      onClick={() => setPaymentTerms('cash')}
                      style={{
                        flex: 1, border: 'none', borderRadius: 4, padding: '5px 6px', cursor: 'pointer', fontSize: '0.73rem', fontWeight: 700,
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
                        flex: 1, border: 'none', borderRadius: 4, padding: '5px 6px', cursor: 'pointer', fontSize: '0.73rem', fontWeight: 700,
                        background: paymentTerms === 'credit' ? '#f59e0b' : 'transparent',
                        color: paymentTerms === 'credit' ? '#111' : 'var(--text-secondary)'
                      }}
                    >
                      📒 Credit
                    </button>
                  </div>
                )}
              </div>

              <div style={{ gridColumn: 'span 2' }}>
                <label className="form-label" style={{ fontSize: '0.7rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ color: isSale && isVendorReturn ? '#7c3aed' : undefined, fontWeight: isSale && isVendorReturn ? 800 : undefined }}>
                    {isSale && isVendorReturn
                      ? '📦 Vendor (Maal Wapsi) *'
                      : `Party / Customer ${paymentTerms === 'credit' ? '*' : '(Optional)'}`}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {data?.party_name_raw && (
                      <span style={{ color: partyId ? 'var(--green)' : '#f59e0b', fontWeight: 600 }}>
                        AI Read: "{data.party_name_raw}"
                      </span>
                    )}
                    {isSale && (
                      <button
                        type="button"
                        onClick={handleToggleVendorReturn}
                        style={{
                          padding: '2px 8px',
                          borderRadius: 6,
                          fontSize: '0.67rem',
                          fontWeight: 800,
                          cursor: 'pointer',
                          border: isVendorReturn ? '1px solid #7c3aed' : '1px solid rgba(124,58,237,0.45)',
                          background: isVendorReturn ? '#7c3aed' : 'rgba(124,58,237,0.1)',
                          color: isVendorReturn ? '#fff' : '#7c3aed'
                        }}
                        title="Sale Book par Vendor ko Maal Wapsi bhejne ke liye manually Vendor mode on/off karein"
                      >
                        {isVendorReturn ? '✕ Back to Customer Sale' : '📦 Vendor Return'}
                      </button>
                    )}
                  </span>
                </label>
                {isSale && isVendorReturn && (
                  <div style={{ marginBottom: 6, padding: '5px 8px', borderRadius: 6, background: 'rgba(124,58,237,0.1)', border: '1px solid rgba(124,58,237,0.35)', fontSize: '0.68rem', fontWeight: 700, color: '#7c3aed' }}>
                    📦 Manual Vendor Return: Sirf Vendor list open hai — yeh bill Customer Sale mein count nahi hoga, seedha Vendor ke khate se DENE minus karega.
                  </div>
                )}
                <div style={{ display: 'flex', gap: 6 }}>
                  <WholesalePartySearchSelect
                    parties={activeParties}
                    value={partyId}
                    compact
                    emptyLabel={
                      isSale && isVendorReturn
                        ? '— Select Vendor (Maal Wapsi) —'
                        : paymentTerms === 'cash' ? '— Select Cash Customer —' : '— Select Party —'
                    }
                    onChange={(val) => {
                      const prevParty = activeParties.find((x) => String(x.id) === String(partyId))
                      setPartyId(val)
                      if (val) {
                        const p = activeParties.find((x) => String(x.id) === String(val))
                        if (!(isSale && isVendorReturn)) {
                          setPaymentTerms(p?.party_type === 'cash_customer' ? 'cash' : 'credit')
                        }
                        if (p?.phone) {
                          setPhone(p.phone)
                        } else if (prevParty?.phone && phone === prevParty.phone) {
                          setPhone('')
                        }
                      } else if (prevParty?.phone && phone === prevParty.phone) {
                        setPhone('')
                      }
                    }}
                  />
                  {!(isSale && isVendorReturn) && paymentTerms === 'cash' && !partyId && (
                    <input
                      className="form-input"
                      style={{ padding: '5px 8px', fontSize: '0.8rem', width: 135 }}
                      placeholder="Customer name"
                      value={partyNameRaw}
                      onChange={(e) => setPartyNameRaw(e.target.value)}
                    />
                  )}
                </div>
                {isSale && !isVendorReturn && !partyId && onOpenNewParty && (partyNameRaw.trim() || phone.trim()) && (
                  <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ padding: '2px 8px', fontSize: '0.68rem', color: 'var(--green)', borderColor: 'rgba(34,197,94,0.4)' }}
                      onClick={() =>
                        onOpenNewParty(
                          'cash_customer',
                          { name: partyNameRaw.trim(), phone: phone.trim(), city: data?.city || '' },
                          (created) => {
                            if (created?.id) {
                              setPartyId(String(created.id))
                              setPaymentTerms(created.party_type === 'cash_customer' ? 'cash' : 'credit')
                              if (created.phone) setPhone(created.phone)
                            }
                          }
                        )
                      }
                    >
                      ➕ Save as Cash Customer
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="form-label" style={{ fontSize: '0.7rem' }}>Phone # (Optional)</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.8rem' }}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567"
                />
              </div>

              <div>
                <label className="form-label" style={{ fontSize: '0.7rem' }}>Note / Detail</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.8rem' }}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note"
                />
              </div>
            </div>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                fontSize: '0.8rem',
                fontWeight: 700,
                background: computed.mathOk ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                color: computed.mathOk ? 'var(--green)' : 'var(--red)',
                border: `1px solid ${computed.mathOk ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'}`
              }}
            >
              <div>{computed.mathSummary}</div>
              {computed.totalMismatch && (
                <div style={{ marginTop: 4, fontSize: '0.73rem', fontWeight: 600, color: computed.suspectCount > 0 ? '#d97706' : 'var(--text-secondary)' }}>
                  {computed.suspectCount > 0
                    ? `🟠 Neeche ${computed.suspectCount} suspect line(s) Amber highlight ki gayi hain jahan 1-digit farq se Rs. ${fmtNumLocal(Math.abs(computed.totalDiff))} ka difference aa sakta hai.`
                    : `ℹ️ Koi single-line 1-digit match nahi mila — har line parchi se milayein ya agar parchi ka total khud ghalat jama hua hai to "Use Formula" dabayein.`}
                  {computed.remainingAfterPayment > 1 && (
                    <span style={{ color: '#f59e0b', marginLeft: 8 }}>
                      (⏳ Standing Baqaya — Khate mein LENE rahega)
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Editable Lines Table */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.7rem', textAlign: 'left' }}>
                      <th style={{ padding: '8px 8px' }}>Item / Line</th>
                      <th style={{ padding: '8px 6px', width: 68, textAlign: 'right' }}>Qty</th>
                      <th style={{ padding: '8px 6px', width: 85, textAlign: 'right' }}>Rate / Price</th>
                      <th style={{ padding: '8px 8px', textAlign: 'right' }}>Formula Total</th>
                      <th style={{ padding: '8px 6px', width: 92, textAlign: 'right' }}>Bill Likha</th>
                      <th style={{ padding: '8px 6px', width: 58, textAlign: 'center' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {computed.evaluatedLines.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)' }}>
                          Koi line item nahi — neeche "➕ Add Line" se enter karein ya Extra Charges edit karein.
                        </td>
                      </tr>
                    ) : (
                      computed.evaluatedLines.map((ev, idx) => {
                        const rawLine = lines[idx]
                        const isSuspect = ev.line_ok && ev.suspectClues?.length > 0
                        const rowBg = !ev.line_ok
                          ? 'rgba(239,68,68,0.08)'
                          : isSuspect
                            ? 'rgba(245,158,11,0.11)'
                            : 'transparent'
                        const leftBorder = !ev.line_ok
                          ? '3px solid var(--red)'
                          : isSuspect
                            ? '3px solid #f59e0b'
                            : '3px solid transparent'
                        return (
                          <React.Fragment key={ev.id}>
                          <tr
                            onClick={() => {
                              const targetIdx = Math.max(0, Math.min(allPhotos.length - 1, (Number(rawLine.page_no) || 1) - 1))
                              if (allPhotos.length > 1) setActivePageIdx(targetIdx)
                            }}
                            style={{ borderTop: '1px solid var(--border)', borderLeft: leftBorder, background: rowBg, cursor: allPhotos.length > 1 ? 'pointer' : undefined }}
                          >
                            <td style={{ padding: '6px 8px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                {(allPhotos.length > 1 || (rawLine.page_no && rawLine.page_no > 1)) && (
                                  <span
                                    style={{
                                      fontSize: '0.64rem',
                                      fontWeight: 800,
                                      padding: '1px 5px',
                                      borderRadius: 4,
                                      background: (rawLine.page_no || 1) === activePageIdx + 1 ? 'rgba(139,92,246,0.2)' : 'var(--bg-elevated)',
                                      color: (rawLine.page_no || 1) === activePageIdx + 1 ? '#a78bfa' : 'var(--text-muted)',
                                      border: '1px solid var(--border)',
                                      flexShrink: 0
                                    }}
                                    title={`Page ${rawLine.page_no || 1} — click to view photo`}
                                  >
                                    P{rawLine.page_no || 1}
                                  </span>
                                )}
                                <input
                                  className="form-input"
                                  style={{ padding: '4px 6px', fontSize: '0.77rem' }}
                                  value={rawLine.label}
                                  onChange={(e) => updateLine(ev.id, 'label', e.target.value)}
                                />
                              </div>
                            </td>
                            <td style={{ padding: '6px 6px' }}>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                className="form-input"
                                style={{ padding: '4px 6px', fontSize: '0.77rem', textAlign: 'right' }}
                                value={rawLine.qty}
                                onChange={(e) => updateLine(ev.id, 'qty', e.target.value)}
                                placeholder="Qty"
                              />
                            </td>
                            <td style={{ padding: '6px 6px' }}>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                className="form-input"
                                style={{ padding: '4px 6px', fontSize: '0.77rem', textAlign: 'right' }}
                                value={rawLine.rate}
                                onChange={(e) => updateLine(ev.id, 'rate', e.target.value)}
                                placeholder="Price"
                              />
                            </td>
                            <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', color: !ev.line_ok ? 'var(--red)' : isSuspect ? '#d97706' : undefined }}>
                              {fmtRs(ev.expected_amount)}
                            </td>
                            <td style={{ padding: '6px 6px' }}>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                className="form-input"
                                style={{
                                  padding: '4px 6px', fontSize: '0.77rem', textAlign: 'right', fontWeight: 700,
                                  color: !ev.line_ok ? 'var(--red)' : isSuspect ? '#d97706' : 'var(--text-primary)'
                                }}
                                value={rawLine.written_amount}
                                onChange={(e) => updateLine(ev.id, 'written_amount', e.target.value)}
                              />
                            </td>
                            <td style={{ padding: '6px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                              <span style={{ marginRight: 4 }} title={!ev.line_ok ? 'Formula mismatch' : isSuspect ? 'Possible total difference source' : 'Verified'}>
                                {!ev.line_ok ? '🔴' : isSuspect ? '🟠' : '✅'}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeLine(ev.id)}
                                title="Remove line"
                                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--red)', fontSize: '0.82rem' }}
                              >
                                🗑️
                              </button>
                            </td>
                          </tr>
                          {isSuspect && (
                            <tr style={{ background: 'rgba(245,158,11,0.08)', borderLeft: '3px solid #f59e0b' }}>
                              <td colSpan={6} style={{ padding: '4px 10px 7px', fontSize: '0.72rem', color: '#b45309' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 700 }}>
                                    🟠 Suspect Difference ({fmtRs(Math.abs(computed.totalDiff))}):
                                  </span>
                                  {ev.suspectClues.map((clue, cIdx) => (
                                    <button
                                      key={cIdx}
                                      type="button"
                                      onClick={() => {
                                        if (clue.type === 'remove') removeLine(ev.id)
                                        else if (clue.type === 'rate') updateLine(ev.id, 'rate', clue.value)
                                        else if (clue.type === 'qty') updateLine(ev.id, 'qty', clue.value)
                                      }}
                                      style={{
                                        border: '1px solid rgba(245,158,11,0.45)',
                                        background: 'rgba(245,158,11,0.18)',
                                        color: '#b45309',
                                        borderRadius: 6,
                                        padding: '2px 8px',
                                        fontSize: '0.7rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                      }}
                                      title="Parchi par check kar ke 1-click apply karein"
                                    >
                                      Apply {clue.label} {clue.type !== 'remove' ? `(= ${fmtRs(clue.expected)})` : ''}
                                    </button>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                          </React.Fragment>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={addLine}>
                  ➕ Add Line Item
                </button>
                <span style={{ fontSize: '0.76rem', fontWeight: 700 }}>
                  Lines Formula Sum: <strong style={{ color: 'var(--brand)' }}>{fmtRs(computed.sumCalculated)}</strong>
                </span>
              </div>
            </div>

            {/* Editable Totals Breakdown Box */}
            <div style={{ background: 'var(--bg-elevated)', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.82rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Extra Charges / ADD (Rs):</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  className="form-input"
                  style={{ width: 130, padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}
                  value={extraCharges}
                  onChange={(e) => setExtraCharges(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ color: '#f59e0b', fontWeight: 600 }}>🏷️ Discount / Chhoot (− Rs):</span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {computed.totalMismatch && computed.totalDiff > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setDiscountLess((prev) => Math.round(((Number(prev) || 0) + computed.totalDiff) * 100) / 100)}
                      style={{ fontSize: '0.68rem', padding: '2px 7px', color: '#d97706', borderColor: 'rgba(245,158,11,0.45)' }}
                      title="Lines aur Parchi Total ka farq Discount mein daalein"
                    >
                      + Farq ({fmtRs(computed.totalDiff)}) as Disc
                    </button>
                  )}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="form-input"
                    style={{ width: 130, padding: '4px 8px', textAlign: 'right', fontWeight: 700, color: computed.disc > 0 ? '#d97706' : undefined }}
                    value={discountLess}
                    onChange={(e) => setDiscountLess(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--red)', fontWeight: 600 }}>↩️ Maal Wapsi / Return (− Rs):</span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {computed.totalMismatch && computed.totalDiff > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setReturnLess((prev) => Math.round(((Number(prev) || 0) + computed.totalDiff) * 100) / 100)}
                      style={{ fontSize: '0.68rem', padding: '2px 7px', color: 'var(--red)', borderColor: 'rgba(239,68,68,0.4)' }}
                      title="Lines aur Parchi Total ka farq Return Stock (Wapsi) mein daalein"
                    >
                      + Farq ({fmtRs(computed.totalDiff)}) as Wapsi
                    </button>
                  )}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="form-input"
                    style={{ width: 130, padding: '4px 8px', textAlign: 'right', fontWeight: 700, color: computed.ret > 0 ? 'var(--red)' : undefined }}
                    value={returnLess}
                    onChange={(e) => setReturnLess(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--text-muted)' }}>Purana Baqaya (P-B — Naye Bill se alag):</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  className="form-input"
                  style={{ width: 130, padding: '4px 8px', textAlign: 'right' }}
                  value={prevBalance}
                  onChange={(e) => setPrevBalance(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: computed.totalMismatch ? 'var(--red)' : 'var(--text-secondary)', fontWeight: computed.totalMismatch ? 700 : 400 }}>
                  {computed.totalMismatch ? '🔴 Parchi Par Likha Total (Mismatch!):' : 'Parchi Par Likha Total:'}
                </span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {computed.totalMismatch && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setWrittenOnBill(computed.newBillTotal)}
                      style={{ fontSize: '0.7rem', padding: '3px 8px', color: 'var(--green)', borderColor: 'rgba(34,197,94,0.4)' }}
                      title="Sahi Formula Total ko Parchi Total par sync karein"
                    >
                      Use Formula ({fmtRs(computed.newBillTotal)})
                    </button>
                  )}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="form-input"
                    style={{
                      width: 130, padding: '4px 8px', textAlign: 'right', fontWeight: 700,
                      color: computed.totalMismatch ? 'var(--red)' : 'var(--text-primary)',
                      borderColor: computed.totalMismatch ? 'var(--red)' : undefined
                    }}
                    value={writtenOnBill}
                    onChange={(e) => setWrittenOnBill(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 2, fontSize: '0.94rem' }}>
                <span style={{ fontWeight: 800, color: isSale && isVendorReturn ? '#7c3aed' : undefined }}>
                  {isSale && isVendorReturn ? '📦 Vendor Return Total (−DENE):' : '✅ Aaj Ka Sale Bill Total:'}
                </span>
                <strong style={{ color: isSale && isVendorReturn ? '#7c3aed' : 'var(--green)', fontSize: '1.02rem' }}>{fmtRs(computed.grossSaleTotal)}</strong>
              </div>
              {computed.ret > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', fontWeight: 700, color: computed.netAfterReturn < 0 ? 'var(--red)' : '#d97706' }}>
                  <span>📊 Net Ledger Impact (Sale {fmtRs(computed.grossSaleTotal)} − Wapsi {fmtRs(computed.ret)}):</span>
                  <span>
                    {computed.netAfterReturn >= 0
                      ? fmtRs(computed.netAfterReturn)
                      : `−${fmtRs(Math.abs(computed.netAfterReturn))} (Payable / Credit)`}
                  </span>
                </div>
              )}
              {computed.prev > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                  <span>Parchi Grand Total (Corrected + P-B):</span>
                  <span>{fmtRs(computed.grandTotal)}</span>
                  {computed.remainingAfterPayment > 1 && (
                    <span style={{ color: '#f59e0b', marginLeft: 8 }}>
                      (⏳ Standing Baqaya — Khate mein LENE rahega)
                    </span>
                  )}
                </div>
              )}

              {/* Payment Split: ONLY for Cash bills (Credit party payments come strictly from Day Book!) */}
              {isSale && isVendorReturn ? (
                <div style={{ borderTop: '1px dashed var(--border)', paddingTop: 8, marginTop: 4 }}>
                  <div style={{ padding: '7px 10px', borderRadius: 8, background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.38)', fontSize: '0.73rem', fontWeight: 700, color: '#7c3aed' }}>
                    📦 Vendor Return (Sale Book): Yeh amount seedha selected Vendor ke khate se DENE kam karegi — Customer Sales aur Day Book par iska koi asar nahi hoga.
                  </div>
                </div>
              ) : paymentTerms === 'credit' ? (
                <div style={{ borderTop: '1px dashed var(--border)', paddingTop: 8, marginTop: 4 }}>
                  <div style={{ padding: '7px 10px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.35)', fontSize: '0.73rem', fontWeight: 700, color: '#0284c7' }}>
                    📒 Credit Party Rule: Is bill se sirf Sale (+Lene) Ledger me jaye ga — Credit party ki payment sirf Day Book se enter/scan karein (Day Book me koi auto-entry nahi banegi).
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ borderTop: '1px dashed var(--border)', paddingTop: 8, marginTop: 4, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.68rem' }}>💵 Cash Paid (−)</label>
                      <input type="number" min="0" step="any" className="form-input" style={{ padding: '4px 6px', textAlign: 'right', fontWeight: 700 }} value={cashPaid} onChange={(e) => setCashPaid(e.target.value)} />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.68rem' }}>🏦 Online Paid (−)</label>
                      <input type="number" min="0" step="any" className="form-input" style={{ padding: '4px 6px', textAlign: 'right', fontWeight: 700 }} value={onlinePaid} onChange={(e) => setOnlinePaid(e.target.value)} />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.68rem' }}>Online Ref (MR/MA)</label>
                      <input className="form-input" style={{ padding: '4px 6px' }} placeholder="e.g. MR" value={onlineRef} onChange={(e) => setOnlineRef(e.target.value)} />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: '0.68rem', color: computed.minusMismatch ? 'var(--red)' : undefined }}>Baqaya Likha</label>
                      <input type="number" min="0" step="any" className="form-input" style={{ padding: '4px 6px', textAlign: 'right', borderColor: computed.minusMismatch ? 'var(--red)' : undefined }} value={writtenBaqaya} onChange={(e) => setWrittenBaqaya(e.target.value)} />
                    </div>
                  </div>
                  <div style={{ fontSize: '0.69rem', fontWeight: 700, color: '#059669' }}>
                    💵 Cash Bill Payment: Seedha is Cash Party ke Ledger me hit hogi (Day Book me koi auto-entry nahi banegi).
                  </div>
                </>
              )}
              {/* 1-Click Full Payment Quickies (Cash Bills only) */}
              {paymentTerms === 'cash' && computed.netAfterReturn > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                  <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)' }}>⚡ Payment Quickies:</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.69rem', padding: '2px 8px', color: 'var(--green)', borderColor: 'rgba(34,197,94,0.4)', fontWeight: 700 }}
                    onClick={() => {
                      setCashPaid(computed.netAfterReturn)
                      setOnlinePaid(0)
                      setWrittenBaqaya(0)
                    }}
                  >
                    💵 Full Cash ({fmtRs(computed.netAfterReturn)})
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.69rem', padding: '2px 8px', color: '#38bdf8', borderColor: 'rgba(56,189,248,0.4)', fontWeight: 700 }}
                    onClick={() => {
                      setOnlinePaid(computed.netAfterReturn)
                      setCashPaid(0)
                      setWrittenBaqaya(0)
                    }}
                  >
                    🏦 Full Online ({fmtRs(computed.netAfterReturn)})
                  </button>
                  {['M', 'MR', 'MA', 'MH'].map((code) => (
                    <button
                      key={code}
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{
                        fontSize: '0.68rem',
                        padding: '2px 7px',
                        fontWeight: 700,
                        borderColor: onlineRef === code ? '#8b5cf6' : undefined,
                        background: onlineRef === code ? 'rgba(139,92,246,0.16)' : undefined
                      }}
                      onClick={() => setOnlineRef(code)}
                    >
                      {code}
                    </button>
                  ))}
                  {(computed.cPaid > 0 || computed.oPaid > 0) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.68rem', padding: '2px 7px', color: 'var(--text-muted)' }}
                      onClick={() => {
                        setCashPaid(0)
                        setOnlinePaid(0)
                      }}
                    >
                      🧹 Clear Paid
                    </button>
                  )}
                </div>
              )}
              {(computed.cPaid > 0 || computed.oPaid > 0) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: computed.remainingAfterPayment <= 0 ? 'var(--green)' : '#f59e0b', fontWeight: 700 }}>
                  <span>Remaining Baqaya (Bill − Cash − Online):</span>
                  <span>{fmtRs(Math.max(0, computed.remainingAfterPayment))}</span>
                  {computed.remainingAfterPayment > 1 && (
                    <span style={{ color: '#f59e0b', marginLeft: 8 }}>
                      (⏳ Standing Baqaya — Khate mein LENE rahega)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div style={{ flexShrink: 0, padding: isMobile ? '10px 12px calc(10px + env(safe-area-inset-bottom, 0px))' : '12px 20px', background: 'var(--bg-elevated)', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {onDeleteBill && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ color: 'var(--red)' }}
                onClick={onDeleteBill}
              >
                🗑️ Delete Bill
              </button>
            )}
            <label
              className="btn btn-secondary btn-sm"
              style={{
                cursor: uploadingPhoto ? 'wait' : 'pointer',
                borderColor: allPhotos.length > 0 ? 'rgba(34,197,94,0.45)' : 'rgba(99,102,241,0.5)',
                color: allPhotos.length > 0 ? 'var(--green)' : '#6366f1',
                fontWeight: 700
              }}
            >
              {uploadingPhoto ? '⏳ Uploading...' : allPhotos.length > 0 ? `🖼️ Photos (${allPhotos.length}) · + Add` : '📷 Attach Parchi Image'}
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={uploadingPhoto}
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) handlePhotoUpload(e.target.files, 'append')
                  e.target.value = ''
                }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            {onApplyCorrection && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleApply}
                disabled={computed.grossSaleTotal <= 0 && computed.ret <= 0}
                style={{ background: data?.bill_category === 'sale_return' ? '#e11d48' : '#16a34a', borderColor: data?.bill_category === 'sale_return' ? '#e11d48' : '#16a34a', fontWeight: 700 }}
              >
                {data?.bill_id && !data?.is_hold
                  ? data?.bill_category === 'sale_return'
                    ? `💾 Save Return Updates (-${fmtRs(computed.grossSaleTotal)})`
                    : `💾 Save Updates (${fmtRs(computed.grossSaleTotal)}${computed.ret > 0 ? ` − Wapsi ${fmtRs(computed.ret)}` : ''})`
                  : `✅ Apply Changes (${fmtRs(computed.grossSaleTotal)}${computed.ret > 0 ? ` − Wapsi ${fmtRs(computed.ret)}` : ''})`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function WholesaleBulkAiScanModal({
  mode = 'sale',
  selectedDate,
  parties = [],
  existingBills = [],
  token,
  addToast,
  onClose,
  onSavedAny,
  onOpenNewParty,
  onPreviewPhoto
}) {
  const isMobile = useIsCompactViewport(768)
  const isSale = mode === 'sale'
  const draftScope = isSale ? 'sale' : 'purchase'
  const localDraftKey = `trace_ws_ai_draft_${draftScope}`
  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const hydratedRef = useRef(false)
  const lastLoadedMsRef = useRef(0)
  const [showMobileTools, setShowMobileTools] = useState(false)
  const [showMobilePhoto, setShowMobilePhoto] = useState(true)

  const readInitialLocalDraft = () => {
    try {
      const raw = localStorage.getItem(localDraftKey)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch (_) {
      return null
    }
  }
  const initDraft = useMemo(() => readInitialLocalDraft(), [localDraftKey])

  const hydrateDraftRows = (rawRows) => {
    if (!Array.isArray(rawRows)) return []
    return rawRows
      .filter((r) => r && (r.photo_url || r.previewUrl || r.bill_number || r.party_name_raw))
      .map((r) => {
        const cleanPhoto = r.photo_url || (r.previewUrl && !String(r.previewUrl).startsWith('data:') ? r.previewUrl : '')
        const cleanExtras = Array.isArray(r.extra_photos) ? r.extra_photos.filter((u) => u && !String(u).startsWith('data:')) : []
        const allPrev = [cleanPhoto, ...cleanExtras].filter(Boolean)
        return {
          ...r,
          status: (r.status === 'scanning' || r.status === 'queued') ? 'ready' : (r.status || 'ready'),
          previewUrl: cleanPhoto,
          photo_url: cleanPhoto,
          extra_photos: cleanExtras,
          all_previews: allPrev
        }
      })
  }

  const [rows, setRows] = useState(() => hydrateDraftRows(initDraft?.rows))
  const [isScanning, setIsScanning] = useState(false)
  const [approvingAll, setApprovingAll] = useState(false)
  const [batchDate, setBatchDate] = useState(() => initDraft?.batchDate || selectedDate)
  const [dateConfirmed, setDateConfirmed] = useState(() => Boolean(initDraft?.dateConfirmed || (Array.isArray(initDraft?.rows) && initDraft.rows.length > 0)))
  const [reviewStep, setReviewStep] = useState(() => initDraft?.reviewStep || (typeof window !== 'undefined' && window.innerWidth < 768 ? 'all' : 'series')) // 'series' | 'party' | 'math' | 'terms' | 'all'
  const [singleView, setSingleView] = useState(() => (initDraft?.singleView !== undefined ? Boolean(initDraft.singleView) : true))
  const [focusIndex, setFocusIndex] = useState(() => Number(initDraft?.focusIndex) || 0)
  const [selectedUids, setSelectedUids] = useState([])

  useEffect(() => {
    lastLoadedMsRef.current = Number(initDraft?.updated_at_ms) || 0
    let cancelled = false
    ;(async () => {
      try {
        const res = await wsFetch(`/ai-scan-draft?scope=${draftScope}`, { token })
        const remote = res?.data
        if (!cancelled && remote && Array.isArray(remote.rows) && remote.rows.length > 0) {
          const remoteMs = Number(remote.updated_at_ms) || 0
          if (remoteMs > lastLoadedMsRef.current || rows.length === 0) {
            const hydrated = hydrateDraftRows(remote.rows)
            if (hydrated.length > 0) {
              setRows(hydrated)
              if (remote.batchDate) setBatchDate(remote.batchDate)
              setDateConfirmed(true)
              if (remote.reviewStep) setReviewStep(remote.reviewStep)
              if (remote.singleView !== undefined) setSingleView(Boolean(remote.singleView))
              if (Number.isFinite(Number(remote.focusIndex))) setFocusIndex(Number(remote.focusIndex))
              lastLoadedMsRef.current = remoteMs
            }
          }
        }
      } catch (_) {}
      if (!cancelled) hydratedRef.current = true
    })()
    return () => { cancelled = true }
  }, [draftScope, token])

  useEffect(() => {
    if (isScanning) return undefined
    const serializableRows = rows
      .filter((r) => r.status !== 'queued' && r.status !== 'scanning')
      .map((r) => {
        const cleanPhoto = r.photo_url || (r.previewUrl && !String(r.previewUrl).startsWith('data:') ? r.previewUrl : '')
        const cleanExtras = Array.isArray(r.extra_photos) ? r.extra_photos.filter((u) => u && !String(u).startsWith('data:')) : []
        const copy = { ...r, previewUrl: cleanPhoto, photo_url: cleanPhoto, extra_photos: cleanExtras, all_previews: [cleanPhoto, ...cleanExtras].filter(Boolean) }
        delete copy.fileObj
        return copy
      })

    if (serializableRows.length === 0 && !dateConfirmed) {
      return undefined
    }

    const draftObj = {
      rows: serializableRows,
      batchDate,
      dateConfirmed,
      reviewStep,
      singleView,
      focusIndex,
      updated_at_ms: Date.now()
    }
    try {
      localStorage.setItem(localDraftKey, JSON.stringify(draftObj))
    } catch (_) {}

    if (!hydratedRef.current) return undefined
    const timer = setTimeout(() => {
      wsFetch('/ai-scan-draft', {
        method: 'POST',
        token,
        body: { scope: draftScope, draft: draftObj }
      }).catch(() => {})
    }, 600)
    return () => clearTimeout(timer)
  }, [rows, batchDate, dateConfirmed, reviewStep, singleView, focusIndex, isScanning, localDraftKey, draftScope, token])

  const handleClearQueueWorking = useCallback(async () => {
    if (isScanning || approvingAll) return
    const pendingCnt = rows.filter((r) => r.status !== 'saved' && r.status !== 'held').length
    const msg = rows.length > 0
      ? `Kya aap is AI Scan Queue ki saari saved working (${rows.length} bills${pendingCnt > 0 ? `, jin mein ${pendingCnt} unapproved hain` : ''}) clear karna chahte hain?`
      : 'Saved Batch Date aur queue reset karein?'
    if (!window.confirm(msg)) return
    setRows([])
    setSelectedUids([])
    setFocusIndex(0)
    setReviewStep('series')
    setDateConfirmed(false)
    setBatchDate(selectedDate)
    try { localStorage.removeItem(localDraftKey) } catch (_) {}
    try {
      await wsFetch(`/ai-scan-draft?scope=${draftScope}`, { method: 'DELETE', token })
    } catch (_) {}
    addToast('🧹 AI Scan Queue working clear ho gayi — ab naya batch start kar sakte hain', 'info')
  }, [isScanning, approvingAll, rows, selectedDate, localDraftKey, draftScope, token, addToast])
  const showSeries = reviewStep === 'all' || reviewStep === 'series'
  const showParty = reviewStep === 'all' || reviewStep === 'party'
  const showMath = reviewStep === 'all' || reviewStep === 'math'
  const showTerms = reviewStep === 'all' || reviewStep === 'terms'

  const safeFocusIndex = rows.length > 0 ? Math.min(focusIndex, rows.length - 1) : 0
  const focusedRow = rows[safeFocusIndex] || null

  const toggleSelectUid = (uid) => {
    setSelectedUids((prev) => (prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]))
  }

  const duplicateBillGroups = useMemo(() => {
    const byNum = new Map()
    for (const r of rows) {
      if (r.status !== 'ready') continue
      const num = String(r.bill_number || '').trim().toUpperCase()
      if (!num) continue
      if (!byNum.has(num)) byNum.set(num, [])
      byNum.get(num).push(r)
    }
    return Array.from(byNum.entries())
      .filter(([, list]) => list.length >= 2)
      .map(([billNo, list]) => ({ billNo, uids: list.map((x) => x.uid), count: list.length }))
  }, [rows])

  const mergeRowsAsSingleBill = (uidsToMerge) => {
    const uidSet = new Set(uidsToMerge)
    const ordered = rows.filter((r) => uidSet.has(r.uid) && r.status === 'ready')
    if (ordered.length < 2) {
      addToast('Merge karne ke liye kam az kam 2 ready pages select karein', 'warning')
      return
    }
    const first = ordered[0]
    const last = ordered[ordered.length - 1]

    const isCarryForwardLine = (line, prevPageCumulatives) => {
      const lbl = String(line?.label || '').trim()
      if (/\b(b\/?f|c\/?f|brought\s*forward|carried\s*forward|pichla\s*total|sabqa\s*total|page\s*\d+\s*total|sub\s*total|carry\s*forward)\b/i.test(lbl)) {
        return true
      }
      const q = Number(line?.qty)
      const rate = Number(line?.rate)
      const amt = Math.round(Number(line?.written_amount ?? line?.expected_amount ?? 0))
      if ((!Number.isFinite(q) || q <= 0) && (!Number.isFinite(rate) || rate <= 0) && amt > 0 && prevPageCumulatives.has(amt)) {
        return true
      }
      return false
    }

    const combinedLines = []
    const prevCumulatives = new Set()
    let runningSum = 0
    ordered.forEach((pageRow, pIdx) => {
      const pageNo = pIdx + 1
      const pageMc = pageRow.math_check || {}
      const pageLines = Array.isArray(pageMc.line_checks) ? pageLinesSafe(pageMc.line_checks) : []
      let pageSum = 0
      for (const ln of pageLines) {
        if (pageNo > 1 && isCarryForwardLine(ln, prevCumulatives)) continue
        const q = Number(ln.qty)
        const rt = Number(ln.rate)
        const expected = Number.isFinite(q) && q > 0 && Number.isFinite(rt) && rt > 0 ? Math.round(q * rt * 100) / 100 : (Number(ln.expected_amount ?? ln.written_amount) || 0)
        pageSum += expected
        combinedLines.push({ ...ln, page_no: pageNo })
      }
      runningSum += pageSum
      if (pageSum > 0) prevCumulatives.add(Math.round(pageSum))
      if (runningSum > 0) prevCumulatives.add(Math.round(runningSum))
      const pageWrittenTotal = Math.round(Number(pageMc.written_new_bill_total) || 0)
      if (pageWrittenTotal > 0) prevCumulatives.add(pageWrittenTotal)
    })

    function pageLinesSafe(arr) {
      return Array.isArray(arr) ? arr : []
    }

    const lastMc = last.math_check || {}
    const extra = Math.max(0, Number(lastMc.extra_charges_detected) || 0)
    const disc = Math.max(0, Number(lastMc.discount_less_detected) || 0)
    const ret = Math.max(0, Number(lastMc.return_less_detected) || 0)
    const prevBal = Math.max(0, Number(lastMc.previous_balance_detected) || 0)
    const sumCalc = Math.round(combinedLines.reduce((acc, l) => {
      const q = Number(l.qty)
      const rt = Number(l.rate)
      const exp = Number.isFinite(q) && q > 0 && Number.isFinite(rt) && rt > 0 ? q * rt : (Number(l.expected_amount ?? l.written_amount) || 0)
      return acc + exp
    }, 0) * 100) / 100
    const newBillTotal = Math.max(0, Math.round((sumCalc + extra - disc - ret) * 100) / 100)
    const writtenTotal = Number(lastMc.written_new_bill_total) > 0 ? Number(lastMc.written_new_bill_total) : newBillTotal
    const mismatches = combinedLines
      .filter((l) => l.line_ok === false)
      .map((l, idx) => `${l.label || `Line ${idx + 1}`}`)
    const mathOk = mismatches.length === 0 && newBillTotal > 0 && (writtenTotal <= 0 || Math.abs(newBillTotal - writtenTotal) <= 1)

    const allPhotoUrls = ordered.map((x) => x.photo_url).filter(Boolean)
    const allPreviews = ordered.map((x) => x.photo_url || x.previewUrl).filter(Boolean)
    const primaryPhoto = allPhotoUrls[0] || first.photo_url || ''
    const extraPhotos = allPhotoUrls.slice(1)

    const pickFirstNonEmpty = (fn) => ordered.map(fn).find((v) => String(v || '').trim()) || ''
    const mergedBillNo = pickFirstNonEmpty((x) => x.bill_number)
    const mergedPartyId = pickFirstNonEmpty((x) => x.party_id)
    const mergedPartyRaw = pickFirstNonEmpty((x) => x.party_name_raw)
    const mergedMatchedName = pickFirstNonEmpty((x) => x.matched_party_name)
    const mergedPhone = pickFirstNonEmpty((x) => x.phone)
    const mergedIsVendorReturn = isSale && ordered.some((x) => Boolean(x.is_vendor_return))
    const mergedTerms = mergedIsVendorReturn
      ? 'credit'
      : (ordered.find((x) => x.payment_terms === 'credit')?.payment_terms || first.payment_terms)

    const mergedRow = {
      ...first,
      is_vendor_return: mergedIsVendorReturn,
      bill_number: mergedBillNo,
      party_id: mergedPartyId,
      party_name_raw: mergedPartyRaw,
      matched_party_name: mergedMatchedName,
      phone: mergedPhone,
      payment_terms: mergedTerms,
      photo_url: primaryPhoto,
      extra_photos: extraPhotos,
      all_previews: allPreviews,
      page_count: ordered.length,
      fileName: `${ordered.length} Pages Merged (${ordered.map((x) => x.fileName).join(', ')})`,
      total_amount: String(newBillTotal > 0 ? newBillTotal : (Number(last.total_amount) || '')),
      math_ok: mathOk,
      math_summary: `${mathOk ? '✅' : '⚠️'} ${ordered.length} Pages Merged (${combinedLines.length} lines = Rs. ${Math.round(sumCalc).toLocaleString('en-US')})`,
      math_check: {
        ...lastMc,
        line_checks: combinedLines,
        sum_line_totals: sumCalc,
        calculated_new_bill_total: newBillTotal,
        written_new_bill_total: writtenTotal,
        extra_charges_detected: extra,
        discount_less_detected: disc,
        return_less_detected: ret,
        previous_balance_detected: prevBal,
        math_ok: mathOk,
        math_summary: `${ordered.length} Pages Merged (${combinedLines.length} lines = Rs. ${Math.round(sumCalc).toLocaleString('en-US')})`
      }
    }

    setRows((prev) => {
      const next = []
      let inserted = false
      for (const r of prev) {
        if (uidSet.has(r.uid)) {
          if (!inserted) {
            next.push(mergedRow)
            inserted = true
          }
        } else {
          next.push(r)
        }
      }
      return next
    })
    setSelectedUids([])
    setFocusIndex(0)
    addToast(`🔗 ${ordered.length} pages merge ho kar 1 Multi-Page Bill #${mergedBillNo || '—'} ban gaya!`, 'success')
  }

  const handleApplyBatchDate = (targetDate = batchDate) => {
    if (!targetDate) return
    setRows((prev) => prev.map((r) => (r.status === 'saved' || r.status === 'held' ? r : { ...r, bill_date: targetDate })))
  }
  const [breakdownData, setBreakdownData] = useState(null)

  const eligibleParties = useMemo(() => {
    return parties.filter((p) =>
      isSale
        ? p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both'
        : p.party_type === 'vendor' || p.party_type === 'both'
    )
  }, [parties, isSale])

  const vendorParties = useMemo(() => {
    return parties.filter((p) => p.party_type === 'vendor' || p.party_type === 'both')
  }, [parties])

  const existingBillNoSet = useMemo(() => {
    const s = new Set()
    for (const b of existingBills || []) {
      if (Number(b.is_void) === 1) continue
      const num = String(b.bill_number || '').trim().toUpperCase()
      if (num) s.add(num)
    }
    return s
  }, [existingBills])

  const updateRow = (uid, patch) => {
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
  }

  const toggleRowVendorReturn = (r) => {
    if (!isSale) return
    const nextVal = !r.is_vendor_return
    if (nextVal) {
      const matchedVendor = vendorParties.find((p) => String(p.id) === String(r.party_id)) || null
      updateRow(r.uid, {
        is_vendor_return: true,
        payment_terms: 'credit',
        party_id: matchedVendor ? String(matchedVendor.id) : '',
        matched_party_name: matchedVendor ? matchedVendor.name : '',
        phone: matchedVendor?.phone || '',
        paid_cash: 0,
        paid_online: 0,
        paid_online_ref: ''
      })
    } else {
      const matchedCust = eligibleParties.find((p) => String(p.id) === String(r.party_id)) || null
      updateRow(r.uid, {
        is_vendor_return: false,
        party_id: matchedCust ? String(matchedCust.id) : '',
        matched_party_name: matchedCust ? matchedCust.name : '',
        phone: matchedCust?.phone || '',
        ...(matchedCust ? { payment_terms: matchedCust.party_type === 'cash_customer' ? 'cash' : 'credit' } : {})
      })
    }
  }

  const openBreakdownForRow = (r) => {
    const baseMc = r.math_check || {}
    const mergedMc = {
      ...baseMc,
      discount_less_detected: r.discount_already_deducted
        ? 0
        : (r.discount_amount !== undefined ? (Number(r.discount_amount) || 0) : (Number(baseMc.discount_less_detected) || 0)),
      return_less_detected: r.return_amount !== undefined ? (Number(r.return_amount) || 0) : (Number(baseMc.return_less_detected) || 0),
      cash_paid_detected: r.paid_cash !== undefined ? (Number(r.paid_cash) || 0) : (Number(baseMc.cash_paid_detected) || 0),
      online_paid_detected: r.paid_online !== undefined ? (Number(r.paid_online) || 0) : (Number(baseMc.online_paid_detected) || 0),
      online_ref_detected: r.paid_online_ref !== undefined ? r.paid_online_ref : (baseMc.online_ref_detected || ''),
      written_new_bill_total: r.total_amount !== undefined && r.total_amount !== ''
        ? (Number(r.total_amount) || 0)
        : (Number(baseMc.written_new_bill_total) || 0)
    }
    setBreakdownData({
      row_uid: r.uid,
      bill_number: r.bill_number,
      bill_date: r.bill_date,
      detected_date: r.detected_date,
      is_vendor_return: Boolean(isSale && r.is_vendor_return),
      payment_terms: r.payment_terms,
      party_id: r.party_id,
      party_name_raw: r.party_name_raw,
      phone: r.phone || '',
      city: r.city || '',
      notes: r.notes,
      party_label: r.matched_party_name || r.party_name_raw || 'Walk-in Cash',
      photo_url: r.photo_url,
      extra_photos: r.extra_photos || [],
      all_photos: r.all_previews || [r.photo_url || r.previewUrl, ...(r.extra_photos || [])].filter(Boolean),
      previewUrl: r.previewUrl,
      math_check: mergedMc
    })
  }

  const processQueue = async (newItems) => {
    setIsScanning(true)
    const concurrency = 2
    let idx = 0

    const worker = async () => {
      while (idx < newItems.length) {
        const item = newItems[idx++]
        updateRow(item.uid, { status: 'scanning', error: '' })
        try {
          const b64 = await compressImageToBase64(item.file, 1400, 0.8)
          const res = await wsFetch('/bills/ai-scan', {
            method: 'POST',
            token,
            body: { image_base64: b64, mode }
          })
          const { photo_url, math_check, suggested_bill } = res.data || {}
          const matchedPartyObj = suggested_bill?.party_id
            ? eligibleParties.find((x) => String(x.id) === String(suggested_bill.party_id))
            : null
          const resolvedBillDate = batchDate || selectedDate
          const cPaid = Math.max(0, Number(math_check?.cash_paid_detected) || 0)
          const oPaid = Math.max(0, Number(math_check?.online_paid_detected) || 0)
          const retAmt = Math.max(0, Number(math_check?.return_less_detected) || 0)
          const discAmt = Math.max(0, Number(math_check?.discount_less_detected) || 0)
          const wBaqaya = Math.max(0, Number(math_check?.written_balance_after_payment) || 0)
          const billTot = Number(suggested_bill?.total_amount) || 0
          const hasStandingBal = retAmt > 0 || ((cPaid > 0 || oPaid > 0) && (wBaqaya > 0 || (billTot > 0 && billTot - discAmt - retAmt - cPaid - oPaid > 1)))
          updateRow(item.uid, {
            status: 'ready',
            photo_url: photo_url || '',
            bill_number: suggested_bill?.bill_number || '',
            bill_date: resolvedBillDate,
            detected_date: suggested_bill?.bill_date || '',
            payment_terms: hasStandingBal ? 'credit' : (suggested_bill?.payment_terms === 'cash' ? 'cash' : 'credit'),
            party_id: suggested_bill?.party_id ? String(suggested_bill.party_id) : '',
            party_name_raw: suggested_bill?.party_name_raw || '',
            matched_party_name: suggested_bill?.matched_party_name || '',
            learned_match: Boolean(suggested_bill?.learned_match),
            phone: suggested_bill?.phone || matchedPartyObj?.phone || '',
            city: suggested_bill?.city || '',
            total_amount: suggested_bill?.total_amount > 0 ? String(suggested_bill.total_amount) : '',
            discount_amount: discAmt,
            discount_already_deducted: false,
            return_amount: retAmt,
            paid_cash: cPaid,
            paid_online: oPaid,
            paid_online_ref: math_check?.online_ref_detected || '',
            notes: suggested_bill?.notes || '',
            math_ok: Boolean(math_check?.math_ok),
            math_summary: math_check?.math_summary || '',
            math_check: math_check || null
          })
        } catch (err) {
          updateRow(item.uid, {
            status: 'error',
            error: err.message || 'Scan failed'
          })
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, newItems.length) }, () => worker()))
    setIsScanning(false)
  }

  const handleFilesSelected = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f.type?.startsWith('image/')).slice(0, 20)
    if (files.length === 0) return

    const newItems = files.map((file, i) => ({
      uid: `bulk_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      fileName: file.name,
      status: 'queued', // 'queued' | 'scanning' | 'ready' | 'saving' | 'saved' | 'error'
      photo_url: '',
      bill_number: '',
      bill_date: selectedDate,
      detected_date: '',
      payment_terms: isSale ? 'cash' : 'credit',
      party_id: '',
      party_name_raw: '',
      matched_party_name: '',
      total_amount: '',
      notes: '',
      math_ok: false,
      math_summary: '',
      error: ''
    }))

    setRows((prev) => [...prev, ...newItems])
    await processQueue(newItems)
  }

  const handleApproveRow = async (row, silent = false) => {
    if (!row.bill_number.trim()) {
      if (!silent) addToast('Bill # likhna zaroori hai', 'error')
      return false
    }
    const isVendorReturn = isSale && Boolean(row.is_vendor_return)
    const totAmt = Math.max(0, Number(row.total_amount || 0) - (row.discount_already_deducted ? 0 : (Number(row.discount_amount) || 0)))
    const retAmt = Number(row.return_amount ?? row.math_check?.return_less_detected) || 0

    if (isVendorReturn) {
      const vendorRetAmt = totAmt > 0 ? totAmt : retAmt
      const vendorMatch = row.party_id ? vendorParties.find((v) => String(v.id) === String(row.party_id)) : null
      if (!vendorMatch) {
        if (!silent) addToast(`📦 Vendor Return #${row.bill_number}: Valid Vendor select karna zaroori hai!`, 'error')
        return false
      }
      if (!vendorRetAmt || vendorRetAmt <= 0) {
        if (!silent) addToast(`📦 Vendor Return #${row.bill_number}: Valid amount enter karein`, 'error')
        return false
      }
      updateRow(row.uid, { status: 'saving', error: '' })
      try {
        await wsFetch('/bills', {
          method: 'POST',
          token,
          body: {
            bill_date: row.bill_date || selectedDate,
            bill_number: row.bill_number.trim(),
            bill_category: 'purchase_return',
            from_sale_book: true,
            payment_terms: 'credit',
            party_id: Number(vendorMatch.id),
            party_snapshot_name: '',
            ai_raw_name: '',
            customer_phone: row.phone || '',
            update_party_phone: false,
            line_items: Array.isArray(row.math_check?.line_checks) ? row.math_check.line_checks : [],
            total_amount: vendorRetAmt,
            extra_charges: Number(row.math_check?.extra_charges_detected) || 0,
            discount_amount: Number(row.discount_amount ?? row.math_check?.discount_less_detected) || 0,
            return_amount: 0,
            paid_cash: 0,
            paid_online: 0,
            paid_online_ref: '',
            photo_url: row.photo_url,
            extra_photos: Array.isArray(row.extra_photos) ? row.extra_photos : [],
            notes: row.notes || `Vendor Return (Sale Book #${row.bill_number.trim()})`
          }
        })
        updateRow(row.uid, { status: 'saved' })
        if (!silent) {
          addToast(`📦 Vendor Return #${row.bill_number} (-${fmtRs(vendorRetAmt)} DENE) → ${vendorMatch.name} Ledger mein post ho gaya!`, 'success')
        }
        if (onSavedAny) onSavedAny()
        return true
      } catch (err) {
        updateRow(row.uid, { status: 'ready', error: err.message })
        if (!silent) addToast(`Bill #${row.bill_number}: ${err.message}`, 'error')
        return false
      }
    }

    const isPureReturn = isSale && totAmt <= 0 && retAmt > 0

    if ((row.payment_terms === 'credit' || isPureReturn) && !row.party_id) {
      if (!silent) addToast(`Bill #${row.bill_number}: ${isPureReturn ? 'Wapsi / Return' : 'Credit'} bill ke liye Party select karein`, 'error')
      return false
    }
    if (!isPureReturn && (!row.total_amount || Number(row.total_amount) <= 0)) {
      if (!silent) addToast(`Bill #${row.bill_number}: Valid amount enter karein`, 'error')
      return false
    }

    const isCashTerms = !isPureReturn && row.payment_terms === 'cash'
    const pCash = isCashTerms ? (Number(row.paid_cash ?? row.math_check?.cash_paid_detected) || 0) : 0
    const pOnline = isCashTerms ? (Number(row.paid_online ?? row.math_check?.online_paid_detected) || 0) : 0
    const pRef = isCashTerms ? (row.paid_online_ref ?? row.math_check?.online_ref_detected ?? '') : ''

    updateRow(row.uid, { status: 'saving', error: '' })
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: row.bill_date || selectedDate,
          bill_number: row.bill_number.trim(),
          bill_category: isPureReturn ? 'sale_return' : (isSale ? 'sale' : 'purchase'),
          payment_terms: isPureReturn ? 'credit' : row.payment_terms,
          party_id: row.party_id ? Number(row.party_id) : null,
          party_snapshot_name: !row.party_id ? (row.party_name_raw || '') : '',
          ai_raw_name: (row.party_name_raw || '').trim(),
          customer_phone: row.phone || '',
          update_party_phone: true,
          line_items: Array.isArray(row.math_check?.line_checks) ? row.math_check.line_checks : [],
          total_amount: isPureReturn ? retAmt : totAmt,
          extra_charges: Number(row.math_check?.extra_charges_detected) || 0,
          discount_amount: Number(row.discount_amount ?? row.math_check?.discount_less_detected) || 0,
          return_amount: isPureReturn ? 0 : retAmt,
          paid_cash: pCash,
          paid_online: pOnline,
          paid_online_ref: pRef,
          photo_url: row.photo_url,
          extra_photos: Array.isArray(row.extra_photos) ? row.extra_photos : [],
          notes: row.notes || (isPureReturn ? 'Maal Wapsi / Return' : '')
        }
      })
      updateRow(row.uid, { status: 'saved' })
      if (!silent) {
        addToast(
          isPureReturn
            ? `↩️ Sales Return #${row.bill_number} (-${fmtRs(retAmt)}) approved & posted!`
            : `✅ Bill #${row.bill_number} approved & saved!`,
          'success'
        )
      }
      if (onSavedAny) onSavedAny()
      return true
    } catch (err) {
      updateRow(row.uid, { status: 'ready', error: err.message })
      if (!silent) addToast(`Bill #${row.bill_number}: ${err.message}`, 'error')
      return false
    }
  }

  const handleHoldRow = async (row, silent = false) => {
    const billNo = String(row.bill_number || '').trim() || `HOLD-${Date.now().toString().slice(-4)}`
    const isVendorReturn = isSale && Boolean(row.is_vendor_return)
    const retAmt = Number(row.return_amount ?? row.math_check?.return_less_detected) || 0

    updateRow(row.uid, { status: 'saving', error: '' })
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: row.bill_date || selectedDate,
          bill_number: billNo,
          bill_category: isVendorReturn ? 'purchase_return' : (isSale ? 'sale' : 'purchase'),
          from_sale_book: isVendorReturn,
          payment_terms: isVendorReturn ? 'credit' : (row.payment_terms || 'credit'),
          party_id: row.party_id ? Number(row.party_id) : null,
          party_snapshot_name: !row.party_id ? (row.party_name_raw || '') : '',
          customer_phone: row.phone || '',
          line_items: Array.isArray(row.math_check?.line_checks) ? row.math_check.line_checks : [],
          total_amount: Math.max(0, Number(row.total_amount) || 0),
          return_amount: isVendorReturn ? 0 : Math.max(0, retAmt),
          is_hold: true,
          photo_url: row.photo_url || '',
          extra_photos: Array.isArray(row.extra_photos) ? row.extra_photos : [],
          notes: row.notes || (isVendorReturn ? 'Vendor Return Hold (Sale Book)' : 'Hold from Bulk AI Scan')
        }
      })
      updateRow(row.uid, { status: 'held', bill_number: billNo })
      if (!silent) addToast(`⏳ Bill #${billNo} Hold Queue mein save ho gaya!`, 'info')
      if (onSavedAny) onSavedAny()
      return true
    } catch (err) {
      updateRow(row.uid, { status: 'ready', error: err.message })
      if (!silent) addToast(`Bill #${billNo}: ${err.message}`, 'error')
      return false
    }
  }

  const unapprovedRows = rows.filter((r) => r.status === 'ready')

  const handleHoldAllUnapproved = async () => {
    if (unapprovedRows.length === 0) return
    setApprovingAll(true)
    let heldCount = 0
    for (const r of unapprovedRows) {
      const ok = await handleHoldRow(r, true)
      if (ok) heldCount += 1
    }
    setApprovingAll(false)
    addToast(`⏳ ${heldCount} unapproved bills Hold Queue (Bill Book Tracker) mein save ho gaye!`, 'info')
    if (onSavedAny) onSavedAny()
  }

  const handleSafeClose = async () => {
    if (unapprovedRows.length > 0 && !isScanning && !approvingAll) {
      const holdFirst = window.confirm(
        `${unapprovedRows.length} bill(s) abhi approve nahi hue.\n\nOK = Sab ko "⏳ Hold Queue" mein bhej dein\nCancel = Working yahin Auto-Saved rakhein (baad mein yahin se resume hoga) aur modal band karein`
      )
      if (holdFirst) {
        await handleHoldAllUnapproved()
      }
    }
    onClose()
  }

  const readyMathOkRows = rows.filter((r) => {
    const isVendorReturn = isSale && Boolean(r.is_vendor_return)
    const retAmt = Number(r.return_amount ?? r.math_check?.return_less_detected) || 0
    if (r.status !== 'ready' || !r.math_ok || !r.bill_number.trim()) return false
    if (isVendorReturn) {
      const hasValidVendor = Boolean(r.party_id && vendorParties.some((v) => String(v.id) === String(r.party_id)))
      return hasValidVendor && (Number(r.total_amount) > 0 || retAmt > 0)
    }
    const isPureReturn = isSale && !(Number(r.total_amount) > 0) && retAmt > 0
    if (!isPureReturn && !(Number(r.total_amount) > 0)) return false
    if ((r.payment_terms !== 'cash' || isPureReturn) && !r.party_id) return false
    if (!isPureReturn && r.payment_terms === 'cash') {
      const totAmt = Math.max(0, Number(r.total_amount) - (r.discount_already_deducted ? 0 : (Number(r.discount_amount) || 0)))
      const pCash = Number(r.paid_cash ?? r.math_check?.cash_paid_detected) || 0
      const pOnline = Number(r.paid_online ?? r.math_check?.online_paid_detected) || 0
      if ((pCash > 0 || pOnline > 0 || retAmt > 0) && Math.abs(totAmt - retAmt - pCash - pOnline) > 1) return false
    }
    return true
  })

  const handleApproveAllOk = async () => {
    if (readyMathOkRows.length === 0) return
    setApprovingAll(true)
    let savedCount = 0
    for (const r of readyMathOkRows) {
      const ok = await handleApproveRow(r, true)
      if (ok) savedCount += 1
    }
    setApprovingAll(false)
    addToast(`✅ ${savedCount} Math-OK bills ek sath approve & save ho gaye!`, 'success')
    if (onSavedAny) onSavedAny()
  }

  const renderQuickViewBtn = (r, label = 'View') => (
    <button
      type="button"
      onClick={() => onPreviewPhoto(r.photo_url || r.previewUrl, `Bill #${r.bill_number || r.fileName}`)}
      title="Parchi image preview open karein (click ya Esc se fauran band)"
      style={{
        marginTop: 3,
        padding: '1px 6px',
        fontSize: '0.64rem',
        fontWeight: 700,
        borderRadius: 4,
        border: '1px solid rgba(99,102,241,0.35)',
        background: 'rgba(99,102,241,0.1)',
        color: '#6366f1',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        lineHeight: 1.35
      }}
    >
      👁️ {label}
    </button>
  )

  const counts = useMemo(() => {
    let scanning = 0
    let ready = 0
    let saved = 0
    let mismatch = 0
    for (const r of rows) {
      if (r.status === 'queued' || r.status === 'scanning') scanning += 1
      if (r.status === 'ready') {
        ready += 1
        if (!r.math_ok) mismatch += 1
      }
      if (r.status === 'saved') saved += 1
    }
    return { scanning, ready, saved, mismatch }
  }, [rows])

  const triggerPhotoPick = (useCamera = false) => {
    if (!dateConfirmed || !batchDate) {
      addToast('⚠️ Sabse pehle Batch Date select kar ke Confirm karein!', 'warning')
      if (isMobile) setShowMobileTools(true)
      return
    }
    if (useCamera) cameraInputRef.current?.click()
    else fileInputRef.current?.click()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1350, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isMobile ? 0 : 14 }}>
      <div style={{ background: 'var(--bg-surface)', border: isMobile ? 'none' : '1px solid var(--border-bright)', borderRadius: isMobile ? 0 : 'var(--radius-lg)', width: '100%', maxWidth: isMobile ? '100%' : 1240, height: isMobile ? '100dvh' : 'auto', maxHeight: isMobile ? '100dvh' : '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Shared Hidden Inputs (Gallery multi-select + Direct Camera capture) */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            handleFilesSelected(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            handleFilesSelected(e.target.files)
            e.target.value = ''
          }}
        />

        {isMobile ? (
          <>
            {/* Compact 1-Line Mobile Top Bar (~48px) */}
            <div style={{ flexShrink: 0, padding: '8px 10px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', whiteSpace: 'nowrap' }}>
                  📚 {isSale ? 'AI Bills' : 'AI Vendor'}
                </span>
                {rows.length > 0 ? (
                  <span style={{
                    fontSize: '0.67rem',
                    fontWeight: 800,
                    padding: '2px 7px',
                    borderRadius: 10,
                    whiteSpace: 'nowrap',
                    background: counts.scanning > 0 ? 'rgba(99,102,241,0.18)' : counts.mismatch > 0 ? 'rgba(239,68,68,0.16)' : 'rgba(34,197,94,0.16)',
                    color: counts.scanning > 0 ? '#818cf8' : counts.mismatch > 0 ? 'var(--red)' : 'var(--green)'
                  }}>
                    {counts.scanning > 0
                      ? `🤖 ${counts.scanning} left`
                      : `${safeFocusIndex + 1}/${rows.length} • ${counts.ready} Ready`}
                  </span>
                ) : (
                  <span style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {fmtDate(batchDate)}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => triggerPhotoPick(true)}
                  disabled={isScanning || approvingAll}
                  style={{ padding: '5px 8px', fontSize: '0.74rem', background: !dateConfirmed ? 'var(--bg-card)' : '#6366f1', borderColor: !dateConfirmed ? 'var(--border)' : '#6366f1', color: !dateConfirmed ? 'var(--text-muted)' : '#fff' }}
                  title="Camera se photo lein"
                >
                  📷
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => triggerPhotoPick(false)}
                  disabled={isScanning || approvingAll}
                  style={{ padding: '5px 8px', fontSize: '0.74rem', background: !dateConfirmed ? 'var(--bg-card)' : '#8b5cf6', borderColor: !dateConfirmed ? 'var(--border)' : '#8b5cf6', color: !dateConfirmed ? 'var(--text-muted)' : '#fff' }}
                  title="Gallery se photos select karein"
                >
                  🖼️
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowMobileTools((v) => !v)}
                  style={{
                    padding: '5px 8px',
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    borderColor: showMobileTools ? '#8b5cf6' : readyMathOkRows.length > 0 ? 'rgba(34,197,94,0.55)' : undefined,
                    background: showMobileTools ? 'rgba(139,92,246,0.2)' : undefined,
                    color: showMobileTools ? '#c4b5fd' : undefined
                  }}
                  title="Batch Date, Approve All, Hold All & Tools"
                >
                  ⚙️{readyMathOkRows.length > 0 ? ` ${readyMathOkRows.length}` : ''}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '5px 9px', fontSize: '0.76rem', fontWeight: 800 }}
                  onClick={handleSafeClose}
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Collapsible Mobile Tools Drawer (keeps 85%+ screen free for bill!) */}
            {showMobileTools && (
              <div style={{ flexShrink: 0, maxHeight: '46vh', overflowY: 'auto', padding: '10px 12px', background: 'rgba(139,92,246,0.08)', borderBottom: '1px solid var(--border-bright)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {rows.length > 0 && (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: '0.72rem' }}>
                    <span>Uploaded: <strong>{rows.length}</strong></span>
                    <span style={{ color: '#f59e0b', fontWeight: 700 }}>📝 Ready: {counts.ready}</span>
                    {counts.mismatch > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>🚨 Mismatch: {counts.mismatch}</span>}
                    <span style={{ color: 'var(--green)', fontWeight: 700 }}>✅ Saved: {counts.saved}</span>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: 800 }}>📅 Date:</span>
                  <input
                    type="date"
                    className="form-input"
                    style={{ width: 136, padding: '4px 8px', fontSize: '0.75rem', fontWeight: 700 }}
                    value={batchDate}
                    onChange={(e) => {
                      const nextDate = e.target.value
                      setBatchDate(nextDate)
                      if (nextDate && rows.length > 0) handleApplyBatchDate(nextDate)
                    }}
                  />
                  {!dateConfirmed ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ fontSize: '0.72rem', padding: '4px 9px', background: '#16a34a', borderColor: '#16a34a', fontWeight: 800 }}
                      disabled={!batchDate}
                      onClick={() => {
                        setDateConfirmed(true)
                        addToast(`✅ Batch Date ${fmtDate(batchDate)} confirm ho gayi`, 'success')
                      }}
                    >
                      ✅ Confirm
                    </button>
                  ) : (
                    <span style={{ fontSize: '0.7rem', padding: '3px 7px', borderRadius: 6, background: 'rgba(22,163,74,0.16)', color: 'var(--green)', fontWeight: 800 }}>
                      🔒 {fmtDate(batchDate)}
                    </span>
                  )}
                  {rows.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.7rem', padding: '4px 8px' }}
                      onClick={() => handleApplyBatchDate(batchDate)}
                    >
                      📅 Sync All
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {readyMathOkRows.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => { setShowMobileTools(false); handleApproveAllOk() }}
                      disabled={approvingAll || isScanning}
                      style={{ background: '#16a34a', borderColor: '#16a34a', fontSize: '0.72rem', fontWeight: 800 }}
                    >
                      {approvingAll ? 'Saving...' : `✅ Approve All OK (${readyMathOkRows.length})`}
                    </button>
                  )}
                  {unapprovedRows.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => { setShowMobileTools(false); handleHoldAllUnapproved() }}
                      disabled={approvingAll || isScanning}
                      style={{ borderColor: 'rgba(245,158,11,0.55)', color: '#d97706', fontSize: '0.72rem', fontWeight: 700 }}
                    >
                      ⏳ Hold All ({unapprovedRows.length})
                    </button>
                  )}
                  {selectedUids.length >= 2 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => { setShowMobileTools(false); mergeRowsAsSingleBill(selectedUids) }}
                      disabled={isScanning || approvingAll}
                      style={{ background: '#0284c7', borderColor: '#0284c7', fontSize: '0.72rem', fontWeight: 800 }}
                    >
                      🔗 Merge ({selectedUids.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem' }}
                    onClick={() => { setShowMobileTools(false); onOpenNewParty(isSale ? 'customer' : 'vendor') }}
                  >
                    ➕ New Party
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem' }}
                    onClick={() => { setSingleView((v) => !v); setShowMobileTools(false) }}
                  >
                    {singleView ? '📋 Table View' : '🎯 Single View'}
                  </button>
                  {(rows.length > 0 || dateConfirmed) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => { setShowMobileTools(false); handleClearQueueWorking() }}
                      disabled={isScanning || approvingAll}
                      style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--red)', fontSize: '0.72rem', fontWeight: 700 }}
                    >
                      🗑️ Clear Working
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Slim 1-Row Swipeable Step Tabs (only when bills exist) */}
            {rows.length > 0 && (
              <div style={{ flexShrink: 0, padding: '6px 10px', borderBottom: '1px solid var(--border)', background: 'rgba(139,92,246,0.05)', display: 'flex', alignItems: 'center', gap: 5, overflowX: 'auto', WebkitOverflowScrolling: 'touch', flexWrap: 'nowrap' }}>
                {[
                  { id: 'all', label: '📋 All' },
                  { id: 'series', label: '1️⃣ Bill #' },
                  { id: 'party', label: '2️⃣ Party' },
                  { id: 'math', label: '3️⃣ Math' },
                  { id: 'terms', label: '4️⃣ Approve' }
                ].map((step) => {
                  const active = reviewStep === step.id
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => setReviewStep(step.id)}
                      style={{
                        flexShrink: 0,
                        padding: '4px 10px',
                        borderRadius: 999,
                        fontSize: '0.72rem',
                        fontWeight: active ? 800 : 600,
                        cursor: 'pointer',
                        border: active ? '1px solid #8b5cf6' : '1px solid var(--border)',
                        background: active ? '#8b5cf6' : 'var(--bg-card)',
                        color: active ? '#fff' : 'var(--text-secondary)'
                      }}
                    >
                      {step.label}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Duplicate Bill # Multi-Page Auto-Suggest Banner (Compact Mobile) */}
            {duplicateBillGroups.length > 0 && (
              <div style={{ flexShrink: 0, padding: '6px 10px', borderBottom: '1px solid rgba(2,132,199,0.35)', background: 'rgba(2,132,199,0.1)', display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', flexWrap: 'nowrap', fontSize: '0.72rem' }}>
                <span style={{ fontWeight: 800, color: '#38bdf8', flexShrink: 0 }}>🔗 Multi-Page:</span>
                {duplicateBillGroups.map((g) => (
                  <button
                    key={g.billNo}
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flexShrink: 0, padding: '2px 8px', fontSize: '0.7rem', background: '#0284c7', borderColor: '#0284c7', fontWeight: 700 }}
                    onClick={() => mergeRowsAsSingleBill(g.uids)}
                  >
                    Merge #{g.billNo} ({g.count}p)
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            {/* Desktop Header */}
            <div style={{ flexShrink: 0, padding: '14px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>📚 Bulk AI Bill Scan & Review Queue ({isSale ? 'Sales Bills' : 'Vendor Bills'})</span>
                  {(rows.length > 0 || dateConfirmed) && (
                    <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: 10, background: 'rgba(34,197,94,0.14)', color: 'var(--green)', border: '1px solid rgba(34,197,94,0.35)' }}>
                      💾 Auto-Saved (Refresh-Safe)
                    </span>
                  )}
                </h3>
                <p style={{ margin: 0, marginTop: 2, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  10–20 bill photos ek sath select karein → AI sab ko scan aur math cross-check karega → Aap dekh kar approve karte jayein.
                </p>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => triggerPhotoPick(false)}
                  disabled={isScanning || approvingAll || !dateConfirmed || !batchDate}
                  title={!dateConfirmed ? 'Pehle Batch Date confirm karein' : 'Isi ek date ke 20 tak bills select karein'}
                  style={{ background: !dateConfirmed ? 'var(--bg-elevated)' : 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: !dateConfirmed ? 'var(--border)' : '#6366f1', color: !dateConfirmed ? 'var(--text-muted)' : '#fff' }}
                >
                  {isScanning ? `🤖 Scanning (${counts.scanning} left)...` : !dateConfirmed ? '🔒 Pehle Date Confirm Karein' : `📸 Select Photos (${fmtDate(batchDate)})`}
                </button>

                {selectedUids.length >= 2 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => mergeRowsAsSingleBill(selectedUids)}
                    disabled={isScanning || approvingAll}
                    style={{ background: '#0284c7', borderColor: '#0284c7', fontWeight: 800 }}
                    title="Selected pages ko 1 Multi-Page Bill mein combine karein"
                  >
                    🔗 Merge Selected as 1 Bill ({selectedUids.length})
                  </button>
                )}

                {readyMathOkRows.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleApproveAllOk}
                    disabled={approvingAll || isScanning}
                    style={{ background: '#16a34a', borderColor: '#16a34a' }}
                  >
                    {approvingAll ? 'Saving...' : `✅ Approve All Math-OK (${readyMathOkRows.length})`}
                  </button>
                )}

                {unapprovedRows.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleHoldAllUnapproved}
                    disabled={approvingAll || isScanning}
                    style={{ borderColor: 'rgba(245,158,11,0.55)', color: '#d97706', fontWeight: 700 }}
                    title="Jo bills abhi approve nahi hue unhein Bill Book Tracker ke Hold Queue mein save karein"
                  >
                    {approvingAll ? 'Saving...' : `⏳ Hold All Unapproved (${unapprovedRows.length})`}
                  </button>
                )}

                {(rows.length > 0 || dateConfirmed) && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleClearQueueWorking}
                    disabled={isScanning || approvingAll}
                    style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--red)', fontWeight: 700 }}
                    title="Saved AI Scan working aur queue ko bilkul saaf / reset karein"
                  >
                    🗑️ Clear Working
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onOpenNewParty(isSale ? 'customer' : 'vendor')}
                >
                  ➕ New Party
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleSafeClose}>✕ Close</button>
              </div>
            </div>

            {/* Desktop Status Bar */}
            {rows.length > 0 && (
              <div style={{ flexShrink: 0, padding: '8px 20px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 16, fontSize: '0.77rem', flexWrap: 'wrap', background: 'rgba(255,255,255,0.02)' }}>
                <span>Total Uploaded: <strong>{rows.length}</strong></span>
                {counts.scanning > 0 && <span style={{ color: '#818cf8', fontWeight: 700 }}>⏳ Scanning: {counts.scanning}</span>}
                <span style={{ color: '#f59e0b', fontWeight: 700 }}>📝 Ready for Review: {counts.ready}</span>
                {counts.mismatch > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>🚨 Math Mismatch: {counts.mismatch}</span>}
                <span style={{ color: 'var(--green)', fontWeight: 700 }}>✅ Approved & Saved: {counts.saved}</span>
              </div>
            )}

            {/* Desktop Duplicate Bill # Multi-Page Auto-Suggest Banner */}
            {duplicateBillGroups.length > 0 && (
              <div style={{ flexShrink: 0, padding: '8px 20px', borderBottom: '1px solid rgba(2,132,199,0.35)', background: 'rgba(2,132,199,0.1)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: '0.76rem' }}>
                <span style={{ fontWeight: 800, color: '#38bdf8' }}>🔗 Multi-Page Bill Detected (Same Bill #):</span>
                {duplicateBillGroups.map((g) => (
                  <button
                    key={g.billNo}
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ padding: '3px 10px', fontSize: '0.72rem', background: '#0284c7', borderColor: '#0284c7', fontWeight: 700 }}
                    onClick={() => mergeRowsAsSingleBill(g.uids)}
                  >
                    🔗 Merge #{g.billNo} ({g.count} Pages → 1 Bill)
                  </button>
                ))}
              </div>
            )}

            {/* Desktop Batch Date Confirmation & 4-Step Focused Review Wizard */}
            <div style={{ flexShrink: 0, padding: '10px 20px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', background: 'rgba(139,92,246,0.05)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-primary)' }}>📅 Batch Date (1 Go):</span>
                <input
                  type="date"
                  className="form-input"
                  style={{ width: 138, padding: '4px 8px', fontSize: '0.76rem', fontWeight: 700 }}
                  value={batchDate}
                  onChange={(e) => {
                    const nextDate = e.target.value
                    setBatchDate(nextDate)
                    if (nextDate && rows.length > 0) {
                      handleApplyBatchDate(nextDate)
                    }
                  }}
                />
                {!dateConfirmed ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '4px 10px', background: '#16a34a', borderColor: '#16a34a', fontWeight: 800 }}
                    disabled={!batchDate}
                    onClick={() => {
                      setDateConfirmed(true)
                      addToast(`✅ Batch Date ${fmtDate(batchDate)} confirm ho gayi — ab photos select karein`, 'success')
                    }}
                  >
                    ✅ Confirm Date
                  </button>
                ) : (
                  <span style={{ fontSize: '0.72rem', padding: '3px 8px', borderRadius: 6, background: 'rgba(22,163,74,0.14)', color: 'var(--green)', fontWeight: 800, border: '1px solid rgba(22,163,74,0.35)' }}>
                    🔒 Locked: {fmtDate(batchDate)}
                  </span>
                )}
                {rows.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '4px 8px' }}
                    onClick={() => handleApplyBatchDate(batchDate)}
                    title="Queue ki sabhi unapproved bills par ye date apply karein"
                  >
                    📅 Sync Date to All ({rows.filter((r) => r.status !== 'saved' && r.status !== 'held').length})
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setSingleView((v) => !v)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 6,
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    border: singleView ? '1px solid #16a34a' : '1px solid var(--border)',
                    background: singleView ? 'rgba(22,163,74,0.14)' : 'var(--bg-card)',
                    color: singleView ? 'var(--green)' : 'var(--text-secondary)',
                    marginRight: 4
                  }}
                  title="One Bill at a Time (Side-by-Side Photo) ya Full Table List switch karein"
                >
                  {singleView ? '🎯 One Bill at a Time' : '📋 Table List'}
                </button>
                {[
                  { id: 'series', label: '1️⃣ Series (Bill #)' },
                  { id: 'party', label: '2️⃣ Party Name' },
                  { id: 'math', label: '3️⃣ Totals & Math' },
                  { id: 'terms', label: '4️⃣ Cash / Credit & Approve' },
                  { id: 'all', label: '📋 All Columns' }
                ].map((step) => {
                  const active = reviewStep === step.id
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => {
                        setReviewStep(step.id)
                        setFocusIndex(0)
                      }}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 6,
                        fontSize: '0.72rem',
                        fontWeight: active ? 800 : 600,
                        cursor: 'pointer',
                        border: active ? '1px solid #8b5cf6' : '1px solid var(--border)',
                        background: active ? '#8b5cf6' : 'var(--bg-card)',
                        color: active ? '#fff' : 'var(--text-secondary)'
                      }}
                    >
                      {step.label}
                    </button>
                  )
                })}
                {reviewStep !== 'all' && reviewStep !== 'terms' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '4px 10px' }}
                    onClick={() => {
                      const order = ['series', 'party', 'math', 'terms']
                      const idx = order.indexOf(reviewStep)
                      if (idx >= 0 && idx < order.length - 1) {
                        setReviewStep(order[idx + 1])
                        setFocusIndex(0)
                      }
                    }}
                  >
                    Next Step ➡️
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {/* Staging Table / Single Bill Review */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
          {rows.length === 0 ? (
            !dateConfirmed ? (
              <div style={{ padding: isMobile ? '28px 16px' : '48px 24px', textAlign: 'center', color: 'var(--text-muted)', maxWidth: 500, margin: '0 auto' }}>
                <div style={{ fontSize: '2.4rem', marginBottom: 10 }}>📅</div>
                <div style={{ fontWeight: 800, fontSize: isMobile ? '1rem' : '1.08rem', color: 'var(--text-primary)' }}>
                  Step 1 (Compulsory): Sabse Pehle Bill Date Select Karein
                </div>
                <p style={{ fontSize: '0.82rem', margin: '8px auto 16px' }}>
                  Ek go mein sirf <strong>ek hi date</strong> ke bills scan honge. Neeche date confirm karein, phir photos select karein.
                </p>
                <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 10, padding: isMobile ? 14 : 18, borderRadius: 12, border: '1px solid var(--border-bright)', background: 'var(--bg-card)', width: isMobile ? '100%' : 'auto', minWidth: isMobile ? 0 : 300, maxWidth: 360 }}>
                  <input
                    type="date"
                    className="form-input"
                    style={{ fontSize: '1rem', fontWeight: 800, textAlign: 'center', padding: '8px 12px' }}
                    value={batchDate}
                    onChange={(e) => setBatchDate(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8, flexDirection: isMobile ? 'column' : 'row' }}>
                    {isMobile && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!batchDate}
                        onClick={() => {
                          if (!batchDate) return
                          setDateConfirmed(true)
                          setTimeout(() => cameraInputRef.current?.click(), 50)
                        }}
                        style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1', fontWeight: 800, justifyContent: 'center' }}
                      >
                        📷 Confirm & Open Camera
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!batchDate}
                      onClick={() => {
                        if (!batchDate) return
                        setDateConfirmed(true)
                        setTimeout(() => fileInputRef.current?.click(), 50)
                      }}
                      style={{ flex: 1, background: 'linear-gradient(135deg, #16a34a, #15803d)', borderColor: '#16a34a', fontWeight: 800, justifyContent: 'center' }}
                    >
                      {isMobile ? `🖼️ Confirm & Choose Gallery (${batchDate ? fmtDate(batchDate) : ''})` : `✅ Confirm ${batchDate ? fmtDate(batchDate) : 'Date'} & Choose Photos 📸`}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ padding: isMobile ? '32px 16px' : 60, textAlign: 'center', color: 'var(--text-muted)' }}>
                <div style={{ fontSize: '2.4rem', marginBottom: 10 }}>📚</div>
                <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)' }}>
                  {fmtDate(batchDate)} ke Handwritten Bills Scan Karein
                </div>
                <p style={{ fontSize: '0.82rem', maxWidth: 460, margin: '8px auto 18px' }}>
                  Sabhi selected photos automatic <strong>{fmtDate(batchDate)}</strong> par lock hongi.
                </p>
                <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {isMobile && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => cameraInputRef.current?.click()}
                      style={{ background: 'linear-gradient(135deg, #16a34a, #15803d)', borderColor: '#16a34a', fontWeight: 800 }}
                    >
                      📷 Open Camera
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => fileInputRef.current?.click()}
                    style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1', fontWeight: 800 }}
                  >
                    🖼️ {isMobile ? 'Choose from Gallery' : `Choose Bill Photos (${fmtDate(batchDate)})`}
                  </button>
                </div>
              </div>
            )
          ) : singleView && focusedRow ? (() => {
            const r = focusedRow
            const isBusy = r.status === 'queued' || r.status === 'scanning' || r.status === 'saving'
            const isSaved = r.status === 'saved'
            const normBillNo = String(r.bill_number || '').trim().toUpperCase()
            const isDupInQueue = Boolean(normBillNo) && rows.some((o) => o.uid !== r.uid && String(o.bill_number || '').trim().toUpperCase() === normBillNo)
            const isDuplicateBill = Boolean(normBillNo) && (existingBillNoSet.has(normBillNo) || isDupInQueue)
            const isVendorReturnRow = isSale && Boolean(r.is_vendor_return)
            const rowPartiesList = isVendorReturnRow ? vendorParties : eligibleParties
            const rowParty = r.party_id ? rowPartiesList.find((p) => String(p.id) === String(r.party_id)) : null
            const rowAmt = Number(r.total_amount) || 0
            const isOverCreditLimit = Boolean(
              !isVendorReturnRow &&
              rowParty &&
              r.payment_terms === 'credit' &&
              Number(rowParty.credit_limit) > 0 &&
              (Number(rowParty.net_balance) || 0) + rowAmt > Number(rowParty.credit_limit)
            )
            const advanceNextBill = () => {
              if (safeFocusIndex < rows.length - 1) setFocusIndex(safeFocusIndex + 1)
            }
            const advanceNextStep = () => {
              const order = ['series', 'party', 'math', 'terms']
              const idx = order.indexOf(reviewStep)
              if (idx >= 0 && idx < order.length - 1) {
                setReviewStep(order[idx + 1])
                setFocusIndex(0)
              }
            }
            return (
              <div style={isMobile
                ? { display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 10px 20px' }
                : { display: 'grid', gridTemplateColumns: 'minmax(320px, 1.15fr) 1fr', gap: 18, padding: 18, alignItems: 'start' }
              }>
                {/* Mobile Horizontal Bill Strip at very top when multiple bills */}
                {isMobile && rows.length > 1 && (
                  <div style={{ display: 'flex', gap: 6, overflowX: 'auto', WebkitOverflowScrolling: 'touch', flexWrap: 'nowrap', paddingBottom: 2 }}>
                    {rows.map((item, i) => {
                      const active = i === safeFocusIndex
                      const dotColor = item.status === 'saved' ? '#16a34a' : item.status === 'held' ? '#d97706' : !item.math_ok && item.status === 'ready' ? '#ef4444' : '#8b5cf6'
                      return (
                        <button
                          key={item.uid}
                          type="button"
                          onClick={() => setFocusIndex(i)}
                          style={{
                            flexShrink: 0,
                            padding: '5px 10px',
                            borderRadius: 999,
                            fontSize: '0.74rem',
                            fontWeight: active ? 800 : 600,
                            cursor: 'pointer',
                            border: active ? '2px solid #8b5cf6' : '1px solid var(--border)',
                            background: active ? 'rgba(139,92,246,0.2)' : 'var(--bg-card)',
                            color: 'var(--text-primary)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5
                          }}
                        >
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: dotColor, display: 'inline-block' }} />
                          <span>#{item.bill_number || i + 1}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {/* Photo Viewer (Collapsible on mobile, Large Side-by-Side on desktop) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {isMobile && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                        📄 Bill #{r.bill_number || safeFocusIndex + 1} ({safeFocusIndex + 1}/{rows.length})
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '3px 8px', fontSize: '0.72rem' }}
                          onClick={() => onPreviewPhoto(r.photo_url || r.previewUrl, `Bill #${r.bill_number || r.fileName}`, r.all_previews || [r.photo_url || r.previewUrl, ...(r.extra_photos || [])].filter(Boolean))}
                        >
                          🔍 Fullscreen
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '3px 8px', fontSize: '0.72rem' }}
                          onClick={() => setShowMobilePhoto((v) => !v)}
                        >
                          {showMobilePhoto ? '🙈 Hide Photo' : '👁️ Show Photo'}
                        </button>
                      </div>
                    </div>
                  )}
                  {(!isMobile || showMobilePhoto) && (
                    <WholesaleZoomableImage
                      src={r.photo_url || r.previewUrl}
                      alt={r.fileName}
                      maxHeight={isMobile ? '34vh' : '58vh'}
                      headerLeft={<span style={{ fontSize: '0.72rem', fontWeight: 700 }}>📄 Bill #{r.bill_number || r.fileName}</span>}
                      onOpenFullscreen={() => onPreviewPhoto(r.photo_url || r.previewUrl, `Bill #${r.bill_number || r.fileName}`, r.all_previews || [r.photo_url || r.previewUrl, ...(r.extra_photos || [])].filter(Boolean))}
                    />
                  )}
                  {/* Desktop Mini Bill Strip */}
                  {!isMobile && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {rows.map((item, i) => {
                        const active = i === safeFocusIndex
                        const dotColor = item.status === 'saved' ? '#16a34a' : item.status === 'held' ? '#d97706' : !item.math_ok && item.status === 'ready' ? '#ef4444' : '#8b5cf6'
                        return (
                          <button
                            key={item.uid}
                            type="button"
                            onClick={() => setFocusIndex(i)}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 6,
                              fontSize: '0.72rem',
                              fontWeight: active ? 800 : 600,
                              cursor: 'pointer',
                              border: active ? '2px solid #8b5cf6' : '1px solid var(--border)',
                              background: active ? 'rgba(139,92,246,0.16)' : 'var(--bg-card)',
                              color: 'var(--text-primary)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5
                            }}
                          >
                            <span style={{ width: 7, height: 7, borderRadius: '50%', background: dotColor, display: 'inline-block' }} />
                            <span>#{item.bill_number || i + 1}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Right / Bottom: One-by-One Focused Form Card */}
                <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: isMobile ? 12 : 18, display: 'flex', flexDirection: 'column', gap: isMobile ? 12 : 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
                    <div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 700 }}>
                        Bill {safeFocusIndex + 1} of {rows.length} • {r.fileName}
                      </div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>{r.status === 'scanning' ? '🤖 AI Scan ho raha hai...' : r.status === 'queued' ? '⏳ Queue mein...' : `Parchi #${r.bill_number || '—'}`}</span>
                        {isVendorReturnRow && (
                          <span style={{ fontSize: '0.68rem', padding: '2px 8px', borderRadius: 6, background: 'rgba(124,58,237,0.18)', border: '1px solid rgba(124,58,237,0.45)', color: '#7c3aed', fontWeight: 800 }}>
                            📦 VENDOR RETURN (Sale Book)
                          </span>
                        )}
                        {(r.extra_photos?.length > 0 || r.page_count > 1) && (
                          <span style={{ fontSize: '0.7rem', padding: '2px 7px', borderRadius: 6, background: 'rgba(2,132,199,0.18)', color: '#38bdf8', fontWeight: 800 }}>
                            📄 {(r.extra_photos?.length || 0) + 1} Pages
                          </span>
                        )}
                        {r.status === 'ready' && (
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', fontWeight: 700, color: selectedUids.includes(r.uid) ? '#38bdf8' : 'var(--text-secondary)', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={selectedUids.includes(r.uid)}
                              onChange={() => toggleSelectUid(r.uid)}
                            />
                            Select to Merge
                          </label>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {isSaved && <span style={{ color: 'var(--green)', fontWeight: 800, fontSize: '0.78rem' }}>✅ Saved!</span>}
                      {r.status === 'held' && <span style={{ color: '#d97706', fontWeight: 800, fontSize: '0.78rem' }}>⏳ Held!</span>}
                      <button type="button" className="btn btn-secondary btn-sm" disabled={safeFocusIndex <= 0} onClick={() => setFocusIndex(safeFocusIndex - 1)}>
                        ◀️ Prev
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={safeFocusIndex >= rows.length - 1} onClick={advanceNextBill}>
                        Next ▶️
                      </button>
                    </div>
                  </div>

                  {/* Step 1: Series & Date */}
                  {showSeries && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>
                          Bill # (Series)
                        </label>
                        <input
                          className="form-input"
                          style={{ padding: '9px 12px', fontSize: '1.05rem', fontWeight: 800 }}
                          value={r.bill_number}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { bill_number: e.target.value })}
                          placeholder="#"
                        />
                        {isDuplicateBill && !isSaved && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--red)', fontWeight: 800, marginTop: 4 }}>
                            🔁 Duplicate Bill # (pehle se mojood hai)
                          </div>
                        )}
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>
                          Bill Date (Locked to Batch)
                        </label>
                        <input
                          type="date"
                          className="form-input"
                          style={{ padding: '9px 10px', fontSize: '0.9rem', fontWeight: 700, opacity: 0.85 }}
                          value={r.bill_date || batchDate}
                          disabled
                          title="Top Batch Date se ek go mein sabki date control hoti hai"
                        />
                      </div>
                    </div>
                  )}

                  {/* Step 2: Party Name */}
                  {showParty && (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                        <label style={{ fontSize: '0.74rem', fontWeight: 800, color: isVendorReturnRow ? '#7c3aed' : 'var(--text-muted)', margin: 0 }}>
                          {isVendorReturnRow ? '📦 Vendor (Maal Wapsi / Return) *' : 'Party / Customer'}
                        </label>
                        {isSale && !isBusy && !isSaved && (
                          <button
                            type="button"
                            onClick={() => toggleRowVendorReturn(r)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: 7,
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: isVendorReturnRow ? '1.5px solid #7c3aed' : '1px solid rgba(124,58,237,0.45)',
                              background: isVendorReturnRow ? '#7c3aed' : 'rgba(124,58,237,0.1)',
                              color: isVendorReturnRow ? '#fff' : '#7c3aed',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4
                            }}
                            title="Agar yeh Sale Book bill kisi Vendor ko Maal Wapsi bhejne ke liye hai to manually Vendor mode ON karein"
                          >
                            {isVendorReturnRow ? '✕ Back to Customer Sale' : '📦 Vendor Return'}
                          </button>
                        )}
                      </div>
                      {isVendorReturnRow && (
                        <div style={{ marginBottom: 8, padding: '8px 10px', borderRadius: 8, background: 'rgba(124,58,237,0.1)', border: '1px solid rgba(124,58,237,0.38)', fontSize: '0.73rem', fontWeight: 700, color: '#7c3aed', lineHeight: 1.4 }}>
                          📦 <strong>Vendor Return Mode (Manual):</strong> Neeche sirf <strong>Vendors</strong> ki list hai. Yeh bill Customer Sales mein count nahi hoga — seedha Vendor ke ledger se <strong>DENE minus</strong> hoga aur Sale Book <strong>#{r.bill_number || '—'}</strong> reserve rahega.
                        </div>
                      )}
                      <WholesalePartySearchSelect
                        parties={rowPartiesList}
                        value={r.party_id}
                        disabled={isBusy || isSaved}
                        emptyLabel={
                          isVendorReturnRow
                            ? '— Select Vendor (Maal Wapsi) —'
                            : r.payment_terms === 'cash' ? '— Select Cash Customer —' : '— Select Party —'
                        }
                        onChange={(val) => {
                          const prevParty = rowPartiesList.find((x) => String(x.id) === String(r.party_id))
                          const p = rowPartiesList.find((x) => String(x.id) === String(val))
                          let nextPhone = r.phone || ''
                          if (p?.phone) nextPhone = p.phone
                          else if (prevParty?.phone && nextPhone === prevParty.phone) nextPhone = ''
                          updateRow(r.uid, {
                            party_id: val,
                            matched_party_name: p ? p.name : '',
                            phone: nextPhone,
                            ...(isVendorReturnRow
                              ? { payment_terms: 'credit' }
                              : p ? { payment_terms: p.party_type === 'cash_customer' ? 'cash' : 'credit' } : {})
                          })
                        }}
                      />
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
                        {r.party_name_raw && (
                          <span style={{ fontSize: '0.76rem', color: r.party_id ? 'var(--green)' : '#f59e0b', fontWeight: 700 }}>
                            AI Read: "{r.party_name_raw}" {!isVendorReturnRow && r.learned_match ? '🧠 Learned' : ''}
                          </span>
                        )}
                        {isSale && !isVendorReturnRow && !r.party_id && (r.party_name_raw || r.phone) && !isBusy && !isSaved && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenNewParty(
                                'cash_customer',
                                { name: r.party_name_raw || '', phone: r.phone || '', city: r.city || '' },
                                (created) => {
                                  if (created?.id) {
                                    updateRow(r.uid, {
                                      party_id: String(created.id),
                                      matched_party_name: created.name,
                                      phone: created.phone || r.phone || '',
                                      payment_terms: created.party_type === 'cash_customer' ? 'cash' : 'credit'
                                    })
                                  }
                                }
                              )
                            }
                            style={{ padding: '4px 10px', fontSize: '0.74rem', fontWeight: 700, borderRadius: 6, border: '1px solid rgba(34,197,94,0.4)', background: 'rgba(34,197,94,0.1)', color: 'var(--green)', cursor: 'pointer' }}
                          >
                            ➕ Save Cash Customer
                          </button>
                        )}
                        {r.phone && <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>📞 {r.phone}</span>}
                        {isOverCreditLimit && !isSaved && (
                          <span style={{ fontSize: '0.74rem', color: 'var(--red)', fontWeight: 800 }}>🚨 Over Credit Limit</span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Step 3: Totals & Math */}
                  {showMath && (() => {
                    const totAmt = Math.max(0, Number(r.total_amount) || 0)
                    const discAmt = r.discount_already_deducted ? 0 : Math.max(0, Number(r.discount_amount ?? r.math_check?.discount_less_detected) || 0)
                    const retAmt = Math.max(0, Number(r.return_amount ?? r.math_check?.return_less_detected) || 0)
                    const isCashRow = r.payment_terms === 'cash'
                    const pCash = isCashRow ? Math.max(0, Number(r.paid_cash ?? r.math_check?.cash_paid_detected) || 0) : 0
                    const pOnline = isCashRow ? Math.max(0, Number(r.paid_online ?? r.math_check?.online_paid_detected) || 0) : 0
                    const pRef = isCashRow ? (r.paid_online_ref ?? r.math_check?.online_ref_detected ?? '') : ''
                    const outstanding = Math.round((totAmt - discAmt - retAmt - pCash - pOnline) * 100) / 100
                    const rawDiffWithoutDisc = Math.round((totAmt - retAmt - pCash - pOnline) * 100) / 100
                    const updateStep3Payment = (patch) => {
                      updateRow(r.uid, {
                        ...patch,
                        discount_already_deducted: false
                      })
                    }
                    return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 0.85fr 0.85fr', gap: 8 }}>
                        <div style={isMobile ? { gridColumn: '1 / -1' } : undefined}>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>
                            🧾 Bill Amount (Rs)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            style={{ padding: '8px 10px', fontSize: '1.05rem', fontWeight: 800 }}
                            value={r.total_amount}
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateStep3Payment({ total_amount: e.target.value })}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: '#d97706', marginBottom: 4 }}>
                            🏷️ Discount (Rs)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            style={{ padding: '8px 10px', fontSize: '1.05rem', fontWeight: 800, color: discAmt > 0 ? '#d97706' : undefined }}
                            value={discAmt || ''}
                            placeholder="0"
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateStep3Payment({ discount_amount: e.target.value })}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: 'var(--red)', marginBottom: 4 }}>
                            ↩️ Return / Wapsi
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            style={{ padding: '8px 10px', fontSize: '1.05rem', fontWeight: 800, color: retAmt > 0 ? 'var(--red)' : undefined }}
                            value={retAmt || ''}
                            placeholder="0"
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateStep3Payment({ return_amount: e.target.value })}
                          />
                        </div>
                      </div>

                      {isVendorReturnRow ? (
                        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.38)', fontSize: '0.74rem', fontWeight: 700, color: '#7c3aed' }}>
                          📦 <strong>Vendor Return (Sale Book):</strong> {fmtRs(Math.max(0, totAmt - discAmt))} seedha selected Vendor ke khate se <strong>DENE minus</strong> hoga (Customer Sales ya Cash mein count nahi hoga).
                        </div>
                      ) : !isCashRow ? (
                        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.35)', fontSize: '0.73rem', fontWeight: 700, color: '#0284c7' }}>
                          📒 <strong>Credit Party Rule:</strong> Is bill se sirf Sale (+Lene) Ledger me jaye ga — Credit party ki payment sirf <strong>Day Book</strong> se enter/scan karein (Day Book me koi auto-entry nahi hogi).
                        </div>
                      ) : (
                      <>
                      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 1fr 0.85fr', gap: 8 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>
                            💵 Cash Paid (Rs)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            style={{ padding: '7px 9px', fontSize: '0.92rem', fontWeight: 800 }}
                            value={pCash || ''}
                            placeholder="0"
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateStep3Payment({ paid_cash: e.target.value })}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>
                            🏦 Online Paid (Rs)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            style={{ padding: '7px 9px', fontSize: '0.92rem', fontWeight: 800 }}
                            value={pOnline || ''}
                            placeholder="0"
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateStep3Payment({ paid_online: e.target.value })}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>
                            Ref (M/MR)
                          </label>
                          <input
                            className="form-input"
                            style={{ padding: '7px 9px', fontSize: '0.88rem' }}
                            value={pRef}
                            placeholder="M/MR"
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateRow(r.uid, { paid_online_ref: e.target.value })}
                          />
                        </div>
                      </div>

                      {!isBusy && !isSaved && (() => {
                        const netDue = Math.max(0, Math.round((totAmt - discAmt - retAmt) * 100) / 100)
                        const remainingToPay = Math.max(0, outstanding)
                        return (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)' }}>⚡ Quickies:</span>
                            {netDue > 0 && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ fontSize: '0.7rem', padding: '2px 8px', borderColor: 'rgba(34,197,94,0.45)', color: 'var(--green)', fontWeight: 700 }}
                                  onClick={() => updateStep3Payment({ paid_cash: netDue, paid_online: 0, paid_online_ref: '' })}
                                >
                                  💵 Full Cash ({fmtRs(netDue)})
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ fontSize: '0.7rem', padding: '2px 8px', borderColor: 'rgba(59,130,246,0.45)', color: '#3b82f6', fontWeight: 700 }}
                                  onClick={() => updateStep3Payment({ paid_online: netDue, paid_cash: 0 })}
                                >
                                  🏦 Full Online ({fmtRs(netDue)})
                                </button>
                              </>
                            )}
                            {['M', 'MR', 'MA', 'H'].map((refCode) => (
                              <button
                                key={refCode}
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{
                                  fontSize: '0.68rem',
                                  padding: '2px 7px',
                                  fontWeight: 700,
                                  borderColor: pRef === refCode ? '#8b5cf6' : undefined,
                                  color: pRef === refCode ? '#8b5cf6' : undefined
                                }}
                                onClick={() => {
                                  if (pOnline > 0) {
                                    updateRow(r.uid, { paid_online_ref: refCode })
                                  } else if (remainingToPay > 0) {
                                    updateStep3Payment({ paid_online: remainingToPay, paid_online_ref: refCode })
                                  } else {
                                    updateRow(r.uid, { paid_online_ref: refCode })
                                  }
                                }}
                              >
                                {refCode}
                              </button>
                            ))}
                            {(pCash > 0 || pOnline > 0 || pRef) && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ fontSize: '0.68rem', padding: '2px 7px', color: 'var(--red)' }}
                                onClick={() => updateStep3Payment({ paid_cash: 0, paid_online: 0, paid_online_ref: '' })}
                              >
                                🧹 Clear
                              </button>
                            )}
                          </div>
                        )
                      })()}
                      </>
                      )}

                      {!isVendorReturnRow && (
                      <div style={{
                        padding: '9px 12px',
                        borderRadius: 8,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        border: `1px solid ${outstanding === 0 ? 'rgba(34,197,94,0.35)' : outstanding > 0 ? 'rgba(245,158,11,0.45)' : 'rgba(239,68,68,0.45)'}`,
                        background: outstanding === 0 ? 'rgba(34,197,94,0.1)' : outstanding > 0 ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.1)'
                      }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 800, color: outstanding === 0 ? 'var(--green)' : outstanding > 0 ? '#d97706' : 'var(--red)' }}>
                          ⏳ Outstanding (Bill{discAmt > 0 ? ' − Disc' : ''}{retAmt > 0 ? ' − Return' : ''} − Paid):
                        </span>
                        <strong style={{ fontSize: '1.02rem', color: outstanding === 0 ? 'var(--green)' : outstanding > 0 ? '#d97706' : 'var(--red)' }}>
                          {outstanding === 0
                            ? 'Rs. 0 (NIL)'
                            : outstanding > 0
                              ? `${fmtRs(outstanding)} LENE`
                              : `−${fmtRs(Math.abs(outstanding))} PAYABLE`}
                        </strong>
                      </div>
                      )}

                      {/* 1-Click Quickies when there is a difference / mismatch */}
                      {!isBusy && !isSaved && rawDiffWithoutDisc > 1 && (pCash > 0 || pOnline > 0) && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)' }}>⚡ Quick Fix:</span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.71rem', padding: '3px 9px', borderColor: 'rgba(245,158,11,0.5)', color: '#d97706', fontWeight: 700 }}
                            onClick={() => updateRow(r.uid, {
                              discount_amount: rawDiffWithoutDisc,
                              discount_already_deducted: false,
                              payment_terms: 'cash',
                              math_ok: true,
                              math_summary: `✅ Net Sale ${fmtRs(totAmt - rawDiffWithoutDisc)} (Disc ${fmtRs(rawDiffWithoutDisc)}) • Paid ${fmtRs(pCash + pOnline)} = Rs. 0 NIL`
                            })}
                          >
                            🏷️ Mark {fmtRs(rawDiffWithoutDisc)} Discount (NIL)
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.71rem', padding: '3px 9px', borderColor: 'rgba(139,92,246,0.5)', color: '#a78bfa', fontWeight: 700 }}
                            onClick={() => updateRow(r.uid, {
                              discount_amount: 0,
                              discount_already_deducted: false,
                              payment_terms: 'credit',
                              math_ok: true,
                              math_summary: `✅ Sale ${fmtRs(totAmt)} − Paid ${fmtRs(pCash + pOnline)} = ${fmtRs(rawDiffWithoutDisc)} Outstanding (Credit)`
                            })}
                          >
                            ⏳ Keep {fmtRs(rawDiffWithoutDisc)} Outstanding (Credit)
                          </button>
                        </div>
                      )}

                      {(r.status === 'ready' || r.status === 'saving' || r.status === 'saved') && (
                        <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${r.math_ok ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)'}`, background: r.math_ok ? 'rgba(34,197,94,0.08)' : 'rgba(239,68,68,0.08)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontWeight: 800, fontSize: '0.82rem', color: r.math_ok ? 'var(--green)' : 'var(--red)' }}>
                              {r.math_ok ? '✅ MATH OK' : '🔴 MATH MISMATCH'}
                            </span>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openBreakdownForRow(r)}
                            >
                              🔍 Open Full Breakdown
                            </button>
                          </div>
                          <div style={{ fontSize: '0.78rem', marginTop: 6, color: r.math_ok ? 'var(--text-secondary)' : 'var(--red)' }}>
                            {r.math_summary}
                          </div>
                        </div>
                      )}
                    </div>
                    )
                  })()}

                  {/* Step 4: Cash / Credit & Approve */}
                  {showTerms && (() => {
                    const totAmt = Math.max(0, Number(r.total_amount) || 0)
                    const retAmt = Math.max(0, Number(r.return_amount ?? r.math_check?.return_less_detected) || 0)
                    const isCashRow4 = r.payment_terms === 'cash'
                    const pCash = isCashRow4 ? Math.max(0, Number(r.paid_cash ?? r.math_check?.cash_paid_detected) || 0) : 0
                    const pOnline = isCashRow4 ? Math.max(0, Number(r.paid_online ?? r.math_check?.online_paid_detected) || 0) : 0
                    const pRef = isCashRow4 ? (r.paid_online_ref ?? r.math_check?.online_ref_detected ?? '') : ''
                    const standingBal = Math.round((totAmt - retAmt - pCash - pOnline) * 100) / 100
                    const hasPartialStanding = (pCash > 0 || pOnline > 0 || retAmt > 0) && Math.abs(standingBal) > 1
                    const updatePartialPayment = (patch) => {
                      updateRow(r.uid, patch)
                    }
                    return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <div style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)', fontSize: '0.8rem', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <div>Bill #: <strong>{r.bill_number || '—'}</strong></div>
                        <div>Date: <strong>{fmtDate(r.bill_date || batchDate)}</strong></div>
                        <div>Party: <strong>{rowParty ? rowParty.name : (r.party_name_raw || 'Walk-in Cash')}</strong></div>
                        <div>Bill Total: <strong>{fmtRs(totAmt)}</strong></div>
                      </div>

                      {/* Return + Payment (Cash payment inputs ONLY for Cash Bills; Credit payments come strictly from Day Book!) */}
                      {isVendorReturnRow ? (
                        <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.42)', fontSize: '0.78rem', fontWeight: 700, color: '#7c3aed', lineHeight: 1.45 }}>
                          📦 <strong>Vendor Return Mode Active:</strong> Bill <strong>#{r.bill_number || '—'}</strong> (Sale Book) seedha <strong>{rowParty ? rowParty.name : 'Selected Vendor'}</strong> ke ledger par <strong>−{fmtRs(totAmt > 0 ? totAmt : retAmt)} DENE</strong> post hoga.
                        </div>
                      ) : (
                      <>
                      <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'grid', gridTemplateColumns: isMobile ? (isCashRow4 ? '1fr 1fr' : '1fr') : (isCashRow4 ? '1fr 1fr 1fr 0.85fr' : '1fr'), gap: 8 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--red)', marginBottom: 3 }}>↩️ Wapsi (Ret)</label>
                          <input type="number" min="0" step="any" className="form-input" style={{ padding: '5px 7px', fontSize: '0.8rem', fontWeight: 700, color: retAmt > 0 ? 'var(--red)' : undefined }} value={retAmt || ''} placeholder="0" disabled={isBusy || isSaved} onChange={(e) => updatePartialPayment({ return_amount: e.target.value })} />
                        </div>
                        {isCashRow4 && (
                          <>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>💵 Cash Paid</label>
                              <input type="number" min="0" step="any" className="form-input" style={{ padding: '5px 7px', fontSize: '0.8rem', fontWeight: 700 }} value={pCash || ''} placeholder="0" disabled={isBusy || isSaved} onChange={(e) => updatePartialPayment({ paid_cash: e.target.value })} />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>🏦 Online Paid</label>
                              <input type="number" min="0" step="any" className="form-input" style={{ padding: '5px 7px', fontSize: '0.8rem', fontWeight: 700 }} value={pOnline || ''} placeholder="0" disabled={isBusy || isSaved} onChange={(e) => updatePartialPayment({ paid_online: e.target.value })} />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>Online Ref</label>
                              <input className="form-input" style={{ padding: '5px 7px', fontSize: '0.8rem' }} value={pRef} placeholder="M/MR/MA" disabled={isBusy || isSaved} onChange={(e) => updateRow(r.uid, { paid_online_ref: e.target.value })} />
                            </div>
                          </>
                        )}
                      </div>

                      {!isCashRow4 && (
                        <div style={{ padding: '7px 10px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.35)', fontSize: '0.73rem', fontWeight: 700, color: '#0284c7' }}>
                          📒 Credit Party: Bill sirf Sale (+Lene) me post hoga — Payment sirf Day Book se enter/scan karein (Day Book me auto-entry nahi hogi).
                        </div>
                      )}

                      {hasPartialStanding && (
                        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', fontSize: '0.76rem', fontWeight: 700, color: '#d97706' }}>
                          ⏳ Net Ledger / RB Impact: <strong>{standingBal >= 0 ? `${fmtRs(standingBal)} LENE` : `${fmtRs(Math.abs(standingBal))} MINUS (Wapsi > Sale)`}</strong> • Sale {fmtRs(totAmt)}{retAmt > 0 ? ` − Wapsi ${fmtRs(retAmt)}` : ''}{(pCash + pOnline) > 0 ? ` − Paid ${fmtRs(pCash + pOnline)}` : ''} sab Khata & RB mein post hoga.
                        </div>
                      )}
                      <div>
                        <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>
                          Cash / Credit Terms
                        </label>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button
                            type="button"
                            disabled={isBusy || isSaved}
                            onClick={() => updateRow(r.uid, { payment_terms: 'cash' })}
                            style={{
                              flex: 1,
                              padding: '10px',
                              borderRadius: 8,
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: r.payment_terms === 'cash' ? '2px solid #16a34a' : '1px solid var(--border)',
                              background: r.payment_terms === 'cash' ? 'rgba(22,163,74,0.16)' : 'var(--bg-elevated)',
                              color: r.payment_terms === 'cash' ? 'var(--green)' : 'var(--text-secondary)'
                            }}
                          >
                            💵 Cash
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || isSaved}
                            onClick={() => updateRow(r.uid, { payment_terms: 'credit' })}
                            style={{
                              flex: 1,
                              padding: '10px',
                              borderRadius: 8,
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: r.payment_terms === 'credit' ? '2px solid #8b5cf6' : '1px solid var(--border)',
                              background: r.payment_terms === 'credit' ? 'rgba(139,92,246,0.16)' : 'var(--bg-elevated)',
                              color: r.payment_terms === 'credit' ? '#a78bfa' : 'var(--text-secondary)'
                            }}
                          >
                            📒 Credit
                          </button>
                        </div>
                      </div>
                      </>
                      )}
                      {!isSaved && r.status !== 'held' && (
                        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={isBusy}
                            onClick={async () => {
                              await handleApproveRow(r)
                              advanceNextBill()
                            }}
                            style={{
                              flex: 2,
                              background: isVendorReturnRow ? '#7c3aed' : '#16a34a',
                              borderColor: isVendorReturnRow ? '#7c3aed' : '#16a34a',
                              fontWeight: 800
                            }}
                          >
                            {r.status === 'saving'
                              ? 'Saving...'
                              : isVendorReturnRow
                                ? '📦 Post Vendor Return & Next ▶️'
                                : '✅ Approve & Next ▶️'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={isBusy}
                            onClick={async () => {
                              await handleHoldRow(r)
                              advanceNextBill()
                            }}
                            style={{ flex: 1, borderColor: 'rgba(245,158,11,0.5)', color: '#d97706', fontWeight: 700 }}
                          >
                            ⏳ Hold & Next
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={isBusy}
                            onClick={() => setRows((p) => p.filter((x) => x.uid !== r.uid))}
                            title="Skip / Remove"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </div>
                    )
                  })()}

                  {/* Footer Next Action for Steps 1-3 */}
                  {reviewStep !== 'terms' && reviewStep !== 'all' && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                      {safeFocusIndex < rows.length - 1 ? (
                        <button type="button" className="btn btn-primary" onClick={advanceNextBill} style={{ width: '100%', fontWeight: 800 }}>
                          Confirm & Next Bill ({safeFocusIndex + 2} / {rows.length}) ▶️
                        </button>
                      ) : (
                        <button type="button" className="btn btn-primary" onClick={advanceNextStep} style={{ width: '100%', background: '#8b5cf6', borderColor: '#8b5cf6', fontWeight: 800 }}>
                          ✅ Sab {rows.length} Bills Done — Next Step ➡️
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })() : (
            <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-elevated)', zIndex: 2 }}>
                <tr style={{ fontSize: '0.71rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 8px', width: 32 }}>🔗</th>
                  <th style={{ padding: '10px 10px' }}>Photo</th>
                  {showSeries && <th style={{ padding: '10px 10px', width: showSeries && reviewStep === 'series' ? 210 : 95 }}>Bill # & Date</th>}
                  {showTerms && <th style={{ padding: '10px 10px', width: 115 }}>Terms</th>}
                  {showParty && <th style={{ padding: '10px 10px', minWidth: 240 }}>Party / Customer</th>}
                  {showMath && <th style={{ padding: '10px 10px', width: 125 }}>Amount (Rs)</th>}
                  {showMath && <th style={{ padding: '10px 10px', minWidth: 230 }}>AI Math Cross-Check</th>}
                  {showTerms && <th style={{ padding: '10px 10px', textAlign: 'right', width: 150 }}>Approve</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const isBusy = r.status === 'queued' || r.status === 'scanning' || r.status === 'saving'
                  const isSaved = r.status === 'saved'
                  const normBillNo = String(r.bill_number || '').trim().toUpperCase()
                  const isDupInQueue = Boolean(normBillNo) && rows.some((o) => o.uid !== r.uid && String(o.bill_number || '').trim().toUpperCase() === normBillNo)
                  const isDuplicateBill = Boolean(normBillNo) && (existingBillNoSet.has(normBillNo) || isDupInQueue)
                  const isVendorReturnRow = isSale && Boolean(r.is_vendor_return)
                  const rowPartiesList = isVendorReturnRow ? vendorParties : eligibleParties
                  const rowParty = r.party_id ? rowPartiesList.find((p) => String(p.id) === String(r.party_id)) : null
                  const rowAmt = Number(r.total_amount) || 0
                  const isOverCreditLimit = Boolean(
                    !isVendorReturnRow &&
                    rowParty &&
                    r.payment_terms === 'credit' &&
                    Number(rowParty.credit_limit) > 0 &&
                    (Number(rowParty.net_balance) || 0) + rowAmt > Number(rowParty.credit_limit)
                  )
                  return (
                    <tr
                      key={r.uid}
                      style={{
                        borderTop: '1px solid var(--border)',
                        fontSize: '0.8rem',
                        background: selectedUids.includes(r.uid)
                          ? 'rgba(2,132,199,0.1)'
                          : isVendorReturnRow
                            ? 'rgba(124,58,237,0.08)'
                            : isSaved ? 'rgba(34,197,94,0.06)' : r.status === 'ready' && !r.math_ok ? 'rgba(239,68,68,0.05)' : 'transparent',
                        opacity: isSaved ? 0.72 : 1
                      }}
                    >
                      {/* Merge Select Checkbox */}
                      <td style={{ padding: '8px 8px', verticalAlign: 'middle' }}>
                        {r.status === 'ready' && (
                          <input
                            type="checkbox"
                            checked={selectedUids.includes(r.uid)}
                            onChange={() => toggleSelectUid(r.uid)}
                            title="Multi-page bill merge ke liye select karein"
                          />
                        )}
                      </td>

                      {/* Thumbnail */}
                      <td style={{ padding: '8px 10px' }}>
                        <div style={{ position: 'relative', display: 'inline-block' }}>
                          <img
                            src={r.photo_url || r.previewUrl}
                            alt={r.fileName}
                            onClick={() => onPreviewPhoto(r.photo_url || r.previewUrl, `Bill #${r.bill_number || r.fileName}`, r.all_previews || [r.photo_url || r.previewUrl, ...(r.extra_photos || [])].filter(Boolean))}
                            style={{ width: 46, height: 56, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-bright)', cursor: 'zoom-in', display: 'block' }}
                          />
                          {(r.extra_photos?.length > 0 || r.page_count > 1) && (
                            <span style={{ position: 'absolute', bottom: 2, right: 2, background: '#0284c7', color: '#fff', fontSize: '0.6rem', fontWeight: 800, padding: '1px 4px', borderRadius: 4 }}>
                              {(r.extra_photos?.length || 0) + 1}p
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Bill # */}
                      {showSeries && (
                        <td style={{ padding: '8px 10px', verticalAlign: 'top' }}>
                          <input
                            className="form-input"
                            style={{ padding: '5px 7px', fontSize: '0.8rem', fontWeight: 700 }}
                            value={r.bill_number}
                            disabled={isBusy || isSaved}
                            onChange={(e) => updateRow(r.uid, { bill_number: e.target.value })}
                            placeholder="#"
                          />
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {renderQuickViewBtn(r, 'View')}
                            {isDuplicateBill && !isSaved && (
                              <span style={{ fontSize: '0.64rem', background: 'rgba(239,68,68,0.16)', color: 'var(--red)', padding: '1px 5px', borderRadius: 4, fontWeight: 800, marginTop: 3 }} title="Ye Bill # pehle se enter hai ya queue mein duplicate hai">
                                🔁 Duplicate #
                              </span>
                            )}
                            {r.bill_date && (
                              <span style={{ fontSize: '0.65rem', color: r.bill_date === batchDate ? 'var(--green)' : '#f59e0b', fontWeight: 700, marginTop: 3 }} title="Bill Date">
                                📅 {fmtDate(r.bill_date)}
                              </span>
                            )}
                          </div>
                        </td>
                      )}

                      {/* Terms */}
                      {showTerms && (
                        <td style={{ padding: '8px 10px', verticalAlign: 'top' }}>
                          {isVendorReturnRow ? (
                            <span style={{ display: 'inline-block', padding: '4px 7px', borderRadius: 6, background: 'rgba(124,58,237,0.16)', border: '1px solid rgba(124,58,237,0.45)', color: '#7c3aed', fontSize: '0.7rem', fontWeight: 800 }}>
                              📦 Vendor Ret
                            </span>
                          ) : (
                            <select
                              className="form-select"
                              style={{ padding: '5px 6px', fontSize: '0.78rem' }}
                              value={r.payment_terms}
                              disabled={isBusy || isSaved}
                              onChange={(e) => updateRow(r.uid, { payment_terms: e.target.value })}
                            >
                              <option value="cash">💵 Cash</option>
                              <option value="credit">📒 Credit</option>
                            </select>
                          )}
                          <div>{renderQuickViewBtn(r, 'View')}</div>
                        </td>
                      )}

                      {/* Party */}
                      {showParty && (
                        <td style={{ padding: '8px 10px', verticalAlign: 'top' }}>
                        <WholesalePartySearchSelect
                          parties={rowPartiesList}
                          value={r.party_id}
                          disabled={isBusy || isSaved}
                          compact
                          emptyLabel={
                            isVendorReturnRow
                              ? '— Select Vendor (Return) —'
                              : r.payment_terms === 'cash' ? '— Select Cash Customer —' : '— Select Party —'
                          }
                          onChange={(val) => {
                            const prevParty = rowPartiesList.find((x) => String(x.id) === String(r.party_id))
                            const p = rowPartiesList.find((x) => String(x.id) === String(val))
                            let nextPhone = r.phone || ''
                            if (p?.phone) nextPhone = p.phone
                            else if (prevParty?.phone && nextPhone === prevParty.phone) nextPhone = ''
                            updateRow(r.uid, {
                              party_id: val,
                              matched_party_name: p ? p.name : '',
                              phone: nextPhone,
                              ...(isVendorReturnRow
                                ? { payment_terms: 'credit' }
                                : p ? { payment_terms: p.party_type === 'cash_customer' ? 'cash' : 'credit' } : {})
                            })
                          }}
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                          {renderQuickViewBtn(r, 'Party View')}
                          {isSale && !isBusy && !isSaved && (
                            <button
                              type="button"
                              onClick={() => toggleRowVendorReturn(r)}
                              style={{
                                marginTop: 3,
                                padding: '1px 6px',
                                fontSize: '0.64rem',
                                fontWeight: 800,
                                borderRadius: 4,
                                border: isVendorReturnRow ? '1px solid #7c3aed' : '1px solid rgba(124,58,237,0.45)',
                                background: isVendorReturnRow ? '#7c3aed' : 'rgba(124,58,237,0.1)',
                                color: isVendorReturnRow ? '#fff' : '#7c3aed',
                                cursor: 'pointer',
                                lineHeight: 1.35
                              }}
                              title="Sale Book par Vendor ko Maal Wapsi bhejne ke liye manually Vendor mode toggle karein"
                            >
                              {isVendorReturnRow ? '✕ Back to Sale' : '📦 Vendor Return'}
                            </button>
                          )}
                          {isSale && !isVendorReturnRow && !r.party_id && (r.party_name_raw || r.phone) && !isBusy && !isSaved && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenNewParty(
                                  'cash_customer',
                                  { name: r.party_name_raw || '', phone: r.phone || '', city: r.city || '' },
                                  (created) => {
                                    if (created?.id) {
                                      updateRow(r.uid, {
                                        party_id: String(created.id),
                                        matched_party_name: created.name,
                                        phone: created.phone || r.phone || '',
                                        payment_terms: created.party_type === 'cash_customer' ? 'cash' : 'credit'
                                      })
                                    }
                                  }
                                )
                              }
                              style={{
                                marginTop: 3,
                                padding: '1px 6px',
                                fontSize: '0.64rem',
                                fontWeight: 700,
                                borderRadius: 4,
                                border: '1px solid rgba(34,197,94,0.4)',
                                background: 'rgba(34,197,94,0.1)',
                                color: 'var(--green)',
                                cursor: 'pointer',
                                lineHeight: 1.35
                              }}
                              title="Prefilled Cash Customer banayein aur is row par auto-select karein"
                            >
                              ➕ Save Cash Customer
                            </button>
                          )}
                          {r.phone && (
                            <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginTop: 3 }}>
                              📞 {r.phone}
                            </span>
                          )}
                          {isOverCreditLimit && !isSaved && (
                            <span style={{ fontSize: '0.64rem', background: 'rgba(239,68,68,0.16)', color: 'var(--red)', padding: '1px 5px', borderRadius: 4, fontWeight: 800, marginTop: 3 }} title={`Credit Limit: ${fmtRs(rowParty.credit_limit)}`}>
                              🚨 Over Limit
                            </span>
                          )}
                          {r.party_name_raw && (
                            <span style={{ fontSize: '0.68rem', color: r.party_id ? 'var(--green)' : '#f59e0b' }}>
                              Read: "{r.party_name_raw}" {r.learned_match ? '🧠 Learned ' : ''}{!r.party_id && r.payment_terms === 'credit' ? '⚠️ Select party' : ''}
                            </span>
                          )}
                        </div>
                      </td>
                      )}

                      {/* Amount */}
                      {showMath && (
                      <td style={{ padding: '8px 10px', verticalAlign: 'top' }}>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          className="form-input"
                          style={{ padding: '5px 7px', fontSize: '0.82rem', fontWeight: 800, textAlign: 'right' }}
                          value={r.total_amount}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { total_amount: e.target.value })}
                        />
                        <div style={{ textAlign: 'right' }}>{renderQuickViewBtn(r, 'View')}</div>
                      </td>
                      )}

                      {/* Math Check */}
                      {showMath && (
                      <td style={{ padding: '8px 10px', fontSize: '0.74rem', verticalAlign: 'top' }}>
                        {r.status === 'queued' && <span style={{ color: 'var(--text-muted)' }}>⏳ Queue mein hai...</span>}
                        {r.status === 'scanning' && <span style={{ color: '#818cf8', fontWeight: 700 }}>🤖 AI parh raha hai...</span>}
                        {r.status === 'error' && <span style={{ color: 'var(--red)', fontWeight: 700 }}>❌ {r.error}</span>}
                        {(r.status === 'ready' || r.status === 'saving' || r.status === 'saved') && (
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => openBreakdownForRow(r)}
                                title="Click kar ke Bill #, Date, Party, Cash/Credit aur Qty/Price review & edit karein"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  border: `1px solid ${r.math_ok ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)'}`,
                                  fontWeight: 800,
                                  fontSize: '0.69rem',
                                  cursor: 'pointer',
                                  background: r.math_ok ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)',
                                  color: r.math_ok ? 'var(--green)' : 'var(--red)'
                                }}
                              >
                                <span>{r.math_ok ? '✅ MATH OK' : '🔴 MATH MISMATCH'}</span>
                                <span style={{ opacity: 0.78, fontWeight: 600 }}>🔍 Breakdown</span>
                              </button>
                              {renderQuickViewBtn(r, 'View')}
                            </div>
                            <div style={{ marginTop: 3, color: r.math_ok ? 'var(--text-secondary)' : 'var(--red)', lineHeight: 1.35 }}>
                              {r.math_summary}
                            </div>
                            {r.error && <div style={{ color: 'var(--red)', fontWeight: 700, marginTop: 2 }}>{r.error}</div>}
                          </div>
                        )}
                      </td>
                      )}

                      {/* Actions */}
                      {showTerms && (
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                        {isSaved ? (
                          <span style={{ color: 'var(--green)', fontWeight: 800, fontSize: '0.78rem' }}>✅ Saved!</span>
                        ) : r.status === 'held' ? (
                          <span style={{ color: '#d97706', fontWeight: 800, fontSize: '0.78rem' }}>⏳ Held!</span>
                        ) : r.status === 'error' ? (
                          <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => processQueue([r])}>🔄 Retry</button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRows((p) => p.filter((x) => x.uid !== r.uid))}>✕</button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isBusy}
                              onClick={() => handleApproveRow(r)}
                              style={{
                                background: isVendorReturnRow ? '#7c3aed' : '#16a34a',
                                borderColor: isVendorReturnRow ? '#7c3aed' : '#16a34a'
                              }}
                            >
                              {r.status === 'saving' ? '...' : isVendorReturnRow ? '📦 Vendor Ret' : '✅ Approve'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={isBusy}
                              onClick={() => handleHoldRow(r)}
                              style={{ borderColor: 'rgba(245,158,11,0.5)', color: '#d97706', fontWeight: 700 }}
                              title="Hold / Pending Finalization Queue mein save karein"
                            >
                              ⏳ Hold
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={isBusy}
                              onClick={() => setRows((p) => p.filter((x) => x.uid !== r.uid))}
                              title="Skip / Remove"
                            >
                              ✕
                            </button>
                          </div>
                        )}
                      </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          )}
        </div>

        {/* Sticky Thumb-Friendly Mobile Bottom Action Bar */}
        {isMobile && rows.length > 0 && singleView && focusedRow && (() => {
          const r = focusedRow
          const isBusy = r.status === 'queued' || r.status === 'scanning' || r.status === 'saving'
          const isSaved = r.status === 'saved'
          const isHeld = r.status === 'held'
          return (
            <div style={{
              flexShrink: 0,
              padding: '8px 10px calc(8px + env(safe-area-inset-bottom, 0px))',
              background: 'var(--bg-elevated)',
              borderTop: '1px solid var(--border-bright)',
              display: 'flex',
              alignItems: 'center',
              gap: 6
            }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ padding: '9px 11px', fontWeight: 800 }}
                disabled={safeFocusIndex <= 0}
                onClick={() => setFocusIndex(safeFocusIndex - 1)}
              >
                ◀️
              </button>
              {isSaved ? (
                <div style={{ flex: 1, textAlign: 'center', fontWeight: 800, fontSize: '0.84rem', color: 'var(--green)' }}>
                  ✅ Bill #{r.bill_number || safeFocusIndex + 1} Saved
                </div>
              ) : isHeld ? (
                <div style={{ flex: 1, textAlign: 'center', fontWeight: 800, fontSize: '0.84rem', color: '#d97706' }}>
                  ⏳ Bill #{r.bill_number || safeFocusIndex + 1} Held
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isBusy}
                    onClick={async () => {
                      await handleApproveRow(r)
                      if (safeFocusIndex < rows.length - 1) setFocusIndex(safeFocusIndex + 1)
                    }}
                    style={{
                      flex: 2,
                      padding: '9px 10px',
                      background: (isSale && r.is_vendor_return) ? '#7c3aed' : '#16a34a',
                      borderColor: (isSale && r.is_vendor_return) ? '#7c3aed' : '#16a34a',
                      fontWeight: 800,
                      fontSize: '0.84rem',
                      justifyContent: 'center'
                    }}
                  >
                    {r.status === 'saving'
                      ? 'Saving...'
                      : r.status === 'scanning'
                        ? '🤖 Scanning...'
                        : (isSale && r.is_vendor_return)
                          ? (safeFocusIndex < rows.length - 1 ? '📦 Vendor Ret & Next' : '📦 Post Vendor Return')
                          : (safeFocusIndex < rows.length - 1 ? '✅ Approve & Next' : '✅ Approve Bill')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isBusy}
                    onClick={async () => {
                      await handleHoldRow(r)
                      if (safeFocusIndex < rows.length - 1) setFocusIndex(safeFocusIndex + 1)
                    }}
                    style={{ padding: '9px 10px', borderColor: 'rgba(245,158,11,0.55)', color: '#d97706', fontWeight: 800, fontSize: '0.78rem' }}
                  >
                    ⏳ Hold
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ padding: '9px 11px', fontWeight: 800 }}
                disabled={safeFocusIndex >= rows.length - 1}
                onClick={() => setFocusIndex(safeFocusIndex + 1)}
              >
                ▶️
              </button>
            </div>
          )
        })()}
      </div>

      {breakdownData && (
        <WholesaleMathBreakdownModal
          data={breakdownData}
          parties={parties}
          isSale={isSale}
          onClose={() => setBreakdownData(null)}
          onOpenNewParty={onOpenNewParty}
          onApplyCorrection={(updatedMc, newTotal, headerFields) => {
            if (breakdownData.row_uid) {
              const isVendRet = Boolean(isSale && headerFields.is_vendor_return)
              const pCash = isVendRet ? 0 : (Number(headerFields.paid_cash) || 0)
              const pOnline = isVendRet ? 0 : (Number(headerFields.paid_online) || 0)
              const retAmt = isVendRet ? 0 : (Number(headerFields.return_amount) || 0)
              const hasStanding = !isVendRet && (retAmt > 0 || ((pCash > 0 || pOnline > 0) && (Number(newTotal) - retAmt - pCash - pOnline > 1)))
              updateRow(breakdownData.row_uid, {
                bill_number: headerFields.bill_number,
                bill_date: headerFields.bill_date,
                is_vendor_return: isVendRet,
                payment_terms: (isVendRet || hasStanding) ? 'credit' : headerFields.payment_terms,
                party_id: headerFields.party_id,
                matched_party_name: headerFields.matched_party_name,
                party_name_raw: headerFields.party_name_raw,
                phone: headerFields.phone || '',
                notes: headerFields.notes,
                discount_amount: Number(updatedMc.discount_less_detected) || 0,
                discount_already_deducted: true,
                return_amount: retAmt,
                paid_cash: pCash,
                paid_online: pOnline,
                paid_online_ref: isVendRet ? '' : (headerFields.paid_online_ref || ''),
                total_amount: String(newTotal),
                ...(headerFields.photo_url !== undefined ? {
                  photo_url: headerFields.photo_url,
                  extra_photos: Array.isArray(headerFields.extra_photos) ? headerFields.extra_photos : [],
                  all_previews: Array.isArray(headerFields.all_photos) ? headerFields.all_photos : []
                } : {}),
                math_ok: updatedMc.math_ok,
                math_summary: updatedMc.math_summary,
                math_check: updatedMc
              })
              addToast(`✅ Bill #${headerFields.bill_number || breakdownData.bill_number} ki tamaam corrections apply ho gayin!`, 'success')
            }
          }}
        />
      )}
    </div>
  )
}
