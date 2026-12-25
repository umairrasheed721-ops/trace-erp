import React from 'react'
import { useApp } from '../../context/AppContext'
import { copyWithTooltip } from '../../utils/orderUtils'

const formatPhone = (phoneVal) => {
  if (!phoneVal) return ''
  const phoneStr = String(phoneVal).trim()
  if (phoneStr.length === 10 && phoneStr.startsWith('3')) return '0' + phoneStr
  return phoneStr
}

function parseOrderItems(o) {
  let itemsList = []
  if (o.line_items) {
    try {
      const parsed = typeof o.line_items === 'string' ? JSON.parse(o.line_items) : o.line_items
      if (Array.isArray(parsed) && parsed.length > 0) {
        itemsList = parsed.map((i) => {
          const title = i.title || i.name || i.product_title || 'Item'
          const variant = i.variant_title && i.variant_title !== 'Default Title' ? ` — ${i.variant_title}` : ''
          const qty = i.quantity ? ` ×${i.quantity}` : ''
          return `${title}${variant}${qty}`
        })
      }
    } catch (_) {}
  }
  if (itemsList.length === 0 && o.product_titles) {
    itemsList = o.product_titles.split(/,|\n|\|/).map((s) => s.trim()).filter(Boolean)
  }
  return itemsList
}

