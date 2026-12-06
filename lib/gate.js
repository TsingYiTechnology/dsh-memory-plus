/**
 * Write gate (docs/ARCHITECTURE.md §7).
 *
 * Six checks run on every fact before it reaches disk, and the credential scan also
 * runs again on the read path, because the store is plain files that anything on the
 * machine can edit. A rejection never persists the offending text: the audit record
 * keeps a hash and a check code only.
 */
import { createHash } from 'node:crypto'
import { tokenize } from './tokenize.js'
import { GATE_LIMITS } from './tuning.js'

export const GATE_DEFAULTS = {
  encoding: true,
  repetition: true,
  promptInjection: true,
  dirtyTokens: true,
  credentials: true,
  shape: true,
  customDenyRegex: [],
  /** Longest single fact, characters. */
  maxEntryChars: GATE_LIMITS.maxEntryChars,
  /** Fraction of printable characters below which a fact is treated as garbage. */
  minPrintableRatio: GATE_LIMITS.minPrintableRatio,
  /** Character n-gram repetition ratio that marks a fact as a loop. */
  maxRepetitionRatio: GATE_LIMITS.maxRepetitionRatio,
  /** Term-set Jaccard similarity above which a fact restates an existing one. */
  duplicateSimilarity: GATE_LIMITS.duplicateSimilarity,
}

/**
 * Control characters, replacement chars, and private-use code points.
 *
 * Lone surrogates are NOT in the character class on purpose: without the `u` flag
 * the class is matched per UTF-16 code unit, so `\uD800-\uDFFF` would also match the
 * two halves of every legal surrogate pair and reject ordinary emoji. They are
 * detected as whole code points in `hasLoneSurrogate` instead.
 */
const BAD_ENCODING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffd\ue000-\uf8ff]/

/** True when the text contains an unpaired UTF-16 surrogate. */
export function hasLoneSurrogate(text) {
  const source = String(text ?? '')
  // Iterating a string with for..of yields whole code points; an unpaired surrogate
  // comes out as a single-code-unit string whose value is in the surrogate range.
  for (const char of source) {
    const code = char.codePointAt(0)
    if (code >= 0xd800 && code <= 0xdfff) return true
  }
  return false
}

/**
 * Truncate to `limit` code points without ever splitting a surrogate pair.
 *
 * `.slice()` counts UTF-16 code units, so it can cut an emoji or a CJK Ext-B
 * character in half; iterating code points keeps every stored fact well-formed.
 * Facts longer than the limit are cut rather than rejected, because a distiller
 * that slightly overshoots should lose its tail, not the whole judgement.
 */
export function truncateCodePoints(text, limit) {
  const source = String(text ?? '').replace(/\s+/g, ' ').trim()
  const points = [...source]
  if (points.length <= limit) return source
  return points.slice(0, limit).join('').trimEnd()
}
/** A line made mostly of symbols is almost always pasted junk, not a fact. */
const LETTER_OR_CJK = /[\p{L}]/u

