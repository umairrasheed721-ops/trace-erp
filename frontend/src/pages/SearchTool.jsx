import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { useRoutePersistence } from '../context/RoutePersistenceContext'
import { getDateRange, getStatusColor, formatYMD } from '../utils/orderUtils'
import { copyOrderPhotoCard, loadCanvasImageSafe } from '../utils/orderSummaryCard'
import CommandTable from '../components/CommandCenter/CommandTable'
import BulkActions from '../components/BulkActions'
import EditOrderModal from '../components/EditOrderModal'
import CustomerHistoryModal from '../components/CustomerHistoryModal'
import { SaveViewModal, ColumnPickerModal, AgingConfigModal, NameRulesModal } from '../components/Modals'
import OrderHistoryModal from '../components/OrderHistoryModal'
import ReadyTagCleanupModal from '../components/ReadyTagCleanupModal'
import BookingDispatchModal from '../components/BookingDispatchModal'
import PickListModal from '../components/PickListModal'
import ShippingLabelsModal from '../components/ShippingLabelsModal'
import AdvanceVerifyModal from '../components/AdvanceVerifyModal'
import PowerDialerModal, { MobileDialerCompanionModal } from '../components/CommandCenter/PowerDialerModal'
import ApiStatusBanner from '../components/ApiStatusBanner'
import ErrorBoundary from '../components/ErrorBoundary'
import CommandCenterHeader from '../components/CommandCenter/Layout/CommandCenterHeader'
import CommandCenterFilters from '../components/CommandCenter/Layout/CommandCenterFilters'
import useCommandCenterModals from '../hooks/useCommandCenterModals'
import useCommandCenterBulkActions from '../hooks/useCommandCenterBulkActions'
import usePersistentState from '../hooks/usePersistentState'

const DATE_PRESETS = ['Today','Yesterday','This Week','Last 7 Days','Last 30 Days','This Month','Last Month','This Year','Last Year','2025','2024','2023','All Time','Custom Range']
const SORT_OPTIONS = ['Default','Newest First','Oldest First','Highest Price','Lowest Price']
const SPECIAL_MODES = [
  '[ACTIVE PIPELINE]','[IN TRANSIT]','[STUCK PIPELINE]','[UNBOOKED]','[RETURNED]','[MISSING PARCEL 7D]',
  '[PAID]','[SURPLUS PAYOUT]','[ADVANCE VERIFY]','[UNFULFILLED TRACKED]','[READY TO BOOK]',
  '[REPLACEMENT ONLY]','[OVERDUE REPLACEMENT]','[OVERDUE PAYOUT]','[CANCELLED ALL]',
  '[GHOST PIPELINE]','[NEEDS ADJUSTMENT]','[MISSING COST]','[AUDIT: MISSING CHARGES]','[WATCHDOG FRAUD]','[NO TRACKING]','[UNPAID DELIVERED]',
  '[CONFIRMED TODAY]','[BOOKED TODAY]','[DELIVERED TODAY]','[RESTOCKED TODAY]','[CANCELLED TODAY]',
  '[COURIER DISPATCHED]','[COURIER DELIVERED]','[COURIER RETURNED]','[COURIER MISSING]','[COURIER UNPAID]',
  '[CS CALLED TODAY]','[CS CONFIRMED TODAY]','[CS NO ANSWER TODAY]','[CS CALLBACK TODAY]','[CS CANCELLED TODAY]',
  '[INBOUND CONFIRMED]','[EMAIL CONFIRMED]','[WA INBOUND CONFIRMED]','[CS CONFIRMED]','[MANUAL CONFIRMED]','[ALL CONFIRMED]'
]
const STATUS_OPTIONS = ['All Statuses',...SPECIAL_MODES,'Pending','Delivered','Return Received','Cancelled','Returned','Booked','Shipper Advice','Undelivered','Refused','Attempted']
const EMPTY_COL_FILTERS = { ref_number: '', customer_name: '', tags: '', city: '', phone: '', status: '', courier: '', tracking_number: '', notes: '' }

function useDebounce(value, delay) {
  const [debouncedValue, setDebouncedValue] = useState(value)
  useEffect(() => {
    const handler = setTimeout(() => setDebouncedValue(value), delay)
    return () => clearTimeout(handler)
  }, [value, delay])
  return debouncedValue
}

