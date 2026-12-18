import React, { useState, useRef, useMemo } from 'react'
import { useApp } from '../../context/AppContext'
import {
  fmtDate,
  fmtRs,
  wsFetch,
  compressImageToBase64,
  uploadCompressedPhoto
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

function parseBillPhotos(bill) {
  if (!bill) return []
  const list = []
  if (bill.photo_url) list.push(bill.photo_url)
  if (Array.isArray(bill.all_photos)) {
    for (const u of bill.all_photos) {
      if (u && !list.includes(u)) list.push(u)
    }
  }
  if (Array.isArray(bill.extra_photos)) {
    for (const u of bill.extra_photos) {
      if (u && !list.includes(u)) list.push(u)
    }
  } else if (typeof bill.extra_photos === 'string' && bill.extra_photos.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(bill.extra_photos)
      if (Array.isArray(parsed)) {
        for (const u of parsed) {
          if (u && !list.includes(u)) list.push(u)
        }
      }
    } catch (_) {}
  }
  return list
}

async function imageUrlToCompressedBase64(url, token) {
  const res = await fetch(url, {
    headers: token && url.startsWith('/') ? { Authorization: `Bearer ${token}` } : undefined
  })
  if (!res.ok) throw new Error('Existing bill photo load nahi ho saki')
  const blob = await res.blob()
  const file = new File([blob], 'bill_photo.jpg', { type: blob.type || 'image/jpeg' })
  return compressImageToBase64(file, 1400, 0.8)
}

