import React from 'react'

/**
 * CommandCenterHeader
 *
 * Renders the sticky top-bar for the Command Center page:
 * - Page title + version badge
 * - Sub-title caption (hidden in compact mode)
 *
 * Props:
 *   compactMode {boolean} — toggles compact typography sizes
 */
export default function CommandCenterHeader({ compactMode, preset, setPreset, status, setStatus, onOpenTodayLabels }) {
  return (
    <>
      {/* Title row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: compactMode ? 8 : 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: compactMode ? '1.05rem' : '1.3rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
            🔍 Command Center
          </h2>

          {/* ⚡ Quick Preset Chips */}
          <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', marginLeft: 2, marginRight: 2, whiteSpace: 'nowrap' }}>⚡ Presets:</span>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('Today'); setStatus && setStatus('All Statuses'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: preset === 'Today' && (status === 'All Statuses' || !status) ? 'var(--brand)' : 'var(--bg-elevated)',
                color: preset === 'Today' && (status === 'All Statuses' || !status) ? '#ffffff' : 'var(--text-primary)',
                border: preset === 'Today' && (status === 'All Statuses' || !status) ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              🔥 Today
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('This Week'); setStatus && setStatus('All Statuses'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: preset === 'This Week' && (status === 'All Statuses' || !status) ? 'var(--brand)' : 'var(--bg-elevated)',
                color: preset === 'This Week' && (status === 'All Statuses' || !status) ? '#ffffff' : 'var(--text-primary)',
                border: preset === 'This Week' && (status === 'All Statuses' || !status) ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              📅 This Week
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('This Month'); setStatus && setStatus('All Statuses'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: preset === 'This Month' && (status === 'All Statuses' || !status) ? 'var(--brand)' : 'var(--bg-elevated)',
                color: preset === 'This Month' && (status === 'All Statuses' || !status) ? '#ffffff' : 'var(--text-primary)',
                border: preset === 'This Month' && (status === 'All Statuses' || !status) ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              🗓️ This Month
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('Shipper Advice'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === 'Shipper Advice' ? 'var(--brand)' : 'var(--bg-elevated)',
                color: status === 'Shipper Advice' ? '#ffffff' : 'var(--text-primary)',
                border: status === 'Shipper Advice' ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              ⚠️ Advice Required
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('In Transit'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === 'In Transit' ? 'var(--brand)' : 'var(--bg-elevated)',
                color: status === 'In Transit' ? '#ffffff' : 'var(--text-primary)',
                border: status === 'In Transit' ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              🚚 In Transit
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('[RETURNED]'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === '[RETURNED]' ? 'var(--brand)' : 'var(--bg-elevated)',
                color: status === '[RETURNED]' ? '#ffffff' : 'var(--text-primary)',
                border: status === '[RETURNED]' ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              ↩️ Returns
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('Pending'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === 'Pending' ? 'var(--brand)' : 'var(--bg-elevated)',
                color: status === 'Pending' ? '#ffffff' : 'var(--text-primary)',
                border: status === 'Pending' ? '1px solid var(--brand)' : '1px solid var(--border)',
                cursor: 'pointer',
                fontWeight: 600,
                transition: 'all 0.15s ease'
              }}
            >
              📦 Pending
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('[READY TO BOOK]'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === '[READY TO BOOK]' ? '#059669' : 'var(--bg-elevated)',
                color: status === '[READY TO BOOK]' ? '#ffffff' : '#059669',
                border: status === '[READY TO BOOK]' ? '1px solid #059669' : '1px solid rgba(16,185,129,0.4)',
                cursor: 'pointer',
                fontWeight: 700,
                transition: 'all 0.15s ease'
              }}
              title="Confirmed & Ready to Book unbooked orders"
            >
              ✅ Ready to Book
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('[ADVANCE VERIFY]'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === '[ADVANCE VERIFY]' ? '#d97706' : 'var(--bg-elevated)',
                color: status === '[ADVANCE VERIFY]' ? '#ffffff' : '#b45309',
                border: status === '[ADVANCE VERIFY]' ? '1px solid #d97706' : '1px solid rgba(245,158,11,0.4)',
                cursor: 'pointer',
                fontWeight: 700,
                transition: 'all 0.15s ease'
              }}
              title="Orders booked with custom COD awaiting bank advance cross-verification"
            >
              🏦 Advance Verify
            </button>
            <button
              type="button"
              onClick={() => { setPreset && setPreset('All Time'); setStatus && setStatus('[UNFULFILLED TRACKED]'); }}
              className="btn btn-xs"
              style={{
                padding: '3px 10px',
                fontSize: '0.7rem',
                borderRadius: 12,
                background: status === '[UNFULFILLED TRACKED]' ? '#0284c7' : 'var(--bg-elevated)',
                color: status === '[UNFULFILLED TRACKED]' ? '#ffffff' : '#0284c7',
                border: status === '[UNFULFILLED TRACKED]' ? '1px solid #0284c7' : '1px solid rgba(2,132,199,0.35)',
                cursor: 'pointer',
                fontWeight: 700,
                transition: 'all 0.15s ease'
              }}
              title="Tracked orders still marked Unfulfilled on Shopify — select & Retry Fulfill"
            >
              🔁 Unfulfilled Tracked
            </button>
          </div>
        </div>

        {/* Compact Today's Labels + Live Sync */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {typeof onOpenTodayLabels === 'function' && (
            <button
              type="button"
              onClick={onOpenTodayLabels}
              style={{
                padding: '4px 10px',
                fontSize: '0.7rem',
                fontWeight: 800,
                background: 'rgba(22, 163, 74, 0.12)',
                color: '#15803d',
                border: '1px solid rgba(22, 163, 74, 0.4)',
                borderRadius: '99px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
              title="Aaj ke tamam booked (PostEx & Instaworld) orders ke A4 3-Up Shipping Labels preview aur print karein"
            >
              🏷️ Today&apos;s Labels
            </button>
          )}
          <div
            style={{
              padding: '4px 10px',
              fontSize: '0.7rem',
              fontWeight: 700,
              background: 'rgba(16, 185, 129, 0.1)',
              color: '#059669',
              border: '1px solid rgba(16, 185, 129, 0.28)',
              borderRadius: '99px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              whiteSpace: 'nowrap',
            }}
            title="Real-Time Webhooks + Automated Background Sync Active"
          >
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#10b981', display: 'inline-block', boxShadow: '0 0 6px #10b981' }} />
            <span>Live Sync</span>
          </div>
        </div>
      </div>
    </>
  )
}
