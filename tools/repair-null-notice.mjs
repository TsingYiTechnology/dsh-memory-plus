/**
 * Repair sessions corrupted by 光忆's null-text recall notice.
 *
 * Before the fix in `fix/recall-null-notice`, an empty recall was appended as a notice
 * whose text was `null`:
 *
 *   {"type":"user/message","seq":14,"surfaceOp":"append","data":{
 *      "id":"mem-...","role":"user",
 *      "content":[{"type":"text","text":null}],
 *      "source":{"kind":"memory-plus","form":"notice"}}}
 *
 * The Host folds every `user/message` into the Session surface and reads
 * `block.text.length`, so one such row makes the whole history fail to project
 * ("failed to project session ... Cannot read properties of null (reading 'length')").
 * The writer is fixed; this tool repairs the rows already on disk.
 *
 * Why the row is kept and not deleted: the surface fold requires every loaded event to be
 * contiguous (`event.seq !== expectedSeq` is a corruption error), so removing an event
 * would replace one unreadable Session with another. The row is rewritten to carry an
 * empty string — it still occupies its seq slot, but it folds and renders harmlessly.
 *
 * Only the known shape is touched: a `user/message` from this plugin with a non-string
 * text block. Every other event is passed through byte-for-byte. Sessions are Zstandard
 * streams of JSONL frames (one or more whole lines per frame); each frame is decompressed,
 * fixed and recompressed on its own, so the frame boundaries the Host wrote are preserved.
 *
 * Usage:
 *   node tools/repair-null-notice.mjs                     # dry run: report only
 *   node tools/repair-null-notice.mjs --apply             # rewrite, backup alongside
 *   node tools/repair-null-notice.mjs --session <id|dir>  # one session
 *   node tools/repair-null-notice.mjs --sessions <dir>    # default ~/.dsh/sessions
 *
 * Close a session before repairing it: the Host holds an append handle while it runs, and
 * the atomic rename will then fail (safely, without touching the file).
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const SESSION_FILE = /^session\.v\d+\.jsonl\.zstd$/
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
/** The one shape this tool repairs, and the text it is rewritten to. */
const REPAIRED_TEXT = ''

const args = process.argv.slice(2)
const APPLY = args.includes('--apply')
const argValue = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const sessionsRoot = resolve(argValue('--sessions', join(homedir(), '.dsh', 'sessions')))
const only = argValue('--session', '')

if (typeof zstdDecompressSync !== 'function') {
  console.error('This tool needs Node.js with built-in zstd (node:zlib), 22.15 or newer.')
  process.exit(1)
}

/**
 * Split a session file into its zstd frames.
 *
 * Frames are concatenated with no index, so boundaries are found by magic bytes and then
 * proved: a candidate slice is accepted only when it decodes and the frame ends on a line
 * boundary. A magic sequence inside compressed payloads therefore cannot split a frame.
 * @returns {{start: number, stop: number, text: string}[]}
 */
function decodeFrames(buffer) {
  const offsets = []
  let at = buffer.indexOf(ZSTD_MAGIC)
  while (at !== -1) {
    offsets.push(at)
    at = buffer.indexOf(ZSTD_MAGIC, at + 1)
  }
  if (offsets.length === 0) throw new Error('no zstd frame found')

  const frames = []
  let index = 0
  while (index < offsets.length) {
    const start = offsets[index]
    let frame = null
    for (let next = index + 1; next <= offsets.length; next += 1) {
      const stop = next < offsets.length ? offsets[next] : buffer.length
      try {
        const text = zstdDecompressSync(buffer.subarray(start, stop)).toString('utf8')
        if (text !== '' && (text.endsWith('\n') || stop === buffer.length)) {
          frame = { start, stop, text }
          break
        }
      } catch {
        // Not a frame boundary: keep looking.
      }
    }
    if (!frame) throw new Error(`cannot decode the zstd frame at byte ${start}`)
    frames.push(frame)
    const following = offsets.indexOf(frame.stop)
    if (following <= index) break
    index = following
  }
  return frames
}

/** Rewrite one event line when it carries the broken notice, or return null. */
function repairLine(line) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return null
  }
  if (event?.type !== 'user/message') return null
  if (event?.data?.source?.kind !== 'memory-plus') return null
  const content = event?.data?.content
  if (!Array.isArray(content)) return null
  const broken = content.filter((block) => block?.type === 'text' && typeof block.text !== 'string')
  if (broken.length === 0) return null
  for (const block of broken) block.text = REPAIRED_TEXT
  return {
    id: event.data.id,
    at: event.at ?? event.time ?? null,
    line: JSON.stringify(event),
  }
}

