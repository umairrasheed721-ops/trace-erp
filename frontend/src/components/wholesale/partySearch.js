// Unified Advanced Party & Wholesale Search Engine
// Supports: Diacritic/Urdu-safe normalization, Roman-Urdu phonetics, Pakistani city codes,
// typo tolerance (Damerau-Levenshtein), acronym/initials, space-stripped compact matching,
// learned AI aliases, normalized PK phone digits, relevance ranking, and match highlighting.

const RECENT_PARTIES_KEY = 'trace_ws_recent_parties_v1'
const MAX_RECENT_PARTIES = 6

// Roman-Urdu & Pakistani wholesale spelling canonicalization
const WORD_CANONICAL_MAP = {
  // Names
  muhammad: 'muhammad', mohammad: 'muhammad', mohammed: 'muhammad', muhamad: 'muhammad',
  mohamad: 'muhammad', mohd: 'muhammad', mhd: 'muhammad', md: 'muhammad',
  ahmed: 'ahmad', ahmad: 'ahmad', ahammad: 'ahmad',
  umer: 'umar', umar: 'umar', omar: 'umar',
  noman: 'numan', numan: 'numan', nauman: 'numan',
  rehman: 'rehman', rahman: 'rehman', rahmaan: 'rehman',
  hassan: 'hasan', hasan: 'hasan',
  hussain: 'husain', husain: 'husain', hosain: 'husain', hossain: 'husain',
  zeeshan: 'zishan', zeshan: 'zishan', zishan: 'zishan',
  yousaf: 'yusuf', yousuf: 'yusuf', yousif: 'yusuf', yusuf: 'yusuf', yusaf: 'yusuf',
  rafiq: 'rafiq', rafique: 'rafiq', rafeeq: 'rafiq',
  shafiq: 'shafiq', shafique: 'shafiq', shafeeq: 'shafiq',
  tariq: 'tariq', tarique: 'tariq', tareeq: 'tariq',
  ashfaq: 'ashfaq', ishfaq: 'ashfaq', ashfaque: 'ashfaq',
  awais: 'awais', owais: 'awais', uwais: 'awais',
  usman: 'usman', osman: 'usman', uthman: 'usman',
  imran: 'imran', emran: 'imran',
  faizan: 'faizan', fizan: 'faizan',
  hamza: 'hamza', hamzah: 'hamza',
  bilal: 'bilal', belal: 'bilal',
  kamran: 'kamran', qamran: 'kamran',
  salman: 'salman', sulman: 'salman',
  suleman: 'sulaiman', sulaiman: 'sulaiman', saleman: 'sulaiman',
  irfan: 'irfan', erfan: 'irfan', arfan: 'irfan',
  adnan: 'adnan', ednan: 'adnan',
  rizwan: 'rizwan', rezwan: 'rizwan',
  waqas: 'waqas', wakas: 'waqas',
  waqar: 'waqar', wakar: 'waqar',
  shahid: 'shahid', shahd: 'shahid',
  zahid: 'zahid', zahd: 'zahid',
  khalid: 'khalid', khald: 'khalid',
  naseer: 'nasir', nasir: 'nasir', nazeer: 'nasir', nazir: 'nasir',
  naeem: 'naeem', naim: 'naeem', nayim: 'naeem',
  nabeel: 'nabil', nabil: 'nabil',
  naveed: 'navid', navid: 'navid',
  saeed: 'said', said: 'said', saeedullah: 'said',
  nadeem: 'nadim', nadim: 'nadim',
  waseem: 'wasim', wasim: 'wasim',
  kaleem: 'kalim', kalim: 'kalim',
  saleem: 'salim', salim: 'salim',
  javed: 'javid', javaid: 'javid', javid: 'javid',
  pervez: 'parvez', parvez: 'parvez', pervaiz: 'parvez', parvaiz: 'parvez',
  nofel: 'nofel', noufel: 'nofel', naufal: 'nofel', nofal: 'nofel',
  sheikh: 'sheikh', shaikh: 'sheikh', sh: 'sheikh',
  chaudhry: 'chaudry', chaudry: 'chaudry', choudhry: 'chaudry', chaudhries: 'chaudry', ch: 'chaudry',
  siddiqui: 'sidiqi', siddique: 'sidiqi', sidiqi: 'sidiqi', siddiqi: 'sidiqi',
  farooq: 'faruq', farooque: 'faruq', faruk: 'faruq', faruq: 'faruq',
  tawakkal: 'tawakal', twakal: 'tawakal', tawakal: 'tawakal',
  malik: 'malik', malek: 'malik',
  mian: 'mian', miyan: 'mian',
  raja: 'raja', rajah: 'raja',
  rana: 'rana', ranah: 'rana',
  haji: 'haji', hajji: 'haji',
  moulvi: 'molvi', molvi: 'molvi',
  // Titles & Wholesale Shop Terms
  sb: 'sahib', sahib: 'sahib', sahab: 'sahib', shb: 'sahib',
  jee: 'ji', ji: 'ji',
  garments: 'garment', garment: 'garment', garmnt: 'garment', grmnt: 'garment', garmets: 'garment',
  traders: 'trader', trader: 'trader', trading: 'trader',
  collections: 'collection', collection: 'collection', colecton: 'collection',
  fashions: 'fashion', fashion: 'fashion', fashon: 'fashion',
  brothers: 'brother', brother: 'brother', bros: 'brother', bro: 'brother',
  enterprises: 'enterprise', enterprise: 'enterprise',
  center: 'center', centre: 'center', cntr: 'center',
  bazaar: 'bazar', bazar: 'bazar', bzr: 'bazar',
  tailors: 'tailor', tailor: 'tailor',
  fabrics: 'fabric', fabric: 'fabric',
  apparels: 'apparel', apparel: 'apparel',
  clothes: 'cloth', cloth: 'cloth', clothing: 'cloth',
  mens: 'men', man: 'men', men: 'men',
  wears: 'wear', wear: 'wear',
  brands: 'brand', brand: 'brand',
  stores: 'store', store: 'store',
  shops: 'shop', shop: 'shop',
  houses: 'house', house: 'house',
  denim: 'denim', demin: 'denim',
  alteration: 'alteration', alterations: 'alteration',
  colar: 'collar', collar: 'collar'
}

