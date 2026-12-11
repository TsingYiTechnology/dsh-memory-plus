#!/usr/bin/env node
/**
 * Run every test suite in test/ in one process tree.
 *
 * Each suite is a standalone Node script that exits non-zero on failure. Running
 * them one by one keeps a failure from hiding the suites after it, and keeps the
 * output of the failing suite visible in CI logs.
 *
 * Usage:
 *   node scripts/run-tests.mjs             # all suites
 *   node scripts/run-tests.mjs smoke gate  # only suites whose name contains a filter
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(root, 'test')
const filters = process.argv.slice(2)

const suites = readdirSync(testDir)
  .filter((name) => name.endsWith('.mjs'))
  .sort()
  .filter((name) => filters.length === 0 || filters.some((filter) => name.includes(filter)))

if (suites.length === 0) {
  console.error(`No test suite matched: ${filters.join(', ') || '(none)'}`)
  process.exit(1)
}

const failed = []
for (const suite of suites) {
  console.log(`\n=== ${suite} ===`)
  // stdio: 'inherit' keeps the suite's own pass/fail lines in order and avoids a
  // pipe buffer that a chatty suite could fill.
  // The reminder suites assert Shanghai wall-clock times, while extraction follows the
  // host's local zone. Pinning the zone here keeps a UTC CI runner and a +08:00 laptop
  // agreeing; without it those two suites fail on every GitHub Actions run.
  const result = spawnSync(process.execPath, [join(testDir, suite)], {
    cwd: root,
    env: { ...process.env, NO_COLOR: '1', TZ: 'Asia/Shanghai' },
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(`could not start ${suite}: ${result.error.message}`)
    failed.push(suite)
    continue
  }
  if (result.status !== 0) failed.push(suite)
}

console.log(`\n${suites.length - failed.length}/${suites.length} suites passed`)
if (failed.length > 0) {
  console.error(`failed: ${failed.join(', ')}`)
  process.exit(1)
}
