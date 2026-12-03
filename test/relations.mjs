/**
 * Relation tests (M5): key extraction and the fact graph.
 *
 * These pin down the three findings the prototypes produced, so the same mistakes
 * cannot quietly return:
 *   1. raw CJK bigrams are not terms ("户要" must never appear)
 *   2. the `topic` field is not the topic (labels come from content)
 *   3. "shared key -> connected components" collapses the whole store
 */
import assert from 'node:assert/strict'
import {
  buildTermDict,
  extractKeys,
  isGenericTerm,
  isStrongKey,
  keyTerm,
  keyWeight,
  anchorKeys,
  buildDf,
} from '../lib/relations/keys.js'
import { GRAPH_DEFAULTS, buildGraph, communityLabel, relatedCommunities, relatedFacts } from '../lib/relations/graph.js'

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

const dict = buildTermDict()

/**
 * Filler facts diluting every key below the 20% df gate.
 *
 * The graph's document-frequency gate is proportional: with only six facts, a key
 * shared by two of them already appears in 33% and is correctly ignored. Tests
 * therefore pad the corpus so the facts under test stay rare, which is the real
 * condition the gate was calibrated for.
 */
const filler = Array.from({ length: 30 }, (_, i) => ({
  id: 'zz' + i,
  text: '独立样本' + i + '号：与主题无关的描述',
  keys: { strong: ['sym:independent' + i + 'Anchor'], terms: ['term:extra' + i], grams: [] },
}))

const make = (id, text) => ({ id, text, keys: extractKeys(text, dict) })
/** Distinct filler per call, so unrelated graphs never share keys by accident. */
let fillerGeneration = 0
const freshFiller = () => {
  fillerGeneration += 1
  return Array.from({ length: 30 }, (_, i) => ({
    id: 'zz' + fillerGeneration + '_' + i,
    text: '独立样本' + i + '号',
    keys: { strong: ['sym:independent' + fillerGeneration + '_' + i + 'Anchor'], terms: ['term:extra' + fillerGeneration + '_' + i], grams: [] },
  }))
}
/** Build a graph whose facts under test are diluted by unrelated filler. */
const graphOf = (facts, options) => buildGraph([...facts, ...freshFiller()], options)

test('identifiers become strong keys', () => {
  // A command needs to be an inline code span, the way facts actually carry it.
  const keys = extractKeys('修改 lib/store.js 后跑 `pnpm -r build`，reasoningEfforts: 配置要检查 makeFactId', dict)
  assert.ok(keys.strong.includes('file:lib/store.js'), keys.strong.join(','))
  assert.ok(keys.strong.includes('sym:makeFactId'), keys.strong.join(','))
  assert.ok(keys.strong.includes('cfg:reasoningEfforts'), keys.strong.join(','))
  assert.ok(keys.strong.includes('cmd:pnpm -r build'), keys.strong.join(','))
  assert.ok(keys.strong.every(isStrongKey))
})

test('raw CJK bigram fragments are never emitted as terms', () => {
  // The first prototype cut every run into bigrams and produced these exact fragments.
  const keys = extractKeys('用户要求刷新页面才会加载新的模块表', dict)
  const terms = keys.terms.map(keyTerm)
  for (const fragment of ['户要', '求刷', '新页', '的模']) {
    assert.ok(!terms.includes(fragment), `fragment "${fragment}" leaked: ${terms.join(',')}`)
  }
  // Real dictionary terms survive.
  assert.ok(terms.includes('刷新'), terms.join(','))
  assert.ok(terms.includes('页面'), terms.join(','))
})

test('a short CJK run produces only dictionary terms', () => {
  const keys = extractKeys('层级排查', dict)
  // A 3-character run has no room for a 4-gram and must not be cut into bigrams.
  const short = extractKeys('刷新', dict)
  assert.equal(short.grams.length, 0, short.grams.join(','))
  assert.ok(keys.terms.map(keyTerm).includes('层级'))
  // Fragments of a 4+ character run still never appear as terms.
  assert.ok(!keys.terms.map(keyTerm).includes('层级排'))
})

test('long CJK runs produce 4-gram phrases in the secondary tier', () => {
  const keys = extractKeys('这是一个完全没有词典命中的长句子用来测试四元组兜底', dict)
  assert.ok(keys.grams.length > 0)
  assert.ok(keys.grams.every((gram) => gram.startsWith('gram:')))
  assert.ok(keys.grams.every((gram) => [...keyTerm(gram)].length === 4))
})

