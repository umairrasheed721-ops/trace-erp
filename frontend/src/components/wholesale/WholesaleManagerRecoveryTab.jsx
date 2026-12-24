import React, { useState, useEffect, useMemo, useCallback } from 'react'
import {
  fmtRs,
  fmtDate,
  wsFetch,
  normalizePkPhone,
  openWhatsAppDirect,
  buildPartyReminderText,
  printHtmlDocument,
  formatWhatsAppPartyCard,
  matchesSmartSearch
} from './wholesaleHelpers'
import { PartyLedgerModal } from './WholesalePartiesTab'

const STATUS_META = {
  missed: { label: '🚨 Missed', color: '#ef4444', bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.35)' },
  due_today: { label: '🔥 Due Today', color: '#f59e0b', bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.35)' },
  pending: { label: '⏳ Pending', color: '#f97316', bg: 'rgba(249,115,22,0.12)', border: 'rgba(249,115,22,0.3)' },
  upcoming: { label: '📅 Upcoming', color: '#6366f1', bg: 'rgba(99,102,241,0.12)', border: 'rgba(99,102,241,0.3)' },
  new_bill: { label: '🆕 New Bill', color: '#0ea5e9', bg: 'rgba(14,165,233,0.12)', border: 'rgba(14,165,233,0.3)' },
  recovered: { label: '✅ Paid', color: '#10b981', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.35)' },
  cleared: { label: '🏆 Cleared', color: '#059669', bg: 'rgba(5,150,105,0.18)', border: 'rgba(5,150,105,0.4)' }
}

