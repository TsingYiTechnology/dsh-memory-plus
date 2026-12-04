/**
 * Module-shape guard: the plugin entry is an ES module, so a bare `require()` anywhere in
 * the Host half throws a ReferenceError the moment apply() runs and takes the entire
 * plugin down. That failure mode is invisible to the pure-function suites, which is how it
 * reached a running install; this test closes the gap statically.
 *
 * It also checks the cheap invariants an ES module must satisfy to load at all.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
const hostFiles = [
  'index.js',
  ...readdirSync('lib')
    .filter((name) => name.endsWith('.js'))
    .map((name) => join('lib', name)),
  ...readdirSync(join('lib', 'relations'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => join('lib', 'relations', name)),
]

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

/** Strip line and block comments so commented-out code does not trip the scan. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

test('the package declares an ES module', () => {
  assert.equal(packageJson.type, 'module')
})

test('no Host-half file calls require()', () => {
  const offenders = []
  for (const file of hostFiles) {
    const source = stripComments(readFileSync(file, 'utf8'))
    // `require(` as a call: not a property access and not inside a string we care about.
    const match = /(^|[^.\w])require\s*\(/.exec(source)
    if (match) offenders.push(file)
  }
  assert.deepEqual(offenders, [], `these files use require() inside an ES module: ${offenders.join(', ')}`)
})

test('no Host-half file uses module.exports or __dirname', () => {
  const offenders = []
  for (const file of hostFiles) {
    const source = stripComments(readFileSync(file, 'utf8'))
    if (/\bmodule\.exports\b/.test(source) || /\b__dirname\b/.test(source) || /\b__filename\b/.test(source)) {
      offenders.push(file)
    }
  }
  assert.deepEqual(offenders, [])
})

test('every relative import names a file that exists', () => {
  const missing = []
  for (const file of hostFiles) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/from '(\.[^']+)'/g)) {
      const specifier = match[1]
      const resolved = specifier.startsWith('./')
        ? join(file, '..', specifier)
        : join(file, '..', specifier)
      try {
        readFileSync(resolved)
      } catch {
        missing.push(`${file} -> ${specifier}`)
      }
    }
  }
  assert.deepEqual(missing, [])
})

test('the entry exports what the loader requires', () => {
  const source = readFileSync('index.js', 'utf8')
  assert.match(source, /export function apply\s*\(/, 'apply must be a named export')
  assert.match(source, /export const Config\b/, 'Config must be exported for the settings schema')
  assert.match(source, /export const inject\b/, 'inject declares the hard dependencies')
})

test('the bundle patch points at this package name', () => {
  const patch = readFileSync('cordis.patch.yml', 'utf8')
  assert.ok(patch.includes(packageJson.name), 'the patch row names this package')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