test('generic terms cannot create a link but may still label', () => {
  assert.ok(isGenericTerm('文件'))
  assert.ok(isGenericTerm('记忆'))
  assert.ok(!isGenericTerm('截断'))
  const keys = extractKeys('这个文件里的记忆', dict)
  assert.ok(keys.terms.length > 0, 'generic terms are still extracted')
  assert.deepEqual(anchorKeys(keys), [], 'but they are not anchors')
})

test('the graph never collapses into one community', () => {
  // Ten facts about two unrelated subjects, plus one phrase shared by all.
  const facts = []
  for (let i = 0; i < 5; i += 1) facts.push(make(`a${i}`, `截断问题第${i}次，slice 处理 utf-16 代理对`))
  for (let i = 0; i < 5; i += 1) facts.push(make(`b${i}`, `分支推送第${i}次，GitHub Desktop 处理凭据`))
  facts.push(make('c0', '截断和分支都记一下'))
  const graph = graphOf(facts)
  assert.ok(graph.communities.length >= 2, `expected >=2 communities, got ${graph.communities.length}`)
  assert.ok(graph.communities.length <= facts.length, 'no single-community collapse')
  const largest = graph.communities[0]
  assert.ok(largest.size < facts.length, 'one community must not swallow everything')
})

test('communities are found from content, not from any topic field', () => {
  const facts = [
    make('a1', '旧实现用 slice 按 UTF-16 截断，切坏 emoji 代理对'),
    make('a2', '截断改为 truncateCodePoints，按码点切分不再切坏代理对'),
    make('a3', 'slice 截断落盘后变成 U+FFFD，需要修掉'),
    make('b1', '分支 feat/m5-relations 从 main 切出，提交前先跑测试'),
    make('b2', 'main 分支合并用 squash，提交标题控制在 72 字符'),
    make('b3', '推送分支需要 force-with-lease，避免覆盖远端提交'),
  ]
  const graph = graphOf(facts)
  const labelled = graph.communities.map((community) => community.label.join(' '))
  // The two subjects must be discoverable from their content vocabulary.
  assert.ok(labelled.some((text) => /截断|slice|truncateCodePoints|代理/.test(text)), labelled.join(' || '))
  assert.ok(labelled.some((text) => /分支|main|提交|推送|squash/.test(text)), labelled.join(' || '))
})

test('a community label reflects the keys its members actually share', () => {
  // Facts long enough to share more than one anchor, the way real memories are.
  const facts = [
    make('a1', '截断按 UTF-16 会切坏代理对，需要按码点修复，代理对落盘之后变成替换字符'),
    make('a2', '截断改成按码点切分，代理对不再被切开，落盘之后检查替换字符'),
    make('a3', '截断问题落盘成替换字符，代理对被切开的根本原因是按码点前先切了 UTF-16'),
  ]
  const graph = graphOf(facts)
  const group = graph.communities.find((community) => community.members.includes('a1'))
  assert.ok(group, 'the three facts must form one community')
  assert.ok(group.label.some((term) => term.includes('截断')), group.label.join(','))
})

test('relatedFacts explains the link with the keys that caused it', () => {
  const facts = [
    make('a1', '修改 lib/store.js 里的 identity 逻辑'),
    make('a2', 'lib/store.js 的 identity 归并要保证幂等'),
    make('a3', '完全无关的一条：今天天气不错适合出门'),
  ]
  const graph = graphOf(facts)
  const related = relatedFacts(graph, 'a1', 5)
  assert.ok(related.length >= 1)
  assert.equal(related[0].id, 'a2')
  assert.ok(related[0].via.some((key) => key.includes('lib/store.js')), related[0].via.join(','))
})

test('relatedCommunities never reports the community itself', () => {
  const facts = [
    make('a1', '截断 slice 代理对问题'),
    make('a2', '截断 truncateCodePoints 修复'),
    make('a3', '截断 U+FFFD 落盘'),
    make('b1', '截断相关的分支提交记录'),
    make('b2', '截断分支修完要推送'),
    make('b3', '截断分支 merge 到 main'),
  ]
  const graph = graphOf(facts)
  if (graph.communities.length < 1) return
  const id = graph.communities[0].id
  const related = relatedCommunities(graph, id)
  assert.ok(!related.some((entry) => entry.id === id), 'self must not appear')
})

