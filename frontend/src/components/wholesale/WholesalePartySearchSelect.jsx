import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { formatBalanceBadge } from './wholesaleHelpers'

function phoneticNormalize(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[-_—–./(),]+/g, ' ')
    .replace(/\bnoman\b/g, 'numan')
    .replace(/\btawakkal\b|\btwakal\b/g, 'tawakal')
    .replace(/\bahmed\b|\bahammad\b/g, 'ahmad')
    .replace(/\bumer\b/g, 'umar')
    .replace(/\bchaudhry\b|\bchaudhries\b|\bchoudhry\b/g, 'chaudry')
    .replace(/\bbazaar\b/g, 'bazar')
    .replace(/\bcentre\b/g, 'center')
    .replace(/\s+/g, ' ')
    .trim()
}

function bigrams(s) {
  const clean = s.replace(/\s+/g, '')
  if (clean.length < 2) return clean ? [clean] : []
  const out = []
  for (let i = 0; i < clean.length - 1; i++) {
    out.push(clean.slice(i, i + 2))
  }
  return out
}

function diceSimilarity(a, b) {
  const bgA = bigrams(a)
  const bgB = bigrams(b)
  if (!bgA.length || !bgB.length) return 0
  const counts = new Map()
  for (const x of bgA) counts.set(x, (counts.get(x) || 0) + 1)
  let matches = 0
  for (const y of bgB) {
    const c = counts.get(y) || 0
    if (c > 0) {
      matches += 1
      counts.set(y, c - 1)
    }
  }
  return (2 * matches) / (bgA.length + bgB.length)
}

function scorePartyMatch(party, rawQuery, normQuery, compactQuery) {
  const nameRaw = String(party.name || '')
  const cityRaw = String(party.city || '')
  const phoneRaw = String(party.phone || '')
  const mgrRaw = `${party.assigned_manager_name || ''} ${party.secondary_manager_name || ''}`
  const notesRaw = String(party.notes || '')

  const nameLower = nameRaw.toLowerCase()
  const normName = phoneticNormalize(nameRaw)
  const compactName = normName.replace(/\s+/g, '')
  const normCity = phoneticNormalize(cityRaw)
  const normMgr = phoneticNormalize(mgrRaw)
  const normNotes = phoneticNormalize(notesRaw)
  const nameAndCity = `${normName} ${normCity}`.trim()
  const fullBlob = `${nameAndCity} ${phoneRaw.toLowerCase()} ${normMgr} ${normNotes}`

  // 1. Exact / Prefix match on name (or exact "Name City" match like "HKB Lahore")
  if (nameLower === rawQuery || normName === normQuery || nameAndCity === normQuery) return 120
  if (nameLower.startsWith(rawQuery) || normName.startsWith(normQuery)) return 105
  if (compactQuery.length >= 2 && compactName.startsWith(compactQuery)) return 100

  // 2. Folio / Page number match (e.g. "125" or "p125" or "p-125" -> "(P-125)")
  const folioMatch = nameLower.match(/\(p-(\d+)\)/i)
  if (folioMatch && (folioMatch[1] === compactQuery || `p${folioMatch[1]}` === compactQuery)) {
    return 110
  }

  // 3. Multi-token exact word/prefix match across Name + City (e.g. "HKB Lahore" -> Name="HKB mall road", City="Lahore")
  const qTokens = normQuery.split(' ').filter(Boolean)
  const nameWords = normName.split(' ').filter(Boolean)
  const cityWords = normCity.split(' ').filter(Boolean)
  const nameCityWords = [...nameWords, ...cityWords]
  if (qTokens.length > 0 && qTokens.every((qt) => nameWords.some((nw) => nw.startsWith(qt)))) {
    return 96
  }
  if (qTokens.length > 0 && qTokens.every((qt) => nameCityWords.some((w) => w.startsWith(qt)))) {
    return 94
  }
  // All tokens present anywhere across Name + City (exact token match even mid-word)
  if (qTokens.length > 0 && qTokens.every((qt) => nameAndCity.includes(qt))) {
    return 88
  }

  // 4. Direct substring or all-token match across Name + City + Phone + Manager + Notes
  if (normName.includes(normQuery) || (compactQuery.length >= 2 && compactName.includes(compactQuery))) {
    return 84
  }
  if (qTokens.length > 0 && qTokens.every((qt) => fullBlob.includes(qt))) {
    return 80
  }
  if (fullBlob.includes(normQuery)) {
    return 76
  }
  // Digit-only phone fallback (03XX -> 923XX)
  const qDigits = rawQuery.replace(/[^\d]/g, '')
  if (qDigits.length >= 4) {
    const pDigits = phoneRaw.replace(/[^\d]/g, '')
    if (pDigits.includes(qDigits) || (qDigits.startsWith('03') && pDigits.includes(`92${qDigits.slice(1)}`))) {
      return 78
    }
  }

  // 5. Close fuzzy / typo-tolerant match ONLY for single-word queries (never return unrelated partial matches on multi-word "HKB Lahore"!)
  if (qTokens.length === 1 && compactQuery.length >= 3) {
    let bestSim = diceSimilarity(compactQuery, compactName)
    for (const nw of nameWords) {
      if (nw.length >= 2) {
        const wordSim = diceSimilarity(compactQuery, nw)
        if (wordSim > bestSim) bestSim = wordSim
      }
      if (nw.length > compactQuery.length && nw.slice(0, compactQuery.length + 1).length >= 2) {
        const prefixSim = diceSimilarity(compactQuery, nw.slice(0, compactQuery.length + 1))
        if (prefixSim > bestSim) bestSim = prefixSim
      }
    }
    if (bestSim >= 0.55) {
      return Math.round(35 + bestSim * 35)
    }
  }

  return 0
}

