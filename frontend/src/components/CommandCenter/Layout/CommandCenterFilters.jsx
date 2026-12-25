import React from 'react'
import CommandCenterStats from './CommandCenterStats'
import { useApp } from '../../../context/AppContext'
import useIsMobile from '../../../hooks/useIsMobile'

/**
 * CommandCenterFilters
 *
 * Renders the primary filter row (Date, Status, Keyword, Sort, Saved Views + Copy/Import,
 * Clear/Refresh), the KPI/aging stats row (via CommandCenterStats), and the
 * sub-header action buttons.
 */
export default function CommandCenterFilters({
  // ── Primary filter values ─────────────────────────────────────────────
  preset, setPreset,
  customStart, setCustomStart,
  customEnd, setCustomEnd,
  status, setStatus,
  keyword, setKeyword,
  searchInputRef,
  sort, setSort,
  // ── Saved views ───────────────────────────────────────────────────────
  selectedView, loadView, deleteView, copyView, fetchOtherStoreViews, savedViews = [],
  // ── Actions ───────────────────────────────────────────────────────────
  runSearch, onClear,
  setColFilters,
  setActiveAgingBucket,
  addToast,
  // ── Display toggles ───────────────────────────────────────────────────
  compactMode, toggleCompact,
  toggleAgingBar, showAgingBar,
  setShowAgingConfig,
  showKPIs, toggleKPIs,
  sortMode, setSortMode,
  // ── Dialog triggers ───────────────────────────────────────────────────
  setShowSaveDialog, setShowColPicker, setShowNameDialog,
  onOpenReadyTagCleanup, isAdmin,
  // ── KPI / Aging data (forwarded to CommandCenterStats) ────────────────
  syncProgress,
  kpi, deliveryRate, missingCostCount,
  activeAgingBucket, agingBuckets, agingCounts,
  // ── Constants ─────────────────────────────────────────────────────────
  DATE_PRESETS, STATUS_OPTIONS, SORT_OPTIONS,
}) {
  const { stores = [], activeStoreId } = useApp()
  const isMobile = useIsMobile(820)
  const [mobileFiltersOpen, setMobileFiltersOpen] = React.useState(false)
  const [showCopyModal, setShowCopyModal] = React.useState(false)
  const [copyTab, setCopyTab] = React.useState('push') // 'push' | 'import'
  const [selectedViewToCopy, setSelectedViewToCopy] = React.useState('')
  const [selectedTargetStore, setSelectedTargetStore] = React.useState('all')
  const [otherStoreViews, setOtherStoreViews] = React.useState([])
  const [selectedImportViewId, setSelectedImportViewId] = React.useState('')
  const [copyLoading, setCopyLoading] = React.useState(false)

  const otherStores = (stores || []).filter(s =>
    String(s.id) !== String(activeStoreId) &&
    String(s.shop_domain || '').toLowerCase() !== '1i7tnb-bb.myshopify.com'
  )

  const openCopyModal = async () => {
    const defaultTab = savedViews.length > 0 ? 'push' : 'import'
    setCopyTab(defaultTab)
    setSelectedViewToCopy(selectedView || (savedViews[0] ? String(savedViews[0].id) : ''))
    setSelectedTargetStore('all')
    setShowCopyModal(true)
    if (typeof fetchOtherStoreViews === 'function') {
      const list = await fetchOtherStoreViews()
      setOtherStoreViews(list)
      if (list.length > 0) setSelectedImportViewId(String(list[0].id))
      else setSelectedImportViewId('')
    }
  }
  const activeMobileFilterCount = [
    preset && preset !== 'Today' && preset !== 'All Time' ? 1 : 0,
    status && status !== 'All Statuses' ? 1 : 0,
    activeAgingBucket ? 1 : 0,
    selectedView ? 1 : 0
  ].reduce((a, b) => a + b, 0)

  return (
    <div style={{ marginBottom: isMobile ? 6 : 10 }}>
      {/* ── Compact Mobile Search + Filter Drawer Trigger Bar ── */}
      {isMobile && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: mobileFiltersOpen ? 8 : 6 }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
            <input
              ref={searchInputRef}
              id="cmd-center-keyword-input"
              className="form-input"
              placeholder="🔍 Order #, Name, Phone, Tracking..."
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && runSearch()}
              style={{ width: '100%', height: 38, padding: keyword ? '0 30px 0 11px' : '0 11px', fontSize: '0.84rem', borderRadius: 10 }}
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: '1.1rem', cursor: 'pointer', padding: '2px 5px' }}
              >
                ×
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setMobileFiltersOpen(v => !v)}
            className="btn btn-secondary btn-sm"
            style={{
              height: 38,
              padding: '0 10px',
              borderRadius: 10,
              fontWeight: 800,
              fontSize: '0.76rem',
              borderColor: (mobileFiltersOpen || activeMobileFilterCount > 0) ? 'var(--brand)' : undefined,
              background: (mobileFiltersOpen || activeMobileFilterCount > 0) ? 'var(--brand-glow)' : undefined,
              color: (mobileFiltersOpen || activeMobileFilterCount > 0) ? 'var(--brand)' : undefined,
              flexShrink: 0
            }}
          >
            🎛️ {activeMobileFilterCount > 0 ? `(${activeMobileFilterCount})` : 'Filter'}
          </button>
          <button
            type="button"
            onClick={() => runSearch()}
            className="btn btn-primary btn-sm"
            style={{ height: 38, padding: '0 11px', borderRadius: 10, fontWeight: 800, flexShrink: 0 }}
            title="Refresh Orders"
          >
            🔄
          </button>
        </div>
      )}

      {/* ── Primary Filters Row (Always visible on Desktop; collapsible sheet on Mobile) ── */}
      {(!isMobile || mobileFiltersOpen) && (
      <div className="card" style={{ padding: isMobile ? '10px 11px' : (compactMode ? '7px 12px' : '10px 14px'), marginBottom: 8 }}>
        <div className="flex flex-wrap items-end gap-3" style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'end',
          gap: isMobile ? 8 : 10
        }}>
          {/* Keyword Search (hidden inside mobile drawer since it is always pinned above!) */}
          {!isMobile && (
          <div style={{ flex: '1.25 1 230px', minWidth: '210px' }}>
            <label className="form-label">
              🔑 Keyword <span style={{ fontSize: '0.6rem', color: 'var(--brand)', background: 'rgba(168,85,247,0.15)', padding: '1px 5px', borderRadius: 4, marginLeft: 4, fontWeight: 700 }}>⌘K</span>
            </label>
            <div style={{ position: 'relative' }}>
              <input
                ref={searchInputRef}
                id="cmd-center-keyword-input"
                className="form-input"
                placeholder="Search Order, Name, Phone..."
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && runSearch()}
                style={{ paddingRight: keyword ? '30px' : '12px' }}
              />
              {keyword && (
                <span 
                  onClick={() => setKeyword('')}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    cursor: 'pointer',
                    color: 'var(--text-secondary)',
                    fontWeight: 'bold',
                    fontSize: '1.2rem',
                    userSelect: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '20px',
                    width: '20px',
                    borderRadius: '50%'
                  }}
                  title="Clear search"
                >
                  ×
                </span>
              )}
            </div>
          </div>
          )}

          {/* Date Preset */}
          <div style={{ flex: '0 1 155px', minWidth: '140px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="form-label" style={{ margin: 0 }}>📅 Date Preset</label>
              <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                <span 
                  onClick={() => setPreset('Today')}
                  style={{ 
                    fontSize: '0.65rem', 
                    color: preset === 'Today' ? 'var(--blue)' : 'var(--text-muted)', 
                    cursor: 'pointer',
                    fontWeight: preset === 'Today' ? 700 : 500,
                    textDecoration: 'underline'
                  }}
                >
                  Today
                </span>
                <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>|</span>
                <span 
                  onClick={() => setPreset('Yesterday')}
                  style={{ 
                    fontSize: '0.65rem', 
                    color: preset === 'Yesterday' ? 'var(--blue)' : 'var(--text-muted)', 
                    cursor: 'pointer',
                    fontWeight: preset === 'Yesterday' ? 700 : 500,
                    textDecoration: 'underline'
                  }}
                >
                  Yest
                </span>
              </div>
            </div>
            <select className="form-select" value={preset} onChange={e => setPreset(e.target.value)}>
              {DATE_PRESETS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>

          {/* Custom date pickers */}
          {preset === 'Custom Range' && (
            <>
              <div style={{ width: '130px', minWidth: '130px' }}>
                <label className="form-label">📆 Start</label>
                <input type="date" className="form-input" value={customStart} onChange={e => setCustomStart(e.target.value)} />
              </div>
              <div style={{ width: '130px', minWidth: '130px' }}>
                <label className="form-label">🏁 End</label>
                <input type="date" className="form-input" value={customEnd} onChange={e => setCustomEnd(e.target.value)} />
              </div>
            </>
          )}

          {/* Status / Mode */}
          <div style={{ flex: '0 1 158px', minWidth: '145px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="form-label" style={{ margin: 0 }}>🏷️ Status / Mode</label>
              <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                <span 
                  onClick={() => setStatus('All Statuses')}
                  style={{ 
                    fontSize: '0.65rem', 
                    color: status === 'All Statuses' ? 'var(--blue)' : 'var(--text-muted)', 
                    cursor: 'pointer',
                    fontWeight: status === 'All Statuses' ? 700 : 500,
                    textDecoration: 'underline'
                  }}
                >
                  All
                </span>
                <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>|</span>
                <span 
                  onClick={() => setStatus('Pending')}
                  style={{ 
                    fontSize: '0.65rem', 
                    color: status === 'Pending' ? 'var(--blue)' : 'var(--text-muted)', 
                    cursor: 'pointer',
                    fontWeight: status === 'Pending' ? 700 : 500,
                    textDecoration: 'underline'
                  }}
                >
                  Pend
                </span>
              </div>
            </div>
            <select className="form-select" value={status} onChange={e => setStatus(e.target.value)}>
              {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          {/* Aging Filter Dropdown */}
          <div style={{ flex: '0 1 142px', minWidth: '132px' }}>
            <label className="form-label">⏳ Aging Filter</label>
            <select 
              className="form-select" 
              value={activeAgingBucket || ''} 
              onChange={e => setActiveAgingBucket(e.target.value || null)}
            >
              <option value="">— All Aging —</option>
              {agingBuckets.map(b => (
                <option key={b.label} value={b.label}>{b.label}</option>
              ))}
            </select>
          </div>



          {/* Saved Views + Copy Across Stores */}
          <div style={{ flex: '0.85 1 255px', minWidth: '235px' }}>
            <label className="form-label">⭐ Saved Views</label>
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <select
                className="form-select"
                style={{ flex: 1, minWidth: 135 }}
                value={selectedView}
                onChange={e => {
                  const val = e.target.value
                  if (val === '__save_new__') {
                    setShowSaveDialog(true)
                  } else if (val === '__copy_view__') {
                    openCopyModal()
                  } else {
                    loadView(val)
                  }
                }}
              >
                <option value="">— Default Layout —</option>
                {savedViews.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.is_locked ? '🔒' : '👤'} {v.view_name}
                  </option>
                ))}
                <option value="__copy_view__">📋 Copy / Import Views Across Stores...</option>
                <option value="__save_new__">➕ Save Current View...</option>
              </select>
              <button
                type="button"
                className="btn btn-sm"
                onClick={openCopyModal}
                title="Copy view to other connected stores or import from another store"
                style={{
                  height: 36,
                  padding: '0 10px',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  background: 'rgba(59, 130, 246, 0.12)',
                  color: '#3b82f6',
                  border: '1px solid rgba(59, 130, 246, 0.35)',
                  whiteSpace: 'nowrap',
                }}
              >
                📋 Copy View
              </button>
              {selectedView && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={deleteView}
                  title="Delete selected view"
                  style={{
                    height: 36,
                    padding: '0 9px',
                    background: 'rgba(239, 68, 68, 0.12)',
                    color: '#ef4444',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                  }}
                >
                  🗑️
                </button>
              )}
            </div>
          </div>

          {/* Clear / Refresh */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button
              className="btn btn-secondary"
              onClick={onClear}
              style={{ padding: '0 12px', fontSize: '0.75rem', fontWeight: 600, height: '36px', whiteSpace: 'nowrap' }}
            >
              🧹 Clear
            </button>
            <button
              className="btn btn-primary"
              onClick={() => { runSearch(); if (isMobile) setMobileFiltersOpen(false); }}
              style={{ padding: '0 13px', fontSize: '0.75rem', fontWeight: 700, height: '36px', whiteSpace: 'nowrap' }}
            >
              🔄 {isMobile ? 'Apply' : 'Refresh'}
            </button>
          </div>
        </div>
      </div>
      )}

      {/* ── KPI & Aging Row (delegated to CommandCenterStats) ────────────── */}
      <CommandCenterStats
        showKPIs={showKPIs}
        showAgingBar={showAgingBar}
        kpi={kpi}
        deliveryRate={deliveryRate}
        missingCostCount={missingCostCount}
        activeAgingBucket={activeAgingBucket}
        setActiveAgingBucket={setActiveAgingBucket}
        agingBuckets={agingBuckets}
        agingCounts={agingCounts}
        setStatus={setStatus}
        setShowAgingConfig={setShowAgingConfig}
      />

      {/* ── Grouped Action Toolbar (Desktop always visible; Mobile inside expanded Filter drawer) ── */}
      {(!isMobile || mobileFiltersOpen) && (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 8 }}>
        {/* Group 1: Display Toggles (subtle tinted active state so they don't compete with Refresh CTA) */}
        <button
          className="btn btn-sm"
          onClick={toggleCompact}
          style={compactMode
            ? { background: 'var(--brand-glow)', color: 'var(--brand)', border: '1px solid var(--brand)', fontWeight: 700 }
            : { background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)', fontWeight: 600 }}
        >
          {compactMode ? '📱 Ultra Compact' : '🖥️ Standard View'}
        </button>
        <button
          className="btn btn-sm"
          onClick={() => setSortMode(sortMode === 'instant' ? 'deep' : 'instant')}
          title={sortMode === 'instant' ? 'Sorting only the current page (blazing fast)' : 'Sorting entire database (slower but deep)'}
          style={sortMode === 'instant'
            ? { background: 'var(--brand-glow)', color: 'var(--brand)', border: '1px solid var(--brand)', fontWeight: 700 }
            : { background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)', fontWeight: 600 }}
        >
          {sortMode === 'instant' ? '⚡ Instant Mode' : '🌐 Deep Mode'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={toggleAgingBar}>
          {showAgingBar ? '📊 Hide Aging' : '📊 Show Aging'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={toggleKPIs}>
          {showKPIs ? '📉 Hide Stats' : '📈 Show Stats'}
        </button>

        <span style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 3px' }} />

        {/* Group 2: Table Tools */}
        <button className="btn btn-secondary btn-sm" onClick={() => setShowNameDialog(true)}>
          👤 Name Rules
        </button>
        <button className="btn btn-secondary btn-sm" onClick={() => setShowColPicker(true)}>
          ⚙️ Columns
        </button>
        {isAdmin && onOpenReadyTagCleanup && (
          <button
            className="btn btn-secondary btn-sm"
            onClick={onOpenReadyTagCleanup}
            title='Scan & clean stale "Ready to Book" tags from already fulfilled Shopify orders'
          >
            🏷️ Clean Ready Tags
          </button>
        )}

        {/* Group 3: Primary View Save CTA (single non-duplicated copy button already next to Saved Views) */}
        <button
          className="btn btn-brand btn-sm"
          onClick={() => setShowSaveDialog(true)}
          style={{ marginLeft: 'auto', fontWeight: 800 }}
        >
          💾 Save Current View
        </button>
      </div>
      )}

      {/* 📋 Copy / Import Views Across Stores Modal (matches PNL Reports Copy View) */}
      {showCopyModal && (
        <div
          onClick={() => setShowCopyModal(false)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.68)', zIndex: 9999,
            display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(4px)'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
              padding: 24, width: 460, maxWidth: '92vw', boxShadow: '0 20px 40px rgba(0,0,0,0.45)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>📋</span> Copy / Import Command Center Views
              </h3>
              <button
                type="button"
                onClick={() => setShowCopyModal(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '1.15rem' }}
              >
                ✕
              </button>
            </div>

            {/* Push vs Import Switcher */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 16, background: 'var(--bg-elevated)', padding: 4, borderRadius: 9, border: '1px solid var(--border)' }}>
              <button
                type="button"
                className={`btn btn-sm ${copyTab === 'push' ? 'btn-primary' : ''}`}
                onClick={() => setCopyTab('push')}
                style={{ flex: 1, fontWeight: 700 }}
              >
                📤 Copy to Other Stores ({savedViews.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${copyTab === 'import' ? 'btn-primary' : ''}`}
                onClick={() => setCopyTab('import')}
                style={{ flex: 1, fontWeight: 700 }}
              >
                📥 Import Here ({otherStoreViews.length})
              </button>
            </div>

            {copyTab === 'push' ? (
              savedViews.length === 0 ? (
                <div style={{ padding: '18px 14px', borderRadius: 9, background: 'var(--bg-elevated)', border: '1px solid var(--border)', textAlign: 'center', fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: 18 }}>
                  Is store par abhi koi saved Command Center view nahi hai. Pehle <strong>💾 Save Current View</strong> karein ya <strong>📥 Import Here</strong> tab se doosre store ki view copy karein.
                </div>
              ) : (
                <>
                  <div style={{ marginBottom: 14 }}>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
                      Select View to Copy:
                    </label>
                    <select
                      value={selectedViewToCopy || (savedViews[0] ? String(savedViews[0].id) : '')}
                      onChange={e => setSelectedViewToCopy(e.target.value)}
                      className="form-select"
                      style={{ width: '100%' }}
                    >
                      {savedViews.map(v => (
                        <option key={v.id} value={v.id}>
                          {v.is_locked ? '🔒' : '👤'} {v.view_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 10 }}>
                    Choose target connected store(s) to clone this column layout:
                  </p>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
                    <label style={{
                      display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, cursor: 'pointer',
                      background: selectedTargetStore === 'all' ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                      border: `1px solid ${selectedTargetStore === 'all' ? 'var(--brand)' : 'var(--border)'}`,
                      fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)'
                    }}>
                      <input type="radio" name="cc_copy_target" value="all" checked={selectedTargetStore === 'all'} onChange={() => setSelectedTargetStore('all')} />
                      <span>🌐 All Other Active Stores {otherStores.length > 0 ? `(${otherStores.map(s => s.store_name).join(', ')})` : ''}</span>
                    </label>

                    {otherStores.map(store => (
                      <label key={store.id} style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, cursor: 'pointer',
                        background: String(selectedTargetStore) === String(store.id) ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                        border: `1px solid ${String(selectedTargetStore) === String(store.id) ? 'var(--brand)' : 'var(--border)'}`,
                        fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)'
                      }}>
                        <input type="radio" name="cc_copy_target" value={store.id} checked={String(selectedTargetStore) === String(store.id)} onChange={() => setSelectedTargetStore(String(store.id))} />
                        <span>🏪 {store.store_name || `Store #${store.id}`} ({store.shop_domain || 'Shopify'})</span>
                      </label>
                    ))}
                  </div>
                </>
              )
            ) : (
              otherStoreViews.length === 0 ? (
                <div style={{ padding: '18px 14px', borderRadius: 9, background: 'var(--bg-elevated)', border: '1px solid var(--border)', textAlign: 'center', fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: 18 }}>
                  Doosre active stores par abhi koi saved Command Center view nahi mili.
                </div>
              ) : (
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    Select a View from Another Store to Import Here:
                  </label>
                  <select
                    value={selectedImportViewId || (otherStoreViews[0] ? String(otherStoreViews[0].id) : '')}
                    onChange={e => setSelectedImportViewId(e.target.value)}
                    className="form-select"
                    style={{ width: '100%' }}
                  >
                    {otherStoreViews.map(v => (
                      <option key={v.id} value={v.id}>
                        🏪 {v.store_name} → {v.is_locked ? '🔒' : '👤'} {v.view_name}
                      </option>
                    ))}
                  </select>
                </div>
              )
            )}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShowCopyModal(false)}>Cancel</button>
              {copyTab === 'push' ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={copyLoading || savedViews.length === 0 || otherStores.length === 0}
                  onClick={async () => {
                    const targetViewId = selectedViewToCopy || (savedViews[0] ? String(savedViews[0].id) : '')
                    if (!targetViewId || typeof copyView !== 'function') return
                    setCopyLoading(true)
                    try {
                      const ok = await copyView(targetViewId, selectedTargetStore)
                      if (ok) setShowCopyModal(false)
                    } finally {
                      setCopyLoading(false)
                    }
                  }}
                >
                  📋 {copyLoading ? 'Copying...' : 'Copy View Now'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={copyLoading || otherStoreViews.length === 0}
                  onClick={async () => {
                    const importId = selectedImportViewId || (otherStoreViews[0] ? String(otherStoreViews[0].id) : '')
                    if (!importId || typeof copyView !== 'function') return
                    setCopyLoading(true)
                    try {
                      const ok = await copyView(importId, [activeStoreId])
                      if (ok) setShowCopyModal(false)
                    } finally {
                      setCopyLoading(false)
                    }
                  }}
                >
                  📥 {copyLoading ? 'Importing...' : 'Import to This Store'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