test('keys present in too many facts are down-weighted to zero', () => {
  // The gate is proportional, so it is exercised on a corpus where 20% is meaningful.
  const docs = []
  for (let i = 0; i < 10; i += 1) docs.push(['term:common'])
  docs.push(['term:rare'])
  const df = buildDf(docs)
  assert.equal(keyWeight('term:common', df, 11, 0.2), 0, 'present in 91% of facts -> no signal')
  assert.ok(keyWeight('term:rare', df, 11, 0.2) > 0, 'present in 9% -> usable')
})

test('the graph is deterministic across runs', () => {
  const facts = [
    make('a1', '截断 slice 问题'), make('a2', '截断按码点修复'),
    make('a3', '截断落盘代理对'), make('b1', '分支提交流程'),
    make('b2', '分支推送凭据'), make('b3', '分支合并规范'),
  ]
  const one = buildGraph(facts)
  const two = buildGraph(facts.map((fact) => ({ ...fact })))
  assert.deepEqual(one.communities.map((c) => [c.id, c.size]), two.communities.map((c) => [c.id, c.size]))
  assert.equal(one.edges.length, two.edges.length)
})

test('an empty store builds an empty graph instead of throwing', () => {
  const graph = buildGraph([])
  assert.equal(graph.edges.length, 0)
  assert.equal(graph.communities.length, 0)
  assert.equal(graph.stats.facts, 0)
  // An empty result must be explainable, never just surprising.
  for (const field of ['keys', 'gatedKeys', 'skippedBuckets', 'isolated', 'covered']) {
    assert.equal(typeof graph.stats[field], 'number', `stats.${field} must be reported`)
  }
})

test('an empty graph explains itself when every key is too common', () => {
  // Every fact shares the same vocabulary, so no key can separate any pair.
  const facts = Array.from({ length: 40 }, (_, i) => ({
    id: 'u' + i,
    text: '共同词',
    keys: { strong: [], terms: ['term:共同词'], grams: [] },
  }))
  const graph = buildGraph(facts)
  assert.equal(graph.edges.length, 0, 'a corpus of one repeated key has no structure')
  assert.ok(graph.stats.gatedKeys > 0, 'the reason must be reported, not silently empty')
})

test('single facts and blank text are handled', () => {
  assert.deepEqual(extractKeys('', dict), { strong: [], terms: [], grams: [] })
  const graph = buildGraph([make('only', '一条孤立的记忆')])
  assert.equal(graph.edges.length, 0)
  assert.equal(graph.communities.length, 0)
  assert.equal(graph.stats.isolated, 1)
})

test('a community below minCommunitySize stays isolated', () => {
  const facts = [make('a1', '截断 slice 问题'), make('a2', '截断按码点修复')]
  const graph = buildGraph(facts, { minCommunitySize: 3 })
  assert.equal(graph.communities.length, 0)
  assert.equal(graph.stats.isolated, 2)
})

test('identifiers outrank generic terms in a shared label', () => {
  // "文件" is generic; the symbol is what the three facts are really about.
  const facts = [
    make('a1', 'reasoningEfforts 配置在文件里，等级写在模型条目中'),
    make('a2', 'reasoningEfforts 的文件配置要改，等级写在模型条目里'),
    make('a3', 'reasoningEfforts 这个文件说明，等级写在模型条目中'),
  ]
  const graph = graphOf(facts)
  const group = graph.communities.find((community) => community.members.includes('a1'))
  assert.ok(group, 'the three facts must land in one community')
  assert.equal(group.label[0], 'reasoningEfforts', group.label.join(','))
})

test('defaults match the thresholds validated on the real store', () => {
  assert.equal(GRAPH_DEFAULTS.maxDfRatio, 0.2)
  assert.equal(GRAPH_DEFAULTS.minCommunitySize, 3)
  assert.equal(GRAPH_DEFAULTS.maxBucket, 30)
})

test('communityLabel returns at most the requested number of terms', () => {
  const keysPerFact = [{ strong: ['a', 'b', 'c', 'd'].map((k) => `sym:${k}`), terms: [], grams: [] }]
  const weights = new Map([...keysPerFact[0].strong].map((k) => [k, 2]))
  const label = communityLabel([0], keysPerFact, weights, 2)
  assert.ok(label.length <= 2)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
