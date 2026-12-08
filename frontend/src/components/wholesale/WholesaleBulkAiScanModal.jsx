import React, { useState, useRef, useMemo } from 'react'
import {
  fmtRs,
  formatBalanceBadge,
  wsFetch,
  compressImageToBase64
} from './wholesaleHelpers'

export function WholesaleMathBreakdownModal({ data, onClose }) {
  if (!data) return null
  const mc = data.math_check || {}
  const lines = Array.isArray(mc.line_checks) ? mc.line_checks : []
  const photo = data.photo_url || data.previewUrl || ''

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: photo ? 940 : 580, maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              🧮 AI Calculation Breakdown
              <span
                style={{
                  fontSize: '0.72rem',
                  padding: '2px 9px',
                  borderRadius: 10,
                  background: mc.math_ok ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)',
                  color: mc.math_ok ? 'var(--green)' : 'var(--red)'
                }}
              >
                {mc.math_ok ? '✅ MATH OK' : '🔴 MATH MISMATCH'}
              </span>
            </h3>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
              Bill #{data.bill_number || '—'} • Party: {data.party_label || '—'}
            </div>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕ Close</button>
        </div>

        <div style={{ padding: 18, overflowY: 'auto', display: 'grid', gridTemplateColumns: photo ? 'minmax(240px, 42%) 1fr' : '1fr', gap: 16, alignItems: 'start' }}>
          {photo && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', maxHeight: '65vh' }}>
              <img src={photo} alt="Bill Parchi" style={{ width: '100%', display: 'block', objectFit: 'contain' }} />
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                fontSize: '0.8rem',
                fontWeight: 700,
                background: mc.math_ok ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                color: mc.math_ok ? 'var(--green)' : 'var(--red)',
                border: `1px solid ${mc.math_ok ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'}`
              }}
            >
              {mc.math_summary || 'No summary'}
            </div>

            {lines.length > 0 ? (
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', fontSize: '0.71rem', textAlign: 'left' }}>
                      <th style={{ padding: '8px 10px' }}>Item / Line</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Qty × Rate</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Sahi Total</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Bill Likha</th>
                      <th style={{ padding: '8px 10px', textAlign: 'center' }}>Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.line_no} style={{ borderTop: '1px solid var(--border)', background: l.line_ok ? 'transparent' : 'rgba(239,68,68,0.06)' }}>
                        <td style={{ padding: '8px 10px', fontWeight: 600 }}>{l.label || `Line ${l.line_no}`}</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-secondary)' }}>
                          {l.qty && l.rate ? `${l.qty} × ${fmtRs(l.rate)}` : '—'}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700 }}>{fmtRs(l.expected_amount)}</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: l.line_ok ? 'var(--text-primary)' : 'var(--red)' }}>
                          {fmtRs(l.written_amount)}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>{l.line_ok ? '✅' : '🔴'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', padding: '10px 12px', background: 'var(--bg-elevated)', borderRadius: 8 }}>
                Is bill par alag line items nahi the — direct total amount check ki gayi.
              </div>
            )}

            {/* Totals Breakdown Box */}
            <div style={{ background: 'var(--bg-elevated)', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.82rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Lines Jama (Calculated Sum):</span>
                <strong>{fmtRs(mc.sum_line_totals)}</strong>
              </div>
              {Number(mc.written_subtotal) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Bill Written Subtotal:</span>
                  <strong>{fmtRs(mc.written_subtotal)}</strong>
                </div>
              )}
              {Number(mc.extra_charges_detected) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Extra Charges (ADD):</span>
                  <strong style={{ color: '#f59e0b' }}>+{fmtRs(mc.extra_charges_detected)}</strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 2, fontSize: '0.9rem' }}>
                <span style={{ fontWeight: 800 }}>✅ Aaj Ka Naya Bill Total:</span>
                <strong style={{ color: 'var(--green)' }}>{fmtRs(mc.written_new_bill_total || mc.calculated_new_bill_total)}</strong>
              </div>
              {Number(mc.previous_balance_detected) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.77rem' }}>
                  <span>Purana Baqaya (P-B — Naye bill se alag rakha gaya):</span>
                  <span>+{fmtRs(mc.previous_balance_detected)}</span>
                </div>
              )}
              {Number(mc.written_grand_total) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                  <span>Parchi Grand Total (Naya + P-B):</span>
                  <span>{fmtRs(mc.written_grand_total)}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function WholesaleBulkAiScanModal({
  mode = 'sale',
  selectedDate,
  parties = [],
  token,
  addToast,
  onClose,
  onSavedAny,
  onOpenNewParty,
  onPreviewPhoto
}) {
  const isSale = mode === 'sale'
  const fileInputRef = useRef(null)
  const [rows, setRows] = useState([])
  const [isScanning, setIsScanning] = useState(false)
  const [approvingAll, setApprovingAll] = useState(false)
  const [breakdownData, setBreakdownData] = useState(null)

  const eligibleParties = useMemo(() => {
    return parties.filter((p) =>
      isSale
        ? p.party_type === 'customer' || p.party_type === 'both'
        : p.party_type === 'vendor' || p.party_type === 'both'
    )
  }, [parties, isSale])

  const updateRow = (uid, patch) => {
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
  }

  const processQueue = async (newItems) => {
    setIsScanning(true)
    const concurrency = 2
    let idx = 0

    const worker = async () => {
      while (idx < newItems.length) {
        const item = newItems[idx++]
        updateRow(item.uid, { status: 'scanning', error: '' })
        try {
          const b64 = await compressImageToBase64(item.file, 1400, 0.8)
          const res = await wsFetch('/bills/ai-scan', {
            method: 'POST',
            token,
            body: { image_base64: b64, mode }
          })
          const { photo_url, math_check, suggested_bill } = res.data || {}
          updateRow(item.uid, {
            status: 'ready',
            photo_url: photo_url || '',
            bill_number: suggested_bill?.bill_number || '',
            bill_date: selectedDate,
            detected_date: suggested_bill?.bill_date || '',
            payment_terms: suggested_bill?.payment_terms === 'cash' ? 'cash' : 'credit',
            party_id: suggested_bill?.party_id ? String(suggested_bill.party_id) : '',
            party_name_raw: suggested_bill?.party_name_raw || '',
            matched_party_name: suggested_bill?.matched_party_name || '',
            total_amount: suggested_bill?.total_amount > 0 ? String(suggested_bill.total_amount) : '',
            notes: suggested_bill?.notes || '',
            math_ok: Boolean(math_check?.math_ok),
            math_summary: math_check?.math_summary || '',
            math_check: math_check || null
          })
        } catch (err) {
          updateRow(item.uid, {
            status: 'error',
            error: err.message || 'Scan failed'
          })
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, newItems.length) }, () => worker()))
    setIsScanning(false)
  }

  const handleFilesSelected = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f.type?.startsWith('image/')).slice(0, 20)
    if (files.length === 0) return

    const newItems = files.map((file, i) => ({
      uid: `bulk_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      fileName: file.name,
      status: 'queued', // 'queued' | 'scanning' | 'ready' | 'saving' | 'saved' | 'error'
      photo_url: '',
      bill_number: '',
      bill_date: selectedDate,
      detected_date: '',
      payment_terms: isSale ? 'cash' : 'credit',
      party_id: '',
      party_name_raw: '',
      matched_party_name: '',
      total_amount: '',
      notes: '',
      math_ok: false,
      math_summary: '',
      error: ''
    }))

    setRows((prev) => [...prev, ...newItems])
    await processQueue(newItems)
  }

  const handleApproveRow = async (row, silent = false) => {
    if (!row.bill_number.trim()) {
      if (!silent) addToast('Bill # likhna zaroori hai', 'error')
      return false
    }
    if (row.payment_terms === 'credit' && !row.party_id) {
      if (!silent) addToast(`Bill #${row.bill_number}: Credit bill ke liye Party select karein`, 'error')
      return false
    }
    if (!row.total_amount || Number(row.total_amount) <= 0) {
      if (!silent) addToast(`Bill #${row.bill_number}: Valid amount enter karein`, 'error')
      return false
    }

    updateRow(row.uid, { status: 'saving', error: '' })
    try {
      await wsFetch('/bills', {
        method: 'POST',
        token,
        body: {
          bill_date: row.bill_date || selectedDate,
          bill_number: row.bill_number.trim(),
          bill_category: isSale ? 'sale' : 'purchase',
          payment_terms: row.payment_terms,
          party_id: row.party_id ? Number(row.party_id) : null,
          party_snapshot_name: !row.party_id ? (row.party_name_raw || '') : '',
          total_amount: Number(row.total_amount),
          photo_url: row.photo_url,
          notes: row.notes || ''
        }
      })
      updateRow(row.uid, { status: 'saved' })
      if (!silent) addToast(`✅ Bill #${row.bill_number} approved & saved!`, 'success')
      if (onSavedAny) onSavedAny()
      return true
    } catch (err) {
      updateRow(row.uid, { status: 'ready', error: err.message })
      if (!silent) addToast(`Bill #${row.bill_number}: ${err.message}`, 'error')
      return false
    }
  }

  const readyMathOkRows = rows.filter(
    (r) =>
      r.status === 'ready' &&
      r.math_ok &&
      r.bill_number.trim() &&
      Number(r.total_amount) > 0 &&
      (r.payment_terms === 'cash' || Boolean(r.party_id))
  )

  const handleApproveAllOk = async () => {
    if (readyMathOkRows.length === 0) return
    setApprovingAll(true)
    let savedCount = 0
    for (const r of readyMathOkRows) {
      const ok = await handleApproveRow(r, true)
      if (ok) savedCount += 1
    }
    setApprovingAll(false)
    addToast(`✅ ${savedCount} Math-OK bills ek sath approve & save ho gaye!`, 'success')
    if (onSavedAny) onSavedAny()
  }

  const counts = useMemo(() => {
    let scanning = 0
    let ready = 0
    let saved = 0
    let mismatch = 0
    for (const r of rows) {
      if (r.status === 'queued' || r.status === 'scanning') scanning += 1
      if (r.status === 'ready') {
        ready += 1
        if (!r.math_ok) mismatch += 1
      }
      if (r.status === 'saved') saved += 1
    }
    return { scanning, ready, saved, mismatch }
  }, [rows])

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14 }}>
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 1240, maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <div style={{ padding: '14px 20px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
              📚 Bulk AI Bill Scan & Review Queue ({isSale ? 'Sales Bills' : 'Vendor Bills'})
            </h3>
            <p style={{ margin: 0, marginTop: 2, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              10–20 bill photos ek sath select karein → AI sab ko scan aur math cross-check karega → Aap dekh kar approve karte jayein.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                handleFilesSelected(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={isScanning || approvingAll}
              style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1' }}
            >
              {isScanning ? `🤖 Scanning (${counts.scanning} left)...` : '📸 Select Multiple Bill Photos (Up to 20)'}
            </button>

            {readyMathOkRows.length > 0 && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleApproveAllOk}
                disabled={approvingAll || isScanning}
                style={{ background: '#16a34a', borderColor: '#16a34a' }}
              >
                {approvingAll ? 'Saving...' : `✅ Approve All Math-OK (${readyMathOkRows.length})`}
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onOpenNewParty(isSale ? 'customer' : 'vendor')}
            >
              ➕ New Party
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>✕ Close</button>
          </div>
        </div>

        {/* Status Bar */}
        {rows.length > 0 && (
          <div style={{ padding: '8px 20px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 16, fontSize: '0.77rem', flexWrap: 'wrap', background: 'rgba(255,255,255,0.02)' }}>
            <span>Total Uploaded: <strong>{rows.length}</strong></span>
            {counts.scanning > 0 && <span style={{ color: '#818cf8', fontWeight: 700 }}>⏳ Scanning: {counts.scanning}</span>}
            <span style={{ color: '#f59e0b', fontWeight: 700 }}>📝 Ready for Review: {counts.ready}</span>
            {counts.mismatch > 0 && <span style={{ color: 'var(--red)', fontWeight: 700 }}>🚨 Math Mismatch: {counts.mismatch}</span>}
            <span style={{ color: 'var(--green)', fontWeight: 700 }}>✅ Approved & Saved: {counts.saved}</span>
          </div>
        )}

        {/* Staging Table */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {rows.length === 0 ? (
            <div style={{ padding: 60, textAlign: 'center', color: 'var(--text-muted)' }}>
              <div style={{ fontSize: '2.4rem', marginBottom: 10 }}>📚</div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)' }}>
                10–20 Handwritten Bills Ek Sath Scan Karein
              </div>
              <p style={{ fontSize: '0.82rem', maxWidth: 460, margin: '8px auto 18px' }}>
                Upar <strong>"📸 Select Multiple Bill Photos"</strong> par click kar ke aaj ki bill book ki photos select karein. Har bill ka math aur party match ho kar neeche list aa jayegi.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileInputRef.current?.click()}
                style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', borderColor: '#6366f1' }}
              >
                📸 Choose Bill Photos
              </button>
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-elevated)', zIndex: 2 }}>
                <tr style={{ fontSize: '0.71rem', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 10px' }}>Photo</th>
                  <th style={{ padding: '10px 10px', width: 95 }}>Bill #</th>
                  <th style={{ padding: '10px 10px', width: 105 }}>Terms</th>
                  <th style={{ padding: '10px 10px', minWidth: 220 }}>Party / Customer</th>
                  <th style={{ padding: '10px 10px', width: 115 }}>Amount (Rs)</th>
                  <th style={{ padding: '10px 10px', minWidth: 230 }}>AI Math Cross-Check</th>
                  <th style={{ padding: '10px 10px', textAlign: 'right', width: 140 }}>Approve</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const isBusy = r.status === 'queued' || r.status === 'scanning' || r.status === 'saving'
                  const isSaved = r.status === 'saved'
                  return (
                    <tr
                      key={r.uid}
                      style={{
                        borderTop: '1px solid var(--border)',
                        fontSize: '0.8rem',
                        background: isSaved ? 'rgba(34,197,94,0.06)' : r.status === 'ready' && !r.math_ok ? 'rgba(239,68,68,0.05)' : 'transparent',
                        opacity: isSaved ? 0.72 : 1
                      }}
                    >
                      {/* Thumbnail */}
                      <td style={{ padding: '8px 10px' }}>
                        <img
                          src={r.photo_url || r.previewUrl}
                          alt={r.fileName}
                          onClick={() => onPreviewPhoto(r.photo_url || r.previewUrl, `Bill #${r.bill_number || r.fileName}`)}
                          style={{ width: 46, height: 56, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-bright)', cursor: 'zoom-in', display: 'block' }}
                        />
                      </td>

                      {/* Bill # */}
                      <td style={{ padding: '8px 10px' }}>
                        <input
                          className="form-input"
                          style={{ padding: '5px 7px', fontSize: '0.8rem', fontWeight: 700 }}
                          value={r.bill_number}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { bill_number: e.target.value })}
                          placeholder="#"
                        />
                        {r.detected_date && r.detected_date !== r.bill_date && (
                          <div style={{ fontSize: '0.65rem', color: '#f59e0b', marginTop: 2 }}>
                            Parchi: {r.detected_date}
                          </div>
                        )}
                      </td>

                      {/* Terms */}
                      <td style={{ padding: '8px 10px' }}>
                        <select
                          className="form-select"
                          style={{ padding: '5px 6px', fontSize: '0.78rem' }}
                          value={r.payment_terms}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { payment_terms: e.target.value })}
                        >
                          <option value="cash">💵 Cash</option>
                          <option value="credit">📒 Credit</option>
                        </select>
                      </td>

                      {/* Party */}
                      <td style={{ padding: '8px 10px' }}>
                        <select
                          className="form-select"
                          style={{ padding: '5px 7px', fontSize: '0.78rem' }}
                          value={r.party_id}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { party_id: e.target.value })}
                        >
                          <option value="">
                            {r.payment_terms === 'cash' ? '— Walk-in Cash —' : '— Select Party —'}
                          </option>
                          {eligibleParties.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}{p.city ? ` (${p.city})` : ''} — {formatBalanceBadge(p.net_balance).text}
                            </option>
                          ))}
                        </select>
                        {r.party_name_raw && (
                          <div style={{ fontSize: '0.68rem', color: r.party_id ? 'var(--green)' : '#f59e0b', marginTop: 2 }}>
                            Read: "{r.party_name_raw}" {!r.party_id && r.payment_terms === 'credit' ? '⚠️ Select party' : ''}
                          </div>
                        )}
                      </td>

                      {/* Amount */}
                      <td style={{ padding: '8px 10px' }}>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          className="form-input"
                          style={{ padding: '5px 7px', fontSize: '0.82rem', fontWeight: 800, textAlign: 'right' }}
                          value={r.total_amount}
                          disabled={isBusy || isSaved}
                          onChange={(e) => updateRow(r.uid, { total_amount: e.target.value })}
                        />
                      </td>

                      {/* Math Check */}
                      <td style={{ padding: '8px 10px', fontSize: '0.74rem' }}>
                        {r.status === 'queued' && <span style={{ color: 'var(--text-muted)' }}>⏳ Queue mein hai...</span>}
                        {r.status === 'scanning' && <span style={{ color: '#818cf8', fontWeight: 700 }}>🤖 AI parh raha hai...</span>}
                        {r.status === 'error' && <span style={{ color: 'var(--red)', fontWeight: 700 }}>❌ {r.error}</span>}
                        {(r.status === 'ready' || r.status === 'saving' || r.status === 'saved') && (
                          <div>
                            <button
                              type="button"
                              onClick={() => setBreakdownData({
                                bill_number: r.bill_number,
                                party_label: r.matched_party_name || r.party_name_raw || 'Walk-in Cash',
                                photo_url: r.photo_url,
                                previewUrl: r.previewUrl,
                                math_check: r.math_check
                              })}
                              title="Click kar ke line-by-line calculation breakdown dekhein"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                padding: '3px 8px',
                                borderRadius: 6,
                                border: `1px solid ${r.math_ok ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)'}`,
                                fontWeight: 800,
                                fontSize: '0.69rem',
                                cursor: 'pointer',
                                background: r.math_ok ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)',
                                color: r.math_ok ? 'var(--green)' : 'var(--red)'
                              }}
                            >
                              <span>{r.math_ok ? '✅ MATH OK' : '🔴 MATH MISMATCH'}</span>
                              <span style={{ opacity: 0.78, fontWeight: 600 }}>🔍 Breakdown</span>
                            </button>
                            <div style={{ marginTop: 3, color: r.math_ok ? 'var(--text-secondary)' : 'var(--red)', lineHeight: 1.35 }}>
                              {r.math_summary}
                            </div>
                            {r.error && <div style={{ color: 'var(--red)', fontWeight: 700, marginTop: 2 }}>{r.error}</div>}
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                        {isSaved ? (
                          <span style={{ color: 'var(--green)', fontWeight: 800, fontSize: '0.78rem' }}>✅ Saved!</span>
                        ) : r.status === 'error' ? (
                          <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => processQueue([r])}>🔄 Retry</button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRows((p) => p.filter((x) => x.uid !== r.uid))}>✕</button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isBusy}
                              onClick={() => handleApproveRow(r)}
                              style={{ background: '#16a34a', borderColor: '#16a34a' }}
                            >
                              {r.status === 'saving' ? '...' : '✅ Approve'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={isBusy}
                              onClick={() => setRows((p) => p.filter((x) => x.uid !== r.uid))}
                              title="Skip / Remove"
                            >
                              ✕
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {breakdownData && (
        <WholesaleMathBreakdownModal data={breakdownData} onClose={() => setBreakdownData(null)} />
      )}
    </div>
  )
}
