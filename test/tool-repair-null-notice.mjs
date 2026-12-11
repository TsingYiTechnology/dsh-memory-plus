/**
 * The remediation tool must repair a session file and nothing else.
 *
 * The fixture is a real-shaped session: several zstd frames, each holding whole JSONL
 * lines, one of them the null-text recall notice from the bug. The test drives the CLI —
 * dry run leaves the bytes alone, --apply rewrites that row to a foldable empty string,
 * keeps every event and its seq, writes a backup, and a second run is a no-op.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const tool = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'repair-null-notice.mjs')
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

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

/** Concatenated frames -> their joined plain text (a fixture never hides magic bytes). */
function plainText(buffer) {
  const offsets = []
  let at = buffer.indexOf(MAGIC)
  while (at !== -1) {
    offsets.push(at)
    at = buffer.indexOf(MAGIC, at + 1)
  }
  let text = ''
  for (let i = 0; i < offsets.length; i += 1) {
    const stop = i + 1 < offsets.length ? offsets[i + 1] : buffer.length
    text += zstdDecompressSync(buffer.subarray(offsets[i], stop)).toString('utf8')
  }
  return text
}

function events(buffer) {
  return plainText(buffer).split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

if (typeof zstdCompressSync !== 'function') {
  console.log('skip: this Node.js has no built-in zstd (needs 22.15+)')
  process.exit(0)
}

const root = mkdtempSync(join(tmpdir(), 'gy-repair-'))
const sessionDir = join(root, 'sessions', '--E-Projects-demo--', 'session-abc')
mkdirSync(sessionDir, { recursive: true })
const sessionFile = join(sessionDir, 'session.v4.jsonl.zstd')

const header = { type: 'session', version: 4, id: 'session-abc', createdAt: 1, cwd: 'E:\\demo' }
const prompt = { type: 'user/message', seq: 0, data: { id: 'u1', role: 'user', content: [{ type: 'text', text: '你好' }] }, surfaceOp: 'append' }
const broken = {
  type: 'user/message',
  seq: 1,
  surfaceOp: 'append',
  data: {
    id: 'mem-abc-1',
    role: 'user',
    content: [{ type: 'text', text: null }],
    source: { kind: 'memory-plus', form: 'notice' },
  },
}
const reply = { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '在的' }] }, surfaceOp: 'append' }
const frame = (lines) => zstdCompressSync(Buffer.from(`${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8'))
// Frames before and after the bug: the rewrite must not flatten the framing or the seqs.
writeFileSync(sessionFile, Buffer.concat([frame([header, prompt]), frame([broken]), frame([reply])]))

function run(...extra) {
  return spawnSync(process.execPath, [tool, '--sessions', join(root, 'sessions'), ...extra], {
    cwd: join(dirname(tool), '..'),
    encoding: 'utf8',
  })
}

test('the dry run reports the broken row and leaves the file byte-identical', () => {
  const before = readFileSync(sessionFile)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /would repair/)
  assert.match(result.stdout, /mem-abc-1/)
  assert.deepEqual(readFileSync(sessionFile), before, 'a dry run must not write')
})

test('--apply makes the notice foldable without dropping the event or its seq', () => {
  const result = run('--apply')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /repair /)

  const kept = events(readFileSync(sessionFile))
  assert.equal(kept.length, 4, 'no event may disappear: the surface fold requires contiguous seqs')
  assert.deepEqual(kept.map((event) => event.seq), [undefined, 0, 1, 2])
  const notice = kept.find((event) => event.data?.id === 'mem-abc-1')
  assert.ok(notice, 'the repaired row is still there')
  assert.equal(notice.data.id, 'mem-abc-1')
  assert.equal(notice.data.source.kind, 'memory-plus')
  assert.equal(notice.data.content[0].text, '', 'the null text becomes an empty, foldable string')
  assert.ok(!plainText(readFileSync(sessionFile)).includes('"text":null'))

  const backups = readdirSync(sessionDir).filter((name) => name.includes('.null-notice-'))
  assert.equal(backups.length, 1, 'exactly one backup')
  const backup = events(readFileSync(join(sessionDir, backups[0])))
  assert.equal(backup.length, 4, 'the backup is the pre-repair file')
  assert.equal(backup.find((event) => event.data?.id === 'mem-abc-1').data.content[0].text, null)
})

test('a second --apply is a no-op', () => {
  const result = run('--apply')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /0 with broken notices/)
  assert.equal(readdirSync(sessionDir).filter((name) => name.includes('.null-notice-')).length, 1)
})

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
