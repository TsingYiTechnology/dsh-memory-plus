/**
 * Settings surface tests: the editable list must match the live Config, and a submitted
 * value must never be stored with the wrong type.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GROUP_ORDER, RESTART_KEYS, SETTING_HINTS, SETTING_SPECS, coerceValue, describeSettings, explainWriteFailure, specFor } from '../lib/settings.js'
import { recallNoticeSummary } from '../lib/render.js'

let passed = 0
const failures = []
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error.message}`)
  }
}

const config = {
  enabled: true,
  unattended: false,
  store: { globalRoot: '~/.dsh-memory', projectDirName: '.dsh-memory', useProjectRoot: true },
  recall: {
    enabled: true,
    minLexical: 0.2,
    minTopic: 0,
    minScore: 0.35,
    requireTopicMatch: false,
    maxItemsPerTurn: 5,
    weights: { layer: 0.3, recency: 0.2, lexical: 0.25, confidence: 0.15, pinned: 0.05, topic: 0.05 },
    halfLifeDays: { 'user-rule': 0, 'project-rule': 0, 'project-note': 30, daily: 3, weekly: 60, skill: 60 },
  },
  gate: { credentials: true, maxEntryChars: 280 },
  relations: { enabled: true, maxDfRatio: 0.2, labelSupportRatio: 0.4 },
  astra: { enabled: true, threshold: 0.8 },
}

test('every spec key resolves from the live config or says null', () => {
  const groups = describeSettings(config)
  const items = groups.flatMap((group) => group.items)
  assert.equal(items.length, SETTING_SPECS.length)
  const lexical = items.find((item) => item.key === 'recall.minLexical')
  assert.equal(lexical.value, 0.2)
  const missing = items.find((item) => item.key === 'reminders.leadMinutes')
  assert.equal(missing.value, null, 'an unset path reports null, never undefined')
})

test('groups follow the display order and every group has a label', () => {
  const groups = describeSettings(config)
  for (const group of groups) {
    assert.ok(group.label && group.label !== group.id, `${group.id} has a label`)
  }
  const known = groups.map((group) => group.id)
  for (const id of known) {
    assert.ok(GROUP_ORDER.includes(id), `${id} is in the display order`)
  }
})

test('nested paths survive the round trip', () => {
  const groups = describeSettings(config)
  const weight = groups.flatMap((group) => group.items).find((item) => item.key === 'recall.weights.lexical')
  assert.equal(weight.value, 0.25)
  assert.deepEqual(weight.path, ['recall', 'weights', 'lexical'])
})

test('booleans coerce from their string form and reject anything else', () => {
  assert.deepEqual(coerceValue({ type: 'boolean' }, 'true'), { ok: true, value: true })
  assert.deepEqual(coerceValue({ type: 'boolean' }, 'false'), { ok: true, value: false })
  assert.equal(coerceValue({ type: 'boolean' }, 'yes').ok, false)
  assert.equal(coerceValue({ type: 'boolean' }, 1).ok, false)
})

test('numbers coerce from text and respect the declared bounds', () => {
  assert.deepEqual(coerceValue({ type: 'number', min: 0, max: 1 }, '0.35'), { ok: true, value: 0.35 })
  assert.deepEqual(coerceValue({ type: 'number' }, ''), { ok: false, reason: 'not-a-number' })
  assert.deepEqual(coerceValue({ type: 'number', min: 0, max: 1 }, 2), { ok: false, reason: 'above-max:1' })
  assert.deepEqual(coerceValue({ type: 'number', min: 0.5 }, 0.1), { ok: false, reason: 'below-min:0.5' })
})

test('integers reject fractions instead of silently truncating', () => {
  assert.deepEqual(coerceValue({ type: 'integer', min: 1, max: 20 }, '7'), { ok: true, value: 7 })
  assert.deepEqual(coerceValue({ type: 'integer' }, 7.5), { ok: false, reason: 'not-an-integer' })
})

test('enum values must be one of the declared options', () => {
  // A dropdown can only submit its own options; the server still refuses anything else,
  // so a hand-written request cannot store a value the panel would not offer.
  const spec = { type: 'enum', options: ['auto', 'off'] }
  assert.deepEqual(coerceValue(spec, 'off'), { ok: true, value: 'off' })
  const rejected = coerceValue(spec, 'rules')
  assert.equal(rejected.ok, false)
  assert.match(rejected.reason, /not-an-option/)
  assert.equal(coerceValue(spec, true).ok, false)
})

test('strings stay strings', () => {
  assert.deepEqual(coerceValue({ type: 'string' }, '~/.dsh-memory'), { ok: true, value: '~/.dsh-memory' })
  assert.equal(coerceValue({ type: 'string' }, 5).ok, false)
})

test('every editable row carries a hover explanation', () => {
  // An unexplained threshold is what makes a user guess. Hover help is only useful if it
  // covers every row, so completeness is asserted rather than assumed.
  const groups = describeSettings(config)
  const items = groups.flatMap((group) => group.items)
  const missing = items.filter((item) => typeof item.hint !== 'string' || item.hint.trim() === '')
  assert.deepEqual(missing.map((item) => item.key), [])
  for (const item of items) {
    assert.ok(item.hint.length <= 160, `${item.key} keeps its hint short enough to read on hover`)
  }
})

test('a hint explains behaviour, not the key spelling', () => {
  const groups = describeSettings(config)
  const items = groups.flatMap((group) => group.items)
  for (const item of items) {
    assert.ok(!item.hint.includes(item.key), `${item.key} does not just repeat its path`)
  }
})

test('list values accept newlines or arrays and remove duplicates', () => {
  const spec = { type: 'list' }
  assert.deepEqual(coerceValue(spec, 'CLAUDE.md\nAGENTS.md\n\nCLAUDE.md'), {
    ok: true,
    value: ['CLAUDE.md', 'AGENTS.md'],
  })
  assert.deepEqual(coerceValue(spec, ['a', ' b ', 'a']), { ok: true, value: ['a', 'b'] })
  assert.equal(coerceValue(spec, 42).ok, false)
  assert.equal(coerceValue(spec, 'x'.repeat(1)).ok, true)
})

test('the import source list is editable and has a hint', () => {
  const groups = describeSettings({ import: { sources: ['CLAUDE.md', 'AGENTS.md'] }, skills: {} })
  const item = groups.flatMap((group) => group.items).find((entry) => entry.key === 'import.sources')
  assert.equal(item.type, 'list')
  assert.deepEqual(item.value, ['CLAUDE.md', 'AGENTS.md'])
  assert.ok(item.hint.includes('扫描'))
})

test('store-root parameters are the only rows that need a plugin restart', () => {
  // The override layer is live, but an open agent keeps the roots it was created with.
  // The page must not present a moved store root as already in force.
  const items = describeSettings(config).flatMap((group) => group.items)
  const restart = items.filter((item) => item.restart).map((item) => item.key).sort()
  assert.deepEqual(restart, ['store.globalRoot', 'store.projectDirName', 'store.useProjectRoot'])
  for (const key of restart) assert.ok(RESTART_KEYS.has(key), `${key} is declared in RESTART_KEYS`)
  assert.equal(items.find((item) => item.key === 'recall.minScore').restart, false)
})

test('a refused write is explained in words, not left as an error code', () => {
  // The acknowledgement is the only thing the user sees; "write-failed" alone gives them
  // nothing to act on.
  assert.match(explainWriteFailure('settings-unavailable'), /cordis\.patch\.yml/)
  assert.match(explainWriteFailure('other'), /没有做任何改动/)
  assert.match(explainWriteFailure('rejected'), /没有做任何改动/)
})

test('reminder extraction switches are editable rows', () => {
  // Both switches are wired in lib/reminders.js and lib/distill.js; a switch a user cannot
  // reach from the panel is still a dead setting for most profiles.
  const items = describeSettings(config).flatMap((group) => group.items)
  const mode = items.find((item) => item.key === 'reminders.extract')
  assert.equal(mode.type, 'enum')
  assert.deepEqual(mode.options, ['auto', 'off'])
  assert.ok(mode.hint, 'the mode explains what auto and off mean')

  const model = items.find((item) => item.key === 'distill.extractReminders')
  assert.equal(model.type, 'boolean')
  assert.ok(model.hint, 'the boolean explains that only the model half is affected')
})

test('the panel renders enum rows as a select', () => {
  const client = readFileSync('client.js', 'utf8')
  assert.match(client, /item\.type === 'enum'/)
  assert.match(client, /item\.options/, 'the select is built from the declared options')
  assert.match(client, /item\.type === 'boolean' \|\| item\.type === 'enum'/, 'a discrete choice commits at once')
})

test('astra.mode is an enum row that does not promise to disable compaction', () => {
  const items = describeSettings(config).flatMap((group) => group.items)
  const mode = items.find((item) => item.key === 'astra.mode')
  assert.equal(mode.type, 'enum')
  assert.deepEqual(mode.options, ['coexist', 'prefer'])
  assert.match(mode.hint, /不会关闭/)
})

test('unattended is explained by what it actually suppresses', () => {
  // The row used to promise "no notices" while nothing changed. The hint now names the two
  // surfaces that stop and says the passive features continue.
  assert.match(SETTING_HINTS.unattended, /不创建定时提醒/)
  assert.match(SETTING_HINTS.unattended, /召回.*照常/)
  assert.match(SETTING_HINTS['reminders.createSchedule'], /无人值守/)
})

test('the recall badge names the injected count and honours ui.recallBadges', () => {
  // The summary is what Chat shows in the collapsed context row; without it the row is
  // only identified by its producer, which does not say "recall".
  assert.equal(recallNoticeSummary({ count: 3 }), '记忆召回 3 条')
  assert.equal(recallNoticeSummary({ count: 12, enabled: true }), '记忆召回 12 条')
  assert.equal(recallNoticeSummary({ count: 3, enabled: false }), null)
  assert.equal(recallNoticeSummary({ count: 0 }), null)
})

test('the last two P0 settings rows carry their real shapes', () => {
  const items = describeSettings(config).flatMap((group) => group.items)
  const deny = items.find((item) => item.key === 'gate.customDenyRegex')
  assert.equal(deny.type, 'list')
  assert.ok(deny.hint, 'the list explains what a matching regex does')
  assert.deepEqual(coerceValue(deny, 'foo\nbar\n').value, ['foo', 'bar'])

  const files = items.find((item) => item.key === 'astra.files')
  assert.equal(files.type, 'integer')
  assert.equal(files.min, 0)
  assert.equal(files.max, 50)
  assert.ok(files.hint)
})

test('specFor finds a spec and returns undefined for an unknown key', () => {
  assert.equal(specFor('recall.minLexical').type, 'number')
  assert.equal(specFor('recall.nope'), undefined)
})

test('the parameter page keeps only the root and store groups on the first level', () => {
  const client = readFileSync('client.js', 'utf8')
  assert.match(client, /const TOP_LEVEL_SETTING_GROUPS = \['root', 'store'\]/)
  assert.match(client, /const \[section, setSection\] = useState\(null\)/)
  assert.match(client, /className: 'gy-subpage-link'/)
  assert.match(client, /'← 返回参数'/)
  // The controls carry their own stylesheet: a reloaded entry can leave the page-level
  // style row stale, which is exactly how the first version shipped unstyled buttons.
  assert.match(client, /const SETTINGS_SUBPAGE_CSS/)
  assert.match(client, /'data-gy': 'settings-subpages'/)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
