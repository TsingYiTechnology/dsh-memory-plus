/**
 * On-disk formats for the memory store.
 *
 * Two shapes only:
 *  1. Entry document  — YAML-ish frontmatter + free body (rules, notes, skills).
 *  2. Journal document — one `## heading` per topic, one `- fact` bullet per line,
 *     each bullet optionally closing with an evidence comment `<!-- ev ses_x#t12 conf=.80 -->`.
 *
 * Everything here is pure (text in, text out) so it can be unit-tested without DSH.
 */
import { createHash, randomUUID } from 'node:crypto'

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/
const EVIDENCE = /\s*<!--\s*ev\s+([^>]*?)-->?$/
const BULLET = /^\s*[-*]\s+(.*)$/
const HEADING = /^(#{2,3})\s+(.+?)\s*$/

/** A stable short id for a memory entry. */
export function makeEntryId(seed = randomUUID()) {
  return `mem_${createHash('sha1').update(String(seed)).digest('hex').slice(0, 8)}`
}

/**
 * Canonical form of a fact, used as its identity.
 *
 * Two facts that differ only in whitespace, half/full-width punctuation or the
 * trailing evidence comment are the same memory and must share one id; otherwise
 * the same fact re-distilled on another day becomes a second entry that can never
 * merge, accumulate support, or be retired as a unit.
 */
export function normalizeFact(text) {
  return String(text ?? '')
    // Drop the evidence comment first: it is metadata, not part of the fact.
    .replace(/\s*<!--\s*ev\s+[^>]*-->\s*$/u, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Identity of one fact, independent of the file that happens to hold it.
 * Ids are content-derived so a fact keeps its id when lines move, files rotate,
 * or the same conclusion is distilled again on a later day.
 */
export function makeFactId(text) {
  return makeEntryId(normalizeFact(text))
}

/**
 * The pre-M3.5 identity scheme, where the source path was part of the seed.
 *
 * Kept only so previously written tombstones keep working: a deletion recorded
 * against the old per-file id must still hide that fact after the migration.
 */
export function makeLegacyFactId(path, text) {
  return makeEntryId(`${path}#${text}`)
}

/** Parse the tiny `key: value` subset of frontmatter we emit (no nested YAML). */
function parseScalar(raw) {
  const value = raw.trim()
  if (value === '') return ''
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (inner === '') return []
    return inner.split(',').map((part) => parseScalar(part))
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1)
  }
  return value
}

/** Parse an entry document into `{ data, body }`. Malformed frontmatter means no data. */
export function parseDocument(text) {
  const match = FRONTMATTER.exec(text ?? '')
  if (!match) return { data: {}, body: (text ?? '').trim() }
  const data = {}
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const colon = trimmed.indexOf(':')
    if (colon <= 0) continue
    data[trimmed.slice(0, colon).trim()] = parseScalar(trimmed.slice(colon + 1))
  }
  return { data, body: match[2].trim() }
}

/** Serialize an entry document. `created`/`updated` are ISO strings. */
export function formatDocument({ data, body }) {
  const lines = ['---']
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue
    const rendered = Array.isArray(value) ? `[${value.map((v) => String(v)).join(', ')}]` : String(value)
    lines.push(`${key}: ${rendered}`)
  }
  lines.push('---', '', (body ?? '').trim(), '')
  return lines.join('\n')
}

/** Evidence attached to one journal fact: which session/turn produced it, and how sure. */
export function formatEvidence({ sessionId, turn, confidence, support, service }) {
  const parts = [`ses=${sessionId ?? 'unknown'}`]
  if (service) parts.push(`src=${service}`)
  if (turn !== undefined && turn !== null) parts.push(`t=${turn}`)
  if (typeof confidence === 'number') parts.push(`conf=${confidence.toFixed(2)}`)
  if (typeof support === 'number' && support > 1) parts.push(`support=${support}`)
  return `<!-- ev ${parts.join(' ')} -->`
}

