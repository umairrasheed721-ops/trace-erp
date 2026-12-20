import React, { useState, useEffect, useMemo, useCallback } from 'react'
import { useApp } from '../../context/AppContext'
import { fmtDate, fmtRs, wsFetch } from './wholesaleHelpers'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

function formatWeekdayShort(ymd) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ''
  try {
    const [y, m, d] = ymd.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
  } catch (_) {
    return ''
  }
}

export default function WholesaleUnverifiedDatesModal({
  token,
  addToast,
  onClose,
  onJumpToDate,
  onReopenDay,
  onVerifiedAny,
  onPreviewPhoto,
  onEditBill = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const [loading, setLoading] = useState(true)
  const [data, setData] = useState(null)
  const [filter, setFilter] = useState('all') // 'all' | 'open' | 'closed'
  const [busyKey, setBusyKey] = useState('')
  const [expandedDates, setExpandedDates] = useState(() => new Set())

  const baseBg = isDark ? '#141415' : '#fafafa'
  const cardBg = isDark ? '#19191b' : '#ffffff'
  const elevBg = isDark ? '#232325' : '#f4f4f5'
  const borderCol = isDark ? 'rgba(237,237,237,0.1)' : 'rgba(23,23,23,0.1)'
  const inkPrimary = isDark ? '#ededed' : '#171717'
  const inkSecondary = isDark ? '#a1a1a6' : '#525252'
  const inkMuted = isDark ? '#85858b' : '#737373'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semRed = isDark ? '#f26b6b' : '#dc2626'
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

  const loadQueue = useCallback(async () => {
    setLoading(true)
    try {
      const res = await wsFetch('/unverified-dates', { token })
      const payload = res?.data || { total_dates: 0, total_unverified_bills: 0, total_unverified_entries: 0, dates: [] }
      setData(payload)
      // Auto-expand inline pending bills when <= 3 dates so user can act immediately without extra taps
      if (Array.isArray(payload.dates) && payload.dates.length > 0 && payload.dates.length <= 3) {
        setExpandedDates(new Set(payload.dates.map((d) => d.date)))
      }
    } catch (err) {
      addToast?.(err.message || 'Unverified sale dates load nahi ho sakin', 'error')
    } finally {
      setLoading(false)
    }
  }, [token, addToast])

  useEffect(() => {
    loadQueue()
  }, [loadQueue])

  const dates = Array.isArray(data?.dates) ? data.dates : []

  const counts = useMemo(() => ({
    all: dates.length,
    open: dates.filter((d) => !d.is_day_closed).length,
    closed: dates.filter((d) => d.is_day_closed).length
  }), [dates])

  const filteredDates = useMemo(() => {
    return dates.filter((d) => {
      if (filter === 'open') return !d.is_day_closed
      if (filter === 'closed') return d.is_day_closed
      return true
    })
  }, [dates, filter])

  const toggleExpand = (dt) => {
    setExpandedDates((prev) => {
      const next = new Set(prev)
      if (next.has(dt)) next.delete(dt)
      else next.add(dt)
      return next
    })
  }

  const handleVerifySaleBills = async (row) => {
    if (!window.confirm(`${fmtDate(row.date)} ke tamam ${row.unverified_bills} pending Sale Book bills ko Super Admin Verified mark karein?`)) return

    const key = `${row.date}:verify`
    setBusyKey(key)
    try {
      const res = await wsFetch('/verify-date', {
        method: 'POST',
        token,
        body: { date: row.date }
      })
      const d = res?.data || {}
      addToast?.(`🛡️ ${fmtDate(row.date)} — ${d.bills_verified || 0} Sale Book bill(s) verified!`, 'success')
      await loadQueue()
      if (typeof onVerifiedAny === 'function') onVerifiedAny()
    } catch (err) {
      addToast?.(err.message || 'Verify fail ho gaya', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleVerifySingleBill = async (bill) => {
    const key = `bill:${bill.id}`
    setBusyKey(key)
    try {
      await wsFetch(`/bills/${bill.id}/verify`, { method: 'PUT', token })
      addToast?.(`🛡️ Bill #${bill.bill_number} verified!`, 'success')
      await loadQueue()
      if (typeof onVerifiedAny === 'function') onVerifiedAny()
    } catch (err) {
      addToast?.(err.message || 'Bill verify fail ho gaya', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleReopenRow = async (row) => {
    if (typeof onReopenDay !== 'function') return
    const key = `${row.date}:reopen`
    setBusyKey(key)
    try {
      const ok = await onReopenDay(row.date)
      if (ok) await loadQueue()
    } finally {
      setBusyKey('')
    }
  }

  const quickBtn = {
    height: 32,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${borderCol}`,
    background: elevBg,
    color: inkPrimary,
    fontSize: 12,
    fontWeight: 500,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9995,
        background: 'rgba(0,0,0,0.62)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: isMobile ? 'flex-end' : 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 700,
          height: isMobile ? '92dvh' : 'auto',
          maxHeight: isMobile ? '92dvh' : '88vh',
          background: baseBg,
          border: `1px solid ${borderCol}`,
          borderRadius: isMobile ? '16px 16px 0 0' : 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.45)'
        }}
      >
        {/* Header */}
        <div
          style={{
            flexShrink: 0,
            background: cardBg,
            borderBottom: `1px solid ${borderCol}`,
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 600, color: inkPrimary }}>Unverified sale dates</span>
              {!loading && (
                <span
                  style={{
                    fontFamily: fontMono,
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '2px 7px',
                    borderRadius: 6,
                    background: elevBg,
                    border: `1px solid ${borderCol}`,
                    color: (data?.total_dates || 0) > 0 ? semAmber : semGreen
                  }}
                >
                  {data?.total_dates || 0} dates
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: inkMuted, marginTop: 2 }}>
              Sale Book only · {data?.total_unverified_bills || 0} sale bills pending verification
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              onClick={loadQueue}
              disabled={loading}
              aria-label="Refresh list"
              style={{ ...quickBtn, width: 32, padding: 0, justifyContent: 'center', color: inkSecondary, opacity: loading ? 0.5 : 1 }}
            >
              <UiIcon name="refresh" size={15} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              style={{ ...quickBtn, width: 32, padding: 0, justifyContent: 'center', color: inkSecondary }}
            >
              <UiIcon name="x" size={16} />
            </button>
          </div>
        </div>

        {/* Filter Chips */}
        {!loading && dates.length > 0 && (
          <div
            style={{
              flexShrink: 0,
              background: cardBg,
              borderBottom: `1px solid ${borderCol}`,
              padding: '8px 16px',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              overflowX: 'auto',
              WebkitOverflowScrolling: 'touch',
              flexWrap: 'nowrap'
            }}
          >
            {[
              { id: 'all', label: 'All', count: counts.all },
              { id: 'open', label: 'Open', count: counts.open },
              { id: 'closed', label: 'Closed', count: counts.closed }
            ].map((chip) => {
              const active = filter === chip.id
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilter(chip.id)}
                  style={{
                    flexShrink: 0,
                    height: 30,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: active ? 'none' : `1px solid ${borderCol}`,
                    background: active ? inkPrimary : elevBg,
                    color: active ? cardBg : inkSecondary,
                    fontSize: 12,
                    fontWeight: active ? 600 : 400,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    cursor: 'pointer'
                  }}
                >
                  <span>{chip.label}</span>
                  <span style={{ fontFamily: fontMono, fontSize: 11, opacity: active ? 0.85 : 0.7 }}>{chip.count}</span>
                </button>
              )
            })}
          </div>
        )}

        {/* List View Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            padding: '12px 16px calc(20px + env(safe-area-inset-bottom, 0px))',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: inkMuted, fontSize: 13 }}>
              Loading unverified sale dates...
            </div>
          ) : filteredDates.length === 0 ? (
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 12, padding: '36px 20px', textAlign: 'center' }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: elevBg, color: semGreen, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 10 }}>
                <UiIcon name="checkCircle" size={20} />
              </div>
              <div style={{ fontSize: 15, fontWeight: 600, color: inkPrimary }}>
                {dates.length === 0 ? 'All sale dates verified' : 'Is filter mein koi unverified date nahi'}
              </div>
              <div style={{ fontSize: 12, color: inkMuted, marginTop: 4 }}>
                {dates.length === 0
                  ? 'Har date ke Sale Book bills Super Admin verified hain'
                  : 'All tab select kar ke baqi dates dekhein'}
              </div>
            </div>
          ) : (
            filteredDates.map((row) => {
              const wk = formatWeekdayShort(row.date)
              const isRowBusy = busyKey.startsWith(`${row.date}:`)
              const pendingList = Array.isArray(row.pending_bills) ? row.pending_bills : []
              const isExpanded = expandedDates.has(row.date)
              return (
                <div
                  key={row.date}
                  style={{
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    borderLeft: `3px solid ${semAmber}`,
                    borderRadius: 12,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10
                  }}
                >
                  {/* Row Header */}
                  <div
                    onClick={() => toggleExpand(row.date)}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: fontMono, fontSize: 14, fontWeight: 600, color: inkPrimary }}>
                          {fmtDate(row.date)}
                        </span>
                        {wk && (
                          <span style={{ fontSize: 12, color: inkMuted }}>{wk}</span>
                        )}
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            padding: '1px 6px',
                            borderRadius: 6,
                            background: elevBg,
                            color: row.is_day_closed ? inkMuted : semGreen,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}
                        >
                          <span style={{ width: 5, height: 5, borderRadius: '50%', background: row.is_day_closed ? inkMuted : semGreen }} />
                          <span>{row.is_day_closed ? 'Closed' : 'Open'}</span>
                        </span>
                        {row.cross_slips && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              fontFamily: fontMono,
                              padding: '1px 7px',
                              borderRadius: 6,
                              background: row.cross_slips.status === 'verified'
                                ? `${semGreen}1f`
                                : row.cross_slips.status === 'override'
                                  ? `${semAmber}1f`
                                  : elevBg,
                              color: row.cross_slips.status === 'verified'
                                ? semGreen
                                : row.cross_slips.status === 'override'
                                  ? semAmber
                                  : inkMuted,
                              border: `1px solid ${borderCol}`
                            }}
                            title={row.cross_slips.override_reason ? `Override: ${row.cross_slips.override_reason}` : 'Day Book Cross Slips status'}
                          >
                            {row.cross_slips.status === 'verified'
                              ? `Slips ${row.cross_slips.attached_slip_count}/${row.cross_slips.expected_wa_slip_count} ✓`
                              : row.cross_slips.status === 'override'
                                ? `Slips Override (${row.cross_slips.attached_slip_count})`
                                : row.cross_slips.status === 'mismatch'
                                  ? `Slips ${row.cross_slips.attached_slip_count}/${row.cross_slips.expected_wa_slip_count} !`
                                  : `Slips Pending (${row.cross_slips.attached_slip_count || 0})`}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6, fontSize: 12 }}>
                        <span style={{ color: semAmber, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                          {row.unverified_bills}/{row.total_bills} Sale bills unverified
                        </span>
                        {row.sales_total > 0 && (
                          <span style={{ color: inkMuted, fontFamily: fontMono, fontSize: 11 }}>
                            Sales {fmtRs(row.sales_total)}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleExpand(row.date)
                      }}
                      style={{
                        flexShrink: 0,
                        fontFamily: fontMono,
                        fontSize: 12,
                        fontWeight: 600,
                        padding: '4px 8px',
                        borderRadius: 6,
                        background: elevBg,
                        border: `1px solid ${borderCol}`,
                        color: semAmber,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        cursor: 'pointer'
                      }}
                    >
                      <span>{row.unverified_bills} left</span>
                      <span style={{ fontSize: 10 }}>{isExpanded ? '▴' : '▾'}</span>
                    </button>
                  </div>

                  {/* Inline Pending Bills Only (Direct working inside modal!) */}
                  {isExpanded && pendingList.length > 0 && (
                    <div
                      style={{
                        background: baseBg,
                        border: `1px solid ${borderCol}`,
                        borderRadius: 10,
                        padding: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 600, color: inkMuted, display: 'flex', justifyContent: 'space-between', padding: '0 2px' }}>
                        <span>Sirf Pending Bills ({pendingList.length})</span>
                        <span>Direct Photo / Verify</span>
                      </div>
                      {pendingList.map((pb) => {
                        const isReturn = pb.bill_category === 'sale_return'
                        const isBillBusy = busyKey === `bill:${pb.id}`
                        const hasPhoto = Boolean(pb.photo_url || (pb.all_photos && pb.all_photos.length > 0))
                        return (
                          <div
                            key={pb.id}
                            style={{
                              background: cardBg,
                              border: `1px solid ${borderCol}`,
                              borderRadius: 8,
                              padding: '8px 10px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              flexWrap: 'wrap'
                            }}
                          >
                            <div style={{ minWidth: 0, flex: '1 1 170px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span style={{ fontFamily: fontMono, fontSize: 13, fontWeight: 700, color: isReturn ? semRed : inkPrimary }}>
                                  #{pb.bill_number}
                                </span>
                                <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 5, background: elevBg, color: isReturn ? semRed : pb.payment_terms === 'cash' ? semGreen : semAmber }}>
                                  {isReturn ? 'Return' : pb.payment_terms === 'cash' ? 'Cash' : 'Credit'}
                                </span>
                                <span style={{ fontFamily: fontMono, fontSize: 12, fontWeight: 700, color: isReturn ? semRed : inkPrimary }}>
                                  {isReturn ? '-' : ''}{fmtRs(pb.total_amount)}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, fontWeight: 600, color: inkPrimary, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {pb.party_name}{pb.party_city ? ` (${pb.party_city})` : ''}
                              </div>
                              {pb.notes && (
                                <div style={{ fontSize: 11, color: inkMuted, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {pb.notes}
                                </div>
                              )}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                              {onPreviewPhoto && (
                                <button
                                  type="button"
                                  onClick={() => onPreviewPhoto(
                                    pb.photo_url || '',
                                    `Bill #${pb.bill_number} — ${pb.party_name}`,
                                    pb.all_photos || [],
                                    { bill: pb, isDayClosed: row.is_day_closed }
                                  )}
                                  style={{
                                    height: 28,
                                    padding: '0 8px',
                                    borderRadius: 7,
                                    border: `1px solid ${borderCol}`,
                                    background: elevBg,
                                    color: hasPhoto ? inkPrimary : semAmber,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    cursor: 'pointer'
                                  }}
                                >
                                  <UiIcon name="camera" size={12} />
                                  <span>{hasPhoto ? 'Photo' : '+ Photo'}</span>
                                </button>
                              )}
                              {typeof onEditBill === 'function' && (
                                <button
                                  type="button"
                                  onClick={() => onEditBill(pb, { isDayClosed: row.is_day_closed })}
                                  style={{
                                    height: 28,
                                    padding: '0 8px',
                                    borderRadius: 7,
                                    border: `1px solid ${borderCol}`,
                                    background: elevBg,
                                    color: inkPrimary,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    cursor: 'pointer'
                                  }}
                                >
                                  <UiIcon name="edit" size={12} />
                                  <span>Edit</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBillBusy}
                                onClick={() => handleVerifySingleBill(pb)}
                                style={{
                                  height: 28,
                                  padding: '0 9px',
                                  borderRadius: 7,
                                  border: 'none',
                                  background: semGreen,
                                  color: isDark ? '#0b1711' : '#ffffff',
                                  fontSize: 11,
                                  fontWeight: 600,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  cursor: 'pointer',
                                  opacity: isBillBusy ? 0.6 : 1
                                }}
                              >
                                <UiIcon name="checkCircle" size={12} />
                                <span>{isBillBusy ? '...' : 'Verify'}</span>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* 1-Tap Sale Book Quickies */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 8, borderTop: `1px solid ${borderCol}` }}>
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToDate?.(row.date, 'bills', { verifyFilter: 'pending' })
                        onClose()
                      }}
                      style={{ ...quickBtn, borderColor: 'rgba(245,158,11,0.45)', color: semAmber, fontWeight: 600 }}
                      title="Sales Bills khol kar sirf Unverified / Pending bills dikhaye"
                    >
                      <UiIcon name="receipt" size={14} />
                      <span>Open Unverified Only ({row.unverified_bills})</span>
                    </button>
                    {row.is_day_closed && onReopenDay && (
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => handleReopenRow(row)}
                        style={{ ...quickBtn, color: semAmber }}
                      >
                        <UiIcon name="unlock" size={14} />
                        <span>{busyKey === `${row.date}:reopen` ? 'Opening...' : 'Open Day'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => handleVerifySaleBills(row)}
                      style={{
                        ...quickBtn,
                        marginLeft: 'auto',
                        border: 'none',
                        background: semGreen,
                        color: isDark ? '#0b1711' : '#ffffff',
                        fontWeight: 600,
                        opacity: isRowBusy ? 0.6 : 1
                      }}
                    >
                      <UiIcon name="checkCircle" size={14} />
                      <span>{busyKey === `${row.date}:verify` ? 'Verifying...' : `Verify All (${row.unverified_bills})`}</span>
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