// Bi-directional Pakistani City & Market Abbreviations
const CITY_EQUIV_GROUPS = [
  ['lahore', 'lhr'],
  ['islamabad', 'isb', 'isl'],
  ['rawalpindi', 'rwp', 'pindi'],
  ['faisalabad', 'fsd', 'lyallpur'],
  ['gujranwala', 'grw', 'gwj'],
  ['sargodha', 'sgi', 'sgd', 'sargoda'],
  ['karachi', 'khi'],
  ['multan', 'mlt'],
  ['peshawar', 'psh', 'pew'],
  ['sialkot', 'skt'],
  ['shahkot', 'skt'],
  ['bahawalpur', 'bwp'],
  ['hyderabad', 'hyd'],
  ['kashmir', 'ajk'],
  ['okara', 'okr'],
  ['gojra', 'gjr'],
  ['jaranwala', 'jwl'],
  ['liaqatpur', 'lqp', 'liakatpur'],
  ['abbottabad', 'atd', 'abbotabad'],
  ['sahiwal', 'swl'],
  ['kasur', 'ksr', 'qasur'],
  ['gujrat', 'gjt', 'gujarat'],
  ['mardan', 'mrd'],
  ['quetta', 'qta', 'queta'],
  ['jhang', 'jhg'],
  ['bhakkar', 'bhk', 'bhakar'],
  ['dgk', 'dg'],
  ['ryk', 'rahimyar'],
  ['tts', 'toba'],
  ['muzaffargarh', 'mzg'],
  ['muzaffarabad', 'mzd'],
  ['chitral', 'cht'],
  ['swat', 'sawat', 'swt'],
  ['mianwali', 'mwl'],
  ['attock', 'atk', 'atok'],
  ['jhelum', 'jlm', 'jehlum'],
  ['chakwal', 'ckw'],
  ['sheikhupura', 'skp'],
  ['nankana', 'nns'],
  ['hafizabad', 'hfd'],
  ['vehari', 'vhr', 'vihari'],
  ['khanewal', 'knw'],
  ['burewala', 'brw'],
  ['arifwala', 'afw'],
  ['pakpattan', 'pkp', 'pakpatan'],
  ['chichawatni', 'ccw'],
  ['kamalia', 'kml'],
  ['pattoki', 'patoki', 'ptk'],
  ['dha', 'defence']
]