export default function WholesalePartySearchSelect({
  parties = [],
  value = '',
  onChange,
  emptyLabel = '— Select Party —',
  allowEmpty = true,
  placeholder = '🔍 Type party name, city, ya P-page...',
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

  const wrapRef = useRef(null)
  const inputRef = useRef(null)
  const menuRef = useRef(null)
  const itemRefs = useRef([])

  const selectedParty = useMemo(
    () => (value ? parties.find((p) => String(p.id) === String(value)) || null : null),
    [parties, value]
  )

  const results = useMemo(() => {
    const prioSet = new Set(Array.isArray(prioritizeTypes) ? prioritizeTypes : [])
    const rawQ = query.trim().toLowerCase()
    if (!rawQ) {
      const ordered = prioSet.size > 0
        ? [
            ...parties.filter((p) => prioSet.has(p.party_type)),
            ...parties.filter((p) => !prioSet.has(p.party_type))
          ]
        : parties
      return ordered.slice(0, 120).map((p) => ({ party: p, score: 100, fuzzy: false }))
    }
    const normQ = phoneticNormalize(rawQ)
    const compactQ = normQ.replace(/\s+/g, '')
    const scored = []
    for (const p of parties) {
      const sc = scorePartyMatch(p, rawQ, normQ, compactQ)
      if (sc > 0) {
        const boost = prioSet.has(p.party_type) ? 15 : 0
        scored.push({ party: p, score: sc + boost, fuzzy: sc < 72 })
      }
    }
    const exactMatches = scored.filter((x) => !x.fuzzy)
    const finalList = exactMatches.length > 0 ? exactMatches : scored
    finalList.sort((a, b) => b.score - a.score || (a.party.name || '').localeCompare(b.party.name || ''))
    return finalList.slice(0, 60)
  }, [parties, query, prioritizeTypes])

  // Total navigable items: optional empty row (index 0 when allowEmpty && !query.trim()) + results
  const showEmptyOption = allowEmpty && !query.trim()
  const totalOptions = (showEmptyOption ? 1 : 0) + results.length

  const updateMenuPosition = useCallback(() => {
    if (!wrapRef.current) return
    const rect = wrapRef.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const menuMaxH = 270
    const openUpward = spaceBelow < 210 && rect.top > spaceBelow
    setMenuRect({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 290) - 8)),
      width: Math.max(rect.width, 285),
      top: openUpward ? undefined : rect.bottom + 4,
      bottom: openUpward ? window.innerHeight - rect.top + 4 : undefined,
      maxHeight: Math.min(menuMaxH, openUpward ? rect.top - 14 : Math.max(170, spaceBelow - 14))
    })
  }, [])

  const openMenu = () => {
    if (disabled) return
    setOpen(true)
    setQuery('')
    setHighlightIdx(0)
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
    window.addEventListener('scroll', handleReposition, true)
    window.addEventListener('resize', handleReposition)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      window.removeEventListener('scroll', handleReposition, true)
      window.removeEventListener('resize', handleReposition)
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
        <input
          ref={inputRef}
          type="text"
          className="form-input"
          value={query}
          placeholder={selectedParty ? `${selectedParty.name} (type to change...)` : placeholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          style={{
            padding: pad,
            fontSize: fontSz,
            minHeight: compact ? 29 : 36,
            borderColor: '#818cf8',
            boxShadow: '0 0 0 2px rgba(129,140,248,0.22)'
          }}
        />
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
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-bright)',
            borderRadius: 10,
            boxShadow: '0 14px 34px rgba(0,0,0,0.32)',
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
              onMouseEnter={() => setHighlightIdx(0)}
              style={{
                padding: '7px 10px',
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
            <div style={{ padding: '10px 12px', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'center' }}>
              "{query}" se milti koi party nahi mili
            </div>
          ) : (
            results.map((item, idx) => {
              const p = item.party
              const optIdx = showEmptyOption ? idx + 1 : idx
              const isHighlighted = highlightIdx === optIdx
              const isSelected = String(p.id) === String(value)
              const bal = formatBalanceBadge(p.net_balance)
              return (
                <div
                  key={p.id}
                  ref={(el) => { itemRefs.current[optIdx] = el }}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    selectValue(String(p.id))
                  }}
                  onMouseEnter={() => setHighlightIdx(optIdx)}
                  style={{
                    padding: '7px 10px',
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
                  <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{p.name}</span>
                    {p.city && <span style={{ color: 'var(--text-muted)', marginLeft: 5, fontSize: '0.74rem' }}>({p.city})</span>}
                    {item.fuzzy && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: '0.64rem',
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
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span style={{ fontSize: '0.64rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      {p.party_type === 'vendor' ? 'VENDOR' : p.party_type === 'cash_customer' ? 'CASH' : 'CUST'}
                    </span>
                    {showBalance && p.party_type !== 'cash_customer' && (
                      <span style={{ fontSize: '0.72rem', fontWeight: 700, color: bal.color }}>
                        {bal.text}
                      </span>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