export default function WholesaleEditBillModal({
  bill,
  parties = [],
  token,
  addToast,
  isSuperAdmin = false,
  isDayClosed = false,
  aiReady = false,
  onClose,
  onSaved,
  onReopenDay = null,
  onPreviewPhoto = null,
  onOpenNewParty = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const initialCategory = bill?.bill_category || 'sale'
  const isSaleScope = initialCategory === 'sale' || initialCategory === 'sale_return'

  const [dayClosedLocal, setDayClosedLocal] = useState(Boolean(isDayClosed))
  const [reopening, setReopening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [scanningAi, setScanningAi] = useState(false)
  const [aiResultNote, setAiResultNote] = useState(null)

  const [photos, setPhotos] = useState(() => parseBillPhotos(bill))
  const [activePhotoIdx, setActivePhotoIdx] = useState(0)
  // Remember compressed base64 of freshly uploaded photos for instant zero-network AI Read!
  const localBase64ByUrlRef = useRef({})

  const cameraReplaceRef = useRef(null)
  const galleryReplaceRef = useRef(null)
  const addPageRef = useRef(null)

  const hasInitialBreakdown = Boolean(
    Number(bill?.extra_charges) > 0 ||
    Number(bill?.discount_amount) > 0 ||
    Number(bill?.return_amount) > 0 ||
    Number(bill?.paid_cash) > 0 ||
    Number(bill?.paid_online) > 0 ||
    String(bill?.paid_online_ref || '').trim()
  )
  const [showBreakdown, setShowBreakdown] = useState(hasInitialBreakdown)

  const [form, setForm] = useState(() => ({
    bill_date: bill?.bill_date || '',
    bill_number: String(bill?.bill_number || ''),
    bill_category: initialCategory,
    payment_terms: bill?.payment_terms || 'credit',
    party_id: bill?.party_id ? String(bill.party_id) : '',
    party_snapshot_name: bill?.party_snapshot_name || bill?.party_name || '',
    customer_phone: bill?.customer_phone || bill?.party_phone || '',
    total_amount: bill?.total_amount ?? '',
    extra_charges: Number(bill?.extra_charges) || 0,
    discount_amount: Number(bill?.discount_amount) || 0,
    return_amount: Number(bill?.return_amount) || 0,
    paid_cash: Number(bill?.paid_cash) || 0,
    paid_online: Number(bill?.paid_online) || 0,
    paid_online_ref: bill?.paid_online_ref || '',
    notes: bill?.notes || '',
    is_hold: Boolean(Number(bill?.is_hold) === 1),
    is_void: Boolean(Number(bill?.is_void) === 1),
    line_items: null // Only sent if user ran AI Read and accepted new items
  }))

  const eligibleParties = useMemo(() => {
    const saleMode = form.bill_category === 'sale' || form.bill_category === 'sale_return'
    return parties.filter((p) =>
      saleMode
        ? p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both'
        : p.party_type === 'vendor' || p.party_type === 'both'
    )
  }, [parties, form.bill_category])

  const baseBg = isDark ? '#141415' : '#fafafa'
  const cardBg = isDark ? '#19191b' : '#ffffff'
  const elevBg = isDark ? '#232325' : '#f4f4f5'
  const borderCol = isDark ? 'rgba(237,237,237,0.12)' : 'rgba(23,23,23,0.12)'
  const inkPrimary = isDark ? '#ededed' : '#171717'
  const inkSecondary = isDark ? '#a1a1a6' : '#525252'
  const inkMuted = isDark ? '#85858b' : '#737373'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semRed = isDark ? '#f26b6b' : '#dc2626'
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

  const activePhotoUrl = photos[activePhotoIdx] || photos[0] || ''

  const handleOpenDay = async () => {
    if (!onReopenDay || !form.bill_date || reopening) return
    setReopening(true)
    try {
      const ok = await onReopenDay(form.bill_date)
      if (ok !== false) setDayClosedLocal(false)
    } finally {
      setReopening(false)
    }
  }

  const handleUploadPhotos = async (fileList, mode = 'replace') => {
    const files = Array.from(fileList || []).filter(Boolean)
    if (!files.length) return
    setUploadingPhoto(true)
    try {
      const uploaded = []
      for (let i = 0; i < files.length; i++) {
        const b64 = await compressImageToBase64(files[i], 1400, 0.78)
        const cleanBillNo = String(form.bill_number || bill?.id || 'bill').replace(/[^\w-]/g, '')
        const res = await wsFetch('/upload-photo', {
          method: 'POST',
          token,
          body: {
            image_base64: b64,
            prefix: 'bill',
            file_name: `Bill_${cleanBillNo}_${Date.now()}_${i + 1}.jpg`,
            bill_date: form.bill_date || ''
          }
        })
        const url = res?.photo_url || ''
        if (url) {
          localBase64ByUrlRef.current[url] = b64
          uploaded.push(url)
        }
      }
      if (!uploaded.length) throw new Error('Photo upload nahi ho saki')

      setPhotos((prev) => {
        let next = [...prev]
        if (mode === 'replace' && next.length > 0) {
          next[activePhotoIdx] = uploaded[0]
          if (uploaded.length > 1) next = [...next, ...uploaded.slice(1)]
        } else {
          next = [...next, ...uploaded]
          setActivePhotoIdx(next.length - 1)
        }
        return next
      })
      setAiResultNote(null)
      addToast?.(
        mode === 'replace' && photos.length > 0
          ? '📷 Nayi bill photo attach ho gayi — ab AI Read ya manual edit kar ke Save karein'
          : `📷 ${uploaded.length} photo attach ho gayi!`,
        'success'
      )
    } catch (err) {
      addToast?.(err.message || 'Photo upload fail ho gayi', 'error')
    } finally {
      setUploadingPhoto(false)
    }
  }

  const handleDeleteActivePhoto = () => {
    if (!photos.length) return
    setPhotos((prev) => {
      const next = prev.filter((_, i) => i !== activePhotoIdx)
      setActivePhotoIdx((cur) => Math.max(0, Math.min(cur, next.length - 1)))
      return next
    })
  }

  const handleAiReadPhoto = async () => {
    if (!activePhotoUrl || scanningAi) return
    if (!aiReady) {
      addToast?.('Gemini AI Key setup nahi hai — pehle Super Admin top bar se AI Key enable karein', 'error')
      return
    }
    setScanningAi(true)
    setAiResultNote(null)
    try {
      let b64 = localBase64ByUrlRef.current[activePhotoUrl]
      if (!b64) {
        b64 = await imageUrlToCompressedBase64(activePhotoUrl, token)
        localBase64ByUrlRef.current[activePhotoUrl] = b64
      }
      const res = await wsFetch('/bills/ai-scan', {
        method: 'POST',
        token,
        body: {
          image_base64: b64,
          category: isSaleScope ? 'sale' : 'purchase',
          bill_date: form.bill_date || ''
        }
      })
      const payload = res?.data || {}
      const sug = payload.suggested_bill || {}
      const items = Array.isArray(payload.line_items) ? payload.line_items : null
      const math = payload.math_check || null

      const hasNewBreakdown = Boolean(
        Number(sug.extra_charges) > 0 ||
        Number(sug.discount_amount) > 0 ||
        Number(sug.return_amount) > 0 ||
        Number(sug.paid_cash) > 0 ||
        Number(sug.paid_online) > 0 ||
        String(sug.paid_online_ref || '').trim()
      )
      if (hasNewBreakdown) setShowBreakdown(true)

      setForm((prev) => ({
        ...prev,
        bill_number: sug.bill_number ? String(sug.bill_number) : prev.bill_number,
        bill_date: sug.bill_date || prev.bill_date,
        payment_terms: sug.payment_terms || prev.payment_terms,
        party_id: sug.party_id ? String(sug.party_id) : prev.party_id,
        party_snapshot_name: sug.matched_party_name || sug.party_name_raw || prev.party_snapshot_name,
        total_amount: Number(sug.total_amount) > 0 ? sug.total_amount : prev.total_amount,
        extra_charges: sug.extra_charges !== undefined ? Number(sug.extra_charges) || 0 : prev.extra_charges,
        discount_amount: sug.discount_amount !== undefined ? Number(sug.discount_amount) || 0 : prev.discount_amount,
        return_amount: sug.return_amount !== undefined ? Number(sug.return_amount) || 0 : prev.return_amount,
        paid_cash: sug.paid_cash !== undefined ? Number(sug.paid_cash) || 0 : prev.paid_cash,
        paid_online: sug.paid_online !== undefined ? Number(sug.paid_online) || 0 : prev.paid_online,
        paid_online_ref: sug.paid_online_ref !== undefined ? String(sug.paid_online_ref || '') : prev.paid_online_ref,
        notes: sug.notes ? String(sug.notes) : prev.notes,
        line_items: items && items.length > 0 ? items : prev.line_items
      }))

      setAiResultNote({
        partyRaw: sug.party_name_raw || '',
        partyMatched: sug.matched_party_name || '',
        itemsCount: items ? items.length : 0,
        mathOk: math ? Boolean(math.math_ok) : null,
        mathSummary: math?.summary || ''
      })
      addToast?.('🤖 AI ne photo read kar ke fields fill kar di hain — review kar ke Save karein!', 'success')
    } catch (err) {
      addToast?.(err.message || 'AI photo scan fail ho gaya', 'error')
    } finally {
      setScanningAi(false)
    }
  }

  const handleSave = async (e) => {
    e?.preventDefault?.()
    if (!bill?.id || saving) return
    if (dayClosedLocal) {
      addToast?.('Pehle upar se Open Day karein taake bill save ho sake', 'error')
      return
    }
    if (!form.is_void && !form.is_hold && form.payment_terms === 'credit' && !form.party_id) {
      addToast?.('Credit bill ke liye Party select karna zaroori hai', 'error')
      return
    }
    setSaving(true)
    try {
      const nextPrimary = photos[0] || ''
      const nextExtras = photos.slice(1)
      const body = {
        bill_date: form.bill_date,
        bill_number: String(form.bill_number || '').trim(),
        bill_category: form.bill_category,
        payment_terms: form.payment_terms,
        party_id: form.party_id ? Number(form.party_id) : null,
        party_snapshot_name: !form.party_id ? String(form.party_snapshot_name || '').trim() : undefined,
        customer_phone: String(form.customer_phone || '').trim(),
        total_amount: form.is_void ? 0 : (Number(form.total_amount) || 0),
        extra_charges: Number(form.extra_charges) || 0,
        discount_amount: Number(form.discount_amount) || 0,
        return_amount: Number(form.return_amount) || 0,
        paid_cash: form.payment_terms === 'cash' ? (Number(form.paid_cash) || 0) : 0,
        paid_online: form.payment_terms === 'cash' ? (Number(form.paid_online) || 0) : 0,
        paid_online_ref: form.payment_terms === 'cash' ? String(form.paid_online_ref || '').trim() : '',
        notes: String(form.notes || '').trim(),
        is_hold: form.is_hold,
        is_void: form.is_void,
        photo_url: nextPrimary,
        extra_photos: nextExtras
      }
      if (Array.isArray(form.line_items) && form.line_items.length > 0) {
        body.line_items = form.line_items
      }

      const res = await wsFetch(`/bills/${bill.id}`, {
        method: 'PUT',
        token,
        body
      })
      addToast?.(`✅ Bill #${body.bill_number} update ho gaya!`, 'success')
      if (typeof onSaved === 'function') await onSaved(res?.data || null)
      onClose?.()
    } catch (err) {
      const msg = String(err?.message || 'Bill save fail ho gaya')
      if (/closed|reopen/i.test(msg)) setDayClosedLocal(true)
      addToast?.(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  const netAfterReturn = Math.max(0, (Number(form.total_amount) || 0) - (Number(form.return_amount) || 0))
  const actionChipStyle = {
    height: 30,
    padding: '0 9px',
    borderRadius: 7,
    border: `1px solid ${borderCol}`,
    background: elevBg,
    color: inkPrimary,
    fontSize: 12,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10020,
        background: 'rgba(0,0,0,0.66)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: isMobile ? 'flex-end' : 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 580,
          height: isMobile ? '94dvh' : 'auto',
          maxHeight: isMobile ? '94dvh' : '92vh',
          background: baseBg,
          border: `1px solid ${borderCol}`,
          borderRadius: isMobile ? '16px 16px 0 0' : 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.5)'
        }}
      >
        {/* Sticky Header */}
        <div
          style={{
            flexShrink: 0,
            background: cardBg,
            borderBottom: `1px solid ${borderCol}`,
            padding: '12px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: inkPrimary, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Edit Bill</span>
              <span style={{ fontFamily: fontMono, color: '#6366f1' }}>#{form.bill_number || bill?.bill_number}</span>
              {form.is_void && (
                <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 5, background: 'rgba(239,68,68,0.16)', color: semRed }}>VOID</span>
              )}
              {form.is_hold && !form.is_void && (
                <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 5, background: 'rgba(245,158,11,0.16)', color: semAmber }}>HOLD</span>
              )}
            </div>
            <div style={{ fontSize: 11, color: inkMuted, marginTop: 2 }}>
              Photo update, AI Read aur details — 100% Desktop & Mobile parity
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit bill"
            style={{ ...actionChipStyle, width: 32, padding: 0, justifyContent: 'center', color: inkSecondary }}
          >
            <UiIcon name="x" size={16} />
          </button>
        </div>

        {/* Hidden File Pickers */}
        <input
          ref={cameraReplaceRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) handleUploadPhotos(e.target.files, 'replace')
            e.target.value = ''
          }}
        />
        <input
          ref={galleryReplaceRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) handleUploadPhotos(e.target.files, 'replace')
            e.target.value = ''
          }}
        />
        <input
          ref={addPageRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) handleUploadPhotos(e.target.files, 'append')
            e.target.value = ''
          }}
        />

        {/* Scrollable Body */}
        <form
          id="ws-unified-edit-bill-form"
          onSubmit={handleSave}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            padding: '12px 14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}
        >
          {/* Closed Day Unlock Banner */}
          {dayClosedLocal && (
            <div
              style={{
                background: 'rgba(245,158,11,0.12)',
                border: '1px solid rgba(245,158,11,0.45)',
                borderRadius: 10,
                padding: '9px 11px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600, color: semAmber }}>
                {fmtDate(form.bill_date)} Closed hai — edit/photo save karne ke liye pehle Day Open karein
              </span>
              {isSuperAdmin && onReopenDay && (
                <button
                  type="button"
                  disabled={reopening}
                  onClick={handleOpenDay}
                  style={{
                    height: 30,
                    padding: '0 11px',
                    borderRadius: 7,
                    border: 'none',
                    background: semAmber,
                    color: '#171717',
                    fontSize: 12,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    cursor: 'pointer'
                  }}
                >
                  <UiIcon name="unlock" size={13} />
                  <span>{reopening ? 'Opening...' : `Open Day (${fmtDate(form.bill_date)})`}</span>
                </button>
              )}
            </div>
          )}

          {/* Bill Photo Strip + Camera / Gallery / Add Page / AI Read */}
          <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 11, padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {/* Thumbnail */}
              <div
                onClick={() => {
                  if (activePhotoUrl && onPreviewPhoto) {
                    onPreviewPhoto(activePhotoUrl, `Bill #${form.bill_number}`, photos)
                  }
                }}
                style={{
                  width: 66,
                  height: 78,
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: elevBg,
                  overflow: 'hidden',
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: activePhotoUrl && onPreviewPhoto ? 'pointer' : 'default',
                  position: 'relative'
                }}
                title={activePhotoUrl ? 'Tap to Zoom Photo' : 'No photo attached'}
              >
                {activePhotoUrl ? (
                  <img
                    src={activePhotoUrl}
                    alt={`Bill #${form.bill_number}`}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <UiIcon name="camera" size={20} style={{ color: inkMuted }} />
                )}
                {photos.length > 1 && (
                  <span style={{ position: 'absolute', bottom: 3, right: 3, fontSize: 9, fontFamily: fontMono, fontWeight: 700, background: 'rgba(0,0,0,0.72)', color: '#fff', padding: '1px 4px', borderRadius: 4 }}>
                    {activePhotoIdx + 1}/{photos.length}
                  </span>
                )}
              </div>

              {/* Photo Actions */}
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: inkPrimary }}>
                    Bill Photo {photos.length > 0 ? `(${photos.length} pg)` : '(None)'}
                  </span>
                  {photos.length > 1 && (
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      {photos.map((_, pIdx) => (
                        <button
                          key={pIdx}
                          type="button"
                          onClick={() => setActivePhotoIdx(pIdx)}
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 5,
                            border: `1px solid ${activePhotoIdx === pIdx ? '#6366f1' : borderCol}`,
                            background: activePhotoIdx === pIdx ? 'rgba(99,102,241,0.16)' : elevBg,
                            color: activePhotoIdx === pIdx ? '#6366f1' : inkSecondary,
                            fontSize: 10,
                            fontWeight: 700,
                            fontFamily: fontMono,
                            cursor: 'pointer'
                          }}
                        >
                          {pIdx + 1}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={dayClosedLocal || uploadingPhoto}
                    onClick={() => cameraReplaceRef.current?.click()}
                    style={{ ...actionChipStyle, opacity: dayClosedLocal || uploadingPhoto ? 0.5 : 1 }}
                  >
                    <UiIcon name="camera" size={13} style={{ color: semGreen }} />
                    <span>{uploadingPhoto ? 'Uploading...' : (photos.length > 0 ? 'Camera' : 'Take Photo')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={dayClosedLocal || uploadingPhoto}
                    onClick={() => galleryReplaceRef.current?.click()}
                    style={{ ...actionChipStyle, opacity: dayClosedLocal || uploadingPhoto ? 0.5 : 1 }}
                  >
                    <UiIcon name="image" size={13} style={{ color: '#6366f1' }} />
                    <span>Gallery</span>
                  </button>
                  {photos.length > 0 && (
                    <button
                      type="button"
                      disabled={dayClosedLocal || uploadingPhoto}
                      onClick={() => addPageRef.current?.click()}
                      style={{ ...actionChipStyle, opacity: dayClosedLocal || uploadingPhoto ? 0.5 : 1 }}
                    >
                      <UiIcon name="plus" size={13} />
                      <span>Page</span>
                    </button>
                  )}
                  {photos.length > 0 && !dayClosedLocal && (
                    <button
                      type="button"
                      disabled={uploadingPhoto}
                      onClick={handleDeleteActivePhoto}
                      title="Remove current photo"
                      style={{ ...actionChipStyle, color: semRed, padding: '0 7px' }}
                    >
                      <UiIcon name="trash" size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Optional 1-Tap AI Read Photo Button */}
            {activePhotoUrl && !dayClosedLocal && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', paddingTop: 7, borderTop: `1px solid ${borderCol}` }}>
                <span style={{ fontSize: 11, color: inkMuted }}>
                  Nayi photo se fields auto-fill karni hon to 1-tap scan karein:
                </span>
                <button
                  type="button"
                  disabled={scanningAi || !aiReady}
                  onClick={handleAiReadPhoto}
                  style={{
                    height: 30,
                    padding: '0 11px',
                    borderRadius: 7,
                    border: 'none',
                    background: aiReady ? '#6366f1' : elevBg,
                    color: aiReady ? '#ffffff' : inkMuted,
                    fontSize: 12,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    cursor: scanningAi || !aiReady ? 'not-allowed' : 'pointer',
                    opacity: scanningAi ? 0.7 : 1
                  }}
                >
                  <span>{scanningAi ? 'Scanning...' : 'AI Read Photo'}</span>
                </button>
              </div>
            )}

            {aiResultNote && (
              <div style={{ fontSize: 11, padding: '6px 9px', borderRadius: 7, background: 'rgba(99,102,241,0.1)', border: '1px solid rgba(99,102,241,0.32)', color: inkPrimary }}>
                <strong>AI Read:</strong>{' '}
                {aiResultNote.partyMatched
                  ? `Party: ${aiResultNote.partyMatched}`
                  : aiResultNote.partyRaw
                    ? `Read "${aiResultNote.partyRaw}"`
                    : 'Fields updated'}
                {aiResultNote.itemsCount > 0 ? ` · ${aiResultNote.itemsCount} items` : ''}
                {aiResultNote.mathSummary ? ` · ${aiResultNote.mathSummary}` : ''}
              </div>
            )}
          </div>

          {/* Core Bill Details */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Bill Date</label>
              <input
                type="date"
                className="form-input"
                disabled={dayClosedLocal}
                value={form.bill_date}
                onChange={(e) => setForm({ ...form, bill_date: e.target.value })}
                required
                style={{ fontSize: 13 }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Bill #</label>
              <input
                className="form-input"
                disabled={dayClosedLocal}
                value={form.bill_number}
                onChange={(e) => setForm({ ...form, bill_number: e.target.value })}
                required
                style={{ fontSize: 13, fontFamily: fontMono, fontWeight: 700 }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Entry Type</label>
              <select
                className="form-select"
                disabled={dayClosedLocal}
                value={form.bill_category}
                onChange={(e) => {
                  const nextCat = e.target.value
                  setForm((prev) => ({
                    ...prev,
                    bill_category: nextCat,
                    ...(nextCat.endsWith('_return') ? { payment_terms: 'credit' } : {})
                  }))
                }}
                style={{ fontSize: 13 }}
              >
                {isSaleScope ? (
                  <>
                    <option value="sale">Sale Bill</option>
                    <option value="sale_return">Sale Return (Maal Wapsi)</option>
                  </>
                ) : (
                  <>
                    <option value="purchase">Vendor Purchase Bill</option>
                    <option value="purchase_return">Supplier Return</option>
                  </>
                )}
              </select>
            </div>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Payment Terms</label>
              <select
                className="form-select"
                disabled={dayClosedLocal || form.bill_category.endsWith('_return')}
                value={form.payment_terms}
                onChange={(e) => setForm({ ...form, payment_terms: e.target.value })}
                style={{ fontSize: 13 }}
              >
                <option value="credit">Credit / Khata</option>
                <option value="cash">Cash</option>
              </select>
            </div>
          </div>

          {/* Advanced Searchable Party Picker */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <label className="form-label" style={{ fontSize: 11, margin: 0 }}>
                {isSaleScope ? 'Customer / Party' : 'Vendor / Supplier'} {form.payment_terms === 'credit' && !form.is_void && !form.is_hold ? '*' : '(Optional)'}
              </label>
              {onOpenNewParty && !dayClosedLocal && (
                <button
                  type="button"
                  onClick={() => onOpenNewParty(isSaleScope ? 'customer' : 'vendor', null, (created) => {
                    if (created?.id) setForm((prev) => ({ ...prev, party_id: String(created.id), party_snapshot_name: created.name || '' }))
                  })}
                  style={{ border: 'none', background: 'transparent', color: '#6366f1', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                >
                  + New Party
                </button>
              )}
            </div>
            <WholesalePartySearchSelect
              parties={eligibleParties}
              value={form.party_id}
              onChange={(val) => setForm((prev) => ({ ...prev, party_id: val || '' }))}
              emptyLabel={form.payment_terms === 'cash' ? '— Walk-in Cash Customer —' : '— Select Party —'}
              disabled={dayClosedLocal}
              prioritizeTypes={form.payment_terms === 'cash' ? ['cash_customer'] : []}
            />
          </div>

          {!form.party_id && form.payment_terms === 'cash' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label className="form-label" style={{ fontSize: 11 }}>Walk-in Name</label>
                <input
                  className="form-input"
                  disabled={dayClosedLocal}
                  value={form.party_snapshot_name}
                  onChange={(e) => setForm({ ...form, party_snapshot_name: e.target.value })}
                  placeholder="Customer name"
                  style={{ fontSize: 13 }}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11 }}>Phone</label>
                <input
                  className="form-input"
                  disabled={dayClosedLocal}
                  value={form.customer_phone}
                  onChange={(e) => setForm({ ...form, customer_phone: e.target.value })}
                  placeholder="03XX-XXXXXXX"
                  style={{ fontSize: 13 }}
                />
              </div>
            </div>
          )}

          {/* Total Amount */}
          <div>
            <label className="form-label" style={{ fontSize: 11 }}>Total Amount (Rs) *</label>
            <input
              type="number"
              min="0"
              step="any"
              className="form-input"
              disabled={dayClosedLocal || form.is_void}
              value={form.total_amount}
              onChange={(e) => setForm({ ...form, total_amount: e.target.value })}
              required={!form.is_void && !form.is_hold}
              style={{ fontSize: 16, fontFamily: fontMono, fontWeight: 700 }}
            />
          </div>

          {/* Expandable Financial Breakdown (Discount, Return, Extra, Paid Cash/Online) */}
          <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 10, overflow: 'hidden' }}>
            <button
              type="button"
              onClick={() => setShowBreakdown((v) => !v)}
              style={{
                width: '100%',
                border: 'none',
                background: 'transparent',
                padding: '9px 11px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                color: inkPrimary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <span>Breakdown (Discount · Return · Cash/Online Paid)</span>
              <span style={{ fontSize: 11, color: inkMuted }}>{showBreakdown ? '▴ Hide' : '▾ Expand'}</span>
            </button>
            {showBreakdown && (
              <div style={{ padding: '0 11px 11px', borderTop: `1px solid ${borderCol}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div>
                    <label className="form-label" style={{ fontSize: 10 }}>Extra Charges</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      className="form-input"
                      disabled={dayClosedLocal || form.is_void}
                      value={form.extra_charges}
                      onChange={(e) => setForm({ ...form, extra_charges: e.target.value })}
                      style={{ fontSize: 12, fontFamily: fontMono }}
                    />
                  </div>
                  <div>
                    <label className="form-label" style={{ fontSize: 10 }}>Discount / Less</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      className="form-input"
                      disabled={dayClosedLocal || form.is_void}
                      value={form.discount_amount}
                      onChange={(e) => setForm({ ...form, discount_amount: e.target.value })}
                      style={{ fontSize: 12, fontFamily: fontMono }}
                    />
                  </div>
                  <div>
                    <label className="form-label" style={{ fontSize: 10 }}>Maal Wapsi / Ret</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      className="form-input"
                      disabled={dayClosedLocal || form.is_void}
                      value={form.return_amount}
                      onChange={(e) => setForm({ ...form, return_amount: e.target.value })}
                      style={{ fontSize: 12, fontFamily: fontMono }}
                    />
                  </div>
                </div>

                {form.payment_terms === 'cash' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                    <div>
                      <label className="form-label" style={{ fontSize: 10 }}>Paid Cash</label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="form-input"
                        disabled={dayClosedLocal || form.is_void}
                        value={form.paid_cash}
                        onChange={(e) => setForm({ ...form, paid_cash: e.target.value })}
                        style={{ fontSize: 12, fontFamily: fontMono }}
                      />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: 10 }}>Paid Online</label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="form-input"
                        disabled={dayClosedLocal || form.is_void}
                        value={form.paid_online}
                        onChange={(e) => setForm({ ...form, paid_online: e.target.value })}
                        style={{ fontSize: 12, fontFamily: fontMono }}
                      />
                    </div>
                    <div>
                      <label className="form-label" style={{ fontSize: 10 }}>Online Ref</label>
                      <input
                        className="form-input"
                        disabled={dayClosedLocal || form.is_void}
                        value={form.paid_online_ref}
                        onChange={(e) => setForm({ ...form, paid_online_ref: e.target.value })}
                        placeholder="M / MR"
                        style={{ fontSize: 12 }}
                      />
                    </div>
                  </div>
                )}

                {Number(form.return_amount) > 0 && (
                  <div style={{ fontSize: 11, fontFamily: fontMono, color: inkSecondary }}>
                    Net after Return: <strong style={{ color: semGreen }}>{fmtRs(netAfterReturn)}</strong>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Notes */}
          <div>
            <label className="form-label" style={{ fontSize: 11 }}>Notes / Detail</label>
            <input
              className="form-input"
              disabled={dayClosedLocal}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Optional items summary ya remark..."
              style={{ fontSize: 13 }}
            />
          </div>

          {/* Status Toggles (Hold / Void) */}
          {!dayClosedLocal && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, is_hold: !prev.is_hold, is_void: false }))}
                style={{
                  ...actionChipStyle,
                  borderColor: form.is_hold ? 'rgba(245,158,11,0.55)' : borderCol,
                  background: form.is_hold ? 'rgba(245,158,11,0.16)' : elevBg,
                  color: form.is_hold ? semAmber : inkSecondary
                }}
              >
                <span>{form.is_hold ? 'On Hold (Tap to Finalize)' : 'Mark Hold'}</span>
              </button>
              <button
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, is_void: !prev.is_void, is_hold: false }))}
                style={{
                  ...actionChipStyle,
                  borderColor: form.is_void ? 'rgba(239,68,68,0.55)' : borderCol,
                  background: form.is_void ? 'rgba(239,68,68,0.16)' : elevBg,
                  color: form.is_void ? semRed : inkSecondary
                }}
              >
                <span>{form.is_void ? 'Marked Void (Tap to Restore)' : 'Mark Void / Cancelled'}</span>
              </button>
            </div>
          )}
        </form>

        {/* Sticky Footer */}
        <div
          style={{
            flexShrink: 0,
            background: cardBg,
            borderTop: `1px solid ${borderCol}`,
            padding: '10px 14px calc(12px + env(safe-area-inset-bottom, 0px))',
            display: 'flex',
            gap: 8,
            justifyContent: 'flex-end'
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              height: 40,
              padding: '0 14px',
              borderRadius: 9,
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkSecondary,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="ws-unified-edit-bill-form"
            disabled={saving || uploadingPhoto || scanningAi || dayClosedLocal}
            style={{
              flex: isMobile ? 1 : undefined,
              minWidth: 150,
              height: 40,
              padding: '0 18px',
              borderRadius: 9,
              border: 'none',
              background: dayClosedLocal ? elevBg : semGreen,
              color: dayClosedLocal ? inkMuted : (isDark ? '#0b1711' : '#ffffff'),
              fontSize: 13,
              fontWeight: 700,
              cursor: saving || dayClosedLocal ? 'not-allowed' : 'pointer',
              opacity: saving || uploadingPhoto || scanningAi ? 0.65 : 1
            }}
          >
            {saving ? 'Saving...' : 'Save Bill Changes'}
          </button>
        </div>
      </div>
    </div>
  )
}
