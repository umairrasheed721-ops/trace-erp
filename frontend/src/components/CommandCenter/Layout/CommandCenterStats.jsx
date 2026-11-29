import React from 'react'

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
  if (!showKPIs) return null

  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'stretch', flexWrap: 'wrap' }}>
      {/* ── Compact KPI Cards (eliminates wasted blank card width & gives Backlog room to breathe) ── */}
      <div style={{ display: 'flex', gap: 8, flex: '0 1 380px', minWidth: 280 }}>
        <div className="kpi-card blue" style={{ flex: '0 1 140px', padding: '8px 13px', minHeight: 'auto' }}>
          <div className="kpi-label" style={{ fontSize: '0.7rem', marginBottom: 2 }}>Orders Found</div>
          <div className="kpi-value" style={{ fontSize: '1.18rem', lineHeight: 1.2 }}>{kpi.total}</div>
          <div className="kpi-icon" style={{ fontSize: '1.05rem', opacity: 0.7 }}>📦</div>
        </div>
        <div className="kpi-card purple" style={{ flex: '1 1 180px', padding: '8px 13px', minHeight: 'auto' }}>
          <div className="kpi-label" style={{ fontSize: '0.7rem', marginBottom: 2 }}>Revenue Sum</div>
          <div className="kpi-value" style={{ fontSize: '1.18rem', lineHeight: 1.2 }}>Rs {Math.round(kpi.sum).toLocaleString()}</div>
          <div className="kpi-icon" style={{ fontSize: '1.05rem', opacity: 0.7 }}>💰</div>
        </div>
        {missingCostCount > 0 && (
          <div
            className="kpi-card red"
            style={{ flex: '0 1 120px', padding: '8px 12px', minHeight: 'auto', cursor: 'pointer', border: '1.5px solid var(--red)' }}
            onClick={() => setStatus('[MISSING COST]')}
          >
            <div className="kpi-label" style={{ fontSize: '0.7rem', marginBottom: 2 }}>Missing Cost</div>
            <div className="kpi-value" style={{ fontSize: '1.18rem', lineHeight: 1.2 }}>{missingCostCount}</div>
            <div className="kpi-icon" style={{ fontSize: '1rem' }}>⚠️</div>
          </div>
        )}
      </div>

      {/* ── Aging / Backlog Bar (expanded flex so Day 0..Day 8+ chips breathe comfortably) ── */}
      {showAgingBar && (
        <div className="card" style={{ padding: '7px 10px', display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 520px', minWidth: 360 }}>
          <div style={{ writingMode: 'vertical-lr', transform: 'rotate(180deg)', fontSize: '0.58rem', fontWeight: 900, opacity: 0.45, letterSpacing: '0.1em' }}>
            BACKLOG
          </div>
          <div style={{ display: 'flex', gap: 5, flex: 1 }}>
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
