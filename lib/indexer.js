/**
 * In-memory BM25 index over memory entries.
 *
 * The index is a pure function of the entry list, so it can be rebuilt at any time
 * and cached by (path, mtime, size, hash) without risking drift from the files.
 */
import { tokenize } from './tokenize.js'

const K1 = 1.2
const B = 0.75

/** @typedef {{ id: string, layer: string, topic?: string, text: string, tags?: string[], path?: string }} IndexDoc */

/**
 * Build a BM25 index.
 * @param {IndexDoc[]} docs
 */
export function buildIndex(docs) {
  const postings = new Map() // term -> Map<docIndex, tf>
  const lengths = new Float64Array(docs.length)
  let totalLength = 0

  docs.forEach((doc, index) => {
    const haystack = [doc.topic ?? '', doc.text ?? '', (doc.tags ?? []).join(' ')].join(' ')
    const terms = tokenize(haystack)
    lengths[index] = terms.length
    totalLength += terms.length
    const local = new Map()
    for (const term of terms) local.set(term, (local.get(term) ?? 0) + 1)
    for (const [term, tf] of local) {
      let list = postings.get(term)
      if (!list) {
        list = new Map()
        postings.set(term, list)
      }
      list.set(index, tf)
    }
  })

  return {
    docs,
    postings,
    lengths,
    avgLength: docs.length > 0 ? totalLength / docs.length : 0,
    size: docs.length,
  }
}

/**
 * Score documents against a query with BM25, normalized to 0..1.
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} query
 * @returns {Map<string, { score: number, matched: string[] }>} docId -> result
 */
export function search(index, query) {
  const results = new Map()
  if (!index || index.size === 0) return results
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return results

  const n = index.size
  const raw = new Map()

  for (const term of terms) {
    const list = index.postings.get(term)
    if (!list) continue
    const df = list.size
    const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
    for (const [docIndex, tf] of list) {
      const length = index.lengths[docIndex] || 1
      const norm = tf * (K1 + 1) / (tf + K1 * (1 - B + B * (length / (index.avgLength || 1))))
      const docId = index.docs[docIndex].id
      const bucket = raw.get(docId) ?? { score: 0, matched: [] }
      bucket.score += idf * norm
      bucket.matched.push(term)
      raw.set(docId, bucket)
    }
  }

  if (raw.size === 0) return results
  let max = 0
  for (const value of raw.values()) max = Math.max(max, value.score)
  if (max <= 0) return results
  for (const [docId, value] of raw) {
    results.set(docId, { score: Math.min(1, value.score / max), matched: value.matched })
  }
  return results
}
