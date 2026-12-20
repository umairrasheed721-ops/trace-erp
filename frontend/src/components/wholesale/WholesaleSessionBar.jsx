import React, { useState, useEffect, useRef, useCallback } from 'react'
import { useApp } from '../../context/AppContext'
import { wsFetch, fmtDate } from './wholesaleHelpers'
import { UiIcon } from '../UiIcon'

const IDLE_PAUSE_MS = 180 * 1000 // 3 minutes inactivity triggers auto-pause
const HEARTBEAT_MS = 30 * 1000 // Lightweight 30s heartbeat only while active

export function fmtDurationShort(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  if (s === 0) return '0m'
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`
  if (mins > 0) return secs >= 30 && mins < 10 ? `${mins}m ${secs}s` : `${mins}m`
  return `${secs}s`
}

export function fmtDurationClock(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

export function fmtClockTime(dtStr) {
  const s = String(dtStr || '').trim()
  const m = s.match(/(\d{2}):(\d{2})/)
  if (!m) return ''
  let h = Number(m[1])
  const min = m[2]
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${min} ${ampm}`
}

export function notifyWorkSessionActivity() {
  try {
    window.dispatchEvent(new Event('ws-work-session-sync'))
  } catch (_) {}
}

export default function WholesaleSessionBar({
  workDate,
  sessionType = 'sales', // 'sales' | 'daybook'
  token,
  addToast,
  isDayClosed = false,
  compact = false,
  refreshSignal = 0,
  onSessionChanged = null,
  crossSlipsSummary = null,
  onCrossSlipsRequired = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'

  const [session, setSession] = useState(null)
  const [dateTotals, setDateTotals] = useState(null)
  const [displayActiveSec, setDisplayActiveSec] = useState(0)
  const [displayPausedSec, setDisplayPausedSec] = useState(0)
  const [busy, setBusy] = useState(false)

  const lastActivityMsRef = useRef(Date.now())
  const pauseReasonRef = useRef('') // 'auto_idle' | 'manual'
  const autoResumingRef = useRef(false)
  const sessionRef = useRef(null)
  sessionRef.current = session

  const syncFromServer = useCallback(async () => {
    if (!token || !workDate) return
    try {
      const res = await wsFetch(`/work-sessions/active?date=${encodeURIComponent(workDate)}`, { token })
      const d = res?.data
      if (!d) return
      const cur = sessionType === 'daybook' ? d.daybook : d.sales
      setSession(cur || null)
      setDateTotals(d.date_totals || null)
      setDisplayActiveSec(Number(cur?.live_active_seconds || cur?.active_seconds || 0))
      setDisplayPausedSec(Number(cur?.live_paused_seconds || cur?.paused_seconds || 0))
      if (cur?.status === 'active') {
        lastActivityMsRef.current = Date.now()
        pauseReasonRef.current = ''
      }
    } catch (_) {}
  }, [token, workDate, sessionType])

  useEffect(() => {
    syncFromServer()
  }, [syncFromServer, refreshSignal])

  // Listen for auto-started sessions triggered by saving a bill / daybook entry / AI scan
  useEffect(() => {
    const onSync = () => syncFromServer()
    window.addEventListener('ws-work-session-sync', onSync)
    return () => window.removeEventListener('ws-work-session-sync', onSync)
  }, [syncFromServer])

  const handleStartOrResume = useCallback(async (mode = 'manual') => {
    if (!token || !workDate || isDayClosed) return
    setBusy(true)
    try {
      const res = await wsFetch('/work-sessions/start', {
        method: 'POST',
        token,
        body: { work_date: workDate, session_type: sessionType, start_mode: mode }
      })
      const cur = res?.data || null
      setSession(cur)
      setDisplayActiveSec(Number(cur?.live_active_seconds || cur?.active_seconds || 0))
      setDisplayPausedSec(Number(cur?.live_paused_seconds || cur?.paused_seconds || 0))
      lastActivityMsRef.current = Date.now()
      pauseReasonRef.current = ''
      await syncFromServer()
      onSessionChanged?.()
    } catch (err) {
      if (mode === 'manual') addToast?.(err.message || 'Session start fail ho gaya', 'error')
    } finally {
      setBusy(false)
    }
  }, [token, workDate, sessionType, isDayClosed, addToast, syncFromServer, onSessionChanged])

  const handlePause = useCallback(async (reason = 'manual', idleTailSec = 0) => {
    const cur = sessionRef.current
    if (!token || !cur || cur.status !== 'active') return
    if (reason === 'manual') setBusy(true)
    try {
      const res = await wsFetch('/work-sessions/pause', {
        method: 'POST',
        token,
        body: {
          id: cur.id,
          work_date: workDate,
          session_type: sessionType,
          reason,
          idle_tail_seconds: idleTailSec
        }
      })
      const updated = res?.data || null
      pauseReasonRef.current = reason
      setSession(updated)
      setDisplayActiveSec(Number(updated?.live_active_seconds || updated?.active_seconds || 0))
      setDisplayPausedSec(Number(updated?.live_paused_seconds || updated?.paused_seconds || 0))
      if (reason === 'auto_idle') {
        addToast?.(`⏸️ 3 min inactivity par ${sessionType === 'daybook' ? 'Day Book' : 'Sales'} session auto-pause ho gaya — activity shuru hote hi khud resume hoga`, 'info')
      }
      onSessionChanged?.()
    } catch (_) {
    } finally {
      if (reason === 'manual') setBusy(false)
    }
  }, [token, workDate, sessionType, addToast, onSessionChanged])

  const handleEnd = useCallback(async () => {
    const cur = sessionRef.current
    if (!token || !cur) return
    setBusy(true)
    try {
      const res = await wsFetch('/work-sessions/end', {
        method: 'POST',
        token,
        body: { id: cur.id, work_date: workDate, session_type: sessionType, end_mode: 'manual' }
      })
      const done = res?.data
      setSession(null)
      pauseReasonRef.current = ''
      addToast?.(
        `✅ ${sessionType === 'daybook' ? 'Day Book' : 'Sales'} session complete (${fmtDurationShort(done?.active_seconds || displayActiveSec)})`,
        'success'
      )
      await syncFromServer()
      onSessionChanged?.()
    } catch (err) {
      addToast?.(err.message || 'Session end fail ho gaya', 'error')
      if (err?.code === 'CROSS_SLIPS_REQUIRED' && typeof onCrossSlipsRequired === 'function') {
        onCrossSlipsRequired(err.message)
      }
    } finally {
      setBusy(false)
    }
  }, [token, workDate, sessionType, addToast, displayActiveSec, syncFromServer, onSessionChanged, onCrossSlipsRequired])

  // Track real operator activity -> resets idle timer & auto-resumes auto-paused sessions!
  useEffect(() => {
    if (isDayClosed) return
    let lastTouch = 0
    const onActivity = () => {
      const now = Date.now()
      if (now - lastTouch < 1000) return
      lastTouch = now
      lastActivityMsRef.current = now

      const cur = sessionRef.current
      if (cur && cur.status === 'paused' && pauseReasonRef.current === 'auto_idle' && !autoResumingRef.current) {
        autoResumingRef.current = true
        handleStartOrResume('auto').finally(() => {
          autoResumingRef.current = false
        })
      }
    }
    const events = ['pointerdown', 'keydown', 'input', 'touchstart']
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true })
    return () => {
      for (const ev of events) window.removeEventListener(ev, onActivity)
    }
  }, [isDayClosed, handleStartOrResume])

  // 1-second local display tick + 3-minute inactivity auto-pause check (zero network cost!)
  useEffect(() => {
    if (!session || (session.status !== 'active' && session.status !== 'paused')) return
    const t = setInterval(() => {
      const cur = sessionRef.current
      if (!cur) return
      if (cur.status === 'active') {
        const idleMs = Date.now() - lastActivityMsRef.current
        if (idleMs >= IDLE_PAUSE_MS) {
          handlePause('auto_idle', Math.floor(idleMs / 1000))
          return
        }
        setDisplayActiveSec((s) => s + 1)
      } else if (cur.status === 'paused') {
        setDisplayPausedSec((s) => s + 1)
      }
    }, 1000)
    return () => clearInterval(t)
  }, [session?.id, session?.status, handlePause])

  // Lightweight 30-second server heartbeat ONLY while status === 'active'
  useEffect(() => {
    if (!token || !session || session.status !== 'active') return
    const hb = setInterval(async () => {
      const cur = sessionRef.current
      if (!cur || cur.status !== 'active') return
      const idleSec = Math.floor((Date.now() - lastActivityMsRef.current) / 1000)
      try {
        const res = await wsFetch('/work-sessions/heartbeat', {
          method: 'POST',
          token,
          body: {
            id: cur.id,
            work_date: workDate,
            session_type: sessionType,
            idle_seconds: idleSec
          }
        })
        const updated = res?.data
        if (updated) {
          setSession(updated)
          setDisplayActiveSec(Number(updated.live_active_seconds || updated.active_seconds || 0))
          setDisplayPausedSec(Number(updated.live_paused_seconds || updated.paused_seconds || 0))
          if (updated.status === 'paused') pauseReasonRef.current = 'auto_idle'
        }
      } catch (_) {}
    }, HEARTBEAT_MS)
    return () => clearInterval(hb)
  }, [token, session?.id, session?.status, workDate, sessionType])

  // Sync on tab visibility return (phone unlock / browser focus)
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') syncFromServer()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [syncFromServer])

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

  const isActive = session?.status === 'active'
  const isPaused = session?.status === 'paused'
  const label = sessionType === 'daybook' ? 'Day Book Session' : 'Sales Session'
  const recordedTypeSec = sessionType === 'daybook'
    ? (dateTotals?.daybook_seconds || 0)
    : (dateTotals?.sales_seconds || 0)

  const statusColor = isActive ? semGreen : isPaused ? semAmber : inkMuted

  const pillBtn = {
    height: compact ? 28 : 30,
    padding: compact ? '0 9px' : '0 11px',
    borderRadius: 7,
    border: `1px solid ${borderCol}`,
    background: elevBg,
    color: inkPrimary,
    fontSize: 12,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    cursor: busy ? 'wait' : 'pointer',
    whiteSpace: 'nowrap'
  }

  return (
    <div
      style={{
        background: cardBg,
        border: `1px solid ${isActive ? 'rgba(34,197,94,0.42)' : isPaused ? 'rgba(245,158,11,0.45)' : borderCol}`,
        borderLeft: `3px solid ${statusColor}`,
        borderRadius: 10,
        padding: compact ? '8px 10px' : '9px 12px',
        marginBottom: compact ? 0 : 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        flexWrap: 'wrap'
      }}
    >
      {/* Left: Live Status + Clock + Date Totals */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: inkPrimary }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: statusColor,
              flexShrink: 0
            }}
          />
          <span>{label}</span>
          <span style={{ fontFamily: fontMono, fontSize: 11, color: inkMuted }}>({fmtDate(workDate)})</span>
        </span>

        {(isActive || isPaused) ? (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              style={{
                fontFamily: fontMono,
                fontSize: 13,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 6,
                background: elevBg,
                color: statusColor,
                fontVariantNumeric: 'tabular-nums'
              }}
            >
              {fmtDurationClock(displayActiveSec)}
            </span>
            <span style={{ fontSize: 11, color: inkMuted }}>
              {isActive
                ? `Started ${fmtClockTime(session.started_at)}`
                : `Paused${pauseReasonRef.current === 'auto_idle' ? ' (Idle)' : ''} · ${fmtDurationShort(displayPausedSec)}`}
            </span>
          </div>
        ) : (
          <span style={{ fontSize: 11, color: inkMuted, fontFamily: fontMono }}>
            {recordedTypeSec > 0
              ? `Recorded: ${fmtDurationShort(recordedTypeSec)}${dateTotals?.total_seconds > recordedTypeSec ? ` · Day Total: ${fmtDurationShort(dateTotals.total_seconds)}` : ''}`
              : isDayClosed
                ? 'Day Closed'
                : 'Auto-starts on 1st scan/save'}
          </span>
        )}
      </div>

      {/* Right: Controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
        {sessionType === 'daybook' && crossSlipsSummary && typeof onCrossSlipsRequired === 'function' && (
          <button
            type="button"
            onClick={() => onCrossSlipsRequired('')}
            style={{
              ...pillBtn,
              borderColor: crossSlipsSummary.is_verified
                ? (crossSlipsSummary.is_override ? `${semAmber}66` : `${semGreen}66`)
                : `${semAmber}77`,
              background: crossSlipsSummary.is_verified
                ? (crossSlipsSummary.is_override ? `${semAmber}1a` : `${semGreen}1a`)
                : `${semAmber}1a`,
              color: crossSlipsSummary.is_verified
                ? (crossSlipsSummary.is_override ? semAmber : semGreen)
                : semAmber
            }}
            title="WhatsApp Cross Slips Reconciliation & Dual-Ledger Sync"
          >
            <UiIcon name="link" size={13} />
            <span>
              {crossSlipsSummary.status === 'verified'
                ? `Slips ${crossSlipsSummary.attached_slip_count}/${crossSlipsSummary.expected_wa_slip_count}`
                : crossSlipsSummary.status === 'override'
                  ? `Slips Override (${crossSlipsSummary.attached_slip_count})`
                  : crossSlipsSummary.status === 'mismatch'
                    ? `Slips ${crossSlipsSummary.attached_slip_count}/${crossSlipsSummary.expected_wa_slip_count}`
                    : `Cross Slips (${crossSlipsSummary.attached_slip_count || 0})`}
            </span>
          </button>
        )}
        {!isDayClosed && (
          <>
          {!isActive && !isPaused && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleStartOrResume('manual')}
              style={{
                ...pillBtn,
                border: 'none',
                background: semGreen,
                color: isDark ? '#0b1711' : '#ffffff'
              }}
            >
              <UiIcon name="clock" size={13} />
              <span>{recordedTypeSec > 0 ? 'Start Next Round' : 'Start Session'}</span>
            </button>
          )}
          {isActive && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => handlePause('manual', 0)}
                style={{ ...pillBtn, color: semAmber }}
              >
                <span>Pause</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleEnd}
                style={{ ...pillBtn, color: semRed }}
              >
                <span>End Session</span>
              </button>
            </>
          )}
          {isPaused && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStartOrResume('manual')}
                style={{
                  ...pillBtn,
                  border: 'none',
                  background: semGreen,
                  color: isDark ? '#0b1711' : '#ffffff'
                }}
              >
                <span>Resume</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleEnd}
                style={{ ...pillBtn, color: semRed }}
              >
                <span>End Session</span>
              </button>
            </>
          )}
          </>
        )}
      </div>
    </div>
  )
}
