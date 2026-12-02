import React, { useState, useEffect, useCallback, useRef, useLayoutEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { copyOrderPhotoCard as copyOrderPhotoCardUtil } from '../utils/orderSummaryCard'

// High-contrast theme-aware palette so Light Mode & Dark Mode both look crisp and executive
function getPalette(isDark) {
  return {
    isDark,
    surface: isDark ? 'var(--bg-surface, #141720)' : '#ffffff',
    elevated: isDark ? 'var(--bg-elevated, #1b1f2c)' : '#ffffff',
    subtle: isDark ? 'rgba(255,255,255,0.035)' : '#f8fafc',
    border: isDark ? 'rgba(255,255,255,0.10)' : '#e2e8f0',
    borderStrong: isDark ? 'rgba(255,255,255,0.18)' : '#cbd5e1',
    text: isDark ? '#f8fafc' : '#0f172a',
    textSec: isDark ? '#cbd5e1' : '#334155',
    textMuted: isDark ? '#94a3b8' : '#64748b',
    brand: isDark ? '#818cf8' : '#4f46e5',
    brandBg: isDark ? 'rgba(99,102,241,0.18)' : '#eef2ff',
    brandBorder: isDark ? 'rgba(129,140,248,0.40)' : '#c7d2fe',
    orange: isDark ? '#fb923c' : '#c2410c',
    orangeBg: isDark ? 'rgba(249,115,22,0.16)' : '#fff7ed',
    orangeBorder: isDark ? 'rgba(249,115,22,0.38)' : '#fed7aa',
    purple: isDark ? '#c084fc' : '#7e22ce',
    purpleBg: isDark ? 'rgba(168,85,247,0.16)' : '#faf5ff',
    purpleBorder: isDark ? 'rgba(168,85,247,0.38)' : '#e9d5ff',
    red: isDark ? '#f87171' : '#b91c1c',
    redBg: isDark ? 'rgba(239,68,68,0.16)' : '#fef2f2',
    redBorder: isDark ? 'rgba(239,68,68,0.38)' : '#fecaca',
    green: isDark ? '#34d399' : '#047857',
    greenBg: isDark ? 'rgba(16,185,129,0.16)' : '#ecfdf5',
    greenBorder: isDark ? 'rgba(16,185,129,0.38)' : '#a7f3d0',
    amber: isDark ? '#fbbf24' : '#a16207',
    amberBg: isDark ? 'rgba(245,158,11,0.16)' : '#fffbeb',
    amberBorder: isDark ? 'rgba(245,158,11,0.38)' : '#fde68a',
    sky: isDark ? '#38bdf8' : '#0369a1',
    skyBg: isDark ? 'rgba(56,189,248,0.15)' : '#f0f9ff',
    skyBorder: isDark ? 'rgba(56,189,248,0.36)' : '#bae6fd',
    wa: isDark ? '#4ade80' : '#15803d',
    waBg: isDark ? 'rgba(34,197,94,0.15)' : '#f0fdf4',
    waBorder: isDark ? 'rgba(34,197,94,0.38)' : '#bbf7d0',
    shadow: isDark ? '0 12px 32px rgba(0,0,0,0.55)' : '0 10px 28px rgba(15,23,42,0.12)',
    cardShadow: isDark ? '0 2px 8px rgba(0,0,0,0.28)' : '0 1px 3px rgba(15,23,42,0.06)',
  }
}

// Helper: Parse note string into logical single-line blocks & filter out generic fulfillment logs
function parseNoteBlocks(notes) {
  if (!notes) return []

  const rawLines = String(notes)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)

  const mergedLines = []
  rawLines.forEach(line => {
    const last = mergedLines[mergedLines.length - 1]
    if (last !== undefined) {
      const openCount = (last.match(/\[/g) || []).length
      const closeCount = (last.match(/\]/g) || []).length
      if (openCount > closeCount) {
        mergedLines[mergedLines.length - 1] = last + ' ' + line
        return
      }
    }
    mergedLines.push(line)
  })

  const lines = mergedLines.flatMap(l =>
    l.split(/\|\s*(?=\[)/).map(s => s.trim()).filter(Boolean)
  )

  const adviceTags = []
  const otherBlocks = []

  lines.forEach(line => {
    const isGenericShippingNote = /(?:confirm\s+)?order\s+has\s+been\s+shipped/i.test(line) ||
      /order\s+fulfilled/i.test(line) ||
      /fulfillment\s+created/i.test(line)
    if (isGenericShippingNote && !line.includes('[')) return

    const joinedLine = line
      .split('|')
      .map(s => s.trim())
      .filter(Boolean)
      .filter(s => !/(?:confirm\s+)?order\s+has\s+been\s+shipped/i.test(s) && !/order\s+fulfilled/i.test(s))
      .join(' • ')

    if (joinedLine) {
      if (joinedLine.includes('[Shipper Advice')) {
        adviceTags.push(joinedLine)
      } else {
        otherBlocks.push(joinedLine)
      }
    }
  })

  const blocks = []
  if (adviceTags.length > 0) {
    const combinedContent = adviceTags
      .map(t => t.replace(/^\[Shipper Advice\s*-\s*/i, '').replace(/^\[Shipper Advice:\s*/i, '').replace(/\]$/, '').trim())
      .filter(Boolean)
      .join(' • ')
    blocks.push(`[Shipper Advice - ${combinedContent}]`)
  }

  if (otherBlocks.length > 0) {
    blocks.push(otherBlocks.join(' • '))
  }

  return blocks
}

// Helper: Format raw date string into clean Pakistani ERP date format (handles DD/MM/YYYY + ISO)
function formatOrderDate(dateStr, includeTime = false) {
  if (!dateStr) return ''
  try {
    const str = String(dateStr).trim()
    let d = null
    const pakMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i)
    if (pakMatch) {
      let [, day, month, year, hh, mm, ss, ampm] = pakMatch
      let hr = hh ? parseInt(hh, 10) : 0
      if (ampm) {
        const isPm = ampm.toUpperCase() === 'PM'
        if (isPm && hr < 12) hr += 12
        if (!isPm && hr === 12) hr = 0
      }
      d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10), hr, mm ? parseInt(mm, 10) : 0, ss ? parseInt(ss, 10) : 0)
    }
    if (!d || isNaN(d.getTime())) {
      d = new Date(str)
    }
    if (isNaN(d.getTime())) {
      const parts = str.split('T')[0].split('-')
      if (parts.length === 3) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        const mIdx = parseInt(parts[1], 10) - 1
        return `${parts[2]} ${months[mIdx] || parts[1]} ${parts[0]}`
      }
      return dateStr
    }
    const day = String(d.getDate()).padStart(2, '0')
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const month = months[d.getMonth()]
    const year = d.getFullYear()
    if (!includeTime) return `${day} ${month} ${year}`
    const hours = d.getHours()
    const minutes = String(d.getMinutes()).padStart(2, '0')
    const ampm = hours >= 12 ? 'PM' : 'AM'
    const formattedHours = hours % 12 || 12
    return `${day} ${month} ${year}, ${String(formattedHours).padStart(2, '0')}:${minutes} ${ampm}`
  } catch (_) {
    return dateStr
  }
}

function formatWaPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length === 11 && digits.startsWith('0')) return `92${digits.slice(1)}`
  if (digits.length === 10 && digits.startsWith('3')) return `92${digits}`
  return digits
}

function isPostExCourier(order) {
  const c = String(order?.courier || '').toLowerCase()
  const tn = String(order?.tracking_number || '').trim()
  if (c.includes('insta') || c.includes('leopard') || c.includes('tcs') || c.includes('trax') || c.includes('lcs') || c.includes('callcourier') || c.includes('m&p')) {
    return false
  }
  return c.includes('postex') || c === 'post ex' || tn.startsWith('27') || tn.startsWith('20') || (!c && tn.length >= 12)
}

// Customer Address Portal Popover Component (renders in document.body to prevent table overflow clipping)
function AddressPortalPopover({ order, triggerEl, isPinned, onClose, onMouseEnter, onMouseLeave, addToast, P }) {
  const popoverRef = useRef(null)
  const [coords, setCoords] = useState({ top: 0, left: 0, visible: false })

  const updatePosition = useCallback(() => {
    if (!triggerEl || !popoverRef.current) return
    const rect = triggerEl.getBoundingClientRect()
    const popoverHeight = popoverRef.current.offsetHeight || 150
    const popoverWidth = 320
    const viewportHeight = window.innerHeight
    const viewportWidth = window.innerWidth

    let top = rect.bottom + 6
    if (top + popoverHeight > viewportHeight - 12) {
      if (rect.top - popoverHeight - 6 >= 10) {
        top = rect.top - popoverHeight - 6
      } else {
        top = Math.max(10, viewportHeight - popoverHeight - 10)
      }
    }

    let left = rect.left
    if (left + popoverWidth > viewportWidth - 12) {
      left = Math.max(10, viewportWidth - popoverWidth - 12)
    }

    setCoords({ top, left, visible: true })
  }, [triggerEl])

  useLayoutEffect(() => {
    updatePosition()
    window.addEventListener('resize', updatePosition, { passive: true })
    window.addEventListener('scroll', updatePosition, { capture: true, passive: true })
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, { capture: true })
    }
  }, [updatePosition])

  return createPortal(
    <div
      ref={popoverRef}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        zIndex: 999999,
        width: 320,
        maxWidth: 'calc(100vw - 24px)',
        background: P.elevated,
        border: `1px solid ${P.purpleBorder}`,
        borderRadius: 12,
        padding: '12px 14px',
        boxShadow: P.shadow,
        textAlign: 'left',
        opacity: coords.visible ? 1 : 0,
        transition: 'opacity 0.12s ease',
        pointerEvents: coords.visible ? 'auto' : 'none'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, borderBottom: `1px solid ${P.border}`, paddingBottom: 6 }}>
        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: P.brand, textTransform: 'uppercase', letterSpacing: '0.5px', display: 'flex', alignItems: 'center', gap: 4 }}>
          📍 Full Delivery Address
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {order.address && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                navigator.clipboard.writeText(order.address)
                addToast('📋 Address copied!', 'success')
              }}
              className="btn btn-xs btn-secondary"
              style={{ fontSize: '0.68rem', padding: '2px 8px', borderRadius: 6, color: P.brand, fontWeight: 700 }}
            >
              📋 Copy
            </button>
          )}
          {isPinned && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
              }}
              style={{ background: 'none', border: 'none', color: P.textMuted, cursor: 'pointer', fontSize: '0.9rem', padding: '0 2px', lineHeight: 1 }}
            >
              ✖
            </button>
          )}
        </div>
      </div>
      <div style={{ fontSize: '0.84rem', color: P.text, lineHeight: 1.55, wordBreak: 'break-word' }}>
        {order.address ? order.address : <span style={{ color: P.textMuted, fontStyle: 'italic' }}>No detailed street address saved</span>}
      </div>
      {order.city && (
        <div style={{ fontSize: '0.74rem', color: P.textMuted, marginTop: 8, paddingTop: 6, borderTop: `1px dashed ${P.border}` }}>
          City: <b style={{ color: P.text }}>{order.city}</b>
        </div>
      )}
    </div>,
    document.body
  )
}

// Portal "More Actions" Dropdown Menu (renders in document.body so table overflow NEVER clips menu items)
function ActionMenuPortal({ order, triggerEl, onClose, P, actions }) {
  const menuRef = useRef(null)
  const [coords, setCoords] = useState({ top: 0, left: 0, visible: false })

  const updatePos = useCallback(() => {
    if (!triggerEl || !menuRef.current) return
    const rect = triggerEl.getBoundingClientRect()
    const menuH = menuRef.current.offsetHeight || 280
    const menuW = 240
    const vh = window.innerHeight
    const vw = window.innerWidth

    let top = rect.bottom + 6
    if (top + menuH > vh - 12) {
      top = Math.max(12, rect.top - menuH - 6)
    }
    let left = rect.right - menuW
    if (left < 12) left = 12
    if (left + menuW > vw - 12) left = vw - menuW - 12
    setCoords({ top, left, visible: true })
  }, [triggerEl])

  useLayoutEffect(() => {
    updatePos()
    window.addEventListener('resize', updatePos, { passive: true })
    window.addEventListener('scroll', updatePos, { capture: true, passive: true })
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, { capture: true })
    }
  }, [updatePos])

  const itemStyle = (color = P.text, danger = false) => ({
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 12px',
    border: 'none',
    background: 'transparent',
    color: danger ? P.red : color,
    fontSize: '0.8rem',
    fontWeight: 600,
    textAlign: 'left',
    borderRadius: 8,
    cursor: 'pointer',
    textDecoration: 'none',
    boxSizing: 'border-box',
  })

  return createPortal(
    <div
      ref={menuRef}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        zIndex: 999999,
        width: 240,
        background: P.elevated,
        border: `1px solid ${P.borderStrong}`,
        borderRadius: 12,
        padding: 6,
        boxShadow: P.shadow,
        opacity: coords.visible ? 1 : 0,
        transition: 'opacity 0.1s ease',
      }}
    >
      <div style={{ padding: '4px 10px 6px', fontSize: '0.68rem', fontWeight: 800, color: P.textMuted, textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: `1px solid ${P.border}`, marginBottom: 4 }}>
        #{order.ref_number || order.id} · Quick Actions
      </div>
      <button type="button" onClick={() => { onClose(); actions.onViewChat(order) }} style={itemStyle(P.wa)}>
        💬 View WhatsApp Chat
      </button>
      <button type="button" onClick={() => { onClose(); actions.onWaAlert(order) }} style={itemStyle(P.green)}>
        📨 Send Customer WA Alert
      </button>
      <button type="button" onClick={() => { onClose(); actions.onGroupShare(order) }} style={itemStyle(P.sky)}>
        👥 CS Support Group Escalation
      </button>
      <button type="button" onClick={() => { onClose(); actions.onStuckShare(order) }} style={itemStyle(P.amber)}>
        📦 Stuck Parcel WA Report
      </button>
      <button type="button" onClick={() => { onClose(); actions.onEscalate(order) }} style={itemStyle(P.orange)}>
        🔥 Area Manager Escalation
      </button>
      <button type="button" onClick={() => { onClose(); actions.onCopyPhoto(order) }} style={itemStyle(P.purple)}>
        📸 Copy Product Photo Card
      </button>

      <div style={{ height: 1, background: P.border, margin: '4px 6px' }} />

      <button type="button" onClick={() => { onClose(); actions.onRiderEdit(order) }} style={itemStyle(P.amber)}>
        👤 {order.rider_contact ? 'Edit Rider Contact' : 'Add Rider Contact'}
      </button>
      {order.rider_contact && (
        <>
          <a href={`tel:${order.rider_contact.replace(/\D/g, '')}`} onClick={onClose} style={itemStyle(P.amber)}>
            📞 Call Rider
          </a>
          <button type="button" onClick={() => { onClose(); actions.onWaRider(order) }} style={itemStyle(P.wa)}>
            💬 WhatsApp Rider
          </button>
          <button type="button" onClick={() => { onClose(); actions.onConnectRider(order) }} style={itemStyle(P.sky)}>
            📲 Connect Customer & Rider
          </button>
        </>
      )}

      <div style={{ height: 1, background: P.border, margin: '4px 6px' }} />

      <button type="button" onClick={() => { onClose(); actions.onRequestReturn(order) }} style={itemStyle(P.red, true)}>
        ↩️ Request Return (PostEx)
      </button>
      <button type="button" onClick={() => { onClose(); actions.onIgnore(order) }} style={itemStyle(P.textMuted)}>
        🙈 Ignore / Hide from Feed
      </button>
    </div>,
    document.body
  )
}