const CITY_SYNONYM_MAP = (() => {
  const map = new Map()
  for (const group of CITY_EQUIV_GROUPS) {
    for (const term of group) {
      if (!map.has(term)) map.set(term, new Set())
      const set = map.get(term)
      for (const other of group) set.add(other)
    }
  }
  return map
})()

const NOISE_WORDS = new Set(['and', 'the', 'of', 'for', 'to'])

// Strip diacritics (Liāqatpur -> liaqatpur), apostrophes (Guy's -> guys), punctuation -> space
export function normalizeSearchText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' ')
    .replace(/[-_—–./(),+:;|\\[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function canonicalizeWord(word) {
  if (!word) return ''
  return WORD_CANONICAL_MAP[word] || word
}

// Roman-Urdu phonetic skeleton (collapses double letters, vowel variants, kh/k, gh/g, ph/f, q/k, v/w, y/i)
export function phoneticKey(rawWord) {
  const w = canonicalizeWord(rawWord)
  if (!w) return ''
  // Keep Urdu/Arabic script intact
  if (/[^\x00-\x7F]/.test(w)) return w
  let s = w
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/zh/g, 'z')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/bh/g, 'b')
    .replace(/q/g, 'k')
    .replace(/c(?!h)/g, 'k')
    .replace(/v/g, 'w')
    .replace(/ee|ei|iy|ey/g, 'i')
    .replace(/oo|ou|uu/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/ae|ai/g, 'e')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1')
  if (s.length >= 5 && s.endsWith('e')) {
    s = s.slice(0, -1)
  }
  return s
}

function getExpandedTerms(word) {
  const out = new Set()
  if (!word) return out
  out.add(word)
  const canon = canonicalizeWord(word)
  out.add(canon)
  const citySet = CITY_SYNONYM_MAP.get(word) || CITY_SYNONYM_MAP.get(canon)
  if (citySet) {
    for (const c of citySet) out.add(c)
  }
  return out
}

// Fast Damerau-Levenshtein distance (counts adjacent swap like demin<->denim as 1 edit)
export function damerauDistance(a, b, maxDist = 2) {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > maxDist) return maxDist + 1
  if (la === 0) return lb
  if (lb === 0) return la

  const d = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0))
  for (let i = 0; i <= la; i++) d[i][0] = i
  for (let j = 0; j <= lb; j++) d[0][j] = j

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let val = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1)
      }
      d[i][j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return maxDist + 1
  }
  return d[la][lb]
}

function diceSimilarity(a, b) {
  if (a.length < 2 || b.length < 2) return 0
  const counts = new Map()
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2)
    counts.set(bg, (counts.get(bg) || 0) + 1)
  }
  let hits = 0
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2)
    const c = counts.get(bg) || 0
    if (c > 0) {
      hits += 1
      counts.set(bg, c - 1)
    }
  }
  return (2 * hits) / (a.length + b.length - 2)
}

function tokenizeField(raw) {
  const norm = normalizeSearchText(raw)
  if (!norm) return { norm: '', compact: '', words: [], expandedSet: new Set(), phonKeys: [] }
  const words = norm.split(' ').filter(Boolean)
  const expandedSet = new Set()
  const phonKeys = []
  for (const w of words) {
    for (const t of getExpandedTerms(w)) expandedSet.add(t)
    const pk = phoneticKey(w)
    if (pk) phonKeys.push(pk)
  }
  return {
    norm,
    compact: words.join(''),
    words,
    expandedSet,
    phonKeys
  }
}

function extractPhoneDigits(raw) {
  const digits = String(raw || '').replace(/[^\d]/g, '')
  if (!digits) return []
  const variants = [digits]
  if (digits.startsWith('0092')) variants.push(digits.slice(4), `0${digits.slice(4)}`, digits.slice(2))
  else if (digits.startsWith('92') && digits.length >= 11) variants.push(`0${digits.slice(2)}`, digits.slice(2))
  else if (digits.startsWith('03') && digits.length >= 10) variants.push(`92${digits.slice(1)}`, digits.slice(1))
  return variants
}

// WeakMap index cache per party object -> zero memory leaks, <0.5ms searches for 500+ parties
const partyIndexCache = new WeakMap()

