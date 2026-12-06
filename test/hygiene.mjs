/**
 * Hygiene tests: journal retention (archive, never delete) and the read-path
 * credential filter.
 *
 * Both run against temp roots; nothing touches the real store.
 */
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveExpiredJournals, runRetention } from '../lib/hygiene.js'
import { ensureLayout } from '../lib/paths.js'
import { MemoryStore } from '../lib/store.js'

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

const DAY = 86_400_000

async function makeRoot() {
  const dir = await mkdtemp(join(tmpdir(), 'gy-hygiene-'))
  await ensureLayout(dir)
  return dir
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function ageFile(path, days, now) {
  const when = new Date(now - days * DAY)
  await utimes(path, when, when)
}

async function testRetention() {
  await test('expired daily and weekly journals move to archive/, recent ones stay', async () => {
    const root = await makeRoot()
    const now = Date.UTC(2026, 11, 6)
    try {
      const oldDaily = join(root, 'journal', 'daily', '2025-01-01.md')
      const newDaily = join(root, 'journal', 'daily', '2026-12-01.md')
      const oldWeekly = join(root, 'journal', 'weekly', '2025-W01.md')
      await writeFile(oldDaily, '# old\n- a\n')
      await writeFile(newDaily, '# new\n- b\n')
      await writeFile(oldWeekly, '# old week\n- c\n')
      await ageFile(oldDaily, 100, now)
      await ageFile(oldWeekly, 100, now)

      const moved = await archiveExpiredJournals({
        root,
        now,
        dailyRetentionDays: 30,
        weeklyRetentionDays: 30,
      })

      assert.equal(moved.length, 2)
      assert.equal(await exists(oldDaily), false)
      assert.equal(await exists(newDaily), true)
      assert.equal(await exists(join(root, 'archive', 'daily', '2025-01-01.md')), true)
      assert.equal(await exists(join(root, 'archive', 'weekly', '2025-W01.md')), true)
      assert.match(await readFile(join(root, 'archive', 'daily', '2025-01-01.md'), 'utf8'), /a/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await test('a disabled retention leaves every file in place', async () => {
    const root = await makeRoot()
    const now = Date.UTC(2026, 11, 6)
    try {
      const old = join(root, 'journal', 'daily', '2025-01-01.md')
      await writeFile(old, '- keep me\n')
      await ageFile(old, 100, now)
      const moved = await archiveExpiredJournals({ root, now, dailyRetentionDays: 0, weeklyRetentionDays: undefined })
      assert.equal(moved.length, 0)
      assert.equal(await exists(old), true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await test('an archive name collision gets a suffix instead of overwriting', async () => {
    const root = await makeRoot()
    const now = Date.UTC(2026, 11, 6)
    try {
      const old = join(root, 'journal', 'daily', '2025-01-01.md')
      await writeFile(old, '- second copy\n')
      await ageFile(old, 100, now)
      const archived = join(root, 'archive', 'daily', '2025-01-01.md')
      await mkdir(join(root, 'archive', 'daily'), { recursive: true })
      await writeFile(archived, '- first copy\n')

      await archiveExpiredJournals({ root, now, dailyRetentionDays: 30 })
      assert.equal(await exists(archived), true)
      assert.match(await readFile(archived, 'utf8'), /first copy/)
      assert.equal(await exists(join(root, 'archive', 'daily', '2025-01-01.1.md')), true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await test('runRetention covers both the global and the project root', async () => {
    const global = await makeRoot()
    const project = await makeRoot()
    const now = Date.UTC(2026, 11, 6)
    try {
      const g = join(global, 'journal', 'daily', '2025-01-01.md')
      const p = join(project, 'journal', 'daily', '2025-01-02.md')
      await writeFile(g, '- g\n')
      await writeFile(p, '- p\n')
      await ageFile(g, 100, now)
      await ageFile(p, 100, now)

      const results = await runRetention({
        roots: { global, project },
        config: { dailyRetentionDays: 30, weeklyRetentionDays: 30 },
        now,
      })
      assert.equal(results.length, 2)
      assert.equal(await exists(join(global, 'archive', 'daily', '2025-01-01.md')), true)
      assert.equal(await exists(join(project, 'archive', 'daily', '2025-01-02.md')), true)
    } finally {
      await rm(global, { recursive: true, force: true })
      await rm(project, { recursive: true, force: true })
    }
  })
}

async function testCredentialScan() {
  await test('the read path hides entries that contain a credential', async () => {
    const root = await makeRoot()
    try {
      await writeFile(
        join(root, 'journal', 'daily', '2026-12-06.md'),
        '# 2026-12-06\n\n## test\n- password=abcdef123\n- the build runs on node\n',
      )
      const roots = { global: root, project: null, wsKey: 'ws_test' }
      const scanning = new MemoryStore({ credentialScan: true })
      const blocked = await scanning.load(roots)
      assert.equal(blocked.entries.length, 1)
      assert.equal(blocked.credentialBlocked, 1)
      assert.match(blocked.entries[0].text, /build runs/)

      const open = new MemoryStore({ credentialScan: false })
      const all = await open.load(roots)
      assert.equal(all.entries.length, 2)
      assert.equal(all.credentialBlocked, 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await test('turning the filter off invalidates the cached snapshot', async () => {
    const root = await makeRoot()
    try {
      await writeFile(join(root, 'journal', 'daily', '2026-12-06.md'), '- token=abcdef123456\n')
      const roots = { global: root, project: null, wsKey: 'ws_test' }
      const store = new MemoryStore({ credentialScan: true })
      assert.equal((await store.load(roots)).entries.length, 0)
      store.setCredentialScan(false)
      assert.equal((await store.load(roots)).entries.length, 1)
      store.setCredentialScan(true)
      assert.equal((await store.load(roots)).entries.length, 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await test('the filter does not hide an ordinary fact that mentions a password policy', async () => {
    const root = await makeRoot()
    try {
      await writeFile(
        join(root, 'journal', 'daily', '2026-12-06.md'),
        '- the password policy is documented in the handbook\n',
      )
      const roots = { global: root, project: null, wsKey: 'ws_test' }
      const store = new MemoryStore({ credentialScan: true })
      const result = await store.load(roots)
      assert.equal(result.entries.length, 1)
      assert.equal(result.credentialBlocked, 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

await testRetention()
await testCredentialScan()

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
