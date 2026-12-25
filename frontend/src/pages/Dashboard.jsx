import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import ApiStatusBanner from '../components/ApiStatusBanner'
import useIsMobile from '../hooks/useIsMobile'

const RANGE_OPTIONS = [
  { id: 'today', label: 'Today' },
  { id: '7d',    label: '7 Days' },
  { id: '30d',   label: '30 Days' },
  { id: 'all',   label: 'All Time' },
]

function getPalette(isDark) {
  return isDark
    ? {
        danger:  { bar: '#ef4444', text: '#fca5a5', num: '#f87171', chipBg: 'rgba(239,68,68,0.2)',   chipText: '#fecaca', chipBorder: 'rgba(248,113,113,0.45)' },
        warn:    { bar: '#f59e0b', text: '#fcd34d', num: '#fbbf24', chipBg: 'rgba(245,158,11,0.2)',  chipText: '#fde68a', chipBorder: 'rgba(251,191,36,0.45)' },
        info:    { bar: '#6366f1', text: '#a5b4fc', num: '#818cf8', chipBg: 'rgba(99,102,241,0.2)',  chipText: '#c7d2fe', chipBorder: 'rgba(129,140,248,0.45)' },
        blue:    { bar: '#3b82f6', text: '#93c5fd', num: '#60a5fa', chipBg: 'rgba(59,130,246,0.2)',  chipText: '#bfdbfe', chipBorder: 'rgba(96,165,250,0.45)' },
        ok:      { bar: '#10b981', text: '#6ee7b7', num: '#34d399', chipBg: 'rgba(16,185,129,0.2)',  chipText: '#a7f3d0', chipBorder: 'rgba(52,211,153,0.45)' },
        neutral: { bar: '#64748b', text: '#cbd5e1', num: '#e2e8f0', chipBg: 'rgba(148,163,184,0.14)', chipText: '#e2e8f0', chipBorder: 'rgba(148,163,184,0.3)' },
        cardShadow: '0 2px 10px rgba(0,0,0,0.28)',
      }
    : {
        danger:  { bar: '#dc2626', text: '#991b1b', num: '#b91c1c', chipBg: '#fee2e2', chipText: '#991b1b', chipBorder: '#fca5a5' },
        warn:    { bar: '#d97706', text: '#92400e', num: '#b45309', chipBg: '#fef3c7', chipText: '#92400e', chipBorder: '#fcd34d' },
        info:    { bar: '#4f46e5', text: '#3730a3', num: '#4338ca', chipBg: '#e0e7ff', chipText: '#3730a3', chipBorder: '#a5b4fc' },
        blue:    { bar: '#2563eb', text: '#1e40af', num: '#1d4ed8', chipBg: '#dbeafe', chipText: '#1e40af', chipBorder: '#93c5fd' },
        ok:      { bar: '#059669', text: '#065f46', num: '#047857', chipBg: '#d1fae5', chipText: '#065f46', chipBorder: '#6ee7b7' },
        neutral: { bar: '#475569', text: '#334155', num: '#0f172a', chipBg: '#f1f5f9', chipText: '#1e293b', chipBorder: '#cbd5e1' },
        cardShadow: '0 2px 8px rgba(15,23,42,0.06)',
      }
}

