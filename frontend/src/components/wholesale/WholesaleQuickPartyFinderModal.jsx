import React, { useState, useMemo, useEffect, useRef } from 'react'
import { UiIcon } from '../UiIcon'
import {
  formatBalanceBadge,
  openWhatsAppDirect,
  buildBalanceTallyText,
  normalizePkPhone
} from './wholesaleHelpers'
import {
  rankPartiesBySearch,
  highlightMatchSegments,
  getRecentPartyIds,
  recordRecentPartyId
} from './partySearch'

function HighlightText({ text, query }) {
  const segs = highlightMatchSegments(text, query)
  return (
    <>
      {segs.map((s, i) =>
        s.hit ? (
          <mark
            key={i}
            style={{
              background: 'rgba(99, 102, 241, 0.24)',
              color: 'inherit',
              borderRadius: 3,
              padding: '0 1px',
              fontWeight: 800
            }}
          >
            {s.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{s.text}</React.Fragment>
        )
      )}
    </>
  )
}

export default function WholesaleQuickPartyFinderModal({
  parties = [],
  tallyTemplate = '',
  addToast,
  onClose,
  onOpenLedger,
  onEditParty,
  onAddNewParty
}) {
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('all') // 'all' | 'receivable' | 'payable' | 'vendor'
  const [highlightIdx, setHighlightIdx] = useState(0)
  const inputRef = useRef(null)
  const itemRefs = useRef([])

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 20)
  }, [])

  const scopedParties = useMemo(() => {
    if (typeFilter === 'all') return parties
    return parties.filter((p) => {
      const bal = Number(p.net_balance) || 0
      if (typeFilter === 'receivable') return bal > 0.01
      if (typeFilter === 'payable') return bal < -0.01
      if (typeFilter === 'vendor') return p.party_type === 'vendor' || p.party_type === 'both'
      return true
    })
  }, [parties, typeFilter])

  const { results, recentCount } = useMemo(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      const recentIds = getRecentPartyIds()
      const byId = new Map(scopedParties.map((p) => [String(p.id), p]))
      const recents = []
      const seen = new Set()
      for (const id of recentIds) {
        const p = byId.get(id)
        if (p && !seen.has(id)) {
          seen.add(id)
          recents.push({ party: p, score: 200, fuzzy: false, matchedOn: 'recent', matchedAlias: '', isRecent: true })
        }
      }
      const rest = scopedParties
        .filter((p) => !seen.has(String(p.id)))
        .sort((a, b) => (Number(b.net_balance) || 0) - (Number(a.net_balance) || 0))
        .slice(0, Math.max(25, 60 - recents.length))
        .map((p) => ({ party: p, score: 100, fuzzy: false, matchedOn: 'name', matchedAlias: '' }))
      return { results: [...recents, ...rest], recentCount: recents.length }
    }
    return {
      results: rankPartiesBySearch(scopedParties, trimmed).slice(0, 60),
      recentCount: 0
    }
  }, [scopedParties, query])

  useEffect(() => {
    setHighlightIdx(0)
  }, [query, typeFilter])

  useEffect(() => {
    if (itemRefs.current[highlightIdx]) {
      itemRefs.current[highlightIdx].scrollIntoView({ block: 'nearest' })
    }
  }, [highlightIdx])

  const selectParty = (party) => {
    if (!party) return
    recordRecentPartyId(party.id)
    onClose()
    if (onOpenLedger) onOpenLedger(party.id)
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (results.length > 0) setHighlightIdx((i) => (i + 1) % results.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.length > 0) setHighlightIdx((i) => (i - 1 + results.length) % results.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const hit = results[highlightIdx]
      if (hit?.party) selectParty(hit.party)
    }
  }

  const formatCallHref = (phone) => {
    const clean = normalizePkPhone(phone)
    if (!clean) return ''
    return clean.startsWith('92') ? `tel:+${clean}` : `tel:${clean}`
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10040,
        background: 'rgba(0, 0, 0, 0.58)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: 'max(14px, env(safe-area-inset-top)) 10px 14px'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 620,
          maxHeight: '86vh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-bright)',
          borderRadius: 14,
          boxShadow: '0 22px 54px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Top Search Input */}
        <div style={{ padding: '12px 12px 10px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
              <span style={{ position: 'absolute', left: 11, color: 'var(--text-muted)', display: 'inline-flex', pointerEvents: 'none' }}>
                <UiIcon name="search" size={16} />
              </span>
              <input
                ref={inputRef}
                type="text"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="form-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Party naam, city code (LHR/ISB/SGI), initials, phone, ya alias..."
                style={{
                  width: '100%',
                  height: 42,
                  padding: '0 34px 0 36px',
                  fontSize: '0.92rem',
                  fontWeight: 600,
                  borderRadius: 10,
                  borderColor: 'rgba(99,102,241,0.55)'
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear"
                  onClick={() => {
                    setQuery('')
                    inputRef.current?.focus()
                  }}
                  style={{
                    position: 'absolute',
                    right: 8,
                    border: 'none',
                    background: 'var(--bg-elevated)',
                    color: 'var(--text-muted)',
                    borderRadius: 99,
                    width: 22,
                    height: 22,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.72rem',
                    cursor: 'pointer'
                  }}
                >
                  ✕
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close finder"
              style={{
                height: 42,
                padding: '0 12px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Esc
            </button>
          </div>

          {/* Quick Scope Pills */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: `All (${parties.length})` },
                { id: 'receivable', label: 'Lene' },
                { id: 'payable', label: 'Dene' },
                { id: 'vendor', label: 'Vendors' }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTypeFilter(t.id)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 99,
                    border: `1px solid ${typeFilter === t.id ? '#6366f1' : 'var(--border)'}`,
                    background: typeFilter === t.id ? 'rgba(99,102,241,0.16)' : 'var(--bg-elevated)',
                    color: typeFilter === t.id ? '#6366f1' : 'var(--text-secondary)',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
              {query.trim() ? `${results.length} matches` : `${scopedParties.length} parties`}
            </span>
          </div>
        </div>

        {/* Results List */}
        <div style={{ flex: 1, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: 6 }}>
          {results.length === 0 ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                "{query}" se milti koi party nahi mili
              </div>
              <div style={{ fontSize: '0.74rem', marginTop: 6 }}>
                Try: City short code (LHR, ISB, RWP, SGI), initials (HKB, RM), phone ke last 4 digits, ya chhota naam
              </div>
              {onAddNewParty && query.trim() && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ marginTop: 12 }}
                  onClick={() => {
                    const pre = query.trim()
                    onClose()
                    onAddNewParty('customer', { name: pre })
                  }}
                >
                  + Register "{query.trim()}" as New Party
                </button>
              )}
            </div>
          ) : (
            results.map((item, idx) => {
              const p = item.party
              const bal = formatBalanceBadge(p.net_balance)
              const isHighlighted = highlightIdx === idx
              const callHref = formatCallHref(p.phone)
              const showRecentHdr = !query.trim() && recentCount > 0 && idx === 0
              const showTopHdr = !query.trim() && recentCount > 0 && idx === recentCount

              return (
                <React.Fragment key={p.id}>
                  {showRecentHdr && (
                    <div style={{ padding: '4px 10px 4px', fontSize: '0.66rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                      Recent Parties
                    </div>
                  )}
                  {showTopHdr && (
                    <div style={{ padding: '8px 10px 4px', marginTop: 4, borderTop: '1px solid var(--border)', fontSize: '0.66rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                      Top Parties
                    </div>
                  )}
                  <div
                    ref={(el) => { itemRefs.current[idx] = el }}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => selectParty(p)}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 9,
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      background: isHighlighted ? 'rgba(99,102,241,0.12)' : 'transparent',
                      border: `1px solid ${isHighlighted ? 'rgba(99,102,241,0.32)' : 'transparent'}`
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                          <HighlightText text={p.name} query={query} />
                        </span>
                        {p.city && (
                          <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                            (<HighlightText text={p.city} query={query} />)
                          </span>
                        )}
                        {item.fuzzy && (
                          <span style={{ fontSize: '0.62rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(245,158,11,0.16)', color: '#f59e0b', fontWeight: 700 }}>
                            Close Match
                          </span>
                        )}
                        {!item.fuzzy && item.matchedOn === 'alias' && item.matchedAlias && (
                          <span style={{ fontSize: '0.62rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(139,92,246,0.15)', color: '#8b5cf6', fontWeight: 700 }}>
                            Alias: {item.matchedAlias}
                          </span>
                        )}
                        {!item.fuzzy && item.matchedOn === 'phone' && (
                          <span style={{ fontSize: '0.62rem', padding: '1px 5px', borderRadius: 4, background: 'rgba(16,185,129,0.14)', color: '#10b981', fontWeight: 700 }}>
                            Phone
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: 2, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {p.phone && <span>{p.phone}</span>}
                        {p.assigned_manager_name && <span style={{ color: '#a855f7', fontWeight: 600 }}>{p.assigned_manager_name}</span>}
                        {p.secondary_manager_name && <span style={{ color: '#0284c7', fontWeight: 600 }}>+ {p.secondary_manager_name}</span>}
                        {p.vasooli_day && <span>· {p.vasooli_day}</span>}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: '0.75rem',
                          fontWeight: 800,
                          color: bal.color,
                          background: bal.bg,
                          border: `1px solid ${bal.border}`,
                          padding: '3px 7px',
                          borderRadius: 7,
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {bal.text}
                      </span>
                      {p.phone && (
                        <button
                          type="button"
                          title="Send Balance Tally on WhatsApp"
                          onClick={(e) => {
                            e.stopPropagation()
                            recordRecentPartyId(p.id)
                            openWhatsAppDirect(p.phone, buildBalanceTallyText(p, tallyTemplate), addToast)
                          }}
                          style={{
                            border: '1px solid rgba(34,197,94,0.38)',
                            background: 'rgba(34,197,94,0.12)',
                            color: '#16a34a',
                            borderRadius: 7,
                            padding: '4px 7px',
                            fontSize: '0.7rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          WA
                        </button>
                      )}
                      {callHref && (
                        <a
                          href={callHref}
                          onClick={(e) => {
                            e.stopPropagation()
                            recordRecentPartyId(p.id)
                          }}
                          title={`Call ${p.phone}`}
                          style={{
                            border: '1px solid var(--border)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            borderRadius: 7,
                            padding: '4px 7px',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            textDecoration: 'none',
                            display: 'inline-flex',
                            alignItems: 'center'
                          }}
                        >
                          <UiIcon name="phone" size={12} />
                        </a>
                      )}
                      {onEditParty && (
                        <button
                          type="button"
                          title="Edit Party"
                          onClick={(e) => {
                            e.stopPropagation()
                            onClose()
                            onEditParty(p)
                          }}
                          style={{
                            border: '1px solid var(--border)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--text-secondary)',
                            borderRadius: 7,
                            padding: '4px 7px',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </div>
                </React.Fragment>
              )
            })
          )}
        </div>

        {/* Bottom Shortcut Hint */}
        <div
          style={{
            padding: '7px 12px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-elevated)',
            fontSize: '0.68rem',
            color: 'var(--text-muted)',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 6
          }}
        >
          <span>Tap / Enter → Khata Ledger · Supports typos (demin→denim), city codes (ISB/LHR/SGI), initials (HKB/RM) & aliases</span>
        </div>
      </div>
    </div>
  )
}
