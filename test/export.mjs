/**
 * Export tests: the snapshot is readable text, includes every portable layer, and
 * `redactOnExport` really removes credentials instead of only claiming to.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportMemory } from '../lib/export.js'
import { ensureLayout } from '../lib/paths.js'
import { redactSecrets, scanSecrets } from '../lib/gate.js'

let passed = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error.message}`)
  }
}

async function makeRoots() {
  const global = await mkdtemp(join(tmpdir(), 'gy-export-global-'))
  const project = await mkdtemp(join(tmpdir(), 'gy-export-project-'))
  await ensureLayout(global)
  await ensureLayout(project)
  return { global, project }
}

async function seed(roots) {
  await writeFile(join(roots.global, 'rules', 'user.md'), '- the user prefers terse answers\n')
  await writeFile(join(roots.global, 'skills', 'build.md'), '# build\n- run pnpm build\n')
  await writeFile(join(roots.global, 'journal', 'daily', '2026-12-06.md'), '- deploy key is password=abcdef123\n')
  await writeFile(join(roots.global, 'reminders', 'reminders.jsonl'), '{"id":"rem_1"}\n')
  await writeFile(join(roots.project, 'rules.md'), '- project uses pnpm\n')
  await writeFile(join(roots.project, 'notes', 'build.md'), '- tests run with pnpm test\n')
}

const FIXED = new Date('2026-12-06T14:30:00Z')

await test('an export writes every portable layer plus a manifest', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const result = await exportMemory({ roots, redact: true, now: FIXED })
    const manifest = JSON.parse(await readFile(join(result.dir, 'manifest.json'), 'utf8'))

    assert.equal(manifest.version, 1)
    assert.equal(manifest.redact, true)
    const paths = manifest.files.map((file) => file.path).sort()
    assert.deepEqual(paths, [
      'global/journal/daily/2026-12-06.md',
      'global/reminders/reminders.jsonl',
      'global/rules/user.md',
      'global/skills/build.md',
      'project/notes/build.md',
      'project/rules.md',
    ])
    for (const file of manifest.files) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/)
      assert.ok(file.bytes > 0)
    }
    assert.equal(await readFile(join(result.dir, 'project', 'rules.md'), 'utf8'), '- project uses pnpm\n')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('redactOnExport removes the secret from the copied file and flags it', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const result = await exportMemory({ roots, redact: true, now: FIXED })
    const daily = await readFile(join(result.dir, 'global', 'journal', 'daily', '2026-12-06.md'), 'utf8')
    assert.ok(!daily.includes('abcdef123'))
    assert.match(daily, /\[redacted:/)

    const record = result.files.find((file) => file.path === 'global/journal/daily/2026-12-06.md')
    assert.equal(record.redacted, true)
    assert.deepEqual(record.credentials, ['assigned-secret'])
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('with redaction off the raw file is copied verbatim', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const result = await exportMemory({ roots, redact: false, now: FIXED })
    const daily = await readFile(join(result.dir, 'global', 'journal', 'daily', '2026-12-06.md'), 'utf8')
    assert.match(daily, /password=abcdef123/)
    const record = result.files.find((file) => file.path === 'global/journal/daily/2026-12-06.md')
    assert.equal(record.redacted, false)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('redactSecrets covers assignment, key prefixes and whole private-key blocks', () => {
  assert.equal(scanSecrets('password=abcdef123').length > 0, true)
  assert.equal(redactSecrets('password=abcdef123').includes('abcdef123'), false)

  const key = 'sk-abcdefghijklmnopqrstuvwx'
  assert.equal(redactSecrets(`token ${key}`).includes(key), false)

  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEsecret\n-----END RSA PRIVATE KEY-----'
  assert.equal(redactSecrets(pem).includes('MIIEsecret'), false)
  assert.match(redactSecrets(pem), /\[redacted:private-key\]/)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
