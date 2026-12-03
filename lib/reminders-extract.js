/**
 * Reminder extraction: turn "明天下周三前给我看" into `{text, dueAt}` candidates.
 *
 * Two extractors run and merge (docs/ARCHITECTURE.md §5.5):
 *  1. deterministic regex pass — runs before the model call, so a clear date is never
 *     lost just because the distiller failed or timed out;
 *  2. the distiller's own output, which understands phrasing the regex misses.
 *
 * Pure functions: no I/O, and the clock arrives as an injected `now`.
 */

/** Weekday names, Sunday=0..Saturday=6. */
const WEEKDAY = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/** Phrases that make a sentence a commitment rather than a passing remark. */
const COMMITMENT = /(截止|到期|deadline|之前|以前|前给|前要|前交|前把|前完成|前必须|交给|提交|交付|提醒|别忘了|记得|约好|说好|必须|开会|会议|报告|周报|月报|上线|发布|验收|before|by\s|due\s|remember|remind)/i

/**
 * Single-character verbs are only commitments with a deadline marker in front of them,
 * otherwise "今天天气不错" would count as a task because of "不错".
 */
const SOFT_COMMITMENT = /(交|发|给|做|写|改|看|review)/i
const DEADLINE_MARKER = /(截止|到期|deadline|之前|以前|前)/i

function isCommitment(sentence) {
  if (COMMITMENT.test(sentence)) return true
  return DEADLINE_MARKER.test(sentence) && SOFT_COMMITMENT.test(sentence)
}

const DAY_MS = 86_400_000

/** Sentence bounds for reminder candidates: shorter is a fragment, longer is a paragraph. */
export const REMINDER_TEXT = {
  /** Shortest sentence inspected for a commitment. */
  minSentenceChars: 4,
  /** Longest sentence inspected for a commitment. */
  maxSentenceChars: 160,
  /** Largest hour a clock phrase may name. */
  maxClockHour: 23,
}

/** Chinese numeral → number, for 三点 / 十二点. */
const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }

function toNumber(token) {
  if (/^\d+$/.test(token)) return Number(token)
  if (token === '十') return 10
  if (token.length === 2 && token[0] === '十') return 10 + (CN_NUM[token[1]] ?? 0)
  if (token.length === 2 && token[1] === '十') return (CN_NUM[token[0]] ?? 0) * 10
  if (token.length === 3 && token[1] === '十') return (CN_NUM[token[0]] ?? 0) * 10 + (CN_NUM[token[2]] ?? 0)
  return CN_NUM[token] ?? null
}

/** Parse an explicit clock time, or return null when the phrase has none. */
export function parseTimeOfDay(text) {
  const source = String(text ?? '')
  // 晚上 and 明晚 are periods; 今晚 carries its own word order (今晚八点).
  const isNight = /晚上|晚间|傍晚|今晚|明晚|tonight|evening|night/i.test(source)
  const isNoon = /下午|中午后|afternoon/i.test(source)
  const period = isNight ? 2 : isNoon ? 1 : 0
  const applyPeriod = (hours) => {
    if (period === 2) return hours < 12 ? hours + 12 : hours
    if (period === 1) return hours < 12 ? hours + 12 : hours
    return hours
  }
  const hm = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(source)
  if (hm) {
    return { hours: Math.min(23, applyPeriod(Number(hm[1]))), minutes: Math.min(59, Number(hm[2])) }
  }

  const cn = /([零一二三四五六七八九十两]{1,3})\s*[点时]/.exec(source)
  if (cn) {
    const raw = toNumber(cn[1])
    if (raw !== null && raw <= REMINDER_TEXT.maxClockHour) {
      const hours = applyPeriod(raw)
      const tail = source.slice(cn.index + cn[0].length).slice(0, 2)
      const minutes = /半/.test(tail) ? 30 : (/刻/.test(tail) ? 15 : 0)
      return { hours: Math.min(23, hours), minutes }
    }
  }

  const bare = /(\d{1,2})\s*[点时]/.exec(source)
  if (bare) return { hours: Math.min(23, applyPeriod(Number(bare[1]))), minutes: 0 }

  if (/中午|noon|midday/i.test(source)) return { hours: 12, minutes: 0 }
  if (isNight) return { hours: 21, minutes: 0 }
  if (isNoon) return { hours: 14, minutes: 0 }
  if (/早上|上午|morning/i.test(source)) return { hours: 9, minutes: 0 }
  return null
}

/** End of the month that contains `date`, as a local midnight Date. */
function endOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0)
}

/**
 * Parse one date phrase into a local Date (midnight), or null.
 * Called with the full sentence, so a hint anywhere in it is enough.
 */
