/**
 * Settings surface for the 光忆 page (docs/ARCHITECTURE.md §5.6).
 *
 * The plugin's Config is a schemastery object, which the Host can project into a form. That
 * form lives in the host settings page, and this profile has that page disabled, so the
 * view carries its own parameter editor instead of depending on it.
 *
 * Two jobs:
 *  - flatten the nested Config into one editable list, keeping the path so a change is a
 *    single leaf write into the plugin's override layer rather than a whole-section replace;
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
  archive: '归档与状态',
  consolidation: '巩固',
}

/**
 * Parameters that only take full effect after the plugin entry restarts.
 *
 * The override layer is live immediately, but a session's roots are resolved at
 * activation: moving the store root cannot move an agent that is already open. Marking
 * these rows keeps "saved" from being read as "already in force".
 */
export const RESTART_KEYS = new Set(['store.globalRoot', 'store.projectDirName', 'store.useProjectRoot'])

/** One row per editable leaf. Tolerance bounds keep a typo from disabling the plugin. */export const SETTING_SPECS = [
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
  { path: ['recall', 'layers', 'daily'], label: '召回包含每日日志', type: 'boolean' },
  { path: ['recall', 'layers', 'weekly'], label: '召回包含每周日志', type: 'boolean' },
  { path: ['recall', 'layers', 'notes'], label: '召回包含项目笔记', type: 'boolean' },
  { path: ['recall', 'layers', 'skills'], label: '召回包含技能', type: 'boolean' },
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
  { path: ['distill', 'extractReminders'], label: '模型抽取提醒', type: 'boolean' },
  { path: ['distill', 'timeoutMs'], label: '超时（毫秒）', type: 'integer', min: 1000, max: 120000 },
  { path: ['distill', 'minTurnChars'], label: '最短沉淀轮次', type: 'integer', min: 0, max: 10000 },
  { path: ['distill', 'archiveSubagent'], label: '沉淀后归档子会话', type: 'boolean' },
  // gate
  { path: ['gate', 'credentials'], label: '凭证拦截', type: 'boolean' },
  { path: ['gate', 'promptInjection'], label: '提示词注入拦截', type: 'boolean' },
  { path: ['gate', 'repetition'], label: '复读拦截', type: 'boolean' },
  { path: ['gate', 'dirtyTokens'], label: '脏 token 拦截', type: 'boolean' },
  { path: ['gate', 'encoding'], label: '编码检查', type: 'boolean' },
  { path: ['gate', 'shape'], label: '形状检查', type: 'boolean' },
  { path: ['gate', 'maxEntryChars'], label: '单条最大字符', type: 'integer', min: 40, max: 2000 },
  { path: ['gate', 'customDenyRegex'], label: '自定义拒绝正则', type: 'list' },
  { path: ['gate', 'maxRepetitionRatio'], label: '复读比例上限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  { path: ['gate', 'duplicateSimilarity'], label: '重复相似度上限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  { path: ['gate', 'minPrintableRatio'], label: '可打印字符下限', type: 'number', min: 0.1, max: 1, step: 0.01 },
  // reminders
  { path: ['reminders', 'enabled'], label: '启用提醒', type: 'boolean' },
  { path: ['reminders', 'extract'], label: '提醒抽取模式', type: 'enum', options: ['auto', 'off'] },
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
  { path: ['astra', 'mode'], label: '交接模式', type: 'enum', options: ['coexist', 'prefer'] },
  { path: ['astra', 'itemsPerSegment'], label: '每段条数', type: 'integer', min: 1, max: 30 },
  { path: ['astra', 'itemChars'], label: '每段单条字符', type: 'integer', min: 40, max: 2000 },
  { path: ['astra', 'recentMessages'], label: '状态段消息数', type: 'integer', min: 1, max: 20 },
  { path: ['astra', 'files'], label: '交接引用文件数', type: 'integer', min: 0, max: 50 },
  { path: ['astra', 'minDeltaRatio'], label: '再次生成所需增量', type: 'number', min: 0.01, max: 0.5, step: 0.01 },
  { path: ['astra', 'archiveSearch'], label: '允许检索归档', type: 'boolean' },
  // skills / import
  { path: ['skills', 'promote'], label: '自动晋升技能', type: 'boolean' },
  { path: ['skills', 'minSupport'], label: '晋升所需出现次数', type: 'integer', min: 2, max: 20 },
  { path: ['skills', 'minSessions'], label: '晋升所需会话数', type: 'integer', min: 2, max: 20 },
  { path: ['skills', 'minConfidence'], label: '晋升置信度下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['import', 'scanOnFirstRun'], label: '首次扫描外部约定文件', type: 'boolean' },
  { path: ['import', 'minConfidence'], label: '导入候选置信度下限', type: 'number', min: 0, max: 1, step: 0.01 },
  { path: ['import', 'sources'], label: '导入来源路径', type: 'list' },
  // ui / hygiene
  { path: ['ui', 'wizard'], label: '显示欢迎向导', type: 'boolean' },
  { path: ['ui', 'recallBadges'], label: '显示召回标记', type: 'boolean' },
  { path: ['ui', 'diagnostics'], label: '页面诊断探针', type: 'boolean' },
  { path: ['hygiene', 'credentialScan'], label: '读取时凭证扫描', type: 'boolean' },
  { path: ['hygiene', 'redactOnExport'], label: '导出时脱敏', type: 'boolean' },
  { path: ['hygiene', 'dailyRetentionDays'], label: '每日日志保留（天）', type: 'integer', min: 7, max: 3650 },
  { path: ['hygiene', 'weeklyRetentionDays'], label: '每周日志保留（天）', type: 'integer', min: 30, max: 3650 },
  // consolidation
  { path: ['consolidation', 'enabled'], label: '启用巩固', type: 'boolean' },
  { path: ['consolidation', 'minFacts'], label: '巩固所需事实数', type: 'integer', min: 2, max: 20 },
  // archive: per-fact lifecycle
  { path: ['archive', 'enabled'], label: '启用自动归档', type: 'boolean' },
  { path: ['archive', 'autoRetainDays'], label: '单条事实保留（天，0=不归档）', type: 'integer', min: 0, max: 3650 },
  { path: ['archive', 'dormantAfterDays'], label: '闲置多久视为休眠（天，0=关闭）', type: 'integer', min: 0, max: 3650 },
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
  if (spec.type === 'enum') {
    const options = Array.isArray(spec.options) ? spec.options : []
    if (typeof raw !== 'string') return { ok: false, reason: 'not-an-option' }
    if (!options.includes(raw)) return { ok: false, reason: `not-an-option:${options.join('|')}` }
    return { ok: true, value: raw }
  }
  if (spec.type === 'string') {
    if (typeof raw !== 'string') return { ok: false, reason: 'not-a-string' }
    return { ok: true, value: raw }
  }
  if (spec.type === 'list') {
    let values
    if (Array.isArray(raw)) values = raw
    else if (typeof raw === 'string') values = raw.split(/\r?\n|,/)
    else return { ok: false, reason: 'not-a-list' }
    const cleaned = values
      .map((value) => String(value).trim())
      .filter((value) => value !== '')
    const unique = [...new Set(cleaned)]
    if (unique.length > 50) return { ok: false, reason: 'too-many-items' }
    return { ok: true, value: unique }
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
    const key = spec.path.join('.')
    const groupId = spec.path.length === 1 ? 'root' : spec.path[0]
    let group = groups.find((item) => item.id === groupId)
    if (!group) {
      group = { id: groupId, label: GROUP_LABELS[groupId] ?? groupId, items: [] }
      groups.push(group)
    }
    group.items.push({
      key,
      path: spec.path,
      label: spec.label,
      type: spec.type,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      options: spec.options,
      hint: SETTING_HINTS[key] ?? null,
      restart: RESTART_KEYS.has(key),
      value: readPath(config, spec.path) ?? null,
    })
  }
  return groups
}

/** Find the spec for one dotted key. */
export function specFor(key) {
  return SETTING_SPECS.find((spec) => spec.path.join('.') === key)
}

/**
 * One short explanation per editable row, shown on hover.
 *
 * Wording follows the plugin's own Config documentation, so the panel never promises more
 * than the code does. A test asserts every spec has an entry here: an unexplained setting is
 * how a user ends up guessing at a threshold.
 */
export const SETTING_HINTS = {
  enabled: '总开关。关闭后不再注册任何工具、命令、路由与监听。',
  unattended: '无人值守：不创建定时提醒、不在会话开场注入提醒；召回、沉淀与交接照常。',
  'store.globalRoot': '全局根目录：存放用户规则与跨项目历史。',
  'store.projectDirName': '项目根里创建的目录名，用来隔离各工作区的记忆。',
  'store.useProjectRoot': '工作区有项目根时启用项目层记忆；否则只用全局根。',
  'rules.systemSection': '把用户级规则注册为稳定的系统提示段，每轮都带着。',
  'rules.injectUserRules': '在进入步骤时注入用户规则（跨项目通用）。',
  'rules.injectProjectRules': '注入当前项目的规则（项目内约定）。',
  'recall.enabled': '每轮边界做零指令召回：不需要你提问，助手自己想起来。',
  'recall.minLexical': '词面命中的下限（0~1）。调高可减少无关条目被带入。',
  'recall.minTopic': '仅凭主题名命中的下限（0~1）；0 表示只要有主题重叠就接受。',
  'recall.minScore': '综合分数下限：低于它的条目不会被注入。',
  'recall.requireTopicMatch': '要求主题也必须命中，而不只是词面相似。',
  'recall.maxItemsPerTurn': '每轮最多注入几条记忆。',
  'recall.maxTokensPerTurn': '单次召回块的字符预算（1 个汉字记 1，约 4 个字母记 1）。',
  'recall.dedupeWindowTurns': '同一条记忆在多少轮内不重复注入。',
  'recall.situationMessages': '把最近几条用户消息折叠成「情境」，用于驱动召回。',
  'recall.situationChars': '从尾部保留多少字符的情境文本。',
  'recall.situationFiles': '从新消息里提取的文件路径数量。',
  'recall.hotDailyDays': '自动召回会考虑的最近若干天每日日志；更早的仍可搜索。',
  'recall.hotWeeklyWeeks': '自动召回会考虑的最近若干周每周日志。',
  'recall.layers.daily': '自动召回是否包含每日日志。',
  'recall.layers.weekly': '自动召回是否包含每周日志。',
  'recall.layers.notes': '自动召回是否包含项目笔记。',
  'recall.layers.skills': '自动召回是否包含技能条目。',
  'recall.weights.layer': '打分权重：层级越高越优先（规则 > 笔记 > 日志）。',
  'recall.weights.recency': '打分权重：越新越优先，按半衰期衰减。',
  'recall.weights.lexical': '打分权重：与当前情境的词面重合度。',
  'recall.weights.confidence': '打分权重：写入时的置信度。',
  'recall.weights.pinned': '打分权重：被置顶的条目额外加分。',
  'recall.weights.topic': '打分权重：主题匹配程度。',
  'recall.halfLifeDays.user-rule': '用户规则的新鲜度半衰期（天）。0 表示永不衰减。',
  'recall.halfLifeDays.project-rule': '项目规则的新鲜度半衰期（天）。0 表示永不衰减。',
  'recall.halfLifeDays.project-note': '项目笔记的新鲜度半衰期（天）。',
  'recall.halfLifeDays.daily': '每日日志的新鲜度半衰期（天）。',
  'recall.halfLifeDays.weekly': '每周日志的新鲜度半衰期（天）。',
  'recall.halfLifeDays.skill': '技能条目的新鲜度半衰期（天）。',
  'distill.enabled': '每轮结束时由后台子代理静默沉淀，不阻塞对话。',
  'distill.provider': '使用的子代理 provider 名称（注册在 ctx.subagents 上）。',
  'distill.model': '做「留/弃」判断用的便宜模型；留空则沿用会话模型。',
  'distill.timeoutMs': '单次沉淀的超时时间。超时即放弃本轮，不影响对话。',
  'distill.minTurnChars': '短于这个长度的轮次不值得沉淀。',
  'distill.archiveSubagent': '沉淀用的子智能体跑完后自动归档，避免每轮留一个子会话在列表里。',
  'distill.extractReminders': '沉淀时让模型顺带抽取提醒；关闭后只保留正则抽取，prompt 与输出 schema 也不再要求 reminders。',
  'gate.credentials': '拦截包含凭证的内容，避免密钥进入记忆。',
  'gate.promptInjection': '拦截形如提示词注入的内容。',
  'gate.repetition': '拦截复读式的重复文本。',
  'gate.dirtyTokens': '拦截含乱码 / 替换字符的文本。',
  'gate.encoding': '检查编码是否有效（无效 UTF-8 会被拒绝）。',
  'gate.shape': '结构检查：过短、过长或形状不对的条目不写入。',
  'gate.maxEntryChars': '单条事实的最大字符数。',
  'gate.customDenyRegex': '每行一个正则；命中的事实在写入时被拒绝。',
  'gate.maxRepetitionRatio': '字符 n-gram 重复率超过它，判定为复读。',
  'gate.duplicateSimilarity': '与已有条目的词项相似度超过它，视为重复陈述。',
  'gate.minPrintableRatio': '可打印字符占比低于它，判定为乱码。',
  'reminders.enabled': '从对话中抽取出截止日期与承诺，并按时提醒。',
  'reminders.extract': 'auto 从每轮对话抽取提醒；off 关闭抽取，正则与模型两路都不再产生新提醒。',
  'reminders.leadMinutes': '在截止时间前多少分钟开始提醒。',
  'reminders.createSchedule': '为每条提醒创建持久的调度任务（跨会话保留）；无人值守模式下不创建。',
  'reminders.sessionHelloInject': '在会话开始时的上下文里显示即将到期的提醒；无人值守模式下不注入。',
  'relations.enabled': '发现记忆之间、主题之间、工作区之间的关联。',
  'relations.maxDfRatio': '一个键出现在超过这个比例的事实里，就视为泛词，不再用于连边。',
  'relations.minSharedKeys': '两条记忆至少共享这么多个锚点才会连边。',
  'relations.minEdgeScore': '归一化重合度低于它的连边会被丢弃。',
  'relations.minCommunitySize': '多少条事实聚在一起才算一个主题。',
  'relations.maxBucket': '倒排桶大于这个规模就跳过：单个键不足以断言一个主题。',
  'relations.gramWeight': '一条共享短语片段给连边贡献的权重。',
  'relations.labelSupportRatio': '社区中提起该键的比例达到它，才能用这个键给主题命名。',
  'relations.labelIdentifierBoost': '标签权重：标识符类键的加成倍数。',
  'relations.minSharedAnchors': '判定两个工作区共享技术栈所需的共享锚点数。',
  'relations.minWorkspaceWeight': '工作区之间低于此权重的关系不报告。',
  'astra.enabled': '接近上下文上限时，分段写交接笔记并注入指针。',
  'astra.threshold': '上下文占用比例达到它时触发交接（0.8 表示 80%）。',
  'astra.mode': 'coexist 与宿主压缩并存；prefer 更早写交接笔记并要求模型优先依据笔记，但不会关闭宿主的自动压缩。',
  'astra.itemsPerSegment': '每个交接段写入几条记忆。',
  'astra.itemChars': '交接段里单条记忆的最大字符数。',
  'astra.recentMessages': '「当前状态」段引用最近几条消息。',
  'astra.files': '交接笔记「关键文件与命令」段保留的文件条数；0 表示不留。',
  'astra.minDeltaRatio': '上下文再增长多少比例才值得生成下一段。',
  'astra.archiveSearch': '允许在历史归档中检索（供交接与召回使用）。',
  'skills.promote': '把反复出现且有多个会话证据的日志事实自动晋升为技能。',
  'skills.minSupport': '一条事实至少被独立记录多少次才可晋升。',
  'skills.minSessions': '一条事实至少出现在多少个不同会话里才可晋升。',
  'skills.minConfidence': '晋升所需的置信度下限。',
  'import.scanOnFirstRun': '首次进入一个工作区时扫描 CLAUDE.md 等外部约定文件。',
  'import.minConfidence': '导入候选的置信度下限：项目符号 0.45，普通段落 0.30。',
  'import.sources': '相对项目根的扫描路径，一行一个；可以是文件或目录。',
  'ui.wizard': '首次打开时显示欢迎向导。',
  'ui.recallBadges': '在对话的上下文行里给召回标注「记忆召回 N 条」。',
  'ui.diagnostics': '注入页面诊断探针，便于排查渲染与层级问题。',
  'hygiene.credentialScan': '读取记忆时再扫一遍凭证，命中则不展示。',
  'hygiene.redactOnExport': '导出记忆时自动脱敏。',
  'hygiene.dailyRetentionDays': '每日日志保留天数，超期归档。',
  'hygiene.weeklyRetentionDays': '每周日志保留天数，超期归档。',
  'consolidation.enabled': '把同一主题的多条日志事实汇总成一条抽象结论，写在项目笔记里；原始事实保留。',
  'consolidation.minFacts': '一个主题至少要有几条事实才写结论。',
  'archive.enabled': '按单条事实自动归档过期内容；规则、固定条目与显式写入永不自动归档。',
  'archive.autoRetainDays': '单条日志事实多久没被提到就归档（0 关闭）。归档不删除，/memory restore 可还原。',
  'archive.dormantAfterDays': '单条日志事实闲置多久后读作休眠：仍可搜索到，但不再自动召回（0 关闭）。',
}

/** Group order for the UI: switches first, then behaviour, then plumbing. */
export const GROUP_ORDER = [
  'root', 'recall', 'distill', 'reminders', 'relations', 'astra',
  'gate', 'store', 'rules', 'import', 'skills', 'ui', 'hygiene', 'archive', 'consolidation',
]

/**
 * What the Settings page should say when a change cannot be persisted.
 *
 * The plugin writes its own override layer, so the usual causes are an activation that
 * has no write path and a filesystem that refuses the file. Either way the page must say
 * what happened and that nothing changed, instead of showing a bare machine code. The
 * branches stay distinct because the next step differs.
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
