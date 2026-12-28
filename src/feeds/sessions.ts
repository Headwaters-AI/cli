/**
 * The agent-sessions feed: what the person typed to their coding agents (Claude Code and Codex), read
 * from each harness's own session logs. Only the person's typed turns are kept: never the agent's
 * replies, tool results, or the context a harness injects. Pasted text is left for the circuit to judge.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {FeedChunk, FeedType, ReadOptions, ReadResult} from './types.js'

const HOME = os.homedir()
const ROOTS = [
  {harness: 'claude', dir: process.env.HWAI_CLAUDE_PROJECTS || path.join(HOME, '.claude', 'projects')},
  {harness: 'codex', dir: process.env.HWAI_CODEX_SESSIONS || path.join(HOME, '.codex', 'sessions')},
]
/** runs started by a script in a temporary folder are not the person typing */
const SCRIPTED = /\/(tmp|private\/tmp|var\/folders)\//

function* jsonlFiles(dir: string, depth = 0): Generator<string> {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true})
  } catch {
    return
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory() && depth < 4 && !e.isSymbolicLink()) yield* jsonlFiles(p, depth + 1)
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p
  }
}

/** The person's own words in one session line, or undefined for anything else. */
function typed(harness: string, line: Record<string, unknown>): {text: string; at: string; cwd?: string} | undefined {
  if (harness === 'claude') {
    if (line.type !== 'user' || line.isMeta || line.isSidechain) return undefined
    const m = line.message as {content?: unknown} | undefined
    const c = m?.content
    const text = typeof c === 'string' ? c
      : Array.isArray(c) && c.every((p) => (p as {type?: string}).type === 'text') ? c.map((p) => (p as {text?: string}).text ?? '').join('\n') : ''
    if (!text || /^\s*<(command-|local-command|system-reminder|user-memory|bash-|task-notification)/.test(text)) return undefined
    return {text, at: String(line.timestamp ?? ''), cwd: typeof line.cwd === 'string' ? line.cwd : undefined}
  }
  const p = line.payload as {type?: string; role?: string; content?: Array<{type?: string; text?: string}>} | undefined
  if (line.type !== 'response_item' || p?.type !== 'message' || p.role !== 'user') return undefined
  const text = (p.content ?? []).filter((x) => x.type === 'input_text').map((x) => x.text ?? '').join('\n')
  if (!text || /^\s*<(environment_context|user_instructions|permissions)/.test(text)) return undefined
  return {text, at: String(line.timestamp ?? '')}
}


/** A file's lines, read a piece at a time: a transcript can pass what one string may hold. A line
 * longer than LONG (a tool's output, never something a person typed) is skipped. */
const LONG = 1 << 21
function* linesOf(file: string): Generator<string> {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return
  }
  const buf = Buffer.alloc(1 << 20)
  let parts: Buffer[] = []
  let size = 0
  let skipping = false
  try {
    for (;;) {
      const got = fs.readSync(fd, buf, 0, buf.length, null)
      if (!got) break
      let from = 0
      for (;;) {
        const nl = buf.indexOf(10, from)
        const end = nl === -1 || nl >= got ? got : nl
        if (!skipping) {
          parts.push(Buffer.from(buf.subarray(from, end)))
          size += end - from
          if (size > LONG) { skipping = true; parts = []; size = 0 }
        }
        if (nl === -1 || nl >= got) break
        if (!skipping) yield Buffer.concat(parts).toString('utf8')
        parts = []; size = 0; skipping = false
        from = nl + 1
      }
    }
    if (!skipping && size) yield Buffer.concat(parts).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}


/** Whether a session was started headless: a script wrote its prompts, not the person. */
const headless = (line: Record<string, unknown>) => {
  if (typeof line.entrypoint === 'string') return line.entrypoint.startsWith('sdk')
  const p = line.payload as Record<string, unknown> | undefined
  return line.type === 'session_meta' && typeof p?.originator === 'string' && p.originator.includes('exec')
}

export const sessions: FeedType = {
  id: 'sessions',
  title: 'Agent sessions',
  from: 'what you typed to Claude Code and Codex on this machine',
  medium: 'other',
  problem() {
    return ROOTS.some((r) => fs.existsSync(r.dir)) ? undefined : 'No Claude Code or Codex sessions on this machine.'
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const after = opts.cursor.imported_through ?? opts.since ?? ''
    const afterMs = after ? Date.parse(after) : 0
    const chunks = new Map<string, FeedChunk>()
    let last = opts.cursor.imported_through
    let read = 0
    for (const root of ROOTS) {
      for (const file of jsonlFiles(root.dir)) {
        let st: fs.Stats
        try {
          st = fs.statSync(file)
        } catch {
          continue
        }
        if (st.mtimeMs <= afterMs) continue
        const session = path.basename(file, '.jsonl')
        let n = 0
        for (const raw of linesOf(file)) {
          n++
          if (!raw.trim()) continue
          let line: Record<string, unknown>
          try {
            line = JSON.parse(raw) as Record<string, unknown>
          } catch {
            continue
          }
          // a run started by a script (claude -p, codex exec): its prompts are not the person's
          if (headless(line)) break
          const t = typed(root.harness, line)
          if (!t || !t.at || t.at <= after) continue
          if (t.cwd && (SCRIPTED.test(t.cwd + '/') || excluded(opts, t.cwd))) continue
          read++
          if (!last || t.at > last) last = t.at
          const key = `sessions:${root.harness}:${session}`
          let c = chunks.get(key)
          if (!c) {
            const where = t.cwd ? path.basename(t.cwd) : root.harness
            chunks.set(key, c = {feed: 'sessions', key, title: `${root.harness === 'claude' ? 'Claude Code' : 'Codex'} in ${where}, ${t.at.slice(0, 10)}`,
              medium: 'other', solo: true, messages: []})
          }
          c.messages.push({id: `${key}:${n}`, at: t.at, self: true, who: opts.self, text: t.text.trim()})
        }
      }
    }
    if (opts.limit && read > opts.limit) {
      const all = [...chunks.values()].flatMap((c) => c.messages).sort((a, b) => a.at.localeCompare(b.at))
      // the cursor is a time: every turn of the last moment comes, or the rest of it would be passed over
      last = all[opts.limit - 1].at
      for (const c of chunks.values()) c.messages = c.messages.filter((m) => m.at <= last!)
      for (const [k, c] of [...chunks]) if (!c.messages.length) chunks.delete(k)
      read = all.filter((m) => m.at <= last!).length
    }
    return {chunks: [...chunks.values()], next: {imported_through: last}, counts: {read, mine: read, sessions: chunks.size}}
  },
}

function excluded(opts: ReadOptions, cwd: string): boolean {
  const c = cwd.toLowerCase()
  return opts.exclude.some((e) => c === e || c.startsWith(e.endsWith('/') ? e : e + '/'))
}
