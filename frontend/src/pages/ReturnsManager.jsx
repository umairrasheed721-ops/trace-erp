import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import ReturnsGuidePanel from '../components/Returns/ReturnsGuidePanel'
import ExchangeWorkspace from '../components/Returns/ExchangeWorkspace'
import useIsMobile from '../hooks/useIsMobile'

const formatItems = (row) => {
  if (row.line_items) {
    try {
      const items = typeof row.line_items === 'string' ? JSON.parse(row.line_items) : row.line_items;
      if (Array.isArray(items) && items.length > 0) {
        return items.map(item => {
          const name = item.title || item.name || '';
          const variant = item.variant_title && item.variant_title !== 'Default Title' ? ` - ${item.variant_title}` : '';
          const qty = item.quantity || item.qty || 1;
          return `${name}${variant} (x${qty})`;
        }).join(', ');
      }
    } catch (e) {
      // ignore
    }
  }
  return row.product_titles || '';
};

const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7', label: 'Last 7 Days' },
  { id: '30', label: 'Last 30 Days' },
  { id: 'this_month', label: 'This Month' },
  { id: 'this_year', label: 'This Year' },
  { id: 'last_year', label: 'Last Year' },
  { id: 'all', label: 'All Time' },
  { id: 'custom', label: 'Custom' }
]

const HISTORY_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'full', label: '📦 Full RTO' },
  { id: 'partial', label: '🔄 Partial / Exchange' },
  { id: 'not_restocked', label: '⚠️ Not Restocked' }
]

const authHeaders = (json = false) => {
  const h = { 'Authorization': `Bearer ${localStorage.getItem('trace_token')}` }
  if (json) h['Content-Type'] = 'application/json'
  return h
}

const fmtRs = (n) => `Rs ${Math.round(parseFloat(n || 0)).toLocaleString()}`

