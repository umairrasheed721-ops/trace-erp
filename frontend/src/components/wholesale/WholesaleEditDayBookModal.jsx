import React, { useState, useRef } from 'react'
import { useApp } from '../../context/AppContext'
import {
  fmtDate,
  wsFetch,
  uploadCompressedPhoto
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

export default function WholesaleEditDayBookModal({
  entry,
  mode = 'edit', // 'edit' | 'duplicate'
  parties = [],
  token,
  addToast,
  isSuperAdmin = false,
  isDayClosed = false,
  onClose,
  onSaved,
  onReopenDay = null,
  onPreviewPhoto = null,
  onOpenNewParty = null,
  onMarkAsCross = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)
  const isDuplicateMode = mode === 'duplicate'

  const [dayClosedLocal, setDayClosedLocal] = useState(Boolean(isDayClosed))
  const [reopening, setReopening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  // In duplicate mode, inputs stay unlocked so user can switch Entry Date (e.g. from closed 08/12 -> open 18/12) or tweak amount before saving!
  const isLocked = !isDuplicateMode && dayClosedLocal

  const cameraRef = useRef(null)
  const galleryRef = useRef(null)

  const initialPhotos = (() => {
    const out = []
    const push = (u) => {
      const s = String(u || '').trim()
      if (s && !out.includes(s)) out.push(s)
    }
    if (Array.isArray(entry?.all_photos)) {
      entry.all_photos.forEach(push)
    } else {
      push(entry?.photo_url)
      if (typeof entry?.extra_photos === 'string' && entry.extra_photos.trim()) {
        try {
          const parsed = JSON.parse(entry.extra_photos)
          if (Array.isArray(parsed)) parsed.forEach(push)
        } catch (_) {}
      }
    }
    return out
  })()

  const [form, setForm] = useState(() => ({
    entry_date: entry?.entry_date || '',
    direction: entry?.direction === 'out' ? 'out' : 'in',
    payment_mode: entry?.payment_mode || 'cash',
    amount: entry?.amount ?? '',
    party_id: entry?.party_id ? String(entry.party_id) : '',
    description: entry?.description || '',
    reference_no: entry?.reference_no || '',
    photo_url: initialPhotos[0] || '',
    photos: initialPhotos
  }))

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

  const chipBtn = {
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

  const handleOpenDay = async () => {
    if (!onReopenDay || !form.entry_date || reopening) return
    setReopening(true)
    try {
      const ok = await onReopenDay(form.entry_date)
      if (ok !== false) setDayClosedLocal(false)
    } finally {
      setReopening(false)
    }
  }

  const handlePickPhotos = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (files.length === 0) return
    setUploadingPhoto(true)
    try {
      const uploaded = []
      for (let i = 0; i < files.length; i += 1) {
        const url = await uploadCompressedPhoto(files[i], {
          token,
          prefix: entry?.cross_pair_id ? 'cross_slip' : 'daybook_slip',
          billDate: form.entry_date || '',
          fileName: `DayBook_${entry?.id || 'entry'}_${Date.now()}_${i + 1}.jpg`
        })
        if (url) uploaded.push(url)
      }
      if (uploaded.length === 0) throw new Error('Photo upload nahi ho saki')
      setForm((prev) => {
        const merged = Array.from(new Set([...(prev.photos || []), ...uploaded]))
        return { ...prev, photo_url: merged[0] || '', photos: merged }
      })
      addToast?.(
        `📷 ${uploaded.length} slip photo${uploaded.length > 1 ? 's' : ''} attach ho gayi — Save kar dein!`,
        'success'
      )
    } catch (err) {
      addToast?.(err.message || 'Photo upload fail ho gayi', 'error')
    } finally {
      setUploadingPhoto(false)
    }
  }

  const handlePasteSlip = (e) => {
    if (isLocked || uploadingPhoto) return
    const items = e.clipboardData?.items
    if (!items) return
    const pasted = []
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type && items[i].type.startsWith('image/')) {
        const f = items[i].getAsFile()
        if (f) pasted.push(f)
      }
    }
    if (pasted.length > 0) {
      e.preventDefault()
      handlePickPhotos(pasted)
    }
  }

  const submitEntry = async (saveAsDuplicate = isDuplicateMode) => {
    if (saving) return
    if (!saveAsDuplicate && !entry?.id) return
    if (!saveAsDuplicate && dayClosedLocal) {
      addToast?.('Pehle upar se Open Day karein taake entry update ho sake', 'error')
      return
    }
    const amt = Number(form.amount)
    if (!Number.isFinite(amt) || amt <= 0) {
      addToast?.('Valid amount enter karein', 'error')
      return
    }
    if (form.payment_mode === 'discount' && !form.party_id) {
      addToast?.('Kassar / Discount ke liye Party select karein', 'error')
      return
    }
    if (!form.party_id && !String(form.description || '').trim()) {
      addToast?.('General / Expense entry ke liye description zaroori hai', 'error')
      return
    }

    setSaving(true)
    try {
      const nextPhotos = Array.isArray(form.photos) ? form.photos.filter(Boolean) : (form.photo_url ? [form.photo_url] : [])
      const payload = {
        entry_date: form.entry_date,
        direction: form.direction,
        payment_mode: form.payment_mode,
        amount: amt,
        party_id: form.party_id ? Number(form.party_id) : null,
        description: String(form.description || '').trim(),
        reference_no: String(form.reference_no || '').trim(),
        photo_url: nextPhotos[0] || '',
        all_photos: nextPhotos
      }
      const res = saveAsDuplicate
        ? await wsFetch('/daybook', {
            method: 'POST',
            token,
            body: { ...payload, force_duplicate: true }
          })
        : await wsFetch(`/daybook/${entry.id}`, {
            method: 'PUT',
            token,
            body: payload
          })
      addToast?.(
        saveAsDuplicate
          ? `📋 Duplicate Day Book entry ${fmtDate(form.entry_date)} par save ho gayi!`
          : '✅ Day Book entry update ho gayi!',
        'success'
      )
      if (typeof onSaved === 'function') await onSaved(res?.data || null)
      onClose?.()
    } catch (err) {
      const msg = String(err?.message || (saveAsDuplicate ? 'Duplicate save fail ho gayi' : 'Entry update fail ho gayi'))
      if (/closed|reopen/i.test(msg)) setDayClosedLocal(true)
      addToast?.(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async (e) => {
    e?.preventDefault?.()
    await submitEntry(isDuplicateMode)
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
        onPaste={handlePasteSlip}
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 520,
          height: isMobile ? '90dvh' : 'auto',
          maxHeight: isMobile ? '90dvh' : '90vh',
          background: baseBg,
          border: `1px solid ${borderCol}`,
          borderRadius: isMobile ? '16px 16px 0 0' : 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.5)'
        }}
      >
        {/* Header */}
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
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: inkPrimary, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{isDuplicateMode ? 'Duplicate Day Book Entry' : 'Edit Day Book Entry'}</span>
              <span style={{ fontFamily: fontMono, color: isDuplicateMode ? semAmber : '#6366f1', fontSize: 13 }}>
                {isDuplicateMode ? `Copy of #${entry?.id}` : `#${entry?.id}`}
              </span>
            </div>
            <div style={{ fontSize: 11, color: inkMuted, marginTop: 2 }}>
              {isDuplicateMode
                ? 'Zaroorat ho to Date / Amount / Note change karein aur Save as Duplicate daba dein'
                : 'Date, IN/OUT, Mode, Amount, Party, Ref aur Slip Photo edit karein'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit daybook"
            style={{ ...chipBtn, width: 32, padding: 0, justifyContent: 'center', color: inkSecondary }}
          >
            <UiIcon name="x" size={16} />
          </button>
        </div>

        {/* Hidden Slip Photo Pickers */}
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) handlePickPhotos(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) handlePickPhotos(e.target.files)
            e.target.value = ''
          }}
        />

        {/* Body */}
        <form
          id="ws-unified-edit-daybook-form"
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
                {isDuplicateMode
                  ? `${fmtDate(form.entry_date)} Closed hai — kisi aur Open Date par switch karein ya pehle Day Open karein`
                  : `${fmtDate(form.entry_date)} Closed hai — edit karne ke liye pehle Day Open karein`}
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
                  <span>{reopening ? 'Opening...' : `Open Day (${fmtDate(form.entry_date)})`}</span>
                </button>
              )}
            </div>
          )}

          {/* Direction Segmented Toggle */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {[
              { id: 'in', label: 'IN (Aamad / Vasooli)', activeBg: 'rgba(34,197,94,0.18)', activeBorder: 'rgba(34,197,94,0.55)', activeColor: semGreen },
              { id: 'out', label: 'OUT (Paid / Kharch)', activeBg: 'rgba(239,68,68,0.18)', activeBorder: 'rgba(239,68,68,0.55)', activeColor: semRed }
            ].map((opt) => {
              const active = form.direction === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isLocked}
                  onClick={() => setForm((prev) => ({ ...prev, direction: opt.id }))}
                  style={{
                    height: 38,
                    borderRadius: 9,
                    border: `1px solid ${active ? opt.activeBorder : borderCol}`,
                    background: active ? opt.activeBg : cardBg,
                    color: active ? opt.activeColor : inkSecondary,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: isLocked ? 'not-allowed' : 'pointer'
                  }}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>

          {/* Date + Mode */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Entry Date</label>
              <input
                type="date"
                className="form-input"
                disabled={isLocked}
                value={form.entry_date}
                onChange={(e) => {
                  const nextDate = e.target.value
                  setForm({ ...form, entry_date: nextDate })
                  if (isDuplicateMode && nextDate !== entry?.entry_date) setDayClosedLocal(false)
                }}
                required
                style={{ fontSize: 13 }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Payment Mode</label>
              <select
                className="form-select"
                disabled={isLocked}
                value={form.payment_mode}
                onChange={(e) => setForm({ ...form, payment_mode: e.target.value })}
                style={{ fontSize: 13 }}
              >
                <option value="cash">Cash</option>
                <option value="online">Online / Bank</option>
                <option value="discount">Kassar / Discount</option>
              </select>
            </div>
          </div>

          {/* Amount */}
          <div>
            <label className="form-label" style={{ fontSize: 11 }}>Amount (Rs) *</label>
            <input
              type="number"
              min="1"
              step="any"
              className="form-input"
              disabled={isLocked}
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              required
              style={{ fontSize: 16, fontFamily: fontMono, fontWeight: 700 }}
            />
          </div>

          {/* Party Ledger */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <label className="form-label" style={{ fontSize: 11, margin: 0 }}>
                Party Ledger {form.payment_mode === 'discount' ? '*' : '(Optional — Khata Hit)'}
              </label>
              {onOpenNewParty && !isLocked && (
                <button
                  type="button"
                  onClick={() => onOpenNewParty(form.direction === 'out' ? 'vendor' : 'customer', null, (created) => {
                    if (created?.id) setForm((prev) => ({ ...prev, party_id: String(created.id) }))
                  })}
                  style={{ border: 'none', background: 'transparent', color: '#6366f1', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                >
                  + New Party
                </button>
              )}
            </div>
            <WholesalePartySearchSelect
              parties={parties}
              value={form.party_id}
              onChange={(val) => setForm((prev) => ({ ...prev, party_id: val || '' }))}
              prioritizeTypes={form.direction === 'out' ? ['vendor', 'both'] : ['customer', 'both']}
              emptyLabel="— General Cash / Shop Expense —"
              disabled={isLocked}
            />
          </div>

          {/* Description + Ref / TID */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 8 }}>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Description / Tafseel</label>
              <input
                className="form-input"
                disabled={isLocked}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Bill # ya tafseel..."
                required={!form.party_id}
                style={{ fontSize: 13 }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: 11 }}>Ref / TID #</label>
              <input
                className="form-input"
                disabled={isLocked}
                value={form.reference_no}
                onChange={(e) => setForm({ ...form, reference_no: e.target.value })}
                placeholder="MR / MA / TID"
                style={{ fontSize: 13 }}
              />
            </div>
          </div>

          {/* Linked Cross Pair Dual-Ledger Sync Info Banner OR Quick 'Mark as Cross' Shortcut */}
          {!isDuplicateMode && entry?.cross_pair_id ? (
            <div style={{
              background: isDark ? 'rgba(96,165,250,0.12)' : '#eff6ff',
              border: `1px solid ${isDark ? 'rgba(96,165,250,0.35)' : '#bfdbfe'}`,
              borderRadius: 10,
              padding: '8px 11px',
              fontSize: 12,
              fontWeight: 600,
              color: isDark ? '#93c5fd' : '#1d4ed8',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                <UiIcon name="link" size={14} />
                <span>
                  Linked Cross Payment{entry.cross_counterpart_name ? ` (${entry.direction === 'in' ? '→ ' : '← '}${entry.cross_counterpart_name})` : ''} — Slip edit dono ledgers par auto-sync hogi!
                </span>
              </div>
              {typeof onMarkAsCross === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    onClose?.()
                    onMarkAsCross(entry)
                  }}
                  style={{ ...chipBtn, height: 28, fontSize: 11.5, color: isDark ? '#93c5fd' : '#1d4ed8', borderColor: isDark ? 'rgba(96,165,250,0.45)' : '#93c5fd' }}
                >
                  Manage Cross Pair
                </button>
              )}
            </div>
          ) : (!isDuplicateMode && !isLocked && entry?.id && form.payment_mode !== 'discount' && typeof onMarkAsCross === 'function' && (
            <div style={{
              background: cardBg,
              border: `1px dashed ${isDark ? 'rgba(96,165,250,0.45)' : '#93c5fd'}`,
              borderRadius: 10,
              padding: '8px 11px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap'
            }}>
              <div style={{ fontSize: 11.5, color: inkSecondary }}>
                Kya yeh direct Customer → Vendor <strong>Cross Payment</strong> hai?
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose?.()
                  onMarkAsCross(entry)
                }}
                style={{
                  ...chipBtn,
                  height: 30,
                  background: isDark ? 'rgba(96,165,250,0.16)' : '#eff6ff',
                  borderColor: isDark ? 'rgba(96,165,250,0.45)' : '#93c5fd',
                  color: isDark ? '#93c5fd' : '#1d4ed8',
                  fontWeight: 700
                }}
              >
                <UiIcon name="link" size={13} />
                <span>Mark as Cross (Match {entry.direction === 'in' ? 'OUT' : 'IN'})</span>
              </button>
            </div>
          ))}

          {/* Multi-Slip Photo Strip (supports multiple slips + Ctrl+V paste) */}
          <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: inkPrimary }}>
                Payment Slip Photos ({form.photos?.length || 0})
                {!isMobile && !isLocked && <span style={{ color: inkMuted, fontWeight: 500, marginLeft: 6 }}>• Ctrl+V Paste supported</span>}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={isLocked || uploadingPhoto}
                  onClick={() => cameraRef.current?.click()}
                  style={{ ...chipBtn, opacity: isLocked || uploadingPhoto ? 0.5 : 1 }}
                >
                  <UiIcon name="camera" size={13} style={{ color: semGreen }} />
                  <span>{uploadingPhoto ? 'Uploading...' : 'Camera'}</span>
                </button>
                <button
                  type="button"
                  disabled={isLocked || uploadingPhoto}
                  onClick={() => galleryRef.current?.click()}
                  style={{ ...chipBtn, opacity: isLocked || uploadingPhoto ? 0.5 : 1 }}
                >
                  <UiIcon name="image" size={13} style={{ color: '#6366f1' }} />
                  <span>{form.photos?.length ? '+ Add Slip' : 'Gallery'}</span>
                </button>
              </div>
            </div>

            {form.photos?.length > 0 ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {form.photos.map((url, idx) => (
                  <div
                    key={`${url}-${idx}`}
                    style={{
                      position: 'relative',
                      width: 60,
                      height: 66,
                      borderRadius: 7,
                      border: `1px solid ${borderCol}`,
                      background: elevBg,
                      overflow: 'hidden',
                      flexShrink: 0
                    }}
                  >
                    <img
                      src={url}
                      alt={`Payment slip ${idx + 1}`}
                      onClick={() => {
                        if (onPreviewPhoto) {
                          onPreviewPhoto(url, `Day Book Slip (${idx + 1}/${form.photos.length}) #${entry?.id}`, form.photos)
                        }
                      }}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: onPreviewPhoto ? 'zoom-in' : 'default' }}
                    />
                    <span style={{
                      position: 'absolute', left: 2, bottom: 2,
                      fontSize: 9, fontWeight: 800, fontFamily: fontMono,
                      background: 'rgba(15,23,42,0.78)', color: '#fff',
                      padding: '1px 4px', borderRadius: 4
                    }}>
                      {idx + 1}/{form.photos.length}
                    </span>
                    {!isLocked && (
                      <button
                        type="button"
                        onClick={() => setForm((prev) => {
                          const next = (prev.photos || []).filter((_, i) => i !== idx)
                          return { ...prev, photos: next, photo_url: next[0] || '' }
                        })}
                        style={{
                          position: 'absolute', top: 2, right: 2,
                          width: 17, height: 17, borderRadius: 999,
                          border: 'none', background: 'rgba(220,38,38,0.9)', color: '#fff',
                          fontSize: 11, fontWeight: 800, cursor: 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0
                        }}
                        title="Remove this slip"
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 11.5, color: inkMuted }}>Koi slip attach nahi hai (optional).</div>
            )}
          </div>
        </form>

        {/* Footer */}
        <div
          style={{
            flexShrink: 0,
            background: cardBg,
            borderTop: `1px solid ${borderCol}`,
            padding: '10px 14px calc(12px + env(safe-area-inset-bottom, 0px))',
            display: 'flex',
            gap: 8,
            justifyContent: 'flex-end',
            flexWrap: 'wrap'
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
          {!isDuplicateMode && (
            <button
              type="button"
              disabled={saving || uploadingPhoto}
              onClick={() => submitEntry(true)}
              style={{
                height: 40,
                padding: '0 13px',
                borderRadius: 9,
                border: `1px solid rgba(245,158,11,0.5)`,
                background: 'rgba(245,158,11,0.12)',
                color: semAmber,
                fontSize: 12,
                fontWeight: 700,
                cursor: saving ? 'not-allowed' : 'pointer'
              }}
              title="Original ko chhere bina nayi duplicate entry save karein"
            >
              📋 Save Duplicate
            </button>
          )}
          <button
            type="submit"
            form="ws-unified-edit-daybook-form"
            disabled={saving || uploadingPhoto || isLocked}
            style={{
              flex: isMobile ? 1 : undefined,
              minWidth: 150,
              height: 40,
              padding: '0 18px',
              borderRadius: 9,
              border: 'none',
              background: isLocked ? elevBg : (isDuplicateMode ? semAmber : semGreen),
              color: isLocked ? inkMuted : (isDuplicateMode ? '#171717' : (isDark ? '#0b1711' : '#ffffff')),
              fontSize: 13,
              fontWeight: 700,
              cursor: saving || isLocked ? 'not-allowed' : 'pointer',
              opacity: saving || uploadingPhoto ? 0.65 : 1
            }}
          >
            {saving
              ? 'Saving...'
              : isDuplicateMode
                ? `📋 Save Duplicate (${fmtDate(form.entry_date)})`
                : 'Save Entry Changes'}
          </button>
        </div>
      </div>
    </div>
  )
}
