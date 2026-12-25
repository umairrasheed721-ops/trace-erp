import React from 'react';
import { useApp } from '../../context/AppContext';
import useIsMobile from '../../hooks/useIsMobile';

export default function ReportsFilterBar({
  datePreset,
  setDatePreset,
  customStart,
  setCustomStart,
  customEnd,
  setCustomEnd,
  showCustom,
  setShowCustom,
  activeDateRange,
  showColPicker,
  setShowColPicker,
  columns,
  hiddenColumns,
  setHiddenColumns,
  toggleColumn,
  view,
  setView,
  filteredDaily,
  monthlyData,
  setShowBulkModal,
  tableLayout,
  setTableLayout,
  savedViews = [],
  activeSavedView = null,
  saveReportView,
  applyReportView,
  deleteReportView,
  copyReportView,
  compareMode = 'yesterday',
  setCompareMode,
  compareBaseline = ''
}) {
  const { stores = [], activeStoreId } = useApp();
  const isMobile = useIsMobile(820);
  const [mobileToolsOpen, setMobileToolsOpen] = React.useState(false);
  const [showSaveModal, setShowSaveModal] = React.useState(false);
  const [newViewName, setNewViewName] = React.useState('');
  const [isDefaultView, setIsDefaultView] = React.useState(false);
  const [showCopyModal, setShowCopyModal] = React.useState(false);
  const [selectedViewToCopy, setSelectedViewToCopy] = React.useState('');
  const [selectedTargetStore, setSelectedTargetStore] = React.useState('all');
  const [copyLoading, setCopyLoading] = React.useState(false);
  const colPickerRef = React.useRef(null);

  // Close column picker dropdown on outside click or Escape key
  React.useEffect(() => {
    if (!showColPicker) return;
    const handleOutside = (e) => {
      if (colPickerRef.current && !colPickerRef.current.contains(e.target)) {
        setShowColPicker(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setShowColPicker(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [showColPicker, setShowColPicker]);

  const otherStores = (stores || []).filter(s =>
    String(s.id) !== String(activeStoreId) &&
    String(s.shop_domain || '').toLowerCase() !== '1i7tnb-bb.myshopify.com'
  );
  const currentViewObj = (savedViews || []).find(v => String(v.id) === String(activeSavedView));

  const handleSaveSubmit = (e) => {
    e.preventDefault();
    if (!newViewName.trim()) return;
    if (typeof saveReportView === 'function') {
      saveReportView(newViewName.trim(), isDefaultView);
    }
    setNewViewName('');
    setIsDefaultView(false);
    setShowSaveModal(false);
  };

  const whatsappColList = [
    'whatsappOrders', 'whatsappPercent', 'whatsappDelPercent', 'whatsappRetPercent', 
    'whatsappTotalSale', 'whatsappDeliveredSale', 'whatsappAov', 'whatsappCgs', 'whatsappAvgCgs', 
    'whatsappCourier', 'whatsappAvgCourier'
  ];
  const whatsappColIds = new Set(['date', ...whatsappColList]);

  const nonWhatsappCols = (columns || []).filter(c => !whatsappColIds.has(c.id)).map(c => c.id);
  
  const isWhatsappView = hiddenColumns && hiddenColumns.length === nonWhatsappCols.length && 
    nonWhatsappCols.length > 0 && nonWhatsappCols.every(id => hiddenColumns.includes(id));
  
  const isNoWhatsappView = hiddenColumns && hiddenColumns.length === whatsappColList.length &&
    whatsappColList.every(id => hiddenColumns.includes(id));

  const isAllView = !hiddenColumns || hiddenColumns.length === 0;
  const activePreset = isWhatsappView ? 'whatsapp' : (isNoWhatsappView ? 'no_whatsapp' : (isAllView ? 'all' : 'custom'));

  const setWhatsappView = () => {
    if (typeof setHiddenColumns === 'function') {
      setHiddenColumns(nonWhatsappCols);
    }
  };

  const setNoWhatsappView = () => {
    if (typeof setHiddenColumns === 'function') {
      setHiddenColumns(whatsappColList);
    }
  };

  const setAllColumnsView = () => {
    if (typeof setHiddenColumns === 'function') {
      setHiddenColumns([]);
    }
  };

  return (
    <>
      {/* ─── Date Range Filter Bar (Single Horizontally-Scrollable Row on Mobile) ─── */}
      <div style={{ marginBottom: isMobile ? 10 : 16, display: 'flex', gap: isMobile ? 6 : 8, alignItems: 'center', flexWrap: isMobile ? 'nowrap' : 'wrap', overflowX: isMobile ? 'auto' : 'visible', WebkitOverflowScrolling: 'touch', paddingBottom: isMobile ? 3 : 0 }}>
        {!isMobile && (
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.06em' }}>DATE RANGE</span>
        )}
        {['This Month', 'Last Month', 'This Quarter', 'This Year', 'Last Year', 'Current Tax Year', 'Last Tax Year', 'All Time', 'Custom'].map(p => (
          <button
            key={p}
            onClick={() => { setDatePreset(p); if (p === 'Custom') setShowCustom(true); else setShowCustom(false); }}
            style={{
              padding: isMobile ? '6px 11px' : '5px 12px',
              borderRadius: 20,
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer',
              border: '1px solid',
              transition: 'all 0.15s',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              borderColor: datePreset === p ? 'var(--brand)' : 'var(--border)',
              background: datePreset === p ? 'var(--brand-glow)' : 'var(--bg-surface)',
              color: datePreset === p ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {p}
          </button>
        ))}
        {!isMobile && (datePreset === 'Custom' || showCustom) && (
          <>
            <input
              type="date"
              value={customStart}
              onChange={e => setCustomStart(e.target.value)}
              className="editable-input"
              style={{ width: 140, fontSize: '0.75rem' }}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>→</span>
            <input
              type="date"
              value={customEnd}
              onChange={e => setCustomEnd(e.target.value)}
              className="editable-input"
              style={{ width: 140, fontSize: '0.75rem' }}
            />
          </>
        )}
        {!isMobile && activeDateRange.start && (
          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginLeft: 4 }}>
            {activeDateRange.start} → {activeDateRange.end}
          </span>
        )}
      </div>

      {/* Mobile Custom Dates Row */}
      {isMobile && (datePreset === 'Custom' || showCustom) && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 6, alignItems: 'center', marginBottom: 10 }}>
          <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} className="editable-input" style={{ width: '100%', fontSize: '0.78rem', textAlign: 'center' }} />
          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>→</span>
          <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)} className="editable-input" style={{ width: '100%', fontSize: '0.78rem', textAlign: 'center' }} />
        </div>
      )}

      {/* Mobile Primary Bar: Daily / Monthly Switcher + Tools Toggle */}
      {isMobile && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: mobileToolsOpen ? 8 : 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, flex: 1, background: 'var(--bg-active)', padding: 4, borderRadius: 10, border: '1px solid var(--border)' }}>
            <button
              type="button"
              className={`btn ${view === 'daily' ? 'btn-primary' : ''}`}
              onClick={() => setView('daily')}
              style={{ padding: '7px 6px', fontSize: '0.76rem', fontWeight: 800, justifyContent: 'center' }}
            >
              📅 Daily ({filteredDaily.length})
            </button>
            <button
              type="button"
              className={`btn ${view === 'monthly' ? 'btn-primary' : ''}`}
              onClick={() => setView('monthly')}
              style={{ padding: '7px 6px', fontSize: '0.76rem', fontWeight: 800, justifyContent: 'center' }}
            >
              📊 Monthly ({monthlyData.length})
            </button>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setMobileToolsOpen(v => !v)}
            style={{
              height: 40,
              padding: '0 11px',
              borderRadius: 10,
              fontWeight: 800,
              fontSize: '0.76rem',
              borderColor: mobileToolsOpen ? 'var(--brand)' : undefined,
              background: mobileToolsOpen ? 'var(--brand-glow)' : undefined,
              color: mobileToolsOpen ? 'var(--brand)' : undefined,
              flexShrink: 0
            }}
          >
            🎛️ Tools
          </button>
        </div>
      )}

      {(!isMobile || mobileToolsOpen) && (
      <div className="view-controls" style={{ flexWrap: 'wrap', gap: isMobile ? 8 : 10, ...(isMobile ? { background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 10, marginBottom: 12 } : {}) }}>
        <div ref={colPickerRef} style={{ position: 'relative' }}>
          <button className="btn" onClick={() => setShowColPicker(!showColPicker)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>⚙️ Columns</button>
          {showColPicker && (
            <div className="column-picker">
              {columns.map(col => (
                <label key={col.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, fontSize: 12, color: 'var(--text-primary)' }}>
                  <input type="checkbox" checked={!hiddenColumns.includes(col.id)} onChange={() => toggleColumn(col.id)} disabled={col.group === 'key'} />
                  <span>{col.label}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* 💾 Saved Views Dropdown & Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <select
            value={activeSavedView || ''}
            onChange={(e) => {
              const val = e.target.value;
              if (val === '__save_new__') {
                setShowSaveModal(true);
              } else if (val === '__copy_view__') {
                setSelectedViewToCopy(activeSavedView || (savedViews[0] ? String(savedViews[0].id) : ''));
                setSelectedTargetStore('all');
                setShowCopyModal(true);
              } else if (typeof applyReportView === 'function') {
                applyReportView(val ? Number(val) : null);
              }
            }}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border)',
              fontSize: '0.76rem',
              fontWeight: 600,
              cursor: 'pointer',
              outline: 'none'
            }}
          >
            <option value="">📁 Saved Views...</option>
            {savedViews && savedViews.map(v => (
              <option key={v.id} value={v.id}>
                {v.is_locked || v.is_default ? '⭐ ' : '📑 '}{v.view_name || v.name}
              </option>
            ))}
            {savedViews && savedViews.length > 0 && (
              <option value="__copy_view__">📋 Copy View to Other Store...</option>
            )}
            <option value="__save_new__">➕ Save Current View...</option>
          </select>

          <button
            className="btn"
            onClick={() => setShowSaveModal(true)}
            title="Save current column visibility as custom view"
            style={{
              padding: '6px 10px',
              fontSize: '0.76rem',
              background: 'var(--brand-glow)',
              color: 'var(--brand)',
              border: '1px solid var(--brand)',
              fontWeight: 700
            }}
          >
            💾 Save View
          </button>

          {savedViews && savedViews.length > 0 && typeof copyReportView === 'function' && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSelectedViewToCopy(activeSavedView || (savedViews[0] ? String(savedViews[0].id) : ''));
                setSelectedTargetStore('all');
                setShowCopyModal(true);
              }}
              title="Copy saved view to other connected stores"
              style={{
                padding: '6px 10px',
                fontSize: '0.76rem',
                background: 'rgba(59, 130, 246, 0.12)',
                color: '#3b82f6',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4
              }}
            >
              <span>📋</span> Copy View
            </button>
          )}

          {activeSavedView && typeof deleteReportView === 'function' && (
            <button
              className="btn"
              onClick={() => deleteReportView(activeSavedView)}
              title="Delete active custom view"
              style={{
                padding: '6px 10px',
                fontSize: '0.76rem',
                background: 'rgba(239, 68, 68, 0.12)',
                color: '#ef4444',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                fontWeight: 700
              }}
            >
              🗑️
            </button>
          )}
        </div>

        {/* 💬 View Preset Mode Switcher */}
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg-active)', padding: 4, borderRadius: 10, border: '1px solid var(--border)' }}>
          <button
            className={`btn ${activePreset === 'all' ? 'btn-primary' : ''}`}
            onClick={setAllColumnsView}
            title="Show all PnL columns including WhatsApp (Full View)"
            style={{ padding: '6px 12px', fontSize: '0.76rem', fontWeight: 700 }}
          >
            👁️ Normal View
          </button>
          <button
            className={`btn ${activePreset === 'no_whatsapp' ? 'btn-primary' : ''}`}
            onClick={setNoWhatsappView}
            title="Standard PnL View without WhatsApp columns"
            style={{ padding: '6px 12px', fontSize: '0.76rem', fontWeight: 700 }}
          >
            🚫 w/o WhatsApp
          </button>
          <button
            className={`btn ${activePreset === 'whatsapp' ? 'btn-primary' : ''}`}
            onClick={setWhatsappView}
            title="Focus ONLY on WhatsApp metrics & hide all other noise"
            style={{ 
              padding: '6px 12px', 
              fontSize: '0.76rem', 
              fontWeight: 700, 
              background: activePreset === 'whatsapp' ? '#25D366' : 'transparent', 
              color: activePreset === 'whatsapp' ? '#ffffff' : '#25D366',
              border: activePreset === 'whatsapp' ? 'none' : '1px solid rgba(37,211,102,0.4)',
              boxShadow: activePreset === 'whatsapp' ? '0 0 10px rgba(37,211,102,0.3)' : 'none'
            }}
          >
            💬 WhatsApp View
          </button>
        </div>

        {isWhatsappView && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '4px 12px',
            borderRadius: 20,
            background: 'rgba(37,211,102,0.12)',
            border: '1px solid rgba(37,211,102,0.3)',
            color: '#25D366',
            fontSize: '0.72rem',
            fontWeight: 700
          }}>
            <span>💬 WhatsApp Focus Mode Active (11 Metrics)</span>
            <button
              onClick={setAllColumnsView}
              style={{
                background: 'rgba(37,211,102,0.25)',
                border: 'none',
                color: '#25D366',
                borderRadius: '50%',
                width: 18,
                height: 18,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: 10,
                fontWeight: 900
              }}
              title="Exit WhatsApp View & Restore All Columns"
            >
              ✕
            </button>
          </div>
        )}

        {isNoWhatsappView && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '4px 12px',
            borderRadius: 20,
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            color: '#ef4444',
            fontSize: '0.72rem',
            fontWeight: 700
          }}>
            <span>🚫 Standard PnL Mode (WhatsApp Hidden)</span>
            <button
              onClick={setAllColumnsView}
              style={{
                background: 'rgba(239, 68, 68, 0.25)',
                border: 'none',
                color: '#ef4444',
                borderRadius: '50%',
                width: 18,
                height: 18,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: 10,
                fontWeight: 900
              }}
              title="Show All Columns"
            >
              ✕
            </button>
          </div>
        )}

        {view === 'daily' && filteredDaily.length > 0 && (
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
            {filteredDaily.length} days
          </span>
        )}
        {view === 'monthly' && monthlyData.length > 0 && (
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
            {monthlyData.length} months
          </span>
        )}

        {!isMobile && (
        <div style={{ display: 'flex', gap: 8, background: 'var(--bg-active)', padding: 6, borderRadius: 10 }}>
          <button className={`btn ${view === 'daily' ? 'btn-primary' : ''}`} onClick={() => setView('daily')}>📅 Daily PNL</button>
          <button className={`btn ${view === 'monthly' ? 'btn-primary' : ''}`} onClick={() => setView('monthly')}>📊 Month Vise</button>
        </div>
        )}

        {/* ⚖️ Multi-Timeframe Comparison Controls (Active in Month Vise) */}
        {view === 'monthly' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 3, background: 'var(--bg-active)', padding: '4px 6px', borderRadius: 10, border: '1px solid var(--border)' }}>
            <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 800, padding: '0 4px', whiteSpace: 'nowrap' }}>
              ⚖️ COMPARE:
            </span>
            {[
              { id: 'off', label: 'Off', icon: '🚫', title: 'No Comparison (Hide delta badges)' },
              { id: 'yesterday', label: 'Yesterday', icon: '📅', title: 'Compare against yesterday calendar baseline' },
              { id: '7d', label: 'Last 7 Days', icon: '📈', title: 'Compare against 7 days ago snapshot' },
              { id: '30d', label: 'Last 30 Days', icon: '📊', title: 'Compare against 30 days ago snapshot' }
            ].map(m => {
              const isActive = (compareMode || 'yesterday') === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`btn ${isActive ? 'btn-primary' : ''}`}
                  onClick={() => typeof setCompareMode === 'function' && setCompareMode(m.id)}
                  title={m.title}
                  style={{
                    padding: '4px 8px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    borderRadius: 6,
                    border: isActive ? '1px solid var(--brand)' : '1px solid transparent',
                    background: isActive ? 'var(--brand)' : 'transparent',
                    color: isActive ? '#fff' : 'var(--text-secondary)',
                    transition: 'all 0.15s ease',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer'
                  }}
                >
                  <span style={{ marginRight: 3 }}>{m.icon}</span>
                  {m.label}
                </button>
              );
            })}
          </div>
        )}

        <button className="btn" onClick={() => setShowBulkModal(true)} style={{ background: 'var(--blue-dim)', color: 'var(--blue)', border: '1px solid var(--blue)' }}>🚀 Bulk Sync Spend</button>

        <div style={{ display: 'flex', gap: 4, background: 'var(--bg-active)', padding: 5, borderRadius: 10, marginLeft: 'auto' }}>
          <button
            className={`btn ${tableLayout === 'horizontal' ? 'btn-primary' : ''}`}
            onClick={() => setTableLayout('horizontal')}
            title="Horizontal: Months as rows"
            style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.78rem' }}
          >
            <span>⬌</span> Horizontal
          </button>
          <button
            className={`btn ${tableLayout === 'vertical' ? 'btn-primary' : ''}`}
            onClick={() => setTableLayout('vertical')}
            title="Vertical: Months as columns"
            style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.78rem' }}
          >
            <span>⬍</span> Vertical
          </button>
        </div>
      </div>
      )}

      {/* Save Custom View Modal */}
      {showSaveModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(6px)' }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 24, width: 400, boxShadow: '0 20px 40px rgba(0,0,0,0.3)' }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: '1.05rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
              💾 Save Custom View
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 16 }}>
              Save your active column preferences (hidden/shown) as a reusable preset across all browsers and devices.
            </p>

            <form onSubmit={handleSaveSubmit}>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  VIEW NAME
                </label>
                <input
                  type="text"
                  placeholder="e.g. Executive PnL Summary, WA Sales..."
                  value={newViewName}
                  onChange={(e) => setNewViewName(e.target.value)}
                  autoFocus
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '0.85rem'
                  }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', color: 'var(--text-primary)', cursor: 'pointer', marginBottom: 20 }}>
                <input
                  type="checkbox"
                  checked={isDefaultView}
                  onChange={(e) => setIsDefaultView(e.target.checked)}
                />
                <span>Set as default view for PnL Reports</span>
              </label>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowSaveModal(false)}
                  style={{ background: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!newViewName.trim()}
                >
                  Save View
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 📋 Copy View to Other Stores Modal */}
      {showCopyModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.7)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backdropFilter: 'blur(4px)'
        }}>
          <div style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            padding: 24,
            width: 440,
            maxWidth: '92vw',
            boxShadow: '0 20px 40px rgba(0,0,0,0.5)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>📋</span> Copy View to Other Store
              </h3>
              <button
                type="button"
                onClick={() => setShowCopyModal(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '1.2rem' }}
              >
                ✕
              </button>
            </div>

            {/* View to copy selector */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                Select View to Copy:
              </label>
              <select
                value={selectedViewToCopy || activeSavedView || (savedViews[0] ? String(savedViews[0].id) : '')}
                onChange={(e) => setSelectedViewToCopy(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: 8,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  outline: 'none'
                }}
              >
                {savedViews.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.is_locked || v.is_default ? '⭐ ' : '📑 '}{v.view_name || v.name}
                  </option>
                ))}
              </select>
            </div>

            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: 12, lineHeight: 1.5 }}>
              Choose target connected store to clone this view's column layout:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 20 }}>
              <label style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 8,
                background: selectedTargetStore === 'all' ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                border: `1px solid ${selectedTargetStore === 'all' ? 'var(--brand)' : 'var(--border)'}`,
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '0.85rem',
                color: 'var(--text-primary)'
              }}>
                <input
                  type="radio"
                  name="copy_target_store"
                  value="all"
                  checked={selectedTargetStore === 'all'}
                  onChange={() => setSelectedTargetStore('all')}
                />
                <span>🌐 All Other Stores {otherStores.length > 0 ? `(${otherStores.map(s => s.store_name).join(', ')})` : ''}</span>
              </label>

              {otherStores.map(store => (
                <label key={store.id} style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: String(selectedTargetStore) === String(store.id) ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                  border: `1px solid ${String(selectedTargetStore) === String(store.id) ? 'var(--brand)' : 'var(--border)'}`,
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '0.85rem',
                  color: 'var(--text-primary)'
                }}>
                  <input
                    type="radio"
                    name="copy_target_store"
                    value={store.id}
                    checked={String(selectedTargetStore) === String(store.id)}
                    onChange={() => setSelectedTargetStore(String(store.id))}
                  />
                  <span>🏪 {store.store_name || `Store #${store.id}`} ({store.shop_domain || 'Shopify'})</span>
                </label>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                onClick={() => setShowCopyModal(false)}
                style={{ background: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={copyLoading}
                onClick={async () => {
                  const targetViewId = selectedViewToCopy || activeSavedView || (savedViews[0] ? String(savedViews[0].id) : null);
                  if (!targetViewId) return;
                  setCopyLoading(true);
                  try {
                    const success = await copyReportView(targetViewId, selectedTargetStore);
                    if (success) {
                      setShowCopyModal(false);
                    }
                  } finally {
                    setCopyLoading(false);
                  }
                }}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <span>📋</span> {copyLoading ? 'Copying...' : 'Copy View Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

