import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useApp } from '../../context/AppContext'
import {
  fmtDate,
  fmtRs,
  todayPktDate,
  wsFetch,
  uploadCompressedPhoto,
  matchesSmartSearch
} from './wholesaleHelpers'
import { useIsCompactViewport } from './useCompactViewport'
import { UiIcon } from '../UiIcon'

const GENERIC_REF_CODES = new Set([
  'mr', 'ma', 'm', 'h', 'mi', 'via', 'from', 'to', 'by', 'for', 'the', 'and', 'of',
  'ibft', 'online', 'cash', 'bank', 'transfer', 'paid', 'payment', 'bill', 'rs', 'pkr', 'ref', 'cross'
])

function extractSmartTokens(str) {
  const raw = String(str || '').replace(/\(p-\d+\)/gi, ' ').trim()
  if (!raw) return { words: [], collapsed: [], initials: '' }
  // Split CamelCase too (e.g. "ShirtShop" -> "Shirt Shop")
  const camelSplit = raw.replace(/([a-z])([A-Z])/g, '$1 $2')
  // Collapse short hyphenated/dotted codes like "A-R" -> "ar", "S-W" -> "sw", "K-Tex" -> "ktex"
  const collapsed = []
  const hyphenMatches = raw.match(/[a-zA-Z0-9]+(?:[-.][a-zA-Z0-9]+)+/g) || []
  for (const hm of hyphenMatches) {
    const c = hm.toLowerCase().replace(/[-.]/g, '')
    if (c.length >= 2) collapsed.push(c)
  }
  const words = camelSplit
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
  const initials = words.map((w) => w[0]).join('')
  return { words, collapsed, initials }
}

function matchesAcronymOrInitials(code, candidateWords, candidateInitials) {
  const c = String(code || '').toLowerCase()
  if (c.length < 2 || c.length > 6 || !/^[a-z]+$/.test(c)) return false
  if (candidateInitials && candidateInitials.includes(c)) return true
  // Subsequence across word starts / early letters (e.g. "tsh" -> "the shirt shop")
  if (candidateWords.length >= 2) {
    let wi = 0
    let ci = 0
    while (wi < candidateWords.length && ci < c.length) {
      const w = candidateWords[wi]
      if (w.startsWith(c[ci])) {
        ci += 1
        // Allow second letter of same word (e.g. "sh" in "shirt") if next char matches
        if (ci < c.length && w.length >= 2 && w[1] === c[ci]) ci += 1
      }
      wi += 1
    }
    if (ci === c.length) return true
  }
  return false
}

function scoreOppositeCandidate(anchor, candidate) {
  if (!anchor || !candidate) {
    return { score: 0, badge: '', tone: '', hasExactAmt: false, hasDirectAnchorHint: false, hasReverseRef: false }
  }
  const aAmt = Number(anchor.amount) || 0
  const cAmt = Number(candidate.amount) || 0
  const diff = Math.abs(aAmt - cAmt)

  let score = 0
  let hasExactAmt = false
  let hasCloseAmt = false
  let hasDirectAnchorHint = false
  let hasReverseRef = false

  // 1) Amount proximity
  if (aAmt > 0 && diff <= 1) {
    score += 100
    hasExactAmt = true
  } else if (aAmt > 0 && diff <= Math.max(500, aAmt * 0.05)) {
    score += 35
    hasCloseAmt = true
  } else if (aAmt > 0 && cAmt > 0 && (Math.abs(aAmt - cAmt * 2) <= 1 || Math.abs(cAmt - aAmt * 2) <= 1)) {
    score += 20
    hasCloseAmt = true
  }

  // 2) Direction A: Explicit hint written on the Anchor entry (e.g. OUT "VIA NEW LOOK KHANPUR" or "Ref: AR") -> Candidate Party Name
  const anchorHintSource = extractSmartTokens(`${anchor.reference_no || ''} ${anchor.party_name ? (anchor.description || '') : ''}`)
  const anchorName = extractSmartTokens(`${anchor.party_name || ''} ${anchor.description || ''}`)
  const candName = extractSmartTokens(`${candidate.party_name || ''} ${candidate.description || ''}`)
  const candRef = extractSmartTokens(`${candidate.reference_no || ''}`)

  const meaningfulAnchorHints = Array.from(new Set([...anchorHintSource.words, ...anchorHintSource.collapsed]))
    .filter((t) => t.length >= 2 && !GENERIC_REF_CODES.has(t))
  const candNamePool = new Set([...candName.words, ...candName.collapsed])

  let directTokenHits = 0
  let directAcronymHit = false
  for (const rt of meaningfulAnchorHints) {
    if (candNamePool.has(rt) || candName.words.some((w) => (rt.length >= 3 && w.startsWith(rt)) || (w.length >= 3 && rt.startsWith(w)))) {
      directTokenHits += 1
    } else if (!directAcronymHit && matchesAcronymOrInitials(rt, candName.words, candName.initials)) {
      directAcronymHit = true
    }
  }
  if (directTokenHits > 0) {
    score += 110 + (directTokenHits * 25)
    hasDirectAnchorHint = true
  } else if (directAcronymHit) {
    score += 75
    hasDirectAnchorHint = true
  }

  // 3) Direction B: Candidate's ref mentions Anchor's party name (e.g. IN "Ref: RDF" -> OUT "RDF (P-434)")
  const meaningfulCandRefs = Array.from(new Set([...candRef.words, ...candRef.collapsed]))
    .filter((t) => t.length >= 2 && !GENERIC_REF_CODES.has(t))
  const anchorNamePool = new Set([...anchorName.words, ...anchorName.collapsed])
  for (const crt of meaningfulCandRefs) {
    if (anchorNamePool.has(crt) || anchorName.words.some((w) => (crt.length >= 3 && w.startsWith(crt)) || (w.length >= 3 && crt.startsWith(w)))) {
      score += 60
      hasReverseRef = true
      break
    }
    if (matchesAcronymOrInitials(crt, anchorName.words, anchorName.initials)) {
      score += 45
      hasReverseRef = true
      break
    }
  }

  // Shared non-generic ref code (e.g. same Bill #4735 written on both sides)
  if (!hasDirectAnchorHint && !hasReverseRef && meaningfulAnchorHints.some((t) => meaningfulCandRefs.includes(t))) {
    score += 50
    hasDirectAnchorHint = true
  }

  // Tiny tie-breaker: prefer online mode slightly when amount matches
  if (hasExactAmt && candidate.payment_mode === 'online') {
    score += 5
  }

  const hasAnyRef = hasDirectAnchorHint || hasReverseRef
  if (hasExactAmt && hasAnyRef) {
    return { score, badge: '★ Best Match', tone: 'green', hasExactAmt, hasDirectAnchorHint, hasReverseRef }
  }
  if (hasExactAmt) {
    return { score, badge: 'Same Amt', tone: 'amber', hasExactAmt, hasDirectAnchorHint, hasReverseRef }
  }
  if (hasAnyRef) {
    return { score, badge: 'Ref Match', tone: 'blue', hasExactAmt, hasDirectAnchorHint, hasReverseRef }
  }
  if (hasCloseAmt) {
    return { score, badge: 'Close Amt', tone: 'muted', hasExactAmt, hasDirectAnchorHint, hasReverseRef }
  }
  return { score: 0, badge: '', tone: '', hasExactAmt, hasDirectAnchorHint, hasReverseRef }
}