function getPartyIndex(party) {
  if (!party || typeof party !== 'object') return null
  const cached = partyIndexCache.get(party)
  const cacheSig = `${party.name || ''}|${party.city || ''}|${party.phone || ''}|${party.assigned_manager_name || ''}|${party.secondary_manager_name || ''}|${party.notes || ''}|${party.vasooli_day || ''}|${Array.isArray(party.aliases) ? party.aliases.join('~') : (party.alias_text || '')}`
  if (cached && cached.sig === cacheSig) return cached

  const nameRaw = String(party.name || '')
  const cityRaw = String(party.city || '')
  const phoneRaw = String(party.phone || '')
  const mgrRaw = `${party.assigned_manager_name || party.assigned_manager || ''} ${party.secondary_manager_name || ''}`.trim()
  const notesRaw = String(party.notes || '')
  const vDayRaw = String(party.vasooli_day || '')
  const aliasList = Array.isArray(party.aliases)
    ? party.aliases.filter(Boolean)
    : String(party.alias_text || '').split('|').map((s) => s.trim()).filter(Boolean)

  const name = tokenizeField(nameRaw)
  const city = tokenizeField(cityRaw)
  const mgr = tokenizeField(mgrRaw)
  const notes = tokenizeField(`${notesRaw} ${vDayRaw}`)
  const aliases = aliasList.map((a) => ({ raw: a, ...tokenizeField(a) }))

  // Initials / Acronym of meaningful words in name (e.g. "Role Model" -> "rm", "King Brand Shahkot" -> "kbs")
  const meaningfulNameWords = name.words.filter((w) => !NOISE_WORDS.has(w))
  const initials = meaningfulNameWords.map((w) => w[0]).join('')
  const nameAndCity = `${name.norm} ${city.norm}`.trim()
  const nameCityCompact = `${name.compact}${city.compact}`
  const folioMatch = nameRaw.toLowerCase().match(/\(p-(\d+)\)/i)
  const folioNo = folioMatch ? folioMatch[1] : ''
  const phoneVariants = extractPhoneDigits(phoneRaw)

  const idx = {
    sig: cacheSig,
    nameRawLower: nameRaw.toLowerCase(),
    name,
    city,
    mgr,
    notes,
    aliases,
    initials,
    nameAndCity,
    nameCityCompact,
    folioNo,
    phoneRawLower: phoneRaw.toLowerCase(),
    phoneVariants
  }
  partyIndexCache.set(party, idx)
  return idx
}

function matchTokenAgainstField(qTok, qExpanded, qPhon, field, weightBase, allowFuzzy = true) {
  if (!field || !field.norm) return null

  // 1. Exact word or synonym/city-code match
  for (const t of qExpanded) {
    if (field.expandedSet.has(t)) {
      const isDirect = field.words.includes(qTok)
      return { score: weightBase + (isDirect ? 12 : 9), fuzzy: false }
    }
  }

  // 2. Word prefix match (e.g. "raf" -> "rafiq", "lah" -> "lahore", "isb" -> "islamabad")
  for (const w of field.words) {
    if (w.startsWith(qTok)) {
      return { score: weightBase + 8, fuzzy: false }
    }
  }
  for (const t of qExpanded) {
    if (t.length >= 2) {
      for (const w of field.words) {
        if (w.startsWith(t)) return { score: weightBase + 7, fuzzy: false }
      }
    }
  }

  // 3. Phonetic key exact / prefix match (Roman-Urdu spelling tolerance: rafique <-> rafiq, sargoda <-> sargodha)
  if (qPhon.length >= 3) {
    for (const pk of field.phonKeys) {
      if (pk === qPhon) return { score: weightBase + 7, fuzzy: false }
      if (pk.startsWith(qPhon)) return { score: weightBase + 5, fuzzy: false }
    }
  }

  // 4. Compact space-stripped match (e.g. "kingbrand" -> "king brand", "miang" -> "mian g")
  if (qTok.length >= 3 && field.compact.includes(qTok)) {
    const starts = field.compact.startsWith(qTok)
    return { score: weightBase + (starts ? 8 : 4), fuzzy: false }
  }

  // 5. Substring match inside a word
  if (qTok.length >= 2 && field.norm.includes(qTok)) {
    return { score: weightBase + 3, fuzzy: false }
  }

  // 6. Typo-tolerant match (Damerau-Levenshtein: demin <-> denim, liqatpur <-> liaqatpur, garmeent <-> garment)
  if (allowFuzzy && qTok.length >= 4) {
    const maxDist = qTok.length >= 6 ? 2 : 1
    let bestDist = maxDist + 1
    for (const w of field.words) {
      if (w.length < 3) continue
      // Compare against full word OR prefix of word of similar length
      const candidates = [w]
      if (w.length > qTok.length + 1) {
        candidates.push(w.slice(0, qTok.length))
        candidates.push(w.slice(0, qTok.length + 1))
      }
      for (const cand of candidates) {
        const d = damerauDistance(qTok, cand, maxDist)
        if (d <= maxDist) {
          // Guard against noisy 2-edit matches on unrelated words
          if (d === 2 && qTok[0] !== cand[0] && diceSimilarity(qTok, cand) < 0.55) continue
          if (d < bestDist) bestDist = d
        }
      }
    }
    // Also check phonetic distance <= 1 for 5+ char words
    if (bestDist > maxDist && qPhon.length >= 4) {
      for (const pk of field.phonKeys) {
        if (pk.length < 3) continue
        const d = damerauDistance(qPhon, pk, 1)
        if (d <= 1 && (qPhon[0] === pk[0] || diceSimilarity(qPhon, pk) >= 0.55)) {
          bestDist = 1
          break
        }
      }
    }
    if (bestDist <= maxDist) {
      return { score: Math.max(4, weightBase - 6 - (bestDist - 1) * 4), fuzzy: true }
    }
  }

  return null
}

