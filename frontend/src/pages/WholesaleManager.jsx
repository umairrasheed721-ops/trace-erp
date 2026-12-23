import React, { useState, useEffect, useCallback, lazy, Suspense, useRef } from 'react'
import { useApp } from '../context/AppContext'
import {
  todayPktDate,
  shiftPktDate,
  fmtRs,
  fmtDate,
  wsFetch,
  getWaMode,
  setWaMode
} from '../components/wholesale/wholesaleHelpers'
import {
  savePartiesSnapshot,
  readPartiesSnapshot,
  saveDateSnapshot,
  readDateSnapshot,
  listCachedDates,
  saveVasooliSnapshot,
  getLastSyncedAt,
  isNetworkError,
  formatRelativeSyncTime
} from '../components/wholesale/wholesaleOfflineCache'
import { PartyLedgerModal } from '../components/wholesale/WholesalePartiesTab'
import WholesaleQuickPartyFinderModal from '../components/wholesale/WholesaleQuickPartyFinderModal'
import { WholesalePhotoLightbox } from '../components/wholesale/WholesalePhotoViewer'

// Code-split Desktop tabs & heavy on-demand modals so Mobile PWA loads 3x-4x faster & stays lean in phone cache
const WholesaleMobileApp = lazy(() => import('../components/wholesale/WholesaleMobileApp'))
const WholesaleBillsSection = lazy(() => import('../components/wholesale/WholesaleBillsSection'))
const WholesaleDayBookTab = lazy(() => import('../components/wholesale/WholesaleDayBookTab'))
const WholesaleBillBookTab = lazy(() => import('../components/wholesale/WholesaleBillBookTab'))
const WholesalePartiesTab = lazy(() => import('../components/wholesale/WholesalePartiesTab'))
const PartyFormModal = lazy(() => import('../components/wholesale/WholesalePartiesTab').then((m) => ({ default: m.PartyFormModal })))
const WholesaleDayCloseModal = lazy(() => import('../components/wholesale/WholesaleDayCloseModal'))
const WholesaleManagerRecoveryTab = lazy(() => import('../components/wholesale/WholesaleManagerRecoveryTab'))
const WholesaleUnverifiedDatesModal = lazy(() => import('../components/wholesale/WholesaleUnverifiedDatesModal'))
const WholesaleTeamPerformancePanel = lazy(() => import('../components/wholesale/WholesaleTeamPerformancePanel'))
const WholesaleEditBillModal = lazy(() => import('../components/wholesale/WholesaleEditBillModal'))
const WholesaleBillCheckerModal = lazy(() => import('../components/wholesale/WholesaleBillCheckerModal'))
const WholesaleVasooliTab = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleVasooliTab })))
const WholesaleChequesTab = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleChequesTab })))
const WholesaleAnalyticsTab = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleAnalyticsTab })))
const WholesaleAuditTab = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleAuditTab })))
const WholesaleAiSettingsModal = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleAiSettingsModal })))
const WholesaleDriveSettingsModal = lazy(() => import('../components/wholesale/WholesaleOpsTabs').then((m) => ({ default: m.WholesaleDriveSettingsModal })))

const LazyFallback = () => (
  <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
    Loading...
  </div>
)

