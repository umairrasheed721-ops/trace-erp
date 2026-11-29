import React, { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { AddressCell, PaidAmountCell, CourierFeeCell, CostCell, NoteCell, CityCell } from './CommandEditableCell'
import { useApp } from '../../context/AppContext'
import { copyWithTooltip } from '../../utils/orderUtils'

const formatPhone = (phoneVal) => {
  if (!phoneVal) return '';
  const phoneStr = String(phoneVal).trim();
  if (phoneStr.length === 10 && phoneStr.startsWith('3')) {
    return '0' + phoneStr;
  }
  return phoneStr;
};

const CommandTableRow = React.memo(({ 
  o, cols, isSelected, currentIndex, lastSelectedIndex, setSelectedIds, setLastSelectedIndex, filteredOrdersLength,
  filteredOrdersIds, fetchOrderDetails, onViewHistory, bookingId, handleConfirmOrder, handleRevertConfirm, handleBookPostEx,
  handleCancelBooking, handleBookInstaworld, formatCustomerName, waTemplates, allOrdersCount, orderCountsMap,
  setCustomerHistoryPhone, updateOrderField, canSeeFinancials, activeTooltipOrderId, setActiveTooltipOrderId,
  fetchBreakdown, user, statusUpdatingId, handleManualStatusChange, ERP_STATUSES, getStatusColor,
  activeShopDomain, setTooltipTriggerEl, onForceResync, activeRowId, setActiveRowId, onOpenVerifyAdvance,
  rowCallLock, onQuickCallOrder
}) => {
  const diff = (parseFloat(o.price)||0) - (parseFloat(o.paid_amount)||0);
  const navigate = useNavigate();
  const { addToast, activeStore } = useApp();

  const handleAutoCODConfirm = async () => {
    addToast("⏳ Triggering Auto COD confirmation...", "info");
    try {
      const token = localStorage.getItem('trace_token') || localStorage.getItem('token') || '';
      const res = await fetch('/api/whatsapp-governance/cod-verify/trigger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ order_id: o.id })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        addToast("✅ Auto COD confirmation message triggered successfully!", "success");
      } else {
        addToast(`❌ Failed to trigger Auto COD: ${data.error || 'Unknown error'}`, "error");
      }
    } catch (err) {
      addToast(`❌ Error triggering Auto COD: ${err.message || err}`, "error");
    }
  };

  const isClear = Math.abs(diff) <= 1;
  const { bg, color } = getStatusColor(o.delivery_status);
  const s = (o.delivery_status||'').toLowerCase();
  const orderDate = o.order_date ? new Date(o.order_date) : null;
  const today = new Date(); today.setHours(0,0,0,0);
  const daysOld = orderDate ? Math.floor((today-orderDate)/86400000) : 0;
  const isPending = !s.includes('delivered') && !s.includes('return') && !s.includes('cancel');
  const dateAged = isPending && daysOld >= 5;

  const rowClassName = useMemo(() => {
    let classes = [];
    if (isSelected) classes.push('row-selected');
    if (activeRowId === o.id) classes.push('row-active');
    if (o.payment_status === 'COD Cancelled') classes.push('cod-cancelled-row');
    return classes.join(' ');
  }, [isSelected, activeRowId, o.id, o.payment_status]);

  return (
    <tr key={o.id} className={rowClassName} data-order-id={o.id} onClick={() => setActiveRowId(o.id)} style={{ cursor: 'pointer' }}>
      <td style={{ textAlign: 'center' }}>
        <input 
          type="checkbox" 
          checked={isSelected}
          onChange={(e) => {
            const checked = e.target.checked
            
            if (e.nativeEvent.shiftKey && lastSelectedIndex !== null) {
              const start = Math.min(currentIndex, lastSelectedIndex)
              const end = Math.max(currentIndex, lastSelectedIndex)
              const idsInRange = filteredOrdersIds.slice(start, end + 1)
              
              if (checked) {
                setSelectedIds(prev => Array.from(new Set([...prev, ...idsInRange])))
              } else {
                setSelectedIds(prev => prev.filter(id => !idsInRange.includes(id)))
              }
            } else {
              if (checked) setSelectedIds(prev => [...prev, o.id])
              else setSelectedIds(prev => prev.filter(id => id !== o.id))
            }
            
            setLastSelectedIndex(currentIndex)
          }}
        />
      </td>
      {cols.map(col => {
        if (col.id === 'ref_number') return (
          <td key={col.id}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
              <div style={{ display: 'flex', gap: '4px', flexShrink: 0, marginTop: '2px' }}>
                <button 
                  onClick={() => { setActiveRowId(o.id); fetchOrderDetails(o.id); }}
                  className="btn btn-primary btn-sm"
                  style={{ padding: '2px 6px', fontSize: '0.65rem', whiteSpace: 'nowrap' }}
                  title="Edit Full Order"
                >
                  ✏️
                </button>

                <button 
                  onClick={(e) => { e.stopPropagation(); setActiveRowId(o.id); onViewHistory(o); }}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '2px 6px', fontSize: '0.65rem', whiteSpace: 'nowrap' }}
                  title="View History Timeline"
                >
                  📜
                </button>
              </div>

              <div className="ref-container-wrap" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', lineHeight: '13px' }}>
                  <a 
                    href={`https://${o.shop_domain || activeShopDomain}/admin/orders/${o.shopify_order_id}`} 
                    target="_blank" 
                    rel="noreferrer" 
                    onClick={() => setActiveRowId(o.id)}
                    style={{ color: 'var(--brand)', fontSize: '0.75rem', textDecoration: 'none', fontWeight: 600, whiteSpace: 'nowrap' }}
                  >
                    {o.ref_number || o.shopify_order_id}
                  </a>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      setActiveRowId(o.id);
                      copyWithTooltip(o.ref_number || o.shopify_order_id, e);
                      addToast('Order reference copied!', 'success');
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: '2px',
                      cursor: 'pointer',
                      color: 'var(--text-secondary)',
                      opacity: 0,
                      transition: 'opacity 0.15s ease, transform 0.15s ease',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      verticalAlign: 'middle',
                      borderRadius: '4px',
                    }}
                    className="ref-copy-btn"
                    title="Copy Order Reference"
                  >
                    <svg 
                      width="10" 
                      height="10" 
                      viewBox="0 0 24 24" 
                      fill="none" 
                      stroke="currentColor" 
                      strokeWidth="2.5" 
                      strokeLinecap="round" 
                      strokeLinejoin="round"
                    >
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  </button>
                </div>
                
                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '3px', flexWrap: 'nowrap', maxWidth: '100%' }}>
                  <span style={{ 
                    fontSize: '0.6rem', 
                    fontWeight: 700,
                    background: 'var(--bg-elevated)',
                    padding: '1px 5px',
                    borderRadius: '4px',
                    color: 'var(--text-secondary)',
                    textTransform: 'uppercase',
                    border: '1px solid var(--border)',
                    letterSpacing: '0.02em',
                    lineHeight: '1.3',
                    display: 'inline-block',
                    maxWidth: '72px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap'
                  }}>
                    {(activeStore && String(o.store_id) === String(activeStore.id) && activeStore.store_name)
                      ? activeStore.store_name
                      : (o.store_name && o.store_name !== 'My Store' && o.store_name !== 'Store'
                          ? o.store_name
                          : (o.shop_domain ? o.shop_domain.replace('.myshopify.com', '') : '—'))}
                  </span>
                  <span style={{ 
                    fontSize: '0.68rem', 
                    color: dateAged ? 'var(--orange)' : 'var(--text-muted)', 
                    fontWeight: dateAged ? 700 : 500,
                    whiteSpace: 'nowrap'
                  }}>
                    {o.order_date || '—'}{dateAged ? ` · ${daysOld}d` : ''}
                  </span>
                </div>
              </div>
            </div>
          </td>
        )
        if (col.id === 'edit') return (
          <td key={col.id} style={{ padding: '4px 8px', overflow: 'visible', whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap' }}>
              {(o.cost <= 0) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveRowId(o.id);
                    fetchOrderDetails(o.id);
                  }}
                  style={{ 
                    background: 'var(--red)', 
                    color: '#fff', 
                    border: 'none',
                    height: 24,
                    padding: '0 5px', 
                    borderRadius: 5, 
                    fontSize: '0.64rem', 
                    fontWeight: 800,
                    cursor: 'pointer',
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                  title="ZERO COST BLOCK — Click to inspect order & heal cost"
                >
                  🛑
                </button>
              )}
              {bookingId === o.id ? (
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700 }}>⌛ Working...</span>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                  {/* 1-Click Confirm (Pending / Unconfirmed & Untracked) */}
                  {!o.tracking_number && s !== 'confirmed' && (
                    <button
                      type="button"
                      disabled={o.cost <= 0}
                      onClick={() => handleConfirmOrder(o.id)}
                      title={o.cost <= 0 ? 'Zero Cost Block — click 🛑 to fix cost first' : 'Confirm Order & add "Ready to Book" tag on Shopify'}
                      style={{
                        height: 26,
                        padding: '0 9px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        borderRadius: 6,
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        background: o.cost <= 0 ? 'var(--bg-elevated)' : 'rgba(16, 185, 129, 0.12)',
                        color: o.cost <= 0 ? 'var(--text-muted)' : '#059669',
                        cursor: o.cost <= 0 ? 'not-allowed' : 'pointer',
                        whiteSpace: 'nowrap',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      ✅ Confirm
                    </button>
                  )}

                  {/* Confirmed & Untracked: Compact Courier Book Select + 1-Click Revert */}
                  {!o.tracking_number && s === 'confirmed' && (
                    <>
                      <select
                        disabled={o.cost <= 0}
                        title={o.cost <= 0 ? 'Zero Cost Block — click 🛑 to fix cost first' : 'Select courier to book order'}
                        style={{
                          height: 26,
                          width: 82,
                          minWidth: 78,
                          maxWidth: 84,
                          padding: '0 6px',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          background: o.cost <= 0 ? 'var(--bg-elevated)' : 'var(--brand)',
                          color: o.cost <= 0 ? 'var(--text-muted)' : '#fff',
                          border: '1px solid transparent',
                          borderRadius: 6,
                          cursor: o.cost <= 0 ? 'not-allowed' : 'pointer',
                          outline: 'none',
                          flexShrink: 0,
                        }}
                        value=""
                        onChange={(e) => {
                          const action = e.target.value;
                          if (action === 'postex') handleBookPostEx(o.id);
                          else if (action.startsWith('insta:')) handleBookInstaworld(o.id, action.split(':')[1]);
                        }}
                      >
                        <option value="" disabled>🚀 Book</option>
                        {activeStore?.postex_token && (
                          <option value="postex">⚡ Book PostEx</option>
                        )}
                        {activeStore?.instaworld_key && (
                          <option value="insta:primary">
                            🌐 Instaworld 1 ({activeStore.instaworld_key.substring(0, 4)}...)
                          </option>
                        )}
                        {activeStore?.instaworld_key_backup && (
                          <option value="insta:backup">
                            🌐 Instaworld 2 ({activeStore.instaworld_key_backup.substring(0, 4)}...)
                          </option>
                        )}
                        {activeStore?.instaworld_key_3 && (
                          <option value="insta:key3">
                            🌐 Instaworld 3 ({activeStore.instaworld_key_3.substring(0, 4)}...)
                          </option>
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => handleRevertConfirm(o.id)}
                        title='Revert to Pending & remove "Ready to Book" tag on Shopify'
                        style={{
                          height: 26,
                          width: 26,
                          padding: 0,
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          borderRadius: 6,
                          border: '1px solid rgba(245, 158, 11, 0.4)',
                          background: 'rgba(245, 158, 11, 0.12)',
                          color: '#d97706',
                          cursor: 'pointer',
                          flexShrink: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        ↩️
                      </button>
                    </>
                  )}

                  {/* Booked & Tracked: 1-Click Cancel Booking (NEVER blocked by cost <= 0) */}
                  {!!o.tracking_number && ['booked', 'pending', 'confirmed'].includes(s) && (
                    <button
                      type="button"
                      onClick={() => handleCancelBooking(o.id)}
                      title="Cancel Courier Booking, Unfulfill Shopify & Reset to Pending"
                      style={{
                        height: 26,
                        padding: '0 8px',
                        fontSize: '0.71rem',
                        fontWeight: 700,
                        borderRadius: 6,
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        background: 'rgba(239, 68, 68, 0.1)',
                        color: '#dc2626',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        display: 'inline-flex',
                        alignItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      🛑 Cancel
                    </button>
                  )}

                  {/* Always-available Force Resync Button */}
                  <button
                    type="button"
                    onClick={() => onForceResync(o.id)}
                    title="Force Resync Order from Shopify"
                    style={{
                      height: 26,
                      width: 26,
                      padding: 0,
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      borderRadius: 6,
                      border: '1px solid var(--border-bright)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    🔄
                  </button>
                </div>
              )}
            </div>
          </td>
        )
        if (col.id === 'order_date') return (
          <td key={col.id} style={{ fontSize: '0.75rem', color: dateAged ? 'var(--orange)' : 'var(--text-muted)', fontWeight: dateAged ? 700 : 400 }}>
            {o.order_date || '—'}
            {dateAged && <span style={{ fontSize: '0.65rem', marginLeft: 4 }}>{daysOld}d</span>}
          </td>
        )
        if (col.id === 'customer_name') {
          const hasIdentifier = o.phone || o.email;
          const formattedPhone = formatPhone(o.phone);
          const count = o.customer_order_count !== undefined ? o.customer_order_count : (orderCountsMap[o.id] || 1);
          return (
            <td 
              key={col.id} 
              title={o.customer_name}
              style={{ verticalAlign: 'middle' }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '3px' }}>
                <span
                  onClick={hasIdentifier ? (e) => {
                    e.stopPropagation();
                    setActiveRowId(o.id);
                    setCustomerHistoryPhone({ phone: formattedPhone, email: o.email, name: o.customer_name });
                  } : undefined}
                  style={hasIdentifier ? { 
                    cursor: 'pointer', 
                    color: 'var(--brand)', 
                    fontWeight: 600,
                    textDecoration: 'underline',
                    textDecorationStyle: 'dotted'
                  } : {}}
                >
                  {formatCustomerName(o.customer_name)}
                </span>
                {count > 1 ? (
                  <span
                    onClick={hasIdentifier ? (e) => {
                      e.stopPropagation();
                      setActiveRowId(o.id);
                      setCustomerHistoryPhone({ phone: formattedPhone, email: o.email, name: o.customer_name });
                    } : undefined}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      background: 'var(--green-dim)',
                      color: 'var(--green)',
                      fontSize: '0.58rem',
                      fontWeight: 700,
                      padding: '1px 5px',
                      borderRadius: 10,
                      cursor: hasIdentifier ? 'pointer' : 'default',
                      border: '1px solid var(--green)',
                      userSelect: 'none',
                      marginTop: '2px'
                    }}
                    title="View customer order history"
                  >
                    {count} Orders
                  </span>
                ) : count === 1 ? (
                  <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginTop: '2px' }}>1 Order</span>
                ) : null}
              </div>
            </td>
          )
        }
        if (col.id === 'customer_history') {
          const count = o.customer_order_count !== undefined ? o.customer_order_count : (orderCountsMap[o.id] || 1);
          const hasIdentifier = o.phone || o.email;
          const formattedPhone = formatPhone(o.phone);
          return (
            <td key={col.id}>
              {count > 1 ? (
                <span
                  onClick={hasIdentifier ? (e) => {
                    e.stopPropagation();
                    setActiveRowId(o.id);
                    setCustomerHistoryPhone({ phone: formattedPhone, email: o.email, name: o.customer_name });
                  } : undefined}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    background: 'var(--green-dim)',
                    color: 'var(--green)',
                    fontSize: '0.58rem',
                    fontWeight: 700,
                    padding: '2px 6px',
                    borderRadius: 10,
                    cursor: hasIdentifier ? 'pointer' : 'default',
                    border: '1px solid var(--green)',
                    userSelect: 'none'
                  }}
                  title="View customer order history"
                >
                  {count} Orders
                </span>
              ) : '—'}
            </td>
          );
        }
        if (col.id === 'phone') {
          const formattedPhone = formatPhone(o.phone);
          const phone = formattedPhone;
          const waPhone = formattedPhone ? formattedPhone.replace(/\D/g,'').replace(/^0/,'92') : '';
          return (
            <td key={col.id} style={{ fontSize: '0.75rem', width: 185, minWidth: 185, maxWidth: 185, overflow: 'visible', whiteSpace: 'nowrap' }}>
              {formattedPhone ? (
                <div className="phone-container-wrap" style={{ display: 'flex', alignItems: 'center', gap: '5px', width: '100%', overflow: 'visible' }}>
                  {/* 📱 Manual Dispatch (Native App) Dropdown */}
                  <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: '24px', height: '24px', justifyContent: 'center', flexShrink: 0 }} title="Send WhatsApp Template">
                    <select 
                      className="wa-template-select"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveRowId(o.id);
                      }}
                      style={{ 
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '22px',
                        height: '22px',
                        minWidth: '22px',
                        flexShrink: 0,
                        borderRadius: '5px',
                        border: '1px solid rgba(37,211,102,0.3)',
                        background: 'rgba(37,211,102,0.12)',
                        cursor: 'pointer',
                        fontSize: '0.7rem',
                        padding: 0,
                        textAlign: 'center',
                        textAlignLast: 'center',
                        WebkitAppearance: 'none',
                        MozAppearance: 'none',
                        appearance: 'none',
                        outline: 'none',
                        boxShadow: 'none',
                        color: 'transparent'
                      }}
                      value=""
                      onChange={async (e) => {
                        const actionValue = e.target.value;
                        if (!actionValue) return;

                        if (actionValue === 'manual_cod') {
                          e.target.value = "";
                          const name = formatCustomerName(o.customer_name);
                          const orderId = o.ref_number || o.shopify_order_id;
                          const amount = Math.round(parseFloat(o.price) || 0);
                          const manualConfirmMsg = `Assalam o Alaikum ${name}, please confirm your order #${orderId} of Rs. ${amount}. Reply 1 to Confirm, 2 to Cancel.`;
                          const waPhone = formattedPhone.replace(/\D/g,'').replace(/^0/,'92');
                          const useWaWeb = localStorage.getItem('trace_use_wa_web') === 'true';
                          const waBase = useWaWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send';
                          const waLink = `${waBase}?phone=${waPhone}&text=${encodeURIComponent(manualConfirmMsg)}`;
                          window.open(waLink, '_blank');
                          return;
                        }

                        if (actionValue.startsWith('template_')) {
                          e.target.value = "";
                          const templateId = actionValue.replace('template_', '');
                          const template = waTemplates.find(t => t.id === parseInt(templateId));
                          if (!template) return;

                          const name = formatCustomerName(o.customer_name);
                          const orderId = o.ref_number || o.shopify_order_id;
                          const price = Math.round(parseFloat(o.price)||0);
                          const courier = o.courier || 'our courier';
                          const tracking = o.tracking_number || '';
                          
                          let msg = template.content
                             .replace(/\[Name\]/g, name)
                             .replace(/\[OrderID\]/g, orderId)
                             .replace(/\[Price\]/g, price)
                             .replace(/\[Courier\]/g, courier)
                             .replace(/\[Tracking\]/g, tracking)
                             .replace(/\[Address\]/g, o.address || 'N/A')
                             .replace(/\[City\]/g, o.city || 'N/A')
                             .replace(/\[Phone\]/g, o.phone || 'N/A')
                             .replace(/\[Products\]/g, o.product_titles || 'N/A')
                             .replace(/\[RefNumber\]/g, o.ref_number || 'N/A')
                             .replace(/\[ItemsCount\]/g, o.items_count || '0');

                          const trackingSlug = o.tracking_slug || 'tr_mock_slug';
                          const trackingLink = `${window.location.origin}/track/${trackingSlug}`;

                          let courierLink = 'N/A';
                          if (tracking && tracking !== 'N/A') {
                            const courierLower = (courier || '').toLowerCase();
                            if (courierLower.includes('postex')) {
                              courierLink = `https://postex.pk/tracking?cn=${tracking}`;
                            } else {
                              courierLink = `https://insta-app-be.instaworld.pk/logistics/orderTracking/?tracking_number=${tracking}`;
                            }
                          }

                          msg = msg
                            .replace(/\[Link\]/g, trackingLink)
                            .replace(/\[TraceLink\]/g, trackingLink)
                            .replace(/\[CourierLink\]/g, courierLink);

                          let imageUrls = [];
                          try {
                            const items = JSON.parse(o.line_items || '[]');
                            imageUrls = items.map(i => i.image_url).filter(Boolean);
                          } catch (e) {}

                          if (imageUrls.length === 0) {
                            addToast(`🔍 Resolving product images for ${o.ref_number || o.id}...`, 'info');
                            try {
                              const res = await fetch(`/api/orders/${o.id}/details`, {
                                headers: {
                                  'Authorization': `Bearer ${localStorage.getItem('trace_token') || localStorage.getItem('token') || ''}`
                                }
                              });
                              if (res.ok) {
                                const freshOrder = await res.json();
                                if (freshOrder.line_items) {
                                  const items = Array.isArray(freshOrder.line_items) ? freshOrder.line_items : JSON.parse(freshOrder.line_items || '[]');
                                  imageUrls = items.map(i => i.image_url).filter(Boolean);
                                }
                              }
                            } catch (err) {
                              console.warn('Failed to resolve fresh order details:', err);
                            }
                          }

                          const waPhone = formattedPhone.replace(/\D/g,'').replace(/^0/,'92');
                          const useWaWeb = localStorage.getItem('trace_use_wa_web') === 'true';
                          const waBase = useWaWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send';
                          let waLink = `${waBase}?phone=${waPhone}&text=${encodeURIComponent(msg)}`;
                          if (imageUrls.length > 0) {
                            waLink += `&autoImage=${encodeURIComponent(imageUrls.join(','))}`;
                          }
                          window.open(waLink, '_blank');

                          const useLocalHelper = localStorage.getItem('trace_use_local_helper') === 'true';
                          if (useLocalHelper && imageUrls.length > 0) {
                            setTimeout(async () => {
                              try {
                                await fetch('http://127.0.0.1:9099/paste-image', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ imageUrls })
                                });
                              } catch (err) {
                                console.warn('Local helper not running:', err.message);
                              }
                            }, 1500);
                          }
                        }
                      }}
                    >
                      <option value="" disabled>📱</option>
                      <option value="manual_cod">📱 Manual COD Confirm</option>
                      {waTemplates.map(t => (
                        <option key={`manual_${t.id}`} value={`template_${t.id}`}>{t.name}</option>
                      ))}
                    </select>
                    <span style={{ position: 'absolute', pointerEvents: 'none', fontSize: '0.6rem', color: '#25d366', fontWeight: 800 }}>💬</span>
                  </div>

                  <a 
                    href={"tel:" + phone}
                    onClick={() => setActiveRowId(o.id)}
                    className="tabular-nums text-sm font-semibold hover:underline"
                    style={{ 
                      color: 'var(--text-primary)', 
                      textDecoration: 'none', 
                      fontSize: '0.75rem', 
                      cursor: 'pointer',
                      letterSpacing: '0.01em'
                    }}
                    title="Click to initiate SIM Call"
                  >
                    {phone}
                  </a>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      setActiveRowId(o.id);
                      copyWithTooltip(phone, e);
                      addToast('Phone number copied!', 'success');
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: '2px',
                      cursor: 'pointer',
                      color: 'var(--text-secondary)',
                      opacity: 0.65,
                      transition: 'opacity 0.15s ease, transform 0.15s ease',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: '4px',
                      flexShrink: 0,
                    }}
                    className="phone-copy-btn"
                    title="Copy phone number"
                  >
                    <svg 
                      width="11" 
                      height="11" 
                      viewBox="0 0 24 24" 
                      fill="none" 
                      stroke="currentColor" 
                      strokeWidth="2.5" 
                      strokeLinecap="round" 
                      strokeLinejoin="round"
                    >
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  </button>
                  <a 
                    href={(localStorage.getItem('trace_use_wa_web') === 'true' ? "https://web.whatsapp.com/send" : "whatsapp://send") + "?phone=" + waPhone} 
                    target="_blank" 
                    rel="noreferrer" 
                    onClick={(e) => { e.stopPropagation(); setActiveRowId(o.id); }} 
                    className="phone-action-btn btn-wa" 
                    style={{ 
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '20px',
                      height: '20px',
                      minWidth: '20px',
                      textDecoration: 'none',
                      flexShrink: 0,
                      padding: 0,
                      cursor: 'pointer',
                      color: '#16a34a',
                      background: 'rgba(22, 163, 74, 0.1)',
                      border: '1px solid rgba(22, 163, 74, 0.25)',
                      borderRadius: '5px',
                    }}
                    title="Open Direct WhatsApp Chat"
                  >
                    <svg style={{ width: '11px', height: '11px' }} fill="currentColor" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 00-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>
                  </a>
                  {typeof onQuickCallOrder === 'function' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveRowId(o.id);
                        onQuickCallOrder(o);
                      }}
                      title="Open CS Power Dialer (SIM / WhatsApp / QR / 1-Click Outcome)"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '20px',
                        height: '20px',
                        minWidth: '20px',
                        padding: 0,
                        cursor: 'pointer',
                        color: '#2563eb',
                        background: 'rgba(37, 99, 235, 0.1)',
                        border: '1px solid rgba(37, 99, 235, 0.28)',
                        borderRadius: '5px',
                        fontSize: '10px',
                        flexShrink: 0,
                      }}
                    >
                      📞
                    </button>
                  )}
                  {rowCallLock && String(rowCallLock.userId || '') !== String(user?.id || '') ? (
                    <span
                      title={`Currently being called by ${rowCallLock.agent}`}
                      style={{
                        fontSize: '0.62rem',
                        fontWeight: 800,
                        padding: '1px 5px',
                        borderRadius: 99,
                        background: 'rgba(239, 68, 68, 0.14)',
                        color: '#dc2626',
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      🔴 {rowCallLock.agent}
                    </span>
                  ) : (Number(o.call_attempts) || 0) > 0 ? (
                    <span
                      title={`${o.call_attempts} call attempt(s) · Last: ${o.last_call_outcome || 'logged'}${o.last_call_by ? ` by ${o.last_call_by}` : ''}${o.last_call_at ? ` at ${o.last_call_at}` : ''}`}
                      style={{
                        fontSize: '0.62rem',
                        fontWeight: 800,
                        padding: '1px 5px',
                        borderRadius: 99,
                        background: o.last_call_outcome === 'confirmed'
                          ? 'rgba(16, 185, 129, 0.13)'
                          : o.last_call_outcome === 'callback'
                            ? 'rgba(37, 99, 235, 0.12)'
                            : o.last_call_outcome === 'cancelled'
                              ? 'rgba(239, 68, 68, 0.12)'
                              : 'rgba(245, 158, 11, 0.14)',
                        color: o.last_call_outcome === 'confirmed'
                          ? '#059669'
                          : o.last_call_outcome === 'callback'
                            ? '#2563eb'
                            : o.last_call_outcome === 'cancelled'
                              ? '#dc2626'
                              : '#d97706',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      ×{o.call_attempts}
                    </span>
                  ) : null}
                </div>
              ) : '—'}
            </td>
          );
        }
        if (col.id === 'city') return <td key={col.id}><CityCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} /></td>
        if (col.id === 'address') return (
          <td key={col.id} className="break-words whitespace-normal">
            <AddressCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} />
          </td>
        )
        if (col.id === 'items') {
          let itemsList = [];
          if (o.line_items) {
            try {
              const parsed = typeof o.line_items === 'string' ? JSON.parse(o.line_items) : o.line_items;
              if (Array.isArray(parsed) && parsed.length > 0) {
                itemsList = parsed.map(i => {
                  const title = i.title || i.name || i.product_title || 'Item';
                  const variant = i.variant_title ? ` - ${i.variant_title}` : '';
                  const qty = i.quantity ? ` (x${i.quantity})` : '';
                  return `${title}${variant}${qty}`;
                });
              }
            } catch (_) {}
          }

          if (itemsList.length === 0 && o.product_titles) {
            itemsList = o.product_titles.split(/,|\n|\|/).map(s => s.trim()).filter(Boolean);
          }

          return (
            <td key={col.id} title={o.product_titles}>
              {itemsList.length === 0 ? (
                <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>—</span>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: '0.72rem', color: 'var(--text-primary)', lineHeight: 1.3, maxWidth: 240 }}>
                  {itemsList.map((item, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'flex-start' }}>
                      <span style={{ fontWeight: 700, color: 'var(--brand)', flexShrink: 0 }}>{idx + 1}.</span>
                      <span style={{ wordBreak: 'break-word', whiteSpace: 'normal' }}>{item}</span>
                    </div>
                  ))}
                </div>
              )}
            </td>
          );
        }
        if (col.id === 'price') return <td key={col.id} style={{ fontWeight: 700 }}>Rs {Math.round(parseFloat(o.price)||0).toLocaleString()}</td>
        if (col.id === 'paid_amount') return <td key={col.id}><PaidAmountCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} onOpenVerifyAdvance={onOpenVerifyAdvance} /></td>
        if (col.id === 'diff') return (
          <td key={col.id} style={{ color: diff > 1 && s.includes('delivered') ? 'var(--red)' : 'var(--text-muted)', fontWeight: diff > 1 && s.includes('delivered') ? 700 : 400 }}>
            {!isClear ? `Rs ${Math.round(diff).toLocaleString()}` : <span style={{color:'var(--green)'}}>✅ Clear</span>}
          </td>
        )
        if (col.id === 'delivery_status') {
          const isExchange = (s.includes('delivered') || s.includes('transit')) && parseInt(o.items_count) === 0;
          const hasAuthority = user?.role === 'admin' || user?.can_override_erp_status;
          
          return (
            <td key={col.id}>
              <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
                {hasAuthority ? (
                  <div className="relative-container">
                    {statusUpdatingId === o.id ? (
                      <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>⌛ Saving...</span>
                    ) : (
                      <select
                        value={o.delivery_status || 'Pending'}
                        onChange={(e) => {
                          setActiveRowId(o.id);
                          handleManualStatusChange(o.id, e.target.value);
                        }}
                        className="badge-select"
                        style={{ 
                          background: bg, 
                          color: color,
                          border: 'none',
                          padding: '2px 8px',
                          borderRadius: 12,
                          fontSize: '0.65rem',
                          fontWeight: 800,
                          cursor: 'pointer',
                          appearance: 'none',
                          textAlign: 'center'
                        }}
                      >
                        {ERP_STATUSES.filter(st => {
                          const isFinal = ['Delivered', 'Return Received'].includes(st);
                          if (!isFinal) return true;
                          return user?.role === 'admin' || user?.can_set_final_status === 1;
                        }).map(st => <option key={st} value={st}>{st}</option>)}
                      </select>
                    )}
                  </div>
                ) : (
                  <span className="badge" style={{ background: bg, color }}>{o.delivery_status || 'Pending'}</span>
                )}

                {isExchange && (
                  <span 
                    className="badge" 
                    style={{ background: 'var(--blue-dim)', color: 'var(--blue)', fontSize: '0.55rem', border: '1px solid var(--blue)' }}
                    title="Inventory was restocked/removed after delivery (likely an Exchange)"
                  >
                    🔄 EXCHANGE
                  </span>
                )}
              </div>
            </td>
          );
        }
        if (col.id === 'courier_status') {
          return (
            <td key={col.id}>
              {o.courier_status ? (
                <span 
                  style={{ 
                    fontSize: '0.65rem', 
                    color: 'var(--text-muted)', 
                    fontStyle: 'italic',
                    padding: '1px 5px',
                    borderRadius: 4,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.1)'
                  }}
                  title="Raw status from courier API"
                >
                  {o.courier_status}
                </span>
              ) : <span style={{ opacity: 0.3 }}>—</span>}
            </td>
          )
        }
        if (col.id === 'tracking_number') {
          const courierStr = (o.courier || '').toLowerCase();
          const isInstaPortal = courierStr.includes('insta') || courierStr.includes('lcs') || courierStr.includes('leopard') || courierStr.includes('tcs') || courierStr.includes('private rider');
          
          return (
            <td key={col.id} style={{ fontSize: '0.75rem', lineHeight: '13px', verticalAlign: 'middle' }}>
              {o.tracking_number ? (
                <div className="track-container-wrap" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '1px' }}>
                    <a 
                      href={isInstaPortal 
                        ? `https://insta-app-be.instaworld.pk/logistics/orderTracking/?tracking_number=${o.tracking_number}` 
                        : `https://postex.pk/tracking?cn=${o.tracking_number}`} 
                      target="_blank" 
                      rel="noreferrer" 
                      style={{ color: 'var(--blue)', textDecoration: 'none', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                      title="Open courier tracking portal"
                    >
                      🚚 {o.tracking_number}
                    </a>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setActiveRowId(o.id);
                        copyWithTooltip(o.tracking_number, e);
                        addToast('Tracking number copied!', 'success');
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: '2px 4px',
                        cursor: 'pointer',
                        color: 'var(--text-secondary)',
                        opacity: 0.7,
                        transition: 'all 0.15s ease',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: '4px',
                        flexShrink: 0
                      }}
                      className="track-copy-btn"
                      title="Copy tracking number"
                    >
                      <svg 
                        width="10" 
                        height="10" 
                        viewBox="0 0 24 24" 
                        fill="none" 
                        stroke="currentColor" 
                        strokeWidth="2.5" 
                        strokeLinecap="round" 
                        strokeLinejoin="round"
                      >
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      </svg>
                    </button>
                  </div>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.68rem', paddingLeft: '14px', display: 'block' }}>
                    {o.courier || '—'}
                  </span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <span style={{ opacity: 0.3, display: 'block' }}>—</span>
                  {o.courier && (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.68rem', display: 'block', marginTop: '1px' }}>
                      {o.courier}
                    </span>
                  )}
                </div>
              )}
            </td>
          )
        }
        if (col.id === 'courier_fee') return canSeeFinancials ? <td key={col.id}><CourierFeeCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} /></td> : <td key={col.id}>—</td>
        if (col.id === 'payment_status') return <td key={col.id}><span style={{ color: o.payment_status === 'Paid' ? 'var(--green)' : 'var(--orange)', fontWeight: 600 }}>{o.payment_status || 'Unpaid'}</span></td>
        if (col.id === 'cost') return canSeeFinancials ? (
          <td 
            key={col.id} 
            style={{ position: 'relative', overflow: 'visible' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <CostCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} />
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveRowId(o.id);
                  if (String(activeTooltipOrderId) === String(o.id)) {
                    setActiveTooltipOrderId(null);
                    setBreakdown(null);
                    setTooltipTriggerEl(null);
                  } else {
                    setTooltipTriggerEl(e.currentTarget);
                    setActiveTooltipOrderId(o.id);
                    fetchBreakdown(o.id);
                  }
                }}
                style={{ 
                  background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', 
                  borderRadius: '50%', width: 20, height: 20, display: 'flex', 
                  alignItems: 'center', justifyContent: 'center', cursor: 'pointer', 
                  fontSize: '0.7rem', color: 'var(--brand)', transition: 'all 0.2s'
                }}
                aria-label="View itemized cost breakdown"
              >
                ℹ️
              </button>
            </div>
          </td>
        ) : null
        if (col.id === 'profit') {
          if (!canSeeFinancials) return null
          const fee = parseFloat(o.courier_fee) || 0
          const cost = parseFloat(o.cost) || 0
          const price = parseFloat(o.price) || 0
          const profit = price - cost - fee
          return (
            <td 
              key={col.id} 
              style={{ fontWeight: 800, color: profit > 0 ? 'var(--green)' : 'var(--red)', position: 'relative', overflow: 'visible' }}
            >
              Rs {Math.round(profit).toLocaleString()}
            </td>
          )
        }
        if (col.id === 'order_source') return <td key={col.id} style={{ fontSize: '0.7rem', opacity: 0.7 }}>{o.order_source || 'Shopify'}</td>
        if (col.id === 'status_date') return <td key={col.id} style={{ fontSize: '0.7rem', opacity: 0.7 }}>{o.status_date ? new Date(o.status_date).toLocaleDateString() : '—'}</td>
        if (col.id === 'payment_ref') return <td key={col.id} style={{ fontSize: '0.7rem' }}>{o.payment_ref || '—'}</td>
        if (col.id === 'payment_date') return <td key={col.id} style={{ fontSize: '0.7rem', color: 'var(--green)' }}>{o.payment_date || '—'}</td>
        if (col.id === 'tags') {
          const rawTags = o.tags || '';
          const tagList = rawTags.split(',').map(t => t.trim()).filter(Boolean);
          if (tagList.length === 0) return <td key={col.id} style={{ fontSize: '0.75rem', opacity: 0.4 }}>—</td>;
          return (
            <td key={col.id}>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                {tagList.map((tag, idx) => {
                  const isReady = tag.toLowerCase() === 'ready to book';
                  const isAlreadyDispatched = Boolean(o.tracking_number) || ['booked', 'in transit', 'delivered', 'returned', 'return received', 'cancelled'].includes(s);
                  const isStaleReady = isReady && isAlreadyDispatched;
                  return (
                    <span
                      key={idx}
                      className="badge"
                      style={{
                        background: isStaleReady ? 'var(--bg-elevated)' : isReady ? 'rgba(236, 72, 153, 0.14)' : 'rgba(168, 85, 247, 0.12)',
                        color: isStaleReady ? 'var(--text-muted)' : isReady ? '#db2777' : 'var(--brand)',
                        border: `1px solid ${isStaleReady ? 'var(--border)' : isReady ? 'rgba(236, 72, 153, 0.4)' : 'rgba(168, 85, 247, 0.3)'}`,
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: 6,
                        whiteSpace: 'nowrap',
                        textDecoration: isStaleReady ? 'line-through' : 'none',
                        opacity: isStaleReady ? 0.6 : 1
                      }}
                      title={isStaleReady ? 'Order already fulfilled/booked — Ready to Book tag queued for auto-cleanup' : `Shopify Tag: ${tag}`}
                    >
                      {isStaleReady ? '🧹' : isReady ? '📋' : '🏷️'} {tag}
                    </span>
                  );
                })}
              </div>
            </td>
          );
        }
        if (col.id === 'notes') return <td key={col.id}><NoteCell order={o} onSave={updateOrderField} onInteraction={() => setActiveRowId(o.id)} /></td>
        return <td key={col.id}>—</td>
      })}
    </tr>
  );
}, (prev, next) => {
  return prev.o === next.o &&
         prev.isSelected === next.isSelected &&
         prev.statusUpdatingId === next.statusUpdatingId &&
         prev.bookingId === next.bookingId &&
         prev.activeTooltipOrderId === next.activeTooltipOrderId &&
         prev.cols === next.cols &&
         prev.onForceResync === next.onForceResync &&
         prev.onQuickCallOrder === next.onQuickCallOrder &&
         (prev.rowCallLock?.agent || null) === (next.rowCallLock?.agent || null) &&
         (prev.rowCallLock?.userId || null) === (next.rowCallLock?.userId || null) &&
         prev.orderCountsMap[prev.o.id] === next.orderCountsMap[next.o.id] &&
         ((prev.activeRowId === prev.o.id) === (next.activeRowId === next.o.id));
});

export default CommandTableRow;