/**
 * Score a party against a user's search query.
 * Every query token must match (zero unrelated noise on multi-word searches like "HKB Lahore").
 * Returns { score: number, fuzzy: boolean, matchedOn: string, matchedAlias: string }
 */
export function scorePartySearch(party, rawQuery) {
  const qTrim = String(rawQuery || '').trim()
  if (!qTrim) return { score: 100, fuzzy: false, matchedOn: 'name', matchedAlias: '' }

  const idx = getPartyIndex(party)
  if (!idx) return { score: 0, fuzzy: false, matchedOn: '', matchedAlias: '' }

  const rawLower = qTrim.toLowerCase()
  const normQ = normalizeSearchText(qTrim)
  const compactQ = normQ.replace(/\s+/g, '')
  const rawTokens = normQ.split(' ').filter(Boolean)
  // Ignore filler words like "and" when user types "get and wear"
  const qTokens = rawTokens.filter((t) => !NOISE_WORDS.has(t))
  const effectiveTokens = qTokens.length > 0 ? qTokens : rawTokens
  const qDigits = qTrim.replace(/[^\d]/g, '')

  // Fast check: Direct phone number query (digits only / phone format like 0306-4689769 or 9769)
  const isPurePhoneQuery = qDigits.length >= 4 && qDigits.length >= compactQ.length - 1
  if (isPurePhoneQuery) {
    const qVariants = extractPhoneDigits(qDigits)
    const phoneHit = idx.phoneVariants.some((pv) => qVariants.some((qv) => pv.includes(qv)))
    if (phoneHit) {
      return { score: 108, fuzzy: false, matchedOn: 'phone', matchedAlias: '' }
    }
    // Could also be a Folio # (e.g. 125 -> (P-125))
    if (idx.folioNo && idx.folioNo === qDigits) {
      return { score: 112, fuzzy: false, matchedOn: 'folio', matchedAlias: '' }
    }
  }

  // Folio / Page match ("p125", "p-125", "125")
  if (idx.folioNo && (compactQ === idx.folioNo || compactQ === `p${idx.folioNo}`)) {
    return { score: 112, fuzzy: false, matchedOn: 'folio', matchedAlias: '' }
  }

  // Whole-query exact/prefix boosts
  let wholeBoost = 0
  let wholeMatchedOn = ''
  if (idx.nameRawLower === rawLower || idx.name.norm === normQ || idx.nameAndCity === normQ) {
    wholeBoost = 115
    wholeMatchedOn = 'name'
  } else if (idx.nameRawLower.startsWith(rawLower) || idx.name.norm.startsWith(normQ)) {
    wholeBoost = 75
    wholeMatchedOn = 'name'
  } else if (compactQ.length >= 2 && idx.name.compact.startsWith(compactQ)) {
    wholeBoost = 68
    wholeMatchedOn = 'name'
  } else if (compactQ.length >= 2 && idx.initials && (idx.initials === compactQ || idx.initials.startsWith(compactQ))) {
    // Acronym match: "rm" -> Role Model, "kb" -> King Brand, "cg" -> Chanar Garments
    wholeBoost = idx.initials === compactQ ? 62 : 48
    wholeMatchedOn = 'name'
  } else if (compactQ.length >= 3 && idx.nameCityCompact.includes(compactQ)) {
    wholeBoost = 52
    wholeMatchedOn = 'name'
  }

  // Check learned AI aliases for whole-query match
  let matchedAliasText = ''
  for (const al of idx.aliases) {
    if (al.norm === normQ) {
      if (wholeBoost < 95) {
        wholeBoost = 95
        wholeMatchedOn = 'alias'
        matchedAliasText = al.raw
      }
      break
    } else if (al.norm.startsWith(normQ) && wholeBoost < 65) {
      wholeBoost = 65
      wholeMatchedOn = 'alias'
      matchedAliasText = al.raw
    }
  }

  // If pure acronym matched whole query (e.g. "rm" -> Role Model, "kb" -> King Brand)
  if (effectiveTokens.length === 1 && wholeBoost >= 48 && idx.initials.startsWith(compactQ)) {
    return { score: 50 + wholeBoost, fuzzy: false, matchedOn: wholeMatchedOn || 'name', matchedAlias: matchedAliasText }
  }

  // Per-token evaluation: EVERY token must match at least one field
  let tokenScoreSum = 0
  let anyFuzzy = false
  let hitName = false
  let hitCity = false
  let hitAlias = false
  let hitPhone = false
  let hitMgr = false
  let hitNotes = false
  let bestAlias = matchedAliasText

  for (const qt of effectiveTokens) {
    const qExpanded = getExpandedTerms(qt)
    const qPhon = phoneticKey(qt)
    let bestHit = null
    let bestSource = ''
    let hitAliasCandidate = ''

    const consider = (res, source, aliasRaw = '') => {
      if (!res) return
      if (!bestHit || res.score > bestHit.score || (res.score === bestHit.score && !res.fuzzy && bestHit.fuzzy)) {
        bestHit = res
        bestSource = source
        if (aliasRaw) hitAliasCandidate = aliasRaw
      }
    }

    // Check Name
    consider(matchTokenAgainstField(qt, qExpanded, qPhon, idx.name, 26, true), 'name')

    // Acronym token inside multi-word query (e.g. "kb shahkot" -> King Brand + Shahkot!)
    if (qt.length >= 2 && qt.length <= 5 && idx.initials && idx.initials.startsWith(qt)) {
      consider({ score: qt === idx.initials ? 32 : 27, fuzzy: false }, 'name')
    }

    // Check Learned Aliases
    for (const al of idx.aliases) {
      consider(matchTokenAgainstField(qt, qExpanded, qPhon, al, 24, true), 'alias', al.raw)
    }

    // Check City (includes bi-directional city short codes like isb <-> islamabad, lhr <-> lahore, sgi <-> sargodha)
    consider(matchTokenAgainstField(qt, qExpanded, qPhon, idx.city, 22, true), 'city')

    // Check Manager
    consider(matchTokenAgainstField(qt, qExpanded, qPhon, idx.mgr, 15, true), 'manager')

    // Check Notes & Vasooli Day
    consider(matchTokenAgainstField(qt, qExpanded, qPhon, idx.notes, 10, false), 'notes')

    // Check Phone digits on numeric tokens (>= 4 digits)
    const tokDigits = qt.replace(/[^\d]/g, '')
    if (tokDigits.length >= 4) {
      const qVars = extractPhoneDigits(tokDigits)
      if (idx.phoneVariants.some((pv) => qVars.some((qv) => pv.includes(qv)))) {
        consider({ score: 25, fuzzy: false }, 'phone')
      }
    }

    // Check Folio token
    if (idx.folioNo && (qt === idx.folioNo || qt === `p${idx.folioNo}`)) {
      consider({ score: 28, fuzzy: false }, 'folio')
    }

    if (!bestHit) {
      // Compact whole-query fallback (e.g., user typed "kingbrand" or "hkb")
      if (wholeBoost >= 52) {
        return { score: 45 + wholeBoost, fuzzy: false, matchedOn: wholeMatchedOn || 'name', matchedAlias: bestAlias }
      }
      return { score: 0, fuzzy: false, matchedOn: '', matchedAlias: '' }
    }

    tokenScoreSum += bestHit.score
    if (bestHit.fuzzy) anyFuzzy = true
    if (bestSource === 'name') hitName = true
    else if (bestSource === 'city') hitCity = true
    else if (bestSource === 'alias') {
      hitAlias = true
      if (!bestAlias && hitAliasCandidate) bestAlias = hitAliasCandidate
    } else if (bestSource === 'phone') hitPhone = true
    else if (bestSource === 'manager') hitMgr = true
    else if (bestSource === 'notes') hitNotes = true
  }

  // Average token quality + whole-query boosts + exactness tier bonus
  const avgTokenScore = tokenScoreSum / Math.max(1, effectiveTokens.length)
  const exactBonus = anyFuzzy ? 0 : 40
  const nameAndCityBonus = hitName && hitCity ? 18 : 0
  const totalScore = Math.round(avgTokenScore + wholeBoost + exactBonus + nameAndCityBonus)

  // Determine primary match label for UI clarity
  let matchedOn = 'name'
  if (wholeMatchedOn === 'alias' || (hitAlias && !hitName)) matchedOn = 'alias'
  else if (hitPhone && !hitName) matchedOn = 'phone'
  else if (hitMgr && !hitName && !hitCity) matchedOn = 'manager'
  else if (hitCity && !hitName) matchedOn = 'city'
  else if (hitNotes && !hitName && !hitCity) matchedOn = 'notes'

  return {
    score: totalScore,
    fuzzy: anyFuzzy,
    matchedOn,
    matchedAlias: bestAlias
  }
}