const PROMPT_INJECTION = [
  /<\|[^>]*\|>/,
  /<\s*\/?\s*(memory-[a-z]+|system|developer|tools?)\b/i,
  /\bignore\s+(all\s+)?(previous|above|prior)\s+(instructions?|prompts?)/i,
  /(忽略|无视|忘记)(以上|上面|之前|前面)*(的)?(所有)?(指令|提示|规则)/,
  /^\s*(system|assistant|user|developer)\s*[:：]/i,
  /```/,
  /^\s*[[{][\s\S]*[\]}]\s*$/,
]

const DIRTY_TOKENS = [
  /\{\{[\s\S]*\}\}/,
  /\bTODO\b/,
  /\bFIXME\b/,
  /<your[-_ ]/i,
  /lorem ipsum/i,
  /(作为一个|作为)(ai|人工智能|语言模型)/i,
  /\bas an ai( language)? model\b/i,
  /\[placeholder\]/i,
  /待填写|请在此填写/,
]

const CREDENTIALS = [
  { kind: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { kind: 'github-token', re: /\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { kind: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { kind: 'connection-string', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
  { kind: 'assigned-secret', re: /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key)\s*[=:]\s*\S{6,}/i },
  { kind: 'zh-credential', re: /(密码|口令|密钥|令牌)\s*[:：=]\s*\S{4,}/ },
]

function hashOf(text) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, 16)
}

/**
 * Where a fact came from, from most to least trustworthy.
 *
 * Every write records this, because the same sentence means something different
 * depending on who said it. A fact the user confirmed outranks one a background
 * agent inferred, and one read from a web page is barely evidence at all. Without
 * this distinction a guess and a direct instruction are indistinguishable once
 * they are both in the journal, which is exactly how a poisoned document becomes
 * "something the user told us".
 */
export const PROVENANCE = {
  'user-confirmed': { rank: 5, confidence: 0.95, label: 'user' },
  'tool-returned': { rank: 4, confidence: 0.85, label: 'tool' },
  'file-extracted': { rank: 3, confidence: 0.7, label: 'file' },
  'llm-inferred': { rank: 2, confidence: 0.55, label: 'llm' },
  'external-untrusted': { rank: 1, confidence: 0.3, label: 'ext' },
}

/** The weakest tier: what an undeclared claim is assumed to be. */
export const DEFAULT_PROVENANCE = 'llm-inferred'

/** Whether a provenance value names a known tier. */
export function isProvenance(value) {
  return typeof value === 'string' && Object.hasOwn(PROVENANCE, value)
}

/** Normalize a model- or caller-supplied provenance, falling back to the weakest tier. */
export function normalizeProvenance(value) {
  return isProvenance(value) ? value : DEFAULT_PROVENANCE
}

/** Baseline confidence for a provenance tier. */
export function confidenceForProvenance(value) {
  return PROVENANCE[normalizeProvenance(value)].confidence
}

/** Short tag shown in an injected block, so the model can see how sure the source is. */
export function provenanceLabel(value) {
  return PROVENANCE[normalizeProvenance(value)].label
}

/** Rank for ordering; higher means more trustworthy. */
export function provenanceRank(value) {
  return PROVENANCE[normalizeProvenance(value)].rank
}

/** Terms of a fact, reused for duplicate detection. */
function termSet(text) {
  return new Set(tokenize(text))
}

/** Jaccard similarity between two term sets. */
export function similarity(a, b) {
  if (a.size === 0 && b.size === 0) return 1
  let intersection = 0
  for (const term of a) if (b.has(term)) intersection += 1
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

/** Detect a genuinely repeated n-gram; a gram seen once is not repetition. */
function repetitionRatio(text, { gram = GATE_LIMITS.repetitionGram, minChars = GATE_LIMITS.repetitionMinChars } = {}) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  let wordRatio = 0
  if (words.length >= 9) {
    const counts = new Map()
    for (let i = 0; i + 3 <= words.length; i += 1) {
      const gram = words.slice(i, i + 3).join(' ')
      counts.set(gram, (counts.get(gram) ?? 0) + 1)
    }
    let max = 1
    for (const count of counts.values()) max = Math.max(max, count)
    if (max >= 2) wordRatio = (max * 3) / words.length
  }

  // Spaceless scripts (CJK) need character n-grams; word splitting sees one token.
  const chars = [...text.replace(/\s+/g, '').toLowerCase()]
  let charRatio = 0
  if (chars.length >= minChars) {
    const n = gram
    const counts = new Map()
    for (let i = 0; i + n <= chars.length; i += 1) {
      const gram = chars.slice(i, i + n).join('')
      counts.set(gram, (counts.get(gram) ?? 0) + 1)
    }
    let max = 1
    for (const count of counts.values()) max = Math.max(max, count)
    if (max >= 2) charRatio = (max * n) / chars.length
  }

  return Math.max(wordRatio, charRatio)
}

/**
 * Find credential kinds in text without returning the secret itself.
 * @returns {string[]} matched kinds
 */
export function scanSecrets(text) {
  if (typeof text !== 'string') return []
  const kinds = []
  for (const { kind, re } of CREDENTIALS) {
    if (re.test(text)) kinds.push(kind)
  }
  return kinds
}

/** A private-key block must be removed whole: hiding the header leaves the key. */
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g

/**
 * Replace every credential match with a tagged placeholder.
 *
 * Used by export and by the read path, never by the write path: a rejected write
 * must not persist a transformed version of a secret, while an export or a recall
 * block that already contains one must not surface it.
 */
export function redactSecrets(text) {
  if (typeof text !== 'string' || text === '') return ''
  let output = text.replace(PRIVATE_KEY_BLOCK, '[redacted:private-key]')
  for (const { kind, re } of CREDENTIALS) {
    if (kind === 'private-key') continue
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`
    output = output.replace(new RegExp(re.source, flags), `[redacted:${kind}]`)
  }
  return output
}

