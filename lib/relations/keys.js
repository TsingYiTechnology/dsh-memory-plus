/**
 * Key extraction for relation discovery (docs/RELATION-DISCOVERY.md §3).
 *
 * A memory's anchors are what it names: a file, a command, a config key, a symbol,
 * or a domain term. Pure functions — text in, keys out — so the graph built on top
 * of them is reproducible and testable without a Host.
 *
 * Two layers exist because one is not enough. Measured on the real store, only 32%
 * of facts carry an identifier; the rest are Chinese prose whose anchors are terms
 * ("六道门禁", "规则兜底"). Identifiers are precise but sparse, terms are broad but
 * noisy, so they are kept apart and weighted differently by the graph builder.
 */
import { RELATION_LIMITS } from '../tuning.js'

/** Strong-entity prefixes. Order matters only for readability. */
const PREFIX = {
  file: 'file:',
  command: 'cmd:',
  config: 'cfg:',
  symbol: 'sym:',
  term: 'term:',
  /** Phrase fragment: useful as secondary evidence only, never on its own. */
  gram: 'gram:',
}

/** Paths with an extension that identifies a real artifact rather than prose. */
const FILE_PATTERN = /[\w./\\-]+\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|rs|go|java|css|html|sh|ps1)\b/g

/** Inline code spans, usable as a command only when they look like one. */
const CODE_SPAN = /`([^`\n]{2,60})`/g

/** `key: value` / `key=value` config-shaped tokens. */
const CONFIG_PATTERN = /\b([a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)*[*_]+[a-zA-Z][a-zA-Z0-9]*|[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)+)\s*[:=]\s*\S/g

/**
 * A camelCase word followed by a colon or equals sign is a config key even when
 * nothing follows it on the same clause ("reasoningEfforts 配置项" is not a
 * config assignment, but "reasoningEfforts: 未设置" is).
 */
const BARE_CONFIG = /\b([a-z]+[A-Z][a-zA-Z0-9]*)\s*[:=]/g

/** camelCase / PascalCase / snake_case identifiers long enough to be meaningful. */
const SYMBOL_PATTERN = /\b([a-z][a-z0-9]*[A-Z][a-zA-Z0-9]{2,}|[A-Z][a-z0-9]+[A-Z][a-zA-Z0-9]{2,})\b/g

/** Bare ASCII words that are real technical anchors even without a symbol shape. */
const ASCII_WORD = /[A-Za-z][A-Za-z0-9_.-]{2,}/g

/** Acronyms and file types that carry no topical signal. */
const STOP_ASCII = new Set([
  'the', 'and', 'for', 'not', 'but', 'with', 'from', 'this', 'that', 'are', 'was', 'were',
  'json', 'yaml', 'yml', 'html', 'http', 'https', 'utf', 'utf8', 'sha1', 'sha256', 'api',
  'todo', 'fixme', 'true', 'false', 'null', 'undefined', 'version',
])

/**
 * Domain terms worth treating as anchors when they appear.
 *
 * This list is deliberately curated, not generated: the measured failure of the
 * first prototype was using raw CJK bigrams, which produced fragments like "户要"
 * and "已配". A term only enters here when it is a real unit of meaning in this
 * domain. Users extend it through `relations.termDict`.
 */
export const DEFAULT_TERMS = [
  // 工程流程
  '刷新', '重启', '加载', '启动', '构建', '编译', '打包', '部署', '发布', '升级', '迁移',
  '测试', '断言', '回归', '验收', '验证', '复现', '评审', '审查', '修复', '缺陷', '回归用例',
  // 版本控制
  '仓库', '分支', '提交', '合并', '推送', '拉取', '冲突', '回滚', '快照', '标签', '远端',
  // 记忆系统
  '记忆', '召回', '注入', '沉淀', '蒸馏', '提醒', '检索', '索引', '缓存', '预算', '去重',
  '截断', '身份', '归并', '来源', '分级', '证据', '主题', '关联', '工作区', '上下文',
  // DSH 宿主
  '插件', '宿主', '客户端', '面板', '页签', '页面', '插槽', '层叠', '层级', '样式', '协议', '端口',
  '会话', '回合', '事件', '监听', '钩子', '信号', '模块', '组件', '渲染', '挂载', '代理', '证书',
  // 通用工程
  '配置', '模型', '推理', '等级', '参数', '环境', '约束', '规范', '约定', '流程', '权限',
  '错误', '异常', '超时', '并发', '性能', '数据', '存储', '路径', '目录', '文件', '接口',
  // 用户相关
  '用户', '偏好', '需求', '决定', '方案', '问题', '原因', '结论', '踩坑', '经验',
]

/** A compiled term dictionary for fast substring tests. */
export function buildTermDict(extra = []) {
  const terms = new Set()
  for (const term of [...DEFAULT_TERMS, ...extra]) {
    const value = String(term ?? '').trim()
    if (value.length >= RELATION_LIMITS.minTermChars) terms.add(value)
  }
  return terms
}

/**
 * Terms that name the subject rather than the substance.
 *
 * Within one project almost every memory is "about" its own product, so these
 * terms appear everywhere and describe nothing specific. Measured on the real
 * store: the largest community was held together by "文件 / 召回 / 记忆 / 注入"
 * and 22 of its 53 internal edges came from "文件" alone — a cluster with no
 * real topic. Such terms may still *name* a community (as a fallback label), but
 * they must never create a link.
 */
export const GENERIC_TERMS = new Set([
  // The subject of this plugin's own corpus.
  '记忆', '光忆', '插件', '宿主', '用户',
  // Data-plumbing vocabulary present in nearly every fact.
  '文件', '目录', '路径', '配置', '数据', '内容', '问题', '方式', '情况', '结果',
  '需求', '决定', '方案', '经验', '流程', '接口', '参数', '环境', '规范', '约定',
])

/** True when a term is too generic to establish a relation on its own. */
export function isGenericTerm(term) {
  return GENERIC_TERMS.has(String(term ?? ''))
}

/** True when a CJK run is long enough that a 4-gram slide reveals real phrases. */
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}/g

/**
 * Extract every key of one fact.
 *
 * Three tiers, from most to least reliable:
 *  - `strong`: identifiers (file / command / config / symbol) — precise, sparse
 *  - `terms`:  dictionary terms plus bare ASCII words — broad, mostly meaningful
 *  - `grams`:  CJK 4-gram fragments from long runs — noisy, secondary evidence only
 *
 * The split exists because the 4-grams outnumber every other key class roughly
 * 4:1 on real data. Treating them as first-class anchors would let a shared
 * accidental phrase create a link; letting them only vote on pairs already
 * connected by a strong key or term keeps their recall without their noise.
 *
 * @param {string} text - the fact body
 * @param {Set<string>} [termDict] - compiled domain terms
 * @returns {{ strong: string[], terms: string[], grams: string[] }} prefixed keys
 */
export function extractKeys(text, termDict = buildTermDict()) {
  const source = String(text ?? '')
  if (source.trim() === '') return { strong: [], terms: [], grams: [] }

  const strong = new Set()
  const terms = new Set()
  const grams = new Set()

  // --- strong entities: precise anchors -------------------------------------
  for (const match of source.matchAll(FILE_PATTERN)) {
    strong.add(PREFIX.file + match[0].replaceAll('\\', '/').toLowerCase())
  }

  for (const match of source.matchAll(CODE_SPAN)) {
    const span = match[1].trim()
    // A command starts with a lowercase program name and has no sentence punctuation.
    if (/^[a-z][\w.-]*(\s|$)/.test(span) && span.split(/\s+/).length <= RELATION_LIMITS.maxIdentifierWords && !/[。，；：！？]/.test(span)) {
      strong.add(PREFIX.command + span)
    }
  }

  for (const match of source.matchAll(CONFIG_PATTERN)) {
    const key = match[1]
    // Skip dotted file names already captured as files.
    if (/\.[a-z]{2,4}$/.test(key)) continue
    strong.add(PREFIX.config + key)
  }

  for (const match of source.matchAll(BARE_CONFIG)) {
    const key = match[1]
    if (STOP_ASCII.has(key.toLowerCase())) continue
    strong.add(PREFIX.config + key)
  }

  for (const match of source.matchAll(SYMBOL_PATTERN)) {
    const symbol = match[1]
    if (symbol.length < 4 || STOP_ASCII.has(symbol.toLowerCase())) continue
    strong.add(PREFIX.symbol + symbol)
  }

  // --- terms: broad anchors --------------------------------------------------
  for (const match of source.matchAll(ASCII_WORD)) {
    const word = match[0].toLowerCase()
    if (word.length < 3 || STOP_ASCII.has(word)) continue
    // Already represented as a strong entity; a term duplicate adds nothing.
    if (strong.has(PREFIX.symbol + match[0]) || strong.has(PREFIX.file + word)) continue
    terms.add(PREFIX.term + word)
  }

  for (const match of source.matchAll(CJK_RUN)) {
    const run = match[0]
    // Dictionary terms anywhere in the run.
    for (const term of termDict) {
      if (run.includes(term)) terms.add(PREFIX.term + term)
    }
    // Long stretches may contain phrases the dictionary lacks. Runs of four or
    // more characters are cut into 4-grams; 2-3 character runs are deliberately
    // NOT emitted at all — they are exactly the bigram fragments that made the
    // first prototype's labels unreadable, and no amount of weighting fixes that.
    // What is cut stays in the `grams` tier so it can support a link but never
    // create one.
    if (run.length >= RELATION_LIMITS.minGramRunChars) {
      for (let i = 0; i + 4 <= run.length; i += 1) grams.add(PREFIX.gram + run.slice(i, i + 4))
    }
  }

  return { strong: [...strong], terms: [...terms], grams: [...grams] }
}

/** All keys of one fact, in tiers, as a single list for traversal. */
export function allKeys(keys) {
  return [...(keys?.strong ?? []), ...(keys?.terms ?? []), ...(keys?.grams ?? [])]
}

/** Keys that may establish a link on their own: identifiers and concrete terms. */
export function anchorKeys(keys) {
  return [
    ...(keys?.strong ?? []),
    ...(keys?.terms ?? []).filter((key) => !isGenericTerm(keyTerm(key))),
  ]
}

/** Keys usable only for naming, never for linking (generic terms). */
export function labelOnlyKeys(keys) {
  return (keys?.terms ?? []).filter((key) => isGenericTerm(keyTerm(key)))
}

/** True when a key names an identifier rather than a term. */
export function isStrongKey(key) {
  return /^(file|cmd|cfg|sym):/.test(String(key ?? ''))
}

/** Domain term of any key, without its prefix. */
export function keyTerm(key) {
  const text = String(key ?? '')
  const index = text.indexOf(':')
  return index >= 0 ? text.slice(index + 1) : text
}

/**
 * Document frequency and inverse document frequency over a key list.
 * @param {string[][]} keyLists - one array of keys per fact
 */
export function buildDf(keyLists) {
  const df = new Map()
  for (const keys of keyLists) {
    for (const key of new Set(keys)) df.set(key, (df.get(key) ?? 0) + 1)
  }
  return df
}

/**
 * Weight of a key. Keys that appear in more than `maxDfRatio` of facts carry no
 * discriminative power and are dropped: this gate is what kept the cluster graph
 * from collapsing into a single community.
 */
export function keyWeight(key, df, total, maxDfRatio = RELATION_LIMITS.maxDfRatio) {
  const count = df.get(key) ?? 1
  if (count > total * maxDfRatio) return 0
  return Math.log(total / count) + 0.75
}
