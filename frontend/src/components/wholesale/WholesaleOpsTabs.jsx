import React, { useState, useEffect, useMemo, useRef } from 'react'
import {
  WEEKDAY_OPTIONS,
  todayPktDate,
  shiftPktDate,
  fmtRs,
  fmtDate,
  fmtDateTime,
  wsFetch,
  openWhatsAppDirect,
  buildPartyReminderText,
  uploadCompressedPhoto,
  printHtmlDocument,
  formatWhatsAppPartyCard,
  matchesSmartSearch
} from './wholesaleHelpers'
import WholesalePartySearchSelect from './WholesalePartySearchSelect'

// ── 1. Weekly Vasooli & Payment Reminder System ──────────────────────────────
export function WholesaleVasooliTab({
  token,
  addToast,
  isSuperAdmin = false,
  readOnly = false,
  onRefreshAll,
  onOpenManagerRecovery = null,
  onEditParty = null,
  onOpenLedger = null,
  refreshSignal = 0
}) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('due_today') // 'due_today' | 'stuck_15' | 'all'
  const [dayFilter, setDayFilter] = useState('all') // 'all' | 'Monday'..'Sunday' | 'flexible'
  const [managerFilter, setManagerFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [selectedPartyIds, setSelectedPartyIds] = useState(() => new Set())
  const [bulkDayValue, setBulkDayValue] = useState('Monday')
  const [savingBulkDay, setSavingBulkDay] = useState(false)
  const [savedManagers, setSavedManagers] = useState([])
  const [bulkManagerValue, setBulkManagerValue] = useState('')
  const [savingBulkMgr, setSavingBulkMgr] = useState(false)
  const [bulkSecManagerValue, setBulkSecManagerValue] = useState('')
  const [savingBulkSecMgr, setSavingBulkSecMgr] = useState(false)
  const [shiftingBulkMgr, setShiftingBulkMgr] = useState(false)
  const [bulkOverwriteExisting, setBulkOverwriteExisting] = useState(false)

  const loadVasooli = async () => {
    setLoading(true)
    try {
      const [res, mgrRes] = await Promise.all([
        wsFetch('/vasooli', { token }),
        wsFetch('/managers', { token }).catch(() => ({ data: [] }))
      ])
      setData(res.data)
      if (Array.isArray(mgrRes?.data)) setSavedManagers(mgrRes.data)
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadVasooli()
  }, [refreshSignal])

  const parties = data?.parties || []
  const namedDays = useMemo(() => WEEKDAY_OPTIONS.filter((w) => Boolean(w.value)), [])

  const dayCounts = useMemo(() => {
    const counts = { flexible: 0 }
    for (const d of namedDays) counts[d.value] = 0
    for (const p of parties) {
      const vd = String(p.vasooli_day || '').trim()
      if (vd && counts[vd] !== undefined) counts[vd] += 1
      else counts.flexible += 1
    }
    return counts
  }, [parties, namedDays])

  const filtered = useMemo(() => {
    return parties.filter((p) => {
      // If a specific weekday/flexible pill is selected, show ALL receivables for that day (don't hide behind today's weekday)
      if (dayFilter === 'all' && filter === 'due_today' && !p.is_due_today) return false
      if (filter === 'stuck_15' && (Number(p.days_since_payment) || 0) < 15) return false
      const vd = String(p.vasooli_day || '').trim()
      if (dayFilter === 'flexible' && vd) return false
      if (dayFilter !== 'all' && dayFilter !== 'flexible' && vd.toLowerCase() !== dayFilter.toLowerCase()) return false
      const pMgr = String(p.assigned_manager_name || '').trim()
      const sMgr = String(p.secondary_manager_name || '').trim()
      if (managerFilter === '__unassigned' && (pMgr || sMgr)) return false
      if (managerFilter !== 'all' && managerFilter !== '__unassigned' && pMgr !== managerFilter && sMgr !== managerFilter) return false
      if (search.trim()) {
        return matchesSmartSearch([p.name, p.city, p.phone, pMgr, sMgr, vd], search)
      }
      return true
    })
  }, [parties, filter, dayFilter, managerFilter, search])

  const allManagersList = useMemo(() => {
    const map = new Map()
    const addMgr = (nameRaw) => {
      const mName = String(nameRaw || '').trim()
      if (!mName) return
      if (!map.has(mName)) map.set(mName, { name: mName, count: 0 })
      map.get(mName).count += 1
    }
    for (const p of parties) {
      addMgr(p.assigned_manager_name)
      const sec = String(p.secondary_manager_name || '').trim()
      if (sec && sec.toLowerCase() !== String(p.assigned_manager_name || '').trim().toLowerCase()) addMgr(sec)
    }
    return Array.from(map.values())
  }, [parties])

  // Manager share groups scoped to active Day / Filter (includes both Primary & 2nd Support Manager!)
  const managerGroups = useMemo(() => {
    const map = new Map()
    const pushToMgr = (mNameRaw, mPhoneRaw, partyObj, isSupport) => {
      const mName = String(mNameRaw || '').trim()
      if (!mName) return
      if (!map.has(mName)) {
        map.set(mName, { name: mName, phone: mPhoneRaw || '', list: [] })
      }
      const g = map.get(mName)
      if (!g.phone && mPhoneRaw) g.phone = mPhoneRaw
      g.list.push({ ...partyObj, __isSupport: isSupport })
    }
    for (const p of filtered) {
      const pMgr = String(p.assigned_manager_name || '').trim()
      const sMgr = String(p.secondary_manager_name || '').trim()
      if (pMgr) pushToMgr(pMgr, p.assigned_manager_phone || '', p, false)
      if (sMgr && sMgr.toLowerCase() !== pMgr.toLowerCase()) {
        pushToMgr(sMgr, p.secondary_manager_phone || '', p, true)
      }
    }
    return Array.from(map.values())
  }, [filtered])

  const handleUpdatePartyVasooliDay = async (partyId, nextDay) => {
    const prevParties = parties
    setData((prev) => prev ? {
      ...prev,
      parties: (prev.parties || []).map((p) => (p.id === partyId ? { ...p, vasooli_day: nextDay } : p))
    } : prev)
    try {
      await wsFetch(`/parties/${partyId}`, {
        method: 'PUT',
        token,
        body: { vasooli_day: nextDay }
      })
      addToast(`📅 Vasooli Day "${nextDay || 'Flexible'}" save ho gaya`, 'success')
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      setData((prev) => (prev ? { ...prev, parties: prevParties } : prev))
      addToast(err.message, 'error')
    }
  }

  const handleUpdatePartyManager = async (partyId, nextVal) => {
    const isUnassign = !nextVal || nextVal === '__unassign__'
    const matched = savedManagers.find((m) => m.name.toLowerCase() === String(nextVal || '').toLowerCase())
    const targetName = isUnassign ? '' : (matched?.name || nextVal)
    const targetPhone = isUnassign ? '' : (matched?.phone || '')
    const prevParties = parties
    setData((prev) => prev ? {
      ...prev,
      parties: (prev.parties || []).map((p) => (
        p.id === partyId
          ? { ...p, assigned_manager_name: targetName, assigned_manager_phone: targetPhone }
          : p
      ))
    } : prev)
    try {
      await wsFetch(`/parties/${partyId}`, {
        method: 'PUT',
        token,
        body: { assigned_manager_name: targetName, assigned_manager_phone: targetPhone }
      })
      addToast(targetName ? `👤 Manager "${targetName}" assign ho gaya` : '🚫 Manager remove kar diya', 'success')
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      setData((prev) => (prev ? { ...prev, parties: prevParties } : prev))
      addToast(err.message, 'error')
    }
  }

  const getBulkTarget = () => {
    const manualSelected = selectedPartyIds.size > 0
    const ids = manualSelected ? Array.from(selectedPartyIds) : filtered.map((p) => p.id)
    // Safe rule: manual checkboxes overwrite all ticked; Day/View bulk skips already-assigned unless user ticks Overwrite
    const onlyUnassigned = manualSelected ? false : !bulkOverwriteExisting
    return { ids, manualSelected, onlyUnassigned }
  }

  const handleBulkAssignDay = async () => {
    const { ids, manualSelected, onlyUnassigned } = getBulkTarget()
    if (ids.length === 0) return
    const targetVal = bulkDayValue === '__flexible__' ? '' : bulkDayValue
    if (!manualSelected && !window.confirm(`${ids.length} visible parties (${onlyUnassigned ? 'sirf Flexible/Unset' : 'SAB parties'}) ka Vasooli Day "${targetVal || 'Flexible'}" set karein?`)) return
    setSavingBulkDay(true)
    try {
      const res = await wsFetch('/parties/bulk-update', {
        method: 'POST',
        token,
        body: {
          party_ids: ids,
          action: 'vasooli_day',
          value: targetVal,
          only_unassigned: targetVal ? onlyUnassigned : false
        }
      })
      addToast(res.message || `✅ Vasooli Day update ho gaya!`, 'success')
      setSelectedPartyIds(new Set())
      await loadVasooli()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSavingBulkDay(false)
    }
  }

  const handleBulkAssignManager = async () => {
    const { ids, manualSelected, onlyUnassigned } = getBulkTarget()
    if (ids.length === 0) return
    if (!bulkManagerValue) return addToast('Pehle Manager select karein', 'error')
    const isUnassign = bulkManagerValue === '__unassign__'
    const matched = savedManagers.find((m) => m.name.toLowerCase() === bulkManagerValue.toLowerCase())
    const targetName = isUnassign ? '' : (matched?.name || bulkManagerValue)
    const targetPhone = isUnassign ? '' : (matched?.phone || '')
    if (!manualSelected) {
      const scopeDesc = isUnassign
        ? `ALL ${ids.length} visible (${activeDayTitle}) parties se Manager remove karein?`
        : `${ids.length} visible (${activeDayTitle}) parties mein se ${onlyUnassigned ? 'sirf Unassigned' : 'SAB (overwrite)'} par Manager "${targetName}" assign karein?`
      if (!window.confirm(scopeDesc)) return
    }
    setSavingBulkMgr(true)
    try {
      const res = await wsFetch('/parties/bulk-update', {
        method: 'POST',
        token,
        body: {
          party_ids: ids,
          action: 'primary_manager',
          value: targetName,
          phone: targetPhone,
          only_unassigned: isUnassign ? false : onlyUnassigned
        }
      })
      addToast(res.message || '✅ Manager assign ho gaya!', 'success')
      setSelectedPartyIds(new Set())
      await loadVasooli()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSavingBulkMgr(false)
    }
  }

  const handleBulkAssignSecManager = async () => {
    const { ids, manualSelected, onlyUnassigned } = getBulkTarget()
    if (ids.length === 0) return
    if (!bulkSecManagerValue) return addToast('Pehle 2nd / Support Manager select karein', 'error')
    const isClear = bulkSecManagerValue === '__clear__'
    const matched = savedManagers.find((m) => m.name.toLowerCase() === bulkSecManagerValue.toLowerCase())
    const targetName = isClear ? '' : (matched?.name || bulkSecManagerValue)
    const targetPhone = isClear ? '' : (matched?.phone || '')
    if (!manualSelected) {
      const scopeDesc = isClear
        ? `ALL ${ids.length} visible (${activeDayTitle}) parties se 2nd Manager remove karein?`
        : `${ids.length} visible (${activeDayTitle}) parties mein se ${onlyUnassigned ? 'sirf Unassigned 2nd Mgr' : 'SAB (overwrite)'} par "${targetName}" attach karein?`
      if (!window.confirm(scopeDesc)) return
    }
    setSavingBulkSecMgr(true)
    try {
      const res = await wsFetch('/parties/bulk-update', {
        method: 'POST',
        token,
        body: {
          party_ids: ids,
          action: 'secondary_manager',
          value: targetName,
          phone: targetPhone,
          only_unassigned: isClear ? false : onlyUnassigned
        }
      })
      addToast(res.message || '🤝 2nd Manager update ho gaya!', 'success')
      setSelectedPartyIds(new Set())
      await loadVasooli()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSavingBulkSecMgr(false)
    }
  }

  const handleBulkHandoverToSecondary = async () => {
    const { ids } = getBulkTarget()
    if (ids.length === 0) return
    if (!window.confirm(`${ids.length} parties me jin par 2nd Manager attached hai, unka Primary Manager 2nd Manager ko bana dein (load shift)?`)) return
    setShiftingBulkMgr(true)
    try {
      const res = await wsFetch('/parties/handover-manager', {
        method: 'POST',
        token,
        body: { party_ids: ids }
      })
      addToast(res.message || '🔄 Parties shift ho gayin!', 'success')
      setSelectedPartyIds(new Set())
      await loadVasooli()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setShiftingBulkMgr(false)
    }
  }

  const activeDayTitle = dayFilter === 'all' ? 'All Days' : dayFilter === 'flexible' ? 'Flexible / Unset Day' : dayFilter

  const handleShareListToManager = async (mgr) => {
    const target = mgr.list
    if (!target || target.length === 0) return
    const dayTagHdr = dayFilter !== 'all' ? ` • 📅 ${activeDayTitle}` : ''
    const totalDue = target.reduce((s, p) => s + (Number(p.net_balance) || 0), 0)
    const cards = target.map((p, i) => formatWhatsAppPartyCard(p, i, {
      roleTag: p.__isSupport ? '🤝 Support' : ''
    }))
    const header = [
      `Assalam-o-Alaikum *${mgr.name}*,`,
      ``,
      `⚠️ *VASOOLI FOLLOW-UP LIST*`,
      `🗓️ ${data?.today_weekday || ''} (${fmtDate(data?.today_date || todayPktDate())})${dayTagHdr}`,
      `📋 *${target.length} Parties*  •  💰 *${fmtRs(totalDue)}*`
    ].join('\n')
    const fullMsg = `${header}\n\n${cards.join('\n\n')}\n\n_Baraye meharbani follow-up kar ke update dein. Shukriya!_`
    await openWhatsAppDirect(mgr.phone, fullMsg, addToast)
  }

  const handleSendCustomerReminder = async (party) => {
    const msg = buildPartyReminderText(party)
    await openWhatsAppDirect(party.phone, msg, addToast)
    if (readOnly) return
    try {
      await wsFetch(`/parties/${party.id}/mark-reminded`, { method: 'POST', token })
      await loadVasooli()
      if (onRefreshAll) onRefreshAll()
    } catch (_) {}
  }

  const handleCopyTeamVasooliList = () => {
    const targetList = filtered
    if (targetList.length === 0) return addToast('Is filter/day mein koi receivable party nahi hai', 'info')

    const total = targetList.reduce((acc, p) => acc + (Number(p.net_balance) || 0), 0)
    const cards = targetList.map((p, i) => formatWhatsAppPartyCard(p, i))
    const header = [
      `📅 *${dayFilter !== 'all' ? `${activeDayTitle.toUpperCase()} ` : 'WEEKLY '}VASOOLI LIST*`,
      `🗓️ ${data?.today_weekday || ''} (${fmtDate(data?.today_date || todayPktDate())})`,
      `📋 *${targetList.length} Parties*${isSuperAdmin ? `  •  💰 *${fmtRs(total)}*` : ''}`
    ].join('\n')
    navigator.clipboard.writeText(`${header}\n\n${cards.join('\n\n')}\n\n_Vasooli ke baad Day Book mein IN entry zaroor dalein._`)
    addToast('📋 Team Weekly Vasooli List WhatsApp ke liye copy ho gayi!', 'success')
  }

  const escapeHtml = (str) => String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  const handlePrintVasooliSheet = () => {
    const targetList = filtered
    if (targetList.length === 0) return addToast('Print karne ke liye is filter/day mein koi receivable party nahi hai', 'info')
    const totalDue = targetList.reduce((acc, p) => acc + (Number(p.net_balance) || 0), 0)
    const todayStr = data?.today_date || todayPktDate()
    const filterLabel = dayFilter !== 'all'
      ? `Day: ${activeDayTitle}`
      : (filter === 'all' ? 'All Receivables' : filter === 'stuck_15' ? 'Stuck 15+ Days' : 'Due Today / Weekly')
    const mgrLabel = managerFilter === 'all' ? 'All Managers' : managerFilter === '__unassigned' ? 'Unassigned' : managerFilter

    const rowsHtml = targetList.map((p, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${escapeHtml(p.name)}</strong></td>
        <td>${escapeHtml(p.city || '—')}</td>
        <td>${escapeHtml(p.phone || '—')}</td>
        <td>${escapeHtml(p.assigned_manager_name || p.assigned_manager || '—')}</td>
        <td>${escapeHtml(p.vasooli_day || 'Flexible')} (${Number(p.days_since_payment) || 0}d)</td>
        <td class="right dr"><strong>${fmtRs(p.net_balance)}</strong></td>
        <td style="width:110px"></td>
        <td style="width:115px">☐</td>
      </tr>
    `).join('')

    printHtmlDocument(`Vasooli Sheet — ${fmtDate(todayStr)}`, `
      <div class="header">
        <div>
          <div class="brand">🏪 TRACE WHOLESALE — RECEIVABLES & VASOOLI SHEET</div>
          <div class="sub">
            Date: <strong>${fmtDate(todayStr)} (${escapeHtml(data?.today_weekday || '')})</strong> •
            Filter: <strong>${escapeHtml(filterLabel)}</strong> •
            Manager: <strong>${escapeHtml(mgrLabel)}</strong>
          </div>
        </div>
      </div>
      <div class="cards">
        <div class="card"><div class="card-label">Total Parties</div><div class="card-val">${targetList.length}</div></div>
        ${isSuperAdmin ? `<div class="card"><div class="card-label">Total Receivable (Lene)</div><div class="card-val dr">${fmtRs(totalDue)}</div></div>` : ''}
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Party / Shop</th>
            <th>City</th>
            <th>Phone</th>
            <th>Manager</th>
            <th>Day / Delay</th>
            <th class="right">Balance (Lene)</th>
            <th>Vasooli Received</th>
            <th>✓ / Remarks</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          ${isSuperAdmin ? `<tr><td colspan="6" class="right"><strong>GRAND TOTAL RECEIVABLE</strong></td><td class="right dr"><strong>${fmtRs(totalDue)}</strong></td><td colspan="2"></td></tr>` : ''}
        </tbody>
      </table>
    `)
  }

  const handleExportVasooliExcel = async () => {
    const targetList = filtered
    if (targetList.length === 0) return addToast('Export karne ke liye is filter/day mein koi receivable party nahi hai', 'info')
    try {
      const XLSX = await import('xlsx')
      const todayStr = data?.today_date || todayPktDate()
      const totalDue = targetList.reduce((acc, p) => acc + (Number(p.net_balance) || 0), 0)
      const sheetRows = targetList.map((p, idx) => ({
        'Sr #': idx + 1,
        'Party Name': p.name || '',
        City: p.city || '',
        Phone: p.phone || '',
        Manager: p.assigned_manager_name || p.assigned_manager || '',
        'Vasooli Day': p.vasooli_day || 'Flexible',
        'Days Unpaid': Number(p.days_since_payment) || 0,
        'Last Payment Date': p.last_payment_date ? fmtDate(p.last_payment_date) : '',
        'Receivable Balance (Rs)': Math.round(Number(p.net_balance) || 0),
        'Vasooli Received (Rs)': '',
        Remarks: ''
      }))
      if (isSuperAdmin) {
        sheetRows.push({
          'Sr #': '',
          'Party Name': 'GRAND TOTAL RECEIVABLE',
          City: '',
          Phone: '',
          Manager: '',
          'Vasooli Day': '',
          'Days Unpaid': '',
          'Last Payment Date': '',
          'Receivable Balance (Rs)': Math.round(totalDue),
          'Vasooli Received (Rs)': '',
          Remarks: ''
        })
      }
      const ws = XLSX.utils.json_to_sheet(sheetRows)
      ws['!cols'] = [
        { wch: 6 }, { wch: 28 }, { wch: 15 }, { wch: 15 }, { wch: 16 },
        { wch: 13 }, { wch: 12 }, { wch: 16 }, { wch: 22 }, { wch: 20 }, { wch: 22 }
      ]
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, 'Vasooli_Receivables')
      const daySlug = dayFilter === 'all' ? 'AllDays' : dayFilter
      XLSX.writeFile(wb, `TRACE_Vasooli_${daySlug}_${todayStr}.xlsx`)
      addToast(`📥 Excel sheet (${targetList.length} parties) download ho gayi!`, 'success')
    } catch (err) {
      addToast(err.message || 'Excel export fail ho gaya', 'error')
    }
  }

  return (
    <div>
      {/* Header Banner */}
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-bright)',
          borderRadius: 'var(--radius)',
          padding: 16,
          marginBottom: 16,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12
        }}
      >
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>
            📅 Weekly Payment Reminder & Vasooli Schedule ({data?.today_weekday || '...'})
          </h3>
          <p style={{ margin: 0, marginTop: 3, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            Customer ko 1-Click WhatsApp Reminder bhejein ya Shop Team ke liye Consolidated Vasooli List copy karein.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {typeof onOpenManagerRecovery === 'function' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onOpenManagerRecovery}
              style={{ borderColor: 'rgba(99,102,241,0.5)', color: '#818cf8', fontWeight: 800 }}
            >
              📊 Manager Weekly Recovery →
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadVasooli} disabled={loading}>
            🔄 Refresh
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handlePrintVasooliSheet} disabled={loading || filtered.length === 0}>
            🖨️ Print / PDF ({filtered.length})
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleExportVasooliExcel} disabled={loading || filtered.length === 0} style={{ borderColor: 'rgba(34,197,94,0.45)', color: 'var(--green)', fontWeight: 700 }}>
            📥 Excel ({filtered.length})
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCopyTeamVasooliList}>
            📋 Copy Team Vasooli List ({filtered.length})
          </button>
        </div>
      </div>

      {/* Filter & Search */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {[
            { id: 'due_today', label: `🔔 Due Today / Weekly (${parties.filter((p) => p.is_due_today).length})` },
            { id: 'stuck_15', label: `🚨 Stuck 15+ Days (${data?.stuck_15d_count || 0})` },
            { id: 'all', label: `📗 All Receivables (${parties.length})` }
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-sm ${filter === f.id && (f.id !== 'due_today' || dayFilter === 'all') ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setFilter(f.id)
                if (f.id === 'due_today') setDayFilter('all')
              }}
            >
              {f.label}
            </button>
          ))}
          {allManagersList.length > 0 && (
            <select
              className="form-select"
              style={{ padding: '4px 8px', fontSize: '0.75rem', width: 175 }}
              value={managerFilter}
              onChange={(e) => setManagerFilter(e.target.value)}
            >
              <option value="all">👤 All Managers</option>
              {allManagersList.map((m) => (
                <option key={m.name} value={m.name}>👤 {m.name} ({m.count})</option>
              ))}
              <option value="__unassigned">— Unassigned —</option>
            </select>
          )}
        </div>
        <input className="form-input" placeholder="🔍 Search customer, city, day or manager..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 230 }} />
      </div>

      {/* 📅 Day-Wise Vasooli Filter Strip (Monday .. Sunday + Flexible) */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12, padding: '8px 12px', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
        <span style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-muted)', marginRight: 4 }}>
          📅 Day-Wise Vasooli:
        </span>
        {[
          { id: 'all', label: `All Days (${parties.length})` },
          ...namedDays.map((d) => ({ id: d.value, label: `${d.value} (${dayCounts[d.value] || 0})` })),
          { id: 'flexible', label: `🔄 Flexible / No Day (${dayCounts.flexible || 0})` }
        ].map((dp) => {
          const isToday = dp.id === data?.today_weekday
          const active = dayFilter === dp.id
          return (
            <button
              key={dp.id}
              type="button"
              className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
              style={{
                fontSize: '0.73rem',
                padding: '4px 9px',
                borderColor: !active && isToday ? 'rgba(34,197,94,0.5)' : undefined
              }}
              onClick={() => {
                setDayFilter(dp.id)
                if (dp.id !== 'all' && filter === 'due_today') setFilter('all')
              }}
            >
              {isToday ? `📍 ${dp.label}` : dp.label}
            </button>
          )
        })}
      </div>

      {/* Always-Visible Quick Day-Wise & Selection Bulk Manager / Day Assignment Bar (Hidden for Read-Only Viewer) */}
      {!readOnly && filtered.length > 0 && (() => {
        const isManualSel = selectedPartyIds.size > 0
        const unassignedInView = filtered.filter((p) => !String(p.assigned_manager_name || '').trim()).length
        const scopeBadge = isManualSel
          ? `✅ ${selectedPartyIds.size} Selected`
          : `📅 ${activeDayTitle} (${filtered.length} parties · ${unassignedInView} unassigned)`
        return (
          <div
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
              marginBottom: 12,
              padding: '9px 12px',
              background: isManualSel ? 'rgba(99,102,241,0.12)' : 'var(--bg-surface)',
              border: `1px solid ${isManualSel ? 'rgba(99,102,241,0.42)' : 'var(--border)'}`,
              borderRadius: 'var(--radius)'
            }}
          >
            <span style={{ fontSize: '0.75rem', fontWeight: 800, color: isManualSel ? '#6366f1' : 'var(--text-primary)' }}>
              {scopeBadge}
            </span>

            {!isManualSel && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  color: bulkOverwriteExisting ? '#d97706' : 'var(--text-muted)',
                  cursor: 'pointer',
                  padding: '2px 7px',
                  borderRadius: 6,
                  background: bulkOverwriteExisting ? 'rgba(245,158,11,0.14)' : 'var(--bg-elevated)',
                  border: `1px solid ${bulkOverwriteExisting ? 'rgba(245,158,11,0.45)' : 'var(--border)'}`
                }}
                title="By default sirf Unassigned parties par assign hota hai — isay tick karne par existing managers bhi overwrite ho jayenge"
              >
                <input
                  type="checkbox"
                  checked={bulkOverwriteExisting}
                  onChange={(e) => setBulkOverwriteExisting(e.target.checked)}
                />
                <span>Overwrite existing</span>
              </label>
            )}

            <span style={{ color: 'var(--border-bright)' }}>|</span>

            <select
              className="form-select"
              style={{ width: 165, padding: '4px 8px', fontSize: '0.75rem', fontWeight: 700 }}
              value={bulkManagerValue}
              onChange={(e) => setBulkManagerValue(e.target.value)}
            >
              <option value="">👤 Primary Manager...</option>
              {savedManagers.map((m) => (
                <option key={m.name.toLowerCase()} value={m.name}>
                  👤 {m.name}{m.phone ? ` (${m.phone})` : ''}
                </option>
              ))}
              <option value="__unassign__">🚫 Remove Manager</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={savingBulkMgr || !bulkManagerValue}
              onClick={handleBulkAssignManager}
              style={{ borderColor: 'rgba(168,85,247,0.5)', color: '#a855f7', fontWeight: 800 }}
            >
              {savingBulkMgr ? 'Saving...' : '👤 Assign Primary'}
            </button>

            <select
              className="form-select"
              style={{ width: 160, padding: '4px 8px', fontSize: '0.75rem', fontWeight: 700 }}
              value={bulkSecManagerValue}
              onChange={(e) => setBulkSecManagerValue(e.target.value)}
            >
              <option value="">🤝 2nd Support Mgr...</option>
              {savedManagers.map((m) => (
                <option key={`sec_${m.name.toLowerCase()}`} value={m.name}>
                  🤝 {m.name}{m.phone ? ` (${m.phone})` : ''}
                </option>
              ))}
              <option value="__clear__">🚫 Clear 2nd Manager</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={savingBulkSecMgr || !bulkSecManagerValue}
              onClick={handleBulkAssignSecManager}
              style={{ borderColor: 'rgba(14,165,233,0.5)', color: '#0284c7', fontWeight: 800 }}
            >
              {savingBulkSecMgr ? 'Saving...' : '🤝 Assign 2nd'}
            </button>

            <span style={{ color: 'var(--border-bright)' }}>|</span>

            <select
              className="form-select"
              style={{ width: 145, padding: '4px 8px', fontSize: '0.75rem', fontWeight: 700 }}
              value={bulkDayValue}
              onChange={(e) => setBulkDayValue(e.target.value)}
            >
              {namedDays.map((d) => <option key={d.value} value={d.value}>📅 {d.label}</option>)}
              <option value="__flexible__">🔄 Flexible (Unset)</option>
            </select>
            <button type="button" className="btn btn-primary btn-sm" disabled={savingBulkDay} onClick={handleBulkAssignDay}>
              {savingBulkDay ? 'Saving...' : '💾 Assign Day'}
            </button>

            {isManualSel ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={shiftingBulkMgr}
                  onClick={handleBulkHandoverToSecondary}
                  style={{ borderColor: 'rgba(16,185,129,0.5)', color: '#10b981', fontWeight: 800 }}
                  title="Selected shared parties ko 2nd Manager par permanently shift karein"
                >
                  {shiftingBulkMgr ? 'Shifting...' : '🔄 Shift → 2nd'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedPartyIds(new Set())}>
                  ✕ Clear
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedPartyIds(new Set(filtered.map((p) => p.id)))}
                style={{ fontSize: '0.71rem' }}
              >
                ☑️ Select All ({filtered.length})
              </button>
            )}
          </div>
        )
      })()}

      {/* Manager-Wise Unpaid List Share Strip */}
      {managerGroups.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, padding: '10px 12px', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
          <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', alignSelf: 'center' }}>
            📲 Share Unpaid List to Manager:
          </span>
          {managerGroups.map((mgr) => (
            <button
              key={mgr.name}
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => handleShareListToManager(mgr)}
              style={{ borderColor: 'rgba(168,85,247,0.4)', color: '#a855f7', fontWeight: 700 }}
              title={mgr.phone ? `Send ${mgr.list.length} unpaid parties list to ${mgr.name} (${mgr.phone})` : 'Manager phone set nahi — WhatsApp list copy/open hogi'}
            >
              👤 {mgr.name} ({mgr.list.length}) 📲
            </button>
          ))}
        </div>
      )}

      {/* Parties List */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                {!readOnly && (
                  <th style={{ padding: '10px 8px', width: 32, textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={filtered.length > 0 && filtered.every((p) => selectedPartyIds.has(p.id))}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedPartyIds(new Set(filtered.map((p) => p.id)))
                        else setSelectedPartyIds(new Set())
                      }}
                      title="Select visible parties for bulk Vasooli Day assignment"
                    />
                  </th>
                )}
                <th style={{ padding: '10px 14px' }}>Party Name</th>
                <th style={{ padding: '10px 10px' }}>{readOnly ? 'Manager' : 'Manager (1-Click Set)'}</th>
                <th style={{ padding: '10px 10px' }}>{readOnly ? 'Vasooli Day' : 'Vasooli Day (1-Click Set)'}</th>
                <th style={{ padding: '10px 12px' }}>Last Payment / Aging</th>
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>Balance (Lene Hain)</th>
                <th style={{ padding: '10px 10px', textAlign: 'center' }}>Status</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>Loading Vasooli schedule...</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={8} style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>Is day/filter mein koi receivable party nahi hai. Neeche/All Receivables se parties ko "{activeDayTitle}" assign karein.</td></tr>
              ) : (
                filtered.map((p) => {
                  const agingColor = p.days_since_payment > 30 ? 'var(--red)' : p.days_since_payment >= 15 ? '#f59e0b' : 'var(--green)'
                  const curMgr = String(p.assigned_manager_name || '').trim()
                  const mgrOptions = savedManagers.some((m) => m.name.toLowerCase() === curMgr.toLowerCase()) || !curMgr
                    ? savedManagers
                    : [{ name: curMgr, phone: p.assigned_manager_phone || '' }, ...savedManagers]
                  return (
                    <tr key={p.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.83rem' }}>
                      {!readOnly && (
                        <td style={{ padding: '10px 8px', textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={selectedPartyIds.has(p.id)}
                            onChange={(e) => {
                              setSelectedPartyIds((prev) => {
                                const next = new Set(prev)
                                if (e.target.checked) next.add(p.id)
                                else next.delete(p.id)
                                return next
                              })
                            }}
                          />
                        </td>
                      )}
                      <td style={{ padding: '10px 14px', fontWeight: 700 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            onClick={() => onOpenLedger && onOpenLedger(p.id)}
                            title={onOpenLedger ? 'Click to open Party Khata / Ledger' : p.name}
                            style={{
                              cursor: onOpenLedger ? 'pointer' : 'default',
                              textDecoration: onOpenLedger ? 'underline' : 'none',
                              textDecorationColor: 'var(--border-bright)'
                            }}
                          >
                            {p.name}
                          </span>
                          {p.city && !String(p.name || '').toLowerCase().includes(String(p.city || '').toLowerCase()) ? (
                            <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>({p.city})</span>
                          ) : null}
                          {onEditParty && (
                            <button
                              type="button"
                              onClick={() => onEditParty(p)}
                              title="Party naam, city, phone, manager, vasooli day ya notes edit karein"
                              style={{
                                padding: '1px 6px',
                                borderRadius: 5,
                                border: '1px solid var(--border)',
                                background: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                                fontSize: '0.67rem',
                                fontWeight: 700,
                                cursor: 'pointer'
                              }}
                            >
                              ✏️ Edit
                            </button>
                          )}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 400, display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                          <span>{p.phone ? `📞 ${p.phone}` : '⚠️ Phone number missing'}</span>
                          {p.secondary_manager_name && <span style={{ color: '#0284c7', fontWeight: 600 }}>🤝 2nd: {p.secondary_manager_name}</span>}
                        </div>
                      </td>
                      <td style={{ padding: '10px 10px' }}>
                        {readOnly ? (
                          <span style={{ fontSize: '0.74rem', fontWeight: 700, color: curMgr ? '#a855f7' : 'var(--text-muted)' }}>
                            👤 {curMgr || 'Unassigned'}
                          </span>
                        ) : (
                          <select
                            className="form-select"
                            value={curMgr}
                            onChange={(e) => handleUpdatePartyManager(p.id, e.target.value)}
                            style={{
                              padding: '3px 8px',
                              fontSize: '0.73rem',
                              fontWeight: 700,
                              width: 148,
                              borderColor: curMgr ? 'rgba(168,85,247,0.45)' : undefined,
                              color: curMgr ? '#a855f7' : 'var(--text-muted)'
                            }}
                          >
                            <option value="">👤 Unassigned</option>
                            {mgrOptions.map((m) => (
                              <option key={m.name.toLowerCase()} value={m.name}>
                                👤 {m.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td style={{ padding: '10px 10px' }}>
                        {readOnly ? (
                          <span style={{ fontSize: '0.74rem', fontWeight: 700, color: p.vasooli_day ? '#818cf8' : 'var(--text-secondary)' }}>
                            📅 {p.vasooli_day || 'Flexible (7d+)'}
                          </span>
                        ) : (
                          <select
                            className="form-select"
                            value={p.vasooli_day || ''}
                            onChange={(e) => handleUpdatePartyVasooliDay(p.id, e.target.value)}
                            style={{
                              padding: '3px 8px',
                              fontSize: '0.73rem',
                              fontWeight: 700,
                              width: 138,
                              borderColor: p.vasooli_day ? 'rgba(99,102,241,0.45)' : undefined,
                              color: p.vasooli_day ? '#818cf8' : 'var(--text-secondary)'
                            }}
                          >
                            {WEEKDAY_OPTIONS.map((d) => (
                              <option key={d.value || '__flex__'} value={d.value}>
                                {d.value ? `📅 ${d.label}` : 'Flexible (7d+)'}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ color: agingColor, fontWeight: 700 }}>
                          {p.days_since_payment} {Number(p.days_since_payment) === 1 ? 'day' : 'days'} ago
                        </span>
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                          {p.last_payment_date ? `Last paid: ${fmtDate(p.last_payment_date)}` : 'No payment yet'}
                        </div>
                      </td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: 'var(--green)', fontSize: '0.9rem' }}>
                        {fmtRs(p.net_balance)}
                      </td>
                      <td style={{ padding: '10px 10px', textAlign: 'center' }}>
                        {p.reminded_today ? (
                          <span style={{ padding: '3px 8px', borderRadius: 10, fontSize: '0.7rem', fontWeight: 700, background: 'rgba(34,197,94,0.14)', color: 'var(--green)' }}>
                            ✅ Reminded Today
                          </span>
                        ) : p.is_due_today ? (
                          <span style={{ padding: '3px 8px', borderRadius: 10, fontSize: '0.7rem', fontWeight: 700, background: 'rgba(245,158,11,0.16)', color: '#f59e0b' }}>
                            🔔 Due Today
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>Scheduled</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          {onEditParty && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => onEditParty(p)}
                              title="Edit Party"
                            >
                              ✏️
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => handleSendCustomerReminder(p)}
                            style={{ background: '#16a34a', borderColor: '#16a34a' }}
                          >
                            📲 Send WA Reminder
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── 2. Post-Dated Cheque (PDC) Reminder & Auto-Clear Tab ─────────────────────
export function WholesaleChequesTab({ token, addToast, isSuperAdmin = false, parties = [], onRefreshAll, onPreviewPhoto }) {
  const fileRef = useRef(null)
  const [cheques, setCheques] = useState([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState('pending')
  const [dirFilter, setDirFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  const [form, setForm] = useState(() => ({
    party_id: '',
    direction: 'in',
    bank_name: '',
    cheque_number: '',
    amount: '',
    issue_date: todayPktDate(),
    due_date: shiftPktDate(todayPktDate(), 7),
    photo_url: '',
    notes: ''
  }))

  const loadCheques = async () => {
    setLoading(true)
    try {
      const res = await wsFetch('/cheques', { token })
      setCheques(res.data || [])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadCheques()
  }, [])

  const filtered = useMemo(() => {
    return cheques.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false
      if (dirFilter !== 'all' && c.direction !== dirFilter) return false
      if (search.trim()) {
        return matchesSmartSearch([c.party_name, c.party_city, c.party_phone, c.cheque_number, c.bank_name], search)
      }
      return true
    })
  }, [cheques, statusFilter, dirFilter, search])

  const pendingTotal = useMemo(
    () => cheques.filter((c) => c.status === 'pending').reduce((s, c) => s + (Number(c.amount) || 0), 0),
    [cheques]
  )

  const handlePhoto = async (file) => {
    setUploading(true)
    try {
      const url = await uploadCompressedPhoto(file, 'pdc_cheque', token)
      setForm((f) => ({ ...f, photo_url: url }))
      addToast('📷 Cheque photo attach ho gayi', 'success')
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setUploading(false)
    }
  }

  const handleCreate = async (e) => {
    e.preventDefault()
    if (!form.party_id || !form.cheque_number.trim() || !form.amount) {
      return addToast('Party, Cheque #, aur Amount zaroori hai', 'error')
    }
    setSaving(true)
    try {
      await wsFetch('/cheques', {
        method: 'POST',
        token,
        body: { ...form, party_id: Number(form.party_id), amount: Number(form.amount) }
      })
      addToast('✅ PDC Cheque record ho gaya', 'success')
      setForm((f) => ({ ...f, cheque_number: '', amount: '', photo_url: '', notes: '' }))
      await loadCheques()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleStatusChange = async (cheque, nextStatus) => {
    const confirmMsg = nextStatus === 'cleared'
      ? `Kya Cheque #${cheque.cheque_number} (${fmtRs(cheque.amount)}) bank mein CLEAR ho gaya? (Is se aaj ke Day Book mein Online entry khud add ho jayegi)`
      : `Kya Cheque #${cheque.cheque_number} ko "${nextStatus.toUpperCase()}" mark karna hai?`
    if (!window.confirm(confirmMsg)) return
    try {
      await wsFetch(`/cheques/${cheque.id}/status`, {
        method: 'POST',
        token,
        body: { status: nextStatus, clear_date: todayPktDate() }
      })
      addToast(`Cheque #${cheque.cheque_number} → ${nextStatus.toUpperCase()}`, 'success')
      await loadCheques()
      if (onRefreshAll) onRefreshAll()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  const handleDelete = async (cheque) => {
    if (!window.confirm(`Delete Cheque #${cheque.cheque_number}?`)) return
    try {
      await wsFetch(`/cheques/${cheque.id}`, { method: 'DELETE', token })
      addToast('🗑️ Cheque delete ho gaya', 'success')
      loadCheques()
    } catch (err) {
      addToast(err.message, 'error')
    }
  }

  return (
    <div>
      {/* Add PDC Form */}
      <form
        onSubmit={handleCreate}
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-bright)',
          borderRadius: 'var(--radius)',
          padding: 16,
          marginBottom: 16
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>🏦 Add Post-Dated Cheque (PDC)</span>
          {isSuperAdmin && (
            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#f59e0b' }}>
              Pending Cheques Total: {fmtRs(pendingTotal)}
            </span>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
          <div style={{ minWidth: 195 }}>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Type</label>
            <select className="form-select" value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
              <option value="in">🟢 Received (Customer)</option>
              <option value="out">🔴 Issued (Vendor)</option>
            </select>
          </div>
          <div style={{ gridColumn: 'span 2' }}>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Party *</label>
            <WholesalePartySearchSelect
              parties={parties}
              value={form.party_id}
              emptyLabel="— Select Party —"
              onChange={(val) => setForm({ ...form, party_id: val })}
            />
          </div>
          <div>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Bank Name</label>
            <input className="form-input" placeholder="e.g. Meezan / HBL" value={form.bank_name} onChange={(e) => setForm({ ...form, bank_name: e.target.value })} />
          </div>
          <div>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Cheque # *</label>
            <input className="form-input" placeholder="e.g. 445566" value={form.cheque_number} onChange={(e) => setForm({ ...form, cheque_number: e.target.value })} required />
          </div>
          <div>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Amount (Rs) *</label>
            <input type="number" min="1" step="any" className="form-input" placeholder="e.g. 75000" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          </div>
          <div>
            <label className="form-label" style={{ fontSize: '0.72rem' }}>Due / Clearing Date *</label>
            <input type="date" className="form-input" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} required />
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) handlePhoto(f); e.target.value = '' }} />
            <button type="button" className="btn btn-secondary" onClick={() => fileRef.current?.click()} disabled={uploading} style={{ color: form.photo_url ? 'var(--green)' : undefined }}>
              {uploading ? '⏳' : form.photo_url ? '✅' : '📷'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving || uploading} style={{ flex: 1, justifyContent: 'center' }}>
              {saving ? '...' : '➕ Save PDC'}
            </button>
          </div>
        </div>
      </form>

      {/* Filter Pills */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {[
            { id: 'pending', label: `⏳ Pending (${cheques.filter((c) => c.status === 'pending').length})` },
            { id: 'cleared', label: `✅ Cleared (${cheques.filter((c) => c.status === 'cleared').length})` },
            { id: 'bounced', label: `❌ Bounced (${cheques.filter((c) => c.status === 'bounced').length})` },
            { id: 'all', label: `All (${cheques.length})` }
          ].map((f) => (
            <button key={f.id} type="button" className={`btn btn-sm ${statusFilter === f.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStatusFilter(f.id)}>
              {f.label}
            </button>
          ))}
          <select className="form-input" value={dirFilter} onChange={(e) => setDirFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">🔄 All Directions</option>
            <option value="in">🟢 Received (Customer)</option>
            <option value="out">🔴 Issued (Vendor)</option>
          </select>
        </div>
        <input
          className="form-input"
          placeholder="🔍 Search Party, Cheque #, Bank..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ maxWidth: 250 }}
        />
      </div>

      {/* Cheques Table */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px 14px' }}>Due Date</th>
                <th style={{ padding: '10px 14px' }}>Party</th>
                <th style={{ padding: '10px 14px' }}>Bank / Cheque #</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Amount</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>Status</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Loading cheques...</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={6} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Koi cheque record nahi mila.</td></tr>
              ) : (
                filtered.map((c) => (
                  <tr key={c.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.83rem' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>
                      {fmtDate(c.due_date)}
                      {c.is_overdue && <span style={{ marginLeft: 6, fontSize: '0.67rem', background: 'rgba(239,68,68,0.16)', color: 'var(--red)', padding: '2px 6px', borderRadius: 6 }}>OVERDUE</span>}
                      {c.is_due_today && <span style={{ marginLeft: 6, fontSize: '0.67rem', background: 'rgba(245,158,11,0.18)', color: '#f59e0b', padding: '2px 6px', borderRadius: 6 }}>DUE TODAY</span>}
                    </td>
                    <td style={{ padding: '10px 14px', fontWeight: 600 }}>
                      {c.direction === 'in' ? '🟢 ' : '🔴 '}{c.party_name}
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <strong>#{c.cheque_number}</strong> {c.bank_name ? `(${c.bank_name})` : ''}
                      {c.photo_url && (
                        <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 8 }} onClick={() => onPreviewPhoto(c.photo_url, `Cheque #${c.cheque_number}`)}>
                          🖼️
                        </button>
                      )}
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800 }}>{fmtRs(c.amount)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                      <span
                        style={{
                          padding: '3px 8px', borderRadius: 10, fontSize: '0.7rem', fontWeight: 800,
                          background: c.status === 'cleared' ? 'rgba(34,197,94,0.15)' : c.status === 'bounced' ? 'rgba(239,68,68,0.15)' : 'rgba(245,158,11,0.15)',
                          color: c.status === 'cleared' ? 'var(--green)' : c.status === 'bounced' ? 'var(--red)' : '#f59e0b'
                        }}
                      >
                        {c.status.toUpperCase()}
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
                        {c.status === 'pending' && (
                          <>
                            <button type="button" className="btn btn-primary btn-sm" style={{ background: '#16a34a', borderColor: '#16a34a' }} onClick={() => handleStatusChange(c, 'cleared')}>
                              ✅ Clear
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" style={{ color: 'var(--red)' }} onClick={() => handleStatusChange(c, 'bounced')}>
                              ❌ Bounce
                            </button>
                          </>
                        )}
                        {c.status !== 'cleared' && (
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => handleDelete(c)}>🗑️</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── 3. Monthly / Date-Range Report & Receivable Aging Tab ────────────────────
export function WholesaleAnalyticsTab({ token, addToast }) {
  const today = todayPktDate()
  const [fromDate, setFromDate] = useState(`${today.slice(0, 8)}01`)
  const [toDate, setToDate] = useState(today)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)

  const loadAnalytics = async () => {
    setLoading(true)
    try {
      const res = await wsFetch(`/analytics?from=${fromDate}&to=${toDate}`, { token })
      setData(res.data)
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadAnalytics()
  }, [fromDate, toDate])

  const handlePrintMonthly = () => {
    if (!data) return
    const rowsHtml = (data.daily_rows || []).map((r) => `
      <tr>
        <td>${fmtDate(r.date)}</td>
        <td class="right">${fmtRs(r.cash_sales)}</td>
        <td class="right">${fmtRs(r.credit_sales)}</td>
        <td class="right">${fmtRs(r.purchases)}</td>
        <td class="right dr">${fmtRs(r.total_in)}</td>
        <td class="right cr">${fmtRs(r.total_out)}</td>
        <td class="right">${fmtRs(r.expenses)}</td>
      </tr>
    `).join('')
    printHtmlDocument(`Wholesale Report (${fmtDate(fromDate)} to ${fmtDate(toDate)})`, `
      <div class="header">
        <div>
          <div class="brand">🏪 TRACE WHOLESALE — PERIOD SUMMARY REPORT</div>
          <div class="sub">Period: <strong>${fmtDate(fromDate)}</strong> to <strong>${fmtDate(toDate)}</strong></div>
        </div>
      </div>
      <div class="cards">
        <div class="card"><div class="card-label">Net Sales</div><div class="card-val dr">${fmtRs(data.net_total_sales)}</div></div>
        <div class="card"><div class="card-label">Vendor Purchases</div><div class="card-val cr">${fmtRs(data.net_total_purchases)}</div></div>
        <div class="card"><div class="card-label">Total Vasooli (IN)</div><div class="card-val">${fmtRs((data.daybook?.cash_in || 0) + (data.daybook?.online_in || 0))}</div></div>
        <div class="card"><div class="card-label">Shop Expenses</div><div class="card-val">${fmtRs(data.daybook?.shop_expenses)}</div></div>
      </div>
      <table>
        <thead><tr><th>Date</th><th class="right">Cash Sales</th><th class="right">Credit Sales</th><th class="right">Purchases</th><th class="right">Total IN</th><th class="right">Total OUT</th><th class="right">Shop Exp</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `)
  }

  return (
    <div>
      {/* Date Range Controls */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14, marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.78rem', fontWeight: 700 }}>From:</span>
          <input type="date" className="form-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={{ width: 145 }} />
          <span style={{ fontSize: '0.78rem', fontWeight: 700 }}>To:</span>
          <input type="date" className="form-input" value={toDate} onChange={(e) => setToDate(e.target.value)} style={{ width: 145 }} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFromDate(shiftPktDate(today, -6)); setToDate(today) }}>Last 7 Days</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFromDate(`${today.slice(0, 8)}01`); setToDate(today) }}>This Month</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFromDate(shiftPktDate(today, -29)); setToDate(today) }}>Last 30 Days</button>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={handlePrintMonthly} disabled={loading || !data}>
          🖨️ Print / PDF Report
        </button>
      </div>

      {/* Period Totals */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 16 }}>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14 }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🧾 NET TOTAL SALES</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--green)', marginTop: 4 }}>{fmtRs(data?.net_total_sales)}</div>
          <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Cash: {fmtRs(data?.bills?.cash_sales)} • Credit: {fmtRs(data?.bills?.credit_sales)}</div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14 }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>📦 VENDOR PURCHASES</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--red)', marginTop: 4 }}>{fmtRs(data?.net_total_purchases)}</div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14 }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🟢 TOTAL VASOOLI (IN)</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#3b82f6', marginTop: 4 }}>{fmtRs((data?.daybook?.cash_in || 0) + (data?.daybook?.online_in || 0))}</div>
          <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Kassar Allowed: {fmtRs(data?.daybook?.discount_in)}</div>
        </div>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14 }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>🏪 SHOP EXPENSES (OUT)</div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#f97316', marginTop: 4 }}>{fmtRs(data?.daybook?.shop_expenses)}</div>
        </div>
      </div>

      {/* Receivable Aging Buckets */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 16 }}>
        <h4 style={{ margin: '0 0 12px 0', fontSize: '0.9rem' }}>⏳ Market Receivable Aging (Vasooli Kitne Din Se Ruki Hai)</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
          {[
            { label: '🟢 0–7 Days (Fresh)', obj: data?.aging?.fresh_0_7, color: 'var(--green)' },
            { label: '🔵 8–14 Days (Due)', obj: data?.aging?.due_8_14, color: '#3b82f6' },
            { label: '🟡 15–30 Days (Warning)', obj: data?.aging?.warning_15_30, color: '#f59e0b' },
            { label: '🔴 30+ Days (Stuck)', obj: data?.aging?.stuck_30_plus, color: 'var(--red)' }
          ].map((b) => (
            <div key={b.label} style={{ background: 'var(--bg-elevated)', borderRadius: 8, padding: 12 }}>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>{b.label}</div>
              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: b.color, marginTop: 3 }}>{fmtRs(b.obj?.amount)}</div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{b.obj?.count || 0} Parties</div>
            </div>
          ))}
        </div>
      </div>

      {/* Daily Breakdown Table */}
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px 14px' }}>Date</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Cash Sales</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Credit Sales</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Vendor Bills</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>DayBook IN</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>DayBook OUT</th>
                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Shop Exp</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Loading analytics...</td></tr>
              ) : (data?.daily_rows || []).length === 0 ? (
                <tr><td colSpan={7} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Is range mein koi data nahi hai.</td></tr>
              ) : (
                data.daily_rows.map((r) => (
                  <tr key={r.date} style={{ borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>{fmtDate(r.date)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', color: 'var(--green)' }}>{fmtRs(r.cash_sales)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', color: '#f59e0b' }}>{fmtRs(r.credit_sales)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', color: 'var(--red)' }}>{fmtRs(r.purchases)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700 }}>{fmtRs(r.total_in)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700 }}>{fmtRs(r.total_out)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', color: 'var(--text-secondary)' }}>{fmtRs(r.expenses)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── 4. Admin Tamper-Proof Audit Log Tab ──────────────────────────────────────
export function WholesaleAuditTab({ token, addToast }) {
  const [logs, setLogs] = useState([])
  const [loading, setLoading] = useState(true)
  const [entityFilter, setEntityFilter] = useState('all')
  const [actionFilter, setActionFilter] = useState('all')
  const [search, setSearch] = useState('')

  const loadLogs = async () => {
    setLoading(true)
    try {
      const res = await wsFetch('/audit-logs?limit=200', { token })
      setLogs(res.data || [])
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadLogs()
  }, [])

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (entityFilter !== 'all' && (l.entity_type || '').toLowerCase() !== entityFilter) return false
      if (actionFilter !== 'all' && !(l.action || '').toUpperCase().includes(actionFilter)) return false
      if (search.trim()) {
        return matchesSmartSearch([l.actor, l.summary, l.action], search)
      }
      return true
    })
  }, [logs, entityFilter, actionFilter, search])

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>🛡️ Admin Tamper-Proof Activity & Edit/Delete Audit Log</h3>
          <p style={{ margin: 0, marginTop: 2, fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            Kisi bhi bill, payment, party ya closed day mein ki gayi edit, void, reopen ya delete ka complete record.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="form-input" value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">📦 All Entities</option>
            <option value="bill">🧾 Bill</option>
            <option value="party">👥 Party</option>
            <option value="daybook">📒 Day Book</option>
            <option value="cheque">🏦 Cheque</option>
            <option value="settings">⚙️ Settings</option>
          </select>
          <select className="form-input" value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}>
            <option value="all">⚡ All Actions</option>
            <option value="UPDATE">✏️ UPDATE</option>
            <option value="DELETE">🗑️ DELETE</option>
            <option value="VOID">🚫 VOID</option>
            <option value="REOPEN">🔓 REOPEN</option>
          </select>
          <input
            className="form-input"
            placeholder="🔍 Search User, Details..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 190 }}
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadLogs} disabled={loading}>🔄 Refresh</button>
        </div>
      </div>

      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--bg-elevated)', fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px 12px', width: 130, whiteSpace: 'nowrap' }}>Time (PKT)</th>
                <th style={{ padding: '10px 10px', width: 110, whiteSpace: 'nowrap' }}>User</th>
                <th style={{ padding: '10px 10px', width: 145, whiteSpace: 'nowrap' }}>Action</th>
                <th style={{ padding: '10px 14px' }}>Details</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={4} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Loading audit logs...</td></tr>
              ) : filteredLogs.length === 0 ? (
                <tr><td colSpan={4} style={{ padding: 34, textAlign: 'center', color: 'var(--text-muted)' }}>Abhi tak koi edit/delete activity record nahi hui.</td></tr>
              ) : (
                filteredLogs.map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{fmtDateTime(l.created_at)}</td>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>{l.actor || 'System'}</td>
                    <td style={{ padding: '10px 14px' }}>
                      <span
                        style={{
                          padding: '2px 8px', borderRadius: 8, fontSize: '0.69rem', fontWeight: 800,
                          background: l.action === 'DELETE' ? 'rgba(239,68,68,0.16)' : l.action === 'VOID' ? 'rgba(245,158,11,0.16)' : 'rgba(59,130,246,0.14)',
                          color: l.action === 'DELETE' ? 'var(--red)' : l.action === 'VOID' ? '#f59e0b' : '#3b82f6'
                        }}
                      >
                        {l.entity_type.toUpperCase()} · {l.action}
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px' }}>{l.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── 5. In-ERP Gemini AI Key Settings Modal (Super Admin Only) ────────────────
export function WholesaleAiSettingsModal({ initialSettings, token, addToast, onClose, onSaved }) {
  const [apiKey, setApiKey] = useState('')
  const [aiModel, setAiModel] = useState(initialSettings?.ai_model || 'gemini-2.5-flash')
  const [aiEnabled, setAiEnabled] = useState(initialSettings?.ai_enabled !== false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)

  const handleTest = async () => {
    setTesting(true)
    try {
      const res = await wsFetch('/ai-settings/test', {
        method: 'POST',
        token,
        body: {
          gemini_api_key: apiKey.trim() || undefined,
          ai_model: aiModel
        }
      })
      addToast(res.message || '✅ Gemini API Key working!', 'success')
    } catch (err) {
      addToast(`❌ Test Failed: ${err.message}`, 'error')
    } finally {
      setTesting(false)
    }
  }

  const handleMigrateOld = async () => {
    setMigrating(true)
    try {
      const res = await wsFetch('/drive/migrate-old', { method: 'POST', token })
      addToast(res.message || '✅ Migration complete!', 'success')
    } catch (err) {
      addToast(`❌ Migration Failed: ${err.message}`, 'error')
    } finally {
      setMigrating(false)
    }
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const body = { ai_model: aiModel, ai_enabled: aiEnabled }
      if (apiKey.trim()) body.gemini_api_key = apiKey.trim()
      const res = await wsFetch('/ai-settings', {
        method: 'POST',
        token,
        body
      })
      addToast(res.message || '✅ AI Settings saved', 'success')
      onSaved(res.data)
      onClose()
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 520 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.02rem' }}>🤖 Gemini AI Bill Scanner Settings (In-ERP)</h3>
            <p style={{ margin: 0, marginTop: 3, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              Railway variables ki zaroorat nahi — apni Gemini API Key yahin save aur manage karein.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: '0.78rem' }}>
            Current Status:{' '}
            {initialSettings?.has_key ? (
              <strong style={{ color: 'var(--green)' }}>
                ✅ Key Saved ({initialSettings.masked_key || 'Configured'})
              </strong>
            ) : (
              <strong style={{ color: '#f59e0b' }}>⚠️ Abhi tak koi API Key save nahi hai</strong>
            )}
          </div>

          <div>
            <label className="form-label">
              Gemini API Key {initialSettings?.has_key ? '(Nayi key lagane ke liye paste karein, warna khali chhor dein)' : '*'}
            </label>
            <input
              type="password"
              className="form-input"
              placeholder={initialSettings?.has_key ? 'Leave blank to keep existing key' : 'AIzaSy...'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: 4 }}>
              Free key lene ke liye{' '}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--brand)' }}>
                aistudio.google.com/apikey
              </a>{' '}
              par ja kar "Create API Key" dabayein.
            </div>
          </div>

          <div>
            <label className="form-label">Gemini Vision Model</label>
            <select className="form-select" value={aiModel} onChange={(e) => setAiModel(e.target.value)}>
              <option value="gemini-2.5-flash">gemini-2.5-flash (Recommended — Best Urdu + Handwriting Accuracy)</option>
              <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite (Fastest / Lowest Cost)</option>
            </select>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} />
            <span>Enable "🤖 AI Scan Bill" button in Sales & Vendor Bills</span>
          </label>

          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" className="btn btn-secondary" onClick={handleTest} disabled={testing || (!apiKey.trim() && !initialSettings?.has_key)}>
              {testing ? '⏳ Testing...' : '🔍 Test Key'}
            </button>
            <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={saving}>
              {saving ? 'Saving...' : '💾 Save in ERP'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── 6. In-ERP Google Drive 5TB Storage & OAuth Connect Modal (Super Admin) ────
export function WholesaleDriveSettingsModal({ initialSettings, token, addToast, onClose, onSaved }) {
  const [clientId, setClientId] = useState(initialSettings?.client_id || '')
  const [clientSecret, setClientSecret] = useState('')
  const [rootFolderId, setRootFolderId] = useState(initialSettings?.root_folder_id || '')
  const [enabled, setEnabled] = useState(initialSettings?.enabled !== false)
  const [saving, setSaving] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [testing, setTesting] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [liveStatus, setLiveStatus] = useState(initialSettings || null)

  const redirectUri = `${window.location.origin}/api/wholesale/drive/oauth-callback`

  useEffect(() => {
    const onMsg = async (ev) => {
      if (ev?.data === 'ws_drive_connected') {
        try {
          const res = await wsFetch('/drive-settings', { token })
          setLiveStatus(res.data)
          if (res.data?.root_folder_id) setRootFolderId(res.data.root_folder_id)
          if (onSaved) onSaved(res.data)
          addToast('✅ Google Drive successfully connect ho gaya!', 'success')
        } catch (_) {}
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [token])

  const saveCredentials = async () => {
    const body = {
      client_id: clientId.trim(),
      root_folder_id: rootFolderId.trim(),
      enabled
    }
    if (clientSecret.trim()) body.client_secret = clientSecret.trim()
    const res = await wsFetch('/drive-settings', { method: 'POST', token, body })
    setLiveStatus(res.data)
    if (onSaved) onSaved(res.data)
    return res.data
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const updated = await saveCredentials()
      addToast(updated?.active ? '✅ Google Drive active hai' : '💾 Drive credentials saved!', 'success')
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleAuthorizeDrive = async () => {
    setConnecting(true)
    try {
      if (clientId.trim() || clientSecret.trim() || rootFolderId.trim()) {
        await saveCredentials()
      }
      const res = await wsFetch('/drive/auth-url', { token })
      if (!res.url) throw new Error('OAuth URL generate nahi ho saka')
      window.open(res.url, 'ws_drive_oauth', 'width=560,height=680,noopener=no')
    } catch (err) {
      addToast(err.message, 'error')
    } finally {
      setConnecting(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    try {
      const res = await wsFetch('/drive/test', { method: 'POST', token })
      addToast(res.message || '✅ Google Drive Connected!', 'success')
      const s = await wsFetch('/drive-settings', { token })
      setLiveStatus(s.data)
      if (s.data?.root_folder_id) setRootFolderId(s.data.root_folder_id)
      if (onSaved) onSaved(s.data)
    } catch (err) {
      addToast(`❌ Test Failed: ${err.message}`, 'error')
    } finally {
      setTesting(false)
    }
  }

  const handleMigrateOld = async () => {
    setMigrating(true)
    try {
      const res = await wsFetch('/drive/migrate-old', { method: 'POST', token })
      addToast(res.message || '✅ Migration complete!', 'success')
    } catch (err) {
      addToast(`❌ Migration Failed: ${err.message}`, 'error')
    } finally {
      setMigrating(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.02rem' }}>☁️ Google Drive 5TB Photo Storage (Zero Railway Disk)</h3>
            <p style={{ margin: 0, marginTop: 3, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              Tamam bill aur register photos seedha Google Drive (<code>Trace Wholesale / YYYY-MM</code>) mein save hongi.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: '0.78rem' }}>
            Status:{' '}
            {liveStatus?.connected ? (
              <strong style={{ color: 'var(--green)' }}>
                ✅ Connected ({liveStatus.account_email || 'Google Drive'})
                {liveStatus.root_folder_id ? ` • Folder Ready` : ''}
              </strong>
            ) : liveStatus?.has_credentials ? (
              <strong style={{ color: '#f59e0b' }}>
                ⚠️ Credentials Saved — Abhi "1-Click Connect Google Account" dabayein
              </strong>
            ) : (
              <strong style={{ color: '#f59e0b' }}>⚠️ Abhi Google Drive connect nahi hai (Railway disk use ho rahi hai)</strong>
            )}
          </div>

          <div>
            <label className="form-label">OAuth Client ID *</label>
            <input
              className="form-input"
              placeholder="528074565024-...apps.googleusercontent.com"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>

          <div>
            <label className="form-label">
              OAuth Client Secret {liveStatus?.has_credentials ? '(Blank chhor dein agar pehle se save hai)' : '*'}
            </label>
            <input
              type="password"
              className="form-input"
              placeholder={liveStatus?.has_credentials ? 'Saved — leave blank to keep' : 'GOCSPX-...'}
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </div>

          <div>
            <label className="form-label">Root Folder ID (Trace Wholesale Folder URL ya ID)</label>
            <input
              className="form-input"
              placeholder="Blank chhor dein — ERP khud 'Trace Wholesale' folder bana lega"
              value={rootFolderId}
              onChange={(e) => setRootFolderId(e.target.value)}
            />
          </div>

          <div style={{ background: 'var(--bg-surface)', border: '1px dashed var(--border-bright)', borderRadius: 8, padding: '8px 10px', fontSize: '0.72rem' }}>
            <div style={{ color: 'var(--text-muted)', fontWeight: 700, marginBottom: 4 }}>
              Google Cloud OAuth Authorized Redirect URI:
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <code style={{ flex: 1, overflowX: 'auto', fontSize: '0.7rem', color: 'var(--brand)' }}>{redirectUri}</code>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                onClick={() => {
                  navigator.clipboard.writeText(redirectUri)
                  addToast('📋 Redirect URI copy ho gaya!', 'success')
                }}
              >
                Copy
              </button>
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>Enable Google Drive Storage (Nayi photos Railway ke bajaye Drive mein jayein)</span>
          </label>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleAuthorizeDrive}
              disabled={connecting || (!clientId.trim() && !liveStatus?.has_credentials)}
              style={{ background: '#2563eb', borderColor: '#2563eb', fontWeight: 700 }}
            >
              {connecting ? '⏳ Opening...' : '🔗 1-Click Connect Google Account'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleTest}
              disabled={testing || !liveStatus?.connected}
            >
              {testing ? '⏳ Testing...' : '🔍 Test Drive'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleMigrateOld}
              disabled={migrating || !liveStatus?.active}
              title="Purani Railway disk wali photos ko Google Drive mein shift karein"
            >
              {migrating ? '⏳ Migrating...' : '📤 Migrate Old Photos'}
            </button>
            <button type="submit" className="btn btn-secondary" disabled={saving}>
              {saving ? 'Saving...' : '💾 Save'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose} style={{ marginLeft: 'auto' }}>
              Close
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