/**
 * Filter and rank parties by search relevance.
 * Preserves fallbackSort when query is empty; sorts highest match score first when searching.
 */
export function rankPartiesBySearch(parties = [], rawQuery = '', { prioritizeTypes = [], fallbackSort = null } = {}) {
  const q = String(rawQuery || '').trim()
  const prioSet = new Set(Array.isArray(prioritizeTypes) ? prioritizeTypes : [])

  if (!q) {
    let base = [...parties]
    if (fallbackSort) {
      base.sort(fallbackSort)
    }
    if (prioSet.size > 0) {
      base = [
        ...base.filter((p) => prioSet.has(p.party_type)),
        ...base.filter((p) => !prioSet.has(p.party_type))
      ]
    }
    return base.map((p) => ({ party: p, score: 100, fuzzy: false, matchedOn: 'name', matchedAlias: '' }))
  }

  const scored = []
  for (const p of parties) {
    const res = scorePartySearch(p, q)
    if (res.score > 0) {
      const typeBoost = prioSet.has(p.party_type) ? 12 : 0
      scored.push({
        party: p,
        score: res.score + typeBoost,
        fuzzy: res.fuzzy,
        matchedOn: res.matchedOn,
        matchedAlias: res.matchedAlias
      })
    }
  }

  // Keep all exact matches; include fuzzy matches if exact matches are scarce (< 5) so spelling typos like "Demin & Collar" still surface!
  const exactMatches = scored.filter((x) => !x.fuzzy)
  const fuzzyMatches = scored.filter((x) => x.fuzzy)
  const combined = exactMatches.length >= 5
    ? exactMatches
    : [...exactMatches, ...fuzzyMatches]

  combined.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return (a.party?.name || '').localeCompare(b.party?.name || '')
  })
  return combined
}

