import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { getStatusColor, ERP_STATUSES } from '../../utils/orderUtils'
import { useApp } from '../../context/AppContext'
import { TABLE_CONSTANTS } from '../../config/uiConstants'

// Subcomponents
import TableHeader from '../OrderTableParts/TableHeader'
import CommandTableRow from './CommandTableRow'
import CommandMobileCards from './CommandMobileCards'
import TablePagination from '../OrderTableParts/TablePagination'
import LinkSkuModal from '../LinkSkuModal'
import useIsMobile from '../../hooks/useIsMobile'

// Explicit column width map to support table-layout: fixed and prevent columns from shifting/jittering
const COLUMN_WIDTHS = {
  ref_number: 175,
  order_date: 125,
  customer_name: 145,
  customer_history: 100,
  tags: 145,
  phone: 218,
  address: 245,
  city: 132,
  items: 270,
  tracking_number: 180,
  courier: 95,
  courier_status: 125,
  delivery_status: 160,
  payment_status: 95,
  paid_amount: 132,
  price: 92,
  cost: 108,
  courier_fee: 100,
  profit: 95,
  order_source: 90,
  status_date: 120,
  payment_ref: 140,
  payment_date: 110,
  postex_weight: 90,
  edit: 176,
  notes: 180
}

// Cost breakdown helper components
const getMatchBadgeStyle = (type) => {
  switch (type) {
    case 'variant_id':
      return { background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa' }; // Blue
    case 'sku':
      return { background: 'rgba(16, 185, 129, 0.15)', color: '#34d399' }; // Green
    case 'alias':
      return { background: 'rgba(236, 72, 153, 0.15)', color: '#f472b6' }; // Pink / Magenta
    case 'ghost':
      return { background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24' }; // Orange / Amber
    case 'name_only':
      return { background: 'rgba(139, 92, 246, 0.15)', color: '#a78bfa' }; // Purple
    default:
      return { background: 'rgba(156, 163, 175, 0.15)', color: '#cbd5e1' }; // Gray
  }
}

const getMatchLabel = (type) => {
  switch (type) {
    case 'variant_id':
      return '🔗 Variant ID';
    case 'sku':
      return '🆔 SKU Match';
    case 'alias':
      return '⚡ Alias SKU';
    case 'ghost':
      return '👻 Ghost Match';
    case 'name_only':
      return '📝 Name Match';
    default:
      return '❓ Unmapped';
  }
}

// Cost breakdown helper component moved to file level
const CostBreakdownTooltip = ({ loadingBreakdown, breakdown, onClose, onOpenLinkSku }) => {
  const navigate = useNavigate();

  if (loadingBreakdown) return <div className="cost-tooltip" style={{ color: '#e5e7eb', padding: '12px', fontSize: '0.75rem' }}>⌛ Loading items...</div>
  if (!breakdown || breakdown.length === 0) return <div className="cost-tooltip" style={{ color: '#e5e7eb', padding: '12px', fontSize: '0.75rem' }}>⚠️ No item data found</div>

  const totalLanded = breakdown.reduce((acc, item) => acc + (item.landed_cost * item.quantity), 0)
  const totalPkg = breakdown.reduce((acc, item) => acc + (item.packaging_cost * item.quantity), 0)

  return (
    <div className="cost-tooltip shadow-xl" style={{ color: '#e5e7eb' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.05)', borderRadius: '8px 8px 0 0' }}>
        <h4 style={{ margin: 0, fontSize: '0.8rem', color: 'var(--brand)' }}>📦 Itemized Costing</h4>
        <button 
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: '0.9rem', padding: '0 4px', opacity: 0.6 }}
        >
          ✖
        </button>
      </div>
      <div style={{ maxHeight: 250, overflowY: 'auto', padding: '8px 0' }}>
        {breakdown.map((item, i) => (
          <div key={i} style={{ padding: '8px 12px', borderBottom: i === breakdown.length - 1 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#fff', marginBottom: 2 }}>
              {item.title} {item.variant ? `(${item.variant})` : ''}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.65rem', color: '#9ca3af', marginBottom: 4 }}>
              <span>{item.quantity} x Rs {item.landed_cost.toLocaleString()}</span>
              <span style={{ fontWeight: 'bold', color: item.landed_cost > 0 ? 'var(--green)' : '#ef4444' }}>
                Rs {(item.landed_cost * item.quantity).toLocaleString()}
              </span>
            </div>
            {(parseFloat(item.landed_cost || 0) <= 0 || item.reason_hint) && (
              <div 
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '3px 8px',
                  borderRadius: '5px',
                  fontSize: '0.62rem',
                  fontWeight: 600,
                  marginBottom: 6,
                  marginTop: 1,
                  background: item.reason_code === 'VERIFICATION_PENDING'
                    ? 'rgba(234, 179, 8, 0.12)'
                    : 'rgba(239, 68, 68, 0.12)',
                  border: item.reason_code === 'VERIFICATION_PENDING'
                    ? '1px solid rgba(234, 179, 8, 0.28)'
                    : '1px solid rgba(239, 68, 68, 0.28)',
                  color: item.reason_code === 'VERIFICATION_PENDING'
                    ? '#fbbf24'
                    : '#f87171'
                }}
              >
                <span>{item.reason_code === 'VERIFICATION_PENDING' ? '⏳' : '🛑'}</span>
                <span>
                  {item.reason_hint || (item.reason_code === 'VERIFICATION_PENDING' ? 'Verification Pending' : 'Cost Missing in Registry')}
                </span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.6rem', color: '#6b7280', paddingTop: '2px' }}>
              <span>
                {item.sku ? `SKU: ${item.sku}` : <span style={{ fontStyle: 'italic', opacity: 0.5 }}>No SKU</span>}
              </span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {item.match_type && (
                  <span 
                    style={{
                      padding: '1px 5px',
                      borderRadius: '4px',
                      fontSize: '0.55rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.3px',
                      ...getMatchBadgeStyle(item.match_type)
                    }}
                  >
                    {getMatchLabel(item.match_type)}
                  </span>
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onOpenLinkSku) {
                      onOpenLinkSku(item);
                    }
                  }}
                  style={{
                    background: 'rgba(236, 72, 153, 0.12)',
                    border: '1px solid rgba(236, 72, 153, 0.3)',
                    borderRadius: '4px',
                    color: '#f472b6',
                    padding: '2px 6px',
                    fontSize: '0.6rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3
                  }}
                  title="Link Ghost/Unmapped Item to Master SKU"
                >
                  🔗 Link SKU
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    const title = item.title ? item.title.trim() : '';
                    const matchType = (item.match_type || '').toLowerCase();
                    const isGhost = matchType === 'unknown' || matchType === 'ghost' || matchType === 'none' || !item.match_type || Number(item.landed_cost) === 0;
                    const tab = item.reason_code === 'VERIFICATION_PENDING' ? 'pending' : (isGhost ? 'ghosts' : 'verified');
                    const searchTerm = item.sku ? item.sku.trim() : title;
                    navigate(`/costing?search=${encodeURIComponent(searchTerm)}&tab=${tab}`);
                  }}
                  style={{
                    background: 'rgba(255,255,255,0.1)',
                    border: 'none',
                    borderRadius: '4px',
                    color: '#fff',
                    padding: '2px 6px',
                    fontSize: '0.6rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3
                  }}
                  title="Edit Master Cost"
                >
                  ✏️ Edit
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ padding: '10px 12px', background: 'rgba(0,0,0,0.3)', borderRadius: '0 0 8px 8px', fontSize: '0.7rem', borderTop: '1px solid rgba(255,255,255,0.1)', color: '#e5e7eb' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
          <span style={{ color: '#9ca3af' }}>Landed Total:</span>
          <span style={{ color: 'var(--green)', fontWeight: 'bold' }}>Rs {totalLanded.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#9ca3af' }}>
          <span>Pkg Total:</span>
          <span>Rs {totalPkg.toLocaleString()}</span>
        </div>
      </div>
    </div>
  )
}

// Wrapper component to handle React Portal positioning and boundary checking dynamically via fixed positioning
const TooltipPortalWrapper = ({ triggerEl, loadingBreakdown, breakdown, onClose, onOpenLinkSku }) => {
  const [coords, setCoords] = useState({ top: 0, left: 0, visible: false })
  const tooltipRef = useRef(null)

  const updatePosition = useCallback(() => {
    if (!triggerEl || !tooltipRef.current) return
    
    const triggerRect = triggerEl.getBoundingClientRect()
    const tooltipHeight = tooltipRef.current.offsetHeight
    const tooltipWidth = 260
    
    const viewportHeight = window.innerHeight
    const viewportWidth = window.innerWidth
    
    // Default to positioning above the button
    let top = triggerRect.top - tooltipHeight - 8
    
    // If it overflows the top of the viewport, position it below the button
    if (top < 10) {
      top = triggerRect.bottom + 8
      
      // If it also overflows the bottom of the viewport, constrain it
      if (top + tooltipHeight > viewportHeight - 10) {
        const spaceAbove = triggerRect.top
        const spaceBelow = viewportHeight - triggerRect.bottom
        if (spaceAbove > spaceBelow) {
          top = Math.max(10, triggerRect.top - tooltipHeight - 8)
        } else {
          top = Math.min(viewportHeight - tooltipHeight - 10, triggerRect.bottom + 8)
        }
      }
    }

    // Align right edge of tooltip with right edge of button
    let left = triggerRect.right - tooltipWidth
    
    // Ensure the tooltip doesn't overflow the screen boundaries horizontally
    if (left < 10) left = 10
    if (left + tooltipWidth > viewportWidth - 10) {
      left = viewportWidth - tooltipWidth - 10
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
  }, [updatePosition, loadingBreakdown, breakdown])

  return (
    <div 
      ref={tooltipRef}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        width: 260,
        zIndex: 999999,
        visibility: coords.visible ? 'visible' : 'hidden',
        opacity: coords.visible ? 1 : 0,
        transition: 'opacity 0.15s ease',
        pointerEvents: 'auto'
      }}
    >
      <CostBreakdownTooltip 
        loadingBreakdown={loadingBreakdown}
        breakdown={breakdown}
        onClose={onClose}
        onOpenLinkSku={onOpenLinkSku}
      />
    </div>
  )
}

export default function CommandTable({
  loading,
  filteredOrders,
  allOrders,
  totalCount,
  debugWhere,
  cols,
  selectedIds,
  setSelectedIds,
  onDragStart,
  onDragOver,
  onDrop,
  handleHeaderSort,
  sortKey,
  sortDir,
  colFilters,
  setColFilters,
  formatCustomerName,
  fetchOrderDetails,
  bookingId,
  statusUpdatingId,
  handleConfirmOrder,
  handleRevertConfirm,
  handleBookPostEx,
  handleCancelBooking,
  handleBookInstaworld,
  handleManualStatusChange,
  updateOrderField,
  setCustomerHistoryPhone,
  setShowNameDialog,
  setKeyword,
  setStatus,
  page,
  setPage,
  limit,
  setLimit,
  keyword: parentKeyword,
  status: parentStatus,
  onViewHistory,
  clearAllFilters,
  onForceResync,
  activeRowId,
  setActiveRowId,
  onOpenVerifyAdvance,
  activeCallLocks = {},
  onQuickCallOrder
}) {
  const { user, activeStoreId, addToast } = useApp()
  const isMobile = useIsMobile(820)
  const [mobileViewMode, setMobileViewMode] = useState('cards') // 'cards' | 'table'
  const canSeeFinancials = user?.role === 'admin'
  const [linkSkuTarget, setLinkSkuTarget] = useState(null)

  const [localFilters, setLocalFilters] = useState({})

  useEffect(() => {
    setLocalFilters(colFilters || {})
  }, [colFilters])

  useEffect(() => {
    if (debugWhere) {
      console.log('CommandCenter SQL:', debugWhere);
    }
  }, [debugWhere]);

  const tableRef = useRef(null)
  const [lastSelectedIndex, setLastSelectedIndex] = useState(null)
  const [activeTooltipOrderId, setActiveTooltipOrderId] = useState(null)
  const [breakdown, setBreakdown] = useState(null)
  const [loadingBreakdown, setLoadingBreakdown] = useState(false)
  const [tooltipTriggerEl, setTooltipTriggerEl] = useState(null)
  const filteredOrdersIds = useMemo(() => filteredOrders.map(x => x.id), [filteredOrders])
  const orderCountsMap = useMemo(() => {
    const phoneGroups = new Map();
    const emailGroups = new Map();
    
    const cleanAndSlice = (ph) => ph ? ph.replace(/\D/g, '').slice(-10) : '';

    // Step 1: Group order IDs by phone and email
    allOrders.forEach(o => {
      const cleanPh = cleanAndSlice(o.phone);
      const email = o.email ? o.email.toLowerCase().trim() : '';

      if (cleanPh) {
        if (!phoneGroups.has(cleanPh)) phoneGroups.set(cleanPh, []);
        phoneGroups.get(cleanPh).push(o.id);
      }
      if (email) {
        if (!emailGroups.has(email)) emailGroups.set(email, []);
        emailGroups.get(email).push(o.id);
      }
    });

    // Step 2: Build a map of orderId -> unique customer order count
    const counts = {};
    allOrders.forEach(o => {
      const cleanPh = cleanAndSlice(o.phone);
      const email = o.email ? o.email.toLowerCase().trim() : '';
      const matchedIds = new Set();

      if (cleanPh && phoneGroups.has(cleanPh)) {
        phoneGroups.get(cleanPh).forEach(id => matchedIds.add(id));
      }
      if (email && emailGroups.has(email)) {
        emailGroups.get(email).forEach(id => matchedIds.add(id));
      }

      counts[o.id] = matchedIds.size || 1;
    });

    return counts;
  }, [allOrders]);

  const totalTableWidth = useMemo(() => {
    const checkboxWidth = 40;
    const colsWidth = cols.reduce((sum, col) => sum + (COLUMN_WIDTHS[col.id] || 120), 0);
    return checkboxWidth + colsWidth;
  }, [cols]);

  const fetchBreakdown = async (orderId) => {
    setLoadingBreakdown(true)
    try {
      const res = await fetch(`/api/cost-manager/breakdown/${orderId}`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('trace_token')}` }
      })
      const data = await res.json()
      setBreakdown(data)
    } catch (e) { console.error(e) }
    finally { setLoadingBreakdown(false) }
  }

  const [waTemplates, setWATemplates] = useState([])

  useEffect(() => {
    fetch('/api/templates', {
      headers: { 'Authorization': `Bearer ${localStorage.getItem('trace_token')}` }
    })
    .then(res => res.json())
    .then(setWATemplates)
    .catch(err => console.error('Failed to fetch WA templates', err))
  }, [])

  if (loading) {
    return <div className="loading-overlay"><span className="loading-spinner"></span> Searching...</div>
  }

  return (
    <>
      <style>{`
        .phone-copy-btn,
        .ref-copy-btn,
        .track-copy-btn {
          opacity: 0.65 !important;
        }
        .phone-container-wrap:hover .phone-copy-btn,
        .ref-container-wrap:hover .ref-copy-btn,
        .track-container-wrap:hover .track-copy-btn {
          opacity: 0.9 !important;
        }
        .phone-copy-btn:hover,
        .ref-copy-btn:hover,
        .track-copy-btn:hover {
          opacity: 1 !important;
          color: var(--brand) !important;
          transform: scale(1.15);
        }
        .command-table-wrapper {
          position: relative;
          box-shadow: inset -10px 0 10px -10px rgba(15, 23, 42, 0.14);
        }
        .command-table-wrapper tr.row-selected td {
          background: rgba(124, 58, 237, 0.08) !important;
        }
        .command-table-wrapper tr.row-selected td:first-child {
          box-shadow: inset 3px 0 0 var(--brand);
        }
      `}</style>
      <div className="table-wrapper command-table-wrapper" style={{ minWidth: '100%', width: '100%', ...(isMobile && mobileViewMode === 'cards' ? { maxHeight: 'none', overflow: 'visible', boxShadow: 'none' } : {}) }}>
        <div style={{ 
          background: 'var(--bg-elevated)', 
          borderBottom: '1px solid var(--border)', 
          padding: isMobile ? '7px 10px' : '5px 14px', 
          fontSize: '0.73rem', 
          color: 'var(--text-secondary)',
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          position: isMobile ? 'static' : 'sticky',
          left: 0,
          zIndex: 10,
          borderRadius: isMobile && mobileViewMode === 'cards' ? 10 : 0
        }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {isMobile && filteredOrders.length > 0 && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 800, color: 'var(--text-primary)', cursor: 'pointer', marginRight: 4 }}>
                <input
                  type="checkbox"
                  checked={filteredOrders.length > 0 && filteredOrders.every((x) => selectedIds.includes(x.id))}
                  onChange={(e) => {
                    if (e.target.checked) setSelectedIds(Array.from(new Set([...selectedIds, ...filteredOrdersIds])))
                    else setSelectedIds(selectedIds.filter((id) => !filteredOrdersIds.includes(id)))
                  }}
                  style={{ width: 17, height: 17, accentColor: 'var(--brand)' }}
                />
                All
              </label>
            )}
            <span>Showing <b style={{ color: 'var(--text-primary)' }}>{filteredOrders.length.toLocaleString()}</b> of <b style={{ color: 'var(--text-primary)' }}>{(filteredOrders.length < allOrders.length || filteredOrders.length < totalCount) ? `${filteredOrders.length.toLocaleString()} (Filtered from ${totalCount.toLocaleString()})` : totalCount.toLocaleString()}</b> orders</span>
            {Object.values(colFilters || {}).some(v => String(v || '').trim() !== '') && (
              <button
                type="button"
                onClick={() => { setLocalFilters({}); setColFilters({}); }}
                style={{
                  padding: '2px 7px', borderRadius: 6, fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer',
                  background: 'rgba(239, 68, 68, 0.1)', color: '#dc2626', border: '1px solid rgba(239, 68, 68, 0.28)'
                }}
              >
                ✕ Clear Column Filters
              </button>
            )}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {isMobile ? (
              <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-bright)' }}>
                <button
                  type="button"
                  onClick={() => setMobileViewMode('cards')}
                  style={{
                    padding: '3px 8px', border: 'none', fontSize: '0.68rem', fontWeight: 800, cursor: 'pointer',
                    background: mobileViewMode === 'cards' ? 'var(--brand)' : 'var(--bg-surface)',
                    color: mobileViewMode === 'cards' ? '#fff' : 'var(--text-secondary)'
                  }}
                >
                  📱 Cards
                </button>
                <button
                  type="button"
                  onClick={() => setMobileViewMode('table')}
                  style={{
                    padding: '3px 8px', border: 'none', fontSize: '0.68rem', fontWeight: 800, cursor: 'pointer',
                    background: mobileViewMode === 'table' ? 'var(--brand)' : 'var(--bg-surface)',
                    color: mobileViewMode === 'table' ? '#fff' : 'var(--text-secondary)'
                  }}
                >
                  📋 Table
                </button>
              </div>
            ) : (
              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', opacity: 0.8 }}>⇆ Scroll horizontally for more columns</span>
            )}
            {(parentKeyword || parentStatus !== 'All Statuses') && (
              <button 
                onClick={clearAllFilters || (() => { setKeyword(''); setColFilters({}); setStatus('All Statuses'); })}
                style={{
                  padding: '2px 8px', borderRadius: 6, fontWeight: 700, fontSize: '0.68rem', cursor: 'pointer',
                  background: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)'
                }}
              >
                ↺ Reset
              </button>
            )}
          </div>
        </div>
        
        {isMobile && mobileViewMode === 'cards' ? (
          <CommandMobileCards
            filteredOrders={filteredOrders}
            selectedIds={selectedIds}
            setSelectedIds={setSelectedIds}
            fetchOrderDetails={fetchOrderDetails}
            onViewHistory={onViewHistory}
            bookingId={bookingId}
            statusUpdatingId={statusUpdatingId}
            handleConfirmOrder={handleConfirmOrder}
            handleRevertConfirm={handleRevertConfirm}
            handleBookPostEx={handleBookPostEx}
            handleCancelBooking={handleCancelBooking}
            handleBookInstaworld={handleBookInstaworld}
            handleManualStatusChange={handleManualStatusChange}
            formatCustomerName={formatCustomerName}
            waTemplates={waTemplates}
            orderCountsMap={orderCountsMap}
            setCustomerHistoryPhone={setCustomerHistoryPhone}
            canSeeFinancials={canSeeFinancials}
            setActiveTooltipOrderId={setActiveTooltipOrderId}
            setTooltipTriggerEl={setTooltipTriggerEl}
            fetchBreakdown={fetchBreakdown}
            user={user}
            ERP_STATUSES={ERP_STATUSES}
            getStatusColor={getStatusColor}
            onForceResync={onForceResync}
            activeRowId={activeRowId}
            setActiveRowId={setActiveRowId}
            onOpenVerifyAdvance={onOpenVerifyAdvance}
            activeCallLocks={activeCallLocks}
            onQuickCallOrder={onQuickCallOrder}
          />
        ) : (
        <table 
          ref={tableRef} 
          className="draggable-table" 
          style={{ 
            tableLayout: 'fixed', 
            width: '100%', 
            minWidth: totalTableWidth 
          }}
        >
          <TableHeader
            cols={cols}
            filteredOrders={filteredOrders}
            selectedIds={selectedIds}
            setSelectedIds={setSelectedIds}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDrop={onDrop}
            handleHeaderSort={handleHeaderSort}
            sortKey={sortKey}
            sortDir={sortDir}
            setShowNameDialog={setShowNameDialog}
            localFilters={localFilters}
            setLocalFilters={setLocalFilters}
            colFilters={colFilters}
            setColFilters={setColFilters}
            COLUMN_WIDTHS={COLUMN_WIDTHS}
            TABLE_CONSTANTS={TABLE_CONSTANTS}
          />
          <tbody>
            {filteredOrders.length === 0 && (
              <tr>
                <td colSpan={cols.length + 1} style={{ padding: 0 }}>
                  <div className="empty-state">
                    <div className="empty-icon">🔍</div>
                    <h3>No Results</h3>
                    <p>Adjust your filters and try again</p>
                  </div>
                </td>
              </tr>
            )}
            {filteredOrders.map((o, index) => {
              return (
                <CommandTableRow 
                  key={o.id} o={o} cols={cols}
                  isSelected={selectedIds.includes(o.id)}
                  currentIndex={index}
                  lastSelectedIndex={lastSelectedIndex} setSelectedIds={setSelectedIds} setLastSelectedIndex={setLastSelectedIndex}
                  filteredOrdersLength={filteredOrders.length}
                  filteredOrdersIds={filteredOrdersIds}
                  fetchOrderDetails={fetchOrderDetails} onViewHistory={onViewHistory} bookingId={bookingId}
                  handleConfirmOrder={handleConfirmOrder} handleRevertConfirm={handleRevertConfirm}
                  handleBookPostEx={handleBookPostEx} handleCancelBooking={handleCancelBooking} handleBookInstaworld={handleBookInstaworld}
                  formatCustomerName={formatCustomerName} waTemplates={waTemplates} allOrdersCount={allOrders.length}
                  orderCountsMap={orderCountsMap}
                  setCustomerHistoryPhone={setCustomerHistoryPhone} updateOrderField={updateOrderField}
                  canSeeFinancials={canSeeFinancials} activeTooltipOrderId={activeTooltipOrderId}
                  setActiveTooltipOrderId={setActiveTooltipOrderId} fetchBreakdown={fetchBreakdown}
                  user={user} statusUpdatingId={statusUpdatingId} handleManualStatusChange={handleManualStatusChange}
                  ERP_STATUSES={ERP_STATUSES} getStatusColor={getStatusColor}
                  activeShopDomain={localStorage.getItem('trace_active_shop')}
                  setTooltipTriggerEl={setTooltipTriggerEl}
                  onForceResync={onForceResync}
                  activeRowId={activeRowId}
                  setActiveRowId={setActiveRowId}
                  onOpenVerifyAdvance={onOpenVerifyAdvance}
                  rowCallLock={activeCallLocks?.[String(o.id)] || null}
                  onQuickCallOrder={onQuickCallOrder}
                />
              )
            })}
          </tbody>
        </table>
        )}
      </div>

      <TablePagination
        totalCount={totalCount}
        limit={limit}
        setLimit={setLimit}
        page={page}
        setPage={setPage}
        loading={loading}
      />
      
      {/* Cost Breakdown Tooltip Portal */}
      {activeTooltipOrderId && tooltipTriggerEl && createPortal(
        <TooltipPortalWrapper
          triggerEl={tooltipTriggerEl}
          loadingBreakdown={loadingBreakdown}
          breakdown={breakdown}
          onClose={() => { setActiveTooltipOrderId(null); setBreakdown(null); setTooltipTriggerEl(null); }}
          onOpenLinkSku={(item) => setLinkSkuTarget(item)}
        />,
        document.body
      )}

      {/* Link SKU Modal Portal */}
      {linkSkuTarget && createPortal(
        <LinkSkuModal
          isOpen={!!linkSkuTarget}
          item={linkSkuTarget}
          storeId={activeStoreId}
          onClose={() => setLinkSkuTarget(null)}
          onSuccess={() => {
            if (activeTooltipOrderId) {
              fetchBreakdown(activeTooltipOrderId);
            }
          }}
        />,
        document.body
      )}

      <style>{`
        .cost-tooltip {
          background: #1a1a1a;
          border: 1px solid rgba(255,255,255,0.15);
          width: 260px;
          border-radius: 10px;
          box-shadow: 0 12px 30px rgba(0,0,0,0.5);
          animation: tooltipFade 0.2s ease;
          overflow: hidden;
        }
        @keyframes tooltipFade {
          from { opacity: 0; transform: translateY(5px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .cod-cancelled-row {
          background: rgba(239, 68, 68, 0.08) !important;
        }
        .cod-cancelled-row:hover {
          background: rgba(239, 68, 68, 0.15) !important;
        }
      `}</style>
    </>
  )
}