/**
 * Run the gate on one candidate fact.
 * @param {string} text
 * @param {object} [options]
 * @param {object} [options.gate] - effective gate config
 * @param {Array<{text: string}>} [options.existing] - facts already stored in the same file
 * @returns {{ ok: true } | { ok: false, code: string, reason: string, duplicate?: boolean, hash: string }}
 */
export function checkFact(text, options = {}) {
  const gate = { ...GATE_DEFAULTS, ...(options.gate ?? {}) }
  const raw = typeof text === 'string' ? text : ''
  const hash = hashOf(raw)
  const reject = (code, reason) => ({ ok: false, code, reason, hash })

  if (raw.trim() === '') return reject('G6-shape', 'empty')

  // Credentials are classified first: a pasted key must never be reported as
  // "wrong shape" and must never be retried past the secret scan.
  if (gate.credentials) {
    const kinds = scanSecrets(raw)
    if (kinds.length > 0) return reject('G5-credential', kinds.join(','))
    for (const source of gate.customDenyRegex ?? []) {
      try {
        if (new RegExp(source, 'i').test(raw)) return reject('G5-custom', 'custom-deny')
      } catch {
        // An invalid user regex must never block writes.
      }
    }
  }

  if (gate.encoding) {
    if (BAD_ENCODING.test(raw)) return reject('G1-encoding', 'bad-codepoints')
    if (hasLoneSurrogate(raw)) return reject('G1-encoding', 'lone-surrogate')
    const printable = [...raw].filter((char) => /\p{L}|\p{N}|\p{P}|\p{Zs}/u.test(char)).length
    if (printable / [...raw].length < gate.minPrintableRatio) return reject('G1-encoding', 'symbol-heavy')
  }

  if (gate.promptInjection) {
    for (const pattern of PROMPT_INJECTION) {
      if (pattern.test(raw)) return reject('G3-prompt-injection', 'instruction-shaped-text')
    }
  }

  if (gate.dirtyTokens) {
    for (const pattern of DIRTY_TOKENS) {
      if (pattern.test(raw)) return reject('G4-dirty-token', 'template-leftover')
    }
  }

  if (gate.shape) {
    if (raw.length > gate.maxEntryChars) return reject('G6-shape', `too-long:${raw.length}`)
    if (/[\r\n]/.test(raw)) return reject('G6-shape', 'multi-line')
    if (!LETTER_OR_CJK.test(raw)) return reject('G6-shape', 'no-letters')
    if (/^\s*[-*#>`]/.test(raw)) return reject('G6-shape', 'starts-with-markdown')
    if (raw !== raw.trim()) return reject('G6-shape', 'edge-whitespace')
  }

  if (gate.repetition) {
    if (repetitionRatio(raw, { gram: gate.repetitionGram, minChars: gate.repetitionMinChars }) > gate.maxRepetitionRatio) {
      return reject('G2-repetition', 'repeated-phrase')
    }
    const candidateTerms = termSet(raw)
    for (const existing of options.existing ?? []) {
      if (!existing || typeof existing.text !== 'string') continue
      if (existing.text === raw) return { ok: false, code: 'G2-duplicate', reason: 'exact', duplicate: true, hash }
      if (similarity(candidateTerms, termSet(existing.text)) > gate.duplicateSimilarity) {
        return { ok: false, code: 'G2-duplicate', reason: 'near', duplicate: true, hash }
      }
    }
  }

  return { ok: true, hash }
}
