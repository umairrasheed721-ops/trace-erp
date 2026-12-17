import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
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
  uploadCompressedPhoto
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'
import { PartyLedgerModal } from './WholesalePartiesTab'
import WholesaleBulkAiScanModal from './WholesaleBulkAiScanModal'
import WholesaleDayBookAiModal from './WholesaleDayBookAiModal'
import WholesaleManagerRecoveryTab from './WholesaleManagerRecoveryTab'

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
  onPreviewPhoto,
  onSwitchToDesktop
}) {
  const navigate = useNavigate()
  const { user, theme, toggleTheme, logout } = useApp()
  const isDark = theme === 'dark'

  // Strict RBAC default tab: Super Admin -> Home Overview, Staff -> Bills
  const [mTab, setMTab] = useState(() => (isSuperAdmin ? 'home' : 'bills'))
  useEffect(() => {
    if (!isSuperAdmin && mTab === 'home') setMTab('bills')
  }, [isSuperAdmin, mTab])

  // Lock background desktop layout & hide desktop sidebar/topbar cleanly while full-screen mobile app shell is active.
  // Also auto-detect & compensate if Android Chrome has per-origin "Desktop site" (~980px portrait viewport) stuck ON!
  const [desktopSiteOnPhone, setDesktopSiteOnPhone] = useState(false)
  const [dismissDesktopSiteTip, setDismissDesktopSiteTip] = useState(false)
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
  const [dbDirFilter, setDbDirFilter] = useState('all') // 'all' | 'in' | 'out' | 'cash' | 'online'
  const [partySearch, setPartySearch] = useState('')
  const [partyFilter, setPartyFilter] = useState('all') // 'all' | 'receivable' | 'payable'
  const [partyDayFilter, setPartyDayFilter] = useState('all')

  // Vasooli live state
  const [vasooliData, setVasooliData] = useState(null)
  const [vasooliLoading, setVasooliLoading] = useState(false)
  const [vasooliSubTab, setVasooliSubTab] = useState('queue') // 'queue' | 'managers'
  const [recoveryRefreshSignal, setRecoveryRefreshSignal] = useState(0)
  const [vasooliFilter, setVasooliFilter] = useState('due_today') // 'due_today' | 'stuck_15' | 'all'
  const [vasooliDay, setVasooliDay] = useState('all')
  const [vasooliSearch, setVasooliSearch] = useState('')

  const loadVasooli = useCallback(async () => {
    if (!token) return
    setVasooliLoading(true)
    try {
      const res = await wsFetch('/vasooli', { token })
      setVasooliData(res.data || null)
    } catch (err) {
      addToast(err.message || 'Vasooli load fail', 'error')
    } finally {
      setVasooliLoading(false)
    }
  }, [token, addToast])

  useEffect(() => {
    if (mTab === 'vasooli' && !vasooliData) {
      loadVasooli()
    }
  }, [mTab, vasooliData, loadVasooli])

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
  const activeBills = useMemo(() => {
    const list = billMode === 'sale' ? salesBills : vendorBills
    if (!billSearch.trim()) return list
    const q = billSearch.trim().toLowerCase()
    return list.filter(
      (b) =>
        String(b.bill_number || '').toLowerCase().includes(q) ||
        String(b.party_name || '').toLowerCase().includes(q) ||
        String(b.notes || '').toLowerCase().includes(q)
    )
  }, [billMode, salesBills, vendorBills, billSearch])

  const daybookEntries = useMemo(() => {
    const list = Array.isArray(daybookData?.entries) ? daybookData.entries : []
    return list.filter((e) => {
      if (dbDirFilter === 'in' && e.direction !== 'in') return false
      if (dbDirFilter === 'out' && e.direction !== 'out') return false
      if (dbDirFilter === 'cash' && e.payment_mode !== 'cash') return false
      if (dbDirFilter === 'online' && e.payment_mode !== 'online' && e.payment_mode !== 'cross') return false
      return true
    })
  }, [daybookData, dbDirFilter])

  const filteredParties = useMemo(() => {
    return parties.filter((p) => {
      const bal = Number(p.net_balance) || 0
      if (partyFilter === 'receivable' && bal <= 0.01) return false
      if (partyFilter === 'payable' && bal >= -0.01) return false
      const vd = String(p.vasooli_day || '').trim()
      if (partyDayFilter === 'flexible' && vd) return false
      if (partyDayFilter !== 'all' && partyDayFilter !== 'flexible' && vd.toLowerCase() !== partyDayFilter.toLowerCase()) return false
      if (partySearch.trim()) {
        const q = partySearch.trim().toLowerCase()
        return (
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.city || '').toLowerCase().includes(q) ||
          String(p.phone || '').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [parties, partyFilter, partyDayFilter, partySearch])

  const vasooliParties = vasooliData?.parties || []
  const filteredVasooli = useMemo(() => {
    return vasooliParties.filter((p) => {
      if (vasooliDay === 'all' && vasooliFilter === 'due_today' && !p.is_due_today) return false
      if (vasooliFilter === 'stuck_15' && (Number(p.days_since_payment) || 0) < 15) return false
      const vd = String(p.vasooli_day || '').trim()
      if (vasooliDay === 'flexible' && vd) return false
      if (vasooliDay !== 'all' && vasooliDay !== 'flexible' && vd.toLowerCase() !== vasooliDay.toLowerCase()) return false
      if (vasooliSearch.trim()) {
        const q = vasooliSearch.trim().toLowerCase()
        return (
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.city || '').toLowerCase().includes(q) ||
          String(p.phone || '').toLowerCase().includes(q)
        )
      }
      return true
    })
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

  const handleToggleDbVerify = async (entry) => {
    if (!isSuperAdmin) return
    try {
      await wsFetch(`/daybook/${entry.id}/verify`, { method: 'PUT', token })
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
    try {
      await wsFetch(`/parties/${party.id}/mark-reminded`, { method: 'POST', token })
      loadVasooli()
    } catch (_) {}
  }

  const aiReady = Boolean(aiSettings?.has_key && aiSettings?.ai_enabled)

  // Styling tokens (solid opaque backgrounds — never transparent!)
  const baseBg = isDark ? '#0b1120' : '#f1f5f9'
  const cardBg = isDark ? '#111827' : '#ffffff'
  const elevBg = isDark ? '#1e293b' : '#f8fafc'
  const borderCol = isDark ? 'rgba(148,163,184,0.18)' : '#e2e8f0'
  const brandGrad = isDark
    ? 'linear-gradient(135deg, #312e81 0%, #4338ca 58%, #047857 100%)'
    : 'linear-gradient(135deg, #3730a3 0%, #4f46e5 60%, #059669 100%)'

  const navItems = isSuperAdmin
    ? [
        { id: 'home', icon: '🏠', label: 'Home' },
        { id: 'bills', icon: '🧾', label: 'Bills', badge: salesBills.length + vendorBills.length },
        { id: 'daybook', icon: '📒', label: 'Day Book', badge: (daybookData?.entries || []).length },
        { id: 'parties', icon: '👥', label: 'Parties' },
        { id: 'vasooli', icon: '💰', label: 'Vasooli', badge: summary?.vasooli_due_today_count || 0 }
      ]
    : [
        { id: 'bills', icon: '🧾', label: 'Bills', badge: salesBills.length + vendorBills.length },
        { id: 'daybook', icon: '📒', label: 'Day Book', badge: (daybookData?.entries || []).length },
        { id: 'parties', icon: '👥', label: 'Parties' },
        { id: 'vasooli', icon: '💰', label: 'Vasooli', badge: summary?.vasooli_due_today_count || 0 }
      ]

  const namedDays = useMemo(() => WEEKDAY_OPTIONS.filter((w) => Boolean(w.value) && w.value !== 'Weekly'), [])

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
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        fontSize: '0.95rem'
      }}
    >
      {/* ─── TOP APP BAR (Safe-area top aware) ─── */}
      <div
        style={{
          background: brandGrad,
          color: '#ffffff',
          paddingTop: 'max(14px, env(safe-area-inset-top))',
          paddingLeft: 14,
          paddingRight: 14,
          paddingBottom: 12,
          boxShadow: '0 4px 18px rgba(0,0,0,0.28)',
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'rgba(255,255,255,0.2)',
                border: '1px solid rgba(255,255,255,0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 900,
                fontSize: '0.86rem',
                flexShrink: 0
              }}
            >
              TW
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', minWidth: 0 }}>
                <span style={{ fontWeight: 900, fontSize: '0.94rem', letterSpacing: '-0.02em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  TRACE Wholesale
                </span>
                <span
                  style={{
                    fontSize: '0.62rem',
                    fontWeight: 800,
                    padding: '1px 6px',
                    borderRadius: 99,
                    background: isSuperAdmin ? 'rgba(251,191,36,0.28)' : 'rgba(255,255,255,0.2)',
                    border: '1px solid rgba(255,255,255,0.38)',
                    color: '#fff',
                    whiteSpace: 'nowrap',
                    flexShrink: 0
                  }}
                >
                  {isSuperAdmin ? '👑 Admin' : `👤 ${user?.username || 'Staff'}`}
                </span>
              </div>
              <div style={{ fontSize: '0.7rem', opacity: 0.9, fontWeight: 600, marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {isDayClosed ? '🔒 Day Closed' : '🟢 Open'} · {fmtDate(selectedDate)}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {!isStandalone && (
              <button
                type="button"
                onClick={handleInstallClick}
                style={{
                  border: '1px solid rgba(167,243,208,0.7)',
                  background: 'rgba(16,185,129,0.3)',
                  color: '#ecfdf5',
                  borderRadius: 8,
                  padding: '5px 7px',
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                📲
              </button>
            )}
            <button
              type="button"
              onClick={handleRefreshEverything}
              disabled={loading}
              aria-label="Refresh"
              style={{
                border: '1px solid rgba(255,255,255,0.3)',
                background: 'rgba(255,255,255,0.16)',
                color: '#fff',
                borderRadius: 8,
                width: 31,
                height: 31,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.86rem',
                cursor: 'pointer'
              }}
            >
              {loading ? '⏳' : '🔄'}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              style={{
                border: '1px solid rgba(255,255,255,0.3)',
                background: 'rgba(255,255,255,0.16)',
                color: '#fff',
                borderRadius: 8,
                width: 31,
                height: 31,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.86rem',
                cursor: 'pointer'
              }}
            >
              {isDark ? '☀️' : '🌙'}
            </button>
            <button
              type="button"
              onClick={onSwitchToDesktop}
              title="Switch to Desktop View"
              style={{
                border: '1px solid rgba(255,255,255,0.3)',
                background: 'rgba(255,255,255,0.16)',
                color: '#fff',
                borderRadius: 8,
                width: 31,
                height: 31,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.82rem',
                cursor: 'pointer'
              }}
            >
              💻
            </button>
            {isSuperAdmin ? (
              <button
                type="button"
                onClick={() => navigate('/')}
                title="Back to Full ERP"
                style={{
                  border: '1px solid rgba(255,255,255,0.35)',
                  background: 'rgba(15,23,42,0.38)',
                  color: '#fff',
                  borderRadius: 8,
                  height: 31,
                  padding: '0 7px',
                  fontSize: '0.68rem',
                  fontWeight: 800,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                ← ERP
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Logout karna hai?')) logout()
                }}
                title="Logout"
                style={{
                  border: '1px solid rgba(255,255,255,0.3)',
                  background: 'rgba(239,68,68,0.34)',
                  color: '#fff',
                  borderRadius: 8,
                  width: 31,
                  height: 31,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.82rem',
                  cursor: 'pointer'
                }}
              >
                🚪
              </button>
            )}
          </div>
        </div>

        {/* Compact Date Switcher Bar (zero date truncation on 360px+ screens) */}
        <div
          style={{
            marginTop: 9,
            display: 'flex',
            alignItems: 'center',
            gap: 4
          }}
        >
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftPktDate(d, -1))}
            style={{
              border: '1px solid rgba(255,255,255,0.28)',
              background: 'rgba(255,255,255,0.16)',
              color: '#fff',
              borderRadius: 9,
              width: 34,
              height: 36,
              padding: 0,
              fontWeight: 800,
              fontSize: '0.84rem',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            ◀
          </button>
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              height: 36,
              borderRadius: 9,
              border: '1px solid rgba(255,255,255,0.32)',
              background: 'rgba(15,23,42,0.34)',
              color: '#fff',
              padding: '0 7px',
              fontSize: '0.8rem',
              fontWeight: 800
            }}
          />
          <button
            type="button"
            onClick={() => setSelectedDate(todayPktDate())}
            disabled={selectedDate === todayPktDate()}
            style={{
              border: '1px solid rgba(255,255,255,0.28)',
              background: selectedDate === todayPktDate() ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.24)',
              color: '#fff',
              opacity: selectedDate === todayPktDate() ? 0.65 : 1,
              borderRadius: 9,
              height: 36,
              padding: '0 8px',
              fontWeight: 800,
              fontSize: '0.72rem',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftPktDate(d, 1))}
            style={{
              border: '1px solid rgba(255,255,255,0.28)',
              background: 'rgba(255,255,255,0.16)',
              color: '#fff',
              borderRadius: 9,
              width: 34,
              height: 36,
              padding: 0,
              fontWeight: 800,
              fontSize: '0.84rem',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            ▶
          </button>
          <button
            type="button"
            onClick={onOpenDayClose}
            style={{
              border: '1px solid rgba(255,255,255,0.38)',
              background: isDayClosed ? '#16a34a' : 'rgba(15,23,42,0.42)',
              color: '#fff',
              borderRadius: 9,
              height: 36,
              padding: '0 9px',
              fontWeight: 800,
              fontSize: '0.73rem',
              whiteSpace: 'nowrap',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            {isDayClosed ? '📲 Report' : '🔒 Close'}
          </button>
        </div>
      </div>

      {/* ─── MAIN SCROLLABLE CONTENT ─── */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          padding: '14px 14px 104px 14px'
        }}
      >
        {desktopSiteOnPhone && !dismissDesktopSiteTip && (
          <div
            style={{
              background: 'rgba(245,158,11,0.14)',
              border: '1px solid rgba(245,158,11,0.42)',
              borderRadius: 12,
              padding: '10px 12px',
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: '0.78rem',
              lineHeight: 1.4
            }}
          >
            <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
              📱 Chrome me <strong>"Desktop site"</strong> ON hai — full native phone layout ke liye Chrome <strong>⋮</strong> menu se <strong>Desktop site</strong> OFF karein.
            </span>
            <button
              type="button"
              onClick={() => setDismissDesktopSiteTip(true)}
              style={{
                border: '1px solid rgba(245,158,11,0.45)',
                background: 'transparent',
                color: '#f59e0b',
                borderRadius: 8,
                padding: '4px 8px',
                fontSize: '0.74rem',
                fontWeight: 800,
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              ✕
            </button>
          </div>
        )}
        {isDayClosed && (
          <div
            style={{
              background: 'rgba(34,197,94,0.1)',
              border: '1px solid rgba(34,197,94,0.32)',
              borderRadius: 12,
              padding: '9px 12px',
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: '0.76rem'
            }}
          >
            <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
              🔒 <strong>{fmtDate(selectedDate)}</strong> closed hai.
            </span>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={onReopenDay}
                style={{
                  border: '1px solid rgba(245,158,11,0.55)',
                  background: 'rgba(245,158,11,0.15)',
                  color: '#f59e0b',
                  borderRadius: 8,
                  padding: '5px 10px',
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                🔓 Reopen
              </button>
            )}
          </div>
        )}

        {/* ══════════════════ TAB 1: SUPER ADMIN HOME OVERVIEW ══════════════════ */}
        {isSuperAdmin && mTab === 'home' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Quick Action 2x2 Thumb-Friendly Tiles */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {[
                {
                  icon: '💵',
                  label: 'Cash / Vasooli',
                  sub: 'IN / OUT Entry',
                  bg: 'rgba(16,185,129,0.14)',
                  border: 'rgba(16,185,129,0.38)',
                  onClick: () => setQuickCashSheet({ direction: 'in', partyId: '', partyName: '' })
                },
                {
                  icon: '🧾',
                  label: 'New Bill',
                  sub: 'Sale / Vendor',
                  bg: 'rgba(99,102,241,0.16)',
                  border: 'rgba(99,102,241,0.4)',
                  onClick: () => setQuickBillSheet({ mode: 'sale' })
                },
                {
                  icon: '📷',
                  label: 'AI Bill Scan',
                  sub: 'Camera Auto-Read',
                  bg: 'rgba(245,158,11,0.14)',
                  border: 'rgba(245,158,11,0.38)',
                  onClick: () => setAiBillModalMode('sale')
                },
                {
                  icon: '📖',
                  label: 'AI DayBook',
                  sub: 'Scan Register Page',
                  bg: 'rgba(59,130,246,0.14)',
                  border: 'rgba(59,130,246,0.38)',
                  onClick: () => setShowDayBookAi(true)
                }
              ].map((a) => (
                <button
                  key={a.label}
                  type="button"
                  disabled={isDayClosed}
                  onClick={a.onClick}
                  style={{
                    padding: '13px 12px',
                    borderRadius: 14,
                    border: `1px solid ${a.border}`,
                    background: a.bg,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    textAlign: 'left',
                    cursor: isDayClosed ? 'not-allowed' : 'pointer',
                    opacity: isDayClosed ? 0.5 : 1
                  }}
                >
                  <span style={{ fontSize: '1.55rem', lineHeight: 1, flexShrink: 0 }}>{a.icon}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.88rem', fontWeight: 900, color: 'var(--text-primary)', lineHeight: 1.2 }}>
                      {a.label}
                    </div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {a.sub}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Hero Expected Net Cash + Market Khata Position */}
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 16, padding: 16 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>
                💰 Expected Net Shop Cash ({fmtDate(selectedDate)})
              </div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: '2rem',
                  fontWeight: 900,
                  marginTop: 4,
                  lineHeight: 1.15,
                  color: (summary?.expected_shop_cash || 0) >= 0 ? '#22c55e' : '#ef4444'
                }}
              >
                {fmtRs(summary?.expected_shop_cash)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 14 }}>
                <div
                  onClick={() => { setPartyFilter('receivable'); setMTab('parties') }}
                  style={{ background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.32)', borderRadius: 12, padding: '12px', cursor: 'pointer' }}
                >
                  <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                    📗 Market se Lene ({summary?.khata_totals?.receivable_parties_count || 0})
                  </div>
                  <div className="tabular-nums" style={{ fontSize: '1.18rem', fontWeight: 900, color: '#22c55e', marginTop: 4 }}>
                    {fmtRs(summary?.khata_totals?.total_receivable)}
                  </div>
                </div>
                <div
                  onClick={() => { setPartyFilter('payable'); setMTab('parties') }}
                  style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.32)', borderRadius: 12, padding: '12px', cursor: 'pointer' }}
                >
                  <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                    📕 Suppliers ko Dene ({summary?.khata_totals?.payable_parties_count || 0})
                  </div>
                  <div className="tabular-nums" style={{ fontSize: '1.18rem', fontWeight: 900, color: '#ef4444', marginTop: 4 }}>
                    {fmtRs(summary?.khata_totals?.total_payable)}
                  </div>
                </div>
              </div>
            </div>

            {/* Today's Sales & Purchases 2x2 Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {[
                { label: `💵 Cash Sales (${summary?.bills?.cash_sales_count || 0})`, val: fmtRs(summary?.bills?.cash_sales_total), color: '#22c55e', tab: 'bills', mode: 'sale' },
                { label: `📒 Credit Sales (${summary?.bills?.credit_sales_count || 0})`, val: fmtRs(summary?.bills?.credit_sales_total), color: '#f59e0b', tab: 'bills', mode: 'sale' },
                { label: `📦 Vendor Bills (${summary?.bills?.purchases_count || 0})`, val: fmtRs(summary?.bills?.purchases_total), color: '#ef4444', tab: 'bills', mode: 'purchase' },
                { label: `🟢 Cash + Online IN`, val: fmtRs((summary?.daybook?.cash_in || 0) + (summary?.daybook?.online_in || 0)), color: '#3b82f6', tab: 'daybook' }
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
                    borderRadius: 13,
                    padding: '13px 14px',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)' }}>{k.label}</div>
                  <div className="tabular-nums" style={{ fontSize: '1.2rem', fontWeight: 900, color: k.color, marginTop: 4 }}>
                    {k.val}
                  </div>
                </button>
              ))}
            </div>

            {/* Day Book IN/OUT Compact Strip */}
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 15, padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <span style={{ fontSize: '0.88rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  📒 Day Book Breakdown
                </span>
                <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 700 }}>
                  ✅ Verified {summary?.verification?.verified || 0}/{summary?.verification?.total || 0}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9 }}>
                <div style={{ background: elevBg, borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>🟢 Cash IN</div>
                  <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: '#22c55e', marginTop: 2 }}>{fmtRs(summary?.daybook?.cash_in)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>🏦 Online IN</div>
                  <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: '#3b82f6', marginTop: 2 }}>{fmtRs(summary?.daybook?.online_in)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>🔴 Cash OUT</div>
                  <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: '#ef4444', marginTop: 2 }}>{fmtRs(summary?.daybook?.cash_out)}</div>
                </div>
                <div style={{ background: elevBg, borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>🏦 Online OUT</div>
                  <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: '#f97316', marginTop: 2 }}>{fmtRs(summary?.daybook?.online_out)}</div>
                </div>
              </div>
              {(summary?.verification?.unverified || 0) > 0 && (
                <button
                  type="button"
                  onClick={onVerifyAllDate}
                  className="btn btn-primary"
                  style={{ width: '100%', marginTop: 12, height: 42, justifyContent: 'center', fontWeight: 800, fontSize: '0.88rem' }}
                >
                  ✅ Verify All Pending Entries ({summary.verification.unverified})
                </button>
              )}
            </div>

            {/* Quick Navigation Shortcuts */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                type="button"
                onClick={() => setMTab('vasooli')}
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 14,
                  padding: '13px 14px',
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: '0.84rem', fontWeight: 900, color: 'var(--text-primary)' }}>💰 Vasooli Reminders</div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#f59e0b', marginTop: 3 }}>
                  {summary?.vasooli_due_today_count || 0} Due Today →
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMTab('parties')}
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 14,
                  padding: '13px 14px',
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: '0.84rem', fontWeight: 900, color: 'var(--text-primary)' }}>👥 All Khata Parties</div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#818cf8', marginTop: 3 }}>
                  {parties.length} Total Parties →
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setVasooliSubTab('managers')
                  setMTab('vasooli')
                }}
                style={{
                  gridColumn: '1 / -1',
                  background: isDark ? '#1a2340' : '#eef2ff',
                  border: '1px solid rgba(99,102,241,0.4)',
                  borderRadius: 14,
                  padding: '13px 14px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10
                }}
              >
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 900, color: 'var(--text-primary)' }}>📊 Manager Weekly Recovery</div>
                  <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#6366f1', marginTop: 2 }}>
                    Week-wise Paid vs Pending, Missed Vasooli & 4-Week Trend →
                  </div>
                </div>
                <span style={{ fontSize: '1.1rem' }}>📈</span>
              </button>
            </div>
          </div>
        )}

        {/* ══════════════════ TAB 2: BILLS (SALES & VENDOR) ══════════════════ */}
        {mTab === 'bills' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Sales / Vendor Segmented Switcher */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, background: cardBg, padding: 4, borderRadius: 11, border: `1px solid ${borderCol}` }}>
              {[
                { id: 'sale', label: `🧾 Sales Bills (${salesBills.length})` },
                { id: 'purchase', label: `📦 Vendor Bills (${vendorBills.length})` }
              ].map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setBillMode(seg.id)}
                  style={{
                    border: 'none',
                    borderRadius: 8,
                    padding: '9px 8px',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                    background: billMode === seg.id ? 'var(--brand)' : 'transparent',
                    color: billMode === seg.id ? '#fff' : 'var(--text-secondary)'
                  }}
                >
                  {seg.label}
                </button>
              ))}
            </div>

            {/* Action Buttons Row */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setQuickBillSheet({ mode: billMode })}
                className="btn btn-primary"
                style={{ justifyContent: 'center', padding: '10px 8px', fontWeight: 800, fontSize: '0.8rem', opacity: isDayClosed ? 0.5 : 1 }}
              >
                ➕ New {billMode === 'sale' ? 'Sale' : 'Vendor'} Bill
              </button>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setQuickBillSheet({ mode: billMode === 'sale' ? 'sale_return' : 'purchase_return' })}
                className="btn btn-secondary"
                style={{
                  justifyContent: 'center',
                  padding: '10px 8px',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  borderColor: 'rgba(225,29,72,0.45)',
                  background: 'rgba(225,29,72,0.1)',
                  color: '#e11d48',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                ↩️ Add {billMode === 'sale' ? 'Sale' : 'Vendor'} Return
              </button>
              <button
                type="button"
                disabled={isDayClosed}
                onClick={() => setAiBillModalMode(billMode)}
                className="btn btn-secondary"
                style={{
                  gridColumn: '1 / -1',
                  justifyContent: 'center',
                  padding: '9px 8px',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  borderColor: aiReady ? 'rgba(245,158,11,0.5)' : borderCol,
                  color: aiReady ? '#f59e0b' : 'var(--text-primary)',
                  opacity: isDayClosed ? 0.5 : 1
                }}
              >
                📷 Camera AI Scan
              </button>
            </div>

            <input
              type="search"
              placeholder="🔍 Search bill #, party, note..."
              value={billSearch}
              onChange={(e) => setBillSearch(e.target.value)}
              className="form-input"
              style={{ width: '100%', height: 38, borderRadius: 10, fontSize: '0.84rem' }}
            />

            {activeBills.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                Is date ({fmtDate(selectedDate)}) par koi {billMode === 'sale' ? 'Sales' : 'Vendor'} bill nahi hai.
              </div>
            ) : (
              activeBills.map((b) => {
                const photos = [b.photo_url, ...(Array.isArray(b.extra_photos) ? b.extra_photos : [])].filter(Boolean)
                const isReturnBill = b.bill_category === 'sale_return' || b.bill_category === 'purchase_return'
                const linkedWapsi = !isReturnBill ? (Number(b.effective_return_amount ?? b.return_amount) || 0) : 0
                const netAfterWapsi = Math.max(0, (Number(b.total_amount) || 0) - linkedWapsi)
                return (
                  <div
                    key={b.id}
                    style={{
                      background: cardBg,
                      border: `1px solid ${isReturnBill ? 'rgba(225,29,72,0.38)' : borderCol}`,
                      borderLeft: `4px solid ${isReturnBill ? '#e11d48' : b.payment_terms === 'cash' ? '#10b981' : '#f59e0b'}`,
                      borderRadius: 13,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 900, fontSize: '0.88rem', color: isReturnBill ? '#e11d48' : 'var(--brand)' }}>#{b.bill_number || b.id}</span>
                          {isReturnBill ? (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: 99,
                                background: 'rgba(225,29,72,0.14)',
                                color: '#e11d48'
                              }}
                            >
                              ↩️ Wapsi / Return
                            </span>
                          ) : (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: 99,
                                background: b.payment_terms === 'cash' ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)',
                                color: b.payment_terms === 'cash' ? '#10b981' : '#f59e0b'
                              }}
                            >
                              {b.payment_terms === 'cash' ? '💵 Cash' : '📒 Credit'}
                            </span>
                          )}
                          {b.is_hold ? (
                            <span style={{ fontSize: '0.65rem', fontWeight: 800, padding: '2px 6px', borderRadius: 99, background: 'rgba(239,68,68,0.16)', color: 'var(--red)' }}>
                              ⏸️ HOLD
                            </span>
                          ) : null}
                        </div>
                        <div style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--text-primary)', marginTop: 3 }}>
                          {b.party_name || 'Walk-in Cash Customer'}
                        </div>
                        {b.notes && (
                          <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
                            {b.notes}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: isReturnBill ? '#e11d48' : billMode === 'sale' ? 'var(--green)' : 'var(--red)' }}>
                          {isReturnBill ? `-${fmtRs(b.total_amount)}` : fmtRs(b.total_amount)}
                        </div>
                        {linkedWapsi > 0 && (
                          <div className="tabular-nums" style={{ fontSize: '0.66rem', fontWeight: 800, color: '#e11d48', marginTop: 1 }}>
                            ↩️ −{fmtRs(linkedWapsi)} · Net {fmtRs(netAfterWapsi)}
                          </div>
                        )}
                        <div style={{ fontSize: '0.67rem', color: (b.is_verified || b.verified_by) ? 'var(--green)' : 'var(--text-muted)', fontWeight: 700, marginTop: 2 }}>
                          {(b.is_verified || b.verified_by) ? '✅ Verified' : '⏳ Pending'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', paddingTop: 6, borderTop: `1px solid ${borderCol}` }}>
                      {photos.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onPreviewPhoto(photos[0], `Bill #${b.bill_number} — ${b.party_name || ''}`, photos)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 8,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: 'var(--text-primary)',
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          🖼️ Photo{photos.length > 1 ? ` (${photos.length})` : ''}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => shareBillOnWhatsApp(b, addToast)}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 8,
                          border: '1px solid rgba(34,197,94,0.35)',
                          background: 'rgba(34,197,94,0.12)',
                          color: '#16a34a',
                          fontSize: '0.71rem',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        💚 WA
                      </button>
                      {b.party_id && (
                        <button
                          type="button"
                          onClick={() => setLedgerPartyId(b.party_id)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 8,
                            border: `1px solid ${borderCol}`,
                            background: elevBg,
                            color: 'var(--text-primary)',
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          📒 Ledger
                        </button>
                      )}
                      {isSuperAdmin && (
                        <button
                          type="button"
                          onClick={() => handleToggleBillVerify(b)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 8,
                            border: `1px solid ${b.verified_by ? 'rgba(34,197,94,0.4)' : borderCol}`,
                            background: b.verified_by ? 'rgba(34,197,94,0.14)' : elevBg,
                            color: b.verified_by ? 'var(--green)' : 'var(--text-secondary)',
                            fontSize: '0.71rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          {b.verified_by ? '✅ Unverify' : '☑️ Verify'}
                        </button>
                      )}
                      {isSuperAdmin && !isDayClosed && (
                        <button
                          type="button"
                          onClick={() => handleDeleteBill(b)}
                          style={{
                            marginLeft: 'auto',
                            padding: '6px 8px',
                            borderRadius: 8,
                            border: '1px solid rgba(239,68,68,0.35)',
                            background: 'rgba(239,68,68,0.1)',
                            color: 'var(--red)',
                            fontSize: '0.71rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          🗑️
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
            </div>

            {daybookEntries.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                Is filter mein koi Day Book entry nahi hai.
              </div>
            ) : (
              daybookEntries.map((e, idx) => {
                const isOut = e.direction === 'out'
                return (
                  <div
                    key={e.id}
                    style={{
                      background: cardBg,
                      border: `1px solid ${borderCol}`,
                      borderLeft: `4px solid ${isOut ? '#ef4444' : '#22c55e'}`,
                      borderRadius: 13,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)' }}>#{e.seq_no || idx + 1}</span>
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
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: isOut ? 'var(--red)' : 'var(--green)' }}>
                          {isOut ? '-' : '+'}{fmtRs(e.amount)}
                        </div>
                        <div style={{ fontSize: '0.66rem', fontWeight: 700, color: e.verified_by ? 'var(--green)' : 'var(--text-muted)', marginTop: 2 }}>
                          {e.verified_by ? '✅ Verified' : '⏳ Pending'}
                        </div>
                      </div>
                    </div>

                    {(e.photo_url || e.party_id || isSuperAdmin) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 5, borderTop: `1px solid ${borderCol}` }}>
                        {e.photo_url && (
                          <button
                            type="button"
                            onClick={() => onPreviewPhoto(e.photo_url, `${e.party_name || 'Day Book'} — ${fmtRs(e.amount)}`)}
                            style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: 'var(--text-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                          >
                            🖼️ Slip Photo
                          </button>
                        )}
                        {e.party_id && (
                          <button
                            type="button"
                            onClick={() => setLedgerPartyId(e.party_id)}
                            style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${borderCol}`, background: elevBg, color: 'var(--text-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                          >
                            📄 Ledger
                          </button>
                        )}
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => handleToggleDbVerify(e)}
                            style={{
                              padding: '5px 9px',
                              borderRadius: 8,
                              border: `1px solid ${e.verified_by ? 'rgba(34,197,94,0.4)' : borderCol}`,
                              background: e.verified_by ? 'rgba(34,197,94,0.14)' : elevBg,
                              color: e.verified_by ? 'var(--green)' : 'var(--text-secondary)',
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            {e.verified_by ? '✅ Unverify' : '☑️ Verify'}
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
                    )}
                  </div>
                )
              })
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
              <input
                type="search"
                placeholder="🔍 Search party name, city, phone..."
                value={partySearch}
                onChange={(e) => setPartySearch(e.target.value)}
                className="form-input"
                style={{ flex: 1, height: 38, borderRadius: 10, fontSize: '0.84rem' }}
              />
              <button
                type="button"
                onClick={() => onOpenNewParty('customer')}
                className="btn btn-primary"
                style={{ padding: '0 12px', fontWeight: 800, fontSize: '0.78rem', whiteSpace: 'nowrap' }}
              >
                ➕ Party
              </button>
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
                        <span>{p.name}</span>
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
                        {p.city || 'No City'} · {p.phone || 'No Phone'}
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

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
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
                    <button
                      type="button"
                      onClick={() => setLedgerPartyId(p.id)}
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
              <WholesaleManagerRecoveryTab
                token={token}
                addToast={addToast}
                isSuperAdmin={isSuperAdmin}
                compactMobile
                isDark={isDark}
                isDayClosed={isDayClosed}
                refreshSignal={recoveryRefreshSignal}
                onCollectCash={(p) => setQuickCashSheet({ direction: 'in', partyId: String(p.id), partyName: p.name })}
                onOpenLedgerExternal={(pid) => setLedgerPartyId(pid)}
                onRefreshAll={handleRefreshEverything}
              />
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

            <input
              type="search"
              placeholder="🔍 Search vasooli party..."
              value={vasooliSearch}
              onChange={(e) => setVasooliSearch(e.target.value)}
              className="form-input"
              style={{ width: '100%', height: 38, borderRadius: 10, fontSize: '0.84rem' }}
            />

            {vasooliLoading ? (
              <div style={{ textAlign: 'center', padding: 28, color: 'var(--text-muted)', fontSize: '0.84rem' }}>⏳ Loading Vasooli schedule...</div>
            ) : filteredVasooli.length === 0 ? (
              <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                ✅ Is filter mein koi pending vasooli party nahi hai.
              </div>
            ) : (
              filteredVasooli.map((p) => {
                const callHref = getLocalCallHref(p.phone)
                return (
                  <div
                    key={p.id}
                    style={{
                      background: cardBg,
                      border: `1px solid ${borderCol}`,
                      borderLeft: `4px solid ${(Number(p.days_since_payment) || 0) >= 15 ? '#ef4444' : '#10b981'}`,
                      borderRadius: 13,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 900, fontSize: '0.92rem', color: 'var(--text-primary)' }}>{p.name}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                          {p.city || 'No City'} · {p.days_since_payment != null ? `${p.days_since_payment}d ago` : 'New'}
                          {p.assigned_manager_name ? <span style={{ color: '#a855f7', fontWeight: 700 }}> · 👤 {p.assigned_manager_name}</span> : ''}
                          {p.secondary_manager_name ? <span style={{ color: '#0284c7', fontWeight: 700 }}> · 🤝 {p.secondary_manager_name}</span> : ''}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: 'var(--green)' }}>
                          {fmtRs(p.net_balance)}
                        </div>
                        <select
                          value={p.vasooli_day || ''}
                          onChange={(ev) => handleUpdateVasooliDay(p.id, ev.target.value)}
                          style={{
                            marginTop: 3,
                            fontSize: '0.67rem',
                            fontWeight: 700,
                            padding: '2px 5px',
                            borderRadius: 6,
                            background: elevBg,
                            color: 'var(--text-secondary)',
                            border: `1px solid ${borderCol}`
                          }}
                        >
                          {WEEKDAY_OPTIONS.map((w) => (
                            <option key={w.value} value={w.value}>{w.value || 'Flexible'}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.9fr 1fr', gap: 6 }}>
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

      {/* ─── BOTTOM APP NAVIGATION BAR (Safe-area bottom aware) ─── */}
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
          gap: 6,
          boxShadow: '0 -6px 22px rgba(0,0,0,0.28)'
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
                border: 'none',
                borderRadius: 12,
                padding: '8px 2px',
                background: active ? 'rgba(99,102,241,0.22)' : 'transparent',
                color: active ? '#818cf8' : 'var(--text-secondary)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 3,
                cursor: 'pointer',
                position: 'relative'
              }}
            >
              <span style={{ fontSize: '1.35rem', lineHeight: 1 }}>{item.icon}</span>
              <span style={{ fontSize: '0.74rem', fontWeight: active ? 900 : 700 }}>{item.label}</span>
              {item.badge > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: 3,
                    right: '14%',
                    minWidth: 18,
                    height: 18,
                    padding: '0 5px',
                    borderRadius: 99,
                    background: item.id === 'vasooli' ? '#ef4444' : '#4f46e5',
                    color: '#fff',
                    fontSize: '0.66rem',
                    fontWeight: 900,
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
      {quickCashSheet && (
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
      {quickBillSheet && (
        <MobileQuickBillSheet
          initialMode={quickBillSheet.mode}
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

      {aiBillModalMode && (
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
      )}

      {showDayBookAi && (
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
          photo_url: photoUrl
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

function MobileQuickBillSheet({ initialMode = 'sale', selectedDate, parties, token, addToast, onClose, onSaved }) {
  const [billType, setBillType] = useState(initialMode)
  const isReturnMode = billType === 'sale_return' || billType === 'purchase_return'
  const [paymentTerms, setPaymentTerms] = useState('credit')
  const [billNumber, setBillNumber] = useState('')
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
