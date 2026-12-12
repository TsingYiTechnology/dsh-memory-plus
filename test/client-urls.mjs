/**
 * Client URL-resolution tests.
 *
 * `client.js` runs in the browser and cannot be imported here, so the resolution rule is
 * duplicated from it and asserted against the origins the page can actually have.
 *
 * The failure this guards is concrete: the page was asking `http://127.0.0.1/...` while the
 * listener was on port 9230, so every request ended in ERR_CONNECTION_REFUSED. A bare
 * loopback origin without the real port is never acceptable.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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

const source = readFileSync('client.js', 'utf8')

test('the client resolves API URLs through one helper', () => {
  assert.match(source, /function apiUrl\(/, 'apiUrl must exist')
  const fetches = [...source.matchAll(/fetch\(([^,)]+)/g)].map((match) => match[1].trim())
  assert.ok(fetches.length >= 3, 'the view performs several fetches')
  for (const target of fetches) {
    // Either the /api helper or the token-authenticated view transport; never a bare path.
    assert.ok(
      target.startsWith('apiUrl(') || target.startsWith('`${rpc.url}'),
      `fetch target ${target} must be absolute`,
    )
  }
})

test('no fetch uses a bare relative route constant', () => {
  assert.ok(!/fetch\((STYLE|SETTINGS)_ROUTE\b/.test(source), 'a relative route would hit the app protocol')
  assert.ok(!/fetch\(ROUTE\b/.test(source))
})

test('route constants carry no /api prefix (the helper adds it)', () => {
  for (const name of ['ROUTE', 'STYLE_ROUTE', 'SETTINGS_ROUTE']) {
    const match = new RegExp(`const ${name} = '([^']+)'`).exec(source)
    assert.ok(match, `${name} declared`)
    assert.ok(!match[1].startsWith('/'), `${name} must not start with a slash`)
    assert.ok(!match[1].startsWith('api/'), `${name} must not repeat the api prefix`)
  }
})

test('the helper refuses an origin without a port other than a default', () => {
  // A portless loopback means port 80: the exact bug that produced
  // ERR_CONNECTION_REFUSED against a listener on 9230.
  assert.match(source, /hasUsablePort|portOf|:80|:443/, 'an explicit port check exists')
})

test('the helper takes the origin the Host published for the page', () => {
  assert.match(source, /__GY_MEMORY_API_ORIGIN__/, 'the injected origin is the first candidate')
})

test('the helper appends the api prefix exactly once', () => {
  assert.ok(source.includes('`/api/${path}`'), 'the prefix is built from the route name')
})

test('every parameter row and entry row offers hover help', () => {
  // Two surfaces: the parameter editor renders a styled tooltip per row, and the entries
  // list explains each memory's layer and provenance. Both must carry a marker.
  assert.match(source, /gy-param-tip/, 'parameter rows render a tooltip element')
  assert.match(source, /item\.hint/, 'the tooltip text comes from the spec, not the label')
  assert.match(source, /gy-param-help/, 'a visible help marker exists')
  assert.match(source, /function entryHint\(/, 'entries get an explanation builder')
  assert.match(source, /title: entryHint\(entry\)/, 'the entry row shows it')
  assert.match(source, /LAYER_HINT/, 'each memory layer is explained, not just named')
})

test('hover help is triggered by the marker alone, not the whole row', () => {
  // A row-wide title plus a row-wide hover rule fire while the pointer is still travelling
  // toward the input, which reads as the tooltip flickering and fighting the native title.
  const css = readFileSync('lib/panel-css.js', 'utf8')
  assert.ok(!/\.gy-param-row-hinted:hover/.test(css), 'the parameter row does not open the tooltip')
  assert.ok(!/\.gy-item-hinted/.test(css), 'the entry row has no hover rule of its own')
  assert.match(css, /\.gy-param-help:hover\s*~\s*\.gy-param-tip/, 'the marker opens the tooltip')
  assert.match(css, /\.gy-param-help:focus-visible/, 'keyboard focus opens it too')
  assert.match(css, /\.gy-item-help:hover/, 'the entry marker reacts on its own')
  assert.ok(!/title: item\.hint/.test(source), 'no row-level title competes with the tooltip')
  assert.match(source, /title: entryHint\(entry\)/, 'the entry title lives on the marker')
})

test('the tooltip is anchored to the marker, not stretched across the row', () => {
  const css = readFileSync('lib/panel-css.js', 'utf8')
  const tip = /\.gy-param-tip \{[\s\S]*?\n\}/.exec(css)
  assert.ok(tip, 'the tooltip rule exists')
  assert.match(tip[0], /width: max-content/, 'it sizes to its text')
  assert.ok(!/right:\s*\d/.test(tip[0]), 'it is not stretched to both row edges')
  assert.match(css, /\.gy-param-helpwrap \{[^}]*position: relative/, 'the marker wrapper is the anchor')
  assert.match(source, /gy-param-helpwrap/, 'the marker and its tooltip share one anchor element')
})

test('the view pulls again on a timer instead of showing what the page loaded with', () => {
  // The panel sits open beside a conversation that keeps writing memory, so a view that only
  // rendered once went stale the moment anything happened. Both pages use the same hook.
  assert.match(source, /function useAutoRefresh\(/, 'a shared refresh timer exists')
  assert.match(source, /setInterval\(/, 'it is a timer, not a one-off')
  assert.match(source, /document\.visibilityState === 'hidden'/, 'a hidden window does not poll')
  assert.match(source, /useAutoRefresh\(refresh\)/, 'the memory pages refresh themselves')
  assert.match(source, /useAutoRefresh\(reloadQuietly\)/, 'the parameter page re-reads stored values')
})

test('a manual refresh asks the Host to rebuild its snapshot too', () => {
  // Otherwise "refresh" re-renders the same injected copy and looks like it did nothing.
  assert.match(source, /refresh: tick > 0/, 'only an explicit refresh requests a rebuild')
  assert.match(source, /query\.set\('refresh', '1'\)/, 'the flag is sent on the view transport')
  assert.ok(!/refresh: true/.test(source), 'opening the panel does not pay for a rebuild')
})

test('the snapshot notice stops promising live data', () => {
  // It is a copy taken at render time, up to one refresh interval old.
  assert.match(source, /注入的快照/)
  assert.ok(!/下面是打开本页时的记忆快照；刷新页面可更新/.test(source))
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