function fmtCompactRs(val) {
  const n = Math.round(Number(val) || 0)
  if (n >= 1000000) return `${(n / 1000000).toFixed(2).replace(/\.00$/, '')}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

function getLocalCallHref(rawPhone) {
  const digits = String(rawPhone || '').replace(/[^\d]/g, '')
  if (!digits) return ''
  if (digits.startsWith('92') && digits.length === 12) return `tel:0${digits.slice(2)}`
  if (digits.startsWith('0092') && digits.length === 14) return `tel:0${digits.slice(4)}`
  return `tel:${digits}`
}

function getRecoveryHealth(mgr) {
  if (mgr.total_parties === 0) return { label: 'No Dues', color: 'var(--text-muted)', bg: 'var(--bg-elevated)' }
  if (mgr.unpaid_parties_count === 0) return { label: '🏆 100% Done', color: '#10b981', bg: 'rgba(16,185,129,0.16)' }
  if (mgr.party_recovery_pct >= 65 && mgr.missed_count === 0) return { label: '🟢 Strong', color: '#10b981', bg: 'rgba(16,185,129,0.14)' }
  if (mgr.party_recovery_pct >= 35) return { label: '🟡 Partial', color: '#f59e0b', bg: 'rgba(245,158,11,0.15)' }
  return { label: '🔴 Behind', color: '#ef4444', bg: 'rgba(239,68,68,0.15)' }
}

export default function WholesaleManagerRecoveryTab({
  token,
  addToast,
  isSuperAdmin = false,
  readOnly = false,
  compactMobile = false,
  isDark = false,
  isDayClosed = false,
  onCollectCash = null,
  onOpenLedgerExternal = null,
  onRefreshAll = null,
  refreshSignal = 0
}) {
  const [weekStart, setWeekStart] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [selectedManagerKey, setSelectedManagerKey] = useState(null)
  const [partyTab, setPartyTab] = useState('unpaid') // 'unpaid' | 'paid' | 'all'
  const [partySearch, setPartySearch] = useState('')
  const [internalLedgerPartyId, setInternalLedgerPartyId] = useState(null)
  const [handoverBusyId, setHandoverBusyId] = useState(null)

  const handleHandoverToSecondary = async (party) => {
    if (!party?.secondary_manager_name) return
    const ok = window.confirm(
      `🔄 Load Shift Confirm:\n\n"${party.name}" ko "${party.assigned_manager_name || 'Unassigned'}" se permanently "${party.secondary_manager_name}" par shift kar dein?\n\nIs ke baad "${party.secondary_manager_name}" Primary Manager ban jaye ga aur "${party.assigned_manager_name || 'previous'}" ka load kam ho jaye ga.`
    )
    if (!ok) return
    setHandoverBusyId(party.id)
    try {
      const res = await wsFetch('/parties/handover-manager', {
        method: 'POST',
        token,
        body: { party_id: party.id }
      })
      addToast(res.message || `🔄 "${party.name}" → ${party.secondary_manager_name} par shift ho gaya!`, 'success')
      await loadData(weekStart)
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message || 'Handover fail ho gaya', 'error')
    } finally {
      setHandoverBusyId(null)
    }
  }

  const cardBg = compactMobile ? (isDark ? '#151c2c' : '#ffffff') : 'var(--bg-surface)'
  const elevBg = compactMobile ? (isDark ? '#1e293b' : '#f1f5f9') : 'var(--bg-elevated)'
  const borderCol = compactMobile ? (isDark ? 'rgba(148,163,184,0.2)' : 'rgba(15,23,42,0.12)') : 'var(--border)'

  const loadData = useCallback(async (targetWeek = weekStart) => {
    if (!token) return
    setLoading(true)
    try {
      const qs = targetWeek ? `?week_start=${encodeURIComponent(targetWeek)}&weeks=4` : '?weeks=4'
      const res = await wsFetch(`/manager-weekly-recovery${qs}`, { token })
      setData(res.data || null)
    } catch (err) {
      addToast(err.message || 'Manager weekly recovery load fail', 'error')
    } finally {
      setLoading(false)
    }
  }, [token, weekStart, addToast])

  useEffect(() => {
    loadData(weekStart)
  }, [weekStart, refreshSignal, loadData])

  const managers = data?.managers || []
  const totals = data?.totals || {}
  const trendWeeks = data?.trend_weeks || []
  const overallTrend = data?.overall_trend || []

  // Keep valid selection when switching weeks; never auto-pop the drawer until user clicks a manager
  useEffect(() => {
    if (!managers.length) {
      setSelectedManagerKey(null)
      return
    }
    if (selectedManagerKey && !managers.some((m) => m.manager_key === selectedManagerKey)) {
      setSelectedManagerKey(null)
    }
  }, [managers, selectedManagerKey])

  // Escape key closes the slide-over drawer (when no party ledger modal is open on top)
  useEffect(() => {
    if (!selectedManagerKey) return undefined
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !internalLedgerPartyId) {
        setSelectedManagerKey(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedManagerKey, internalLedgerPartyId])

  const activeManager = useMemo(
    () => managers.find((m) => m.manager_key === selectedManagerKey) || null,
    [managers, selectedManagerKey]
  )

  const filteredParties = useMemo(() => {
    if (!activeManager) return []
    return (activeManager.parties || []).filter((p) => {
      if (partyTab === 'unpaid' && p.paid_this_week) return false
      if (partyTab === 'paid' && !p.paid_this_week) return false
      if (partySearch.trim()) {
        return matchesSmartSearch(
          [p.name, p.city, p.phone, p.vasooli_day, p.assigned_manager_name, p.secondary_manager_name],
          partySearch
        )
      }
      return true
    })
  }, [activeManager, partyTab, partySearch])

  const openLedger = (partyId) => {
    if (typeof onOpenLedgerExternal === 'function') {
      onOpenLedgerExternal(partyId)
    } else {
      setInternalLedgerPartyId(partyId)
    }
  }

  const openWhatsAppSmart = async (rawPhone, messageText) => {
    if (compactMobile) {
      const cleanPhone = normalizePkPhone(rawPhone)
      try { navigator.clipboard?.writeText(messageText).catch(() => {}) } catch (_) {}
      if (String(messageText || '').length > 4200) {
        addToast('📋 Poori list copy ho gayi hai — WhatsApp khulte hi Paste kar dein!', 'info', 3500)
        const base = cleanPhone ? `https://wa.me/${cleanPhone}` : 'https://wa.me/'
        window.open(base, '_blank', 'noopener,noreferrer')
        return
      }
      const encoded = encodeURIComponent(String(messageText || ''))
      const url = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    await openWhatsAppDirect(rawPhone, messageText, addToast)
  }

  const handleShareManagerFollowUp = async (mgr) => {
    const unpaidList = (mgr.parties || []).filter((p) => !p.paid_this_week && p.net_balance > 0.01)
    const missedList = unpaidList.filter((p) => p.week_status === 'missed')
    const paidList = (mgr.parties || []).filter((p) => p.paid_this_week)
    const weekTitle = data?.week_label || 'This Week'

    if (unpaidList.length === 0) {
      addToast(`🏆 ${mgr.manager_name} ki is hafte 100% parties ki recovery a chuki hai!`, 'success')
      return
    }

    const cards = unpaidList.map((p, idx) => {
      const statusTag = p.week_status === 'missed'
        ? `🚨 Missed${p.vasooli_day ? ` (${p.vasooli_day.slice(0, 3)})` : ''}`
        : (p.week_status === 'due_today' ? '🔥 Today' : (p.vasooli_day ? p.vasooli_day.slice(0, 3) : ''))
      const roleTag = p.manager_role === 'secondary'
        ? `🤝 Support (${p.co_manager_name})`
        : (p.secondary_manager_name ? `🤝 ${p.secondary_manager_name}` : '')
      return formatWhatsAppPartyCard(p, idx, { statusTag, roleTag })
    })

    const headerLines = [
      `📊 *WEEKLY RECOVERY REPORT*`,
      `👤 *${mgr.manager_name}*`,
      `📅 ${weekTitle}`,
      ``,
      `✅ *Aayi:* ${fmtRs(mgr.week_recovered)} (${paidList.length}/${mgr.total_parties} · ${mgr.party_recovery_pct}%)`,
      `⏳ *Baqi:* ${fmtRs(mgr.unpaid_balance_total)} (${unpaidList.length} Parties)`,
      missedList.length > 0 ? `🚨 *Missed:* ${missedList.length} Parties (${fmtRs(mgr.missed_balance_total)})` : null,
      ``,
      `*PENDING LIST:*`
    ].filter((x) => x !== null).join('\n')

    const fullMsg = `${headerLines}\n\n${cards.join('\n\n')}\n\n_Baraye meharbani pending parties se follow-up kar ke update karein._`

    await openWhatsAppSmart(mgr.manager_phone || '', fullMsg)
    addToast(
      mgr.manager_phone
        ? `📲 ${mgr.manager_name} ko ${unpaidList.length} pending parties ka follow-up bhej diya!`
        : `📋 ${mgr.manager_name} ka phone set nahi — WhatsApp list copy/open ho gayi!`,
      'success'
    )
  }

  const handlePartyReminder = async (p) => {
    if (!p.phone) {
      addToast(`${p.name} ka phone number save nahi hai`, 'error')
      return
    }
    const text = buildPartyReminderText(p)
    await openWhatsAppSmart(p.phone, text)
    if (!readOnly) {
      try {
        await wsFetch(`/parties/${p.id}/reminded`, { method: 'POST', token })
      } catch (_) {}
    }
    addToast(`💚 ${p.name} ko payment reminder open kar diya!`, 'success')
  }

  const handlePrintWeeklyReport = () => {
    if (!data || managers.length === 0) return
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const trendHeaders = trendWeeks.map((tw) => `<th style="text-align:right">${esc(tw.short_label)}<br/><span style="font-weight:400;font-size:9px">${esc(tw.label)}</span></th>`).join('')
    const matrixRows = managers.map((m) => `
      <tr>
        <td style="font-weight:700">${esc(m.manager_name)}${m.manager_phone ? `<br/><span style="font-size:10px;color:#64748b">${esc(m.manager_phone)}</span>` : ''}</td>
        <td style="text-align:center"><strong>${m.paid_parties_count}/${m.total_parties}</strong> (${m.party_recovery_pct}%)</td>
        <td style="text-align:center;color:${m.missed_count > 0 ? '#dc2626' : '#059669'};font-weight:700">${m.missed_count}</td>
        ${m.weekly_trend.map((wt) => `<td style="text-align:right;font-weight:${wt.is_selected ? 800 : 500};background:${wt.is_selected ? '#ecfdf5' : 'transparent'}">${fmtRs(wt.recovered)}</td>`).join('')}
        <td style="text-align:right;font-weight:700">${fmtRs(m.current_receivable)}</td>
      </tr>
    `).join('')

    const detailSections = managers.map((m) => {
      const unpaid = m.parties.filter((p) => !p.paid_this_week && p.net_balance > 0.01)
      const paid = m.parties.filter((p) => p.paid_this_week)
      return `
        <div style="margin-top:16px;page-break-inside:avoid">
          <h3 style="margin:0 0 6px;padding:6px 10px;background:#f1f5f9;border-left:4px solid #4f46e5;font-size:13px">
            👤 ${esc(m.manager_name)} — Recovered: ${fmtRs(m.week_recovered)} (${paid.length}/${m.total_parties} Paid) | Pending: ${fmtRs(m.unpaid_balance_total)} (${unpaid.length} Parties)
          </h3>
          <table>
            <thead>
              <tr>
                <th>Party Name</th>
                <th>Vasooli Day</th>
                <th>Status</th>
                <th style="text-align:right">Week Recovered</th>
                <th style="text-align:right">Remaining Due</th>
              </tr>
            </thead>
            <tbody>
              ${m.parties.map((p) => `
                <tr>
                  <td><strong>${esc(p.name)}</strong>${p.city ? ` (${esc(p.city)})` : ''}</td>
                  <td>${esc(p.vasooli_day || 'Flexible')}</td>
                  <td>${esc(STATUS_META[p.week_status]?.label || p.week_status)}</td>
                  <td style="text-align:right;color:${p.week_recovered > 0 ? '#059669' : '#94a3b8'};font-weight:700">${p.week_recovered > 0 ? fmtRs(p.week_recovered) : '—'}</td>
                  <td style="text-align:right;font-weight:700">${fmtRs(p.net_balance)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `
    }).join('')

    printHtmlDocument(`Manager Weekly Recovery — ${data.week_label}`, `
      <div class="doc-header">
        <div>
          <h1 style="margin:0;font-size:18px">📊 TRACE WHOLESALE — MANAGER WEEKLY RECOVERY</h1>
          <div style="font-size:12px;color:#475569;margin-top:4px">Week: <strong>${esc(data.week_label)}</strong> (${fmtDate(data.week_start)} to ${fmtDate(data.week_end)})</div>
        </div>
        <div style="text-align:right;font-size:12px">
          <div><strong>Total Recovered:</strong> ${fmtRs(totals.week_recovered)}</div>
          <div><strong>Parties Paid:</strong> ${totals.paid_parties_count || 0}/${totals.total_parties || 0} (${totals.party_recovery_pct || 0}%) · <strong>Missed:</strong> ${totals.missed_count || 0}</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Manager</th>
            <th style="text-align:center">Parties Paid</th>
            <th style="text-align:center">Missed</th>
            ${trendHeaders}
            <th style="text-align:right">Market Due</th>
          </tr>
        </thead>
        <tbody>${matrixRows}</tbody>
      </table>
      ${detailSections}
    `)
  }

  const maxTrendVal = useMemo(() => {
    const vals = overallTrend.map((w) => Number(w.recovered) || 0)
    return Math.max(1, ...vals)
  }, [overallTrend])

  const jumpToCurrentWeek = () => setWeekStart('')
  const jumpToLastWeek = () => {
    if (data?.current_week_start) {
      const [y, m, d] = data.current_week_start.split('-').map(Number)
      const prev = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) - 7)).toISOString().slice(0, 10)
      setWeekStart(prev)
    } else if (data?.prev_week_start) {
      setWeekStart(data.prev_week_start)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compactMobile ? 10 : 14 }}>
      {/* ── WEEK NAVIGATION & CONTROLS BAR ── */}
      <div
        style={{
          background: cardBg,
          border: `1px solid ${borderCol}`,
          borderRadius: compactMobile ? 14 : 'var(--radius)',
          padding: compactMobile ? '11px 12px' : '14px 16px',
          display: 'flex',
          flexDirection: compactMobile ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: compactMobile ? 'stretch' : 'center',
          gap: 10
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <div style={{ fontSize: compactMobile ? '0.9rem' : '1rem', fontWeight: 900, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>📊 Manager Weekly Recovery</span>
              {data?.is_current_week && (
                <span style={{ fontSize: '0.66rem', fontWeight: 800, padding: '2px 7px', borderRadius: 99, background: 'rgba(16,185,129,0.16)', color: '#10b981' }}>
                  LIVE WEEK
                </span>
              )}
              {data?.is_past_week && (
                <span style={{ fontSize: '0.66rem', fontWeight: 800, padding: '2px 7px', borderRadius: 99, background: 'rgba(99,102,241,0.15)', color: '#6366f1' }}>
                  PAST WEEK
                </span>
              )}
            </div>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 2 }}>
              {data ? `Mon ${fmtDate(data.week_start)} – Sun ${fmtDate(data.week_end)} · Real Cash + Online Recovery` : 'Loading week data...'}
            </div>
          </div>

          {compactMobile && (
            <button
              type="button"
              onClick={() => loadData(weekStart)}
              disabled={loading}
              style={{
                padding: '6px 10px',
                borderRadius: 9,
                border: `1px solid ${borderCol}`,
                background: elevBg,
                color: 'var(--text-primary)',
                fontSize: '0.76rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              {loading ? '⏳' : '🔄'}
            </button>
          )}
        </div>

        {/* Week Stepper */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: compactMobile ? 'space-between' : 'flex-end' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: compactMobile ? 1 : 'initial' }}>
            <button
              type="button"
              onClick={() => data?.prev_week_start && setWeekStart(data.prev_week_start)}
              disabled={loading || !data?.prev_week_start}
              style={{
                padding: compactMobile ? '7px 11px' : '6px 10px',
                borderRadius: 8,
                border: `1px solid ${borderCol}`,
                background: elevBg,
                color: 'var(--text-primary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
              title="Pichla Hafta"
            >
              ◀
            </button>
            <div
              style={{
                flex: compactMobile ? 1 : 'initial',
                textAlign: 'center',
                minWidth: compactMobile ? 115 : 138,
                padding: compactMobile ? '7px 10px' : '6px 12px',
                borderRadius: 8,
                border: '1px solid rgba(99,102,241,0.35)',
                background: 'rgba(99,102,241,0.1)',
                color: 'var(--text-primary)',
                fontWeight: 900,
                fontSize: '0.79rem'
              }}
            >
              📅 {data?.week_label || '...'}
            </div>
            <button
              type="button"
              onClick={() => data?.next_week_start && setWeekStart(data.next_week_start)}
              disabled={loading || !data?.next_week_start || data?.is_current_week}
              style={{
                padding: compactMobile ? '7px 11px' : '6px 10px',
                borderRadius: 8,
                border: `1px solid ${borderCol}`,
                background: elevBg,
                color: 'var(--text-primary)',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: data?.is_current_week ? 'not-allowed' : 'pointer',
                opacity: data?.is_current_week ? 0.45 : 1
              }}
              title="Agla Hafta"
            >
              ▶
            </button>
          </div>

          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              onClick={jumpToLastWeek}
              disabled={loading}
              style={{
                padding: '6px 9px',
                borderRadius: 8,
                border: `1px solid ${!data?.is_current_week && data?.week_start && data?.current_week_start && data?.next_week_start === data?.current_week_start ? '#6366f1' : borderCol}`,
                background: !data?.is_current_week && data?.next_week_start === data?.current_week_start ? '#6366f1' : elevBg,
                color: !data?.is_current_week && data?.next_week_start === data?.current_week_start ? '#fff' : 'var(--text-primary)',
                fontSize: '0.72rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              Last Wk
            </button>
            <button
              type="button"
              onClick={jumpToCurrentWeek}
              disabled={loading}
              style={{
                padding: '6px 9px',
                borderRadius: 8,
                border: `1px solid ${data?.is_current_week ? '#10b981' : borderCol}`,
                background: data?.is_current_week ? '#10b981' : elevBg,
                color: data?.is_current_week ? '#fff' : 'var(--text-primary)',
                fontSize: '0.72rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              This Wk
            </button>
            {!compactMobile && (
              <>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadData(weekStart)} disabled={loading}>
                  🔄 Refresh
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={handlePrintWeeklyReport} disabled={loading || managers.length === 0}>
                  🖨️ Print / PDF
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── OVERALL WEEKLY RECOVERY HERO + 4-WEEK TREND ── */}
      {loading && !data ? (
        <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: 32, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
          ⏳ Week-wise manager recovery calculate ho rahi hai...
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: compactMobile ? '1fr' : '1.45fr 1fr', gap: compactMobile ? 10 : 12 }}>
            {/* Overall Weekly KPI Hero */}
            <div
              style={{
                background: cardBg,
                border: `1px solid ${borderCol}`,
                borderRadius: compactMobile ? 14 : 'var(--radius)',
                padding: compactMobile ? 13 : 16
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    💰 Total Recovery ({data?.week_label || 'Week'})
                  </div>
                  <div className="tabular-nums" style={{ fontSize: compactMobile ? '1.35rem' : '1.55rem', fontWeight: 900, color: '#10b981', marginTop: 2 }}>
                    {isSuperAdmin ? fmtRs(totals.week_recovered) : `${totals.paid_parties_count || 0}/${totals.total_parties || 0} Parties Paid`}
                  </div>
                  {isSuperAdmin && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4, fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 700 }}>
                      <span>💵 Cash: {fmtRs(totals.week_cash_in)}</span>
                      <span>🏦 Online: {fmtRs(totals.week_online_in)}</span>
                      {totals.week_cross_in > 0 && <span>🔁 Cross: {fmtRs(totals.week_cross_in)}</span>}
                      {totals.week_discount_in > 0 && <span style={{ color: '#f59e0b' }}>🏷️ Disc: {fmtRs(totals.week_discount_in)}</span>}
                      {totals.week_sale_returns > 0 && <span style={{ color: '#a855f7' }}>↩️ Wapsi: {fmtRs(totals.week_sale_returns)}</span>}
                      {totals.shared_parties_count > 0 && <span style={{ color: '#0284c7' }}>🤝 {totals.shared_parties_count} Shared (Unique Total)</span>}
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '4px 10px',
                      borderRadius: 99,
                      fontWeight: 900,
                      fontSize: '0.76rem',
                      background: (totals.party_recovery_pct || 0) >= 60 ? 'rgba(16,185,129,0.16)' : (totals.party_recovery_pct || 0) >= 35 ? 'rgba(245,158,11,0.16)' : 'rgba(239,68,68,0.16)',
                      color: (totals.party_recovery_pct || 0) >= 60 ? '#10b981' : (totals.party_recovery_pct || 0) >= 35 ? '#f59e0b' : '#ef4444'
                    }}
                  >
                    {totals.party_recovery_pct || 0}% Parties Paid
                  </span>
                  {isSuperAdmin && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 4, fontWeight: 700 }}>
                      Due: {fmtRs(totals.current_receivable)}
                    </div>
                  )}
                </div>
              </div>

              {/* Overall Progress Bar */}
              <div style={{ marginTop: 10 }}>
                <div style={{ height: 8, borderRadius: 99, background: elevBg, overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      width: `${Math.min(100, totals.party_recovery_pct || 0)}%`,
                      background: (totals.party_recovery_pct || 0) >= 60 ? '#10b981' : (totals.party_recovery_pct || 0) >= 35 ? '#f59e0b' : '#ef4444',
                      borderRadius: 99,
                      transition: 'width 0.3s ease'
                    }}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 9 }}>
                  <div style={{ background: 'rgba(16,185,129,0.1)', borderRadius: 9, padding: '6px 8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.66rem', fontWeight: 700, color: '#10b981' }}>✅ Paid</div>
                    <div className="tabular-nums" style={{ fontSize: '0.9rem', fontWeight: 900, color: '#10b981' }}>{totals.paid_parties_count || 0}</div>
                  </div>
                  <div style={{ background: 'rgba(239,68,68,0.1)', borderRadius: 9, padding: '6px 8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.66rem', fontWeight: 700, color: '#ef4444' }}>🚨 Missed</div>
                    <div className="tabular-nums" style={{ fontSize: '0.9rem', fontWeight: 900, color: '#ef4444' }}>{totals.missed_count || 0}</div>
                  </div>
                  <div style={{ background: 'rgba(245,158,11,0.1)', borderRadius: 9, padding: '6px 8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.66rem', fontWeight: 700, color: '#f59e0b' }}>⏳ Pending</div>
                    <div className="tabular-nums" style={{ fontSize: '0.9rem', fontWeight: 900, color: '#f59e0b' }}>{totals.unpaid_parties_count || 0}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* 4-Week Recovery Trend Strip (Clickable Weeks) */}
            <div
              style={{
                background: cardBg,
                border: `1px solid ${borderCol}`,
                borderRadius: compactMobile ? 14 : 'var(--radius)',
                padding: compactMobile ? 12 : 14,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between'
              }}
            >
              <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                📈 Last 4 Weeks Recovery (Tap to Switch)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, overallTrend.length)}, 1fr)`, gap: 6, alignItems: 'end' }}>
                {overallTrend.map((w) => {
                  const pctH = Math.max(10, Math.round(((Number(w.recovered) || 0) / maxTrendVal) * 58))
                  return (
                    <button
                      key={w.week_start}
                      type="button"
                      onClick={() => setWeekStart(w.is_current ? '' : w.week_start)}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 4,
                        padding: '8px 4px',
                        borderRadius: 10,
                        border: `1px solid ${w.is_selected ? '#10b981' : borderCol}`,
                        background: w.is_selected ? 'rgba(16,185,129,0.14)' : elevBg,
                        cursor: 'pointer'
                      }}
                    >
                      <div className="tabular-nums" style={{ fontSize: '0.72rem', fontWeight: 900, color: w.is_selected ? '#10b981' : 'var(--text-primary)' }}>
                        {isSuperAdmin ? fmtCompactRs(w.recovered) : `${w.paid_parties_count}P`}
                      </div>
                      <div style={{ height: 60, width: '100%', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                        <div
                          style={{
                            width: '52%',
                            maxWidth: 28,
                            height: `${pctH}px`,
                            borderRadius: '6px 6px 2px 2px',
                            background: w.is_selected ? '#10b981' : 'rgba(99,102,241,0.65)'
                          }}
                        />
                      </div>
                      <div style={{ fontSize: '0.66rem', fontWeight: 800, color: w.is_selected ? '#10b981' : 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {w.short_label}
                      </div>
                      <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>
                        {w.paid_parties_count} paid
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          {/* ── MANAGER SCORECARD CARDS ── */}
          {managers.length === 0 ? (
            <div style={{ background: cardBg, border: `1px solid ${borderCol}`, borderRadius: 14, padding: 28, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
              Is hafte koi receivable ya recovery activity nahi mili. Parties tab me har party par **Manager** assign karein taake manager-wise weekly scorecard show ho.
            </div>
          ) : (
            <>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                  👤 Manager Scorecards ({managers.length}) — Tap Manager to View Paid vs Pending Parties
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: compactMobile ? '1fr' : 'repeat(auto-fill, minmax(295px, 1fr))',
                    gap: compactMobile ? 9 : 12
                  }}
                >
                  {managers.map((m) => {
                    const isSelected = m.manager_key === selectedManagerKey
                    const health = getRecoveryHealth(m)
                    const mMax = Math.max(1, ...(m.weekly_trend || []).map((x) => Number(x.recovered) || 0))
                    return (
                      <div
                        key={m.manager_key}
                        onClick={() => {
                          setSelectedManagerKey(m.manager_key)
                          setPartySearch('')
                        }}
                        style={{
                          background: cardBg,
                          border: `2px solid ${isSelected ? '#6366f1' : borderCol}`,
                          borderLeft: `5px solid ${m.is_unassigned ? '#94a3b8' : (m.missed_count > 0 ? '#ef4444' : m.unpaid_parties_count === 0 ? '#10b981' : '#6366f1')}`,
                          borderRadius: compactMobile ? 14 : 'var(--radius)',
                          padding: compactMobile ? 12 : 14,
                          cursor: 'pointer',
                          boxShadow: isSelected ? '0 0 0 3px rgba(99,102,241,0.16)' : 'none',
                          transition: 'border-color 0.15s ease'
                        }}
                      >
                        {/* Top Row: Manager Name + Health Badge */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 900, fontSize: '0.96rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}>
                              <span>{m.is_unassigned ? '📂' : '👤'}</span>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.manager_name}</span>
                            </div>
                            <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: 2, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              <span>{m.manager_phone ? `📞 ${m.manager_phone}` : (m.is_unassigned ? 'Parties bina manager ke' : 'Phone set nahi')}</span>
                              {(m.support_parties_count > 0 || m.shared_primary_count > 0) && (
                                <span style={{ fontSize: '0.66rem', fontWeight: 800, padding: '1px 6px', borderRadius: 99, background: 'rgba(14,165,233,0.14)', color: '#0284c7' }}>
                                  {m.primary_parties_count} Own{m.support_parties_count > 0 ? ` · 🤝 ${m.support_parties_count} Support` : ''}{m.shared_primary_count > 0 ? ` · 🤝 ${m.shared_primary_count} Shared` : ''}
                                </span>
                              )}
                            </div>
                          </div>
                          <span
                            style={{
                              flexShrink: 0,
                              fontSize: '0.69rem',
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 99,
                              background: health.bg,
                              color: health.color
                            }}
                          >
                            {health.label}
                          </span>
                        </div>

                        {/* Middle Numbers: Recovered vs Pending */}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
                          <div style={{ background: 'rgba(16,185,129,0.09)', borderRadius: 10, padding: '8px 10px' }}>
                            <div style={{ fontSize: '0.65rem', fontWeight: 800, color: '#10b981', textTransform: 'uppercase' }}>
                              ✅ Week Recovery
                            </div>
                            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: '#10b981', marginTop: 2 }}>
                              {fmtRs(m.week_recovered)}
                            </div>
                            <div style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', marginTop: 1 }}>
                              {m.week_cash_in > 0 ? `💵 ${fmtCompactRs(m.week_cash_in)}` : ''}
                              {m.week_cash_in > 0 && m.week_online_in > 0 ? ' · ' : ''}
                              {m.week_online_in > 0 ? `🏦 ${fmtCompactRs(m.week_online_in)}` : ''}
                              {m.week_cash_in === 0 && m.week_online_in === 0 ? 'Abhi Rs. 0' : ''}
                            </div>
                          </div>

                          <div style={{ background: m.missed_count > 0 ? 'rgba(239,68,68,0.09)' : elevBg, borderRadius: 10, padding: '8px 10px' }}>
                            <div style={{ fontSize: '0.65rem', fontWeight: 800, color: m.missed_count > 0 ? '#ef4444' : 'var(--text-muted)', textTransform: 'uppercase' }}>
                              {m.missed_count > 0 ? `🚨 Missed (${m.missed_count})` : '⏳ Pending Due'}
                            </div>
                            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 900, color: m.missed_count > 0 ? '#ef4444' : 'var(--text-primary)', marginTop: 2 }}>
                              {fmtRs(m.unpaid_balance_total)}
                            </div>
                            <div style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', marginTop: 1 }}>
                              {m.unpaid_parties_count} unpaid · Due {fmtCompactRs(m.current_receivable)}
                            </div>
                          </div>
                        </div>

                        {/* Progress Bar: Parties Paid */}
                        <div style={{ marginTop: 9 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 800, marginBottom: 4 }}>
                            <span style={{ color: 'var(--text-secondary)' }}>
                              ✅ {m.paid_parties_count} / {m.total_parties} Parties Paid
                            </span>
                            <span style={{ color: m.party_recovery_pct >= 60 ? '#10b981' : m.party_recovery_pct >= 35 ? '#f59e0b' : '#ef4444' }}>
                              {m.party_recovery_pct}%
                            </span>
                          </div>
                          <div style={{ height: 6, borderRadius: 99, background: elevBg, overflow: 'hidden' }}>
                            <div
                              style={{
                                height: '100%',
                                width: `${Math.min(100, m.party_recovery_pct)}%`,
                                background: m.party_recovery_pct >= 60 ? '#10b981' : m.party_recovery_pct >= 35 ? '#f59e0b' : '#ef4444',
                                borderRadius: 99
                              }}
                            />
                          </div>
                        </div>

                        {/* Mini 4-Week Spark Strip */}
                        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, (m.weekly_trend || []).length)}, 1fr)`, gap: 4, marginTop: 9, paddingTop: 8, borderTop: `1px dashed ${borderCol}` }}>
                          {(m.weekly_trend || []).map((wt) => (
                            <div
                              key={wt.week_start}
                              style={{
                                textAlign: 'center',
                                padding: '3px 2px',
                                borderRadius: 6,
                                background: wt.is_selected ? 'rgba(99,102,241,0.14)' : 'transparent'
                              }}
                            >
                              <div style={{ fontSize: '0.6rem', color: 'var(--text-muted)', fontWeight: 700 }}>{wt.short_label}</div>
                              <div className="tabular-nums" style={{ fontSize: '0.69rem', fontWeight: 900, color: wt.recovered > 0 ? '#10b981' : 'var(--text-muted)' }}>
                                {fmtCompactRs(wt.recovered)}
                              </div>
                              <div style={{ height: 3, marginTop: 2, borderRadius: 99, background: elevBg, overflow: 'hidden' }}>
                                <div style={{ height: '100%', width: `${Math.round(((Number(wt.recovered) || 0) / mMax) * 100)}%`, background: wt.is_selected ? '#6366f1' : '#10b981' }} />
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Card Footer Actions */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 9 }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#6366f1' }}>
                            📋 View Parties ({m.total_parties}) →
                          </span>
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation()
                              handleShareManagerFollowUp(m)
                            }}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 8,
                              border: '1px solid rgba(168,85,247,0.4)',
                              background: 'rgba(168,85,247,0.12)',
                              color: '#a855f7',
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            📲 WA Pending ({m.unpaid_parties_count})
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* ── SELECTED MANAGER DRILLDOWN: SLIDE-OVER DRAWER (DESKTOP) + FULL-SCREEN SHEET (MOBILE) ── */}
              {activeManager && (
                <div
                  onClick={() => { if (!compactMobile) setSelectedManagerKey(null) }}
                  style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 1040,
                    background: compactMobile ? 'var(--bg-base)' : 'rgba(0,0,0,0.56)',
                    display: 'flex',
                    justifyContent: 'flex-end',
                    alignItems: 'stretch'
                  }}
                >
                  <div
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      width: compactMobile ? '100vw' : 'min(960px, 92vw)',
                      height: compactMobile ? '100dvh' : '100vh',
                      background: compactMobile ? (isDark ? '#0f172a' : '#f8fafc') : 'var(--bg-surface)',
                      borderLeft: compactMobile ? 'none' : '1px solid var(--border-bright)',
                      boxShadow: compactMobile ? 'none' : '-12px 0 40px rgba(0,0,0,0.38)',
                      display: 'flex',
                      flexDirection: 'column',
                      overflow: 'hidden'
                    }}
                  >
                    {/* Sticky Top Header + 1-Click Manager Switcher + Filter Tabs & Search */}
                    <div
                      style={{
                        flexShrink: 0,
                        background: cardBg,
                        borderBottom: `1px solid ${borderCol}`,
                        paddingTop: compactMobile ? 'max(10px, env(safe-area-inset-top))' : 14,
                        paddingLeft: compactMobile ? 12 : 18,
                        paddingRight: compactMobile ? 12 : 18,
                        paddingBottom: compactMobile ? 10 : 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10
                      }}
                    >
                      {/* Row 1: Back/Title + Actions */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1 }}>
                          <button
                            type="button"
                            onClick={() => setSelectedManagerKey(null)}
                            aria-label="Back to Managers"
                            style={{
                              width: 34,
                              height: 34,
                              borderRadius: 9,
                              border: `1px solid ${borderCol}`,
                              background: elevBg,
                              color: 'var(--text-primary)',
                              fontSize: '1rem',
                              fontWeight: 900,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              flexShrink: 0
                            }}
                          >
                            {compactMobile ? '←' : '✕'}
                          </button>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: compactMobile ? '0.96rem' : '1.06rem', fontWeight: 900, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {activeManager.is_unassigned ? '📂' : '👤'} {activeManager.manager_name}
                              <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-muted)', marginLeft: 6 }}>
                                · {data?.week_label}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {isSuperAdmin ? (
                                <>
                                  Recovered: <strong style={{ color: '#10b981' }}>{fmtRs(activeManager.week_recovered)}</strong> · Pending: <strong style={{ color: '#ef4444' }}>{fmtRs(activeManager.unpaid_balance_total)}</strong>
                                  {activeManager.week_discount_in > 0 && ` · Disc: ${fmtRs(activeManager.week_discount_in)}`}
                                  {activeManager.week_sale_returns > 0 && ` · Wapsi: ${fmtRs(activeManager.week_sale_returns)}`}
                                </>
                              ) : (
                                <>
                                  <strong style={{ color: '#10b981' }}>{activeManager.paid_parties_count}/{activeManager.total_parties} Paid ({activeManager.party_recovery_pct}%)</strong>
                                  {' · '}
                                  <strong style={{ color: '#ef4444' }}>{activeManager.unpaid_parties_count} Pending</strong>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            onClick={() => handleShareManagerFollowUp(activeManager)}
                            style={{
                              padding: compactMobile ? '6px 9px' : '6px 11px',
                              borderRadius: 8,
                              border: '1px solid rgba(168,85,247,0.45)',
                              background: 'rgba(168,85,247,0.14)',
                              color: '#a855f7',
                              fontSize: compactMobile ? '0.72rem' : '0.75rem',
                              fontWeight: 800,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            📲 {compactMobile ? `WA (${activeManager.unpaid_parties_count})` : `WhatsApp Pending (${activeManager.unpaid_parties_count})`}
                          </button>
                        </div>
                      </div>

                      {/* Row 2: 1-Click Manager Switcher Pills (Switch managers instantly without closing or scrolling!) */}
                      {managers.length > 1 && (
                        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2, WebkitOverflowScrolling: 'touch' }}>
                          {managers.map((m) => {
                            const active = m.manager_key === activeManager.manager_key
                            return (
                              <button
                                key={m.manager_key}
                                type="button"
                                onClick={() => {
                                  setSelectedManagerKey(m.manager_key)
                                  setPartySearch('')
                                }}
                                style={{
                                  flexShrink: 0,
                                  padding: '5px 10px',
                                  borderRadius: 99,
                                  border: `1px solid ${active ? '#6366f1' : borderCol}`,
                                  background: active ? '#6366f1' : elevBg,
                                  color: active ? '#fff' : 'var(--text-secondary)',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5
                                }}
                              >
                                <span>{m.manager_name}</span>
                                <span style={{ opacity: active ? 0.92 : 0.72, fontSize: '0.67rem' }}>
                                  {m.party_recovery_pct}%
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {/* Row 3: Sticky Filter Tabs + Search */}
                      <div style={{ display: 'flex', flexDirection: compactMobile ? 'column' : 'row', justifyContent: 'space-between', alignItems: compactMobile ? 'stretch' : 'center', gap: 8 }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                          {[
                            { id: 'unpaid', label: `🚨 Nahi Aayi (${activeManager.unpaid_parties_count})`, activeBg: '#ef4444' },
                            { id: 'paid', label: `✅ A Gaie (${activeManager.paid_parties_count})`, activeBg: '#10b981' },
                            { id: 'all', label: `📋 All (${activeManager.total_parties})`, activeBg: '#6366f1' }
                          ].map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => setPartyTab(t.id)}
                              style={{
                                padding: compactMobile ? '8px 6px' : '7px 12px',
                                borderRadius: 9,
                                border: `1px solid ${partyTab === t.id ? t.activeBg : borderCol}`,
                                background: partyTab === t.id ? t.activeBg : elevBg,
                                color: partyTab === t.id ? '#fff' : 'var(--text-primary)',
                                fontSize: compactMobile ? '0.72rem' : '0.77rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                whiteSpace: 'nowrap'
                              }}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>

                        <input
                          type="search"
                          className="form-input"
                          placeholder="🔍 Search party, city, day..."
                          value={partySearch}
                          onChange={(e) => setPartySearch(e.target.value)}
                          style={{ width: compactMobile ? '100%' : 240, height: 36, fontSize: '0.8rem', borderRadius: 9 }}
                        />
                      </div>
                    </div>

                    {/* Independent Scrollable Party List Body */}
                    <div
                      style={{
                        flex: 1,
                        minHeight: 0,
                        overflowY: 'auto',
                        WebkitOverflowScrolling: 'touch',
                        padding: compactMobile ? '10px 12px calc(24px + env(safe-area-inset-bottom, 0px))' : '14px 18px 24px'
                      }}
                    >

                  {/* Party List: Mobile Cards vs Desktop Table */}
                  {filteredParties.length === 0 ? (
                    <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem', background: elevBg, borderRadius: 10 }}>
                      {partyTab === 'unpaid'
                        ? `🏆 Zabardast! ${activeManager.manager_name} ki is hafte koi pending party nahi hai.`
                        : 'Is filter mein koi party nahi mili.'}
                    </div>
                  ) : compactMobile ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {filteredParties.map((p) => {
                        const st = STATUS_META[p.week_status] || STATUS_META.pending
                        const callHref = getLocalCallHref(p.phone)
                        return (
                          <div
                            key={p.id}
                            style={{
                              background: elevBg,
                              border: `1px solid ${borderCol}`,
                              borderLeft: `4px solid ${st.color}`,
                              borderRadius: 12,
                              padding: 11,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 7
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 900, fontSize: '0.88rem', color: 'var(--text-primary)' }}>{p.name}</div>
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>
                                  {p.city || 'No City'} · {p.vasooli_day ? `📅 ${p.vasooli_day}` : 'Flexible'}
                                  {p.days_since_payment > 0 && !p.paid_this_week ? ` · ${p.days_since_payment}d unpaid` : ''}
                                </div>
                                {p.secondary_manager_name && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: '0.65rem', fontWeight: 800, padding: '2px 6px', borderRadius: 6, background: 'rgba(14,165,233,0.14)', color: '#0284c7' }}>
                                      {p.manager_role === 'secondary' ? `🤝 Support for ${p.co_manager_name}` : `🤝 2nd: ${p.secondary_manager_name}`}
                                    </span>
                                    {!readOnly && (
                                      <button
                                        type="button"
                                        disabled={handoverBusyId === p.id}
                                        onClick={() => handleHandoverToSecondary(p)}
                                        style={{
                                          padding: '2px 7px',
                                          borderRadius: 6,
                                          border: '1px solid rgba(16,185,129,0.45)',
                                          background: 'rgba(16,185,129,0.12)',
                                          color: '#10b981',
                                          fontSize: '0.65rem',
                                          fontWeight: 800,
                                          cursor: 'pointer'
                                        }}
                                      >
                                        {handoverBusyId === p.id ? '...' : `🔄 Shift → ${p.secondary_manager_name}`}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                              <span
                                style={{
                                  flexShrink: 0,
                                  fontSize: '0.66rem',
                                  fontWeight: 800,
                                  padding: '3px 7px',
                                  borderRadius: 99,
                                  background: st.bg,
                                  color: st.color,
                                  border: `1px solid ${st.border}`
                                }}
                              >
                                {st.label}
                              </span>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                              <div style={{ background: cardBg, borderRadius: 8, padding: '6px 8px' }}>
                                <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', fontWeight: 700 }}>IS HAFTE AAYE</div>
                                <div className="tabular-nums" style={{ fontSize: '0.9rem', fontWeight: 900, color: p.week_recovered > 0 ? '#10b981' : 'var(--text-muted)' }}>
                                  {p.week_recovered > 0 ? fmtRs(p.week_recovered) : 'Rs. 0'}
                                </div>
                                {p.last_week_payment_date && (
                                  <div style={{ fontSize: '0.62rem', color: '#10b981', fontWeight: 700 }}>
                                    {fmtDate(p.last_week_payment_date)}
                                  </div>
                                )}
                              </div>
                              <div style={{ background: cardBg, borderRadius: 8, padding: '6px 8px', textAlign: 'right' }}>
                                <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', fontWeight: 700 }}>BAQAYA (DUE)</div>
                                <div className="tabular-nums" style={{ fontSize: '0.9rem', fontWeight: 900, color: p.net_balance > 0.01 ? 'var(--text-primary)' : '#10b981' }}>
                                  {p.net_balance > 0.01 ? fmtRs(p.net_balance) : 'Rs. 0 NIL'}
                                </div>
                                {p.opening_week_balance > 0.01 && (
                                  <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>
                                    Mon: {fmtCompactRs(p.opening_week_balance)}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Individual Payment Pills if paid this week */}
                            {p.payments && p.payments.length > 0 && (
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {p.payments.map((pay) => (
                                  <span
                                    key={pay.id}
                                    style={{
                                      fontSize: '0.66rem',
                                      fontWeight: 700,
                                      padding: '2px 7px',
                                      borderRadius: 6,
                                      background: pay.mode === 'discount' ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.14)',
                                      color: pay.mode === 'discount' ? '#f59e0b' : '#10b981'
                                    }}
                                  >
                                    {pay.mode === 'online' ? '🏦' : pay.mode === 'discount' ? '🏷️' : '💵'} {fmtRs(pay.amount)} ({fmtDate(pay.date).slice(0, 5)})
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* Mobile Quick Action Row */}
                            <div style={{ display: 'grid', gridTemplateColumns: onCollectCash ? '1.15fr 0.85fr 0.85fr 0.95fr' : '1fr 1fr 1fr', gap: 5 }}>
                              {onCollectCash && (
                                <button
                                  type="button"
                                  disabled={isDayClosed}
                                  onClick={() => onCollectCash(p)}
                                  style={{
                                    padding: '7px 5px',
                                    borderRadius: 8,
                                    border: 'none',
                                    background: '#059669',
                                    color: '#fff',
                                    fontSize: '0.72rem',
                                    fontWeight: 800,
                                    cursor: isDayClosed ? 'not-allowed' : 'pointer',
                                    opacity: isDayClosed ? 0.5 : 1
                                  }}
                                >
                                  💵 Collect
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openLedger(p.id)}
                                style={{
                                  padding: '7px 5px',
                                  borderRadius: 8,
                                  border: `1px solid ${borderCol}`,
                                  background: cardBg,
                                  color: 'var(--text-primary)',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                📖 Khata
                              </button>
                              <a
                                href={callHref || undefined}
                                onClick={(ev) => { if (!callHref) { ev.preventDefault(); addToast('Phone missing', 'error') } }}
                                style={{
                                  textAlign: 'center',
                                  textDecoration: 'none',
                                  padding: '7px 5px',
                                  borderRadius: 8,
                                  border: '1px solid rgba(59,130,246,0.35)',
                                  background: 'rgba(59,130,246,0.12)',
                                  color: '#3b82f6',
                                  fontSize: '0.72rem',
                                  fontWeight: 800
                                }}
                              >
                                📞 Call
                              </a>
                              <button
                                type="button"
                                onClick={() => handlePartyReminder(p)}
                                style={{
                                  padding: '7px 5px',
                                  borderRadius: 8,
                                  border: '1px solid rgba(34,197,94,0.35)',
                                  background: 'rgba(34,197,94,0.12)',
                                  color: '#16a34a',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                💚 WA
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    /* Desktop Table */
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                          <tr style={{ background: elevBg, fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                            <th style={{ padding: '9px 12px' }}>Party Name</th>
                            <th style={{ padding: '9px 10px' }}>Vasooli Day</th>
                            <th style={{ padding: '9px 10px' }}>Week Status</th>
                            <th style={{ padding: '9px 12px', textAlign: 'right' }}>Mon Opening</th>
                            <th style={{ padding: '9px 12px', textAlign: 'right' }}>Is Hafte Recovery</th>
                            <th style={{ padding: '9px 12px', textAlign: 'right' }}>Current Baqaya</th>
                            <th style={{ padding: '9px 12px', textAlign: 'right' }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredParties.map((p) => {
                            const st = STATUS_META[p.week_status] || STATUS_META.pending
                            return (
                              <tr key={p.id} style={{ borderTop: `1px solid ${borderCol}`, fontSize: '0.82rem' }}>
                                <td style={{ padding: '10px 12px' }}>
                                  <div style={{ fontWeight: 700 }}>
                                    {p.name}
                                    {p.city && !String(p.name || '').toLowerCase().includes(String(p.city || '').toLowerCase()) && (
                                      <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> ({p.city})</span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: 2, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <span>
                                      {p.phone ? `📞 ${p.phone}` : '⚠️ Phone missing'}
                                      {p.last_payment_date ? ` · Last Paid: ${fmtDate(p.last_payment_date)}` : ''}
                                    </span>
                                    {p.secondary_manager_name && (
                                      <span style={{ fontSize: '0.65rem', fontWeight: 800, padding: '1px 6px', borderRadius: 6, background: 'rgba(14,165,233,0.14)', color: '#0284c7' }}>
                                        {p.manager_role === 'secondary' ? `🤝 Support for ${p.co_manager_name}` : `🤝 2nd: ${p.secondary_manager_name}`}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td style={{ padding: '10px 10px', fontSize: '0.77rem', fontWeight: 700, color: p.vasooli_day ? '#818cf8' : 'var(--text-muted)' }}>
                                  {p.vasooli_day || 'Flexible'}
                                </td>
                                <td style={{ padding: '10px 10px' }}>
                                  <span
                                    style={{
                                      display: 'inline-block',
                                      padding: '3px 8px',
                                      borderRadius: 99,
                                      fontSize: '0.71rem',
                                      fontWeight: 800,
                                      background: st.bg,
                                      color: st.color,
                                      border: `1px solid ${st.border}`
                                    }}
                                  >
                                    {st.label}
                                  </span>
                                </td>
                                <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right', color: 'var(--text-secondary)', fontWeight: 600 }}>
                                  {p.opening_week_balance > 0.01 ? fmtRs(p.opening_week_balance) : '—'}
                                  {p.week_credit_sales > 0 && (
                                    <div style={{ fontSize: '0.67rem', color: '#0ea5e9' }}>+{fmtCompactRs(p.week_credit_sales)} new</div>
                                  )}
                                </td>
                                <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>
                                  <div style={{ fontWeight: 900, color: p.week_recovered > 0 ? '#10b981' : 'var(--text-muted)' }}>
                                    {p.week_recovered > 0 ? fmtRs(p.week_recovered) : 'Rs. 0'}
                                  </div>
                                  {p.payments && p.payments.length > 0 && (
                                    <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 2 }}>
                                      {p.payments.slice(0, 3).map((pay) => (
                                        <span key={pay.id} style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
                                          {pay.mode === 'online' ? '🏦' : pay.mode === 'discount' ? '🏷️' : '💵'}{fmtCompactRs(pay.amount)} ({fmtDate(pay.date).slice(0, 5)})
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  {p.week_sale_returns > 0 && (
                                    <div style={{ fontSize: '0.67rem', color: '#a855f7', fontWeight: 700 }}>↩️ Wapsi {fmtRs(p.week_sale_returns)}</div>
                                  )}
                                </td>
                                <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: p.net_balance > 0.01 ? 'var(--text-primary)' : '#10b981' }}>
                                  {p.net_balance > 0.01 ? fmtRs(p.net_balance) : 'Rs. 0 NIL'}
                                </td>
                                <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                  <div style={{ display: 'inline-flex', gap: 5 }}>
                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => openLedger(p.id)}>
                                      📖 Khata
                                    </button>
                                    {!readOnly && p.secondary_manager_name && (
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        disabled={handoverBusyId === p.id}
                                        onClick={() => handleHandoverToSecondary(p)}
                                        style={{ color: '#10b981', borderColor: 'rgba(16,185,129,0.45)', fontWeight: 800 }}
                                        title={`Shift ownership permanently to ${p.secondary_manager_name}`}
                                      >
                                        {handoverBusyId === p.id ? '...' : `🔄 Shift → ${p.secondary_manager_name}`}
                                      </button>
                                    )}
                                    {!p.paid_this_week && p.net_balance > 0.01 && (
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => handlePartyReminder(p)}
                                        style={{ color: '#16a34a', borderColor: 'rgba(34,197,94,0.4)' }}
                                      >
                                        💚 Remind
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                    </div>
                  </div>
                </div>
              )}

              {/* ── 4-WEEK MANAGER COMPARISON MATRIX ── */}
              <div
                style={{
                  background: cardBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: compactMobile ? 14 : 'var(--radius)',
                  overflow: 'hidden'
                }}
              >
                <div style={{ padding: compactMobile ? '10px 12px' : '11px 14px', borderBottom: `1px solid ${borderCol}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: 900, color: 'var(--text-primary)' }}>
                    📅 4-Week Manager Comparison Matrix
                  </span>
                  <span style={{ fontSize: '0.69rem', color: 'var(--text-muted)' }}>
                    Week header tap kar ke switch karein
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: compactMobile ? 470 : 620 }}>
                    <thead>
                      <tr style={{ background: elevBg, fontSize: '0.7rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                        <th style={{ padding: '8px 10px' }}>Manager</th>
                        {trendWeeks.map((tw) => (
                          <th
                            key={tw.week_start}
                            onClick={() => setWeekStart(tw.is_current ? '' : tw.week_start)}
                            style={{
                              padding: '8px 8px',
                              textAlign: 'right',
                              cursor: 'pointer',
                              color: tw.is_selected ? '#10b981' : 'var(--text-muted)',
                              background: tw.is_selected ? 'rgba(16,185,129,0.12)' : 'transparent'
                            }}
                          >
                            <div>{tw.short_label}</div>
                            <div style={{ fontSize: '0.62rem', fontWeight: 500 }}>{tw.label}</div>
                          </th>
                        ))}
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Pending Due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {managers.map((m) => (
                        <tr
                          key={m.manager_key}
                          onClick={() => setSelectedManagerKey(m.manager_key)}
                          style={{
                            borderTop: `1px solid ${borderCol}`,
                            fontSize: '0.78rem',
                            cursor: 'pointer',
                            background: m.manager_key === selectedManagerKey ? 'rgba(99,102,241,0.08)' : 'transparent'
                          }}
                        >
                          <td style={{ padding: '8px 10px', fontWeight: 800 }}>
                            {m.is_unassigned ? '📂 ' : '👤 '}{m.manager_name}
                            <div style={{ fontSize: '0.66rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                              {m.paid_parties_count}/{m.total_parties} paid{m.missed_count > 0 ? ` · 🚨 ${m.missed_count}` : ''}
                            </div>
                          </td>
                          {(m.weekly_trend || []).map((wt) => (
                            <td
                              key={wt.week_start}
                              className="tabular-nums"
                              style={{
                                padding: '8px 8px',
                                textAlign: 'right',
                                fontWeight: wt.is_selected ? 900 : 600,
                                color: wt.recovered > 0 ? (wt.is_selected ? '#10b981' : 'var(--text-primary)') : 'var(--text-muted)',
                                background: wt.is_selected ? 'rgba(16,185,129,0.08)' : 'transparent'
                              }}
                            >
                              <div>{compactMobile ? fmtCompactRs(wt.recovered) : fmtRs(wt.recovered)}</div>
                              <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', fontWeight: 500 }}>
                                {wt.paid_parties_count}p
                              </div>
                            </td>
                          ))}
                          <td className="tabular-nums" style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: m.unpaid_balance_total > 0 ? '#ef4444' : '#10b981' }}>
                            {compactMobile ? fmtCompactRs(m.unpaid_balance_total) : fmtRs(m.unpaid_balance_total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* Built-in Party Ledger Modal (Desktop / Standalone) */}
      {internalLedgerPartyId && (
        <PartyLedgerModal
          partyId={internalLedgerPartyId}
          token={token}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin}
          onClose={() => setInternalLedgerPartyId(null)}
          onChanged={() => {
            loadData(weekStart)
            if (onRefreshAll) onRefreshAll()
          }}
        />
      )}
    </div>
  )
}