// Anti-confusion list ranking: ALWAYS sorts most relevant on top, but ONLY highlights the strongest decisive tier
// so secondary rows (like Mashallah Garments when OUT explicitly says "VIA NEW LOOK KHANPUR") stay sorted below WITHOUT confusing highlights!
function rankOppositeCandidates(anchor, candidates) {
  const scored = candidates
    .map((r, origIdx) => ({ row: r, origIdx, match: scoreOppositeCandidate(anchor, r) }))
    .sort((a, b) => (b.match.score - a.match.score) || (a.origIdx - b.origIdx))

  if (scored.length === 0) return scored

  const top = scored[0].match
  const second = scored[1]?.match || null

  // Tier 1: Clear Direct Anchor Hint + Exact Amount winner (e.g. "VIA NEW LOOK KHANPUR" -> New Look Khanpur)
  if (top.hasDirectAnchorHint && top.hasExactAmt) {
    const clearSoloWinner = !second || !second.hasDirectAnchorHint || (top.score >= second.score + 35)
    return scored.map((item, idx) => {
      if (clearSoloWinner) {
        return idx === 0 ? item : { ...item, match: { ...item.match, badge: '', tone: '' } }
      }
      // Multiple rows equally matched the explicit hint -> highlight only those explicit-hint + exact-amt rows
      const keep = item.match.hasDirectAnchorHint && item.match.hasExactAmt && item.match.score >= top.score - 25
      return keep ? item : { ...item, match: { ...item.match, badge: '', tone: '' } }
    })
  }

  // Tier 2: Direct Anchor Hint (different/split amount) -> highlight only direct-hint rows, keep others sorted plain
  if (top.hasDirectAnchorHint) {
    return scored.map((item) => (
      item.match.hasDirectAnchorHint
        ? item
        : { ...item, match: { ...item.match, badge: '', tone: '' } }
    ))
  }

  // Tier 3: Reverse Ref + Exact Amount (when Anchor itself had no explicit hint) -> highlight only those ref+amount rows, keep plain same-amount rows unhighlighted below
  if (top.hasReverseRef && top.hasExactAmt) {
    return scored.map((item) => (
      (item.match.hasReverseRef && item.match.hasExactAmt)
        ? item
        : { ...item, match: { ...item.match, badge: '', tone: '' } }
    ))
  }

  // Tier 4: No ref hints at all -> keep standard Same Amt / Close Amt highlights
  return scored
}

