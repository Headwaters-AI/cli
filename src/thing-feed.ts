/**
 * state:thing:feed: tether a #thing to a file or folder on this machine, so a new version is
 * recorded when its content changes. Opt-in, one tether at a time: a thing nobody tethers
 * changes only when someone records a version by hand (state:thing:version).
 *
 * The tethers live in ~/.headwaters/feeds.json. One scheduler entry (launchd on macOS, cron
 * elsewhere) runs `hwai state:thing:feed --run` every few minutes, and each tether is checked
 * when its own --every has passed. --settle holds a change back until the content has stopped
 * changing for that long, so a draft being saved again and again records one version.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const FEEDS_PATH = path.join(os.homedir(), '.headwaters', 'feeds.json')
export const LAUNCH_LABEL = 'ai.headwaters.hwai.feeds'
export const CRON_MARK = '# hwai state:thing:feed'
/** how often the scheduler wakes; a tether's --every is checked against its own last check */
export const TICK_S = 300

export interface Tether {
  state_id: string
  handle: string
  path: string
  every_s: number
  settle_s: number
  base_url?: string
  /** the hash last recorded on the state, and when the content was last seen to change */
  recorded?: string
  seen?: string
  seen_at?: number
  checked_at?: number
}

/** `15m`, `6h`, `1d`, `0s` -> seconds; undefined when it is none of these. */
export function parseEvery(s: string): number | undefined {
  const m = /^(\d+)\s*([smhd])$/.exec(s.trim())
  if (!m) return undefined
  const n = Number(m[1]) * {s: 1, m: 60, h: 3600, d: 86400}[m[2] as 's' | 'm' | 'h' | 'd']
  return n
}

export function expandHome(p: string): string {
  return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

/** The most a tether may hold: a folder past these is refused, not hashed every few minutes. */
export const MAX_FILES = 20000
export const MAX_BYTES = 2 * 1024 ** 3

export class TooBig extends Error {}

/** The files under `p` (itself, when a file), as [path relative to p, absolute path, size], in a
 *  fixed order, dot-files and symlinks left out: a link is never followed, so a loop cannot
 *  recurse and a link out of the folder cannot pull in what was not tethered. Throws TooBig past
 *  MAX_FILES or MAX_BYTES, and when the path is gone. */
export function filesOf(p: string): {files: Array<[string, string, number]>; mtime: number} {
  const files: Array<[string, string, number]> = []
  let mtime = 0
  let bytes = 0
  const walk = (abs: string, rel: string) => {
    const st = fs.lstatSync(abs)
    if (st.isSymbolicLink()) return
    mtime = Math.max(mtime, st.mtimeMs)
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(abs).filter((n) => !n.startsWith('.')).sort()) {
        walk(path.join(abs, name), rel ? `${rel}/${name}` : name)
      }
    } else if (st.isFile()) {
      bytes += st.size
      files.push([rel, abs, st.size])
      if (files.length > MAX_FILES) throw new TooBig(`${p} holds more than ${MAX_FILES} files: tether a smaller folder.`)
      if (bytes > MAX_BYTES) throw new TooBig(`${p} holds more than 2 GB: tether a smaller folder.`)
    }
  }
  if (fs.lstatSync(p).isSymbolicLink()) walk(fs.realpathSync(p), '')
  else walk(p, '')
  return {files, mtime}
}

/** The content hash of a file, or of a folder's files (names and bytes), read in chunks so a
 *  large file never sits whole in memory. A tethered path that is itself a link is read
 *  through once; links inside it are not. */
export function contentOf(p: string): {hash: string; mtime: number} {
  const {files, mtime} = filesOf(p)
  const h = crypto.createHash('sha256')
  const buf = Buffer.alloc(1024 * 1024)
  for (const [rel, abs] of files) {
    h.update(rel + '\0')
    const fd = fs.openSync(abs, 'r')
    try {
      let n: number
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n))
    } finally {
      fs.closeSync(fd)
    }
    h.update('\0')
  }
  return {hash: 'sha256:' + h.digest('hex'), mtime}
}

export type Step = {record: false; why: string} | {record: true}

/** What one check of a tether does, given its content now. Pure: the caller saves `t`. */
export function step(t: Tether, now: number, hash: string): Step {
  t.checked_at = now
  if (hash !== t.seen) {
    t.seen = hash
    t.seen_at = now
  }
  if (hash === t.recorded) return {record: false, why: 'unchanged'}
  if (now - (t.seen_at ?? now) < t.settle_s) return {record: false, why: 'settling'}
  return {record: true}
}

export function due(t: Tether, now: number): boolean {
  return t.checked_at === undefined || now - t.checked_at >= t.every_s - 30
}

export function loadTethers(file = FEEDS_PATH): Tether[] {
  try {
    const got = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(got?.tethers) ? got.tethers : []
  } catch {
    return []
  }
}

export function saveTethers(ts: Tether[], file = FEEDS_PATH): void {
  fs.mkdirSync(path.dirname(file), {recursive: true})
  fs.writeFileSync(file, JSON.stringify({tethers: ts}, null, 2) + '\n', {mode: 0o600})
  // the mode above applies only when the file is made: hold it at 600 every time
  fs.chmodSync(file, 0o600)
}

export function same(a: Tether, b: {state_id: string; handle: string}): boolean {
  return a.state_id === b.state_id && a.handle === b.handle
}

/** The command the scheduler runs: this node and this hwai, so it is the one that set it up. */
export function runArgs(node: string, bin: string): string[] {
  return [node, bin, 'state:thing:feed', '--run']
}

export function plist(args: string[], log: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>StartInterval</key><integer>${TICK_S}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`
}

/** The crontab with this CLI's line set (or removed when `args` is undefined), others kept. */
export function cronWith(current: string, args: string[] | undefined, log: string): string {
  const kept = current.split('\n').filter((l) => l.trim() && !l.includes(CRON_MARK))
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  if (args) kept.push(`*/${TICK_S / 60} * * * * ${args.map(q).join(' ')} >> ${q(log)} 2>&1 ${CRON_MARK}`)
  return kept.length ? kept.join('\n') + '\n' : ''
}
