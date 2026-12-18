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
  onVerifiedAny
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const [loading, setLoading] = useState(true)
  const [data, setData] = useState(null)
  const [filter, setFilter] = useState('all') // 'all' | 'bills' | 'daybook' | 'open' | 'closed'
  const [busyKey, setBusyKey] = useState('')

  const baseBg = isDark ? '#141415' : '#fafafa'
  const cardBg = isDark ? '#19191b' : '#ffffff'
  const elevBg = isDark ? '#232325' : '#f4f4f5'
  const borderCol = isDark ? 'rgba(237,237,237,0.1)' : 'rgba(23,23,23,0.1)'
  const inkPrimary = isDark ? '#ededed' : '#171717'
  const inkSecondary = isDark ? '#a1a1a6' : '#525252'
  const inkMuted = isDark ? '#85858b' : '#737373'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semBlue = isDark ? '#60a5fa' : '#2563eb'
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

  const loadQueue = useCallback(async () => {
    setLoading(true)
    try {
      const res = await wsFetch('/unverified-dates', { token })
      setData(res?.data || { total_dates: 0, total_unverified_bills: 0, total_unverified_daybook: 0, total_unverified_entries: 0, dates: [] })
    } catch (err) {
      addToast?.(err.message || 'Unverified dates load nahi ho sakin', 'error')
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
    bills: dates.filter((d) => d.unverified_bills > 0).length,
    daybook: dates.filter((d) => d.unverified_daybook > 0).length,
    open: dates.filter((d) => !d.is_day_closed).length,
    closed: dates.filter((d) => d.is_day_closed).length
  }), [dates])

  const filteredDates = useMemo(() => {
    return dates.filter((d) => {
      if (filter === 'bills') return d.unverified_bills > 0
      if (filter === 'daybook') return d.unverified_daybook > 0
      if (filter === 'open') return !d.is_day_closed
      if (filter === 'closed') return d.is_day_closed
      return true
    })
  }, [dates, filter])

  const handleVerifyScope = async (row, scope = 'all') => {
    const scopeLabel = scope === 'bills'
      ? `${row.unverified_bills} Bills`
      : scope === 'daybook'
        ? `${row.unverified_daybook} Day Book entries`
        : `tamam ${row.total_unverified} entries (Bills + Day Book)`
    if (!window.confirm(`${fmtDate(row.date)} ki ${scopeLabel} ko Super Admin Verified mark karein?`)) return

    const key = `${row.date}:${scope}`
    setBusyKey(key)
    try {
      const res = await wsFetch('/verify-date', {
        method: 'POST',
        token,
        body: { date: row.date, scope }
      })
      const changed = (res?.data?.bills_verified || 0) + (res?.data?.daybook_verified || 0)
      addToast?.(`${fmtDate(row.date)}: ${changed} entries verified mark ho gayin`, 'success')
      await loadQueue()
      if (typeof onVerifiedAny === 'function') await onVerifiedAny()
    } catch (err) {
      addToast?.(err.message, 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleReopenRow = async (row) => {
    if (!onReopenDay) return
    setBusyKey(`${row.date}:reopen`)
    try {
      const ok = await onReopenDay(row.date)
      if (ok !== false) {
        await loadQueue()
      }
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
        zIndex: 1340,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex',
        alignItems: isMobile ? 'stretch' : 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 16
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 680,
          height: isMobile ? '100dvh' : 'auto',
          maxHeight: isMobile ? '100dvh' : '88vh',
          background: baseBg,
          color: inkPrimary,
          border: isMobile ? 'none' : `1px solid ${borderCol}`,
          borderRadius: isMobile ? 0 : 16,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
        }}
      >
        {/* Top Bar */}
        <div
          style={{
            flexShrink: 0,
            background: cardBg,
            borderBottom: `1px solid ${borderCol}`,
            paddingTop: isMobile ? 'max(12px, env(safe-area-inset-top))' : 14,
            paddingBottom: 12,
            paddingLeft: 16,
            paddingRight: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 600, color: inkPrimary }}>Unverified dates</span>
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
              {data?.total_unverified_entries || 0} pending ({data?.total_unverified_bills || 0} bills · {data?.total_unverified_daybook || 0} day book)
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

        {/* Filter Chips (1-Row Swipeable) */}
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
              { id: 'bills', label: 'Bills', count: counts.bills },
              { id: 'daybook', label: 'Day Book', count: counts.daybook },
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
              Loading unverified dates...
            </div>
          ) : filteredDates.length === 0 ? (
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 12, padding: '36px 20px', textAlign: 'center' }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: elevBg, color: semGreen, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 10 }}>
                <UiIcon name="checkCircle" size={20} />
              </div>
              <div style={{ fontSize: 15, fontWeight: 600, color: inkPrimary }}>
                {dates.length === 0 ? 'All dates verified' : 'Is filter mein koi unverified date nahi'}
              </div>
              <div style={{ fontSize: 12, color: inkMuted, marginTop: 4 }}>
                {dates.length === 0
                  ? 'Har date ki bills aur day book entries verified hain'
                  : 'All tab select kar ke baqi dates dekhein'}
              </div>
            </div>
          ) : (
            filteredDates.map((row) => {
              const wk = formatWeekdayShort(row.date)
              const isRowBusy = busyKey.startsWith(`${row.date}:`)
              return (
                <div
                  key={row.date}
                  style={{
                    background: cardBg,
                    border: `1px solid ${borderCol}`,
                    borderLeft: `3px solid ${row.unverified_bills > 0 ? semAmber : semBlue}`,
                    borderRadius: 12,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10
                  }}
                >
                  {/* Row Header */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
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
                      </div>

                      {/* Pending Counts Breakdown */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6, fontSize: 12 }}>
                        {row.unverified_bills > 0 && (
                          <span style={{ color: semAmber, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                            {row.unverified_bills}/{row.total_bills} Bills unverified
                          </span>
                        )}
                        {row.unverified_daybook > 0 && (
                          <span style={{ color: semBlue, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                            {row.unverified_daybook}/{row.total_daybook} Day Book unverified
                          </span>
                        )}
                        {row.sales_total > 0 && (
                          <span style={{ color: inkMuted, fontFamily: fontMono, fontSize: 11 }}>
                            Sales {fmtRs(row.sales_total)}
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      style={{
                        flexShrink: 0,
                        fontFamily: fontMono,
                        fontSize: 12,
                        fontWeight: 600,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: elevBg,
                        border: `1px solid ${borderCol}`,
                        color: semAmber
                      }}
                    >
                      {row.total_unverified} left
                    </span>
                  </div>

                  {/* 1-Tap Quickies Bar */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 8, borderTop: `1px solid ${borderCol}` }}>
                    {row.unverified_bills > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToDate?.(row.date, 'bills')
                          onClose()
                        }}
                        style={quickBtn}
                      >
                        <UiIcon name="receipt" size={14} style={{ color: inkSecondary }} />
                        <span>Bills</span>
                      </button>
                    )}
                    {row.unverified_daybook > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToDate?.(row.date, 'daybook')
                          onClose()
                        }}
                        style={quickBtn}
                      >
                        <UiIcon name="book" size={14} style={{ color: inkSecondary }} />
                        <span>Day Book</span>
                      </button>
                    )}
                    {row.unverified_bills > 0 && row.unverified_daybook > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleVerifyScope(row, 'bills')}
                          style={{ ...quickBtn, color: semAmber }}
                        >
                          <UiIcon name="check" size={14} />
                          <span>Bills ({row.unverified_bills})</span>
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleVerifyScope(row, 'daybook')}
                          style={{ ...quickBtn, color: semBlue }}
                        >
                          <UiIcon name="check" size={14} />
                          <span>Day Book ({row.unverified_daybook})</span>
                        </button>
                      </>
                    )}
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
                      onClick={() => handleVerifyScope(row, 'all')}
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
                      <span>{busyKey === `${row.date}:all` ? 'Verifying...' : `Verify All (${row.total_unverified})`}</span>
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