export default function WholesaleManager() {
  const { token, user, addToast } = useApp()
  const isViewer = user?.role === 'wholesale_viewer'
  const isAdmin = user?.role === 'admin' || user?.role === 'manager'
  const isSuperAdmin = user?.role === 'admin'

  const [selectedDate, setSelectedDate] = useState(() => todayPktDate())
  const [activeTab, setActiveTab] = useState(() => {
    if (user?.role === 'wholesale_viewer') return 'parties'
    try {
      const saved = sessionStorage.getItem('trace_ws_active_tab')
      if (saved) return saved
    } catch (_) {}
    return user?.role === 'admin' ? 'overview' : 'sales'
  })

  useEffect(() => {
    try { sessionStorage.setItem('trace_ws_active_tab', activeTab) } catch (_) {}
  }, [activeTab])

  useEffect(() => {
    if (isViewer) {
      if (activeTab !== 'parties' && activeTab !== 'vasooli' && activeTab !== 'manager_recovery') {
        setActiveTab('parties')
      }
      return
    }
    if (!isSuperAdmin && (activeTab === 'overview' || activeTab === 'analytics')) {
      setActiveTab('sales')
    } else if (!isAdmin && activeTab === 'audit') {
      setActiveTab('sales')
    }
  }, [isViewer, isSuperAdmin, isAdmin, activeTab])

  const initialDateSnap = readDateSnapshot(selectedDate)
  const initialPartiesSnap = readPartiesSnapshot()
  const [loading, setLoading] = useState(() => !(initialDateSnap || initialPartiesSnap))
  const [summary, setSummary] = useState(() => initialDateSnap?.summary || null)
  const [bills, setBills] = useState(() => initialDateSnap?.bills || [])
  const [daybookData, setDaybookData] = useState(() => initialDateSnap?.daybookData || null)
  const [parties, setParties] = useState(() => initialPartiesSnap?.data || [])
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine === false : false))
  const [lastSyncedAt, setLastSyncedAt] = useState(() => getLastSyncedAt() || initialDateSnap?.savedAt || initialPartiesSnap?.savedAt || 0)
  const [cachedDates, setCachedDates] = useState(() => listCachedDates())
  const [dateHasCache, setDateHasCache] = useState(() => Boolean(initialDateSnap))
  const vasooliPrefetchedRef = useRef(false)

  // Modals
  const [partyModal, setPartyModal] = useState(null) // { party: obj|null, defaultType: 'customer'|'vendor'|'both' }
  const [showDayCloseModal, setShowDayCloseModal] = useState(false)
  const [showAiSettingsModal, setShowAiSettingsModal] = useState(false)
  const [aiSettings, setAiSettings] = useState(null)
  const [showDriveSettingsModal, setShowDriveSettingsModal] = useState(false)
  const [driveSettings, setDriveSettings] = useState(null)
  const [tallyTemplate, setTallyTemplate] = useState('')
  const [waMode, setWaModeState] = useState(() => getWaMode())
  const [lightbox, setLightbox] = useState(null) // { photos: string[], index: number, title }
  const [showUnverifiedModal, setShowUnverifiedModal] = useState(false)
  const [showQuickFinder, setShowQuickFinder] = useState(false)
  const [showBillChecker, setShowBillChecker] = useState(false)
  const [quickLedgerPartyId, setQuickLedgerPartyId] = useState(null)
  const [editingBillModal, setEditingBillModal] = useState(null) // { bill, isDayClosed }
  const [unverifiedQueueMeta, setUnverifiedQueueMeta] = useState(null)
  const [mobileTabJump, setMobileTabJump] = useState(null)
  const [desktopBillFilterJump, setDesktopBillFilterJump] = useState(null)
  const [vasooliRefreshSignal, setVasooliRefreshSignal] = useState(0)

  // Global Ctrl+K / Cmd+K shortcut for instant Quick Party Finder
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault()
        setShowQuickFinder((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Responsive TRACE Wholesale Mobile App mode (auto on mobile <= 820px, installed PWA standalone, or ?mobile=1)
  const [isMobileViewport, setIsMobileViewport] = useState(() => {
    try {
      return window.innerWidth <= 820
    } catch (_) {
      return false
    }
  })
  const [viewOverride, setViewOverride] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('mobile')
      if (q === '1') return 'mobile'
      if (q === '0') return 'desktop'
      return sessionStorage.getItem('trace_ws_view_mode') || ''
    } catch (_) {
      return ''
    }
  })

  useEffect(() => {
    const onResize = () => {
      try { setIsMobileViewport(window.innerWidth <= 820) } catch (_) {}
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const isStandalonePwa = (() => {
    try {
      return window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true
    } catch (_) {
      return false
    }
  })()

  const showMobileApp = viewOverride === 'mobile' || (viewOverride !== 'desktop' && (isMobileViewport || isStandalonePwa))
  const switchViewMode = (mode) => {
    setViewOverride(mode)
    try { sessionStorage.setItem('trace_ws_view_mode', mode) } catch (_) {}
  }

  const openLightbox = useCallback((url, title, photos = null, meta = null) => {
    const rawList = Array.isArray(photos) && photos.length > 0 ? photos : [url]
    const clean = []
    const seen = new Set()
    for (const u of rawList) {
      const s = String(u || '').trim()
      if (s && !seen.has(s)) {
        seen.add(s)
        clean.push(s)
      }
    }
    if (clean.length === 0 && !meta?.bill?.id) return
    setLightbox({
      photos: clean,
      index: 0,
      title,
      ...(meta && typeof meta === 'object' ? meta : {})
    })
  }, [])

  const refreshAll = useCallback(async () => {
    if (!token) return
    // 1) Instant cache hydration (0ms open in basement or weak signal!)
    const dateSnap = readDateSnapshot(selectedDate)
    const partiesSnap = readPartiesSnapshot()
    const hasWarmCache = Boolean(dateSnap || partiesSnap?.data?.length)
    if (dateSnap) {
      setSummary(dateSnap.summary || null)
      setBills(Array.isArray(dateSnap.bills) ? dateSnap.bills : [])
      setDaybookData(dateSnap.daybookData || null)
      setDateHasCache(true)
    } else {
      setDateHasCache(false)
    }
    if (partiesSnap?.data?.length) {
      setParties(partiesSnap.data)
    }
    setCachedDates(listCachedDates())
    if (hasWarmCache) setLoading(false)
    else setLoading(true)

    // Short-circuit cleanly if browser knows it's offline (no hanging spinner)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsOffline(true)
      setLoading(false)
      if (!dateSnap) {
        setSummary(null)
        setBills([])
        setDaybookData(null)
      }
      return
    }

    const reqTimeout = hasWarmCache ? 9000 : 15000
    try {
      if (isViewer) {
        // Strict Read-Only Viewer: ONLY fetch Parties, Tally Template & Vasooli (never hit Bills/DayBook/Summary!)
        const [partiesRes, tallyRes] = await Promise.all([
          wsFetch('/parties', { token, timeoutMs: reqTimeout }),
          wsFetch('/tally-template', { token, timeoutMs: reqTimeout }).catch(() => ({ data: { template: '' } }))
        ])
        const freshParties = partiesRes.data || []
        setParties(freshParties)
        setTallyTemplate(tallyRes.data?.template || '')
        setVasooliRefreshSignal((n) => n + 1)
        setIsOffline(false)
        setDateHasCache(true)
        savePartiesSnapshot(freshParties)
        setLastSyncedAt(Date.now())

        if (!vasooliPrefetchedRef.current) {
          vasooliPrefetchedRef.current = true
          Promise.all([
            wsFetch('/vasooli', { token, timeoutMs: 9000 }),
            wsFetch('/managers', { token, timeoutMs: 9000 }).catch(() => ({ data: [] }))
          ])
            .then(([vRes, mRes]) => {
              if (vRes?.data) saveVasooliSnapshot(vRes.data, Array.isArray(mRes?.data) ? mRes.data : [])
            })
            .catch(() => { vasooliPrefetchedRef.current = false })
        }
        return
      }

      const [sumRes, billsRes, dbkRes, partiesRes, aiRes, driveRes, tallyRes, unvRes] = await Promise.all([
        wsFetch(`/summary?date=${selectedDate}`, { token, timeoutMs: reqTimeout }),
        wsFetch(`/bills?date=${selectedDate}`, { token, timeoutMs: reqTimeout }),
        wsFetch(`/daybook?date=${selectedDate}`, { token, timeoutMs: reqTimeout }),
        wsFetch('/parties', { token, timeoutMs: reqTimeout }),
        wsFetch('/ai-settings', { token, timeoutMs: reqTimeout }).catch(() => ({ data: { has_key: false, ai_enabled: false } })),
        wsFetch('/drive-settings', { token, timeoutMs: reqTimeout }).catch(() => ({ data: { connected: false, active: false } })),
        wsFetch('/tally-template', { token, timeoutMs: reqTimeout }).catch(() => ({ data: { template: '' } })),
        isSuperAdmin ? wsFetch('/unverified-dates', { token, timeoutMs: reqTimeout }).catch(() => ({ data: null })) : Promise.resolve({ data: null })
      ])
      const freshBills = billsRes.data || []
      const freshParties = partiesRes.data || []
      setSummary(sumRes.data)
      setBills(freshBills)
      setDaybookData(dbkRes.data)
      setParties(freshParties)
      setAiSettings(aiRes.data || null)
      setDriveSettings(driveRes.data || null)
      setTallyTemplate(tallyRes.data?.template || '')
      if (isSuperAdmin && unvRes?.data) setUnverifiedQueueMeta(unvRes.data)
      setVasooliRefreshSignal((n) => n + 1)
      setIsOffline(false)
      setDateHasCache(true)

      // Persist clean read-only snapshots for offline basement access
      savePartiesSnapshot(freshParties)
      saveDateSnapshot(selectedDate, { summary: sumRes.data, bills: freshBills, daybookData: dbkRes.data })
      setLastSyncedAt(Date.now())
      setCachedDates(listCachedDates())

      // Silently prefetch Vasooli snapshot once per online session so Vasooli tab also works offline
      if (!vasooliPrefetchedRef.current) {
        vasooliPrefetchedRef.current = true
        Promise.all([
          wsFetch('/vasooli', { token, timeoutMs: 9000 }),
          wsFetch('/managers', { token, timeoutMs: 9000 }).catch(() => ({ data: [] }))
        ])
          .then(([vRes, mRes]) => {
            if (vRes?.data) saveVasooliSnapshot(vRes.data, Array.isArray(mRes?.data) ? mRes.data : [])
          })
          .catch(() => { vasooliPrefetchedRef.current = false })
      }
    } catch (err) {
      if (isNetworkError(err)) {
        setIsOffline(true)
        if (!dateSnap) {
          setSummary(null)
          setBills([])
          setDaybookData(null)
        }
        if (!hasWarmCache) {
          addToast('📡 Internet off hai aur is phone par abhi koi offline cache save nahi hai', 'info')
        }
      } else {
        addToast(err.message, 'error')
      }
    } finally {
      setLoading(false)
    }
  }, [token, selectedDate, isViewer, isSuperAdmin, addToast])

  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  // Auto-detect signal drop / recovery (e.g. walking in & out of basement)
  useEffect(() => {
    const onOffline = () => setIsOffline(true)
    const onOnline = () => {
      setIsOffline(false)
      refreshAll()
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [refreshAll])

  const isDayClosed = Boolean(summary?.closing && summary.closing.status === 'closed')

  const handleVerifyAllDate = async () => {
    try {
      const res = await wsFetch('/verify-date', {
        method: 'POST',
        token,
        body: { date: selectedDate }
      })
      addToast(`✅ ${res.data.bills_verified} Sale Book bills verified mark ho gaye!`, 'success')
      refreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleReopenDay = async (targetDate = null) => {
    if (!isSuperAdmin) return false
    const dateToOpen = (typeof targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) ? targetDate : selectedDate
    if (!window.confirm(`${fmtDate(dateToOpen)} ka Day Close reopen karein taake Day Book aur Bills edit ho sakein?`)) return false
    try {
      await wsFetch('/day-close/reopen', {
        method: 'POST',
        token,
        body: { date: dateToOpen }
      })
      addToast(`🔓 ${fmtDate(dateToOpen)} reopen ho gaya! Ab aap Day Book aur Bills edit kar sakte hain.`, 'success')
      await refreshAll()
      return true
    } catch (err) {
      addToast(err.message, 'error')
      return false
    }
  }

  const salesCount = bills.filter((b) => b.bill_category === 'sale' || b.bill_category === 'sale_return').length
  const vendorCount = bills.filter((b) => b.bill_category === 'purchase' || b.bill_category === 'purchase_return').length
  const daybookCount = daybookData?.entries?.length || 0

  return (
    <div style={{ maxWidth: 1420, margin: '0 auto' }}>
      <Suspense fallback={<LazyFallback />}>
      {showMobileApp ? (
        <WholesaleMobileApp
          selectedDate={selectedDate}
          setSelectedDate={setSelectedDate}
          isDayClosed={isDayClosed}
          isOffline={isOffline}
          lastSyncedAt={lastSyncedAt}
          cachedDates={cachedDates}
          dateHasCache={dateHasCache}
          isViewer={isViewer}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
          summary={summary}
          bills={bills}
          daybookData={daybookData}
          parties={parties}
          aiSettings={aiSettings}
          tallyTemplate={tallyTemplate}
          loading={loading}
          token={token}
          addToast={addToast}
          onRefresh={refreshAll}
          onVerifyAllDate={handleVerifyAllDate}
          onReopenDay={handleReopenDay}
          onOpenDayClose={() => setShowDayCloseModal(true)}
          onOpenNewParty={isViewer ? null : (type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          onEditParty={isViewer ? null : (party) => setPartyModal({ party, defaultType: party.party_type })}
          onEditBill={isViewer ? null : (bill, opts = {}) => setEditingBillModal({ bill, isDayClosed: opts?.isDayClosed ?? isDayClosed })}
          onPreviewPhoto={openLightbox}
          onSwitchToDesktop={() => switchViewMode('desktop')}
          unverifiedQueueMeta={unverifiedQueueMeta}
          onOpenUnverifiedDates={() => setShowUnverifiedModal(true)}
          onOpenQuickFinder={() => setShowQuickFinder(true)}
          onOpenBillChecker={() => setShowBillChecker(true)}
          externalTabJump={mobileTabJump}
        />
      ) : (
      <>
      {/* Top Header & Date Switcher */}
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          marginBottom: 16,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 10
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>🏪 TRACE WHOLESALE</h2>
            {isViewer ? (
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 14,
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  background: 'rgba(6,182,212,0.14)',
                  color: '#06b6d4',
                  border: '1px solid rgba(6,182,212,0.32)'
                }}
              >
                👁️ VIEW ONLY (Parties & Vasooli)
              </span>
            ) : (
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 14,
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  background: isDayClosed ? 'rgba(34,197,94,0.16)' : 'rgba(245,158,11,0.16)',
                  color: isDayClosed ? 'var(--green)' : '#f59e0b'
                }}
              >
                {isDayClosed ? '🔒 DAY CLOSED' : '🟢 REPORTING OPEN'}
              </span>
            )}
          </div>
          <p style={{ margin: 0, marginTop: 3, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            {isViewer
              ? 'Read-Only Access — Parties Khata Ledgers, Vasooli Reminders & Manager Recovery'
              : 'Digital Cross-Checker — Shop Sales Bills, WhatsApp Vendor Bills, Day Book & Khata Ledgers'}
          </p>
        </div>

        {/* Date Controls & Day Close CTA */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!isViewer && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedDate((d) => shiftPktDate(d, -1))}
                title="Previous Day"
              >
                ◀ Prev
              </button>
              <input
                type="date"
                className="form-input"
                value={selectedDate}
                onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
                style={{ width: 152, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedDate(todayPktDate())}
                disabled={selectedDate === todayPktDate()}
                style={{
                  minWidth: 58,
                  justifyContent: 'center',
                  opacity: selectedDate === todayPktDate() ? 0.55 : 1
                }}
                title="Jump to Today"
              >
                Today
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedDate((d) => shiftPktDate(d, 1))}
                title="Next Day"
              >
                Next ▶
              </button>
            </>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => switchViewMode('mobile')}
            title="Open TRACE Wholesale Mobile App View (PWA)"
            style={{ borderColor: 'rgba(99,102,241,0.45)', color: 'var(--brand)', fontWeight: 800 }}
          >
            📱 Mobile App
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={refreshAll}
            disabled={loading}
          >
            🔄 Refresh
          </button>

          {/* Global WhatsApp Mode Toggle (Open for ALL levels: Web vs Native App) */}
          <div
            style={{ display: 'inline-flex', background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 8, padding: 2 }}
            title="Select WhatsApp Web or Native Desktop App for all WhatsApp actions"
          >
            <button
              type="button"
              onClick={() => {
                setWaMode('web')
                setWaModeState('web')
                addToast('🌐 WhatsApp Web mode active', 'info')
              }}
              style={{
                border: 'none', borderRadius: 6, padding: '4px 8px', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer',
                background: waMode === 'web' ? '#16a34a' : 'transparent',
                color: waMode === 'web' ? '#fff' : 'var(--text-secondary)'
              }}
            >
              🌐 WA Web
            </button>
            <button
              type="button"
              onClick={() => {
                setWaMode('native')
                setWaModeState('native')
                addToast('📱 WhatsApp Native App mode active', 'info')
              }}
              style={{
                border: 'none', borderRadius: 6, padding: '4px 8px', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer',
                background: waMode === 'native' ? '#16a34a' : 'transparent',
                color: waMode === 'native' ? '#fff' : 'var(--text-secondary)'
              }}
            >
              📱 WA App
            </button>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowBillChecker(true)}
            title="🧮 Hisab Check — Random bill ki photo scan kar ke on-the-spot Qty × Rate, Wapsi aur Total verify karein (Zero Save / Zero Session)"
            style={{
              borderColor: 'rgba(6,182,212,0.5)',
              background: 'rgba(6,182,212,0.10)',
              color: '#06b6d4',
              fontWeight: 800
            }}
          >
            🧮 Hisab Check
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowQuickFinder(true)}
            title="Instant Party Search — Naam, City Code (LHR/ISB/SGI), Initials, Phone, ya Alias (Ctrl+K)"
            style={{
              borderColor: 'rgba(99,102,241,0.45)',
              color: '#6366f1',
              fontWeight: 700
            }}
          >
            🔍 Find Party <span style={{ fontSize: '0.65rem', opacity: 0.72, marginLeft: 3 }}>Ctrl+K</span>
          </button>

          {user?.role === 'admin' && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowUnverifiedModal(true)}
                title="Tamam unverified dates ki list aur 1-click Verify / Jump quickies"
                style={{
                  borderColor: (unverifiedQueueMeta?.total_dates || 0) > 0 ? 'rgba(245,158,11,0.55)' : 'rgba(34,197,94,0.4)',
                  color: (unverifiedQueueMeta?.total_dates || 0) > 0 ? '#f59e0b' : 'var(--green)',
                  fontWeight: 700
                }}
              >
                {(unverifiedQueueMeta?.total_dates || 0) > 0
                  ? `🔍 Unverified Sale Dates (${unverifiedQueueMeta.total_dates})`
                  : '🛡️ All Sale Dates Verified'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowAiSettingsModal(true)}
                title="Manage Gemini AI Bill Scanner Key inside ERP"
                style={{
                  borderColor: aiSettings?.has_key ? 'rgba(34,197,94,0.4)' : 'rgba(245,158,11,0.4)',
                  color: aiSettings?.has_key ? 'var(--green)' : '#f59e0b'
                }}
              >
                {aiSettings?.has_key ? '🤖 AI Key ✅' : '⚙️ Setup AI Key'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowDriveSettingsModal(true)}
                title="Connect Google Drive 5TB Photo Storage (Zero Railway Disk)"
                style={{
                  borderColor: driveSettings?.active ? 'rgba(34,197,94,0.4)' : 'rgba(59,130,246,0.4)',
                  color: driveSettings?.active ? 'var(--green)' : '#3b82f6'
                }}
              >
                {driveSettings?.active ? '☁️ Drive ✅' : '☁️ Connect Drive'}
              </button>
            </>
          )}

          {isDayClosed && isSuperAdmin && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleReopenDay}
              style={{
                borderColor: 'rgba(245,158,11,0.55)',
                color: '#f59e0b',
                fontWeight: 700
              }}
              title="Super Admin: Closed date ko dubara open karein taake Day Book & Bills edit ho sakein"
            >
              🔓 Reopen Day
            </button>
          )}
          {!isViewer && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowDayCloseModal(true)}
              style={{
                background: isDayClosed ? '#16a34a' : undefined,
                borderColor: isDayClosed ? '#16a34a' : undefined,
                fontWeight: 700
              }}
            >
              {isDayClosed ? '📲 WhatsApp Day Report' : '🔒 Close Day & WhatsApp'}
            </button>
          )}
        </div>
      </div>

      {/* Offline Read-Only Banner (Desktop Parity) */}
      {isOffline && (
        <div
          style={{
            background: 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.42)',
            borderRadius: 'var(--radius)',
            padding: '9px 16px',
            marginBottom: 12,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: '0.82rem'
          }}
        >
          <span>
            📡 <strong>Offline Mode (Read-Only)</strong>
            {lastSyncedAt ? ` — Last synced ${formatRelativeSyncTime(lastSyncedAt)}` : ''}
            {!dateHasCache && cachedDates.length > 0 ? ` • ${fmtDate(selectedDate)} cached nahi hai:` : ' • Parties, Balances & cached dates read ho sakti hain.'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {!dateHasCache && cachedDates.map((d) => (
              <button
                key={d.date}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedDate(d.date)}
                style={{ fontSize: '0.73rem', fontWeight: 700 }}
              >
                📅 {fmtDate(d.date)}
              </button>
            ))}
            <button type="button" className="btn btn-secondary btn-sm" onClick={refreshAll}>
              🔄 Retry
            </button>
          </div>
        </div>
      )}

      {/* Closed Day Notice Banner */}
      {isDayClosed && !isViewer && (
        <div
          style={{
            background: 'rgba(34,197,94,0.09)',
            border: '1px solid rgba(34,197,94,0.28)',
            borderRadius: 'var(--radius)',
            padding: '10px 16px',
            marginBottom: 14,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: '0.82rem'
          }}
        >
          <span>
            ✅ <strong>{fmtDate(selectedDate)}</strong> ki reporting close ho chuki hai
            {summary?.closing?.closed_by ? ` (Closed by ${summary.closing.closed_by})` : ''}. Entries locked hain.
          </span>
          {isSuperAdmin && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleReopenDay}
              style={{ borderColor: 'rgba(245,158,11,0.55)', color: '#f59e0b', fontWeight: 700 }}
            >
              🔓 Reopen Day to Edit
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowDayCloseModal(true)}
          >
            📲 View / Send WhatsApp Report or Reopen
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, overflowX: 'auto', paddingBottom: 4, WebkitOverflowScrolling: 'touch' }}>
        {(isViewer
          ? [
              { id: 'parties', label: `👥 Parties & Khata (${parties.length})` },
              { id: 'vasooli', label: '📅 Vasooli Reminders' },
              { id: 'manager_recovery', label: '📊 Manager Recovery' }
            ]
          : [
              ...(isSuperAdmin ? [{ id: 'overview', label: '📊 Daily Cross-Check' }] : []),
              { id: 'sales', label: `🧾 Sales Bills (${salesCount})` },
              { id: 'billbook', label: `📖 Bill Book Tracker${summary?.bills?.hold_bills_count > 0 ? ` (${summary.bills.hold_bills_count} Hold)` : ''}` },
              { id: 'purchases', label: `📦 Vendor Bills (${vendorCount})` },
              { id: 'daybook', label: `📒 Day Book (${daybookCount})` },
              { id: 'parties', label: `👥 Parties & Khata (${parties.length})` },
              { id: 'vasooli', label: `📅 Vasooli Reminders${summary?.vasooli_due_today_count > 0 ? ` (${summary.vasooli_due_today_count})` : ''}` },
              { id: 'manager_recovery', label: '📊 Manager Recovery' },
              { id: 'cheques', label: `🏦 PDC Cheques${summary?.due_cheques_count > 0 ? ` (${summary.due_cheques_count} Due)` : ''}` },
              ...(isSuperAdmin ? [{ id: 'analytics', label: '📈 Monthly & Aging' }] : []),
              ...(isAdmin ? [{ id: 'audit', label: '🛡️ Audit Log' }] : [])
            ]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            className={`btn ${activeTab === t.id ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setActiveTab(t.id)}
            style={{ borderRadius: 10, fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: DAILY CROSS-CHECK OVERVIEW (Super Admin Only) */}
      {isSuperAdmin && activeTab === 'overview' && (
        <div>
          {/* Row 1: Daily Billing & Cash Cross-Check Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14, marginBottom: 16 }}>
            <div
              onClick={() => setActiveTab('sales')}
              style={{ cursor: 'pointer', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 18 }}
            >
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700 }}>💵 AAJ CASH SALES BILLS ({summary?.bills?.cash_sales_count || 0})</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--green)', marginTop: 6 }}>
                {fmtRs(summary?.bills?.cash_sales_total)}
              </div>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 6 }}>Physical Cash Bill Book match →</div>
            </div>

            <div
              onClick={() => setActiveTab('sales')}
              style={{ cursor: 'pointer', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 18 }}
            >
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700 }}>📒 AAJ CREDIT / KHATA SALES ({summary?.bills?.credit_sales_count || 0})</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#f59e0b', marginTop: 6 }}>
                {fmtRs(summary?.bills?.credit_sales_total)}
              </div>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 6 }}>Posted to Customer Ledgers →</div>
            </div>

            <div
              onClick={() => setActiveTab('purchases')}
              style={{ cursor: 'pointer', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 18 }}
            >
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700 }}>📦 VENDOR STOCK BILLS ({summary?.bills?.purchases_count || 0})</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--red)', marginTop: 6 }}>
                {fmtRs(summary?.bills?.purchases_total)}
              </div>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 6 }}>WhatsApp Supplier Bills →</div>
            </div>

            <div
              onClick={() => setActiveTab('daybook')}
              style={{ cursor: 'pointer', background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius)', padding: 18 }}
            >
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700 }}>💰 EXPECTED NET SHOP CASH FLOW</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: (summary?.expected_shop_cash || 0) >= 0 ? 'var(--green)' : 'var(--red)', marginTop: 6 }}>
                {fmtRs(summary?.expected_shop_cash)}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 6 }}>
                Cash Bills + DayBook Cash IN - Cash OUT
              </div>
            </div>
          </div>

          {/* Row 2: Day Book Breakdown & Overall Khata Totals */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14, marginBottom: 16 }}>
            {/* Day Book Card */}
            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ margin: 0, fontSize: '0.95rem' }}>📒 Day Book Breakdown ({fmtDate(selectedDate)})</h3>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                  📖 {summary?.register_sheets_count || 0} Register Photos
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div style={{ background: 'var(--bg-elevated)', padding: 12, borderRadius: 8 }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>🟢 Cash IN</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--green)', marginTop: 2 }}>{fmtRs(summary?.daybook?.cash_in)}</div>
                </div>
                <div style={{ background: 'var(--bg-elevated)', padding: 12, borderRadius: 8 }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>🏦 Online IN</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#3b82f6', marginTop: 2 }}>{fmtRs(summary?.daybook?.online_in)}</div>
                </div>
                <div style={{ background: 'var(--bg-elevated)', padding: 12, borderRadius: 8 }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>🔴 Cash OUT</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--red)', marginTop: 2 }}>{fmtRs(summary?.daybook?.cash_out)}</div>
                </div>
                <div style={{ background: 'var(--bg-elevated)', padding: 12, borderRadius: 8 }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>🏦 Online OUT</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f97316', marginTop: 2 }}>{fmtRs(summary?.daybook?.online_out)}</div>
                </div>
              </div>
            </div>

            {/* Khata & Verification Card */}
            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 18, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <h3 style={{ margin: 0, fontSize: '0.95rem' }}>👥 Live Market Khata Position</h3>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setActiveTab('parties')}>
                    Open All Ledgers →
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
                  <div style={{ background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.22)', padding: 12, borderRadius: 8 }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      📗 Market se Lene ({summary?.khata_totals?.receivable_parties_count || 0})
                    </div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--green)', marginTop: 2 }}>
                      {fmtRs(summary?.khata_totals?.total_receivable)}
                    </div>
                  </div>
                  <div style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.22)', padding: 12, borderRadius: 8 }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      📕 Suppliers ko Dene ({summary?.khata_totals?.payable_parties_count || 0})
                    </div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--red)', marginTop: 2 }}>
                      {fmtRs(summary?.khata_totals?.total_payable)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Admin Cross-Check Status */}
              <div style={{ background: 'var(--bg-elevated)', padding: '10px 14px', borderRadius: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontSize: '0.78rem' }}>
                  ✅ Sale Book Verified: <strong>{summary?.verification?.verified || 0}</strong> / {summary?.verification?.total || 0} bills
                </span>
                {isSuperAdmin && (summary?.verification?.unverified || 0) > 0 && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={handleVerifyAllDate}>
                    ✅ Verify Sale Bills ({summary.verification.unverified})
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Super Admin Only: Day-Wise Team Session Performance Mini-Dashboard & 14-Day Graph */}
          {isSuperAdmin && (
            <WholesaleTeamPerformancePanel
              token={token}
              addToast={addToast}
            />
          )}
        </div>
      )}

      {/* TAB 2: SHOP SALES BILLS */}
      {activeTab === 'sales' && (
        <WholesaleBillsSection
          mode="sale"
          selectedDate={selectedDate}
          isDayClosed={isDayClosed}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
          token={token}
          addToast={addToast}
          bills={bills}
          parties={parties}
          sequenceCheck={summary?.sequence_check}
          aiReady={Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)}
          onRefresh={refreshAll}
          onOpenNewParty={(type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          onPreviewPhoto={openLightbox}
          onReopenDay={handleReopenDay}
          externalVerifyJump={desktopBillFilterJump}
        />
      )}

      {/* TAB 3: VENDOR WHATSAPP PURCHASE BILLS */}
      {activeTab === 'purchases' && (
        <WholesaleBillsSection
          mode="purchase"
          selectedDate={selectedDate}
          isDayClosed={isDayClosed}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
          token={token}
          addToast={addToast}
          bills={bills}
          parties={parties}
          aiReady={Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)}
          onRefresh={refreshAll}
          onOpenNewParty={(type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          onPreviewPhoto={openLightbox}
          onReopenDay={handleReopenDay}
          externalVerifyJump={desktopBillFilterJump}
        />
      )}

      {/* TAB 4: DAY BOOK (IN & OUT) */}
      {activeTab === 'daybook' && (
        <WholesaleDayBookTab
          selectedDate={selectedDate}
          isDayClosed={isDayClosed}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
          aiReady={Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)}
          token={token}
          addToast={addToast}
          daybookData={daybookData}
          parties={parties}
          onRefresh={refreshAll}
          onOpenNewParty={(type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          onPreviewPhoto={openLightbox}
          onReopenDay={handleReopenDay}
          externalVerifyJump={desktopBillFilterJump}
        />
      )}

      {/* TAB 5: PARTIES & KHATA LEDGERS */}
      {activeTab === 'parties' && (
        <WholesalePartiesTab
          parties={parties}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
          readOnly={isViewer}
          tallyTemplate={tallyTemplate}
          onTallyTemplateSaved={(tpl) => setTallyTemplate(tpl)}
          token={token}
          addToast={addToast}
          onRefresh={refreshAll}
          onOpenNewParty={isViewer ? null : (type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          onEditParty={isViewer ? null : (party) => setPartyModal({ party, defaultType: party.party_type })}
          onPreviewPhoto={openLightbox}
        />
      )}

      {/* TAB 6: WEEKLY VASOOLI & PAYMENT REMINDERS */}
      {activeTab === 'vasooli' && (
        <WholesaleVasooliTab
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          readOnly={isViewer}
          onRefreshAll={refreshAll}
          onOpenManagerRecovery={() => setActiveTab('manager_recovery')}
          onEditParty={isViewer ? null : (party) => setPartyModal({ party, defaultType: party.party_type })}
          onOpenLedger={(pid) => setQuickLedgerPartyId(pid)}
          refreshSignal={vasooliRefreshSignal}
        />
      )}

      {/* TAB 6B: WEEK-WISE MANAGER RECOVERY SCOREBOARD */}
      {activeTab === 'manager_recovery' && (
        <WholesaleManagerRecoveryTab
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          readOnly={isViewer}
          onRefreshAll={refreshAll}
        />
      )}

      {/* TAB 7: POST-DATED CHEQUES (PDC) */}
      {activeTab === 'cheques' && (
        <WholesaleChequesTab
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          parties={parties}
          onRefreshAll={refreshAll}
          onPreviewPhoto={openLightbox}
        />
      )}

      {/* TAB: BILL BOOK SERIES & HOLD TRACKER DASHBOARD */}
      {activeTab === 'billbook' && (
        <WholesaleBillBookTab
          parties={parties}
          selectedDate={selectedDate}
          token={token}
          addToast={addToast}
          onRefreshAll={refreshAll}
          onPreviewPhoto={openLightbox}
          onOpenDayBook={(targetDate) => {
            if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) setSelectedDate(targetDate)
            setActiveTab('daybook')
          }}
          onOpenNewParty={(type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
          isAdmin={isAdmin}
          isSuperAdmin={isSuperAdmin}
        />
      )}

      {/* TAB 8: MONTHLY & AGING ANALYTICS (Super Admin Only) */}
      {isSuperAdmin && activeTab === 'analytics' && (
        <WholesaleAnalyticsTab
          token={token}
          addToast={addToast}
        />
      )}

      {/* TAB 9: ADMIN AUDIT LOG */}
      {activeTab === 'audit' && isAdmin && (
        <WholesaleAuditTab
          token={token}
          addToast={addToast}
        />
      )}
      </>
      )}

      {/* Add / Edit Party Modal */}
      {!isViewer && partyModal && (
        <PartyFormModal
          initialParty={partyModal.party}
          defaultType={partyModal.defaultType}
          parties={parties}
          token={token}
          addToast={addToast}
          onClose={() => setPartyModal(null)}
          onSaved={(savedParty) => {
            refreshAll()
            if (partyModal.onCreated && savedParty) partyModal.onCreated(savedParty)
          }}
        />
      )}

      {/* Day Close & Searchable WhatsApp Report Modal */}
      {!isViewer && showDayCloseModal && (
        <WholesaleDayCloseModal
          selectedDate={selectedDate}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          onClose={() => setShowDayCloseModal(false)}
          onDayStatusChanged={refreshAll}
          onPreviewPhoto={openLightbox}
        />
      )}

      {/* In-ERP Gemini AI Key Settings Modal (Super Admin Only) */}
      {showAiSettingsModal && (
        <WholesaleAiSettingsModal
          initialSettings={aiSettings}
          token={token}
          addToast={addToast}
          onClose={() => setShowAiSettingsModal(false)}
          onSaved={(updated) => setAiSettings(updated)}
        />
      )}

      {/* In-ERP Google Drive 5TB Storage Settings Modal (Super Admin Only) */}
      {showDriveSettingsModal && (
        <WholesaleDriveSettingsModal
          initialSettings={driveSettings}
          token={token}
          addToast={addToast}
          onClose={() => setShowDriveSettingsModal(false)}
          onSaved={(updated) => setDriveSettings(updated)}
        />
      )}

      {/* Unverified Dates List View Modal with Inline Pending Bills & 1-Tap Quickies (Desktop + Mobile Parity) */}
      {showUnverifiedModal && isSuperAdmin && (
        <WholesaleUnverifiedDatesModal
          token={token}
          addToast={addToast}
          onClose={() => setShowUnverifiedModal(false)}
          onJumpToDate={(dt, target, opts = {}) => {
            setSelectedDate(dt)
            const vf = opts?.verifyFilter || ''
            if (showMobileApp) {
              setMobileTabJump({ tab: target === 'daybook' ? 'daybook' : 'bills', verifyFilter: vf, ts: Date.now() })
            } else {
              setActiveTab(target === 'daybook' ? 'daybook' : 'sales')
              if (vf) setDesktopBillFilterJump({ filter: vf, ts: Date.now() })
            }
          }}
          onReopenDay={handleReopenDay}
          onVerifiedAny={refreshAll}
          onPreviewPhoto={openLightbox}
          onEditBill={(bill, opts = {}) => {
            setShowUnverifiedModal(false)
            setEditingBillModal({ bill, isDayClosed: opts?.isDayClosed ?? false })
          }}
        />
      )}

      {/* Ephemeral Zero-Recording Bill Calculator & Math Verifier (Open to ALL Roles) */}
      {showBillChecker && (
        <WholesaleBillCheckerModal
          token={token}
          addToast={addToast}
          onClose={() => setShowBillChecker(false)}
          onPreviewPhoto={openLightbox}
        />
      )}

      {/* Quick Party Finder (Ctrl+K / Top Bar Icon — Desktop + Mobile Parity) */}
      {showQuickFinder && (
        <WholesaleQuickPartyFinderModal
          parties={parties}
          tallyTemplate={tallyTemplate}
          addToast={addToast}
          onClose={() => setShowQuickFinder(false)}
          onOpenLedger={(pid) => setQuickLedgerPartyId(pid)}
          onEditParty={isViewer ? null : (party) => setPartyModal({ party, defaultType: party.party_type })}
          onAddNewParty={isViewer ? null : (type, prefill) => setPartyModal({ party: prefill || null, defaultType: type })}
        />
      )}

      {/* Global Party Ledger Modal opened from Quick Party Finder */}
      {quickLedgerPartyId && (
        <PartyLedgerModal
          partyId={quickLedgerPartyId}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          onClose={() => setQuickLedgerPartyId(null)}
          onPreviewPhoto={openLightbox}
          onChanged={refreshAll}
        />
      )}

      {/* Unified Edit Bill Sheet (Mobile + Desktop: Photo Replace/Add, AI Read, Searchable Party, Breakdown & Open Day) */}
      {!isViewer && editingBillModal?.bill && (
        <WholesaleEditBillModal
          bill={editingBillModal.bill}
          parties={parties}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          isDayClosed={editingBillModal.isDayClosed}
          aiReady={Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)}
          onClose={() => setEditingBillModal(null)}
          onSaved={refreshAll}
          onReopenDay={handleReopenDay}
          onPreviewPhoto={openLightbox}
          onOpenNewParty={(type, prefill = null, onCreated = null) => setPartyModal({
            party: prefill ? { name: prefill.name || '', phone: prefill.phone || '', city: prefill.city || '' } : null,
            defaultType: type,
            onCreated
          })}
        />
      )}

      {/* Global Advanced Photo Lightbox (Zoom, Pan, 3x Loupe, Rotate, Contrast, Multi-Page, Update Photo, Edit Bill & Open Day) */}
      <WholesalePhotoLightbox
        lightbox={lightbox}
        setLightbox={setLightbox}
        token={token}
        addToast={addToast}
        isSuperAdmin={isSuperAdmin}
        isDayClosed={isDayClosed}
        onReopenDay={handleReopenDay}
        onBillUpdated={refreshAll}
        onEditBill={(bill, opts = {}) => setEditingBillModal({ bill, isDayClosed: opts?.isDayClosed ?? isDayClosed })}
      />
      </Suspense>
    </div>
  )
}
