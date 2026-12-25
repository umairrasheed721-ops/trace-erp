import React from 'react'
import useIsMobile from '../../../hooks/useIsMobile'

/**
 * CommandCenterStats
 *
 * Renders the KPI metric cards (Orders Found, Revenue Sum, Delivery Rate,
 * Missing Cost) and the Aging / Backlog bar.
 *
 * Entirely stateless — all data flows in as props from SearchTool.
 * Visible only when showKPIs is true (controlled by parent).
 */
export default function CommandCenterStats({
  // ── Visibility ────────────────────────────────────────────────────────
  showKPIs,
  showAgingBar,
  // ── KPI values ────────────────────────────────────────────────────────
  kpi,
  deliveryRate,
  missingCostCount,
  // ── Aging data ────────────────────────────────────────────────────────
  activeAgingBucket,
  setActiveAgingBucket,
  agingBuckets,
  agingCounts,
  // ── Actions ───────────────────────────────────────────────────────────
  setStatus,
  setShowAgingConfig,
}) {
  const isMobile = useIsMobile(820)
  if (!showKPIs) return null

  return (
    <div style={{ display: 'flex', gap: isMobile ? 8 : 10, alignItems: 'stretch', flexWrap: 'wrap', flexDirection: isMobile ? 'column' : 'row' }}>
      {/* ── Compact KPI Cards ── */}
      <div style={{
        display: isMobile ? 'grid' : 'flex',
        gridTemplateColumns: isMobile ? (missingCostCount > 0 ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))') : undefined,
        gap: isMobile ? 6 : 8,
        flex: isMobile ? undefined : '0 1 380px',
        minWidth: isMobile ? 0 : 280,
        width: isMobile ? '100%' : 'auto'
      }}>
        <div className="kpi-card blue" style={{ flex: isMobile ? undefined : '0 1 140px', padding: isMobile ? '7px 9px' : '8px 13px', minHeight: 'auto' }}>
          <div className="kpi-label" style={{ fontSize: isMobile ? '0.62rem' : '0.7rem', marginBottom: 2 }}>Orders</div>
          <div className="kpi-value" style={{ fontSize: isMobile ? '1rem' : '1.18rem', lineHeight: 1.2 }}>{kpi.total}</div>
          {!isMobile && <div className="kpi-icon" style={{ fontSize: '1.05rem', opacity: 0.7 }}>📦</div>}
        </div>
        <div className="kpi-card purple" style={{ flex: isMobile ? undefined : '1 1 180px', padding: isMobile ? '7px 9px' : '8px 13px', minHeight: 'auto' }}>
          <div className="kpi-label" style={{ fontSize: isMobile ? '0.62rem' : '0.7rem', marginBottom: 2 }}>Revenue</div>
          <div className="kpi-value" style={{ fontSize: isMobile ? '0.96rem' : '1.18rem', lineHeight: 1.2 }}>Rs {Math.round(kpi.sum).toLocaleString()}</div>
          {!isMobile && <div className="kpi-icon" style={{ fontSize: '1.05rem', opacity: 0.7 }}>💰</div>}
        </div>
        {missingCostCount > 0 && (
          <div
            className="kpi-card red"
            style={{ flex: isMobile ? undefined : '0 1 120px', padding: isMobile ? '7px 9px' : '8px 12px', minHeight: 'auto', cursor: 'pointer', border: '1.5px solid var(--red)' }}
            onClick={() => setStatus('[MISSING COST]')}
          >
            <div className="kpi-label" style={{ fontSize: isMobile ? '0.62rem' : '0.7rem', marginBottom: 2 }}>Rs 0 Cost</div>
            <div className="kpi-value" style={{ fontSize: isMobile ? '1rem' : '1.18rem', lineHeight: 1.2 }}>{missingCostCount}</div>
            {!isMobile && <div className="kpi-icon" style={{ fontSize: '1rem' }}>⚠️</div>}
          </div>
        )}
      </div>

      {/* ── Aging / Backlog Bar ── */}
      {showAgingBar && (
        <div className="card" style={{ padding: isMobile ? '6px 8px' : '7px 10px', display: 'flex', alignItems: 'center', gap: 6, flex: isMobile ? undefined : '1 1 520px', minWidth: isMobile ? 0 : 360, width: isMobile ? '100%' : 'auto', overflowX: isMobile ? 'auto' : 'visible', WebkitOverflowScrolling: 'touch' }}>
          {!isMobile && (
            <div style={{ writingMode: 'vertical-lr', transform: 'rotate(180deg)', fontSize: '0.58rem', fontWeight: 900, opacity: 0.45, letterSpacing: '0.1em' }}>
              BACKLOG
            </div>
          )}
          <div style={{ display: 'flex', gap: 5, flex: 1, flexWrap: 'nowrap' }}>
            {agingBuckets.map((bucket, idx) => {
              const count = agingCounts[bucket.label] || 0
              const isActive = activeAgingBucket === bucket.label
              let bColor = 'var(--green)'
              if (idx > agingBuckets.length / 2) bColor = 'var(--orange)'
              if (idx === agingBuckets.length - 1) bColor = 'var(--red)'
              return (
                <div
                  key={bucket.label}
                  onClick={() => {
                    if (isActive) {
                      setActiveAgingBucket(null);
                    } else {
                      setStatus('Pending');
                      setActiveAgingBucket(bucket.label);
                    }
                  }}
                  style={{
                    flex: 1,
                    padding: '4px 6px',
                    background: isActive ? bColor : 'var(--bg-elevated)',
                    border: `1px solid ${isActive ? bColor : 'var(--border)'}`,
                    borderRadius: 7,
                    cursor: 'pointer',
                    transition: 'all 0.15s',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: '0.64rem', fontWeight: 700, color: isActive ? '#000' : 'var(--text-muted)', whiteSpace: 'nowrap' }}>{bucket.label}</div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 900, color: isActive ? '#000' : bColor }}>{count}</div>
                </div>
              )
            })}
          </div>
          <button
            className="btn btn-secondary btn-sm"
            style={{ padding: '4px 7px' }}
            title="Configure aging buckets"
            onClick={() => setShowAgingConfig(true)}
          >
            ⚙️
          </button>
        </div>
      )}
    </div>
  )
}
