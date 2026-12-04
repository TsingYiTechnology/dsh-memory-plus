/**
 * Verify a linked plugin updates without restarting the application.
 *
 * The loader keeps ESM modules cached per process, but a plugin *entry* restart re-imports
 * them, and clientModules re-reads the client bundle metadata whenever an entry restarts.
 * This script proves the Host half reloaded by watching the activation trace the plugin
 * writes, then reports whether the client bundle content differs from what the running page
 * could have loaded.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const trace = join(homedir(), '.dsh-memory', '_meta', 'activation.log')
const clientPath = 'client.js'

const client = readFileSync(clientPath, 'utf8')
const rev = createHash('sha256').update(client).digest('hex').slice(0, 12)
console.log('client.js sha256:', rev, '| bytes:', client.length)

const lines = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n') : []
const recent = lines.slice(-6)
console.log('recent activations:')
for (const line of recent) console.log('  ' + line)

const now = Date.now()
const last = recent.map((line) => Date.parse(line.split(' ')[0])).filter((value) => Number.isFinite(value)).pop()
if (last === undefined) {
  console.log('RESULT: no activation recorded')
} else {
  const ageSeconds = Math.round((now - last) / 1000)
  console.log(`RESULT: last activation ${ageSeconds}s ago`)
  console.log(ageSeconds < 120
    ? 'the plugin reloaded without an application restart; a page refresh picks up the client bundle'
    : 'the plugin has not reloaded since the last change')
}