const REATTEMPT_PRESETS = [
  'Call customer 15 min before delivery',
  'Customer verified & ready to receive parcel today',
  'Allow open parcel verification before COD payment',
  'Deliver tomorrow after 2:00 PM',
  'Fake attempt reported by customer — escalate to hub & reattempt',
]

const RETURN_PRESETS = [
  'Customer refused delivery after confirmation call',
  'Customer unreachable after multiple attempts',
  'Incomplete / wrong delivery address',
  'Customer requested order cancellation',
]

const NDR_REASON_FILTERS = [
  { code: 'all', label: 'All Reasons' },
  { code: 'watchdog_fake', label: '🚨 Watchdog FAKE' },
  { code: 'unreachable', label: '📵 Unreachable / CNA' },
  { code: 'refused', label: '🛑 Refused' },
  { code: 'address', label: '🏠 Address' },
  { code: 'door_closed', label: '🚪 Door Closed' },
  { code: 'cash_issue', label: '💰 Cash / Open' },
  { code: 'hub_stuck', label: '⏳ Hub Stuck' },
]

export default function ShipperAdvice() {
  const { activeStoreId, activeStore, addToast, theme } = useApp()
  const isDark = theme === 'dark'
  const P = useMemo(() => getPalette(isDark), [isDark])
  const location = useLocation()

  const [loading, setLoading] = useState(true)
  const [syncingLive, setSyncingLive] = useState(false)
  const [activeTab, setActiveTab] = useState(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    return ['advice_required', 'awaiting_customer', 'stuck_parcels', 'refused_verification', 'reattempts', 'returns', 'priority_parcels', 'history'].includes(t) ? t : 'advice_required'
  })

  useEffect(() => {
    const t = new URLSearchParams(location.search).get('tab')
    if (t && ['advice_required', 'awaiting_customer', 'stuck_parcels', 'refused_verification', 'reattempts', 'returns', 'priority_parcels', 'history'].includes(t)) {
      setActiveTab(t)
    }
  }, [location.search])

  // Filters, Sorting & Multi-select
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCourier, setSelectedCourier] = useState('all')
  const [selectedMonth, setSelectedMonth] = useState('all')
  const [selectedReason, setSelectedReason] = useState('all')
  const [sortBy, setSortBy] = useState('default') // 'default' | 'stuck_desc' | 'cod_desc' | 'attempts_desc'
  const [availableMonths, setAvailableMonths] = useState([{ value: 'all', label: '📅 All Active (Last 45 Days)' }])
  const [availableCouriers, setAvailableCouriers] = useState([])
  const [financialImpact, setFinancialImpact] = useState({
    total_problem_parcels: 0,
    total_cod_at_risk: 0,
    total_ignored_parcels: 0,
    recovered_cod: 0,
    recovery_rate: 0,
  })
  const [selectedIds, setSelectedIds] = useState(() => new Set())

  // Feed lists
  const [adviceRequired, setAdviceRequired] = useState([])
  const [awaitingCustomer, setAwaitingCustomer] = useState([])
  const [stuckParcels, setStuckParcels] = useState([])
  const [stuckSubTab, setStuckSubTab] = useState('all') // 'all' | 'transit' | 'unpicked'
  const [refusedVerification, setRefusedVerification] = useState([])
  const [reattemptsSent, setReattemptsSent] = useState([])
  const [returnsRequested, setReturnsRequested] = useState([])
  const [priorityParcels, setPriorityParcels] = useState([])
  const [historyList, setHistoryList] = useState([])
  const [historySubTab, setHistorySubTab] = useState('all')
  const [counts, setCounts] = useState({
    advice_required: 0,
    awaiting_customer: 0,
    stuck_parcels: 0,
    stuck_unpicked: 0,
    stuck_transit: 0,
    refused_verification: 0,
    reattempts_sent: 0,
    returns_requested: 0,
    priority_parcels: 0,
    ignored_blacklisted: 0,
    history: 0,
    history_resolved: 0,
    history_returned: 0,
    history_ignored: 0,
    history_pending: 0,
    total: 0,
  })

  // Modal States
  const [reattemptModalOrder, setReattemptModalOrder] = useState(null)
  const [bulkReattemptMode, setBulkReattemptMode] = useState(false)
  const [reattemptRemark, setReattemptRemark] = useState('')
  const [allowOpenParcel, setAllowOpenParcel] = useState(false)
  const [showContactEdit, setShowContactEdit] = useState(false)
  const [editPhone, setEditPhone] = useState('')
  const [editAddress, setEditAddress] = useState('')
  const [editCity, setEditCity] = useState('')
  const [modalLoading, setModalLoading] = useState(false)

  const [returnModalOrder, setReturnModalOrder] = useState(null)
  const [returnReason, setReturnReason] = useState('')

  const [imageModalOrder, setImageModalOrder] = useState(null)
  const [historyModalOrder, setHistoryModalOrder] = useState(null)
  const [liveHistory, setLiveHistory] = useState([])
  const [postexAdviceHistory, setPostexAdviceHistory] = useState([])
  const [liveHistoryLoading, setLiveHistoryLoading] = useState(false)

  const [riderModalOrder, setRiderModalOrder] = useState(null)
  const [riderInputContact, setRiderInputContact] = useState('')

  const [ignoredModalOpen, setIgnoredModalOpen] = useState(false)
  const [ignoredItems, setIgnoredItems] = useState([])
  const [ignoredLoading, setIgnoredLoading] = useState(false)

  const [addressPortal, setAddressPortal] = useState(null)
  const [actionMenu, setActionMenu] = useState(null)
  const hoverTimeoutRef = useRef(null)
  const [lastActionedOrderId, setLastActionedOrderId] = useState(null)

  // Clear selection when store or tab changes
  useEffect(() => {
    setSelectedIds(new Set())
    setSelectedReason('all')
  }, [activeTab, activeStoreId])

  // Global click & Escape listener for closing popovers/menus/modals
  useEffect(() => {
    const handleDocClick = () => {
      setAddressPortal(null)
      setActionMenu(null)
    }
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setAddressPortal(null)
        setActionMenu(null)
        setReattemptModalOrder(null)
        setBulkReattemptMode(false)
        setReturnModalOrder(null)
        setHistoryModalOrder(null)
        setImageModalOrder(null)
        setRiderModalOrder(null)
        setIgnoredModalOpen(false)
        setTemplateEditModalOpen(false)
      }
    }
    document.addEventListener('click', handleDocClick)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('click', handleDocClick)
      document.removeEventListener('keydown', handleEsc)
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current)
    }
  }, [])

  // Fetch Shipper Advice Feed
  const fetchAdviceFeed = useCallback(async (isSilent = false) => {
    if (!activeStoreId) return
    if (!isSilent) setLoading(true)
    try {
      const res = await fetch(`/api/shipper-advice?store_id=${activeStoreId}&month=${selectedMonth}`)
      if (!res.ok) throw new Error('Failed to load Shipper Advice data')
      const data = await res.json()

      setAdviceRequired(data.advice_required || [])
      setAwaitingCustomer(data.awaiting_customer || [])
      setStuckParcels(data.stuck_parcels || [])
      setRefusedVerification(data.refused_verification || [])
      setReattemptsSent(data.reattempts_sent || [])
      setReturnsRequested(data.returns_requested || [])
      setPriorityParcels(data.priority_parcels || [])
      setHistoryList(data.history || [])
      if (Array.isArray(data.available_months) && data.available_months.length > 0) {
        setAvailableMonths(data.available_months)
      }
      if (Array.isArray(data.available_couriers)) {
        setAvailableCouriers(data.available_couriers)
      }
      if (data.financial_impact) {
        setFinancialImpact(data.financial_impact)
      }
      setCounts(data.counts || {
        advice_required: 0, awaiting_customer: 0, stuck_parcels: 0, stuck_unpicked: 0, stuck_transit: 0,
        refused_verification: 0, reattempts_sent: 0, returns_requested: 0, priority_parcels: 0, ignored_blacklisted: 0,
        history: 0, history_resolved: 0, history_returned: 0, history_ignored: 0, history_pending: 0, total: 0
      })
    } catch (err) {
      if (!isSilent) addToast(`❌ ${err.message}`, 'error')
    } finally {
      if (!isSilent) setLoading(false)
    }
  }, [activeStoreId, selectedMonth, addToast])

  useEffect(() => {
    fetchAdviceFeed()
  }, [fetchAdviceFeed])

  // ⚡ Sync Live Tracking for Stuck / Advice / Selected parcels (auto-clears moved/delivered parcels!)
  const handleSyncLiveTracking = async (onlySelectedIds = null) => {
    if (!activeStoreId || syncingLive) return
    setSyncingLive(true)
    try {
      const payload = { store_id: activeStoreId }
      if (Array.isArray(onlySelectedIds) && onlySelectedIds.length > 0) {
        payload.ids = onlySelectedIds
      }
      const res = await fetch('/api/shipper-advice/sync-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        addToast(`⚡ ${data.message || `Synced ${data.synced} parcels!`}`, 'success')
        setSelectedIds(new Set())
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Live sync failed'}`, 'error')
      }
    } catch {
      addToast('❌ Network error during live courier sync', 'error')
    } finally {
      setSyncingLive(false)
    }
  }

  // Open Order Journey & PostEx Portal History Modal
  const openHistoryModal = async (order) => {
    setHistoryModalOrder(order)
    setLiveHistory([])
    setPostexAdviceHistory([])
    setLiveHistoryLoading(true)
    try {
      const res = await fetch(`/api/shipper-advice/live-tracking-history?tracking_number=${encodeURIComponent(order.tracking_number)}&store_id=${activeStoreId}`)
      if (res.ok) {
        const data = await res.json()
        setLiveHistory(Array.isArray(data.tracking_history) ? data.tracking_history : [])
        setPostexAdviceHistory(Array.isArray(data.postex_advice_history) ? data.postex_advice_history : [])
        setHistoryModalOrder(prev => prev ? ({
          ...prev,
          courier_status: data.courier_status || prev.courier_status,
          delivery_status: data.delivery_status || prev.delivery_status,
          status_date: data.status_date || prev.status_date,
        }) : prev)
        // Silently refresh feed so any parcel whose live status just updated/delivered auto-clears from Stuck!
        fetchAdviceFeed(true)
      }
    } catch (err) {
      console.error('Failed to fetch live tracking history:', err)
    } finally {
      setLiveHistoryLoading(false)
    }
  }

  // Open Ignored / Blacklisted Drawer Modal
  const openIgnoredModal = async () => {
    setIgnoredModalOpen(true)
    setIgnoredLoading(true)
    try {
      const res = await fetch(`/api/shipper-advice/ignored?store_id=${activeStoreId}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setIgnoredItems(data.items || [])
      }
    } catch {
      addToast('❌ Failed to load ignored parcels', 'error')
    } finally {
      setIgnoredLoading(false)
    }
  }

  const handleRestoreIgnored = async (item) => {
    try {
      const res = await fetch('/api/shipper-advice/unignore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_id: activeStoreId,
          tracking_number: item.tracking_number,
          ref_number: item.ref_number,
          order_id: item.order_id,
          key_val: item.key_val,
        }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        addToast(`↩️ Parcel #${item.ref_number || item.tracking_number || item.key_val} restored to live feed!`, 'success')
        setIgnoredItems(prev => prev.filter(x => x.key_val !== item.key_val && (!item.order_id || x.order_id !== item.order_id)))
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Failed to restore parcel'}`, 'error')
      }
    } catch {
      addToast('❌ Network error restoring parcel', 'error')
    }
  }

  // Open Smart Reattempt Modal (Single Order)
  const openReattemptModal = (order, presetRemark = 'Customer verified & ready to receive parcel today') => {
    setBulkReattemptMode(false)
    setReattemptModalOrder(order)
    setReattemptRemark(presetRemark)
    setAllowOpenParcel(false)
    setShowContactEdit(false)
    setEditPhone(order.phone || '')
    setEditAddress(order.address || '')
    setEditCity(order.city || '')
  }

  // Open Bulk Reattempt Modal
  const openBulkReattemptModal = () => {
    if (selectedIds.size === 0) return
    setReattemptModalOrder(null)
    setBulkReattemptMode(true)
    setReattemptRemark('Customer verified & ready to receive parcel today')
    setAllowOpenParcel(false)
    setShowContactEdit(false)
  }

  // Handle Toggle Priority
  const handleTogglePriority = async (order) => {
    try {
      const res = await fetch('/api/shipper-advice/toggle-priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id })
      })
      const data = await res.json()
      if (res.ok && data.success) {
        addToast(data.message || (data.is_priority ? '⭐ Marked as Priority' : 'Unmarked Priority'), 'success')
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Failed to toggle priority'}`, 'error')
      }
    } catch {
      addToast('Failed to toggle priority', 'error')
    }
  }

  // Handle Save Rider Contact
  const handleSaveRiderContact = async (orderId, riderContact) => {
    try {
      const res = await fetch('/api/shipper-advice/update-rider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: orderId, rider_contact: riderContact })
      })
      const data = await res.json()
      if (res.ok && data.success) {
        addToast(data.message || '✅ Rider contact saved!', 'success')
        setRiderModalOrder(null)
        setRiderInputContact('')
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Failed to save rider contact'}`, 'error')
      }
    } catch {
      addToast('Failed to save rider contact', 'error')
    }
  }

  // Handle Single OR Bulk Reattempt Submit
  const handleReattemptSubmit = async () => {
    if (bulkReattemptMode) {
      const ids = Array.from(selectedIds)
      if (ids.length === 0) return
      setModalLoading(true)
      try {
        const res = await fetch('/api/shipper-advice/bulk-reattempt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ids,
            remarks: reattemptRemark,
            allow_open: allowOpenParcel,
          }),
        })
        const data = await res.json()
        if (res.ok && data.success) {
          addToast(`⚡ ${data.message}`, data.postex_failed > 0 && data.postex_synced === 0 ? 'warning' : 'success')
          setBulkReattemptMode(false)
          setReattemptRemark('')
          setSelectedIds(new Set())
          fetchAdviceFeed(true)
        } else {
          addToast(`❌ ${data.error || 'Bulk reattempt failed'}`, 'error')
        }
      } catch {
        addToast('❌ Network error during bulk reattempt', 'error')
      } finally {
        setModalLoading(false)
      }
      return
    }

    if (!reattemptModalOrder) return
    const targetId = reattemptModalOrder.id
    setLastActionedOrderId(targetId)
    setModalLoading(true)
    try {
      const payload = {
        id: targetId,
        remarks: reattemptRemark,
        allow_open: allowOpenParcel,
      }
      if (showContactEdit) {
        if (editPhone.trim() && editPhone.trim() !== (reattemptModalOrder.phone || '').trim()) {
          payload.updated_phone = editPhone.trim()
        }
        if (editAddress.trim() && editAddress.trim() !== (reattemptModalOrder.address || '').trim()) {
          payload.updated_address = editAddress.trim()
        }
        if (editCity.trim() && editCity.trim() !== (reattemptModalOrder.city || '').trim()) {
          payload.updated_city = editCity.trim()
        }
      }

      const res = await fetch('/api/shipper-advice/reattempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        const toastType = data.postex_synced ? 'success' : (isPostExCourier(reattemptModalOrder) ? 'warning' : 'success')
        addToast(`⚡ #${reattemptModalOrder.ref_number || reattemptModalOrder.tracking_number}: ${data.message || 'Reattempt logged!'}`, toastType)
        setReattemptModalOrder(null)
        setReattemptRemark('')
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Failed to submit reattempt'}`, 'error')
      }
    } catch {
      addToast('Network error while logging reattempt', 'error')
    } finally {
      setModalLoading(false)
    }
  }

  // Handle Dedicated Return Modal Submit
  const handleReturnConfirm = async () => {
    if (!returnModalOrder) return
    setLastActionedOrderId(returnModalOrder.id)
    setModalLoading(true)
    try {
      const res = await fetch('/api/shipper-advice/return', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: returnModalOrder.id,
          reason: returnReason.trim() || 'Return Requested by Merchant',
        }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        addToast(`↩️ #${returnModalOrder.ref_number || returnModalOrder.tracking_number}: ${data.message || 'Return requested!'}`, data.postex_synced ? 'success' : 'info')
        setReturnModalOrder(null)
        setReturnReason('')
        fetchAdviceFeed(true)
      } else {
        addToast(`❌ ${data.error || 'Failed to request return'}`, 'error')
      }
    } catch {
      addToast('Failed to log return request', 'error')
    } finally {
      setModalLoading(false)
    }
  }

  // Handle Ignore/Blacklist
  const handleIgnore = async (order) => {
    const identifier = order.ref_number || order.tracking_number || order.id
    if (!window.confirm(`Hide order #${identifier} from Shipper Advice feed? (You can restore it anytime from the Ignored drawer)`)) return
    try {
      const res = await fetch('/api/shipper-advice/ignore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracking_number: order.tracking_number || null,
          ref_number: order.ref_number || null,
          order_id: order.id,
          store_id: activeStoreId
        })
      })
      if (res.ok) {
        addToast(`🙈 Order #${identifier} moved to Ignored list`, 'info')
        fetchAdviceFeed(true)
      } else {
        const data = await res.json()
        addToast(`❌ ${data.error || 'Failed to ignore order'}`, 'error')
      }
    } catch {
      addToast('Failed to ignore order', 'error')
    }
  }

  // 7 Editable Message Templates
  const DEFAULT_CUSTOMER_TEMPLATE = `📢 *SHIPPER ADVICE ALERT ~ TRACE ERP*\n📦 *Order:* {order_ref}\n🚚 *Tracking:* {tracking}\n🛍️ *Customer:* {customer_name} ({phone})\n📍 *City:* {city}\n⚠️ *Courier Status:* {courier_status}\n💰 *Amount:* {price}`
  const DEFAULT_REFUSAL_TEMPLATE = `🛑 *CUSTOMER REFUSAL VERIFICATION ~ TRACE ERP*\n📦 *Order #:* {order_ref}\n🚚 *Courier:* {courier}\n🔢 *Tracking #:* {tracking}\n👤 *Customer:* {customer_name}\n💰 *Amount:* {price}\n⚠️ *Courier Status:* {courier_status}\n\nAssalamu Alaikum {customer_name}! Courier rider ne aapka order 'Refused to Receive' mark kiya hai. Kya aapne delivery lene se inkaar kiya tha ya rider ne attempt kiye bagair status mark kiya? Kindly confirm karein taake hum re-attempt dispatch karwayein!`
  const DEFAULT_GROUP_TEMPLATE = `📦 *SHIPPER ADVICE / COURIER CS ESCALATION*\n🔖 *Order #:* {order_ref}\n🚚 *Courier:* {courier}\n🔢 *Tracking #:* {tracking}\n👤 *Customer:* {customer_name}\n📞 *Phone:* {phone}\n📍 *Address/City:* {address}\n💰 *COD Price:* {price}\n⚠️ *Courier Status:* {courier_status}\n📝 *Notes:* {notes}\n🛍️ *Items:* {items}\n\n🙏 Please assist in reattempting delivery at earliest. Thank you!`
  const DEFAULT_STUCK_TEMPLATE = `🚨 *STUCK PARCEL ESCALATION REPORT*\n🔖 *Order #:* {order_ref}\n🚚 *Courier:* {courier}\n🔢 *Tracking #:* {tracking}\n⏳ *Days Stuck:* {days_stuck} Days\n👤 *Customer:* {customer_name} ({phone})\n📍 *City/Address:* {address}\n💰 *COD Value:* {price}\n⚠️ *Last Courier Status:* {courier_status}\n📝 *Remarks:* {notes}\n🛍️ *Items:* {items}\n\n⚠️ *Urgent Action Requested:* This parcel has been stuck at hub for {days_stuck} days without movement. Please dispatch rider immediately or provide status update!`
  const DEFAULT_ESCALATE_TEMPLATE = `🔥 *URGENT COURIER ESCALATION ~ AREA MANAGER ALERT*\n🔖 *Order #:* {order_ref}\n🚚 *Courier:* {courier}\n🔢 *Tracking #:* {tracking}\n⏳ *Ignored Duration:* {days_since_action} Days ({hours_since_action} Hours)\n👤 *Customer:* {customer_name} ({phone})\n📍 *City:* {city}\n💰 *COD Price:* {price}\n⚠️ *Current Status:* {courier_status}\n📝 *Previous Merchant Action:* {notes}\n\n🚨 *ATTENTION AREA MANAGER:* Merchant submitted action {days_since_action} days ago, but courier has NOT processed delivery or status movement. Please investigate and clear immediately!`
  const DEFAULT_RIDER_TEMPLATE = `🚚 *PRIORITY PARCEL DELIVERY FOLLOW-UP ~ TRACE ERP*\n📦 *Order #:* {order_ref}\n👤 *Customer:* {customer_name}\n📞 *Customer Phone:* {phone}\n📍 *Address:* {address}\n💰 *COD Amount:* {price}\n\nAssalamu Alaikum! Yeh parcel priority delivery ke liye mark hai. Kindly is order ki delivery aaj confirm karein. Thank you!`
  const DEFAULT_CONNECT_TEMPLATE = `🚨 *DELIVERY UPDATE ~ TRACE ERP*\n📦 *Order #:* {order_ref}\n\nAssalamu Alaikum {customer_name}! Aapka order dispatch ho chuka hai aur courier rider delivery ke liye out hai.\n\n👤 *Rider Info:* {rider_contact}\n💰 *COD Amount:* {price}\n\nKindly phone reachable rakhein taake rider aasaani se contact kar sake!`

  const [customerTemplate, setCustomerTemplate] = useState(() => localStorage.getItem('shipper_template_customer') || DEFAULT_CUSTOMER_TEMPLATE)
  const [refusalTemplate, setRefusalTemplate] = useState(() => localStorage.getItem('shipper_template_refusal') || DEFAULT_REFUSAL_TEMPLATE)
  const [groupTemplate, setGroupTemplate] = useState(() => localStorage.getItem('shipper_template_group') || DEFAULT_GROUP_TEMPLATE)
  const [stuckTemplate, setStuckTemplate] = useState(() => localStorage.getItem('shipper_template_stuck') || DEFAULT_STUCK_TEMPLATE)
  const [escalateTemplate, setEscalateTemplate] = useState(() => localStorage.getItem('shipper_template_escalate') || DEFAULT_ESCALATE_TEMPLATE)
  const [riderTemplate, setRiderTemplate] = useState(() => localStorage.getItem('shipper_template_rider') || DEFAULT_RIDER_TEMPLATE)
  const [connectTemplate, setConnectTemplate] = useState(() => localStorage.getItem('shipper_template_connect') || DEFAULT_CONNECT_TEMPLATE)

  const [templateEditModalOpen, setTemplateEditModalOpen] = useState(false)
  const [activeTemplateTab, setActiveTemplateTab] = useState('customer')

  // True newest courier status (uses backend's newest-date parsed field first!)
  const getLatestCourierStatus = (order) => {
    if (order?.latest_scan_status) return order.latest_scan_status
    return order?.courier_status || order?.delivery_status || 'Delivery Under Review'
  }

  const applyTemplate = (templateStr, order) => {
    if (!templateStr || !order) return ''
    const rawStatus = getLatestCourierStatus(order)
    const fullAddr = order.address ? `${order.address}, ${order.city || ''}` : (order.city || 'N/A')
    return templateStr
      .replace(/{order_ref}/g, order.ref_number || order.id || '')
      .replace(/{tracking}/g, order.tracking_number || '')
      .replace(/{courier}/g, order.courier || 'PostEx')
      .replace(/{customer_name}/g, order.customer_name || 'N/A')
      .replace(/{phone}/g, order.phone || 'N/A')
      .replace(/{city}/g, order.city || 'N/A')
      .replace(/{address}/g, fullAddr)
      .replace(/{price}/g, `Rs ${parseInt(order.price || 0).toLocaleString()}`)
      .replace(/{courier_status}/g, rawStatus)
      .replace(/{days_stuck}/g, order.days_stuck || 0)
      .replace(/{days_since_action}/g, order.days_since_action || order.days_stuck || 0)
      .replace(/{hours_since_action}/g, order.hours_since_action || 0)
      .replace(/{notes}/g, order.notes || 'None')
      .replace(/{items}/g, order.product_titles || 'N/A')
      .replace(/{rider_contact}/g, order.rider_contact || 'Courier Rider')
  }

  const handleSaveTemplates = () => {
    localStorage.setItem('shipper_template_customer', customerTemplate)
    localStorage.setItem('shipper_template_refusal', refusalTemplate)
    localStorage.setItem('shipper_template_group', groupTemplate)
    localStorage.setItem('shipper_template_stuck', stuckTemplate)
    localStorage.setItem('shipper_template_escalate', escalateTemplate)
    localStorage.setItem('shipper_template_rider', riderTemplate)
    localStorage.setItem('shipper_template_connect', connectTemplate)
    addToast('✅ All 7 Shipper Message Templates saved!', 'success')
    setTemplateEditModalOpen(false)
  }

  const handleResetTemplates = () => {
    setCustomerTemplate(DEFAULT_CUSTOMER_TEMPLATE)
    setRefusalTemplate(DEFAULT_REFUSAL_TEMPLATE)
    setGroupTemplate(DEFAULT_GROUP_TEMPLATE)
    setStuckTemplate(DEFAULT_STUCK_TEMPLATE)
    setEscalateTemplate(DEFAULT_ESCALATE_TEMPLATE)
    setRiderTemplate(DEFAULT_RIDER_TEMPLATE)
    setConnectTemplate(DEFAULT_CONNECT_TEMPLATE)
    ;['customer', 'refusal', 'group', 'stuck', 'escalate', 'rider', 'connect'].forEach(k => localStorage.removeItem(`shipper_template_${k}`))
    addToast('🔄 All 7 message templates reset to defaults!', 'info')
  }

  // 📸 Multi-store aware Product Photo Card Copy (dynamic activeStore name!)
  const copyOrderPhotoCard = (order, showToast = true) => {
    const storeLabel = activeStore?.store_name || activeStore?.name || 'TRACE ERP'
    return copyOrderPhotoCardUtil(order, { showToast, addToast, storeName: storeLabel })
  }

  const triggerRiderWhatsApp = (order) => {
    if (!order.rider_contact) return addToast('No Rider Contact saved', 'warning')
    const cleanPhone = formatWaPhone(order.rider_contact)
    if (!cleanPhone) return addToast('Invalid Rider Phone Number', 'error')
    const msg = applyTemplate(riderTemplate, order)
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank')
  }

  const triggerConnectCustomerRider = (order) => {
    const cleanPhone = formatWaPhone(order.phone)
    if (!cleanPhone) return addToast('No Customer Phone number available', 'warning')
    const msg = applyTemplate(connectTemplate, order)
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank')
  }

  const triggerRefusalWhatsAppAlert = async (order) => {
    setLastActionedOrderId(order.id)
    try { await copyOrderPhotoCard(order, false) } catch (_) {}
    const msg = applyTemplate(refusalTemplate, order)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?phone=${formatWaPhone(order.phone)}&text=${encodeURIComponent(msg)}`, '_blank')
    addToast('💬 WA Refusal Alert opened! Press Ctrl+V to paste product card 📸', 'success')
    try {
      const res = await fetch('/api/shipper-advice/wa-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, type: 'refusal_verify' })
      })
      if (res.ok) fetchAdviceFeed(true)
    } catch (_) {}
  }

  const triggerWhatsAppAlert = async (order) => {
    setLastActionedOrderId(order.id)
    try { await copyOrderPhotoCard(order, false) } catch (_) {}
    const msg = applyTemplate(customerTemplate, order)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?phone=${formatWaPhone(order.phone)}&text=${encodeURIComponent(msg)}`, '_blank')
    addToast('💬 WA Alert opened! Press Ctrl+V in WhatsApp to paste product card 📸', 'success')
    try {
      const res = await fetch('/api/shipper-advice/wa-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id })
      })
      if (res.ok) fetchAdviceFeed(true)
    } catch (_) {}
  }

  const triggerViewChat = (order) => {
    setLastActionedOrderId(order.id)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?phone=${formatWaPhone(order.phone)}`, '_blank')
  }

  const triggerGroupShare = async (order) => {
    setLastActionedOrderId(order.id)
    const msg = applyTemplate(groupTemplate, order)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://api.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?text=${encodeURIComponent(msg)}`, '_blank')
    try {
      const res = await fetch('/api/shipper-advice/group-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, remarks: 'CS Support Group Alerted' })
      })
      if (res.ok) {
        addToast(`👥 Group escalation logged for #${order.ref_number || order.tracking_number}`, 'success')
        fetchAdviceFeed(true)
      }
    } catch (_) {}
  }

  const triggerStuckShare = async (order) => {
    setLastActionedOrderId(order.id)
    const msg = applyTemplate(stuckTemplate, order)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://api.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?text=${encodeURIComponent(msg)}`, '_blank')
    try {
      const res = await fetch('/api/shipper-advice/stuck-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, remarks: 'Stuck Report Sent to Courier' })
      })
      if (res.ok) {
        addToast(`📦 Stuck report logged for #${order.ref_number || order.tracking_number}`, 'success')
        fetchAdviceFeed(true)
      }
    } catch (_) {}
  }

  const triggerEscalateShare = async (order) => {
    setLastActionedOrderId(order.id)
    const msg = applyTemplate(escalateTemplate, order)
    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://api.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?text=${encodeURIComponent(msg)}`, '_blank')
    try {
      const res = await fetch('/api/shipper-advice/re-escalate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, remarks: `Ignored ${order.days_since_action || 1} Days - Escalated to Area Manager` })
      })
      if (res.ok) {
        addToast(`🔥 Urgent Escalation logged for #${order.ref_number || order.tracking_number}`, 'success')
        fetchAdviceFeed(true)
      }
    } catch (_) {}
  }

  // Category Stage Metadata
  const getOrderCategoryMeta = (order) => {
    const cat = order.stage_badge ? null : (order.advice_category || activeTab)
    if (order.stage_badge === '🚨 Advice Required' || cat === 'advice_required') {
      return { label: '🚨 Action Needed', color: P.orange, bg: P.orangeBg, border: P.orangeBorder }
    } else if (order.stage_badge === '⏳ Awaiting Customer' || cat === 'awaiting_customer') {
      return { label: '⏳ Awaiting Customer', color: P.sky, bg: P.skyBg, border: P.skyBorder }
    } else if (order.stage_badge === '📦 Stuck Parcel' || cat === 'stuck_parcels') {
      return { label: '📦 Stuck Parcel', color: P.purple, bg: P.purpleBg, border: P.purpleBorder }
    } else if (order.stage_badge === '🛑 Refusal Verification' || cat === 'refused_verification') {
      return { label: '🛑 Refused Verify', color: P.red, bg: P.redBg, border: P.redBorder }
    } else if (order.stage_badge === '⭐ Priority Parcel' || cat === 'priority_parcels') {
      return { label: '⭐ Priority', color: P.amber, bg: P.amberBg, border: P.amberBorder }
    } else if (order.stage_badge === '🔄 Reattempt Sent' || cat === 'reattempts') {
      return { label: '🔄 Reattempt Sent', color: P.brand, bg: P.brandBg, border: P.brandBorder }
    } else if (order.stage_badge === '📦 Return Requested' || cat === 'returns') {
      return { label: '↩️ Return Req', color: P.red, bg: P.redBg, border: P.redBorder }
    } else if (order.stage_badge === '📜 Actioned History' || cat === 'history') {
      return { label: '📜 History', color: P.sky, bg: P.skyBg, border: P.skyBorder }
    }
    return { label: '📦 Shipper Advice', color: P.brand, bg: P.brandBg, border: P.brandBorder }
  }

  // Deduplicated Global Search Pool
  const allCategorizedOrders = useMemo(() => {
    const seen = new Set()
    return [
      ...priorityParcels.map(o => ({ ...o, stage_badge: '⭐ Priority Parcel' })),
      ...adviceRequired.map(o => ({ ...o, stage_badge: '🚨 Advice Required' })),
      ...awaitingCustomer.map(o => ({ ...o, stage_badge: '⏳ Awaiting Customer' })),
      ...refusedVerification.map(o => ({ ...o, stage_badge: '🛑 Refusal Verification' })),
      ...reattemptsSent.map(o => ({ ...o, stage_badge: '🔄 Reattempt Sent' })),
      ...returnsRequested.map(o => ({ ...o, stage_badge: '📦 Return Requested' })),
      ...stuckParcels.map(o => ({ ...o, stage_badge: '📦 Stuck Parcel' })),
      ...historyList.map(o => ({ ...o, stage_badge: '📜 Actioned History' })),
    ].filter(o => {
      const key = o.id || o.tracking_number
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [priorityParcels, adviceRequired, awaitingCustomer, stuckParcels, refusedVerification, reattemptsSent, returnsRequested, historyList])

  // Stage Base List
  const stageOrders = useMemo(() => {
    if (searchQuery.trim().length > 0) return allCategorizedOrders
    if (activeTab === 'advice_required') return adviceRequired
    if (activeTab === 'awaiting_customer') return awaitingCustomer
    if (activeTab === 'stuck_parcels') {
      if (stuckSubTab === 'unpicked') return stuckParcels.filter(o => o.stuck_type === 'unpicked')
      if (stuckSubTab === 'transit') return stuckParcels.filter(o => o.stuck_type !== 'unpicked')
      return stuckParcels
    }
    if (activeTab === 'refused_verification') return refusedVerification
    if (activeTab === 'priority_parcels') return priorityParcels
    if (activeTab === 'reattempts') return reattemptsSent
    if (activeTab === 'returns') return returnsRequested
    if (activeTab === 'history') {
      if (historySubTab === 'ignored') return historyList.filter(o => o.action_status === 'ignored')
      if (historySubTab === 'pending') return historyList.filter(o => o.action_status === 'pending')
      if (historySubTab === 'resolved') return historyList.filter(o => o.action_status === 'resolved')
      if (historySubTab === 'returned') return historyList.filter(o => o.action_status === 'returned')
      return historyList
    }
    return []
  }, [searchQuery, allCategorizedOrders, activeTab, adviceRequired, awaitingCustomer, stuckParcels, stuckSubTab, refusedVerification, priorityParcels, reattemptsSent, returnsRequested, historyList, historySubTab])

  // Reason pill counts on current stage
  const reasonCounts = useMemo(() => {
    const map = { all: stageOrders.length }
    for (const o of stageOrders) {
      const code = o.ndr_reason?.code || 'advice'
      map[code] = (map[code] || 0) + 1
    }
    return map
  }, [stageOrders])

  // Filtered + Sorted display orders
  const displayOrders = useMemo(() => {
    const filtered = stageOrders.filter(o => {
      if (selectedCourier !== 'all') {
        const c = String(o.courier || 'postex').toLowerCase()
        if (!c.includes(String(selectedCourier).toLowerCase())) return false
      }
      if (selectedReason !== 'all') {
        if ((o.ndr_reason?.code || 'advice') !== selectedReason) return false
      }
      if (!searchQuery.trim()) return true
      const q = String(searchQuery).toLowerCase().trim()
      return (
        String(o.tracking_number || '').toLowerCase().includes(q) ||
        String(o.ref_number || '').toLowerCase().includes(q) ||
        `#${o.ref_number || ''}`.toLowerCase().includes(q) ||
        String(o.customer_name || '').toLowerCase().includes(q) ||
        String(o.phone || '').toLowerCase().includes(q) ||
        String(o.city || '').toLowerCase().includes(q) ||
        String(o.courier || '').toLowerCase().includes(q)
      )
    })

    if (sortBy === 'stuck_desc') {
      return [...filtered].sort((a, b) => (b.hours_stuck || b.days_stuck * 24 || 0) - (a.hours_stuck || a.days_stuck * 24 || 0))
    }
    if (sortBy === 'cod_desc') {
      return [...filtered].sort((a, b) => (parseFloat(b.price) || 0) - (parseFloat(a.price) || 0))
    }
    if (sortBy === 'attempts_desc') {
      return [...filtered].sort((a, b) => (Number(b.failed_attempts) || 0) - (Number(a.failed_attempts) || 0))
    }
    return filtered
  }, [stageOrders, selectedCourier, selectedReason, searchQuery, sortBy])

  // Multi-select helpers
  const toggleSelectOrder = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allVisibleSelected = displayOrders.length > 0 && displayOrders.every(o => selectedIds.has(o.id))
  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(displayOrders.map(o => o.id)))
    }
  }

  const selectedOrdersList = useMemo(
    () => displayOrders.filter(o => selectedIds.has(o.id)),
    [displayOrders, selectedIds]
  )

  // 📋 1-Click Bulk Combined WhatsApp Escalation Message for Courier CS Group
  const handleBulkWaGroupReport = async () => {
    if (selectedOrdersList.length === 0) return
    const storeName = activeStore?.store_name || activeStore?.name || 'TRACE ERP'
    const header = `🚨 *BULK COURIER ESCALATION REPORT — ${storeName}*\n📅 *Total Parcels:* ${selectedOrdersList.length}\n━━━━━━━━━━━━━━━━━━\n`
    const body = selectedOrdersList.map((o, idx) => {
      const st = getLatestCourierStatus(o)
      const stuckTxt = o.days_stuck >= 2 ? ` | ⏳ Stuck ${o.days_stuck}d` : ''
      return `${idx + 1}. *#${o.ref_number || o.id}* · \`${o.tracking_number || 'N/A'}\` (${o.courier || 'Courier'})\n   👤 ${o.customer_name || 'N/A'} (${o.phone || 'N/A'}) · 📍 ${o.city || 'N/A'}\n   ⚠️ ${st}${stuckTxt} · 💰 Rs ${parseInt(o.price || 0).toLocaleString()}`
    }).join('\n\n')
    const footer = `\n━━━━━━━━━━━━━━━━━━\n🙏 Kindly prioritize delivery / update live status for these ${selectedOrdersList.length} parcels today. Thank you!`
    const fullMsg = header + body + footer

    try {
      await navigator.clipboard.writeText(fullMsg)
      addToast(`📋 Combined escalation for ${selectedOrdersList.length} parcels copied & opening WhatsApp!`, 'success')
    } catch {
      addToast(`💬 Opening WhatsApp escalation for ${selectedOrdersList.length} parcels`, 'info')
    }

    const useWeb = localStorage.getItem('trace_use_wa_web') === 'true'
    const baseUrl = useWeb ? 'https://api.whatsapp.com/send' : 'whatsapp://send'
    window.open(`${baseUrl}?text=${encodeURIComponent(fullMsg)}`, '_blank')
  }

  // 📥 1-Click CSV Export of selected (or all visible) parcels
  const handleExportCsv = (onlySelected = false) => {
    const rows = onlySelected && selectedOrdersList.length > 0 ? selectedOrdersList : displayOrders
    if (rows.length === 0) return addToast('No parcels to export', 'warning')
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const headers = ['Order #', 'Tracking #', 'Courier', 'Customer', 'Phone', 'City', 'Address', 'COD (Rs)', 'Days Stuck', 'Failed Attempts', 'NDR Reason', 'Watchdog', 'Latest Courier Status', 'Latest Scan Date', 'PostEx Synced']
    const csvLines = [
      headers.map(esc).join(','),
      ...rows.map(o => [
        o.ref_number || o.id,
        o.tracking_number || '',
        o.courier || '',
        o.customer_name || '',
        o.phone || '',
        o.city || '',
        o.address || '',
        parseInt(o.price || 0, 10),
        o.days_stuck || 0,
        o.failed_attempts || 0,
        o.ndr_reason?.label || '',
        o.watchdog_verdict || '',
        getLatestCourierStatus(o),
        o.latest_scan_date || o.status_date || '',
        o.postex_synced ? 'Yes' : 'No',
      ].map(esc).join(','))
    ]
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `shipper-advice-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    addToast(`📥 Exported ${rows.length} parcels to CSV!`, 'success')
  }

  // Dynamic Courier list (merge backend availableCouriers + defaults if empty)
  const courierDropdownOptions = useMemo(() => {
    if (availableCouriers.length > 0) return availableCouriers
    return ['PostEx', 'Instaworld', 'Leopards', 'TCS', 'Trax']
  }, [availableCouriers])

  const templateMap = {
    customer: { label: '💬 Customer Alert', value: customerTemplate, setter: setCustomerTemplate },
    refusal: { label: '🛑 Refusal Verify', value: refusalTemplate, setter: setRefusalTemplate },
    group: { label: '👥 CS Group', value: groupTemplate, setter: setGroupTemplate },
    stuck: { label: '📦 Stuck Report', value: stuckTemplate, setter: setStuckTemplate },
    escalate: { label: '🔥 Area Manager', value: escalateTemplate, setter: setEscalateTemplate },
    rider: { label: '🚚 Rider Follow-up', value: riderTemplate, setter: setRiderTemplate },
    connect: { label: '📲 Connect Cust & Rider', value: connectTemplate, setter: setConnectTemplate },
  }

  const activeTemplateObj = templateMap[activeTemplateTab] || templateMap.customer

  const kpiCards = [
    {
      id: 'advice_required',
      label: '🚨 Advice Required',
      value: counts.advice_required || 0,
      unit: 'parcels',
      accent: P.orange,
      bg: P.orangeBg,
      border: P.orangeBorder,
      onClick: () => { setSearchQuery(''); setActiveTab('advice_required') },
      active: activeTab === 'advice_required' && !searchQuery.trim(),
    },
    {
      id: 'stuck_parcels',
      label: '📦 Stuck (≥ 48h)',
      value: counts.stuck_parcels || 0,
      unit: 'no scan',
      accent: P.purple,
      bg: P.purpleBg,
      border: P.purpleBorder,
      onClick: () => { setSearchQuery(''); setActiveTab('stuck_parcels') },
      active: activeTab === 'stuck_parcels' && !searchQuery.trim(),
    },
    {
      id: 'refused_verification',
      label: '🛑 Refused Verify',
      value: counts.refused_verification || 0,
      unit: 'check fake',
      accent: P.red,
      bg: P.redBg,
      border: P.redBorder,
      onClick: () => { setSearchQuery(''); setActiveTab('refused_verification') },
      active: activeTab === 'refused_verification' && !searchQuery.trim(),
    },
    {
      id: 'reattempts',
      label: '🔄 Reattempts Sent',
      value: counts.reattempts_sent || 0,
      unit: 'in motion',
      accent: P.brand,
      bg: P.brandBg,
      border: P.brandBorder,
      onClick: () => { setSearchQuery(''); setActiveTab('reattempts') },
      active: activeTab === 'reattempts' && !searchQuery.trim(),
    },
    {
      id: 'recovery',
      label: '✅ NDR Recovery Rate',
      value: `${financialImpact.recovery_rate || 0}%`,
      unit: `Rs ${Math.round(financialImpact.recovered_cod || 0).toLocaleString()} saved`,
      accent: P.green,
      bg: P.greenBg,
      border: P.greenBorder,
      onClick: () => { setSearchQuery(''); setActiveTab('history'); setHistorySubTab('resolved') },
      active: activeTab === 'history' && historySubTab === 'resolved' && !searchQuery.trim(),
    },
  ]

  return (
    <div className="shipper-advice-page" style={{ padding: '20px 24px 40px', maxWidth: '1480px', margin: '0 auto', color: P.text }}>
      {/* Top Header Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800, color: P.text, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            🧠 Shipper Advice & NDR Console
            <span style={{
              fontSize: '0.72rem', fontWeight: 800, padding: '3px 10px', borderRadius: 20,
              background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
            }}>
              🔗 PostEx Live Portal Sync
            </span>
          </h2>
          <p style={{ margin: '4px 0 0', color: P.textMuted, fontSize: '0.84rem' }}>
            Direct PostEx shipper advice submission, auto-clearing live tracking sync, and bulk courier escalation
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            onClick={() => handleSyncLiveTracking(selectedIds.size > 0 ? Array.from(selectedIds) : null)}
            disabled={syncingLive}
            className="btn btn-primary"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700,
              borderRadius: 10, padding: '8px 14px', fontSize: '0.82rem',
              opacity: syncingLive ? 0.75 : 1,
            }}
            title="Live-sync active Stuck & Advice parcels from PostEx/Instaworld and auto-clear updated or delivered ones"
          >
            {syncingLive ? '⌛ Syncing Live...' : (selectedIds.size > 0 ? `⚡ Sync ${selectedIds.size} Selected` : '⚡ Sync Live Tracking')}
          </button>

          <button
            onClick={openIgnoredModal}
            className="btn btn-secondary"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700,
              borderRadius: 10, padding: '8px 12px', fontSize: '0.8rem',
              color: P.textSec, background: P.surface, border: `1px solid ${P.border}`,
            }}
            title="View & restore ignored/hidden parcels"
          >
            🙈 Ignored ({counts.ignored_blacklisted || 0})
          </button>

          <button
            onClick={() => handleExportCsv(false)}
            className="btn btn-secondary"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700,
              borderRadius: 10, padding: '8px 12px', fontSize: '0.8rem',
              color: P.textSec, background: P.surface, border: `1px solid ${P.border}`,
            }}
            title="Export visible parcels to CSV"
          >
            📥 CSV
          </button>

          <button
            onClick={() => setTemplateEditModalOpen(true)}
            className="btn btn-secondary"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700,
              borderRadius: 10, padding: '8px 12px', fontSize: '0.8rem',
              color: P.purple, background: P.purpleBg, border: `1px solid ${P.purpleBorder}`,
            }}
          >
            ⚙️ Templates
          </button>

          <button
            onClick={() => fetchAdviceFeed(false)}
            className="btn btn-secondary"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700,
              borderRadius: 10, padding: '8px 12px', fontSize: '0.8rem',
              color: P.textSec, background: P.surface, border: `1px solid ${P.border}`,
            }}
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* 5 Clickable Executive KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 16 }}>
        {kpiCards.map(card => (
          <button
            key={card.id}
            type="button"
            onClick={card.onClick}
            style={{
              textAlign: 'left',
              padding: '14px 16px',
              borderRadius: 14,
              background: P.surface,
              border: card.active ? `2px solid ${card.accent}` : `1px solid ${P.border}`,
              boxShadow: card.active ? `0 0 0 3px ${card.bg}` : P.cardShadow,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <span style={{ fontSize: '0.73rem', fontWeight: 800, color: card.accent, textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                {card.label}
              </span>
              <span style={{ fontSize: '0.68rem', color: P.textMuted, fontWeight: 600 }}>Open →</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: '1.65rem', fontWeight: 900, color: P.text, lineHeight: 1.1 }}>{card.value}</span>
              <span style={{ fontSize: '0.76rem', fontWeight: 600, color: P.textMuted }}>{card.unit}</span>
            </div>
          </button>
        ))}
      </div>

      {/* Compact Risk & Financial Impact Bar */}
      <div style={{
        padding: '10px 16px',
        borderRadius: 12,
        background: P.surface,
        border: `1px solid ${P.border}`,
        marginBottom: 14,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        boxShadow: P.cardShadow,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.84rem', fontWeight: 800, color: P.text }}>💥 Courier Risk Radar</span>
          <span style={{ fontSize: '0.72rem', padding: '2px 8px', borderRadius: 10, background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`, fontWeight: 700 }}>
            {selectedMonth === 'all' ? 'Last 45 Days' : (availableMonths.find(m => m.value === selectedMonth)?.label || selectedMonth)}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: '0.8rem' }}>
          <span style={{ color: P.textMuted }}>
            Affected: <b style={{ color: P.orange, fontSize: '0.92rem' }}>{financialImpact.total_problem_parcels || 0}</b>
          </span>
          <span style={{ color: P.textMuted }}>
            COD at Risk: <b style={{ color: P.red, fontSize: '0.92rem' }}>Rs {Math.round(financialImpact.total_cod_at_risk || 0).toLocaleString()}</b>
          </span>
          <span style={{ color: P.textMuted }}>
            Courier Ignored (&gt;24h): <b style={{ color: P.purple, fontSize: '0.92rem' }}>{financialImpact.total_ignored_parcels || 0}</b>
          </span>
          <span style={{ color: P.textMuted }}>
            Returns Requested: <b style={{ color: P.text, fontSize: '0.92rem' }}>{counts.returns_requested || 0}</b>
          </span>
        </div>
      </div>

      {/* Search, Month, Dynamic Courier & Sort Controls */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 260, position: 'relative' }}>
          <input
            type="text"
            placeholder="🔍 Global Search: Tracking #, Order #, Customer, Phone, City, Courier..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '10px 36px 10px 14px',
              borderRadius: 10,
              border: `1px solid ${P.borderStrong}`,
              background: P.surface,
              color: P.text,
              fontSize: '0.86rem',
              boxSizing: 'border-box',
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{
                position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', color: P.textMuted, cursor: 'pointer', fontSize: '0.9rem', fontWeight: 700
              }}
              title="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        <select
          value={selectedMonth}
          onChange={e => setSelectedMonth(e.target.value)}
          style={{
            padding: '10px 12px', borderRadius: 10, border: `1px solid ${P.borderStrong}`,
            background: P.surface, color: P.text, fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer'
          }}
        >
          {availableMonths.map(m => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>

        <select
          value={selectedCourier}
          onChange={e => setSelectedCourier(e.target.value)}
          style={{
            padding: '10px 12px', borderRadius: 10, border: `1px solid ${P.borderStrong}`,
            background: P.surface, color: P.text, fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer'
          }}
        >
          <option value="all">🚚 All Couriers</option>
          {courierDropdownOptions.map((c, idx) => {
            const cName = typeof c === 'string' ? c : String(c?.name || 'PostEx')
            const cCount = (typeof c === 'object' && c !== null && c.count != null) ? ` (${c.count})` : ''
            return (
              <option key={`${cName}-${idx}`} value={cName.toLowerCase()}>
                {cName}{cCount}
              </option>
            )
          })}
        </select>

        <select
          value={sortBy}
          onChange={e => setSortBy(e.target.value)}
          style={{
            padding: '10px 12px', borderRadius: 10, border: `1px solid ${P.borderStrong}`,
            background: P.surface, color: P.text, fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer'
          }}
        >
          <option value="default">↕️ Sort: Default</option>
          <option value="stuck_desc">⏳ Oldest Stuck First</option>
          <option value="cod_desc">💰 Highest COD First</option>
          <option value="attempts_desc">🔁 Most Failed Attempts</option>
        </select>
      </div>

      {/* Category Stage Tabs */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 12, borderBottom: `1px solid ${P.border}`, paddingBottom: 10, flexWrap: 'wrap' }}>
        {[
          { key: 'advice_required', label: `🚨 Action Needed (${counts.advice_required || 0})`, accent: P.orange },
          { key: 'awaiting_customer', label: `⏳ Awaiting Customer (${counts.awaiting_customer || 0})`, accent: P.sky },
          { key: 'refused_verification', label: `🛑 Refused Verify (${counts.refused_verification || 0})`, accent: P.red },
          { key: 'reattempts', label: `🔄 Reattempts Sent (${counts.reattempts_sent || 0})`, accent: P.brand },
          { key: 'returns', label: `↩️ Returns Req (${counts.returns_requested || 0})`, accent: P.red },
          { key: 'stuck_parcels', label: `📦 Stuck Radar >48h (${counts.stuck_parcels || 0})`, accent: P.purple },
          { key: 'priority_parcels', label: `⭐ Priority (${counts.priority_parcels || 0})`, accent: P.amber },
          { key: 'history', label: `📜 Actioned History (${counts.history || 0})`, accent: P.sky },
        ].map(tab => {
          const isActive = activeTab === tab.key && !searchQuery.trim()
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => { setSearchQuery(''); setActiveTab(tab.key) }}
              style={{
                borderRadius: 20,
                padding: '7px 14px',
                fontSize: '0.8rem',
                fontWeight: 700,
                cursor: 'pointer',
                border: isActive ? `1px solid ${tab.accent}` : `1px solid ${P.border}`,
                background: isActive ? tab.accent : P.surface,
                color: isActive ? '#ffffff' : P.textSec,
                transition: 'all 0.12s ease',
              }}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* 1-Click NDR Reason Filter Pills */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: P.textMuted, textTransform: 'uppercase', letterSpacing: '0.4px', marginRight: 2 }}>
          🎯 Reason:
        </span>
        {NDR_REASON_FILTERS.map(rf => {
          const cnt = reasonCounts[rf.code] || 0
          if (rf.code !== 'all' && cnt === 0) return null
          const active = selectedReason === rf.code
          return (
            <button
              key={rf.code}
              type="button"
              onClick={() => setSelectedReason(rf.code)}
              style={{
                padding: '4px 10px',
                borderRadius: 16,
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
                border: active ? `1px solid ${P.brand}` : `1px solid ${P.border}`,
                background: active ? P.brandBg : P.surface,
                color: active ? P.brand : P.textSec,
              }}
            >
              {rf.label} ({cnt})
            </button>
          )
        })}
      </div>

      {/* Stuck Radar Sub-Filters (Unpicked Booked vs Hub/Transit Stuck) */}
      {activeTab === 'stuck_parcels' && !searchQuery.trim() && (
        <div style={{
          display: 'flex', gap: 8, marginBottom: 14, background: P.subtle,
          padding: '8px 12px', borderRadius: 10, border: `1px solid ${P.border}`, flexWrap: 'wrap', alignItems: 'center'
        }}>
          <span style={{ fontSize: '0.73rem', fontWeight: 800, color: P.textMuted, textTransform: 'uppercase' }}>Stuck Type:</span>
          {[
            { k: 'all', label: `All Stuck (${counts.stuck_parcels || 0})`, col: P.purple },
            { k: 'transit', label: `🚚 Hub / Transit Stuck (${counts.stuck_transit || 0})`, col: P.orange },
            { k: 'unpicked', label: `🏷️ Unpicked / Booked >48h (${counts.stuck_unpicked || 0})`, col: P.amber },
          ].map(st => {
            const on = stuckSubTab === st.k
            return (
              <button
                key={st.k}
                type="button"
                onClick={() => setStuckSubTab(st.k)}
                style={{
                  borderRadius: 14, padding: '4px 11px', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer',
                  border: `1px solid ${on ? st.col : P.border}`,
                  background: on ? st.col : P.surface,
                  color: on ? '#fff' : st.col,
                }}
              >
                {st.label}
              </button>
            )
          })}
        </div>
      )}

      {/* Actioned History Sub-Filters */}
      {activeTab === 'history' && !searchQuery.trim() && (
        <div style={{
          display: 'flex', gap: 8, marginBottom: 14, background: P.subtle,
          padding: '8px 12px', borderRadius: 10, border: `1px solid ${P.border}`, flexWrap: 'wrap', alignItems: 'center'
        }}>
          <span style={{ fontSize: '0.73rem', fontWeight: 800, color: P.textMuted, textTransform: 'uppercase' }}>Outcome / SLA:</span>
          {[
            { k: 'all', label: `All (${counts.history || 0})`, col: P.brand },
            { k: 'ignored', label: `🔥 SLA Breached >24h (${counts.history_ignored || 0})`, col: P.red },
            { k: 'pending', label: `⏳ SLA Pending <24h (${counts.history_pending || 0})`, col: P.sky },
            { k: 'resolved', label: `✅ Delivered / Recovered (${counts.history_resolved || 0})`, col: P.green },
            { k: 'returned', label: `↩️ Returned / RTO (${counts.history_returned || 0})`, col: P.orange },
          ].map(st => {
            const on = historySubTab === st.k
            return (
              <button
                key={st.k}
                type="button"
                onClick={() => setHistorySubTab(st.k)}
                style={{
                  borderRadius: 14, padding: '4px 11px', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer',
                  border: `1px solid ${on ? st.col : P.border}`,
                  background: on ? st.col : P.surface,
                  color: on ? '#fff' : st.col,
                }}
              >
                {st.label}
              </button>
            )
          })}
        </div>
      )}

      {/* Floating Multi-Select Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10,
          padding: '10px 16px', marginBottom: 12, borderRadius: 12,
          background: P.brandBg, border: `1px solid ${P.brandBorder}`,
          boxShadow: P.cardShadow,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontWeight: 800, fontSize: '0.86rem', color: P.brand }}>
              ✅ {selectedIds.size} parcel{selectedIds.size > 1 ? 's' : ''} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              style={{ background: 'none', border: 'none', color: P.textMuted, fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
            >
              Clear selection
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleBulkWaGroupReport}
              className="btn btn-sm"
              style={{ borderRadius: 8, padding: '6px 12px', fontSize: '0.78rem', fontWeight: 800, background: '#16a34a', color: '#fff', border: 'none', cursor: 'pointer' }}
            >
              📋 Bulk WA Group Report ({selectedIds.size})
            </button>
            <button
              type="button"
              onClick={openBulkReattemptModal}
              className="btn btn-sm btn-primary"
              style={{ borderRadius: 8, padding: '6px 12px', fontSize: '0.78rem', fontWeight: 800 }}
            >
              ⚡ Bulk Reattempt (PostEx)
            </button>
            <button
              type="button"
              onClick={() => handleSyncLiveTracking(Array.from(selectedIds))}
              disabled={syncingLive}
              className="btn btn-sm btn-secondary"
              style={{ borderRadius: 8, padding: '6px 12px', fontSize: '0.78rem', fontWeight: 700, background: P.surface, color: P.brand, border: `1px solid ${P.brandBorder}` }}
            >
              🔄 Sync Selected Live
            </button>
            <button
              type="button"
              onClick={() => handleExportCsv(true)}
              className="btn btn-sm btn-secondary"
              style={{ borderRadius: 8, padding: '6px 12px', fontSize: '0.78rem', fontWeight: 700, background: P.surface, color: P.textSec, border: `1px solid ${P.border}` }}
            >
              📥 Export CSV
            </button>
          </div>
        </div>
      )}

      {/* Main Data Table */}
      {loading ? (
        <div style={{ padding: 48, textAlign: 'center', color: P.textMuted, background: P.surface, borderRadius: 14, border: `1px solid ${P.border}` }}>
          ⚡ Loading Shipper Advice Feed...
        </div>
      ) : displayOrders.length === 0 ? (
        <div style={{ padding: 56, textAlign: 'center', background: P.surface, borderRadius: 16, border: `1px dashed ${P.borderStrong}` }}>
          <div style={{ fontSize: '2.2rem', marginBottom: 10 }}>✅</div>
          <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: P.text }}>All Clear in This Stage</h3>
          <p style={{ margin: '6px 0 0', color: P.textMuted, fontSize: '0.86rem' }}>
            No parcels match the current filters. Try clicking <b>⚡ Sync Live Tracking</b> to verify the latest courier scans.
          </p>
        </div>
      ) : (
        <div style={{ overflowX: 'auto', background: P.surface, borderRadius: 14, border: `1px solid ${P.border}`, boxShadow: P.cardShadow }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.84rem' }}>
            <thead>
              <tr style={{ background: P.subtle, borderBottom: `1px solid ${P.border}`, color: P.textMuted, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                <th style={{ padding: '12px 10px 12px 14px', width: 34 }}>
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                    title="Select all visible parcels"
                    style={{ width: 15, height: 15, cursor: 'pointer', accentColor: '#4f46e5' }}
                  />
                </th>
                <th style={{ padding: '12px 12px', minWidth: 165 }}>Order / Parcel</th>
                <th style={{ padding: '12px 12px', minWidth: 150 }}>Customer</th>
                <th style={{ padding: '12px 12px', minWidth: 185 }}>Products</th>
                <th style={{ padding: '12px 12px', minWidth: 270 }}>Courier Remark & Diagnostics</th>
                <th style={{ padding: '12px 12px', width: 92, whiteSpace: 'nowrap' }}>COD</th>
                <th style={{ padding: '12px 14px', textAlign: 'right', minWidth: 320, width: 335 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayOrders.map(order => {
                const isLastActioned = lastActionedOrderId === order.id
                const isSelected = selectedIds.has(order.id)
                const latestStatus = getLatestCourierStatus(order)
                const statusLow = `${order.courier_status || ''} ${latestStatus}`.toLowerCase()
                const isOutForDelivery = statusLow.includes('out for delivery') || statusLow.includes('en route to customer') || statusLow.includes('dispatch for delivery') || statusLow.includes('with rider')
                const isFakeWatchdog = Boolean(order.watchdog_verdict && String(order.watchdog_verdict).toUpperCase().includes('FAKE'))
                const isRefusedRow = activeTab === 'refused_verification' || order.advice_category === 'refused_verification'
                const isStuckRow = activeTab === 'stuck_parcels' || order.advice_category === 'stuck_parcels'
                const waAlreadySent = Boolean(order.notes && String(order.notes).toLowerCase().includes('wa alert sent'))
                const stageMeta = getOrderCategoryMeta(order)
                const cleanTel = String(order.phone || '').replace(/[^\d+]/g, '')

                return (
                  <tr
                    key={order.id}
                    id={`order-row-${order.id}`}
                    style={{
                      borderBottom: `1px solid ${P.border}`,
                      background: isSelected ? P.brandBg : (isLastActioned ? P.skyBg : 'transparent'),
                      boxShadow: isLastActioned ? `inset 4px 0 0 ${P.brand}` : 'none',
                      transition: 'background 0.15s ease',
                    }}
                  >
                    {/* Checkbox */}
                    <td style={{ padding: '12px 10px 12px 14px', verticalAlign: 'top' }}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectOrder(order.id)}
                        style={{ width: 15, height: 15, cursor: 'pointer', accentColor: '#4f46e5', marginTop: 3 }}
                      />
                    </td>

                    {/* Order / Parcel Column */}
                    <td style={{ padding: '12px 12px', verticalAlign: 'top' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 800, color: P.brand, fontSize: '0.92rem' }}>
                          {String(order.ref_number || order.id || '').startsWith('#') ? (order.ref_number || order.id) : `#${order.ref_number || order.id}`}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleTogglePriority(order)}
                          style={{
                            background: order.is_priority ? P.amberBg : P.subtle,
                            color: order.is_priority ? P.amber : P.textMuted,
                            border: `1px solid ${order.is_priority ? P.amberBorder : P.border}`,
                            borderRadius: 6, padding: '1px 6px', fontSize: '0.68rem', fontWeight: 800, cursor: 'pointer',
                          }}
                          title={order.is_priority ? 'Unmark Priority' : 'Mark Priority Parcel'}
                        >
                          {order.is_priority ? '⭐ Priority' : '☆'}
                        </button>
                        {searchQuery.trim() && (
                          <span style={{
                            fontSize: '0.67rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6,
                            color: stageMeta.color, background: stageMeta.bg, border: `1px solid ${stageMeta.border}`, whiteSpace: 'nowrap'
                          }}>
                            {stageMeta.label}
                          </span>
                        )}
                      </div>

                      <div style={{ fontSize: '0.79rem', fontFamily: 'monospace', fontWeight: 700, color: P.text, marginTop: 4 }}>
                        {order.tracking_number}
                      </div>

                      <div style={{ fontSize: '0.72rem', color: P.textMuted, marginTop: 4, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span style={{
                          padding: '1px 6px', borderRadius: 5, background: P.subtle,
                          border: `1px solid ${P.border}`, color: P.textSec, fontWeight: 700,
                        }}>
                          {order.courier || 'PostEx'}
                        </span>
                        {order.order_date && (
                          <span title="Order Placement Date">📅 {formatOrderDate(order.order_date)}</span>
                        )}
                      </div>

                      {order.line_items_parsed && order.line_items_parsed.length > 0 && (
                        <div style={{ display: 'flex', gap: 4, marginTop: 7, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setImageModalOrder(order)}
                            style={{
                              padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer',
                              background: P.subtle, color: P.textSec, border: `1px solid ${P.border}`,
                            }}
                          >
                            🖼️ {order.line_items_parsed.length}
                          </button>
                          <button
                            type="button"
                            onClick={() => copyOrderPhotoCard(order, true)}
                            style={{
                              padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer',
                              background: P.purpleBg, color: P.purple, border: `1px solid ${P.purpleBorder}`,
                            }}
                            title="Copy product collage card to clipboard (Ctrl+V in WhatsApp)"
                          >
                            📸 Card
                          </button>
                        </div>
                      )}
                    </td>

                    {/* Customer Column */}
                    <td style={{ padding: '12px 12px', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 700, color: P.text, fontSize: '0.86rem' }}>{order.customer_name || 'N/A'}</div>
                      <div style={{ fontSize: '0.79rem', color: P.brand, fontWeight: 600, marginTop: 2 }}>{order.phone || 'N/A'}</div>
                      <div style={{ fontSize: '0.75rem', color: P.textMuted, marginTop: 2 }}>📍 {order.city || 'N/A'}</div>

                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (hoverTimeoutRef.current) { clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null }
                            if (addressPortal?.order?.id === order.id && addressPortal.isPinned) setAddressPortal(null)
                            else setAddressPortal({ order, triggerEl: e.currentTarget, isPinned: true })
                          }}
                          onMouseEnter={(e) => {
                            if (hoverTimeoutRef.current) { clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null }
                            if (!addressPortal?.isPinned) setAddressPortal({ order, triggerEl: e.currentTarget, isPinned: false })
                          }}
                          onMouseLeave={() => {
                            if (!addressPortal?.isPinned) {
                              hoverTimeoutRef.current = setTimeout(() => setAddressPortal(null), 180)
                            }
                          }}
                          style={{
                            padding: '2px 8px', fontSize: '0.7rem', fontWeight: 700, borderRadius: 6, cursor: 'pointer',
                            color: addressPortal?.order?.id === order.id ? P.purple : P.textSec,
                            background: addressPortal?.order?.id === order.id ? P.purpleBg : P.subtle,
                            border: `1px solid ${addressPortal?.order?.id === order.id ? P.purpleBorder : P.border}`,
                          }}
                        >
                          🏠 Address
                        </button>
                      </div>
                    </td>

                    {/* Product Details Column */}
                    <td style={{ padding: '12px 12px', verticalAlign: 'top', maxWidth: 230 }}>
                      <ol style={{ margin: 0, paddingLeft: 16, fontSize: '0.79rem', color: P.textSec, lineHeight: 1.5 }}>
                        {(order.product_titles || 'N/A').split(',').map((p, i) => (
                          <li key={i} style={{ marginBottom: 2 }}>{p.trim()}</li>
                        ))}
                      </ol>
                    </td>

                    {/* Courier Remark & Diagnostics Column */}
                    <td style={{ padding: '12px 12px', verticalAlign: 'top', maxWidth: 370, whiteSpace: 'normal' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 6 }}>
                        {isOutForDelivery && (
                          <span style={{
                            padding: '2px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 900,
                            background: 'linear-gradient(135deg, #ef4444, #f97316)', color: '#fff',
                          }}>
                            🚨 OUT FOR DELIVERY
                          </span>
                        )}

                        {isFakeWatchdog && (
                          <span
                            title={order.watchdog_evidence || 'Courier Watchdog flagged this attempt as suspicious/fake'}
                            style={{
                              padding: '2px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                              background: '#dc2626', color: '#fff',
                            }}
                          >
                            🚨 WATCHDOG FAKE
                          </span>
                        )}

                        {Number(order.failed_attempts) > 0 && (
                          <span
                            title={`Courier recorded ${order.failed_attempts} failed delivery attempt(s)`}
                            style={{
                              padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                              background: Number(order.failed_attempts) >= 2 ? P.redBg : P.amberBg,
                              color: Number(order.failed_attempts) >= 2 ? P.red : P.amber,
                              border: `1px solid ${Number(order.failed_attempts) >= 2 ? P.redBorder : P.amberBorder}`,
                            }}
                          >
                            🔁 {order.failed_attempts} Attempt{Number(order.failed_attempts) > 1 ? 's' : ''}
                          </span>
                        )}

                        {order.reentered_after_action && (
                          <span
                            title="Courier recorded a NEW failed delivery scan after your previous Reattempt — requires fresh action!"
                            style={{
                              padding: '2px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                              background: '#ea580c', color: '#fff',
                            }}
                          >
                            🔁 New Failed Scan After Reattempt
                          </span>
                        )}

                        {order.postex_failed && (
                          <span
                            title={order.postex_error || 'PostEx API rejected shipper advice — escalate manually in Courier WA Group'}
                            style={{
                              padding: '2px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                              background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`,
                            }}
                          >
                            ⚠️ PostEx Rejected{order.postex_error ? `: ${order.postex_error.slice(0, 32)}` : ' — Escalate WA'}
                          </span>
                        )}

                        {order.sla_breached && activeTab !== 'history' && (
                          <span
                            title={`No courier scan movement for ${order.hours_since_action || 24}h since your action`}
                            style={{
                              padding: '2px 8px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                              background: '#dc2626', color: '#fff',
                            }}
                          >
                            🔥 Courier SLA &gt;24h ({order.days_since_action || 1}d)
                          </span>
                        )}

                        {order.stuck_type === 'unpicked' && activeTab === 'stuck_parcels' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.amberBg, color: P.amber, border: `1px solid ${P.amberBorder}`,
                          }}>
                            🏷️ Unpicked (Booked)
                          </span>
                        )}

                        {order.postex_synced && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
                          }}>
                            ✅ PostEx Portal Synced
                          </span>
                        )}

                        <span style={{
                          padding: '3px 9px', borderRadius: 6, fontSize: '0.75rem', fontWeight: 700,
                          background: P.orangeBg, color: P.orange, border: `1px solid ${P.orangeBorder}`,
                        }}>
                          ⚠️ {latestStatus}
                        </span>

                        {(order.latest_scan_date || order.status_date) && (
                          <span
                            title="True latest courier scan timestamp"
                            style={{
                              padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 700,
                              background: P.purpleBg, color: P.purple, border: `1px solid ${P.purpleBorder}`,
                            }}
                          >
                            🕒 {formatOrderDate(order.latest_scan_date || order.status_date, true)}
                          </span>
                        )}

                        {order.days_stuck >= 2 && activeTab !== 'history' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`,
                          }}>
                            ⏳ Stuck {order.days_stuck}d
                          </span>
                        )}

                        {order.action_status === 'ignored' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`,
                          }}>
                            🚨 Courier Ignored ({order.days_since_action}d)
                          </span>
                        )}
                        {order.action_status === 'resolved' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
                          }}>
                            ✅ Delivered / Recovered
                          </span>
                        )}
                        {order.action_status === 'returned' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 800,
                            background: P.orangeBg, color: P.orange, border: `1px solid ${P.orangeBorder}`,
                          }}>
                            ↩️ Returned (RTO)
                          </span>
                        )}
                        {order.action_status === 'pending' && activeTab === 'history' && (
                          <span style={{
                            padding: '2px 7px', borderRadius: 6, fontSize: '0.7rem', fontWeight: 700,
                            background: P.skyBg, color: P.sky, border: `1px solid ${P.skyBorder}`,
                          }}>
                            ⏳ SLA Pending (&lt;24h)
                          </span>
                        )}
                      </div>

                      {/* Rider Contact Tag + Inline 1-Click Rider Quick Pills */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                        {order.rider_contact ? (
                          <>
                            <span style={{
                              fontSize: '0.71rem', fontWeight: 700, padding: '2px 7px', borderRadius: 6,
                              background: P.amberBg, color: P.amber, border: `1px solid ${P.amberBorder}`,
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                            }}>
                              👤 Rider: {order.rider_contact}
                              <button
                                type="button"
                                onClick={() => { setRiderModalOrder(order); setRiderInputContact(order.rider_contact || '') }}
                                style={{ background: 'none', border: 'none', color: P.amber, cursor: 'pointer', padding: 0, fontSize: '0.72rem' }}
                                title="Edit Rider Contact"
                              >
                                ✏️
                              </button>
                            </span>
                            <a
                              href={`tel:${order.rider_contact.replace(/\D/g, '')}`}
                              style={{
                                padding: '2px 6px', borderRadius: 6, fontSize: '0.68rem', fontWeight: 700,
                                background: P.amberBg, color: P.amber, border: `1px solid ${P.amberBorder}`, textDecoration: 'none',
                              }}
                              title="Call Rider directly"
                            >
                              📞 Rider
                            </a>
                            <button
                              type="button"
                              onClick={() => triggerRiderWhatsApp(order)}
                              style={{
                                padding: '2px 6px', borderRadius: 6, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer',
                                background: P.waBg, color: P.wa, border: `1px solid ${P.waBorder}`,
                              }}
                              title="WhatsApp Rider"
                            >
                              💬 WA Rider
                            </button>
                            <button
                              type="button"
                              onClick={() => triggerConnectCustomerRider(order)}
                              style={{
                                padding: '2px 6px', borderRadius: 6, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer',
                                background: P.skyBg, color: P.sky, border: `1px solid ${P.skyBorder}`,
                              }}
                              title="Send Rider info to Customer on WhatsApp"
                            >
                              📲 Connect
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => { setRiderModalOrder(order); setRiderInputContact('') }}
                            style={{
                              padding: '1px 7px', fontSize: '0.69rem', borderRadius: 6, cursor: 'pointer',
                              background: P.subtle, color: P.textMuted, border: `1px dashed ${P.borderStrong}`,
                            }}
                          >
                            + Rider
                          </button>
                        )}
                      </div>

                      {/* Clean Note Blocks */}
                      {order.notes && parseNoteBlocks(order.notes).length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                          {parseNoteBlocks(order.notes).map((noteSeg, idx) => (
                            <div
                              key={idx}
                              style={{
                                fontSize: '0.73rem', color: P.textSec, background: P.subtle,
                                border: `1px solid ${P.border}`, padding: '4px 8px', borderRadius: 7,
                                lineHeight: 1.4, wordBreak: 'break-word',
                              }}
                            >
                              📝 <span style={{ fontWeight: 600 }}>{noteSeg}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>

                    {/* Price Column */}
                    <td style={{ padding: '12px 12px', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 800, color: P.green, fontSize: '0.9rem' }}>
                        Rs {parseInt(order.price || 0).toLocaleString()}
                      </div>
                    </td>

                    {/* Direct 1-Click Quick Action Pills (Zero Hidden Steps) */}
                    <td style={{ padding: '12px 14px', verticalAlign: 'top', textAlign: 'right' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                        {/* Row 1: Primary 1-Click Actions (Reattempt · WA Alert/Verify · Direct Chat) */}
                        <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          {isRefusedRow ? (
                            <button
                              type="button"
                              onClick={() => openReattemptModal(order, 'Fake refusal attempt reported by customer. Customer confirmed ready to receive parcel.')}
                              style={{
                                padding: '5px 10px', borderRadius: 8, fontSize: '0.74rem', fontWeight: 800,
                                background: '#ea580c', color: '#fff', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
                              }}
                            >
                              🚨 Fake Refusal
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openReattemptModal(order, 'Customer verified & ready to receive parcel today')}
                              className="btn btn-primary"
                              style={{
                                padding: '5px 11px', borderRadius: 8, fontSize: '0.74rem', fontWeight: 800, whiteSpace: 'nowrap',
                              }}
                            >
                              ⚡ Reattempt
                            </button>
                          )}

                          {isRefusedRow ? (
                            <button
                              type="button"
                              onClick={() => triggerRefusalWhatsAppAlert(order)}
                              style={{
                                padding: '5px 9px', borderRadius: 8, fontSize: '0.73rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                                background: P.orangeBg, color: P.orange, border: `1px solid ${P.orangeBorder}`,
                              }}
                              title="Send Refusal Verification WhatsApp to Customer"
                            >
                              📱 WA Verify
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => triggerWhatsAppAlert(order)}
                              style={{
                                padding: '5px 9px', borderRadius: 8, fontSize: '0.73rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                                background: P.waBg, color: P.wa, border: `1px solid ${P.waBorder}`,
                              }}
                              title={waAlreadySent ? 'WA Alert already sent — click to re-send' : 'Send WhatsApp alert to customer'}
                            >
                              {waAlreadySent ? '✅ WA Sent' : '💬 WA Alert'}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => triggerViewChat(order)}
                            style={{
                              padding: '5px 9px', borderRadius: 8, fontSize: '0.73rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                              background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
                            }}
                            title="Open direct WhatsApp chat to view customer replies"
                          >
                            💬 Chat
                          </button>
                        </div>

                        {/* Row 2: 1-Click Operational Quick Pills (Journey · Group · Stuck/Escalate · Return · Call · Ignore · More) */}
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => openHistoryModal(order)}
                            style={{
                              padding: '4px 8px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                              background: P.brandBg, color: P.brand, border: `1px solid ${P.brandBorder}`, whiteSpace: 'nowrap',
                            }}
                            title="Live Courier Tracking Timeline & PostEx Portal Saved Advice"
                          >
                            📜 Journey
                          </button>

                          <button
                            type="button"
                            onClick={() => triggerGroupShare(order)}
                            style={{
                              padding: '4px 8px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                              background: P.skyBg, color: P.sky, border: `1px solid ${P.skyBorder}`, whiteSpace: 'nowrap',
                            }}
                            title="Share to Courier CS Support Group on WhatsApp"
                          >
                            👥 Group
                          </button>

                          {(order.action_status === 'ignored' || order.sla_breached) ? (
                            <button
                              type="button"
                              onClick={() => triggerEscalateShare(order)}
                              style={{
                                padding: '4px 8px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 800, cursor: 'pointer',
                                background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`, whiteSpace: 'nowrap',
                              }}
                              title="Send Urgent Area Manager Escalation on WhatsApp"
                            >
                              🔥 Escalate
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => triggerStuckShare(order)}
                              style={{
                                padding: '4px 8px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                                background: P.amberBg, color: P.amber, border: `1px solid ${P.amberBorder}`, whiteSpace: 'nowrap',
                              }}
                              title="Report Stuck Parcel on WhatsApp"
                            >
                              📦 Stuck
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => { setReturnModalOrder(order); setReturnReason('Customer refused delivery after confirmation call') }}
                            style={{
                              padding: '4px 8px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                              background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`, whiteSpace: 'nowrap',
                            }}
                            title="Request Return (PostEx Portal statusId: 1)"
                          >
                            ↩️ Return
                          </button>

                          {cleanTel && (
                            <a
                              href={`tel:${cleanTel}`}
                              style={{
                                padding: '4px 7px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700,
                                background: P.subtle, color: P.textSec, border: `1px solid ${P.border}`,
                                textDecoration: 'none', whiteSpace: 'nowrap',
                              }}
                              title={`Call ${order.customer_name || 'Customer'}: ${order.phone}`}
                            >
                              📞
                            </a>
                          )}

                          <button
                            type="button"
                            onClick={() => handleIgnore(order)}
                            style={{
                              padding: '4px 7px', borderRadius: 7, fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                              background: P.subtle, color: P.textMuted, border: `1px solid ${P.border}`,
                            }}
                            title="Hide / Ignore parcel from feed (restorable from Ignored drawer)"
                          >
                            🙈
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              if (actionMenu?.order?.id === order.id) setActionMenu(null)
                              else setActionMenu({ order, triggerEl: e.currentTarget })
                            }}
                            style={{
                              padding: '4px 7px', borderRadius: 7, fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer',
                              background: actionMenu?.order?.id === order.id ? P.brandBg : P.subtle,
                              color: actionMenu?.order?.id === order.id ? P.brand : P.textSec,
                              border: `1px solid ${actionMenu?.order?.id === order.id ? P.brandBorder : P.border}`,
                            }}
                            title="Extra options (Area Manager Escalation, Rider Contact, Copy Photo Card)"
                          >
                            ⋯
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Portal "More Actions" Menu */}
      {actionMenu && actionMenu.order && (
        <ActionMenuPortal
          order={actionMenu.order}
          triggerEl={actionMenu.triggerEl}
          onClose={() => setActionMenu(null)}
          P={P}
          actions={{
            onViewChat: triggerViewChat,
            onWaAlert: triggerWhatsAppAlert,
            onGroupShare: triggerGroupShare,
            onStuckShare: triggerStuckShare,
            onEscalate: triggerEscalateShare,
            onCopyPhoto: (o) => copyOrderPhotoCard(o, true),
            onRiderEdit: (o) => { setRiderModalOrder(o); setRiderInputContact(o.rider_contact || '') },
            onWaRider: triggerRiderWhatsApp,
            onConnectRider: triggerConnectCustomerRider,
            onRequestReturn: (o) => { setReturnModalOrder(o); setReturnReason('Customer refused delivery after confirmation call') },
            onIgnore: handleIgnore,
          }}
        />
      )}

      {/* ⚡ Smart Reattempt Modal (Single & Bulk + PostEx Live API + Allow Open Parcel + Contact Edit) */}
      {(reattemptModalOrder || bulkReattemptMode) && (
        <div
          onClick={() => { setReattemptModalOrder(null); setBulkReattemptMode(false) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.68)', backdropFilter: 'blur(4px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 540, padding: 22, boxShadow: P.shadow }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, color: P.text }}>
                  {bulkReattemptMode
                    ? `⚡ Bulk Reattempt (${selectedIds.size} Parcels)`
                    : `⚡ Reattempt Instruction — #${reattemptModalOrder.ref_number || reattemptModalOrder.id}`}
                </h3>
                {!bulkReattemptMode && reattemptModalOrder && (
                  <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: P.textMuted }}>
                    Tracking: <b style={{ color: P.text }}>{reattemptModalOrder.tracking_number}</b> · {reattemptModalOrder.customer_name} ({reattemptModalOrder.phone})
                  </p>
                )}
              </div>
              <button type="button" onClick={() => { setReattemptModalOrder(null); setBulkReattemptMode(false) }} className="btn btn-secondary btn-sm">✕</button>
            </div>

            {/* PostEx Portal Live Sync Indicator */}
            {(bulkReattemptMode || isPostExCourier(reattemptModalOrder)) && (
              <div style={{
                padding: '8px 12px', borderRadius: 10, marginBottom: 14, fontSize: '0.77rem', fontWeight: 700,
                background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
              }}>
                🔗 Live PostEx Integration: This instruction will be submitted directly to PostEx Merchant Portal (<code>save-shipper-advice · Reattempt</code>) AND synced to Shopify notes.
              </div>
            )}

            {/* 1-Click Quick Remark Presets */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 800, color: P.textMuted, textTransform: 'uppercase', marginBottom: 6 }}>
                ⚡ Quick Presets:
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {REATTEMPT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReattemptRemark(preset)}
                    style={{
                      padding: '4px 9px', borderRadius: 14, fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer',
                      background: reattemptRemark === preset ? P.brandBg : P.subtle,
                      color: reattemptRemark === preset ? P.brand : P.textSec,
                      border: `1px solid ${reattemptRemark === preset ? P.brandBorder : P.border}`,
                    }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Remarks Textarea */}
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 800, color: P.textSec, marginBottom: 5, textTransform: 'uppercase' }}>
                Courier Rider Remarks:
              </label>
              <textarea
                rows={3}
                value={reattemptRemark}
                onChange={e => setReattemptRemark(e.target.value)}
                placeholder="e.g. Call customer 15 min before delivery. Customer ready today."
                style={{
                  width: '100%', padding: 10, borderRadius: 10, background: P.subtle,
                  border: `1px solid ${P.borderStrong}`, color: P.text, fontSize: '0.86rem', boxSizing: 'border-box',
                }}
              />
            </div>

            {/* Working Allow Open Parcel Checkbox */}
            <label style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10,
              background: allowOpenParcel ? P.amberBg : P.subtle,
              border: `1px solid ${allowOpenParcel ? P.amberBorder : P.border}`,
              marginBottom: 12, cursor: 'pointer', fontSize: '0.82rem', fontWeight: 700, color: allowOpenParcel ? P.amber : P.textSec,
            }}>
              <input
                type="checkbox"
                checked={allowOpenParcel}
                onChange={e => setAllowOpenParcel(e.target.checked)}
                style={{ width: 16, height: 16, accentColor: '#d97706', cursor: 'pointer' }}
              />
              📦 Allow Open Parcel Check Before COD Payment (appends [Allow Open Parcel] to PostEx remarks)
            </label>

            {/* Optional Phone / Address Edit (Single Order Mode) */}
            {!bulkReattemptMode && reattemptModalOrder && (
              <div style={{ marginBottom: 16 }}>
                <button
                  type="button"
                  onClick={() => setShowContactEdit(v => !v)}
                  style={{
                    background: 'none', border: 'none', padding: 0, color: P.brand,
                    fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  {showContactEdit ? '▾ Hide Phone / Address Correction' : '▸ Update Customer Phone or Address (Optional)'}
                </button>
                {showContactEdit && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8, padding: 10, borderRadius: 10, background: P.subtle, border: `1px solid ${P.border}` }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: P.textMuted, marginBottom: 3 }}>Updated Phone</label>
                      <input
                        type="text"
                        value={editPhone}
                        onChange={e => setEditPhone(e.target.value)}
                        style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: `1px solid ${P.borderStrong}`, background: P.surface, color: P.text, fontSize: '0.82rem', boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: P.textMuted, marginBottom: 3 }}>Updated City</label>
                      <input
                        type="text"
                        value={editCity}
                        onChange={e => setEditCity(e.target.value)}
                        style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: `1px solid ${P.borderStrong}`, background: P.surface, color: P.text, fontSize: '0.82rem', boxSizing: 'border-box' }}
                      />
                    </div>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: P.textMuted, marginBottom: 3 }}>Updated Delivery Address</label>
                      <input
                        type="text"
                        value={editAddress}
                        onChange={e => setEditAddress(e.target.value)}
                        style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: `1px solid ${P.borderStrong}`, background: P.surface, color: P.text, fontSize: '0.82rem', boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => { setReattemptModalOrder(null); setBulkReattemptMode(false) }} className="btn btn-secondary">
                Cancel
              </button>
              <button type="button" onClick={handleReattemptSubmit} disabled={modalLoading} className="btn btn-primary" style={{ fontWeight: 800 }}>
                {modalLoading ? '⌛ Submitting...' : (bulkReattemptMode ? `⚡ Submit ${selectedIds.size} Reattempts →` : '⚡ Submit Reattempt →')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ↩️ Dedicated Return Request Modal */}
      {returnModalOrder && (
        <div
          onClick={() => setReturnModalOrder(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.68)', backdropFilter: 'blur(4px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.redBorder}`, borderRadius: 16, width: '100%', maxWidth: 480, padding: 22, boxShadow: P.shadow }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: P.red }}>
                  ↩️ Request Return (RTO) — #{returnModalOrder.ref_number || returnModalOrder.id}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: P.textMuted }}>
                  Tracking: <b style={{ color: P.text }}>{returnModalOrder.tracking_number}</b> · {returnModalOrder.customer_name}
                </p>
              </div>
              <button type="button" onClick={() => setReturnModalOrder(null)} className="btn btn-secondary btn-sm">✕</button>
            </div>

            {isPostExCourier(returnModalOrder) && (
              <div style={{
                padding: '8px 12px', borderRadius: 10, marginBottom: 12, fontSize: '0.76rem', fontWeight: 700,
                background: P.redBg, color: P.red, border: `1px solid ${P.redBorder}`,
              }}>
                🔗 Will submit Return Request directly to PostEx Portal (<code>save-shipper-advice · statusId: 1</code>).
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {RETURN_PRESETS.map(rp => (
                <button
                  key={rp}
                  type="button"
                  onClick={() => setReturnReason(rp)}
                  style={{
                    padding: '4px 9px', borderRadius: 14, fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer',
                    background: returnReason === rp ? P.redBg : P.subtle,
                    color: returnReason === rp ? P.red : P.textSec,
                    border: `1px solid ${returnReason === rp ? P.redBorder : P.border}`,
                  }}
                >
                  {rp}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              value={returnReason}
              onChange={e => setReturnReason(e.target.value)}
              placeholder="Reason for returning parcel to shipper..."
              style={{
                width: '100%', padding: 10, borderRadius: 10, background: P.subtle,
                border: `1px solid ${P.borderStrong}`, color: P.text, fontSize: '0.85rem', marginBottom: 16, boxSizing: 'border-box',
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setReturnModalOrder(null)} className="btn btn-secondary">Cancel</button>
              <button
                type="button"
                onClick={handleReturnConfirm}
                disabled={modalLoading}
                style={{
                  padding: '8px 16px', borderRadius: 9, border: 'none', cursor: 'pointer',
                  background: '#dc2626', color: '#fff', fontWeight: 800, fontSize: '0.84rem',
                }}
              >
                {modalLoading ? '⌛ Requesting...' : '↩️ Confirm Return Request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🙈 Ignored / Blacklisted Restore Modal */}
      {ignoredModalOpen && (
        <div
          onClick={() => setIgnoredModalOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.68)', backdropFilter: 'blur(4px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 680, padding: 22, boxShadow: P.shadow }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, borderBottom: `1px solid ${P.border}`, paddingBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, color: P.text }}>🙈 Ignored / Hidden Parcels</h3>
                <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: P.textMuted }}>
                  Restore any hidden parcel back into the live Shipper Advice feed with 1 click
                </p>
              </div>
              <button type="button" onClick={() => setIgnoredModalOpen(false)} className="btn btn-secondary btn-sm">✕</button>
            </div>

            <div style={{ maxHeight: '62vh', overflowY: 'auto' }}>
              {ignoredLoading ? (
                <div style={{ padding: 30, textAlign: 'center', color: P.textMuted }}>⌛ Loading ignored parcels...</div>
              ) : ignoredItems.length === 0 ? (
                <div style={{ padding: 36, textAlign: 'center', color: P.textMuted }}>✅ No ignored parcels for this store.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {ignoredItems.map((item, idx) => (
                    <div
                      key={item.key_val || idx}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap',
                        padding: '10px 14px', borderRadius: 10, background: P.subtle, border: `1px solid ${P.border}`,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 800, color: P.text, fontSize: '0.86rem' }}>
                          {item.ref_number ? `#${item.ref_number}` : item.key_val}
                          {item.tracking_number && <code style={{ marginLeft: 8, color: P.brand, fontSize: '0.78rem' }}>{item.tracking_number}</code>}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: P.textMuted, marginTop: 2 }}>
                          {item.customer_name || 'Unknown Customer'} {item.city ? `· ${item.city}` : ''} {item.courier ? `· ${item.courier}` : ''} {item.courier_status ? `· ${item.courier_status}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRestoreIgnored(item)}
                        style={{
                          padding: '6px 12px', borderRadius: 8, fontSize: '0.76rem', fontWeight: 800, cursor: 'pointer',
                          background: P.greenBg, color: P.green, border: `1px solid ${P.greenBorder}`,
                        }}
                      >
                        ↩️ Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Product Images Lightbox Modal */}
      {imageModalOrder && (
        <div
          onClick={() => setImageModalOrder(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.78)', backdropFilter: 'blur(6px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 700, padding: 22, boxShadow: P.shadow }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, color: P.text, fontSize: '1.1rem', fontWeight: 800 }}>
                🖼️ Product Images: Order #{imageModalOrder.ref_number || imageModalOrder.id}
              </h3>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button onClick={() => copyOrderPhotoCard(imageModalOrder, true)} className="btn btn-primary btn-sm" style={{ fontWeight: 700 }}>
                  📋 Copy Card (Ctrl+V)
                </button>
                <button onClick={() => setImageModalOrder(null)} className="btn btn-secondary btn-sm">✕</button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, maxHeight: '70vh', overflowY: 'auto' }}>
              {(imageModalOrder.line_items_parsed || []).map((item, idx) => (
                <div key={idx} style={{ background: P.subtle, padding: 12, borderRadius: 12, border: `1px solid ${P.border}`, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  {item.image ? (
                    <a href={item.image} target="_blank" rel="noopener noreferrer" style={{ width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', background: isDark ? 'rgba(0,0,0,0.25)' : '#fff', borderRadius: 8, padding: 6, marginBottom: 8 }}>
                      <img src={item.image} alt={item.title} style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain', borderRadius: 6 }} />
                    </a>
                  ) : (
                    <div style={{ width: '100%', height: 150, background: P.surface, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '2rem', marginBottom: 8 }}>🛍️</div>
                  )}
                  <div style={{ fontSize: '0.82rem', fontWeight: 700, color: P.text, marginBottom: 2 }}>{item.title || item.name}</div>
                  {(item.variant_title || item.variant) && (
                    <div style={{ fontSize: '0.74rem', color: P.brand, fontWeight: 600, marginBottom: 2 }}>
                      {item.variant_title || item.variant}
                    </div>
                  )}
                  <div style={{ fontSize: '0.74rem', color: P.textMuted }}>Qty: {item.quantity || 1}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 📜 Order Journey & PostEx Portal Shipper Advice Modal */}
      {historyModalOrder && (
        <div
          onClick={() => setHistoryModalOrder(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', backdropFilter: 'blur(6px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 680, padding: 22, boxShadow: P.shadow }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, borderBottom: `1px solid ${P.border}`, paddingBottom: 10 }}>
              <div>
                <h3 style={{ margin: '0 0 3px', color: P.text, fontSize: '1.14rem', fontWeight: 800 }}>
                  📜 Live Order Journey: #{historyModalOrder.ref_number || historyModalOrder.id}
                </h3>
                <div style={{ fontSize: '0.78rem', color: P.textMuted }}>
                  Tracking: <code style={{ color: P.brand, fontWeight: 700 }}>{historyModalOrder.tracking_number}</code> ({historyModalOrder.courier || 'PostEx'}) · <b>{historyModalOrder.customer_name}</b> ({historyModalOrder.phone})
                </div>
              </div>
              <button type="button" onClick={() => setHistoryModalOrder(null)} className="btn btn-secondary btn-sm">✕</button>
            </div>

            <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 4 }}>
              {/* Current Live Courier Status Card */}
              <div style={{ background: P.brandBg, border: `1px solid ${P.brandBorder}`, borderRadius: 12, padding: 12, marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: 800, color: P.brand, textTransform: 'uppercase' }}>
                    CURRENT LIVE COURIER STATUS (AUTO-SYNCED TO DB)
                  </span>
                  {historyModalOrder.delivery_status && (
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 8, background: P.surface, color: P.text, border: `1px solid ${P.border}` }}>
                      ERP: {historyModalOrder.delivery_status}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.94rem', fontWeight: 800, color: P.text }}>
                  {historyModalOrder.courier_status || historyModalOrder.delivery_status || 'In Transit'}
                </div>
                {historyModalOrder.notes && (
                  <div style={{ fontSize: '0.76rem', color: P.textSec, marginTop: 8, background: P.surface, padding: 8, borderRadius: 8, border: `1px solid ${P.border}`, wordBreak: 'break-word' }}>
                    <b>ERP Notes:</b> {historyModalOrder.notes}
                  </div>
                )}
              </div>

              {/* 🔗 PostEx Portal Saved Shipper Advice History */}
              {!liveHistoryLoading && postexAdviceHistory.length > 0 && (
                <div style={{ background: P.greenBg, border: `1px solid ${P.greenBorder}`, borderRadius: 12, padding: 12, marginBottom: 14 }}>
                  <div style={{ fontSize: '0.73rem', fontWeight: 800, color: P.green, textTransform: 'uppercase', marginBottom: 8 }}>
                    🔗 PostEx Portal Saved Shipper Advice ({postexAdviceHistory.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {postexAdviceHistory.map((pa, idx) => (
                      <div key={idx} style={{ background: P.surface, padding: '8px 10px', borderRadius: 8, border: `1px solid ${P.border}`, fontSize: '0.78rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: 700, color: P.text }}>
                          <span>{pa.remarks || pa.shipperAdvice || pa.advice || pa.status || 'Shipper Advice Recorded'}</span>
                          <span style={{ fontSize: '0.7rem', color: P.textMuted, whiteSpace: 'nowrap' }}>
                            {formatOrderDate(pa.remarksDate || pa.createdDate || pa.entryDate || pa.date || pa.updatedAt, false) || ''}
                          </span>
                        </div>
                        {(pa.statusName || pa.status || pa.username) && (
                          <div style={{ fontSize: '0.72rem', color: P.green, marginTop: 3, fontWeight: 700, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                            {(pa.statusName || pa.status) && <span>Action: {pa.statusName || pa.status}</span>}
                            {pa.username && <span style={{ color: P.textMuted }}>👤 {pa.username}</span>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live Courier Tracking Timeline */}
              {liveHistoryLoading ? (
                <div style={{ padding: '28px 0', textAlign: 'center', color: P.textMuted, fontSize: '0.88rem' }}>
                  ⏳ Live fetching courier tracking logs & PostEx Portal advice...
                </div>
              ) : liveHistory.length === 0 ? (
                <div style={{ padding: '20px 0', textAlign: 'center', color: P.textMuted, fontSize: '0.86rem' }}>
                  ℹ️ No granular tracking events returned by courier API for <b>{historyModalOrder.tracking_number}</b>.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', paddingLeft: 14 }}>
                  <div style={{ position: 'absolute', top: 10, bottom: 10, left: 4, width: 2, background: P.border }} />
                  {liveHistory.map((ev, i) => {
                    const titleText = ev.transactionStatusMessage || ev.statusMessage || ev.message || ev.transactionStatus || ev.status || ev.activity || 'Courier Scan'
                    const rawTime = ev.transactionStatusDate || ev.statusDate || ev.entryDate || ev.createdDate || ev.transactionDate || ev.dateTime || ev.date || ev.timestamp || ev.time || ev.createdAt || ev.updatedAt || ''
                    const timeText = rawTime ? formatOrderDate(rawTime, true) : 'Date N/A'
                    const descText = [ev.remarks, ev.comment, ev.city, ev.location].filter(Boolean).join(' • ')

                    return (
                      <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', position: 'relative' }}>
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: i === 0 ? P.brand : P.textMuted, marginTop: 5, flexShrink: 0, zIndex: 1 }} />
                        <div style={{ flex: 1, background: P.subtle, padding: '9px 12px', borderRadius: 10, border: `1px solid ${i === 0 ? P.brandBorder : P.border}` }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                            <span style={{ fontSize: '0.84rem', fontWeight: 700, color: P.text }}>{titleText}</span>
                            <span style={{ fontSize: '0.71rem', background: P.surface, padding: '2px 7px', borderRadius: 6, color: P.textMuted, fontWeight: 600, whiteSpace: 'nowrap', border: `1px solid ${P.border}` }}>
                              {timeText}
                            </span>
                          </div>
                          {descText && (
                            <div style={{ fontSize: '0.76rem', color: P.textSec, marginTop: 3 }}>{descText}</div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ⚙️ Complete 7-Tab Template Editor Modal */}
      {templateEditModalOpen && (
        <div
          onClick={() => setTemplateEditModalOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', backdropFilter: 'blur(6px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 820, padding: 22, boxShadow: P.shadow, maxHeight: '90vh', overflowY: 'auto' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, borderBottom: `1px solid ${P.border}`, paddingBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, color: P.text, fontSize: '1.18rem', fontWeight: 800 }}>📝 Edit All 7 Shipper Message Templates</h3>
                <p style={{ margin: '3px 0 0', color: P.textMuted, fontSize: '0.78rem' }}>
                  Customize WhatsApp templates for Customer Alert, Refusal Verification, CS Group, Stuck, Area Manager, and Rider Follow-ups.
                </p>
              </div>
              <button type="button" onClick={() => setTemplateEditModalOpen(false)} className="btn btn-secondary btn-sm">✕</button>
            </div>

            {/* All 7 Template Tabs */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
              {Object.entries(templateMap).map(([key, cfg]) => {
                const active = activeTemplateTab === key
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveTemplateTab(key)}
                    style={{
                      borderRadius: 10, fontWeight: 700, padding: '6px 11px', fontSize: '0.76rem', cursor: 'pointer',
                      border: `1px solid ${active ? P.brand : P.border}`,
                      background: active ? P.brand : P.subtle,
                      color: active ? '#fff' : P.textSec,
                    }}
                  >
                    {cfg.label}
                  </button>
                )
              })}
            </div>

            {/* Placeholder Chips */}
            <div style={{ marginBottom: 12, background: P.subtle, padding: 10, borderRadius: 10, border: `1px solid ${P.border}` }}>
              <div style={{ fontSize: '0.71rem', fontWeight: 800, color: P.brand, textTransform: 'uppercase', marginBottom: 6 }}>
                💡 Click to insert placeholder:
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {['{order_ref}', '{tracking}', '{courier}', '{customer_name}', '{phone}', '{city}', '{address}', '{price}', '{courier_status}', '{days_stuck}', '{days_since_action}', '{hours_since_action}', '{notes}', '{items}', '{rider_contact}'].map(chip => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => activeTemplateObj.setter(prev => `${prev} ${chip}`)}
                    style={{
                      fontSize: '0.7rem', fontFamily: 'monospace', padding: '2px 7px', borderRadius: 6,
                      background: P.purpleBg, color: P.purple, border: `1px solid ${P.purpleBorder}`,
                      cursor: 'pointer', fontWeight: 700,
                    }}
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </div>

            {/* Editor */}
            <div style={{ marginBottom: 12 }}>
              <textarea
                rows={7}
                value={activeTemplateObj.value}
                onChange={e => activeTemplateObj.setter(e.target.value)}
                style={{
                  width: '100%', padding: 12, borderRadius: 10, background: P.subtle,
                  border: `1px solid ${P.borderStrong}`, color: P.text, fontSize: '0.84rem',
                  fontFamily: 'monospace', lineHeight: 1.5, boxSizing: 'border-box',
                }}
              />
            </div>

            {/* Live Preview */}
            <div style={{ marginBottom: 16, background: P.subtle, padding: 12, borderRadius: 10, border: `1px solid ${P.greenBorder}` }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 800, color: P.green, textTransform: 'uppercase', marginBottom: 6 }}>
                👁️ Live Message Preview (#TR33353):
              </div>
              <div style={{ fontSize: '0.8rem', whiteSpace: 'pre-wrap', color: P.text, lineHeight: 1.45 }}>
                {applyTemplate(activeTemplateObj.value, {
                  ref_number: 'TR33353',
                  tracking_number: '24120050025611',
                  courier: 'PostEx',
                  customer_name: 'Hazrat Shah',
                  phone: '03072060150',
                  city: 'Karachi',
                  address: 'Flat #2, Block B, North Nazimabad, Karachi',
                  price: 2098,
                  latest_scan_status: 'Attempted - Customer Not Answering',
                  days_stuck: 4,
                  days_since_action: 2,
                  hours_since_action: 52,
                  notes: 'Customer verified ready',
                  product_titles: 'Multi ref Pro-active - 4XL / White (x1)',
                  rider_contact: 'Kashif (03001234567)',
                })}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <button type="button" onClick={handleResetTemplates} className="btn btn-secondary btn-sm" style={{ color: P.red }}>
                🔄 Reset All Defaults
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => setTemplateEditModalOpen(false)} className="btn btn-secondary">Cancel</button>
                <button type="button" onClick={handleSaveTemplates} className="btn btn-primary" style={{ fontWeight: 800 }}>💾 Save Templates</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 📱 Rider Contact Edit Modal */}
      {riderModalOrder && (
        <div
          onClick={() => setRiderModalOrder(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.68)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 20 }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: P.elevated, border: `1px solid ${P.borderStrong}`, borderRadius: 16, width: '100%', maxWidth: 440, padding: 22, boxShadow: P.shadow }}
          >
            <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800, color: P.text }}>
              📱 Rider Contact — #{riderModalOrder.ref_number || riderModalOrder.tracking_number}
            </h3>
            <p style={{ fontSize: '0.8rem', color: P.textMuted, margin: '6px 0 14px' }}>
              Enter Courier Rider Name & Phone Number (e.g. <i>Kashif - 03001234567</i>):
            </p>
            <input
              type="text"
              value={riderInputContact}
              onChange={e => setRiderInputContact(e.target.value)}
              placeholder="e.g. Kashif (03001234567)"
              style={{
                width: '100%', padding: '10px 12px', borderRadius: 10, border: `1px solid ${P.borderStrong}`,
                background: P.subtle, color: P.text, fontSize: '0.88rem', marginBottom: 18, boxSizing: 'border-box',
              }}
              autoFocus
            />
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setRiderModalOrder(null)} className="btn btn-secondary">Cancel</button>
              <button type="button" onClick={() => handleSaveRiderContact(riderModalOrder.id, riderInputContact)} className="btn btn-primary" style={{ fontWeight: 800 }}>
                💾 Save Rider Contact
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🏠 Customer Address Popover Portal */}
      {addressPortal && addressPortal.order && (
        <AddressPortalPopover
          order={addressPortal.order}
          triggerEl={addressPortal.triggerEl}
          isPinned={addressPortal.isPinned}
          onClose={() => setAddressPortal(null)}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) { clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null }
          }}
          onMouseLeave={() => {
            if (!addressPortal.isPinned) {
              hoverTimeoutRef.current = setTimeout(() => setAddressPortal(null), 180)
            }
          }}
          addToast={addToast}
          P={P}
        />
      )}
    </div>
  )
}
