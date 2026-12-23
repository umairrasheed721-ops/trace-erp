import React, { useState, useRef, useMemo } from 'react'
import {
  fmtRs,
  wsFetch,
  compressImageToBase64
} from './wholesaleHelpers'
import { WholesaleZoomableImage } from './WholesalePhotoViewer'
import { useIsCompactViewport } from './useCompactViewport'

const CF_LINE_RE = /\b(b\s*\/\s*f|c\s*\/\s*f|brought\s*forward|carried\s*forward|carry\s*forward|prev(?:ious)?\s*page|page\s*total|sub\s*total|subtotal)\b/i

function toNum(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

export default function WholesaleBillCheckerModal({
  token,
  addToast,
  onClose,
  onPreviewPhoto
}) {
  const isMobile = useIsCompactViewport(768)
  const cameraInputRef = useRef(null)
  const galleryInputRef = useRef(null)
  const appendModeRef = useRef(false)

  const [billType, setBillType] = useState('sale') // 'sale' | 'purchase'
  const [scanning, setScanning] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [pages, setPages] = useState([]) // [{ pageNo, dataUrl }]
  const [activePageIdx, setActivePageIdx] = useState(0)
  const [showMobilePhoto, setShowMobilePhoto] = useState(false)

  // Extracted metadata (informational only — NEVER saved anywhere)
  const [billMeta, setBillMeta] = useState({ billNumber: '', partyName: '', notes: '' })

  // Editable lines & formula breakdown
  const [lines, setLines] = useState([]) // [{ uid, pageNo, label, qty, rate, written }]
  const [writtenSubtotal, setWrittenSubtotal] = useState('')
  const [extraCharges, setExtraCharges] = useState('')
  const [discountLess, setDiscountLess] = useState('')
  const [returnLess, setReturnLess] = useState('')
  const [writtenNewTotal, setWrittenNewTotal] = useState('')
  const [prevBalance, setPrevBalance] = useState('')
  const [writtenGrandTotal, setWrittenGrandTotal] = useState('')
  const [cashPaid, setCashPaid] = useState('')
  const [onlinePaid, setOnlinePaid] = useState('')
  const [writtenBalanceAfter, setWrittenBalanceAfter] = useState('')
  const [showAdvancedFields, setShowAdvancedFields] = useState(false)

  const hasScan = pages.length > 0 || lines.length > 0

  const resetAll = () => {
    setPages([])
    setActivePageIdx(0)
    setLines([])
    setBillMeta({ billNumber: '', partyName: '', notes: '' })
    setWrittenSubtotal('')
    setExtraCharges('')
    setDiscountLess('')
    setReturnLess('')
    setWrittenNewTotal('')
    setPrevBalance('')
    setWrittenGrandTotal('')
    setCashPaid('')
    setOnlinePaid('')
    setWrittenBalanceAfter('')
    setShowAdvancedFields(false)
    setErrorMsg('')
  }

  const triggerPick = (source, appendPage = false) => {
    if (scanning) return
    appendModeRef.current = Boolean(appendPage)
    if (source === 'camera') cameraInputRef.current?.click()
    else galleryInputRef.current?.click()
  }

  const handleFileSelected = async (file) => {
    if (!file) return
    const isAppend = appendModeRef.current && pages.length > 0
    setScanning(true)
    setErrorMsg('')
    try {
      const b64 = await compressImageToBase64(file, 1900, 0.85)
      const res = await wsFetch('/bills/quick-check', {
        method: 'POST',
        token,
        body: { image_base64: b64, mode: billType },
        timeoutMs: 32000
      })
      const d = res?.data || {}
      const mc = d.math_check || {}
      const sb = d.suggested_bill || {}
      const rawChecks = Array.isArray(mc.line_checks) ? mc.line_checks : []

      const nextPageNo = isAppend ? pages.length + 1 : 1
      const mappedLines = rawChecks
        .filter((it) => {
          // On Page 2+, skip Carry Forward / Brought Forward summary rows so totals never double-count
          if (isAppend && CF_LINE_RE.test(String(it.label || ''))) return false
          return true
        })
        .map((it, idx) => ({
          uid: `hc_${Date.now()}_${nextPageNo}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          pageNo: nextPageNo,
          label: String(it.label || `Item ${idx + 1}`).trim(),
          qty: it.qty != null && Number(it.qty) > 0 ? String(it.qty) : '',
          rate: it.rate != null && Number(it.rate) > 0 ? String(it.rate) : '',
          written: it.written_amount != null ? String(it.written_amount) : ''
        }))

      if (isAppend) {
        setPages((prev) => [...prev, { pageNo: nextPageNo, dataUrl: b64 }])
        setActivePageIdx(nextPageNo - 1)
        setLines((prev) => [...prev, ...mappedLines])
        // Carry final totals from the last scanned page if present
        if (toNum(mc.written_subtotal) > 0) setWrittenSubtotal(String(mc.written_subtotal))
        if (toNum(mc.extra_charges_detected) > 0) setExtraCharges(String(mc.extra_charges_detected))
        if (toNum(mc.discount_less_detected) > 0) setDiscountLess(String(mc.discount_less_detected))
        if (toNum(mc.return_less_detected) > 0) setReturnLess(String(mc.return_less_detected))
        if (toNum(mc.written_new_bill_total) > 0) setWrittenNewTotal(String(mc.written_new_bill_total))
        if (toNum(mc.previous_balance_detected) > 0) setPrevBalance(String(mc.previous_balance_detected))
        if (toNum(mc.written_grand_total) > 0) setWrittenGrandTotal(String(mc.written_grand_total))
        if (toNum(mc.cash_paid_detected) > 0) setCashPaid(String(mc.cash_paid_detected))
        if (toNum(mc.online_paid_detected) > 0) setOnlinePaid(String(mc.online_paid_detected))
        if (toNum(mc.written_balance_after_payment) > 0) setWrittenBalanceAfter(String(mc.written_balance_after_payment))
        if (
          toNum(mc.previous_balance_detected) > 0 ||
          toNum(mc.written_grand_total) > 0 ||
          toNum(mc.cash_paid_detected) > 0 ||
          toNum(mc.online_paid_detected) > 0 ||
          toNum(mc.written_balance_after_payment) > 0
        ) {
          setShowAdvancedFields(true)
        }
        addToast?.(`📄 Page ${nextPageNo} add ho gaya — combined hisab check ready!`, 'success')
      } else {
        setPages([{ pageNo: 1, dataUrl: b64 }])
        setActivePageIdx(0)
        setLines(mappedLines)
        setBillMeta({
          billNumber: String(sb.bill_number || '').trim(),
          partyName: String(sb.matched_party_name || sb.party_name_raw || '').trim(),
          notes: String(sb.notes || '').trim()
        })
        setWrittenSubtotal(toNum(mc.written_subtotal) > 0 ? String(mc.written_subtotal) : '')
        setExtraCharges(toNum(mc.extra_charges_detected) > 0 ? String(mc.extra_charges_detected) : '')
        setDiscountLess(toNum(mc.discount_less_detected) > 0 ? String(mc.discount_less_detected) : '')
        setReturnLess(toNum(mc.return_less_detected) > 0 ? String(mc.return_less_detected) : '')
        setWrittenNewTotal(toNum(mc.written_new_bill_total) > 0 ? String(mc.written_new_bill_total) : '')
        setPrevBalance(toNum(mc.previous_balance_detected) > 0 ? String(mc.previous_balance_detected) : '')
        setWrittenGrandTotal(toNum(mc.written_grand_total) > 0 ? String(mc.written_grand_total) : '')
        setCashPaid(toNum(mc.cash_paid_detected) > 0 ? String(mc.cash_paid_detected) : '')
        setOnlinePaid(toNum(mc.online_paid_detected) > 0 ? String(mc.online_paid_detected) : '')
        setWrittenBalanceAfter(toNum(mc.written_balance_after_payment) > 0 ? String(mc.written_balance_after_payment) : '')
        setShowAdvancedFields(
          toNum(mc.previous_balance_detected) > 0 ||
          toNum(mc.written_grand_total) > 0 ||
          toNum(mc.cash_paid_detected) > 0 ||
          toNum(mc.online_paid_detected) > 0 ||
          toNum(mc.written_balance_after_payment) > 0
        )
      }
    } catch (err) {
      const msg = err?.message || 'Bill scan fail ho gaya — dobara try karein'
      setErrorMsg(msg)
      addToast?.(msg, 'error')
    } finally {
      setScanning(false)
    }
  }

  const updateLine = (uid, patch) => {
    setLines((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
  }

  const removeLine = (uid) => {
    setLines((prev) => prev.filter((r) => r.uid !== uid))
  }

  const addBlankLine = () => {
    setLines((prev) => [
      ...prev,
      {
        uid: `hc_${Date.now()}_m_${Math.random().toString(36).slice(2, 5)}`,
        pageNo: pages[activePageIdx]?.pageNo || 1,
        label: `Item ${prev.length + 1}`,
        qty: '',
        rate: '',
        written: ''
      }
    ])
  }

  // Live Formula Verification Engine (100% reactive as user edits any number)
  const calc = useMemo(() => {
    let formulaLinesSum = 0
    let writtenLinesSum = 0
    let totalPieces = 0
    let lineErrorCount = 0
    const issues = []

    const evaluatedLines = lines.map((l, idx) => {
      const qty = toNum(l.qty)
      const rate = toNum(l.rate)
      const written = toNum(l.written)
      const hasFormula = qty > 0 && rate > 0
      const formulaAmt = hasFormula ? round2(qty * rate) : written
      const diff = hasFormula && written > 0 ? round2(formulaAmt - written) : 0
      const isOk = !hasFormula || written === 0 || Math.abs(diff) <= 1

      if (qty > 0) totalPieces += qty
      formulaLinesSum = round2(formulaLinesSum + formulaAmt)
      writtenLinesSum = round2(writtenLinesSum + (written > 0 ? written : formulaAmt))
      if (!isOk) {
        lineErrorCount += 1
        issues.push(
          `Line #${idx + 1} (${l.label || 'Item'}): ${qty} × ${Math.round(rate).toLocaleString('en-US')} = ${fmtRs(formulaAmt)} banta hai, parchi par ${fmtRs(written)} likha hai (Farq: ${diff > 0 ? '+' : ''}${fmtRs(diff)})`
        )
      }
      return { ...l, idx: idx + 1, qtyNum: qty, rateNum: rate, writtenNum: written, hasFormula, formulaAmt, diff, isOk }
    })

    const wSub = toNum(writtenSubtotal)
    const extra = Math.max(0, toNum(extraCharges))
    const disc = Math.max(0, toNum(discountLess))
    const ret = Math.max(0, toNum(returnLess))
    const wNew = toNum(writtenNewTotal)
    const prevBal = toNum(prevBalance)
    const wGrand = toNum(writtenGrandTotal)
    const cash = Math.max(0, toNum(cashPaid))
    const online = Math.max(0, toNum(onlinePaid))
    const wAfter = Math.max(0, toNum(writtenBalanceAfter))

    const linesBase = evaluatedLines.length > 0 ? formulaLinesSum : wSub
    const subtotalDiff = evaluatedLines.length > 0 && wSub > 0 ? round2(formulaLinesSum - wSub) : 0
    if (evaluatedLines.length > 0 && wSub > 0 && Math.abs(subtotalDiff) > 1) {
      issues.push(
        `Subtotal Check: Formula lines ka total ${fmtRs(formulaLinesSum)} banta hai, parchi subtotal ${fmtRs(wSub)} likha hai (Farq: ${subtotalDiff > 0 ? '+' : ''}${fmtRs(subtotalDiff)})`
      )
    }

    const formulaNetBill = round2(linesBase + extra - disc - ret)
    const netBillDiff = wNew > 0 && linesBase > 0 ? round2(formulaNetBill - wNew) : 0
    if (wNew > 0 && linesBase > 0 && Math.abs(netBillDiff) > 1) {
      issues.push(
        `Final Bill Total: Formula se ${fmtRs(formulaNetBill)} banta hai, parchi par ${fmtRs(wNew)} likha hai (Farq: ${netBillDiff > 0 ? '+' : ''}${fmtRs(netBillDiff)})`
      )
    }

    const formulaGrand = prevBal !== 0 ? round2(formulaNetBill + prevBal) : formulaNetBill
    const grandDiff = wGrand > 0 && prevBal !== 0 ? round2(formulaGrand - wGrand) : 0
    if (wGrand > 0 && prevBal !== 0 && Math.abs(grandDiff) > 1) {
      issues.push(
        `Grand Total (with Sabqa P-B): ${fmtRs(formulaNetBill)} + ${fmtRs(prevBal)} = ${fmtRs(formulaGrand)} banta hai, parchi par ${fmtRs(wGrand)} likha hai`
      )
    }

    const paidTotal = round2(cash + online)
    const payableAnchor = prevBal !== 0 && wGrand > 0 ? formulaGrand : formulaNetBill
    const formulaBaqaya = round2(payableAnchor - paidTotal)
    const baqayaDiff = paidTotal > 0 && wAfter > 0 ? round2(formulaBaqaya - wAfter) : 0
    if (paidTotal > 0 && wAfter > 0 && Math.abs(baqayaDiff) > 1) {
      issues.push(
        `Baqaya Check: ${fmtRs(payableAnchor)} − ${fmtRs(paidTotal)} Paid = ${fmtRs(formulaBaqaya)} banta hai, parchi par ${fmtRs(wAfter)} likha hai`
      )
    }

    const hasComparableTotal = formulaNetBill !== 0 || wNew > 0 || evaluatedLines.length > 0
    const allOk = hasComparableTotal && issues.length === 0
    const primaryDiff = Math.abs(netBillDiff) > 1
      ? netBillDiff
      : Math.abs(subtotalDiff) > 1
        ? subtotalDiff
        : Math.abs(grandDiff) > 1
          ? grandDiff
          : baqayaDiff

    return {
      evaluatedLines,
      formulaLinesSum,
      writtenLinesSum,
      totalPieces,
      lineErrorCount,
      wSub,
      extra,
      disc,
      ret,
      wNew,
      prevBal,
      wGrand,
      cash,
      online,
      paidTotal,
      wAfter,
      linesBase,
      subtotalDiff,
      formulaNetBill,
      netBillDiff,
      formulaGrand,
      grandDiff,
      formulaBaqaya,
      baqayaDiff,
      primaryDiff,
      issues,
      allOk,
      hasComparableTotal
    }
  }, [lines, writtenSubtotal, extraCharges, discountLess, returnLess, writtenNewTotal, prevBalance, writtenGrandTotal, cashPaid, onlinePaid, writtenBalanceAfter])

  const handleCopySummary = () => {
    const header = [
      `🧮 *HISAB CHECK (${calc.allOk ? '✅ 100% OK' : `⚠️ ${calc.issues.length} FARQ`})*`,
      billMeta.partyName ? `Party: ${billMeta.partyName}${billMeta.billNumber ? ` (#${billMeta.billNumber})` : ''}` : (billMeta.billNumber ? `Bill #${billMeta.billNumber}` : ''),
      `━━━━━━━━━━━━━━━━━━`
    ].filter(Boolean)

    const body = [
      `Items (${calc.evaluatedLines.length}${calc.totalPieces > 0 ? ` · ${calc.totalPieces} pcs` : ''}): ${fmtRs(calc.formulaLinesSum)}`,
      calc.extra > 0 ? `+ Extra: ${fmtRs(calc.extra)}` : '',
      calc.disc > 0 ? `− Discount/Kassar: ${fmtRs(calc.disc)}` : '',
      calc.ret > 0 ? `− Maal Wapsi (R-B): ${fmtRs(calc.ret)}` : '',
      `✅ *Formula Net Bill: ${fmtRs(calc.formulaNetBill)}*`,
      calc.wNew > 0 ? `📝 Parchi Likha Total: ${fmtRs(calc.wNew)}${Math.abs(calc.netBillDiff) > 1 ? ` (Farq: ${calc.netBillDiff > 0 ? '+' : ''}${fmtRs(calc.netBillDiff)})` : ' (Match ✅)'}` : '',
      calc.prevBal !== 0 ? `+ Sabqa (P-B): ${fmtRs(calc.prevBal)} → Grand: *${fmtRs(calc.formulaGrand)}*` : '',
      calc.paidTotal > 0 ? `− Paid: ${fmtRs(calc.paidTotal)} → Baqaya: *${fmtRs(calc.formulaBaqaya)}*` : '',
      calc.issues.length > 0 ? `\n⚠️ *Issues:*\n${calc.issues.map((m) => `• ${m}`).join('\n')}` : ''
    ].filter(Boolean)

    const text = [...header, ...body].join('\n')
    navigator.clipboard?.writeText(text).then(
      () => addToast?.('📋 Hisab Check summary copy ho gayi!', 'success'),
      () => addToast?.('Copy fail ho gaya', 'error')
    )
  }

  const activePhoto = pages[activePageIdx]?.dataUrl || pages[0]?.dataUrl || ''

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1380,
        background: 'rgba(0,0,0,0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--bg-surface)',
          border: isMobile ? 'none' : '1px solid var(--border-bright)',
          borderRadius: isMobile ? 0 : 'var(--radius-lg)',
          width: '100%',
          maxWidth: isMobile ? '100%' : 1140,
          height: isMobile ? '100dvh' : 'auto',
          maxHeight: isMobile ? '100dvh' : '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.45)'
        }}
      >
        {/* Dual Hidden Pickers (Mandatory Camera + Gallery Parity) */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) handleFileSelected(f)
            e.target.value = ''
          }}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) handleFileSelected(f)
            e.target.value = ''
          }}
        />

        {/* Header */}
        <div
          style={{
            flexShrink: 0,
            padding: isMobile ? 'max(10px, env(safe-area-inset-top)) 12px 10px' : '14px 20px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 900, fontSize: isMobile ? '0.96rem' : '1.08rem', color: 'var(--text-primary)' }}>
                🧮 Hisab Check
              </span>
              <span
                style={{
                  fontSize: '0.67rem',
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 99,
                  background: 'rgba(6,182,212,0.14)',
                  color: '#06b6d4',
                  border: '1px solid rgba(6,182,212,0.34)',
                  whiteSpace: 'nowrap'
                }}
              >
                🚫 Non-Recording · Zero Save
              </span>
            </div>
            {!isMobile && (
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
                Random bill ki photo scan kar ke on-the-spot Qty × Rate, Wapsi (R-B), Discount & Final Total check karein — session ya ledger mein count nahi hoga.
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {hasScan && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={scanning}
                  onClick={() => triggerPick(isMobile ? 'camera' : 'gallery', true)}
                  title="Multi-page bill ka agla page add karein"
                  style={{ fontSize: '0.73rem', fontWeight: 700 }}
                >
                  ➕ Pg {pages.length + 1}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={scanning}
                  onClick={resetAll}
                  style={{ fontSize: '0.73rem', fontWeight: 700, color: '#f59e0b', borderColor: 'rgba(245,158,11,0.4)' }}
                >
                  🔄 Next Bill
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
              style={{ fontWeight: 800 }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: isMobile ? 12 : 18 }}>
          {!hasScan && !scanning ? (
            <div style={{ maxWidth: 480, margin: isMobile ? '18px auto' : '34px auto', textAlign: 'center' }}>
              <div
                style={{
                  width: 64,
                  height: 64,
                  margin: '0 auto 14px',
                  borderRadius: 18,
                  background: 'rgba(6,182,212,0.12)',
                  border: '1px solid rgba(6,182,212,0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '2rem'
                }}
              >
                🧮
              </div>
              <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 900, color: 'var(--text-primary)' }}>
                Instant Bill Calculator & Verifier
              </h3>
              <p style={{ margin: '8px 0 16px', fontSize: '0.82rem', color: 'var(--text-muted)', lineHeight: 1.55 }}>
                Bill par har item ka <strong>Qty × Rate</strong>, <strong>Discount</strong>, <strong>Maal Wapsi (R-B)</strong> aur <strong>Final Total</strong> foran check karein. Koi record, photo ya session save nahi hoga.
              </p>

              {/* Sale / Vendor Bill Context Switch */}
              <div style={{ display: 'inline-flex', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 10, padding: 3, marginBottom: 18 }}>
                {[
                  { id: 'sale', label: '🧾 Shop Sale Bill' },
                  { id: 'purchase', label: '📦 Vendor / Supplier Bill' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setBillType(opt.id)}
                    style={{
                      border: 'none',
                      borderRadius: 8,
                      padding: '6px 12px',
                      fontSize: '0.76rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: billType === opt.id ? 'var(--brand)' : 'transparent',
                      color: billType === opt.id ? '#fff' : 'var(--text-secondary)'
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {errorMsg && (
                <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 10, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: 'var(--red)', fontSize: '0.8rem', fontWeight: 700 }}>
                  ⚠️ {errorMsg}
                </div>
              )}

              {/* Mandatory Dual Camera + Gallery Actions */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => triggerPick('camera', false)}
                  className="btn btn-primary"
                  style={{
                    justifyContent: 'center',
                    padding: '13px 14px',
                    fontSize: '0.88rem',
                    fontWeight: 800,
                    background: '#0891b2',
                    borderColor: '#0891b2',
                    borderRadius: 12
                  }}
                >
                  📷 Camera Scan
                </button>
                <button
                  type="button"
                  onClick={() => triggerPick('gallery', false)}
                  className="btn btn-secondary"
                  style={{
                    justifyContent: 'center',
                    padding: '13px 14px',
                    fontSize: '0.88rem',
                    fontWeight: 800,
                    borderRadius: 12
                  }}
                >
                  🖼️ Choose Photo
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(290px, 37%) 1fr', gap: isMobile ? 12 : 18, alignItems: 'start' }}>
              {/* Left Panel: Local Ephemeral Photo Preview (Never Uploaded) */}
              {activePhoto && (
                <div style={{ position: isMobile ? 'static' : 'sticky', top: 0 }}>
                  {isMobile ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: showMobilePhoto ? 8 : 0, padding: '7px 10px', borderRadius: 10, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                        📄 Bill Photo{pages.length > 1 ? ` (${activePageIdx + 1}/${pages.length})` : ''}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {onPreviewPhoto && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '3px 8px', fontSize: '0.71rem' }}
                            onClick={() => onPreviewPhoto(activePhoto, '🧮 Hisab Check Photo', pages.map((p) => p.dataUrl))}
                          >
                            🔍 Zoom
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '3px 8px', fontSize: '0.71rem' }}
                          onClick={() => setShowMobilePhoto((v) => !v)}
                        >
                          {showMobilePhoto ? '🙈 Hide' : '👁️ View'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {pages.length > 1 && (!isMobile || showMobilePhoto) && (
                    <div style={{ display: 'flex', gap: 5, marginBottom: 6, flexWrap: 'wrap' }}>
                      {pages.map((pg, idx) => (
                        <button
                          key={pg.pageNo}
                          type="button"
                          onClick={() => setActivePageIdx(idx)}
                          style={{
                            padding: '3px 10px',
                            borderRadius: 8,
                            border: `1px solid ${activePageIdx === idx ? '#0891b2' : 'var(--border)'}`,
                            background: activePageIdx === idx ? '#0891b2' : 'var(--bg-elevated)',
                            color: activePageIdx === idx ? '#fff' : 'var(--text-secondary)',
                            fontSize: '0.72rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          Pg {pg.pageNo}
                        </button>
                      ))}
                    </div>
                  )}

                  {(!isMobile || showMobilePhoto) && (
                    <WholesaleZoomableImage
                      src={activePhoto}
                      alt="Bill Check Photo"
                      maxHeight={isMobile ? '36vh' : '68vh'}
                      headerLeft={
                        <span style={{ fontWeight: 700, fontSize: '0.73rem' }}>
                          📄 Page {activePageIdx + 1}/{pages.length} (Local Only)
                        </span>
                      }
                      onOpenFullscreen={onPreviewPhoto ? () => onPreviewPhoto(activePhoto, '🧮 Hisab Check Photo', pages.map((p) => p.dataUrl)) : null}
                    />
                  )}
                </div>
              )}

              {/* Right Panel: Verdict + Editable Formula Breakdown */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {scanning && (
                  <div style={{ padding: 28, textAlign: 'center', borderRadius: 12, background: 'rgba(6,182,212,0.08)', border: '1px solid rgba(6,182,212,0.3)', color: '#06b6d4', fontWeight: 800, fontSize: '0.88rem' }}>
                    🧮 AI bill ki har line aur wapsi calculate kar raha hai...
                  </div>
                )}

                {errorMsg && (
                  <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: 'var(--red)', fontSize: '0.8rem', fontWeight: 700 }}>
                    ⚠️ {errorMsg}
                  </div>
                )}

                {!scanning && hasScan && (
                  <>
                    {/* 1. HERO VERDICT CARD */}
                    <div
                      style={{
                        borderRadius: 14,
                        padding: isMobile ? '13px 14px' : '15px 18px',
                        background: calc.allOk ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.11)',
                        border: `1.5px solid ${calc.allOk ? 'rgba(34,197,94,0.45)' : 'rgba(239,68,68,0.45)'}`
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ fontSize: isMobile ? '1rem' : '1.12rem', fontWeight: 900, color: calc.allOk ? 'var(--green)' : 'var(--red)' }}>
                            {calc.allOk
                              ? '✅ HISAB 100% OK!'
                              : calc.issues.length > 0
                                ? `⚠️ FARQ PAKRA GAYA (${calc.issues.length} ${calc.issues.length === 1 ? 'Issue' : 'Issues'})`
                                : 'ℹ️ Manual Check Required'}
                          </div>
                          {(billMeta.partyName || billMeta.billNumber) && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 2, fontWeight: 600 }}>
                              {billMeta.partyName || ''}{billMeta.billNumber ? `${billMeta.partyName ? ' · ' : ''}Bill #${billMeta.billNumber}` : ''}
                            </div>
                          )}
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '0.67rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                            Formula Net Total
                          </div>
                          <div style={{ fontSize: isMobile ? '1.35rem' : '1.5rem', fontWeight: 900, fontFamily: 'ui-monospace, monospace', fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)', lineHeight: 1.1 }}>
                            {fmtRs(calc.formulaNetBill)}
                          </div>
                          {calc.wNew > 0 && (
                            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: Math.abs(calc.netBillDiff) <= 1 ? 'var(--green)' : 'var(--red)', marginTop: 2 }}>
                              Parchi Likha: {fmtRs(calc.wNew)}
                              {Math.abs(calc.netBillDiff) > 1 ? ` (Farq: ${calc.netBillDiff > 0 ? '+' : ''}${fmtRs(calc.netBillDiff)})` : ' ✓'}
                            </div>
                          )}
                        </div>
                      </div>

                      {calc.issues.length > 0 && (
                        <ul style={{ margin: '10px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.78rem', fontWeight: 700, color: 'var(--red)' }}>
                          {calc.issues.map((msg, i) => (
                            <li key={i}>{msg}</li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {/* 2. FORMULA WATERFALL SUMMARY (Editable Live) */}
                    <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                          📊 Formula Breakdown ({calc.evaluatedLines.length} items{calc.totalPieces > 0 ? ` · ${calc.totalPieces} pcs` : ''})
                        </span>
                        <span style={{ fontSize: '0.74rem', fontWeight: 800, fontFamily: 'ui-monospace, monospace', color: 'var(--text-secondary)' }}>
                          Σ Qty×Rate: {fmtRs(calc.formulaLinesSum)}
                        </span>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)', gap: 8 }}>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.67rem', marginBottom: 3 }}>Parchi Subtotal</label>
                          <input
                            type="number"
                            className="form-input"
                            style={{ padding: '6px 8px', fontSize: '0.8rem', fontWeight: 700 }}
                            placeholder={String(calc.formulaLinesSum || 0)}
                            value={writtenSubtotal}
                            onChange={(e) => setWrittenSubtotal(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.67rem', marginBottom: 3, color: '#0ea5e9' }}>+ Extra / Bilty</label>
                          <input
                            type="number"
                            className="form-input"
                            style={{ padding: '6px 8px', fontSize: '0.8rem', fontWeight: 700 }}
                            placeholder="0"
                            value={extraCharges}
                            onChange={(e) => setExtraCharges(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.67rem', marginBottom: 3, color: '#a855f7' }}>− Discount / Kassar</label>
                          <input
                            type="number"
                            className="form-input"
                            style={{ padding: '6px 8px', fontSize: '0.8rem', fontWeight: 700 }}
                            placeholder="0"
                            value={discountLess}
                            onChange={(e) => setDiscountLess(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.67rem', marginBottom: 3, color: '#f59e0b' }}>− Wapsi / Return</label>
                          <input
                            type="number"
                            className="form-input"
                            style={{ padding: '6px 8px', fontSize: '0.8rem', fontWeight: 700 }}
                            placeholder="0"
                            value={returnLess}
                            onChange={(e) => setReturnLess(e.target.value)}
                          />
                        </div>
                        <div style={isMobile ? { gridColumn: '1 / -1' } : undefined}>
                          <label className="form-label" style={{ fontSize: '0.67rem', marginBottom: 3, color: 'var(--green)' }}>Parchi Likha Final Total</label>
                          <input
                            type="number"
                            className="form-input"
                            style={{
                              padding: '6px 8px',
                              fontSize: '0.84rem',
                              fontWeight: 900,
                              borderColor: calc.wNew > 0 && Math.abs(calc.netBillDiff) > 1 ? 'var(--red)' : undefined
                            }}
                            placeholder="0"
                            value={writtenNewTotal}
                            onChange={(e) => setWrittenNewTotal(e.target.value)}
                          />
                        </div>
                      </div>

                      {/* Optional Sabqa / Cash & Online Payment Cross-Check */}
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowAdvancedFields((v) => !v)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            padding: 0,
                            fontSize: '0.73rem',
                            fontWeight: 800,
                            color: '#06b6d4',
                            cursor: 'pointer'
                          }}
                        >
                          {showAdvancedFields ? '▾ Hide' : '▸ Show'} Sabqa Balance (P-B) & Cash/Online Payment Check
                        </button>

                        {showAdvancedFields && (
                          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)', gap: 8, marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                            <div>
                              <label className="form-label" style={{ fontSize: '0.66rem', marginBottom: 3 }}>+ Sabqa (P-B)</label>
                              <input type="number" className="form-input" style={{ padding: '5px 7px', fontSize: '0.78rem', fontWeight: 700 }} value={prevBalance} onChange={(e) => setPrevBalance(e.target.value)} placeholder="0" />
                            </div>
                            <div>
                              <label className="form-label" style={{ fontSize: '0.66rem', marginBottom: 3 }}>Parchi Grand Total</label>
                              <input type="number" className="form-input" style={{ padding: '5px 7px', fontSize: '0.78rem', fontWeight: 700 }} value={writtenGrandTotal} onChange={(e) => setWrittenGrandTotal(e.target.value)} placeholder={String(calc.formulaGrand)} />
                            </div>
                            <div>
                              <label className="form-label" style={{ fontSize: '0.66rem', marginBottom: 3 }}>− Cash Paid</label>
                              <input type="number" className="form-input" style={{ padding: '5px 7px', fontSize: '0.78rem', fontWeight: 700 }} value={cashPaid} onChange={(e) => setCashPaid(e.target.value)} placeholder="0" />
                            </div>
                            <div>
                              <label className="form-label" style={{ fontSize: '0.66rem', marginBottom: 3 }}>− Online Paid</label>
                              <input type="number" className="form-input" style={{ padding: '5px 7px', fontSize: '0.78rem', fontWeight: 700 }} value={onlinePaid} onChange={(e) => setOnlinePaid(e.target.value)} placeholder="0" />
                            </div>
                            <div style={isMobile ? { gridColumn: '1 / -1' } : undefined}>
                              <label className="form-label" style={{ fontSize: '0.66rem', marginBottom: 3 }}>Parchi Baqaya (Formula: {fmtRs(calc.formulaBaqaya)})</label>
                              <input type="number" className="form-input" style={{ padding: '5px 7px', fontSize: '0.78rem', fontWeight: 800 }} value={writtenBalanceAfter} onChange={(e) => setWrittenBalanceAfter(e.target.value)} placeholder={String(calc.formulaBaqaya)} />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 3. LINE-BY-LINE QTY × RATE FORMULA TABLE */}
                    <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
                      <div style={{ padding: '8px 12px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                          🧾 Line-by-Line Multiply Check ({calc.evaluatedLines.length})
                          {calc.lineErrorCount > 0 && (
                            <span style={{ marginLeft: 8, color: 'var(--red)' }}>· ⚠️ {calc.lineErrorCount} Galat</span>
                          )}
                        </span>
                        <button type="button" className="btn btn-secondary btn-sm" style={{ padding: '3px 8px', fontSize: '0.71rem' }} onClick={addBlankLine}>
                          ➕ Line
                        </button>
                      </div>

                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                          <thead>
                            <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.68rem', textAlign: 'left' }}>
                              <th style={{ padding: '7px 8px', width: 32 }}>#</th>
                              <th style={{ padding: '7px 8px', minWidth: 110 }}>Item</th>
                              <th style={{ padding: '7px 6px', width: 62, textAlign: 'right' }}>Qty</th>
                              <th style={{ padding: '7px 6px', width: 76, textAlign: 'right' }}>Rate</th>
                              <th style={{ padding: '7px 8px', width: 88, textAlign: 'right' }}>Formula</th>
                              <th style={{ padding: '7px 6px', width: 84, textAlign: 'right' }}>Parchi Likha</th>
                              <th style={{ padding: '7px 8px', width: 66, textAlign: 'center' }}>Check</th>
                            </tr>
                          </thead>
                          <tbody>
                            {calc.evaluatedLines.length === 0 ? (
                              <tr>
                                <td colSpan={7} style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>
                                  Koi line item detect nahi hua — "➕ Line" se manual check add kar sakte hain.
                                </td>
                              </tr>
                            ) : (
                              calc.evaluatedLines.map((row) => (
                                <tr
                                  key={row.uid}
                                  onClick={() => {
                                    if (pages.length > 1 && row.pageNo) setActivePageIdx(Math.max(0, row.pageNo - 1))
                                  }}
                                  style={{
                                    borderTop: '1px solid var(--border)',
                                    background: !row.isOk ? 'rgba(239,68,68,0.10)' : 'transparent'
                                  }}
                                >
                                  <td style={{ padding: '6px 8px', fontWeight: 700, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                                    {row.idx}
                                    {pages.length > 1 && (
                                      <span style={{ display: 'block', fontSize: '0.6rem', color: '#06b6d4' }}>P{row.pageNo}</span>
                                    )}
                                  </td>
                                  <td style={{ padding: '5px 6px' }}>
                                    <input
                                      className="form-input"
                                      style={{ padding: '4px 6px', fontSize: '0.75rem' }}
                                      value={row.label}
                                      onChange={(e) => updateLine(row.uid, { label: e.target.value })}
                                    />
                                  </td>
                                  <td style={{ padding: '5px 4px' }}>
                                    <input
                                      type="number"
                                      className="form-input"
                                      style={{ padding: '4px 5px', fontSize: '0.76rem', textAlign: 'right', fontWeight: 700 }}
                                      value={row.qty}
                                      onChange={(e) => updateLine(row.uid, { qty: e.target.value })}
                                    />
                                  </td>
                                  <td style={{ padding: '5px 4px' }}>
                                    <input
                                      type="number"
                                      className="form-input"
                                      style={{ padding: '4px 5px', fontSize: '0.76rem', textAlign: 'right', fontWeight: 700 }}
                                      value={row.rate}
                                      onChange={(e) => updateLine(row.uid, { rate: e.target.value })}
                                    />
                                  </td>
                                  <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, fontFamily: 'ui-monospace, monospace', color: !row.isOk ? 'var(--red)' : 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                                    {Math.round(row.formulaAmt).toLocaleString('en-US')}
                                  </td>
                                  <td style={{ padding: '5px 4px' }}>
                                    <input
                                      type="number"
                                      className="form-input"
                                      style={{
                                        padding: '4px 5px',
                                        fontSize: '0.76rem',
                                        textAlign: 'right',
                                        fontWeight: 700,
                                        borderColor: !row.isOk ? 'var(--red)' : undefined
                                      }}
                                      value={row.written}
                                      onChange={(e) => updateLine(row.uid, { written: e.target.value })}
                                    />
                                  </td>
                                  <td style={{ padding: '5px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                      {row.isOk ? (
                                        <span style={{ color: 'var(--green)', fontWeight: 800, fontSize: '0.78rem' }}>✅</span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={(ev) => {
                                            ev.stopPropagation()
                                            updateLine(row.uid, { written: String(row.formulaAmt) })
                                          }}
                                          title={`Farq ${row.diff > 0 ? '+' : ''}${row.diff} — Click to accept Formula (${row.formulaAmt})`}
                                          style={{
                                            padding: '2px 5px',
                                            borderRadius: 6,
                                            border: '1px solid rgba(239,68,68,0.45)',
                                            background: 'rgba(239,68,68,0.14)',
                                            color: 'var(--red)',
                                            fontSize: '0.66rem',
                                            fontWeight: 800,
                                            cursor: 'pointer'
                                          }}
                                        >
                                          Fix
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation()
                                          removeLine(row.uid)
                                        }}
                                        style={{ border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.72rem', padding: '0 2px' }}
                                        title="Remove line"
                                      >
                                        ✕
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer when Scan Result is Active */}
        {hasScan && !scanning && (
          <div
            style={{
              flexShrink: 0,
              padding: isMobile ? '10px 12px calc(10px + env(safe-area-inset-bottom, 0px))' : '12px 20px',
              background: 'var(--bg-elevated)',
              borderTop: '1px solid var(--border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopySummary} style={{ fontWeight: 700 }}>
                📋 Copy Check
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => triggerPick('camera', true)} style={{ fontWeight: 700 }}>
                📷 + Page {pages.length + 1}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => triggerPick('gallery', true)} style={{ fontWeight: 700 }}>
                🖼️ + Page {pages.length + 1}
              </button>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={resetAll}
              style={{
                background: calc.allOk ? '#16a34a' : '#0891b2',
                borderColor: calc.allOk ? '#16a34a' : '#0891b2',
                fontWeight: 800,
                padding: '7px 14px'
              }}
            >
              {calc.allOk ? '✅ OK — Next Bill Check' : '🔄 Scan Next Bill'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
