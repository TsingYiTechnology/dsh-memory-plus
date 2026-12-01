/**
 * Deterministic, dependency-free tokenizer shared by the index and the query side.
 *
 * Chinese has no spaces, so CJK runs are indexed as overlapping character bigrams
 * (and single characters when the run is one character long); ASCII words are
 * lowercased and lightly stemmed. The same function runs on both sides, which is
 * what makes retrieval predictable and cheap.
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
const ASCII_WORD = /[a-z0-9_]+/g

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from', 'has', 'have',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were', 'will',
  'with', 'this', 'these', 'those', 'we', 'you', 'i', 'me', 'my', 'our', 'your',
  '的', '了', '是', '在', '和', '与', '把', '被', '就', '也', '都', '而', '及', '或',
  '个', '这', '那', '你', '我', '他', '她', '它', '们', '有', '不', '会', '要', '好',
])

/** Lowercase + strip a trailing possessive/plural so `tests`/`test` collapse. */
function stem(word) {
  if (word.length <= 3) return word
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`
  if (word.endsWith('sses')) return word.slice(0, -2)
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1)
  return word
}

/**
 * Split text into index terms.
 * @param {string} text
 * @returns {string[]} terms in order, duplicates kept (callers compute tf)
 */
export function tokenize(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  const terms = []
  const lower = text.toLowerCase()

  // ASCII words first.
  for (const match of lower.matchAll(ASCII_WORD)) {
    const word = match[0]
    if (word.length < 2 || STOPWORDS.has(word)) continue
    terms.push(stem(word))
  }

  // CJK bigrams, per contiguous run.
  let run = ''
  const flush = () => {
    if (run.length === 1) {
      if (!STOPWORDS.has(run)) terms.push(run)
    } else if (run.length > 1) {
      for (let i = 0; i < run.length - 1; i += 1) {
        const bigram = run.slice(i, i + 2)
        if (STOPWORDS.has(bigram)) continue
        terms.push(bigram)
      }
    }
    run = ''
  }
  for (const char of lower) {
    if (CJK.test(char)) run += char
    else flush()
  }
  flush()
  return terms
}

/** Unique terms, for query-side scoring without repeated work. */
export function uniqueTerms(text) {
  return [...new Set(tokenize(text))]
}
