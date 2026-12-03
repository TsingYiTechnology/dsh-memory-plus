/**
 * Settings surface for the 光忆 page (docs/ARCHITECTURE.md §5.6).
 *
 * The plugin's Config is a schemastery object, which the Host can project into a form. That
 * form lives in the host settings page, and this profile has that page disabled, so the
 * view carries its own parameter editor instead of depending on it.
 *
 * Two jobs:
 *  - flatten the nested Config into one editable list, keeping the path so a change is a
 *    single `settings.mutate` op rather than a whole-section replace;
 *  - coerce a submitted value back to the type the schema declared, so a text field that
 *    arrives as "0.35" is stored as the number 0.35 and never as a string.
 */

/** Human labels; the schema comment is the fallback description. */
export const GROUP_LABELS = {
  root: '总开关',
  enabled: '总开关',
  unattended: '无人值守',
  store: '存储位置',
  rules: '规则注入',
  recall: '召回',
  distill: '自动沉淀',
  gate: '写入门禁',
  reminders: '提醒',
  relations: '关系发现',
  astra: '上下文交接',
  import: '导入',
  skills: '技能',
  ui: '界面',
  hygiene: '卫生',
}

/** One row per editable leaf. Tolerance bounds keep a typo from disabling the plugin. */
export const SETTING_SPECS = [
  // master switches
  { path: ['enabled'], label: '启用插件', type: 'boolean' },
  { path: ['unattended'], label: '无人值守模式', type: 'boolean' },
  // store
  { path: ['store', 'globalRoot'], label: '全局根目录', type: 'string' },
  { path: ['store', 'projectDirName'], label: '项目内目录名', type: 'string' },
  { path: ['store', 'useProjectRoot'], label: '使用项目根', type: 'boolean' },
  // rules
  { path: ['rules', 'systemSection'], label: '规则进系统提示', type: 'boolean' },
  { path: ['rules', 'injectUserRules'], label: '注入用户规则', type: 'boolean' },
  { path: ['rules', 'injectProjectRules'], label: '注入项目规则', type: 'boolean' },
  // recall gates and budget
  { path: ['recall', 'enabled'], label: '启用主动召回', type: 'boolean' },
  { path: ['recall', 'minLexical'], label: '词面命中下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'minTopic'], label: '主题命中下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'minScore'], label: '综合分数下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'requireTopicMatch'], label: '要求主题同时命中', type: 'boolean' },
  { path: ['recall', 'maxItemsPerTurn'], label: '每轮最多条数', type: 'integer', min: 1, max: 20 },
  { path: ['recall', 'maxTokensPerTurn'], label: '每轮字符预算', type: 'integer', min: 100, max: 4000 },
  { path: ['recall', 'dedupeWindowTurns'], label: '去重窗口（轮）', type: 'integer', min: 0, max: 100 },
  { path: ['recall', 'situationMessages'], label: '情境消息条数', type: 'integer', min: 1, max: 20 },
  { path: ['recall', 'situationChars'], label: '情境字符上限', type: 'integer', min: 200, max: 20000 },
  { path: ['recall', 'situationFiles'], label: '情境文件数', type: 'integer', min: 0, max: 50 },
  { path: ['recall', 'hotDailyDays'], label: '每日日志热区（天）', type: 'integer', min: 1, max: 365 },
  { path: ['recall', 'hotWeeklyWeeks'], label: '每周日志热区（周）', type: 'integer', min: 1, max: 104 },
  // recall scoring
  { path: ['recall', 'weights', 'layer'], label: '权重 · 层级', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'weights', 'recency'], label: '权重 · 新鲜度', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'weights', 'lexical'], label: '权重 · 词面', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'weights', 'confidence'], label: '权重 · 置信度', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'weights', 'pinned'], label: '权重 · 置顶', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'weights', 'topic'], label: '权重 · 主题', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['recall', 'halfLifeDays', 'user-rule'], label: '半衰期 · 用户规则（0=不衰减）', type: 'number', min: 0, step: 1 },
  { path: ['recall', 'halfLifeDays', 'project-rule'], label: '半衰期 · 项目规则（0=不衰减）', type: 'number', min: 0, step: 1 },
  { path: ['recall', 'halfLifeDays', 'project-note'], label: '半衰期 · 项目笔记', type: 'number', min: 0, step: 1 },
  { path: ['recall', 'halfLifeDays', 'daily'], label: '半衰期 · 每日', type: 'number', min: 0, step: 1 },
  { path: ['recall', 'halfLifeDays', 'weekly'], label: '半衰期 · 每周', type: 'number', min: 0, step: 1 },
  { path: ['recall', 'halfLifeDays', 'skill'], label: '半衰期 · 技能', type: 'number', min: 0, step: 1 },
  // distillation
  { path: ['distill', 'enabled'], label: '启用自动沉淀', type: 'boolean' },
  { path: ['distill', 'provider'], label: '子代理 provider', type: 'string' },
  { path: ['distill', 'model'], label: '沉淀模型（空=会话模型）', type: 'string' },
  { path: ['distill', 'timeoutMs'], label: '超时（毫秒）', type: 'integer', min: 1000, max: 120000 },
  { path: ['distill', 'minTurnChars'], label: '最短沉淀轮次', type: 'integer', min: 0, max: 10000 },
  // gate
  { path: ['gate', 'credentials'], label: '凭证拦截', type: 'boolean' },
  { path: ['gate', 'promptInjection'], label: '提示词注入拦截', type: 'boolean' },
  { path: ['gate', 'repetition'], label: '复读拦截', type: 'boolean' },
  { path: ['gate', 'dirtyTokens'], label: '脏 token 拦截', type: 'boolean' },
  { path: ['gate', 'encoding'], label: '编码检查', type: 'boolean' },
  { path: ['gate', 'shape'], label: '形状检查', type: 'boolean' },
  { path: ['gate', 'maxEntryChars'], label: '单条最大字符', type: 'integer', min: 40, max: 2000 },
  { path: ['gate', 'maxRepetitionRatio'], label: '复读比例上限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  { path: ['gate', 'duplicateSimilarity'], label: '重复相似度上限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  { path: ['gate', 'minPrintableRatio'], label: '可打印字符下限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  // reminders
  { path: ['reminders', 'enabled'], label: '启用提醒', type: 'boolean' },
  { path: ['reminders', 'leadMinutes'], label: '提前提醒（分钟）', type: 'integer', min: 0, max: 10080 },
  { path: ['reminders', 'createSchedule'], label: '创建调度任务', type: 'boolean' },
  { path: ['reminders', 'sessionHelloInject'], label: '会话开场提醒', type: 'boolean' },
  // relations
  { path: ['relations', 'enabled'], label: '启用关系发现', type: 'boolean' },
  { path: ['relations', 'maxDfRatio'], label: '泛词门限（df 占比）', type: 'number', min: 0.05, max: 0.9, step: 0.01 },
  { path: ['relations', 'minEdgeScore'], label: '连边下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['relations', 'minSharedKeys'], label: '连边最少共享键', type: 'integer', min: 1, max: 10 },
  { path: ['relations', 'minCommunitySize'], label: '成主题最少条数', type: 'integer', min: 2, max: 20 },
  { path: ['relations', 'maxBucket'], label: '倒排桶上限', type: 'integer', min: 2, max: 1000 },
  { path: ['relations', 'labelSupportRatio'], label: '标签支持率', type: 'number', min: 0.1, max: 1, step: 0.01 },
  { path: ['relations', 'gramWeight'], label: '短文片段权重', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['relations', 'labelIdentifierBoost'], label: '标识符标签加成', type: 'number', min: 0.1, max: 5, step: 0.05 },
  { path: ['relations', 'minSharedAnchors'], label: '工作区共享锚点下限', type: 'integer', min: 1, max: 20 },
  { path: ['relations', 'minWorkspaceWeight'], label: '工作区关系权重下限', type: 'number', min: 0, max: 1, step: 0.01 },
  // astra
  { path: ['astra', 'enabled'], label: '启用交接笔记', type: 'boolean' },
  { path: ['astra', 'threshold'], label: '触发阈值（上下文占比）', type: 'number', min: 0.5, max: 0.98, step: 0.01 },
  { path: ['astra', 'itemsPerSegment'], label: '每段条数', type: 'integer', min: 1, max: 30 },
  { path: ['astra', 'itemChars'], label: '每段单条字符', type: 'integer', min: 40, max: 2000 },
  { path: ['astra', 'recentMessages'], label: '状态段消息数', type: 'integer', min: 1, max: 20 },
  { path: ['astra', 'minDeltaRatio'], label: '再次生成所需增量', type: 'number', min: 0.01, max: 0.5, step: 0.01 },
  { path: ['astra', 'archiveSearch'], label: '允许检索归档', type: 'boolean' },
  // ui / hygiene
  { path: ['ui', 'wizard'], label: '显示欢迎向导', type: 'boolean' },
  { path: ['ui', 'recallBadges'], label: '显示召回标记', type: 'boolean' },
  { path: ['ui', 'diagnostics'], label: '页面诊断探针', type: 'boolean' },
  { path: ['hygiene', 'credentialScan'], label: '读取时凭证扫描', type: 'boolean' },
  { path: ['hygiene', 'redactOnExport'], label: '导出时脱敏', type: 'boolean' },
  { path: ['hygiene', 'dailyRetentionDays'], label: '每日日志保留（天）', type: 'integer', min: 7, max: 3650 },
  { path: ['hygiene', 'weeklyRetentionDays'], label: '每周日志保留（天）', type: 'integer', min: 30, max: 3650 },
]

/** Read a nested value without throwing on a missing level. */
function readPath(source, path) {
  let cursor = source
  for (const key of path) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = cursor[key]
  }
  return cursor
}

/**
 * Coerce a submitted value to the declared type.
 * @returns {{ ok: true, value: unknown } | { ok: false, reason: string }}
 */
export function coerceValue(spec, raw) {
  if (spec.type === 'boolean') {
    if (typeof raw === 'boolean') return { ok: true, value: raw }
    if (raw === 'true') return { ok: true, value: true }
    if (raw === 'false') return { ok: true, value: false }
    return { ok: false, reason: 'not-a-boolean' }
  }
  if (spec.type === 'string') {
    if (typeof raw !== 'string') return { ok: false, reason: 'not-a-string' }
    return { ok: true, value: raw }
  }
  // An empty field is an unfinished edit, not the number zero: refuse it so a
  // cleared input cannot silently become 0.
  if (typeof raw === 'string' && raw.trim() === '') return { ok: false, reason: 'not-a-number' }
  if (raw === null || raw === undefined) return { ok: false, reason: 'not-a-number' }
  const number = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(number)) return { ok: false, reason: 'not-a-number' }
  if (spec.type === 'integer' && !Number.isInteger(number)) return { ok: false, reason: 'not-an-integer' }
  if (typeof spec.min === 'number' && number < spec.min) return { ok: false, reason: `below-min:${spec.min}` }
  if (typeof spec.max === 'number' && number > spec.max) return { ok: false, reason: `above-max:${spec.max}` }
  return { ok: true, value: number }
}