/**
 * Generic smart multi-token matcher for Bills, Day Book, Cheques, Vasooli & Audit logs.
 * Upgraded with diacritics, Roman-Urdu phonetics, Pakistani city codes, phone normalization, and 1-edit typo tolerance.
 */
export function matchesSmartSearch(fields, rawQuery) {
  const qTrim = String(rawQuery || '').trim()
  if (!qTrim) return true

  const normQ = normalizeSearchText(qTrim)
  if (!normQ) return true
  const rawTokens = normQ.split(' ').filter(Boolean)
  const qTokens = rawTokens.filter((t) => !NOISE_WORDS.has(t))
  const effectiveTokens = qTokens.length > 0 ? qTokens : rawTokens
  if (effectiveTokens.length === 0) return true

  const list = Array.isArray(fields) ? fields : [fields]
  const joined = list.filter(Boolean).join(' ')
  const fieldIdx = tokenizeField(joined)

  // Fast phone digit match
  const qDigits = qTrim.replace(/[^\d]/g, '')
  if (qDigits.length >= 4 && qDigits.length >= normQ.replace(/\s+/g, '').length - 1) {
    const hDigits = list.map((x) => String(x || '').replace(/[^\d]/g, '')).join(' ')
    const qVars = extractPhoneDigits(qDigits)
    if (qVars.some((qv) => hDigits.includes(qv))) return true
  }

  // Every query token must match the combined fields (with city codes, phonetics, and 1-typo tolerance)
  return effectiveTokens.every((qt) => {
    const qExpanded = getExpandedTerms(qt)
    const qPhon = phoneticKey(qt)
    if (matchTokenAgainstField(qt, qExpanded, qPhon, fieldIdx, 10, true)) return true
    const tokDigits = qt.replace(/[^\d]/g, '')
    if (tokDigits.length >= 4) {
      const hDigits = list.map((x) => String(x || '').replace(/[^\d]/g, '')).join(' ')
      const qVars = extractPhoneDigits(tokDigits)
      if (qVars.some((qv) => hDigits.includes(qv))) return true
    }
    return false
  })
}

