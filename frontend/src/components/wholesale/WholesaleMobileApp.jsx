import React, { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../../context/AppContext'
import {
  WEEKDAY_OPTIONS,
  todayPktDate,
  shiftPktDate,
  fmtRs,
  fmtDate,
  formatBalanceBadge,
  normalizePkPhone,
  buildBalanceTallyText,
  buildPartyReminderText,
  shareBillOnWhatsApp,
  wsFetch,
  uploadCompressedPhoto,
  matchesSmartSearch,
  rankPartiesBySearch,
  highlightMatchSegments,
  recordRecentPartyId
} from './wholesaleHelpers'
import {
  saveVasooliSnapshot,
  readVasooliSnapshot,
  getCachedLedgerPartyIds,
  isNetworkError,
  formatRelativeSyncTime
} from './wholesaleOfflineCache'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { PartyLedgerModal } from './WholesalePartiesTab'
import WholesaleSessionBar from './WholesaleSessionBar'
import { UiIcon } from '../UiIcon'

// Lazy-load heavy on-demand modals & sub-tabs so Mobile PWA boots in <1s even on 3G/4G!
const WholesaleBulkAiScanModal = lazy(() => import('./WholesaleBulkAiScanModal'))
const WholesaleDayBookAiModal = lazy(() => import('./WholesaleDayBookAiModal'))
const WholesaleManagerRecoveryTab = lazy(() => import('./WholesaleManagerRecoveryTab'))
const WholesaleTeamPerformancePanel = lazy(() => import('./WholesaleTeamPerformancePanel'))
const WholesaleEditDayBookModal = lazy(() => import('./WholesaleEditDayBookModal'))
const WholesaleCrossSlipsModal = lazy(() => import('./WholesaleCrossSlipsModal'))

function openMobileWhatsApp(rawPhone, messageText, addToast) {
  const cleanPhone = normalizePkPhone(rawPhone)
  try {
    navigator.clipboard?.writeText(messageText).catch(() => {})
  } catch (_) {}
  const encoded = encodeURIComponent(String(messageText || '').slice(0, 4500))
  const url = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`
  window.open(url, '_blank', 'noopener,noreferrer')
  if (addToast && String(messageText || '').length > 4500) {
    addToast('📋 Full message copied to clipboard!', 'info', 2200)
  }
}

function getLocalCallHref(rawPhone) {
  const digits = String(rawPhone || '').replace(/[^\d+]/g, '')
  if (!digits) return ''
  if (digits.startsWith('92') && digits.length === 12) return `tel:+${digits}`
  return `tel:${digits}`
}

export default function WholesaleMobileApp({
  selectedDate,
  setSelectedDate,
  isDayClosed,
  isOffline = false,
  lastSyncedAt = 0,
  cachedDates = [],
  dateHasCache = true,
  isViewer = false,
  isAdmin,
  isSuperAdmin,
  summary,
  bills = [],
  daybookData,
  parties = [],
  aiSettings,
  tallyTemplate = '',
  loading,
  token,
  addToast,
  onRefresh,
  onVerifyAllDate,
  onReopenDay,
  onOpenDayClose,
  onOpenNewParty,
  onEditParty,
  onEditBill = null,
  onPreviewPhoto,
  onSwitchToDesktop,
  unverifiedQueueMeta = null,
  onOpenUnverifiedDates = null,
  onOpenQuickFinder = null,
  onOpenBillChecker = null,
  externalTabJump = null
}) {
  const navigate = useNavigate()
  const { user, theme, toggleTheme, logout } = useApp()
  const isDark = theme === 'dark'

  // Strict RBAC default tab: Viewer -> Parties, Super Admin -> Home Overview, Staff -> Bills
  const [mTab, setMTab] = useState(() => (isViewer ? 'parties' : (isSuperAdmin ? 'home' : 'bills')))
  useEffect(() => {
    if (isViewer) {
      if (mTab !== 'parties' && mTab !== 'vasooli') setMTab('parties')
      return
    }
    if (!isSuperAdmin && mTab === 'home') setMTab('bills')
  }, [isViewer, isSuperAdmin, mTab])

  useEffect(() => {
    if (externalTabJump?.tab) {
      setMTab(externalTabJump.tab)
      if (externalTabJump.tab === 'bills') {
        setBillMode('sale')
        setBillSearch('')
        if (externalTabJump.verifyFilter) {
          setBillVerifyFilter(externalTabJump.verifyFilter)
        }
      }
    }
  }, [externalTabJump])

  // Lock background desktop layout & hide desktop sidebar/topbar cleanly while full-screen mobile app shell is active.
  // Also auto-detect & compensate if Android Chrome has per-origin "Desktop site" (~980px portrait viewport) stuck ON!
  const [desktopSiteOnPhone, setDesktopSiteOnPhone] = useState(false)
  const [dismissDesktopSiteTip, setDismissDesktopSiteTip] = useState(false)
  const WHATS_NEW_KEY = 'trace_ws_whatsnew_hisab_check_v1'
  const [showHisabUpdateBanner, setShowHisabUpdateBanner] = useState(() => {
    try { return localStorage.getItem(WHATS_NEW_KEY) !== '1' } catch (_) { return true }
  })
  const dismissHisabUpdateBanner = () => {
    setShowHisabUpdateBanner(false)
    try { localStorage.setItem(WHATS_NEW_KEY, '1') } catch (_) {}
  }
  useEffect(() => {
    const htmlEl = document.documentElement
    const bodyEl = document.body
    htmlEl.classList.add('ws-mobile-pwa-active')
    bodyEl.classList.add('ws-mobile-pwa-active')

    const syncMobileScale = () => {
      try {
        const w = window.innerWidth || 0
        const h = window.innerHeight || 0
        const isCoarse = window.matchMedia?.('(pointer: coarse)')?.matches || (navigator.maxTouchPoints || 0) > 0
        const isPortraitPhoneDesktopViewport = isCoarse && w >= 760 && h > w * 1.45
        setDesktopSiteOnPhone(isPortraitPhoneDesktopViewport)
        if (isPortraitPhoneDesktopViewport) {
          const factor = Math.min(2.35, Math.max(1.55, w / 412))
          htmlEl.style.fontSize = `${Math.round(16 * factor)}px`
        } else {
          htmlEl.style.fontSize = ''
        }
      } catch (_) {}
    }

    syncMobileScale()
    window.addEventListener('resize', syncMobileScale)
    return () => {
      window.removeEventListener('resize', syncMobileScale)
      htmlEl.classList.remove('ws-mobile-pwa-active')
      bodyEl.classList.remove('ws-mobile-pwa-active')
      htmlEl.style.fontSize = ''
    }
  }, [])

  // PWA Install Prompt capture (Android Chrome + iOS detection)
  const [deferredPrompt, setDeferredPrompt] = useState(null)
  const [showInstallGuide, setShowInstallGuide] = useState(false)
  const [isStandalone, setIsStandalone] = useState(() => {
    try {
      return (
        window.matchMedia?.('(display-mode: standalone)')?.matches ||
        window.navigator?.standalone === true
      )
    } catch (_) {
      return false
    }
  })
  const isIOS = useMemo(() => {
    try {
      return /iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    } catch (_) {
      return false
    }
  }, [])

  useEffect(() => {
    const onBeforeInstall = (e) => {
      e.preventDefault()
      setDeferredPrompt(e)
    }
    const onInstalled = () => {
      setIsStandalone(true)
      setDeferredPrompt(null)
      setShowInstallGuide(false)
      addToast('✅ TRACE Wholesale App install ho gayi!', 'success')
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [addToast])

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt()
        const choice = await deferredPrompt.userChoice
        if (choice?.outcome === 'accepted') {
          setDeferredPrompt(null)
        }
      } catch (_) {
        setShowInstallGuide(true)
      }
      return
    }
    setShowInstallGuide(true)
  }

  // Sub-tab & Filter States
  const [billMode, setBillMode] = useState('sale') // 'sale' | 'purchase'
  const [billSearch, setBillSearch] = useState('')
  const [billVerifyFilter, setBillVerifyFilter] = useState('all') // 'all' | 'pending' | 'verified'
  const [dbDirFilter, setDbDirFilter] = useState('all') // 'all' | 'in' | 'out' | 'cash' | 'online'
  const [dbAsRecorded, setDbAsRecorded] = useState(() => {
    try { return localStorage.getItem('trace_ws_mobile_db_as_recorded') === '1' } catch (_) { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('trace_ws_mobile_db_as_recorded', dbAsRecorded ? '1' : '0') } catch (_) {}
  }, [dbAsRecorded])
  const [dbSearch, setDbSearch] = useState('')
  const [editingDbEntry, setEditingDbEntry] = useState(null)
  const [editingDbMode, setEditingDbMode] = useState('edit') // 'edit' | 'duplicate'
  const [mobileCrossSlips, setMobileCrossSlips] = useState(null) // { prompt?: string } | null
  const [dbSelectedIds, setDbSelectedIds] = useState(() => new Set())
  const [dbBulkMoveDate, setDbBulkMoveDate] = useState(() => todayPktDate())
  const [dbBulkMoveSheets, setDbBulkMoveSheets] = useState(true)
  const [dbBulkBusy, setDbBulkBusy] = useState(false)

  useEffect(() => {
    setDbSelectedIds(new Set())
  }, [selectedDate])
  const [partySearch, setPartySearch] = useState('')
  const [partyFilter, setPartyFilter] = useState('all') // 'all' | 'receivable' | 'payable'
  const [partyDayFilter, setPartyDayFilter] = useState('all')

  // Vasooli live state (instant hydrate from phone cache for basement offline read-only)
  const [vasooliData, setVasooliData] = useState(() => readVasooliSnapshot()?.data || null)
  const [vasooliLoading, setVasooliLoading] = useState(false)
  const [vasooliSubTab, setVasooliSubTab] = useState('queue') // 'queue' | 'managers'
  const [recoveryRefreshSignal, setRecoveryRefreshSignal] = useState(0)
  const [vasooliFilter, setVasooliFilter] = useState('due_today') // 'due_today' | 'stuck_15' | 'all'
  const [vasooliDay, setVasooliDay] = useState('all')
  const [vasooliSearch, setVasooliSearch] = useState('')
  const [savedManagers, setSavedManagers] = useState(() => readVasooliSnapshot()?.managers || [])
  const [vasooliSelectedIds, setVasooliSelectedIds] = useState(() => new Set())
  const [showMobileBulkBar, setShowMobileBulkBar] = useState(false)
  const [mobileBulkMgr, setMobileBulkMgr] = useState('')
  const [mobileBulkSecMgr, setMobileBulkSecMgr] = useState('')
  const [mobileBulkDay, setMobileBulkDay] = useState('Saturday')
  const [mobileBulkOverwrite, setMobileBulkOverwrite] = useState(false)
  const [mobileBulkBusy, setMobileBulkBusy] = useState(false)

  const cachedLedgerIds = useMemo(() => getCachedLedgerPartyIds(), [parties, isOffline])

  const requireOnline = useCallback((actionLabel = 'ye action') => {
    if (!isOffline && (typeof navigator === 'undefined' || navigator.onLine !== false)) return true
    addToast(`📡 Offline Read-Only Mode — ${actionLabel} ke liye internet on karein`, 'info')
    return false
  }, [isOffline, addToast])

  const loadVasooli = useCallback(async () => {
    if (!token) return
    const cached = readVasooliSnapshot()
    if (cached?.data) {
      setVasooliData(cached.data)
      if (Array.isArray(cached.managers)) setSavedManagers(cached.managers)
    }
    if (isOffline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      setVasooliLoading(false)
      return
    }
    if (!cached?.data) setVasooliLoading(true)
    try {
      const [res, mgrRes] = await Promise.all([
        wsFetch('/vasooli', { token, timeoutMs: cached?.data ? 9000 : 14000 }),
        wsFetch('/managers', { token, timeoutMs: 9000 }).catch(() => ({ data: [] }))
      ])
      setVasooliData(res.data || null)
      const mgrs = Array.isArray(mgrRes?.data) ? mgrRes.data : []
      if (mgrs.length > 0 || !cached?.managers?.length) setSavedManagers(mgrs)
      if (res.data) saveVasooliSnapshot(res.data, mgrs)
    } catch (err) {
      if (!isNetworkError(err)) {
        addToast(err.message || 'Vasooli load fail', 'error')
      }
    } finally {
      setVasooliLoading(false)
    }
  }, [token, addToast, isOffline])

  useEffect(() => {
    if (mTab === 'vasooli') {
      loadVasooli()
    }
  }, [mTab, parties, loadVasooli])

  const handleRefreshEverything = async () => {
    await onRefresh()
    if (mTab === 'vasooli' || vasooliData) {
      loadVasooli()
    }
    setRecoveryRefreshSignal((n) => n + 1)
  }

  // Modals & Bottom Sheets
  const [ledgerPartyId, setLedgerPartyId] = useState(null)
  const [quickCashSheet, setQuickCashSheet] = useState(null) // null | { partyId, partyName, direction }
  const [quickBillSheet, setQuickBillSheet] = useState(null) // null | { mode: 'sale' | 'purchase' }
  const [aiBillModalMode, setAiBillModalMode] = useState(null) // null | 'sale' | 'purchase'
  const [showDayBookAi, setShowDayBookAi] = useState(false)

  // Derived Datasets (matches WholesaleManager.jsx bill_category schema)
  const salesBills = useMemo(
    () => bills.filter((b) => (b.bill_category === 'sale' || b.bill_category === 'sale_return') && !b.is_void),
    [bills]
  )
  const vendorBills = useMemo(
    () => bills.filter((b) => (b.bill_category === 'purchase' || b.bill_category === 'purchase_return') && !b.is_void),
    [bills]
  )
  const pendingSalesCount = useMemo(
    () => salesBills.filter((b) => !b.is_hold && !(b.is_verified || b.verified_by)).length,
    [salesBills]
  )
  const activeBills = useMemo(() => {
    let list = billMode === 'sale' ? salesBills : vendorBills
    if (billMode === 'sale' && isSuperAdmin && billVerifyFilter !== 'all') {
      list = list.filter((b) => {
        if (b.is_hold) return false
        const ver = Boolean(b.is_verified || b.verified_by)
        return billVerifyFilter === 'verified' ? ver : !ver
      })
    }
    if (!billSearch.trim()) return list
    return list.filter((b) =>
      matchesSmartSearch([b.bill_number, b.party_name, b.party_city, b.party_phone, b.notes], billSearch)
    )
  }, [billMode, salesBills, vendorBills, billSearch, billVerifyFilter, isSuperAdmin])

  // Series gap detection for Sales Bills (includes void bills in existing set so VOID #4707 is never flagged as missing)
  const { missingSaleSerials, billsWithGaps } = useMemo(() => {
    if (billMode !== 'sale' || billSearch.trim() || (isSuperAdmin && billVerifyFilter !== 'all')) {
      return { missingSaleSerials: [], billsWithGaps: activeBills }
    }
    const allSaleNumbers = new Set()
    for (const b of bills) {
      if (b.bill_category !== 'sale' && b.bill_category !== 'sale_return') continue
      const clean = String(b.bill_number || '').trim().replace(/^#\s*/, '')
      if (/^\d+$/.test(clean)) allSaleNumbers.add(Number(clean))
    }
    const sortedNos = Array.from(allSaleNumbers).sort((a, b) => a - b)
    const missing = []
    for (let i = 0; i < sortedNos.length - 1; i++) {
      const gap = sortedNos[i + 1] - sortedNos[i] - 1
      if (gap >= 1 && gap <= 25) {
        for (let n = sortedNos[i] + 1; n < sortedNos[i + 1]; n++) {
          if (!allSaleNumbers.has(n)) missing.push(n)
        }
      }
    }
    if (missing.length === 0) {
      return { missingSaleSerials: [], billsWithGaps: activeBills }
    }
    const parseOrder = (billNoRaw) => {
      const clean = String(billNoRaw || '').trim().replace(/^#\s*/, '')
      const m = clean.match(/^(\d+)/)
      return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
    }
    const combined = [
      ...activeBills.map((b) => ({ __missing: false, sortNo: parseOrder(b.bill_number), isRet: b.bill_category === 'sale_return' ? 1 : 0, bill: b })),
      ...missing.map((n) => ({ __missing: true, sortNo: n, isRet: 0, bill_no: n }))
    ]
    combined.sort((a, b) => a.sortNo - b.sortNo || a.isRet - b.isRet)
    return {
      missingSaleSerials: missing,
      billsWithGaps: combined.map((x) => (x.__missing ? { __missingSlot: true, bill_no: x.bill_no } : x.bill))
    }
  }, [billMode, billSearch, bills, activeBills])

  const daybookEntries = useMemo(() => {
    const list = Array.isArray(daybookData?.entries) ? daybookData.entries : []
    return list.filter((e) => {
      if (!dbAsRecorded && e.cross_pair_id) return false // Cross-marked entries show in dedicated bottom Cross section unless As Recorded tally mode is active!
      if (dbDirFilter === 'in' && e.direction !== 'in') return false
      if (dbDirFilter === 'out' && e.direction !== 'out') return false
      if (dbDirFilter === 'cash' && e.payment_mode !== 'cash') return false
      if (dbDirFilter === 'online' && e.payment_mode !== 'online' && e.payment_mode !== 'cross') return false
      if (dbSearch.trim()) {
        return matchesSmartSearch([e.party_name, e.party_city, e.description, e.reference_no, String(e.amount || '')], dbSearch)
      }
      return true
    })
  }, [daybookData, dbDirFilter, dbSearch, dbAsRecorded])

  const mobileCrossPairs = useMemo(() => {
    if (dbDirFilter === 'cash') return []
    const list = Array.isArray(daybookData?.entries) ? daybookData.entries : []
    const byPair = new Map()
    for (const e of list) {
      if (!e.cross_pair_id) continue
      const pid = Number(e.cross_pair_id)
      if (!byPair.has(pid)) byPair.set(pid, { pairId: pid, inEntry: null, outEntry: null })
      const grp = byPair.get(pid)
      if (e.direction === 'out') grp.outEntry = e
      else grp.inEntry = e
    }
    const out = []
    for (const grp of byPair.values()) {
      const members = [grp.inEntry, grp.outEntry].filter(Boolean)
      if (dbSearch.trim()) {
        const fields = members.flatMap((m) => [m.party_name, m.party_city, m.description, m.reference_no, String(m.amount || '')])
        if (!matchesSmartSearch(fields, dbSearch)) continue
      }
      const primary = grp.inEntry || grp.outEntry
      const slipPhotos = Array.isArray(primary?.all_photos) && primary.all_photos.length > 0
        ? primary.all_photos
        : (primary?.photo_url ? [primary.photo_url] : [])
      out.push({
        pairId: grp.pairId,
        inEntry: grp.inEntry,
        outEntry: grp.outEntry,
        amount: Number(grp.inEntry?.amount || grp.outEntry?.amount || 0),
        slipPhotos,
        slipMissing: Boolean(primary?.cross_slip_missing && slipPhotos.length === 0)
      })
    }
    return out
  }, [daybookData, dbDirFilter, dbSearch])

  const filteredParties = useMemo(() => {
    const base = parties.filter((p) => {
      const bal = Number(p.net_balance) || 0
      if (partyFilter === 'receivable' && bal <= 0.01) return false
      if (partyFilter === 'payable' && bal >= -0.01) return false
      const vd = String(p.vasooli_day || '').trim()
      if (partyDayFilter === 'flexible' && vd) return false
      if (partyDayFilter !== 'all' && partyDayFilter !== 'flexible' && vd.toLowerCase() !== partyDayFilter.toLowerCase()) return false
      return true
    })
    return rankPartiesBySearch(base, partySearch).map((r) => ({ ...r.party, __searchMeta: r }))
  }, [parties, partyFilter, partyDayFilter, partySearch])

  const vasooliParties = vasooliData?.parties || []
  const filteredVasooli = useMemo(() => {
    const base = vasooliParties.filter((p) => {
      if (vasooliDay === 'all' && vasooliFilter === 'due_today' && !p.is_due_today) return false
      if (vasooliFilter === 'stuck_15' && (Number(p.days_since_payment) || 0) < 15) return false
      const vd = String(p.vasooli_day || '').trim()
      if (vasooliDay === 'flexible' && vd) return false
      if (vasooliDay !== 'all' && vasooliDay !== 'flexible' && vd.toLowerCase() !== vasooliDay.toLowerCase()) return false
      return true
    })
    if (!vasooliSearch.trim()) return base
    return rankPartiesBySearch(base, vasooliSearch).map((r) => r.party)
  }, [vasooliParties, vasooliFilter, vasooliDay, vasooliSearch])

  const vasooliTotalDue = useMemo(
    () => filteredVasooli.reduce((acc, p) => acc + Math.max(0, Number(p.net_balance) || 0), 0),
    [filteredVasooli]
  )

  const handleToggleBillVerify = async (bill) => {
    if (!isSuperAdmin) return
    try {
      await wsFetch(`/bills/${bill.id}/verify`, { method: 'PUT', token })
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleDeleteBill = async (bill) => {
    if (!isSuperAdmin || isDayClosed) return
    if (!window.confirm(`Bill #${bill.bill_number} delete karein?`)) return
    try {
      await wsFetch(`/bills/${bill.id}`, { method: 'DELETE', token })
      addToast('🗑️ Bill delete ho gaya', 'success')
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleQuickMarkVoidMobile = async (billNo) => {
    if (isDayClosed) return
    if (!window.confirm(`Bill #${billNo} (${fmtDate(selectedDate)}) ko Cancelled / Void mark karein?`)) return
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: selectedDate,
          bill_category: 'sale',
          bill_number: String(billNo),
          payment_terms: 'cash',
          is_void: true,
          total_amount: 0,
          notes: 'Cancelled / Void Bill'
        }
      })
      addToast(`Bill #${billNo} Void mark ho gaya`, 'info')
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleDeleteDbEntry = async (entry) => {
    if (!isSuperAdmin || isDayClosed) return
    if (!window.confirm(`Day Book entry (${fmtRs(entry.amount)}) delete karein?`)) return
    try {
      await wsFetch(`/daybook/${entry.id}`, { method: 'DELETE', token })
      addToast('🗑️ Entry delete ho gayi', 'success')
      await onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const todayDateStr = todayPktDate()
  const dbAddedTodayIds = useMemo(() => {
    const all = Array.isArray(daybookData?.entries) ? daybookData.entries : []
    return all.filter((e) => String(e.created_at || '').slice(0, 10) === todayDateStr).map((e) => e.id)
  }, [daybookData?.entries, todayDateStr])

  const handleMobileDbBulkMove = async () => {
    const ids = Array.from(dbSelectedIds)
    if (ids.length === 0) return
    if (!dbBulkMoveDate || dbBulkMoveDate === selectedDate) {
      return addToast('Move karne ke liye koi aur target date select karein', 'error')
    }
    if (!window.confirm(`${ids.length} Day Book entries ko ${fmtDate(selectedDate)} se ${fmtDate(dbBulkMoveDate)} par move karein?`)) return
    setDbBulkBusy(true)
    try {
      const res = await wsFetch('/daybook/bulk-move', {
        method: 'POST',
        token,
        body: { entry_ids: ids, target_date: dbBulkMoveDate, move_sheets: dbBulkMoveSheets }
      })
      addToast(res.message || '📦 Entries move ho gayin!', 'success')
      setDbSelectedIds(new Set())
      await onRefresh()
    } catch (err) {
      addToast(err.message || 'Bulk move fail', 'error')
    } finally {
      setDbBulkBusy(false)
    }
  }

  const handleMobileDbBulkDelete = async () => {
    const ids = Array.from(dbSelectedIds)
    if (ids.length === 0) return
    if (!window.confirm(`Selected ${ids.length} Day Book entries delete karein?`)) return
    setDbBulkBusy(true)
    try {
      const res = await wsFetch('/daybook/bulk-delete', {
        method: 'POST',
        token,
        body: { entry_ids: ids }
      })
      addToast(res.message || '🗑️ Entries delete ho gayin', 'success')
      setDbSelectedIds(new Set())
      await onRefresh()
    } catch (err) {
      addToast(err.message || 'Bulk delete fail', 'error')
    } finally {
      setDbBulkBusy(false)
    }
  }

  const handleUpdateVasooliDay = async (partyId, nextDay) => {
    try {
      await wsFetch(`/parties/${partyId}`, {
        method: 'PUT',
        token,
        body: { vasooli_day: nextDay }
      })
      addToast(`📅 Vasooli day updated: ${nextDay || 'Flexible'}`, 'success', 1800)
      loadVasooli()
      onRefresh()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleVasooliReminder = async (party) => {
    const msg = buildPartyReminderText(party)
    openMobileWhatsApp(party.phone, msg, addToast)
    if (isViewer) return
    try {
      await wsFetch(`/parties/${party.id}/mark-reminded`, { method: 'POST', token })
      loadVasooli()
    } catch (_) {}
  }

  const handleUpdateVasooliManager = async (partyId, nextVal) => {
    const isUnassign = !nextVal || nextVal === '__unassign__'
    const matched = savedManagers.find((m) => m.name.toLowerCase() === String(nextVal || '').toLowerCase())
    const targetName = isUnassign ? '' : (matched?.name || nextVal)
    const targetPhone = isUnassign ? '' : (matched?.phone || '')
    try {
      await wsFetch(`/parties/${partyId}`, {
        method: 'PUT',
        token,
        body: { assigned_manager_name: targetName, assigned_manager_phone: targetPhone }
      })
      addToast(targetName ? `👤 Manager "${targetName}" assign ho gaya` : '🚫 Manager remove kar diya', 'success')
      await handleRefreshEverything()
    } catch (err) {
      addToast(err.message || 'Manager update fail', 'error')
    }
  }

  const handleMobileBulkUpdate = async (action, rawValue) => {
    const isManual = vasooliSelectedIds.size > 0
    const ids = isManual ? Array.from(vasooliSelectedIds) : filteredVasooli.map((p) => p.id)
    if (ids.length === 0) return
    const onlyUnassigned = isManual ? false : !mobileBulkOverwrite
    const isClear = !rawValue || rawValue === '__unassign__' || rawValue === '__clear__' || rawValue === '__flexible__'
    const matched = savedManagers.find((m) => m.name.toLowerCase() === String(rawValue || '').toLowerCase())
    const cleanVal = isClear ? '' : (matched?.name || rawValue)
    const phone = isClear ? '' : (matched?.phone || '')

    if (!isManual) {
      const dayLbl = vasooliDay === 'all' ? 'visible' : vasooliDay
      const actLbl = action === 'vasooli_day'
        ? `Vasooli Day → "${cleanVal || 'Flexible'}"`
        : action === 'primary_manager'
          ? `Primary Manager → "${cleanVal || 'Remove'}"`
          : `2nd Manager → "${cleanVal || 'Clear'}"`
      if (!window.confirm(`${ids.length} ${dayLbl} parties (${onlyUnassigned && !isClear ? 'sirf Unassigned' : 'SAB'}) par ${actLbl} apply karein?`)) return
    }

    setMobileBulkBusy(true)
    try {
      const res = await wsFetch('/parties/bulk-update', {
        method: 'POST',
        token,
        body: {
          party_ids: ids,
          action,
          value: cleanVal,
          phone,
          only_unassigned: isClear ? false : onlyUnassigned
        }
      })
      addToast(res.message || '✅ Bulk update ho gaya!', 'success')
      setVasooliSelectedIds(new Set())
      await handleRefreshEverything()
    } catch (err) {
      addToast(err.message || 'Bulk update fail', 'error')
    } finally {
      setMobileBulkBusy(false)
    }
  }

  const aiReady = Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)

  // Graphite neutral ramp + restrained ledger semantic tokens (Unslop Craft + ERP Clarity Guard)
  const baseBg = isDark ? '#141415' : '#fafafa'
  const cardBg = isDark ? '#19191b' : '#ffffff'
  const elevBg = isDark ? '#232325' : '#f4f4f5'
  const borderCol = isDark ? 'rgba(237,237,237,0.09)' : 'rgba(23,23,23,0.09)'
  const inkPrimary = isDark ? '#ededed' : '#171717'
  const inkSecondary = isDark ? '#a1a1a6' : '#525252'
  const inkMuted = isDark ? '#85858b' : '#737373'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semRed = isDark ? '#e5484d' : '#dc2626'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semBlue = isDark ? '#60a5fa' : '#2563eb'
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

  const navItems = isViewer
    ? [
        { id: 'parties', icon: 'users', label: 'Parties' },
        { id: 'vasooli', icon: 'wallet', label: 'Vasooli', badge: vasooliData?.counts?.due_today || 0 }
      ]
    : isSuperAdmin
    ? [
        { id: 'home', icon: 'home', label: 'Home' },
        { id: 'bills', icon: 'receipt', label: 'Bills', badge: salesBills.length + vendorBills.length },
        { id: 'daybook', icon: 'book', label: 'Day Book', badge: (daybookData?.entries || []).length },
        { id: 'parties', icon: 'users', label: 'Parties' },
        { id: 'vasooli', icon: 'wallet', label: 'Vasooli', badge: summary?.vasooli_due_today_count || 0 }
      ]
    : [
        { id: 'bills', icon: 'receipt', label: 'Bills', badge: salesBills.length + vendorBills.length },
        { id: 'daybook', icon: 'book', label: 'Day Book', badge: (daybookData?.entries || []).length },
        { id: 'parties', icon: 'users', label: 'Parties' },
        { id: 'vasooli', icon: 'wallet', label: 'Vasooli', badge: summary?.vasooli_due_today_count || 0 }
      ]

  const namedDays = useMemo(() => WEEKDAY_OPTIONS.filter((w) => Boolean(w.value) && w.value !== 'Weekly'), [])

  const topIconBtnStyle = {
    border: `1px solid ${borderCol}`,
    background: elevBg,
    color: inkSecondary,
    borderRadius: 8,
    width: 32,
    height: 32,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
    transition: 'background 150ms cubic-bezier(0.22, 1, 0.36, 1), color 150ms cubic-bezier(0.22, 1, 0.36, 1)'
  }

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 1010,
        background: baseBg,
        color: inkPrimary,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        fontSize: '0.9375rem'
      }}
    >
      {/* ─── QUIET GRAPHITE TOP APP BAR (Safe-area top aware) ─── */}
      <div
        style={{
          background: cardBg,
          color: inkPrimary,
          borderBottom: `1px solid ${borderCol}`,
          paddingTop: 'max(12px, env(safe-area-inset-top))',
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: 12,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: inkPrimary,
                color: cardBg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 600,
                fontSize: 12,
                letterSpacing: '0.02em',
                flexShrink: 0
              }}
            >
              TW
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap', minWidth: 0 }}>
                <span style={{ fontWeight: 600, fontSize: 15, lineHeight: '20px', letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  TRACE Wholesale
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    padding: '2px 6px',
                    borderRadius: 6,
                    background: elevBg,
                    border: `1px solid ${borderCol}`,
                    color: inkSecondary,
                    whiteSpace: 'nowrap',
                    flexShrink: 0
                  }}
                >
                  {isSuperAdmin ? 'Admin' : isViewer ? '👁️ Viewer' : (user?.username || 'Staff')}
                </span>
              </div>
              <div style={{ fontSize: 12, color: inkMuted, fontWeight: 400, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {isViewer ? (
                  <>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#06b6d4', flexShrink: 0 }} />
                    <span>Read-Only · Parties & Vasooli</span>
                  </>
                ) : (
                  <>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: isDayClosed ? inkMuted : semGreen, flexShrink: 0 }} />
                    <span>{isDayClosed ? 'Closed' : 'Open'}</span>
                    <span>·</span>
                    <span style={{ fontFamily: fontMono, fontVariantNumeric: 'tabular-nums' }}>{fmtDate(selectedDate)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {typeof onOpenBillChecker === 'function' && (
              <button
                type="button"
                onClick={() => {
                  if (!requireOnline('Hisab Check AI scan')) return
                  dismissHisabUpdateBanner()
                  onOpenBillChecker()
                }}
                aria-label="Hisab Check Bill Calculator"
                title="🧮 Hisab Check (Instant Bill Calculator — Zero Save)"
                style={{
                  ...topIconBtnStyle,
                  width: 'auto',
                  padding: '0 8px',
                  gap: 4,
                  background: 'rgba(6,182,212,0.14)',
                  borderColor: 'rgba(6,182,212,0.42)',
                  color: '#06b6d4',
                  fontSize: 12,
                  fontWeight: 800
                }}
              >
                <span>🧮</span>
                <span style={{ fontSize: 11 }}>Hisab</span>
              </button>
            )}
            {typeof onOpenQuickFinder === 'function' && (
              <button
                type="button"
                onClick={onOpenQuickFinder}
                aria-label="Quick Party Finder"
                title="Quick Party Search"
                style={{ ...topIconBtnStyle, color: inkPrimary }}
              >
                <UiIcon name="search" size={16} />
              </button>
            )}
            {isSuperAdmin && typeof onOpenUnverifiedDates === 'function' && (unverifiedQueueMeta?.total_dates || 0) > 0 && (
              <button
                type="button"
                onClick={onOpenUnverifiedDates}
                aria-label="Unverified dates queue"
                title={`Unverified dates (${unverifiedQueueMeta.total_dates})`}
                style={{
                  ...topIconBtnStyle,
                  width: 'auto',
                  padding: '0 7px',
                  gap: 4,
                  color: semAmber,
                  fontFamily: fontMono,
                  fontSize: 11,
                  fontWeight: 600
                }}
              >
                <UiIcon name="clock" size={14} />
                <span>{unverifiedQueueMeta.total_dates}</span>
              </button>
            )}
            {!isStandalone && (
              <button
                type="button"
                onClick={handleInstallClick}
                aria-label="Install app"
                title="Install app"
                style={{ ...topIconBtnStyle, color: semGreen }}
              >
                <UiIcon name="download" size={16} />
              </button>
            )}
            <button
              type="button"
              onClick={handleRefreshEverything}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              style={{ ...topIconBtnStyle, opacity: loading ? 0.5 : 1 }}
            >
              <UiIcon name="refresh" size={16} />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              title="Toggle theme"
              style={topIconBtnStyle}
            >
              <UiIcon name={isDark ? 'sun' : 'moon'} size={16} />
            </button>
            <button
              type="button"
              onClick={onSwitchToDesktop}
              aria-label="Switch to Desktop View"
              title="Switch to Desktop View"
              style={topIconBtnStyle}
            >
              <UiIcon name="monitor" size={16} />
            </button>
            {isSuperAdmin ? (
              <button
                type="button"
                onClick={() => navigate('/')}
                title="Back to Full ERP"
                style={{
                  border: `1px solid ${borderCol}`,
                  background: elevBg,
                  color: inkPrimary,
                  borderRadius: 8,
                  height: 32,
                  padding: '0 8px',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  whiteSpace: 'nowrap'
                }}
              >
                <UiIcon name="arrowLeft" size={14} />
                <span>ERP</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Logout karna hai?')) logout()
                }}
                aria-label="Logout"
                title="Logout"
                style={{ ...topIconBtnStyle, color: semRed }}
              >
                <UiIcon name="logout" size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Date Switcher Bar (strict 4px grid, 36px height — hidden for Read-Only Viewer) */}
        {!isViewer && (
        <div
          style={{
            marginTop: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 4
          }}
        >
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftPktDate(d, -1))}
            aria-label="Previous day"
            style={{
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkPrimary,
              borderRadius: 8,
              width: 36,
              height: 36,
              padding: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            <UiIcon name="chevronLeft" size={16} />
          </button>
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              height: 36,
              borderRadius: 8,
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkPrimary,
              padding: '0 8px',
              fontSize: 13,
              fontWeight: 500,
              fontFamily: fontMono,
              fontVariantNumeric: 'tabular-nums'
            }}
          />
          <button
            type="button"
            onClick={() => setSelectedDate(todayPktDate())}
            disabled={selectedDate === todayPktDate()}
            style={{
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: selectedDate === todayPktDate() ? inkMuted : inkPrimary,
              opacity: selectedDate === todayPktDate() ? 0.55 : 1,
              borderRadius: 8,
              height: 36,
              padding: '0 10px',
              fontWeight: 500,
              fontSize: 12,
              cursor: selectedDate === todayPktDate() ? 'default' : 'pointer',
              flexShrink: 0
            }}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftPktDate(d, 1))}
            aria-label="Next day"
            style={{
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkPrimary,
              borderRadius: 8,
              width: 36,
              height: 36,
              padding: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            <UiIcon name="chevronRight" size={16} />
          </button>
          <button
            type="button"
            onClick={onOpenDayClose}
            style={{
              border: isDayClosed ? 'none' : `1px solid ${borderCol}`,
              background: isDayClosed ? semGreen : inkPrimary,
              color: isDayClosed ? (isDark ? '#0b1711' : '#ffffff') : cardBg,
              borderRadius: 8,
              height: 36,
              padding: '0 12px',
              fontWeight: 500,
              fontSize: 12,
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            <UiIcon name={isDayClosed ? 'fileText' : 'lock'} size={14} />
            <span>{isDayClosed ? 'Report' : 'Close'}</span>
          </button>
        </div>
        )}
      </div>

      {/* ─── MAIN SCROLLABLE CONTENT ─── */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          padding: '16px 16px 104px 16px'
        }}
      >
        {desktopSiteOnPhone && !dismissDesktopSiteTip && (
          <div
            style={{
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderLeft: `3px solid ${semAmber}`,
              borderRadius: 12,
              padding: '12px 12px',
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 13,
              lineHeight: '18px'
            }}
          >
            <span style={{ color: inkSecondary, fontWeight: 400 }}>
              Chrome me <strong style={{ color: inkPrimary, fontWeight: 600 }}>Desktop site</strong> ON hai — full mobile view ke liye Chrome menu se off karein
            </span>
            <button
              type="button"
              onClick={() => setDismissDesktopSiteTip(true)}
              aria-label="Dismiss tip"
              style={{
                border: `1px solid ${borderCol}`,
                background: elevBg,
                color: inkSecondary,
                borderRadius: 6,
                width: 28,
                height: 28,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              <UiIcon name="x" size={14} />
            </button>
          </div>
        )}
        {showHisabUpdateBanner && typeof onOpenBillChecker === 'function' && (
          <div
            style={{
              background: isDark ? 'rgba(6,182,212,0.12)' : 'rgba(6,182,212,0.09)',
              border: '1px solid rgba(6,182,212,0.42)',
              borderLeft: '3px solid #06b6d4',
              borderRadius: 12,
              padding: '10px 12px',
              marginBottom: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: '#06b6d4' }}>
                  ✨ Naya Update Aa Gaya: 🧮 Hisab Check
                </div>
                <div style={{ fontSize: 12, color: inkSecondary, marginTop: 2, lineHeight: '17px' }}>
                  Ab kisi bhi random bill ki photo scan kar ke on-the-spot <strong>Qty × Rate, Wapsi aur Total</strong> verify karein — baghair record save ya session count kiye!
                </div>
              </div>
              <button
                type="button"
                onClick={dismissHisabUpdateBanner}
                aria-label="Dismiss update notification"
                style={{
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: inkSecondary,
                  borderRadius: 6,
                  width: 26,
                  height: 26,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0
                }}
              >
                <UiIcon name="x" size={13} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  dismissHisabUpdateBanner()
                  if (requireOnline('Hisab Check AI scan')) onOpenBillChecker()
                }}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#0891b2',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                🧮 Try Hisab Check Now
              </button>
              <button
                type="button"
                onClick={dismissHisabUpdateBanner}
                style={{
                  padding: '7px 12px',
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: inkSecondary,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                OK
              </button>
            </div>
          </div>
        )}
        {isOffline && (
          <div
            style={{
              background: isDark ? 'rgba(245,158,11,0.12)' : 'rgba(245,158,11,0.10)',
              border: '1px solid rgba(245,158,11,0.42)',
              borderLeft: `3px solid ${semAmber}`,
              borderRadius: 12,
              padding: '10px 12px',
              marginBottom: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 12
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 800, color: semAmber, fontSize: 12.5 }}>
                  📡 Offline Mode (Read-Only)
                </div>
                <div style={{ color: inkSecondary, marginTop: 2, lineHeight: '16px' }}>
                  {lastSyncedAt ? `Last synced ${formatRelativeSyncTime(lastSyncedAt)} · ` : ''}
                  Parties, Balances{cachedLedgerIds.size > 0 ? `, ${cachedLedgerIds.size} Ledgers` : ''} & cached dates read ho sakti hain.
                </div>
              </div>
              <button
                type="button"
                onClick={handleRefreshEverything}
                style={{
                  border: '1px solid rgba(245,158,11,0.5)',
                  background: cardBg,
                  color: inkPrimary,
                  borderRadius: 8,
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  flexShrink: 0
                }}
              >
                🔄 Retry
              </button>
            </div>
            {!dateHasCache && cachedDates.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 4, borderTop: `1px solid ${borderCol}` }}>
                <span style={{ color: inkSecondary, fontWeight: 700, fontSize: 11.5 }}>
                  {fmtDate(selectedDate)} cached nahi hai — saved dates:
                </span>
                {cachedDates.map((d) => (
                  <button
                    key={d.date}
                    type="button"
                    onClick={() => setSelectedDate(d.date)}
                    style={{
                      border: `1px solid ${borderCol}`,
                      background: cardBg,
                      color: inkPrimary,
                      borderRadius: 7,
                      padding: '4px 8px',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    📅 {fmtDate(d.date)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {isDayClosed && !isViewer && (
          <div
            style={{
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderLeft: `3px solid ${semGreen}`,
              borderRadius: 12,
              padding: '10px 12px',
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 13
            }}
          >
            <span style={{ color: inkSecondary, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <UiIcon name="lock" size={14} style={{ color: semGreen }} />
              <span><strong style={{ color: inkPrimary, fontWeight: 600, fontFamily: fontMono }}>{fmtDate(selectedDate)}</strong> day closed</span>
            </span>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={onReopenDay}
                style={{
                  border: `1px solid ${borderCol}`,
                  background: elevBg,
                  color: inkPrimary,
                  borderRadius: 8,
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 500,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer'
                }}
              >
                <UiIcon name="unlock" size={14} style={{ color: semAmber }} />
                <span>Reopen</span>
              </button>
            )}
          </div>
        )}

        {/* ══════════════════ TAB 1: SUPER ADMIN HOME OVERVIEW ══════════════════ */}
        {isSuperAdmin && mTab === 'home' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Quick Action 2x2 Thumb Tiles (Calm Graphite Chrome) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[
                {
                  icon: 'wallet',
                  label: 'Cash / Vasooli',
                  sub: isOffline ? 'Internet required' : 'IN or OUT entry',
                  onClick: () => { if (requireOnline('Cash entry')) setQuickCashSheet({ direction: 'in', partyId: '', partyName: '' }) }
                },
                {
                  icon: 'plus',
                  label: 'New Bill',
                  sub: isOffline ? 'Internet required' : 'Sale or vendor',
                  onClick: () => { if (requireOnline('New Bill')) setQuickBillSheet({ mode: 'sale' }) }
                },
                {
                  icon: 'camera',
                  label: 'AI Bill Scan',
                  sub: isOffline ? 'Internet required' : 'Read paper bills',
                  onClick: () => { if (requireOnline('AI Bill Scan')) setAiBillModalMode('sale') }
                },
                {
                  icon: 'scan',
                  label: 'AI Day Book',
                  sub: isOffline ? 'Internet required' : 'Scan register page',
                  onClick: () => { if (requireOnline('AI Day Book Scan')) setShowDayBookAi(true) }
                }
              ].map((a) => (
                <button
                  key={a.label}
                  type="button"
                  disabled={isDayClosed}
                  onClick={a.onClick}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    border: `1px solid ${borderCol}`,
                    background: cardBg,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    textAlign: 'left',
                    cursor: (isDayClosed || isOffline) ? 'not-allowed' : 'pointer',
                    opacity: (isDayClosed || isOffline) ? 0.5 : 1
                  }}
                >
                  <div style={{ width: 32, height: 32, borderRadius: 8, background: elevBg, color: inkSecondary, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <UiIcon name={a.icon} size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 500, color: inkPrimary, lineHeight: '18px' }}>
                      {a.label}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 400, color: inkMuted, marginTop: 2, lineHeight: '16px' }}>
                      {a.sub}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Instant Non-Recording Bill Calculator Shortcut (Works even when Day Closed!) */}
            {typeof onOpenBillChecker === 'function' && (
              <button
                type="button"
                onClick={() => {
                  if (!requireOnline('Hisab Check AI scan')) return
                  dismissHisabUpdateBanner()
                  onOpenBillChecker()
                }}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: '1px solid rgba(6,182,212,0.42)',
                  background: isDark ? 'rgba(6,182,212,0.10)' : 'rgba(6,182,212,0.07)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(6,182,212,0.16)', color: '#06b6d4', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, flexShrink: 0 }}>
                    🧮
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: inkPrimary }}>Hisab Check (Bill Calculator)</div>
                    <div style={{ fontSize: 11.5, color: inkMuted, marginTop: 1 }}>On-the-spot Qty × Rate, Wapsi & Total check · Zero Save</div>
                  </div>
                </div>
                <UiIcon name="chevronRight" size={16} style={{ color: '#06b6d4', flexShrink: 0 }} />
              </button>
            )}

            {/* Hero Moment: Expected Net Shop Cash + Market Khata Position */}
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 16, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 500, color: inkSecondary }}>
                  Expected net shop cash
                </span>
                <span style={{ fontSize: 12, color: inkMuted, fontFamily: fontMono, fontVariantNumeric: 'tabular-nums' }}>
                  {fmtDate(selectedDate)}
                </span>
              </div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: 32,
                  fontWeight: 600,
                  marginTop: 8,
                  lineHeight: 1.08,
                  letterSpacing: '-0.02em',
                  color: (summary?.expected_shop_cash || 0) >= 0 ? semGreen : semRed
                }}
              >
                {fmtRs(summary?.expected_shop_cash)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 16 }}>
                <button
                  type="button"
                  onClick={() => { setPartyFilter('receivable'); setMTab('parties') }}
                  style={{
                    textAlign: 'left',
                    background: elevBg,
                    border: `1px solid ${borderCol}`,
                    borderLeft: `3px solid ${semGreen}`,
                    borderRadius: 10,
                    padding: 12,
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 400, color: inkSecondary, display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                    <span>Market se Lene</span>
                    <span style={{ fontFamily: fontMono, color: inkMuted }}>{summary?.khata_totals?.receivable_parties_count || 0}</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 17, fontWeight: 600, color: semGreen, marginTop: 4 }}>
                    {fmtRs(summary?.khata_totals?.total_receivable)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => { setPartyFilter('payable'); setMTab('parties') }}
                  style={{
                    textAlign: 'left',
                    background: elevBg,
                    border: `1px solid ${borderCol}`,
                    borderLeft: `3px solid ${semRed}`,
                    borderRadius: 10,
                    padding: 12,
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 400, color: inkSecondary, display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                    <span>Suppliers ko Dene</span>
                    <span style={{ fontFamily: fontMono, color: inkMuted }}>{summary?.khata_totals?.payable_parties_count || 0}</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 17, fontWeight: 600, color: semRed, marginTop: 4 }}>
                    {fmtRs(summary?.khata_totals?.total_payable)}
                  </div>
                </button>
              </div>
            </div>

            {/* Today's Sales & Purchases 2x2 Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[
                { label: 'Cash sales', count: summary?.bills?.cash_sales_count || 0, val: fmtRs(summary?.bills?.cash_sales_total), dot: semGreen, tab: 'bills', mode: 'sale' },
                { label: 'Credit sales', count: summary?.bills?.credit_sales_count || 0, val: fmtRs(summary?.bills?.credit_sales_total), dot: semAmber, tab: 'bills', mode: 'sale' },
                { label: 'Vendor bills', count: summary?.bills?.purchases_count || 0, val: fmtRs(summary?.bills?.purchases_total), dot: semRed, tab: 'bills', mode: 'purchase' },
                { label: 'Cash + online in', count: null, val: fmtRs((summary?.daybook?.cash_in || 0) + (summary?.daybook?.online_in || 0)), dot: semBlue, tab: 'daybook' }
              ].map((k) => (
                <button
                  key={k.label}
                  type="button"
                  onClick={() => {
                    if (k.mode) setBillMode(k.mode)
                    setMTab(k.tab)
                  }}
                  style={{
                    textAlign: 'left',
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    borderRadius: 12,
                    padding: '12px 14px',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 400, color: inkSecondary, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: k.dot, flexShrink: 0 }} />
                      <span>{k.label}</span>
                    </span>
                    {k.count !== null && (
                      <span style={{ fontFamily: fontMono, color: inkMuted }}>{k.count}</span>
                    )}
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 18, fontWeight: 600, color: inkPrimary, marginTop: 6 }}>
                    {k.val}
                  </div>
                </button>
              ))}
            </div>

            {/* Day Book IN/OUT Breakdown */}
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 16, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: inkPrimary }}>
                  Day Book breakdown
                </span>
                <span style={{ fontSize: 12, color: inkMuted, fontFamily: fontMono, fontVariantNumeric: 'tabular-nums' }}>
                  {(daybookData?.entries || []).length} entries
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{ background: elevBg, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 12, color: inkSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <UiIcon name="arrowDownLeft" size={13} style={{ color: semGreen }} />
                    <span>Cash in</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600, color: semGreen, marginTop: 4 }}>{fmtRs(summary?.daybook?.cash_in)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 12, color: inkSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <UiIcon name="arrowDownLeft" size={13} style={{ color: semBlue }} />
                    <span>Online in</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600, color: semBlue, marginTop: 4 }}>{fmtRs(summary?.daybook?.online_in)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 12, color: inkSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <UiIcon name="arrowUpRight" size={13} style={{ color: semRed }} />
                    <span>Cash out</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600, color: semRed, marginTop: 4 }}>{fmtRs(summary?.daybook?.cash_out)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 12, color: inkSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <UiIcon name="arrowUpRight" size={13} style={{ color: semAmber }} />
                    <span>Online out</span>
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600, color: semAmber, marginTop: 4 }}>{fmtRs(summary?.daybook?.online_out)}</div>
                </div>
              </div>
              {(summary?.verification?.unverified || 0) > 0 && (
                <button
                  type="button"
                  onClick={onVerifyAllDate}
                  style={{
                    width: '100%',
                    marginTop: 12,
                    height: 40,
                    borderRadius: 8,
                    border: 'none',
                    background: inkPrimary,
                    color: cardBg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    fontWeight: 500,
                    fontSize: 13,
                    cursor: 'pointer'
                  }}
                >
                  <UiIcon name="check" size={16} />
                  <span>Verify today sale bills ({summary.verification.unverified})</span>
                </button>
              )}
            </div>

            {/* Quick Navigation Shortcuts */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                onClick={() => setMTab('vasooli')}
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 12,
                  padding: 12,
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 500, color: inkPrimary }}>Vasooli reminders</div>
                <div style={{ fontSize: 12, fontWeight: 500, color: semAmber, marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{summary?.vasooli_due_today_count || 0} due today</span>
                  <UiIcon name="arrowRight" size={13} />
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMTab('parties')}
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 12,
                  padding: 12,
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 500, color: inkPrimary }}>All khata parties</div>
                <div style={{ fontSize: 12, fontWeight: 500, color: inkSecondary, marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{parties.length} parties</span>
                  <UiIcon name="arrowRight" size={13} />
                </div>
              </button>
              {typeof onOpenUnverifiedDates === 'function' && (
                <button
                  type="button"
                  onClick={onOpenUnverifiedDates}
                  style={{
                    gridColumn: '1 / -1',
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    borderLeft: `3px solid ${(unverifiedQueueMeta?.total_dates || 0) > 0 ? semAmber : semGreen}`,
                    borderRadius: 12,
                    padding: '12px 14px',
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        background: elevBg,
                        color: (unverifiedQueueMeta?.total_dates || 0) > 0 ? semAmber : semGreen,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                      }}
                    >
                      <UiIcon name={(unverifiedQueueMeta?.total_dates || 0) > 0 ? 'clock' : 'checkCircle'} size={16} />
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 500, color: inkPrimary }}>
                        Unverified sale dates
                      </div>
                      <div style={{ fontSize: 12, color: (unverifiedQueueMeta?.total_dates || 0) > 0 ? semAmber : inkMuted, marginTop: 2 }}>
                        {(unverifiedQueueMeta?.total_dates || 0) > 0
                          ? `${unverifiedQueueMeta.total_dates} dates · ${unverifiedQueueMeta.total_unverified_bills || unverifiedQueueMeta.total_unverified_entries} sale bills pending`
                          : 'All sale dates verified'}
                      </div>
                    </div>
                  </div>
                  <UiIcon name="chevronRight" size={16} style={{ color: inkMuted }} />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setVasooliSubTab('managers')
                  setMTab('vasooli')
                }}
                style={{
                  gridColumn: '1 / -1',
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 12,
                  padding: '12px 14px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ width: 32, height: 32, borderRadius: 8, background: elevBg, color: inkSecondary, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <UiIcon name="chart" size={16} />
                  </div>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 500, color: inkPrimary }}>Manager weekly recovery</div>
                    <div style={{ fontSize: 12, color: inkMuted, marginTop: 2 }}>
                      Paid vs pending and 4-week trend
                    </div>
                  </div>
                </div>
                <UiIcon name="chevronRight" size={16} style={{ color: inkMuted }} />
              </button>
            </div>

            {/* Super Admin Only: Day-Wise Team Session Performance Mini-Dashboard & 14-Day Graph */}
            {isSuperAdmin && !isOffline && (
              <Suspense fallback={null}>
                <WholesaleTeamPerformancePanel
                  token={token}
                  addToast={addToast}
                  compact
                />
              </Suspense>
            )}
          </div>
        )}

        {/* ══════════════════ TAB 2: BILLS (SALES & VENDOR) ══════════════════ */}
        {mTab === 'bills' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Sales / Vendor Segmented Switcher */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, background: elevBg, padding: 4, borderRadius: 12, border: `1px solid ${borderCol}` }}>
              {[
                { id: 'sale', label: 'Sales bills', count: salesBills.length },
                { id: 'purchase', label: 'Vendor bills', count: vendorBills.length }
              ].map((seg) => {
                const active = billMode === seg.id
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => setBillMode(seg.id)}
                    style={{
                      border: active ? `1px solid ${borderCol}` : '1px solid transparent',
                      borderRadius: 8,
                      height: 36,
                      padding: '0 8px',
                      fontWeight: active ? 600 : 400,
                      fontSize: 13,
                      cursor: 'pointer',
                      background: active ? cardBg : 'transparent',
                      color: active ? inkPrimary : inkSecondary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6
                    }}
                  >
                    <span>{seg.label}</span>
                    <span style={{ fontFamily: fontMono, fontSize: 12, color: active ? inkSecondary : inkMuted }}>{seg.count}</span>
                  </button>
                )
              })}
            </div>

            {/* Hybrid Refresh-Safe Sales Recording Session Timer */}
            {billMode === 'sale' && !isOffline && (
              <WholesaleSessionBar
                workDate={selectedDate}
                sessionType="sales"
                token={token}
                addToast={addToast}
                isDayClosed={isDayClosed}
                compact
                refreshSignal={salesBills.length}
              />
            )}

            {/* Action Buttons Row (1 Primary + Secondary controls) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setQuickBillSheet({ mode: billMode })}
                style={{
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: 'none',
                  background: inkPrimary,
                  color: cardBg,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontWeight: 500,
                  fontSize: 13,
                  cursor: isDayClosed ? 'not-allowed' : 'pointer',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                <UiIcon name="plus" size={16} />
                <span>New {billMode === 'sale' ? 'sale' : 'vendor'} bill</span>
              </button>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setQuickBillSheet({ mode: billMode === 'sale' ? 'sale_return' : 'purchase_return' })}
                style={{
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: semRed,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontWeight: 500,
                  fontSize: 13,
                  cursor: isDayClosed ? 'not-allowed' : 'pointer',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                <UiIcon name="returnArrow" size={15} />
                <span>Add {billMode === 'sale' ? 'sale' : 'vendor'} return</span>
              </button>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setAiBillModalMode(billMode)}
                style={{
                  gridColumn: typeof onOpenBillChecker === 'function' ? undefined : '1 / -1',
                  height: 40,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: inkPrimary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontWeight: 500,
                  fontSize: 13,
                  cursor: isDayClosed ? 'not-allowed' : 'pointer',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                <UiIcon name="camera" size={16} style={{ color: aiReady ? semGreen : inkMuted }} />
                <span>AI bill scan</span>
              </button>
              {typeof onOpenBillChecker === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    if (!requireOnline('Hisab Check AI scan')) return
                    dismissHisabUpdateBanner()
                    onOpenBillChecker()
                  }}
                  style={{
                    height: 40,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: '1px solid rgba(6,182,212,0.45)',
                    background: 'rgba(6,182,212,0.10)',
                    color: '#06b6d4',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    fontWeight: 800,
                    fontSize: 13,
                    cursor: 'pointer'
                  }}
                >
                  <span>🧮</span>
                  <span>Hisab Check</span>
                </button>
              )}
            </div>

            {/* Clean Search Input */}
            <div style={{ position: 'relative' }}>
              <UiIcon name="search" size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: inkMuted, pointerEvents: 'none' }} />
              <input
                type="search"
                placeholder="Search bill #, party, city"
                value={billSearch}
                onChange={(e) => setBillSearch(e.target.value)}
                style={{
                  width: '100%',
                  height: 40,
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  color: inkPrimary,
                  paddingLeft: 36,
                  paddingRight: 12,
                  fontSize: 14,
                  boxSizing: 'border-box',
                  outline: 'none'
                }}
              />
            </div>

            {/* Super Admin Verification Filter Chips (Sale Book Only) */}
            {isSuperAdmin && billMode === 'sale' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {[
                  { id: 'all', label: `All (${salesBills.length})` },
                  { id: 'pending', label: `Unverified (${pendingSalesCount})`, warn: pendingSalesCount > 0 },
                  { id: 'verified', label: `Verified (${Math.max(0, salesBills.length - pendingSalesCount)})` }
                ].map((chip) => {
                  const active = billVerifyFilter === chip.id
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setBillVerifyFilter(chip.id)}
                      style={{
                        height: 28,
                        padding: '0 10px',
                        borderRadius: 7,
                        border: active ? 'none' : `1px solid ${chip.warn ? 'rgba(245,158,11,0.45)' : borderCol}`,
                        background: active ? (chip.id === 'pending' ? semAmber : inkPrimary) : cardBg,
                        color: active ? (chip.id === 'pending' ? '#171717' : cardBg) : (chip.warn ? semAmber : inkSecondary),
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        cursor: 'pointer'
                      }}
                    >
                      {chip.label}
                    </button>
                  )
                })}
              </div>
            )}

            {missingSaleSerials.length > 0 && (
              <div
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderLeft: `3px solid ${semRed}`,
                  borderRadius: 12,
                  padding: '10px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  fontSize: 12
                }}
              >
                <span style={{ color: semRed, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <UiIcon name="alert" size={14} />
                  <span>Series missing ({missingSaleSerials.length}): {missingSaleSerials.map((n) => `#${n}`).join(', ')}</span>
                </span>
                {!isDayClosed && (
                  <button
                    type="button"
                    onClick={() => setQuickBillSheet({ mode: 'sale', billNumber: String(missingSaleSerials[0]) })}
                    style={{
                      height: 28,
                      padding: '0 8px',
                      borderRadius: 6,
                      border: `1px solid ${borderCol}`,
                      background: elevBg,
                      color: inkPrimary,
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: 'pointer'
                    }}
                  >
                    + Add #{missingSaleSerials[0]}
                  </button>
                )}
              </div>
            )}

            {billsWithGaps.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 12, padding: '28px 16px', textAlign: 'center', color: inkMuted, fontSize: 13 }}>
                Is date ({fmtDate(selectedDate)}) par koi {billMode === 'sale' ? 'sales' : 'vendor'} bill nahi hai
              </div>
            ) : (
              billsWithGaps.map((b) => {
                if (b.__missingSlot) {
                  return (
                    <div
                      key={`missing-${b.bill_no}`}
                      style={{
                        background: cardBg,
                        border: `1.5px dashed ${semRed}`,
                        borderRadius: 12,
                        padding: 12,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap'
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontFamily: fontMono, fontWeight: 600, fontSize: 13, color: semRed }}>
                            #{b.bill_no}
                          </span>
                          <span style={{ fontSize: 11, fontWeight: 500, padding: '2px 6px', borderRadius: 6, background: elevBg, color: semRed }}>
                            Missing
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: inkMuted, marginTop: 3 }}>
                          Series placement khali hai ({fmtDate(selectedDate)})
                        </div>
                      </div>
                      {!isDayClosed && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => setQuickBillSheet({ mode: 'sale', billNumber: String(b.bill_no) })}
                            style={{
                              height: 32,
                              padding: '0 10px',
                              borderRadius: 8,
                              border: 'none',
                              background: inkPrimary,
                              color: cardBg,
                              fontSize: 12,
                              fontWeight: 500,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              cursor: 'pointer'
                            }}
                          >
                            <UiIcon name="plus" size={14} />
                            <span>Add #{b.bill_no}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuickMarkVoidMobile(b.bill_no)}
                            style={{
                              height: 32,
                              padding: '0 10px',
                              borderRadius: 8,
                              border: `1px solid ${borderCol}`,
                              background: elevBg,
                              color: inkSecondary,
                              fontSize: 12,
                              fontWeight: 500,
                              cursor: 'pointer'
                            }}
                          >
                            Void
                          </button>
                        </div>
                      )}
                    </div>
                  )
                }
                const photos = [b.photo_url, ...(Array.isArray(b.extra_photos) ? b.extra_photos : [])].filter(Boolean)
                const isReturnBill = b.bill_category === 'sale_return' || b.bill_category === 'purchase_return'
                const linkedWapsi = !isReturnBill ? (Number(b.effective_return_amount ?? b.return_amount) || 0) : 0
                const netAfterWapsi = Math.max(0, (Number(b.total_amount) || 0) - linkedWapsi)
                const stripeColor = isReturnBill ? semRed : b.payment_terms === 'cash' ? semGreen : semAmber
                const isVerified = Boolean(b.is_verified || b.verified_by)
                return (
                  <div
                    key={b.id}
                    style={{
                      background: cardBg,
                      border: `1px solid ${borderCol}`,
                      borderLeft: `3px solid ${stripeColor}`,
                      borderRadius: 12,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontFamily: fontMono, fontWeight: 600, fontSize: 13, color: isReturnBill ? semRed : inkPrimary, fontVariantNumeric: 'tabular-nums' }}>
                            #{b.bill_number || b.id}
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 500,
                              padding: '2px 6px',
                              borderRadius: 6,
                              background: elevBg,
                              color: stripeColor
                            }}
                          >
                            {isReturnBill ? 'Wapsi' : b.payment_terms === 'cash' ? 'Cash' : 'Credit'}
                          </span>
                          {b.is_hold ? (
                            <span style={{ fontSize: 11, fontWeight: 500, padding: '2px 6px', borderRadius: 6, background: elevBg, color: semRed }}>
                              Hold
                            </span>
                          ) : null}
                        </div>
                        <div style={{ fontWeight: 500, fontSize: 15, color: inkPrimary, marginTop: 4, lineHeight: '20px' }}>
                          {b.party_name || 'Walk-in Cash Customer'}
                        </div>
                        {b.notes && (
                          <div style={{ fontSize: 12, color: inkMuted, marginTop: 2, lineHeight: '16px' }}>
                            {b.notes}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600, color: isReturnBill ? semRed : billMode === 'sale' ? semGreen : semRed }}>
                          {isReturnBill ? `-${fmtRs(b.total_amount)}` : fmtRs(b.total_amount)}
                        </div>
                        {linkedWapsi > 0 && (
                          <div className="tabular-nums" style={{ fontSize: 11, fontWeight: 500, color: semRed, marginTop: 2 }}>
                            −{fmtRs(linkedWapsi)} · Net {fmtRs(netAfterWapsi)}
                          </div>
                        )}
                        {billMode === 'sale' && (
                          <div style={{ fontSize: 11, color: isVerified ? semGreen : inkMuted, fontWeight: 500, marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <UiIcon name={isVerified ? 'checkCircle' : 'clock'} size={12} />
                            <span>{isVerified ? 'Verified' : 'Pending'}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 8, borderTop: `1px solid ${borderCol}` }}>
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewPhoto(
                            photos[0] || '',
                            `Bill #${b.bill_number} — ${b.party_name || ''}`,
                            photos,
                            { bill: b, isDayClosed }
                          )
                        }
                        style={{
                          height: 30,
                          padding: '0 8px',
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: elevBg,
                          color: photos.length > 0 ? inkSecondary : inkPrimary,
                          fontSize: 12,
                          fontWeight: 500,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          cursor: 'pointer'
                        }}
                      >
                        <UiIcon name={photos.length > 0 ? 'image' : 'camera'} size={14} />
                        <span>{photos.length > 0 ? `Photo${photos.length > 1 ? ` (${photos.length})` : ''}` : '+ Photo'}</span>
                      </button>
                      {typeof onEditBill === 'function' && (!isDayClosed || isSuperAdmin) && (
                        <button
                          type="button"
                          onClick={() => onEditBill(b, { isDayClosed })}
                          style={{
                            height: 30,
                            padding: '0 8px',
                            borderRadius: 6,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: inkPrimary,
                            fontSize: 12,
                            fontWeight: 500,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            cursor: 'pointer'
                          }}
                        >
                          <UiIcon name="edit" size={14} />
                          <span>Edit</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => shareBillOnWhatsApp(b, addToast)}
                        style={{
                          height: 30,
                          padding: '0 8px',
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: elevBg,
                          color: semGreen,
                          fontSize: 12,
                          fontWeight: 500,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          cursor: 'pointer'
                        }}
                      >
                        <UiIcon name="message" size={14} />
                        <span>WA</span>
                      </button>
                      {b.party_id && (
                        <button
                          type="button"
                          onClick={() => setLedgerPartyId(b.party_id)}
                          style={{
                            height: 30,
                            padding: '0 8px',
                            borderRadius: 6,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: inkSecondary,
                            fontSize: 12,
                            fontWeight: 500,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            cursor: 'pointer'
                          }}
                        >
                          <UiIcon name="book" size={14} />
                          <span>Ledger</span>
                        </button>
                      )}
                      {isSuperAdmin && billMode === 'sale' && (
                        <button
                          type="button"
                          onClick={() => handleToggleBillVerify(b)}
                          style={{
                            height: 30,
                            padding: '0 8px',
                            borderRadius: 6,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: isVerified ? semGreen : inkSecondary,
                            fontSize: 12,
                            fontWeight: 500,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            cursor: 'pointer'
                          }}
                        >
                          <UiIcon name="checkCircle" size={14} />
                          <span>{isVerified ? 'Unverify' : 'Verify'}</span>
                        </button>
                      )}
                      {isSuperAdmin && !isDayClosed && (
                        <button
                          type="button"
                          onClick={() => handleDeleteBill(b)}
                          aria-label="Delete bill"
                          style={{
                            marginLeft: 'auto',
                            height: 30,
                            width: 30,
                            padding: 0,
                            borderRadius: 6,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: semRed,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer'
                          }}
                        >
                          <UiIcon name="trash" size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        )}

        {/* ══════════════════ TAB 3: DAY BOOK ══════════════════ */}
        {mTab === 'daybook' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Hybrid Refresh-Safe Day Book Recording Session Timer */}
            {!isOffline && (
              <WholesaleSessionBar
                workDate={selectedDate}
                sessionType="daybook"
                token={token}
                addToast={addToast}
                isDayClosed={isDayClosed}
                compact
                refreshSignal={daybookEntries.length}
                crossSlipsSummary={daybookData?.cross_slips_summary || null}
                onCrossSlipsRequired={(msg) => setMobileCrossSlips({ prompt: msg || '' })}
              />
            )}

            {/* Summary Strip (Super Admin sees Rs totals, Staff sees counts only) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.28)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: '0.67rem', fontWeight: 800, color: 'var(--text-secondary)' }}>🟢 TOTAL IN</div>
                <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: 'var(--green)', marginTop: 2 }}>
                  {isSuperAdmin
                    ? fmtRs((summary?.daybook?.cash_in || 0) + (summary?.daybook?.online_in || 0))
                    : `${(daybookData?.entries || []).filter((e) => e.direction === 'in').length} Entries`}
                </div>
              </div>
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.28)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: '0.67rem', fontWeight: 800, color: 'var(--text-secondary)' }}>🔴 TOTAL OUT</div>
                <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: 'var(--red)', marginTop: 2 }}>
                  {isSuperAdmin
                    ? fmtRs((summary?.daybook?.cash_out || 0) + (summary?.daybook?.online_out || 0))
                    : `${(daybookData?.entries || []).filter((e) => e.direction === 'out').length} Entries`}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setQuickCashSheet({ direction: 'in', partyId: '', partyName: '' })}
                className="btn btn-primary"
                style={{ justifyContent: 'center', padding: '10px 8px', fontWeight: 800, fontSize: '0.8rem', opacity: isDayClosed ? 0.5 : 1 }}
              >
                ➕ Add Cash / Entry
              </button>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setShowDayBookAi(true)}
                className="btn btn-secondary"
                style={{
                  justifyContent: 'center',
                  padding: '10px 8px',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  borderColor: 'rgba(59,130,246,0.5)',
                  color: '#3b82f6',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                📷 AI Register Scan
              </button>
            </div>

            {/* Cross Slips Verification & Dual-Ledger Sync Banner (Open & Closed dates) */}
            {(() => {
              const cs = daybookData?.cross_slips_summary
              const csOk = cs?.status === 'verified'
              const csOv = cs?.status === 'override'
              const csMis = cs?.status === 'mismatch'
              const accent = csOk ? 'var(--green)' : csMis ? 'var(--red)' : '#d97706'
              const bgTint = csOk
                ? 'rgba(34,197,94,0.1)'
                : csMis
                  ? 'rgba(239,68,68,0.1)'
                  : 'rgba(245,158,11,0.1)'
              return (
                <button
                  type="button"
                  onClick={() => setMobileCrossSlips({ prompt: '' })}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 11,
                    border: `1px solid ${accent}55`,
                    background: bgTint,
                    color: inkPrimary,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    cursor: 'pointer',
                    textAlign: 'left'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <UiIcon name="link" size={16} color={accent} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 800, color: accent }}>
                        {csOk
                          ? `Cross Slips Verified (${cs.attached_slip_count}/${cs.expected_wa_slip_count})`
                          : csOv
                            ? `Cross Slips Override (${cs.attached_slip_count})`
                            : csMis
                              ? `Cross Slips Mismatch (${cs.attached_slip_count}/${cs.expected_wa_slip_count})`
                              : `Cross Slips Verification (${cs?.attached_slip_count || 0} attached)`}
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: 1 }}>
                        {isDayClosed ? 'Closed Day — Tap to view or reopen slips' : 'WhatsApp Cross slips pair & dual-ledger sync'}
                      </div>
                    </div>
                  </div>
                  <UiIcon name="chevronRight" size={16} color={accent} />
                </button>
              )
            })()}

            {/* Day Book Search Bar */}
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <input
                type="search"
                placeholder="Search party, city (LHR/ISB), detail, ref..."
                value={dbSearch}
                onChange={(e) => setDbSearch(e.target.value)}
                className="form-input"
                style={{ width: '100%', height: 36, borderRadius: 10, fontSize: '0.82rem', paddingRight: dbSearch ? 30 : 10 }}
              />
              {dbSearch && (
                <button
                  type="button"
                  aria-label="Clear daybook search"
                  onClick={() => setDbSearch('')}
                  style={{ position: 'absolute', right: 8, border: 'none', background: elevBg, color: inkMuted, borderRadius: 99, width: 20, height: 20, fontSize: 11, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  ✕
                </button>
              )}
            </div>

            {/* Filter Chips */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {[
                { id: 'all', label: 'All' },
                { id: 'in', label: '🟢 IN' },
                { id: 'out', label: '🔴 OUT' },
                { id: 'cash', label: '💵 Cash' },
                { id: 'online', label: '🏦 Online' }
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setDbDirFilter(f.id)}
                  style={{
                    flexShrink: 0,
                    padding: '6px 12px',
                    borderRadius: 99,
                    border: `1px solid ${dbDirFilter === f.id ? 'var(--brand)' : borderCol}`,
                    background: dbDirFilter === f.id ? 'var(--brand)' : cardBg,
                    color: dbDirFilter === f.id ? '#fff' : 'var(--text-primary)',
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {f.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setDbAsRecorded((v) => !v)}
                style={{
                  flexShrink: 0,
                  padding: '6px 12px',
                  borderRadius: 99,
                  border: `1px solid ${dbAsRecorded ? '#6366f1' : 'rgba(99,102,241,0.4)'}`,
                  background: dbAsRecorded ? '#6366f1' : 'rgba(99,102,241,0.08)',
                  color: dbAsRecorded ? '#fff' : '#6366f1',
                  fontSize: '0.74rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
                title="Tamam entries (Cross samait) exact register recorded order mein dekhein"
              >
                📖 As Recorded
              </button>
            </div>

            {dbAsRecorded && (
              <div style={{
                padding: '7px 10px',
                borderRadius: 10,
                background: 'rgba(99,102,241,0.10)',
                border: '1px solid rgba(99,102,241,0.35)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: '0.72rem',
                fontWeight: 800,
                color: '#6366f1'
              }}>
                <span>📖 Register Order (Cross Inline) • {daybookEntries.length} lines</span>
                <span style={{ fontFamily: 'monospace' }}>
                  IN: {fmtRs(daybookEntries.filter((x) => x.direction !== 'out').reduce((s, x) => s + (Number(x.amount) || 0), 0))} • OUT: {fmtRs(daybookEntries.filter((x) => x.direction === 'out').reduce((s, x) => s + (Number(x.amount) || 0), 0))}
                </span>
              </div>
            )}

            {/* Mobile Bulk Select -> Move to Date / Bulk Delete Bar */}
            {daybookEntries.length > 0 && (
              <div
                style={{
                  background: dbSelectedIds.size > 0 ? 'rgba(99,102,241,0.1)' : cardBg,
                  border: `1px solid ${dbSelectedIds.size > 0 ? 'rgba(99,102,241,0.45)' : borderCol}`,
                  borderRadius: 11,
                  padding: '8px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.73rem', fontWeight: 800, color: dbSelectedIds.size > 0 ? '#6366f1' : inkSecondary }}>
                    {dbSelectedIds.size > 0 ? `✅ ${dbSelectedIds.size} Selected` : '📦 Bulk Move / Delete'}
                  </span>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {dbSelectedIds.size === 0 ? (
                      <>
                        {dbAddedTodayIds.length > 0 && selectedDate !== todayDateStr && (
                          <button
                            type="button"
                            onClick={() => setDbSelectedIds(new Set(dbAddedTodayIds))}
                            style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.14)', color: semAmber, fontSize: '0.68rem', fontWeight: 800, cursor: 'pointer' }}
                          >
                            ⚡ Added Today ({dbAddedTodayIds.length})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDbSelectedIds(new Set(daybookEntries.map((x) => x.id)))}
                          style={{ padding: '3px 8px', borderRadius: 6, border: `1px solid ${borderCol}`, background: elevBg, color: inkSecondary, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer' }}
                        >
                          ☑️ All ({daybookEntries.length})
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setDbSelectedIds(new Set())}
                        style={{ padding: '3px 8px', borderRadius: 6, border: `1px solid ${borderCol}`, background: elevBg, color: inkSecondary, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer' }}
                      >
                        ✕ Clear
                      </button>
                    )}
                  </div>
                </div>

                {dbSelectedIds.size > 0 && (
                  isDayClosed ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', paddingTop: 6, borderTop: `1px solid ${borderCol}` }}>
                      <span style={{ fontSize: '0.72rem', fontWeight: 700, color: semAmber }}>🔒 {fmtDate(selectedDate)} Closed hai</span>
                      {isSuperAdmin && onReopenDay && (
                        <button
                          type="button"
                          onClick={() => onReopenDay(selectedDate)}
                          style={{ padding: '5px 10px', borderRadius: 7, border: 'none', background: semAmber, color: '#171717', fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer' }}
                        >
                          🔓 Open Day ({fmtDate(selectedDate)})
                        </button>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: `1px solid ${borderCol}` }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="date"
                          className="form-input"
                          value={dbBulkMoveDate}
                          onChange={(e) => setDbBulkMoveDate(e.target.value)}
                          style={{ flex: 1, height: 34, fontSize: '0.76rem', padding: '0 8px' }}
                        />
                        <button
                          type="button"
                          disabled={dbBulkBusy || !dbBulkMoveDate || dbBulkMoveDate === selectedDate}
                          onClick={handleMobileDbBulkMove}
                          style={{ padding: '0 11px', height: 34, borderRadius: 8, border: 'none', background: '#4f46e5', color: '#fff', fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer', opacity: dbBulkBusy || dbBulkMoveDate === selectedDate ? 0.5 : 1 }}
                        >
                          {dbBulkBusy ? '...' : `📦 Move (${dbSelectedIds.size})`}
                        </button>
                        <button
                          type="button"
                          disabled={dbBulkBusy}
                          onClick={handleMobileDbBulkDelete}
                          style={{ padding: '0 10px', height: 34, borderRadius: 8, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: semRed, fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer' }}
                        >
                          🗑️
                        </button>
                      </div>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.7rem', color: inkMuted }}>
                        <input
                          type="checkbox"
                          checked={dbBulkMoveSheets}
                          onChange={(e) => setDbBulkMoveSheets(e.target.checked)}
                        />
                        <span>Register sheet photo bhi target date par move karein</span>
                      </label>
                    </div>
                  )
                )}
              </div>
            )}

            {daybookEntries.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: '22px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                {mobileCrossPairs.length > 0
                  ? 'Baaqi tamam entries neeche Cross Entries section mein move ho chuki hain.'
                  : 'Is filter mein koi Day Book entry nahi hai.'}
              </div>
            ) : (
              daybookEntries.map((e, idx) => {
                const isOut = e.direction === 'out'
                const isChecked = dbSelectedIds.has(e.id)
                return (
                  <div
                    key={e.id}
                    style={{
                      background: isChecked ? 'rgba(99,102,241,0.08)' : cardBg,
                      border: `1px solid ${isChecked ? 'rgba(99,102,241,0.45)' : borderCol}`,
                      borderLeft: `4px solid ${isOut ? '#ef4444' : '#22c55e'}`,
                      borderRadius: 13,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(ev) => {
                            setDbSelectedIds((prev) => {
                              const next = new Set(prev)
                              if (ev.target.checked) next.add(e.id)
                              else next.delete(e.id)
                              return next
                            })
                          }}
                          style={{ marginTop: 2, width: 16, height: 16, flexShrink: 0 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)' }}>#{dbAsRecorded ? idx + 1 : (e.seq_no || idx + 1)}</span>
                            <span
                              style={{
                                fontSize: '0.65rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: 99,
                                background: isOut ? 'rgba(239,68,68,0.14)' : 'rgba(34,197,94,0.14)',
                                color: isOut ? 'var(--red)' : 'var(--green)'
                              }}
                            >
                              {isOut ? 'OUT' : 'IN'} · {String(e.payment_mode || 'cash').toUpperCase()}
                            </span>
                            {e.cross_pair_id && (
                              <span
                                style={{
                                  fontSize: '0.64rem',
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: 99,
                                  background: 'rgba(99,102,241,0.15)',
                                  color: '#6366f1'
                                }}
                              >
                                🔁 Cross{e.cross_counterpart_name ? ` ${isOut ? '←' : '→'} ${e.cross_counterpart_name.slice(0, 14)}` : ''}
                              </span>
                            )}
                            {e.cross_pair_id && e.cross_slip_missing && !(Array.isArray(e.all_photos) && e.all_photos.length > 0) && !e.photo_url && (
                              <span
                                style={{
                                  fontSize: '0.62rem',
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: 99,
                                  background: 'rgba(245,158,11,0.16)',
                                  color: '#d97706'
                                }}
                              >
                                ⚠️ Slip Missing
                              </span>
                            )}
                          </div>
                          <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)', marginTop: 3 }}>
                            {e.party_name || e.description || 'General Cash Entry'}
                          </div>
                          {e.party_name && e.description && (
                            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 1 }}>{e.description}</div>
                          )}
                          {e.reference_no && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontFamily: 'monospace', marginTop: 1 }}>
                              Ref: {e.reference_no}
                            </div>
                          )}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: isOut ? 'var(--red)' : 'var(--green)' }}>
                          {isOut ? '-' : '+'}{fmtRs(e.amount)}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 5, borderTop: `1px solid ${borderCol}` }}>
                      {(!isDayClosed || isSuperAdmin) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDbMode('edit')
                            setEditingDbEntry(e)
                          }}
                          style={{
                            padding: '5px 9px',
                            borderRadius: 8,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: inkPrimary,
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            cursor: 'pointer'
                          }}
                        >
                          <UiIcon name="edit" size={13} />
                          <span>Edit</span>
                        </button>
                      )}
                      {!isDayClosed && e.payment_mode !== 'discount' && (
                        <button
                          type="button"
                          onClick={() => setMobileCrossSlips({ prompt: '', initialEntry: e })}
                          style={{
                            padding: '5px 9px',
                            borderRadius: 8,
                            border: '1px solid rgba(99,102,241,0.45)',
                            background: 'rgba(99,102,241,0.1)',
                            color: '#6366f1',
                            fontSize: '0.72rem',
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            cursor: 'pointer'
                          }}
                        >
                          <span>{e.cross_pair_id ? '🔁 Cross Slips' : '🔁 Cross'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDbMode('duplicate')
                          setEditingDbEntry(e)
                        }}
                        style={{
                          padding: '5px 9px',
                          borderRadius: 8,
                          border: '1px solid rgba(245,158,11,0.45)',
                          background: 'rgba(245,158,11,0.1)',
                          color: isDark ? '#f59e0b' : '#b45309',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'pointer'
                        }}
                      >
                        <span>📋 Duplicate</span>
                      </button>
                      {(() => {
                        const slipPhotos = Array.isArray(e.all_photos) && e.all_photos.length > 0
                          ? e.all_photos
                          : (e.photo_url ? [e.photo_url] : [])
                        if (slipPhotos.length === 0) return null
                        return (
                          <button
                            type="button"
                            onClick={() => onPreviewPhoto(
                              slipPhotos[0],
                              `${e.cross_pair_id ? '🔁 Cross Slip' : (e.party_name || 'Day Book')} — ${fmtRs(e.amount)}`,
                              slipPhotos
                            )}
                            style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: 'var(--text-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                          >
                            🖼️ {slipPhotos.length > 1 ? `Slips (${slipPhotos.length})` : 'Slip Photo'}
                          </button>
                        )
                      })()}
                      {e.party_id && (
                        <button
                          type="button"
                          onClick={() => setLedgerPartyId(e.party_id)}
                          style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: 'var(--text-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                        >
                          📄 Ledger
                        </button>
                      )}
                      {isSuperAdmin && !isDayClosed && (
                        <button
                          type="button"
                          onClick={() => handleDeleteDbEntry(e)}
                          style={{ marginLeft: 'auto', padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(239,68,68,0.35)', background: 'rgba(239,68,68,0.1)', color: 'var(--red)', fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer' }}
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </div>
                )
              })
            )}

            {/* Mobile Dedicated Bottom Section: 🔁 Cross Entries (Hidden when As Recorded register order is ON) */}
            {!dbAsRecorded && mobileCrossPairs.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{
                  padding: '8px 12px',
                  borderRadius: 11,
                  background: 'rgba(99,102,241,0.12)',
                  border: '1px solid rgba(99,102,241,0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8
                }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#6366f1' }}>
                    🔁 Cross Entries ({mobileCrossPairs.length} {mobileCrossPairs.length === 1 ? 'Pair' : 'Pairs'})
                  </span>
                  <span className="tabular-nums" style={{ fontSize: '0.78rem', fontWeight: 800, color: inkPrimary }}>
                    {fmtRs(mobileCrossPairs.reduce((s, p) => s + p.amount, 0))}
                  </span>
                </div>

                {mobileCrossPairs.map((pair, pIdx) => {
                  const inE = pair.inEntry
                  const outE = pair.outEntry
                  return (
                    <div
                      key={pair.pairId}
                      style={{
                        background: cardBg,
                        border: '1px solid rgba(99,102,241,0.35)',
                        borderLeft: '4px solid #6366f1',
                        borderRadius: 13,
                        padding: 11,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--green)' }}>
                            #{pIdx + 1} IN: {inE?.party_name || inE?.description || 'Cash Bill'}
                          </div>
                          <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--red)', marginTop: 2 }}>
                            → OUT: {outE?.party_name || outE?.description || 'Vendor'}
                          </div>
                          {(inE?.reference_no || outE?.reference_no) && (
                            <div style={{ fontSize: '0.68rem', color: inkMuted, fontFamily: 'monospace', marginTop: 2 }}>
                              Ref: {[inE?.reference_no, outE?.reference_no].filter(Boolean).join(' / ')}
                            </div>
                          )}
                        </div>
                        <div className="tabular-nums" style={{ fontSize: '0.96rem', fontWeight: 900, color: '#6366f1', flexShrink: 0 }}>
                          {fmtRs(pair.amount)}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 5, borderTop: `1px solid ${borderCol}` }}>
                        {pair.slipPhotos.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => onPreviewPhoto(
                              pair.slipPhotos[0],
                              `🔁 Cross Slip — ${inE?.party_name || inE?.description} → ${outE?.party_name || outE?.description}`,
                              pair.slipPhotos
                            )}
                            style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: 'var(--green)', fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer' }}
                          >
                            🖼️ {pair.slipPhotos.length > 1 ? `Slips (${pair.slipPhotos.length})` : 'View Slip'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setMobileCrossSlips({ prompt: '', initialEntry: inE || outE, initialStep: 2 })}
                            style={{
                              padding: '5px 9px',
                              borderRadius: 8,
                              border: `1px solid ${pair.slipMissing ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.45)'}`,
                              background: pair.slipMissing ? 'rgba(239,68,68,0.1)' : 'rgba(245,158,11,0.1)',
                              color: pair.slipMissing ? 'var(--red)' : semAmber,
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            {pair.slipMissing ? '⚠️ Slip Missing' : '📎 Attach Slip'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setMobileCrossSlips({ prompt: '', initialEntry: inE || outE, initialStep: 2 })}
                          style={{ padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(99,102,241,0.4)', background: 'rgba(99,102,241,0.1)', color: '#6366f1', fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer' }}
                        >
                          🔁 Manage
                        </button>
                        {(!isDayClosed || isSuperAdmin) && inE && (
                          <button
                            type="button"
                            onClick={() => { setEditingDbMode('edit'); setEditingDbEntry(inE) }}
                            style={{ padding: '5px 8px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: inkPrimary, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                          >
                            ✏️ IN
                          </button>
                        )}
                        {(!isDayClosed || isSuperAdmin) && outE && (
                          <button
                            type="button"
                            onClick={() => { setEditingDbMode('edit'); setEditingDbEntry(outE) }}
                            style={{ padding: '5px 8px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: inkPrimary, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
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

        {/* ══════════════════ TAB 4: PARTIES & KHATA ══════════════════ */}
        {mTab === 'parties' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Grand Totals ONLY for Super Admin */}
            {isSuperAdmin && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.28)', borderRadius: 11, padding: '9px 11px' }}>
                  <div style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--text-secondary)' }}>📗 Total Lene</div>
                  <div className="tabular-nums" style={{ fontSize: '1.02rem', fontWeight: 900, color: 'var(--green)' }}>
                    {fmtRs(summary?.khata_totals?.total_receivable)}
                  </div>
                </div>
                <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.28)', borderRadius: 11, padding: '9px 11px' }}>
                  <div style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--text-secondary)' }}>📕 Total Dene</div>
                  <div className="tabular-nums" style={{ fontSize: '1.02rem', fontWeight: 900, color: 'var(--red)' }}>
                    {fmtRs(summary?.khata_totals?.total_payable)}
                  </div>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
                <input
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  placeholder="Party naam, city (LHR/ISB/SGI), phone, alias..."
                  value={partySearch}
                  onChange={(e) => setPartySearch(e.target.value)}
                  className="form-input"
                  style={{ width: '100%', height: 38, borderRadius: 10, fontSize: '0.84rem', paddingRight: partySearch ? 62 : 10 }}
                />
                {partySearch && (
                  <div style={{ position: 'absolute', right: 7, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: '0.68rem', fontWeight: 700, color: inkMuted, padding: '1px 5px', borderRadius: 6, background: elevBg }}>
                      {filteredParties.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Clear party search"
                      onClick={() => setPartySearch('')}
                      style={{ border: 'none', background: elevBg, color: inkMuted, borderRadius: 99, width: 20, height: 20, fontSize: 11, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      ✕
                    </button>
                  </div>
                )}
              </div>
              {!isViewer && onOpenNewParty && (
                <button
                  type="button"
                  onClick={() => onOpenNewParty('customer')}
                  className="btn btn-primary"
                  style={{ padding: '0 12px', fontWeight: 800, fontSize: '0.78rem', whiteSpace: 'nowrap' }}
                >
                  ➕ Party
                </button>
              )}
            </div>

            {/* Balance Type + Day Filters */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {[
                { id: 'all', label: `All (${parties.length})` },
                { id: 'receivable', label: '📗 Lene' },
                { id: 'payable', label: '📕 Dene' }
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setPartyFilter(f.id)}
                  style={{
                    flexShrink: 0,
                    padding: '6px 11px',
                    borderRadius: 99,
                    border: `1px solid ${partyFilter === f.id ? 'var(--brand)' : borderCol}`,
                    background: partyFilter === f.id ? 'var(--brand)' : cardBg,
                    color: partyFilter === f.id ? '#fff' : 'var(--text-primary)',
                    fontSize: '0.73rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {f.label}
                </button>
              ))}
              {namedDays.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setPartyDayFilter((cur) => (cur === d.value ? 'all' : d.value))}
                  style={{
                    flexShrink: 0,
                    padding: '6px 10px',
                    borderRadius: 99,
                    border: `1px solid ${partyDayFilter === d.value ? '#10b981' : borderCol}`,
                    background: partyDayFilter === d.value ? 'rgba(16,185,129,0.2)' : cardBg,
                    color: partyDayFilter === d.value ? '#10b981' : 'var(--text-secondary)',
                    fontSize: '0.71rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {d.value.slice(0, 3)}
                </button>
              ))}
            </div>

            {filteredParties.slice(0, 120).map((p) => {
              const badge = formatBalanceBadge(p.net_balance)
              const callHref = getLocalCallHref(p.phone)
              return (
                <div
                  key={p.id}
                  style={{
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    borderRadius: 13,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 900, fontSize: '0.92rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>
                          {partySearch.trim()
                            ? highlightMatchSegments(p.name, partySearch).map((s, si) =>
                                s.hit ? (
                                  <mark key={si} style={{ background: 'rgba(99, 102, 241, 0.24)', color: 'inherit', borderRadius: 3, padding: '0 1px' }}>
                                    {s.text}
                                  </mark>
                                ) : (
                                  <React.Fragment key={si}>{s.text}</React.Fragment>
                                )
                              )
                            : p.name}
                        </span>
                        {partySearch.trim() && p.__searchMeta?.fuzzy && (
                          <span style={{ fontSize: '0.62rem', padding: '1px 5px', borderRadius: 5, background: 'rgba(245,158,11,0.16)', color: '#f59e0b', fontWeight: 700 }}>
                            Close Match
                          </span>
                        )}
                        {partySearch.trim() && !p.__searchMeta?.fuzzy && p.__searchMeta?.matchedOn === 'alias' && p.__searchMeta?.matchedAlias && (
                          <span style={{ fontSize: '0.62rem', padding: '1px 5px', borderRadius: 5, background: 'rgba(139,92,246,0.14)', color: '#8b5cf6', fontWeight: 700 }}>
                            Alias: {p.__searchMeta.matchedAlias}
                          </span>
                        )}
                        {onEditParty && (
                          <button
                            type="button"
                            onClick={() => onEditParty(p)}
                            style={{
                              padding: '1px 6px',
                              borderRadius: 6,
                              border: `1px solid ${borderCol}`,
                              background: elevBg,
                              color: 'var(--text-secondary)',
                              fontSize: '0.65rem',
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            ✏️ Edit
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                        {p.city
                          ? (partySearch.trim()
                              ? highlightMatchSegments(p.city, partySearch).map((s, si) =>
                                  s.hit ? (
                                    <mark key={si} style={{ background: 'rgba(99, 102, 241, 0.22)', color: 'inherit', borderRadius: 3, padding: '0 1px' }}>
                                      {s.text}
                                    </mark>
                                  ) : (
                                    <React.Fragment key={si}>{s.text}</React.Fragment>
                                  )
                                )
                              : p.city)
                          : 'No City'} · {p.phone || 'No Phone'}
                        {p.vasooli_day ? ` · 📅 ${p.vasooli_day}` : ''}
                        {p.assigned_manager_name ? <span style={{ color: '#a855f7', fontWeight: 700 }}> · 👤 {p.assigned_manager_name}</span> : ''}
                        {p.secondary_manager_name ? <span style={{ color: '#0284c7', fontWeight: 700 }}> · 🤝 {p.secondary_manager_name}</span> : ''}
                      </div>
                    </div>
                    <div
                      className="tabular-nums"
                      style={{
                        flexShrink: 0,
                        padding: '4px 9px',
                        borderRadius: 9,
                        background: badge.bg,
                        border: `1px solid ${badge.border}`,
                        color: badge.color,
                        fontWeight: 900,
                        fontSize: '0.78rem'
                      }}
                    >
                      {badge.text}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: isViewer ? 'repeat(3, 1fr)' : 'repeat(4, 1fr)', gap: 6 }}>
                    <a
                      href={callHref || undefined}
                      onClick={(ev) => { if (!callHref) { ev.preventDefault(); addToast('Phone number saved nahi hai', 'error') } }}
                      style={{
                        textAlign: 'center',
                        textDecoration: 'none',
                        padding: '7px 4px',
                        borderRadius: 8,
                        border: '1px solid rgba(59,130,246,0.35)',
                        background: 'rgba(59,130,246,0.12)',
                        color: '#3b82f6',
                        fontSize: '0.72rem',
                        fontWeight: 800
                      }}
                    >
                      📞 Call
                    </a>
                    <button
                      type="button"
                      onClick={() => openMobileWhatsApp(p.phone, buildBalanceTallyText(p, tallyTemplate), addToast)}
                      style={{
                        padding: '7px 4px',
                        borderRadius: 8,
                        border: '1px solid rgba(34,197,94,0.35)',
                        background: 'rgba(34,197,94,0.12)',
                        color: '#16a34a',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      💚 WA
                    </button>
                    {!isViewer && (
                      <button
                        type="button"
                        disabled={isDayClosed}
                        onClick={() => setQuickCashSheet({
                          direction: (Number(p.net_balance) || 0) < 0 ? 'out' : 'in',
                          partyId: String(p.id),
                          partyName: p.name
                        })}
                        style={{
                          padding: '7px 4px',
                          borderRadius: 8,
                          border: '1px solid rgba(99,102,241,0.35)',
                          background: 'rgba(99,102,241,0.12)',
                          color: 'var(--brand)',
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          cursor: isDayClosed ? 'not-allowed' : 'pointer',
                          opacity: isDayClosed ? 0.5 : 1
                        }}
                      >
                        💵 Cash
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        recordRecentPartyId(p.id)
                        setLedgerPartyId(p.id)
                      }}
                      style={{
                        padding: '7px 4px',
                        borderRadius: 8,
                        border: `1px solid ${borderCol}`,
                        background: elevBg,
                        color: 'var(--text-primary)',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      📄 Ledger
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* ══════════════════ TAB 5: VASOOLI (DAY-WISE COLLECTION & MANAGER WEEKLY) ══════════════════ */}
        {mTab === 'vasooli' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Daily Queue vs Manager Weekly Segmented Switcher */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, background: cardBg, padding: 4, borderRadius: 11, border: `1px solid ${borderCol}` }}>
              {[
                { id: 'queue', label: '📅 Daily Queue' },
                { id: 'managers', label: '📊 Manager Weekly' }
              ].map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setVasooliSubTab(seg.id)}
                  style={{
                    padding: '9px 8px',
                    borderRadius: 8,
                    border: 'none',
                    background: vasooliSubTab === seg.id ? '#4f46e5' : 'transparent',
                    color: vasooliSubTab === seg.id ? '#fff' : 'var(--text-secondary)',
                    fontSize: '0.8rem',
                    fontWeight: 900,
                    cursor: 'pointer'
                  }}
                >
                  {seg.label}
                </button>
              ))}
            </div>

            {vasooliSubTab === 'managers' ? (
              isOffline ? (
                <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 12, padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                  📡 Manager Recovery live scoreboard offline mein available nahi — Vasooli Queue tab par cached parties & balances dekhein.
                </div>
              ) : (
                <Suspense fallback={<div style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.82rem' }}>Loading Manager Recovery...</div>}>
                  <WholesaleManagerRecoveryTab
                    token={token}
                    addToast={addToast}
                    isSuperAdmin={isSuperAdmin}
                    readOnly={isViewer}
                    compactMobile
                    isDark={isDark}
                    isDayClosed={isDayClosed}
                    refreshSignal={recoveryRefreshSignal}
                    onCollectCash={isViewer ? null : (p) => { if (requireOnline('Cash entry')) setQuickCashSheet({ direction: 'in', partyId: String(p.id), partyName: p.name }) }}
                    onOpenLedgerExternal={(pid) => setLedgerPartyId(pid)}
                    onRefreshAll={handleRefreshEverything}
                  />
                </Suspense>
              )
            ) : (
              <>
            {/* Top Vasooli Summary Banner */}
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 13, padding: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                  🗓️ {vasooliData?.today_weekday || 'Today'} Vasooli Queue
                </div>
                <div className="tabular-nums" style={{ fontSize: '1.18rem', fontWeight: 900, color: 'var(--green)', marginTop: 2 }}>
                  {isSuperAdmin ? fmtRs(vasooliTotalDue) : `${filteredVasooli.length} Parties`}
                </div>
              </div>
              <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '4px 10px', borderRadius: 99, background: 'rgba(99,102,241,0.14)', color: 'var(--brand)' }}>
                {filteredVasooli.length} Due
              </span>
            </div>

            {/* Filter Modes */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {[
                { id: 'due_today', label: '🔥 Due Today' },
                { id: 'stuck_15', label: '⏳ 15d+ Stuck' },
                { id: 'all', label: '📋 All Due' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => { setVasooliFilter(m.id); setVasooliDay('all') }}
                  style={{
                    padding: '8px 6px',
                    borderRadius: 9,
                    border: `1px solid ${vasooliFilter === m.id && vasooliDay === 'all' ? 'var(--brand)' : borderCol}`,
                    background: vasooliFilter === m.id && vasooliDay === 'all' ? 'var(--brand)' : cardBg,
                    color: vasooliFilter === m.id && vasooliDay === 'all' ? '#fff' : 'var(--text-primary)',
                    fontSize: '0.73rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Day-of-Week Strip */}
            <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 2 }}>
              <button
                type="button"
                onClick={() => setVasooliDay('all')}
                style={{
                  flexShrink: 0,
                  padding: '5px 10px',
                  borderRadius: 99,
                  border: `1px solid ${vasooliDay === 'all' ? '#10b981' : borderCol}`,
                  background: vasooliDay === 'all' ? 'rgba(16,185,129,0.2)' : cardBg,
                  color: vasooliDay === 'all' ? '#10b981' : 'var(--text-secondary)',
                  fontSize: '0.71rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                All Days
              </button>
              {namedDays.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setVasooliDay(d.value)}
                  style={{
                    flexShrink: 0,
                    padding: '5px 10px',
                    borderRadius: 99,
                    border: `1px solid ${vasooliDay === d.value ? '#10b981' : borderCol}`,
                    background: vasooliDay === d.value ? 'rgba(16,185,129,0.2)' : cardBg,
                    color: vasooliDay === d.value ? '#10b981' : 'var(--text-secondary)',
                    fontSize: '0.71rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {d.value.slice(0, 3)}
                </button>
              ))}
            </div>

            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <input
                type="text"
                autoComplete="off"
                placeholder="Search vasooli party, city (LHR/ISB), phone..."
                value={vasooliSearch}
                onChange={(e) => setVasooliSearch(e.target.value)}
                className="form-input"
                style={{ width: '100%', height: 38, borderRadius: 10, fontSize: '0.84rem', paddingRight: vasooliSearch ? 34 : 10 }}
              />
              {vasooliSearch && (
                <button
                  type="button"
                  aria-label="Clear vasooli search"
                  onClick={() => setVasooliSearch('')}
                  style={{ position: 'absolute', right: 8, border: 'none', background: elevBg, color: inkMuted, borderRadius: 99, width: 20, height: 20, fontSize: 11, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  ✕
                </button>
              )}
            </div>

            {/* Always-Visible Quick Day / Multi-Select Bulk Manager & Day Bar (Hidden for Read-Only Viewer) */}
            {!isViewer && filteredVasooli.length > 0 && (() => {
              const isManualSel = vasooliSelectedIds.size > 0
              const unassignedCnt = filteredVasooli.filter((p) => !String(p.assigned_manager_name || '').trim()).length
              const isOpenPanel = showMobileBulkBar || isManualSel
              return (
                <div
                  style={{
                    background: isManualSel ? 'rgba(99,102,241,0.1)' : cardBg,
                    border: `1px solid ${isManualSel ? 'rgba(99,102,241,0.45)' : borderCol}`,
                    borderRadius: 12,
                    padding: '9px 11px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setShowMobileBulkBar((v) => !v)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        color: isManualSel ? '#6366f1' : inkPrimary,
                        fontSize: '0.76rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5
                      }}
                    >
                      <span>
                        {isManualSel
                          ? `✅ ${vasooliSelectedIds.size} Selected — Bulk Assign`
                          : `👤 Bulk Assign (${vasooliDay === 'all' ? 'Filtered' : vasooliDay}: ${filteredVasooli.length} · ${unassignedCnt} unassg)`}
                      </span>
                      <span style={{ fontSize: 10 }}>{isOpenPanel ? '▴' : '▾'}</span>
                    </button>
                    <div style={{ display: 'inline-flex', gap: 5 }}>
                      {isManualSel ? (
                        <button
                          type="button"
                          onClick={() => setVasooliSelectedIds(new Set())}
                          style={{ padding: '3px 8px', borderRadius: 6, border: `1px solid ${borderCol}`, background: elevBg, color: inkSecondary, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer' }}
                        >
                          ✕ Clear
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setVasooliSelectedIds(new Set(filteredVasooli.map((p) => p.id)))
                            setShowMobileBulkBar(true)
                          }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: `1px solid ${borderCol}`, background: elevBg, color: inkSecondary, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer' }}
                        >
                          ☑️ Select All ({filteredVasooli.length})
                        </button>
                      )}
                    </div>
                  </div>

                  {isOpenPanel && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, paddingTop: 7, borderTop: `1px solid ${borderCol}` }}>
                      {!isManualSel && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', fontWeight: 700, color: mobileBulkOverwrite ? semAmber : inkMuted }}>
                          <input
                            type="checkbox"
                            checked={mobileBulkOverwrite}
                            onChange={(e) => setMobileBulkOverwrite(e.target.checked)}
                          />
                          <span>Overwrite existing managers too (default: sirf Unassigned)</span>
                        </label>
                      )}

                      <div style={{ display: 'flex', gap: 6 }}>
                        <select
                          className="form-select"
                          value={mobileBulkMgr}
                          onChange={(e) => setMobileBulkMgr(e.target.value)}
                          style={{ flex: 1, height: 34, fontSize: '0.76rem', fontWeight: 700, padding: '0 8px' }}
                        >
                          <option value="">👤 Primary Manager...</option>
                          {savedManagers.map((m) => (
                            <option key={m.name.toLowerCase()} value={m.name}>👤 {m.name}</option>
                          ))}
                          <option value="__unassign__">🚫 Remove Manager</option>
                        </select>
                        <button
                          type="button"
                          disabled={mobileBulkBusy || !mobileBulkMgr}
                          onClick={() => handleMobileBulkUpdate('primary_manager', mobileBulkMgr)}
                          style={{ padding: '0 11px', height: 34, borderRadius: 8, border: 'none', background: '#7c3aed', color: '#fff', fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer', opacity: mobileBulkBusy || !mobileBulkMgr ? 0.5 : 1 }}
                        >
                          Assign
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: 6 }}>
                        <select
                          className="form-select"
                          value={mobileBulkSecMgr}
                          onChange={(e) => setMobileBulkSecMgr(e.target.value)}
                          style={{ flex: 1, height: 34, fontSize: '0.76rem', fontWeight: 700, padding: '0 8px' }}
                        >
                          <option value="">🤝 2nd Support Manager...</option>
                          {savedManagers.map((m) => (
                            <option key={`ms_${m.name.toLowerCase()}`} value={m.name}>🤝 {m.name}</option>
                          ))}
                          <option value="__clear__">🚫 Clear 2nd Manager</option>
                        </select>
                        <button
                          type="button"
                          disabled={mobileBulkBusy || !mobileBulkSecMgr}
                          onClick={() => handleMobileBulkUpdate('secondary_manager', mobileBulkSecMgr)}
                          style={{ padding: '0 11px', height: 34, borderRadius: 8, border: 'none', background: '#0284c7', color: '#fff', fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer', opacity: mobileBulkBusy || !mobileBulkSecMgr ? 0.5 : 1 }}
                        >
                          Assign 2nd
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: 6 }}>
                        <select
                          className="form-select"
                          value={mobileBulkDay}
                          onChange={(e) => setMobileBulkDay(e.target.value)}
                          style={{ flex: 1, height: 34, fontSize: '0.76rem', fontWeight: 700, padding: '0 8px' }}
                        >
                          {namedDays.map((d) => <option key={d.value} value={d.value}>📅 {d.label}</option>)}
                          <option value="__flexible__">🔄 Flexible (Unset)</option>
                        </select>
                        <button
                          type="button"
                          disabled={mobileBulkBusy}
                          onClick={() => handleMobileBulkUpdate('vasooli_day', mobileBulkDay)}
                          style={{ padding: '0 11px', height: 34, borderRadius: 8, border: 'none', background: '#4f46e5', color: '#fff', fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer', opacity: mobileBulkBusy ? 0.5 : 1 }}
                        >
                          Set Day
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}

            {vasooliLoading ? (
              <div style={{ textAlign: 'center', padding: 28, color: 'var(--text-muted)', fontSize: '0.84rem' }}>⏳ Loading Vasooli schedule...</div>
            ) : filteredVasooli.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                ✅ Is filter mein koi pending vasooli party nahi hai.
              </div>
            ) : (
              filteredVasooli.map((p) => {
                const callHref = getLocalCallHref(p.phone)
                const curMgr = String(p.assigned_manager_name || '').trim()
                const mgrOpts = savedManagers.some((m) => m.name.toLowerCase() === curMgr.toLowerCase()) || !curMgr
                  ? savedManagers
                  : [{ name: curMgr, phone: p.assigned_manager_phone || '' }, ...savedManagers]
                const isChecked = vasooliSelectedIds.has(p.id)
                return (
                  <div
                    key={p.id}
                    style={{
                      background: isChecked ? 'rgba(99,102,241,0.08)' : cardBg,
                      border: `1px solid ${isChecked ? 'rgba(99,102,241,0.45)' : borderCol}`,
                      borderLeft: `4px solid ${(Number(p.days_since_payment) || 0) >= 15 ? '#ef4444' : '#10b981'}`,
                      borderRadius: 13,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: 1 }}>
                        {!isViewer && (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(ev) => {
                              setVasooliSelectedIds((prev) => {
                                const next = new Set(prev)
                                if (ev.target.checked) next.add(p.id)
                                else next.delete(p.id)
                                return next
                              })
                            }}
                            style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                          />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              onClick={() => {
                                recordRecentPartyId(p.id)
                                setLedgerPartyId(p.id)
                              }}
                              style={{ fontWeight: 900, fontSize: '0.92rem', color: 'var(--text-primary)', cursor: 'pointer', textDecoration: 'underline', textDecorationColor: borderCol }}
                            >
                              {p.name}
                            </span>
                            {onEditParty && (
                              <button
                                type="button"
                                onClick={() => onEditParty(p)}
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 6,
                                  border: `1px solid ${borderCol}`,
                                  background: elevBg,
                                  color: 'var(--text-secondary)',
                                  fontSize: '0.65rem',
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                ✏️ Edit
                              </button>
                            )}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                            {p.city || 'No City'} · {p.days_since_payment != null ? `${p.days_since_payment}d ago` : 'New'}
                            {p.secondary_manager_name ? <span style={{ color: '#0284c7', fontWeight: 700 }}> · 🤝 {p.secondary_manager_name}</span> : ''}
                          </div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: '1.02rem', fontWeight: 900, color: 'var(--green)' }}>
                          {fmtRs(p.net_balance)}
                        </div>
                      </div>
                    </div>

                    {/* Inline 1-Click Manager + Vasooli Day Quick Selectors (Read-Only Badges for Viewer) */}
                    {isViewer ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '3px 8px', borderRadius: 7, background: elevBg, color: curMgr ? '#a855f7' : 'var(--text-muted)', border: `1px solid ${curMgr ? 'rgba(168,85,247,0.35)' : borderCol}` }}>
                          👤 {curMgr || 'Unassigned Mgr'}
                        </span>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '3px 8px', borderRadius: 7, background: elevBg, color: p.vasooli_day ? '#818cf8' : 'var(--text-secondary)', border: `1px solid ${p.vasooli_day ? 'rgba(99,102,241,0.35)' : borderCol}` }}>
                          📅 {p.vasooli_day || 'Flexible'}
                        </span>
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <select
                          value={curMgr}
                          onChange={(ev) => handleUpdateVasooliManager(p.id, ev.target.value)}
                          style={{
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            padding: '5px 7px',
                            borderRadius: 7,
                            background: elevBg,
                            color: curMgr ? '#a855f7' : 'var(--text-muted)',
                            border: `1px solid ${curMgr ? 'rgba(168,85,247,0.4)' : borderCol}`
                          }}
                        >
                          <option value="">👤 Unassigned Mgr</option>
                          {mgrOpts.map((m) => (
                            <option key={m.name.toLowerCase()} value={m.name}>👤 {m.name}</option>
                          ))}
                        </select>
                        <select
                          value={p.vasooli_day || ''}
                          onChange={(ev) => handleUpdateVasooliDay(p.id, ev.target.value)}
                          style={{
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            padding: '5px 7px',
                            borderRadius: 7,
                            background: elevBg,
                            color: p.vasooli_day ? '#818cf8' : 'var(--text-secondary)',
                            border: `1px solid ${p.vasooli_day ? 'rgba(99,102,241,0.4)' : borderCol}`
                          }}
                        >
                          {WEEKDAY_OPTIONS.map((w) => (
                            <option key={w.value} value={w.value}>{w.value ? `📅 ${w.value}` : 'Flexible'}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: isViewer ? '1fr 0.9fr 1fr' : '1.2fr 0.9fr 1fr', gap: 6 }}>
                      {isViewer ? (
                        <button
                          type="button"
                          onClick={() => {
                            recordRecentPartyId(p.id)
                            setLedgerPartyId(p.id)
                          }}
                          style={{
                            padding: '8px 6px',
                            borderRadius: 8,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: 'var(--text-primary)',
                            fontSize: '0.76rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          📄 Ledger
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isDayClosed}
                          onClick={() => setQuickCashSheet({ direction: 'in', partyId: String(p.id), partyName: p.name })}
                          style={{
                            padding: '8px 6px',
                            borderRadius: 8,
                            border: 'none',
                            background: '#059669',
                            color: '#fff',
                            fontSize: '0.76rem',
                            fontWeight: 800,
                            cursor: isDayClosed ? 'not-allowed' : 'pointer',
                            opacity: isDayClosed ? 0.5 : 1
                          }}
                        >
                          💵 Collect
                        </button>
                      )}
                      <a
                        href={callHref || undefined}
                        onClick={(ev) => { if (!callHref) { ev.preventDefault(); addToast('Phone missing', 'error') } }}
                        style={{
                          textAlign: 'center',
                          textDecoration: 'none',
                          padding: '8px 6px',
                          borderRadius: 8,
                          border: '1px solid rgba(59,130,246,0.35)',
                          background: 'rgba(59,130,246,0.12)',
                          color: '#3b82f6',
                          fontSize: '0.76rem',
                          fontWeight: 800
                        }}
                      >
                        📞 Call
                      </a>
                      <button
                        type="button"
                        onClick={() => handleVasooliReminder(p)}
                        style={{
                          padding: '8px 6px',
                          borderRadius: 8,
                          border: '1px solid rgba(34,197,94,0.35)',
                          background: 'rgba(34,197,94,0.12)',
                          color: '#16a34a',
                          fontSize: '0.76rem',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        💚 Remind
                      </button>
                    </div>
                  </div>
                )
              })
            )}
              </>
            )}
          </div>
        )}
      </div>

      {/* ─── QUIET GRAPHITE BOTTOM APP NAVIGATION BAR (Safe-area bottom aware) ─── */}
      <nav
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 1015,
          background: cardBg,
          borderTop: `1px solid ${borderCol}`,
          paddingTop: 8,
          paddingBottom: 'max(12px, env(safe-area-inset-bottom))',
          paddingLeft: 8,
          paddingRight: 8,
          display: 'grid',
          gridTemplateColumns: `repeat(${navItems.length}, 1fr)`,
          gap: 4
        }}
      >
        {navItems.map((item) => {
          const active = mTab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setMTab(item.id)}
              style={{
                border: active ? `1px solid ${borderCol}` : '1px solid transparent',
                borderRadius: 10,
                padding: '6px 4px',
                background: active ? elevBg : 'transparent',
                color: active ? inkPrimary : inkMuted,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
                position: 'relative',
                transition: 'background 150ms cubic-bezier(0.22, 1, 0.36, 1), color 150ms cubic-bezier(0.22, 1, 0.36, 1)'
              }}
            >
              <UiIcon name={item.icon} size={18} strokeWidth={active ? 1.8 : 1.5} style={{ color: active ? semGreen : inkMuted }} />
              <span style={{ fontSize: 11, fontWeight: active ? 600 : 400, lineHeight: '14px' }}>{item.label}</span>
              {item.badge > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: 4,
                    right: '14%',
                    minWidth: 16,
                    height: 16,
                    padding: '0 4px',
                    borderRadius: 6,
                    background: item.id === 'vasooli' ? semRed : elevBg,
                    border: item.id === 'vasooli' ? 'none' : `1px solid ${borderCol}`,
                    color: item.id === 'vasooli' ? '#ffffff' : inkSecondary,
                    fontFamily: fontMono,
                    fontSize: 10,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      {/* ─── BOTTOM SHEET: QUICK CASH / VASOOLI ENTRY ─── */}
      {!isViewer && quickCashSheet && (
        <MobileQuickCashSheet
          initial={quickCashSheet}
          selectedDate={selectedDate}
          parties={parties}
          token={token}
          addToast={addToast}
          onClose={() => setQuickCashSheet(null)}
          onSaved={async () => {
            setQuickCashSheet(null)
            await handleRefreshEverything()
          }}
        />
      )}

      {/* ─── BOTTOM SHEET: QUICK BILL ENTRY ─── */}
      {!isViewer && quickBillSheet && (
        <MobileQuickBillSheet
          initialMode={quickBillSheet.mode}
          initialBillNumber={quickBillSheet.billNumber || ''}
          selectedDate={selectedDate}
          parties={parties}
          token={token}
          addToast={addToast}
          onClose={() => setQuickBillSheet(null)}
          onSaved={async () => {
            setQuickBillSheet(null)
            await handleRefreshEverything()
          }}
        />
      )}

      {/* ─── EXISTING FULL-POWER MODALS (Reused seamlessly on top!) ─── */}
      {ledgerPartyId && (
        <PartyLedgerModal
          partyId={ledgerPartyId}
          token={token}
          addToast={addToast}
          onClose={() => setLedgerPartyId(null)}
          onPreviewPhoto={onPreviewPhoto}
          isSuperAdmin={isSuperAdmin}
          onChanged={handleRefreshEverything}
        />
      )}

      {!isViewer && aiBillModalMode && (
        <Suspense fallback={null}>
          <WholesaleBulkAiScanModal
            mode={aiBillModalMode}
            selectedDate={selectedDate}
            parties={parties}
            existingBills={aiBillModalMode === 'sale' ? salesBills : vendorBills}
            token={token}
            addToast={addToast}
            onClose={() => setAiBillModalMode(null)}
            onSavedAny={handleRefreshEverything}
            onOpenNewParty={onOpenNewParty}
            onPreviewPhoto={onPreviewPhoto}
          />
        </Suspense>
      )}

      {!isViewer && showDayBookAi && (
        <Suspense fallback={null}>
          <WholesaleDayBookAiModal
            selectedDate={selectedDate}
            parties={parties}
            existingSheets={daybookData?.sheets || []}
            token={token}
            addToast={addToast}
            onClose={() => setShowDayBookAi(false)}
            onSavedAny={handleRefreshEverything}
            onPreviewPhoto={onPreviewPhoto}
          />
        </Suspense>
      )}

      {!isViewer && editingDbEntry && (
        <Suspense fallback={null}>
          <WholesaleEditDayBookModal
            entry={editingDbEntry}
            mode={editingDbMode}
            parties={parties}
            token={token}
            addToast={addToast}
            isSuperAdmin={isSuperAdmin}
            isDayClosed={isDayClosed}
            onClose={() => { setEditingDbEntry(null); setEditingDbMode('edit') }}
            onSaved={handleRefreshEverything}
            onReopenDay={onReopenDay}
            onPreviewPhoto={onPreviewPhoto}
            onOpenNewParty={onOpenNewParty}
            onMarkAsCross={(ent) => {
              setEditingDbEntry(null)
              setEditingDbMode('edit')
              setMobileCrossSlips({ prompt: '', initialEntry: ent })
            }}
          />
        </Suspense>
      )}

      {!isViewer && mobileCrossSlips && (
        <Suspense fallback={null}>
          <WholesaleCrossSlipsModal
            selectedDate={selectedDate}
            token={token}
            addToast={addToast}
            isSuperAdmin={isSuperAdmin}
            promptBanner={mobileCrossSlips.prompt || ''}
            initialEntry={mobileCrossSlips.initialEntry || null}
            initialStep={mobileCrossSlips.initialStep || null}
            onClose={() => setMobileCrossSlips(null)}
            onSaved={handleRefreshEverything}
            onVerified={() => {
              handleRefreshEverything()
              setMobileCrossSlips(null)
            }}
            onReopenDay={onReopenDay}
            onPreviewPhoto={onPreviewPhoto}
          />
        </Suspense>
      )}

      {/* ─── PWA INSTALL GUIDE MODAL (iOS & Android) ─── */}
      {showInstallGuide && (
        <div
          onClick={() => setShowInstallGuide(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1350,
            background: 'rgba(0,0,0,0.72)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            padding: 12
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 440,
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderRadius: 18,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>📲 Install TRACE Wholesale App</strong>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowInstallGuide(false)}>✕</button>
            </div>
            {isIOS ? (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                <strong>iPhone / iPad (Safari ya Chrome):</strong>
                <ol style={{ margin: '8px 0 0 18px', padding: 0 }}>
                  <li>Neeche (ya top-right) <strong>Share icon (⬆️)</strong> par tap karein.</li>
                  <li>Neeche scroll kar ke <strong>"Add to Home Screen"</strong> tap karein.</li>
                  <li><strong>"Add"</strong> dabayein — Home Screen par <strong>TRACE Wholesale</strong> app icon ban jayega!</li>
                </ol>
              </div>
            ) : (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                <strong>Android (Chrome):</strong>
                <ol style={{ margin: '8px 0 0 18px', padding: 0 }}>
                  <li>Chrome ke top-right <strong>3 dots (⋮)</strong> menu par tap karein.</li>
                  <li><strong>"Install app"</strong> ya <strong>"Add to Home screen"</strong> select karein.</li>
                  <li><strong>"Install"</strong> tap karein — bilkul native mobile app ki tarah install ho jayega!</li>
                </ol>
              </div>
            )}
            <button type="button" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setShowInstallGuide(false)}>
              Samajh Aa Gaya ✓
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function MobileQuickCashSheet({ initial, selectedDate, parties, token, addToast, onClose, onSaved }) {
  const [direction, setDirection] = useState(initial?.direction || 'in')
  const [paymentMode, setPaymentMode] = useState('cash')
  const [partyId, setPartyId] = useState(initial?.partyId || '')
  const [amount, setAmount] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [description, setDescription] = useState('')
  const [photoUrl, setPhotoUrl] = useState('')
  const [allowDuplicate, setAllowDuplicate] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)

  const handlePhoto = async (file) => {
    if (!file) return
    setUploading(true)
    try {
      const url = await uploadCompressedPhoto(file, 'daybook-mobile', token)
      setPhotoUrl(url)
      addToast('📸 Slip photo attach ho gayi', 'success', 1800)
    } catch (err) {
      addToast(err.message || 'Photo upload fail', 'error')
    } finally {
      setUploading(false)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!amount || Number(amount) <= 0) return addToast('Valid amount enter karein', 'error')
    if (paymentMode === 'discount' && !partyId) return addToast('Kassar ke liye Party select karein', 'error')
    if (!partyId && !description.trim()) return addToast('Party select karein ya Description likhein', 'error')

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
          reference_no: referenceNo.trim(),
          description: description.trim() || (paymentMode === 'discount' ? 'Kassar / Discount' : ''),
          photo_url: photoUrl,
          force_duplicate: allowDuplicate
        }
      })
      addToast(`✅ ${direction === 'in' ? 'Vasooli / IN' : 'Payment / OUT'} save ho gaya`, 'success')
      await onSaved()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1280,
        background: 'rgba(0,0,0,0.74)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center'
      }}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        style={{
          width: '100%',
          maxWidth: 500,
          maxHeight: '90vh',
          overflowY: 'auto',
          background: 'var(--bg-surface)',
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          borderTop: '1px solid var(--border-bright)',
          padding: '16px 16px max(18px, env(safe-area-inset-bottom)) 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 11
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>
            💵 Quick Cash / Vasooli ({fmtDate(selectedDate)})
          </strong>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <button
            type="button"
            onClick={() => setDirection('in')}
            style={{
              padding: 10,
              borderRadius: 10,
              border: `1.5px solid ${direction === 'in' ? '#10b981' : 'var(--border)'}`,
              background: direction === 'in' ? 'rgba(16,185,129,0.18)' : 'var(--bg-elevated)',
              color: direction === 'in' ? '#10b981' : 'var(--text-secondary)',
              fontWeight: 900,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            🟢 Cash IN (Vasooli)
          </button>
          <button
            type="button"
            onClick={() => setDirection('out')}
            style={{
              padding: 10,
              borderRadius: 10,
              border: `1.5px solid ${direction === 'out' ? '#ef4444' : 'var(--border)'}`,
              background: direction === 'out' ? 'rgba(239,68,68,0.18)' : 'var(--bg-elevated)',
              color: direction === 'out' ? '#ef4444' : 'var(--text-secondary)',
              fontWeight: 900,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            🔴 Cash OUT (Kharch)
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
          {[
            { id: 'cash', label: '💵 Cash' },
            { id: 'online', label: '🏦 Online' },
            { id: 'discount', label: '🏷️ Kassar' }
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setPaymentMode(m.id)}
              style={{
                padding: '8px 6px',
                borderRadius: 9,
                border: `1px solid ${paymentMode === m.id ? 'var(--brand)' : 'var(--border)'}`,
                background: paymentMode === m.id ? 'rgba(99,102,241,0.18)' : 'var(--bg-elevated)',
                color: paymentMode === m.id ? 'var(--brand)' : 'var(--text-secondary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div>
          <label style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Party (Optional for Shop Kharch)</label>
          <WholesalePartySearchSelect
            parties={parties}
            value={partyId}
            onChange={(val) => setPartyId(val)}
            placeholder="Search Party..."
          />
        </div>

        <div>
          <label style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Amount (Rs.)</label>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
            className="form-input"
            style={{ width: '100%', height: 46, fontSize: '1.25rem', fontWeight: 900 }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: paymentMode === 'online' ? '1fr 1fr' : '1fr', gap: 8 }}>
          {paymentMode === 'online' && (
            <input
              type="text"
              placeholder="Bank / Ref #"
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              className="form-input"
              style={{ height: 40 }}
            />
          )}
          <input
            type="text"
            placeholder="Note / Detail (e.g. Vasooli, Rent, Tea)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="form-input"
            style={{ height: 40 }}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              handlePhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <input
            ref={galleryRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              handlePhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              disabled={uploading}
              onClick={() => cameraRef.current?.click()}
              className="btn btn-secondary"
              style={{ justifyContent: 'center', fontWeight: 800, fontSize: '0.8rem' }}
            >
              {uploading ? '⏳...' : '📸 Camera'}
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => galleryRef.current?.click()}
              className="btn btn-secondary"
              style={{ justifyContent: 'center', fontWeight: 800, fontSize: '0.8rem', borderColor: 'rgba(99,102,241,0.4)', color: 'var(--brand)' }}
            >
              {uploading ? '⏳...' : '🖼️ Gallery'}
            </button>
          </div>
          {photoUrl && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 10px', borderRadius: 8, background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.35)', fontSize: '0.75rem', fontWeight: 800, color: '#10b981' }}>
              <span>✅ Receipt Photo Attached</span>
              <button type="button" onClick={() => setPhotoUrl('')} style={{ border: 'none', background: 'transparent', color: '#ef4444', fontWeight: 900, cursor: 'pointer' }}>✕ Remove</button>
            </div>
          )}
        </div>

        <label style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          borderRadius: 9,
          background: allowDuplicate ? 'rgba(245,158,11,0.14)' : 'var(--bg-elevated)',
          border: `1px solid ${allowDuplicate ? 'rgba(245,158,11,0.5)' : 'var(--border)'}`,
          color: allowDuplicate ? '#f59e0b' : 'var(--text-secondary)',
          fontSize: '0.77rem',
          fontWeight: 700,
          cursor: 'pointer'
        }}>
          <input
            type="checkbox"
            checked={allowDuplicate}
            onChange={(ev) => setAllowDuplicate(ev.target.checked)}
          />
          <span>🔁 Allow Duplicate Save (same party/amount 2nd entry)</span>
        </label>

        <button
          type="submit"
          disabled={saving || uploading}
          className="btn btn-primary"
          style={{ width: '100%', height: 46, justifyContent: 'center', fontWeight: 900, fontSize: '0.95rem' }}
        >
          {saving ? '⏳ Saving...' : '✅ Save Entry'}
        </button>
      </form>
    </div>
  )
}

function MobileQuickBillSheet({ initialMode = 'sale', initialBillNumber = '', selectedDate, parties, token, addToast, onClose, onSaved }) {
  const [billType, setBillType] = useState(initialMode)
  const isReturnMode = billType === 'sale_return' || billType === 'purchase_return'
  const [paymentTerms, setPaymentTerms] = useState('credit')
  const [billNumber, setBillNumber] = useState(initialBillNumber)
  const [partyId, setPartyId] = useState('')
  const [totalAmount, setTotalAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [photoUrl, setPhotoUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)

  const selectBillType = (nextType) => {
    setBillType(nextType)
    if (nextType === 'sale_return' || nextType === 'purchase_return') {
      setPaymentTerms('credit')
    }
  }

  const handlePhoto = async (file) => {
    if (!file) return
    setUploading(true)
    try {
      const url = await uploadCompressedPhoto(file, `bill-${billType}-mobile`, token)
      setPhotoUrl(url)
      addToast('📸 Bill photo attach ho gayi', 'success', 1800)
    } catch (err) {
      addToast(err.message || 'Photo upload fail', 'error')
    } finally {
      setUploading(false)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!billNumber.trim()) return addToast('Bill Number zaroori hai', 'error')
    if (!totalAmount || Number(totalAmount) <= 0) return addToast('Valid bill amount enter karein', 'error')
    const effectiveTerms = isReturnMode ? 'credit' : paymentTerms
    if (effectiveTerms === 'credit' && !partyId) return addToast(`${isReturnMode ? 'Return / Wapsi' : 'Credit bill'} ke liye Party select karein`, 'error')

    setSaving(true)
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_category: billType,
          bill_date: selectedDate,
          bill_number: billNumber.trim(),
          party_id: partyId ? Number(partyId) : null,
          payment_terms: effectiveTerms,
          total_amount: Number(totalAmount),
          notes: notes.trim() || (isReturnMode ? 'Maal Wapsi / Return' : ''),
          photo_url: photoUrl
        }
      })
      const labelMap = {
        sale: 'Sales Bill',
        sale_return: 'Sale Return (Wapsi)',
        purchase: 'Vendor Bill',
        purchase_return: 'Vendor Return'
      }
      addToast(`✅ ${labelMap[billType] || 'Bill'} #${billNumber.trim()} save ho gaya`, 'success')
      await onSaved()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1280,
        background: 'rgba(0,0,0,0.74)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center'
      }}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        style={{
          width: '100%',
          maxWidth: 500,
          maxHeight: '90vh',
          overflowY: 'auto',
          background: 'var(--bg-surface)',
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          borderTop: '1px solid var(--border-bright)',
          padding: '16px 16px max(18px, env(safe-area-inset-bottom)) 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 11
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: '1rem', color: isReturnMode ? '#e11d48' : 'var(--text-primary)' }}>
            {isReturnMode ? '↩️ Quick Return / Wapsi' : '🧾 Quick New Bill'} ({fmtDate(selectedDate)})
          </strong>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>

        {/* 2x2 Bill & Return Category Selector */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
          {[
            { id: 'sale', label: '🧾 Sale Bill', col: 'var(--brand)', bg: 'rgba(99,102,241,0.16)' },
            { id: 'sale_return', label: '↩️ Sale Return (Wapsi)', col: '#e11d48', bg: 'rgba(225,29,72,0.15)' },
            { id: 'purchase', label: '📦 Vendor Bill', col: '#f59e0b', bg: 'rgba(245,158,11,0.16)' },
            { id: 'purchase_return', label: '↩️ Vendor Return', col: '#be123c', bg: 'rgba(190,18,60,0.15)' }
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => selectBillType(opt.id)}
              style={{
                padding: '9px 6px',
                borderRadius: 10,
                border: `1.5px solid ${billType === opt.id ? opt.col : 'var(--border)'}`,
                background: billType === opt.id ? opt.bg : 'var(--bg-elevated)',
                color: billType === opt.id ? opt.col : 'var(--text-secondary)',
                fontWeight: 900,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {isReturnMode ? (
          <div style={{ padding: '7px 10px', borderRadius: 9, background: 'rgba(225,29,72,0.1)', border: '1px solid rgba(225,29,72,0.32)', fontSize: '0.74rem', fontWeight: 700, color: '#e11d48' }}>
            {billType === 'sale_return'
              ? '↩️ Customer Maal Wapsi — Party ke Khate se balance kam (-Jama) hoga.'
              : '↩️ Vendor / Supplier Return — Vendor ke payable balance se minus hoga.'}
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              onClick={() => setPaymentTerms('credit')}
              style={{
                padding: 8,
                borderRadius: 9,
                border: `1px solid ${paymentTerms === 'credit' ? '#f59e0b' : 'var(--border)'}`,
                background: paymentTerms === 'credit' ? 'rgba(245,158,11,0.16)' : 'var(--bg-elevated)',
                color: paymentTerms === 'credit' ? '#f59e0b' : 'var(--text-secondary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              📒 Credit / Khata
            </button>
            <button
              type="button"
              onClick={() => setPaymentTerms('cash')}
              style={{
                padding: 8,
                borderRadius: 9,
                border: `1px solid ${paymentTerms === 'cash' ? '#10b981' : 'var(--border)'}`,
                background: paymentTerms === 'cash' ? 'rgba(16,185,129,0.16)' : 'var(--bg-elevated)',
                color: paymentTerms === 'cash' ? '#10b981' : 'var(--text-secondary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              💵 Cash
            </button>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 8 }}>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              {isReturnMode ? 'Return / Bill #' : 'Bill #'}
            </label>
            <input
              type="text"
              placeholder={isReturnMode ? 'e.g. 4822-RET ya 4822' : 'e.g. 1425'}
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
              required
              className="form-input"
              style={{ width: '100%', height: 42, fontWeight: 800 }}
            />
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 700, color: isReturnMode ? '#e11d48' : 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              {isReturnMode ? '↩️ Return Amount (Rs.)' : 'Total Amount (Rs.)'}
            </label>
            <input
              type="number"
              inputMode="decimal"
              step="any"
              placeholder="0"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              required
              className="form-input"
              style={{ width: '100%', height: 42, fontSize: '1.1rem', fontWeight: 900, borderColor: isReturnMode ? 'rgba(225,29,72,0.5)' : undefined }}
            />
          </div>
        </div>

        <div>
          <label style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
            Party {isReturnMode || paymentTerms === 'credit' ? '(Required)' : '(Optional for Cash)'}
          </label>
          <WholesalePartySearchSelect
            parties={parties}
            value={partyId}
            onChange={(val) => setPartyId(val)}
            placeholder="Search Party..."
          />
        </div>

        <input
          type="text"
          placeholder={isReturnMode ? 'Wapsi / Return detail (e.g. 4 pcs damage return)' : 'Notes / Items summary (optional)'}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="form-input"
          style={{ height: 40 }}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              handlePhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <input
            ref={galleryRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              handlePhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              disabled={uploading}
              onClick={() => cameraRef.current?.click()}
              className="btn btn-secondary"
              style={{ justifyContent: 'center', fontWeight: 800, fontSize: '0.8rem' }}
            >
              {uploading ? '⏳...' : '📸 Camera'}
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => galleryRef.current?.click()}
              className="btn btn-secondary"
              style={{ justifyContent: 'center', fontWeight: 800, fontSize: '0.8rem', borderColor: 'rgba(99,102,241,0.4)', color: 'var(--brand)' }}
            >
              {uploading ? '⏳...' : '🖼️ Gallery'}
            </button>
          </div>
          {photoUrl && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 10px', borderRadius: 8, background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.35)', fontSize: '0.75rem', fontWeight: 800, color: '#10b981' }}>
              <span>✅ Bill Photo Attached</span>
              <button type="button" onClick={() => setPhotoUrl('')} style={{ border: 'none', background: 'transparent', color: '#ef4444', fontWeight: 900, cursor: 'pointer' }}>✕ Remove</button>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={saving || uploading}
          className="btn btn-primary"
          style={{
            width: '100%',
            height: 46,
            justifyContent: 'center',
            fontWeight: 900,
            fontSize: '0.95rem',
            background: isReturnMode ? '#e11d48' : undefined,
            borderColor: isReturnMode ? '#e11d48' : undefined
          }}
        >
          {saving ? '⏳ Saving...' : isReturnMode ? (billType === 'sale_return' ? '↩️ Save Sale Return (Wapsi)' : '↩️ Save Vendor Return') : '✅ Save Bill'}
        </button>
      </form>
    </div>
  )
}