/**
 * Build the editable list: current value plus the declared shape, grouped for display.
 * @param {object} config - the live plugin Config
 */
export function describeSettings(config) {
  const groups = []
  for (const spec of SETTING_SPECS) {
    const groupId = spec.path.length === 1 ? 'root' : spec.path[0]
    let group = groups.find((item) => item.id === groupId)
    if (!group) {
      group = { id: groupId, label: GROUP_LABELS[groupId] ?? groupId, items: [] }
      groups.push(group)
    }
    group.items.push({
      key: spec.path.join('.'),
      path: spec.path,
      label: spec.label,
      type: spec.type,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      value: readPath(config, spec.path) ?? null,
    })
  }
  return groups
}

/** Find the spec for one dotted key. */
export function specFor(key) {
  return SETTING_SPECS.find((spec) => spec.path.join('.') === key)
}

/** Group order for the UI: switches first, then behaviour, then plumbing. */
export const GROUP_ORDER = [
  'root', 'recall', 'distill', 'reminders', 'relations', 'astra',
  'gate', 'store', 'rules', 'import', 'skills', 'ui', 'hygiene',
]

/**
 * What the Settings page should say when a change cannot be persisted.
 *
 * `mutate` is the path the plugin prefers: the Host validates the leaf against this
 * plugin's Config schema and the loader persists it. A profile whose `settings` service
 * is absent or refuses the namespace cannot use it, and the page must say what does work
 * instead of reporting a bare failure.
 * @param {'settings-unavailable' | 'rejected' | 'other'} reason
 */
export function explainWriteFailure(reason) {
  if (reason === 'settings-unavailable') {
    return '这个 profile 没有提供 config 写入服务，参数无法从这里保存。'
      + '请改在 cordis.patch.yml 的 memory-plus 条目下直接写 config。'
  }
  if (reason === 'rejected') {
    return '插件条目不是从配置文件加载的，Host 拒绝了这次写入，没有做任何改动。'
  }
  return '保存失败，没有做任何改动。'
}