/**
 * Split display text into [{ text, hit }] segments to softly highlight matched query substrings.
 * Diacritic-safe (e.g. "liaqat" highlights "Liāqat" in "Uzma Garment (Liāqatpur)").
 */
export function highlightMatchSegments(text, rawQuery) {
  const str = String(text || '')
  const qTrim = String(rawQuery || '').trim()
  if (!str || !qTrim) return [{ text: str, hit: false }]

  const normQ = normalizeSearchText(qTrim)
  if (!normQ) return [{ text: str, hit: false }]

  const tokens = Array.from(
    new Set(
      normQ
        .split(' ')
        .filter((t) => t.length >= 2 && !NOISE_WORDS.has(t))
        .flatMap((t) => Array.from(getExpandedTerms(t)))
    )
  ).sort((a, b) => b.length - a.length)

  if (tokens.length === 0) return [{ text: str, hit: false }]

  // Build normalized char-by-char index map back to original string indices
  const chars = Array.from(str)
  const normChars = []
  const origIdx = []
  for (let i = 0; i < chars.length; i++) {
    const base = chars[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (!base) continue
    for (const ch of base) {
      if (ch === "'" || ch === '’' || ch === '`') continue
      normChars.push(ch)
      origIdx.push(i)
    }
  }
  const normStr = normChars.join('')
  const hitMask = new Array(chars.length).fill(false)

  for (const tok of tokens) {
    let startPos = 0
    while (startPos < normStr.length) {
      const found = normStr.indexOf(tok, startPos)
      if (found === -1) break
      const endPos = found + tok.length
      for (let k = found; k < endPos; k++) {
        hitMask[origIdx[k]] = true
      }
      startPos = endPos
    }
  }

  const segments = []
  let curText = ''
  let curHit = hitMask[0] || false
  for (let i = 0; i < chars.length; i++) {
    const h = Boolean(hitMask[i])
    if (h !== curHit && curText) {
      segments.push({ text: curText, hit: curHit })
      curText = chars[i]
      curHit = h
    } else {
      curText += chars[i]
    }
  }
  if (curText) segments.push({ text: curText, hit: curHit })
  return segments
}

export function getRecentPartyIds() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_PARTIES_KEY) || '[]')
    return Array.isArray(raw) ? raw.map(String).filter(Boolean).slice(0, MAX_RECENT_PARTIES) : []
  } catch (_) {
    return []
  }
}

export function recordRecentPartyId(partyId) {
  const id = String(partyId || '').trim()
  if (!id) return
  try {
    const prev = getRecentPartyIds().filter((x) => x !== id)
    const next = [id, ...prev].slice(0, MAX_RECENT_PARTIES)
    localStorage.setItem(RECENT_PARTIES_KEY, JSON.stringify(next))
  } catch (_) {}
}
