/**
 * Durable user overrides for the plugin's Config.
 *
 * The panel must save a setting the moment it is edited. Writing through the loader's config
 * editor does not fit that: it restarts the plugin on every ordinary field, which regenerates
 * anything derived per activation and made a second save in the same page fail.
 *
 * So the panel keeps its own layer instead. Precedence, lowest to highest:
 *
 *   code defaults  <  profile `cordis.patch.yml`  <  `_meta/overrides.json`
 *
 * The file is plain JSON at the global memory root, next to the rest of this plugin's data,
 * so it stays portable and auditable. Values are validated against the same schema bounds the
 * panel enforces before they are written.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Absolute path of the overrides file for one global root. */
export function overridesPath(root) {
  return join(root, '_meta', 'overrides.json')
}

/** Read the override layer; a missing or malformed file reads as "no overrides". */
export function readOverrides(root) {
  try {
    const text = readFileSync(overridesPath(root), 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Merge an override tree over a base config without mutating either side.
 * Arrays and scalars replace; plain objects merge recursively.
 */
export function mergeOverrides(base, overrides) {
  if (!overrides || typeof overrides !== 'object') return base
  const out = { ...base }
  for (const [key, value] of Object.entries(overrides)) {
    const current = out[key]
    const bothPlain = value && typeof value === 'object' && !Array.isArray(value)
      && current && typeof current === 'object' && !Array.isArray(current)
    out[key] = bothPlain ? mergeOverrides(current, value) : value
  }
  return out
}

/**
 * Set one dotted path in a copy of the override tree and persist it.
 * @param {string} root - global memory root
 * @param {string[]} path - dotted key path, for example `['recall', 'minScore']`
 * @param {unknown} value - already coerced and bounds-checked value
 * @returns {object} the new override tree
 */
export function saveOverride(root, path, value) {
  const current = readOverrides(root)
  const next = { ...current }
  let cursor = next
  for (const key of path.slice(0, -1)) {
    const child = cursor[key]
    cursor[key] = child && typeof child === 'object' && !Array.isArray(child) ? { ...child } : {}
    cursor = cursor[key]
  }
  cursor[path[path.length - 1]] = value
  const file = overridesPath(root)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}