export default function Dashboard() {
  const { activeStoreId, activeStore, addToast, user, theme } = useApp()
  const [data, setData] = useState(null)
  const [range, setRange] = useState('30d')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [watchTab, setWatchTab] = useState('sku_missing')
  const [confCustom, setConfCustom] = useState(null)
  const [confFrom, setConfFrom] = useState('')
  const [confTo, setConfTo] = useState('')
  const [confLoading, setConfLoading] = useState(false)
  const [showAllConfDays, setShowAllConfDays] = useState(false)
  const navigate = useNavigate()
  const isMobile = useIsMobile(820)
  const isAdmin = user?.role === 'admin'
  const isDark = theme === 'dark'
  const P = getPalette(isDark)

  const loadDashboard = useCallback(async (selectedRange = range, isManual = false) => {
    if (!activeStoreId) { setLoading(false); return }
    if (isManual) setRefreshing(true)
    else setLoading(true)
    try {
      const res = await fetch(`/api/stores/${activeStoreId}/ops-dashboard?range=${encodeURIComponent(selectedRange)}${isManual ? '&refresh=1' : ''}`)
      if (!res.ok) throw new Error('Failed to load operations dashboard')
      const json = await res.json()
      setData(json)
      if (isManual) addToast('✅ Operations Dashboard refreshed', 'success', 1800)
    } catch (err) {
      addToast(err.message || 'Failed to load dashboard', 'error')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [activeStoreId, range, addToast])

  useEffect(() => {
    setConfCustom(null)
    setConfFrom('')
    setConfTo('')
    setShowAllConfDays(false)
    loadDashboard(range, false)
  }, [activeStoreId, range])

  const loadCustomConfirmationRange = async () => {
    if (!activeStoreId || !confFrom || !confTo) {
      addToast('Please select both From and To dates', 'error', 2000)
      return
    }
    setConfLoading(true)
    try {
      const res = await fetch(`/api/stores/${activeStoreId}/confirmation-performance?start_date=${encodeURIComponent(confFrom)}&end_date=${encodeURIComponent(confTo)}`)
      if (!res.ok) throw new Error('Failed to load confirmation performance')
      const json = await res.json()
      setConfCustom(json)
      setShowAllConfDays(true)
    } catch (err) {
      addToast(err.message || 'Failed to load custom confirmation range', 'error')
    } finally {
      setConfLoading(false)
    }
  }

  const openSearch = (status, extra = {}) => {
    navigate('/search', {
      state: {
        fromDashboard: true,
        status: status || 'All Statuses',
        preset: extra.preset || 'All Time',
        customStart: extra.customStart || '',
        customEnd: extra.customEnd || '',
        keyword: extra.keyword || '',
        colFilters: extra.colFilters || {},
        csAgent: extra.csAgent || '',
      },
    })
  }

  if (!activeStoreId) {
    return (
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        minHeight: '60vh', gap: 16, textAlign: 'center',
      }}>
        <div style={{
          width: 76, height: 76, borderRadius: 22,
          background: P.info.chipBg, border: `1px solid ${P.info.chipBorder}`,
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '2.3rem',
        }}>🔌</div>
        <div>
          <h3 style={{ margin: '0 0 6px', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)' }}>No Store Connected</h3>
          <p style={{ margin: '0 0 18px', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>Connect your first Shopify store to monitor live operations</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/connect')}>
          Connect Store →
        </button>
      </div>
    )
  }

  const alerts = data?.alerts || {}
  const pulse = data?.todayPulse || {}
  const perf = data?.performance || {}
  const catalog = data?.catalog || {}
  const couriers = Array.isArray(data?.couriers) ? data.couriers : []
  const aging = Array.isArray(data?.aging) ? data.aging : []
  const csToday = data?.csToday || {}
  const isFrozen = Boolean(Number(data?.store?.is_frozen)) || String(activeStore?.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com'

  const getGreeting = () => {
    const h = new Date().getHours()
    if (h < 12) return 'Good morning'
    if (h < 17) return 'Good afternoon'
    return 'Good evening'
  }

  const rangeArgs = (range !== 'all' && data?.rangeStart && data?.rangeEnd)
    ? { preset: 'Custom Range', customStart: data.rangeStart, customEnd: data.rangeEnd }
    : { preset: 'All Time' }

  const confData = confCustom || data?.confirmationDaily || { days: [], totals: {}, windowStart: '', windowEnd: '' }
  const confDays = Array.isArray(confData.days) ? confData.days : []
  const confTotals = confData.totals || {}
  const confRangeArgs = (confData.windowStart && confData.windowEnd)
    ? { preset: 'Custom Range', customStart: confData.windowStart, customEnd: confData.windowEnd }
    : rangeArgs
  const visibleConfDays = showAllConfDays ? confDays : confDays.slice(0, 10)

  // ⚡ Today's Live Operational Pulse Bar (PKT — 100% 1-to-1 parity with Command Center)
  const pulseItems = [
    { id: 'new',       icon: '🆕', label: 'New Orders', val: pulse.new_orders || 0, tone: 'info',   onClick: () => openSearch('All Statuses', pulse.date ? { preset: 'Custom Range', customStart: pulse.date, customEnd: pulse.date } : { preset: 'Today' }) },
    { id: 'confirmed', icon: '✅', label: 'Confirmed',  val: pulse.confirmed || 0,  tone: 'blue',   onClick: () => openSearch('[CONFIRMED TODAY]') },
    { id: 'booked',    icon: '🏷️', label: 'Booked',     val: pulse.booked || 0,     tone: 'warn',   onClick: () => openSearch('[BOOKED TODAY]') },
    { id: 'delivered', icon: '📦', label: 'Delivered',  val: pulse.delivered || 0,  tone: 'ok',     onClick: () => openSearch('[DELIVERED TODAY]') },
    { id: 'restocked', icon: '♻️', label: 'Restocked',  val: pulse.restocked || 0,  tone: 'ok',     onClick: () => openSearch('[RESTOCKED TODAY]') },
    { id: 'cancelled', icon: '❌', label: 'Cancelled',  val: pulse.cancelled || 0,  tone: 'danger', onClick: () => openSearch('[CANCELLED TODAY]') },
  ]

  // 🚨 8 High-Contrast Operations & Risk Radar Cards (100% 1-to-1 Parity with Target Modules)
  const riskCards = [
    {
      id: 'missing_parcel',
      icon: '📦',
      title: 'Missing Parcels (Not Restocked)',
      primary: alerts.missing_parcels || 0,
      primaryLabel: alerts.missing_parcels_cost > 0
        ? `Returned by courier · Rs ${Number(alerts.missing_parcels_cost).toLocaleString()} stock at risk`
        : 'Returned by courier · Not scanned Return Received',
      tone: (alerts.missing_parcels_7d || 0) > 0 ? 'danger' : ((alerts.missing_parcels || 0) > 0 ? 'warn' : 'ok'),
      onClick: () => openSearch('Returned'),
      chips: [
        { label: `Aged ≥7d Claim Risk: ${alerts.missing_parcels_7d || 0}`, tone: (alerts.missing_parcels_7d || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[MISSING PARCEL 7D]') },
        { label: `Scan Restock →`, tone: 'blue', onClick: () => navigate('/returns?tab=queue&days=all') },
      ],
    },
    {
      id: 'stuck_parcel',
      icon: '⏳',
      title: 'Stuck Parcels (>48h)',
      primary: alerts.stuck_parcels || 0,
      primaryLabel: 'In transit with no scan > 48h',
      tone: (alerts.stuck_parcels || 0) > 0 || (alerts.watchdog_fraud || 0) > 0 ? 'danger' : 'ok',
      onClick: () => openSearch('[STUCK PIPELINE]'),
      chips: [
        { label: `Shipper Advice: ${alerts.shipper_advice_needed || 0}`, tone: (alerts.shipper_advice_needed || 0) > 0 ? 'warn' : 'neutral', onClick: () => navigate('/advice?tab=advice_required') },
        ...((alerts.awaiting_customer_reply || 0) > 0
          ? [{ label: `Awaiting Reply: ${alerts.awaiting_customer_reply}`, tone: 'blue', onClick: () => navigate('/advice?tab=awaiting_customer') }]
          : []),
        ...((alerts.refused_verification || 0) > 0
          ? [{ label: `Refused: ${alerts.refused_verification}`, tone: 'danger', onClick: () => navigate('/advice?tab=refused_verification') }]
          : []),
        ...((alerts.advice_stuck_parcels || 0) > 0
          ? [{ label: `Stuck Radar: ${alerts.advice_stuck_parcels}`, tone: 'warn', onClick: () => navigate('/advice?tab=stuck_parcels') }]
          : []),
        { label: `Watchdog Fake: ${alerts.watchdog_fraud || 0}`, tone: (alerts.watchdog_fraud || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[WATCHDOG FRAUD]') },
      ],
    },
    {
      id: 'replacements',
      icon: '🔁',
      title: 'Replacements',
      primary: alerts.open_replacements || 0,
      primaryLabel: 'Open replacement orders',
      tone: (alerts.overdue_replacements || 0) > 0 ? 'danger' : ((alerts.open_replacements || 0) > 0 ? 'warn' : 'ok'),
      onClick: () => openSearch('[REPLACEMENT ONLY]'),
      chips: [
        { label: `Overdue ≥7d: ${alerts.overdue_replacements || 0}`, tone: (alerts.overdue_replacements || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[OVERDUE REPLACEMENT]') },
      ],
    },
    {
      id: 'payment_delay',
      icon: '💸',
      title: 'Payment Delay (COD)',
      primary: alerts.unpaid_delivered_count || 0,
      primaryLabel: alerts.unpaid_delivered_amount > 0
        ? `Rs ${Number(alerts.unpaid_delivered_amount).toLocaleString()} delivered unpaid`
        : 'Delivered COD unpaid',
      tone: (alerts.overdue_payout_10d || 0) > 0 ? 'danger' : ((alerts.unpaid_delivered_count || 0) > 0 ? 'warn' : 'ok'),
      onClick: () => openSearch('[UNPAID DELIVERED]'),
      chips: [
        { label: `Overdue >10d: ${alerts.overdue_payout_10d || 0}`, tone: (alerts.overdue_payout_10d || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[OVERDUE PAYOUT]') },
        { label: `Advance Verify: ${alerts.advance_verify_pending || 0}`, tone: (alerts.advance_verify_pending || 0) > 0 ? 'warn' : 'neutral', onClick: () => openSearch('[ADVANCE VERIFY]') },
        { label: `Missing Fee: ${alerts.missing_courier_charges || 0}`, tone: (alerts.missing_courier_charges || 0) > 0 ? 'warn' : 'neutral', onClick: () => openSearch('[AUDIT: MISSING CHARGES]') },
      ],
    },
    {
      id: 'po_missing',
      icon: '📒',
      title: 'PO Missing & Open POs',
      primary: catalog.po_missing_skus || 0,
      primaryLabel: 'In-stock SKUs without any PO',
      tone: (catalog.po_missing_skus || 0) > 0 ? 'warn' : 'ok',
      onClick: () => navigate('/po-ledger?tab=inventory&invFilter=po_missing'),
      chips: [
        { label: `Open POs: ${catalog.open_pos || 0}`, tone: (catalog.open_pos || 0) > 0 ? 'blue' : 'neutral', onClick: () => navigate('/po-ledger?tab=pos&poStatus=open') },
        { label: `Draft POs: ${catalog.draft_pos || 0}`, tone: (catalog.draft_pos || 0) > 0 ? 'warn' : 'neutral', onClick: () => navigate('/po-ledger?tab=pos&poStatus=draft') },
      ],
    },
    {
      id: 'continue_selling',
      icon: '♾️',
      title: 'Continue Selling Risk',
      primary: catalog.continue_selling_zero || 0,
      primaryLabel: 'Selling at ≤ 0 stock (oversell risk)',
      tone: (catalog.continue_selling_zero || 0) > 0 ? 'danger' : 'ok',
      onClick: () => navigate('/costing?tab=continue_selling&status=active&stock=zero_or_neg'),
      chips: [
        { label: `All Continue SKUs: ${catalog.continue_selling_total || 0}`, tone: 'neutral', onClick: () => navigate('/costing?tab=continue_selling&status=active') },
        { label: `Negative Stock: ${catalog.negative_stock || 0}`, tone: (catalog.negative_stock || 0) > 0 ? 'danger' : 'neutral', onClick: () => navigate('/costing?tab=catalog&status=active&stock=negative') },
      ],
    },
    {
      id: 'sku_missing',
      icon: '🆔',
      title: 'SKU & Cost Gaps',
      primary: catalog.sku_missing || 0,
      primaryLabel: 'Active variants missing SKU',
      tone: (catalog.sku_missing || 0) > 0 || (alerts.zero_cost_orders || 0) > 0 ? 'danger' : 'ok',
      onClick: () => navigate('/costing?tab=sku_checker&sku_sub=missing&status=active'),
      chips: [
        { label: `0-Cost Orders: ${alerts.zero_cost_orders || 0}`, tone: (alerts.zero_cost_orders || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[MISSING COST]') },
        { label: `0-Cost SKUs: ${catalog.zero_cost_catalog || 0}`, tone: (catalog.zero_cost_catalog || 0) > 0 ? 'warn' : 'neutral', onClick: () => navigate('/costing?tab=catalog&status=active&zero_cost=1') },
        { label: `Price Drift: ${catalog.price_drift || 0}`, tone: (catalog.price_drift || 0) > 0 ? 'warn' : 'neutral', onClick: () => navigate('/costing?tab=drift&status=active') },
      ],
    },
    {
      id: 'dispatch_queue',
      icon: '🚀',
      title: 'Dispatch & Booking Queue',
      primary: alerts.ready_to_book || 0,
      primaryLabel: 'Confirmed · Ready to book now',
      tone: (alerts.unbooked_no_tracking || 0) > 0 || (alerts.unfulfilled_tracked || 0) > 0 ? 'info' : 'ok',
      onClick: () => openSearch('[READY TO BOOK]'),
      chips: [
        { label: `Unbooked / No Track: ${alerts.unbooked_no_tracking || 0}`, tone: (alerts.unbooked_no_tracking || 0) > 0 ? 'warn' : 'neutral', onClick: () => openSearch('[UNBOOKED]') },
        { label: `Unfulfilled Tracked: ${alerts.unfulfilled_tracked || 0}`, tone: (alerts.unfulfilled_tracked || 0) > 0 ? 'danger' : 'neutral', onClick: () => openSearch('[UNFULFILLED TRACKED]') },
      ],
    },
  ]

  const activeRiskAreas = riskCards.filter(c => c.tone === 'danger' || c.tone === 'warn').length

  const watchItems = watchTab === 'sku_missing'
    ? (catalog.samples?.sku_missing || [])
    : watchTab === 'continue_selling'
      ? (catalog.samples?.continue_selling || [])
      : (catalog.samples?.po_missing || [])

  const quickLinks = [
    { href: '/search', icon: '🔍', label: 'Command Center', desc: 'Bulk confirm, Power Dialer & courier booking', accent: P.info.bar, show: true },
    { href: '/advice', icon: '🧠', label: 'Shipper Advice', desc: 'Resolve attempted / refused / stuck parcels', accent: P.warn.bar, show: true },
    { href: '/returns', icon: '↩️', label: 'Unified Returns', desc: 'Scan & restock missing returned parcels', accent: P.danger.bar, show: true },
    { href: '/costing', icon: '🛡️', label: 'Costing & SKU Watchdog', desc: 'Fix missing SKUs, 0-cost items & price drift', accent: '#7c3aed', show: isAdmin },
    { href: '/po-ledger', icon: '📒', label: 'PO & Inventory Ledger', desc: 'Create missing POs & track stock ledger', accent: P.blue.bar, show: isAdmin },
    { href: '/payout-reconciler', icon: '💸', label: 'Payout Reconciler', desc: 'Reconcile delayed COD courier settlements', accent: P.ok.bar, show: isAdmin },
  ].filter(q => q.show)

  const panelStyle = {
    background: 'var(--bg-surface)',
    border: '1px solid var(--border-bright)',
    borderRadius: 14,
    overflow: 'hidden',
    boxShadow: P.cardShadow,
  }

  const panelHeaderStyle = {
    padding: '12px 16px',
    borderBottom: '1px solid var(--border)',
    background: 'var(--bg-elevated)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  }

  return (
    <div style={{ maxWidth: 1460, width: '100%', margin: '0 auto', paddingBottom: 28 }}>
      <ApiStatusBanner />

      {/* ─── Header Bar ─── */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'center',
        flexDirection: isMobile ? 'column' : 'row',
        flexWrap: 'wrap', gap: isMobile ? 10 : 12, marginBottom: 14,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 10 : 12 }}>
          <div style={{
            width: isMobile ? 38 : 42, height: isMobile ? 38 : 42, borderRadius: 11, flexShrink: 0,
            background: P.info.chipBg, border: `1px solid ${P.info.chipBorder}`,
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: isMobile ? '1.1rem' : '1.25rem',
          }}>⚡</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: isMobile ? '1.05rem' : '1.3rem', fontWeight: 900, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>
                {getGreeting()}{user?.name ? `, ${user.name.split(' ')[0]}` : ''}{isMobile ? '' : ' · Operations Cockpit'}
              </h2>
              {isFrozen ? (
                <span style={{
                  fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
                  background: P.blue.chipBg, color: P.blue.chipText, border: `1px solid ${P.blue.chipBorder}`,
                }}>❄️ Frozen</span>
              ) : (
                <span style={{
                  fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
                  background: activeRiskAreas > 0 ? P.danger.chipBg : P.ok.chipBg,
                  color: activeRiskAreas > 0 ? P.danger.chipText : P.ok.chipText,
                  border: `1px solid ${activeRiskAreas > 0 ? P.danger.chipBorder : P.ok.chipBorder}`,
                }}>
                  {activeRiskAreas > 0 ? `🚨 ${activeRiskAreas} Risk${activeRiskAreas > 1 ? 's' : ''}` : '✅ All Clear'}
                </span>
              )}
            </div>
            <p style={{ margin: '2px 0 0', fontSize: isMobile ? '0.72rem' : '0.78rem', fontWeight: 500, color: 'var(--text-secondary)' }}>
              {activeStore?.store_name || activeStore?.shop_domain} · {new Date().toLocaleDateString('en-PK', { weekday: isMobile ? 'short' : 'long', day: 'numeric', month: isMobile ? 'short' : 'long' })}
              {!isMobile && data?.store?.last_synced_at ? ` · Last sync: ${String(data.store.last_synced_at).slice(0, 16)}` : ''}
            </p>
          </div>
        </div>

        {/* Range Switcher + Refresh */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: isMobile ? 'nowrap' : 'wrap', width: isMobile ? '100%' : 'auto' }}>
          <div style={{
            display: isMobile ? 'grid' : 'inline-flex',
            gridTemplateColumns: isMobile ? 'repeat(4, 1fr)' : undefined,
            flex: isMobile ? 1 : undefined,
            gap: 3, padding: 3, borderRadius: 10,
            background: 'var(--bg-surface)', border: '1px solid var(--border-bright)',
          }}>
            {RANGE_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                style={{
                  padding: isMobile ? '7px 4px' : '5px 12px', borderRadius: 7, border: 'none', cursor: 'pointer',
                  fontSize: isMobile ? '0.72rem' : '0.76rem', fontWeight: 800,
                  background: range === opt.id ? 'var(--brand)' : 'transparent',
                  color: range === opt.id ? '#fff' : 'var(--text-primary)',
                  transition: 'all 0.15s',
                  whiteSpace: 'nowrap',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => loadDashboard(range, true)}
            className="btn btn-secondary btn-sm"
            style={{ height: isMobile ? 36 : 34, padding: isMobile ? '0 10px' : undefined, fontWeight: 800, color: 'var(--text-primary)', flexShrink: 0 }}
            title="Refresh Operations Dashboard"
          >
            {refreshing ? '⏳' : isMobile ? '🔄' : '🔄 Refresh'}
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '70px 0', gap: 12 }}>
          <div style={{ width: 38, height: 38, border: '3px solid rgba(99,102,241,0.25)', borderTopColor: 'var(--brand)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
          <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Scanning live parcels, inventory, POs &amp; payouts...</div>
        </div>
      ) : (
        <>
          {/* ─── ⚡ TODAY'S LIVE OPERATIONAL PULSE BAR (PKT) ─── */}
          <div style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-bright)',
            borderLeft: `4px solid var(--brand)`,
            borderRadius: 14,
            padding: '12px 16px',
            marginBottom: 18,
            boxShadow: P.cardShadow,
          }}>
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              flexWrap: 'wrap', gap: 8, marginBottom: 10,
            }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 900, color: 'var(--text-primary)', letterSpacing: '0.02em' }}>
                ⚡ TODAY&apos;S LIVE OPERATIONAL PULSE (PKT · {pulse.date || new Date().toISOString().slice(0, 10)})
              </span>
              <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Click any counter to view today&apos;s orders
              </span>
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: isMobile ? 8 : 10,
            }}>
              {pulseItems.map(item => {
                const pal = P[item.tone] || P.neutral
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                      padding: '10px 13px', borderRadius: 11, cursor: 'pointer', textAlign: 'left',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-bright)',
                      borderTop: `3px solid ${pal.bar}`,
                      transition: 'transform 0.14s, box-shadow 0.14s',
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.transform = 'translateY(-1px)'
                      e.currentTarget.style.boxShadow = P.cardShadow
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.transform = 'none'
                      e.currentTarget.style.boxShadow = 'none'
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                        {item.label}
                      </div>
                      <div className="tabular-nums" style={{ fontSize: '1.45rem', fontWeight: 900, color: pal.num, lineHeight: 1.15, marginTop: 2 }}>
                        {item.val.toLocaleString()}
                      </div>
                    </div>
                    <span style={{
                      width: 32, height: 32, borderRadius: 9, flexShrink: 0,
                      background: pal.chipBg, border: `1px solid ${pal.chipBorder}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem',
                    }}>
                      {item.icon}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* ─── SECTION 1: LIVE OPERATIONS & RISK RADAR (8 High-Contrast Cards) ─── */}
          <div style={{ marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 900, color: 'var(--text-primary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              🚨 Live Operations &amp; Risk Radar (Real-Time Backlog)
            </span>
            <span style={{ fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Click any card or pill to take action
            </span>
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(295px, 1fr))',
            gap: isMobile ? 10 : 12,
            marginBottom: 20,
          }}>
            {riskCards.map(card => {
              const pal = P[card.tone] || P.ok
              return (
                <div
                  key={card.id}
                  onClick={card.onClick}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-bright)',
                    borderLeft: `4px solid ${pal.bar}`,
                    borderRadius: 13,
                    padding: '15px 16px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 11,
                    boxShadow: P.cardShadow,
                    transition: 'transform 0.14s ease, box-shadow 0.14s ease',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.transform = 'translateY(-2px)'
                    e.currentTarget.style.boxShadow = isDark ? '0 8px 24px rgba(0,0,0,0.45)' : '0 8px 22px rgba(15,23,42,0.11)'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.transform = 'none'
                    e.currentTarget.style.boxShadow = P.cardShadow
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '0.01em' }}>
                        {card.icon} {card.title}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                        <span className="tabular-nums" style={{ fontSize: '1.85rem', fontWeight: 900, lineHeight: 1, color: pal.num }}>
                          {Number(card.primary).toLocaleString()}
                        </span>
                        <span style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                          {card.primaryLabel}
                        </span>
                      </div>
                    </div>
                    <span style={{
                      fontSize: '0.71rem', fontWeight: 800, padding: '3px 9px', borderRadius: 99,
                      background: pal.chipBg, color: pal.chipText, border: `1px solid ${pal.chipBorder}`,
                      whiteSpace: 'nowrap', flexShrink: 0,
                    }}>
                      {card.tone === 'ok' ? '✓ Clear' : 'Fix →'}
                    </span>
                  </div>

                  {/* Crisp High-Contrast Actionable Sub-Chips */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {card.chips.map((ch, idx) => {
                      const cp = P[ch.tone] || P.neutral
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={e => { e.stopPropagation(); ch.onClick() }}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 7,
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            border: `1px solid ${cp.chipBorder}`,
                            background: cp.chipBg,
                            color: cp.chipText,
                          }}
                        >
                          {ch.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>

          {/* ─── SECTION 2: FULFILLMENT PERFORMANCE + BACKLOG AGING & CS CALLS ─── */}
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(380px, 1fr))', gap: isMobile ? 12 : 14, marginBottom: 18 }}>

            {/* Fulfillment Pipeline & Delivery Performance */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                  📊 Fulfillment &amp; Delivery Performance ({RANGE_OPTIONS.find(r => r.id === range)?.label})
                </span>
                <button
                  type="button"
                  onClick={() => openSearch('All Statuses', rangeArgs)}
                  title="View all orders in this date range"
                  style={{
                    fontSize: '0.74rem', fontWeight: 800, padding: '3px 10px', borderRadius: 99, cursor: 'pointer',
                    background: P.info.chipBg, color: P.info.chipText, border: `1px solid ${P.info.chipBorder}`,
                  }}
                >
                  {(perf.total_orders || 0).toLocaleString()} Orders →
                </button>
              </div>

              <div style={{ padding: isMobile ? '12px' : '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, 1fr)', gap: 8 }}>
                  {[
                    { label: 'Pending',    val: perf.pending || 0,    pal: P.info,    onClick: () => openSearch('Pending', rangeArgs) },
                    { label: 'Booked',     val: perf.booked || 0,     pal: P.blue,    onClick: () => openSearch('Booked', rangeArgs) },
                    { label: 'In Transit', val: perf.in_transit || 0, pal: P.warn,    onClick: () => openSearch('[IN TRANSIT]', rangeArgs) },
                    { label: 'Delivered',  val: perf.delivered || 0,  pal: P.ok,      onClick: () => openSearch('Delivered', rangeArgs) },
                    { label: 'Returned',   val: perf.returned || 0,   pal: P.danger,  onClick: () => openSearch('[RETURNED]', rangeArgs) },
                    { label: 'Cancelled',  val: perf.cancelled || 0,  pal: P.neutral, onClick: () => openSearch('[CANCELLED ALL]', rangeArgs) },
                  ].map(m => (
                    <button
                      key={m.label}
                      type="button"
                      onClick={m.onClick}
                      style={{
                        textAlign: 'left', padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-bright)',
                        borderLeft: `3px solid ${m.pal.bar}`,
                        transition: 'transform 0.14s, box-shadow 0.14s',
                      }}
                      onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)'; e.currentTarget.style.boxShadow = P.cardShadow }}
                      onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none' }}
                    >
                      <div style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>{m.label}</div>
                      <div className="tabular-nums" style={{ fontSize: '1.25rem', fontWeight: 900, color: m.pal.num, marginTop: 2 }}>{m.val.toLocaleString()}</div>
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <StatBar icon="✅" label="Delivery Rate (of concluded)" value={perf.delivery_rate || 0} color={P.ok.bar} textColor={P.ok.num} onClick={() => openSearch('Delivered', rangeArgs)} />
                  <StatBar icon="↩️" label="RTO Rate (of concluded)" value={perf.rto_rate || 0} color={P.danger.bar} textColor={P.danger.num} onClick={() => openSearch('[RETURNED]', rangeArgs)} />
                  <StatBar icon="🚫" label="Cancellation Rate (of total)" value={perf.cancel_rate || 0} color={P.neutral.bar} textColor={P.neutral.num} onClick={() => openSearch('[CANCELLED ALL]', rangeArgs)} />
                </div>
              </div>
            </div>

            {/* Pending Backlog Aging + CS Power Dialer Today */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                  ⏱️ Unbooked Backlog Aging &amp; Today&apos;s CS Calls
                </span>
                <button
                  type="button"
                  onClick={() => openSearch('[UNBOOKED]')}
                  style={{
                    padding: '4px 10px', borderRadius: 8, cursor: 'pointer',
                    background: P.info.chipBg, color: P.info.chipText, border: `1px solid ${P.info.chipBorder}`,
                    fontSize: '0.73rem', fontWeight: 800,
                  }}
                >
                  Open Unbooked Queue ({alerts.unbooked_no_tracking || 0}) →
                </button>
              </div>

              <div style={{ padding: isMobile ? '12px' : '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <div style={{ fontSize: '0.73rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', marginBottom: 8 }}>
                    Unbooked Orders Age Breakdown (Click any bucket)
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3, minmax(0, 1fr))' : 'repeat(5, 1fr)', gap: 7 }}>
                    {aging.map(b => {
                      const pal = b.count === 0 ? P.neutral : (b.tone === 'danger' ? P.danger : (b.tone === 'warn' ? P.warn : P.ok))
                      return (
                        <button
                          key={b.label}
                          type="button"
                          onClick={() => openSearch('[UNBOOKED]', {
                            preset: 'Custom Range',
                            customStart: b.startDate || '',
                            customEnd: b.endDate || '',
                          })}
                          style={{
                            padding: '10px 6px', borderRadius: 10, cursor: 'pointer', textAlign: 'center',
                            background: b.count > 0 && b.tone === 'danger' ? pal.chipBg : 'var(--bg-elevated)',
                            border: `1px solid ${b.count > 0 ? pal.chipBorder : 'var(--border-bright)'}`,
                            transition: 'transform 0.14s',
                          }}
                          onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)' }}
                          onMouseLeave={e => { e.currentTarget.style.transform = 'none' }}
                        >
                          <div className="tabular-nums" style={{ fontSize: '1.2rem', fontWeight: 900, color: pal.num }}>{b.count}</div>
                          <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-secondary)', marginTop: 2 }}>{b.label}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* CS Power Dialer Today Scorecard (100% Clickable) */}
                <div style={{
                  padding: '13px 14px', borderRadius: 12,
                  background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      📞 CS Calling Performance (Today PKT)
                    </span>
                    <button
                      type="button"
                      onClick={() => openSearch('[CS CONFIRMED TODAY]')}
                      style={{
                        fontSize: '0.73rem', fontWeight: 800, padding: '2px 9px', borderRadius: 99, cursor: 'pointer',
                        background: P.ok.chipBg, color: P.ok.chipText, border: `1px solid ${P.ok.chipBorder}`,
                      }}
                    >
                      {csToday.confirm_rate || 0}% Confirm Rate
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3, minmax(0, 1fr))' : 'repeat(5, 1fr)', gap: 6, textAlign: 'center' }}>
                    {[
                      { l: 'Dialed',    v: csToday.total_calls || 0, c: 'var(--text-primary)', mode: '[CS CALLED TODAY]' },
                      { l: 'Confirmed', v: csToday.confirmed || 0,   c: P.ok.num,              mode: '[CS CONFIRMED TODAY]' },
                      { l: 'No Ans',    v: csToday.no_answer || 0,   c: P.warn.num,            mode: '[CS NO ANSWER TODAY]' },
                      { l: 'Callback',  v: csToday.callback || 0,    c: P.blue.num,            mode: '[CS CALLBACK TODAY]' },
                      { l: 'Cancel',    v: csToday.cancelled || 0,   c: P.danger.num,          mode: '[CS CANCELLED TODAY]' },
                    ].map(x => (
                      <button
                        key={x.l}
                        type="button"
                        onClick={() => openSearch(x.mode)}
                        style={{
                          padding: '7px 4px', borderRadius: 8, cursor: 'pointer',
                          background: 'var(--bg-surface)', border: '1px solid var(--border-bright)',
                          transition: 'transform 0.14s',
                        }}
                        onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)' }}
                        onMouseLeave={e => { e.currentTarget.style.transform = 'none' }}
                      >
                        <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: x.c }}>{x.v}</div>
                        <div style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--text-secondary)' }}>{x.l}</div>
                      </button>
                    ))}
                  </div>
                  {Array.isArray(csToday.agents) && csToday.agents.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                      {csToday.agents.map(a => (
                        <button
                          key={a.agent_name}
                          type="button"
                          onClick={() => openSearch('[CS CALLED TODAY]', { csAgent: a.agent_name })}
                          style={{
                            fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 99, cursor: 'pointer',
                            background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', color: 'var(--text-primary)',
                          }}
                        >
                          👤 {a.agent_name}: <strong>{a.total}</strong> orders ({a.confirmed} ✓) →
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ─── SECTION 2.5: DAY-WISE INBOUND & CS CONFIRMATION PERFORMANCE (100% CLICKABLE) ─── */}
          <div style={{ ...panelStyle, marginBottom: 18 }}>
            <div style={{ ...panelHeaderStyle, flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                  📅 Day-Wise Confirmation Performance (Inbound vs CS)
                </span>
                <span style={{
                  fontSize: '0.71rem', fontWeight: 800, padding: '2px 9px', borderRadius: 99,
                  background: P.info.chipBg, color: P.info.chipText, border: `1px solid ${P.info.chipBorder}`,
                }}>
                  {confCustom
                    ? `${confData.windowStart} → ${confData.windowEnd}`
                    : (range === 'all' ? 'Last 60 Days' : (RANGE_OPTIONS.find(r => r.id === range)?.label || '30 Days'))}
                </span>
              </div>

              {/* Inline Custom Date Window Picker */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <input
                  type="date"
                  value={confFrom || confData.windowStart || ''}
                  onChange={e => setConfFrom(e.target.value)}
                  aria-label="Confirmation performance start date"
                  style={{
                    height: 29, padding: '0 8px', borderRadius: 7, fontSize: '0.73rem', fontWeight: 700,
                    background: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-bright)',
                  }}
                />
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>→</span>
                <input
                  type="date"
                  value={confTo || confData.windowEnd || ''}
                  onChange={e => setConfTo(e.target.value)}
                  aria-label="Confirmation performance end date"
                  style={{
                    height: 29, padding: '0 8px', borderRadius: 7, fontSize: '0.73rem', fontWeight: 700,
                    background: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-bright)',
                  }}
                />
                <button
                  type="button"
                  disabled={confLoading}
                  onClick={loadCustomConfirmationRange}
                  style={{
                    height: 29, padding: '0 10px', borderRadius: 7, border: `1px solid ${P.info.chipBorder}`,
                    background: P.info.chipBg, color: P.info.chipText, fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer',
                  }}
                >
                  {confLoading ? '⏳...' : '🔍 Filter'}
                </button>
                {confCustom && (
                  <button
                    type="button"
                    onClick={() => { setConfCustom(null); setConfFrom(''); setConfTo(''); setShowAllConfDays(false) }}
                    style={{
                      height: 29, padding: '0 9px', borderRadius: 7, border: '1px solid var(--border-bright)',
                      background: 'var(--bg-surface)', color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    ✕ Reset
                  </button>
                )}
              </div>
            </div>

            {/* Summary KPI Strip */}
            <div style={{
              padding: isMobile ? '10px 12px' : '12px 16px',
              borderBottom: '1px solid var(--border)',
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: isMobile ? 8 : 9,
            }}>
              {[
                {
                  id: 'tot', label: 'Total Orders', val: confTotals.total_orders || 0,
                  sub: `${confDays.length} active day${confDays.length === 1 ? '' : 's'}`,
                  pal: P.neutral, onClick: () => openSearch('All Statuses', confRangeArgs),
                },
                {
                  id: 'inbound', label: '🤖 Inbound Auto', val: confTotals.inbound_total || 0,
                  sub: `📧 ${confTotals.inbound_email || 0} Email · 💬 ${confTotals.inbound_wa || 0} WA (${confTotals.inbound_rate || 0}%)`,
                  pal: P.info, onClick: () => openSearch('[INBOUND CONFIRMED]', confRangeArgs),
                },
                {
                  id: 'cs', label: '📞 CS Call Confirm', val: confTotals.cs_confirmed || 0,
                  sub: 'Power Dialer confirmed',
                  pal: P.blue, onClick: () => openSearch('[CS CONFIRMED]', confRangeArgs),
                },
                {
                  id: 'manual', label: '🏷️ Manual / Tag', val: confTotals.manual_confirmed || 0,
                  sub: 'ERP / Ready-to-Book tag',
                  pal: P.ok, onClick: () => openSearch('[MANUAL CONFIRMED]', confRangeArgs),
                },
                {
                  id: 'pending', label: '⏳ Pending', val: confTotals.pending || 0,
                  sub: `❌ ${confTotals.cancelled || 0} Cancelled`,
                  pal: (confTotals.pending || 0) > 0 ? P.warn : P.neutral, onClick: () => openSearch('Pending', confRangeArgs),
                },
                {
                  id: 'rate', label: '✅ Confirm Rate', val: `${confTotals.confirm_rate || 0}%`,
                  sub: `${(confTotals.total_confirmed || 0).toLocaleString()} confirmed total`,
                  pal: (confTotals.confirm_rate || 0) >= 75 ? P.ok : ((confTotals.confirm_rate || 0) >= 50 ? P.warn : P.danger),
                  onClick: () => openSearch('[ALL CONFIRMED]', confRangeArgs),
                },
              ].map(k => (
                <button
                  key={k.id}
                  type="button"
                  onClick={k.onClick}
                  style={{
                    textAlign: 'left', padding: '9px 12px', borderRadius: 10, cursor: 'pointer',
                    background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)',
                    borderLeft: `3px solid ${k.pal.bar}`, transition: 'transform 0.14s, box-shadow 0.14s',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)'; e.currentTarget.style.boxShadow = P.cardShadow }}
                  onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none' }}
                >
                  <div style={{ fontSize: '0.69rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>{k.label}</div>
                  <div className="tabular-nums" style={{ fontSize: '1.28rem', fontWeight: 900, color: k.pal.num, lineHeight: 1.15, marginTop: 2 }}>
                    {typeof k.val === 'number' ? k.val.toLocaleString() : k.val}
                  </div>
                  <div style={{ fontSize: '0.68rem', fontWeight: 600, color: 'var(--text-secondary)', marginTop: 2 }}>{k.sub}</div>
                </button>
              ))}
            </div>

            {confDays.length === 0 ? (
              <div style={{ padding: '22px', textAlign: 'center', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                No orders found in this date range.
              </div>
            ) : (
              <>
                {isMobile ? (
                  <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {visibleConfDays.map(row => {
                      const dayArgs = { preset: 'Custom Range', customStart: row.date, customEnd: row.date }
                      const ratePal = row.confirm_rate >= 75 ? P.ok : (row.confirm_rate >= 50 ? P.warn : P.danger)
                      const miniTile = (label, val, color, onClick) => (
                        <button
                          key={label}
                          type="button"
                          onClick={onClick}
                          style={{
                            padding: '6px 6px', borderRadius: 8, cursor: 'pointer', textAlign: 'center',
                            background: 'var(--bg-surface)', border: '1px solid var(--border-bright)'
                          }}
                        >
                          <div className="tabular-nums" style={{ fontSize: '0.92rem', fontWeight: 900, color }}>{val}</div>
                          <div style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--text-secondary)', marginTop: 1 }}>{label}</div>
                        </button>
                      )
                      return (
                        <div
                          key={row.date}
                          style={{
                            background: 'var(--bg-elevated)',
                            border: '1px solid var(--border-bright)',
                            borderLeft: `3px solid ${ratePal.bar}`,
                            borderRadius: 11,
                            padding: '10px 11px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => openSearch('All Statuses', dayArgs)}
                              style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontWeight: 900, fontSize: '0.86rem', color: 'var(--text-primary)' }}
                            >
                              📅 {row.date} · {row.total_orders.toLocaleString()} orders
                            </button>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <span style={{ fontSize: '0.68rem', fontWeight: 800, color: P.info.num }}>Inb {row.inbound_rate}%</span>
                              <button
                                type="button"
                                onClick={() => openSearch('[ALL CONFIRMED]', dayArgs)}
                                style={{
                                  padding: '2px 8px', borderRadius: 99, fontWeight: 800, fontSize: '0.72rem', cursor: 'pointer',
                                  background: ratePal.chipBg, color: ratePal.chipText, border: `1px solid ${ratePal.chipBorder}`,
                                }}
                              >
                                {row.confirm_rate}% ✓
                              </button>
                            </div>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
                            {miniTile('🤖 Inb', row.inbound_total, row.inbound_total > 0 ? P.info.num : 'var(--text-secondary)', () => openSearch('[INBOUND CONFIRMED]', dayArgs))}
                            {miniTile('📧 Email', row.inbound_email, row.inbound_email > 0 ? P.info.num : 'var(--text-secondary)', () => openSearch('[EMAIL CONFIRMED]', dayArgs))}
                            {miniTile('💬 WA', row.inbound_wa, row.inbound_wa > 0 ? P.ok.num : 'var(--text-secondary)', () => openSearch('[WA INBOUND CONFIRMED]', dayArgs))}
                            {miniTile('📞 CS', row.cs_confirmed, row.cs_confirmed > 0 ? P.blue.num : 'var(--text-secondary)', () => openSearch('[CS CONFIRMED]', dayArgs))}
                            {miniTile('🏷️ Tag', row.manual_confirmed, row.manual_confirmed > 0 ? P.ok.num : 'var(--text-secondary)', () => openSearch('[MANUAL CONFIRMED]', dayArgs))}
                            {miniTile('⏳ Pend', row.pending, row.pending > 0 ? P.warn.num : 'var(--text-secondary)', () => openSearch('Pending', dayArgs))}
                            {miniTile('❌ Canc', row.cancelled, row.cancelled > 0 ? P.danger.num : 'var(--text-secondary)', () => openSearch('[CANCELLED ALL]', dayArgs))}
                            {miniTile('🔍 Open', '→', 'var(--brand)', () => openSearch('All Statuses', dayArgs))}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-elevated)', borderBottom: '1.5px solid var(--border-bright)', textAlign: 'left' }}>
                        {[
                          'Date (PKT)', 'Total Orders', '🤖 Inbound', '📧 Email', '💬 WA Inbound',
                          '📞 CS Call', '🏷️ Manual / Tag', '⏳ Pending', '❌ Cancel', 'Inbound %', 'Confirm %',
                        ].map(h => (
                          <th key={h} style={{ padding: '9px 12px', fontSize: '0.7rem', fontWeight: 800, color: 'var(--text-primary)', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleConfDays.map(row => {
                        const dayArgs = { preset: 'Custom Range', customStart: row.date, customEnd: row.date }
                        const ratePal = row.confirm_rate >= 75 ? P.ok : (row.confirm_rate >= 50 ? P.warn : P.danger)
                        const numBtn = (color, bold = true) => ({
                          background: 'none', border: 'none', padding: '2px 6px', borderRadius: 6,
                          cursor: 'pointer', fontWeight: bold ? 800 : 700, fontSize: '0.82rem', color,
                          textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: 3,
                        })
                        return (
                          <tr key={row.date} style={{ borderBottom: '1px solid var(--border)' }}>
                            <td className="tabular-nums" style={{ padding: '9px 12px', whiteSpace: 'nowrap' }}>
                              <button
                                type="button"
                                onClick={() => openSearch('All Statuses', dayArgs)}
                                style={{
                                  background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                                  fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)',
                                }}
                              >
                                {row.date}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('All Statuses', dayArgs)} style={numBtn('var(--text-primary)')}>
                                {row.total_orders.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button
                                type="button"
                                onClick={() => openSearch('[INBOUND CONFIRMED]', dayArgs)}
                                style={{
                                  padding: '2px 9px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.78rem',
                                  border: `1px solid ${row.inbound_total > 0 ? P.info.chipBorder : 'var(--border)'}`,
                                  background: row.inbound_total > 0 ? P.info.chipBg : 'transparent',
                                  color: row.inbound_total > 0 ? P.info.chipText : 'var(--text-secondary)',
                                }}
                              >
                                {row.inbound_total.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('[EMAIL CONFIRMED]', dayArgs)} style={numBtn(row.inbound_email > 0 ? P.info.num : 'var(--text-secondary)', row.inbound_email > 0)}>
                                {row.inbound_email.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('[WA INBOUND CONFIRMED]', dayArgs)} style={numBtn(row.inbound_wa > 0 ? P.ok.num : 'var(--text-secondary)', row.inbound_wa > 0)}>
                                {row.inbound_wa.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('[CS CONFIRMED]', dayArgs)} style={numBtn(row.cs_confirmed > 0 ? P.blue.num : 'var(--text-secondary)', row.cs_confirmed > 0)}>
                                {row.cs_confirmed.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('[MANUAL CONFIRMED]', dayArgs)} style={numBtn(row.manual_confirmed > 0 ? P.ok.num : 'var(--text-secondary)', row.manual_confirmed > 0)}>
                                {row.manual_confirmed.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('Pending', dayArgs)} style={numBtn(row.pending > 0 ? P.warn.num : 'var(--text-secondary)', row.pending > 0)}>
                                {row.pending.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px' }}>
                              <button type="button" onClick={() => openSearch('[CANCELLED ALL]', dayArgs)} style={numBtn(row.cancelled > 0 ? P.danger.num : 'var(--text-secondary)', row.cancelled > 0)}>
                                {row.cancelled.toLocaleString()}
                              </button>
                            </td>
                            <td className="tabular-nums" style={{ padding: '9px 12px', fontWeight: 800, color: row.inbound_rate > 0 ? P.info.num : 'var(--text-secondary)' }}>
                              {row.inbound_rate}%
                            </td>
                            <td style={{ padding: '9px 12px' }}>
                              <button
                                type="button"
                                onClick={() => openSearch('[ALL CONFIRMED]', dayArgs)}
                                style={{
                                  padding: '3px 9px', borderRadius: 99, fontWeight: 800, fontSize: '0.75rem', cursor: 'pointer',
                                  background: ratePal.chipBg, color: ratePal.chipText, border: `1px solid ${ratePal.chipBorder}`,
                                }}
                              >
                                {row.confirm_rate}%
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                )}

                <div style={{
                  padding: '9px 16px',
                  borderTop: '1px solid var(--border)',
                  background: 'var(--bg-elevated)',
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8,
                }}>
                  <span style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    💡 Auto-tracked Inbound channels: Email Confirm Link (<code>/confirm-order/:token</code>), WhatsApp Webhook, &amp; Shopify tags (<code>Inbound Confirmed</code>, <code>Email Confirmed</code>, <code>WA Inbound</code>). Click any number to open exact orders.
                  </span>
                  {confDays.length > 10 && (
                    <button
                      type="button"
                      onClick={() => setShowAllConfDays(v => !v)}
                      style={{
                        padding: '4px 11px', borderRadius: 7, cursor: 'pointer', fontSize: '0.72rem', fontWeight: 800,
                        background: P.info.chipBg, color: P.info.chipText, border: `1px solid ${P.info.chipBorder}`,
                      }}
                    >
                      {showAllConfDays ? 'Show Latest 10 Days ▲' : `Show All ${confDays.length} Days ▼`}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* ─── SECTION 3: COURIER PERFORMANCE COMPARISON TABLE (100% CLICKABLE) ─── */}
          <div style={{ ...panelStyle, marginBottom: 18 }}>
            <div style={panelHeaderStyle}>
              <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                🚚 Courier Operations Performance ({RANGE_OPTIONS.find(r => r.id === range)?.label})
              </span>
              <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Click any courier or number to open exact orders
              </span>
            </div>

            {couriers.length === 0 ? (
              <div style={{ padding: '22px', textAlign: 'center', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                No dispatched courier orders found in this date range.
              </div>
            ) : isMobile ? (
              <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                {couriers.map(c => {
                  const delPal = c.delivery_rate >= 75 ? P.ok : (c.delivery_rate >= 55 ? P.warn : P.danger)
                  const cArgs = { ...rangeArgs, colFilters: { courier: c.courier } }
                  const statBtn = (label, val, color, toneChip, onClick) => (
                    <button
                      key={label}
                      type="button"
                      onClick={onClick}
                      style={{
                        padding: '7px 6px', borderRadius: 8, cursor: 'pointer', textAlign: 'center',
                        background: toneChip ? toneChip.chipBg : 'var(--bg-surface)',
                        border: `1px solid ${toneChip ? toneChip.chipBorder : 'var(--border-bright)'}`
                      }}
                    >
                      <div className="tabular-nums" style={{ fontSize: '0.94rem', fontWeight: 900, color: toneChip ? toneChip.chipText : color }}>{val}</div>
                      <div style={{ fontSize: '0.62rem', fontWeight: 700, color: toneChip ? toneChip.chipText : 'var(--text-secondary)', marginTop: 1 }}>{label}</div>
                    </button>
                  )
                  return (
                    <div
                      key={c.courier}
                      style={{
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-bright)',
                        borderLeft: `3px solid ${delPal.bar}`,
                        borderRadius: 11,
                        padding: '10px 11px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => openSearch('[COURIER DISPATCHED]', cArgs)}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontWeight: 900, fontSize: '0.9rem', color: 'var(--text-primary)' }}
                        >
                          🚚 {c.courier} →
                        </button>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: '0.7rem', fontWeight: 800, color: c.rto_rate >= 25 ? P.danger.num : 'var(--text-secondary)' }}>
                            RTO {c.rto_rate}%
                          </span>
                          <button
                            type="button"
                            onClick={() => openSearch('[COURIER DELIVERED]', cArgs)}
                            style={{
                              padding: '2px 9px', borderRadius: 99, fontWeight: 800, fontSize: '0.74rem', cursor: 'pointer',
                              background: delPal.chipBg, color: delPal.chipText, border: `1px solid ${delPal.chipBorder}`,
                            }}
                          >
                            Del {c.delivery_rate}%
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
                        {statBtn('Dispatched', c.total.toLocaleString(), 'var(--text-primary)', null, () => openSearch('[COURIER DISPATCHED]', cArgs))}
                        {statBtn('Delivered', c.delivered.toLocaleString(), P.ok.num, null, () => openSearch('[COURIER DELIVERED]', cArgs))}
                        {statBtn('In Transit', c.in_transit.toLocaleString(), P.warn.num, null, () => openSearch('[ACTIVE PIPELINE]', cArgs))}
                        {statBtn('Returned', c.returned.toLocaleString(), P.danger.num, null, () => openSearch('[COURIER RETURNED]', cArgs))}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 5 }}>
                        {statBtn('Missing', c.missing_parcels || 0, 'var(--text-secondary)', c.missing_parcels > 0 ? P.danger : null, () => openSearch('[COURIER MISSING]', cArgs))}
                        {statBtn('Stuck >48h', c.stuck, 'var(--text-secondary)', c.stuck > 0 ? P.danger : null, () => openSearch('[STUCK PIPELINE]', cArgs))}
                        {statBtn('Unpaid COD', c.unpaid_delivered, 'var(--text-secondary)', c.unpaid_delivered > 0 ? P.warn : null, () => openSearch('[COURIER UNPAID]', cArgs))}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-elevated)', borderBottom: '1.5px solid var(--border-bright)', textAlign: 'left' }}>
                      {['Courier', 'Dispatched', 'Delivered', 'In Transit', 'Returned (RTO)', 'Missing Parcels', 'Delivery %', 'RTO %', 'Stuck >48h', 'Unpaid COD'].map(h => (
                        <th key={h} style={{ padding: '10px 14px', fontSize: '0.71rem', fontWeight: 800, color: 'var(--text-primary)', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {couriers.map(c => {
                      const delPal = c.delivery_rate >= 75 ? P.ok : (c.delivery_rate >= 55 ? P.warn : P.danger)
                      const cArgs = { ...rangeArgs, colFilters: { courier: c.courier } }
                      const cellBtn = (color) => ({
                        background: 'none', border: 'none', padding: '2px 6px', borderRadius: 6,
                        cursor: 'pointer', fontWeight: 800, fontSize: '0.82rem', color,
                        textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: 3,
                      })
                      return (
                        <tr key={c.courier} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '10px 14px' }}>
                            <button
                              type="button"
                              onClick={() => openSearch('[COURIER DISPATCHED]', cArgs)}
                              style={{
                                background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                                fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-primary)', textAlign: 'left',
                              }}
                            >
                              {c.courier} →
                            </button>
                          </td>
                          <td className="tabular-nums" style={{ padding: '10px 14px' }}>
                            <button type="button" onClick={() => openSearch('[COURIER DISPATCHED]', cArgs)} style={cellBtn('var(--text-primary)')}>
                              {c.total.toLocaleString()}
                            </button>
                          </td>
                          <td className="tabular-nums" style={{ padding: '10px 14px' }}>
                            <button type="button" onClick={() => openSearch('[COURIER DELIVERED]', cArgs)} style={cellBtn(P.ok.num)}>
                              {c.delivered.toLocaleString()}
                            </button>
                          </td>
                          <td className="tabular-nums" style={{ padding: '10px 14px' }}>
                            <button type="button" onClick={() => openSearch('[ACTIVE PIPELINE]', cArgs)} style={cellBtn(P.warn.num)}>
                              {c.in_transit.toLocaleString()}
                            </button>
                          </td>
                          <td className="tabular-nums" style={{ padding: '10px 14px' }}>
                            <button type="button" onClick={() => openSearch('[COURIER RETURNED]', cArgs)} style={cellBtn(P.danger.num)}>
                              {c.returned.toLocaleString()}
                            </button>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <button
                              type="button"
                              onClick={() => openSearch('[COURIER MISSING]', cArgs)}
                              style={{
                                padding: '3px 9px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.75rem',
                                border: `1px solid ${c.missing_parcels > 0 ? P.danger.chipBorder : 'var(--border)'}`,
                                background: c.missing_parcels > 0 ? P.danger.chipBg : 'transparent',
                                color: c.missing_parcels > 0 ? P.danger.chipText : 'var(--text-secondary)',
                              }}
                            >
                              {c.missing_parcels || 0}
                            </button>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <button
                              type="button"
                              onClick={() => openSearch('[COURIER DELIVERED]', cArgs)}
                              style={{
                                padding: '3px 9px', borderRadius: 99, fontWeight: 800, fontSize: '0.75rem', cursor: 'pointer',
                                background: delPal.chipBg, color: delPal.chipText, border: `1px solid ${delPal.chipBorder}`,
                              }}
                            >
                              {c.delivery_rate}%
                            </button>
                          </td>
                          <td className="tabular-nums" style={{ padding: '10px 14px' }}>
                            <button type="button" onClick={() => openSearch('[COURIER RETURNED]', cArgs)} style={cellBtn(c.rto_rate >= 25 ? P.danger.num : 'var(--text-primary)')}>
                              {c.rto_rate}%
                            </button>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <button
                              type="button"
                              onClick={() => openSearch('[STUCK PIPELINE]', cArgs)}
                              style={{
                                padding: '3px 9px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.75rem',
                                border: `1px solid ${c.stuck > 0 ? P.danger.chipBorder : 'var(--border)'}`,
                                background: c.stuck > 0 ? P.danger.chipBg : 'transparent',
                                color: c.stuck > 0 ? P.danger.chipText : 'var(--text-secondary)',
                              }}
                            >
                              {c.stuck}
                            </button>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <button
                              type="button"
                              onClick={() => openSearch('[COURIER UNPAID]', cArgs)}
                              style={{
                                padding: '3px 9px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.75rem',
                                border: `1px solid ${c.unpaid_delivered > 0 ? P.warn.chipBorder : 'var(--border)'}`,
                                background: c.unpaid_delivered > 0 ? P.warn.chipBg : 'transparent',
                                color: c.unpaid_delivered > 0 ? P.warn.chipText : 'var(--text-secondary)',
                              }}
                            >
                              {c.unpaid_delivered}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ─── SECTION 4: INVENTORY WATCHLIST + QUICK OPS LAUNCHPAD ─── */}
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(360px, 1fr))', gap: isMobile ? 12 : 14 }}>

            {/* Live SKU / Continue Selling / PO Missing Action Watchlist (Every Row Clickable!) */}
            <div style={panelStyle}>
              <div style={{ ...panelHeaderStyle, flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                  🔍 Inventory &amp; SKU Action Watchlist
                </span>
                <div style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap' }}>
                  {[
                    { id: 'sku_missing', label: `🆔 Missing SKU (${catalog.sku_missing || 0})` },
                    { id: 'continue_selling', label: `♾️ Continue ≤0 (${catalog.continue_selling_zero || 0})` },
                    { id: 'po_missing', label: `📒 PO Missing (${catalog.po_missing_skus || 0})` },
                  ].map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setWatchTab(t.id)}
                      style={{
                        padding: '4px 10px', borderRadius: 7, fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer',
                        border: `1px solid ${watchTab === t.id ? P.info.bar : 'var(--border-bright)'}`,
                        background: watchTab === t.id ? P.info.chipBg : 'var(--bg-surface)',
                        color: watchTab === t.id ? P.info.chipText : 'var(--text-primary)',
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {watchItems.length === 0 ? (
                  <div style={{ padding: '22px 10px', textAlign: 'center', fontSize: '0.84rem', color: P.ok.num, fontWeight: 800 }}>
                    ✅ Clean! Zero items flagged in this watchlist.
                  </div>
                ) : (
                  watchItems.map(item => {
                    const qtyPal = (Number(item.inventory_qty) || 0) <= 0 ? P.danger : P.blue
                    const qText = encodeURIComponent(item.sku || item.parent_title || '')
                    const itemUrl = watchTab === 'po_missing'
                      ? `/po-ledger?tab=inventory&invFilter=po_missing&search=${qText}`
                      : watchTab === 'continue_selling'
                        ? `/costing?tab=continue_selling&status=active&stock=zero_or_neg&search=${qText}`
                        : `/costing?tab=sku_checker&sku_sub=missing&status=active&search=${encodeURIComponent(item.parent_title || '')}`
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigate(itemUrl)}
                        style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
                          width: '100%', textAlign: 'left', cursor: 'pointer',
                          padding: '9px 12px', borderRadius: 9,
                          background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)',
                          fontSize: '0.8rem', transition: 'transform 0.14s, box-shadow 0.14s',
                        }}
                        onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)'; e.currentTarget.style.boxShadow = P.cardShadow }}
                        onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none' }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 800, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.parent_title}
                            {item.variant_title && item.variant_title !== 'Default Title' ? ` — ${item.variant_title}` : ''}
                          </div>
                          <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                            SKU: {item.sku ? item.sku : 'MISSING'} · Click to fix →
                          </div>
                        </div>
                        <span style={{
                          fontSize: '0.73rem', fontWeight: 800, padding: '3px 9px', borderRadius: 99, flexShrink: 0,
                          background: qtyPal.chipBg, color: qtyPal.chipText, border: `1px solid ${qtyPal.chipBorder}`,
                        }}>
                          Qty: {item.inventory_qty ?? 0}
                        </span>
                      </button>
                    )
                  })
                )}

                <button
                  type="button"
                  onClick={() => navigate(
                    watchTab === 'po_missing'
                      ? '/po-ledger?tab=inventory&invFilter=po_missing'
                      : watchTab === 'continue_selling'
                        ? '/costing?tab=continue_selling&status=active&stock=zero_or_neg'
                        : '/costing?tab=sku_checker&sku_sub=missing&status=active'
                  )}
                  className="btn btn-secondary btn-sm"
                  style={{ alignSelf: 'flex-end', marginTop: 4, fontWeight: 800, color: 'var(--text-primary)' }}
                >
                  {watchTab === 'po_missing'
                    ? `View All ${catalog.po_missing_skus || 0} PO Missing in PO & Ledger →`
                    : watchTab === 'continue_selling'
                      ? `View All ${catalog.continue_selling_zero || 0} Continue ≤0 in Costing →`
                      : `View All ${catalog.sku_missing || 0} Missing SKUs in SKU Checker →`}
                </button>
              </div>
            </div>

            {/* Quick Ops Launchpad */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                  ⚡ Quick Operations Launchpad
                </span>
              </div>
              <div style={{ padding: isMobile ? '10px' : '12px 14px', display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fill, minmax(225px, 1fr))', gap: isMobile ? 8 : 9 }}>
                {quickLinks.map(a => (
                  <button
                    key={a.href}
                    type="button"
                    onClick={() => navigate(a.href)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 11, textAlign: 'left',
                      padding: isMobile ? '10px 9px' : '11px 12px', borderRadius: 10, cursor: 'pointer',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-bright)',
                      borderLeft: `3px solid ${a.accent}`,
                      transition: 'transform 0.14s, box-shadow 0.14s',
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.transform = 'translateY(-1px)'
                      e.currentTarget.style.boxShadow = P.cardShadow
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.transform = 'none'
                      e.currentTarget.style.boxShadow = 'none'
                    }}
                  >
                    <span style={{ fontSize: isMobile ? '1.1rem' : '1.2rem', flexShrink: 0 }}>{a.icon}</span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: isMobile ? '0.77rem' : '0.82rem', fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1.2 }}>{a.label}</div>
                      {!isMobile && (
                        <div style={{ fontSize: '0.71rem', fontWeight: 500, color: 'var(--text-secondary)', marginTop: 2 }}>{a.desc}</div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function StatBar({ icon, label, value, color, textColor, onClick }) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0))
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none',
        padding: '3px 2px', cursor: onClick ? 'pointer' : 'default', borderRadius: 6,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>
          {icon} {label}
        </span>
        <span className="tabular-nums" style={{ fontSize: '0.8rem', fontWeight: 900, color: textColor }}>{pct}%</span>
      </div>
      <div style={{ height: 8, borderRadius: 99, background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 99, transition: 'width 0.35s ease' }} />
      </div>
    </button>
  )
}
