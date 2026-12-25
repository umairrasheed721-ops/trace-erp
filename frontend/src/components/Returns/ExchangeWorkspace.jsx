import { useState, useMemo } from 'react'
import { ExchangeQuickBanner } from './ReturnsGuidePanel'
import useIsMobile from '../../hooks/useIsMobile'

const formatShortItems = (row) => {
  if (row?.line_items) {
    try {
      const items = typeof row.line_items === 'string' ? JSON.parse(row.line_items) : row.line_items
      if (Array.isArray(items) && items.length > 0) {
        return items.map(it => {
          const title = it.title || it.name || ''
          const v = it.variant_title && it.variant_title !== 'Default Title' ? ` (${it.variant_title})` : ''
          return `${title}${v} ×${it.quantity || it.qty || 1}`
        }).join(', ')
      }
    } catch (_) {}
  }
  return row?.product_titles || ''
}

export default function ExchangeWorkspace({
  activeReplacements = [],
  overdueReplCount = 0,
  loadingReplacements = false,
  onRefreshReplacements,
  exchangeQuery,
  setExchangeQuery,
  exchangeSearching,
  exchangeMatches,
  selectedExchangeOrder,
  selectedReturnItems,
  setSelectedReturnItems,
  exchangeNote,
  setExchangeNote,
  clearReplOrderId,
  setClearReplOrderId,
  gotDeliveryCharges,
  setGotDeliveryCharges,
  setDeliveryChoiceTouched,
  processingExchange,
  clearingTagId,
  refundingShipping,
  onInitSelection,
  onLookup,
  onProcessPartialExchange,
  onClearReplacementTag,
  onRefundShippingOnly,
  onOpenFullGuide
}) {
  const isMobile = useIsMobile(820)
  const [watchlistOpen, setWatchlistOpen] = useState(true)
  const [watchlistFilter, setWatchlistFilter] = useState('all') // 'all' | 'overdue'
  const [watchlistSearch, setWatchlistSearch] = useState('')

  const filteredWatchlist = useMemo(() => {
    const q = watchlistSearch.trim().toLowerCase()
    return activeReplacements.filter(r => {
      if (watchlistFilter === 'overdue' && !r.is_overdue) return false
      if (!q) return true
      return (
        String(r.ref_number || '').toLowerCase().includes(q) ||
        String(r.customer_name || '').toLowerCase().includes(q) ||
        String(r.phone || '').toLowerCase().includes(q) ||
        String(r.tracking_number || '').toLowerCase().includes(q)
      )
    })
  }, [activeReplacements, watchlistFilter, watchlistSearch])

  const selectedStats = useMemo(() => {
    if (!selectedExchangeOrder) return { units: 0, restockUnits: 0, damagedUnits: 0, value: 0, allReturned: false }
    const items = selectedExchangeOrder.parsed_items || []
    let units = 0
    let restockUnits = 0
    let damagedUnits = 0
    let value = 0
    for (const it of items) {
      const sel = selectedReturnItems[it.idx]
      if (!sel?.checked) continue
      const qty = Math.max(0, sel.quantity || 0)
      units += qty
      if (sel.qc_status === 'damaged') damagedUnits += qty
      else if (sel.restock) restockUnits += qty
      value += (parseFloat(it.price || 0) * qty)
    }
    const allReturned = items.length > 0 && items.every(it => (it.remaining_qty || 0) <= 0)
    return { units, restockUnits, damagedUnits, value, allReturned }
  }, [selectedExchangeOrder, selectedReturnItems])

  const isSelectedOrderReplacementTagged = useMemo(() => {
    if (!selectedExchangeOrder) return false
    const t = String(selectedExchangeOrder.tags || '').toLowerCase()
    return t.includes('replacement') && !t.includes('replacement-cleared') && !t.includes('replacement_cleared')
  }, [selectedExchangeOrder])

  const activeStep = !selectedExchangeOrder ? 1 : (selectedStats.units === 0 ? 2 : 3)

  const handleLoadFromWatchlist = (rep) => {
    const targetQuery = rep.original_order?.ref_number || rep.phone || rep.ref_number || ''
    if (!targetQuery) return
    setExchangeQuery(targetQuery)
    onLookup(targetQuery)
  }

  return (
    <div style={{ padding: isMobile ? 12 : 20, display: 'flex', flexDirection: 'column', gap: isMobile ? 12 : 18 }}>
      {/* Contextual Exchange SOP Banner */}
      <ExchangeQuickBanner
        onOpenFullGuide={onOpenFullGuide}
        activeReplCount={activeReplacements.length}
        overdueReplCount={overdueReplCount}
      />

      {/* LIVE ACTIVE REPLACEMENTS WATCHLIST */}
      <div style={{
        border: `1px solid ${overdueReplCount > 0 ? 'rgba(239, 68, 68, 0.32)' : 'var(--border)'}`,
        borderRadius: 12,
        overflow: 'hidden',
        background: 'var(--bg-surface)'
      }}>
        <div
          onClick={() => setWatchlistOpen(v => !v)}
          style={{
            padding: '12px 16px',
            background: overdueReplCount > 0 ? 'rgba(239, 68, 68, 0.05)' : 'var(--bg-elevated)',
            borderBottom: watchlistOpen ? '1px solid var(--border)' : 'none',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            cursor: 'pointer'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
              🏷️ Active &apos;replacement&apos; Watchlist ({activeReplacements.length})
            </span>
            {overdueReplCount > 0 ? (
              <span style={{
                fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
                background: 'rgba(239, 68, 68, 0.14)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.35)'
              }}>
                🔴 {overdueReplCount} Overdue (&ge;7 days)
              </span>
            ) : (
              <span style={{
                fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 99,
                background: 'rgba(34, 197, 94, 0.12)', color: 'var(--green)'
              }}>
                ✅ 0 Overdue
              </span>
            )}
            <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
              — Orders awaiting old item return or tag cleanup
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} onClick={e => e.stopPropagation()}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onRefreshReplacements}
              disabled={loadingReplacements}
              style={{ fontSize: '0.72rem', padding: '4px 10px' }}
            >
              {loadingReplacements ? '⏳ Syncing...' : '↻ Refresh'}
            </button>
            <button
              type="button"
              onClick={() => setWatchlistOpen(v => !v)}
              style={{
                background: 'none', border: 'none', color: 'var(--text-muted)',
                fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', padding: '4px 6px'
              }}
            >
              {watchlistOpen ? '▾ Hide' : '▸ Expand'}
            </button>
          </div>
        </div>

        {watchlistOpen && (
          <div style={{ padding: '12px 16px' }}>
            {activeReplacements.length > 0 ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {[
                      { id: 'all', label: `All Open (${activeReplacements.length})` },
                      { id: 'overdue', label: `🔴 Overdue ≥7d (${overdueReplCount})` }
                    ].map(pill => (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setWatchlistFilter(pill.id)}
                        style={{
                          padding: '4px 10px', borderRadius: 8, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                          background: watchlistFilter === pill.id ? 'var(--brand)' : 'var(--bg-elevated)',
                          color: watchlistFilter === pill.id ? '#fff' : 'var(--text-secondary)',
                          border: `1px solid ${watchlistFilter === pill.id ? 'var(--brand)' : 'var(--border)'}`
                        }}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                  {activeReplacements.length > 4 && (
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Filter watchlist by ref, name, phone..."
                      value={watchlistSearch}
                      onChange={e => setWatchlistSearch(e.target.value)}
                      style={{ width: isMobile ? '100%' : 220, fontSize: isMobile ? '0.82rem' : '0.74rem', padding: isMobile ? '6px 10px' : '4px 10px', height: isMobile ? 36 : 30 }}
                    />
                  )}
                </div>

                <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {filteredWatchlist.map(rep => (
                    <div
                      key={rep.id}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10,
                        padding: '10px 12px', borderRadius: 10,
                        background: rep.is_overdue ? 'rgba(239, 68, 68, 0.04)' : 'var(--bg-elevated)',
                        border: `1px solid ${rep.is_overdue ? 'rgba(239, 68, 68, 0.25)' : 'var(--border)'}`
                      }}
                    >
                      <div style={{ minWidth: 220, flex: '1 1 280px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                            {rep.ref_number || `#${rep.id}`}
                          </span>
                          <span style={{
                            fontSize: '0.67rem', fontWeight: 800, padding: '1px 7px', borderRadius: 6,
                            background: rep.is_overdue ? 'rgba(239, 68, 68, 0.14)' : 'rgba(245, 158, 11, 0.14)',
                            color: rep.is_overdue ? '#ef4444' : '#d97706'
                          }}>
                            {rep.is_overdue ? `🔴 ${rep.age_days}d OVERDUE` : `⏱️ ${rep.age_days}d ago`}
                          </span>
                          <span className="badge" style={{
                            fontSize: '0.67rem', padding: '1px 7px',
                            background: 'rgba(99, 102, 241, 0.1)', color: '#6366f1'
                          }}>
                            {rep.delivery_status || 'Pending'}
                          </span>
                          {rep.original_order && (
                            <span style={{
                              fontSize: '0.68rem', fontWeight: 700, padding: '1px 7px', borderRadius: 6,
                              background: 'rgba(34, 197, 94, 0.1)', color: 'var(--green)'
                            }}>
                              Orig: {rep.original_order.ref_number} ({rep.original_order.delivery_status})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 3 }}>
                          <strong>{rep.customer_name}</strong> · {rep.phone || 'No Phone'} · Rs {Math.round(parseFloat(rep.price || 0)).toLocaleString()}
                          {formatShortItems(rep) && (
                            <span style={{ marginLeft: 6, opacity: 0.85 }}>· {formatShortItems(rep).slice(0, 70)}</span>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-brand btn-sm"
                          onClick={() => handleLoadFromWatchlist(rep)}
                          style={{ fontSize: '0.72rem', padding: '5px 11px', fontWeight: 700 }}
                        >
                          {rep.original_order ? `🔄 Load ${rep.original_order.ref_number}` : '🔍 Lookup Customer'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={clearingTagId === rep.id}
                          onClick={() => onClearReplacementTag(rep.id, rep.ref_number)}
                          style={{ fontSize: '0.72rem', padding: '5px 10px' }}
                          title="Remove 'replacement' tag in ERP & Shopify without restocking an item"
                        >
                          {clearingTagId === rep.id ? '⏳...' : '🧹 Clear Tag'}
                        </button>
                      </div>
                    </div>
                  ))}
                  {filteredWatchlist.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '14px 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      No matching open replacement orders.
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: '14px 8px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                ✅ All clear — no open <code>replacement</code> tagged orders awaiting return right now.
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3-STEP PROGRESS BAR + ORDER LOOKUP */}
      <div style={{
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }}>
        {/* 3-Step Visual Breadcrumb */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {[
            { num: 1, label: 'Find Original Delivered Order' },
            { num: 2, label: 'Select Returned Item(s) & QC' },
            { num: 3, label: 'Delivery Fee, Clear Tag & Process' }
          ].map((s, i) => {
            const done = activeStep > s.num
            const current = activeStep === s.num
            return (
              <div key={s.num} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '4px 10px', borderRadius: 99, fontSize: '0.73rem', fontWeight: 700,
                  background: current ? 'var(--brand)' : done ? 'rgba(34, 197, 94, 0.14)' : 'var(--bg-surface)',
                  color: current ? '#fff' : done ? 'var(--green)' : 'var(--text-muted)',
                  border: `1px solid ${current ? 'var(--brand)' : done ? 'rgba(34, 197, 94, 0.3)' : 'var(--border)'}`
                }}>
                  <span>{done ? '✓' : s.num}</span>
                  <span>{s.label}</span>
                </div>
                {i < 2 && <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>→</span>}
              </div>
            )
          })}
        </div>

        {/* Search Input */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="text"
            className="form-input"
            placeholder="Enter Original Order Ref (#TR33500), Tracking #, or Customer Phone (03xx)..."
            value={exchangeQuery}
            onChange={e => setExchangeQuery(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && onLookup()}
            style={{ flex: '1 1 280px', height: 40, fontSize: '0.86rem' }}
          />
          <button
            type="button"
            className="btn btn-brand"
            onClick={() => onLookup()}
            disabled={exchangeSearching || !exchangeQuery.trim()}
            style={{ height: 40, padding: '0 20px', fontWeight: 700, whiteSpace: 'nowrap' }}
          >
            {exchangeSearching ? '⏳ Searching...' : '🔍 Lookup Order'}
          </button>
        </div>

        {/* Multi-Order Selector Chips */}
        {exchangeMatches.length > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', paddingTop: 4 }}>
            <span style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--text-muted)' }}>
              Found {exchangeMatches.length} orders for this search (pick the ORIGINAL Delivered order):
            </span>
            {exchangeMatches.map(m => {
              const active = selectedExchangeOrder?.id === m.id
              const isRepl = String(m.tags || '').toLowerCase().includes('replacement') && !String(m.tags || '').toLowerCase().includes('replacement-cleared')
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onInitSelection(m)}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 16,
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: active ? 'var(--brand)' : 'var(--bg-surface)',
                    color: active ? '#fff' : 'var(--text-primary)',
                    border: `1px solid ${active ? 'var(--brand)' : (isRepl ? 'rgba(245, 158, 11, 0.5)' : 'var(--border)')}`
                  }}
                >
                  {isRepl ? '🏷️ ' : ''}{m.ref_number || `#${m.id}`} · {m.delivery_status} · Rs {Math.round(parseFloat(m.price || 0)).toLocaleString()}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* SELECTED ORDER WORKSPACE */}
      {selectedExchangeOrder ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Guardrail warning if user clicked the replacement order itself */}
          {isSelectedOrderReplacementTagged && (
            <div style={{
              padding: '11px 14px', borderRadius: 10,
              background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)',
              fontSize: '0.78rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 10
            }}>
              <span style={{ fontSize: '1.1rem' }}>⚠️</span>
              <div>
                <strong>Heads up!</strong> You selected an order tagged <code>replacement</code> ({selectedExchangeOrder.ref_number}). For standard size/item exchanges, pick the customer&apos;s <strong>ORIGINAL Delivered order</strong> above — unless the customer also returned an item from this replacement order itself.
              </div>
            </div>
          )}

          <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', background: 'var(--bg-surface)' }}>
            {/* Order Header */}
            <div style={{
              padding: '14px 16px',
              background: 'var(--bg-elevated)',
              borderBottom: '1px solid var(--border)',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10
            }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-primary)' }}>
                    {selectedExchangeOrder.ref_number || `Order #${selectedExchangeOrder.id}`}
                  </span>
                  <span className="badge" style={{
                    background: String(selectedExchangeOrder.delivery_status || '').toLowerCase() === 'delivered' ? 'rgba(34,197,94,0.14)' : 'rgba(245,158,11,0.14)',
                    color: String(selectedExchangeOrder.delivery_status || '').toLowerCase() === 'delivered' ? 'var(--green)' : '#d97706',
                    fontWeight: 700
                  }}>
                    {selectedExchangeOrder.delivery_status || 'Unknown'}
                  </span>
                  <span style={{
                    fontSize: '0.76rem', fontWeight: 800, color: '#16a34a',
                    background: 'rgba(22, 163, 74, 0.08)', padding: '2px 8px', borderRadius: 6
                  }}>
                    Current Price: Rs {Math.round(parseFloat(selectedExchangeOrder.price || 0)).toLocaleString()}
                  </span>
                  {selectedExchangeOrder.order_date && (
                    <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                      📅 {selectedExchangeOrder.order_date.substring(0, 10)}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 4 }}>
                  👤 {selectedExchangeOrder.customer_name} · 📞 {selectedExchangeOrder.phone || 'No Phone'} · 🚚 <strong style={{ fontFamily: 'monospace' }}>{selectedExchangeOrder.tracking_number || 'N/A'}</strong> ({selectedExchangeOrder.courier || '—'})
                </div>
              </div>
              <span style={{
                fontSize: '0.72rem', fontWeight: 700, padding: '5px 11px', borderRadius: 8,
                background: 'rgba(34,197,94,0.1)', color: 'var(--green)', border: '1px solid rgba(34,197,94,0.28)'
              }}>
                🛡️ Status stays {selectedExchangeOrder.delivery_status || 'Delivered'} (PNL Safe)
              </span>
            </div>

            {/* Linked Active Replacements Banner */}
            {selectedExchangeOrder.active_replacements && selectedExchangeOrder.active_replacements.length > 0 && (
              <div style={{
                padding: '12px 16px',
                background: 'rgba(245, 158, 11, 0.07)',
                borderBottom: '1px solid rgba(245, 158, 11, 0.25)',
                display: 'flex', flexDirection: 'column', gap: 8
              }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#d97706' }}>
                  🏷️ Linked Active &apos;replacement&apos; Order(s) Found for This Customer:
                </div>
                {selectedExchangeOrder.active_replacements.map(rep => {
                  const isOverdue = (rep.age_days || 0) >= 7
                  return (
                    <div key={rep.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: '0.78rem' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={clearReplOrderId === rep.id}
                          onChange={e => setClearReplOrderId(e.target.checked ? rep.id : null)}
                        />
                        <span>
                          Auto-clear <code>replacement</code> tag on <strong>{rep.ref_number || `#${rep.id}`}</strong> ({rep.delivery_status} · {rep.age_days ?? 0}d ago)
                        </span>
                        {isOverdue && (
                          <span style={{
                            fontSize: '0.68rem', fontWeight: 800, color: '#ef4444',
                            background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
                            padding: '1px 6px', borderRadius: 6
                          }}>
                            🔴 OVERDUE
                          </span>
                        )}
                      </label>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={clearingTagId === rep.id}
                        onClick={() => onClearReplacementTag(rep.id, rep.ref_number)}
                        style={{ fontSize: '0.72rem', padding: '3px 10px' }}
                      >
                        {clearingTagId === rep.id ? '⏳ Clearing...' : '🧹 Clear Tag Only'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Line Items: Native Mobile Cards on Phone, Table on Desktop */}
            {isMobile ? (
              <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                {(selectedExchangeOrder.parsed_items || []).map(it => {
                  const sel = selectedReturnItems[it.idx] || { checked: false, quantity: 1, qc_status: 'good', restock: true }
                  const fullyReturned = (it.remaining_qty || 0) <= 0
                  return (
                    <div
                      key={it.idx}
                      style={{
                        background: sel.checked ? 'rgba(168,85,247,0.08)' : 'var(--bg-elevated)',
                        border: sel.checked ? '1.5px solid var(--brand)' : '1px solid var(--border-bright)',
                        borderRadius: 11,
                        padding: '10px 11px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        opacity: fullyReturned ? 0.65 : 1
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, cursor: fullyReturned ? 'default' : 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={fullyReturned}
                          checked={Boolean(sel.checked)}
                          onChange={e => setSelectedReturnItems(prev => ({
                            ...prev,
                            [it.idx]: { ...sel, checked: e.target.checked, quantity: e.target.checked ? Math.max(1, sel.quantity || 1) : sel.quantity }
                          }))}
                          style={{ width: 19, height: 19, marginTop: 2, accentColor: 'var(--brand)', flexShrink: 0 }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{it.title}</div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                            {it.variant_title && it.variant_title !== 'Default Title' && (
                              <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>{it.variant_title}</span>
                            )}
                            {it.sku && <span style={{ fontFamily: 'monospace' }}>SKU: {it.sku}</span>}
                            {it.price > 0 && <span style={{ color: '#16a34a', fontWeight: 800 }}>Rs {Math.round(it.price).toLocaleString()}</span>}
                            <span>Ordered: <strong>{it.ordered_qty}</strong>{it.already_returned_qty > 0 ? ` (${it.already_returned_qty} ret.)` : ''}</span>
                            {fullyReturned && <span style={{ color: 'var(--green)', fontWeight: 800 }}>✅ Returned</span>}
                          </div>
                        </div>
                      </label>
                      {!fullyReturned && (
                        <div style={{ display: 'grid', gridTemplateColumns: '78px minmax(0, 1fr)', gap: 8, alignItems: 'center' }}>
                          <div>
                            <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 2 }}>Return Qty</div>
                            <input
                              type="number"
                              min={1}
                              max={Math.max(1, it.remaining_qty || 1)}
                              disabled={!sel.checked}
                              value={sel.quantity || 1}
                              onChange={e => {
                                const val = Math.max(1, Math.min(it.remaining_qty || 1, parseInt(e.target.value, 10) || 1))
                                setSelectedReturnItems(prev => ({ ...prev, [it.idx]: { ...sel, quantity: val } }))
                              }}
                              className="form-input"
                              style={{ width: '100%', textAlign: 'center', padding: '6px 6px', fontSize: '0.84rem', fontWeight: 800 }}
                            />
                          </div>
                          <div>
                            <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 2 }}>QC &amp; Shopify Restock</div>
                            <select
                              disabled={!sel.checked}
                              className="form-input"
                              value={sel.qc_status === 'damaged' ? 'damaged' : (sel.restock ? 'good_restock' : 'good_norestock')}
                              onChange={e => {
                                const v = e.target.value
                                setSelectedReturnItems(prev => ({
                                  ...prev,
                                  [it.idx]: {
                                    ...sel,
                                    qc_status: v === 'damaged' ? 'damaged' : 'good',
                                    restock: v === 'good_restock'
                                  }
                                }))
                              }}
                              style={{ fontSize: '0.78rem', padding: '6px 8px', width: '100%' }}
                            >
                              <option value="good_restock">✅ Good — Restock (+Qty)</option>
                              <option value="good_norestock">📝 Good — Log Only</option>
                              <option value="damaged">⚠️ Damaged — No Restock</option>
                            </select>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="order-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ width: 44, padding: '10px 16px' }}>Pick</th>
                    <th>Product / Variant / Unit Price</th>
                    <th style={{ textAlign: 'center' }}>Ordered / Returned</th>
                    <th style={{ textAlign: 'center' }}>Return Qty</th>
                    <th>QC Condition &amp; Shopify Restock</th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedExchangeOrder.parsed_items || []).map(it => {
                    const sel = selectedReturnItems[it.idx] || { checked: false, quantity: 1, qc_status: 'good', restock: true }
                    const fullyReturned = (it.remaining_qty || 0) <= 0
                    return (
                      <tr key={it.idx} style={{ background: sel.checked ? 'rgba(168,85,247,0.06)' : 'transparent' }}>
                        <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            disabled={fullyReturned}
                            checked={Boolean(sel.checked)}
                            onChange={e => setSelectedReturnItems(prev => ({
                              ...prev,
                              [it.idx]: { ...sel, checked: e.target.checked, quantity: e.target.checked ? Math.max(1, sel.quantity || 1) : sel.quantity }
                            }))}
                          />
                        </td>
                        <td>
                          <div style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{it.title}</div>
                          <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                            {it.variant_title && it.variant_title !== 'Default Title' && (
                              <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{it.variant_title}</span>
                            )}
                            {it.sku && <span style={{ fontFamily: 'monospace' }}>SKU: {it.sku}</span>}
                            {it.price > 0 && (
                              <span style={{ color: '#16a34a', fontWeight: 700 }}>Rs {Math.round(it.price).toLocaleString()}/unit</span>
                            )}
                            {fullyReturned && (
                              <span style={{ color: 'var(--green)', fontWeight: 800 }}>✅ Already Returned</span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'center', fontSize: '0.8rem' }}>
                          <strong>{it.ordered_qty}</strong>
                          {it.already_returned_qty > 0 && (
                            <span style={{ color: 'var(--brand)', marginLeft: 5, fontWeight: 700 }}>
                              ({it.already_returned_qty} ret.)
                            </span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="number"
                            min={1}
                            max={Math.max(1, it.remaining_qty || 1)}
                            disabled={fullyReturned || !sel.checked}
                            value={sel.quantity || 1}
                            onChange={e => {
                              const val = Math.max(1, Math.min(it.remaining_qty || 1, parseInt(e.target.value, 10) || 1))
                              setSelectedReturnItems(prev => ({ ...prev, [it.idx]: { ...sel, quantity: val } }))
                            }}
                            className="form-input"
                            style={{ width: 64, textAlign: 'center', padding: '4px 6px', fontSize: '0.82rem' }}
                          />
                        </td>
                        <td>
                          <select
                            disabled={fullyReturned || !sel.checked}
                            className="form-input"
                            value={sel.qc_status === 'damaged' ? 'damaged' : (sel.restock ? 'good_restock' : 'good_norestock')}
                            onChange={e => {
                              const v = e.target.value
                              setSelectedReturnItems(prev => ({
                                ...prev,
                                [it.idx]: {
                                  ...sel,
                                  qc_status: v === 'damaged' ? 'damaged' : 'good',
                                  restock: v === 'good_restock'
                                }
                              }))
                            }}
                            style={{ fontSize: '0.78rem', padding: '5px 8px', width: 'auto' }}
                          >
                            <option value="good_restock">✅ Good — Restock Shopify (+Qty)</option>
                            <option value="good_norestock">📝 Good — Log Only (No Shopify Restock)</option>
                            <option value="damaged">⚠️ Damaged — Do Not Restock</option>
                          </select>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            )}

            {/* Delivery Charges Control OR Already-Restocked Remaining Shipping Cleanup */}
            {(() => {
              const currentPrice = Math.round(parseFloat(selectedExchangeOrder.price || 0))
              if (selectedStats.allReturned && currentPrice > 0) {
                return (
                  <div style={{
                    padding: '13px 16px',
                    background: 'rgba(239, 68, 68, 0.06)',
                    borderTop: '1px solid rgba(239, 68, 68, 0.25)',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10
                  }}>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-primary)' }}>
                      <strong>💸 Remaining Shipping Charge Detected (Rs {currentPrice.toLocaleString()})</strong>
                      <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
                        All items are already restocked. If customer did NOT pay delivery charges, zero it out below.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={refundingShipping}
                      onClick={() => onRefundShippingOnly(selectedExchangeOrder.id, selectedExchangeOrder.ref_number)}
                      style={{ borderColor: '#ef4444', color: '#ef4444', fontWeight: 700, padding: '6px 14px', whiteSpace: 'nowrap' }}
                    >
                      {refundingShipping ? '⏳ Zeroing...' : `💸 Zero Out Shipping (Rs ${currentPrice.toLocaleString()} → Rs 0)`}
                    </button>
                  </div>
                )
              }

              if (selectedStats.allReturned) return null

              return (
                <div style={{
                  padding: '13px 16px',
                  background: 'rgba(99, 102, 241, 0.05)',
                  borderTop: '1px solid var(--border)',
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12
                }}>
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      🚚 Got Delivery Charges from Customer?
                    </div>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
                      {gotDeliveryCharges
                        ? 'Delivery fee stays on the order — only returned item value is deducted (recommended for exchanges).'
                        : 'Delivery fee will ALSO be refunded in Shopify — full return becomes Rs 0.'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => { setDeliveryChoiceTouched(true); setGotDeliveryCharges(false) }}
                      style={{
                        padding: '6px 12px', borderRadius: 8, fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer',
                        background: !gotDeliveryCharges ? 'rgba(239,68,68,0.14)' : 'var(--bg-surface)',
                        color: !gotDeliveryCharges ? '#ef4444' : 'var(--text-muted)',
                        border: `1.5px solid ${!gotDeliveryCharges ? '#ef4444' : 'var(--border)'}`,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      ❌ No — Zero Out Shipping
                    </button>
                    <button
                      type="button"
                      onClick={() => { setDeliveryChoiceTouched(true); setGotDeliveryCharges(true) }}
                      style={{
                        padding: '6px 12px', borderRadius: 8, fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer',
                        background: gotDeliveryCharges ? 'rgba(34,197,94,0.14)' : 'var(--bg-surface)',
                        color: gotDeliveryCharges ? 'var(--green)' : 'var(--text-muted)',
                        border: `1.5px solid ${gotDeliveryCharges ? 'var(--green)' : 'var(--border)'}`,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      ✅ Yes — Keep Delivery Charges
                    </button>
                  </div>
                </div>
              )
            })()}

            {/* Live Impact Summary Strip */}
            {selectedStats.units > 0 && (
              <div style={{
                padding: '10px 16px',
                background: 'rgba(168, 85, 247, 0.05)',
                borderTop: '1px solid var(--border)',
                display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: '0.74rem'
              }}>
                <span style={{ fontWeight: 800, color: 'var(--text-primary)' }}>📊 Action Preview:</span>
                <span>
                  Restock Shopify &amp; FIFO: <strong style={{ color: 'var(--green)' }}>+{selectedStats.restockUnits} unit{selectedStats.restockUnits !== 1 ? 's' : ''}</strong>
                </span>
                {selectedStats.damagedUnits > 0 && (
                  <span>
                    Damaged (No Restock): <strong style={{ color: '#ef4444' }}>{selectedStats.damagedUnits}</strong>
                  </span>
                )}
                {selectedStats.value > 0 && (
                  <span>
                    Est. Item Deduction: <strong style={{ color: 'var(--brand)' }}>-Rs {Math.round(selectedStats.value).toLocaleString()}</strong>
                  </span>
                )}
                {clearReplOrderId && (
                  <span style={{ color: '#d97706', fontWeight: 700 }}>
                    + 🧹 Clear <code>replacement</code> tag
                  </span>
                )}
              </div>
            )}

            {/* Action Footer */}
            <div style={{
              padding: '14px 16px',
              background: 'var(--bg-elevated)',
              borderTop: '1px solid var(--border)',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10
            }}>
              <input
                type="text"
                className="form-input"
                placeholder="Audit note (e.g. Size swap L → XL, received via TCS, customer paid Rs 200)..."
                value={exchangeNote}
                onChange={e => setExchangeNote(e.target.value)}
                style={{ flex: '1 1 260px', height: 38, fontSize: '0.8rem' }}
              />
              <button
                type="button"
                className="btn btn-brand"
                disabled={processingExchange || selectedStats.units === 0}
                onClick={onProcessPartialExchange}
                style={{ height: 38, padding: '0 22px', fontWeight: 700, whiteSpace: 'nowrap' }}
              >
                {processingExchange
                  ? '⏳ Processing Partial Return...'
                  : `✅ Process Partial Return (${selectedStats.units} unit${selectedStats.units !== 1 ? 's' : ''})`}
              </button>
            </div>
          </div>

          {/* Past Partial Returns Timeline for Selected Order */}
          {selectedExchangeOrder.past_partial_returns && selectedExchangeOrder.past_partial_returns.length > 0 && (
            <div style={{
              border: '1px solid var(--border)', borderRadius: 12,
              background: 'var(--bg-surface)', padding: '12px 16px'
            }}>
              <div style={{ fontWeight: 800, fontSize: '0.82rem', marginBottom: 8, color: 'var(--text-primary)' }}>
                📜 Previous Partial Returns Logged on {selectedExchangeOrder.ref_number} ({selectedExchangeOrder.past_partial_returns.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {selectedExchangeOrder.past_partial_returns.map(log => {
                  let itemsSummary = ''
                  try {
                    const arr = JSON.parse(log.returned_items_json || '[]')
                    itemsSummary = arr.map(x => `${x.title}${x.variant_title ? ` (${x.variant_title})` : ''} ×${x.quantity}${x.qc_status === 'damaged' ? ' [Damaged]' : ''}`).join(', ')
                  } catch (_) {}
                  return (
                    <div
                      key={log.id}
                      style={{
                        padding: '8px 12px', borderRadius: 8, background: 'var(--bg-elevated)',
                        border: '1px solid var(--border)', fontSize: '0.75rem',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8
                      }}
                    >
                      <div>
                        <span style={{ fontWeight: 700, color: 'var(--brand)' }}>{itemsSummary || 'Partial Return'}</span>
                        {log.notes && <span style={{ color: 'var(--text-muted)', marginLeft: 8 }}>· 📝 {log.notes}</span>}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)' }}>
                        <span>{log.restocked_shopify ? '✅ Restocked' : '📝 Logged'}</span>
                        <span>by <strong>{log.processed_by || 'system'}</strong></span>
                        <span>{log.created_at ? new Date(log.created_at).toLocaleString() : ''}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div style={{
          textAlign: 'center', padding: '38px 20px',
          border: '1px dashed var(--border-bright)', borderRadius: 12, background: 'var(--bg-elevated)'
        }}>
          <div style={{ fontSize: '2rem', marginBottom: 6 }}>🔄</div>
          <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-primary)', marginBottom: 4 }}>
            Ready to Process an Exchange or Partial Return
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', maxWidth: 520, margin: '0 auto' }}>
            Click any open order in the <strong>Active Replacements Watchlist</strong> above, or search the customer&apos;s <strong>Original Order Ref (#TR...)</strong>, <strong>Tracking #</strong>, or <strong>Phone</strong> to restock only the returned item(s) while keeping the order Delivered.
          </div>
        </div>
      )}
    </div>
  )
}