/** Decode, repair and verify one file in memory. Never writes. */
function planRepair(file) {
  const buffer = readFileSync(file)
  const frames = decodeFrames(buffer)
  const repaired = []
  const encoded = []
  let lineCount = 0
  let expectedSeq = null
  for (const frame of frames) {
    const kept = []
    for (const line of frame.text.split('\n')) {
      if (line === '') {
        kept.push(line)
        continue
      }
      lineCount += 1
      // The first record is the session header and carries no seq. Every event after it
      // is contiguous; refuse to touch a file that is not, because the repair must never
      // be the thing that shifts a seq.
      const seq = JSON.parse(line).seq
      if (!Number.isInteger(seq)) {
        kept.push(line)
        continue
      }
      if (expectedSeq !== null && seq !== expectedSeq) {
        throw new Error(`event at line ${lineCount} has seq ${seq}, expected ${expectedSeq}`)
      }
      expectedSeq = seq + 1
      const fix = repairLine(line)
      if (fix === null) {
        kept.push(line)
      } else {
        repaired.push(fix)
        kept.push(fix.line)
      }
    }
    if (kept.length === 0) continue
    const text = kept.join('\n')
    encoded.push(zstdCompressSync(Buffer.from(text, 'utf8')))
  }
  if (repaired.length === 0) return { file, frames: frames.length, lineCount, repaired, encoded: null }

  const rewritten = Buffer.concat(encoded)
  // Prove the rewrite before it is allowed to reach the disk: every frame still decodes,
  // every line is still one event at the same seq, and no non-string text survives.
  const check = decodeFrames(rewritten)
  const lines = check.flatMap((frame) => frame.text.split('\n').filter(Boolean))
  if (lines.length !== lineCount) {
    throw new Error(`verification failed: expected ${lineCount} lines, got ${lines.length}`)
  }
  const seqs = lines.map((line) => JSON.parse(line).seq).filter((seq) => Number.isInteger(seq))
  for (let index = 1; index < seqs.length; index += 1) {
    if (seqs[index] !== seqs[index - 1] + 1) throw new Error(`verification failed: seq gap at line ${index + 1}`)
  }
  for (const line of lines) {
    if (repairLine(line) !== null) throw new Error('verification failed: a broken notice survived the rewrite')
  }
  return { file, frames: frames.length, lineCount, repaired, encoded: rewritten }
}

function findSessionFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) findSessionFiles(path, out)
    else if (SESSION_FILE.test(entry.name)) out.push(path)
  }
  return out
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

const files = findSessionFiles(sessionsRoot).filter((file) => only === '' || file.includes(only))

if (files.length === 0) {
  console.log(`no session files under ${sessionsRoot}${only ? ` matching ${only}` : ''}`)
  process.exit(0)
}

const backupStamp = stamp()
let scanned = 0
let repairedFiles = 0
let repairedRows = 0
let failed = 0
for (const file of files) {
  scanned += 1
  let plan
  try {
    plan = planRepair(file)
  } catch (error) {
    failed += 1
    console.error(`skip ${file}\n  ${String(error)}`)
    continue
  }
  if (plan.repaired.length === 0) continue
  repairedFiles += 1
  repairedRows += plan.repaired.length
  console.log(`${APPLY ? 'repair' : 'would repair'} ${file}`)
  console.log(`  ${plan.frames} frames, ${plan.lineCount} lines, ${plan.repaired.length} broken notice(s)`)
  for (const row of plan.repaired) console.log(`  - ${row.id ?? '(no id)'}${row.at ? ` @ ${row.at}` : ''}`)
  if (!APPLY) continue

  const backup = `${file}.null-notice-${backupStamp}.bak`
  const tmp = join(tmpdir(), `gy-repair-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`)
  try {
    writeFileSync(tmp, plan.encoded)
    copyFileSync(file, backup)
    renameSync(tmp, file)
    console.log(`  backup: ${backup}`)
  } catch (error) {
    failed += 1
    rmSync(tmp, { force: true })
    console.error(`  could not write (is the session open?): ${String(error)}`)
  }
}

console.log(
  `\n${scanned} session file(s) scanned · ${repairedFiles} with broken notices · ` +
    `${repairedRows} row(s) ${APPLY ? 'repaired' : 'to repair'}${failed ? ` · ${failed} file(s) failed` : ''}`,
)
if (!APPLY && repairedFiles > 0) console.log('Re-run with --apply after closing the affected session(s).')
process.exitCode = failed > 0 ? 1 : 0
