import React from 'react'
import { useApp } from '../context/AppContext'
import useIsMobile from '../hooks/useIsMobile'

export default function BulkActions({
  selectedIds,
  selectedOrders = [],
  setSelectedIds,
  bulkActionLoading,
  handleBulkConfirm,
  handleBulkSyncStatus,
  handleBulkSyncCourier,
  handleBulkRevert,
  handleBulkUpdateStatus,
  handleBulkWhatsApp,
  handleBulkCallQueue,
  handleExportTracking,
  handleBulkBookPostEx,
  handleBulkBookInstaworld,
  handleBulkCancel,
  handleOpenPickList,
  handleOpenShippingLabels,
  handleBulkRetryFulfillment,
  totalMatching,
  handleSelectAllMatching
}) {
  const { user, activeStore } = useApp()
  const isMobile = useIsMobile(820)
  if (selectedIds.length === 0) return null

  // Smart Selection Breakdown Pills
  let pendingCount = 0
  let confirmedCount = 0
  let trackedCount = 0
  let zeroCostCount = 0
  for (const o of selectedOrders) {
    const st = (o.delivery_status || '').toLowerCase()
    const hasTrack = Boolean(o.tracking_number && String(o.tracking_number).trim() !== '')
    if (hasTrack) trackedCount++
    else if (st === 'confirmed') confirmedCount++
    else pendingCount++
    if (!o.cost || parseFloat(o.cost) <= 0) zeroCostCount++
  }
  const hasSelectionMeta = selectedOrders.length > 0
  const canBook = !hasSelectionMeta || (selectedOrders.length - trackedCount > 0)
  const canCancel = !hasSelectionMeta || trackedCount > 0
  const canRevert = !hasSelectionMeta || (selectedOrders.length - trackedCount > 0)

  const styles = {
    container: {
      background: 'var(--bg-surface)',
      color: 'var(--text-primary)',
      padding: isMobile ? '7px 9px' : '7px 12px',
      borderRadius: '11px',
      marginBottom: '10px',
      position: 'sticky',
      top: isMobile ? '56px' : '10px',
      zIndex: 100,
      boxShadow: '0 8px 24px -6px rgba(124, 58, 237, 0.16), 0 2px 8px rgba(0, 0, 0, 0.06)',
      border: '1.5px solid var(--brand)',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      flexWrap: isMobile ? 'nowrap' : 'wrap',
      overflowX: isMobile ? 'auto' : 'visible',
      WebkitOverflowScrolling: 'touch'
    },
    divider: {
      width: '1px',
      height: '20px',
      background: 'var(--border)',
      margin: '0 2px'
    },
    selectionText: {
      fontSize: '12px',
      fontWeight: '800',
      color: 'var(--brand)',
      background: 'var(--brand-glow)',
      border: '1px solid var(--brand)',
      padding: '3px 8px',
      borderRadius: '7px',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '4px',
      whiteSpace: 'nowrap'
    },
    btnSelectAll: {
      background: 'var(--bg-elevated)',
      color: 'var(--text-primary)',
      fontWeight: '700',
      border: '1px solid var(--border-bright)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      transition: 'all 0.15s'
    },
    selectBook: {
      background: 'var(--brand)',
      color: '#ffffff',
      fontWeight: '700',
      border: '1px solid var(--brand)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      minWidth: '132px',
      cursor: 'pointer',
      outline: 'none',
      boxShadow: '0 2px 8px var(--brand-glow)'
    },
    btnCancelBooking: {
      background: 'rgba(239, 68, 68, 0.1)',
      color: '#dc2626',
      fontWeight: '700',
      border: '1px solid rgba(239, 68, 68, 0.3)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'all 0.15s'
    },
    btnConfirm: {
      background: 'rgba(16, 185, 129, 0.12)',
      color: '#059669',
      fontWeight: '700',
      border: '1px solid rgba(16, 185, 129, 0.35)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'all 0.15s'
    },
    btnRevert: {
      background: 'rgba(245, 158, 11, 0.12)',
      color: '#d97706',
      fontWeight: '700',
      border: '1px solid rgba(245, 158, 11, 0.35)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'all 0.15s'
    },
    selectStatus: {
      background: 'var(--bg-elevated)',
      color: 'var(--text-primary)',
      fontWeight: '700',
      border: '1px solid var(--border-bright)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      minWidth: '116px',
      cursor: 'pointer',
      outline: 'none'
    },
    btnSecondary: {
      background: 'var(--bg-elevated)',
      color: 'var(--text-primary)',
      fontWeight: '700',
      border: '1px solid var(--border-bright)',
      borderRadius: '7px',
      padding: '4px 9px',
      fontSize: '11.5px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'all 0.15s'
    },
    btnCancel: {
      marginLeft: 'auto',
      background: 'transparent',
      color: 'var(--text-secondary)',
      border: '1px solid var(--border)',
      borderRadius: '7px',
      fontWeight: '700',
      padding: '4px 9px',
      fontSize: '11.5px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'all 0.15s'
    }
  }

  return (
    <div style={styles.container}>
      <div style={styles.selectionText}>📦 {selectedIds.length}</div>

      {hasSelectionMeta && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {pendingCount > 0 && (
            <span style={{ fontSize: '10.5px', fontWeight: 700, padding: '2px 7px', borderRadius: 99, background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
              {pendingCount} Pending
            </span>
          )}
          {confirmedCount > 0 && (
            <span style={{ fontSize: '10.5px', fontWeight: 700, padding: '2px 7px', borderRadius: 99, background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.3)', color: '#059669' }}>
              {confirmedCount} Confirmed
            </span>
          )}
          {trackedCount > 0 && (
            <span style={{ fontSize: '10.5px', fontWeight: 700, padding: '2px 7px', borderRadius: 99, background: 'rgba(99,102,241,0.12)', border: '1px solid rgba(99,102,241,0.3)', color: '#4f46e5' }}>
              {trackedCount} Tracked
            </span>
          )}
          {zeroCostCount > 0 && (
            <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '2px 7px', borderRadius: 99, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#dc2626' }}>
              🛑 {zeroCostCount} Rs 0 Cost
            </span>
          )}
        </div>
      )}
      
      {totalMatching > selectedIds.length && (
        <button 
          onClick={handleSelectAllMatching}
          style={styles.btnSelectAll}
        >
          Select all {totalMatching}
        </button>
      )}

      {/* --- BULK BOOKING CONTROLS --- */}
      <select 
        style={{ ...styles.selectBook, opacity: (!canBook || bulkActionLoading) ? 0.45 : 1, cursor: (!canBook || bulkActionLoading) ? 'not-allowed' : 'pointer' }}
        disabled={bulkActionLoading || !canBook}
        title={canBook ? 'Book selected untracked orders' : 'All selected orders already have tracking numbers'}
        onChange={(e) => {
          const val = e.target.value;
          if (val === 'postex') handleBulkBookPostEx();
          else if (val) handleBulkBookInstaworld(val);
          e.target.value = '';
        }}
        value=""
      >
        <option value="" disabled style={{ color: '#111827', background: '#ffffff' }}>🚀 Book Order</option>
        {activeStore?.postex_token && <option value="postex" style={{ color: '#111827', background: '#ffffff' }}>PostEx</option>}
        {activeStore?.instaworld_key && (
          <option value="insta:primary" style={{ color: '#111827', background: '#ffffff' }}>
            Instaworld (API 1: {activeStore.instaworld_key.substring(0, 4)}...)
          </option>
        )}
        {activeStore?.instaworld_key_backup && (
          <option value="insta:backup" style={{ color: '#111827', background: '#ffffff' }}>
            Instaworld (API 2: {activeStore.instaworld_key_backup.substring(0, 4)}...)
          </option>
        )}
        {activeStore?.instaworld_key_3 && (
          <option value="insta:key3" style={{ color: '#111827', background: '#ffffff' }}>
            Instaworld (API 3: {activeStore.instaworld_key_3.substring(0, 4)}...)
          </option>
        )}
      </select>

      <button 
        disabled={bulkActionLoading || !canCancel}
        onClick={handleBulkCancel}
        title={canCancel ? `Cancel booking on ${trackedCount} tracked order(s)` : 'No tracked/booked orders selected'}
        style={{ ...styles.btnCancelBooking, opacity: (!canCancel || bulkActionLoading) ? 0.42 : 1, cursor: (!canCancel || bulkActionLoading) ? 'not-allowed' : 'pointer' }}
      >
        🛑 Cancel Book{trackedCount > 0 ? ` (${trackedCount})` : ''}
      </button>

      <div style={styles.divider} />

      <button 
        disabled={bulkActionLoading}
        onClick={handleBulkConfirm}
        title='Mark Confirmed & add "Ready to Book" tag on Shopify'
        style={styles.btnConfirm}
      >
        {bulkActionLoading ? '⌛...' : '✅ Confirm'}
      </button>

      <button 
        disabled={bulkActionLoading || !canRevert}
        onClick={handleBulkRevert}
        title={canRevert ? 'Revert untracked orders to Pending & remove "Ready to Book" tag' : 'Tracked orders must use Cancel Booking instead of Revert'}
        style={{ ...styles.btnRevert, opacity: (!canRevert || bulkActionLoading) ? 0.42 : 1, cursor: (!canRevert || bulkActionLoading) ? 'not-allowed' : 'pointer' }}
      >
        {bulkActionLoading ? '⌛...' : '↩️ Revert'}
      </button>

      <div style={styles.divider} />

      <select 
        style={styles.selectStatus}
        disabled={bulkActionLoading}
        onChange={(e) => handleBulkUpdateStatus(e.target.value)}
        value=""
      >
        <option value="" disabled>🏷️ Set Status</option>
        <option value="Pending">Pending</option>
        <option value="Confirmed">Confirmed</option>
        <option value="Booked">Booked</option>
        <option value="In Transit">In Transit</option>
        {(user?.role === 'admin' || user?.can_set_final_status === 1) && (
          <>
            <option value="Delivered">Delivered</option>
            <option value="Return Received">Return Received</option>
          </>
        )}
        <option value="Returned">Returned</option>
        <option value="Cancelled">Cancelled</option>
      </select>

      {typeof handleBulkSyncStatus === 'function' && (
        <button 
          disabled={bulkActionLoading}
          onClick={handleBulkSyncStatus}
          title="Pull latest status, tags & details from Shopify for selected orders"
          style={styles.btnSecondary}
        >
          🔄 Shopify
        </button>
      )}

      {typeof handleBulkSyncCourier === 'function' && (
        <button 
          disabled={bulkActionLoading || !canCancel}
          onClick={handleBulkSyncCourier}
          title={canCancel ? 'Fetch live PostEx / Instaworld courier status for selected orders' : 'Select tracked orders to sync courier status'}
          style={{ ...styles.btnSecondary, opacity: (!canCancel || bulkActionLoading) ? 0.42 : 1, cursor: (!canCancel || bulkActionLoading) ? 'not-allowed' : 'pointer' }}
        >
          🚚 Courier
        </button>
      )}

      {typeof handleOpenPickList === 'function' && (
        <button
          disabled={bulkActionLoading}
          onClick={handleOpenPickList}
          title="Generate SKU-wise Warehouse Pick-List for selected orders"
          style={{
            ...styles.btnSecondary,
            color: 'var(--brand)',
            border: '1px solid var(--brand)',
            background: 'var(--brand-glow)',
          }}
        >
          📋 Pick-List ({selectedIds.length})
        </button>
      )}

      {typeof handleOpenShippingLabels === 'function' && (
        <button
          disabled={bulkActionLoading || !canCancel}
          onClick={handleOpenShippingLabels}
          title={canCancel ? `Preview & Print A4 3-Up PostEx / Instaworld Shipping Labels (${trackedCount} booked)` : 'Select booked/tracked orders to print Shipping Labels'}
          style={{
            ...styles.btnSecondary,
            color: '#15803d',
            border: '1px solid rgba(22, 163, 74, 0.45)',
            background: 'rgba(22, 163, 74, 0.12)',
            opacity: (!canCancel || bulkActionLoading) ? 0.42 : 1,
            cursor: (!canCancel || bulkActionLoading) ? 'not-allowed' : 'pointer',
          }}
        >
          🏷️ Print Labels ({trackedCount || selectedIds.length})
        </button>
      )}

      {typeof handleBulkRetryFulfillment === 'function' && (
        <button
          disabled={bulkActionLoading || !canCancel}
          onClick={handleBulkRetryFulfillment}
          title={canCancel ? `Retry pushing tracking to Shopify Fulfillment for ${trackedCount} tracked order(s)` : 'Select tracked orders to retry Shopify fulfillment'}
          style={{
            ...styles.btnSecondary,
            color: '#0284c7',
            border: '1px solid rgba(2, 132, 199, 0.35)',
            background: 'rgba(2, 132, 199, 0.1)',
            opacity: (!canCancel || bulkActionLoading) ? 0.42 : 1,
            cursor: (!canCancel || bulkActionLoading) ? 'not-allowed' : 'pointer',
          }}
        >
          🔁 Fulfill
        </button>
      )}

      <button 
        onClick={handleExportTracking}
        title="Export tracking numbers"
        style={styles.btnSecondary}
      >
        📄 Export
      </button>

      <button 
        onClick={handleBulkWhatsApp}
        title="Open Bulk WhatsApp Queue"
        style={{
          ...styles.btnSecondary,
          color: '#059669',
          border: '1px solid rgba(16, 185, 129, 0.35)',
          background: 'rgba(16, 185, 129, 0.1)'
        }}
      >
        💬 WhatsApp
      </button>

      {typeof handleBulkCallQueue === 'function' && (
        <button
          onClick={handleBulkCallQueue}
          title="Open CS Power Dialer Queue (SIM + WhatsApp + QR + 1-Click Outcomes)"
          style={{
            ...styles.btnSecondary,
            color: '#2563eb',
            border: '1px solid rgba(37, 99, 235, 0.38)',
            background: 'rgba(37, 99, 235, 0.11)',
            fontWeight: '800',
          }}
        >
          📞 Call Queue ({selectedIds.length})
        </button>
      )}

      <button 
        onClick={() => setSelectedIds([])}
        title="Clear selection"
        style={styles.btnCancel}
      >
        ✕ Deselect
      </button>
    </div>
  )
}