export function parseDatePhrase(text, now) {
  const source = String(text ?? '').toLowerCase().replace(/\s+/g, ' ')
  const base = new Date(now)
  const day = (offset) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset)

  // Most specific first: 月底 and 下周 must not shadow 下周三 or 下个月。
  if (/月底|月末|end of (the )?month/.test(source)) return endOfMonth(base)

  const current = day(0).getDay() // 0 = Sunday
  // "This week's Friday" may already be past; 本周/这周 says the user still means it.
  if (/本周|这周|this week/.test(source)) {
    const weekCn = /(周|星期|礼拜)\s*([日天一二三四五六])/.exec(source)
    if (weekCn) return day((WEEKDAY[weekCn[2]] - current + 7) % 7)
    return day(0)
  }

  const cnWeek = /(下周|下个?星期|下个?礼拜|周|星期|礼拜)\s*([日天一二三四五六])/.exec(source)
  if (cnWeek) {
    const target = WEEKDAY[cnWeek[2]]
    if (cnWeek[1].startsWith('下')) {
      // 下周三 = Wednesday of the following week. When the current week runs
      // Monday..Sunday, the next Monday is `daysUntilMonday` away (never 0).
      const daysUntilMonday = (8 - current) % 7 || 7
      const targetIndex = target === 0 ? 6 : target - 1
      return day(daysUntilMonday + targetIndex)
    }
    let delta = (target - current + 7) % 7
    if (delta === 0) delta = 7
    return day(delta)
  }

  const enWeek = /\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(source)
  if (enWeek) {
    const names = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }
    const target = names[enWeek[2]]
    let delta = (target - current + 7) % 7
    // "next friday" = the coming Friday; once this week's Friday has passed that is
    // already next week, which `delta === 7` expresses on its own.
    if (delta === 0) delta = 7
    return day(delta)
  }

  const iso = /(20\d{2})[-/年]\s*(\d{1,2})[-/月]\s*(\d{1,2})/.exec(source)
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))

  const monthDay = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/.exec(source)
  if (monthDay) {
    const date = new Date(base.getFullYear(), Number(monthDay[1]) - 1, Number(monthDay[2]))
    if (date.getTime() < base.getTime() - DAY_MS) date.setFullYear(date.getFullYear() + 1)
    return date
  }

  if (/下(个)?月/.test(source)) return new Date(base.getFullYear(), base.getMonth() + 1, 1)
  if (/今天|今晚|today|tonight/.test(source)) return day(0)
  if (/明天|明早|明晚|tomorrow/.test(source)) return day(1)
  // Longer first: 大后天 contains 后天, and 明天 must not swallow 大后天's characters.
  if (/大后天/.test(source)) return day(3)
  if (/后天|day after tomorrow/.test(source)) return day(2)
  // "N 天后 / N 天之内" is relative to today, so it precedes the bare "下周" branch.
  // The count may be written in digits or Chinese numerals (三天后).
  const inDays = /(\d+|[一二两三四五六七八九十]+)\s*(?:天|个?日|星期|周)\s*(?:之)?(?:内|后|以后)/.exec(source)
  if (inDays) {
    const count = toNumber(inDays[1])
    if (count !== null) return day(count)
  }
  if (/下周|next week/.test(source)) {
    // "下周" without a weekday means the coming Monday.
    return day((8 - current) % 7 || 7)
  }

  if (/(在一?周|一周内|一星期)/.test(source)) return day(7)

  return null
}

/** Split a message into sentences worth testing. */
function sentences(text) {
  return String(text ?? '')
    .split(/[。！？!?\n；;]/)
    .map((line) => line.trim())
    .filter((line) => line.length >= REMINDER_TEXT.minSentenceChars && line.length <= REMINDER_TEXT.maxSentenceChars)
}

/**
 * Extract reminder candidates from user message texts.
 * @returns {Array<{ text: string, phrase: string, dueAt: string, source: 'regex' }>}
 */
export function extractReminders(texts, { now = Date.now() } = {}) {
  const out = []
  const seen = new Set()
  for (const raw of texts ?? []) {
    for (const sentence of sentences(raw)) {
      if (sentence.includes('<memory-recall')) continue
      if (!isCommitment(sentence)) continue
      const date = parseDatePhrase(sentence, now)
      if (!date) continue
      const clock = parseTimeOfDay(sentence) ?? { hours: 23, minutes: 59 }
      const due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), clock.hours, clock.minutes, 0, 0)
      if (due.getTime() <= now) continue
      const key = `${sentence}|${due.toISOString().slice(0, 13)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ text: sentence, phrase: sentence, dueAt: due.toISOString(), source: 'regex' })
    }
  }
  return out.slice(0, 5)
}

/** Merge two candidate lists, keeping the earliest due time per normalized text. */
export function mergeReminders(regexList, modelList, { now = Date.now() } = {}) {
  const byKey = new Map()
  const push = (item) => {
    if (!item || typeof item.text !== 'string' || typeof item.dueAt !== 'string') return
    const due = Date.parse(item.dueAt)
    if (Number.isNaN(due) || due <= now) return
    const key = item.text.replace(/\s+/g, ' ').trim().toLowerCase()
    const previous = byKey.get(key)
    if (!previous || due < Date.parse(previous.dueAt)) {
      byKey.set(key, { text: item.text.trim(), dueAt: new Date(due).toISOString(), source: item.source ?? 'distill' })
    }
  }
  for (const item of regexList ?? []) push(item)
  for (const item of modelList ?? []) push(item)
  return [...byKey.values()]
}

/** Whole days from `now` to `dueAt`, for display. */
export function daysUntil(dueAt, now = Date.now()) {
  const diff = Date.parse(dueAt) - now
  return Number.isNaN(diff) ? null : Math.round(diff / DAY_MS)
}