export default function CommandMobileCards({
  filteredOrders = [],
  selectedIds = [],
  setSelectedIds,
  fetchOrderDetails,
  onViewHistory,
  bookingId,
  statusUpdatingId,
  handleConfirmOrder,
  handleRevertConfirm,
  handleBookPostEx,
  handleCancelBooking,
  handleBookInstaworld,
  handleManualStatusChange,
  formatCustomerName,
  waTemplates = [],
  orderCountsMap = {},
  setCustomerHistoryPhone,
  canSeeFinancials,
  setActiveTooltipOrderId,
  setTooltipTriggerEl,
  fetchBreakdown,
  user,
  ERP_STATUSES = [],
  getStatusColor,
  onForceResync,
  activeRowId,
  setActiveRowId,
  onOpenVerifyAdvance,
  activeCallLocks = {},
  onQuickCallOrder
}) {
  const { addToast, activeStore } = useApp()

  const handleWaSelect = async (o, formattedPhone, actionValue) => {
    if (!actionValue || !formattedPhone) return
    const waPhone = formattedPhone.replace(/\D/g, '').replace(/^0/, '92')
    const name = formatCustomerName(o.customer_name)
    const orderId = o.ref_number || o.shopify_order_id
    const price = Math.round(parseFloat(o.price) || 0)

    if (actionValue === 'manual_cod') {
      const msg = `Assalam o Alaikum ${name}, please confirm your order #${orderId} of Rs. ${price}. Reply 1 to Confirm, 2 to Cancel.`
      window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`, '_blank')
      return
    }

    if (actionValue.startsWith('template_')) {
      const templateId = parseInt(actionValue.replace('template_', ''), 10)
      const template = waTemplates.find((t) => t.id === templateId)
      if (!template) return

      const courier = o.courier || 'our courier'
      const tracking = o.tracking_number || ''
      const trackingSlug = o.tracking_slug || 'tr_mock_slug'
      const trackingLink = `${window.location.origin}/track/${trackingSlug}`
      let courierLink = 'N/A'
      if (tracking && tracking !== 'N/A') {
        const cLow = courier.toLowerCase()
        courierLink = cLow.includes('postex')
          ? `https://postex.pk/tracking?cn=${tracking}`
          : `https://insta-app-be.instaworld.pk/logistics/orderTracking/?tracking_number=${tracking}`
      }

      const msg = (template.content || '')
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
        .replace(/\[ItemsCount\]/g, o.items_count || '0')
        .replace(/\[Link\]/g, trackingLink)
        .replace(/\[TraceLink\]/g, trackingLink)
        .replace(/\[CourierLink\]/g, courierLink)

      window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`, '_blank')
    }
  }

  if (filteredOrders.length === 0) {
    return (
      <div className="empty-state" style={{ padding: '42px 16px' }}>
        <div className="empty-icon">🔍</div>
        <h3>No Orders Found</h3>
        <p>Filters adjust karein ya search clear karein</p>
      </div>
    )
  }

  const today = new Date()
  today.setHours(0, 0, 0, 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 0' }}>
      {filteredOrders.map((o) => {
        const isSelected = selectedIds.includes(o.id)
        const isActive = activeRowId === o.id
        const { bg, color } = getStatusColor(o.delivery_status)
        const s = (o.delivery_status || '').toLowerCase()
        const orderDate = o.order_date ? new Date(o.order_date) : null
        const daysOld = orderDate ? Math.floor((today - orderDate) / 86400000) : 0
        const isPending = !s.includes('delivered') && !s.includes('return') && !s.includes('cancel')
        const dateAged = isPending && daysOld >= 5
        const formattedPhone = formatPhone(o.phone)
        const itemsList = parseOrderItems(o)
        const orderCount = orderCountsMap[o.id] || 1
        const hasAuthority = user?.role === 'admin' || user?.can_override_erp_status
        const priceNum = Math.round(parseFloat(o.price) || 0)
        const paidNum = Math.round(parseFloat(o.paid_amount) || 0)
        const costNum = Math.round(parseFloat(o.cost) || 0)
        const bookedCodNum = o.booked_cod_amount !== null && o.booked_cod_amount !== undefined ? Math.round(parseFloat(o.booked_cod_amount) || 0) : null
        const hasAdvanceGap = bookedCodNum !== null && bookedCodNum < priceNum - 1 && !o.advance_verified_at
        const courierStr = (o.courier || '').toLowerCase()
        const isInstaPortal = courierStr.includes('insta') || courierStr.includes('lcs') || courierStr.includes('leopard') || courierStr.includes('tcs')
        const rowCallLock = activeCallLocks?.[String(o.id)] || null

        return (
          <div
            key={o.id}
            data-order-id={o.id}
            onClick={() => setActiveRowId(o.id)}
            style={{
              background: isSelected
                ? 'rgba(124, 58, 237, 0.08)'
                : o.payment_status === 'COD Cancelled'
                  ? 'rgba(239, 68, 68, 0.06)'
                  : 'var(--bg-surface)',
              border: isSelected
                ? '1.5px solid var(--brand)'
                : isActive
                  ? '1.5px solid rgba(99, 102, 241, 0.55)'
                  : '1px solid var(--border-bright)',
              borderLeft: `4px solid ${color}`,
              borderRadius: 13,
              padding: '11px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.12)'
            }}
          >
            {/* Row 1: Checkbox + Order Ref + Date + Status + Price */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const checked = e.target.checked
                    if (checked) setSelectedIds((prev) => Array.from(new Set([...prev, o.id])))
                    else setSelectedIds((prev) => prev.filter((id) => id !== o.id))
                  }}
                  style={{ width: 19, height: 19, accentColor: 'var(--brand)', flexShrink: 0, cursor: 'pointer' }}
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setActiveRowId(o.id)
                        fetchOrderDetails(o.id)
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: 'var(--brand)',
                        fontWeight: 900,
                        fontSize: '0.92rem',
                        cursor: 'pointer'
                      }}
                    >
                      {o.ref_number || `#${o.shopify_order_id}`}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        copyWithTooltip(o.ref_number || o.shopify_order_id, e)
                        addToast('Order # copied!', 'success', 1400)
                      }}
                      style={{ background: 'none', border: 'none', padding: '1px 3px', fontSize: '0.72rem', color: 'var(--text-muted)', cursor: 'pointer' }}
                      title="Copy Order #"
                    >
                      📋
                    </button>
                    <span style={{ fontSize: '0.7rem', fontWeight: dateAged ? 800 : 600, color: dateAged ? 'var(--orange)' : 'var(--text-muted)' }}>
                      {o.order_date || '—'}{dateAged ? ` · ${daysOld}d` : ''}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {hasAuthority ? (
                  statusUpdatingId === o.id ? (
                    <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>⌛</span>
                  ) : (
                    <select
                      value={o.delivery_status || 'Pending'}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        setActiveRowId(o.id)
                        handleManualStatusChange(o.id, e.target.value)
                      }}
                      style={{
                        background: bg,
                        color,
                        border: 'none',
                        padding: '4px 8px',
                        borderRadius: 12,
                        fontSize: '0.68rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      {ERP_STATUSES.filter((st) => {
                        const isFinal = ['Delivered', 'Return Received'].includes(st)
                        if (!isFinal) return true
                        return user?.role === 'admin' || user?.can_set_final_status === 1
                      }).map((st) => (
                        <option key={st} value={st} style={{ background: 'var(--bg-surface)', color: 'var(--text-primary)' }}>
                          {st}
                        </option>
                      ))}
                    </select>
                  )
                ) : (
                  <span style={{ background: bg, color, padding: '3px 8px', borderRadius: 12, fontSize: '0.68rem', fontWeight: 800 }}>
                    {o.delivery_status || 'Pending'}
                  </span>
                )}
                <strong className="tabular-nums" style={{ fontSize: '0.92rem', color: 'var(--text-primary)' }}>
                  Rs {priceNum.toLocaleString()}
                </strong>
              </div>
            </div>

            {/* Row 2: Customer Name + City + Repeat Badge + Quick Call / WA */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                    {formatCustomerName(o.customer_name) || 'Customer'}
                  </span>
                  {o.city && (
                    <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '1px 7px', borderRadius: 6, background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>
                      📍 {o.city}
                    </span>
                  )}
                  {orderCount > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setCustomerHistoryPhone({ phone: formattedPhone, email: o.email, name: o.customer_name })
                      }}
                      style={{
                        background: 'var(--green-dim)',
                        color: 'var(--green)',
                        border: '1px solid var(--green)',
                        borderRadius: 99,
                        padding: '1px 7px',
                        fontSize: '0.66rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      🔁 {orderCount} Orders
                    </button>
                  )}
                </div>
                {o.address && (
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {o.address}
                  </div>
                )}
              </div>

              {/* 1-Tap Phone + Power Dialer + WhatsApp Template */}
              {formattedPhone && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                  <a
                    href={`tel:${formattedPhone}`}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 9,
                      background: 'rgba(59, 130, 246, 0.14)',
                      border: '1px solid rgba(59, 130, 246, 0.38)',
                      color: '#3b82f6',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      textDecoration: 'none',
                      fontSize: '0.95rem'
                    }}
                    title={`Call ${formattedPhone}`}
                  >
                    📞
                  </a>
                  {typeof onQuickCallOrder === 'function' && (
                    <button
                      type="button"
                      onClick={() => onQuickCallOrder(o)}
                      style={{
                        height: 34,
                        padding: '0 8px',
                        borderRadius: 9,
                        background: rowCallLock ? 'rgba(245, 158, 11, 0.16)' : 'rgba(99, 102, 241, 0.14)',
                        border: rowCallLock ? '1px solid rgba(245, 158, 11, 0.45)' : '1px solid rgba(99, 102, 241, 0.38)',
                        color: rowCallLock ? '#d97706' : '#6366f1',
                        fontSize: '0.7rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                      title="Open CS Power Dialer for this order"
                    >
                      {rowCallLock ? `🔒 ${rowCallLock.agent_name || 'Busy'}` : '⚡ Dial'}
                    </button>
                  )}
                  <div style={{ position: 'relative', width: 34, height: 34 }}>
                    <select
                      value=""
                      onChange={(e) => {
                        const val = e.target.value
                        e.target.value = ''
                        handleWaSelect(o, formattedPhone, val)
                      }}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 9,
                        background: 'rgba(37, 211, 102, 0.14)',
                        border: '1px solid rgba(37, 211, 102, 0.4)',
                        color: 'transparent',
                        cursor: 'pointer',
                        appearance: 'none',
                        WebkitAppearance: 'none'
                      }}
                      title="Send WhatsApp Template"
                    >
                      <option value="" disabled>💬</option>
                      <option value="manual_cod" style={{ color: '#111', background: '#fff' }}>📱 Manual COD Confirm</option>
                      {waTemplates.map((t) => (
                        <option key={t.id} value={`template_${t.id}`} style={{ color: '#111', background: '#fff' }}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', fontSize: '0.95rem' }}>
                      💬
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Row 3: Items Summary */}
            {itemsList.length > 0 && (
              <div style={{ background: 'var(--bg-elevated)', borderRadius: 8, padding: '6px 9px', fontSize: '0.74rem', color: 'var(--text-primary)', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {itemsList.slice(0, 3).map((it, i) => (
                  <div key={i} style={{ display: 'flex', gap: 5 }}>
                    <span style={{ fontWeight: 800, color: 'var(--brand)' }}>{i + 1}.</span>
                    <span style={{ wordBreak: 'break-word' }}>{it}</span>
                  </div>
                ))}
                {itemsList.length > 3 && (
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 700 }}>
                    +{itemsList.length - 3} more item(s) — tap Edit to view all
                  </div>
                )}
              </div>
            )}

            {/* Row 4: Courier Tracking + Tags + Admin Financial Badges */}
            {(o.tracking_number || o.courier_status || o.tags || canSeeFinancials || hasAdvanceGap) && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center', fontSize: '0.7rem' }} onClick={(e) => e.stopPropagation()}>
                {o.tracking_number && (
                  <a
                    href={isInstaPortal
                      ? `https://insta-app-be.instaworld.pk/logistics/orderTracking/?tracking_number=${o.tracking_number}`
                      : `https://postex.pk/tracking?cn=${o.tracking_number}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: 'rgba(59, 130, 246, 0.12)',
                      border: '1px solid rgba(59, 130, 246, 0.35)',
                      color: 'var(--blue)',
                      fontWeight: 700,
                      textDecoration: 'none'
                    }}
                  >
                    🚚 {o.courier ? `${o.courier}: ` : ''}{o.tracking_number}
                  </a>
                )}
                {o.courier_status && (
                  <span style={{ padding: '2px 7px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                    {o.courier_status}
                  </span>
                )}
                {canSeeFinancials && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setTooltipTriggerEl(e.currentTarget)
                      setActiveTooltipOrderId(o.id)
                      fetchBreakdown(o.id)
                    }}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 6,
                      border: costNum <= 0 ? '1px solid rgba(239, 68, 68, 0.5)' : '1px solid var(--border-bright)',
                      background: costNum <= 0 ? 'rgba(239, 68, 68, 0.14)' : 'var(--bg-elevated)',
                      color: costNum <= 0 ? 'var(--red)' : 'var(--text-secondary)',
                      fontWeight: 800,
                      fontSize: '0.69rem',
                      cursor: 'pointer'
                    }}
                  >
                    {costNum <= 0 ? '🛑 Cost Rs 0' : `Cost Rs ${costNum.toLocaleString()}`}
                  </button>
                )}
                {paidNum > 0 && (
                  <span style={{ padding: '2px 7px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.12)', color: '#059669', fontWeight: 700 }}>
                    Paid Rs {paidNum.toLocaleString()}
                  </span>
                )}
                {hasAdvanceGap && typeof onOpenVerifyAdvance === 'function' && (
                  <button
                    type="button"
                    onClick={() => onOpenVerifyAdvance(o)}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 6,
                      background: 'rgba(245, 158, 11, 0.16)',
                      border: '1px solid rgba(245, 158, 11, 0.45)',
                      color: '#d97706',
                      fontWeight: 800,
                      fontSize: '0.69rem',
                      cursor: 'pointer'
                    }}
                  >
                    🏦 Verify Adv (COD {bookedCodNum})
                  </button>
                )}
                {o.tags && (
                  <span style={{ padding: '2px 6px', borderRadius: 6, background: 'var(--bg-elevated)', color: 'var(--text-muted)', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    🏷️ {o.tags}
                  </span>
                )}
              </div>
            )}

            {/* Row 5: Action Controls Bar (100% Parity with Desktop Row Actions) */}
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                borderTop: '1px solid var(--border)',
                paddingTop: 8
              }}
            >
              {bookingId === o.id ? (
                <span style={{ fontSize: '0.76rem', color: 'var(--brand)', fontWeight: 800 }}>⌛ Processing...</span>
              ) : (
                <>
                  {costNum <= 0 && (
                    <button
                      type="button"
                      onClick={() => fetchOrderDetails(o.id)}
                      style={{
                        height: 32,
                        padding: '0 9px',
                        borderRadius: 8,
                        border: 'none',
                        background: 'var(--red)',
                        color: '#fff',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      🛑 Fix Cost
                    </button>
                  )}

                  {!o.tracking_number && s !== 'confirmed' && (
                    <button
                      type="button"
                      disabled={costNum <= 0}
                      onClick={() => handleConfirmOrder(o.id)}
                      style={{
                        height: 32,
                        padding: '0 11px',
                        borderRadius: 8,
                        border: '1px solid rgba(16, 185, 129, 0.4)',
                        background: costNum <= 0 ? 'var(--bg-elevated)' : 'rgba(16, 185, 129, 0.14)',
                        color: costNum <= 0 ? 'var(--text-muted)' : '#059669',
                        fontSize: '0.75rem',
                        fontWeight: 800,
                        cursor: costNum <= 0 ? 'not-allowed' : 'pointer'
                      }}
                    >
                      ✅ Confirm
                    </button>
                  )}

                  {!o.tracking_number && s === 'confirmed' && (
                    <>
                      <select
                        disabled={costNum <= 0}
                        value=""
                        onChange={(e) => {
                          const action = e.target.value
                          if (action === 'postex') handleBookPostEx(o.id)
                          else if (action.startsWith('insta:')) handleBookInstaworld(o.id, action.split(':')[1])
                        }}
                        style={{
                          height: 32,
                          padding: '0 10px',
                          borderRadius: 8,
                          border: 'none',
                          background: costNum <= 0 ? 'var(--bg-elevated)' : 'var(--brand)',
                          color: costNum <= 0 ? 'var(--text-muted)' : '#fff',
                          fontSize: '0.75rem',
                          fontWeight: 800,
                          cursor: costNum <= 0 ? 'not-allowed' : 'pointer'
                        }}
                      >
                        <option value="" disabled>🚀 Book Courier</option>
                        {activeStore?.postex_token && <option value="postex" style={{ color: '#111', background: '#fff' }}>⚡ PostEx</option>}
                        {activeStore?.instaworld_key && <option value="insta:primary" style={{ color: '#111', background: '#fff' }}>🌐 Instaworld 1</option>}
                        {activeStore?.instaworld_key_backup && <option value="insta:backup" style={{ color: '#111', background: '#fff' }}>🌐 Instaworld 2</option>}
                        {activeStore?.instaworld_key_3 && <option value="insta:key3" style={{ color: '#111', background: '#fff' }}>🌐 Instaworld 3</option>}
                      </select>
                      <button
                        type="button"
                        onClick={() => handleRevertConfirm(o.id)}
                        style={{
                          height: 32,
                          padding: '0 9px',
                          borderRadius: 8,
                          border: '1px solid rgba(245, 158, 11, 0.4)',
                          background: 'rgba(245, 158, 11, 0.12)',
                          color: '#d97706',
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        ↩️ Revert
                      </button>
                    </>
                  )}

                  {!!o.tracking_number && ['booked', 'pending', 'confirmed'].includes(s) && (
                    <button
                      type="button"
                      onClick={() => handleCancelBooking(o.id)}
                      style={{
                        height: 32,
                        padding: '0 10px',
                        borderRadius: 8,
                        border: '1px solid rgba(239, 68, 68, 0.38)',
                        background: 'rgba(239, 68, 68, 0.1)',
                        color: '#dc2626',
                        fontSize: '0.74rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      🛑 Cancel Book
                    </button>
                  )}
                </>
              )}

              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5 }}>
                {typeof onForceResync === 'function' && (
                  <button
                    type="button"
                    onClick={() => onForceResync(o.id)}
                    className="btn btn-secondary btn-sm"
                    style={{ height: 32, padding: '0 9px', borderRadius: 8 }}
                    title="Force Resync from Shopify"
                  >
                    🔄
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onViewHistory(o)}
                  className="btn btn-secondary btn-sm"
                  style={{ height: 32, padding: '0 9px', borderRadius: 8 }}
                  title="Order History Timeline"
                >
                  📜
                </button>
                <button
                  type="button"
                  onClick={() => fetchOrderDetails(o.id)}
                  className="btn btn-primary btn-sm"
                  style={{ height: 32, padding: '0 11px', borderRadius: 8, fontWeight: 800, fontSize: '0.74rem' }}
                >
                  ✏️ Edit
                </button>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