export default function WholesaleCrossSlipsModal({
  selectedDate,
  token,
  addToast,
  isSuperAdmin = false,
  promptBanner = '',
  initialEntry = null,
  initialStep = null,
  onClose,
  onSaved = null,
  onVerified = null,
  onReopenDay = null,
  onPreviewPhoto = null
}) {
  const { theme } = useApp()
  const isDark = theme === 'dark'
  const isMobile = useIsCompactViewport(768)

  const [loading, setLoading] = useState(true)
  const [data, setData] = useState(null)
  const [step, setStep] = useState(() => {
    if (initialStep === 2) return 2
    if (initialEntry?.cross_pair_id) return 2
    return 1
  })
  const [busyKey, setBusyKey] = useState('')
  const [reopening, setReopening] = useState(false)
  const [verifying, setVerifying] = useState(false)

  // Step 1: Manual Side-by-Side selection & search
  const [selectedInId, setSelectedInId] = useState(() => (
    initialEntry && !initialEntry.cross_pair_id && initialEntry.direction === 'in' ? Number(initialEntry.id) : null
  ))
  const [selectedOutId, setSelectedOutId] = useState(() => (
    initialEntry && !initialEntry.cross_pair_id && initialEntry.direction === 'out' ? Number(initialEntry.id) : null
  ))
  const [anchorSide, setAnchorSide] = useState(() => (
    initialEntry && !initialEntry.cross_pair_id ? (initialEntry.direction === 'out' ? 'out' : 'in') : null
  ))
  const [pairNote, setPairNote] = useState('')
  const [inSearch, setInSearch] = useState('')
  const [outSearch, setOutSearch] = useState('')

  // Step 2: Active target for Ctrl+V paste & Drag/Drop
  const [pasteTargetPairId, setPasteTargetPairId] = useState(() => (
    initialEntry?.cross_pair_id ? Number(initialEntry.cross_pair_id) : null
  ))
  const [dragHoverPairId, setDragHoverPairId] = useState(null)

  // WhatsApp count verification state
  const [waCountInput, setWaCountInput] = useState('')
  const [showOverride, setShowOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')

  // Hidden file inputs & scroll containers
  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const uploadPairIdRef = useRef(null)
  const didInitStepRef = useRef(false)
  const inListRef = useRef(null)
  const outListRef = useRef(null)

  const cardBg = isDark ? '#19191b' : '#ffffff'
  const surfaceBg = isDark ? '#141415' : '#f8fafc'
  const elevBg = isDark ? '#232325' : '#f1f5f9'
  const borderCol = isDark ? 'rgba(237,237,237,0.12)' : 'rgba(15,23,42,0.12)'
  const inkPrimary = isDark ? '#ededed' : '#0f172a'
  const inkSecondary = isDark ? '#a1a1a6' : '#475569'
  const inkMuted = isDark ? '#85858b' : '#64748b'
  const accentBlue = isDark ? '#60a5fa' : '#2563eb'
  const semGreen = isDark ? '#4cc38a' : '#16a34a'
  const semAmber = isDark ? '#f59e0b' : '#b45309'
  const semRed = isDark ? '#f26b6b' : '#dc2626'
  const fontMono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

  const loadData = useCallback(async (silent = false) => {
    if (!selectedDate) return
    if (!silent) setLoading(true)
    try {
      const res = await wsFetch(`/daybook/cross-slips?date=${encodeURIComponent(selectedDate)}`, { token })
      const payload = res.data || null
      setData(payload)
      if (payload?.check?.expected_wa_slip_count !== null && payload?.check?.expected_wa_slip_count !== undefined) {
        setWaCountInput(String(payload.check.expected_wa_slip_count))
      }
      if (payload?.check?.override_reason) {
        setOverrideReason(payload.check.override_reason)
      }
      if (!didInitStepRef.current && payload) {
        didInitStepRef.current = true
        if (!initialStep && !initialEntry && payload.is_closed) {
          setStep(2)
        }
      }
      if (payload && !payload.is_closed) {
        const missingSlip = (payload.pairs || []).find((p) => (p.slip_photos || []).length === 0)
        if (missingSlip) {
          setPasteTargetPairId((prev) => prev || missingSlip.id)
        } else if ((payload.pairs || []).length > 0) {
          setPasteTargetPairId((prev) => prev || payload.pairs[0].id)
        }
      }
    } catch (err) {
      addToast?.(err.message || 'Cross Slips data load nahi ho saka', 'error')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [selectedDate, token, addToast, initialEntry, initialStep])

  useEffect(() => {
    loadData()
  }, [loadData])

  const isClosed = Boolean(data?.is_closed)
  const canReopen = isSuperAdmin || selectedDate >= todayPktDate()
  const pairs = data?.pairs || []
  const unpairedIn = data?.unpaired_in || []
  const unpairedOut = data?.unpaired_out || []
  const check = data?.check || {
    attached_slip_count: 0,
    expected_wa_slip_count: null,
    paired_count: 0,
    status: 'pending',
    is_verified: false
  }

  const selectedInRow = useMemo(
    () => unpairedIn.find((r) => Number(r.id) === Number(selectedInId)) || null,
    [unpairedIn, selectedInId]
  )
  const selectedOutRow = useMemo(
    () => unpairedOut.find((r) => Number(r.id) === Number(selectedOutId)) || null,
    [unpairedOut, selectedOutId]
  )

  // Determine which side drives dynamic relevance sorting on the opposite list:
  // Primary workflow is OUT -> IN (selecting OUT sorts Left IN by most relevant on top!).
  const effectiveAnchorSide = useMemo(() => {
    if (anchorSide === 'out' && selectedOutRow) return 'out'
    if (anchorSide === 'in' && selectedInRow) return 'in'
    if (selectedOutRow) return 'out'
    if (selectedInRow) return 'in'
    return null
  }, [anchorSide, selectedOutRow, selectedInRow])

  const filteredIn = useMemo(() => {
    const base = !inSearch.trim()
      ? unpairedIn
      : unpairedIn.filter((r) => matchesSmartSearch([
          r.display_label, r.party_name, r.party_city, r.description, r.reference_no, String(r.amount || ''), r.payment_mode
        ], inSearch))
    if (effectiveAnchorSide !== 'out' || !selectedOutRow) {
      return base.map((r) => ({ row: r, match: { score: 0, badge: '', tone: '' } }))
    }
    return rankOppositeCandidates(selectedOutRow, base)
  }, [unpairedIn, inSearch, effectiveAnchorSide, selectedOutRow])

  const filteredOut = useMemo(() => {
    const base = !outSearch.trim()
      ? unpairedOut
      : unpairedOut.filter((r) => matchesSmartSearch([
          r.display_label, r.party_name, r.party_city, r.description, r.reference_no, String(r.amount || ''), r.payment_mode
        ], outSearch))
    if (effectiveAnchorSide !== 'in' || !selectedInRow) {
      return base.map((r) => ({ row: r, match: { score: 0, badge: '', tone: '' } }))
    }
    return rankOppositeCandidates(selectedInRow, base)
  }, [unpairedOut, outSearch, effectiveAnchorSide, selectedInRow])

  // Auto-scroll opposite list to top whenever user selects an OUT (or IN) entry so #1 Best Match is immediately visible!
  useEffect(() => {
    if (effectiveAnchorSide === 'out' && selectedOutId && inListRef.current) {
      inListRef.current.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [effectiveAnchorSide, selectedOutId])

  useEffect(() => {
    if (effectiveAnchorSide === 'in' && selectedInId && outListRef.current) {
      outListRef.current.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [effectiveAnchorSide, selectedInId])

  const uploadFilesArray = useCallback(async (files, labelHint = 'cross_slip') => {
    const imageFiles = Array.from(files || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (imageFiles.length === 0) {
      addToast?.('Sirf valid image / screenshot files attach karein', 'warning')
      return []
    }
    const urls = []
    for (let i = 0; i < imageFiles.length; i += 1) {
      const f = imageFiles[i]
      const cleanHint = String(labelHint || 'cross_slip').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)
      const url = await uploadCompressedPhoto(f, {
        token,
        prefix: 'cross_slip',
        billDate: selectedDate,
        fileName: `Cross_${cleanHint}_${Date.now()}_${i + 1}.jpg`
      })
      if (url) urls.push(url)
    }
    return urls
  }, [token, selectedDate, addToast])

  // Step 1: Confirm & Mark Manual Cross Pair (Cash auto-converts to Online + Cross)
  const handleConfirmManualCross = async () => {
    if (isClosed) {
      addToast?.('Date closed hai — pehle Reopen karein', 'warning')
      return
    }
    if (!selectedInRow || !selectedOutRow) {
      addToast?.('Left se 1 IN entry aur Right se 1 OUT entry select karein', 'warning')
      return
    }
    setBusyKey('confirm-pair')
    try {
      const res = await wsFetch('/daybook/cross-slips/pair', {
        method: 'POST',
        token,
        body: {
          entry_date: selectedDate,
          in_entry_id: selectedInRow.id,
          out_entry_id: selectedOutRow.id,
          slip_photos: [],
          notes: pairNote.trim()
        }
      })
      if (res.data) {
        setData(res.data)
        if (res.data.pair_id) setPasteTargetPairId(res.data.pair_id)
      }
      setSelectedInId(null)
      setSelectedOutId(null)
      setAnchorSide(null)
      setPairNote('')
      onSaved?.()
      const convertedCash = selectedInRow.payment_mode === 'cash' || selectedOutRow.payment_mode === 'cash'
      addToast?.(
        convertedCash
          ? '✅ Cross Pair mark ho gaya (Cash → Online auto-updated)! Agla pair select karein ya Step 2 par slips lagayein.'
          : '✅ Cross Pair mark ho gaya! Agla pair select karein ya Step 2 par slips lagayein.',
        'success'
      )
    } catch (err) {
      addToast?.(err.message || 'Cross pair mark nahi ho saka', 'error')
    } finally {
      setBusyKey('')
    }
  }

  // Step 2: Attach Slips to a Marked Cross Pair
  const handleAttachSlipsToPair = useCallback(async (pair, files) => {
    if (isClosed) {
      addToast?.('Date closed hai — pehle Reopen karein', 'warning')
      return
    }
    if (!pair || !files || files.length === 0) return
    setBusyKey(`pair-${pair.id}`)
    try {
      const hint = `${pair.in_entry?.display_label || 'IN'}_to_${pair.out_entry?.display_label || 'OUT'}`
      const addedUrls = await uploadFilesArray(files, hint)
      if (addedUrls.length === 0) {
        setBusyKey('')
        return
      }
      const nextPhotos = Array.from(new Set([...(pair.slip_photos || []), ...addedUrls]))
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'PUT',
        token,
        body: {
          slip_photos: nextPhotos,
          notes: pair.notes || ''
        }
      })
      if (res.data) {
        setData(res.data)
        // Auto-advance paste target to next pair that still needs a slip
        const nextMissing = (res.data.pairs || []).find((p) => (p.slip_photos || []).length === 0)
        if (nextMissing) setPasteTargetPairId(nextMissing.id)
      }
      onSaved?.()
      addToast?.(
        `✅ ${addedUrls.length} slip${addedUrls.length > 1 ? 's' : ''} attach aur Customer + Vendor dono ledgers par sync ho gayi!`,
        'success'
      )
    } catch (err) {
      addToast?.(err.message || 'Slip upload nahi ho saki', 'error')
    } finally {
      setBusyKey('')
    }
  }, [isClosed, uploadFilesArray, token, onSaved, addToast])

  const handleRemoveSingleSlip = async (pair, urlToRemove) => {
    if (isClosed) return
    const nextPhotos = (pair.slip_photos || []).filter((u) => u !== urlToRemove)
    setBusyKey(`pair-${pair.id}`)
    try {
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'PUT',
        token,
        body: {
          slip_photos: nextPhotos,
          notes: pair.notes || ''
        }
      })
      if (res.data) setData(res.data)
      onSaved?.()
      addToast?.('🗑️ Slip remove aur dono ledgers update ho gaye', 'info')
    } catch (err) {
      addToast?.(err.message || 'Slip remove nahi ho saki', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleToggleSlipMissing = async (pair, markMissing) => {
    if (isClosed) return
    setBusyKey(`pair-${pair.id}`)
    try {
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'PUT',
        token,
        body: {
          slip_missing: Boolean(markMissing),
          slip_missing_reason: markMissing ? (pair.slip_missing_reason || 'Slip missing in WhatsApp group') : ''
        }
      })
      if (res.data) setData(res.data)
      onSaved?.()
      addToast?.(
        markMissing
          ? '⚠️ Slip Missing in Group mark ho gayi — ab aap WhatsApp count confirm kar ke Day Close kar sakte hain!'
          : 'Slip Missing status hata diya gaya',
        markMissing ? 'warning' : 'info'
      )
    } catch (err) {
      addToast?.(err.message || 'Status update nahi ho saka', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const handleUnpair = async (pair) => {
    if (isClosed) return
    const revertHint = (pair.prev_in_mode === 'cash' || pair.prev_out_mode === 'cash')
      ? ' (Purana Cash mode bhi safely wapas aa jaye ga.)'
      : ''
    if (!window.confirm(`Kya aap "${pair.in_entry?.display_label}" ↔ "${pair.out_entry?.display_label}" ko unpair karna chahte hain?${revertHint}`)) {
      return
    }
    setBusyKey(`pair-${pair.id}`)
    try {
      const res = await wsFetch(`/daybook/cross-slips/pair/${pair.id}`, {
        method: 'DELETE',
        token
      })
      if (res.data) setData(res.data)
      if (pasteTargetPairId === pair.id) setPasteTargetPairId(null)
      onSaved?.()
      addToast?.('🔓 Cross pair unpair ho gaya aur entries wapas Side-by-Side list mein aa gayin', 'info')
    } catch (err) {
      addToast?.(err.message || 'Unpair nahi ho saka', 'error')
    } finally {
      setBusyKey('')
    }
  }

  // Global Ctrl+V / Cmd+V listener while on Step 2 (paste slip straight from WhatsApp Desktop/Web!)
  useEffect(() => {
    if (isClosed || step !== 2) return undefined
    const onPaste = (e) => {
      const items = e.clipboardData?.items
      if (!items || items.length === 0) return
      const pastedImages = []
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].type && items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile()
          if (f) pastedImages.push(f)
        }
      }
      if (pastedImages.length === 0) return
      e.preventDefault()

      let targetPair = pairs.find((p) => p.id === pasteTargetPairId)
      if (!targetPair) {
        targetPair = pairs.find((p) => (p.slip_photos || []).length === 0) || pairs[0] || null
      }
      if (!targetPair) {
        addToast?.('Pehle Step 1 mein Cross Pair mark karein, phir Step 2 par Ctrl+V se slip paste karein', 'warning')
        return
      }
      handleAttachSlipsToPair(targetPair, pastedImages)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [isClosed, step, pairs, pasteTargetPairId, handleAttachSlipsToPair, addToast])

  const triggerFilePicker = (pairId, useCamera = false) => {
    if (isClosed) return
    uploadPairIdRef.current = pairId
    const ref = useCamera ? cameraInputRef : fileInputRef
    if (ref.current) {
      ref.current.value = ''
      ref.current.click()
    }
  }

  const handleHiddenFileChange = (e) => {
    const files = e.target.files
    const pair = pairs.find((p) => p.id === uploadPairIdRef.current)
    if (!files || files.length === 0 || !pair) return
    handleAttachSlipsToPair(pair, files)
  }

  const handleReopen = async () => {
    if (!canReopen || reopening) return
    setReopening(true)
    try {
      if (onReopenDay) {
        const ok = await onReopenDay(selectedDate)
        if (ok !== false) await loadData(true)
      } else {
        await wsFetch('/day-close/reopen', { method: 'POST', token, body: { date: selectedDate } })
        addToast?.(`🔓 ${fmtDate(selectedDate)} reopen ho gaya hai`, 'success')
        onSaved?.()
        await loadData(true)
      }
    } catch (err) {
      addToast?.(err.message || 'Day reopen nahi ho saka', 'error')
    } finally {
      setReopening(false)
    }
  }

  const attachedCount = Number(check.attached_slip_count || 0)
  const missingCount = Number(check.missing_slip_count || 0)
  const pendingPairsCount = check.pending_pairs_count !== undefined
    ? Number(check.pending_pairs_count)
    : pairs.filter((p) => (p.slip_photos || []).length === 0 && !p.slip_missing).length
  const allPairsAccounted = pairs.length > 0 && pendingPairsCount === 0
  const parsedWaCount = waCountInput === '' ? null : Number(waCountInput)
  const isCountValidInt = parsedWaCount !== null && Number.isInteger(parsedWaCount) && parsedWaCount >= 0
  const isCountMatched = isCountValidInt && (
    parsedWaCount === attachedCount ||
    (missingCount > 0 && parsedWaCount === attachedCount + missingCount)
  )
  const canConfirmVerify = isCountMatched || (allPairsAccounted && waCountInput === '')

  const handleVerifyCount = async (useOverride = false) => {
    if (isClosed) return
    const effectiveWaCount = isCountValidInt ? parsedWaCount : (allPairsAccounted ? attachedCount : null)
    if (effectiveWaCount === null) {
      addToast?.('WhatsApp group ki total cross slips count enter karein (0 ya zyada)', 'warning')
      return
    }
    if (useOverride && overrideReason.trim().length < 3) {
      addToast?.('Super Admin Override ke liye kam az kam 3 characters ka reason likhein', 'warning')
      return
    }
    setVerifying(true)
    try {
      const res = await wsFetch('/daybook/cross-slips/verify-count', {
        method: 'POST',
        token,
        body: {
          entry_date: selectedDate,
          expected_wa_slip_count: effectiveWaCount,
          override_reason: useOverride ? overrideReason.trim() : ''
        }
      })
      if (res.data) setData(res.data)
      onSaved?.()
      onVerified?.(res.data)
      addToast?.(res.message || '✅ Cross Slips verified!', 'success')
    } catch (err) {
      addToast?.(err.message || 'Cross slips verify nahi ho sakein', 'error')
      await loadData(true)
    } finally {
      setVerifying(false)
    }
  }

  const statusMeta = check.status === 'verified'
    ? { label: `Verified (${check.attached_slip_count}/${check.expected_wa_slip_count})`, color: semGreen, bg: isDark ? 'rgba(76,195,138,0.14)' : 'rgba(22,163,74,0.1)' }
    : check.status === 'override'
      ? { label: `Override (${check.attached_slip_count}/${check.expected_wa_slip_count ?? '?'})`, color: semAmber, bg: isDark ? 'rgba(245,158,11,0.14)' : 'rgba(180,83,9,0.1)' }
      : check.status === 'mismatch'
        ? { label: `Mismatch (${check.attached_slip_count}/${check.expected_wa_slip_count})`, color: semRed, bg: isDark ? 'rgba(242,107,107,0.14)' : 'rgba(220,38,38,0.1)' }
        : { label: `Pending (${check.attached_slip_count} slips)`, color: semAmber, bg: isDark ? 'rgba(245,158,11,0.14)' : 'rgba(180,83,9,0.1)' }

  const btnStyle = (variant = 'default') => {
    const base = {
      height: isMobile ? 35 : 32,
      padding: isMobile ? '0 10px' : '0 11px',
      borderRadius: 8,
      fontSize: 12,
      fontWeight: 700,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      border: `1px solid ${borderCol}`,
      background: elevBg,
      color: inkPrimary
    }
    if (variant === 'primary') return { ...base, background: accentBlue, borderColor: accentBlue, color: '#ffffff' }
    if (variant === 'green') return { ...base, background: semGreen, borderColor: semGreen, color: '#ffffff' }
    if (variant === 'amber') return { ...base, background: semAmber, borderColor: semAmber, color: '#ffffff' }
    if (variant === 'danger') return { ...base, background: isDark ? 'rgba(242,107,107,0.14)' : '#fef2f2', borderColor: isDark ? 'rgba(242,107,107,0.35)' : '#fecaca', color: semRed }
    return base
  }

  const pairAmountDiff = selectedInRow && selectedOutRow
    ? Math.abs((Number(selectedInRow.amount) || 0) - (Number(selectedOutRow.amount) || 0))
    : 0
  const willConvertCash = Boolean(
    selectedInRow && selectedOutRow && (selectedInRow.payment_mode === 'cash' || selectedOutRow.payment_mode === 'cash')
  )

  const renderMatchRowCard = (item, side) => {
    const row = item.row || item
    const match = item.match || { score: 0, badge: '', tone: '' }
    const isInSide = side === 'in'
    const isSelected = isInSide
      ? Number(selectedInId) === Number(row.id)
      : Number(selectedOutId) === Number(row.id)
    const isBestMatch = !isSelected && match.tone === 'green'
    const isSameAmtHint = !isSelected && match.tone === 'amber'
    const isRefHint = !isSelected && match.tone === 'blue'
    const isCloseHint = !isSelected && match.tone === 'muted'
    const isCashMode = row.payment_mode === 'cash'

    const cardBorder = isSelected
      ? `2px solid ${accentBlue}`
      : isBestMatch
        ? `2px solid ${semGreen}`
        : isSameAmtHint
          ? `1.5px solid ${semAmber}`
          : isRefHint
            ? `1.5px solid ${accentBlue}`
            : `1px solid ${borderCol}`
    const cardLeftBorder = isSelected
      ? `4px solid ${accentBlue}`
      : isBestMatch
        ? `4px solid ${semGreen}`
        : isSameAmtHint
          ? `4px solid ${semAmber}`
          : isRefHint
            ? `4px solid ${accentBlue}`
            : `3px solid ${isInSide ? semGreen : semRed}`
    const cardBackground = isSelected
      ? (isDark ? 'rgba(96,165,250,0.16)' : '#eff6ff')
      : isBestMatch
        ? (isDark ? 'rgba(76,195,138,0.14)' : '#f0fdf4')
        : isSameAmtHint
          ? (isDark ? 'rgba(245,158,11,0.11)' : '#fffbeb')
          : isRefHint
            ? (isDark ? 'rgba(96,165,250,0.1)' : '#eff6ff')
            : cardBg

    return (
      <button
        key={row.id}
        type="button"
        disabled={isClosed}
        onClick={() => {
          if (isClosed) return
          if (isInSide) {
            const nextId = Number(selectedInId) === Number(row.id) ? null : Number(row.id)
            setSelectedInId(nextId)
            if (nextId && !selectedOutId) setAnchorSide('in')
            else if (!nextId && anchorSide === 'in') setAnchorSide(selectedOutId ? 'out' : null)
          } else {
            const nextId = Number(selectedOutId) === Number(row.id) ? null : Number(row.id)
            setSelectedOutId(nextId)
            if (nextId) setAnchorSide('out')
            else if (anchorSide === 'out') setAnchorSide(selectedInId ? 'in' : null)
          }
        }}
        style={{
          width: '100%',
          textAlign: 'left',
          padding: isMobile ? '8px 8px' : '9px 11px',
          borderRadius: 9,
          background: cardBackground,
          border: cardBorder,
          borderLeft: cardLeftBorder,
          color: inkPrimary,
          cursor: isClosed ? 'default' : 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          transition: 'border-color 0.12s ease, background 0.12s ease'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
          <div style={{
            fontSize: isMobile ? 11.5 : 12.5,
            fontWeight: 800,
            lineHeight: 1.25,
            minWidth: 0,
            wordBreak: 'break-word'
          }}>
            {row.display_label}
          </div>
          <div style={{
            fontSize: isMobile ? 11.5 : 13,
            fontWeight: 800,
            fontFamily: fontMono,
            color: isInSide ? semGreen : semRed,
            flexShrink: 0
          }}>
            {fmtRs(row.amount)}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span style={{
            fontSize: 9.5,
            fontWeight: 800,
            padding: '1px 5px',
            borderRadius: 4,
            background: isCashMode
              ? (isDark ? 'rgba(161,161,166,0.16)' : '#e2e8f0')
              : (isDark ? 'rgba(96,165,250,0.18)' : '#dbeafe'),
            color: isCashMode ? inkSecondary : accentBlue,
            textTransform: 'uppercase'
          }}>
            {row.payment_mode || 'cash'}
          </span>
          {row.is_cash_bill_ref && (
            <span style={{ fontSize: 9.5, fontWeight: 700, color: semAmber }}>Bill #</span>
          )}
          {row.reference_no && (
            <span style={{ fontSize: 10.5, fontFamily: fontMono, fontWeight: 700, color: accentBlue }}>
              Ref: {row.reference_no}
            </span>
          )}
          {!isSelected && match.badge && (
            <span style={{
              marginLeft: 'auto',
              fontSize: 9.5,
              fontWeight: 800,
              padding: '1px 6px',
              borderRadius: 4,
              background: isBestMatch
                ? `${semGreen}26`
                : isSameAmtHint
                  ? `${semAmber}24`
                  : isRefHint
                    ? `${accentBlue}22`
                    : elevBg,
              color: isBestMatch
                ? semGreen
                : isSameAmtHint
                  ? semAmber
                  : isRefHint
                    ? accentBlue
                    : inkSecondary
            }}>
              {match.badge}
            </span>
          )}
        </div>

        {row.party_name && row.description && row.description !== row.reference_no && (
          <div style={{ fontSize: 10.5, color: inkMuted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {row.description}
          </div>
        )}
      </button>
    )
  }

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.() }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: isMobile ? 'flex-end' : 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : 14
      }}
    >
      {/* Hidden multi-file & mobile camera inputs for Step 2 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={handleHiddenFileChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={handleHiddenFileChange}
      />

      <div
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : 1080,
          height: isMobile ? '95dvh' : '90vh',
          maxHeight: isMobile ? '95dvh' : '92vh',
          background: cardBg,
          color: inkPrimary,
          borderRadius: isMobile ? '16px 16px 0 0' : 14,
          border: `1px solid ${borderCol}`,
          boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: isMobile ? '12px 12px 10px' : '13px 18px',
            borderBottom: `1px solid ${borderCol}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <UiIcon name="link" size={17} color={accentBlue} />
              <span style={{ fontSize: isMobile ? 14.5 : 16.5, fontWeight: 800 }}>
                Cross Slips Verification
              </span>
              <span style={{
                fontSize: 11.5, fontWeight: 700, fontFamily: fontMono,
                padding: '2px 7px', borderRadius: 6,
                background: elevBg, border: `1px solid ${borderCol}`, color: inkSecondary
              }}>
                {fmtDate(selectedDate)}
              </span>
              <span style={{
                fontSize: 11, fontWeight: 800,
                padding: '2px 8px', borderRadius: 999,
                background: statusMeta.bg, color: statusMeta.color,
                border: `1px solid ${statusMeta.color}44`
              }}>
                {statusMeta.label}
              </span>
            </div>
          </div>

          <button type="button" onClick={onClose} style={{ ...btnStyle('default'), width: 32, padding: 0 }} title="Close">
            <UiIcon name="x" size={16} />
          </button>
        </div>

        {/* 2-Step Switcher Bar */}
        <div style={{
          padding: isMobile ? '8px 10px' : '9px 18px',
          background: surfaceBg,
          borderBottom: `1px solid ${borderCol}`,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 8
        }}>
          <button
            type="button"
            onClick={() => setStep(1)}
            style={{
              height: isMobile ? 38 : 36,
              padding: '0 10px',
              borderRadius: 9,
              border: step === 1 ? `1.5px solid ${accentBlue}` : `1px solid ${borderCol}`,
              background: step === 1 ? (isDark ? 'rgba(96,165,250,0.16)' : '#eff6ff') : cardBg,
              color: step === 1 ? accentBlue : inkSecondary,
              fontSize: isMobile ? 11.5 : 12.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6
            }}
          >
            <span>1. Match Cross (IN | OUT)</span>
            <span style={{
              fontSize: 10.5, fontFamily: fontMono,
              padding: '1px 6px', borderRadius: 99,
              background: elevBg, color: inkPrimary
            }}>
              {unpairedIn.length}/{unpairedOut.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setStep(2)}
            style={{
              height: isMobile ? 38 : 36,
              padding: '0 10px',
              borderRadius: 9,
              border: step === 2 ? `1.5px solid ${semGreen}` : `1px solid ${borderCol}`,
              background: step === 2 ? (isDark ? 'rgba(76,195,138,0.15)' : '#f0fdf4') : cardBg,
              color: step === 2 ? semGreen : inkSecondary,
              fontSize: isMobile ? 11.5 : 12.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6
            }}
          >
            <span>2. Upload Slips &amp; WA Count</span>
            <span style={{
              fontSize: 10.5, fontFamily: fontMono,
              padding: '1px 6px', borderRadius: 99,
              background: elevBg, color: inkPrimary
            }}>
              {pairs.length} Pairs • {check.attached_slip_count || 0} Slips
            </span>
          </button>
        </div>

        {/* Optional Gate Prompt Banner */}
        {promptBanner && (
          <div style={{
            padding: '8px 16px',
            background: isDark ? 'rgba(245,158,11,0.14)' : '#fffbeb',
            borderBottom: `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fde68a'}`,
            color: isDark ? '#fcd34d' : '#92400e',
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}>
            <UiIcon name="alert" size={15} />
            <span>{promptBanner}</span>
          </div>
        )}

        {/* Closed Date Banner + Inline Reopen */}
        {isClosed && (
          <div style={{
            padding: '9px 16px',
            background: isDark ? 'rgba(239,68,68,0.12)' : '#fef2f2',
            borderBottom: `1px solid ${isDark ? 'rgba(239,68,68,0.3)' : '#fecaca'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: semRed }}>
              <UiIcon name="lock" size={14} />
              <span>Yeh date CLOSED hai — View Mode active hai. Cross mark ya slip edit karne ke liye Reopen karein.</span>
            </div>
            {canReopen && (
              <button type="button" disabled={reopening} onClick={handleReopen} style={btnStyle('amber')}>
                <UiIcon name="unlock" size={13} />
                {reopening ? 'Reopening...' : 'Reopen Day to Edit Slips'}
              </button>
            )}
          </div>
        )}

        {/* ═══════════════ BODY: STEP 1 (SIDE-BY-SIDE MANUAL MATCH) OR STEP 2 (SLIPS & WA COUNT) ═══════════════ */}
        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: inkMuted, fontSize: 13 }}>
            Day Book entries load ho rahi hain...
          </div>
        ) : step === 1 ? (
          /* ─── STEP 1: SIDE-BY-SIDE ALL IN | ALL OUT MANUAL MATCHING ─── */
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: surfaceBg }}>
            {/* Helper bar */}
            <div style={{
              padding: isMobile ? '7px 10px' : '8px 16px',
              borderBottom: `1px solid ${borderCol}`,
              fontSize: 11.5,
              color: inkSecondary,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap'
            }}>
              <span>
                <strong>Manual Match (OUT → IN):</strong> Right se <strong>OUT</strong> entry click karein — sabse qareebi &amp; matching <strong>IN</strong> entries khud top par sort ho kar aa jayengi!
              </span>
              {pairs.length > 0 && (
                <span style={{ fontWeight: 800, color: semGreen, fontFamily: fontMono }}>
                  ✓ {pairs.length} Cross Marked
                </span>
              )}
            </div>

            {/* Side-by-Side 2 Columns (Desktop AND Mobile!) */}
            <div style={{
              flex: 1,
              minHeight: 0,
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: isMobile ? 6 : 12,
              padding: isMobile ? '8px 6px' : '10px 16px',
              overflow: 'hidden'
            }}>
              {/* LEFT COLUMN: ALL IN ENTRIES */}
              <div style={{
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                background: cardBg,
                border: `1px solid ${borderCol}`,
                borderRadius: 10,
                overflow: 'hidden'
              }}>
                <div style={{
                  padding: isMobile ? '7px 8px' : '8px 10px',
                  borderBottom: `1px solid ${borderCol}`,
                  background: isDark ? 'rgba(76,195,138,0.08)' : '#f0fdf4',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: isMobile ? 11.5 : 12.5, fontWeight: 800, color: semGreen }}>
                        IN • Customer / Bill ({filteredIn.length})
                      </span>
                      {effectiveAnchorSide === 'out' && selectedOutRow && (
                        <span style={{
                          fontSize: 10, fontWeight: 800, padding: '1px 6px', borderRadius: 99,
                          background: `${semGreen}22`, color: semGreen
                        }}>
                          ↑ Sorted for {selectedOutRow.display_label.slice(0, 16)} ({fmtRs(selectedOutRow.amount)})
                        </span>
                      )}
                    </div>
                    {selectedInRow && (
                      <button
                        type="button"
                        onClick={() => setSelectedInId(null)}
                        style={{ border: 'none', background: 'transparent', color: accentBlue, fontSize: 10.5, fontWeight: 800, cursor: 'pointer', padding: 0 }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    type="search"
                    value={inSearch}
                    onChange={(e) => setInSearch(e.target.value)}
                    placeholder={isMobile ? 'Search IN / Amt...' : 'Search IN party, Bill #, Ref, Amount...'}
                    style={{
                      width: '100%',
                      height: 30,
                      borderRadius: 7,
                      border: `1px solid ${borderCol}`,
                      background: cardBg,
                      color: inkPrimary,
                      padding: '0 8px',
                      fontSize: 11.5
                    }}
                  />
                </div>
                <div
                  ref={inListRef}
                  style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: isMobile ? 6 : 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}>
                  {filteredIn.length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: inkMuted }}>
                      {unpairedIn.length === 0 ? 'Tamam IN entries match ho chuki hain ya koi IN entry nahi.' : 'Search se koi IN entry nahi mili.'}
                    </div>
                  ) : (
                    filteredIn.map((item) => renderMatchRowCard(item, 'in'))
                  )}
                </div>
              </div>

              {/* RIGHT COLUMN: ALL OUT ENTRIES */}
              <div style={{
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                background: cardBg,
                border: `1px solid ${borderCol}`,
                borderRadius: 10,
                overflow: 'hidden'
              }}>
                <div style={{
                  padding: isMobile ? '7px 8px' : '8px 10px',
                  borderBottom: `1px solid ${borderCol}`,
                  background: isDark ? 'rgba(242,107,107,0.08)' : '#fef2f2',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: isMobile ? 11.5 : 12.5, fontWeight: 800, color: semRed }}>
                        OUT • Vendor / Paid ({filteredOut.length})
                      </span>
                      {effectiveAnchorSide === 'in' && selectedInRow && (
                        <span style={{
                          fontSize: 10, fontWeight: 800, padding: '1px 6px', borderRadius: 99,
                          background: `${semRed}20`, color: semRed
                        }}>
                          ↑ Sorted for {selectedInRow.display_label.slice(0, 16)} ({fmtRs(selectedInRow.amount)})
                        </span>
                      )}
                    </div>
                    {selectedOutRow && (
                      <button
                        type="button"
                        onClick={() => { setSelectedOutId(null); if (anchorSide === 'out') setAnchorSide(selectedInId ? 'in' : null) }}
                        style={{ border: 'none', background: 'transparent', color: accentBlue, fontSize: 10.5, fontWeight: 800, cursor: 'pointer', padding: 0 }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    type="search"
                    value={outSearch}
                    onChange={(e) => setOutSearch(e.target.value)}
                    placeholder={isMobile ? 'Search OUT / Amt...' : 'Search OUT vendor, Ref, Amount...'}
                    style={{
                      width: '100%',
                      height: 30,
                      borderRadius: 7,
                      border: `1px solid ${borderCol}`,
                      background: cardBg,
                      color: inkPrimary,
                      padding: '0 8px',
                      fontSize: 11.5
                    }}
                  />
                </div>
                <div
                  ref={outListRef}
                  style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: isMobile ? 6 : 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}>
                  {filteredOut.length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: inkMuted }}>
                      {unpairedOut.length === 0 ? 'Tamam OUT entries match ho chuki hain ya koi OUT entry nahi.' : 'Search se koi OUT entry nahi mili.'}
                    </div>
                  ) : (
                    filteredOut.map((item) => renderMatchRowCard(item, 'out'))
                  )}
                </div>
              </div>
            </div>

            {/* Step 1 Sticky Confirmation Bar (when 1 IN + 1 OUT selected) OR Marked Tray + Next Button */}
            <div style={{
              borderTop: `1px solid ${borderCol}`,
              background: cardBg,
              padding: isMobile ? '10px 10px 14px' : '11px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}>
              {selectedInRow && selectedOutRow && !isClosed ? (
                <div style={{
                  padding: isMobile ? '9px 10px' : '10px 12px',
                  borderRadius: 10,
                  background: isDark ? 'rgba(96,165,250,0.12)' : '#eff6ff',
                  border: `1.5px solid ${accentBlue}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: isMobile ? 12 : 13, fontWeight: 800 }}>
                      <span style={{ color: semGreen }}>{selectedInRow.display_label} ({fmtRs(selectedInRow.amount)})</span>
                      <span style={{ color: accentBlue }}>→</span>
                      <span style={{ color: semRed }}>{selectedOutRow.display_label} ({fmtRs(selectedOutRow.amount)})</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {willConvertCash && (
                        <span style={{
                          fontSize: 10.5, fontWeight: 800, padding: '2px 7px', borderRadius: 6,
                          background: isDark ? 'rgba(96,165,250,0.2)' : '#dbeafe', color: accentBlue
                        }}>
                          Cash → Online (Cross)
                        </span>
                      )}
                      {pairAmountDiff > 1 && (
                        <span style={{
                          fontSize: 10.5, fontWeight: 800, padding: '2px 7px', borderRadius: 6,
                          background: `${semAmber}24`, color: semAmber
                        }}>
                          ⚠️ Amt Diff: {fmtRs(pairAmountDiff)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      value={pairNote}
                      onChange={(e) => setPairNote(e.target.value)}
                      placeholder="Optional note (e.g. 2 slips split)"
                      style={{
                        flex: '1 1 160px',
                        height: 32,
                        borderRadius: 7,
                        border: `1px solid ${borderCol}`,
                        background: cardBg,
                        color: inkPrimary,
                        padding: '0 9px',
                        fontSize: 12
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => { setSelectedInId(null); setSelectedOutId(null); setPairNote('') }}
                      style={btnStyle('default')}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === 'confirm-pair'}
                      onClick={handleConfirmManualCross}
                      style={btnStyle('green')}
                    >
                      <UiIcon name="check" size={14} />
                      {busyKey === 'confirm-pair' ? 'Marking...' : 'Confirm & Mark as Cross'}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{
                  display: 'flex',
                  alignItems: isMobile ? 'stretch' : 'center',
                  justifyContent: 'space-between',
                  flexDirection: isMobile ? 'column' : 'row',
                  gap: 8
                }}>
                  {/* Compact Marked Cross Pairs Strip */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
                    {pairs.length === 0 ? (
                      <span style={{ fontSize: 12, color: inkMuted }}>
                        {selectedInRow
                          ? `Selected IN: ${selectedInRow.display_label} (${fmtRs(selectedInRow.amount)}) — ab Right se OUT entry click karein.`
                          : selectedOutRow
                            ? `Selected OUT: ${selectedOutRow.display_label} (${fmtRs(selectedOutRow.amount)}) — ab Left se IN entry click karein.`
                            : 'Abhi koi Cross pair mark nahi hua — Left IN + Right OUT click kar ke match karein.'}
                      </span>
                    ) : (
                      <>
                        <span style={{ fontSize: 11.5, fontWeight: 800, color: semGreen }}>Marked ({pairs.length}):</span>
                        {pairs.map((p) => (
                          <span
                            key={p.id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '3px 7px',
                              borderRadius: 99,
                              fontSize: 11,
                              fontWeight: 700,
                              background: elevBg,
                              border: `1px solid ${borderCol}`,
                              color: inkPrimary
                            }}
                          >
                            <span>{p.in_entry?.display_label?.slice(0, 14)} → {p.out_entry?.display_label?.slice(0, 14)} ({fmtRs(p.in_entry?.amount)})</span>
                            {!isClosed && (
                              <button
                                type="button"
                                onClick={() => handleUnpair(p)}
                                title="Unpair"
                                style={{ border: 'none', background: 'transparent', color: semRed, fontWeight: 900, cursor: 'pointer', padding: 0, lineHeight: 1 }}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ))}
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    style={{ ...btnStyle(pairs.length > 0 ? 'primary' : 'default'), flexShrink: 0 }}
                  >
                    <span>
                      {pairs.length > 0
                        ? `Next: Upload Cross Slips (${pairs.length})`
                        : '0 Cross Today? Go to Step 2'}
                    </span>
                    <UiIcon name="arrowRight" size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* ─── STEP 2: UPLOAD PAYMENT SLIPS FOR MARKED CROSS PAIRS & VERIFY WA COUNT ─── */
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: surfaceBg }}>
            <div style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: isMobile ? 10 : 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {!isClosed && (
                    <button type="button" onClick={() => setStep(1)} style={btnStyle('default')}>
                      <UiIcon name="arrowLeft" size={13} />
                      Back to Step 1 (Match More)
                    </button>
                  )}
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: inkPrimary }}>
                    Marked Cross Pairs ({pairs.length})
                  </span>
                </div>
                {!isMobile && !isClosed && pairs.length > 0 && (
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: accentBlue }}>
                    Tip: Kisi bhi pair par click karein aur WhatsApp se direct Ctrl+V paste karein!
                  </span>
                )}
              </div>

              {pairs.length === 0 ? (
                <div style={{
                  padding: '28px 18px',
                  borderRadius: 12,
                  background: cardBg,
                  border: `1px dashed ${borderCol}`,
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10
                }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: inkPrimary }}>
                    Koi Cross Pair mark nahi hua.
                  </div>
                  <div style={{ fontSize: 12, color: inkMuted, maxWidth: 460 }}>
                    Agar aaj koi Cross payment hui thi to Step 1 mein ja kar manually match karein. Agar aaj WhatsApp group mein 0 Cross slips thin, to neeche <strong>&ldquo;0 Slips Today&rdquo;</strong> click kar ke confirm kar dein.
                  </div>
                  {!isClosed && (
                    <button type="button" onClick={() => setStep(1)} style={btnStyle('primary')}>
                      <UiIcon name="arrowLeft" size={13} />
                      Step 1: Match Cross Entries (IN | OUT)
                    </button>
                  )}
                </div>
              ) : (
                pairs.map((pair, idx) => {
                  const isPasteActive = !isClosed && Number(pasteTargetPairId) === Number(pair.id)
                  const isHover = Number(dragHoverPairId) === Number(pair.id)
                  const isBusy = busyKey === `pair-${pair.id}`
                  const slipList = pair.slip_photos || []

                  return (
                    <div
                      key={pair.id}
                      onClick={() => { if (!isClosed) setPasteTargetPairId(pair.id) }}
                      onDragOver={(e) => { if (!isClosed) { e.preventDefault(); setDragHoverPairId(pair.id) } }}
                      onDragLeave={() => setDragHoverPairId(null)}
                      onDrop={(e) => {
                        e.preventDefault()
                        setDragHoverPairId(null)
                        if (!isClosed && e.dataTransfer?.files?.length) {
                          handleAttachSlipsToPair(pair, e.dataTransfer.files)
                        }
                      }}
                      style={{
                        padding: isMobile ? 12 : 14,
                        borderRadius: 11,
                        background: cardBg,
                        border: isHover
                          ? `2px dashed ${accentBlue}`
                          : isPasteActive
                            ? `2px solid ${accentBlue}`
                            : `1px solid ${slipList.length > 0 ? `${semGreen}55` : borderCol}`,
                        cursor: isClosed ? 'default' : 'pointer'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                          <span style={{
                            fontSize: 11, fontWeight: 800, fontFamily: fontMono,
                            padding: '2px 7px', borderRadius: 6, background: elevBg, color: inkSecondary
                          }}>
                            #{idx + 1}
                          </span>
                          <span style={{ fontSize: 13.5, fontWeight: 800, color: semGreen }}>
                            {pair.in_entry?.display_label}
                          </span>
                          <span style={{ color: accentBlue, fontWeight: 900 }}>→</span>
                          <span style={{ fontSize: 13.5, fontWeight: 800, color: semRed }}>
                            {pair.out_entry?.display_label}
                          </span>
                          <span style={{ fontSize: 13, fontWeight: 800, fontFamily: fontMono, color: inkPrimary }}>
                            {fmtRs(pair.in_entry?.amount || pair.out_entry?.amount)}
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{
                            fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
                            background: slipList.length > 0
                              ? `${semGreen}1f`
                              : pair.slip_missing
                                ? `${semRed}1f`
                                : `${semAmber}1f`,
                            color: slipList.length > 0
                              ? semGreen
                              : pair.slip_missing
                                ? semRed
                                : semAmber
                          }}>
                            {slipList.length > 0
                              ? `${slipList.length} Slip${slipList.length > 1 ? 's' : ''} Synced`
                              : pair.slip_missing
                                ? '⚠️ Slip Missing in WA'
                                : 'Slip Pending'}
                          </span>
                          {!isClosed && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => { e.stopPropagation(); handleUnpair(pair) }}
                              style={{ ...btnStyle('danger'), height: 26, padding: '0 8px', fontSize: 11 }}
                              title="Unpair (reverts to original Cash/Online mode)"
                            >
                              Unpair
                            </button>
                          )}
                        </div>
                      </div>

                      <div style={{ fontSize: 11, color: inkMuted, marginBottom: 9, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <span>IN: {pair.in_entry?.is_cash_bill_ref ? 'Cash Bill #' : 'Customer Ledger'}{pair.in_entry?.reference_no ? ` (${pair.in_entry.reference_no})` : ''}</span>
                        <span>OUT: Vendor Ledger{pair.out_entry?.reference_no ? ` (${pair.out_entry.reference_no})` : ''}</span>
                        {pair.notes && <span>Note: {pair.notes}</span>}
                        {!isMobile && isPasteActive && (
                          <span style={{ color: accentBlue, fontWeight: 700 }}>• Active for Ctrl+V Paste</span>
                        )}
                      </div>

                      {/* Multi-Slip Thumbnails + Upload Controls */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {slipList.map((url, sIdx) => (
                          <div
                            key={`${pair.id}-${sIdx}`}
                            style={{
                              position: 'relative',
                              width: 66,
                              height: 66,
                              borderRadius: 8,
                              overflow: 'hidden',
                              border: `1px solid ${borderCol}`,
                              background: elevBg,
                              flexShrink: 0
                            }}
                          >
                            <img
                              src={url}
                              alt={`Slip ${sIdx + 1}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                onPreviewPhoto?.(
                                  url,
                                  `Cross Slip (${sIdx + 1}/${slipList.length}) • ${pair.in_entry?.display_label} → ${pair.out_entry?.display_label}`,
                                  slipList
                                )
                              }}
                              style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'zoom-in', display: 'block' }}
                            />
                            <span style={{
                              position: 'absolute', left: 3, bottom: 3,
                              fontSize: 9.5, fontWeight: 800, fontFamily: fontMono,
                              background: 'rgba(15,23,42,0.78)', color: '#fff',
                              padding: '1px 4px', borderRadius: 4
                            }}>
                              {sIdx + 1}/{slipList.length}
                            </span>
                            {!isClosed && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => { e.stopPropagation(); handleRemoveSingleSlip(pair, url) }}
                                title="Remove this slip"
                                style={{
                                  position: 'absolute', top: 3, right: 3,
                                  width: 18, height: 18, borderRadius: 999,
                                  border: 'none', background: 'rgba(220,38,38,0.9)', color: '#fff',
                                  fontSize: 11, fontWeight: 800, cursor: 'pointer',
                                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0
                                }}
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}

                        {!isClosed && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {isMobile && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => { e.stopPropagation(); triggerFilePicker(pair.id, true) }}
                                style={btnStyle('default')}
                              >
                                <UiIcon name="camera" size={14} />
                                Camera
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => { e.stopPropagation(); triggerFilePicker(pair.id, false) }}
                              style={btnStyle(slipList.length === 0 && !pair.slip_missing ? 'primary' : 'default')}
                            >
                              <UiIcon name="upload" size={14} />
                              {isBusy ? 'Syncing...' : (slipList.length === 0 ? (isMobile ? 'Gallery' : 'Attach Slip(s)') : '+ Add Split Slip')}
                            </button>
                            {slipList.length === 0 && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => { e.stopPropagation(); handleToggleSlipMissing(pair, !pair.slip_missing) }}
                                style={pair.slip_missing
                                  ? { ...btnStyle('default'), color: semAmber, borderColor: `${semAmber}66` }
                                  : { ...btnStyle('danger'), background: isDark ? 'rgba(245,158,11,0.14)' : '#fffbeb', borderColor: isDark ? 'rgba(245,158,11,0.45)' : '#fcd34d', color: semAmber }}
                                title={pair.slip_missing ? 'Slip Missing status hatayein' : 'Agar yeh slip WhatsApp group mein missing hai to mark karein taake Day Close ho sake'}
                              >
                                <UiIcon name="alert" size={13} />
                                {pair.slip_missing ? 'Undo Missing' : 'Slip Missing in Group'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {pair.slip_missing && slipList.length === 0 && (
                        <div style={{ marginTop: 7, fontSize: 11.5, fontWeight: 600, color: semAmber }}>
                          ⚠️ Marked Missing ({pair.slip_missing_reason || 'Slip missing in WhatsApp group'}) — jab slip aa jaye to baad mein bhi attach kar sakte hain.
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            {/* Sticky Step 2 Footer: WhatsApp Group Slip Count Verification */}
            <div
              style={{
                padding: isMobile ? '11px 12px 15px' : '13px 18px',
                borderTop: `1px solid ${borderCol}`,
                background: cardBg,
                display: 'flex',
                flexDirection: 'column',
                gap: 9
              }}
            >
              <div style={{
                display: 'flex',
                alignItems: isMobile ? 'stretch' : 'center',
                justifyContent: 'space-between',
                flexDirection: isMobile ? 'column' : 'row',
                gap: 10
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label style={{ fontSize: 12.5, fontWeight: 800, color: inkPrimary }}>
                    WhatsApp Group Cross Slips Count:
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    disabled={isClosed}
                    value={waCountInput}
                    onChange={(e) => setWaCountInput(e.target.value)}
                    placeholder="0, 5, 7..."
                    style={{
                      width: 86,
                      height: 35,
                      borderRadius: 8,
                      border: `1.5px solid ${isCountMatched ? semGreen : (isCountValidInt ? semRed : borderCol)}`,
                      background: elevBg,
                      color: inkPrimary,
                      fontSize: 14,
                      fontWeight: 800,
                      fontFamily: fontMono,
                      textAlign: 'center',
                      padding: '0 8px'
                    }}
                  />
                  {!isClosed && (
                    <button
                      type="button"
                      onClick={() => setWaCountInput(String(attachedCount))}
                      style={{ ...btnStyle('default'), height: 32, fontSize: 11.5 }}
                      title={attachedCount === 0 ? '0 slips confirm karein' : `WhatsApp group mein ${attachedCount} slips thin — quick fill karein`}
                    >
                      {attachedCount === 0 ? '0 Slips Today' : `Set = ${attachedCount}`}
                    </button>
                  )}
                  <span style={{
                    fontSize: 12,
                    fontWeight: 800,
                    fontFamily: fontMono,
                    padding: '4px 9px',
                    borderRadius: 8,
                    background: canConfirmVerify
                      ? `${semGreen}1f`
                      : isCountValidInt
                        ? `${semRed}1f`
                        : elevBg,
                    color: canConfirmVerify ? semGreen : (isCountValidInt ? semRed : inkSecondary)
                  }}>
                    Attached: {attachedCount}
                    {missingCount > 0 ? ` • Missing: ${missingCount}` : ''}
                    {pendingPairsCount > 0 ? ` • Pending: ${pendingPairsCount}` : ''}
                    {isCountValidInt
                      ? (isCountMatched ? ' • MATCH ✓' : ` • Farq: ${Math.abs(parsedWaCount - attachedCount)}`)
                      : (allPairsAccounted ? ' • Ready ✓' : '')}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: isMobile ? 'stretch' : 'flex-end' }}>
                  {isSuperAdmin && !isClosed && isCountValidInt && !isCountMatched && (
                    <button
                      type="button"
                      onClick={() => setShowOverride((v) => !v)}
                      style={{ ...btnStyle('default'), color: semAmber, borderColor: `${semAmber}66` }}
                    >
                      {showOverride ? 'Cancel Override' : 'Super Admin Override'}
                    </button>
                  )}

                  {!isClosed && (
                    <button
                      type="button"
                      disabled={verifying || (!canConfirmVerify && !showOverride)}
                      onClick={() => handleVerifyCount(false)}
                      style={{
                        ...btnStyle('green'),
                        flex: isMobile ? 1 : 'none',
                        opacity: (verifying || !canConfirmVerify) ? 0.55 : 1,
                        cursor: (verifying || !canConfirmVerify) ? 'not-allowed' : 'pointer'
                      }}
                    >
                      <UiIcon name="check" size={14} />
                      {verifying ? 'Verifying...' : 'Confirm & Verify Cross Slips'}
                    </button>
                  )}
                </div>
              </div>

              {isSuperAdmin && !isClosed && showOverride && !isCountMatched && (
                <div style={{
                  padding: '9px 11px',
                  borderRadius: 9,
                  background: isDark ? 'rgba(245,158,11,0.12)' : '#fffbeb',
                  border: `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fcd34d'}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap'
                }}>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Override Reason likhein (e.g. 1 slip kal vendor bhejega)..."
                    style={{
                      flex: '1 1 220px',
                      height: 34,
                      borderRadius: 7,
                      border: `1px solid ${borderCol}`,
                      background: cardBg,
                      color: inkPrimary,
                      padding: '0 10px',
                      fontSize: 12.5
                    }}
                  />
                  <button
                    type="button"
                    disabled={verifying || overrideReason.trim().length < 3}
                    onClick={() => handleVerifyCount(true)}
                    style={btnStyle('amber')}
                  >
                    {verifying ? 'Saving...' : 'Approve with Override'}
                  </button>
                </div>
              )}

              {check.is_override && check.override_reason && (
                <div style={{ fontSize: 11.5, color: semAmber, fontWeight: 600 }}>
                  Active Override by {check.verified_by || 'Super Admin'}: &ldquo;{check.override_reason}&rdquo;
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
