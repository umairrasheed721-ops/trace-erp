import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import ApiStatusBanner from '../components/ApiStatusBanner'

const RANGE_OPTIONS = [
  { id: 'today', label: 'Today' },
  { id: '7d',    label: '7 Days' },
  { id: '30d',   label: '30 Days' },
  { id: 'all',   label: 'All Time' },
]

export default function Dashboard() {
  const { activeStoreId, activeStore, addToast, user } = useApp()
  const [data, setData] = useState(null)
  const [range, setRange] = useState('30d')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [watchTab, setWatchTab] = useState('sku_missing') // 'sku_missing' | 'continue_selling' | 'po_missing'
  const navigate = useNavigate()
  const isAdmin = user?.role === 'admin'

  const loadDashboard = useCallback(async (selectedRange = range, isManual = false) => {
    if (!activeStoreId) { setLoading(false); return }
    if (isManual) setRefreshing(true)
    else setLoading(true)
    try {
      const res = await fetch(`/api/stores/${activeStoreId}/ops-dashboard?range=${encodeURIComponent(selectedRange)}`)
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
    loadDashboard(range, false)
  }, [activeStoreId, range])

  const openSearch = (status, extra = {}) => {
    navigate('/search', {
      state: {
        status: status || 'All Statuses',
        preset: extra.preset || 'All Time',
        ...(extra.keyword ? { keyword: extra.keyword } : {}),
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
          background: 'linear-gradient(135deg,rgba(99,102,241,0.18),rgba(168,85,247,0.18))',
          border: '1px solid rgba(99,102,241,0.3)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '2.3rem',
        }}>🔌</div>
        <div>
          <h3 style={{ margin: '0 0 6px', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)' }}>No Store Connected</h3>
          <p style={{ margin: '0 0 18px', color: 'var(--text-muted)', fontSize: '0.86rem' }}>Connect your first Shopify store to monitor live operations</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate('/connect')}
        >
          Connect Store →
        </button>
      </div>
    )
  }

  const alerts = data?.alerts || {}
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

  // 8 Actionable Operations & Risk Radar Cards (Zero PNL — pure ops & execution health)
  const riskCards = [
    {
      id: 'missing_parcel',
      icon: '📦',
      title: 'Missing Parcel / Tracking',
      primary: alerts.unbooked_no_tracking || 0,
      primaryLabel: 'Unbooked / No Tracking',
      tone: (alerts.unbooked_no_tracking || 0) > 0 || (alerts.unfulfilled_tracked || 0) > 0 ? 'warn' : 'ok',
      onClick: () => openSearch('[NO TRACKING]'),
      chips: [
        { label: `Unfulfilled Tracked: ${alerts.unfulfilled_tracked || 0}`, danger: (alerts.unfulfilled_tracked || 0) > 0, onClick: () => openSearch('[UNFULFILLED TRACKED]') },
        { label: `Returns Pending Restock: ${alerts.returns_pending_restock || 0}`, danger: (alerts.returns_pending_restock || 0) > 0, onClick: () => navigate('/returns') },
      ],
    },
    {
      id: 'stuck_parcel',
      icon: '⏳',
      title: 'Stuck Parcels (>48h)',
      primary: alerts.stuck_parcels || 0,
      primaryLabel: 'No courier scan > 48h',
      tone: (alerts.stuck_parcels || 0) > 0 || (alerts.watchdog_fraud || 0) > 0 ? 'danger' : 'ok',
      onClick: () => openSearch('[STUCK PIPELINE]'),
      chips: [
        { label: `Shipper Advice: ${alerts.shipper_advice_needed || 0}`, danger: (alerts.shipper_advice_needed || 0) > 0, onClick: () => navigate('/advice') },
        { label: `Watchdog Fake: ${alerts.watchdog_fraud || 0}`, danger: (alerts.watchdog_fraud || 0) > 0, onClick: () => openSearch('[WATCHDOG FRAUD]') },
      ],
    },
    {
      id: 'replacements',
      icon: '🔁',
      title: 'Replacements',
      primary: alerts.open_replacements || 0,
      primaryLabel: 'Open Replacement Orders',
      tone: (alerts.overdue_replacements || 0) > 0 ? 'danger' : ((alerts.open_replacements || 0) > 0 ? 'warn' : 'ok'),
      onClick: () => openSearch('[REPLACEMENT ONLY]'),
      chips: [
        { label: `Overdue ≥7d: ${alerts.overdue_replacements || 0}`, danger: (alerts.overdue_replacements || 0) > 0, onClick: () => openSearch('[OVERDUE REPLACEMENT]') },
      ],
    },
    {
      id: 'payment_delay',
      icon: '💸',
      title: 'Payment Delay (COD)',
      primary: alerts.unpaid_delivered_count || 0,
      primaryLabel: alerts.unpaid_delivered_amount > 0
        ? `Rs ${Number(alerts.unpaid_delivered_amount).toLocaleString()} pending`
        : 'Delivered COD unpaid',
      tone: (alerts.overdue_payout_10d || 0) > 0 ? 'danger' : ((alerts.unpaid_delivered_count || 0) > 0 ? 'warn' : 'ok'),
      onClick: () => openSearch('[UNPAID DELIVERED]'),
      chips: [
        { label: `Overdue >10d: ${alerts.overdue_payout_10d || 0}`, danger: (alerts.overdue_payout_10d || 0) > 0, onClick: () => openSearch('[OVERDUE PAYOUT]') },
        { label: `Advance Verify: ${alerts.advance_verify_pending || 0}`, danger: (alerts.advance_verify_pending || 0) > 0, onClick: () => openSearch('[ADVANCE VERIFY]') },
        { label: `Missing Fee: ${alerts.missing_courier_charges || 0}`, danger: (alerts.missing_courier_charges || 0) > 0, onClick: () => openSearch('[AUDIT: MISSING CHARGES]') },
      ],
    },
    {
      id: 'po_missing',
      icon: '📒',
      title: 'PO Missing & Open POs',
      primary: catalog.po_missing_skus || 0,
      primaryLabel: 'In-Stock SKUs without PO',
      tone: (catalog.po_missing_skus || 0) > 0 ? 'warn' : 'ok',
      onClick: () => navigate('/po-ledger'),
      chips: [
        { label: `Open POs: ${catalog.open_pos || 0}`, danger: false, onClick: () => navigate('/po-ledger') },
        { label: `Draft POs: ${catalog.draft_pos || 0}`, danger: (catalog.draft_pos || 0) > 0, onClick: () => navigate('/po-ledger') },
      ],
    },
    {
      id: 'continue_selling',
      icon: '♾️',
      title: 'Continue Selling Risk',
      primary: catalog.continue_selling_zero || 0,
      primaryLabel: 'Selling at ≤ 0 Stock',
      tone: (catalog.continue_selling_zero || 0) > 0 ? 'danger' : 'ok',
      onClick: () => navigate('/costing'),
      chips: [
        { label: `All Continue SKUs: ${catalog.continue_selling_total || 0}`, danger: false, onClick: () => navigate('/costing') },
        { label: `Negative Stock: ${catalog.negative_stock || 0}`, danger: (catalog.negative_stock || 0) > 0, onClick: () => navigate('/costing') },
      ],
    },
    {
      id: 'sku_missing',
      icon: '🆔',
      title: 'SKU & Cost Gaps',
      primary: catalog.sku_missing || 0,
      primaryLabel: 'Active Variants Missing SKU',
      tone: (catalog.sku_missing || 0) > 0 || (alerts.zero_cost_orders || 0) > 0 ? 'danger' : 'ok',
      onClick: () => navigate('/costing'),
      chips: [
        { label: `0-Cost Orders: ${alerts.zero_cost_orders || 0}`, danger: (alerts.zero_cost_orders || 0) > 0, onClick: () => openSearch('[MISSING COST]') },
        { label: `0-Cost SKUs: ${catalog.zero_cost_catalog || 0}`, danger: (catalog.zero_cost_catalog || 0) > 0, onClick: () => navigate('/costing') },
        { label: `Price Drift: ${catalog.price_drift || 0}`, danger: (catalog.price_drift || 0) > 0, onClick: () => navigate('/costing?tab=drift') },
      ],
    },
    {
      id: 'ready_to_book',
      icon: '🚀',
      title: 'Ready to Book Queue',
      primary: alerts.ready_to_book || 0,
      primaryLabel: 'Confirmed · Awaiting Dispatch',
      tone: (alerts.ready_to_book || 0) > 0 ? 'info' : 'ok',
      onClick: () => openSearch('[READY TO BOOK]'),
      chips: [
        { label: `Open Command Center →`, danger: false, onClick: () => openSearch('[READY TO BOOK]') },
      ],
    },
  ]

  const watchItems = watchTab === 'sku_missing'
    ? (catalog.samples?.sku_missing || [])
    : watchTab === 'continue_selling'
      ? (catalog.samples?.continue_selling || [])
      : (catalog.samples?.po_missing || [])

  const quickLinks = [
    { href: '/search', icon: '🔍', label: 'Command Center', desc: 'Bulk confirm, Power Dialer & courier booking', accent: '#6366f1', show: true },
    { href: '/advice', icon: '🧠', label: 'Shipper Advice', desc: 'Resolve attempted / refused / stuck parcels', accent: '#f59e0b', show: true },
    { href: '/returns', icon: '↩️', label: 'Unified Returns', desc: 'Scan & restock returned warehouse parcels', accent: '#ef4444', show: true },
    { href: '/costing', icon: '🛡️', label: 'Costing & SKU Watchdog', desc: 'Fix missing SKUs, 0-cost items & price drift', accent: '#8b5cf6', show: isAdmin },
    { href: '/po-ledger', icon: '📒', label: 'PO & Inventory Ledger', desc: 'Create missing POs & track stock ledger', accent: '#0ea5e9', show: isAdmin },
    { href: '/payout-reconciler', icon: '💸', label: 'Payout Reconciler', desc: 'Reconcile delayed COD courier settlements', accent: '#10b981', show: isAdmin },
  ].filter(q => q.show)

  const totalCriticalCount =
    (alerts.stuck_parcels || 0) +
    (alerts.overdue_replacements || 0) +
    (alerts.overdue_payout_10d || 0) +
    (alerts.zero_cost_orders || 0) +
    (catalog.sku_missing || 0) +
    (catalog.continue_selling_zero || 0)

  return (
    <div style={{ maxWidth: 1460, width: '100%', margin: '0 auto', paddingBottom: 28 }}>
      <ApiStatusBanner />

      {/* ─── Header Bar ─── */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        flexWrap: 'wrap', gap: 12, marginBottom: 18,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            width: 42, height: 42, borderRadius: 12, flexShrink: 0,
            background: 'linear-gradient(135deg,rgba(99,102,241,0.2),rgba(168,85,247,0.18))',
            border: '1px solid rgba(99,102,241,0.3)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.25rem',
          }}>⚡</div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: '1.28rem', fontWeight: 900, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>
                {getGreeting()}{user?.name ? `, ${user.name.split(' ')[0]}` : ''} · Operations Cockpit
              </h2>
              {isFrozen ? (
                <span style={{
                  fontSize: '0.68rem', fontWeight: 800, padding: '2px 9px', borderRadius: 99,
                  background: 'rgba(59,130,246,0.13)', color: '#2563eb', border: '1px solid rgba(59,130,246,0.32)',
                }}>❄️ Store Frozen</span>
              ) : (
                <span style={{
                  fontSize: '0.68rem', fontWeight: 800, padding: '2px 9px', borderRadius: 99,
                  background: totalCriticalCount > 0 ? 'rgba(239,68,68,0.12)' : 'rgba(16,185,129,0.12)',
                  color: totalCriticalCount > 0 ? '#dc2626' : '#059669',
                  border: `1px solid ${totalCriticalCount > 0 ? 'rgba(239,68,68,0.3)' : 'rgba(16,185,129,0.3)'}`,
                }}>
                  {totalCriticalCount > 0 ? `🚨 ${totalCriticalCount} Ops Alerts` : '✅ Operations Clear'}
                </span>
              )}
            </div>
            <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              {activeStore?.store_name || activeStore?.shop_domain} · {new Date().toLocaleDateString('en-PK', { weekday: 'long', day: 'numeric', month: 'long' })}
              {data?.store?.last_synced_at ? ` · Last sync: ${String(data.store.last_synced_at).slice(0, 16)}` : ''}
            </p>
          </div>
        </div>

        {/* Range Switcher + Refresh */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{
            display: 'inline-flex', gap: 3, padding: 3, borderRadius: 10,
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
          }}>
            {RANGE_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                style={{
                  padding: '5px 11px', borderRadius: 7, border: 'none', cursor: 'pointer',
                  fontSize: '0.74rem', fontWeight: 700,
                  background: range === opt.id ? 'var(--brand)' : 'transparent',
                  color: range === opt.id ? '#fff' : 'var(--text-secondary)',
                  transition: 'all 0.15s',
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
            style={{ height: 32, fontWeight: 700 }}
          >
            {refreshing ? '⏳ Refreshing...' : '🔄 Refresh'}
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '70px 0', gap: 12 }}>
          <div style={{ width: 38, height: 38, border: '3px solid rgba(99,102,241,0.25)', borderTopColor: 'var(--brand)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
          <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Scanning live parcels, inventory, POs &amp; payouts...</div>
        </div>
      ) : (
        <>
          {/* ─── SECTION 1: LIVE OPERATIONS & RISK RADAR (8 Cards) ─── */}
          <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.73rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              🚨 Live Operations &amp; Risk Radar (Real-Time Backlog · Click any card or badge to fix)
            </span>
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: 12,
            marginBottom: 20,
          }}>
            {riskCards.map(card => {
              const palette =
                card.tone === 'danger' ? { accent: '#dc2626', bg: 'rgba(239,68,68,0.06)', border: 'rgba(239,68,68,0.32)' }
                : card.tone === 'warn' ? { accent: '#d97706', bg: 'rgba(245,158,11,0.06)', border: 'rgba(245,158,11,0.32)' }
                : card.tone === 'info' ? { accent: '#4f46e5', bg: 'rgba(99,102,241,0.06)', border: 'rgba(99,102,241,0.32)' }
                : { accent: '#059669', bg: 'var(--bg-surface)', border: 'var(--border)' }

              return (
                <div
                  key={card.id}
                  onClick={card.onClick}
                  style={{
                    background: palette.bg,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 14,
                    padding: '14px 16px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    transition: 'transform 0.14s ease, box-shadow 0.14s ease',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.transform = 'translateY(-2px)'
                    e.currentTarget.style.boxShadow = '0 8px 20px rgba(15,23,42,0.08)'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.transform = 'none'
                    e.currentTarget.style.boxShadow = 'none'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        {card.icon} {card.title}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
                        <span style={{ fontSize: '1.7rem', fontWeight: 900, lineHeight: 1, color: palette.accent }}>
                          {Number(card.primary).toLocaleString()}
                        </span>
                        <span style={{ fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                          {card.primaryLabel}
                        </span>
                      </div>
                    </div>
                    <span style={{
                      fontSize: '0.68rem', fontWeight: 800, padding: '2px 7px', borderRadius: 99,
                      background: card.tone === 'ok' ? 'rgba(16,185,129,0.12)' : `${palette.accent}18`,
                      color: palette.accent, whiteSpace: 'nowrap',
                    }}>
                      {card.tone === 'ok' ? '✓ Clear' : 'Action →'}
                    </span>
                  </div>

                  {/* Actionable Sub-Chips */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {card.chips.map((ch, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={e => { e.stopPropagation(); ch.onClick() }}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 7,
                          fontSize: '0.7rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          border: `1px solid ${ch.danger ? 'rgba(239,68,68,0.35)' : 'var(--border)'}`,
                          background: ch.danger ? 'rgba(239,68,68,0.1)' : 'var(--bg-surface)',
                          color: ch.danger ? '#dc2626' : 'var(--text-secondary)',
                        }}
                      >
                        {ch.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>

          {/* ─── SECTION 2: FULFILLMENT PERFORMANCE + BACKLOG AGING & CS CALLS ─── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 14, marginBottom: 18 }}>

            {/* Fulfillment Pipeline & Delivery Performance */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  📊 Fulfillment &amp; Delivery Performance ({RANGE_OPTIONS.find(r => r.id === range)?.label})
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                  {(perf.total_orders || 0).toLocaleString()} Total Orders
                </span>
              </div>

              <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* 6 Compact Funnel Counters */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                  {[
                    { label: 'Pending',    val: perf.pending || 0,    color: '#6366f1', onClick: () => openSearch('Pending') },
                    { label: 'Booked',     val: perf.booked || 0,     color: '#0284c7', onClick: () => openSearch('Booked') },
                    { label: 'In Transit', val: perf.in_transit || 0, color: '#d97706', onClick: () => openSearch('[IN TRANSIT]') },
                    { label: 'Delivered',  val: perf.delivered || 0,  color: '#059669', onClick: () => openSearch('Delivered') },
                    { label: 'Returned',   val: perf.returned || 0,   color: '#dc2626', onClick: () => openSearch('[RETURNED]') },
                    { label: 'Cancelled',  val: perf.cancelled || 0,  color: '#64748b', onClick: () => openSearch('Cancelled') },
                  ].map(m => (
                    <button
                      key={m.label}
                      type="button"
                      onClick={m.onClick}
                      style={{
                        textAlign: 'left', padding: '9px 11px', borderRadius: 10, cursor: 'pointer',
                        background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{m.label}</div>
                      <div style={{ fontSize: '1.18rem', fontWeight: 900, color: m.color, marginTop: 2 }}>{m.val.toLocaleString()}</div>
                    </button>
                  ))}
                </div>

                {/* Concluded Delivery vs RTO Progress Bars */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <StatBar icon="✅" label="Delivery Rate (of concluded)" value={perf.delivery_rate || 0} color="#059669" />
                  <StatBar icon="↩️" label="RTO Rate (of concluded)" value={perf.rto_rate || 0} color="#dc2626" />
                  <StatBar icon="🚫" label="Cancellation Rate (of total)" value={perf.cancel_rate || 0} color="#64748b" />
                </div>
              </div>
            </div>

            {/* Pending Backlog Aging + CS Power Dialer Today */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  ⏱️ Unbooked Backlog Aging &amp; Today&apos;s CS Calls
                </span>
                <button
                  type="button"
                  onClick={() => openSearch('Pending')}
                  style={{
                    background: 'none', border: 'none', color: 'var(--brand)',
                    fontSize: '0.73rem', fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  Open Pending Queue →
                </button>
              </div>

              <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Aging Strip */}
                <div>
                  <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                    Unbooked Orders Age Breakdown
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                    {aging.map(b => {
                      const c = b.count === 0 ? 'var(--text-muted)'
                        : b.tone === 'danger' ? '#dc2626'
                        : b.tone === 'warn' ? '#d97706'
                        : '#059669'
                      return (
                        <button
                          key={b.label}
                          type="button"
                          onClick={() => openSearch('[UNBOOKED]')}
                          style={{
                            padding: '9px 6px', borderRadius: 10, cursor: 'pointer', textAlign: 'center',
                            background: b.count > 0 && b.tone === 'danger' ? 'rgba(239,68,68,0.09)' : 'var(--bg-elevated)',
                            border: `1px solid ${b.count > 0 && b.tone === 'danger' ? 'rgba(239,68,68,0.35)' : 'var(--border)'}`,
                          }}
                        >
                          <div style={{ fontSize: '1.1rem', fontWeight: 900, color: c }}>{b.count}</div>
                          <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', marginTop: 2 }}>{b.label}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* CS Power Dialer Today Scorecard */}
                <div style={{
                  padding: '12px 14px', borderRadius: 12,
                  background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      📞 CS Calling Performance (Today PKT)
                    </span>
                    <span style={{
                      fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
                      background: 'rgba(16,185,129,0.12)', color: '#059669',
                    }}>
                      {csToday.confirm_rate || 0}% Confirm Rate
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6, textAlign: 'center' }}>
                    {[
                      { l: 'Dialed', v: csToday.total_calls || 0, c: 'var(--text-primary)' },
                      { l: 'Confirmed', v: csToday.confirmed || 0, c: '#059669' },
                      { l: 'No Ans', v: csToday.no_answer || 0, c: '#d97706' },
                      { l: 'Callback', v: csToday.callback || 0, c: '#2563eb' },
                      { l: 'Cancel', v: csToday.cancelled || 0, c: '#dc2626' },
                    ].map(x => (
                      <div key={x.l} style={{ padding: '6px 4px', borderRadius: 8, background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
                        <div style={{ fontSize: '1rem', fontWeight: 900, color: x.c }}>{x.v}</div>
                        <div style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--text-muted)' }}>{x.l}</div>
                      </div>
                    ))}
                  </div>
                  {Array.isArray(csToday.agents) && csToday.agents.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                      {csToday.agents.map(a => (
                        <span key={a.agent_name} style={{
                          fontSize: '0.69rem', fontWeight: 700, padding: '2px 8px', borderRadius: 99,
                          background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--text-secondary)',
                        }}>
                          👤 {a.agent_name}: <strong>{a.total}</strong> calls ({a.confirmed} ✓)
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ─── SECTION 3: COURIER PERFORMANCE COMPARISON TABLE ─── */}
          <div style={{ ...panelStyle, marginBottom: 18 }}>
            <div style={panelHeaderStyle}>
              <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                🚚 Courier Operations Performance ({RANGE_OPTIONS.find(r => r.id === range)?.label})
              </span>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                Delivery%, RTO%, Stuck &amp; Unpaid COD per Courier
              </span>
            </div>

            {couriers.length === 0 ? (
              <div style={{ padding: '22px', textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                No dispatched courier orders found in this date range.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', textAlign: 'left' }}>
                      {['Courier', 'Dispatched', 'Delivered', 'In Transit', 'Returned (RTO)', 'Delivery %', 'RTO %', 'Stuck >48h', 'Unpaid COD'].map(h => (
                        <th key={h} style={{ padding: '9px 14px', fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {couriers.map(c => (
                      <tr key={c.courier} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '10px 14px', fontWeight: 800, color: 'var(--text-primary)' }}>{c.courier}</td>
                        <td style={{ padding: '10px 14px', fontWeight: 700 }}>{c.total.toLocaleString()}</td>
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: '#059669' }}>{c.delivered.toLocaleString()}</td>
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: '#d97706' }}>{c.in_transit.toLocaleString()}</td>
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: '#dc2626' }}>{c.returned.toLocaleString()}</td>
                        <td style={{ padding: '10px 14px' }}>
                          <span style={{
                            padding: '2px 8px', borderRadius: 99, fontWeight: 800, fontSize: '0.73rem',
                            background: c.delivery_rate >= 75 ? 'rgba(16,185,129,0.12)' : c.delivery_rate >= 55 ? 'rgba(245,158,11,0.13)' : 'rgba(239,68,68,0.12)',
                            color: c.delivery_rate >= 75 ? '#059669' : c.delivery_rate >= 55 ? '#d97706' : '#dc2626',
                          }}>
                            {c.delivery_rate}%
                          </span>
                        </td>
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: c.rto_rate >= 25 ? '#dc2626' : 'var(--text-secondary)' }}>
                          {c.rto_rate}%
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          <button
                            type="button"
                            onClick={() => openSearch('[STUCK PIPELINE]', { keyword: `courier:${c.courier}` })}
                            style={{
                              padding: '2px 8px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.73rem',
                              border: `1px solid ${c.stuck > 0 ? 'rgba(239,68,68,0.35)' : 'var(--border)'}`,
                              background: c.stuck > 0 ? 'rgba(239,68,68,0.1)' : 'transparent',
                              color: c.stuck > 0 ? '#dc2626' : 'var(--text-muted)',
                            }}
                          >
                            {c.stuck}
                          </button>
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          <button
                            type="button"
                            onClick={() => openSearch('[UNPAID DELIVERED]', { keyword: `courier:${c.courier}` })}
                            style={{
                              padding: '2px 8px', borderRadius: 7, cursor: 'pointer', fontWeight: 800, fontSize: '0.73rem',
                              border: `1px solid ${c.unpaid_delivered > 0 ? 'rgba(245,158,11,0.38)' : 'var(--border)'}`,
                              background: c.unpaid_delivered > 0 ? 'rgba(245,158,11,0.12)' : 'transparent',
                              color: c.unpaid_delivered > 0 ? '#d97706' : 'var(--text-muted)',
                            }}
                          >
                            {c.unpaid_delivered}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ─── SECTION 4: CATALOG / INVENTORY WATCHLIST + QUICK OPS LAUNCHPAD ─── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>

            {/* Live SKU / Continue Selling / PO Missing Action Watchlist */}
            <div style={panelStyle}>
              <div style={{ ...panelHeaderStyle, flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  🔍 Inventory &amp; SKU Action Watchlist
                </span>
                <div style={{ display: 'inline-flex', gap: 4 }}>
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
                        padding: '4px 9px', borderRadius: 7, fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer',
                        border: `1px solid ${watchTab === t.id ? 'var(--brand)' : 'var(--border)'}`,
                        background: watchTab === t.id ? 'var(--brand-glow)' : 'var(--bg-surface)',
                        color: watchTab === t.id ? 'var(--brand)' : 'var(--text-secondary)',
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {watchItems.length === 0 ? (
                  <div style={{ padding: '22px 10px', textAlign: 'center', fontSize: '0.8rem', color: '#059669', fontWeight: 700 }}>
                    ✅ Clean! Zero items flagged in this watchlist.
                  </div>
                ) : (
                  watchItems.map(item => (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
                        padding: '8px 11px', borderRadius: 9,
                        background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                        fontSize: '0.78rem',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.parent_title}
                          {item.variant_title && item.variant_title !== 'Default Title' ? ` — ${item.variant_title}` : ''}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                          SKU: {item.sku ? item.sku : 'MISSING'}
                        </div>
                      </div>
                      <span style={{
                        fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99, flexShrink: 0,
                        background: (Number(item.inventory_qty) || 0) <= 0 ? 'rgba(239,68,68,0.12)' : 'rgba(59,130,246,0.12)',
                        color: (Number(item.inventory_qty) || 0) <= 0 ? '#dc2626' : '#2563eb',
                      }}>
                        Qty: {item.inventory_qty ?? 0}
                      </span>
                    </div>
                  ))
                )}

                <button
                  type="button"
                  onClick={() => navigate(watchTab === 'po_missing' ? '/po-ledger' : '/costing')}
                  className="btn btn-secondary btn-sm"
                  style={{ alignSelf: 'flex-end', marginTop: 4, fontWeight: 700 }}
                >
                  {watchTab === 'po_missing' ? 'Open PO & Ledger →' : 'Fix in Costing & Watchdog →'}
                </button>
              </div>
            </div>

            {/* Quick Ops Launchpad */}
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  ⚡ Quick Operations Launchpad
                </span>
              </div>
              <div style={{ padding: '12px 14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {quickLinks.map(a => (
                  <button
                    key={a.href}
                    type="button"
                    onClick={() => navigate(a.href)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left',
                      padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
                      background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                      transition: 'all 0.14s',
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.borderColor = a.accent
                      e.currentTarget.style.background = `${a.accent}12`
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.borderColor = 'var(--border)'
                      e.currentTarget.style.background = 'var(--bg-elevated)'
                    }}
                  >
                    <div style={{
                      width: 34, height: 34, borderRadius: 9, flexShrink: 0,
                      background: `${a.accent}18`, border: `1px solid ${a.accent}35`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem',
                    }}>{a.icon}</div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>{a.label}</div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 1 }}>{a.desc}</div>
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

const panelStyle = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border)',
  borderRadius: 14,
  overflow: 'hidden',
  boxShadow: '0 2px 10px rgba(15,23,42,0.04)',
}

const panelHeaderStyle = {
  padding: '12px 16px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg-elevated)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
}

function StatBar({ icon, label, value, color }) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0))
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
        <span style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
          {icon} {label}
        </span>
        <span style={{ fontSize: '0.76rem', fontWeight: 800, color }}>{pct}%</span>
      </div>
      <div style={{ height: 7, borderRadius: 99, background: 'var(--bg-elevated)', border: '1px solid var(--border)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 99, transition: 'width 0.35s ease' }} />
      </div>
    </div>
  )
}