export default function ReturnsManager() {
  const { activeStoreId, addToast } = useApp()
  const isMobile = useIsMobile(820)
  const [mobileScannerOpen, setMobileScannerOpen] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const [activeTab, setActiveTab] = useState(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    return ['queue', 'exchange', 'history'].includes(t) ? t : 'queue'
  }) // 'queue' | 'exchange' | 'history' | 'guide'
  const [trackingInput, setTrackingInput] = useState('')
  const [restockShopify, setRestockShopify] = useState(true)
  const [isProcessing, setIsProcessing] = useState(false)
  const [pendingReturns, setPendingReturns] = useState([])
  const [returnHistory, setReturnHistory] = useState([])
  const [selectedIds, setSelectedIds] = useState([])
  const [searchTerm, setSearchTerm] = useState('')
  const [results, setResults] = useState([])
  const [historyFilter, setHistoryFilter] = useState('all')
  const [showGuideModal, setShowGuideModal] = useState(false)
  const [guideSection, setGuideSection] = useState('exchange')
  const inputRef = useRef(null)
  const lastScanRef = useRef({ code: '', time: 0 })

  // Active replacement watchlist
  const [activeReplacements, setActiveReplacements] = useState([])
  const [overdueReplCount, setOverdueReplCount] = useState(0)
  const [loadingReplacements, setLoadingReplacements] = useState(false)

  // Exchange / Partial Return Tab States
  const [exchangeQuery, setExchangeQuery] = useState('')
  const [exchangeSearching, setExchangeSearching] = useState(false)
  const [exchangeMatches, setExchangeMatches] = useState([])
  const [selectedExchangeOrder, setSelectedExchangeOrder] = useState(null)
  const [selectedReturnItems, setSelectedReturnItems] = useState({}) // { [idx]: { checked, quantity, qc_status, restock } }
  const [exchangeNote, setExchangeNote] = useState('')
  const [clearReplOrderId, setClearReplOrderId] = useState(null)
  const [gotDeliveryCharges, setGotDeliveryCharges] = useState(true) // true = Keep shipping, false = Zero out shipping too
  const [deliveryChoiceTouched, setDeliveryChoiceTouched] = useState(false)
  const [processingExchange, setProcessingExchange] = useState(false)
  const [clearingTagId, setClearingTagId] = useState(null)
  const [refundingShipping, setRefundingShipping] = useState(false)

  const [datePreset, setDatePreset] = useState(() => {
    const d = new URLSearchParams(window.location.search).get('days')
    return d || '7'
  })
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')

  useEffect(() => {
    const p = new URLSearchParams(location.search)
    const t = p.get('tab')
    const d = p.get('days')
    if (t && ['queue', 'exchange', 'history'].includes(t)) setActiveTab(t)
    if (d) setDatePreset(d)
  }, [location.search])

  const buildRangeQuery = () => {
    let q = `store_id=${activeStoreId}&days=${datePreset}`
    if (datePreset === 'custom' && customStart && customEnd) {
      q += `&start_date=${customStart}&end_date=${customEnd}`
    }
    return q
  }

  // Load data
  const fetchPending = async () => {
    if (!activeStoreId) return
    try {
      const res = await fetch(`/api/finance/returns/pending?${buildRangeQuery()}`, { headers: authHeaders() })
      const data = await res.json()
      setPendingReturns(Array.isArray(data) ? data : [])
    } catch (e) {
      addToast('Failed to load pending returns', 'error')
    }
  }

  const fetchHistory = async () => {
    if (!activeStoreId) return
    try {
      const res = await fetch(`/api/finance/returns/history?${buildRangeQuery()}`, { headers: authHeaders() })
      const data = await res.json()
      setReturnHistory(Array.isArray(data) ? data : [])
    } catch (e) {
      addToast('Failed to load history', 'error')
    }
  }

  const fetchActiveReplacements = useCallback(async () => {
    if (!activeStoreId) return
    setLoadingReplacements(true)
    try {
      const res = await fetch(`/api/finance/returns/active-replacements?store_id=${activeStoreId}`, { headers: authHeaders() })
      const data = await res.json()
      if (res.ok && data.success) {
        setActiveReplacements(Array.isArray(data.orders) ? data.orders : [])
        setOverdueReplCount(data.overdue_count || 0)
      }
    } catch (_) {
      // silent: watchlist is a non-critical helper
    } finally {
      setLoadingReplacements(false)
    }
  }, [activeStoreId])

  useEffect(() => {
    fetchPending()
    fetchHistory()
    inputRef.current?.focus()
  }, [activeStoreId, datePreset, customStart, customEnd])

  useEffect(() => {
    fetchActiveReplacements()
  }, [fetchActiveReplacements])

  // Filtered lists (sorted by Order Date DESC)
  const matchesSearch = (r) => {
    const q = searchTerm.toLowerCase()
    if (!q) return true
    return (
      r.customer_name?.toLowerCase().includes(q) ||
      r.tracking_number?.toLowerCase().includes(q) ||
      r.ref_number?.toLowerCase().includes(q)
    )
  }

  const filteredPending = useMemo(() => {
    return pendingReturns
      .filter(matchesSearch)
      .sort((a, b) => new Date(b.order_date || b.created_at || 0) - new Date(a.order_date || a.created_at || 0))
  }, [pendingReturns, searchTerm])

  const filteredHistory = useMemo(() => {
    return returnHistory
      .filter(matchesSearch)
      .filter(r => {
        if (historyFilter === 'full') return r.return_type !== 'exchange_partial'
        if (historyFilter === 'partial') return r.return_type === 'exchange_partial'
        if (historyFilter === 'not_restocked') return !r.restocked_shopify
        return true
      })
      .sort((a, b) => new Date(b.created_at || b.order_date || 0) - new Date(a.created_at || a.order_date || 0))
  }, [returnHistory, searchTerm, historyFilter])

  // KPI aggregates
  const kpis = useMemo(() => {
    const pendingValue = pendingReturns.reduce((s, r) => s + (parseFloat(r.price) || 0), 0)
    const partialCount = returnHistory.filter(r => r.return_type === 'exchange_partial').length
    const fullCount = returnHistory.length - partialCount
    const restockedCount = returnHistory.filter(r => r.restocked_shopify).length
    const restockRate = returnHistory.length > 0 ? Math.round((restockedCount / returnHistory.length) * 100) : 0
    return { pendingValue, partialCount, fullCount, restockedCount, restockRate }
  }, [pendingReturns, returnHistory])

  const sessionStats = useMemo(() => ({
    ok: results.filter(r => String(r.status || '').includes('✅')).length,
    warn: results.filter(r => String(r.status || '').includes('⚠️')).length,
    err: results.filter(r => String(r.status || '').includes('❌')).length
  }), [results])

  const handleBulkVerify = async (idsToVerify) => {
    if (!activeStoreId || idsToVerify.length === 0 || isProcessing) return
    setIsProcessing(true)
    try {
      const res = await fetch(`/api/finance/returns/bulk-verify`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ store_id: activeStoreId, ids: idsToVerify, restockShopify })
      })
      const data = await res.json()
      if (data.success) {
        const verifiedCount = data.results.filter(r => r.status.includes('✅')).length
        const alreadyCount = data.results.filter(r => r.status.includes('⚠️')).length
        if (verifiedCount > 0) addToast(`✅ Processed ${verifiedCount} returns`, 'success')
        if (alreadyCount > 0 && idsToVerify.length === 1) addToast(`⚠️ Already Verified`, 'info')
        setResults(prev => [...data.results, ...prev])
        setSelectedIds([])
        fetchPending()
        fetchHistory()
      }
    } catch (e) {
      addToast('Processing Error: ' + e.message, 'error')
    } finally {
      setIsProcessing(false)
    }
  }

  const handleExport = () => {
    window.open(`/api/finance/returns/export-csv?${buildRangeQuery()}`, '_blank')
  }

  const verifyTracking = async (trackNum) => {
    if (!activeStoreId || isProcessing) return
    setIsProcessing(true)
    try {
      const res = await fetch(`/api/finance/returns/verify-by-tracking`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ store_id: activeStoreId, tracking_number: trackNum, restockShopify })
      })
      const data = await res.json()
      if (res.ok && data.success) {
        const r = data.result
        if (r.status.includes('Re-Processed')) {
          addToast(`🔄 Shopify re-processed for order ${r.ref_number}`, 'success')
        } else if (r.status.includes('Already')) {
          addToast(`⚠️ Order ${r.ref_number} already verified`, 'info')
        } else {
          addToast(`✅ Return processed for order ${r.ref_number}`, 'success')
        }
        setResults(prev => [r, ...prev])
        fetchPending()
        fetchHistory()
      } else {
        const errMsg = data.error || 'Failed to verify tracking barcode'
        addToast(`❌ Error: ${errMsg}`, 'error')
        setResults(prev => [{ tracking: trackNum, status: '❌ Error: ' + errMsg, shopifyStatus: '❌ Failed' }, ...prev])
      }
    } catch (e) {
      addToast('Network error: ' + e.message, 'error')
    } finally {
      setIsProcessing(false)
    }
  }

  const handleBulkVerifyTracking = async (trackNums) => {
    if (!activeStoreId || trackNums.length === 0 || isProcessing) return
    setIsProcessing(true)
    let successCount = 0

    for (const trackNum of trackNums) {
      try {
        const res = await fetch(`/api/finance/returns/verify-by-tracking`, {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({ store_id: activeStoreId, tracking_number: trackNum, restockShopify })
        })
        const data = await res.json()
        if (res.ok && data.success) {
          setResults(prev => [data.result, ...prev])
          successCount++
        } else {
          setResults(prev => [{ tracking: trackNum, status: '❌ ' + (data.error || 'Error'), shopifyStatus: '❌ Failed' }, ...prev])
        }
      } catch (e) {
        setResults(prev => [{ tracking: trackNum, status: '❌ Network Error', shopifyStatus: '❌ Failed' }, ...prev])
      }
    }

    if (successCount > 0) {
      addToast(`Processed ${successCount} tracking codes`, 'success')
      fetchPending()
      fetchHistory()
    }
    setIsProcessing(false)
  }

  // Handle Scanning
  const handleScanInput = (val) => {
    setTrackingInput(val)
    const lines = val.split('\n').map(l => l.trim()).filter(Boolean)
    if (lines.length > 0 && val.endsWith('\n')) {
      const lastScan = lines[lines.length - 1]
      // Prevent duplicate processing of the same scan in a short window
      const now = Date.now()
      if (lastScan === lastScanRef.current.code && (now - lastScanRef.current.time < 2000)) return
      lastScanRef.current = { code: lastScan, time: now }
      verifyTracking(lastScan)
      setTrackingInput('')
    }
  }

  const handleBulkAction = () => {
    const lines = trackingInput.split(/[\n,]+/).map(l => l.trim()).filter(Boolean)
    if (lines.length === 0) return
    handleBulkVerifyTracking(lines)
    setTrackingInput('')
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleBulkAction()
    }
  }

  // --- Exchange / Partial Return Handlers ---
  const initSelectionForOrder = (order) => {
    setSelectedExchangeOrder(order)
    const map = {}
    const items = order?.parsed_items || []
    items.forEach(it => {
      const canReturn = (it.remaining_qty || 0) > 0
      map[it.idx] = {
        checked: items.length === 1 && canReturn,
        quantity: canReturn ? 1 : 0,
        qc_status: 'good',
        restock: true
      }
    })
    setSelectedReturnItems(map)
    setDeliveryChoiceTouched(false)
    // Smart default: if single-item order auto-checked (100% return), default to zeroing shipping; otherwise keep shipping
    setGotDeliveryCharges(!(items.length === 1 && (items[0].remaining_qty || 0) > 0))
    setClearReplOrderId(order?.active_replacements?.length === 1 ? order.active_replacements[0].id : null)
  }

  // Smart auto-default for Delivery Charges whenever item selection changes (unless user manually toggled)
  useEffect(() => {
    if (!selectedExchangeOrder || deliveryChoiceTouched) return
    const items = selectedExchangeOrder.parsed_items || []
    const totalOrderedUnits = items.reduce((s, it) => s + (it.ordered_qty || 1), 0)
    const alreadyReturnedUnits = items.reduce((s, it) => s + (it.already_returned_qty || 0), 0)
    const newlySelectedUnits = items.reduce((s, it) => {
      const sel = selectedReturnItems[it.idx]
      return s + (sel?.checked ? (sel.quantity || 0) : 0)
    }, 0)
    if (newlySelectedUnits > 0) {
      const isFullOrderReturn = (alreadyReturnedUnits + newlySelectedUnits) >= totalOrderedUnits
      setGotDeliveryCharges(!isFullOrderReturn)
    }
  }, [selectedReturnItems, selectedExchangeOrder, deliveryChoiceTouched])

  const handleExchangeLookup = async (customQuery) => {
    const q = (typeof customQuery === 'string' ? customQuery : exchangeQuery).trim()
    if (!q || !activeStoreId) return
    setExchangeSearching(true)
    try {
      const res = await fetch(
        `/api/finance/returns/exchange-lookup?store_id=${activeStoreId}&q=${encodeURIComponent(q)}`,
        { headers: authHeaders() }
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Lookup failed')
      const found = data.orders || []
      setExchangeMatches(found)
      if (found.length > 0) {
        // Prefer the original (non-replacement) Delivered order as the default selection
        const isRepl = (o) => {
          const t = String(o.tags || '').toLowerCase()
          return t.includes('replacement') && !t.includes('replacement-cleared') && !t.includes('replacement_cleared')
        }
        const preferred =
          found.find(o => !isRepl(o) && String(o.delivery_status || '').toLowerCase() === 'delivered') ||
          found.find(o => !isRepl(o)) ||
          found[0]
        initSelectionForOrder(preferred)
      } else {
        setSelectedExchangeOrder(null)
        setSelectedReturnItems({})
        addToast(`No order found matching "${q}"`, 'warning')
      }
    } catch (e) {
      addToast('Order lookup failed: ' + e.message, 'error')
    } finally {
      setExchangeSearching(false)
    }
  }

  const refreshSelectedOrder = () => {
    if (selectedExchangeOrder) {
      handleExchangeLookup(selectedExchangeOrder.ref_number || selectedExchangeOrder.tracking_number || exchangeQuery)
    }
  }

  const handleProcessPartialExchange = async () => {
    if (!selectedExchangeOrder || !activeStoreId) return
    const itemsPayload = (selectedExchangeOrder.parsed_items || [])
      .filter(it => selectedReturnItems[it.idx]?.checked && (selectedReturnItems[it.idx]?.quantity || 0) > 0)
      .map(it => {
        const sel = selectedReturnItems[it.idx]
        return {
          variant_id: it.variant_id,
          sku: it.sku,
          title: it.title,
          variant_title: it.variant_title,
          quantity: Math.min(sel.quantity, it.remaining_qty || it.ordered_qty),
          qc_status: sel.qc_status,
          restock: sel.qc_status === 'damaged' ? false : Boolean(sel.restock)
        }
      })

    if (itemsPayload.length === 0) {
      return addToast('Please check at least 1 item to process partial return.', 'warning')
    }

    setProcessingExchange(true)
    try {
      const res = await fetch('/api/finance/returns/partial-exchange', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          store_id: activeStoreId,
          order_id: selectedExchangeOrder.id,
          items: itemsPayload,
          notes: exchangeNote.trim(),
          clear_replacement_order_id: clearReplOrderId,
          got_delivery_charges: gotDeliveryCharges
        })
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || 'Partial return failed')

      addToast(
        `🔄 Partial return saved for ${data.ref_number || '#' + selectedExchangeOrder.id} — ${data.shopifyStatus}${data.replacementTagCleared ? ' + Replacement tag cleared!' : ''}`,
        'success'
      )
      setExchangeNote('')
      fetchHistory()
      if (data.replacementTagCleared) fetchActiveReplacements()
      refreshSelectedOrder()
    } catch (e) {
      addToast('Partial exchange error: ' + e.message, 'error')
    } finally {
      setProcessingExchange(false)
    }
  }

  const handleClearReplacementTagNow = async (replOrderId, replRef) => {
    if (!activeStoreId || !replOrderId) return
    if (!window.confirm(`Remove 'replacement' tag from ${replRef || '#' + replOrderId} in ERP & Shopify?\n\nTip: If the old item has physically come back, use "Process Partial Return" on the ORIGINAL order instead so stock is restocked too.`)) return
    setClearingTagId(replOrderId)
    try {
      const res = await fetch('/api/finance/returns/clear-replacement-tag', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ store_id: activeStoreId, order_id: replOrderId })
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to clear tag')
      addToast(`🧹 Cleared 'replacement' tag from ${replRef || '#' + replOrderId}${data.shopifySynced ? ' (ERP + Shopify)' : ' (ERP)'}`, 'success')
      fetchActiveReplacements()
      refreshSelectedOrder()
    } catch (e) {
      addToast('Tag clear failed: ' + e.message, 'error')
    } finally {
      setClearingTagId(null)
    }
  }

  const handleRefundShippingOnly = async (orderId, refNumber) => {
    if (!activeStoreId || !orderId) return
    if (!window.confirm(`Zero out remaining delivery/shipping charges on ${refNumber || '#' + orderId} in Shopify?`)) return
    setRefundingShipping(true)
    try {
      const res = await fetch('/api/finance/returns/refund-shipping-only', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ store_id: activeStoreId, order_id: orderId })
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data.error || 'Shipping refund failed')
      addToast(`💸 ${data.shopifyStatus} — ${refNumber || '#' + orderId} price is now Rs ${Math.round(data.newPrice || 0)}`, 'success')
      refreshSelectedOrder()
    } catch (e) {
      addToast('Shipping refund failed: ' + e.message, 'error')
    } finally {
      setRefundingShipping(false)
    }
  }

  const handleOpenInCommandCenter = () => {
    const currentList = activeTab === 'queue' ? pendingReturns : returnHistory;
    const filteredList = activeTab === 'queue' ? filteredPending : filteredHistory;
    const targetOrders = selectedIds.length > 0
      ? currentList.filter(r => selectedIds.includes(r.id))
      : filteredList;

    if (targetOrders.length === 0) {
      addToast('No returns to open in Command Center', 'warning');
      return;
    }

    const refs = targetOrders.map(o => o.ref_number || o.shopify_order_id).filter(Boolean).join(' ');
    navigate('/search', { state: { preset: 'All Time', status: 'All Statuses', keyword: refs } });
  }

  const openGuide = (sectionId = 'exchange') => {
    setGuideSection(sectionId)
    setShowGuideModal(true)
  }

  const switchTab = (tab) => {
    setActiveTab(tab)
    setSelectedIds([])
  }

  const showTableTools = activeTab === 'queue' || activeTab === 'history'

  const TABS = [
    { id: 'queue', label: '📥 Approval Queue', count: pendingReturns.length },
    { id: 'exchange', label: '🔄 Exchange & Replacement', count: activeReplacements.length, alert: overdueReplCount > 0 },
    { id: 'history', label: '📜 Returns History', count: returnHistory.length },
    { id: 'guide', label: '📖 Guide & SOP' }
  ]

  const KPI_CARDS = [
    {
      id: 'queue',
      icon: '📥',
      label: 'Pending Warehouse Queue',
      value: pendingReturns.length.toLocaleString(),
      sub: `${fmtRs(kpis.pendingValue)} awaiting physical verification`,
      color: '#3b82f6'
    },
    {
      id: 'history',
      icon: '✅',
      label: 'Verified Returns (Period)',
      value: returnHistory.length.toLocaleString(),
      sub: `${kpis.fullCount} full RTO · ${kpis.restockRate}% restocked in Shopify`,
      color: '#22c55e'
    },
    {
      id: 'history_partial',
      icon: '🔄',
      label: 'Partial / Exchange Returns',
      value: kpis.partialCount.toLocaleString(),
      sub: 'Item-level returns · orders stay Delivered',
      color: '#a855f7'
    },
    {
      id: 'exchange',
      icon: '🏷️',
      label: 'Open Replacement Orders',
      value: activeReplacements.length.toLocaleString(),
      sub: overdueReplCount > 0 ? `🔴 ${overdueReplCount} overdue (≥7 days)` : '✅ None overdue',
      color: overdueReplCount > 0 ? '#ef4444' : '#f59e0b'
    }
  ]

  return (
    <div className="page-container returns-hub" style={{ maxWidth: '1600px', margin: '0 auto' }}>
      <style>{`
        .returns-hub .rh-layout {
          display: grid;
          grid-template-columns: minmax(280px, 330px) minmax(0, 1fr);
          gap: 20px;
          align-items: start;
        }
        @media (max-width: 1100px) {
          .returns-hub .rh-layout { grid-template-columns: 1fr; }
          .returns-hub .rh-scanner { position: static !important; }
        }
        .returns-hub .rh-kpi {
          background: var(--bg-surface);
          border: 1px solid var(--border);
          border-radius: 14px;
          padding: 14px 16px;
          cursor: pointer;
          text-align: left;
          transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .returns-hub .rh-kpi:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 24px rgba(0,0,0,0.08);
          border-color: var(--border-bright);
        }
        .returns-hub .rh-chip {
          padding: 5px 12px;
          font-size: 0.74rem;
          border-radius: 99px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
          transition: all 0.15s ease;
        }
        .returns-hub .rh-tab {
          padding: 14px 16px;
          background: none;
          border: none;
          border-bottom: 2px solid transparent;
          font-weight: 700;
          font-size: 0.84rem;
          cursor: pointer;
          white-space: nowrap;
          color: var(--text-secondary);
          display: inline-flex;
          align-items: center;
          gap: 6px;
          transition: color 0.15s ease;
        }
        .returns-hub .rh-tab:hover { color: var(--text-primary); }
        .returns-hub .rh-tab.active { color: var(--brand); border-bottom-color: var(--brand); }
        .returns-hub .rh-scan-input {
          width: 100%;
          height: 118px;
          resize: none;
          border-radius: 10px;
          border: 1.5px solid var(--border-bright);
          background: var(--bg-elevated);
          color: var(--text-primary);
          padding: 12px 14px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.92rem;
          letter-spacing: 0.5px;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .returns-hub .rh-scan-input:focus {
          border-color: var(--brand);
          box-shadow: 0 0 0 3px var(--brand-glow);
        }
        .returns-hub .rh-log-item {
          padding: 8px 10px;
          border-radius: 8px;
          font-size: 0.74rem;
          background: var(--bg-elevated);
          border: 1px solid var(--border);
        }
      `}</style>

      {/* HEADER */}
      <header style={{ marginBottom: isMobile ? 12 : 18, display: 'flex', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'flex-start', flexDirection: isMobile ? 'column' : 'row', flexWrap: 'wrap', gap: isMobile ? 10 : 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: isMobile ? '1.18rem' : '1.6rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{
              width: isMobile ? 32 : 38, height: isMobile ? 32 : 38, borderRadius: 10, background: 'var(--brand-glow)',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: isMobile ? '1rem' : '1.15rem', flexShrink: 0
            }}>📦</span>
            Smart Returns Hub
          </h1>
          {!isMobile && (
            <p style={{ margin: '6px 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Verify courier RTO parcels, process item-level exchanges, and close open replacement orders — with full Shopify &amp; FIFO stock sync.
            </p>
          )}
        </div>
        <div style={{ display: 'flex', gap: isMobile ? 6 : 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <label
            title="ON: Full RTO verification also restocks & refunds the order in Shopify and restores ERP FIFO stock."
            style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: isMobile ? '6px 10px' : '8px 14px', borderRadius: 10, cursor: 'pointer',
              border: `1px solid ${restockShopify ? 'rgba(34, 197, 94, 0.4)' : 'var(--border)'}`,
              background: restockShopify ? 'rgba(34, 197, 94, 0.08)' : 'var(--bg-surface)',
              flex: isMobile ? '1 1 auto' : undefined
            }}
          >
            <input type="checkbox" checked={restockShopify} onChange={e => setRestockShopify(e.target.checked)} />
            <span style={{ fontWeight: 700, fontSize: isMobile ? '0.73rem' : '0.8rem', color: restockShopify ? 'var(--green)' : 'var(--text-secondary)' }}>
              {isMobile ? `Shopify Restock ${restockShopify ? 'ON' : 'OFF'}` : `Restock & Refund in Shopify ${restockShopify ? 'ON' : 'OFF'}`}
            </span>
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openGuide('exchange')}
            style={{ fontWeight: 700, borderColor: 'rgba(168, 85, 247, 0.4)', color: 'var(--brand)', height: isMobile ? 34 : undefined }}
          >
            {isMobile ? '📖 Guide' : '📖 SOP & Exchange Guide'}
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleExport} style={{ fontWeight: 700, height: isMobile ? 34 : undefined }}>
            {isMobile ? '📊 CSV' : '📊 Export CSV'}
          </button>
        </div>
      </header>

      {/* KPI STRIP */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(220px, 1fr))', gap: isMobile ? 8 : 12, marginBottom: isMobile ? 12 : 16 }}>
        {KPI_CARDS.map(k => (
          <button
            key={k.id}
            type="button"
            className="rh-kpi"
            style={{ borderTop: `3px solid ${k.color}` }}
            onClick={() => {
              if (k.id === 'history_partial') {
                setHistoryFilter('partial')
                switchTab('history')
              } else {
                if (k.id === 'history') setHistoryFilter('all')
                switchTab(k.id)
              }
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {k.label}
              </span>
              <span style={{ fontSize: '1rem' }}>{k.icon}</span>
            </div>
            <div style={{ fontSize: '1.55rem', fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1.15 }}>{k.value}</div>
            <div style={{ fontSize: '0.72rem', color: k.id === 'exchange' && overdueReplCount > 0 ? '#ef4444' : 'var(--text-secondary)', fontWeight: 600 }}>
              {k.sub}
            </div>
          </button>
        ))}
      </div>

      {/* DATE FILTER BAR */}
      <div style={{
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
        padding: isMobile ? '8px 10px' : '10px 14px', marginBottom: isMobile ? 12 : 18, display: 'flex', justifyContent: 'space-between',
        alignItems: 'center', flexWrap: 'wrap', gap: 8
      }}>
        <div style={{
          display: 'flex', gap: 6, alignItems: 'center',
          flexWrap: isMobile ? 'nowrap' : 'wrap',
          overflowX: isMobile ? 'auto' : 'visible',
          WebkitOverflowScrolling: 'touch',
          width: isMobile ? '100%' : 'auto',
          paddingBottom: isMobile ? 2 : 0
        }}>
          {!isMobile && (
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', marginRight: 4 }}>
              📅 Period
            </span>
          )}
          {DATE_PRESETS.map(p => {
            const active = datePreset === p.id
            return (
              <button
                key={p.id}
                type="button"
                className="rh-chip"
                onClick={() => setDatePreset(p.id)}
                style={{
                  background: active ? 'var(--brand)' : 'var(--bg-elevated)',
                  color: active ? '#ffffff' : 'var(--text-secondary)',
                  border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`
                }}
              >
                {p.label}
              </button>
            )
          })}
        </div>
        {datePreset === 'custom' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="date" className="form-input" style={{ fontSize: '0.75rem', padding: '3px 8px', borderRadius: 8 }} value={customStart} onChange={e => setCustomStart(e.target.value)} />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>to</span>
            <input type="date" className="form-input" style={{ fontSize: '0.75rem', padding: '3px 8px', borderRadius: 8 }} value={customEnd} onChange={e => setCustomEnd(e.target.value)} />
          </div>
        )}
      </div>

      <div className="rh-layout">
        {/* --- LEFT: SCANNER CONSOLE (Collapsible bar on Mobile so queue/exchange stays front & center) --- */}
        <div className="rh-scanner" style={{
          position: 'sticky', top: 20, background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 14, padding: isMobile ? '11px 12px' : 16, display: 'flex', flexDirection: 'column', gap: isMobile ? 10 : 12
        }}>
          <div
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, cursor: isMobile ? 'pointer' : 'default' }}
            onClick={() => isMobile && setMobileScannerOpen(v => !v)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{
                width: 9, height: 9, borderRadius: '50%',
                background: isProcessing ? '#f59e0b' : 'var(--green)',
                boxShadow: `0 0 0 3px ${isProcessing ? 'rgba(245,158,11,0.18)' : 'rgba(34,197,94,0.18)'}`
              }} />
              <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {isProcessing ? 'Processing...' : '📷 RTO Barcode Scanner'}
              </h3>
              {isMobile && results.length > 0 && (
                <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: 99, background: 'rgba(34,197,94,0.12)', color: 'var(--green)' }}>
                  {sessionStats.ok} ✓
                </span>
              )}
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); openGuide('rto') }}
                title="How to use the scanner"
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.74rem', fontWeight: 700 }}
              >
                ❓ Help
              </button>
              {isMobile && (
                <span style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--brand)', padding: '3px 8px', borderRadius: 7, background: 'var(--brand-glow)' }}>
                  {mobileScannerOpen ? 'Hide ▲' : 'Scan ▼'}
                </span>
              )}
            </div>
          </div>

          {(!isMobile || mobileScannerOpen) && (
          <>
          <div style={{
            fontSize: '0.71rem', lineHeight: 1.45, color: '#b45309', background: 'rgba(245, 158, 11, 0.08)',
            border: '1px solid rgba(245, 158, 11, 0.28)', borderRadius: 8, padding: '7px 10px'
          }}>
            ⚠️ <strong>Full courier RTO parcels only.</strong> For size exchanges / partial returns use the <a onClick={() => switchTab('exchange')} style={{ color: 'var(--brand)', fontWeight: 800, cursor: 'pointer', textDecoration: 'underline' }}>Exchange tab</a>.
          </div>

          <textarea
            ref={inputRef}
            value={trackingInput}
            onChange={e => handleScanInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isProcessing}
            placeholder={isProcessing ? 'Verifying...' : 'Scan barcode or paste tracking IDs (one per line / comma separated)...'}
            className="rh-scan-input"
          />

          <button
            className="btn btn-brand"
            onClick={handleBulkAction}
            disabled={isProcessing || !trackingInput.trim()}
            style={{ width: '100%', fontWeight: 700, padding: '9px', borderRadius: 9 }}
          >
            {isProcessing ? '⏳ Verifying...' : '✅ Verify & Mark Return Received'}
          </button>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            {[
              { label: 'Success', val: sessionStats.ok, color: 'var(--green)', bg: 'rgba(34,197,94,0.08)' },
              { label: 'Already', val: sessionStats.warn, color: '#d97706', bg: 'rgba(245,158,11,0.08)' },
              { label: 'Failed', val: sessionStats.err, color: '#ef4444', bg: 'rgba(239,68,68,0.08)' }
            ].map(s => (
              <div key={s.label} style={{ background: s.bg, borderRadius: 8, padding: '6px 8px', textAlign: 'center' }}>
                <div style={{ fontSize: '1rem', fontWeight: 800, color: s.color }}>{s.val}</div>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{s.label}</div>
              </div>
            ))}
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <h4 style={{ margin: 0, fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Session Scan Log ({results.length})
              </h4>
              {results.length > 0 && (
                <button onClick={() => setResults([])} style={{ background: 'none', border: 'none', color: '#ef4444', fontSize: '0.7rem', cursor: 'pointer', fontWeight: 700 }}>
                  Clear
                </button>
              )}
            </div>
            <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {results.map((r, i) => {
                const st = String(r.status || '')
                const color = st.includes('✅') ? 'var(--green)' : st.includes('⚠️') ? '#d97706' : '#ef4444'
                return (
                  <div key={i} className="rh-log-item" style={{ borderLeft: `3px solid ${color}` }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontWeight: 800, fontFamily: 'monospace', color: 'var(--text-primary)' }}>{r.tracking || r.id}</span>
                      {r.ref_number && <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>{r.ref_number}</span>}
                    </div>
                    <div style={{ marginTop: 2, display: 'flex', justifyContent: 'space-between', gap: 6, color: 'var(--text-secondary)' }}>
                      <span style={{ color }}>{st}</span>
                      <span style={{ opacity: 0.75 }}>{r.shopifyStatus}</span>
                    </div>
                  </div>
                )
              })}
              {results.length === 0 && (
                <div style={{ color: 'var(--text-muted)', fontSize: '0.74rem', textAlign: 'center', padding: '16px 0' }}>
                  No scans yet in this session.
                </div>
              )}
            </div>
          </div>
          </>
          )}
        </div>

        {/* --- RIGHT: TABS SECTION --- */}
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', minWidth: 0 }}>
          <div style={{
            padding: '0 14px', borderBottom: '1px solid var(--border)', display: 'flex',
            justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8
          }}>
            <div style={{ display: 'flex', overflowX: 'auto' }}>
              {TABS.map(t => (
                <button
                  key={t.id}
                  type="button"
                  className={`rh-tab ${activeTab === t.id ? 'active' : ''}`}
                  onClick={() => switchTab(t.id)}
                >
                  {t.label}
                  {typeof t.count === 'number' && (
                    <span style={{
                      fontSize: '0.66rem', fontWeight: 800, padding: '1px 7px', borderRadius: 99,
                      background: t.alert ? 'rgba(239,68,68,0.14)' : (activeTab === t.id ? 'var(--brand-glow)' : 'var(--bg-elevated)'),
                      color: t.alert ? '#ef4444' : (activeTab === t.id ? 'var(--brand)' : 'var(--text-muted)')
                    }}>
                      {t.count}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {showTableTools && (
              <div style={{ padding: '8px 0', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', width: isMobile ? '100%' : 'auto' }}>
                <input
                  type="text"
                  placeholder="🔍 Search ref, tracking, name..."
                  className="form-input"
                  style={{ width: isMobile ? '100%' : 210, flex: isMobile ? '1 1 100%' : undefined, padding: isMobile ? '8px 10px' : '5px 10px', fontSize: isMobile ? '0.84rem' : '0.78rem' }}
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                />
                {isMobile && activeTab === 'queue' && filteredPending.length > 0 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-primary)', padding: '5px 9px', borderRadius: 8, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                    <input
                      type="checkbox"
                      onChange={e => setSelectedIds(e.target.checked ? filteredPending.map(p => p.id) : [])}
                      checked={selectedIds.length > 0 && selectedIds.length === filteredPending.length}
                      disabled={isProcessing}
                    />
                    All ({filteredPending.length})
                  </label>
                )}
                <button className="btn btn-secondary btn-sm" onClick={handleOpenInCommandCenter}>
                  ↗ Command Center {selectedIds.length > 0 ? `(${selectedIds.length})` : ''}
                </button>
                {activeTab === 'queue' && selectedIds.length > 0 && (
                  <button className="btn btn-brand btn-sm" onClick={() => handleBulkVerify(selectedIds)} disabled={isProcessing}>
                    {isProcessing ? 'Processing...' : `✅ Verify Selected (${selectedIds.length})`}
                  </button>
                )}
              </div>
            )}
          </div>

          <div style={{ overflowX: isMobile ? 'visible' : 'auto', maxHeight: !isMobile && (activeTab === 'queue' || activeTab === 'history') ? '75vh' : 'none' }}>
            {activeTab === 'queue' && (
              <>
                <div style={{
                  padding: isMobile ? '9px 12px' : '10px 18px', fontSize: '0.74rem', color: 'var(--text-secondary)',
                  background: 'rgba(59, 130, 246, 0.05)', borderBottom: '1px solid var(--border)'
                }}>
                  ℹ️ Orders marked <strong>Returned</strong> by courier sync. Verify only after the parcel is <strong>physically received &amp; checked</strong> — status changes to <code>Return Received</code> (manual-only).
                </div>
                {isMobile ? (
                  <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {filteredPending.map(row => {
                      const checked = selectedIds.includes(row.id)
                      const itemsTxt = formatItems(row)
                      return (
                        <div
                          key={row.id}
                          style={{
                            background: checked ? 'rgba(124,58,237,0.08)' : 'var(--bg-elevated)',
                            border: checked ? '1.5px solid var(--brand)' : '1px solid var(--border-bright)',
                            borderLeft: '4px solid var(--red)',
                            borderRadius: 12,
                            padding: '10px 11px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 7
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minWidth: 0 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setSelectedIds(prev => e.target.checked ? [...prev, row.id] : prev.filter(id => id !== row.id))}
                                disabled={isProcessing}
                                style={{ width: 18, height: 18, accentColor: 'var(--brand)', flexShrink: 0 }}
                              />
                              <span style={{ fontWeight: 900, fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                                {row.ref_number || row.shopify_order_id}
                              </span>
                            </label>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#16a34a', background: 'rgba(22, 163, 74, 0.1)', padding: '2px 7px', borderRadius: 6 }}>
                                {fmtRs(row.price)}
                              </span>
                              <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.12)', color: 'var(--red)', fontSize: '0.66rem' }}>
                                {row.delivery_status}
                              </span>
                            </div>
                          </div>

                          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            👤 {row.customer_name || 'Customer'}
                          </div>

                          {itemsTxt && (
                            <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', background: 'var(--bg-surface)', padding: '6px 8px', borderRadius: 7, lineHeight: 1.35 }}>
                              📦 {itemsTxt}
                            </div>
                          )}

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            {row.tracking_number && <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--blue)' }}>🚚 {row.tracking_number}</span>}
                            <span>📅 Ord: {row.order_date ? row.order_date.substring(0, 10) : '—'}</span>
                            <span>↩️ Ret: {row.status_date ? row.status_date.substring(0, 10) : '—'}</span>
                          </div>

                          {row.notes && (
                            <div style={{ fontSize: '0.71rem', color: 'var(--brand)', background: 'var(--brand-glow)', padding: '4px 8px', borderRadius: 6 }}>
                              📝 {row.notes}
                            </div>
                          )}

                          <button
                            type="button"
                            className="btn btn-brand btn-sm"
                            onClick={() => handleBulkVerify([row.id])}
                            disabled={isProcessing}
                            style={{ width: '100%', height: 36, fontWeight: 800, justifyContent: 'center', borderRadius: 9 }}
                          >
                            ✅ Verify &amp; Mark Return Received
                          </button>
                        </div>
                      )
                    })}
                    {filteredPending.length === 0 && (
                      <div style={{ textAlign: 'center', padding: '36px 16px' }}>
                        <div style={{ fontSize: '1.8rem', marginBottom: 6 }}>🎉</div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.88rem' }}>Queue is clear</div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 2 }}>No courier-returned parcels awaiting verification in this period.</div>
                      </div>
                    )}
                  </div>
                ) : (
                <table className="order-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th style={{ width: 40, padding: '12px 18px' }}>
                        <input
                          type="checkbox"
                          onChange={e => setSelectedIds(e.target.checked ? filteredPending.map(p => p.id) : [])}
                          checked={selectedIds.length > 0 && selectedIds.length === filteredPending.length}
                          disabled={isProcessing}
                        />
                      </th>
                      <th>Order</th>
                      <th>Tracking</th>
                      <th>Dates</th>
                      <th>Courier Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPending.map(row => (
                      <tr key={row.id}>
                        <td style={{ padding: '12px 18px' }}>
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(row.id)}
                            onChange={e => setSelectedIds(prev => e.target.checked ? [...prev, row.id] : prev.filter(id => id !== row.id))}
                            disabled={isProcessing}
                          />
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 800 }}>{row.ref_number || row.shopify_order_id}</span>
                            <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#16a34a', background: 'rgba(22, 163, 74, 0.08)', padding: '1px 6px', borderRadius: 4 }}>
                              {fmtRs(row.price)}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{row.customer_name}</div>
                          {formatItems(row) && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', lineHeight: 1.3, maxWidth: 280, whiteSpace: 'normal', marginTop: 3 }}>
                              📦 {formatItems(row)}
                            </div>
                          )}
                          {row.notes && (
                            <div style={{
                              fontSize: '0.7rem', color: 'var(--brand)', background: 'var(--brand-glow)', padding: '3px 8px',
                              borderRadius: 6, marginTop: 5, display: 'inline-block', maxWidth: 260, whiteSpace: 'normal'
                            }}>
                              📝 {row.notes}
                            </div>
                          )}
                        </td>
                        <td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{row.tracking_number}</td>
                        <td style={{ fontSize: '0.76rem' }}>
                          <div><span style={{ color: 'var(--text-muted)' }}>Order:</span> {row.order_date ? row.order_date.substring(0, 10) : '—'}</div>
                          <div style={{ marginTop: 2 }}><span style={{ color: 'var(--text-muted)' }}>Courier:</span> {row.status_date ? row.status_date.substring(0, 10) : '—'}</div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                            <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.1)', color: 'var(--red)' }}>{row.delivery_status}</span>
                            {row.courier_status && row.courier_status.toLowerCase() !== String(row.delivery_status || '').toLowerCase() && (
                              <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>({row.courier_status})</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <button className="btn btn-secondary btn-sm" onClick={() => handleBulkVerify([row.id])} disabled={isProcessing}>
                            ✅ Verify
                          </button>
                        </td>
                      </tr>
                    ))}
                    {filteredPending.length === 0 && (
                      <tr>
                        <td colSpan="6" style={{ textAlign: 'center', padding: '48px 20px' }}>
                          <div style={{ fontSize: '1.8rem', marginBottom: 6 }}>🎉</div>
                          <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.88rem' }}>Queue is clear</div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 2 }}>No courier-returned parcels awaiting verification in this period.</div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                )}
              </>
            )}

            {activeTab === 'exchange' && (
              <ExchangeWorkspace
                activeReplacements={activeReplacements}
                overdueReplCount={overdueReplCount}
                loadingReplacements={loadingReplacements}
                onRefreshReplacements={fetchActiveReplacements}
                exchangeQuery={exchangeQuery}
                setExchangeQuery={setExchangeQuery}
                exchangeSearching={exchangeSearching}
                exchangeMatches={exchangeMatches}
                selectedExchangeOrder={selectedExchangeOrder}
                selectedReturnItems={selectedReturnItems}
                setSelectedReturnItems={setSelectedReturnItems}
                exchangeNote={exchangeNote}
                setExchangeNote={setExchangeNote}
                clearReplOrderId={clearReplOrderId}
                setClearReplOrderId={setClearReplOrderId}
                gotDeliveryCharges={gotDeliveryCharges}
                setGotDeliveryCharges={setGotDeliveryCharges}
                setDeliveryChoiceTouched={setDeliveryChoiceTouched}
                processingExchange={processingExchange}
                clearingTagId={clearingTagId}
                refundingShipping={refundingShipping}
                onInitSelection={initSelectionForOrder}
                onLookup={handleExchangeLookup}
                onProcessPartialExchange={handleProcessPartialExchange}
                onClearReplacementTag={handleClearReplacementTagNow}
                onRefundShippingOnly={handleRefundShippingOnly}
                onOpenFullGuide={() => openGuide('exchange')}
              />
            )}

            {activeTab === 'history' && (
              <>
                <div style={{
                  padding: isMobile ? '8px 10px' : '10px 18px', borderBottom: '1px solid var(--border)', display: 'flex',
                  gap: 6, flexWrap: isMobile ? 'nowrap' : 'wrap', overflowX: isMobile ? 'auto' : 'visible', WebkitOverflowScrolling: 'touch', alignItems: 'center'
                }}>
                  {HISTORY_FILTERS.map(f => {
                    const active = historyFilter === f.id
                    const count = f.id === 'all' ? returnHistory.length
                      : f.id === 'full' ? kpis.fullCount
                      : f.id === 'partial' ? kpis.partialCount
                      : returnHistory.length - kpis.restockedCount
                    return (
                      <button
                        key={f.id}
                        type="button"
                        className="rh-chip"
                        onClick={() => setHistoryFilter(f.id)}
                        style={{
                          background: active ? 'var(--brand)' : 'var(--bg-elevated)',
                          color: active ? '#fff' : 'var(--text-secondary)',
                          border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`
                        }}
                      >
                        {f.label} ({count})
                      </button>
                    )
                  })}
                </div>
                {isMobile ? (
                  <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {filteredHistory.map(row => {
                      const isPartialExchange = row.return_type === 'exchange_partial'
                      let partialItemsText = ''
                      if (isPartialExchange && row.returned_items_json) {
                        try {
                          const parsed = JSON.parse(row.returned_items_json)
                          if (Array.isArray(parsed)) {
                            partialItemsText = parsed.map(it => {
                              const label = it.variant_title ? `${it.title} (${it.variant_title})` : it.title
                              return `${label} x${it.quantity}${it.qc_status === 'damaged' ? ' [Damaged]' : ''}`
                            }).join(', ')
                          }
                        } catch (_) {}
                      }
                      return (
                        <div
                          key={row.id}
                          style={{
                            background: 'var(--bg-elevated)',
                            border: '1px solid var(--border-bright)',
                            borderLeft: `4px solid ${row.restocked_shopify ? 'var(--green)' : 'var(--red)'}`,
                            borderRadius: 12,
                            padding: '10px 11px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontWeight: 900, fontSize: '0.88rem' }}>{row.ref_number}</span>
                              <span style={{
                                fontSize: '0.64rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6,
                                background: isPartialExchange ? 'rgba(168,85,247,0.12)' : 'rgba(59,130,246,0.1)',
                                color: isPartialExchange ? 'var(--brand)' : '#3b82f6'
                              }}>
                                {isPartialExchange ? '🔄 Partial' : '📦 RTO'}
                              </span>
                              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#16a34a' }}>{fmtRs(row.price)}</span>
                            </div>
                            <span className="badge" style={{
                              background: row.restocked_shopify ? 'rgba(34, 197, 94, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                              color: row.restocked_shopify ? 'var(--green)' : 'var(--red)',
                              fontSize: '0.66rem'
                            }}>
                              {row.restocked_shopify ? '✅ Restocked' : '❌ Not Restocked'}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            👤 {row.customer_name || 'Customer'}
                          </div>
                          {(partialItemsText || formatItems(row)) && (
                            <div style={{ fontSize: '0.72rem', background: 'var(--bg-surface)', padding: '6px 8px', borderRadius: 7, color: isPartialExchange ? 'var(--brand)' : 'var(--text-secondary)', lineHeight: 1.35 }}>
                              {isPartialExchange ? `↩️ Returned: ${partialItemsText}` : `📦 ${formatItems(row)}`}
                            </div>
                          )}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            {row.tracking_number && <span style={{ fontFamily: 'monospace' }}>🚚 {row.tracking_number}</span>}
                            <span>🕒 {row.created_at ? new Date(row.created_at).toLocaleString() : '—'}</span>
                            {row.processed_by && <span>👮 {row.processed_by}</span>}
                          </div>
                          {(row.return_notes || row.notes) && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--brand)', background: 'var(--brand-glow)', padding: '4px 8px', borderRadius: 6 }}>
                              📝 {row.return_notes || row.notes}
                            </div>
                          )}
                          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
                            {isPartialExchange ? (
                              <button
                                className="btn btn-secondary btn-sm"
                                style={{ width: '100%', height: 34, justifyContent: 'center', fontWeight: 800 }}
                                onClick={() => {
                                  switchTab('exchange')
                                  setExchangeQuery(row.ref_number || row.tracking_number || '')
                                  handleExchangeLookup(row.ref_number || row.tracking_number || '')
                                }}
                              >
                                🔄 Open in Exchange
                              </button>
                            ) : (
                              <button
                                className="btn btn-secondary btn-sm"
                                style={{ width: '100%', height: 34, justifyContent: 'center', fontWeight: 800 }}
                                onClick={() => handleBulkVerify([row.order_id || row.id])}
                                disabled={isProcessing}
                              >
                                ↻ Verify / Restock Again
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {filteredHistory.length === 0 && (
                      <div style={{ textAlign: 'center', padding: '36px 16px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                        No history records found for this filter &amp; period.
                      </div>
                    )}
                  </div>
                ) : (
                <table className="order-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th style={{ padding: '12px 18px' }}>Verified At</th>
                      <th>Order</th>
                      <th>Tracking</th>
                      <th>Verified By</th>
                      <th>Shopify Restock</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHistory.map(row => {
                      const isPartialExchange = row.return_type === 'exchange_partial'
                      let partialItemsText = ''
                      if (isPartialExchange && row.returned_items_json) {
                        try {
                          const parsed = JSON.parse(row.returned_items_json)
                          if (Array.isArray(parsed)) {
                            partialItemsText = parsed.map(it => {
                              const label = it.variant_title ? `${it.title} (${it.variant_title})` : it.title
                              return `${label} x${it.quantity}${it.qc_status === 'damaged' ? ' [Damaged]' : ''}`
                            }).join(', ')
                          }
                        } catch (_) {}
                      }
                      return (
                        <tr key={row.id}>
                          <td style={{ padding: '12px 18px', fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                            {row.created_at ? new Date(row.created_at).toLocaleString() : '—'}
                          </td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 800 }}>{row.ref_number}</span>
                              <span style={{
                                fontSize: '0.64rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6,
                                background: isPartialExchange ? 'rgba(168,85,247,0.12)' : 'rgba(59,130,246,0.1)',
                                color: isPartialExchange ? 'var(--brand)' : '#3b82f6'
                              }}>
                                {isPartialExchange ? '🔄 Partial / Exchange' : '📦 Full RTO'}
                              </span>
                              <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#16a34a', background: 'rgba(22, 163, 74, 0.08)', padding: '1px 6px', borderRadius: 4 }}>
                                {fmtRs(row.price)}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{row.customer_name}</div>
                            {(partialItemsText || formatItems(row)) && (
                              <div style={{
                                fontSize: '0.7rem', lineHeight: 1.3, maxWidth: 300, whiteSpace: 'normal', marginTop: 3,
                                color: isPartialExchange ? 'var(--brand)' : 'var(--text-secondary)'
                              }}>
                                {isPartialExchange ? `↩️ Returned: ${partialItemsText}` : `📦 ${formatItems(row)}`}
                              </div>
                            )}
                            {(row.return_notes || row.notes) && (
                              <div style={{
                                fontSize: '0.7rem', color: 'var(--brand)', background: 'var(--brand-glow)', padding: '3px 8px',
                                borderRadius: 6, marginTop: 5, display: 'inline-block', maxWidth: 260, whiteSpace: 'normal'
                              }}>
                                📝 {row.return_notes || row.notes}
                              </div>
                            )}
                          </td>
                          <td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{row.tracking_number}</td>
                          <td style={{ fontWeight: 600, fontSize: '0.8rem' }}>{row.processed_by}</td>
                          <td>
                            <span className="badge" style={{
                              background: row.restocked_shopify ? 'rgba(34, 197, 94, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                              color: row.restocked_shopify ? 'var(--green)' : 'var(--red)'
                            }}>
                              {row.restocked_shopify ? '✅ Restocked' : '❌ Not Restocked'}
                            </span>
                          </td>
                          <td>
                            {isPartialExchange ? (
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  switchTab('exchange')
                                  setExchangeQuery(row.ref_number || row.tracking_number || '')
                                  handleExchangeLookup(row.ref_number || row.tracking_number || '')
                                }}
                              >
                                🔄 Open
                              </button>
                            ) : (
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => handleBulkVerify([row.order_id || row.id])}
                                disabled={isProcessing}
                                title="Retry Shopify restock for this order"
                              >
                                ↻ Verify Again
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                    {filteredHistory.length === 0 && (
                      <tr>
                        <td colSpan="6" style={{ textAlign: 'center', padding: '44px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                          No history records found for this filter &amp; period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                )}
              </>
            )}

            {activeTab === 'guide' && (
              <ReturnsGuidePanel key={`inline-${guideSection}`} initialSection={guideSection} onJumpToTab={switchTab} />
            )}
          </div>
        </div>
      </div>

      {showGuideModal && (
        <ReturnsGuidePanel
          asModal
          key={`modal-${guideSection}`}
          initialSection={guideSection}
          onJumpToTab={switchTab}
          onClose={() => setShowGuideModal(false)}
        />
      )}
    </div>
  )
}