export default function SearchTool() {
  const { activeStoreId, activeStore, setStores, addToast, user, isFocusMode, setSidebarCollapsed, token } = useApp()
  const [activeRowId, setActiveRowId] = useState(null)
  const [showReadyTagCleanup, setShowReadyTagCleanup] = useState(false)
  const [bookingModalState, setBookingModalState] = useState({ show: false, courier: 'PostEx', orders: [] })
  const [pickListState, setPickListState] = useState({ show: false, ids: [] })
  const [shippingLabelsState, setShippingLabelsState] = useState({ show: false, ids: [], todayOnly: false })
  const [postBookLabelsBanner, setPostBookLabelsBanner] = useState(null) // { ids: [], count: number, label: string }
  const [advanceVerifyOrder, setAdvanceVerifyOrder] = useState(null)
  const [callQueueState, setCallQueueState] = useState({ show: false, orders: [] })
  const [activeCallLocks, setActiveCallLocks] = useState({})
  const [showMobileCompanion, setShowMobileCompanion] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('phone_mode') === '1'
    } catch (_) {
      return false
    }
  })
  const [pushedDialOrder, setPushedDialOrder] = useState(null)
  const [scanningAdvances, setScanningAdvances] = useState(false)
  const userRef = useRef(user)
  userRef.current = user
  const addToastRef = useRef(addToast)
  addToastRef.current = addToast
  const canSeeFinancials = user?.role === 'admin'
  const location = useLocation()
  const navigate = useNavigate()
  const [allOrders, setAllOrders] = useState([])
  const [backlogDates, setBacklogDates] = useState([])
  const [loading, setLoading] = useState(false)
  const [debugWhere, setDebugWhere] = useState('')
  const lastSearchRef = useRef('')
  const isProgrammaticRef = useRef(false)
  const isCustomerSearchRef = useRef(false)
  const isBacklogSearchRef = useRef(false)
  const searchInputRef = useRef(null)
  const lastFetchedUrlRef = useRef('')
  const lastProcessedUrlQueryRef = useRef('')
  const lastRefreshRef = useRef(0)
  const isClearingRef = useRef(false)
  const isClearingStageRef = useRef(null)
  const fetchAbortRef = useRef(null)
  const fetchSeqRef = useRef(0)
  const lastProcessedStateRef = useRef(null)

  // Abort any in-flight orders fetch on unmount
  useEffect(() => {
    return () => {
      if (fetchAbortRef.current) {
        try { fetchAbortRef.current.abort(); } catch (_) {}
      }
    };
  }, [])
  
  // ⚡ Self-Echo Guard: Prevents double refresh when local tab saves an order
  const recentlySavedOrderIdsRef = useRef(new Map());
  const markOrderSelfSaved = useCallback((orderId, shopifyOrderId) => {
    const now = Date.now();
    if (orderId) recentlySavedOrderIdsRef.current.set(String(orderId), now);
    if (shopifyOrderId) recentlySavedOrderIdsRef.current.set(String(shopifyOrderId), now);
    
    // Prune entries older than 10 seconds
    for (const [key, timestamp] of recentlySavedOrderIdsRef.current.entries()) {
      if (now - timestamp > 10000) {
        recentlySavedOrderIdsRef.current.delete(key);
      }
    }
  }, []);

  const missingCostCount = useMemo(() => {
    return allOrders.filter(o => (o.delivery_status||'').toLowerCase().includes('delivered') && (!o.cost || parseFloat(o.cost) === 0) && (parseInt(o.items_count) > 0)).length
  }, [allOrders])
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(() => parseInt(localStorage.getItem('trace_search_limit')) || 50)
  const [totalCount, setTotalCount] = useState(0)
  const [refreshTrigger, setRefreshTrigger] = useState(0)
  const [globalSearch, setGlobalSearch] = useState(false)

  const hasState = !!(location.state && Object.keys(location.state).length > 0);
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const orderQuery = searchParams.get('order') || searchParams.get('search') || searchParams.get('q');
  const hasQueryOrState = hasState || !!orderQuery;

  const [preset, setPreset] = usePersistentState('command_center_filters_v1_preset', orderQuery ? 'All Time' : (location.state?.preset || 'This Month'), { override: hasQueryOrState })
  const [customStart, setCustomStart] = usePersistentState('command_center_filters_v1_custom_start', location.state?.customStart || '', { override: hasQueryOrState })
  const [customEnd, setCustomEnd] = usePersistentState('command_center_filters_v1_custom_end', location.state?.customEnd || '', { override: hasQueryOrState })
  const [status, setStatus] = usePersistentState('command_center_filters_v1_status', orderQuery ? 'All Statuses' : (location.state?.status || 'Pending'), { override: hasQueryOrState })
  const [keyword, setKeyword] = usePersistentState('command_center_filters_v1_keyword', orderQuery || location.state?.keyword || '', { override: hasQueryOrState })
  const debouncedKeyword = useDebounce(keyword, 400)
  const [sort, setSort] = useState('Default')
  const [sortKey, setSortKey] = useState(() => localStorage.getItem('sort_key') || 'order_date')
  const [sortDir, setSortDir] = useState(() => localStorage.getItem('sort_dir') || 'desc')
  const [sortMode, setSortMode] = useState(() => localStorage.getItem('sort_mode') || 'instant')

  useEffect(() => {
    localStorage.setItem('sort_key', sortKey)
    localStorage.setItem('sort_dir', sortDir)
    localStorage.setItem('sort_mode', sortMode)
  }, [sortKey, sortDir, sortMode])

  const handleHeaderSort = (key) => {
    if (sortKey === key) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc')
    } else {
      setSortKey(key)
      setSortDir('desc')
    }
    setSort('Custom')
    if (sortMode === 'deep') setPage(1)
  }

  const displayedOrders = useMemo(() => {
    let source = allOrders;
    if (!globalSearch && activeStoreId) {
      source = allOrders.filter(o => !o.store_id || Number(o.store_id) === Number(activeStoreId));
    }
    if (sortMode === 'deep') return source;
    return [...source].sort((a, b) => {
      let valA = a[sortKey], valB = b[sortKey];
      
      if (['price', 'cost', 'courier_fee', 'paid_amount', 'postex_weight'].includes(sortKey)) {
        valA = parseFloat(valA) || 0;
        valB = parseFloat(valB) || 0;
      } else if (sortKey === 'profit') {
        valA = (parseFloat(a.price) || 0) - (parseFloat(a.cost) || 0) - (parseFloat(a.courier_fee) || 0);
        valB = (parseFloat(b.price) || 0) - (parseFloat(b.cost) || 0) - (parseFloat(b.courier_fee) || 0);
      } else if (['order_date', 'status_date', 'payment_date', 'created_timestamp'].includes(sortKey)) {
        valA = valA ? new Date(valA).getTime() : 0;
        valB = valB ? new Date(valB).getTime() : 0;
      } else if (sortKey === 'ref_number') {
        valA = parseInt(String(valA || '').replace(/\D/g, ''), 10) || 0;
        valB = parseInt(String(valB || '').replace(/\D/g, ''), 10) || 0;
      } else {
        valA = valA ? String(valA).trim().toLowerCase() : '';
        valB = valB ? String(valB).trim().toLowerCase() : '';
      }

      if (valA < valB) return sortDir === 'asc' ? -1 : 1;
      if (valA > valB) return sortDir === 'asc' ? 1 : -1;
      
      // Fallback tie-breaker to order_date descending
      if (sortKey !== 'order_date') {
        const timeA = a.order_date ? new Date(a.order_date).getTime() : 0;
        const timeB = b.order_date ? new Date(b.order_date).getTime() : 0;
        return timeB - timeA;
      }
      return 0;
    });
  }, [allOrders, sortKey, sortDir, sortMode]);

  const [colFilters, setColFilters] = useState(() => ({
    ...EMPTY_COL_FILTERS,
    ...(location.state?.colFilters || {}),
  }))
  const [csAgent, setCsAgent] = useState(() => location.state?.csAgent || '')
  const debouncedColFilters = useDebounce(colFilters, 500)

  /**
   * Main data fetching function for SearchTool.
   * Fetches orders from the backend with current filters, keyword, pagination, and sorting.
   * Supports overrides for immediate clears/resets.
   */
  const fetchOrders = useCallback(async (options = {}) => {
    const storeId = activeStoreId || parseInt(localStorage.getItem('trace_active_store_id')) || 1;
    if (!storeId) {
      setLoading(false);
      return;
    }

    const wasProgrammatic = options.wasProgrammatic || false;
    const isRefresh = options.isRefresh || false;

    const isGlobal = options.globalSearch !== undefined
      ? options.globalSearch
      : globalSearch;

    if (options.globalSearch !== undefined) {
      setGlobalSearch(options.globalSearch);
    }
    
    // Choose source of values (accept override parameters ONLY when explicitly defined — never let `undefined` wipe filters to All Time)
    const presetVal = options.preset !== undefined ? options.preset : preset;
    const statusVal = options.status !== undefined ? options.status : status;
    const customStartVal = options.customStart !== undefined ? options.customStart : customStart;
    const customEndVal = options.customEnd !== undefined ? options.customEnd : customEnd;
    const keywordVal = options.keyword !== undefined ? options.keyword : keyword;
    const colFiltersVal = options.colFilters !== undefined ? options.colFilters : colFilters;
    const csAgentVal = options.csAgent !== undefined ? options.csAgent : csAgent;
    const pageVal = options.page !== undefined ? options.page : page;

    const queryStatus = statusVal === 'All Statuses' ? '' : statusVal;
    
    // In clear/programmatic mode, force-use keywordVal directly to avoid debounced state delay
    const currentKeyword = (wasProgrammatic || isClearingRef.current || options.clearKeyword) ? keywordVal : debouncedKeyword;
    const kw = currentKeyword ? currentKeyword.trim().replace(/^#/, '') : '';
    
    const dateRange = getDateRange(presetVal, customStartVal, customEndVal);
    const startDate = dateRange?.start ? formatYMD(dateRange.start) : '';
    const endDate = dateRange?.end ? formatYMD(dateRange.end) : '';

    const activeColFilters = (wasProgrammatic || isClearingRef.current || options.clearColFilters || options.colFilters !== undefined) ? colFiltersVal : debouncedColFilters;
    const colFilterParams = Object.entries(activeColFilters || {})
      .filter(([_, v]) => v && String(v).trim())
      .map(([k, v]) => `&${k}=${encodeURIComponent(String(v).trim())}`)
      .join('');
    const csAgentParam = csAgentVal && String(csAgentVal).trim()
      ? `&cs_agent=${encodeURIComponent(String(csAgentVal).trim())}`
      : '';

    const backendSortMap = {
      'ref_number': 'ref_number',
      'order_date': 'order_date',
      'customer_name': 'customer_name',
      'phone': 'phone',
      'address': 'address',
      'city': 'city',
      'tracking_number': 'tracking_number',
      'courier': 'courier',
      'courier_status': 'courier_status',
      'delivery_status': 'delivery_status',
      'payment_status': 'payment_status',
      'paid_amount': 'paid_amount',
      'price': 'price',
      'cost': 'cost',
      'courier_fee': 'courier_fee',
      'profit': 'profit',
      'order_source': 'order_source',
      'status_date': 'status_date',
      'payment_ref': 'payment_ref',
      'payment_date': 'payment_date',
      'postex_weight': 'postex_weight',
      'notes': 'notes',
      'created_timestamp': 'created_timestamp'
    };
    const sCol = backendSortMap[sortKey] || 'created_timestamp';

    const globalSearchParam = isGlobal ? '&global_search=true' : '';
    const urlWithoutTimestamp = `/api/orders?store_id=${storeId}&limit=${limit}&page=${pageVal}&status=${encodeURIComponent(queryStatus||'')}&search=${encodeURIComponent(kw)}&start_date=${startDate}&end_date=${endDate}&sort=${sCol}&sort_dir=${sortDir}${colFilterParams}${csAgentParam}${globalSearchParam}`;

    if (!isRefresh && !wasProgrammatic && urlWithoutTimestamp === lastFetchedUrlRef.current) {
      console.log('📡 [SearchTool] Skipping redundant fetch for URL:', urlWithoutTimestamp);
      setLoading(false);
      return;
    }

    lastFetchedUrlRef.current = urlWithoutTimestamp;

    // Cancel any older in-flight fetch so slow/stale responses can NEVER overwrite fresh filters
    if (fetchAbortRef.current) {
      try { fetchAbortRef.current.abort(); } catch (_) {}
    }
    const abortController = new AbortController();
    fetchAbortRef.current = abortController;
    const reqSeq = ++fetchSeqRef.current;

    // ⚡ Silent Refresh: If data is already displayed, keep existing rows visible (no full-table loading unmount)
    const isSilent = allOrders.length > 0 && !options.forceHardLoad;
    if (!isSilent) {
      setLoading(true);
    }

    const currentScrollY = window.scrollY;
    const tableWrapper = document.querySelector('.table-wrapper');
    const currentScrollLeft = tableWrapper ? tableWrapper.scrollLeft : 0;

    const url = `/api/orders?store_id=${storeId}&limit=${limit}&page=${pageVal}&status=${encodeURIComponent(queryStatus||'')}&search=${encodeURIComponent(kw)}&start_date=${startDate}&end_date=${endDate}&sort=${sCol}&sort_dir=${sortDir}${colFilterParams}${csAgentParam}${globalSearchParam}&t=${Date.now()}`;

    console.log('📡 [SearchTool] fetchOrders executing query. isRefresh:', isRefresh, 'wasProgrammatic:', wasProgrammatic, 'keyword:', kw, 'isSilent:', isSilent);
    
    try {
      const authToken = token || localStorage.getItem('trace_token') || localStorage.getItem('token') || '';
      const res = await fetch(url, {
        signal: abortController.signal,
        headers: {
          'Authorization': `Bearer ${authToken}`
        }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();

      // Ignore stale response if a newer request has been issued since this one started
      if (reqSeq !== fetchSeqRef.current) return;

      setAllOrders(data.orders || []);
      setTotalCount(data.total || 0);
      setDebugWhere(data.debugWhere || '');

      // Preserve window scroll & table horizontal scroll position seamlessly
      requestAnimationFrame(() => {
        window.scrollTo(0, currentScrollY);
        const tw = document.querySelector('.table-wrapper');
        if (tw) tw.scrollLeft = currentScrollLeft;
      });
      
      if (isClearingRef.current) {
        console.log('🧹 [SearchTool] Clear fetch complete. Resetting clear flags.');
        isClearingRef.current = false;
        isClearingStageRef.current = null;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || reqSeq !== fetchSeqRef.current) {
        return;
      }
      if (isClearingRef.current) {
        isClearingRef.current = false;
        isClearingStageRef.current = null;
      }
      console.error('❌ [SearchTool] fetchOrders error:', err.message);
    } finally {
      if (reqSeq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    activeStoreId, status, debouncedKeyword, preset, customStart, customEnd, colFilters, debouncedColFilters, csAgent,
    sortKey, sortDir, limit, page, setAllOrders, setTotalCount, setDebugWhere, setLoading, addToast, keyword, token
  ]);

  const runSearch = useCallback(() => {
    setPage(1);
    fetchOrders({ isRefresh: true, wasProgrammatic: true });
  }, [fetchOrders]);

  const fetchBacklogDates = useCallback(async () => {
    if (!activeStoreId) return;
    try {
      const res = await fetch(`/api/orders/backlog-dates?store_id=${activeStoreId}&t=${Date.now()}`, {
        headers: { 'Authorization': `Bearer ${token || localStorage.getItem('trace_token') || ''}` }
      });
      if (res.ok) {
        const data = await res.json();
        setBacklogDates(data.dates || []);
      }
    } catch (e) {
      console.error('Failed to fetch backlog dates:', e);
    }
  }, [activeStoreId, token]);


  // ─── Route Persistence ───────────────────────────────────────────
  const { registerModule, unregisterModule, persistModuleState, getModuleState } = useRoutePersistence()
  const pendingScrollRestoreRef = useRef(null)
  const ignoreFilterChangesRef = useRef(true)

  const saveState = useCallback(() => {
    const scrollY = window.scrollY || 0
    const tableWrapper = document.querySelector('.table-wrapper')
    const scrollLeft = tableWrapper ? tableWrapper.scrollLeft : 0

    persistModuleState('CommandCenter', {
      preset,
      customStart,
      customEnd,
      status,
      keyword,
      colFilters,
      page,
      sort,
      sortKey,
      sortDir,
      sortMode,
      activeRowId,
      scrollY,
      scrollLeft
    })
  }, [persistModuleState, preset, customStart, customEnd, status, keyword, colFilters, page, sort, sortKey, sortDir, sortMode, activeRowId])

  const restoreState = useCallback(() => {
    // If location.state is present or URL search parameters exist, skip restoring CommandCenter's cached state.
    const queryParams = new URLSearchParams(location.search)
    const hasQueryParams = queryParams.has('order') || queryParams.has('search')
    if ((location.state && Object.keys(location.state).length > 0) || hasQueryParams) {
      ignoreFilterChangesRef.current = false
      return
    }
    const state = getModuleState('CommandCenter')
    if (state) {
      if (state.preset !== undefined) setPreset(state.preset)
      if (state.customStart !== undefined) setCustomStart(state.customStart)
      if (state.customEnd !== undefined) setCustomEnd(state.customEnd)
      if (state.status !== undefined) setStatus(state.status)
      if (state.keyword !== undefined) setKeyword(state.keyword)
      if (state.colFilters !== undefined) setColFilters(state.colFilters)
      if (state.page !== undefined) setPage(state.page)
      if (state.sort !== undefined) setSort(state.sort)
      if (state.sortKey !== undefined) setSortKey(state.sortKey)
      if (state.sortDir !== undefined) setSortDir(state.sortDir)
      if (state.sortMode !== undefined) setSortMode(state.sortMode)
      if (state.activeRowId !== undefined) setActiveRowId(state.activeRowId)

      pendingScrollRestoreRef.current = {
        scrollY: state.scrollY || 0,
        scrollLeft: state.scrollLeft || 0
      }
    }
  }, [getModuleState, location.state, location.search])

  // Register callbacks on mount/state updates
  useEffect(() => {
    registerModule('CommandCenter', { saveState, restoreState })
    return () => unregisterModule('CommandCenter')
  }, [registerModule, unregisterModule, saveState, restoreState])

  // Handle order/search query parameter updates dynamically
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const orderParam = params.get('order') || params.get('search') || params.get('q');
    if (orderParam) {
      setKeyword(orderParam);
      setStatus('All Statuses');
      setPreset('All Time');
    }
  }, [location.search, setKeyword, setStatus, setPreset]);

  // Hydrate state from cache exactly once on initial mount
  useEffect(() => {
    restoreState()
  }, [])

  // Auto-collapse sidebar on mount and restore on unmount
  useEffect(() => {
    const originalCollapsed = localStorage.getItem('sidebar_collapsed') === 'true'
    setSidebarCollapsed(true)
    return () => {
      setSidebarCollapsed(originalCollapsed)
    }
  }, [setSidebarCollapsed])

  // Save state immediately prior to browser reload / tab teardown
  useEffect(() => {
    const handleBeforeUnload = () => {
      saveState();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [saveState]);

  // Restore scroll positions once data loading is complete and component is rendered
  useEffect(() => {
    if (!loading) {
      ignoreFilterChangesRef.current = false

      if (pendingScrollRestoreRef.current) {
        const { scrollY, scrollLeft } = pendingScrollRestoreRef.current
        const timer = setTimeout(() => {
          window.scrollTo(0, scrollY)
          const tableWrapper = document.querySelector('.table-wrapper')
          if (tableWrapper) {
            tableWrapper.scrollLeft = scrollLeft
          }
        }, 50)
        pendingScrollRestoreRef.current = null
        return () => clearTimeout(timer)
      }
    }
  }, [loading])

  // Note: Manual row selection & double-click copy must NOT trigger auto-scroll (preserves viewport & cursor alignment)
  // Deep-link initial scroll is safely handled once on hydration via pendingScrollRestoreRef


  // Listen for global copy events to auto-set activeRowId
  useEffect(() => {
    const handleSelectActiveRow = (e) => {
      if (e.detail && e.detail.orderId) {
        const parsedId = isNaN(Number(e.detail.orderId)) ? e.detail.orderId : Number(e.detail.orderId);
        setActiveRowId(parsedId);
      }
    };
    window.addEventListener('select-active-order-row', handleSelectActiveRow);
    return () => window.removeEventListener('select-active-order-row', handleSelectActiveRow);
  }, []);

  // Reset page to 1 when filters change, but skip during initial cache restoration
  useEffect(() => {
    if (ignoreFilterChangesRef.current) return
    setPage(1)
  }, [debouncedKeyword, debouncedColFilters, status, preset, customStart, customEnd])
  const [compactMode, setCompactMode] = useState(() => localStorage.getItem('search_compact') === 'true')
  const [showKPIs, setShowKPIs] = useState(() => localStorage.getItem('search_show_kpis') !== 'false')
  const toggleKPIs = () => setShowKPIs(prev => {
    localStorage.setItem('search_show_kpis', !prev)
    return !prev
  })
  const [bookingId, setBookingId] = useState(null)
  const [statusUpdatingId, setStatusUpdatingId] = useState(null)
  const [selectedIds, setSelectedIds] = useState([])

  const {
    editingOrder, setEditingOrder,
    editorLoading,
    isCityValid,
    fetchOrderDetails,
    customerHistoryPhone, setCustomerHistoryPhone,
    showWAQueue, setShowWAQueue,
    waQueueIndex, setWAQueueIndex,
    waQueueTemplate, setWAQueueTemplate,
    waTemplates,
    historyOrder, setHistoryOrder,
    showNameDialog, setShowNameDialog,
    nameSettings, setNameSettings,
    saveNameSettings,
    showColPicker, setShowColPicker,
    showSaveDialog, setShowSaveDialog,
    viewName, setViewName,
    isViewLocked, setIsViewLocked,
    showAgingConfig, setShowAgingConfig,
  } = useCommandCenterModals()

  const [copyMultiProductCard, setCopyMultiProductCard] = useState(true)

  const {
    bulkActionLoading,
    confirmDialog, setConfirmDialog,
    handleBulkUpdateStatus,
    handleBulkConfirm,
    handleBulkRevert,
    handleBulkSyncCourier,
    handleBulkSyncStatus,
    handleExportTracking,
    handleBulkBookPostEx,
    handleBulkBookInstaworld,
    handleBulkCancel,
    handleSelectAllMatching,
  } = useCommandCenterBulkActions({
    allOrders,
    setAllOrders,
    selectedIds,
    setSelectedIds,
    runSearch,
    preset,
    customStart,
    customEnd,
    status,
    keyword,
    colFilters,
    activeStoreId,
    fetchBacklogDates,
    onOpenBookingModal: ({ courier, orders }) => setBookingModalState({ show: true, courier, orders }),
  })

  const handleConfirmOrder = useCallback(async (orderId) => {
    markOrderSelfSaved(orderId);
    const order = allOrders.find(o => o.id === orderId)
    if (order && (!order.cost || parseFloat(order.cost) <= 0)) {
      addToast('🛑 Zero Cost Block: Heal cost before confirming', 'error')
      return
    }
    const previousOrders = [...allOrders];
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: 'Confirmed' } : o))
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${apiUrl}/api/orders/${orderId}/confirm`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        if (data.tags !== undefined) {
          setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: 'Confirmed', tags: data.tags } : o))
        }
        addToast(
          data.shopifyTagSynced
            ? '✅ Order Confirmed & "Ready to Book" tagged on Shopify!'
            : (data.shopifyTagError ? `✅ Confirmed in ERP (⚠️ Shopify tag failed: ${data.shopifyTagError})` : '✅ Order Confirmed!'),
          data.shopifyTagError ? 'warning' : 'success'
        )
        fetchBacklogDates();
      } else {
        throw new Error(data.error || 'Server rejected confirmation')
      }
    } catch (err) {
      setAllOrders(previousOrders)
      addToast(err?.message || 'Network error / Failed to confirm order', 'error')
    }
  }, [allOrders, addToast, fetchBacklogDates, markOrderSelfSaved])

  const handleRevertConfirm = useCallback(async (orderId) => {
    markOrderSelfSaved(orderId);
    const previousOrders = [...allOrders];
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: 'Pending' } : o))
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${apiUrl}/api/orders/${orderId}/revert-confirm`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        if (data.tags !== undefined) {
          setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: 'Pending', tags: data.tags } : o))
        }
        addToast(
          data.shopifyTagSynced
            ? '↩️ Reverted to Pending & "Ready to Book" removed from Shopify'
            : (data.shopifyTagError ? `↩️ Reverted in ERP (⚠️ Shopify tag remove failed: ${data.shopifyTagError})` : '↩️ Order reverted to Pending'),
          data.shopifyTagError ? 'warning' : 'info'
        )
        fetchBacklogDates();
      } else {
        throw new Error(data.error || 'Server rejected revert')
      }
    } catch (err) {
      setAllOrders(previousOrders)
      addToast(err?.message || 'Network error / Failed to revert order', 'error')
    }
  }, [allOrders, addToast, fetchBacklogDates, markOrderSelfSaved])

  const handleUpdateNotes = useCallback(async (orderId, notes) => {
    markOrderSelfSaved(orderId);
    const previousOrders = [...allOrders];
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, notes } : o))
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${apiUrl}/api/orders/${orderId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes })
      })
      if (res.ok) {
        addToast('📝 Notes synced to Shopify', 'success')
      } else {
        throw new Error('Server rejected note sync')
      }
    } catch {
      setAllOrders(previousOrders)
      addToast('Sync error / Failed to update notes', 'error')
    }
  }, [allOrders, addToast, markOrderSelfSaved])

  const handleUpdateAddress = useCallback(async (orderId, address) => {
    markOrderSelfSaved(orderId);
    const previousOrders = [...allOrders];
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, address } : o))
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${apiUrl}/api/orders/${orderId}/address`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address })
      })
      if (res.ok) {
        addToast('🏠 Address synced to Shopify', 'success')
      } else {
        throw new Error('Server rejected address sync')
      }
    } catch {
      setAllOrders(previousOrders)
      addToast('Sync error / Failed to update address', 'error')
    }
  }, [allOrders, addToast, markOrderSelfSaved])

  const handleManualStatusChange = useCallback(async (orderId, newStatus) => {
    if (!newStatus) return
    markOrderSelfSaved(orderId);
    const previousOrders = [...allOrders];
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: newStatus } : o))
    setStatusUpdatingId(orderId)
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${apiUrl}/api/orders/${orderId}/erp-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ erp_status: newStatus })
      })
      const data = await res.json()
      if (!res.ok) {
        if (res.status === 409 && data.protected) {
          if (confirm(`${data.error}\n\nDo you want to FORCE this change? (Admin Only)`)) {
            const forceRes = await fetch(`${apiUrl}/api/orders/${orderId}/erp-status`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ erp_status: newStatus, force: true })
            })
            if (!forceRes.ok) throw new Error((await forceRes.json()).error)
            addToast('Status updated successfully (Forced)', 'success')
            fetchBacklogDates();
          } else {
            setAllOrders(previousOrders)
          }
        } else {
          throw new Error(data.error || 'Failed to update status')
        }
      } else {
        addToast(`ERP Status updated to ${newStatus}`, 'success')
        fetchBacklogDates();
      }
    } catch (err) {
      setAllOrders(previousOrders)
      addToast(err.message, 'error')
    } finally {
      setStatusUpdatingId(null)
    }
  }, [allOrders, addToast, fetchBacklogDates])

  const handleCancelBooking = useCallback(async (orderId) => {
    const order = allOrders.find(o => o.id === orderId)
    setConfirmDialog({
      isOpen: true,
      icon: '🛑',
      variant: 'danger',
      confirmText: 'Confirm Cancel Booking',
      title: `Cancel Booking — ${order?.ref_number || `#${orderId}`}`,
      message: 'This will cancel the parcel in the courier portal, unfulfill on Shopify, restore inventory, and keep the order Confirmed ("Ready to Book") for re-booking.',
      details: order ? [
        { label: 'Customer', value: order.customer_name || '—' },
        { label: 'Courier & CN', value: `${order.courier || '—'} · ${order.tracking_number || '—'}` },
        { label: 'City', value: order.city || '—' },
      ] : [],
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }))
        const previousOrders = [...allOrders];
        setAllOrders(prev => prev.map(o => {
          if (o.id !== orderId) return o;
          const tagList = String(o.tags || '').split(',').map(t => t.trim()).filter(Boolean);
          if (!tagList.some(t => t.toLowerCase() === 'ready to book')) tagList.push('Ready to Book');
          return { ...o, tracking_number: null, courier: null, courier_status: null, delivery_status: 'Confirmed', tags: tagList.join(', ') };
        }))
        setBookingId(orderId)
        try {
          const apiUrl = import.meta.env.VITE_API_URL || '';
          const res = await fetch(`${apiUrl}/api/orders/${orderId}/cancel-booking`, { method: 'POST' })
          const data = await res.json()
          if (data.success) {
            if (data.tags !== undefined) {
              setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, delivery_status: 'Confirmed', tags: data.tags } : o));
            }
            const parts = ['✅ Booking Cancelled — Kept Confirmed (Ready to Book)'];
            if (data.shopifyFulfillmentCancelled) parts.push('Shopify Unfulfilled');
            if (data.shopifyTagSynced) parts.push('Ready to Book Kept');
            if (data.fifoRestored) parts.push('Stock Restored');
            addToast(parts.join(' · '), 'info')
            fetchBacklogDates();
          } else {
            throw new Error(data.error || 'Courier rejected cancellation')
          }
        } catch (err) {
          setAllOrders(previousOrders)
          addToast(`❌ Cancel Failed: ${err.message}`, 'error')
        } finally {
          setBookingId(null)
        }
      }
    })
  }, [allOrders, addToast, fetchBacklogDates, setConfirmDialog])

  const handleForceResync = useCallback(async (orderId) => {
    setBookingId(orderId)
    try {
      const token = localStorage.getItem('trace_token');
      const res = await fetch(`/api/orders/${orderId}/resync`, { 
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        try {
          const orderRes = await fetch(`/api/orders/${orderId}/details`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          if (orderRes.ok) {
            const updatedOrder = await orderRes.json();
            setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, ...updatedOrder } : o));
          }
        } catch (fetchErr) {
          console.warn('Silent refetch failed, relying on SSE:', fetchErr.message);
        }
        addToast('✅ Order synced successfully from Shopify', 'success')
      } else {
        throw new Error(data.error || 'Failed to resync order')
      }
    } catch (err) {
      addToast(`❌ Resync Failed: ${err.message}`, 'error')
    } finally {
      setBookingId(null)
    }
  }, [addToast])

  const handleBookInstaworld = useCallback(async (orderId, accountType = 'primary') => {
    const order = allOrders.find(o => o.id === orderId)
    if (!order) return
    if (!order.cost || parseFloat(order.cost) <= 0) {
      addToast('🛑 Zero Cost Block: Heal cost before booking', 'error')
      return
    }
    setBookingModalState({ show: true, courier: `insta:${accountType}`, orders: [order] })
  }, [allOrders, addToast])

  const handleBookPostEx = useCallback(async (orderId) => {
    const order = allOrders.find(o => o.id === orderId)
    if (!order) return
    if (!order.cost || parseFloat(order.cost) <= 0) {
      addToast('🛑 Zero Cost Block: Heal cost before booking', 'error')
      return
    }
    setBookingModalState({ show: true, courier: 'PostEx', orders: [order] })
  }, [allOrders, addToast])

  const toggleCompact = () => {
    setCompactMode(prev => {
      localStorage.setItem('search_compact', !prev)
      return !prev
    })
  }

  const handleStartWAQueue = () => {
    if (selectedIds.length === 0) return;
    setWAQueueIndex(0);
    setShowWAQueue(true);
  }

  // Helper to copy product image to system Clipboard as PNG blob (CORS-safe + proxy fallback)
  const copyImageToClipboard = async (imageUrl) => {
    if (!imageUrl) return false;
    const objectUrls = [];
    try {
      const img = await loadCanvasImageSafe(imageUrl, objectUrls);
      if (!img || !img.naturalWidth) return false;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (blob && navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return true;
      }
      return false;
    } catch (err) {
      console.warn('Clipboard image copy failed:', err);
      return false;
    } finally {
      objectUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
    }
  };

  const sendNextWA = async () => {
    const orderId = selectedIds[waQueueIndex];
    let o = allOrders.find(item => item.id === orderId);
    if (!o) return;

    const name = formatCustomerName(o.customer_name);
    const ref = o.ref_number || o.shopify_order_id;
    const price = Math.round(parseFloat(o.price)||0);
    const courier = o.courier || 'our courier';
    const tracking = o.tracking_number || '';
    const waPhone = o.phone.replace(/\D/g,'').replace(/^0/,'92');

    if (waQueueTemplate === 'send_images') {
      addToast(`⏳ Sending product images to ${name}...`, 'info');
      fetch('/api/whatsapp/send-order-images', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('trace_token') || localStorage.getItem('token') || ''}`
        },
        body: JSON.stringify({ orderId: o.id, phone: o.phone })
      })
      .then(async (res) => {
        const data = await res.json();
        if (res.ok && data.success) {
          addToast(`✅ Images sent to ${name}! (Sent ${data.sentCount} items)`, 'success');
        } else {
          addToast(`❌ Failed to send images to ${name}: ${data.error || 'Unknown error'}`, 'error');
        }
      })
      .catch((err) => {
        addToast(`❌ Failed to send images to ${name}: ${err.message || err}`, 'error');
      });
    } else {
      const template = waTemplates.find(t => t.id === parseInt(waQueueTemplate));
      let msg = "";
      
      if (template) {
        msg = template.content
          .replace(/\[Name\]/g, name)
          .replace(/\[OrderID\]/g, ref)
          .replace(/\[Price\]/g, price)
          .replace(/\[Courier\]/g, courier)
          .replace(/\[Tracking\]/g, tracking)
          .replace(/\[Address\]/g, o.address || 'N/A')
          .replace(/\[City\]/g, o.city || 'N/A')
          .replace(/\[Phone\]/g, o.phone || 'N/A')
          .replace(/\[Products\]/g, o.product_titles || 'N/A')
          .replace(/\[RefNumber\]/g, o.ref_number || 'N/A')
          .replace(/\[ItemsCount\]/g, o.items_count || '0');
        
        const trackingSlug = o.tracking_slug || 'tr_mock_slug';
        const trackingLink = `${window.location.origin}/track/${trackingSlug}`;

        let courierLink = 'N/A';
        if (tracking && tracking !== 'N/A') {
          const courierLower = (courier || '').toLowerCase();
          if (courierLower.includes('postex')) {
            courierLink = `https://postex.pk/tracking?cn=${tracking}`;
          } else {
            courierLink = `https://insta-app-be.instaworld.pk/logistics/orderTracking/?tracking_number=${tracking}`;
          }
        }

        msg = msg
          .replace(/\[Link\]/g, trackingLink)
          .replace(/\[TraceLink\]/g, trackingLink)
          .replace(/\[CourierLink\]/g, courierLink);
      }

      // Check if line items are parsed or need image resolution
      let parsedItems = [];
      try {
        parsedItems = Array.isArray(o.line_items) ? o.line_items : JSON.parse(o.line_items || '[]');
      } catch (e) {}

      const hasImages = parsedItems.length > 0 && parsedItems.every(it => it.image_url || it.image || it.src || it.variant_image_url);

      // Fallback: If no images or items are cached locally, resolve them from the backend via Shopify GraphQL + DB catalog
      if (!parsedItems || parsedItems.length === 0 || !hasImages) {
        try {
          const res = await fetch(`/api/orders/${o.id}/details`, {
            headers: {
              'Authorization': `Bearer ${localStorage.getItem('trace_token') || localStorage.getItem('token') || ''}`
            }
          });
          if (res.ok) {
            const freshOrder = await res.json();
            const freshItems = Array.isArray(freshOrder.line_items)
              ? freshOrder.line_items
              : (typeof freshOrder.line_items === 'string' ? JSON.parse(freshOrder.line_items || '[]') : []);
            o = { ...o, ...freshOrder, line_items: freshItems, line_items_parsed: freshItems };
            parsedItems = freshItems;
          }
        } catch (err) {
          console.warn('Failed to resolve fresh order details:', err);
        }
      }

      // 📸 Multi-Product Visual Card Auto-Copy
      let cardCopied = false;
      if (copyMultiProductCard) {
        try {
          cardCopied = await copyOrderPhotoCard(o, {
            showToast: false,
            storeName: o.store_name || 'TRACE PK'
          });
        } catch (cardErr) {
          console.warn('Failed to copy multi-product card:', cardErr);
        }
      }

      if (cardCopied) {
        addToast(`📋 All-Products Summary Card copied to Clipboard! Press Enter then Cmd+V in WhatsApp`, 'success');
      } else {
        // Fallback: copy first single image if available
        let imageUrls = parsedItems.map(i => i.image_url || i.image || i.src).filter(Boolean);
        if (imageUrls.length > 0) {
          const copied = await copyImageToClipboard(imageUrls[0]);
          if (copied) {
            addToast(`📋 Product image copied to Clipboard! Press Enter then Cmd+V in WhatsApp`, 'info');
          }
        }
      }

      // 📱 Open WhatsApp (Web or Desktop depending on user setting)
      const useWaWeb = localStorage.getItem('trace_use_wa_web') === 'true';
      const waBase = useWaWeb ? 'https://web.whatsapp.com/send' : 'whatsapp://send';
      const waLink = `${waBase}?phone=${waPhone}&text=${encodeURIComponent(msg)}`;
      window.open(waLink, '_blank');
    }

    if (waQueueIndex < selectedIds.length - 1) {
      setWAQueueIndex(prev => prev + 1);
    } else {
      addToast('🎉 WhatsApp Queue Complete!', 'success');
      setShowWAQueue(false);
      setSelectedIds([]);
    }
  }



  const formatCustomerName = (name) => {
    if (!name) return '—'
    let n = name.trim()
    
    // 1. Strip words
    const strip = nameSettings.stripWords.split(',').map(s => s.trim()).filter(Boolean)
    strip.forEach(s => {
      const reg = new RegExp(`\\b${s}\\b`, 'gi')
      n = n.replace(reg, '')
    })

    // 2. Clean extra spaces
    let words = n.split(/\s+/).filter(Boolean)
    
    // 3. Deduplicate (e.g. "John Doe John Doe")
    if (words.length >= 4 && words.length % 2 === 0) {
      const mid = words.length / 2
      const firstHalf = words.slice(0, mid).join(' ').toLowerCase()
      const secondHalf = words.slice(mid).join(' ').toLowerCase()
      if (firstHalf === secondHalf) words = words.slice(0, mid)
    }

    // 4. Shorten to max 2 words
    if (nameSettings.shorten && words.length > 2) {
      words = words.slice(0, 2)
    }

    return words.join(' ') || '—'
  }

  // ─── Aging Logic ─────────────────────────
  const [agingConfig, setAgingConfig] = useState(() => {
    const saved = localStorage.getItem('trace_aging_config')
    return saved ? JSON.parse(saved) : { criticalLevel: 8, span: 1 }
  })
  const [syncProgress, setSyncProgress] = useState(null) // { current, total, message }
  const [bulkFailureReport, setBulkFailureReport] = useState(null) // { actionType, success, failed, failedOrders }
  const [activeAgingBucket, setActiveAgingBucket] = useState(null)

  const handleSelectAgingBucket = useCallback((bucketLabel) => {
    if (bucketLabel) {
      isBacklogSearchRef.current = true;
      const emptyColFilters = {
        ref_number: '', customer_name: '', city: '', phone: '', status: '', courier: '', tracking_number: '', notes: ''
      };

      // Set React states
      setStatus('Pending');
      setKeyword('');
      setPreset('All Time');
      setCustomStart('');
      setCustomEnd('');
      setColFilters(emptyColFilters);
      setActiveAgingBucket(bucketLabel);
      setGlobalSearch(false);
      setPage(1);

      // Trigger immediate fetch bypassing debounced state updates delay
      fetchOrders({
        preset: 'All Time',
        status: 'Pending',
        customStart: '',
        customEnd: '',
        keyword: '',
        colFilters: emptyColFilters,
        globalSearch: false,
        isRefresh: true,
        wasProgrammatic: true,
        clearKeyword: true,
        clearColFilters: true
      });

      setTimeout(() => {
        isBacklogSearchRef.current = false;
        console.log('📡 [SearchTool] Resetting isBacklogSearchRef after stabilization');
      }, 600);
    } else {
      setActiveAgingBucket(null);
    }
  }, [setStatus, setKeyword, setPreset, setCustomStart, setCustomEnd, setColFilters, setActiveAgingBucket, setGlobalSearch, fetchOrders]);



  const getAgingBuckets = () => {
    const { criticalLevel, span } = agingConfig
    const buckets = [{ label: 'Day 0', min: 0, max: 0 }]
    
    for (let i = 1; i < criticalLevel; i += span) {
      const max = Math.min(i + span - 1, criticalLevel - 1)
      buckets.push({ 
        label: i === max ? `Day ${i}` : `Day ${i}-${max}`, 
        min: i, 
        max: max 
      })
    }
    buckets.push({ label: `Day ${criticalLevel}+`, min: criticalLevel, max: 9999 })
    return buckets
  }

  const agingBuckets = useMemo(() => getAgingBuckets(), [agingConfig])
  const [showAgingBar, setShowAgingBar] = useState(() => localStorage.getItem('trace_show_aging') !== 'false')

  const toggleAgingBar = () => {
    setShowAgingBar(prev => {
      localStorage.setItem('trace_show_aging', !prev)
      return !prev
    })
  }

  /**
   * Resets all search filters in the Command Center.
   * Clears custom dates, sets date preset to 'All Time', resets delivery status,
   * empties column-specific search inputs, and resets selected aging backlog buckets.
   * This provides a clean slate before executing search transitions.
   */
  const clearAllFilters = useCallback(() => {
    setPreset('All Time');
    setStatus('All Statuses');
    setCustomStart('');
    setCustomEnd('');
    setColFilters({
      ref_number: '', customer_name: '', city: '', phone: '', status: '', courier: '', tracking_number: '', notes: ''
    });
    setActiveAgingBucket(null);
    setGlobalSearch(false);
  }, []);

  /**
   * Clears all filters and search keyword immediately, and triggers
   * a direct, immediate API call with default unfiltered parameters.
   */
  const handleClear = useCallback(() => {
    isClearingRef.current = true;

    // Clear all filters state immediately
    setPreset('All Time');
    setStatus('All Statuses');
    setCustomStart('');
    setCustomEnd('');
    setColFilters({ ...EMPTY_COL_FILTERS });
    setCsAgent('');
    setActiveAgingBucket(null);
    setKeyword('');
    setPage(1);
    setGlobalSearch(false);

    addToast('Filters cleared', 'info');

    // Trigger direct, immediate API call with cleared filters bypassing React state updates delay
    fetchOrders({
      preset: 'All Time',
      status: 'All Statuses',
      customStart: '',
      customEnd: '',
      keyword: '',
      colFilters: { ...EMPTY_COL_FILTERS },
      csAgent: '',
      page: 1,
      isRefresh: true,
      wasProgrammatic: true,
      clearKeyword: true,
      clearColFilters: true,
      globalSearch: false
    });
  }, [fetchOrders, addToast]);

  // Reset Command Center to default fresh mode (This Month + Pending) whenever Sidebar Command Center button is clicked
  const lastResetTsRef = useRef(null);
  useEffect(() => {
    const resetTs = location.state?.resetToDefault;
    if (!resetTs || resetTs === lastResetTsRef.current) return;
    lastResetTsRef.current = resetTs;
    isClearingRef.current = true;

    const emptyColFilters = { ...EMPTY_COL_FILTERS };
    setPreset('This Month');
    setStatus('Pending');
    setCustomStart('');
    setCustomEnd('');
    setColFilters(emptyColFilters);
    setCsAgent('');
    setActiveAgingBucket(null);
    setKeyword('');
    setPage(1);
    setGlobalSearch(false);
    setSelectedIds([]);

    fetchOrders({
      preset: 'This Month',
      status: 'Pending',
      customStart: '',
      customEnd: '',
      keyword: '',
      colFilters: emptyColFilters,
      csAgent: '',
      page: 1,
      isRefresh: true,
      wasProgrammatic: true,
      clearKeyword: true,
      clearColFilters: true,
      globalSearch: false
    });

    // Clear resetToDefault from router state so subsequent renders/refreshes don't re-trigger it
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state?.resetToDefault, location.pathname, navigate, fetchOrders, setPreset, setStatus, setCustomStart, setCustomEnd, setKeyword]);

  /**
   * Triggers a programmatic search for a customer's orders using their phone or email.
   * To ensure the search input is properly synchronized and React receives the update
   * as an active input event, this function:
   * 1. Programmatically focuses the search input via `searchInputRef`.
   * 2. Sets the input value using the browser's native HTMLInputElement prototype setter,
   *    bypassing React's virtual DOM interceptor.
   * 3. Dispatches a native 'input' event to trigger React's internal `onChange` handler.
   * 4. Updates the page to 1, sets the programmatic search flag, and triggers an imperative search.
   *
   * @param {string} newKeyword - Customer search keyword (phone number or email).
   */
  const triggerCustomerOrdersSearch = useCallback((newKeyword) => {
    if (!newKeyword) return;
    console.log('📡 [SearchTool] Navigating to customer search for keyword:', newKeyword);
    navigate(`/search?q=${encodeURIComponent(newKeyword)}`);
  }, [navigate]);

  const isBacklogOrder = (o) => {
    const status = (o.delivery_status || '').toLowerCase()
    const hasTracking = !!o.tracking_number && o.tracking_number !== '—' && String(o.tracking_number).length > 3
    const hasCourier = !!o.courier && o.courier !== '—'
    
    // Statuses that imply it's NOT in the warehouse anymore
    const isOut = status.includes('booked') || 
                  status.includes('picked') || 
                  status.includes('transit') || 
                  status.includes('attempt') || 
                  status.includes('delivered') || 
                  status.includes('return') ||
                  status.includes('cancel') ||
                  status.includes('warehouse') ||
                  status.includes('available')

    // It's ONLY a backlog if it's Pending AND has no tracking/courier AND isn't already "Out"
    return status.includes('pending') && !hasTracking && !hasCourier && !isOut
  }

  const agingCounts = useMemo(() => {
    const counts = {}
    const todayVal = new Date(); todayVal.setHours(0,0,0,0)
    backlogDates.forEach(dateStr => {
      const d = new Date(dateStr); d.setHours(0,0,0,0)
      const diff = Math.floor((todayVal - d) / 86400000)
      const b = agingBuckets.find(bucket => diff >= bucket.min && diff <= bucket.max)
      if (b) counts[b.label] = (counts[b.label] || 0) + 1
    })
    return counts
  }, [backlogDates, agingBuckets])

  // ─── Drag & Drop Columns ─────────────────
  const DEFAULT_COLS = [
    { id: 'ref_number', label: 'Ref # / Date' },
    { id: 'customer_name', label: 'Customer' },
    { id: 'tags', label: 'Shopify Tags' },
    { id: 'phone', label: 'Phone' },
    { id: 'address', label: 'Shipping Address' },
    { id: 'city', label: 'City' },
    { id: 'items', label: 'Line Items' },
    { id: 'tracking_number', label: 'Tracking # / Courier' },
    { id: 'courier_status', label: 'Courier Status' },
    { id: 'delivery_status', label: 'ERP Status' },
    { id: 'payment_status', label: 'Payment' },
    { id: 'paid_amount', label: 'Amount Paid' },
    { id: 'price', label: 'Price' },
    { id: 'cost', label: 'Cost' },
    { id: 'courier_fee', label: 'Courier Expense' },
    { id: 'profit', label: 'Profit' },
    { id: 'order_source', label: 'Source' },
    { id: 'status_date', label: 'Last Update' },
    { id: 'payment_ref', label: 'Expense CPR Ref' },
    { id: 'payment_date', label: 'Payment Date' },
    { id: 'postex_weight', label: 'Weight (kg)' },
    { id: 'edit', label: 'Action' },
    { id: 'notes', label: 'Shopify Note' }
  ]
  const [cols, setCols] = useState(() => {
    const saved = localStorage.getItem('trace_search_cols')
    let baseCols = saved ? JSON.parse(saved) : DEFAULT_COLS
    baseCols = baseCols.filter(c => c.id !== 'customer_history' && c.id !== 'order_date' && c.id !== 'courier' && c.id !== 'wa_erp_status')
    baseCols = baseCols.map(c => c.id === 'ref_number' ? { ...c, label: 'Ref # / Date' } : c)
    baseCols = baseCols.map(c => c.id === 'tracking_number' ? { ...c, label: 'Tracking # / Courier' } : c)
    if (!baseCols.some(c => c.id === 'tags')) {
      const custIdx = baseCols.findIndex(c => c.id === 'customer_name');
      if (custIdx !== -1) {
        baseCols.splice(custIdx + 1, 0, { id: 'tags', label: 'Shopify Tags' });
      } else {
        baseCols.push({ id: 'tags', label: 'Shopify Tags' });
      }
    }
    if (user && user.role !== 'admin') {
      const restricted = ['cost', 'profit', 'courier_fee', 'order_source', 'status_date', 'payment_ref', 'payment_date', 'paid_amount']
      baseCols = baseCols.filter(c => !restricted.includes(c.id))
    }
    return baseCols
  })

  // Enforce role-based column visibility reactively and persist to localStorage
  useEffect(() => {
    if (!user) return
    // Always filter out merged/retired columns ('courier', 'wa_erp_status')
    let filtered = cols.filter(c => c.id !== 'courier' && c.id !== 'wa_erp_status')
    if (user.role !== 'admin') {
      const restricted = ['cost', 'profit', 'courier_fee', 'order_source', 'status_date', 'payment_ref', 'payment_date', 'paid_amount']
      filtered = filtered.filter(c => !restricted.includes(c.id))
    }
    if (filtered.length !== cols.length) {
      setCols(filtered)
      localStorage.setItem('trace_search_cols', JSON.stringify(filtered))
    } else {
      localStorage.setItem('trace_search_cols', JSON.stringify(cols))
    }
  }, [user, cols])

  // Smart-inject missing essential locked columns & tags column without resetting layout
  useEffect(() => {
    if (!user) return
    const currentIds = cols.map(c => c.id)
    
    // Only force-inject columns that can NEVER be removed or new defaults
    const essentials = ['delivery_status', 'edit', 'tags']
    const missing = essentials.filter(id => !currentIds.includes(id))
    
    if (missing.length > 0) {
      const newCols = [...cols]
      missing.forEach(id => {
        const colDef = DEFAULT_COLS.find(c => c.id === id)
        if (colDef) {
          if (id === 'tags') {
            const custIdx = newCols.findIndex(c => c.id === 'customer_name');
            if (custIdx !== -1) newCols.splice(custIdx + 1, 0, colDef);
            else newCols.push(colDef);
          } else {
            newCols.push(colDef);
          }
        }
      })
      setCols(newCols)
      localStorage.setItem('trace_search_cols', JSON.stringify(newCols))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  const [draggedIdx, setDraggedIdx] = useState(null)

  const onDragStart = (idx) => setDraggedIdx(idx)
  const onDragOver = (e) => e.preventDefault()
  const onDrop = (targetIdx) => {
    if (draggedIdx === null) return
    const newCols = [...cols]
    const [removed] = newCols.splice(draggedIdx, 1)
    newCols.splice(targetIdx, 0, removed)
    setCols(newCols)
    localStorage.setItem('trace_search_cols', JSON.stringify(newCols))
    setDraggedIdx(null)
  }

  // Apply drill-down state from Reports page or URL parameters
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const urlQuery = params.get('q') || params.get('search') || params.get('tracking') || params.get('order') || params.get('phone')
    const stateQuery = location.state?.keyword
    const targetQuery = urlQuery;

    if (targetQuery) {
      const cleanKw = targetQuery.trim();
      if (lastProcessedUrlQueryRef.current === cleanKw) {
        return;
      }
      lastProcessedUrlQueryRef.current = cleanKw;

      console.log('📡 [SearchTool] Target search query detected:', cleanKw);
      setPreset('All Time');
      setStatus('All Statuses');
      setCustomStart('');
      setCustomEnd('');
      setKeyword(cleanKw);
      setPage(1);
      setGlobalSearch(true);
      const emptyColFilters = {
        ref_number: '', customer_name: '', city: '', phone: '', status: '', courier: '', tracking_number: '', notes: ''
      };
      setColFilters(emptyColFilters);

      if (searchInputRef.current) {
        searchInputRef.current.value = cleanKw;
      }

      fetchOrders({
        preset: 'All Time',
        status: 'All Statuses',
        customStart: '',
        customEnd: '',
        keyword: cleanKw,
        colFilters: emptyColFilters,
        isRefresh: true,
        wasProgrammatic: true,
        clearKeyword: false,
        clearColFilters: true,
        globalSearch: true
      });
    } else {
      lastProcessedUrlQueryRef.current = '';
      if (location.state && !location.state.resetToDefault && location.state !== lastProcessedStateRef.current) {
        lastProcessedStateRef.current = location.state;
        const { preset: p, customStart: cs, customEnd: ce, status: s, keyword: kw, colFilters: cf, csAgent: ca, fromDashboard } = location.state;
        const hasDrilldownFields = p !== undefined || cs !== undefined || ce !== undefined || s !== undefined || kw !== undefined || cf !== undefined || ca !== undefined;
        if (hasDrilldownFields) {
          const nextPreset = p !== undefined ? p : (fromDashboard ? 'All Time' : undefined);
          const nextStart = cs !== undefined ? cs : (fromDashboard ? '' : undefined);
          const nextEnd = ce !== undefined ? ce : (fromDashboard ? '' : undefined);
          const nextStatus = s !== undefined ? s : (fromDashboard ? 'All Statuses' : undefined);
          const nextKw = kw !== undefined ? kw : (fromDashboard ? '' : undefined);
          const nextColFilters = cf !== undefined ? { ...EMPTY_COL_FILTERS, ...cf } : (fromDashboard ? { ...EMPTY_COL_FILTERS } : undefined);
          const nextCsAgent = ca !== undefined ? ca : (fromDashboard ? '' : undefined);

          if (nextPreset !== undefined) setPreset(nextPreset);
          if (nextStart !== undefined) setCustomStart(nextStart);
          if (nextEnd !== undefined) setCustomEnd(nextEnd);
          if (nextStatus !== undefined) setStatus(nextStatus);
          if (nextKw !== undefined) {
            setKeyword(nextKw);
            if (searchInputRef.current) searchInputRef.current.value = nextKw;
          }
          if (nextColFilters !== undefined) setColFilters(nextColFilters);
          if (nextCsAgent !== undefined) setCsAgent(nextCsAgent);
          if (fromDashboard) {
            setActiveAgingBucket(null);
            setGlobalSearch(false);
            setPage(1);
          }

          const overrides = { isRefresh: true, wasProgrammatic: true, page: 1 };
          if (nextPreset !== undefined) overrides.preset = nextPreset;
          if (nextStart !== undefined) overrides.customStart = nextStart;
          if (nextEnd !== undefined) overrides.customEnd = nextEnd;
          if (nextStatus !== undefined) overrides.status = nextStatus;
          if (nextKw !== undefined) { overrides.keyword = nextKw; overrides.clearKeyword = true; }
          if (nextColFilters !== undefined) { overrides.colFilters = nextColFilters; overrides.clearColFilters = true; }
          if (nextCsAgent !== undefined) overrides.csAgent = nextCsAgent;
          if (fromDashboard) overrides.globalSearch = false;
          fetchOrders(overrides);
        }
      }
    }
  }, [location.state, location.search, fetchOrders]);

  const [savedViews, setSavedViews] = useState([])
  const [selectedView, setSelectedView] = useState('')

  const fetchViews = useCallback(async () => {
    if (!activeStoreId) return
    try {
      const authToken = token || localStorage.getItem('trace_token') || ''
      const res = await fetch(`/api/stores/${activeStoreId}/views?type=orders&t=${Date.now()}`, {
        headers: { ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}) }
      })
      if (res.ok) {
        const data = await res.json()
        setSavedViews(Array.isArray(data) ? data : [])
      } else {
        setSavedViews([])
      }
    } catch (e) {
      console.error('Failed to fetch views', e)
      setSavedViews([])
    }
  }, [activeStoreId, token])

  const fetchOtherStoreViews = useCallback(async () => {
    if (!activeStoreId) return []
    try {
      const authToken = token || localStorage.getItem('trace_token') || ''
      const res = await fetch(`/api/stores/${activeStoreId}/views?type=orders&all_stores=1&t=${Date.now()}`, {
        headers: { ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}) }
      })
      if (!res.ok) return []
      const data = await res.json()
      return (Array.isArray(data) ? data : []).filter(v => String(v.store_id) !== String(activeStoreId))
    } catch (_) {
      return []
    }
  }, [activeStoreId, token])

  useEffect(() => {
    setSelectedView('')
    fetchViews()
  }, [activeStoreId, fetchViews])

  // KPIs (defined below via useMemo)

  /**
   * Main side-effect hook to fetch orders from the database.
   * Handles local versus server-side sorting modes, cancels past requests with AbortController,
   * dynamically debounces execution by 300ms if isProgrammaticRef.current is true,
   * and skips redundant queries if the compiled request URL parameters haven't changed.
   *
   * @why Bypasses the 400ms debounce during programmatic triggers to fetch instantly,
   *      and implements a URL cache guard to prevent duplicate calls when debounce catches up.
   * @how Compiles the keyword dynamically (bypassing debounce if programmatic) and builds a timestamp-free
   *      URL query string. Skips the fetch if the query parameters match the last successful request.
   */
  useEffect(() => {
    if (!activeStoreId) return;

    // Skip background filter watcher if URL query parameter is present
    const params = new URLSearchParams(location.search);
    const hasUrlQuery = params.get('q') || params.get('search') || params.get('tracking') || params.get('order') || params.get('phone');
    if (hasUrlQuery) {
      console.log('📡 [SearchTool] Skipping background filter watcher because URL search query is active');
      return;
    }

    // Skip trigger if clear sequence is pending
    if (isClearingStageRef.current === 'pending') {
      console.log('📡 [SearchTool] useEffect skipped: clear sequence is pending');
      return;
    }

    // Skip trigger if programmatic customer search is in progress
    if (isCustomerSearchRef.current) {
      console.log('📡 [SearchTool] useEffect skipped: programmatic customer search is in progress');
      return;
    }

    // Skip trigger if programmatic backlog search is in progress
    if (isBacklogSearchRef.current) {
      console.log('📡 [SearchTool] useEffect skipped: programmatic backlog search is in progress');
      return;
    }

    // Prevent Redundant Fetch during active clear operation
    const isClearingFetch = isClearingStageRef.current === 'fetch';
    if (isClearingRef.current && !isClearingFetch) {
      console.log('📡 [SearchTool] useEffect skipped: clear operation is active');
      return;
    }

    if (isClearingFetch) {
      isClearingStageRef.current = 'fetching';
    }

    // Guard against unchanged search config (prevents redundant re-fetching on parent re-renders/copy toasts)
    const searchConfig = JSON.stringify({ activeStoreId, status, debouncedKeyword, preset, customStart, customEnd, page, debouncedColFilters, csAgent, sortKey, sortDir });
    const isUnchanged = lastSearchRef.current === searchConfig;
    if (isUnchanged && !isClearingFetch && !isProgrammaticRef.current) {
      console.log('📡 [SearchTool] Skipping redundant fetch watcher effect execution: searchConfig unchanged');
      return;
    }
    lastSearchRef.current = searchConfig;

    let fetchTimeoutId;
    if (isClearingFetch) {
      fetchOrders({ wasProgrammatic: true });
    } else if (isProgrammaticRef.current) {
      fetchTimeoutId = setTimeout(() => {
        isProgrammaticRef.current = false;
        fetchOrders({ wasProgrammatic: true });
      }, 300);
    } else {
      fetchOrders({ wasProgrammatic: false });
    }

    return () => {
      if (fetchTimeoutId) clearTimeout(fetchTimeoutId);
    };
  }, [
    activeStoreId, status, debouncedKeyword, preset, customStart, customEnd, page, debouncedColFilters, csAgent,
    sortMode, refreshTrigger, fetchOrders
  ]);

  useEffect(() => {
    setGlobalSearch(false);
    fetchBacklogDates();
  }, [activeStoreId, refreshTrigger, fetchBacklogDates, setGlobalSearch]);

  // Live Updates Connection (SSE)
  useEffect(() => {
    if (!activeStoreId) return;
    
    const token = localStorage.getItem('trace_token');
    if (!token) return;

    const source = new EventSource(`/api/live?token=${token}`);
    
    let pendingUpdates = [];
    let flushTimeout = null;

    source.addEventListener('order_updated', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (String(data.storeId) === String(activeStoreId)) {
          const now = Date.now();
          const shopifyIdStr = String(data.shopifyOrderId || '');
          const orderIdStr = String(data.orderId || '');

          // ⚡ Self-Echo Guard: If this order was saved by this tab within the last 6 seconds, skip redundant SSE re-fetch!
          const lastShopifySave = recentlySavedOrderIdsRef.current.get(shopifyIdStr) || 0;
          const lastOrderSave = recentlySavedOrderIdsRef.current.get(orderIdStr) || 0;
          if ((now - lastShopifySave < 6000) || (now - lastOrderSave < 6000)) {
            console.log(`⚡ [SSE Guard] Ignored self-emitted order_updated event for ${shopifyIdStr || orderIdStr} (saved ${now - Math.max(lastShopifySave, lastOrderSave)}ms ago)`);
            return;
          }

          pendingUpdates.push(data.shopifyOrderId);
          
          if (!flushTimeout) {
            flushTimeout = setTimeout(async () => {
              const idsToFetch = [...new Set(pendingUpdates)];
              pendingUpdates = [];
              flushTimeout = null;
              
              if (idsToFetch.length > 3) {
                // If there are many updates, just reload the page in a single query
                setRefreshTrigger(prev => prev + 1);
                console.log(`[Live UI] Batch updated ${idsToFetch.length} orders by refreshing page.`);
              } else {
                // Otherwise fetch silently
                const fetchedOrders = [];
                await Promise.all(idsToFetch.map(async (shopifyOrderId) => {
                  try {
                    const res = await fetch(`/api/orders/by-shopify/${shopifyOrderId}`, {
                      headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (res.ok) {
                      const updatedOrder = await res.json();
                      if (updatedOrder && updatedOrder.id) {
                        fetchedOrders.push(updatedOrder);
                      }
                    }
                  } catch (err) {
                    console.error('Failed to fetch silent order update', err);
                  }
                }));

                if (fetchedOrders.length > 0) {
                  setAllOrders(prev => {
                    const newOrders = [...prev];
                    fetchedOrders.forEach(updatedOrder => {
                      const idx = newOrders.findIndex(o => String(o.shopify_order_id) === String(updatedOrder.shopify_order_id));
                      if (idx > -1) {
                        newOrders[idx] = updatedOrder;
                      } else {
                        newOrders.unshift(updatedOrder);
                      }
                    });
                    return newOrders;
                  });
                  console.log(`[Live UI] Silently updated ${fetchedOrders.length} orders: ${fetchedOrders.map(o => o.shopify_order_id).join(', ')}`);
                  fetchBacklogDates();
                }
              }
            }, 2000); // 2-second buffer window
          }
        }
      } catch (err) { console.error('Live update failed', err) }
    });

    source.addEventListener('sync_progress', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (String(data.storeId) === String(activeStoreId)) {
          // Normalize both old format {current/total/message} and new format {processed/total/status}
          const normalized = {
            current: data.current ?? data.processed ?? 0,
            total: data.total ?? 0,
            message: data.message || data.status || 'Processing Orders...'
          };
          setSyncProgress(normalized);
          if (Array.isArray(data.failedOrders) && data.failedOrders.length > 0) {
            setBulkFailureReport({
              actionType: data.actionType || 'Bulk Operation',
              success: data.success || 0,
              failed: data.failed || data.failedOrders.length,
              failedOrders: data.failedOrders,
            });
          }
          if (data.status === 'Booking Complete' && Array.isArray(data.bookedIds) && data.bookedIds.length > 0) {
            setPostBookLabelsBanner({
              ids: data.bookedIds,
              count: data.bookedIds.length,
              label: `${data.bookedIds.length} Order${data.bookedIds.length > 1 ? 's' : ''} Booked`,
            });
          }
          if (normalized.current >= normalized.total && normalized.total > 0) {
            setTimeout(() => setSyncProgress(null), 3000);
          }
        }
      } catch (err) { console.error('Sync progress parse failed', err) }
    });

    // Fetch currently active CS agent call locks once on store mount (zero polling)
    fetch(`/api/orders/call-locks?store_id=${encodeURIComponent(activeStoreId)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.success && data.locks && typeof data.locks === 'object') {
          setActiveCallLocks(data.locks);
        }
      })
      .catch(() => {});

    source.addEventListener('cs_call_lock', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (String(data.storeId) !== String(activeStoreId)) return;
        const oid = String(data.orderId || '');
        if (!oid) return;
        setActiveCallLocks(prev => {
          const next = { ...prev };
          if (data.active) {
            next[oid] = {
              agent: data.agent || 'Agent',
              userId: data.userId || '',
              storeId: data.storeId,
              lockedAt: Date.now(),
            };
          } else {
            delete next[oid];
          }
          return next;
        });
      } catch (_) {}
    });

    source.addEventListener('cs_dial_push', (e) => {
      try {
        const data = JSON.parse(e.data);
        const me = userRef.current;
        const matchUser =
          (data.targetUserId && me?.id && String(data.targetUserId) === String(me.id)) ||
          (data.agent && me?.username && String(data.agent).toLowerCase() === String(me.username).toLowerCase());
        if (matchUser && data.order) {
          setPushedDialOrder(data.order);
          if (typeof window !== 'undefined' && window.innerWidth <= 820) {
            setShowMobileCompanion(true);
            try { navigator.vibrate?.([120, 60, 120]); } catch (_) {}
          }
          addToastRef.current?.(`📱 Call pushed: ${data.order.ref_number || ''} (${data.order.phone || ''})`, 'info', 3500);
        }
      } catch (_) {}
    });

    return () => {
      source.close();
      if (flushTimeout) clearTimeout(flushTimeout);
    };
  }, [activeStoreId, fetchBacklogDates]);

  const filteredOrders = useMemo(() => {
    let result = [...displayedOrders];

    // Filter by Aging Bucket if one is selected
    if (activeAgingBucket) {
      const bucket = agingBuckets.find(b => b.label === activeAgingBucket);
      if (bucket) {
        const todayVal = new Date(); todayVal.setHours(0,0,0,0);
        result = result.filter(o => {
          if (!o.order_date || !isBacklogOrder(o)) return false;
          if (!globalSearch && activeStoreId && o.store_id && Number(o.store_id) !== Number(activeStoreId)) return false;
          const d = new Date(o.order_date); d.setHours(0,0,0,0);
          const diff = Math.floor((todayVal - d) / 86400000);
          return diff >= bucket.min && diff <= bucket.max;
        });
      }
    }

    // Client-side Sort (only if Default or specific relevance is needed)
    if (debouncedKeyword && debouncedKeyword.trim().length > 2) {
      const kwClean = debouncedKeyword.trim().toLowerCase().replace(/^#/, '');
      result.sort((a, b) => {
        const aRef = (a.ref_number || '').toLowerCase().replace(/^#/, '');
        const bRef = (b.ref_number || '').toLowerCase().replace(/^#/, '');
        const aID = (a.shopify_order_id || '').toString();
        const bID = (b.shopify_order_id || '').toString();
        
        const aExact = aRef === kwClean || aID === kwClean || aID.includes(kwClean);
        const bExact = bRef === kwClean || bID === kwClean || bID.includes(kwClean);
        
        if (aExact && !bExact) return -1;
        if (!aExact && bExact) return 1;
        return 0;
      });
    }
    return result;
  }, [displayedOrders, debouncedKeyword, activeAgingBucket, agingBuckets]);

  const kpi = useMemo(() => {
    let delivered=0, returned=0, pending=0, sum=0
    filteredOrders.forEach(o => {
      const s = (o.delivery_status||'').toLowerCase()
      sum += parseFloat(o.price)||0
      if (s.includes('delivered')) delivered++
      else if (s.includes('return')||s.includes('cancel')) returned++
      else pending++
    })
    const isFiltered = Boolean(activeAgingBucket) || (filteredOrders.length < displayedOrders.length)
    const total = isFiltered ? filteredOrders.length : totalCount
    return { total, sum, delivered, returned, pending }
  }, [filteredOrders, totalCount, activeAgingBucket, displayedOrders.length])

  const saveView = async () => {
    if (!viewName.trim()) return
    try {
      const authToken = token || localStorage.getItem('trace_token') || ''
      const res = await fetch(`/api/stores/${activeStoreId}/views`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({
          view_name: viewName.trim(),
          view_type: 'orders',
          column_config: cols,
          is_locked: isViewLocked
        })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        addToast(`✅ View "${viewName.trim()}" saved`, 'success')
        await fetchViews()
        if (data.id) setSelectedView(String(data.id))
        setShowSaveDialog(false); setViewName('')
      } else {
        addToast(data.error || 'Failed to save view', 'error')
      }
    } catch (e) { addToast('Failed to save view', 'error') }
  }

  const loadView = (id) => {
    if (!id) {
      setSelectedView('')
      setCols(DEFAULT_COLS)
      localStorage.removeItem('trace_search_cols')
      addToast('↺ Restored Default Layout', 'info')
      return
    }
    const v = savedViews.find(v => String(v.id) === String(id))
    if (!v) return
    try {
      const config = typeof v.column_config === 'string' ? JSON.parse(v.column_config) : v.column_config
      if (!Array.isArray(config) || !config.every(c => c && typeof c === 'object' && c.id)) {
        addToast('Invalid view layout config — skipped', 'warning')
        return
      }
      setCols(config)
      localStorage.setItem('trace_search_cols', JSON.stringify(config))
      setSelectedView(String(id))
      addToast(`👁️ Loaded View "${v.view_name}"`, 'info')
    } catch (e) { console.error('Failed to load view config', e) }
  }

  const deleteView = async () => {
    if (!selectedView) return
    if (!window.confirm('Are you sure you want to delete this view?')) return
    try {
      const authToken = token || localStorage.getItem('trace_token') || ''
      const res = await fetch(`/api/stores/${activeStoreId}/views/${selectedView}`, {
        method: 'DELETE',
        headers: { ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}) }
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        addToast(`🗑️ View deleted`, 'info')
        fetchViews()
        setSelectedView('')
      } else {
        addToast(data.error || 'Failed to delete', 'error')
      }
    } catch (e) { addToast('Delete failed', 'error') }
  }

  const copyView = async (viewId, targetStoreIds) => {
    if (!viewId || !activeStoreId) return false
    try {
      const authToken = token || localStorage.getItem('trace_token') || ''
      const res = await fetch(`/api/stores/${activeStoreId}/views/${viewId}/copy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({ target_store_ids: targetStoreIds })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        addToast(`📋 ${data.message || 'View copied successfully!'}`, 'success')
        await fetchViews()
        return true
      }
      addToast(`❌ Copy failed: ${data.error || 'Unknown error'}`, 'error')
      return false
    } catch (e) {
      addToast(`Copy failed: ${e.message}`, 'error')
      return false
    }
  }

  const handleLocalOrderUpdate = useCallback((updatedOrder) => {
    if (!updatedOrder?.id) return;
    markOrderSelfSaved(updatedOrder.id, updatedOrder.shopify_order_id);
    setAllOrders(prev => prev.map(o => o.id === updatedOrder.id ? { ...o, ...updatedOrder } : o));
  }, [markOrderSelfSaved]);

  const handleBulkCallQueue = useCallback(() => {
    if (!selectedIds || selectedIds.length === 0) return;
    const byId = new Map(allOrders.map(o => [o.id, o]));
    // Preserve visual table order from filteredOrders first, fallback to selectedIds
    const visualOrder = filteredOrders.filter(o => selectedIds.includes(o.id));
    const seen = new Set(visualOrder.map(o => o.id));
    const extras = selectedIds.filter(id => !seen.has(id)).map(id => byId.get(id)).filter(Boolean);
    const queue = [...visualOrder, ...extras];
    if (queue.length === 0) {
      addToast('No selected orders available for Call Queue.', 'warning');
      return;
    }
    setCallQueueState({ show: true, orders: queue });
  }, [selectedIds, filteredOrders, allOrders, addToast]);

  const handleQuickCallOrder = useCallback((orderObj) => {
    if (!orderObj?.id) return;
    setCallQueueState({ show: true, orders: [orderObj] });
  }, []);

  const updateOrderField = useCallback(async (orderId, field, value) => {
    markOrderSelfSaved(orderId);
    const previousOrders = [...allOrders];
    const isMulti = typeof field === 'object' && field !== null;
    const payload = isMulti ? field : { [field]: value };
    
    setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, ...payload } : o));
    try {
      console.log('📦 [updateOrderField] Sending payload:', payload, '→ PUT /api/orders/' + orderId);
      const res = await fetch(`/api/orders/${orderId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok && data.order) {
        markOrderSelfSaved(data.order.id, data.order.shopify_order_id);
        setAllOrders(prev => prev.map(o => o.id === orderId ? data.order : o));
        addToast('✅ Saved', 'success');
        return data.order;
      } else if (!res.ok) {
        throw new Error(data.error || 'Server error');
      }
    } catch (err) {
      setAllOrders(previousOrders);
      addToast(`❌ Failed to save: ${err.message}`, 'error');
    }
  }, [allOrders, addToast]);




  const handleBulkRetryFulfillment = async () => {
    if (selectedIds.length === 0) return
    addToast(`🔁 Retrying Shopify fulfillment for ${selectedIds.length} selected order(s)...`, 'info')
    try {
      const res = await fetch('/api/orders/bulk-retry-fulfillment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ ids: selectedIds, store_id: activeStoreId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) throw new Error(data.error || 'Retry fulfillment failed')
      const doneIds = new Set((data.details || []).filter(d => d.status === 'fulfilled' || d.status === 'already_fulfilled').map(d => d.id))
      if (doneIds.size > 0) {
        setAllOrders(prev => prev.map(o => doneIds.has(o.id) ? { ...o, fulfillment_status: 'fulfilled' } : o))
      }
      const failedList = (data.details || []).filter(d => d.status === 'failed').map(d => ({ id: d.id, ref_number: d.ref_number, reason: d.message }))
      if (failedList.length > 0 && typeof setBulkFailureReport === 'function') {
        setBulkFailureReport({
          actionType: 'Retry Shopify Fulfillment',
          success: (data.fulfilled || 0) + (data.alreadyFulfilled || 0),
          failed: failedList.length,
          failedOrders: failedList,
        })
      }
      addToast(
        `✅ Shopify Fulfill Retry: ${data.fulfilled || 0} fulfilled, ${data.alreadyFulfilled || 0} already synced${data.failed ? `, ${data.failed} failed` : ''}`,
        data.failed ? 'warning' : 'success',
        4000
      )
      setSelectedIds([])
    } catch (err) {
      addToast(`❌ Retry Fulfillment Error: ${err.message}`, 'error')
    }
  }

  const deliveryRate = kpi.total > 0 ? ((kpi.delivered / kpi.total) * 100).toFixed(1) : 0
  return (
    <div className={compactMode ? 'ultra-compact' : ''}>
      <ApiStatusBanner />

      {/* Main Page Header + Filters */}
      {!isFocusMode && (
        <div className="sticky-controls">
          <CommandCenterHeader
            compactMode={compactMode}
            preset={preset} setPreset={setPreset}
            status={status} setStatus={setStatus}
            onOpenTodayLabels={() => setShippingLabelsState({ show: true, ids: [], todayOnly: true })}
          />

          <CommandCenterFilters
            preset={preset} setPreset={setPreset}
            customStart={customStart} setCustomStart={setCustomStart}
            customEnd={customEnd} setCustomEnd={setCustomEnd}
            status={status} setStatus={setStatus}
            keyword={keyword} setKeyword={setKeyword}
            searchInputRef={searchInputRef}
            sort={sort} setSort={setSort}
            selectedView={selectedView} loadView={loadView}
            deleteView={deleteView}
            copyView={copyView}
            fetchOtherStoreViews={fetchOtherStoreViews}
            savedViews={savedViews}
            runSearch={runSearch}
            setColFilters={setColFilters}
            setActiveAgingBucket={handleSelectAgingBucket}
            addToast={addToast}
            compactMode={compactMode}
            toggleCompact={toggleCompact}
            toggleAgingBar={toggleAgingBar}
            showAgingBar={showAgingBar}
            setShowAgingConfig={setShowAgingConfig}
            syncProgress={syncProgress}
            kpi={kpi}
            deliveryRate={deliveryRate}
            missingCostCount={missingCostCount}
            activeAgingBucket={activeAgingBucket}
            agingBuckets={agingBuckets}
            agingCounts={agingCounts}
            DATE_PRESETS={DATE_PRESETS}
            STATUS_OPTIONS={STATUS_OPTIONS}
            SORT_OPTIONS={SORT_OPTIONS}
            setShowSaveDialog={setShowSaveDialog}
            setShowColPicker={setShowColPicker}
            setShowNameDialog={setShowNameDialog}
            onOpenReadyTagCleanup={() => setShowReadyTagCleanup(true)}
            onOpenMobileCompanion={() => setShowMobileCompanion(true)}
            isAdmin={user?.role === 'admin'}
            sortMode={sortMode}
            setSortMode={setSortMode}
            showKPIs={showKPIs}
            toggleKPIs={toggleKPIs}
            onClear={handleClear}
          />
        </div>
      )}

      {(colFilters.courier || csAgent || status === '[ADVANCE VERIFY]') && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10, alignItems: 'center' }}>
          {status === '[ADVANCE VERIFY]' && (
            <button
              type="button"
              disabled={scanningAdvances}
              onClick={async () => {
                if (scanningAdvances || !activeStoreId) return;
                setScanningAdvances(true);
                try {
                  const authToken = token || localStorage.getItem('trace_token') || '';
                  const res = await fetch('/api/orders/backfill-booked-cod', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
                    },
                    body: JSON.stringify({ store_id: activeStoreId, days: 60 }),
                  });
                  const d = await res.json();
                  if (!res.ok || !d.success) throw new Error(d.error || 'Scan failed');
                  addToast(d.detected > 0 ? `✅ ${d.message}` : `ℹ️ ${d.message}`, d.detected > 0 ? 'success' : 'info', 4000);
                  fetchOrders({ isRefresh: true, wasProgrammatic: true, page: 1 });
                } catch (err) {
                  addToast(`❌ ${err.message}`, 'error');
                } finally {
                  setScanningAdvances(false);
                }
              }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 99,
                fontSize: '0.76rem', fontWeight: 800, cursor: scanningAdvances ? 'wait' : 'pointer',
                background: 'rgba(245,158,11,0.16)', color: 'var(--text-primary)',
                border: '1px solid rgba(245,158,11,0.45)',
              }}
              title="Check PostEx live API (last 60 days) to auto-detect custom COD / Advance amounts on older or portal-booked orders"
            >
              {scanningAdvances ? '⏳ Scanning PostEx COD (60d)...' : '🔄 Scan Courier Advances (Last 60d)'}
            </button>
          )}
          {colFilters.courier && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 99,
              fontSize: '0.76rem', fontWeight: 800, background: 'rgba(59,130,246,0.14)',
              color: 'var(--text-primary)', border: '1px solid rgba(59,130,246,0.38)',
            }}>
              🚚 Courier: {colFilters.courier}
              <button
                type="button"
                onClick={() => {
                  const next = { ...colFilters, courier: '' };
                  setColFilters(next);
                  fetchOrders({ colFilters: next, clearColFilters: true, wasProgrammatic: true, isRefresh: true, page: 1 });
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 900, padding: '0 2px' }}
              >✕</button>
            </span>
          )}
          {csAgent && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 99,
              fontSize: '0.76rem', fontWeight: 800, background: 'rgba(16,185,129,0.14)',
              color: 'var(--text-primary)', border: '1px solid rgba(16,185,129,0.38)',
            }}>
              👤 CS Agent: {csAgent}
              <button
                type="button"
                onClick={() => {
                  setCsAgent('');
                  fetchOrders({ csAgent: '', wasProgrammatic: true, isRefresh: true, page: 1 });
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 900, padding: '0 2px' }}
              >✕</button>
            </span>
          )}
        </div>
      )}

      <BulkActions
        selectedIds={selectedIds}
        selectedOrders={allOrders.filter(o => selectedIds.includes(o.id))}
        setSelectedIds={setSelectedIds}
        bulkActionLoading={bulkActionLoading}
        handleBulkConfirm={handleBulkConfirm}
        handleBulkSyncStatus={handleBulkSyncStatus}
        handleBulkSyncCourier={handleBulkSyncCourier}
        handleBulkRevert={handleBulkRevert}
        handleBulkUpdateStatus={handleBulkUpdateStatus}
        handleBulkBookPostEx={handleBulkBookPostEx}
        handleBulkBookInstaworld={handleBulkBookInstaworld}
        handleBulkCancel={handleBulkCancel}
        handleOpenPickList={() => setPickListState({ show: true, ids: selectedIds })}
        handleOpenShippingLabels={() => setShippingLabelsState({ show: true, ids: selectedIds, todayOnly: false })}
        handleBulkRetryFulfillment={handleBulkRetryFulfillment}
        handleBulkWhatsApp={handleStartWAQueue}
        handleBulkCallQueue={handleBulkCallQueue}
        handleExportTracking={handleExportTracking}
        totalMatching={totalCount}
        handleSelectAllMatching={handleSelectAllMatching}
      />

      {/* Post-Booking Ready-to-Print Shipping Labels Banner */}
      {postBookLabelsBanner && postBookLabelsBanner.ids?.length > 0 && (
        <div
          style={{
            marginBottom: 12,
            padding: '10px 16px',
            borderRadius: 12,
            background: 'rgba(16, 185, 129, 0.1)',
            border: '1.5px solid rgba(16, 185, 129, 0.45)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#059669' }}>
            ✅ {postBookLabelsBanner.label} — Shipping Labels (A4 3-Up) Print karne ke liye tayyar hain!
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setShippingLabelsState({ show: true, ids: postBookLabelsBanner.ids, todayOnly: false })}
              style={{
                padding: '6px 14px',
                borderRadius: 8,
                border: 'none',
                background: '#16a34a',
                color: '#fff',
                fontSize: '0.78rem',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              🏷️ Preview &amp; Print Labels ({postBookLabelsBanner.count})
            </button>
            <button
              type="button"
              onClick={() => setPickListState({ show: true, ids: postBookLabelsBanner.ids })}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px solid var(--border-bright)',
                background: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              📋 Pick-List
            </button>
            <button
              type="button"
              onClick={() => setPostBookLabelsBanner(null)}
              style={{
                padding: '5px 9px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--bg-surface)',
                color: 'var(--text-muted)',
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Bulk Booking / Cancel Failure Audit Banner */}
      {bulkFailureReport && bulkFailureReport.failedOrders?.length > 0 && (
        <div style={{
          marginBottom: 14,
          padding: '12px 16px',
          borderRadius: 12,
          background: 'rgba(239, 68, 68, 0.08)',
          border: '1px solid rgba(239, 68, 68, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#dc2626' }}>
              ⚠️ {bulkFailureReport.actionType}: {bulkFailureReport.success} Succeeded · {bulkFailureReport.failed} Failed — Click any order to inspect/fix
            </div>
            <button
              type="button"
              onClick={() => setBulkFailureReport(null)}
              style={{
                padding: '3px 10px', borderRadius: 7, cursor: 'pointer',
                background: 'var(--bg-surface)', border: '1px solid var(--border)',
                color: 'var(--text-secondary)', fontSize: '0.74rem', fontWeight: 700,
              }}
            >✕ Dismiss</button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 130, overflowY: 'auto' }}>
            {bulkFailureReport.failedOrders.map((item, idx) => (
              <button
                key={`${item.id}-${idx}`}
                type="button"
                onClick={() => fetchOrderDetails(item.id)}
                style={{
                  padding: '4px 9px', borderRadius: 8, cursor: 'pointer',
                  background: 'var(--bg-surface)', border: '1px solid rgba(239, 68, 68, 0.3)',
                  color: 'var(--text-primary)', fontSize: '0.73rem',
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                }}
              >
                <strong style={{ color: '#2563eb' }}>{item.ref_number}</strong>
                <span style={{ color: '#dc2626' }}>{item.reason}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* WhatsApp Queue Modal */}
      {showWAQueue && (
        <div className="modal-overlay">
          <div className="modal-content glass-panel" style={{ width: '500px', textAlign: 'center', padding: '30px' }}>
            <div style={{ fontSize: '3rem', marginBottom: '10px' }}>📱</div>
            <h3 className="premium-title">WhatsApp Bulk Queue</h3>
            <p className="premium-subtitle">Sending {selectedIds.length} messages in sequence.</p>
            
            <div style={{ margin: '20px 0', background: 'rgba(255,255,255,0.05)', padding: '15px', borderRadius: '12px' }}>
              <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.8rem', opacity: 0.7 }}>Select Template</label>
              <select 
                className="premium-input" 
                value={waQueueTemplate}
                onChange={e => setWAQueueTemplate(e.target.value)}
              >
                <option value="send_images">🖼️ Send Product Images</option>
                {waTemplates.map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 14, fontSize: '0.82rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={copyMultiProductCard}
                  onChange={e => setCopyMultiProductCard(e.target.checked)}
                  style={{ accentColor: 'var(--brand)', cursor: 'pointer' }}
                />
                <span>📸 Auto-Copy All-Products Card (Collage)</span>
              </label>
            </div>

            <div className="queue-progress" style={{ margin: '20px 0' }}>
              <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--brand)' }}>
                Message {waQueueIndex + 1} of {selectedIds.length}
              </div>
              <div style={{ height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '3px', marginTop: '10px', overflow: 'hidden' }}>
                <div style={{ width: `${((waQueueIndex + 1) / selectedIds.length) * 100}%`, height: '100%', background: 'var(--brand)', transition: '0.3s ease' }}></div>
              </div>
            </div>

            <div className="modal-actions" style={{ display: 'flex', gap: '10px', marginTop: '30px' }}>
              <button className="btn btn-primary" style={{ flex: 2, padding: '12px' }} onClick={sendNextWA}>
                🚀 Send Next & Advance
              </button>
              <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setShowWAQueue(false)}>
                Cancel
              </button>
            </div>
            <p style={{ marginTop: '15px', fontSize: '0.7rem', opacity: 0.5 }}>
              Tip: Keep this tab open while you hit 'Enter' in the new WhatsApp tabs.
            </p>
          </div>
        </div>
      )}

      <CommandTable
        loading={loading}
        filteredOrders={filteredOrders}
        allOrders={allOrders}
        totalCount={totalCount}
        debugWhere={debugWhere}
        cols={cols}
        selectedIds={selectedIds}
        setSelectedIds={setSelectedIds}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDrop={onDrop}
        handleHeaderSort={handleHeaderSort}
        sortKey={sortKey}
        sortDir={sortDir}
        colFilters={colFilters}
        setColFilters={setColFilters}
        formatCustomerName={formatCustomerName}
        fetchOrderDetails={fetchOrderDetails}
        bookingId={bookingId}
        statusUpdatingId={statusUpdatingId}
        handleConfirmOrder={handleConfirmOrder}
        handleRevertConfirm={handleRevertConfirm}
        handleBookPostEx={handleBookPostEx}
        handleCancelBooking={handleCancelBooking}
        onForceResync={handleForceResync}
        handleBookInstaworld={handleBookInstaworld}
        handleManualStatusChange={handleManualStatusChange}
        updateOrderField={updateOrderField}
        setCustomerHistoryPhone={setCustomerHistoryPhone}
        setShowNameDialog={setShowNameDialog}
        setKeyword={setKeyword}
        setStatus={setStatus}
        keyword={keyword}
        status={status}
        page={page}
        setPage={setPage}
        limit={limit}
        setLimit={setLimit}
        onViewHistory={setHistoryOrder}
        clearAllFilters={handleClear}
        activeRowId={activeRowId}
        setActiveRowId={setActiveRowId}
        onOpenVerifyAdvance={setAdvanceVerifyOrder}
        activeCallLocks={activeCallLocks}
        onQuickCallOrder={handleQuickCallOrder}
      />

      {/* MODALS */}
      <EditOrderModal
        editingOrder={editingOrder}
        setEditingOrder={setEditingOrder}
        editorLoading={editorLoading}
        fetchOrderDetails={fetchOrderDetails}
        updateOrderField={updateOrderField}
        isCityValid={isCityValid}
        addToast={addToast}
        onLocalOrderUpdate={handleLocalOrderUpdate}
        onOpenShippingLabel={(oid) => setShippingLabelsState({ show: true, ids: [oid], todayOnly: false })}
      />

      {customerHistoryPhone && (
        <ErrorBoundary>
          <CustomerHistoryModal
            phone={customerHistoryPhone.phone}
            email={customerHistoryPhone.email}
            name={customerHistoryPhone.name}
            onClose={() => setCustomerHistoryPhone(null)}
            onOpenAllOrders={triggerCustomerOrdersSearch}
          />
        </ErrorBoundary>
      )}

      <SaveViewModal
        show={showSaveDialog}
        onClose={() => setShowSaveDialog(false)}
        viewName={viewName}
        setViewName={setViewName}
        isViewLocked={isViewLocked}
        setIsViewLocked={setIsViewLocked}
        onSave={saveView}
      />

      <ColumnPickerModal
        show={showColPicker}
        onClose={() => setShowColPicker(false)}
        cols={cols}
        setCols={setCols}
        DEFAULT_COLS={DEFAULT_COLS}
        user={user}
      />

      <AgingConfigModal
        show={showAgingConfig}
        onClose={() => setShowAgingConfig(false)}
        agingConfig={agingConfig}
        setAgingConfig={setAgingConfig}
        onConfirm={() => { 
          localStorage.setItem('trace_aging_config', JSON.stringify(agingConfig)); 
          setShowAgingConfig(false); 
          setGlobalSearch(false);
          fetchBacklogDates();
          fetchOrders({ isRefresh: true, wasProgrammatic: true, globalSearch: false });
        }}
      />

      <NameRulesModal
        show={showNameDialog}
        onClose={() => setShowNameDialog(false)}
        nameSettings={nameSettings}
        setNameSettings={setNameSettings}
        onSave={() => saveNameSettings(nameSettings)}
      />

      <ReadyTagCleanupModal
        show={showReadyTagCleanup}
        onClose={() => setShowReadyTagCleanup(false)}
        onCleanupStarted={() => {
          setTimeout(() => fetchOrders({ isRefresh: true, wasProgrammatic: true }), 4000)
        }}
      />

      <BookingDispatchModal
        show={bookingModalState.show}
        onClose={() => setBookingModalState(prev => ({ ...prev, show: false }))}
        courier={bookingModalState.courier}
        orders={bookingModalState.orders}
        activeStore={activeStore}
        addToast={addToast}
        onOpenPickList={(ids) => setPickListState({ show: true, ids })}
        onStoreDefaultsSaved={(saved) => {
          if (activeStore?.id && setStores) {
            setStores(prev => prev.map(s => s.id === activeStore.id ? { ...s, ...saved } : s))
          }
        }}
        onBookingSubmitted={({ mode, orderId, data, courier, remarks, pickupCode, city, bookedCod, ids, perOrderCity, perOrderCod }) => {
          if (mode === 'single' && orderId && data) {
            const codNote = bookedCod !== null && bookedCod !== undefined
              ? ` · Custom COD Rs ${Math.round(Number(bookedCod)).toLocaleString()}`
              : (data.prepaid ? ' (Prepaid COD=0)' : '')
            const msg = data.shopifyFulfilled === false
              ? `✅ Booked (${data.tracking_number}${codNote}) · ⚠️ Shopify fulfill failed: ${data.shopifyError || 'check scopes'}`
              : `✅ Booked! Tracking: ${data.tracking_number}${codNote}`
            addToast(msg, data.shopifyFulfilled === false ? 'warning' : 'success')
            setAllOrders(prev => prev.map(o => o.id === orderId ? {
              ...o,
              tracking_number: data.tracking_number,
              courier,
              delivery_status: 'Booked',
              city: city || o.city,
              courier_remarks: remarks ?? o.courier_remarks,
              pickup_address_code: pickupCode ?? o.pickup_address_code,
              booked_cod_amount: bookedCod !== undefined ? bookedCod : o.booked_cod_amount,
            } : o))
            setSelectedIds(prev => prev.filter(x => x !== orderId))
            setPostBookLabelsBanner({ ids: [orderId], count: 1, label: `Order Booked (${data.tracking_number})` })
            fetchBacklogDates()
          } else if (mode === 'bulk') {
            const hasCityUpdates = perOrderCity && Object.keys(perOrderCity).length > 0
            const hasCodUpdates = perOrderCod && Object.keys(perOrderCod).length > 0
            if (hasCityUpdates || hasCodUpdates) {
              setAllOrders(prev => prev.map(o => {
                const key = String(o.id)
                const nextCity = hasCityUpdates && perOrderCity[key] ? perOrderCity[key] : o.city
                const nextCod = hasCodUpdates && Object.prototype.hasOwnProperty.call(perOrderCod, key) ? perOrderCod[key] : o.booked_cod_amount
                if (nextCity === o.city && nextCod === o.booked_cod_amount) return o
                return { ...o, city: nextCity, booked_cod_amount: nextCod }
              }))
            }
            addToast(`🚀 Background Booking Started for ${ids?.length || 0} orders! Check Topbar.`, 'info')
            setSelectedIds([])
            fetchBacklogDates()
          }
        }}
      />

      <PickListModal
        show={pickListState.show}
        orderIds={pickListState.ids}
        onClose={() => setPickListState(prev => ({ ...prev, show: false }))}
        addToast={addToast}
      />

      <ShippingLabelsModal
        show={shippingLabelsState.show}
        orderIds={shippingLabelsState.ids}
        todayOnly={shippingLabelsState.todayOnly}
        activeStore={activeStore}
        onClose={() => setShippingLabelsState(prev => ({ ...prev, show: false }))}
        addToast={addToast}
      />

      <AdvanceVerifyModal
        order={advanceVerifyOrder}
        onClose={() => setAdvanceVerifyOrder(null)}
        onVerified={(updatedOrder) => {
          if (updatedOrder?.id) {
            handleLocalOrderUpdate(updatedOrder)
          }
        }}
        addToast={addToast}
      />

      <PowerDialerModal
        show={callQueueState.show}
        onClose={() => setCallQueueState(prev => ({ ...prev, show: false }))}
        orders={callQueueState.orders}
        activeStoreId={activeStoreId}
        activeStore={activeStore}
        activeCallLocks={activeCallLocks}
        onOrderUpdated={(updatedOrder) => {
          if (updatedOrder?.id) {
            handleLocalOrderUpdate(updatedOrder)
            fetchBacklogDates()
          }
        }}
        onOpenMobileCompanion={() => setShowMobileCompanion(true)}
      />

      <MobileDialerCompanionModal
        show={showMobileCompanion}
        onClose={() => setShowMobileCompanion(false)}
        pushedOrder={pushedDialOrder}
        onPushedOrder={setPushedDialOrder}
        onOrderUpdated={(updatedOrder) => {
          if (updatedOrder?.id) {
            handleLocalOrderUpdate(updatedOrder)
            fetchBacklogDates()
          }
        }}
      />

      {historyOrder && (
        <OrderHistoryModal
          order={historyOrder}
          onClose={() => setHistoryOrder(null)}
        />
      )}
      {/* Premium Confirm Modal */}
      {confirmDialog.isOpen && (
        <div
          className="modal-overlay"
          onClick={(e) => { if (e.target === e.currentTarget && !bulkActionLoading) setConfirmDialog(prev => ({ ...prev, isOpen: false })) }}
        >
          <div className="modal-content glass-panel" style={{ width: '460px', maxWidth: '94vw', textAlign: 'center', padding: '26px' }}>
            <div style={{ fontSize: '2.3rem', marginBottom: '10px' }}>{confirmDialog.icon || '⚡'}</div>
            <h3 className="premium-title" style={{ marginBottom: 6 }}>{confirmDialog.title}</h3>
            <p className="premium-subtitle" style={{ marginBottom: confirmDialog.details?.length ? 14 : 20 }}>{confirmDialog.message}</p>

            {Array.isArray(confirmDialog.details) && confirmDialog.details.length > 0 && (
              <div style={{
                textAlign: 'left',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '10px 14px',
                marginBottom: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: '0.8rem',
              }}>
                {confirmDialog.details.map((row, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>{row.label}</span>
                    <span style={{
                      fontWeight: 800,
                      color: row.highlight === 'danger' ? '#dc2626' : (row.highlight === 'success' ? '#059669' : 'var(--text-primary)'),
                    }}>{row.value}</span>
                  </div>
                ))}
              </div>
            )}
            
            <div style={{ display: 'flex', gap: '12px' }}>
              <button 
                className="btn btn-secondary" 
                style={{ flex: 1, padding: '11px 18px', fontWeight: 600, borderRadius: '8px', fontSize: '0.85rem', justifyContent: 'center' }}
                onClick={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
                disabled={bulkActionLoading}
              >
                Cancel
              </button>
              <button 
                className="btn btn-primary" 
                style={{
                  flex: 1, padding: '11px 18px', fontWeight: 700, borderRadius: '8px', fontSize: '0.85rem', justifyContent: 'center',
                  background: confirmDialog.variant === 'danger' ? '#dc2626' : undefined,
                  borderColor: confirmDialog.variant === 'danger' ? '#dc2626' : undefined,
                }}
                onClick={confirmDialog.onConfirm}
                disabled={bulkActionLoading}
              >
                {bulkActionLoading ? '⌛ Processing...' : (confirmDialog.confirmText || 'Confirm Action')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

