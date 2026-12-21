import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  todayPktDate,
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  wsFetch,
  uploadCompressedPhoto,
  matchesSmartSearch
} from './wholesaleHelpers'
import WholesaleDayBookAiModal from './WholesaleDayBookAiModal'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { WholesaleZoomableImage } from './WholesalePhotoViewer'
import WholesaleSessionBar from './WholesaleSessionBar'
import WholesaleEditDayBookModal from './WholesaleEditDayBookModal'
import WholesaleCrossSlipsModal from './WholesaleCrossSlipsModal'

export default function WholesaleDayBookTab({
  selectedDate,
  isDayClosed,
  isAdmin,
  isSuperAdmin = false,
  aiReady = false,
  token,
  addToast,
  daybookData,
  parties = [],
  onRefresh,
  onOpenNewParty,
  onPreviewPhoto,
  onReopenDay = null
}) {
  const sheetInputRef = useRef(null)
  const slipInputRef = useRef(null)

  const [splitView, setSplitView] = useState(true)
  const [activeSheetIdx, setActiveSheetIdx] = useState(0)
  const [uploadingSheet, setUploadingSheet] = useState(false)

  // Entry Form State
  const [direction, setDirection] = useState('in') // 'in' | 'out'
  const [paymentMode, setPaymentMode] = useState('cash') // 'cash' | 'online' | 'discount' | 'cross'
  const [partyId, setPartyId] = useState('')
  const [toPartyId, setToPartyId] = useState('')
  const [amount, setAmount] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [description, setDescription] = useState('')
  const [photoUrl, setPhotoUrl] = useState('')
  const [uploadingSlip, setUploadingSlip] = useState(false)
  const [saving, setSaving] = useState(false)
  const [allowDuplicateEntry, setAllowDuplicateEntry] = useState(false)

  const [editingEntry, setEditingEntry] = useState(null)
  const [editingMode, setEditingMode] = useState('edit') // 'edit' | 'duplicate'
  const [crossSlipsModal, setCrossSlipsModal] = useState(null) // { prompt?: string } | null
  const [selectedEntryIds, setSelectedEntryIds] = useState(() => new Set())
  const [bulkMoveDate, setBulkMoveDate] = useState(() => todayPktDate())
  const [bulkMoveSheets, setBulkMoveSheets] = useState(true)
  const [bulkBusy, setBulkBusy] = useState(false)

  useEffect(() => {
    setSelectedEntryIds(new Set())
  }, [selectedDate])
  const [aiModalSheet, setAiModalSheet] = useState(() => {
    try { return sessionStorage.getItem('trace_ws_daybook_ai_open') === '1' ? {} : null } catch (_) { return null }
  }) // { sheet?: obj } | null
  useEffect(() => {
    try {
      if (aiModalSheet) sessionStorage.setItem('trace_ws_daybook_ai_open', '1')
      else sessionStorage.removeItem('trace_ws_daybook_ai_open')
    } catch (_) {}
  }, [aiModalSheet])
  const [dirFilter, setDirFilter] = useState('all')
  const [modeFilter, setModeFilter] = useState('all')
  const [partyTypeFilter, setPartyTypeFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('asc') // 'asc' = Register Top -> Bottom, 'desc' = Bottom -> Top
  const [search, setSearch] = useState('')
  const [layoutMode, setLayoutMode] = useState(() => {
    try {
      const saved = localStorage.getItem('trace_ws_daybook_layout')
      if (saved === 'list' || saved === 'as_recorded' || saved === 'side_by_side') return saved
      return 'side_by_side'
    } catch (_) {
      return 'side_by_side'
    }
  })
  const [asRecordedSubLayout, setAsRecordedSubLayout] = useState(() => {
    try {
      const saved = localStorage.getItem('trace_ws_daybook_recorded_sub')
      return saved === 'side_by_side' ? 'side_by_side' : 'list'
    } catch (_) {
      return 'list'
    }
  })
  useEffect(() => {
    try { localStorage.setItem('trace_ws_daybook_layout', layoutMode) } catch (_) {}
  }, [layoutMode])
  useEffect(() => {
    try { localStorage.setItem('trace_ws_daybook_recorded_sub', asRecordedSubLayout) } catch (_) {}
  }, [asRecordedSubLayout])

  const sheets = daybookData?.sheets || []
  const [localEntries, setLocalEntries] = useState(() => daybookData?.entries || [])
  const [draggingId, setDraggingId] = useState(null)
  const [dragOverId, setDragOverId] = useState(null)

  useEffect(() => {
    setLocalEntries(daybookData?.entries || [])
  }, [daybookData?.entries])

  const entries = localEntries
  const totals = daybookData?.totals || {
    cash_in: 0, online_in: 0, discount_in: 0, total_in: 0,
    cash_out: 0, online_out: 0, discount_out: 0, total_out: 0, net_daybook_cash: 0
  }

  const activeSheet = sheets[activeSheetIdx] || sheets[0] || null

  const selectedPartyObj = useMemo(
    () => parties.find((p) => String(p.id) === String(partyId)) || null,
    [parties, partyId]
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
    if (amt <= 0) return current
    return direction === 'in' ? current - amt : current + amt
  }, [selectedPartyObj, amount, direction])

  const { entryCounts, lineRankById } = useMemo(() => {
    const counts = {
      inTotal: 0,
      outTotal: 0,
      cashIn: 0,
      onlineIn: 0,
      cashOut: 0,
      onlineOut: 0,
      cashTotal: 0,
      onlineTotal: 0,
      discountTotal: 0,
      crossTotal: 0,
      partyTotal: 0,
      generalTotal: 0
    }
    const rankMap = new Map()
    let inLine = 0
    let outLine = 0
    for (const e of entries) {
      const isOut = e.direction === 'out'
      if (isOut) {
        counts.outTotal += 1
        outLine += 1
        rankMap.set(e.id, { dir: 'OUT', lineNo: outLine })
        if (e.payment_mode === 'cash') counts.cashOut += 1
        else if (e.payment_mode === 'online' || e.payment_mode === 'cross') counts.onlineOut += 1
      } else {
        counts.inTotal += 1
        inLine += 1
        rankMap.set(e.id, { dir: 'IN', lineNo: inLine })
        if (e.payment_mode === 'cash') counts.cashIn += 1
        else if (e.payment_mode === 'online' || e.payment_mode === 'cross') counts.onlineIn += 1
      }
      if (e.payment_mode === 'cash') counts.cashTotal += 1
      else if (e.payment_mode === 'online') counts.onlineTotal += 1
      else if (e.payment_mode === 'discount') counts.discountTotal += 1
      if (e.cross_pair_id || e.payment_mode === 'cross') counts.crossTotal += 1

      if (e.party_id) counts.partyTotal += 1
      else counts.generalTotal += 1
    }
    return { entryCounts: counts, lineRankById: rankMap }
  }, [entries])

  const filteredEntries = useMemo(() => {
    const list = entries.filter((e) => {
      if (dirFilter !== 'all' && e.direction !== dirFilter) return false
      if (modeFilter === 'cross') {
        if (!e.cross_pair_id && e.payment_mode !== 'cross') return false
      } else if (modeFilter !== 'all' && e.payment_mode !== modeFilter) {
        return false
      }
      if (partyTypeFilter === 'party' && !e.party_id) return false
      if (partyTypeFilter === 'general' && e.party_id) return false
      if (search.trim()) {
        return matchesSmartSearch([e.party_name, e.party_city, e.description, e.reference_no, String(e.amount || '')], search)
      }
      return true
    })
    return sortOrder === 'desc' ? [...list].reverse() : list
  }, [entries, dirFilter, modeFilter, partyTypeFilter, sortOrder, search])

  const regularEntries = useMemo(
    () => filteredEntries.filter((e) => !e.cross_pair_id),
    [filteredEntries]
  )

  const isAsRecorded = layoutMode === 'as_recorded'
  const displayEntries = isAsRecorded ? filteredEntries : regularEntries
  const showSideBySide = (layoutMode === 'side_by_side' || (isAsRecorded && asRecordedSubLayout === 'side_by_side')) && dirFilter === 'all'

  // Group all Cross-paired entries into unified pairs for the dedicated bottom Cross section
  const crossPairsList = useMemo(() => {
    if (modeFilter === 'cash' || modeFilter === 'discount') return []
    const byPair = new Map()
    for (const e of entries) {
      if (!e.cross_pair_id) continue
      const pid = Number(e.cross_pair_id)
      if (!byPair.has(pid)) byPair.set(pid, { pairId: pid, inEntry: null, outEntry: null })
      const grp = byPair.get(pid)
      if (e.direction === 'out') grp.outEntry = e
      else grp.inEntry = e
    }
    const list = []
    for (const grp of byPair.values()) {
      const members = [grp.inEntry, grp.outEntry].filter(Boolean)
      if (partyTypeFilter === 'party' && !members.some((m) => m.party_id)) continue
      if (partyTypeFilter === 'general' && !members.some((m) => !m.party_id)) continue
      if (search.trim()) {
        const fields = members.flatMap((m) => [m.party_name, m.party_city, m.description, m.reference_no, String(m.amount || '')])
        if (!matchesSmartSearch(fields, search)) continue
      }
      const primary = grp.inEntry || grp.outEntry
      const slipPhotos = Array.isArray(primary?.all_photos) && primary.all_photos.length > 0
        ? primary.all_photos
        : (primary?.photo_url ? [primary.photo_url] : [])
      list.push({
        pairId: grp.pairId,
        inEntry: grp.inEntry,
        outEntry: grp.outEntry,
        amount: Number(grp.inEntry?.amount || grp.outEntry?.amount || 0),
        slipPhotos,
        slipMissing: Boolean(primary?.cross_slip_missing && slipPhotos.length === 0)
      })
    }
    return sortOrder === 'desc' ? list.reverse() : list
  }, [entries, modeFilter, partyTypeFilter, search, sortOrder])

  const crossPairsTotal = useMemo(
    () => crossPairsList.reduce((s, p) => s + (Number(p.amount) || 0), 0),
    [crossPairsList]
  )

  const filteredStats = useMemo(() => {
    let inCount = 0
    let outCount = 0
    let inSum = 0
    let outSum = 0
    for (const e of displayEntries) {
      const amt = Number(e.amount) || 0
      if (e.direction === 'out') {
        outCount += 1
        outSum += amt
      } else {
        inCount += 1
        inSum += amt
      }
    }
    return { inCount, outCount, inSum, outSum }
  }, [displayEntries])

  const handleUploadRegisterSheet = async (file) => {
    if (!file) return
    setUploadingSheet(true)
    try {
      const url = await uploadCompressedPhoto(file, `register_${selectedDate}`, token)
      await wsFetch('/daybook/sheets', {
        method: 'POST',
        token,
        body: {
          sheet_date: selectedDate,
          photo_url: url,
          caption: `Page ${sheets.length + 1}`
        }
      })
      addToast('📖 Day Book Register page photo upload ho gayi!', 'success')
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setUploadingSheet(false)
    }
  }

  const handleDeleteSheet = async (sheet) => {
    if (!window.confirm('Kya aap register page ki tasveer remove karna chahte hain?')) return
    try {
      await wsFetch(`/daybook/sheets/${sheet.id}`, { method: 'DELETE', token })
      addToast('🗑️ Register photo remove ho gayi', 'success')
      setActiveSheetIdx(0)
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleUploadSlip = async (file) => {
    if (!file) return
    setUploadingSlip(true)
    try {
      const url = await uploadCompressedPhoto(file, 'daybook_slip', token)
      setPhotoUrl(url)
      addToast('📷 Payment slip attach ho gayi', 'success')
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setUploadingSlip(false)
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
          if (sheets.length === 0) handleUploadRegisterSheet(file)
          else handleUploadSlip(file)
        }
        break
      }
    }
  }

  const handleCreateEntry = async (e) => {
    e.preventDefault()
    if (isDayClosed) return addToast('Yeh date close ho chuki hai', 'error')
    if (!amount || Number(amount) <= 0) return addToast('Valid amount enter karein', 'error')
    if (paymentMode === 'discount' && !partyId) {
      return addToast('Kassar / Discount entry ke liye Party select karna zaroori hai', 'error')
    }
    if (paymentMode === 'cross' && (!partyId || !toPartyId)) {
      return addToast('Cross Payment ke liye From Party aur To Party dono select karein', 'error')
    }
    if (paymentMode === 'cross' && partyId === toPartyId) {
      return addToast('From Party aur To Party alag alag honi chahiye', 'error')
    }
    if (!partyId && !description.trim()) {
      return addToast('Agar Party select nahi ki to Description (e.g. Shop Kharch / Cash Detail) zaroori hai', 'error')
    }

    setSaving(true)
    try {
      await wsFetch('/daybook', {
        method: 'POST',
        token,
        body: {
          entry_date: selectedDate,
          direction,
          payment_mode: paymentMode,
          amount: Number(amount),
          party_id: partyId ? Number(partyId) : null,
          to_party_id: paymentMode === 'cross' && toPartyId ? Number(toPartyId) : null,
          reference_no: referenceNo.trim(),
          description: description.trim() || (paymentMode === 'discount' ? 'Kassar / Settlement Discount' : ''),
          photo_url: photoUrl,
          force_duplicate: allowDuplicateEntry
        }
      })
      const modeText = paymentMode === 'discount' ? 'KASSAR/DISCOUNT' : paymentMode.toUpperCase()
      addToast(`✅ Day Book ${direction.toUpperCase()} (${modeText}) entry save ho gayi`, 'success')
      setAmount('')
      setReferenceNo('')
      setDescription('')
      setPhotoUrl('')
      setToPartyId('')
      setAllowDuplicateEntry(false)
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteEntry = async (entry) => {
    if (!window.confirm(`Kya aap ${fmtRs(entry.amount)} ki Day Book entry delete karna chahte hain?`)) return
    try {
      await wsFetch(`/daybook/${entry.id}`, { method: 'DELETE', token })
      addToast('🗑️ Entry delete ho gayi', 'success')
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const todayDateStr = todayPktDate()
  const addedTodayIds = useMemo(
    () => entries.filter((e) => String(e.created_at || '').slice(0, 10) === todayDateStr).map((e) => e.id),
    [entries, todayDateStr]
  )

  const handleBulkMoveEntries = async () => {
    const ids = Array.from(selectedEntryIds)
    if (ids.length === 0) return
    if (!bulkMoveDate) return addToast('Target date select karein', 'error')
    if (bulkMoveDate === selectedDate) return addToast('Target date current date se mukhtalif select karein', 'error')
    if (!window.confirm(`${ids.length} selected Day Book entries ko ${fmtDate(selectedDate)} se ${fmtDate(bulkMoveDate)} par move karein?`)) return
    setBulkBusy(true)
    try {
      const res = await wsFetch('/daybook/bulk-move', {
        method: 'POST',
        token,
        body: {
          entry_ids: ids,
          target_date: bulkMoveDate,
          move_sheets: bulkMoveSheets
        }
      })
      addToast(res.message || '📦 Entries move ho gayin!', 'success')
      setSelectedEntryIds(new Set())
      onRefresh()
    } catch (err) {
      addToast(err.message || 'Bulk move fail ho gaya', 'error')
    } finally {
      setBulkBusy(false)
    }
  }

  const handleBulkDeleteEntries = async () => {
    const ids = Array.from(selectedEntryIds)
    if (ids.length === 0) return
    if (!window.confirm(`Selected ${ids.length} Day Book entries ko permanently DELETE karein?`)) return
    setBulkBusy(true)
    try {
      const res = await wsFetch('/daybook/bulk-delete', {
        method: 'POST',
        token,
        body: { entry_ids: ids }
      })
      addToast(res.message || '🗑️ Entries delete ho gayin', 'success')
      setSelectedEntryIds(new Set())
      onRefresh()
    } catch (err) {
      addToast(err.message || 'Bulk delete fail ho gaya', 'error')
    } finally {
      setBulkBusy(false)
    }
  }

  const moveVisibleRow = async (fromIdx, toIdx) => {
    if (isDayClosed) return
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= displayEntries.length || toIdx >= displayEntries.length) return

    const reorderedVisible = [...displayEntries]
    const [moved] = reorderedVisible.splice(fromIdx, 1)
    reorderedVisible.splice(toIdx, 0, moved)

    // Convert visible order back to ascending register order, then splice into full day's entries preserving hidden rows
    const ascVisible = sortOrder === 'desc' ? [...reorderedVisible].reverse() : reorderedVisible
    const visibleIdSet = new Set(ascVisible.map((x) => x.id))
    let cursor = 0
    const nextFull = localEntries.map((item) => {
      if (visibleIdSet.has(item.id)) {
        const replacement = ascVisible[cursor]
        cursor += 1
        return replacement
      }
      return item
    })

    const prevFull = localEntries
    setLocalEntries(nextFull)

    try {
      await wsFetch('/daybook/reorder', {
        method: 'PUT',
        token,
        body: {
          entry_date: selectedDate,
          ordered_ids: nextFull.map((x) => x.id)
        }
      })
      onRefresh()
    } catch (err) {
      setLocalEntries(prevFull)
      addToast(err.message || 'Tarteeb save nahi ho saki', 'error')
    }
  }

  return (
    <div onPaste={handlePaste}>
      {/* Hybrid Refresh-Safe Day Book Recording Session Timer (Staff, Manager & Super Admin) */}
      <WholesaleSessionBar
        workDate={selectedDate}
        sessionType="daybook"
        token={token}
        addToast={addToast}
        isDayClosed={isDayClosed}
        refreshSignal={entries.length}
        crossSlipsSummary={daybookData?.cross_slips_summary || null}
        onCrossSlipsRequired={(msg) => setCrossSlipsModal({ prompt: msg || '' })}
      />

      {/* Summary Totals Strip (Super Admin & Manager) */}
      {(isAdmin || isSuperAdmin) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12, marginBottom: 16 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(34,197,94,0.28)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🟢 CASH IN (VASOOLI)</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'rgba(34,197,94,0.14)', color: 'var(--green)' }}>
                {entryCounts.cashIn} Entries
              </span>
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--green)', marginTop: 4 }}>{fmtRs(totals.cash_in)}</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(59,130,246,0.28)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🏦 ONLINE IN</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'rgba(59,130,246,0.14)', color: '#3b82f6' }}>
                {entryCounts.onlineIn} Entries
              </span>
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#3b82f6', marginTop: 4 }}>{fmtRs(totals.online_in)}</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(239,68,68,0.28)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🔴 CASH OUT (KHARCH/PAID)</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'rgba(239,68,68,0.14)', color: 'var(--red)' }}>
                {entryCounts.cashOut} Entries
              </span>
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--red)', marginTop: 4 }}>{fmtRs(totals.cash_out)}</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(249,115,22,0.28)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🏦 ONLINE OUT</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'rgba(249,115,22,0.14)', color: '#f97316' }}>
                {entryCounts.onlineOut} Entries
              </span>
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#f97316', marginTop: 4 }}>{fmtRs(totals.online_out)}</div>
          </div>
          {(totals.discount_in > 0 || totals.discount_out > 0) && (
            <div style={{ background: 'var(--bg-surface)', border: '1px solid rgba(168,85,247,0.3)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🏷️ KASSAR / DISCOUNT</span>
                <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'rgba(168,85,247,0.14)', color: '#a855f7' }}>
                  {entryCounts.discountTotal} Entries
                </span>
              </div>
              <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#a855f7', marginTop: 4 }}>
                {fmtRs(totals.discount_in + totals.discount_out)}
              </div>
            </div>
          )}
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>💵 NET DAYBOOK CASH</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 10, background: 'var(--bg-elevated)', color: 'var(--text-primary)' }}>
                {entries.length} Total ({entryCounts.inTotal} IN / {entryCounts.outTotal} OUT)
              </span>
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: totals.net_daybook_cash >= 0 ? 'var(--green)' : 'var(--red)', marginTop: 4 }}>
              {fmtRs(totals.net_daybook_cash)}
            </div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>
              Opening Galla: {fmtRs(totals.opening_cash || 0)} → Closing: <strong style={{ color: 'var(--text-primary)' }}>{fmtRs(totals.closing_cash || 0)}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Physical Register Photo Header Bar */}
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius)',
          padding: '12px 16px',
          marginBottom: 16,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>📖 Physical Day Book Register ({sheets.length} Page Photos)</span>
          {sheets.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              className={`btn btn-sm ${activeSheet?.id === s.id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setActiveSheetIdx(idx)
                if (!splitView) onPreviewPhoto(s.photo_url, `Day Book Register — ${fmtDate(selectedDate)} (${s.caption || `Page ${idx + 1}`})`)
              }}
            >
              📄 {s.caption || `Page ${idx + 1}`}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {(() => {
            const cs = daybookData?.cross_slips_summary
            const csVerified = cs?.status === 'verified'
            const csOverride = cs?.status === 'override'
            const csMismatch = cs?.status === 'mismatch'
            const csBg = csVerified
              ? 'rgba(34,197,94,0.14)'
              : csMismatch
                ? 'rgba(239,68,68,0.14)'
                : 'rgba(245,158,11,0.14)'
            const csCol = csVerified ? 'var(--green)' : csMismatch ? 'var(--red)' : '#d97706'
            const csLabel = csVerified
              ? `📎 Cross Slips ✅ (${cs.attached_slip_count}/${cs.expected_wa_slip_count})`
              : csOverride
                ? `📎 Cross Slips ⚠️ Override (${cs.attached_slip_count})`
                : csMismatch
                  ? `📎 Cross Slips ⚠️ (${cs.attached_slip_count}/${cs.expected_wa_slip_count})`
                  : `📎 Cross Slips (${cs?.attached_slip_count || 0} attached)`
            return (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCrossSlipsModal({ prompt: '' })}
                style={{
                  background: csBg,
                  borderColor: csCol,
                  color: csCol,
                  fontWeight: 800
                }}
                title="WhatsApp Cross Slips pairing, multi-slip attach & dual-ledger sync"
              >
                {csLabel}
              </button>
            )
          })()}
          <input
            ref={sheetInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) handleUploadRegisterSheet(f)
              e.target.value = ''
            }}
          />
          {!isDayClosed && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  if (!aiReady) return addToast('Pehle Super Admin top bar se Gemini AI Key setup karein', 'error')
                  setAiModalSheet({ sheet: null })
                }}
                style={{
                  background: aiReady ? 'linear-gradient(135deg, #6366f1, #8b5cf6)' : 'var(--bg-elevated)',
                  borderColor: aiReady ? '#6366f1' : 'var(--border)',
                  color: aiReady ? '#fff' : 'var(--text-muted)'
                }}
              >
                🤖 AI Scan Register Page
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => sheetInputRef.current?.click()}
                disabled={uploadingSheet}
              >
                {uploadingSheet ? '⏳ Uploading...' : '📸 Upload Register Photo'}
              </button>
            </>
          )}
          {sheets.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setSplitView((v) => !v)}
            >
              {splitView ? '🗖 Hide Split-View' : '📖 Show Split-Screen Register'}
            </button>
          )}
        </div>
      </div>

      {/* Main Layout */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: sheets.length > 0 && splitView ? 'minmax(300px, 38%) 1fr' : '1fr',
          gap: 16,
          alignItems: 'start'
        }}
      >
        {sheets.length > 0 && splitView && activeSheet && (
          <div
            style={{
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-bright)',
              borderRadius: 'var(--radius)',
              padding: 12,
              position: 'sticky',
              top: 12
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                📖 {activeSheet.caption || 'Register Page'} ({fmtDate(selectedDate)})
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {!isDayClosed && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ background: aiReady ? 'linear-gradient(135deg, #6366f1, #8b5cf6)' : 'var(--bg-elevated)', borderColor: aiReady ? '#6366f1' : 'var(--border)', color: aiReady ? '#fff' : 'var(--text-muted)' }}
                    onClick={() => {
                      if (!aiReady) return addToast('Pehle Super Admin top bar se Gemini AI Key setup karein', 'error')
                      setAiModalSheet({ sheet: activeSheet })
                    }}
                  >
                    🤖 AI Scan Sheet
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onPreviewPhoto(activeSheet.photo_url, `Register ${fmtDate(selectedDate)}`)}
                >
                  🔍 Full Zoom
                </button>
                {!isDayClosed && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => handleDeleteSheet(activeSheet)}
                  >
                    🗑️
                  </button>
                )}
              </div>
            </div>
            <WholesaleZoomableImage
              src={activeSheet.photo_url}
              alt="Physical Day Book Register"
              maxHeight="68vh"
              onOpenFullscreen={() => onPreviewPhoto(activeSheet.photo_url, `Register ${fmtDate(selectedDate)}`, sheets.map((s) => s.photo_url))}
            />
          </div>
        )}

        <div>
          {!isDayClosed && (
            <form
              onSubmit={handleCreateEntry}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-bright)',
                borderRadius: 'var(--radius)',
                padding: 16,
                marginBottom: 16
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>⚡ Add Day Book IN / OUT / Kassar Entry</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onOpenNewParty('both')}
                >
                  ➕ New Party
                </button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                <div style={{ flex: '0 0 140px' }}>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>In / Out *</label>
                  <div style={{ display: 'flex', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', padding: 3, border: '1px solid var(--border)' }}>
                    <button
                      type="button"
                      onClick={() => setDirection('in')}
                      style={{
                        flex: 1, border: 'none', borderRadius: 4, padding: '6px 8px', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 800,
                        whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                        background: direction === 'in' ? 'var(--green)' : 'transparent',
                        color: direction === 'in' ? '#fff' : 'var(--text-secondary)'
                      }}
                    >
                      🟢 IN
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection('out')}
                      style={{
                        flex: 1, border: 'none', borderRadius: 4, padding: '6px 8px', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 800,
                        whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                        background: direction === 'out' ? 'var(--red)' : 'transparent',
                        color: direction === 'out' ? '#fff' : 'var(--text-secondary)'
                      }}
                    >
                      🔴 OUT
                    </button>
                  </div>
                </div>

                <div style={{ flex: '0 0 225px' }}>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Mode *</label>
                  <div style={{ display: 'flex', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', padding: 3, border: '1px solid var(--border)', gap: 2 }}>
                    {[
                      { id: 'cash', label: '💵 Cash', bg: 'var(--brand)' },
                      { id: 'online', label: '🏦 Online', bg: '#3b82f6' },
                      { id: 'discount', label: '🏷️ Kassar', bg: '#a855f7' },
                      { id: 'cross', label: '🔄 Cross', bg: '#0ea5e9' }
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPaymentMode(m.id)}
                        title={m.id === 'discount' ? 'Party Kassar / Rebate — Cash mein farq dale baghair Khata kam karein' : ''}
                        style={{
                          flex: 1, border: 'none', borderRadius: 4, padding: '6px 6px', cursor: 'pointer', fontSize: '0.72rem', fontWeight: 700,
                          whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 3,
                          background: paymentMode === m.id ? m.bg : 'transparent',
                          color: paymentMode === m.id ? '#fff' : 'var(--text-secondary)'
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ gridColumn: 'span 2' }}>
                  <label className="form-label" style={{ fontSize: '0.72rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                    <span>
                      Party Ledger {paymentMode === 'discount' ? '* (Kassar ke liye Zaroori)' : '(Select karein agar Khata hit karna hai)'}
                    </span>
                    {selectedPartyObj && (
                      <span style={{ color: formatBalanceBadge(selectedPartyObj.net_balance).color, fontWeight: 800 }}>
                        Running Bal: {formatBalanceBadge(selectedPartyObj.net_balance).text}
                        {Number(amount) > 0 && projectedBalance !== null && (
                          <span style={{ marginLeft: 6, color: 'var(--brand)' }}>
                            → New: {formatBalanceBadge(projectedBalance).text}
                          </span>
                        )}
                      </span>
                    )}
                  </label>
                  <WholesalePartySearchSelect
                    parties={parties}
                    value={partyId}
                    prioritizeTypes={direction === 'out' && paymentMode !== 'cross' ? ['vendor', 'both'] : ['customer', 'both']}
                    emptyLabel={
                      paymentMode === 'cross'
                        ? '— From Party (Jis ne bheji) —'
                        : paymentMode === 'discount'
                          ? '— Select Party for Kassar / Discount —'
                          : '— General Cash / Shop Expense (No Party Ledger) —'
                    }
                    onChange={(val) => setPartyId(val)}
                  />
                </div>

                {paymentMode === 'cross' && (
                  <div style={{ gridColumn: 'span 2' }}>
                    <label className="form-label" style={{ fontSize: '0.72rem' }}>To Party (Jis ko mili / Vendor) *</label>
                    <WholesalePartySearchSelect
                      parties={parties}
                      value={toPartyId}
                      prioritizeTypes={['vendor', 'both']}
                      emptyLabel="— Select To Party (Vendor / Receiver) —"
                      onChange={(val) => setToPartyId(val)}
                    />
                  </div>
                )}

                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Amount (Rs) *</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    className="form-input"
                    placeholder="e.g. 50000"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>
                    Description {!partyId ? '*' : '(Optional)'}
                  </label>
                  <input
                    className="form-input"
                    placeholder={
                      paymentMode === 'discount'
                        ? 'e.g. Kassar / Hisaab settle'
                        : !partyId
                          ? 'e.g. Chai / Bijli Bill / Cash'
                          : 'e.g. Meezan Bank TID'
                    }
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    required={!partyId}
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.72rem' }}>Ref / TID #</label>
                  <input
                    className="form-input"
                    placeholder="Optional"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                  />
                </div>

                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    ref={slipInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) handleUploadSlip(f)
                      e.target.value = ''
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => slipInputRef.current?.click()}
                    disabled={uploadingSlip}
                    style={{ color: photoUrl ? 'var(--green)' : undefined }}
                    title="Attach online payment screenshot / slip"
                  >
                    {uploadingSlip ? '⏳' : photoUrl ? '✅ Slip' : '📷'}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving || uploadingSlip}
                    style={{ flex: 1, justifyContent: 'center', whiteSpace: 'nowrap' }}
                  >
                    {saving ? 'Saving...' : '➕ Add Entry'}
                  </button>
                </div>
              </div>
              <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                <label style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: '0.73rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  padding: '3px 9px',
                  borderRadius: 7,
                  background: allowDuplicateEntry ? 'rgba(245,158,11,0.16)' : 'transparent',
                  border: `1px solid ${allowDuplicateEntry ? 'rgba(245,158,11,0.45)' : 'var(--border)'}`,
                  color: allowDuplicateEntry ? '#d97706' : 'var(--text-muted)'
                }}>
                  <input
                    type="checkbox"
                    checked={allowDuplicateEntry}
                    onChange={(ev) => setAllowDuplicateEntry(ev.target.checked)}
                  />
                  <span>🔁 Allow Duplicate Save (same party/amount 2nd entry)</span>
                </label>
              </div>
            </form>
          )}

          {/* Filter Pills */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: `All (${entries.length})` },
                { id: 'in', label: `🟢 IN Only (${entryCounts.inTotal})` },
                { id: 'out', label: `🔴 OUT Only (${entryCounts.outTotal})` }
              ].map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`btn btn-sm ${dirFilter === d.id ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setDirFilter(d.id)}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {[
                { id: 'all', label: `All Modes (${entries.length})` },
                { id: 'cash', label: `💵 Cash (${entryCounts.cashTotal})` },
                { id: 'online', label: `🏦 Online (${entryCounts.onlineTotal})` },
                { id: 'discount', label: `🏷️ Kassar (${entryCounts.discountTotal})` },
                { id: 'cross', label: `🔄 Cross (${entryCounts.crossTotal})` }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`btn btn-sm ${modeFilter === m.id ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setModeFilter(m.id)}
                >
                  {m.label}
                </button>
              ))}
              <select className="form-input" value={partyTypeFilter} onChange={(e) => setPartyTypeFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
                <option value="all">📋 All Entries ({entries.length})</option>
                <option value="party">📒 Party Ledger ({entryCounts.partyTotal})</option>
                <option value="general">🏪 Shop Kharch / General ({entryCounts.generalTotal})</option>
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title="Physical Register Line Order: Top-to-Bottom ya Bottom-to-Top switch karein"
                onClick={() => setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
                style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}
              >
                {sortOrder === 'asc' ? '⬇️ Top → Bottom' : '⬆️ Bottom → Top'}
              </button>
              <input
                className="form-input"
                placeholder="🔍 Search Party, Note, Ref..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: 190 }}
              />
            </div>
          </div>

          {/* Bulk Move / Delete Toolbar (Always shows smart 'Select Added Today' helper when entries exist) */}
          {entries.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                marginBottom: 10,
                padding: '8px 12px',
                borderRadius: 'var(--radius)',
                background: selectedEntryIds.size > 0 ? 'rgba(99,102,241,0.1)' : 'var(--bg-surface)',
                border: `1px solid ${selectedEntryIds.size > 0 ? 'rgba(99,102,241,0.42)' : 'var(--border)'}`,
                fontSize: '0.75rem'
              }}
            >
              {selectedEntryIds.size === 0 ? (
                <>
                  <span style={{ fontWeight: 700, color: 'var(--text-muted)' }}>📦 Bulk Move / Delete:</span>
                  {addedTodayIds.length > 0 && selectedDate !== todayDateStr && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setSelectedEntryIds(new Set(addedTodayIds))}
                      style={{ borderColor: 'rgba(245,158,11,0.55)', color: '#d97706', fontWeight: 800, fontSize: '0.72rem' }}
                      title={`Aaj (${fmtDate(todayDateStr)}) jo ${addedTodayIds.length} entries is date par save huin, unko 1 click mein select karein`}
                    >
                      ⚡ Select Added Today ({addedTodayIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSelectedEntryIds(new Set(regularEntries.map((x) => x.id)))}
                    style={{ fontSize: '0.72rem' }}
                  >
                    ☑️ Select All ({regularEntries.length})
                  </button>
                  {isDayClosed && isSuperAdmin && onReopenDay && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onReopenDay(selectedDate)}
                      style={{ marginLeft: 'auto', borderColor: 'rgba(245,158,11,0.55)', color: '#d97706', fontWeight: 800, fontSize: '0.72rem' }}
                    >
                      🔓 Open Day ({fmtDate(selectedDate)}) to Edit/Move
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span style={{ fontWeight: 800, color: '#6366f1' }}>✅ {selectedEntryIds.size} Selected</span>
                  {isDayClosed ? (
                    <>
                      <span style={{ color: '#d97706', fontWeight: 700 }}>🔒 {fmtDate(selectedDate)} Closed hai</span>
                      {isSuperAdmin && onReopenDay && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => onReopenDay(selectedDate)}
                          style={{ background: '#d97706', borderColor: '#d97706', fontSize: '0.72rem', fontWeight: 800 }}
                        >
                          🔓 Open Day ({fmtDate(selectedDate)})
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>Move to:</span>
                      <input
                        type="date"
                        className="form-input"
                        value={bulkMoveDate}
                        onChange={(e) => setBulkMoveDate(e.target.value)}
                        style={{ width: 136, padding: '3px 7px', fontSize: '0.74rem' }}
                      />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.71rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={bulkMoveSheets}
                          onChange={(e) => setBulkMoveSheets(e.target.checked)}
                        />
                        <span>Sheet photo bhi</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={bulkBusy || !bulkMoveDate || bulkMoveDate === selectedDate}
                        onClick={handleBulkMoveEntries}
                        style={{ fontSize: '0.73rem', fontWeight: 800 }}
                      >
                        {bulkBusy ? 'Moving...' : `📦 Move (${selectedEntryIds.size}) → ${fmtDate(bulkMoveDate)}`}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={bulkBusy}
                        onClick={handleBulkDeleteEntries}
                        style={{ fontSize: '0.73rem', fontWeight: 800 }}
                      >
                        🗑️ Delete ({selectedEntryIds.size})
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSelectedEntryIds(new Set())}
                    style={{ marginLeft: 'auto', fontSize: '0.72rem' }}
                  >
                    ✕ Clear
                  </button>
                </>
              )}
            </div>
          )}

          {/* Day Book Regular IN | OUT Box (Cross-marked entries move cleanly to the dedicated Cross section below!) */}
          {modeFilter !== 'cross' && (
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
            {/* Entry Count & Filtered Totals Bar */}
            <div style={{ padding: '8px 14px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, fontSize: '0.76rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 800, color: 'var(--text-primary)' }}>
                  📋 Entries: {displayEntries.length}{displayEntries.length !== entries.length ? ` of ${entries.length}` : ''}
                </span>
                <span style={{ fontWeight: 700, color: 'var(--green)' }}>
                  🟢 IN: {filteredStats.inCount} ({fmtRs(filteredStats.inSum)})
                </span>
                <span style={{ fontWeight: 700, color: 'var(--red)' }}>
                  🔴 OUT: {filteredStats.outCount} ({fmtRs(filteredStats.outSum)})
                </span>
                {isAsRecorded ? (
                  <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#6366f1', background: 'rgba(99,102,241,0.14)', border: '1px solid rgba(99,102,241,0.35)', padding: '2px 8px', borderRadius: 99 }}>
                    📖 Register Tally — As Recorded (Cross Inline)
                  </span>
                ) : crossPairsList.length > 0 ? (
                  <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#6366f1', background: 'rgba(99,102,241,0.12)', padding: '2px 8px', borderRadius: 99 }}>
                    🔁 {crossPairsList.length} Cross Pairs neeche
                  </span>
                ) : null}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {!isDayClosed && !showSideBySide && displayEntries.length > 1 && (
                  <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                    ⠿ Row drag kar ke tarteeb badlein
                  </span>
                )}
                {isAsRecorded && dirFilter === 'all' && (
                  <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(99,102,241,0.4)' }}>
                    <button
                      type="button"
                      onClick={() => setAsRecordedSubLayout('list')}
                      style={{
                        padding: '3px 8px',
                        border: 'none',
                        fontSize: '0.69rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        background: asRecordedSubLayout === 'list' ? '#6366f1' : 'var(--bg-surface)',
                        color: asRecordedSubLayout === 'list' ? '#fff' : '#6366f1'
                      }}
                      title="Tamam lines 1, 2, 3 sequential order mein dekhein"
                    >
                      ☰ Line-by-Line
                    </button>
                    <button
                      type="button"
                      onClick={() => setAsRecordedSubLayout('side_by_side')}
                      style={{
                        padding: '3px 8px',
                        border: 'none',
                        borderLeft: '1px solid rgba(99,102,241,0.35)',
                        fontSize: '0.69rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        background: asRecordedSubLayout === 'side_by_side' ? '#6366f1' : 'var(--bg-surface)',
                        color: asRecordedSubLayout === 'side_by_side' ? '#fff' : '#6366f1'
                      }}
                      title="IN aur OUT columns side-by-side (Cross inline)"
                    >
                      ◫ IN | OUT
                    </button>
                  </div>
                )}
                <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    onClick={() => setLayoutMode('side_by_side')}
                    style={{
                      padding: '4px 10px',
                      border: 'none',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: layoutMode === 'side_by_side' ? 'var(--brand)' : 'var(--bg-surface)',
                      color: layoutMode === 'side_by_side' ? '#fff' : 'var(--text-secondary)'
                    }}
                    title="IN (Left) aur OUT (Right) side-by-side dekhein (Cross neeche)"
                  >
                    ◫ Side-by-Side (IN | OUT)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode('list')}
                    style={{
                      padding: '4px 10px',
                      border: 'none',
                      borderLeft: '1px solid var(--border)',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: layoutMode === 'list' ? 'var(--brand)' : 'var(--bg-surface)',
                      color: layoutMode === 'list' ? '#fff' : 'var(--text-secondary)'
                    }}
                    title="Classic single table list view (Cross neeche)"
                  >
                    ☰ List View
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode('as_recorded')}
                    style={{
                      padding: '4px 10px',
                      border: 'none',
                      borderLeft: '1px solid var(--border)',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: isAsRecorded ? '#6366f1' : 'var(--bg-surface)',
                      color: isAsRecorded ? '#fff' : 'var(--text-secondary)'
                    }}
                    title="Register se tally karne ke liye tamam entries (Cross samait) exact recorded line-wise order mein dekhein"
                  >
                    📖 As Recorded
                  </button>
                </div>
              </div>
            </div>

            {showSideBySide ? (() => {
              const sideInRows = displayEntries.filter((e) => e.direction !== 'out')
              const sideOutRows = displayEntries.filter((e) => e.direction === 'out')
              const renderSideColumn = (rows, sideDir) => {
                const isOutCol = sideDir === 'out'
                const colTotal = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, borderRight: !isOutCol ? '1px solid var(--border)' : 'none' }}>
                    <div style={{
                      padding: '8px 12px',
                      background: isOutCol ? 'rgba(239,68,68,0.08)' : 'rgba(34,197,94,0.08)',
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8
                    }}>
                      <span style={{ fontSize: '0.76rem', fontWeight: 800, color: isOutCol ? 'var(--red)' : 'var(--green)' }}>
                        {isOutCol ? `🔴 OUT — Paid / Kharch (${rows.length})` : `🟢 IN — Vasooli / Aamad (${rows.length})`}
                      </span>
                      <span style={{ fontSize: '0.78rem', fontWeight: 800, fontFamily: 'monospace', color: isOutCol ? 'var(--red)' : 'var(--green)' }}>
                        {fmtRs(colTotal)}
                      </span>
                    </div>
                    {rows.length === 0 ? (
                      <div style={{ padding: 28, textAlign: 'center', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        Is side par koi entry nahi hai.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        {rows.map((e, rIdx) => {
                          const linkedParty = e.party_id ? partyByIdMap.get(Number(e.party_id)) : null
                          const partyBalBadge = linkedParty ? formatBalanceBadge(linkedParty.net_balance) : null
                          const modeStyle = e.payment_mode === 'online'
                            ? { bg: 'rgba(59,130,246,0.14)', color: '#3b82f6', label: 'ONLINE' }
                            : e.payment_mode === 'cross'
                              ? { bg: 'rgba(14,165,233,0.14)', color: '#0ea5e9', label: 'CROSS' }
                              : e.payment_mode === 'discount'
                                ? { bg: 'rgba(168,85,247,0.14)', color: '#a855f7', label: 'KASSAR' }
                                : { bg: 'var(--bg-elevated)', color: 'var(--text-secondary)', label: 'CASH' }
                          const isRowChecked = selectedEntryIds.has(e.id)
                          const slipPhotos = Array.isArray(e.all_photos) && e.all_photos.length > 0
                            ? e.all_photos
                            : (e.photo_url ? [e.photo_url] : [])
                          return (
                            <div
                              key={e.id}
                              style={{
                                padding: '9px 11px',
                                borderBottom: '1px solid var(--border)',
                                background: isRowChecked ? 'rgba(99,102,241,0.08)' : (e.cross_pair_id ? 'rgba(99,102,241,0.04)' : 'transparent'),
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 5
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, minWidth: 0, flex: 1 }}>
                                  <input
                                    type="checkbox"
                                    checked={isRowChecked}
                                    onChange={(ev) => {
                                      setSelectedEntryIds((prev) => {
                                        const next = new Set(prev)
                                        if (ev.target.checked) next.add(e.id)
                                        else next.delete(e.id)
                                        return next
                                      })
                                    }}
                                    style={{ marginTop: 3, flexShrink: 0 }}
                                  />
                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                      <span style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                        #{rIdx + 1}
                                      </span>
                                      <span style={{ padding: '1px 6px', borderRadius: 6, fontSize: '0.64rem', fontWeight: 800, background: modeStyle.bg, color: modeStyle.color }}>
                                        {modeStyle.label}
                                      </span>
                                      {e.cross_pair_id && (
                                        <span
                                          style={{ padding: '1px 6px', borderRadius: 6, fontSize: '0.64rem', fontWeight: 800, background: 'rgba(99,102,241,0.15)', color: '#6366f1' }}
                                          title={e.cross_counterpart_name ? `Cross ${isOutCol ? '← From' : '→ To'}: ${e.cross_counterpart_name}` : 'Cross Linked'}
                                        >
                                          🔁 Cross{e.cross_counterpart_name ? ` ${isOutCol ? '←' : '→'} ${e.cross_counterpart_name.slice(0, 15)}` : ''}
                                        </span>
                                      )}
                                      {e.cross_pair_id && e.cross_slip_missing && slipPhotos.length === 0 && (
                                        <span style={{ padding: '1px 6px', borderRadius: 6, fontSize: '0.62rem', fontWeight: 800, background: 'rgba(245,158,11,0.16)', color: '#d97706' }}>
                                          ⚠️ Slip Missing
                                        </span>
                                      )}
                                    </div>
                                    <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-primary)', marginTop: 2 }}>
                                      {e.party_name ? (
                                        <>
                                          {e.party_name}
                                          {e.party_city ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({e.party_city})</span> : null}
                                        </>
                                      ) : (
                                        <span style={{ color: 'var(--text-secondary)' }}>{e.description || 'Shop / General Cash'}</span>
                                      )}
                                    </div>
                                    {(e.reference_no || (e.party_name && e.description)) && (
                                      <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: 1 }}>
                                        {e.party_name && e.description ? e.description : ''}
                                        {e.reference_no ? <span style={{ marginLeft: e.party_name && e.description ? 6 : 0, color: 'var(--brand)', fontWeight: 700 }}>[Ref: {e.reference_no}]</span> : null}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                  <div style={{ fontWeight: 800, fontSize: '0.88rem', fontFamily: 'monospace', color: e.payment_mode === 'discount' ? '#a855f7' : (isOutCol ? 'var(--red)' : 'var(--green)') }}>
                                    {isOutCol ? '-' : '+'}{fmtRs(e.amount)}
                                  </div>
                                  {partyBalBadge && (
                                    <div style={{ fontSize: '0.64rem', fontWeight: 800, color: partyBalBadge.color, marginTop: 2 }}>
                                      {partyBalBadge.text}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                {!isDayClosed && e.payment_mode !== 'discount' && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => setCrossSlipsModal({ prompt: '', initialEntry: e })}
                                    style={{
                                      padding: '2px 7px',
                                      fontSize: '0.68rem',
                                      fontWeight: 800,
                                      color: e.cross_pair_id ? '#6366f1' : '#2563eb',
                                      borderColor: e.cross_pair_id ? 'rgba(99,102,241,0.45)' : 'rgba(37,99,235,0.35)'
                                    }}
                                    title={e.cross_pair_id ? 'View / Manage Cross Slip Pair' : 'Is entry ko manually Cross mark karein'}
                                  >
                                    {e.cross_pair_id ? '🔁 Slips' : '🔁 Cross'}
                                  </button>
                                )}
                                {slipPhotos.length > 0 && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    style={{ padding: '2px 7px', fontSize: '0.68rem' }}
                                    onClick={() => onPreviewPhoto(
                                      slipPhotos[0],
                                      `${e.cross_pair_id ? '🔁 Cross Slip' : 'Payment Slip'} — ${e.party_name || e.description}`,
                                      slipPhotos
                                    )}
                                  >
                                    🖼️{slipPhotos.length > 1 ? ` ${slipPhotos.length}` : ''}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ padding: '2px 6px', fontSize: '0.68rem' }}
                                  onClick={() => { setEditingMode('duplicate'); setEditingEntry({ ...e }) }}
                                  title="Duplicate Entry"
                                >
                                  📋
                                </button>
                                {(!isDayClosed || isSuperAdmin) && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    style={{ padding: '2px 6px', fontSize: '0.68rem' }}
                                    onClick={() => { setEditingMode('edit'); setEditingEntry({ ...e }) }}
                                    title="Edit Entry"
                                  >
                                    ✏️
                                  </button>
                                )}
                                {!isDayClosed && (
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    style={{ padding: '2px 6px', fontSize: '0.68rem' }}
                                    onClick={() => handleDeleteEntry(e)}
                                    title="Delete Entry"
                                  >
                                    🗑️
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              }
              return (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
                  {renderSideColumn(sideInRows, 'in')}
                  {renderSideColumn(sideOutRows, 'out')}
                </div>
              )
            })() : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '10px 8px', width: 32, textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={displayEntries.length > 0 && displayEntries.every((x) => selectedEntryIds.has(x.id))}
                        onChange={(ev) => {
                          if (ev.target.checked) setSelectedEntryIds(new Set(displayEntries.map((x) => x.id)))
                          else setSelectedEntryIds(new Set())
                        }}
                        title="Select all visible entries for Bulk Move / Delete"
                      />
                    </th>
                    <th style={{ padding: '10px 10px', width: 78 }}>#</th>
                    <th style={{ padding: '10px 12px' }}>Type</th>
                    <th style={{ padding: '10px 12px' }}>Mode</th>
                    <th style={{ padding: '10px 12px' }}>Party / Head</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Party Running Balance</th>
                    <th style={{ padding: '10px 12px' }}>Description / Ref</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Amount</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>Slip</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {displayEntries.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>
                        {!isAsRecorded && crossPairsList.length > 0
                          ? 'Baaqi tamam entries neeche Cross Entries section mein move ho chuki hain.'
                          : 'Is date par koi Day Book IN / OUT entry nahi hai.'}
                      </td>
                    </tr>
                  ) : (
                    displayEntries.map((e, idx) => {
                      const serialNo = sortOrder === 'asc' ? idx + 1 : displayEntries.length - idx
                      const regRank = lineRankById.get(e.id)
                      const linkedParty = e.party_id ? partyByIdMap.get(Number(e.party_id)) : null
                      const partyBalBadge = linkedParty ? formatBalanceBadge(linkedParty.net_balance) : null
                      const modeStyle = e.payment_mode === 'online'
                        ? { bg: 'rgba(59,130,246,0.14)', color: '#3b82f6', label: '🏦 ONLINE' }
                        : e.payment_mode === 'cross'
                          ? { bg: 'rgba(14,165,233,0.14)', color: '#0ea5e9', label: '🔄 CROSS' }
                          : e.payment_mode === 'discount'
                            ? { bg: 'rgba(168,85,247,0.14)', color: '#a855f7', label: '🏷️ KASSAR' }
                            : { bg: 'var(--bg-elevated)', color: 'var(--text-primary)', label: '💵 CASH' }
                      const isDragging = draggingId === e.id
                      const isDragOver = dragOverId === e.id && draggingId !== e.id
                      const canReorder = !isDayClosed && displayEntries.length > 1
                      const isRowChecked = selectedEntryIds.has(e.id)
                      return (
                        <tr
                          key={e.id}
                          draggable={canReorder}
                          onDragStart={(ev) => {
                            if (!canReorder) return
                            setDraggingId(e.id)
                            ev.dataTransfer.effectAllowed = 'move'
                            try { ev.dataTransfer.setData('text/plain', String(e.id)) } catch (_) {}
                          }}
                          onDragOver={(ev) => {
                            if (!canReorder || !draggingId || draggingId === e.id) return
                            ev.preventDefault()
                            ev.dataTransfer.dropEffect = 'move'
                            if (dragOverId !== e.id) setDragOverId(e.id)
                          }}
                          onDragLeave={() => {
                            if (dragOverId === e.id) setDragOverId(null)
                          }}
                          onDrop={(ev) => {
                            if (!canReorder) return
                            ev.preventDefault()
                            const srcId = draggingId
                            setDraggingId(null)
                            setDragOverId(null)
                            if (!srcId || srcId === e.id) return
                            const fromIdx = displayEntries.findIndex((x) => x.id === srcId)
                            const toIdx = idx
                            moveVisibleRow(fromIdx, toIdx)
                          }}
                          onDragEnd={() => {
                            setDraggingId(null)
                            setDragOverId(null)
                          }}
                          style={{
                            borderTop: isDragOver ? '2.5px solid #8b5cf6' : '1px solid var(--border)',
                            background: isDragOver ? 'rgba(139,92,246,0.09)' : isRowChecked ? 'rgba(99,102,241,0.07)' : isDragging ? 'rgba(139,92,246,0.05)' : (e.cross_pair_id ? 'rgba(99,102,241,0.045)' : undefined),
                            opacity: isDragging ? 0.55 : 1,
                            fontSize: '0.82rem',
                            transition: 'background 0.12s ease'
                          }}
                        >
                          <td style={{ padding: '8px 8px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={isRowChecked}
                              onChange={(ev) => {
                                setSelectedEntryIds((prev) => {
                                  const next = new Set(prev)
                                  if (ev.target.checked) next.add(e.id)
                                  else next.delete(e.id)
                                  return next
                                })
                              }}
                            />
                          </td>
                          <td
                            style={{
                              padding: '8px 10px',
                              whiteSpace: 'nowrap',
                              cursor: canReorder ? 'grab' : 'default',
                              userSelect: 'none'
                            }}
                            title={canReorder ? 'Drag kar ke upar ya neeche move karein' : undefined}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              {canReorder && (
                                <span style={{ color: 'var(--text-muted)', fontSize: '0.88rem', lineHeight: 1 }}>⠿</span>
                              )}
                              <div>
                                <div style={{ fontWeight: 800, fontSize: '0.79rem', color: 'var(--text-secondary)' }}>
                                  {serialNo}
                                </div>
                                {regRank && regRank.lineNo !== serialNo && (
                                  <div style={{ fontSize: '0.63rem', fontWeight: 700, color: regRank.dir === 'IN' ? 'var(--green)' : 'var(--red)' }}>
                                    {regRank.dir} #{regRank.lineNo}
                                  </div>
                                )}
                              </div>
                              {canReorder && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, marginLeft: 2 }}>
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => moveVisibleRow(idx, idx - 1)}
                                    title="1 line upar karein"
                                    style={{
                                      border: 'none', background: 'transparent', padding: '0 2px', fontSize: '0.56rem',
                                      cursor: idx === 0 ? 'default' : 'pointer', opacity: idx === 0 ? 0.25 : 0.7, color: 'var(--text-secondary)', lineHeight: 1
                                    }}
                                  >
                                    ▲
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === displayEntries.length - 1}
                                    onClick={() => moveVisibleRow(idx, idx + 1)}
                                    title="1 line neeche karein"
                                    style={{
                                      border: 'none', background: 'transparent', padding: '0 2px', fontSize: '0.56rem',
                                      cursor: idx === displayEntries.length - 1 ? 'default' : 'pointer', opacity: idx === displayEntries.length - 1 ? 0.25 : 0.7, color: 'var(--text-secondary)', lineHeight: 1
                                    }}
                                  >
                                    ▼
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 12,
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                background: e.direction === 'in' ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.14)',
                                color: e.direction === 'in' ? 'var(--green)' : 'var(--red)'
                              }}
                            >
                              {e.direction === 'in' ? '🟢 IN' : '🔴 OUT'}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                              <span
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 12,
                                  fontSize: '0.7rem',
                                  fontWeight: 700,
                                  background: modeStyle.bg,
                                  color: modeStyle.color
                                }}
                              >
                                {modeStyle.label}
                              </span>
                              {e.cross_pair_id && (
                                <span
                                  style={{
                                    padding: '2px 7px',
                                    borderRadius: 10,
                                    fontSize: '0.64rem',
                                    fontWeight: 800,
                                    background: 'rgba(99,102,241,0.14)',
                                    color: '#6366f1',
                                    whiteSpace: 'nowrap'
                                  }}
                                  title={e.cross_counterpart_name ? `Cross Linked ${e.direction === 'in' ? '→ To' : '← From'}: ${e.cross_counterpart_name}` : 'Linked Cross Slip Pair'}
                                >
                                  🔁 Cross{e.cross_counterpart_name ? ` ${e.direction === 'in' ? '→' : '←'} ${e.cross_counterpart_name.slice(0, 16)}` : ''}
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: 600 }}>
                            {e.party_name ? (
                              <span>
                                📒 {e.party_name}
                                {e.party_city ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({e.party_city})</span> : null}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--text-secondary)' }}>🏪 Shop / General Cash</span>
                            )}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                            {partyBalBadge ? (
                              <span
                                style={{
                                  padding: '3px 9px',
                                  borderRadius: 8,
                                  fontSize: '0.74rem',
                                  fontWeight: 800,
                                  background: partyBalBadge.bg,
                                  color: partyBalBadge.color,
                                  border: `1px solid ${partyBalBadge.border}`
                                }}
                              >
                                {partyBalBadge.text}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '10px 12px', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                            {e.description || '—'}
                            {e.reference_no ? <span style={{ marginLeft: 6, color: 'var(--brand)', fontWeight: 600 }}>[Ref: {e.reference_no}]</span> : null}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: e.payment_mode === 'discount' ? '#a855f7' : (e.direction === 'in' ? 'var(--green)' : 'var(--red)') }}>
                            {e.direction === 'in' ? '+' : '-'}{fmtRs(e.amount)}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            {(() => {
                              const slipPhotos = Array.isArray(e.all_photos) && e.all_photos.length > 0
                                ? e.all_photos
                                : (e.photo_url ? [e.photo_url] : [])
                              if (slipPhotos.length === 0) {
                                if (e.cross_pair_id && e.cross_slip_missing) {
                                  return (
                                    <span style={{ padding: '2px 6px', borderRadius: 8, fontSize: '0.64rem', fontWeight: 800, background: 'rgba(245,158,11,0.16)', color: '#d97706', whiteSpace: 'nowrap' }}>
                                      ⚠️ Missing
                                    </span>
                                  )
                                }
                                return '—'
                              }
                              return (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => onPreviewPhoto(
                                    slipPhotos[0],
                                    `${e.cross_pair_id ? '🔁 Cross Slip' : 'Payment Slip'} — ${e.party_name || e.description}`,
                                    slipPhotos
                                  )}
                                  title={slipPhotos.length > 1 ? `${slipPhotos.length} slips attached — click kar ke dekhein` : 'View slip photo'}
                                >
                                  🖼️{slipPhotos.length > 1 ? ` ${slipPhotos.length}` : ''}
                                </button>
                              )
                            })()}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
                              {!isDayClosed && e.payment_mode !== 'discount' && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setCrossSlipsModal({ prompt: '', initialEntry: e })}
                                  title={e.cross_pair_id ? 'View / Manage Cross Slip Pair' : 'Is entry ko manually Cross mark karein'}
                                  style={{ color: '#6366f1', fontWeight: 800 }}
                                >
                                  🔁
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setEditingMode('duplicate')
                                  setEditingEntry({ ...e })
                                }}
                                title="Duplicate Entry (Copy kar ke same ya doosri date par save karein)"
                              >
                                📋
                              </button>
                              {(!isDayClosed || isSuperAdmin) && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    setEditingMode('edit')
                                    setEditingEntry({ ...e })
                                  }}
                                  title="Edit Day Book Entry"
                                >
                                  ✏️
                                </button>
                              )}
                              {!isDayClosed && (
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={() => handleDeleteEntry(e)}
                                  title="Delete Entry"
                                >
                                  🗑️
                                </button>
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
            )}
          </div>
          )}

          {/* Dedicated Bottom Section: 🔁 Marked Cross Entries (Hidden in As-Recorded Register Tally mode!) */}
          {((!isAsRecorded && crossPairsList.length > 0) || modeFilter === 'cross') && (
            <div
              style={{
                marginTop: modeFilter === 'cross' ? 0 : 14,
                background: 'var(--bg-surface)',
                border: '1px solid rgba(99,102,241,0.35)',
                borderRadius: 'var(--radius)',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  padding: '9px 14px',
                  background: 'rgba(99,102,241,0.1)',
                  borderBottom: '1px solid rgba(99,102,241,0.22)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#6366f1' }}>
                    🔁 Cross Entries ({crossPairsList.length} {crossPairsList.length === 1 ? 'Pair' : 'Pairs'})
                  </span>
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                    Total: {fmtRs(crossPairsTotal)}
                  </span>
                  <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>
                    • Customer → Vendor direct transfers (dono ledgers par synced)
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setCrossSlipsModal({ prompt: '', initialStep: 2 })}
                  style={{ fontWeight: 800, color: '#6366f1', borderColor: 'rgba(99,102,241,0.45)' }}
                >
                  📎 Upload / Manage Slips
                </button>
              </div>

              {crossPairsList.length === 0 ? (
                <div style={{ padding: 26, textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Is date par abhi koi Cross Pair mark nahi hua.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {crossPairsList.map((pair, pIdx) => {
                    const inE = pair.inEntry
                    const outE = pair.outEntry
                    const inPartyBal = inE?.party_id ? partyByIdMap.get(Number(inE.party_id)) : null
                    const outPartyBal = outE?.party_id ? partyByIdMap.get(Number(outE.party_id)) : null
                    const inBalBadge = inPartyBal ? formatBalanceBadge(inPartyBal.net_balance) : null
                    const outBalBadge = outPartyBal ? formatBalanceBadge(outPartyBal.net_balance) : null
                    return (
                      <div
                        key={pair.pairId}
                        style={{
                          padding: '10px 14px',
                          borderBottom: pIdx < crossPairsList.length - 1 ? '1px solid var(--border)' : 'none',
                          display: 'grid',
                          gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr) auto',
                          alignItems: 'center',
                          gap: 12
                        }}
                      >
                        {/* IN Side */}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.66rem', fontWeight: 800, fontFamily: 'monospace', color: 'var(--text-muted)' }}>#{pIdx + 1}</span>
                            <span style={{ fontSize: '0.64rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6, background: 'rgba(34,197,94,0.14)', color: 'var(--green)' }}>
                              IN
                            </span>
                            <span style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                              {inE?.party_name || inE?.description || 'Cash Bill'}
                            </span>
                            {inBalBadge && (
                              <span style={{ fontSize: '0.66rem', fontWeight: 800, color: inBalBadge.color }}>
                                ({inBalBadge.text})
                              </span>
                            )}
                          </div>
                          {(inE?.reference_no || (inE?.party_name && inE?.description)) && (
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                              {inE?.party_name && inE?.description ? inE.description : ''}
                              {inE?.reference_no ? <span style={{ marginLeft: inE?.party_name && inE?.description ? 6 : 0, color: 'var(--brand)', fontWeight: 700 }}>[Ref: {inE.reference_no}]</span> : null}
                            </div>
                          )}
                        </div>

                        {/* Arrow + Amount */}
                        <div style={{ textAlign: 'center', padding: '0 6px' }}>
                          <div style={{ fontSize: '0.9rem', fontWeight: 900, fontFamily: 'monospace', color: '#6366f1' }}>
                            {fmtRs(pair.amount)}
                          </div>
                          <div style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)' }}>
                            ── 🔁 ──▶
                          </div>
                        </div>

                        {/* OUT Side */}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.64rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6, background: 'rgba(239,68,68,0.14)', color: 'var(--red)' }}>
                              OUT
                            </span>
                            <span style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                              {outE?.party_name || outE?.description || 'Vendor'}
                            </span>
                            {outBalBadge && (
                              <span style={{ fontSize: '0.66rem', fontWeight: 800, color: outBalBadge.color }}>
                                ({outBalBadge.text})
                              </span>
                            )}
                          </div>
                          {(outE?.reference_no || (outE?.party_name && outE?.description)) && (
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                              {outE?.party_name && outE?.description ? outE.description : ''}
                              {outE?.reference_no ? <span style={{ marginLeft: outE?.party_name && outE?.description ? 6 : 0, color: 'var(--brand)', fontWeight: 700 }}>[Ref: {outE.reference_no}]</span> : null}
                            </div>
                          )}
                        </div>

                        {/* Actions */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {pair.slipPhotos.length > 0 ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => onPreviewPhoto(
                                pair.slipPhotos[0],
                                `🔁 Cross Slip — ${inE?.party_name || inE?.description} → ${outE?.party_name || outE?.description}`,
                                pair.slipPhotos
                              )}
                              style={{ fontWeight: 700, color: 'var(--green)' }}
                            >
                              🖼️ {pair.slipPhotos.length > 1 ? `${pair.slipPhotos.length} Slips` : 'Slip'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setCrossSlipsModal({ prompt: '', initialEntry: inE || outE, initialStep: 2 })}
                              style={{
                                fontWeight: 700,
                                color: pair.slipMissing ? 'var(--red)' : '#d97706',
                                borderColor: pair.slipMissing ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.45)'
                              }}
                              title={pair.slipMissing ? 'WhatsApp group mein slip missing mark hai — click kar ke baad mein attach karein' : 'Attach payment slip'}
                            >
                              {pair.slipMissing ? '⚠️ Slip Missing' : '📎 Attach Slip'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setCrossSlipsModal({ prompt: '', initialEntry: inE || outE, initialStep: 2 })}
                            title="Manage Cross Pair / Add Split Slip / Unpair"
                          >
                            🔁 Manage
                          </button>
                          {(!isDayClosed || isSuperAdmin) && inE && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => { setEditingMode('edit'); setEditingEntry({ ...inE }) }}
                              title="Edit IN entry"
                            >
                              ✏️ IN
                            </button>
                          )}
                          {(!isDayClosed || isSuperAdmin) && outE && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => { setEditingMode('edit'); setEditingEntry({ ...outE }) }}
                              title="Edit OUT entry"
                            >
                              ✏️ OUT
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Unified Edit / Duplicate Day Book Modal (Date, IN/OUT, Mode, Party, Ref, Slip Photo & Open Day) */}
      {editingEntry && (
        <WholesaleEditDayBookModal
          entry={editingEntry}
          mode={editingMode}
          parties={parties}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          isDayClosed={isDayClosed}
          onClose={() => { setEditingEntry(null); setEditingMode('edit') }}
          onSaved={onRefresh}
          onReopenDay={onReopenDay}
          onPreviewPhoto={onPreviewPhoto}
          onOpenNewParty={onOpenNewParty}
          onMarkAsCross={(ent) => {
            setEditingEntry(null)
            setEditingMode('edit')
            setCrossSlipsModal({ prompt: '', initialEntry: ent })
          }}
        />
      )}
      {crossSlipsModal && (
        <WholesaleCrossSlipsModal
          selectedDate={selectedDate}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          promptBanner={crossSlipsModal.prompt || ''}
          initialEntry={crossSlipsModal.initialEntry || null}
          initialStep={crossSlipsModal.initialStep || null}
          onClose={() => setCrossSlipsModal(null)}
          onSaved={onRefresh}
          onVerified={() => {
            onRefresh?.()
            setCrossSlipsModal(null)
          }}
          onReopenDay={onReopenDay}
          onPreviewPhoto={onPreviewPhoto}
        />
      )}
      {aiModalSheet && (
        <WholesaleDayBookAiModal
          selectedDate={selectedDate}
          initialSheet={aiModalSheet.sheet}
          parties={parties}
          existingSheets={sheets}
          token={token}
          addToast={addToast}
          onClose={() => setAiModalSheet(null)}
          onSavedAny={onRefresh}
          onPreviewPhoto={onPreviewPhoto}
        />
      )}
    </div>
  )
}
