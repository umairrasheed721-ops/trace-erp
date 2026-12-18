import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { formatBalanceBadge } from './wholesaleHelpers'
import {
  rankPartiesBySearch,
  highlightMatchSegments,
  getRecentPartyIds,
  recordRecentPartyId
} from './partySearch'

function HighlightedText({ text, query }) {
  const segments = highlightMatchSegments(text, query)
  return (
    <>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark
            key={idx}
            style={{
              background: 'rgba(99, 102, 241, 0.24)',
              color: 'inherit',
              borderRadius: 3,
              padding: '0 1px',
              fontWeight: 800
            }}
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </>
  )
}

export default function WholesalePartySearchSelect({
  parties = [],
  value = '',
  onChange,
  emptyLabel = '— Select Party —',
  allowEmpty = true,
  placeholder = 'Type name, city (LHR/ISB), phone, ya P-page...',
  disabled = false,
  compact = false,
  showBalance = true,
  prioritizeTypes = [],
  style = {}
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightIdx, setHighlightIdx] = useState(0)
  const [menuRect, setMenuRect] = useState(null)
  const [recentVersion, setRecentVersion] = useState(0)

  const wrapRef = useRef(null)
  const inputRef = useRef(null)
  const menuRef = useRef(null)
  const itemRefs = useRef([])
  const touchStartYRef = useRef(0)

  const selectedParty = useMemo(
    () => (value ? parties.find((p) => String(p.id) === String(value)) || null : null),
    [parties, value]
  )

  const { results, recentCount } = useMemo(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      const recentIds = getRecentPartyIds()
      const byId = new Map(parties.map((p) => [String(p.id), p]))
      const recentItems = []
      const seenRecent = new Set()
      for (const id of recentIds) {
        const p = byId.get(id)
        if (p && !seenRecent.has(id)) {
          seenRecent.add(id)
          recentItems.push({ party: p, score: 200, fuzzy: false, matchedOn: 'recent', matchedAlias: '', isRecent: true })
        }
      }
      const restRanked = rankPartiesBySearch(
        parties.filter((p) => !seenRecent.has(String(p.id))),
        '',
        { prioritizeTypes }
      ).slice(0, Math.max(40, 120 - recentItems.length))
      return {
        results: [...recentItems, ...restRanked],
        recentCount: recentItems.length
      }
    }

    const ranked = rankPartiesBySearch(parties, trimmed, { prioritizeTypes }).slice(0, 60)
    return { results: ranked, recentCount: 0 }
  }, [parties, query, prioritizeTypes, recentVersion])

  // Total navigable items: optional empty row (index 0 when allowEmpty && !query.trim()) + results
  const showEmptyOption = allowEmpty && !query.trim()
  const totalOptions = (showEmptyOption ? 1 : 0) + results.length

  const updateMenuPosition = useCallback(() => {
    if (!wrapRef.current) return
    const rect = wrapRef.current.getBoundingClientRect()
    const vv = window.visualViewport
    const vpHeight = vv ? vv.height : window.innerHeight
    const vpWidth = vv ? vv.width : window.innerWidth
    const vpTop = vv ? vv.offsetTop : 0
    const vpBottom = vpTop + vpHeight

    const spaceBelow = vpBottom - rect.bottom - 10
    const spaceAbove = rect.top - vpTop - 10
    const menuMaxH = Math.min(310, Math.max(160, vpHeight * 0.48))
    const openUpward = spaceBelow < 185 && spaceAbove > spaceBelow

    const desiredWidth = Math.min(vpWidth - 16, Math.max(rect.width, 300))
    const left = Math.max(8, Math.min(rect.left, vpWidth - desiredWidth - 8))

    setMenuRect({
      left,
      width: desiredWidth,
      top: openUpward ? undefined : rect.bottom + 4,
      bottom: openUpward ? window.innerHeight - rect.top + 4 : undefined,
      maxHeight: Math.min(menuMaxH, Math.max(140, openUpward ? spaceAbove - 6 : spaceBelow - 6))
    })
  }, [])

  const openMenu = () => {
    if (disabled) return
    setOpen(true)
    setQuery('')
    setHighlightIdx(0)
    setRecentVersion((v) => v + 1)
    setTimeout(() => {
      updateMenuPosition()
      inputRef.current?.focus()
    }, 0)
  }

  const closeMenu = useCallback(() => {
    setOpen(false)
    setQuery('')
  }, [])

  useEffect(() => {
    if (!open) return
    updateMenuPosition()
    const handleOutside = (e) => {
      if (
        wrapRef.current && !wrapRef.current.contains(e.target) &&
        (!menuRef.current || !menuRef.current.contains(e.target))
      ) {
        closeMenu()
      }
    }
    const handleReposition = () => updateMenuPosition()
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('touchstart', handleOutside, { passive: true })
    window.addEventListener('scroll', handleReposition, true)
    window.addEventListener('resize', handleReposition)
    const vv = window.visualViewport
    if (vv) {
      vv.addEventListener('resize', handleReposition)
      vv.addEventListener('scroll', handleReposition)
    }
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
      window.removeEventListener('scroll', handleReposition, true)
      window.removeEventListener('resize', handleReposition)
      if (vv) {
        vv.removeEventListener('resize', handleReposition)
        vv.removeEventListener('scroll', handleReposition)
      }
    }
  }, [open, closeMenu, updateMenuPosition])

  useEffect(() => {
    setHighlightIdx(0)
  }, [query])

  useEffect(() => {
    if (open && itemRefs.current[highlightIdx]) {
      itemRefs.current[highlightIdx].scrollIntoView({ block: 'nearest' })
    }
  }, [highlightIdx, open])

  const selectValue = (nextVal) => {
    if (nextVal) recordRecentPartyId(nextVal)
    if (onChange) onChange(nextVal ? String(nextVal) : '')
    closeMenu()
  }

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (totalOptions > 0) setHighlightIdx((i) => (i + 1) % totalOptions)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (totalOptions > 0) setHighlightIdx((i) => (i - 1 + totalOptions) % totalOptions)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (totalOptions === 0) return
      if (showEmptyOption && highlightIdx === 0) {
        selectValue('')
      } else {
        const target = results[showEmptyOption ? highlightIdx - 1 : highlightIdx]
        if (target?.party) selectValue(String(target.party.id))
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeMenu()
    }
  }

  const pad = compact ? '4px 8px' : '7px 10px'
  const fontSz = compact ? '0.77rem' : '0.84rem'

  return (
    <div ref={wrapRef} style={{ position: 'relative', flex: 1, minWidth: 165, ...style }}>
      {!open ? (
        <div
          role="combobox"
          aria-expanded={false}
          tabIndex={disabled ? -1 : 0}
          onClick={openMenu}
          onKeyDown={(e) => {
            if (disabled) return
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
              e.preventDefault()
              openMenu()
            } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
              setOpen(true)
              setQuery(e.key)
              setHighlightIdx(0)
              setTimeout(() => {
                updateMenuPosition()
                inputRef.current?.focus()
              }, 0)
            }
          }}
          className="form-input"
          style={{
            padding: pad,
            fontSize: fontSz,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.6 : 1,
            userSelect: 'none',
            minHeight: compact ? 29 : 36
          }}
        >
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              color: selectedParty ? 'var(--text-primary)' : 'var(--text-muted)',
              fontWeight: selectedParty ? 600 : 400
            }}
          >
            {selectedParty
              ? `${selectedParty.name}${selectedParty.city ? ` (${selectedParty.city})` : ''}${
                  showBalance
                    ? selectedParty.party_type === 'cash_customer'
                      ? ' [CASH]'
                      : ` — ${formatBalanceBadge(selectedParty.net_balance).text}`
                    : ''
                }`
              : emptyLabel}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {allowEmpty && selectedParty && !disabled && (
              <span
                role="button"
                title="Clear selection"
                onClick={(e) => {
                  e.stopPropagation()
                  if (onChange) onChange('')
                }}
                style={{
                  fontSize: '0.72rem',
                  color: 'var(--text-muted)',
                  padding: '0 4px',
                  borderRadius: 4,
                  lineHeight: 1.2
                }}
              >
                ✕
              </span>
            )}
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>▾</span>
          </span>
        </div>
      ) : (
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="form-input"
            value={query}
            placeholder={selectedParty ? `${selectedParty.name} (type to change...)` : placeholder}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            style={{
              width: '100%',
              padding: compact ? '4px 26px 4px 8px' : '7px 28px 7px 10px',
              fontSize: fontSz,
              minHeight: compact ? 29 : 36,
              borderColor: '#6366f1',
              boxShadow: '0 0 0 2px rgba(99,102,241,0.22)'
            }}
          />
          {query && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Clear search"
              onMouseDown={(e) => {
                e.preventDefault()
                setQuery('')
                inputRef.current?.focus()
              }}
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              style={{
                position: 'absolute',
                right: 6,
                border: 'none',
                background: 'var(--bg-elevated)',
                color: 'var(--text-muted)',
                borderRadius: 99,
                width: 19,
                height: 19,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.68rem',
                cursor: 'pointer',
                padding: 0
              }}
            >
              ✕
            </button>
          )}
        </div>
      )}

      {open && menuRect && createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed',
            left: menuRect.left,
            width: menuRect.width,
            top: menuRect.top,
            bottom: menuRect.bottom,
            maxHeight: menuRect.maxHeight,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-bright)',
            borderRadius: 10,
            boxShadow: '0 14px 34px rgba(0,0,0,0.34)',
            zIndex: 10050,
            padding: 4
          }}
        >
          {showEmptyOption && (
            <div
              ref={(el) => { itemRefs.current[0] = el }}
              onMouseDown={(e) => {
                e.preventDefault()
                selectValue('')
              }}
              onClick={() => selectValue('')}
              onMouseEnter={() => setHighlightIdx(0)}
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                cursor: 'pointer',
                fontSize: '0.78rem',
                color: 'var(--text-muted)',
                background: highlightIdx === 0 ? 'var(--bg-elevated)' : 'transparent',
                fontWeight: !value ? 700 : 500
              }}
            >
              {emptyLabel}
            </div>
          )}

          {results.length === 0 ? (
            <div style={{ padding: '14px 12px', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'center' }}>
              <div>"{query}" se milti koi party nahi mili</div>
              <div style={{ fontSize: '0.68rem', marginTop: 4, opacity: 0.8 }}>
                Tip: Naam, city code (LHR/ISB/SGI), initials (HKB/RM), ya phone ke last 4 digits likhein
              </div>
            </div>
          ) : (
            <>
              {results.map((item, idx) => {
                const p = item.party
                const optIdx = showEmptyOption ? idx + 1 : idx
                const isHighlighted = highlightIdx === optIdx
                const isSelected = String(p.id) === String(value)
                const bal = formatBalanceBadge(p.net_balance)
                const showRecentHeader = !query.trim() && recentCount > 0 && idx === 0
                const showAllHeader = !query.trim() && recentCount > 0 && idx === recentCount

                const subParts = []
                if (p.phone) subParts.push(p.phone)
                if (p.assigned_manager_name) subParts.push(p.assigned_manager_name)

                return (
                  <React.Fragment key={p.id}>
                    {showRecentHeader && (
                      <div style={{ padding: '4px 10px 2px', fontSize: '0.64rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                        Recent Parties
                      </div>
                    )}
                    {showAllHeader && (
                      <div style={{ padding: '6px 10px 2px', marginTop: 2, borderTop: '1px solid var(--border)', fontSize: '0.64rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                        All Parties ({parties.length})
                      </div>
                    )}
                    <div
                      ref={(el) => { itemRefs.current[optIdx] = el }}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        selectValue(String(p.id))
                      }}
                      onTouchStart={(e) => {
                        touchStartYRef.current = e.touches?.[0]?.clientY || 0
                      }}
                      onTouchEnd={(e) => {
                        const endY = e.changedTouches?.[0]?.clientY || 0
                        if (Math.abs(endY - touchStartYRef.current) < 10) {
                          e.preventDefault()
                          selectValue(String(p.id))
                        }
                      }}
                      onMouseEnter={() => setHighlightIdx(optIdx)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: '0.8rem',
                        background: isHighlighted
                          ? 'rgba(99,102,241,0.14)'
                          : isSelected
                            ? 'var(--bg-elevated)'
                            : 'transparent'
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                            <HighlightedText text={p.name} query={query} />
                          </span>
                          {p.city && (
                            <span style={{ color: 'var(--text-muted)', marginLeft: 5, fontSize: '0.73rem' }}>
                              (<HighlightedText text={p.city} query={query} />)
                            </span>
                          )}
                          {item.fuzzy && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: '0.62rem',
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(245,158,11,0.16)',
                                color: '#f59e0b',
                                fontWeight: 700
                              }}
                            >
                              Close Match
                            </span>
                          )}
                          {!item.fuzzy && item.matchedOn === 'alias' && item.matchedAlias && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: '0.62rem',
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(139,92,246,0.14)',
                                color: '#8b5cf6',
                                fontWeight: 700
                              }}
                            >
                              Alias: {item.matchedAlias}
                            </span>
                          )}
                          {!item.fuzzy && item.matchedOn === 'phone' && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: '0.62rem',
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(16,185,129,0.14)',
                                color: '#10b981',
                                fontWeight: 700
                              }}
                            >
                              Phone
                            </span>
                          )}
                          {!item.fuzzy && item.matchedOn === 'manager' && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: '0.62rem',
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(59,130,246,0.14)',
                                color: '#3b82f6',
                                fontWeight: 700
                              }}
                            >
                              Manager
                            </span>
                          )}
                        </div>
                        {subParts.length > 0 && (
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1 }}>
                            {subParts.join(' · ')}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          {p.party_type === 'vendor' ? 'VENDOR' : p.party_type === 'cash_customer' ? 'CASH' : 'CUST'}
                        </span>
                        {showBalance && p.party_type !== 'cash_customer' && (
                          <span style={{ fontSize: '0.72rem', fontWeight: 700, color: bal.color }}>
                            {bal.text}
                          </span>
                        )}
                      </div>
                    </div>
                  </React.Fragment>
                )
              })}
              {query.trim() && (
                <div
                  style={{
                    padding: '4px 10px',
                    marginTop: 2,
                    borderTop: '1px solid var(--border)',
                    fontSize: '0.65rem',
                    color: 'var(--text-muted)',
                    display: 'flex',
                    justifyContent: 'space-between'
                  }}
                >
                  <span>{results.length} match{results.length === 1 ? '' : 'es'}</span>
                  <span>↑↓ Navigate · Enter Select</span>
                </div>
              )}
            </>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