/** Compact evidence keys used on disk map to the field names callers read. */
const EVIDENCE_KEYS = { ses: 'sessionId', t: 'turn', conf: 'confidence', support: 'support', src: 'service' }
const EVIDENCE_NUMERIC = new Set(['turn', 'confidence', 'support'])

/** Parse the evidence comment of one journal bullet. Returns null when absent. */
export function parseEvidence(text) {
  const match = EVIDENCE.exec(text ?? '')
  if (!match) return null
  const evidence = {}
  for (const token of match[1].split(/\s+/)) {
    const eq = token.indexOf('=')
    if (eq <= 0) continue
    const field = EVIDENCE_KEYS[token.slice(0, eq)]
    if (!field) continue
    const raw = token.slice(eq + 1)
    evidence[field] = EVIDENCE_NUMERIC.has(field) ? Number(raw) : raw
  }
  return evidence
}

/**
 * Parse a journal document.
 * @returns {{ headings: string[], facts: Array<{ text: string, heading: string|null, evidence: object|null }> }}
 */
export function parseJournal(text) {
  const facts = []
  const headings = []
  let heading = null
  for (const line of (text ?? '').split(/\r?\n/)) {
    const head = HEADING.exec(line)
    if (head) {
      heading = head[2].trim()
      headings.push(heading)
      continue
    }
    const bullet = BULLET.exec(line)
    if (!bullet) continue
    const raw = bullet[1].trim()
    const evidence = parseEvidence(raw)
    const textOnly = evidence ? raw.replace(EVIDENCE, '').trim() : raw
    if (textOnly === '') continue
    facts.push({ text: textOnly, heading, evidence })
  }
  return { headings, facts }
}

/** Render one journal fact line. */
export function formatFact(text, evidence) {
  const clean = String(text).replace(/\s+/g, ' ').trim()
  return evidence ? `- ${clean} ${formatEvidence(evidence)}` : `- ${clean}`
}

/**
 * Append facts to a journal, grouped under a `## <heading>` section.
 * Returns the new document text plus what was actually added (duplicates skipped).
 */
export function appendJournalFacts(text, { heading, facts, date }) {
  const source = text && text.trim() !== '' ? text.trimEnd() : `# ${date ?? ''}`.trimEnd()
  const lines = source.split(/\r?\n/)
  const added = []
  const duplicates = []
  let insertAt = -1
  let currentHeading = null
  let sectionEnd = -1
  for (let i = 0; i < lines.length; i += 1) {
    const head = HEADING.exec(lines[i])
    if (head) {
      if (currentHeading === heading) sectionEnd = i
      currentHeading = head[2].trim()
      continue
    }
    if (currentHeading === heading) sectionEnd = i
    if (currentHeading === heading && insertAt < 0) insertAt = i
  }

  const rendered = []
  for (const fact of facts) {
    const clean = String(fact.text ?? '').replace(/\s+/g, ' ').trim()
    if (clean === '') continue
    const already = lines.some((line) => {
      const bullet = BULLET.exec(line)
      if (!bullet) return false
      const existing = bullet[1].replace(EVIDENCE, '').trim()
      return existing === clean
    })
    if (already) {
      duplicates.push(clean)
      continue
    }
    rendered.push(formatFact(clean, fact.evidence))
    added.push(clean)
  }
  if (rendered.length === 0) return { text: source + '\n', added, duplicates }

  if (currentHeading === null || !lines.some((line) => HEADING.exec(line)?.[2].trim() === heading)) {
    // New section at the end of the document.
    const next = [...lines]
    if (next.length > 0 && next[next.length - 1].trim() !== '') next.push('')
    next.push(`## ${heading}`, ...rendered)
    return { text: `${next.join('\n')}\n`, added, duplicates }
  }

  const target = sectionEnd >= 0 ? sectionEnd + 1 : insertAt + 1
  const next = [...lines.slice(0, target), ...rendered, ...lines.slice(target)]
  return { text: `${next.join('\n')}\n`, added, duplicates }
}
