import React, { useState, useEffect, useCallback } from 'react'
import { AppContext } from './AppContext'

export default function AppProvider({ children }) {
  const [stores, setStores] = useState([])
  const [activeStoreId, setActiveStoreId] = useState(null)
  const [toasts, setToasts] = useState([])
  const [badgeCounts, setBadgeCounts] = useState({ stuck: 0, advice: 0, watchdog: 0 })
  const [showAgingBar, setShowAgingBar] = useState(() => localStorage.getItem('trace_show_aging') !== 'false')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('sidebar_collapsed') === 'true')
  const [theme, setTheme] = useState(() => localStorage.getItem('trace_theme') || 'dark')
  const [token, setToken] = useState(() => localStorage.getItem('trace_token'))
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('trace_user')) } catch(e) { return null }
  })
  const [permissions, setPermissions] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem('trace_permissions'))
      return Array.isArray(cached) ? cached : []
    } catch (_) {
      return []
    }
  })
  const [syncHistory, setSyncHistory] = useState([])
  const [isFocusMode, setIsFocusMode] = useState(() => localStorage.getItem('trace_focus_mode') === 'true')

  const toggleFocusMode = () => {
    setIsFocusMode(prev => {
      const next = !prev
      localStorage.setItem('trace_focus_mode', next)
      return next
    })
  }

  const addToast = useCallback((message, type = 'info', duration = 3500) => {
    const id = Date.now()
    setToasts(prev => [...prev, { id, message, type }])
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), duration)
  }, [])

  const logout = () => {
    localStorage.removeItem('trace_token')
    localStorage.removeItem('trace_user')
    localStorage.removeItem('trace_permissions')
    try {
      sessionStorage.removeItem('command_center_filters')
    } catch (_) {}
    setToken(null)
    setUser(null)
    addToast('Logged out successfully', 'info')
  }

  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const next = !prev
      localStorage.setItem('sidebar_collapsed', next)
      return next
    })
  }

  const toggleTheme = () => setTheme(prev => prev === 'dark' ? 'light' : 'dark')
  
  const toggleAgingBar = () => {
    setShowAgingBar(prev => {
      localStorage.setItem('trace_show_aging', !prev)
      return !prev
    })
  }
  
  const fetchPermissions = () => {
    if (!token) return
    fetch('/api/users/permissions', {
      headers: { 'Authorization': `Bearer ${token}` }
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (Array.isArray(data)) {
          setPermissions(data)
          try { localStorage.setItem('trace_permissions', JSON.stringify(data)) } catch (_) {}
        }
      })
      .catch(() => {
        // Keep cached permissions intact when offline (read-only PWA basement mode)
      })
  }

  const fetchSyncHistory = () => {
    if (!token) return
    fetch('/api/sync/history', {
      headers: { 'Authorization': `Bearer ${token}` }
    })
      .then(r => r.json())
      .then(data => {
        if (Array.isArray(data)) setSyncHistory(data)
        else setSyncHistory([])
      })
      .catch(() => setSyncHistory([]))
  }

  const isWholesaleRole = user?.role === 'wholesale' || user?.role === 'wholesale_viewer'

  useEffect(() => {
    if (token) {
      fetchPermissions()
      if (!isWholesaleRole) {
        fetchSyncHistory()
      }
    }
  }, [token, isWholesaleRole])

  useEffect(() => {
    if (!token || !activeStoreId || isWholesaleRole) return

    // Connect to global SSE stream
    const eventSource = new EventSource('/api/public/sse')

    eventSource.addEventListener('sync_history_updated', () => {
      fetchSyncHistory()
    })

    eventSource.addEventListener('cost_drift_updated', (e) => {
      try {
        const payload = e.data ? JSON.parse(e.data) : null;
        window.dispatchEvent(new CustomEvent('trace_cost_drift_updated', { detail: payload }));
      } catch (_) {}
    })

    return () => eventSource.close()
  }, [token, activeStoreId])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('trace_theme', theme)
  }, [theme])

  useEffect(() => {
    if (!token) return
    const originalFetch = window.fetch
    window.fetch = async (...args) => {
      let [resource, config] = args
      if (typeof resource === 'string' && resource.startsWith('/api/') && !resource.includes('/api/auth/login') && !resource.includes('/api/auth/callback')) {
        config = config || {}
        config.headers = config.headers || {}
        config.headers['Authorization'] = `Bearer ${token}`
      }
      const response = await originalFetch(resource, config)
      if (response.status === 401 && !resource.includes('/api/auth/login')) {
        logout()
      }
      return response
    }
    return () => { window.fetch = originalFetch }
  }, [token])

  useEffect(() => {
    if (!token || isWholesaleRole) return
    fetch('/api/stores', {
      headers: { 'Authorization': `Bearer ${token}` }
    })
      .then(r => r.json())
      .then(data => {
        const connected = data.filter(s => s.is_connected)
        setStores(connected)
        if (connected.length > 0) {
          const saved = localStorage.getItem('activeStoreId')
          const validSaved = connected.find(s => s.id === parseInt(saved))
          setActiveStoreId(validSaved ? parseInt(saved) : connected[0].id)
        }
      })
      .catch(() => {})
  }, [token, user?.role])

  useEffect(() => {
    if (!activeStoreId || !token) return
    localStorage.setItem('activeStoreId', activeStoreId)
  }, [activeStoreId, token])

  const activeStore = stores.find(s => s.id === activeStoreId)

  const value = {
    stores, setStores, activeStoreId, setActiveStoreId, activeStore,
    toasts, addToast, badgeCounts, setBadgeCounts,
    sidebarCollapsed, setSidebarCollapsed, toggleSidebar,
    theme, toggleTheme, showAgingBar, toggleAgingBar,
    token, setToken, user, setUser, logout,
    permissions, setPermissions, fetchPermissions,
    syncHistory, setSyncHistory, fetchSyncHistory,
    isFocusMode, toggleFocusMode
  }

  return (
    <AppContext.Provider value={value}>
      {children}
    </AppContext.Provider>
  )
}
