import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useApp } from '../../context/AppContext'
import {
  fmtDate,
  fmtRs,
  todayPktDate,
  wsFetch,
  uploadCompressedPhoto
} from './wholesaleHelpers'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

export default function WholesaleCrossSlipsModal({
  selectedDate,
  token,
  addToast,
  isSuperAdmin = false,
  promptBanner = '',
  onClose,
  onSaved = null,
  onVerified = null,
  onReopenDay = null,
  onPreviewPhoto = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const [loading, setLoading] = useState(true)
  const [data, setData] = useState(null)
  const [busyKey, setBusyKey] = useState('')
  const [reopening, setReopening] = useState(false)
  const [verifying, setVerifying] = useState(false)

  // Active target for Ctrl+V paste: { type: 'pair', pairId } | { type: 'suggested', idx } | null
  const [pasteTarget, setPasteTarget] = useState(null)
  const [dragHoverKey, setDragHoverKey] = useState('')

  // Manual pair builder state
  const [manualInId, setManualInId] = useState('')
  const [manualOutId, setManualOutId] = useState('')
  const [manualNotes, setManualNotes] = useState('')

  // WhatsApp count verification state
  const [waCountInput, setWaCountInput] = useState('')
  const [showOverride, setShowOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')

  // Hidden file inputs for per-card upload (Desktop multi-file + Mobile Camera/Gallery)
  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const uploadTargetRef = useRef(null)

  const cardBg = isDark ? '#19191b' : '#ffffff'
  const surfaceBg = isDark ? '#141415' : '#f8fafc'
  const elevBg = isDark ? '#232325' : '#f1f5f9'
  const borderCol = isDark ? 'rgba(237,237,237,0.12)' : 'rgba(15,23,42,0.12)'
  const inkPrimary = isDark ? '#ededed' : '#0f172a'
  const inkSecondary = isDark ? '#a1a1a6' : '#475569'
  const inkMuted = isDark ? '#85858b' : '#64748b'
  const accentBlue = isDark ? '#60a5fa' : '#2563eb'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semRed = isDark ? '#f26b6b' : '#dc2626'
  const fontMono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

  const loadData = useCallback(async (silent = false) => {
    if (!selectedDate) return
    if (!silent) setLoading(true)
    try {
      const res = await wsFetch(`/daybook/cross-slips?date=${encodeURIComponent(selectedDate)}`, { token })
      const payload = res.data || null
      setData(payload)
      if (payload?.check?.expected_wa_slip_count !== null && payload?.check?.expected_wa_slip_count !== undefined) {
        setWaCountInput(String(payload.check.expected_wa_slip_count))
      }
      if (payload?.check?.override_reason) {
        setOverrideReason(payload.check.override_reason)
      }
      // Auto-select first sensible paste target on desktop
      if (payload && !payload.is_closed) {
        const pairMissingSlip = (payload.pairs || []).find((p) => (p.slip_photos || []).length === 0)
        if (pairMissingSlip) {
          setPasteTarget((prev) => prev || { type: 'pair', pairId: pairMissingSlip.id })
        } else if ((payload.suggested_pairs || []).length > 0) {
          setPasteTarget((prev) => prev || { type: 'suggested', key: `${payload.suggested_pairs[0].in_entry.id}-${payload.suggested_pairs[0].out_entry.id}` })
        }
      }
    } catch (err) {
      addToast?.(err.message || 'Cross Slips data load nahi ho saka', 'error')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [selectedDate, token, addToast])

  useEffect(() => {
    loadData()
  }, [loadData])

  const isClosed = Boolean(data?.is_closed)
  const canReopen = isSuperAdmin || selectedDate >= todayPktDate()
  const pairs = data?.pairs || []
  const suggestedPairs = data?.suggested_pairs || []
  const unpairedIn = data?.unpaired_in || []
  const unpairedOut = data?.unpaired_out || []
  const check = data?.check || {
    attached_slip_count: 0,
    expected_wa_slip_count: null,
    paired_count: 0,
    status: 'pending',
    is_verified: false
  }

  const uploadFilesArray = useCallback(async (files, labelHint = 'cross_slip') => {
    const imageFiles = Array.from(files || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (imageFiles.length === 0) {
      addToast?.('Sirf valid image / screenshot files attach karein', 'warning')
      return []
    }
    const urls = []
    for (let i = 0; i < imageFiles.length; i += 1) {
      const f = imageFiles[i]
      const cleanHint = String(labelHint || 'cross_slip').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)
      const url = await uploadCompressedPhoto(f, {
        token,
        prefix: 'cross_slip',
        billDate: selectedDate,
        fileName: `Cross_${cleanHint}_${Date.now()}_${i + 1}.jpg`
      })
      if (url) urls.push(url)
    }
    return urls
  }, [token, selectedDate, addToast])

  const handleSavePairWithPhotos = useCallback(async ({ pairId = null, inEntryId, outEntryId, existingPhotos = [], files = [], notes = '', labelHint = '' }) => {
    if (isClosed) {
      addToast?.('Date closed hai — pehle Reopen karein', 'warning')
      return
    }
    const key = pairId ? `pair-${pairId}` : `sug-${inEntryId}-${outEntryId}`
    setBusyKey(key)
    try {
      let addedUrls = []
      if (files && files.length > 0) {
        addedUrls = await uploadFilesArray(files, labelHint)
        if (addedUrls.length === 0) {
          setBusyKey('')
          return
        }
      }
      const nextPhotos = Array.from(new Set([...(existingPhotos || []), ...addedUrls]))
      const endpoint = pairId ? `/daybook/cross-slips/pair/${pairId}` : '/daybook/cross-slips/pair'
      const method = pairId ? 'PUT' : 'POST'
      const res = await wsFetch(endpoint, {
        method,
        token,
        body: {
          entry_date: selectedDate,
          in_entry_id: inEntryId,
          out_entry_id: outEntryId,
          slip_photos: nextPhotos,
          notes
        }
      })
      if (res.data) {
        setData(res.data)
        if (res.data.pair_id && !pairId) {
          setPasteTarget({ type: 'pair', pairId: res.data.pair_id })
        }
      }
      onSaved?.()
      addToast?.(
        addedUrls.length > 0
          ? `✅ ${addedUrls.length} slip${addedUrls.length > 1 ? 's' : ''} attach aur Customer + Vendor dono ledgers par sync ho gayi!`
          : '🔗 Cross Pair link ho gaya — ab slip paste ya upload karein!',
        'success'
      )
    } catch (err) {
      addToast?.(err.message || 'Cross pair save nahi ho saka', 'error')
    } finally {
      setBusyKey('')
    }
  }, [isClosed, uploadFilesArray, token, selectedDate, onSaved, addToast])

  const handleRemoveSingleSlip = async (pair, urlToRemove) => {
    if (isClosed) return
    const nextPhotos = (pair.slip_photos || []).filter((u) => u !== urlToRemove)
    setBusyKey(`pair-${pair.id}`)
    try {
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'PUT',
        token,
        body: {
          slip_photos: nextPhotos,
          notes: pair.notes || ''
        }
      })
      if (res.data) setData(res.data)
      onSaved?.()
      addToast?.('🗑️ Slip remove aur dono ledgers update ho gaye', 'info')
    } catch (err) {
      addToast?.(err.message || 'Slip remove nahi ho saki', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleUnpair = async (pair) => {
    if (isClosed) return
    if (!window.confirm(`Kya aap "${pair.in_entry?.display_label}" ↔ "${pair.out_entry?.display_label}" ko unpair karna chahte hain? Is se dono ledgers se synced slip hat jaye gi.`)) {
      return
    }
    setBusyKey(`pair-${pair.id}`)
    try {
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'DELETE',
        token
      })
      if (res.data) setData(res.data)
      if (pasteTarget?.type === 'pair' && pasteTarget.pairId === pair.id) {
        setPasteTarget(null)
      }
      onSaved?.()
      addToast?.('🔓 Cross pair unpair ho gaya', 'info')
    } catch (err) {
      addToast?.(err.message || 'Unpair nahi ho saka', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleManualPairSubmit = async (e) => {
    e.preventDefault()
    if (!manualInId || !manualOutId) {
      addToast?.('Pehle Online IN (Customer/Bill) aur Online OUT (Vendor) dono select karein', 'warning')
      return
    }
    await handleSavePairWithPhotos({
      inEntryId: Number(manualInId),
      outEntryId: Number(manualOutId),
      existingPhotos: [],
      files: [],
      notes: manualNotes.trim()
    })
    setManualInId('')
    setManualOutId('')
    setManualNotes('')
  }

  // Global Ctrl+V / Cmd+V listener while modal is open (paste slip straight from WhatsApp Desktop/Web!)
  useEffect(() => {
    if (isClosed) return undefined
    const onPaste = (e) => {
      const items = e.clipboardData?.items
      if (!items || items.length === 0) return
      const pastedImages = []
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].type && items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile()
          if (f) pastedImages.push(f)
        }
      }
      if (pastedImages.length === 0) return
      e.preventDefault()

      // Resolve target: explicit pasteTarget -> first pair without slip -> first suggested pair -> first pair
      let resolved = pasteTarget
      if (resolved?.type === 'pair' && !pairs.some((p) => p.id === resolved.pairId)) {
        resolved = null
      }
      if (resolved?.type === 'suggested' && !suggestedPairs.some((s) => `${s.in_entry.id}-${s.out_entry.id}` === resolved.key)) {
        resolved = null
      }
      if (!resolved) {
        const emptyPair = pairs.find((p) => (p.slip_photos || []).length === 0)
        if (emptyPair) resolved = { type: 'pair', pairId: emptyPair.id }
        else if (suggestedPairs.length > 0) resolved = { type: 'suggested', key: `${suggestedPairs[0].in_entry.id}-${suggestedPairs[0].out_entry.id}` }
        else if (pairs.length > 0) resolved = { type: 'pair', pairId: pairs[0].id }
      }

      if (!resolved) {
        addToast?.('Pehle neeche Manual Pair ya Suggested Pair select karein, phir Ctrl+V se slip paste karein', 'warning')
        return
      }

      if (resolved.type === 'pair') {
        const targetPair = pairs.find((p) => p.id === resolved.pairId)
        if (!targetPair) return
        handleSavePairWithPhotos({
          pairId: targetPair.id,
          inEntryId: targetPair.in_entry_id,
          outEntryId: targetPair.out_entry_id,
          existingPhotos: targetPair.slip_photos || [],
          files: pastedImages,
          notes: targetPair.notes || '',
          labelHint: `${targetPair.in_entry?.display_label || 'IN'}_to_${targetPair.out_entry?.display_label || 'OUT'}`
        })
      } else if (resolved.type === 'suggested') {
        const targetSug = suggestedPairs.find((s) => `${s.in_entry.id}-${s.out_entry.id}` === resolved.key)
        if (!targetSug) return
        handleSavePairWithPhotos({
          inEntryId: targetSug.in_entry.id,
          outEntryId: targetSug.out_entry.id,
          existingPhotos: [],
          files: pastedImages,
          notes: '',
          labelHint: `${targetSug.in_entry?.display_label || 'IN'}_to_${targetSug.out_entry?.display_label || 'OUT'}`
        })
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [isClosed, pasteTarget, pairs, suggestedPairs, handleSavePairWithPhotos, addToast])

  const triggerFilePicker = (target, useCamera = false) => {
    if (isClosed) return
    uploadTargetRef.current = target
    const ref = useCamera ? cameraInputRef : fileInputRef
    if (ref.current) {
      ref.current.value = ''
      ref.current.click()
    }
  }

  const handleHiddenFileChange = (e) => {
    const files = e.target.files
    const target = uploadTargetRef.current
    if (!files || files.length === 0 || !target) return
    if (target.type === 'pair') {
      const pair = pairs.find((p) => p.id === target.pairId)
      if (!pair) return
      handleSavePairWithPhotos({
        pairId: pair.id,
        inEntryId: pair.in_entry_id,
        outEntryId: pair.out_entry_id,
        existingPhotos: pair.slip_photos || [],
        files,
        notes: pair.notes || '',
        labelHint: `${pair.in_entry?.display_label || 'IN'}_to_${pair.out_entry?.display_label || 'OUT'}`
      })
    } else if (target.type === 'suggested') {
      handleSavePairWithPhotos({
        inEntryId: target.inEntryId,
        outEntryId: target.outEntryId,
        existingPhotos: [],
        files,
        notes: '',
        labelHint: target.labelHint || 'cross_slip'
      })
    }
  }

  const handleDropOnCard = (e, target) => {
    e.preventDefault()
    setDragHoverKey('')
    if (isClosed) return
    const files = e.dataTransfer?.files
    if (!files || files.length === 0) return
    if (target.type === 'pair') {
      const pair = pairs.find((p) => p.id === target.pairId)
      if (!pair) return
      handleSavePairWithPhotos({
        pairId: pair.id,
        inEntryId: pair.in_entry_id,
        outEntryId: pair.out_entry_id,
        existingPhotos: pair.slip_photos || [],
        files,
        notes: pair.notes || '',
        labelHint: `${pair.in_entry?.display_label || 'IN'}_to_${pair.out_entry?.display_label || 'OUT'}`
      })
    } else if (target.type === 'suggested') {
      handleSavePairWithPhotos({
        inEntryId: target.inEntryId,
        outEntryId: target.outEntryId,
        existingPhotos: [],
        files,
        notes: '',
        labelHint: target.labelHint || 'cross_slip'
      })
    }
  }

  const handleReopen = async () => {
    if (!canReopen || reopening) return
    setReopening(true)
    try {
      if (onReopenDay) {
        const ok = await onReopenDay(selectedDate)
        if (ok !== false) await loadData(true)
      } else {
        await wsFetch('/day-close/reopen', { method: 'POST', token, body: { date: selectedDate } })
        addToast?.(`🔓 ${fmtDate(selectedDate)} reopen ho gaya hai`, 'success')
        onSaved?.()
        await loadData(true)
      }
    } catch (err) {
      addToast?.(err.message || 'Day reopen nahi ho saka', 'error')
    } finally {
      setReopening(false)
    }
  }

  const parsedWaCount = waCountInput === '' ? null : Number(waCountInput)
  const isCountValidInt = parsedWaCount !== null && Number.isInteger(parsedWaCount) && parsedWaCount >= 0
  const isCountMatched = isCountValidInt && parsedWaCount === Number(check.attached_slip_count || 0)

  const handleVerifyCount = async (useOverride = false) => {
    if (isClosed) return
    if (!isCountValidInt) {
      addToast?.('WhatsApp group ki total cross slips count enter karein (0 ya zyada)', 'warning')
      return
    }
    if (useOverride && overrideReason.trim().length < 3) {
      addToast?.('Super Admin Override ke liye kam az kam 3 characters ka reason likhein', 'warning')
      return
    }
    setVerifying(true)
    try {
      const res = await wsFetch('/daybook/cross-slips/verify-count', {
        method: 'POST',
        token,
        body: {
          entry_date: selectedDate,
          expected_wa_slip_count: parsedWaCount,
          override_reason: useOverride ? overrideReason.trim() : ''
        }
      })
      if (res.data) setData(res.data)
      onSaved?.()
      onVerified?.(res.data)
      addToast?.(res.message || '✅ Cross Slips verified!', 'success')
    } catch (err) {
      addToast?.(err.message || 'Cross slips verify nahi ho sakein', 'error')
      await loadData(true)
    } finally {
      setVerifying(false)
    }
  }

  const selectedManualIn = unpairedIn.find((r) => String(r.id) === String(manualInId))
  const selectedManualOut = unpairedOut.find((r) => String(r.id) === String(manualOutId))
  const manualAmountDiff = selectedManualIn && selectedManualOut
    ? Math.abs((Number(selectedManualIn.amount) || 0) - (Number(selectedManualOut.amount) || 0))
    : 0

  const statusMeta = check.status === 'verified'
    ? { label: `Verified (${check.attached_slip_count}/${check.expected_wa_slip_count})`, color: semGreen, bg: isDark ? 'rgba(76,195,138,0.14)' : 'rgba(22,163,74,0.1)' }
    : check.status === 'override'
      ? { label: `Override (${check.attached_slip_count}/${check.expected_wa_slip_count ?? '?'})`, color: semAmber, bg: isDark ? 'rgba(245,158,11,0.14)' : 'rgba(180,83,9,0.1)' }
      : check.status === 'mismatch'
        ? { label: `Mismatch (${check.attached_slip_count}/${check.expected_wa_slip_count})`, color: semRed, bg: isDark ? 'rgba(242,107,107,0.14)' : 'rgba(220,38,38,0.1)' }
        : { label: `Pending (${check.attached_slip_count} attached)`, color: semAmber, bg: isDark ? 'rgba(245,158,11,0.14)' : 'rgba(180,83,9,0.1)' }

  const btnStyle = (variant = 'default') => {
    const base = {
      height: isMobile ? 36 : 32,
      padding: isMobile ? '0 12px' : '0 11px',
      borderRadius: 8,
      fontSize: 12,
      fontWeight: 700,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      border: `1px solid ${borderCol}`,
      background: elevBg,
      color: inkPrimary
    }
    if (variant === 'primary') return { ...base, background: accentBlue, borderColor: accentBlue, color: '#ffffff' }
    if (variant === 'green') return { ...base, background: semGreen, borderColor: semGreen, color: '#ffffff' }
    if (variant === 'amber') return { ...base, background: semAmber, borderColor: semAmber, color: '#ffffff' }
    if (variant === 'danger') return { ...base, background: isDark ? 'rgba(242,107,107,0.14)' : '#fef2f2', borderColor: isDark ? 'rgba(242,107,107,0.35)' : '#fecaca', color: semRed }
    return base
  }

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.() }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(2, 6, 23, 0.68)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: isMobile ? 'flex-end' : 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
    >
      {/* Hidden multi-file & mobile camera inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={handleHiddenFileChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={handleHiddenFileChange}
      />

      <div
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 940,
          height: isMobile ? '94dvh' : 'auto',
          maxHeight: isMobile ? '94dvh' : '90vh',
          background: cardBg,
          color: inkPrimary,
          borderRadius: isMobile ? '16px 16px 0 0' : 14,
          border: `1px solid ${borderCol}`,
          boxShadow: '0 24px 64px rgba(0,0,0,0.42)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: isMobile ? '14px 14px 12px' : '15px 20px',
            borderBottom: `1px solid ${borderCol}`,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <UiIcon name="link" size={18} color={accentBlue} />
              <span style={{ fontSize: isMobile ? 15 : 17, fontWeight: 800 }}>
                Cross Slips Verification
              </span>
              <span style={{
                fontSize: 12, fontWeight: 700, fontFamily: fontMono,
                padding: '2px 8px', borderRadius: 6,
                background: elevBg, border: `1px solid ${borderCol}`, color: inkSecondary
              }}>
                {fmtDate(selectedDate)}
              </span>
              <span style={{
                fontSize: 11.5, fontWeight: 800,
                padding: '3px 9px', borderRadius: 999,
                background: statusMeta.bg, color: statusMeta.color,
                border: `1px solid ${statusMeta.color}44`
              }}>
                {statusMeta.label}
              </span>
            </div>
            <div style={{ fontSize: 12, color: inkSecondary, marginTop: 4 }}>
              Customer Online IN ↔ Vendor Online OUT ko link karein aur WhatsApp slips attach karein — dono Khata ledgers par auto-sync hoga.
              {!isMobile && !isClosed && (
                <span style={{ marginLeft: 6, color: accentBlue, fontWeight: 600 }}>
                  Tip: Kisi bhi card par click karein aur WhatsApp se Ctrl+V paste karein!
                </span>
              )}
            </div>
          </div>

          <button type="button" onClick={onClose} style={{ ...btnStyle('default'), width: 32, padding: 0 }} title="Close">
            <UiIcon name="x" size={16} />
          </button>
        </div>

        {/* Optional Gate Prompt Banner (when opened from End Session / Close Day block) */}
        {promptBanner && (
          <div style={{
            padding: '10px 18px',
            background: isDark ? 'rgba(245,158,11,0.14)' : '#fffbeb',
            borderBottom: `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fde68a'}`,
            color: isDark ? '#fcd34d' : '#92400e',
            fontSize: 12.5,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}>
            <UiIcon name="alert" size={16} />
            <span>{promptBanner}</span>
          </div>
        )}

        {/* Closed Date Banner + Inline Reopen */}
        {isClosed && (
          <div style={{
            padding: '11px 18px',
            background: isDark ? 'rgba(239,68,68,0.12)' : '#fef2f2',
            borderBottom: `1px solid ${isDark ? 'rgba(239,68,68,0.3)' : '#fecaca'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: semRed }}>
              <UiIcon name="lock" size={15} />
              <span>Yeh date CLOSED hai — View Mode active hai. Slip add/edit karne ke liye pehle Day Reopen karein.</span>
            </div>
            {canReopen && (
              <button
                type="button"
                disabled={reopening}
                onClick={handleReopen}
                style={btnStyle('amber')}
              >
                <UiIcon name="unlock" size={14} />
                {reopening ? 'Reopening...' : 'Reopen Day to Edit Slips'}
              </button>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div style={{
          flex: 1,
          overflowY: 'auto',
          padding: isMobile ? 12 : 18,
          background: surfaceBg,
          display: 'flex',
          flexDirection: 'column',
          gap: 14
        }}>
          {loading ? (
            <div style={{ padding: 36, textAlign: 'center', color: inkMuted, fontSize: 13 }}>
              Cross Slips data load ho raha hai...
            </div>
          ) : (
            <>
              {/* Compact Summary Strip */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                gap: 8
              }}>
                {[
                  { label: 'Linked Pairs', val: pairs.length, color: accentBlue },
                  { label: 'Attached Slips', val: check.attached_slip_count || 0, color: semGreen },
                  { label: 'Auto-Suggested', val: suggestedPairs.length, color: semAmber },
                  { label: 'Unpaired Online', val: `${unpairedIn.length} IN / ${unpairedOut.length} OUT`, color: inkSecondary }
                ].map((k) => (
                  <div key={k.label} style={{
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: cardBg,
                    border: `1px solid ${borderCol}`
                  }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: inkMuted, textTransform: 'uppercase' }}>{k.label}</div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: k.color, fontFamily: fontMono, marginTop: 2 }}>{k.val}</div>
                  </div>
                ))}
              </div>

              {/* Section 1: Auto-Suggested Cross Pairs */}
              {suggestedPairs.length > 0 && !isClosed && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 800, color: semAmber, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <UiIcon name="sparkles" size={14} />
                      Auto-Suggested Cross Pairs ({suggestedPairs.length})
                    </span>
                    <span style={{ fontSize: 11, color: inkMuted }}>Amount + Reference match par suggest kiye gaye</span>
                  </div>

                  {suggestedPairs.map((sug) => {
                    const sugKey = `${sug.in_entry.id}-${sug.out_entry.id}`
                    const isPasteActive = pasteTarget?.type === 'suggested' && pasteTarget.key === sugKey
                    const isHover = dragHoverKey === `sug-${sugKey}`
                    const isBusy = busyKey === `sug-${sugKey}`
                    const hint = `${sug.in_entry.display_label}_to_${sug.out_entry.display_label}`

                    return (
                      <div
                        key={sugKey}
                        onClick={() => setPasteTarget({ type: 'suggested', key: sugKey })}
                        onDragOver={(e) => { e.preventDefault(); setDragHoverKey(`sug-${sugKey}`) }}
                        onDragLeave={() => setDragHoverKey('')}
                        onDrop={(e) => handleDropOnCard(e, { type: 'suggested', inEntryId: sug.in_entry.id, outEntryId: sug.out_entry.id, labelHint: hint })}
                        style={{
                          padding: isMobile ? 12 : 14,
                          borderRadius: 11,
                          background: cardBg,
                          border: isHover
                            ? `2px dashed ${accentBlue}`
                            : isPasteActive
                              ? `2px solid ${accentBlue}`
                              : `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fcd34d'}`,
                          cursor: 'pointer'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{
                              fontSize: 11, fontWeight: 800, padding: '2px 7px', borderRadius: 6,
                              background: sug.confidence === 'high' ? `${semGreen}20` : `${semAmber}20`,
                              color: sug.confidence === 'high' ? semGreen : semAmber
                            }}>
                              {sug.reasons?.join(' • ') || 'Suggested Match'}
                            </span>
                            <span style={{ fontSize: 14, fontWeight: 800, fontFamily: fontMono, color: inkPrimary }}>
                              {fmtRs(sug.in_entry.amount)}
                            </span>
                          </div>
                          {!isMobile && isPasteActive && (
                            <span style={{ fontSize: 11, fontWeight: 700, color: accentBlue }}>
                              Ctrl+V Ready (Slip Paste Karein)
                            </span>
                          )}
                        </div>

                        {/* Pair Flow Visual */}
                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: isMobile ? '1fr' : '1fr auto 1fr',
                          gap: 8,
                          alignItems: 'center',
                          marginBottom: 10
                        }}>
                          <div style={{ padding: '8px 10px', borderRadius: 8, background: elevBg, border: `1px solid ${borderCol}` }}>
                            <div style={{ fontSize: 10, fontWeight: 800, color: semGreen, textTransform: 'uppercase' }}>
                              IN • {sug.in_entry.is_cash_bill_ref ? 'Cash Bill #' : 'Customer'}
                            </div>
                            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 2 }}>{sug.in_entry.display_label}</div>
                            {(sug.in_entry.reference_no || sug.in_entry.description) && (
                              <div style={{ fontSize: 11, color: inkMuted, marginTop: 2 }}>
                                {[sug.in_entry.reference_no && `Ref: ${sug.in_entry.reference_no}`, sug.in_entry.party_name && sug.in_entry.description].filter(Boolean).join(' • ')}
                              </div>
                            )}
                          </div>

                          <div style={{ textAlign: 'center', color: accentBlue, fontWeight: 800, fontSize: 14 }}>
                            {isMobile ? '↓ Direct Transfer ↓' : '→'}
                          </div>

                          <div style={{ padding: '8px 10px', borderRadius: 8, background: elevBg, border: `1px solid ${borderCol}` }}>
                            <div style={{ fontSize: 10, fontWeight: 800, color: semRed, textTransform: 'uppercase' }}>
                              OUT • Vendor / Party
                            </div>
                            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 2 }}>{sug.out_entry.display_label}</div>
                            {(sug.out_entry.reference_no || sug.out_entry.description) && (
                              <div style={{ fontSize: 11, color: inkMuted, marginTop: 2 }}>
                                {[sug.out_entry.reference_no && `Ref: ${sug.out_entry.reference_no}`, sug.out_entry.party_name && sug.out_entry.description].filter(Boolean).join(' • ')}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Quick Attach / Link Actions */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          {isMobile && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => { e.stopPropagation(); triggerFilePicker({ type: 'suggested', inEntryId: sug.in_entry.id, outEntryId: sug.out_entry.id, labelHint: hint }, true) }}
                              style={btnStyle('primary')}
                            >
                              <UiIcon name="camera" size={14} />
                              Camera & Link
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={(e) => { e.stopPropagation(); triggerFilePicker({ type: 'suggested', inEntryId: sug.in_entry.id, outEntryId: sug.out_entry.id, labelHint: hint }, false) }}
                            style={btnStyle('primary')}
                          >
                            <UiIcon name="upload" size={14} />
                            {isBusy ? 'Uploading...' : (isMobile ? 'Gallery & Link' : 'Attach Slip(s) & Link')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleSavePairWithPhotos({
                                inEntryId: sug.in_entry.id,
                                outEntryId: sug.out_entry.id,
                                existingPhotos: [],
                                files: [],
                                labelHint: hint
                              })
                            }}
                            style={btnStyle('default')}
                          >
                            <UiIcon name="link" size={13} />
                            Link First
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Section 2: Linked Cross Pairs */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: inkPrimary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <UiIcon name="checkCircle" size={14} color={semGreen} />
                    Linked Cross Pairs ({pairs.length})
                  </span>
                  <span style={{ fontSize: 11, color: inkMuted }}>
                    1 pair par multiple slips (e.g. 2 × 100k) attach ho sakti hain
                  </span>
                </div>

                {pairs.length === 0 ? (
                  <div style={{
                    padding: '18px 16px',
                    borderRadius: 10,
                    background: cardBg,
                    border: `1px dashed ${borderCol}`,
                    textAlign: 'center',
                    fontSize: 12.5,
                    color: inkMuted
                  }}>
                    Abhi koi Cross Pair link nahi hua.
                    {suggestedPairs.length > 0
                      ? ' Upar Auto-Suggested pair par slip attach karein ya neeche Manual Pair banayein.'
                      : unpairedIn.length > 0 && unpairedOut.length > 0
                        ? ' Neeche Manual Pair Builder se Customer IN ↔ Vendor OUT link karein.'
                        : ' Agar aaj WhatsApp group mein koi Cross Slip nahi thi, to neeche "0 Slips Today" select kar ke confirm kar dein.'}
                  </div>
                ) : (
                  pairs.map((pair, idx) => {
                    const isPasteActive = !isClosed && pasteTarget?.type === 'pair' && pasteTarget.pairId === pair.id
                    const isHover = dragHoverKey === `pair-${pair.id}`
                    const isBusy = busyKey === `pair-${pair.id}`
                    const slipList = pair.slip_photos || []

                    return (
                      <div
                        key={pair.id}
                        onClick={() => { if (!isClosed) setPasteTarget({ type: 'pair', pairId: pair.id }) }}
                        onDragOver={(e) => { if (!isClosed) { e.preventDefault(); setDragHoverKey(`pair-${pair.id}`) } }}
                        onDragLeave={() => setDragHoverKey('')}
                        onDrop={(e) => handleDropOnCard(e, { type: 'pair', pairId: pair.id })}
                        style={{
                          padding: isMobile ? 12 : 14,
                          borderRadius: 11,
                          background: cardBg,
                          border: isHover
                            ? `2px dashed ${accentBlue}`
                            : isPasteActive
                              ? `2px solid ${accentBlue}`
                              : `1px solid ${slipList.length > 0 ? `${semGreen}55` : borderCol}`
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{
                              fontSize: 11, fontWeight: 800, fontFamily: fontMono,
                              padding: '2px 7px', borderRadius: 6,
                              background: elevBg, color: inkSecondary
                            }}>
                              #{idx + 1}
                            </span>
                            <span style={{ fontSize: 13.5, fontWeight: 800 }}>
                              {pair.in_entry?.display_label}
                            </span>
                            <span style={{ color: accentBlue, fontWeight: 800 }}>→</span>
                            <span style={{ fontSize: 13.5, fontWeight: 800 }}>
                              {pair.out_entry?.display_label}
                            </span>
                            <span style={{ fontSize: 13, fontWeight: 800, fontFamily: fontMono, color: semGreen }}>
                              {fmtRs(pair.in_entry?.amount || pair.out_entry?.amount)}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{
                              fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
                              background: slipList.length > 0 ? `${semGreen}1f` : `${semAmber}1f`,
                              color: slipList.length > 0 ? semGreen : semAmber
                            }}>
                              {slipList.length > 0 ? `${slipList.length} Slip${slipList.length > 1 ? 's' : ''} Synced` : 'Slip Pending'}
                            </span>
                            {!isClosed && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => { e.stopPropagation(); handleUnpair(pair) }}
                                style={{ ...btnStyle('danger'), height: 26, padding: '0 8px', fontSize: 11 }}
                                title="Unpair"
                              >
                                Unpair
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Sub-details */}
                        <div style={{ fontSize: 11.5, color: inkMuted, marginBottom: 10, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                          <span>
                            IN: {pair.in_entry?.is_cash_bill_ref ? 'Cash Bill #' : 'Ledger'}
                            {pair.in_entry?.reference_no ? ` (${pair.in_entry.reference_no})` : ''}
                          </span>
                          <span>
                            OUT: Vendor Ledger
                            {pair.out_entry?.reference_no ? ` (${pair.out_entry.reference_no})` : ''}
                          </span>
                          {!isMobile && isPasteActive && (
                            <span style={{ color: accentBlue, fontWeight: 700 }}>
                              • Active for Ctrl+V Paste
                            </span>
                          )}
                        </div>

                        {/* Multi-Slip Thumbnails + Add Slip Controls */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          {slipList.map((url, sIdx) => (
                            <div
                              key={`${pair.id}-${sIdx}`}
                              style={{
                                position: 'relative',
                                width: 66,
                                height: 66,
                                borderRadius: 8,
                                overflow: 'hidden',
                                border: `1px solid ${borderCol}`,
                                background: elevBg,
                                flexShrink: 0
                              }}
                            >
                              <img
                                src={url}
                                alt={`Slip ${sIdx + 1}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onPreviewPhoto?.(
                                    url,
                                    `Cross Slip (${sIdx + 1}/${slipList.length}) • ${pair.in_entry?.display_label} → ${pair.out_entry?.display_label}`,
                                    slipList
                                  )
                                }}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'zoom-in', display: 'block' }}
                              />
                              <span style={{
                                position: 'absolute', left: 3, bottom: 3,
                                fontSize: 9.5, fontWeight: 800, fontFamily: fontMono,
                                background: 'rgba(15,23,42,0.78)', color: '#fff',
                                padding: '1px 4px', borderRadius: 4
                              }}>
                                {sIdx + 1}/{slipList.length}
                              </span>
                              {!isClosed && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={(e) => { e.stopPropagation(); handleRemoveSingleSlip(pair, url) }}
                                  title="Remove this slip"
                                  style={{
                                    position: 'absolute', top: 3, right: 3,
                                    width: 18, height: 18, borderRadius: 999,
                                    border: 'none', background: 'rgba(220,38,38,0.9)', color: '#fff',
                                    fontSize: 11, fontWeight: 800, cursor: 'pointer',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0
                                  }}
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          ))}

                          {!isClosed && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {isMobile && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={(e) => { e.stopPropagation(); triggerFilePicker({ type: 'pair', pairId: pair.id }, true) }}
                                  style={btnStyle('default')}
                                >
                                  <UiIcon name="camera" size={14} />
                                  Camera
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => { e.stopPropagation(); triggerFilePicker({ type: 'pair', pairId: pair.id }, false) }}
                                style={btnStyle(slipList.length === 0 ? 'primary' : 'default')}
                              >
                                <UiIcon name="upload" size={14} />
                                {isBusy ? 'Syncing...' : (slipList.length === 0 ? 'Attach Slip(s)' : '+ Add Split Slip')}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {/* Section 3: Manual Pair Builder */}
              {!isClosed && unpairedIn.length > 0 && unpairedOut.length > 0 && (
                <form
                  onSubmit={handleManualPairSubmit}
                  style={{
                    padding: isMobile ? 12 : 14,
                    borderRadius: 11,
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <UiIcon name="plus" size={14} color={accentBlue} />
                    Manual Cross Pair Link Karein
                  </div>

                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
                    gap: 8
                  }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: semGreen, marginBottom: 4 }}>
                        Online IN (Customer / Cash Bill #) — {unpairedIn.length}
                      </label>
                      <select
                        value={manualInId}
                        onChange={(e) => setManualInId(e.target.value)}
                        style={{
                          width: '100%', height: 36, borderRadius: 8,
                          border: `1px solid ${borderCol}`, background: elevBg, color: inkPrimary,
                          padding: '0 10px', fontSize: 12.5
                        }}
                      >
                        <option value="">— Online IN Select Karein —</option>
                        {unpairedIn.map((r) => (
                          <option key={r.id} value={r.id}>
                            {fmtRs(r.amount)} • {r.display_label}{r.reference_no ? ` (${r.reference_no})` : ''}{r.is_cash_bill_ref ? ' [Bill#]' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: semRed, marginBottom: 4 }}>
                        Online OUT (Vendor / Party) — {unpairedOut.length}
                      </label>
                      <select
                        value={manualOutId}
                        onChange={(e) => setManualOutId(e.target.value)}
                        style={{
                          width: '100%', height: 36, borderRadius: 8,
                          border: `1px solid ${borderCol}`, background: elevBg, color: inkPrimary,
                          padding: '0 10px', fontSize: 12.5
                        }}
                      >
                        <option value="">— Online OUT Select Karein —</option>
                        {unpairedOut.map((r) => (
                          <option key={r.id} value={r.id}>
                            {fmtRs(r.amount)} • {r.display_label}{r.reference_no ? ` (${r.reference_no})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {manualAmountDiff > 1 && (
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: semAmber }}>
                      Note: Selected IN aur OUT ki amounts mein {fmtRs(manualAmountDiff)} ka farq hai (split payment ho to phir bhi link kar sakte hain).
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      placeholder="Optional note (e.g. 2 slips split transfer)"
                      value={manualNotes}
                      onChange={(e) => setManualNotes(e.target.value)}
                      style={{
                        flex: '1 1 200px', height: 34, borderRadius: 8,
                        border: `1px solid ${borderCol}`, background: elevBg, color: inkPrimary,
                        padding: '0 10px', fontSize: 12.5
                      }}
                    />
                    <button
                      type="submit"
                      disabled={!manualInId || !manualOutId || Boolean(busyKey)}
                      style={btnStyle('primary')}
                    >
                      <UiIcon name="link" size={14} />
                      Link Cross Pair
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>

        {/* Sticky Footer: WhatsApp Group Slip Count Verification */}
        <div
          style={{
            padding: isMobile ? '12px 14px 16px' : '14px 20px',
            borderTop: `1px solid ${borderCol}`,
            background: cardBg,
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{
            display: 'flex',
            alignItems: isMobile ? 'stretch' : 'center',
            justifyContent: 'space-between',
            flexDirection: isMobile ? 'column' : 'row',
            gap: 10
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12.5, fontWeight: 800, color: inkPrimary }}>
                WhatsApp Group Cross Slips Count:
              </label>
              <input
                type="number"
                min="0"
                step="1"
                disabled={isClosed}
                value={waCountInput}
                onChange={(e) => setWaCountInput(e.target.value)}
                placeholder="0, 5, 7..."
                style={{
                  width: 90,
                  height: 36,
                  borderRadius: 8,
                  border: `1.5px solid ${isCountMatched ? semGreen : (isCountValidInt ? semRed : borderCol)}`,
                  background: elevBg,
                  color: inkPrimary,
                  fontSize: 14,
                  fontWeight: 800,
                  fontFamily: fontMono,
                  textAlign: 'center',
                  padding: '0 8px'
                }}
              />
              {!isClosed && Number(check.attached_slip_count || 0) === 0 && (
                <button
                  type="button"
                  onClick={() => setWaCountInput('0')}
                  style={{ ...btnStyle('default'), height: 32, fontSize: 11.5 }}
                >
                  0 Slips Today
                </button>
              )}
              <span style={{
                fontSize: 12,
                fontWeight: 800,
                fontFamily: fontMono,
                padding: '4px 10px',
                borderRadius: 8,
                background: isCountMatched
                  ? `${semGreen}1f`
                  : isCountValidInt
                    ? `${semRed}1f`
                    : elevBg,
                color: isCountMatched ? semGreen : (isCountValidInt ? semRed : inkSecondary)
              }}>
                Attached: {check.attached_slip_count || 0}
                {isCountValidInt && (isCountMatched
                  ? ' • 100% MATCH'
                  : ` • Farq: ${Math.abs(parsedWaCount - Number(check.attached_slip_count || 0))}`)}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: isMobile ? 'stretch' : 'flex-end' }}>
              {isSuperAdmin && !isClosed && isCountValidInt && !isCountMatched && (
                <button
                  type="button"
                  onClick={() => setShowOverride((v) => !v)}
                  style={{ ...btnStyle('default'), color: semAmber, borderColor: `${semAmber}66` }}
                >
                  {showOverride ? 'Cancel Override' : 'Super Admin Override'}
                </button>
              )}

              {!isClosed && (
                <button
                  type="button"
                  disabled={verifying || !isCountValidInt || (!isCountMatched && !showOverride)}
                  onClick={() => handleVerifyCount(false)}
                  style={{
                    ...btnStyle('green'),
                    flex: isMobile ? 1 : 'none',
                    opacity: (verifying || !isCountValidInt || !isCountMatched) ? 0.55 : 1,
                    cursor: (verifying || !isCountValidInt || !isCountMatched) ? 'not-allowed' : 'pointer'
                  }}
                >
                  <UiIcon name="check" size={14} />
                  {verifying ? 'Verifying...' : 'Confirm & Verify Cross Slips'}
                </button>
              )}
            </div>
          </div>

          {/* Super Admin Override Reason Box */}
          {isSuperAdmin && !isClosed && showOverride && !isCountMatched && (
            <div style={{
              padding: '10px 12px',
              borderRadius: 9,
              background: isDark ? 'rgba(245,158,11,0.12)' : '#fffbeb',
              border: `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fcd34d'}`,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap'
            }}>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Override Reason likhein (e.g. 1 slip kal vendor bhejega / duplicate WA image thi)..."
                style={{
                  flex: '1 1 240px',
                  height: 34,
                  borderRadius: 7,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: inkPrimary,
                  padding: '0 10px',
                  fontSize: 12.5
                }}
              />
              <button
                type="button"
                disabled={verifying || overrideReason.trim().length < 3}
                onClick={() => handleVerifyCount(true)}
                style={btnStyle('amber')}
              >
                {verifying ? 'Saving...' : 'Approve with Override'}
              </button>
            </div>
          )}

          {check.is_override && check.override_reason && (
            <div style={{ fontSize: 11.5, color: semAmber, fontWeight: 600 }}>
              Active Override by {check.verified_by || 'Super Admin'}: &ldquo;{check.override_reason}&rdquo;
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
