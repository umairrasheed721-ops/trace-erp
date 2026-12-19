import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  wsFetch,
  compressImageToBase64
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { WholesaleZoomableImage } from './WholesalePhotoViewer'
import { useIsCompactViewport } from './useCompactViewport'

export default function WholesaleDayBookAiModal({
  selectedDate,
  initialSheet = null,
  parties = [],
  existingSheets = [],
  token,
  addToast,
  onClose,
  onSavedAny,
  onPreviewPhoto
}) {
  const isMobile = useIsCompactViewport(768)
  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const hydratedRef = useRef(false)
  const lastLoadedMsRef = useRef(0)
  const [showMobileTools, setShowMobileTools] = useState(false)
  const [showMobilePhoto, setShowMobilePhoto] = useState(true)
  const localDraftKey = 'trace_ws_ai_draft_daybook'
  const initDraft = useMemo(() => {
    if (initialSheet?.photo_url) return null
    try {
      const raw = localStorage.getItem(localDraftKey)
      return raw ? JSON.parse(raw) : null
    } catch (_) {
      return null
    }
  }, [initialSheet?.photo_url])

  const [scanning, setScanning] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const [allowDuplicateSave, setAllowDuplicateSave] = useState(false)
  const [existingLoadedForDate, setExistingLoadedForDate] = useState('')
  const attachedSheetDatesRef = useRef(new Set())
  const [photoUrl, setPhotoUrl] = useState(() => initialSheet?.photo_url || initDraft?.photoUrl || '')
  // Strictly lock Entry Date to the currently selected Day Book date (never auto-override from AI or stale draft!)
  const [entryDate, setEntryDate] = useState(() => selectedDate)
  useEffect(() => {
    if (selectedDate) setEntryDate(selectedDate)
  }, [selectedDate])
  const activeEntryDate = entryDate || selectedDate
  const [writtenIn, setWrittenIn] = useState(() => Number(initDraft?.writtenIn) || 0)
  const [writtenOut, setWrittenOut] = useState(() => Number(initDraft?.writtenOut) || 0)
  const [crossCheckSummary, setCrossCheckSummary] = useState(() => initDraft?.crossCheckSummary || '')
  const [attachAsSheet, setAttachAsSheet] = useState(!initialSheet)
  const [entries, setEntries] = useState(() => (Array.isArray(initDraft?.entries) ? initDraft.entries : []))
  const [reviewMode, setReviewMode] = useState(() => initDraft?.reviewMode || 'step') // 'step' | 'list'
  const [stepIdx, setStepIdx] = useState(() => Number(initDraft?.stepIdx) || 0)
  const [extraParties, setExtraParties] = useState([])
  const [quickPartyForm, setQuickPartyForm] = useState(null) // { name, party_type, city, phone, saving }
  const allParties = useMemo(() => [...parties, ...extraParties], [parties, extraParties])
  const [errorMsg, setErrorMsg] = useState('')
  const [existingDaybook, setExistingDaybook] = useState([])
  const [existingBills, setExistingBills] = useState([])

  // Live fetch already-saved Day Book entries & Cash Bills for entryDate so duplicates & cross-date drafts are detected accurately!
  const refreshExistingForDate = async (targetDateStr) => {
    const dt = targetDateStr || entryDate || selectedDate
    if (!token || !dt) return
    try {
      const [dbRes, billsRes] = await Promise.all([
        wsFetch(`/daybook?date=${encodeURIComponent(dt)}`, { token }).catch(() => null),
        wsFetch(`/bills?date=${encodeURIComponent(dt)}`, { token }).catch(() => null)
      ])
      setExistingDaybook(Array.isArray(dbRes?.data?.entries) ? dbRes.data.entries : [])
      setExistingBills(Array.isArray(billsRes?.data) ? billsRes.data : [])
      setExistingLoadedForDate(dt)
    } catch (_) {}
  }

  useEffect(() => {
    refreshExistingForDate(entryDate || selectedDate)
  }, [entryDate, selectedDate, token])

  // Smart Date-Aware Saved Check:
  // A row is ONLY locked as "Saved" if it was actually saved onto the CURRENT activeEntryDate!
  // Rows from a previous date (e.g. 08/12) or legacy drafts not found on activeEntryDate (e.g. 18/12) auto-unlock for immediate posting.
  const isRowSavedOnActiveDate = (r) => {
    if (!r || r.status !== 'saved') return false
    if (r.saved_date) return r.saved_date === activeEntryDate
    // Legacy draft without saved_date: verify against actual DB rows on activeEntryDate
    if (existingLoadedForDate !== activeEntryDate) return false
    if (!existingDaybook || existingDaybook.length === 0) return false
    const amt = Number(r.amount) || 0
    const pid = r.party_id ? Number(r.party_id) : 0
    return existingDaybook.some((e) => (
      e.direction === r.direction &&
      Math.abs((Number(e.amount) || 0) - amt) < 0.01 &&
      (pid ? Number(e.party_id) === pid : true)
    ))
  }

  const runScan = async ({ imageBase64 = '', imageUrl = '' }) => {
    setScanning(true)
    setErrorMsg('')
    try {
      const activeTargetDate = entryDate || selectedDate
      const res = await wsFetch('/daybook/ai-scan', {
        method: 'POST',
        token,
        body: imageBase64
          ? { image_base64: imageBase64, entry_date: activeTargetDate }
          : { image_url: imageUrl, entry_date: activeTargetDate }
      })
      const d = res.data || {}
      setPhotoUrl(d.photo_url || imageUrl || '')
      setWrittenIn(Number(d.written_total_in) || 0)
      setWrittenOut(Number(d.written_total_out) || 0)
      setCrossCheckSummary(d.cross_check_summary || '')
      const batchBase = ((existingSheets?.length || 0) + 1) * 1000
      setEntries(
        (d.entries || []).map((e, idx) => {
          const ref = String(e.reference_no || '').trim()
          const crossPartyName = String(e.cross_party_name || '').trim()
          const desc = String(e.description || '').trim()
          let mergedDesc = desc
          if (e.direction === 'out' && crossPartyName) {
            const refTag = ref && ref !== crossPartyName ? `Via ${crossPartyName} (${ref})` : `Via ${crossPartyName}`
            mergedDesc = desc && !desc.toLowerCase().includes(crossPartyName.toLowerCase())
              ? `${refTag} — ${desc}`
              : (desc || refTag)
          } else if (ref && !desc.toLowerCase().includes(ref.toLowerCase())) {
            mergedDesc = desc ? `${ref} — ${desc}` : ref
          }
          return {
            ...e,
            seq_no: batchBase + idx + 1,
            initial_party_id: e.party_id || '',
            learn_alias: !e.party_id && !String(e.party_name_raw || '').includes('—'),
            description: mergedDesc,
            status: 'ready', // 'ready' | 'saving' | 'saved' | 'error'
            error: ''
          }
        })
      )
      if (!imageUrl && d.photo_url) {
        const already = existingSheets.some((s) => s.photo_url === d.photo_url)
        setAttachAsSheet(!already)
      }
      addToast(d.math_summary || '🤖 Day Book page scan complete!', d.math_ok ? 'success' : 'info')
    } catch (err) {
      setErrorMsg(err.message || 'Day Book AI scan fail ho gaya')
      addToast(err.message || 'Day Book AI scan fail ho gaya', 'error')
    } finally {
      setScanning(false)
    }
  }

  useEffect(() => {
    if (initialSheet?.photo_url) {
      hydratedRef.current = true
      runScan({ imageUrl: initialSheet.photo_url })
      return undefined
    }
    lastLoadedMsRef.current = Number(initDraft?.updated_at_ms) || 0
    let cancelled = false
    ;(async () => {
      try {
        const res = await wsFetch('/ai-scan-draft?scope=daybook', { token })
        const remote = res?.data
        if (!cancelled && remote && Array.isArray(remote.entries) && remote.entries.length > 0) {
          const remoteMs = Number(remote.updated_at_ms) || 0
          if (remoteMs > lastLoadedMsRef.current || entries.length === 0) {
            setEntries(remote.entries)
            if (remote.photoUrl) setPhotoUrl(remote.photoUrl)
            setWrittenIn(Number(remote.writtenIn) || 0)
            setWrittenOut(Number(remote.writtenOut) || 0)
            setCrossCheckSummary(remote.crossCheckSummary || '')
            if (remote.reviewMode) setReviewMode(remote.reviewMode)
            if (Number.isFinite(Number(remote.stepIdx))) setStepIdx(Number(remote.stepIdx))
            lastLoadedMsRef.current = remoteMs
          }
        }
      } catch (_) {}
      if (!cancelled) hydratedRef.current = true
    })()
    return () => { cancelled = true }
  }, [initialSheet?.photo_url])

  useEffect(() => {
    if (scanning) return undefined
    if (entries.length === 0 && !photoUrl) return undefined
    const cleanPhoto = photoUrl && !String(photoUrl).startsWith('data:') ? photoUrl : ''
    const draftObj = {
      photoUrl: cleanPhoto,
      writtenIn,
      writtenOut,
      crossCheckSummary,
      entries,
      reviewMode,
      stepIdx,
      updated_at_ms: Date.now()
    }
    try { localStorage.setItem(localDraftKey, JSON.stringify(draftObj)) } catch (_) {}
    if (!hydratedRef.current) return undefined
    const timer = setTimeout(() => {
      wsFetch('/ai-scan-draft', {
        method: 'POST',
        token,
        body: { scope: 'daybook', draft: draftObj }
      }).catch(() => {})
    }, 600)
    return () => clearTimeout(timer)
  }, [entries, photoUrl, writtenIn, writtenOut, crossCheckSummary, reviewMode, stepIdx, scanning, token])

  const handleClearDayBookDraft = async () => {
    if (scanning || savingAll) return
    if (!window.confirm(`Kya aap Day Book AI Scanner ki saved working (${entries.length} entries) clear karna chahte hain?`)) return
    setEntries([])
    setPhotoUrl('')
    setWrittenIn(0)
    setWrittenOut(0)
    setCrossCheckSummary('')
    setStepIdx(0)
    try { localStorage.removeItem(localDraftKey) } catch (_) {}
    try { await wsFetch('/ai-scan-draft?scope=daybook', { method: 'DELETE', token }) } catch (_) {}
    addToast('🧹 Day Book AI working clear ho gayi', 'info')
  }

  const handleFilePick = async (file) => {
    if (!file) return
    try {
      const b64 = await compressImageToBase64(file, 2200, 0.88)
      await runScan({ imageBase64: b64 })
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleUnlearnAlias = async (rawText) => {
    if (!rawText) return
    try {
      await wsFetch('/ai-aliases', {
        method: 'DELETE',
        token,
        body: { raw_text: rawText }
      })
      setEntries((prev) =>
        prev.map((r) =>
          r.party_name_raw === rawText
            ? { ...r, learned_match: false, learn_alias: false }
            : r
        )
      )
      addToast(`🧹 "${rawText}" ki ghalat learned mapping hata di gayi`, 'info')
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const updateEntry = (uid, patch) => {
    setEntries((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
  }

  const removeEntry = (uid) => {
    setEntries((prev) => prev.filter((r) => r.uid !== uid))
  }

  const duplicateEntryRow = (row) => {
    if (!row) return
    const clone = {
      ...row,
      uid: `dbk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      status: 'ready',
      saved_date: '',
      saved_count: 0,
      was_merged: false,
      error: ''
    }
    setEntries((prev) => {
      const idx = prev.findIndex((x) => x.uid === row.uid)
      if (idx < 0) return [...prev, clone]
      return [...prev.slice(0, idx + 1), clone, ...prev.slice(idx + 1)]
    })
    addToast('📋 Duplicate row ban gayi — edit ya Post kar dein!', 'info')
  }

  const addBlankRow = () => {
    setEntries((prev) => [
      ...prev,
      {
        uid: `dbk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        direction: 'in',
        payment_mode: 'cash',
        party_id: '',
        party_name_raw: '',
        matched_party_name: '',
        amount: '',
        reference_no: '',
        description: '',
        status: 'ready',
        saved_date: '',
        error: ''
      }
    ])
  }

  const totals = useMemo(() => {
    let calcIn = 0
    let calcOut = 0
    let readyCount = 0
    let savedCount = 0
    let unlockedFromOtherDateCount = 0
    for (const r of entries) {
      const amt = Number(r.amount) || 0
      if (r.direction === 'out') calcOut += amt
      else calcIn += amt
      const savedHere = isRowSavedOnActiveDate(r)
      if (savedHere) savedCount += 1
      else {
        readyCount += 1
        if (r.status === 'saved') unlockedFromOtherDateCount += 1
      }
    }
    const inMismatch = writtenIn > 0 && Math.abs(calcIn - writtenIn) > 1
    const outMismatch = writtenOut > 0 && Math.abs(calcOut - writtenOut) > 1
    return { calcIn, calcOut, readyCount, savedCount, unlockedFromOtherDateCount, inMismatch, outMismatch }
  }, [entries, writtenIn, writtenOut, activeEntryDate, existingDaybook, existingLoadedForDate])

  const aiLineRankMap = useMemo(() => {
    const map = new Map()
    let inIdx = 0
    let outIdx = 0
    const inTotal = entries.filter((e) => e.direction !== 'out').length
    const outTotal = entries.filter((e) => e.direction === 'out').length
    for (const e of entries) {
      if (e.direction === 'out') {
        outIdx += 1
        map.set(e.uid, { dir: 'OUT', lineNo: outIdx, total: outTotal })
      } else {
        inIdx += 1
        map.set(e.uid, { dir: 'IN', lineNo: inIdx, total: inTotal })
      }
    }
    return map
  }, [entries])

  const ensureSheetAttached = async () => {
    if (!attachAsSheet || !photoUrl) return
    const targetDate = activeEntryDate
    const attachKey = `${targetDate}::${photoUrl}`
    if (attachedSheetDatesRef.current.has(attachKey)) return
    const already = existingSheets.some((s) => s.photo_url === photoUrl && s.sheet_date === targetDate)
    if (already) {
      attachedSheetDatesRef.current.add(attachKey)
      return
    }
    try {
      await wsFetch('/daybook/sheets', {
        method: 'POST',
        token,
        body: {
          sheet_date: targetDate,
          photo_url: photoUrl,
          caption: `AI Scanned Page (${fmtDate(targetDate)})`
        }
      })
      attachedSheetDatesRef.current.add(attachKey)
    } catch (_) { }
  }

  // Live Duplicate Detector: flags rows that ALREADY exist from Bill Scan (auto-posted Bill # payment or Cash Bill) or prior Day Book scan
  const duplicateInfoByUid = useMemo(() => {
    const map = new Map()
    const usedDbIds = new Set()
    const usedCashBillIds = new Set()

    for (const r of entries) {
      if (isRowSavedOnActiveDate(r) || r.direction !== 'in') continue
      if (r.payment_mode !== 'cash' && r.payment_mode !== 'online') continue
      const amt = Number(r.amount) || 0
      const pid = r.party_id ? Number(r.party_id) : 0
      if (amt <= 0 || !pid) continue

      // 1) Check auto-posted Bill payment row in Day Book ("Bill #N — Cash/Online Paid")
      const autoBillMatch = existingDaybook.find((e) => (
        !usedDbIds.has(e.id) &&
        e.direction === 'in' &&
        Number(e.party_id) === pid &&
        Math.abs((Number(e.amount) || 0) - amt) < 0.01 &&
        /^Bill #\d+ — .*Paid/i.test(String(e.description || ''))
      ))
      if (autoBillMatch) {
        usedDbIds.add(autoBillMatch.id)
        const bm = String(autoBillMatch.description || '').match(/^Bill #(\d+)/i)
        map.set(r.uid, {
          type: 'bill_payment',
          label: `🔗 Already in Day Book via Bill #${bm ? bm[1] : ''} (Auto-Merge — Double Entry Nahi Banegi)`
        })
        continue
      }

      // 2) Check exact same saved Day Book row (re-scan protection)
      const sameDbMatch = existingDaybook.find((e) => (
        !usedDbIds.has(e.id) &&
        e.direction === 'in' &&
        e.payment_mode === r.payment_mode &&
        Number(e.party_id) === pid &&
        Math.abs((Number(e.amount) || 0) - amt) < 0.01
      ))
      if (sameDbMatch) {
        usedDbIds.add(sameDbMatch.id)
        map.set(r.uid, {
          type: 'daybook_dup',
          label: `🔗 Already Saved in Day Book (${sameDbMatch.description || fmtRs(amt)}) — Auto-Skip`
        })
        continue
      }

      // 3) Check Cash Sale Bill already settled for this Bill Ref # OR Party + Date + Amount (prevents Ledger double credit!)
      const textBlob = `${String(r.description || '')} ${String(r.reference_no || '')} ${String(r.party_name_raw || '')}`
      const refBillMatch = textBlob.match(/\b(?:Bill\s*#?\s*)?(\d{4,6})\b/i)
      const extractedRefNo = refBillMatch ? refBillMatch[1] : ''
      const cashBillMatch = existingBills.find((b) => {
        if (usedCashBillIds.has(b.id)) return false
        if (b.bill_category !== 'sale' || b.payment_terms !== 'cash' || b.is_void || b.is_hold) return false
        if (extractedRefNo && String(b.bill_number || '').trim() === extractedRefNo && (!b.party_id || Number(b.party_id) === pid)) {
          return true
        }
        if (Number(b.party_id) !== pid) return false
        return (
          Math.abs((Number(b.total_amount) || 0) - amt) < 0.01 ||
          (Number(b.paid_cash) > 0 && Math.abs(Number(b.paid_cash) - amt) < 0.01) ||
          (Number(b.paid_online) > 0 && Math.abs(Number(b.paid_online) - amt) < 0.01) ||
          (Number(b.return_amount) > 0 && Math.abs(((Number(b.total_amount) || 0) - (Number(b.return_amount) || 0)) - amt) < 0.01)
        )
      })
      if (cashBillMatch) {
        usedCashBillIds.add(cashBillMatch.id)
        map.set(r.uid, {
          type: 'cash_bill',
          label: `🛡️ Cash Bill #${cashBillMatch.bill_number} Already Settled — Auto-Skip (Ledger Double Hit Block!)`
        })
      }
    }
    return map
  }, [entries, existingDaybook, existingBills, activeEntryDate, existingLoadedForDate])

  const duplicateCount = duplicateInfoByUid.size

  const handleSaveOne = async (row, silent = false, forceDuplicate = false) => {
    const amt = Number(row.amount)
    if (!Number.isFinite(amt) || amt <= 0) {
      if (!silent) addToast('Valid amount enter karein', 'error')
      return { ok: false, merged: false }
    }
    if (row.payment_mode === 'discount' && !row.party_id) {
      if (!silent) addToast('Kassar / Discount ke liye Party select karein', 'error')
      return { ok: false, merged: false }
    }
    const desc = (row.description || '').trim() || row.party_name_raw || ''
    if (!row.party_id && !desc) {
      if (!silent) addToast('Party ya Description zaroori hai', 'error')
      return { ok: false, merged: false }
    }

    const effectiveForceDup = Boolean(forceDuplicate || allowDuplicateSave)
    updateEntry(row.uid, { status: 'saving', error: '' })
    try {
      const saveRes = await wsFetch('/daybook', {
        method: 'POST',
        token,
        body: {
          entry_date: activeEntryDate,
          direction: row.direction,
          payment_mode: row.payment_mode,
          amount: amt,
          party_id: row.party_id ? Number(row.party_id) : null,
          ai_raw_name: row.learn_alias ? (row.party_name_raw || '').trim() : '',
          seq_no: row.seq_no || 0,
          reference_no: (row.reference_no || '').trim(),
          description: desc,
          from_ai_scan: true,
          force_duplicate: effectiveForceDup
        }
      })
      const wasMerged = Boolean(saveRes?.data?.merged_duplicate)
      const wasCashBillSkip = Boolean(saveRes?.data?.skipped_cash_bill)
      const prevCount = row.saved_date === activeEntryDate ? (Number(row.saved_count) || 1) : 0
      updateEntry(row.uid, {
        status: 'saved',
        saved_date: activeEntryDate,
        saved_count: prevCount + 1,
        error: '',
        was_merged: wasMerged
      })
      if (!silent) {
        addToast(
          wasCashBillSkip
            ? `🛡️ ${fmtRs(amt)} Cash Bill #${saveRes?.data?.matched_bill_number || ''} me pehle se settled hai — Ledger double hit block! (Duplicate Save dabane par force save hoga)`
            : wasMerged
              ? `🔗 ${fmtRs(amt)} existing entry ke sath merge ho gayi (2nd entry ke liye 🔁 Dup Save dabayein)`
              : `✅ ${fmtRs(amt)} → ${fmtDate(activeEntryDate)} Day Book mein post ho gayi!`,
          wasMerged ? 'info' : 'success'
        )
        await refreshExistingForDate(activeEntryDate)
        if (onSavedAny) onSavedAny()
      }
      return { ok: true, merged: wasMerged }
    } catch (err) {
      updateEntry(row.uid, { status: 'error', error: err.message })
      if (!silent) addToast(err.message, 'error')
      return { ok: false, merged: false }
    }
  }

  const handleSaveAll = async (forceRePostAll = false) => {
    const pending = forceRePostAll
      ? entries
      : entries.filter((r) => !isRowSavedOnActiveDate(r))
    if (pending.length === 0) return
    if (forceRePostAll) {
      const ok = window.confirm(
        `Kya aap saari ${pending.length} entries ko ${fmtDate(activeEntryDate)} par DUPLICATE / dobara post karna chahte hain?`
      )
      if (!ok) return
    }
    setSavingAll(true)
    await ensureSheetAttached()
    let savedNew = 0
    let mergedCount = 0
    const useForceDup = Boolean(forceRePostAll || allowDuplicateSave)
    for (const r of pending) {
      const res = await handleSaveOne(r, true, useForceDup)
      if (res?.ok) {
        if (res.merged) mergedCount += 1
        else savedNew += 1
      }
    }
    setSavingAll(false)
    await refreshExistingForDate(activeEntryDate)
    if (savedNew > 0 || mergedCount > 0) {
      const msg = mergedCount > 0
        ? `✅ ${savedNew} Posted (${fmtDate(activeEntryDate)}) • 🔗 ${mergedCount} Auto-Merged`
        : `✅ ${savedNew} Day Book entries ${fmtDate(activeEntryDate)} par post ho gayin!`
      addToast(msg, 'success')
      if (onSavedAny) onSavedAny()
    } else {
      addToast('⚠️ Koi entry post nahi ho saki — rows mein red error check karein (ya date open karein)', 'error')
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1360, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isMobile ? 0 : 14 }}>
      <div style={{ background: 'var(--bg-surface)', border: isMobile ? 'none' : '1px solid var(--border-bright)', borderRadius: isMobile ? 0 : 'var(--radius-lg)', width: '100%', maxWidth: isMobile ? '100%' : 1280, height: isMobile ? '100dvh' : 'auto', maxHeight: isMobile ? '100dvh' : '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Shared Hidden Inputs (Gallery + Direct Camera) */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) handleFilePick(f)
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
            const f = e.target.files?.[0]
            if (f) handleFilePick(f)
            e.target.value = ''
          }}
        />

        {isMobile ? (
          <>
            {/* Compact 1-Line Mobile Top Bar (~48px) */}
            <div style={{ flexShrink: 0, padding: '8px 10px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontWeight: 800, fontSize: '0.86rem', whiteSpace: 'nowrap' }}>🤖 AI Day Book</span>
                {entries.length > 0 ? (
                  <span style={{ fontSize: '0.67rem', fontWeight: 800, padding: '2px 7px', borderRadius: 10, whiteSpace: 'nowrap', background: 'rgba(34,197,94,0.16)', color: 'var(--green)' }}>
                    {totals.savedCount}/{entries.length} Saved
                  </span>
                ) : (
                  <span style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {fmtDate(entryDate)}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => cameraInputRef.current?.click()}
                  disabled={scanning || savingAll}
                  style={{ padding: '5px 8px', fontSize: '0.74rem', background: '#6366f1', borderColor: '#6366f1' }}
                  title="Camera se register photo lein"
                >
                  📷
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={scanning || savingAll}
                  style={{ padding: '5px 8px', fontSize: '0.74rem', background: '#8b5cf6', borderColor: '#8b5cf6' }}
                  title="Gallery se photo select karein"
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
                    borderColor: showMobileTools ? '#8b5cf6' : totals.readyCount > 0 ? 'rgba(34,197,94,0.55)' : undefined,
                    background: showMobileTools ? 'rgba(139,92,246,0.2)' : undefined,
                    color: showMobileTools ? '#c4b5fd' : undefined
                  }}
                  title="Date, Totals, Save All & Tools"
                >
                  ⚙️{totals.readyCount > 0 ? ` ${totals.readyCount}` : ''}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ padding: '5px 9px', fontSize: '0.76rem', fontWeight: 800 }} onClick={onClose}>
                  ✕
                </button>
              </div>
            </div>

            {/* Compact Totals Strip (1 line, swipeable) when entries exist */}
            {entries.length > 0 && (
              <div style={{ flexShrink: 0, padding: '5px 10px', borderBottom: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)', display: 'flex', gap: 10, alignItems: 'center', overflowX: 'auto', flexWrap: 'nowrap', fontSize: '0.72rem' }}>
                <span style={{ flexShrink: 0, fontWeight: 700, color: totals.inMismatch ? 'var(--red)' : 'var(--green)' }}>
                  🟢 IN: {fmtRs(totals.calcIn)}
                </span>
                <span style={{ flexShrink: 0, fontWeight: 700, color: totals.outMismatch ? 'var(--red)' : '#f97316' }}>
                  🔴 OUT: {fmtRs(totals.calcOut)}
                </span>
                {duplicateCount > 0 && (
                  <span style={{ flexShrink: 0, fontWeight: 800, color: '#d97706' }}>🛡️ {duplicateCount} Dup</span>
                )}
              </div>
            )}

            {/* Collapsible Mobile Tools Drawer */}
            {showMobileTools && (
              <div style={{ flexShrink: 0, maxHeight: '46vh', overflowY: 'auto', padding: '10px 12px', background: 'rgba(139,92,246,0.08)', borderBottom: '1px solid var(--border-bright)', display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.74rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700 }}>📅 Entry Date:</span>
                  <input
                    type="date"
                    className="form-input"
                    style={{ padding: '4px 8px', width: 138, fontSize: '0.75rem' }}
                    value={entryDate}
                    onChange={(e) => e.target.value && setEntryDate(e.target.value)}
                  />
                  {entryDate !== selectedDate ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.7rem', padding: '3px 7px', color: '#f59e0b' }}
                      onClick={() => setEntryDate(selectedDate)}
                    >
                      Reset → {fmtDate(selectedDate)}
                    </button>
                  ) : (
                    <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--green)' }}>🔒 Locked</span>
                  )}
                </div>

                {photoUrl && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--text-secondary)' }}>
                    <input type="checkbox" checked={attachAsSheet} onChange={(e) => setAttachAsSheet(e.target.checked)} />
                    <span>Register photo attach karein</span>
                  </label>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 8px', borderRadius: 7, background: allowDuplicateSave ? 'rgba(245,158,11,0.18)' : 'rgba(255,255,255,0.04)', border: `1px solid ${allowDuplicateSave ? 'rgba(245,158,11,0.5)' : 'var(--border)'}`, color: allowDuplicateSave ? '#f59e0b' : 'var(--text-secondary)', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={allowDuplicateSave} onChange={(e) => setAllowDuplicateSave(e.target.checked)} />
                    <span>🔁 Allow Duplicate Save</span>
                  </label>
                  {entries.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => { setShowMobileTools(false); handleSaveAll(totals.readyCount === 0) }}
                      disabled={scanning || savingAll}
                      style={{
                        background: totals.readyCount > 0 ? '#16a34a' : '#d97706',
                        borderColor: totals.readyCount > 0 ? '#16a34a' : '#d97706',
                        fontWeight: 800,
                        fontSize: '0.72rem'
                      }}
                    >
                      {savingAll
                        ? 'Posting...'
                        : totals.readyCount > 0
                          ? `📤 Post All to ${fmtDate(activeEntryDate)} (${totals.readyCount})`
                          : `🔁 Duplicate Post All (${entries.length})`}
                    </button>
                  )}
                  {entries.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.72rem', fontWeight: 700 }}
                      onClick={() => { setReviewMode((m) => (m === 'step' ? 'list' : 'step')); setShowMobileTools(false) }}
                    >
                      {reviewMode === 'step' ? '📋 List View' : '🔍 1-by-1 View'}
                    </button>
                  )}
                  {(entries.length > 0 || photoUrl) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => { setShowMobileTools(false); handleClearDayBookDraft() }}
                      disabled={scanning || savingAll}
                      style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--red)', fontWeight: 700, fontSize: '0.72rem' }}
                    >
                      🗑️ Clear Working
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {/* Desktop Header */}
            <div style={{ flexShrink: 0, padding: '14px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>🤖 AI Day Book Register Scanner (Roznamcha IN / OUT)</span>
                  {(entries.length > 0 || photoUrl) && (
                    <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: 10, background: 'rgba(34,197,94,0.14)', color: 'var(--green)', border: '1px solid rgba(34,197,94,0.35)' }}>
                      💾 Auto-Saved (Refresh-Safe)
                    </span>
                  )}
                </h3>
                <p style={{ margin: 0, marginTop: 2, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Register page ki photo upload karein — AI har Cash/Online IN/OUT, Kharch, aur Party automatically read kar lega.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={scanning || savingAll}
                  style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1' }}
                >
                  {scanning ? '🤖 Scanning Page...' : '📸 Upload / Scan Another Page'}
                </button>
                {entries.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleSaveAll(totals.readyCount === 0)}
                    disabled={scanning || savingAll}
                    style={{
                      background: totals.readyCount > 0 ? '#16a34a' : '#d97706',
                      borderColor: totals.readyCount > 0 ? '#16a34a' : '#d97706',
                      fontWeight: 800
                    }}
                  >
                    {savingAll
                      ? 'Posting...'
                      : totals.readyCount > 0
                        ? `📤 Post All to ${fmtDate(activeEntryDate)} (${totals.readyCount})`
                        : `🔁 Duplicate Post All (${entries.length})`}
                  </button>
                )}
                {(entries.length > 0 || photoUrl) && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleClearDayBookDraft}
                    disabled={scanning || savingAll}
                    style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--red)', fontWeight: 700 }}
                    title="Saved Day Book AI working clear karein"
                  >
                    🗑️ Clear Working
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕ Close</button>
              </div>
            </div>

            {/* Desktop Totals & Date Control Bar */}
            <div style={{ flexShrink: 0, padding: '10px 20px', borderBottom: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', fontSize: '0.79rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>Entry Date:</span>
                <input
                  type="date"
                  className="form-input"
                  style={{ padding: '4px 8px', width: 140 }}
                  value={entryDate}
                  onChange={(e) => e.target.value && setEntryDate(e.target.value)}
                />
                {entryDate !== selectedDate ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.7rem', padding: '2px 7px', color: '#f59e0b' }}
                    onClick={() => setEntryDate(selectedDate)}
                  >
                    ⚠️ Reset to {fmtDate(selectedDate)}
                  </button>
                ) : (
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(34,197,94,0.14)', color: 'var(--green)' }}>
                    🔒 Locked (No AI Date)
                  </span>
                )}
              </div>

              <span style={{ fontWeight: 700, color: totals.inMismatch ? 'var(--red)' : 'var(--green)' }}>
                🟢 IN ({entries.filter((e) => e.direction === 'in').length}): {fmtRs(totals.calcIn)} {writtenIn > 0 ? `(Page Likha: ${fmtRs(writtenIn)})` : ''}
              </span>
              <span style={{ fontWeight: 700, color: totals.outMismatch ? 'var(--red)' : '#f97316' }}>
                🔴 OUT ({entries.filter((e) => e.direction === 'out').length}): {fmtRs(totals.calcOut)} {writtenOut > 0 ? `(Page Likha: ${fmtRs(writtenOut)})` : ''}
              </span>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                📋 {entries.filter((e) => e.party_id).length} Matched • {entries.filter((e) => !e.party_id).length} Walk-in/General
              </span>
              {duplicateCount > 0 && (
                <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 8, background: 'rgba(245,158,11,0.16)', color: '#d97706', border: '1px solid rgba(245,158,11,0.4)' }}>
                  🛡️ {duplicateCount} Already Posted (Auto-Merge / Zero Double Entry)
                </span>
              )}
              {entries.length > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.72rem', padding: '3px 9px', fontWeight: 700 }}
                  onClick={() => setReviewMode((m) => (m === 'step' ? 'list' : 'step'))}
                >
                  {reviewMode === 'step' ? '📋 Switch to List View' : '🔍 Switch to 1-by-1 Review'}
                </button>
              )}

              {photoUrl && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                  <input
                    type="checkbox"
                    checked={attachAsSheet}
                    onChange={(e) => setAttachAsSheet(e.target.checked)}
                  />
                  <span>Register photo attach karein</span>
                </label>
              )}
            </div>
          </>
        )}

        {/* Main Content */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: isMobile ? 10 : 16 }}>
          {!photoUrl && !scanning && entries.length === 0 ? (
            <div style={{ padding: isMobile ? '32px 14px' : 54, textAlign: 'center', color: 'var(--text-muted)' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: 10 }}>📖</div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)' }}>
                Day Book Register Page ki Photo Upload Karein
              </div>
              <p style={{ fontSize: '0.82rem', maxWidth: 460, margin: '8px auto 18px' }}>
                Handwritten Day Book page par likhi saari Cash IN, Online IN, Party Payments aur Shop Expenses AI automatically list bana kar verify kar dega.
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
                  🖼️ {isMobile ? 'Choose from Gallery' : 'Choose Register Page Photo'}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : (photoUrl ? 'minmax(260px, 34%) 1fr' : '1fr'), gap: isMobile ? 10 : 16, alignItems: 'start' }}>
              {photoUrl && (
                <div style={{ position: isMobile ? 'static' : 'sticky', top: 0 }}>
                  {isMobile && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.74rem', color: 'var(--text-secondary)' }}>📖 Register Photo</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {onPreviewPhoto && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '3px 8px', fontSize: '0.72rem' }}
                            onClick={() => onPreviewPhoto(photoUrl, `Day Book Page — ${fmtDate(entryDate)}`)}
                          >
                            🔍 Fullscreen
                          </button>
                        )}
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
                      src={photoUrl}
                      alt="Register Page"
                      maxHeight={isMobile ? '32vh' : '68vh'}
                      headerLeft={<span style={{ fontWeight: 700, fontSize: '0.73rem' }}>📖 Register Page</span>}
                      onOpenFullscreen={onPreviewPhoto ? () => onPreviewPhoto(photoUrl, `Day Book Page — ${fmtDate(entryDate)}`) : null}
                    />
                  )}
                </div>
              )}

              <div>
                {scanning && (
                  <div style={{ padding: 30, textAlign: 'center', color: '#818cf8', fontWeight: 700 }}>
                    🤖 Gemini AI register ki entries parh raha hai...
                  </div>
                )}
                {errorMsg && (
                  <div style={{ padding: 12, marginBottom: 10, borderRadius: 8, background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontSize: '0.82rem', fontWeight: 700 }}>
                    ❌ {errorMsg}
                  </div>
                )}

                {!scanning && totals.unlockedFromOtherDateCount > 0 && (
                  <div style={{
                    padding: '9px 12px',
                    marginBottom: 10,
                    borderRadius: 9,
                    background: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.4)',
                    color: '#d97706',
                    fontSize: '0.77rem',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap'
                  }}>
                    <span>
                      📌 {totals.unlockedFromOtherDateCount} entries abhi <strong>{fmtDate(activeEntryDate)}</strong> par post nahi huin (purane draft se auto-unlock kar di gayi hain).
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={savingAll}
                      onClick={() => handleSaveAll(false)}
                      style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 800, fontSize: '0.74rem' }}
                    >
                      {savingAll ? 'Posting...' : `📤 Post All to ${fmtDate(activeEntryDate)} (${totals.readyCount})`}
                    </button>
                  </div>
                )}

                {!scanning && reviewMode === 'step' && entries.length > 0 && (() => {
                  const safeIdx = Math.min(stepIdx, Math.max(0, entries.length - 1))
                  const row = entries[safeIdx]
                  if (!row) return null
                  const isSaved = isRowSavedOnActiveDate(row)
                  const isSaving = row.status === 'saving'
                  return (
                    <div style={{ border: '1px solid var(--border-bright)', borderRadius: 12, padding: 16, background: 'var(--bg-surface)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>
                            🔍 Entry {safeIdx + 1} of {entries.length}
                          </span>
                          {aiLineRankMap.get(row.uid) && (
                            <span style={{
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: 6,
                              background: row.direction === 'out' ? 'rgba(239,68,68,0.14)' : 'rgba(34,197,94,0.14)',
                              color: row.direction === 'out' ? 'var(--red)' : 'var(--green)'
                            }}>
                              {row.direction === 'out' ? '🔴 OUT' : '🟢 IN'} Line #{aiLineRankMap.get(row.uid).lineNo} / {aiLineRankMap.get(row.uid).total}
                            </span>
                          )}
                          {isSaved && <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--green)', background: 'rgba(34,197,94,0.12)', padding: '2px 8px', borderRadius: 6 }}>✅ Saved</span>}
                          {row.status === 'error' && <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--red)' }}>⚠️ {row.error}</span>}
                          {crossCheckSummary && (
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#6366f1', background: 'rgba(99,102,241,0.1)', padding: '2px 8px', borderRadius: 6 }}>
                              {crossCheckSummary}
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={safeIdx === 0} onClick={() => setStepIdx((i) => Math.max(0, i - 1))}>⬅️ Prev</button>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={safeIdx >= entries.length - 1} onClick={() => setStepIdx((i) => Math.min(entries.length - 1, i + 1))}>Next ➡️</button>
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.72rem' }}>IN / OUT</label>
                          <select className="form-select" value={row.direction} disabled={isSaved} onChange={(e) => updateEntry(row.uid, { direction: e.target.value })}>
                            <option value="in">🟢 IN</option>
                            <option value="out">🔴 OUT</option>
                          </select>
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.72rem' }}>Mode</label>
                          <select className="form-select" value={row.payment_mode} disabled={isSaved} onChange={(e) => updateEntry(row.uid, { payment_mode: e.target.value })}>
                            <option value="cash">💵 Cash</option>
                            <option value="online">🏦 Online</option>
                            <option value="discount">🏷️ Kassar</option>
                          </select>
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.72rem' }}>Amount (Rs)</label>
                          <input type="number" className="form-input" value={row.amount} disabled={isSaved} onChange={(e) => updateEntry(row.uid, { amount: e.target.value })} style={{ fontWeight: 700 }} />
                        </div>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.72rem' }}>
                            {row.direction === 'out' ? 'Lagwaya By / Ref (صفحہ)' : 'Reference / Account (صفحہ)'}
                          </label>
                          <input className="form-input" value={row.reference_no || ''} disabled={isSaved} placeholder={row.direction === 'out' ? 'e.g. Brand Hub, Smoke, 4567' : 'e.g. MA, H, MR, RDF'} onChange={(e) => updateEntry(row.uid, { reference_no: e.target.value })} />
                          {row.direction === 'out' && (row.cross_party_name || row.cross_party_name_raw) && (
                            <div style={{ marginTop: 4, fontSize: '0.7rem', fontWeight: 700, color: '#0ea5e9' }}>
                              👤 Lagwaya by: {row.cross_party_name || row.cross_party_name_raw}
                            </div>
                          )}
                        </div>
                        {duplicateInfoByUid.get(row.uid) && !isSaved && (
                          <div style={{
                            gridColumn: '1 / -1',
                            padding: '7px 10px',
                            borderRadius: 8,
                            fontSize: '0.75rem',
                            fontWeight: 800,
                            background: 'rgba(245,158,11,0.14)',
                            color: '#d97706',
                            border: '1px solid rgba(245,158,11,0.42)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            flexWrap: 'wrap'
                          }}>
                            <span>{duplicateInfoByUid.get(row.uid).label}</span>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              style={{ fontSize: '0.68rem', padding: '2px 7px' }}
                              disabled={isSaving}
                              onClick={async () => {
                                await ensureSheetAttached()
                                await handleSaveOne(row, false, true)
                              }}
                            >
                              + Force Save 2nd Entry
                            </button>
                          </div>
                        )}
                        {row.bill_sync_badge && (
                          <div style={{
                            gridColumn: '1 / -1',
                            padding: '6px 10px',
                            borderRadius: 8,
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            background: 'rgba(14,165,233,0.12)',
                            color: '#0ea5e9',
                            border: '1px solid rgba(14,165,233,0.35)'
                          }}>
                            {row.bill_sync_badge}
                          </div>
                        )}
                        {row.cross_check && (
                          <div style={{
                            gridColumn: '1 / -1',
                            padding: '6px 10px',
                            borderRadius: 8,
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            background: row.cross_check.status === 'matched'
                              ? 'rgba(34,197,94,0.12)'
                              : row.cross_check.status === 'amount_mismatch'
                                ? 'rgba(239,68,68,0.12)'
                                : 'rgba(245,158,11,0.12)',
                            color: row.cross_check.status === 'matched'
                              ? 'var(--green)'
                              : row.cross_check.status === 'amount_mismatch'
                                ? 'var(--red)'
                                : '#d97706',
                            border: `1px solid ${row.cross_check.status === 'matched' ? 'rgba(34,197,94,0.3)' : row.cross_check.status === 'amount_mismatch' ? 'rgba(239,68,68,0.3)' : 'rgba(245,158,11,0.3)'}`
                          }}>
                            {row.cross_check.label}
                          </div>
                        )}
                        <div style={{ gridColumn: '1 / -1' }}>
                          <label className="form-label" style={{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>Party / Walk-in</span>
                              {row.party_name_raw && (
                                <span style={{ color: row.party_id ? 'var(--green)' : '#f59e0b' }}>
                                  Read: "{row.party_name_raw}"
                                </span>
                              )}
                              {row.learned_match && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#818cf8', fontWeight: 800 }}>
                                  🧠 Learned
                                  {!isSaved && (
                                    <button
                                      type="button"
                                      title="Is learned Urdu mapping ko delete karein"
                                      onClick={() => handleUnlearnAlias(row.party_name_raw)}
                                      style={{
                                        border: '1px solid rgba(239,68,68,0.35)',
                                        background: 'rgba(239,68,68,0.1)',
                                        color: 'var(--red)',
                                        borderRadius: 4,
                                        padding: '0 5px',
                                        fontSize: '0.65rem',
                                        cursor: 'pointer',
                                        fontWeight: 700
                                      }}
                                    >
                                      ✕ Unlearn
                                    </button>
                                  )}
                                </span>
                              )}
                              {!isSaved && row.party_id && row.party_name_raw && !row.learned_match && !row.party_name_raw.includes('—') && (
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.68rem', color: 'var(--text-muted)', cursor: 'pointer', fontWeight: 600 }}>
                                  <input
                                    type="checkbox"
                                    checked={Boolean(row.learn_alias)}
                                    onChange={(e) => updateEntry(row.uid, { learn_alias: e.target.checked })}
                                  />
                                  🧠 Learn Urdu
                                </label>
                              )}
                            </span>
                            {!isSaved && !row.party_id && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ fontSize: '0.68rem', padding: '2px 8px', color: '#818cf8', borderColor: 'rgba(129,140,248,0.4)' }}
                                onClick={() => setQuickPartyForm({
                                  name: row.party_name_raw || '',
                                  party_type: row.direction === 'out' ? 'vendor' : 'customer',
                                  city: '',
                                  phone: '',
                                  saving: false
                                })}
                              >
                                ➕ Register "{row.party_name_raw || 'New Party'}"
                              </button>
                            )}
                          </label>
                          <WholesalePartySearchSelect
                            parties={allParties}
                            value={row.party_id || ''}
                            prioritizeTypes={row.direction === 'out' ? ['vendor', 'both'] : ['customer', 'both']}
                            disabled={isSaved}
                            emptyLabel="— Walk-in / Shop Kharch —"
                            onChange={(val) => updateEntry(row.uid, { party_id: val ? Number(val) : null })}
                          />
                          {quickPartyForm && !isSaved && (
                            <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: 'var(--bg-elevated)', border: '1px solid rgba(129,140,248,0.35)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, alignItems: 'end' }}>
                              <div>
                                <label className="form-label" style={{ fontSize: '0.68rem' }}>Party Name *</label>
                                <input className="form-input" value={quickPartyForm.name} onChange={(e) => setQuickPartyForm({ ...quickPartyForm, name: e.target.value })} />
                              </div>
                              <div>
                                <label className="form-label" style={{ fontSize: '0.68rem' }}>Type</label>
                                <select className="form-select" value={quickPartyForm.party_type} onChange={(e) => setQuickPartyForm({ ...quickPartyForm, party_type: e.target.value })}>
                                  <option value="customer">Credit Customer</option>
                                  <option value="cash_customer">Cash Customer</option>
                                  <option value="vendor">Vendor / Supplier</option>
                                </select>
                              </div>
                              <div>
                                <label className="form-label" style={{ fontSize: '0.68rem' }}>City</label>
                                <input className="form-input" placeholder="Optional" value={quickPartyForm.city} onChange={(e) => setQuickPartyForm({ ...quickPartyForm, city: e.target.value })} />
                              </div>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  disabled={quickPartyForm.saving || !quickPartyForm.name.trim()}
                                  onClick={async () => {
                                    setQuickPartyForm((f) => ({ ...f, saving: true }))
                                    try {
                                      const res = await wsFetch('/parties', {
                                        method: 'POST',
                                        token,
                                        body: {
                                          name: quickPartyForm.name.trim(),
                                          party_type: quickPartyForm.party_type,
                                          city: quickPartyForm.city.trim(),
                                          phone: quickPartyForm.phone.trim(),
                                          opening_balance: 0,
                                          confirm_zero_balance: true,
                                          ai_raw_name: (row.party_name_raw || '').trim()
                                        }
                                      })
                                      const created = res.data
                                      if (created?.id) {
                                        setExtraParties((prev) => [...prev, created])
                                        updateEntry(row.uid, { party_id: created.id })
                                        addToast(`✅ "${created.name}" register ho gayi`, 'success')
                                      }
                                      setQuickPartyForm(null)
                                    } catch (err) {
                                      addToast(err.message, 'error')
                                      setQuickPartyForm((f) => ({ ...f, saving: false }))
                                    }
                                  }}
                                >
                                  {quickPartyForm.saving ? '...' : '✅ Save'}
                                </button>
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickPartyForm(null)}>✕</button>
                              </div>
                            </div>
                          )}
                        </div>
                        <div style={{ gridColumn: '1 / -1' }}>
                          <label className="form-label" style={{ fontSize: '0.72rem' }}>Description / Ref</label>
                          <input className="form-input" value={row.description || ''} disabled={isSaved} placeholder="Note / Expense / Ref" onChange={(e) => updateEntry(row.uid, { description: e.target.value })} />
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ color: 'var(--red)' }}
                            disabled={isSaved || isSaving}
                            onClick={() => {
                              removeEntry(row.uid)
                              setStepIdx((i) => Math.max(0, Math.min(i, entries.length - 2)))
                            }}
                          >
                            🗑️ Remove
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={isSaving}
                            onClick={() => duplicateEntryRow(row)}
                            title="Is entry ki ek aur editable copy row banayein"
                          >
                            📋 Clone Row
                          </button>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={safeIdx >= entries.length - 1}
                            onClick={() => setStepIdx((i) => Math.min(entries.length - 1, i + 1))}
                          >
                            ⏭️ Skip / Next
                          </button>
                          {isSaved ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ background: '#d97706', borderColor: '#d97706', fontWeight: 700 }}
                              disabled={isSaving}
                              onClick={async () => {
                                await ensureSheetAttached()
                                await handleSaveOne(row, false, true)
                              }}
                            >
                              {isSaving ? 'Saving...' : '🔁 Duplicate Save Again'}
                            </button>
                          ) : (
                            <>
                              {(duplicateInfoByUid.get(row.uid) || allowDuplicateSave) && (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  style={{ background: '#d97706', borderColor: '#d97706', fontWeight: 700 }}
                                  disabled={isSaving}
                                  onClick={async () => {
                                    await ensureSheetAttached()
                                    await handleSaveOne(row, false, true)
                                    if (safeIdx < entries.length - 1) setStepIdx(safeIdx + 1)
                                  }}
                                >
                                  {isSaving ? '...' : '🔁 Force Dup Save'}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
                                disabled={isSaving}
                                onClick={async () => {
                                  await ensureSheetAttached()
                                  await handleSaveOne(row)
                                  if (safeIdx < entries.length - 1) setStepIdx(safeIdx + 1)
                                }}
                              >
                                {isSaving ? 'Posting...' : `📤 Post & Next ➡️`}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })()}

                {!scanning && (reviewMode === 'list' || entries.length === 0) && (
                  <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                    <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                      <thead>
                        <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.7rem', textAlign: 'left' }}>
                          <th style={{ padding: '8px 8px', width: 56 }}>#</th>
                          <th style={{ padding: '8px 8px', width: 92 }}>IN / OUT</th>
                          <th style={{ padding: '8px 8px', width: 105 }}>Mode</th>
                          <th style={{ padding: '8px 8px', minWidth: 185 }}>Party / Walk-in</th>
                          <th style={{ padding: '8px 8px', width: 105, textAlign: 'right' }}>Amount (Rs)</th>
                          <th style={{ padding: '8px 8px', minWidth: 150 }}>Description / Ref</th>
                          <th style={{ padding: '8px 8px', textAlign: 'right', width: 165 }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entries.map((r, rIdx) => {
                          const isSaved = isRowSavedOnActiveDate(r)
                          const isSaving = r.status === 'saving'
                          const lr = aiLineRankMap.get(r.uid)
                          const dupHit = duplicateInfoByUid.get(r.uid)
                          return (
                            <tr
                              key={r.uid}
                              style={{
                                borderTop: '1px solid var(--border)',
                                background: isSaved ? 'rgba(34,197,94,0.06)' : r.status === 'error' ? 'rgba(239,68,68,0.06)' : 'transparent',
                                opacity: isSaved ? 0.72 : 1
                              }}
                            >
                              <td style={{ padding: '6px 8px', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                                <div style={{ fontWeight: 800, fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{rIdx + 1}</div>
                                {lr && lr.lineNo !== rIdx + 1 && (
                                  <div style={{ fontSize: '0.63rem', fontWeight: 700, color: lr.dir === 'IN' ? 'var(--green)' : 'var(--red)' }}>
                                    {lr.dir} #{lr.lineNo}
                                  </div>
                                )}
                              </td>
                              <td style={{ padding: '6px 8px', verticalAlign: 'top' }}>
                                <select
                                  className="form-select"
                                  style={{
                                    padding: '4px 6px', fontSize: '0.74rem', fontWeight: 700,
                                    color: r.direction === 'in' ? 'var(--green)' : 'var(--red)'
                                  }}
                                  value={r.direction}
                                  disabled={isSaved || isSaving}
                                  onChange={(e) => updateEntry(r.uid, { direction: e.target.value })}
                                >
                                  <option value="in">🟢 IN</option>
                                  <option value="out">🔴 OUT</option>
                                </select>
                              </td>
                              <td style={{ padding: '6px 8px', verticalAlign: 'top' }}>
                                <select
                                  className="form-select"
                                  style={{ padding: '4px 6px', fontSize: '0.74rem' }}
                                  value={r.payment_mode}
                                  disabled={isSaved || isSaving}
                                  onChange={(e) => updateEntry(r.uid, { payment_mode: e.target.value })}
                                >
                                  <option value="cash">💵 Cash</option>
                                  <option value="online">🏦 Online</option>
                                  <option value="discount">🏷️ Kassar</option>
                                </select>
                              </td>
                              <td style={{ padding: '6px 8px', verticalAlign: 'top' }}>
                                <WholesalePartySearchSelect
                                  parties={allParties}
                                  value={r.party_id || ''}
                                  prioritizeTypes={r.direction === 'out' ? ['vendor', 'both'] : ['customer', 'both']}
                                  disabled={isSaved || isSaving}
                                  compact
                                  emptyLabel="— Walk-in / Shop Kharch —"
                                  onChange={(val) => updateEntry(r.uid, { party_id: val })}
                                />
                                {r.party_name_raw && (
                                  <div style={{ fontSize: '0.67rem', color: r.party_id ? 'var(--green)' : '#f59e0b', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <span>Read: "{r.party_name_raw}"</span>
                                    {r.learned_match && (
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#818cf8', fontWeight: 800 }}>
                                        🧠 Learned
                                        {!isSaved && (
                                          <button
                                            type="button"
                                            title="Unlearn wrong mapping"
                                            onClick={() => handleUnlearnAlias(r.party_name_raw)}
                                            style={{
                                              border: 'none',
                                              background: 'rgba(239,68,68,0.14)',
                                              color: 'var(--red)',
                                              borderRadius: 4,
                                              padding: '0 4px',
                                              fontSize: '0.63rem',
                                              cursor: 'pointer',
                                              fontWeight: 800
                                            }}
                                          >
                                            ✕
                                          </button>
                                        )}
                                      </span>
                                    )}
                                    {!isSaved && r.party_id && !r.learned_match && !r.party_name_raw.includes('—') && (
                                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--text-muted)', cursor: 'pointer', fontWeight: 600 }}>
                                        <input
                                          type="checkbox"
                                          checked={Boolean(r.learn_alias)}
                                          onChange={(e) => updateEntry(r.uid, { learn_alias: e.target.checked })}
                                        />
                                        Learn
                                      </label>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td style={{ padding: '6px 8px', verticalAlign: 'top' }}>
                                <input
                                  type="number"
                                  min="1"
                                  step="any"
                                  className="form-input"
                                  style={{ padding: '4px 6px', fontSize: '0.8rem', fontWeight: 800, textAlign: 'right' }}
                                  value={r.amount}
                                  disabled={isSaved || isSaving}
                                  onChange={(e) => updateEntry(r.uid, { amount: e.target.value })}
                                />
                              </td>
                              <td style={{ padding: '6px 8px', verticalAlign: 'top' }}>
                                <input
                                  className="form-input"
                                  style={{ padding: '4px 6px', fontSize: '0.75rem' }}
                                  placeholder="Note / Expense / Ref"
                                  value={r.description}
                                  disabled={isSaved || isSaving}
                                  onChange={(e) => updateEntry(r.uid, { description: e.target.value })}
                                />
                                {r.direction === 'out' && (r.cross_party_name || r.cross_party_name_raw) && (
                                  <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#0ea5e9', marginTop: 2 }}>
                                    👤 Lagwaya: {r.cross_party_name || r.cross_party_name_raw}
                                  </div>
                                )}
                                {duplicateInfoByUid.get(r.uid) && !isSaved && (
                                  <div style={{ fontSize: '0.67rem', fontWeight: 800, color: '#d97706', marginTop: 2 }}>
                                    {duplicateInfoByUid.get(r.uid).label}
                                  </div>
                                )}
                                {r.bill_sync_badge && (
                                  <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#0ea5e9', marginTop: 2 }}>
                                    {r.bill_sync_badge}
                                  </div>
                                )}
                                {r.cross_check && (
                                  <div style={{
                                    fontSize: '0.67rem',
                                    fontWeight: 700,
                                    marginTop: 2,
                                    color: r.cross_check.status === 'matched' ? 'var(--green)' : r.cross_check.status === 'amount_mismatch' ? 'var(--red)' : '#d97706'
                                  }}>
                                    {r.cross_check.label}
                                  </div>
                                )}
                                {r.error && (
                                  <div style={{ color: 'var(--red)', fontSize: '0.68rem', fontWeight: 700, marginTop: 2 }}>{r.error}</div>
                                )}
                              </td>
                              <td style={{ padding: '6px 8px', textAlign: 'right', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                                {isSaved ? (
                                  <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', alignItems: 'center' }}>
                                    <span style={{ color: 'var(--green)', fontWeight: 800, fontSize: '0.72rem' }}>
                                      ✅ Saved{Number(r.saved_count) > 1 ? ` ×${r.saved_count}` : ''}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: '2px 6px', fontSize: '0.67rem', borderColor: 'rgba(245,158,11,0.45)', color: '#d97706', fontWeight: 700 }}
                                      disabled={isSaving}
                                      title="Same entry dobara (duplicate) post karein"
                                      onClick={async () => {
                                        await ensureSheetAttached()
                                        await handleSaveOne(r, false, true)
                                      }}
                                    >
                                      {isSaving ? '...' : '🔁 Again'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: '2px 5px', fontSize: '0.67rem' }}
                                      disabled={isSaving}
                                      title="Row ki duplicate copy banayein"
                                      onClick={() => duplicateEntryRow(r)}
                                    >
                                      📋
                                    </button>
                                  </div>
                                ) : (
                                  <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      style={{ padding: '3px 7px', fontSize: '0.7rem', background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
                                      disabled={isSaving}
                                      title={`${fmtDate(activeEntryDate)} par Post karein`}
                                      onClick={async () => {
                                        await ensureSheetAttached()
                                        await handleSaveOne(r)
                                      }}
                                    >
                                      {isSaving ? '...' : '📤 Post'}
                                    </button>
                                    {dupHit && (
                                      <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        style={{ padding: '3px 6px', fontSize: '0.67rem', background: '#d97706', borderColor: '#d97706', fontWeight: 700 }}
                                        disabled={isSaving}
                                        title="Duplicate guard override kar ke 2nd entry save karein"
                                        onClick={async () => {
                                          await ensureSheetAttached()
                                          await handleSaveOne(r, false, true)
                                        }}
                                      >
                                        🔁 Dup
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: '3px 5px', fontSize: '0.68rem' }}
                                      disabled={isSaving}
                                      title="Duplicate row banayein"
                                      onClick={() => duplicateEntryRow(r)}
                                    >
                                      📋
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: '3px 6px', fontSize: '0.7rem' }}
                                      disabled={isSaving}
                                      onClick={() => removeEntry(r.uid)}
                                    >
                                      ✕
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    </div>
                    <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={addBlankRow}>
                        ➕ Add Entry Row
                      </button>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        Posted ({fmtDate(activeEntryDate)}): <strong style={{ color: 'var(--green)' }}>{totals.savedCount}</strong> / {entries.length}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Desktop Action Footer (Always visible in BOTH List & 1-by-1 views) */}
        {!isMobile && !scanning && entries.length > 0 && (
          <div style={{
            flexShrink: 0,
            padding: '10px 20px',
            background: 'var(--bg-elevated)',
            borderTop: '1px solid var(--border-bright)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={addBlankRow} disabled={savingAll}>
                ➕ Add Entry Row
              </button>
              <label style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 8,
                cursor: 'pointer',
                fontSize: '0.76rem',
                fontWeight: 700,
                background: allowDuplicateSave ? 'rgba(245,158,11,0.16)' : 'rgba(255,255,255,0.03)',
                border: `1px solid ${allowDuplicateSave ? 'rgba(245,158,11,0.5)' : 'var(--border)'}`,
                color: allowDuplicateSave ? '#d97706' : 'var(--text-secondary)'
              }}>
                <input
                  type="checkbox"
                  checked={allowDuplicateSave}
                  onChange={(e) => setAllowDuplicateSave(e.target.checked)}
                />
                <span>🔁 Allow Duplicate Save</span>
              </label>
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                Target: <strong style={{ color: 'var(--text-primary)' }}>{fmtDate(activeEntryDate)}</strong> • Posted: <strong style={{ color: 'var(--green)' }}>{totals.savedCount}</strong> / {entries.length}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {totals.readyCount > 0 ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSaveAll(false)}
                  disabled={savingAll}
                  style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 800, padding: '7px 16px', fontSize: '0.82rem' }}
                >
                  {savingAll ? 'Posting...' : `📤 Post All to ${fmtDate(activeEntryDate)} (${totals.readyCount})`}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSaveAll(true)}
                  disabled={savingAll}
                  style={{ background: '#d97706', borderColor: '#d97706', fontWeight: 800, padding: '7px 14px', fontSize: '0.8rem' }}
                >
                  {savingAll ? 'Posting...' : `🔁 Duplicate Post All to ${fmtDate(activeEntryDate)} (${entries.length})`}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Sticky Thumb-Friendly Mobile Bottom Bar (Works in BOTH 1-by-1 AND List View!) */}
        {isMobile && !scanning && entries.length > 0 && (() => {
          const safeIdx = Math.min(stepIdx, Math.max(0, entries.length - 1))
          const row = entries[safeIdx]
          const isSaved = row ? isRowSavedOnActiveDate(row) : false
          const isSaving = row?.status === 'saving'
          return (
            <div style={{
              flexShrink: 0,
              padding: '7px 10px calc(8px + env(safe-area-inset-bottom, 0px))',
              background: 'var(--bg-elevated)',
              borderTop: '1px solid var(--border-bright)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}>
              {/* Row 1: Allow Duplicate Toggle + Always-Visible Post All to Target Date */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <label style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 7px',
                  borderRadius: 7,
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  background: allowDuplicateSave ? 'rgba(245,158,11,0.18)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${allowDuplicateSave ? 'rgba(245,158,11,0.5)' : 'var(--border)'}`,
                  color: allowDuplicateSave ? '#f59e0b' : 'var(--text-secondary)',
                  whiteSpace: 'nowrap'
                }}>
                  <input
                    type="checkbox"
                    checked={allowDuplicateSave}
                    onChange={(e) => setAllowDuplicateSave(e.target.checked)}
                  />
                  <span>🔁 Dup Save</span>
                </label>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingAll}
                  onClick={() => handleSaveAll(totals.readyCount === 0)}
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    padding: '6px 8px',
                    fontSize: '0.75rem',
                    fontWeight: 800,
                    background: totals.readyCount > 0 ? '#16a34a' : '#d97706',
                    borderColor: totals.readyCount > 0 ? '#16a34a' : '#d97706'
                  }}
                >
                  {savingAll
                    ? 'Posting...'
                    : totals.readyCount > 0
                      ? `📤 Post All → ${fmtDate(activeEntryDate)} (${totals.readyCount})`
                      : `🔁 Duplicate Post All (${entries.length})`}
                </button>
              </div>

              {/* Row 2 (1-by-1 mode only): Prev | Post & Next / Duplicate Save Again | Next */}
              {reviewMode === 'step' && row && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '8px 11px', fontWeight: 800 }}
                    disabled={safeIdx === 0}
                    onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                  >
                    ◀️
                  </button>
                  {isSaved ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ flex: 1, padding: '8px 10px', background: '#d97706', borderColor: '#d97706', fontWeight: 800, fontSize: '0.8rem', justifyContent: 'center' }}
                      disabled={isSaving}
                      onClick={async () => {
                        await ensureSheetAttached()
                        await handleSaveOne(row, false, true)
                      }}
                    >
                      {isSaving ? 'Saving...' : `✅ Saved • 🔁 Save Duplicate (${safeIdx + 1}/${entries.length})`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ flex: 1, padding: '8px 10px', background: '#16a34a', borderColor: '#16a34a', fontWeight: 800, fontSize: '0.8rem', justifyContent: 'center' }}
                      disabled={isSaving}
                      onClick={async () => {
                        await ensureSheetAttached()
                        await handleSaveOne(row)
                        if (safeIdx < entries.length - 1) setStepIdx(safeIdx + 1)
                      }}
                    >
                      {isSaving ? 'Posting...' : (safeIdx < entries.length - 1 ? `📤 Post & Next (${safeIdx + 1}/${entries.length})` : '📤 Post Entry')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '8px 11px', fontWeight: 800 }}
                    disabled={safeIdx >= entries.length - 1}
                    onClick={() => setStepIdx((i) => Math.min(entries.length - 1, i + 1))}
                  >
                    ▶️
                  </button>
                </div>
              )}
            </div>
          )
        })()}
      </div>
    </div>
  )
}
