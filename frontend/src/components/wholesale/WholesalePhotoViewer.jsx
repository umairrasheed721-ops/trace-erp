import React, { useState, useEffect, useRef, useCallback } from 'react'
import { fmtDate, wsFetch, uploadCompressedPhoto } from './wholesaleHelpers'

const MIN_SCALE = 0.5
const MAX_SCALE = 6

const FILTER_MODES = [
  { id: 'normal', label: '🔆 Normal', css: 'none' },
  { id: 'ink', label: '✏️ Ink Boost', css: 'contrast(1.42) brightness(1.06) saturate(1.15)' },
  { id: 'bw', label: '◐ B&W Sharp', css: 'grayscale(1) contrast(1.75) brightness(1.08)' }
]

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/**
 * Reusable inline zoom/pan/rotate/contrast/loupe image viewer for split-view panels.
 */
export function WholesaleZoomableImage({
  src,
  alt = 'Document Photo',
  maxHeight = '64vh',
  onOpenFullscreen = null,
  headerLeft = null
}) {
  const containerRef = useRef(null)
  const imgRef = useRef(null)
  const dragRef = useRef({ active: false, startX: 0, startY: 0, origX: 0, origY: 0, moved: false })
  const pinchRef = useRef({ dist: 0, startScale: 1 })

  const [scale, setScale] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  const [filterIdx, setFilterIdx] = useState(0)
  const [loupeOn, setLoupeOn] = useState(false)
  const [loupe, setLoupe] = useState(null) // { x, y, bgX, bgY, w, h }

  useEffect(() => {
    setScale(1)
    setPan({ x: 0, y: 0 })
    setRotation(0)
    setLoupe(null)
  }, [src])

  const resetView = useCallback(() => {
    setScale(1)
    setPan({ x: 0, y: 0 })
    setRotation(0)
  }, [])

  const applyZoom = useCallback((nextScale, focalClientX = null, focalClientY = null) => {
    const clamped = Math.round(clamp(nextScale, MIN_SCALE, MAX_SCALE) * 100) / 100
    setScale((prevScale) => {
      if (clamped <= 1) {
        setPan({ x: 0, y: 0 })
        return clamped
      }
      if (focalClientX !== null && focalClientY !== null && containerRef.current && prevScale > 0) {
        const rect = containerRef.current.getBoundingClientRect()
        const cx = focalClientX - (rect.left + rect.width / 2)
        const cy = focalClientY - (rect.top + rect.height / 2)
        const ratio = clamped / prevScale
        setPan((prevPan) => ({
          x: cx - (cx - prevPan.x) * ratio,
          y: cy - (cy - prevPan.y) * ratio
        }))
      }
      return clamped
    })
  }, [])

  // Non-passive wheel listener so mouse wheel / trackpad pinch zooms smoothly without scrolling background
  useEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    const onWheel = (e) => {
      // Zoom when Ctrl/Meta pressed (trackpad pinch) OR when already zoomed / loupe off
      if (e.ctrlKey || e.metaKey || scale > 1 || Math.abs(e.deltaY) > 0) {
        e.preventDefault()
        const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16
        applyZoom(scale * factor, e.clientX, e.clientY)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scale, applyZoom])

  const handleMouseDown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false
    }
  }

  const updateLoupe = (clientX, clientY) => {
    if (!loupeOn || !imgRef.current || !containerRef.current) {
      if (loupe) setLoupe(null)
      return
    }
    const imgRect = imgRef.current.getBoundingClientRect()
    if (
      clientX < imgRect.left ||
      clientX > imgRect.right ||
      clientY < imgRect.top ||
      clientY > imgRect.bottom
    ) {
      setLoupe(null)
      return
    }
    const contRect = containerRef.current.getBoundingClientRect()
    const relX = (clientX - imgRect.left) / imgRect.width
    const relY = (clientY - imgRect.top) / imgRect.height
    setLoupe({
      x: clientX - contRect.left,
      y: clientY - contRect.top,
      relX,
      relY,
      imgW: imgRect.width,
      imgH: imgRect.height
    })
  }

  const handleMouseMove = (e) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX
      const dy = e.clientY - dragRef.current.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true
      if (scale > 1 || dragRef.current.moved) {
        setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
      }
      return
    }
    if (loupeOn) updateLoupe(e.clientX, e.clientY)
  }

  const handleMouseUp = () => {
    dragRef.current.active = false
  }

  const handleDoubleClick = (e) => {
    e.stopPropagation()
    if (scale > 1.15) {
      resetView()
    } else {
      applyZoom(2.5, e.clientX, e.clientY)
    }
  }

  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      pinchRef.current = { dist: Math.hypot(dx, dy), startScale: scale }
    } else if (e.touches.length === 1 && scale > 1) {
      dragRef.current = {
        active: true,
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false
      }
    }
  }

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && pinchRef.current.dist > 0) {
      e.preventDefault()
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      const dist = Math.hypot(dx, dy)
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
      applyZoom(pinchRef.current.startScale * (dist / pinchRef.current.dist), midX, midY)
    } else if (e.touches.length === 1 && dragRef.current.active && scale > 1) {
      e.preventDefault()
      const dx = e.touches[0].clientX - dragRef.current.startX
      const dy = e.touches[0].clientY - dragRef.current.startY
      setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
    }
  }

  const handleTouchEnd = () => {
    dragRef.current.active = false
    pinchRef.current.dist = 0
  }

  const filterObj = FILTER_MODES[filterIdx] || FILTER_MODES[0]
  const loupeZoom = 2.8
  const loupeSize = 180

  const btnStyle = {
    padding: '2px 7px',
    fontSize: '0.7rem',
    fontWeight: 700,
    borderRadius: 5,
    border: '1px solid var(--border)',
    background: 'var(--bg-card)',
    color: 'var(--text-primary)',
    cursor: 'pointer',
    lineHeight: 1.4
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', background: '#0b1120', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}>
      {/* Compact Inline Toolbar */}
      <div style={{ padding: '6px 8px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {headerLeft}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <button type="button" style={btnStyle} title="Zoom Out" onClick={() => applyZoom(scale - 0.25)}>➖</button>
          <button
            type="button"
            style={{ ...btnStyle, minWidth: 46, color: scale !== 1 ? '#818cf8' : 'var(--text-primary)' }}
            title="Click to reset 100%"
            onClick={resetView}
          >
            {Math.round(scale * 100)}%
          </button>
          <button type="button" style={btnStyle} title="Zoom In" onClick={() => applyZoom(scale + 0.35)}>➕</button>
          <button
            type="button"
            style={{ ...btnStyle, background: scale === 2 ? '#6366f1' : 'var(--bg-card)', color: scale === 2 ? '#fff' : 'var(--text-primary)' }}
            title="200% Quick Zoom"
            onClick={() => (Math.abs(scale - 2) < 0.08 ? resetView() : applyZoom(2))}
          >
            2x
          </button>
          <button
            type="button"
            style={{ ...btnStyle, background: loupeOn ? '#0ea5e9' : 'var(--bg-card)', color: loupeOn ? '#fff' : 'var(--text-primary)' }}
            title="3x Magnifier Lens (hover over Urdu text/numbers)"
            onClick={() => {
              setLoupeOn((v) => !v)
              setLoupe(null)
            }}
          >
            🔎
          </button>
          <button type="button" style={btnStyle} title="Rotate 90°" onClick={() => setRotation((r) => (r + 90) % 360)}>↻</button>
          <button
            type="button"
            style={{ ...btnStyle, background: filterIdx > 0 ? 'rgba(245,158,11,0.18)' : 'var(--bg-card)', color: filterIdx > 0 ? '#f59e0b' : 'var(--text-primary)' }}
            title="Handwriting Contrast / Ink Boost"
            onClick={() => setFilterIdx((i) => (i + 1) % FILTER_MODES.length)}
          >
            {filterObj.label}
          </button>
          {onOpenFullscreen && (
            <button
              type="button"
              style={{ ...btnStyle, background: 'rgba(99,102,241,0.15)', color: '#818cf8', borderColor: 'rgba(99,102,241,0.35)' }}
              title="Open Fullscreen Advanced Viewer"
              onClick={onOpenFullscreen}
            >
              ⛶ Full
            </button>
          )}
        </div>
      </div>

      {/* Viewport */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          handleMouseUp()
          setLoupe(null)
        }}
        onDoubleClick={handleDoubleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        title="Scroll wheel se zoom • Drag kar ke move karein • Double-click 2.5x zoom"
        style={{
          position: 'relative',
          overflow: 'hidden',
          maxHeight,
          minHeight: 180,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          userSelect: 'none',
          touchAction: scale > 1 ? 'none' : 'pan-y',
          cursor: loupeOn ? 'crosshair' : dragRef.current.active ? 'grabbing' : scale > 1 ? 'grab' : 'zoom-in'
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          draggable={false}
          style={{
            width: '100%',
            maxHeight,
            objectFit: 'contain',
            display: 'block',
            filter: filterObj.css,
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
            transition: dragRef.current.active ? 'none' : 'transform 0.08s ease-out'
          }}
        />
        {loupeOn && loupe && rotation === 0 && (
          <div
            style={{
              position: 'absolute',
              left: loupe.x - loupeSize / 2,
              top: loupe.y - loupeSize / 2,
              width: loupeSize,
              height: loupeSize,
              borderRadius: '50%',
              border: '2.5px solid #38bdf8',
              boxShadow: '0 8px 24px rgba(0,0,0,0.65)',
              pointerEvents: 'none',
              backgroundImage: `url("${src}")`,
              backgroundRepeat: 'no-repeat',
              backgroundSize: `${loupe.imgW * loupeZoom}px ${loupe.imgH * loupeZoom}px`,
              backgroundPosition: `${-(loupe.relX * loupe.imgW * loupeZoom - loupeSize / 2)}px ${-(loupe.relY * loupe.imgH * loupeZoom - loupeSize / 2)}px`,
              filter: filterObj.css,
              zIndex: 10
            }}
          />
        )}
      </div>
    </div>
  )
}

/**
 * Full-screen Advanced Lightbox Modal for Wholesale Registers, Sales/Vendor Bills, and Slips.
 */
export function WholesalePhotoLightbox({
  lightbox,
  setLightbox,
  token = '',
  addToast = null,
  isSuperAdmin = false,
  isDayClosed = false,
  onReopenDay = null,
  onBillUpdated = null,
  onEditBill = null
}) {
  const viewportRef = useRef(null)
  const imgRef = useRef(null)
  const replaceCameraRef = useRef(null)
  const replaceGalleryRef = useRef(null)
  const addPageGalleryRef = useRef(null)
  const dragRef = useRef({ active: false, startX: 0, startY: 0, origX: 0, origY: 0, moved: false })
  const pinchRef = useRef({ dist: 0, startScale: 1 })

  const photos = lightbox?.photos || []
  const idx = Math.min(lightbox?.index || 0, Math.max(0, photos.length - 1))
  const currentUrl = photos[idx] || ''
  const activeBill = lightbox?.bill || null

  const [scale, setScale] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  const [filterIdx, setFilterIdx] = useState(0)
  const [loupeOn, setLoupeOn] = useState(false)
  const [loupe, setLoupe] = useState(null)
  const [updatingPhoto, setUpdatingPhoto] = useState(false)
  const [reopeningDay, setReopeningDay] = useState(false)
  const [dayClosedOverride, setDayClosedOverride] = useState(null)

  useEffect(() => {
    setDayClosedOverride(null)
  }, [activeBill?.id, lightbox?.isDayClosed, isDayClosed])

  const effectiveDayClosed = dayClosedOverride !== null
    ? dayClosedOverride
    : (lightbox?.isDayClosed !== undefined ? Boolean(lightbox.isDayClosed) : Boolean(isDayClosed))

  const resetView = useCallback(() => {
    setScale(1)
    setPan({ x: 0, y: 0 })
    setRotation(0)
    setLoupe(null)
  }, [])

  useEffect(() => {
    resetView()
  }, [currentUrl, idx, resetView])

  const applyZoom = useCallback((nextScale, focalClientX = null, focalClientY = null) => {
    const clamped = Math.round(clamp(nextScale, MIN_SCALE, MAX_SCALE) * 100) / 100
    setScale((prevScale) => {
      if (clamped <= 1) {
        setPan({ x: 0, y: 0 })
        return clamped
      }
      if (focalClientX !== null && focalClientY !== null && viewportRef.current && prevScale > 0) {
        const rect = viewportRef.current.getBoundingClientRect()
        const cx = focalClientX - (rect.left + rect.width / 2)
        const cy = focalClientY - (rect.top + rect.height / 2)
        const ratio = clamped / prevScale
        setPan((prevPan) => ({
          x: cx - (cx - prevPan.x) * ratio,
          y: cy - (cy - prevPan.y) * ratio
        }))
      }
      return clamped
    })
  }, [])

  // Smooth non-passive wheel zoom
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return undefined
    const onWheel = (e) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      applyZoom(scale * factor, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scale, applyZoom])

  // Keyboard shortcuts: Esc, +/-, 0, R, L, Arrow keys (pan when zoomed, switch page when 1x)
  useEffect(() => {
    if (!lightbox) return undefined
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setLightbox(null)
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        applyZoom(scale + 0.35)
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        applyZoom(scale - 0.35)
      } else if (e.key === '0') {
        e.preventDefault()
        resetView()
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault()
        setRotation((r) => (r + 90) % 360)
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault()
        setLoupeOn((v) => !v)
        setLoupe(null)
      } else if (scale > 1.05) {
        const step = 70
        if (e.key === 'ArrowLeft') { e.preventDefault(); setPan((p) => ({ ...p, x: p.x + step })) }
        else if (e.key === 'ArrowRight') { e.preventDefault(); setPan((p) => ({ ...p, x: p.x - step })) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setPan((p) => ({ ...p, y: p.y + step })) }
        else if (e.key === 'ArrowDown') { e.preventDefault(); setPan((p) => ({ ...p, y: p.y - step })) }
      } else if (photos.length > 1) {
        if (e.key === 'ArrowLeft') {
          setLightbox((prev) => (prev ? { ...prev, index: Math.max(0, idx - 1) } : null))
        } else if (e.key === 'ArrowRight') {
          setLightbox((prev) => (prev ? { ...prev, index: Math.min(photos.length - 1, idx + 1) } : null))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightbox, scale, photos.length, idx, applyZoom, resetView, setLightbox])

  const handleReopenFromLightbox = async () => {
    if (!activeBill?.bill_date || !onReopenDay || reopeningDay) return
    setReopeningDay(true)
    try {
      const ok = await onReopenDay(activeBill.bill_date)
      if (ok !== false) {
        setDayClosedOverride(false)
        setLightbox((prev) => (prev ? { ...prev, isDayClosed: false } : null))
        if (typeof lightbox?.onUpdated === 'function') lightbox.onUpdated()
      }
    } finally {
      setReopeningDay(false)
    }
  }

  const handleBillPhotoChange = async (fileList, mode = 'replace') => {
    const files = Array.from(fileList || []).filter(Boolean)
    if (!files.length || !activeBill?.id) return
    if (!token) {
      addToast?.('Session token nahi mila — page refresh karein', 'error')
      return
    }
    setUpdatingPhoto(true)
    try {
      const uploadedUrls = []
      for (let i = 0; i < files.length; i++) {
        const cleanBillNo = String(activeBill.bill_number || activeBill.id).replace(/[^\w-]/g, '')
        const fileName = `Bill_${cleanBillNo}_${Date.now()}_${i + 1}.jpg`
        const res = await uploadCompressedPhoto(files[i], {
          token,
          prefix: 'bill',
          billDate: activeBill.bill_date || '',
          fileName
        })
        const url = typeof res === 'string' ? res : (res?.photo_url || res?.url || '')
        if (url) uploadedUrls.push(url)
      }
      if (!uploadedUrls.length) throw new Error('Photo upload nahi ho saki')

      let nextPhotos = [...photos]
      let nextIdx = idx
      if (mode === 'replace' && nextPhotos.length > 0) {
        nextPhotos[idx] = uploadedUrls[0]
        if (uploadedUrls.length > 1) {
          nextPhotos = [...nextPhotos, ...uploadedUrls.slice(1)]
        }
      } else {
        nextPhotos = [...nextPhotos, ...uploadedUrls]
        nextIdx = nextPhotos.length - 1
      }

      const nextPrimary = nextPhotos[0] || ''
      const nextExtras = nextPhotos.slice(1)

      const updatedRes = await wsFetch(`/bills/${activeBill.id}`, {
        method: 'PUT',
        token,
        body: {
          photo_url: nextPrimary,
          extra_photos: nextExtras
        }
      })

      const updatedBill = updatedRes?.data || { ...activeBill, photo_url: nextPrimary, extra_photos: nextExtras, all_photos: nextPhotos }
      setLightbox((prev) => (prev ? { ...prev, photos: nextPhotos, index: nextIdx, bill: updatedBill } : null))
      addToast?.(
        mode === 'replace' && photos.length > 0
          ? `✅ Bill #${activeBill.bill_number || activeBill.id} ki photo update ho gayi!`
          : `✅ Bill #${activeBill.bill_number || activeBill.id} par ${uploadedUrls.length} photo attach ho gayi!`,
        'success'
      )
      if (typeof onBillUpdated === 'function') await onBillUpdated(updatedBill)
      if (typeof lightbox?.onUpdated === 'function') lightbox.onUpdated(updatedBill)
    } catch (err) {
      const msg = String(err?.message || 'Photo update fail ho gayi')
      if (/closed|reopen/i.test(msg)) {
        setDayClosedOverride(true)
        setLightbox((prev) => (prev ? { ...prev, isDayClosed: true } : null))
      }
      addToast?.(msg, 'error')
    } finally {
      setUpdatingPhoto(false)
    }
  }

  const handleRemoveCurrentPage = async () => {
    if (!activeBill?.id || photos.length <= 1 || updatingPhoto) return
    if (!window.confirm(`Page ${idx + 1} ko is bill se hata dein?`)) return
    setUpdatingPhoto(true)
    try {
      const nextPhotos = photos.filter((_, i) => i !== idx)
      const nextPrimary = nextPhotos[0] || ''
      const nextExtras = nextPhotos.slice(1)
      const updatedRes = await wsFetch(`/bills/${activeBill.id}`, {
        method: 'PUT',
        token,
        body: {
          photo_url: nextPrimary,
          extra_photos: nextExtras
        }
      })
      const updatedBill = updatedRes?.data || { ...activeBill, photo_url: nextPrimary, extra_photos: nextExtras, all_photos: nextPhotos }
      setLightbox((prev) => (prev ? { ...prev, photos: nextPhotos, index: Math.max(0, Math.min(idx, nextPhotos.length - 1)), bill: updatedBill } : null))
      addToast?.(`🗑️ Page ${idx + 1} remove ho gaya`, 'info')
      if (typeof onBillUpdated === 'function') await onBillUpdated(updatedBill)
      if (typeof lightbox?.onUpdated === 'function') lightbox.onUpdated(updatedBill)
    } catch (err) {
      const msg = String(err?.message || 'Page remove nahi ho saka')
      if (/closed|reopen/i.test(msg)) {
        setDayClosedOverride(true)
        setLightbox((prev) => (prev ? { ...prev, isDayClosed: true } : null))
      }
      addToast?.(msg, 'error')
    } finally {
      setUpdatingPhoto(false)
    }
  }

  if (!lightbox) return null

  const handleMouseDown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false
    }
  }

  const handleMouseMove = (e) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX
      const dy = e.clientY - dragRef.current.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true
      setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
      return
    }
    if (loupeOn && imgRef.current && viewportRef.current) {
      const imgRect = imgRef.current.getBoundingClientRect()
      if (
        e.clientX < imgRect.left ||
        e.clientX > imgRect.right ||
        e.clientY < imgRect.top ||
        e.clientY > imgRect.bottom
      ) {
        setLoupe(null)
        return
      }
      const vpRect = viewportRef.current.getBoundingClientRect()
      setLoupe({
        x: e.clientX - vpRect.left,
        y: e.clientY - vpRect.top,
        relX: (e.clientX - imgRect.left) / imgRect.width,
        relY: (e.clientY - imgRect.top) / imgRect.height,
        imgW: imgRect.width,
        imgH: imgRect.height
      })
    }
  }

  const handleMouseUp = () => {
    dragRef.current.active = false
  }

  const handleDoubleClick = (e) => {
    e.stopPropagation()
    if (scale > 1.15) {
      resetView()
    } else {
      applyZoom(2.5, e.clientX, e.clientY)
    }
  }

  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      pinchRef.current = { dist: Math.hypot(dx, dy), startScale: scale }
    } else if (e.touches.length === 1) {
      dragRef.current = {
        active: true,
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false
      }
    }
  }

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && pinchRef.current.dist > 0) {
      e.preventDefault()
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      const dist = Math.hypot(dx, dy)
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
      applyZoom(pinchRef.current.startScale * (dist / pinchRef.current.dist), midX, midY)
    } else if (e.touches.length === 1 && dragRef.current.active) {
      e.preventDefault()
      const dx = e.touches[0].clientX - dragRef.current.startX
      const dy = e.touches[0].clientY - dragRef.current.startY
      setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
    }
  }

  const handleTouchEnd = () => {
    dragRef.current.active = false
    pinchRef.current.dist = 0
  }

  const filterObj = FILTER_MODES[filterIdx] || FILTER_MODES[0]
  const loupeZoom = 3
  const loupeSize = 230

  const toolBtn = (active = false) => ({
    padding: '5px 10px',
    fontSize: '0.76rem',
    fontWeight: 700,
    borderRadius: 7,
    border: active ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.18)',
    background: active ? 'rgba(14,165,233,0.28)' : 'rgba(30,41,59,0.9)',
    color: '#fff',
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  })

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10100,
        background: 'rgba(2, 6, 23, 0.94)',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none'
      }}
    >
      {/* Top Control Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          padding: '10px 18px',
          background: 'rgba(15, 23, 42, 0.96)',
          borderBottom: '1px solid rgba(255,255,255,0.12)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          color: '#fff',
          zIndex: 20
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>{lightbox.title || 'Attached Photo'}</span>
          {photos.length > 1 && (
            <span style={{ fontSize: '0.76rem', padding: '2px 9px', borderRadius: 6, background: 'rgba(139,92,246,0.35)', fontWeight: 800 }}>
              Page {idx + 1} / {photos.length}
            </span>
          )}
          <span style={{ fontSize: '0.72rem', opacity: 0.72 }}>
            Scroll wheel / Slider se zoom • Drag se move • Double-click 2.5x • Esc se band
          </span>
        </div>

        {/* Advanced Zoom, Loupe, Rotate, Contrast & Page Controls */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {/* Zoom Out / Slider / Zoom In */}
          <button type="button" style={toolBtn()} title="Zoom Out (-)" onClick={() => applyZoom(scale - 0.35)}>➖</button>
          <input
            type="range"
            min={MIN_SCALE * 100}
            max={MAX_SCALE * 100}
            step={10}
            value={Math.round(scale * 100)}
            onChange={(e) => applyZoom(Number(e.target.value) / 100)}
            style={{ width: 95, accentColor: '#38bdf8', cursor: 'pointer' }}
            title="Smooth Zoom Slider (50% - 600%)"
          />
          <span style={{ minWidth: 46, textAlign: 'center', fontSize: '0.78rem', fontWeight: 800, color: '#38bdf8' }}>
            {Math.round(scale * 100)}%
          </span>
          <button type="button" style={toolBtn()} title="Zoom In (+)" onClick={() => applyZoom(scale + 0.35)}>➕</button>

          {/* Quick Zoom Presets */}
          {[
            { label: 'Fit', val: 1 },
            { label: '1.5x', val: 1.5 },
            { label: '2.5x', val: 2.5 },
            { label: '4x', val: 4 }
          ].map((p) => (
            <button
              key={p.label}
              type="button"
              style={toolBtn(Math.abs(scale - p.val) < 0.08 && (p.val !== 1 || (pan.x === 0 && pan.y === 0)))}
              onClick={() => (p.val === 1 ? resetView() : applyZoom(p.val))}
            >
              {p.label}
            </button>
          ))}

          {/* 3x Hover Magnifier Loupe */}
          <button
            type="button"
            style={toolBtn(loupeOn)}
            title="3x Magnifier Lens (Key: L)"
            onClick={() => {
              setLoupeOn((v) => !v)
              setLoupe(null)
            }}
          >
            🔎 Lens
          </button>

          {/* Rotate Left / Right */}
          <button type="button" style={toolBtn()} title="Rotate Left -90°" onClick={() => setRotation((r) => (r + 270) % 360)}>↺</button>
          <button type="button" style={toolBtn()} title="Rotate Right +90° (Key: R)" onClick={() => setRotation((r) => (r + 90) % 360)}>↻</button>

          {/* Contrast / Ink Sharpen Filter */}
          <button
            type="button"
            style={toolBtn(filterIdx > 0)}
            title="Cycle Handwriting Contrast / Ink Boost"
            onClick={() => setFilterIdx((i) => (i + 1) % FILTER_MODES.length)}
          >
            {filterObj.label}
          </button>

          {/* Multi-Page Switcher */}
          {photos.length > 1 && (
            <>
              <button
                type="button"
                style={toolBtn()}
                disabled={idx <= 0}
                onClick={() => setLightbox((p) => ({ ...p, index: Math.max(0, idx - 1) }))}
              >
                ◀ Prev
              </button>
              {photos.map((_, pIdx) => (
                <button
                  key={pIdx}
                  type="button"
                  style={toolBtn(pIdx === idx)}
                  onClick={() => setLightbox((p) => ({ ...p, index: pIdx }))}
                >
                  Pg {pIdx + 1}
                </button>
              ))}
              <button
                type="button"
                style={toolBtn()}
                disabled={idx >= photos.length - 1}
                onClick={() => setLightbox((p) => ({ ...p, index: Math.min(photos.length - 1, idx + 1) }))}
              >
                Next ▶
              </button>
            </>
          )}

          {currentUrl && (
            <a
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ ...toolBtn(), textDecoration: 'none' }}
            >
              ↗ Open Original
            </a>
          )}
          <button
            type="button"
            style={{ ...toolBtn(), background: 'rgba(239,68,68,0.28)', borderColor: 'rgba(239,68,68,0.5)' }}
            onClick={() => setLightbox(null)}
          >
            ✕ Close
          </button>
        </div>
      </div>

      {/* Interactive Zoom & Pan Canvas */}
      <div
        ref={viewportRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          handleMouseUp()
          setLoupe(null)
        }}
        onDoubleClick={handleDoubleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={(e) => {
          // Clicking dark backdrop outside image when unzoomed closes modal; clicking image itself NEVER closes it
          if (e.target === viewportRef.current && !dragRef.current.moved && scale <= 1.02) {
            setLightbox(null)
          }
        }}
        style={{
          flex: 1,
          minHeight: 0,
          position: 'relative',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: currentUrl ? (loupeOn ? 'crosshair' : dragRef.current.active ? 'grabbing' : scale > 1 ? 'grab' : 'zoom-in') : 'default'
        }}
      >
        {currentUrl ? (
          <img
            ref={imgRef}
            src={currentUrl}
            alt={lightbox.title || 'Attachment'}
            draggable={false}
            style={{
              maxWidth: '94vw',
              maxHeight: activeBill ? '74vh' : '85vh',
              objectFit: 'contain',
              borderRadius: 8,
              boxShadow: '0 12px 40px rgba(0,0,0,0.65)',
              filter: filterObj.css,
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
              transformOrigin: 'center center',
              transition: dragRef.current.active ? 'none' : 'transform 0.08s ease-out'
            }}
          />
        ) : (
          <div style={{ textAlign: 'center', color: 'rgba(255,255,255,0.75)', padding: 24 }}>
            <div style={{ fontSize: '2.6rem', marginBottom: 8 }}>🖼️</div>
            <div style={{ fontWeight: 700, fontSize: '1rem', color: '#fff' }}>
              Is bill ki abhi koi photo attach nahi hai
            </div>
            <div style={{ fontSize: '0.82rem', marginTop: 4, opacity: 0.75 }}>
              Neeche Camera ya Gallery se parchi ki photo attach karein
            </div>
          </div>
        )}

        {/* Floating 3x Magnifying Glass Lens */}
        {currentUrl && loupeOn && loupe && rotation === 0 && (
          <div
            style={{
              position: 'absolute',
              left: loupe.x - loupeSize / 2,
              top: loupe.y - loupeSize / 2,
              width: loupeSize,
              height: loupeSize,
              borderRadius: '50%',
              border: '3px solid #38bdf8',
              boxShadow: '0 12px 32px rgba(0,0,0,0.8)',
              pointerEvents: 'none',
              backgroundImage: `url("${currentUrl}")`,
              backgroundRepeat: 'no-repeat',
              backgroundSize: `${loupe.imgW * loupeZoom}px ${loupe.imgH * loupeZoom}px`,
              backgroundPosition: `${-(loupe.relX * loupe.imgW * loupeZoom - loupeSize / 2)}px ${-(loupe.relY * loupe.imgH * loupeZoom - loupeSize / 2)}px`,
              filter: filterObj.css,
              zIndex: 25
            }}
          />
        )}
      </div>

      {/* Bill Photo Update & Day Open Bottom Action Bar (Desktop + Mobile Parity) */}
      {activeBill?.id && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            flexShrink: 0,
            padding: '10px 14px calc(10px + env(safe-area-inset-bottom, 0px))',
            background: 'rgba(15, 23, 42, 0.98)',
            borderTop: '1px solid rgba(255,255,255,0.14)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            flexWrap: 'wrap',
            color: '#fff',
            zIndex: 25
          }}
        >
          <input
            ref={replaceCameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) handleBillPhotoChange(e.target.files, 'replace')
              e.target.value = ''
            }}
          />
          <input
            ref={replaceGalleryRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) handleBillPhotoChange(e.target.files, 'replace')
              e.target.value = ''
            }}
          />
          <input
            ref={addPageGalleryRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) handleBillPhotoChange(e.target.files, 'append')
              e.target.value = ''
            }}
          />

          {effectiveDayClosed ? (
            <>
              <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#fbbf24' }}>
                🔒 {fmtDate(activeBill.bill_date)} Day Closed hai — image update karne ke liye pehle Day Open karein
              </span>
              {isSuperAdmin && onReopenDay && (
                <button
                  type="button"
                  disabled={reopeningDay}
                  onClick={handleReopenFromLightbox}
                  style={{
                    ...toolBtn(),
                    padding: '7px 14px',
                    background: '#d97706',
                    borderColor: '#f59e0b',
                    color: '#fff',
                    fontWeight: 800
                  }}
                >
                  {reopeningDay ? '⏳ Opening Day...' : `🔓 Open Day (${fmtDate(activeBill.bill_date)})`}
                </button>
              )}
              {typeof onEditBill === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    const target = activeBill
                    setLightbox(null)
                    onEditBill(target, { isDayClosed: true })
                  }}
                  style={{
                    ...toolBtn(),
                    padding: '7px 12px',
                    borderColor: 'rgba(148,163,184,0.5)',
                    color: '#e2e8f0',
                    fontWeight: 700
                  }}
                >
                  ✏️ Edit Bill
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={updatingPhoto}
                onClick={() => replaceCameraRef.current?.click()}
                style={{
                  ...toolBtn(),
                  padding: '7px 12px',
                  background: '#16a34a',
                  borderColor: '#22c55e',
                  color: '#fff',
                  fontWeight: 800
                }}
              >
                {updatingPhoto ? '⏳ Updating...' : (photos.length > 0 ? '📷 Update (Camera)' : '📷 Attach (Camera)')}
              </button>
              <button
                type="button"
                disabled={updatingPhoto}
                onClick={() => replaceGalleryRef.current?.click()}
                style={{
                  ...toolBtn(),
                  padding: '7px 12px',
                  background: '#4f46e5',
                  borderColor: '#6366f1',
                  color: '#fff',
                  fontWeight: 800
                }}
              >
                {updatingPhoto ? '⏳...' : (photos.length > 0 ? '🖼️ Update (Gallery)' : '🖼️ Attach (Gallery)')}
              </button>
              {photos.length > 0 && (
                <button
                  type="button"
                  disabled={updatingPhoto}
                  onClick={() => addPageGalleryRef.current?.click()}
                  style={{
                    ...toolBtn(),
                    padding: '7px 12px',
                    borderColor: 'rgba(56,189,248,0.55)',
                    color: '#38bdf8',
                    fontWeight: 800
                  }}
                >
                  ➕ Add Page
                </button>
              )}
              {typeof onEditBill === 'function' && (
                <button
                  type="button"
                  disabled={updatingPhoto}
                  onClick={() => {
                    const target = {
                      ...activeBill,
                      photo_url: photos[0] || activeBill.photo_url || '',
                      extra_photos: photos.slice(1),
                      all_photos: photos
                    }
                    setLightbox(null)
                    onEditBill(target, { isDayClosed: false })
                  }}
                  style={{
                    ...toolBtn(),
                    padding: '7px 12px',
                    background: 'rgba(245,158,11,0.2)',
                    borderColor: 'rgba(245,158,11,0.55)',
                    color: '#fbbf24',
                    fontWeight: 800
                  }}
                >
                  ✏️ Edit Bill
                </button>
              )}
              {photos.length > 1 && (
                <button
                  type="button"
                  disabled={updatingPhoto}
                  onClick={handleRemoveCurrentPage}
                  style={{
                    ...toolBtn(),
                    padding: '7px 10px',
                    background: 'rgba(239,68,68,0.22)',
                    borderColor: 'rgba(239,68,68,0.5)',
                    color: '#fca5a5'
                  }}
                >
                  🗑️ Delete Pg {idx + 1}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
