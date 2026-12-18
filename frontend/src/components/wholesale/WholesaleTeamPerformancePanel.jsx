import React, { useState, useEffect, useMemo, useCallback } from 'react'
import { useApp } from '../../context/AppContext'
import { wsFetch, fmtDate } from './wholesaleHelpers'
import { fmtDurationShort, fmtClockTime } from './WholesaleSessionBar'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

function shortDayLabel(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}` : ymd
}

function fmtSpeed(secPerItem, unitLabel) {
  const s = Math.max(0, Math.round(Number(secPerItem) || 0))
  if (!s) return '—'
  if (s >= 60) {
    const mins = Math.floor(s / 60)
    const rem = s % 60
    return rem >= 5 ? `${mins}m ${rem}s/${unitLabel}` : `${mins}m/${unitLabel}`
  }
  return `${s}s/${unitLabel}`
}

export default function WholesaleTeamPerformancePanel({
  token,
  addToast,
  compact = false,
  refreshSignal = 0
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const [days, setDays] = useState(14)
  const [operator, setOperator] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [selectedDay, setSelectedDay] = useState('')
  const [showDrawer, setShowDrawer] = useState(false)
  const [expandedDrawerDate, setExpandedDrawerDate] = useState('')

  const baseBg = isDark ? '#141415' : '#fafafa'
  const cardBg = isDark ? '#19191b' : '#ffffff'
  const elevBg = isDark ? '#232325' : '#f4f4f5'
  const borderCol = isDark ? 'rgba(237,237,237,0.1)' : 'rgba(23,23,23,0.1)'
  const inkPrimary = isDark ? '#ededed' : '#171717'
  const inkSecondary = isDark ? '#a1a1a6' : '#525252'
  const inkMuted = isDark ? '#85858b' : '#737373'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const colSales = '#6366f1'
  const colDayBook = '#0ea5e9'
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

  const loadData = useCallback(async () => {
    if (!token) return
    setLoading(true)
    try {
      const qs = new URLSearchParams({ days: String(days) })
      if (operator) qs.set('operator', operator)
      const res = await wsFetch(`/work-sessions/performance?${qs.toString()}`, { token })
      const payload = res?.data || null
      setData(payload)
      if (payload?.daily?.length) {
        const lastWithData = [...payload.daily].reverse().find((d) => d.total_seconds > 0 || d.rounds?.length > 0)
        setSelectedDay((cur) => {
          if (cur && payload.daily.some((d) => d.date === cur)) return cur
          return lastWithData?.date || payload.daily[payload.daily.length - 1].date
        })
      }
    } catch (err) {
      addToast?.(err.message || 'Performance data load nahi ho saka', 'error')
    } finally {
      setLoading(false)
    }
  }, [token, days, operator, addToast])

  useEffect(() => {
    loadData()
  }, [loadData, refreshSignal])

  const daily = Array.isArray(data?.daily) ? data.daily : []
  const summary = data?.summary || {}
  const liveSessions = Array.isArray(data?.live_sessions) ? data.live_sessions : []
  const operators = Array.isArray(data?.operators) ? data.operators : []

  const maxTotalSec = useMemo(() => {
    const m = Math.max(60, ...daily.map((d) => Number(d.total_seconds) || 0))
    return m
  }, [daily])

  const selectedDayObj = useMemo(
    () => daily.find((d) => d.date === selectedDay) || null,
    [daily, selectedDay]
  )

  const drawerDays = useMemo(
    () => [...daily].reverse().filter((d) => d.total_seconds > 0 || d.rounds?.length > 0 || d.bills_count > 0 || d.daybook_count > 0),
    [daily]
  )

  return (
    <div
      style={{
        background: cardBg,
        border: `1px solid ${borderCol}`,
        borderRadius: 12,
        padding: compact ? 12 : 16,
        marginTop: compact ? 0 : 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <div style={{ width: 30, height: 30, borderRadius: 8, background: elevBg, color: inkPrimary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <UiIcon name="clock" size={16} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: compact ? 14 : 15, fontWeight: 600, color: inkPrimary, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>Team session performance</span>
              {liveSessions.length > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: 99,
                    background: 'rgba(34,197,94,0.14)',
                    color: semGreen,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4
                  }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: semGreen }} />
                  <span>{liveSessions.length} Live</span>
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: inkMuted }}>
              Day-wise Sales vs Day Book recording speed · Super Admin only
            </div>
          </div>
        </div>

        {/* Range + Operator + Full Breakdown Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', background: elevBg, borderRadius: 7, padding: 2, border: `1px solid ${borderCol}` }}>
            {[7, 14, 30].map((dVal) => (
              <button
                key={dVal}
                type="button"
                onClick={() => setDays(dVal)}
                style={{
                  border: 'none',
                  borderRadius: 5,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  fontFamily: fontMono,
                  cursor: 'pointer',
                  background: days === dVal ? inkPrimary : 'transparent',
                  color: days === dVal ? cardBg : inkSecondary
                }}
              >
                {dVal}D
              </button>
            ))}
          </div>

          {operators.length > 1 && (
            <select
              value={operator}
              onChange={(e) => setOperator(e.target.value)}
              style={{
                height: 28,
                padding: '0 8px',
                borderRadius: 7,
                border: `1px solid ${borderCol}`,
                background: elevBg,
                color: inkPrimary,
                fontSize: 11,
                fontWeight: 500
              }}
            >
              <option value="">All team</option>
              {operators.map((op) => (
                <option key={op} value={op}>{op}</option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setShowDrawer(true)}
            style={{
              height: 28,
              padding: '0 10px',
              borderRadius: 7,
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkPrimary,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            Full Breakdown
          </button>

          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            aria-label="Refresh performance"
            style={{
              width: 28,
              height: 28,
              borderRadius: 7,
              border: `1px solid ${borderCol}`,
              background: elevBg,
              color: inkSecondary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              opacity: loading ? 0.5 : 1
            }}
          >
            <UiIcon name="refresh" size={13} />
          </button>
        </div>
      </div>

      {/* Live Working Banner (if someone is recording right now) */}
      {liveSessions.length > 0 && (
        <div
          style={{
            background: baseBg,
            border: `1px solid rgba(34,197,94,0.35)`,
            borderLeft: `3px solid ${semGreen}`,
            borderRadius: 9,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          {liveSessions.map((ls) => (
            <div key={ls.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: ls.status === 'active' ? semGreen : semAmber }} />
                <strong style={{ color: inkPrimary }}>{ls.operator_username}</strong>
                <span style={{ color: ls.session_type === 'daybook' ? colDayBook : colSales, fontWeight: 600 }}>
                  {ls.session_type === 'daybook' ? 'Day Book' : 'Sales'}
                </span>
                <span style={{ color: inkMuted, fontFamily: fontMono, fontSize: 11 }}>({fmtDate(ls.work_date)})</span>
                <span style={{ fontSize: 11, color: ls.status === 'active' ? semGreen : semAmber }}>
                  {ls.status === 'active' ? 'Recording now' : 'Paused'}
                </span>
              </div>
              <div style={{ fontFamily: fontMono, fontSize: 11, color: inkPrimary, fontWeight: 600 }}>
                Active {fmtDurationShort(ls.live_active_seconds)} · Started {fmtClockTime(ls.started_at)}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 4-Metric KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: compact || isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: 8 }}>
        <div style={{ background: baseBg, border: `1px solid ${borderCol}`, borderRadius: 9, padding: '9px 10px' }}>
          <div style={{ fontSize: 11, color: inkMuted }}>Avg daily total</div>
          <div style={{ fontFamily: fontMono, fontSize: 17, fontWeight: 700, color: inkPrimary, marginTop: 2 }}>
            {fmtDurationShort(summary.avg_daily_total_seconds)}
          </div>
          <div style={{ fontSize: 10, color: inkMuted, marginTop: 2, fontFamily: fontMono }}>
            S {fmtDurationShort(summary.avg_sales_seconds)} · DB {fmtDurationShort(summary.avg_daybook_seconds)}
          </div>
        </div>

        <div style={{ background: baseBg, border: `1px solid ${borderCol}`, borderRadius: 9, padding: '9px 10px' }}>
          <div style={{ fontSize: 11, color: inkMuted }}>Sales speed</div>
          <div style={{ fontFamily: fontMono, fontSize: 17, fontWeight: 700, color: colSales, marginTop: 2 }}>
            {fmtSpeed(summary.avg_seconds_per_bill, 'bill')}
          </div>
          <div style={{ fontSize: 10, color: inkMuted, marginTop: 2 }}>
            {summary.total_bills_tracked || 0} bills tracked
          </div>
        </div>

        <div style={{ background: baseBg, border: `1px solid ${borderCol}`, borderRadius: 9, padding: '9px 10px' }}>
          <div style={{ fontSize: 11, color: inkMuted }}>Day Book speed</div>
          <div style={{ fontFamily: fontMono, fontSize: 17, fontWeight: 700, color: colDayBook, marginTop: 2 }}>
            {fmtSpeed(summary.avg_seconds_per_daybook, 'entry')}
          </div>
          <div style={{ fontSize: 10, color: inkMuted, marginTop: 2 }}>
            {summary.total_daybook_tracked || 0} entries tracked
          </div>
        </div>

        <div style={{ background: baseBg, border: `1px solid ${borderCol}`, borderRadius: 9, padding: '9px 10px' }}>
          <div style={{ fontSize: 11, color: inkMuted }}>Total paused / idle</div>
          <div style={{ fontFamily: fontMono, fontSize: 17, fontWeight: 700, color: semAmber, marginTop: 2 }}>
            {fmtDurationShort(summary.total_paused_seconds)}
          </div>
          <div style={{ fontSize: 10, color: inkMuted, marginTop: 2 }}>
            {summary.tracked_days_count || 0} tracked day(s)
          </div>
        </div>
      </div>

      {/* Stacked Bar Graph (Sales vs Day Book per Date) */}
      <div style={{ background: baseBg, border: `1px solid ${borderCol}`, borderRadius: 10, padding: '10px 10px 8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, fontSize: 11 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: inkSecondary }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: colSales }} />
              <span>Sales</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: inkSecondary }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: colDayBook }} />
              <span>Day Book</span>
            </span>
          </div>
          <span style={{ fontFamily: fontMono, fontSize: 10, color: inkMuted }}>
            Peak {fmtDurationShort(maxTotalSec)} · Tap bar for detail
          </span>
        </div>

        {loading && !data ? (
          <div style={{ height: 112, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: inkMuted }}>
            Loading session graph...
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: days > 14 ? 3 : 5, height: 118, paddingTop: 14 }}>
            {daily.map((d) => {
              const totalH = Math.round(((Number(d.total_seconds) || 0) / maxTotalSec) * 86)
              const salesH = d.total_seconds > 0
                ? Math.max(d.sales_seconds > 0 ? 3 : 0, Math.round((d.sales_seconds / d.total_seconds) * totalH))
                : 0
              const dbH = d.total_seconds > 0
                ? Math.max(d.daybook_seconds > 0 ? 3 : 0, totalH - salesH)
                : 0
              const isSelected = d.date === selectedDay
              const showTickLabel = days <= 14 || daily.indexOf(d) % 3 === 0 || d.date === daily[daily.length - 1]?.date

              return (
                <button
                  key={d.date}
                  type="button"
                  onClick={() => setSelectedDay(d.date)}
                  title={`${fmtDate(d.date)} · Sales ${fmtDurationShort(d.sales_seconds)} · Day Book ${fmtDurationShort(d.daybook_seconds)} · Total ${fmtDurationShort(d.total_seconds)}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: '100%',
                    border: 'none',
                    background: isSelected ? (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(23,23,23,0.05)') : 'transparent',
                    borderRadius: 6,
                    padding: '2px 1px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'flex-end',
                    alignItems: 'center',
                    gap: 4,
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ width: '100%', maxWidth: 24, height: 88, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center' }}>
                    {d.total_seconds > 0 ? (
                      <div
                        style={{
                          width: '100%',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'flex-end',
                          borderRadius: 4,
                          overflow: 'hidden',
                          outline: isSelected ? `1.5px solid ${inkPrimary}` : 'none'
                        }}
                      >
                        {dbH > 0 && <div style={{ width: '100%', height: dbH, background: colDayBook }} />}
                        {salesH > 0 && <div style={{ width: '100%', height: salesH, background: colSales }} />}
                      </div>
                    ) : (
                      <div style={{ width: '70%', height: 2, borderRadius: 1, background: borderCol }} />
                    )}
                  </div>
                  <span
                    style={{
                      fontFamily: fontMono,
                      fontSize: 9,
                      color: isSelected ? inkPrimary : inkMuted,
                      fontWeight: isSelected ? 700 : 400,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      opacity: showTickLabel ? 1 : 0
                    }}
                  >
                    {shortDayLabel(d.date)}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Selected Day Snapshot */}
      {selectedDayObj && (
        <div
          style={{
            background: baseBg,
            border: `1px solid ${borderCol}`,
            borderRadius: 9,
            padding: '9px 11px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 12
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: fontMono, fontWeight: 700, color: inkPrimary }}>{fmtDate(selectedDayObj.date)}</span>
              {selectedDayObj.first_start && (
                <span style={{ fontFamily: fontMono, fontSize: 11, color: inkMuted }}>
                  {fmtClockTime(selectedDayObj.first_start)} → {fmtClockTime(selectedDayObj.last_end)}
                </span>
              )}
              {selectedDayObj.operators?.length > 0 && (
                <span style={{ fontSize: 11, color: inkSecondary }}>· {selectedDayObj.operators.join(', ')}</span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontFamily: fontMono, fontSize: 11 }}>
              <span style={{ color: colSales, fontWeight: 600 }}>Sales {fmtDurationShort(selectedDayObj.sales_seconds)}</span>
              <span style={{ color: colDayBook, fontWeight: 600 }}>Day Book {fmtDurationShort(selectedDayObj.daybook_seconds)}</span>
              <span style={{ color: inkPrimary, fontWeight: 700 }}>Total {fmtDurationShort(selectedDayObj.total_seconds)}</span>
              {selectedDayObj.paused_seconds > 0 && (
                <span style={{ color: semAmber }}>Paused {fmtDurationShort(selectedDayObj.paused_seconds)}</span>
              )}
            </div>
          </div>
          <div style={{ fontSize: 11, color: inkMuted, fontFamily: fontMono, textAlign: 'right' }}>
            <div>{selectedDayObj.bills_count} bills · {selectedDayObj.daybook_count} DB</div>
            {selectedDayObj.sec_per_bill > 0 && (
              <div style={{ color: inkSecondary }}>{fmtSpeed(selectedDayObj.sec_per_bill, 'bill')}</div>
            )}
          </div>
        </div>
      )}

      {/* Full Day-Wise Breakdown Drawer / Modal */}
      {showDrawer && (
        <div
          onClick={() => setShowDrawer(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            background: 'rgba(0,0,0,0.64)',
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
              maxWidth: isMobile ? '100%' : 760,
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
              <div>
                <div style={{ fontSize: 15, fontWeight: 600, color: inkPrimary }}>Day-wise team session breakdown</div>
                <div style={{ fontSize: 11, color: inkMuted, marginTop: 2 }}>
                  Last {days} days · Active time, paused time, wall-clock Start → End & round details
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDrawer(false)}
                aria-label="Close breakdown"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: elevBg,
                  color: inkSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                <UiIcon name="x" size={16} />
              </button>
            </div>

            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                WebkitOverflowScrolling: 'touch',
                padding: '12px 16px calc(20px + env(safe-area-inset-bottom, 0px))',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              {drawerDays.length === 0 ? (
                <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 12, padding: 32, textAlign: 'center', fontSize: 13, color: inkMuted }}>
                  Is date range mein abhi koi recorded session nahi hai — team jab Sales ya Day Book par kaam shuru karegi to har din ka timing automatic yahan record hoga.
                </div>
              ) : (
                drawerDays.map((d) => {
                  const isExp = expandedDrawerDate === d.date
                  return (
                    <div
                      key={d.date}
                      style={{
                        background: cardBg,
                        border: `1px solid ${borderCol}`,
                        borderRadius: 10,
                        overflow: 'hidden'
                      }}
                    >
                      <div
                        onClick={() => setExpandedDrawerDate((cur) => (cur === d.date ? '' : d.date))}
                        style={{
                          padding: '10px 12px',
                          cursor: 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap'
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <span style={{ fontFamily: fontMono, fontSize: 13, fontWeight: 700, color: inkPrimary }}>{fmtDate(d.date)}</span>
                            {d.has_live && (
                              <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 99, background: 'rgba(34,197,94,0.14)', color: semGreen }}>
                                Live
                              </span>
                            )}
                            {d.first_start && (
                              <span style={{ fontFamily: fontMono, fontSize: 11, color: inkMuted }}>
                                {fmtClockTime(d.first_start)} → {fmtClockTime(d.last_end)}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4, fontFamily: fontMono, fontSize: 11 }}>
                            <span style={{ color: colSales, fontWeight: 600 }}>Sales {fmtDurationShort(d.sales_seconds)}</span>
                            <span style={{ color: colDayBook, fontWeight: 600 }}>Day Book {fmtDurationShort(d.daybook_seconds)}</span>
                            <span style={{ color: inkPrimary, fontWeight: 700 }}>Total {fmtDurationShort(d.total_seconds)}</span>
                            {d.paused_seconds > 0 && (
                              <span style={{ color: semAmber }}>Paused {fmtDurationShort(d.paused_seconds)} ({d.pause_count}x)</span>
                            )}
                          </div>
                        </div>

                        <div style={{ textAlign: 'right', fontFamily: fontMono, fontSize: 11 }}>
                          <div style={{ color: inkSecondary }}>{d.bills_count} bills · {d.daybook_count} DB</div>
                          <div style={{ color: inkMuted, fontSize: 10 }}>
                            {d.operators?.join(', ') || 'No session'}{d.rounds?.length ? ` · ${d.rounds.length} round(s) ${isExp ? '▴' : '▾'}` : ''}
                          </div>
                        </div>
                      </div>

                      {isExp && Array.isArray(d.rounds) && d.rounds.length > 0 && (
                        <div style={{ borderTop: `1px solid ${borderCol}`, background: baseBg, padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {d.rounds.map((r, rIdx) => (
                            <div
                              key={r.id || rIdx}
                              style={{
                                background: cardBg,
                                border: `1px solid ${borderCol}`,
                                borderRadius: 8,
                                padding: '7px 10px',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 8,
                                flexWrap: 'wrap',
                                fontSize: 11,
                                fontFamily: fontMono
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700, color: r.session_type === 'daybook' ? colDayBook : colSales }}>
                                  {r.session_type === 'daybook' ? 'Day Book' : 'Sales'}
                                </span>
                                <span style={{ color: inkPrimary }}>
                                  {fmtClockTime(r.started_at)} → {r.status === 'completed' ? fmtClockTime(r.ended_at || r.last_activity_at) : r.status.toUpperCase()}
                                </span>
                                <span style={{ color: inkMuted }}>· {r.operator_username}</span>
                                <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: elevBg, color: inkMuted }}>
                                  {r.start_mode === 'auto' ? 'Auto' : 'Manual'}
                                </span>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <strong style={{ color: semGreen }}>Active {fmtDurationShort(r.active_seconds)}</strong>
                                {r.paused_seconds > 0 && (
                                  <span style={{ color: semAmber }}>Pause {fmtDurationShort(r.paused_seconds)}</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
