import React, { useState, useRef } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { NAV_ITEMS } from '../utils/navigationItems'

export default function Sidebar() {
  const navigate = useNavigate()
  const { stores, activeStoreId, setActiveStoreId, badgeCounts, sidebarCollapsed, toggleSidebar, user, logout, permissions } = useApp()
  const [isHovered, setIsHovered] = useState(false)
  const hoverTimeout = useRef(null)

  const handleMouseEnter = () => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current)
    hoverTimeout.current = setTimeout(() => {
      setIsHovered(true)
    }, 150) // 150ms hover-intent delay
  }

  const handleMouseLeave = () => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current)
    setIsHovered(false)
  }

  const isExpanded = !sidebarCollapsed || isHovered

  const isWholesaleRole = user?.role === 'wholesale' || user?.role === 'wholesale_viewer'

  const navItems = NAV_ITEMS.filter(item => {
    if (user?.role === 'admin') return true
    if (user?.role === 'wholesale_viewer') return item.to === '/wholesale' || item.to === '/profile'
    // Check if this specific path is granted to this role in our Dynamic Matrix
    if (!Array.isArray(permissions)) return false
    return permissions.some(p => p.role_name === user?.role && p.page_id === item.to)
  })

  return (
    <aside 
      className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''} ${isHovered && sidebarCollapsed ? 'hover-expanded' : ''}`}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div className="sidebar-logo">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <div style={{ overflow: 'hidden', display: isExpanded ? 'block' : 'none' }}>
            <h1>{isWholesaleRole ? 'TRACE WHOLESALE' : 'TRACE ERP'}</h1>
            <span>{user?.role === 'wholesale_viewer' ? 'Parties & Vasooli (View Only)' : isWholesaleRole ? 'Wholesale Cross-Checker' : 'Multi-Store Dashboard'}</span>
          </div>
          <button 
            onClick={toggleSidebar} 
            className="sidebar-toggle"
            title={sidebarCollapsed ? 'Pin Sidebar' : 'Unpin Sidebar'}
          >
            {sidebarCollapsed ? '➡️' : '⬅️'}
          </button>
        </div>
      </div>

      <nav className="sidebar-nav">
        <div className="nav-section-label" style={{ display: isExpanded ? 'block' : 'none' }}>Navigation</div>
        {navItems.map(item => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
            title={!isExpanded ? item.label : ''}
            onClick={(e) => {
              if (item.to === '/search') {
                e.preventDefault()
                navigate('/search', { state: { resetToDefault: Date.now() } })
              }
            }}
          >
            <span className="nav-icon">{item.icon}</span>
            <span style={{ display: isExpanded ? 'inline' : 'none' }}>{item.label}</span>
            <span className="nav-badge" style={{ display: (item.badge > 0 && isExpanded) ? 'inline' : 'none' }}>{item.badge}</span>
          </NavLink>
        ))}
      </nav>

      <div className="store-switcher">
        {!isWholesaleRole && (
          <>
            <span className="store-select-label" style={{ display: isExpanded ? 'inline' : 'none' }}>Active Store</span>
            <NavLink 
              to="/connect" 
              className="btn btn-primary" 
              style={{ 
                width: '100%', justifyContent: 'center', marginTop: 4,
                display: stores.length === 0 ? 'flex' : 'none'
              }}
            >
              + {isExpanded ? 'Connect Store' : ''}
            </NavLink>
            <select
              className="store-select"
              value={activeStoreId || ''}
              onChange={e => setActiveStoreId(parseInt(e.target.value))}
              style={{
                ...((!isExpanded ? { padding: '4px 2px', textAlign: 'center' } : {})),
                display: stores.length > 0 ? 'block' : 'none'
              }}
            >
              {stores.map(s => (
                <option key={s.id} value={s.id}>
                  {isExpanded ? (s.store_name || s.shop_domain) : (s.store_name || s.shop_domain).substring(0,2).toUpperCase()}
                </option>
              ))}
            </select>
          </>
        )}
        <button 
          onClick={logout}
          className="btn btn-secondary btn-sm" 
          style={{ width: '100%', justifyContent: 'center', marginTop: 10, background: 'rgba(239, 68, 68, 0.1)', color: 'var(--red)', border: '1px solid rgba(239, 68, 68, 0.2)' }}
        >
          {isExpanded ? '🚪 Logout' : '🚪'}
        </button>
        <div style={{ fontSize: 10, opacity: 0.3, marginTop: 12, textAlign: 'center', display: isExpanded ? 'block' : 'none' }}>
          TRACE ERP v1.6.0
        </div>
      </div>
    </aside>
  )
}

