/**
 * The release tarball is the only thing a user downloads, and the unpacked directory
 * is all they have: if `package.json` "files" stops listing a file the guides need,
 * release.yml notices only when a tag is pushed. This suite packs the way the release
 * does and asserts the same contract at PR time.
 *
 * Run: node test/pack-contract.mjs
 *
 * Children inherit stdout and write to files, never to pipes: inside a confined
 * executor, spawning a child whose stdio is piped fails with EPERM, and that is also
 * why this suite cannot capture the packer's output the way other suites do.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// Keep this list in step with the "Verify packed file list" step in
// .github/workflows/release.yml; the release verifies it again on the real tag.
const REQUIRED = [
  'package/package.json',
  'package/index.js',
  'package/client.js',
  'package/cordis.patch.yml',
  'package/icon.svg',
  'package/locale/zh.json',
  'package/locale/en.json',
  'package/docs/DETAIL.md',
  'package/INSTALL.md', // offline copy of the install guide
  'package/README.md',
  'package/lib/engine.js',
]

// Only pnpm can pack: npm ignores the pnpm-specific "files" behaviour this repo
// relies on. A machine without pnpm skips instead of failing; CI and the release
// workflow always have it.
function pnpmAvailable() {
  if (process.env.npm_execpath && /pnpm/i.test(process.env.npm_execpath)) return true
  const exe = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const onPath = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
  return onPath.some((dir) => dir && existsSync(join(dir, exe)))
}
if (!pnpmAvailable()) {
  console.log('SKIP pack contract: pnpm not found (CI and the release workflow always have it)')
  process.exit(0)
}

// `shell` makes the run go through cmd.exe / sh, which is what lets an npm-installed
// pnpm.cmd shim run at all; on POSIX runners pnpm is a plain executable.
const shell = process.platform === 'win32'

const outDir = mkdtempSync(join(tmpdir(), 'gy-pack-contract-'))
let listing = null
let packError = null
try {
  try {
    // stderr goes to a file, not a pipe: a child that inherits stdout but keeps stderr
    // as a pipe cannot be spawned inside a confined executor, and the packer's own
    // words are what a red suite needs to show.
    const errFile = join(outDir, 'pack-err.txt')
    execFileSync('pnpm', ['pack', '--pack-destination', outDir], {
      cwd: root,
      shell,
      stdio: ['ignore', 'inherit', openSync(errFile, 'w')],
    })
    const tarball = readdirSync(outDir).find((name) => name.endsWith('.tgz'))
    assert.ok(tarball, 'pnpm pack produced no .tgz')
    // `tar` is a real executable on every runner (Windows 10+ ships bsdtar); its listing
    // goes to a file for the same reason its stderr would not be capturable.
    const listFile = join(outDir, 'listing.txt')
    execFileSync('tar', ['-tzf', join(outDir, tarball)], {
      cwd: outDir,
      stdio: ['ignore', openSync(listFile, 'w'), 'inherit'],
    })
    listing = readFileSync(listFile, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch (error) {
    packError = readFileSync(join(outDir, 'pack-err.txt'), 'utf8').trim().split('\n').slice(-6).join('\n')
    // EPERM/ENOENT is the host sandbox refusing to spawn a child, not a broken
    // package: report a skip rather than a red suite on such a machine.
    if (error.code === 'EPERM' || error.code === 'ENOENT') {
      console.log(`SKIP pack contract: the host sandbox refuses to spawn a child process here (${error.code})`)
      process.exit(0)
    }
    // Show the packer's own words: the assertion below cannot carry child output.
    if (packError) process.stderr.write(`${packError}\n`)
    if (error.code === null) packError = packError || 'pnpm pack exited non-zero'
  }
} finally {
  rmSync(outDir, { recursive: true, force: true })
}

test('pnpm pack succeeds', () => {
  assert.equal(packError, null, packError || 'pnpm pack failed')
})

test('the tarball carries every file the release verifies', () => {
  assert.ok(listing, 'no tarball listing')
  const missing = REQUIRED.filter((entry) => !listing.includes(entry))
  assert.deepEqual(missing, [])
})

test('the install guide travels with the plugin', () => {
  assert.ok(listing?.includes('package/INSTALL.md'), 'INSTALL.md is not in the tarball')
  assert.ok(packageJson.files?.includes('INSTALL.md'), 'package.json "files" no longer lists INSTALL.md')
})

test('the tarball stays a single package/ layer', () => {
  // Every entry must live under package/; a stray top-level file would unpack
  // beside the plugin instead of inside it.
  const stray = (listing ?? []).filter((entry) => !entry.startsWith('package/'))
  assert.deepEqual(stray, [])
})

test('dev-only trees never ship', () => {
  for (const forbidden of ['package/test/', 'package/scripts/', 'package/node_modules/', 'package/pnpm-lock.yaml']) {
    assert.ok(!(listing ?? []).some((entry) => entry === forbidden || entry.startsWith(forbidden)), forbidden)
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
