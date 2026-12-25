import React, { useState, useEffect, useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { NAV_ITEMS } from '../utils/navigationItems'
import useIsMobile from '../hooks/useIsMobile'

const MODULE_GROUPS = [
  {
    id: 'ops',
    label: 'Daily Operations',
    paths: ['/', '/search', '/draft-orders', '/advice', '/returns', '/abandoned']
  },
  {
    id: 'finance',
    label: 'Finance, Costing & Stock',
    paths: ['/reports', '/finance', '/payout-reconciler', '/costing', '/po-ledger', '/expenses']
  },
  {
    id: 'wholesale',
    label: 'Wholesale & Growth',
    paths: ['/wholesale', '/intelligence', '/reviews', '/whatsapp-templates']
  },
  {
    id: 'system',
    label: 'Stores & System',
    paths: ['/connect', '/users', '/setup-guide', '/profile']
  }
]

export default function MobileBottomNav() {
  const isMobile = useIsMobile(820)
  const location = useLocation()
  const navigate = useNavigate()
  const {
    stores,
    activeStoreId,
    setActiveStoreId,
    user,
    logout,
    permissions,
    theme,
    toggleTheme,
    addToast
  } = useApp()

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')

  // Allow Topbar hamburger button to open/close this exact drawer
  useEffect(() => {
    const onToggle = () => setDrawerOpen((prev) => !prev)
    window.addEventListener('toggle-mobile-nav-drawer', onToggle)
    return () => window.removeEventListener('toggle-mobile-nav-drawer', onToggle)
  }, [])

  // Close drawer automatically whenever route changes
  useEffect(() => {
    setDrawerOpen(false)
    setSearchTerm('')
  }, [location.pathname])

  const allowedNavItems = useMemo(() => {
    return NAV_ITEMS.filter((item) => {
      if (user?.role === 'admin') return true
      if (user?.role === 'wholesale_viewer') return item.to === '/wholesale' || item.to === '/profile'
      if (!Array.isArray(permissions)) return false
      return permissions.some((p) => p.role_name === user?.role && p.page_id === item.to)
    })
  }, [user?.role, permissions])

  const isWholesaleRole = user?.role === 'wholesale' || user?.role === 'wholesale_viewer'

  // WholesaleMobileApp already owns full-screen mobile navigation on /wholesale (unless user forced desktop mode)
  const isWholesaleMobileOverlay =
    location.pathname === '/wholesale' &&
    (() => {
      try {
        return sessionStorage.getItem('trace_ws_view_mode') !== 'desktop'
      } catch (_) {
        return true
      }
    })()

  // Pick top 4 pinned tabs for the persistent bottom bar (+ 5th slot "More" drawer)
  const primaryTabs = useMemo(() => {
    const allowedMap = new Map(allowedNavItems.map((i) => [i.to, i]))
    const priorityPaths =
      user?.role === 'admin'
        ? ['/', '/search', '/advice', '/reports']
        : ['/', '/search', '/advice', '/returns', '/abandoned', '/wholesale']
    const picked = []
    for (const path of priorityPaths) {
      if (allowedMap.has(path) && picked.length < 4) {
        picked.push(allowedMap.get(path))
      }
    }
    for (const item of allowedNavItems) {
      if (picked.length >= 4) break
      if (!picked.some((p) => p.to === item.to)) picked.push(item)
    }
    return picked
  }, [allowedNavItems, user?.role])

  const groupedItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    const filtered = q
      ? allowedNavItems.filter(
          (i) => i.label.toLowerCase().includes(q) || i.to.toLowerCase().includes(q)
        )
      : allowedNavItems

    const assigned = new Set()
    const groups = MODULE_GROUPS.map((g) => {
      const items = g.paths
        .map((path) => filtered.find((i) => i.to === path))
        .filter(Boolean)
      items.forEach((i) => assigned.add(i.to))
      return { ...g, items }
    }).filter((g) => g.items.length > 0)

    const extras = filtered.filter((i) => !assigned.has(i.to))
    if (extras.length > 0) {
      groups.push({ id: 'other', label: 'Other Modules', items: extras })
    }
    return groups
  }, [allowedNavItems, searchTerm])

  if (!isMobile || isWholesaleMobileOverlay) return null

  const goToModule = (to) => {
    setDrawerOpen(false)
    if (to === '/search') {
      navigate('/search', { state: { resetToDefault: Date.now() } })
    } else {
      navigate(to)
    }
  }

  const isOnPrimary = primaryTabs.some((t) =>
    t.to === '/' ? location.pathname === '/' : location.pathname.startsWith(t.to)
  )

  return (
    <>
      {/* ─── Persistent Bottom Navigation Bar (5 Thumb-Friendly Tabs) ─── */}
      <nav
        className="erp-mobile-bottom-nav"
        aria-label="Mobile navigation"
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 980,
          background: 'var(--bg-surface)',
          borderTop: '1px solid var(--border-bright)',
          boxShadow: '0 -6px 24px rgba(0, 0, 0, 0.24)',
          paddingTop: 6,
          paddingBottom: 'max(8px, env(safe-area-inset-bottom))',
          paddingLeft: 6,
          paddingRight: 6,
          display: 'grid',
          gridTemplateColumns: `repeat(${primaryTabs.length + 1}, minmax(0, 1fr))`,
          gap: 2,
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)'
        }}
      >
        {primaryTabs.map((item) => {
          const active =
            item.to === '/'
              ? location.pathname === '/'
              : location.pathname.startsWith(item.to)
          const shortLabel =
            item.to === '/'
              ? 'Home'
              : item.to === '/search'
                ? 'Orders'
                : item.to === '/advice'
                  ? 'Advice'
                  : item.to === '/reports'
                    ? 'P&L'
                    : item.to === '/returns'
                      ? 'Returns'
                      : item.to === '/wholesale'
                        ? 'Wholesale'
                        : item.label.split(' ')[0]

          return (
            <button
              key={item.to}
              type="button"
              onClick={() => goToModule(item.to)}
              style={{
                border: 'none',
                background: active ? 'var(--brand-glow)' : 'transparent',
                color: active ? 'var(--brand)' : 'var(--text-secondary)',
                borderRadius: 10,
                padding: '6px 2px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                cursor: 'pointer',
                minHeight: 48,
                transition: 'background 0.15s ease, color 0.15s ease'
              }}
            >
              <span style={{ fontSize: '1.15rem', lineHeight: 1 }}>{item.icon}</span>
              <span
                style={{
                  fontSize: '0.66rem',
                  fontWeight: active ? 800 : 600,
                  lineHeight: 1.15,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: '100%'
                }}
              >
                {shortLabel}
              </span>
            </button>
          )
        })}

        {/* 5th Tab: All Modules Drawer */}
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          style={{
            border: 'none',
            background: drawerOpen || !isOnPrimary ? 'var(--brand-glow)' : 'transparent',
            color: drawerOpen || !isOnPrimary ? 'var(--brand)' : 'var(--text-secondary)',
            borderRadius: 10,
            padding: '6px 2px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            cursor: 'pointer',
            minHeight: 48,
            transition: 'background 0.15s ease, color 0.15s ease'
          }}
        >
          <span style={{ fontSize: '1.15rem', lineHeight: 1 }}>{drawerOpen ? '✕' : '☰'}</span>
          <span
            style={{
              fontSize: '0.66rem',
              fontWeight: drawerOpen || !isOnPrimary ? 800 : 600,
              lineHeight: 1.15
            }}
          >
            Modules
          </span>
        </button>
      </nav>

      {/* ─── Full-Screen Slide-Up "All Modules" App Drawer ─── */}
      {drawerOpen && (
        <div
          onClick={() => setDrawerOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1150,
            background: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-end'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--bg-surface)',
              borderTop: '1px solid var(--border-bright)',
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              maxHeight: '88dvh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 -14px 40px rgba(0, 0, 0, 0.45)',
              paddingBottom: 'max(14px, env(safe-area-inset-bottom))'
            }}
          >
            {/* Drag Handle + Header */}
            <div
              style={{
                padding: '10px 16px 12px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                flexShrink: 0
              }}
            >
              <div
                style={{
                  width: 38,
                  height: 4,
                  borderRadius: 99,
                  background: 'var(--border-bright)',
                  margin: '0 auto 10px'
                }}
              />
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: '0.98rem',
                      fontWeight: 900,
                      color: 'var(--text-primary)',
                      letterSpacing: '-0.01em'
                    }}
                  >
                    TRACE ERP · All Modules
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    {user?.name || user?.username} · {String(user?.role || '').toUpperCase()}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="btn btn-secondary btn-sm"
                    style={{ minHeight: 36, minWidth: 36, padding: '0 10px', borderRadius: 10 }}
                    title="Toggle Theme"
                  >
                    {theme === 'dark' ? '☀️' : '🌙'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    className="btn btn-secondary btn-sm"
                    style={{ minHeight: 36, minWidth: 36, padding: '0 11px', borderRadius: 10, fontWeight: 800 }}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Active Store Switcher inside Drawer */}
              {!isWholesaleRole && stores.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <select
                    className="store-select"
                    value={activeStoreId || ''}
                    onChange={(e) => {
                      const nextId = parseInt(e.target.value, 10)
                      setActiveStoreId(nextId)
                      localStorage.setItem('activeStoreId', nextId)
                      const st = stores.find((s) => s.id === nextId)
                      if (st) {
                        addToast(`Switched store to "${st.store_name || st.shop_domain}"`, 'success')
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: 10,
                      fontSize: '0.85rem',
                      fontWeight: 700
                    }}
                  >
                    {stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        🏪 {s.store_name || s.shop_domain}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Instant Module Finder */}
              <div style={{ marginTop: 8 }}>
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="🔍 Search module (P&L, PO, Returns, Costing...)"
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-bright)',
                    color: 'var(--text-primary)',
                    fontSize: '0.86rem'
                  }}
                />
              </div>
            </div>

            {/* Scrollable Module Grid */}
            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                WebkitOverflowScrolling: 'touch',
                padding: '12px 14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}
            >
              {groupedItems.length === 0 ? (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '28px 10px',
                    color: 'var(--text-muted)',
                    fontSize: '0.84rem'
                  }}
                >
                  Koi module nahi mila "{searchTerm}" ke liye.
                </div>
              ) : (
                groupedItems.map((group) => (
                  <div key={group.id}>
                    <div
                      style={{
                        fontSize: '0.68rem',
                        fontWeight: 800,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: 'var(--text-muted)',
                        marginBottom: 8,
                        paddingLeft: 2
                      }}
                    >
                      {group.label}
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 8
                      }}
                    >
                      {group.items.map((item) => {
                        const active =
                          item.to === '/'
                            ? location.pathname === '/'
                            : location.pathname.startsWith(item.to)
                        return (
                          <button
                            key={item.to}
                            type="button"
                            onClick={() => goToModule(item.to)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '11px 12px',
                              borderRadius: 12,
                              textAlign: 'left',
                              cursor: 'pointer',
                              border: active
                                ? '1.5px solid var(--brand)'
                                : '1px solid var(--border-bright)',
                              background: active ? 'var(--brand-glow)' : 'var(--bg-elevated)',
                              color: active ? 'var(--brand)' : 'var(--text-primary)',
                              fontWeight: active ? 800 : 700,
                              fontSize: '0.82rem',
                              minHeight: 46
                            }}
                          >
                            <span style={{ fontSize: '1.15rem', flexShrink: 0 }}>{item.icon}</span>
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap'
                              }}
                            >
                              {item.label}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))
              )}

              {/* Quick Utilities Row: Admin Notepad + Logout */}
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 12,
                  display: 'grid',
                  gridTemplateColumns: user?.role === 'admin' ? '1fr 1fr' : '1fr',
                  gap: 8
                }}
              >
                {user?.role === 'admin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false)
                      window.dispatchEvent(new CustomEvent('open-admin-notepad'))
                    }}
                    className="btn btn-secondary"
                    style={{
                      minHeight: 44,
                      justifyContent: 'center',
                      borderRadius: 11,
                      fontWeight: 800,
                      fontSize: '0.82rem'
                    }}
                  >
                    📝 Admin Notepad
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false)
                    logout()
                  }}
                  className="btn btn-secondary"
                  style={{
                    minHeight: 44,
                    justifyContent: 'center',
                    borderRadius: 11,
                    fontWeight: 800,
                    fontSize: '0.82rem',
                    background: 'rgba(239, 68, 68, 0.1)',
                    color: 'var(--red)',
                    borderColor: 'rgba(239, 68, 68, 0.3)'
                  }}
                >
                  🚪 Logout
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
