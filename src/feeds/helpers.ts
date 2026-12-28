/**
 * Feed helpers: a feed this CLI does not carry, added as a program of its own, the way git finds git-<name>.
 * A program named hwai-feed-<id>, in ~/.headwaters/feeds or on the PATH, is the feed <id>. hwai runs it with
 * one verb as its argument and a JSON request on stdin, and reads one JSON answer from its stdout:
 *
 *   describe                      -> {title, from, medium, can: ["read", "search", "sign-in", "send", "draft"], problem?,
 *                                     goals_only?, accounts?: [{id, name}]}   (read and search then get "accounts", the ids chosen)
 *   read      ReadOptions         -> ReadResult (the same chunks a built-in feed returns)
 *   search    {query, self}       -> {hits: SearchHit[]}
 *   sign-in   {write}             -> {}
 *   sign-out  {}                  -> {}
 *   send      Outgoing            -> {id}
 *   draft     Outgoing            -> {id}             (hwai keeps the pointer as <id>-draft:<id>)
 *   read-draft {id}               -> Outgoing
 *   send-draft {id}               -> {id}
 *
 * A helper that fails exits non-zero, with {"error": "<what went wrong, in a line>"} on stdout. What it writes
 * to stderr reaches the person as it is (a sign-in link, progress). A built-in feed of the same id wins.
 *
 * The CLI's own helpers (dist/helpers/<id>.js, run with this Node) come first, so a person's helper never
 * replaces one of them; then ~/.headwaters/feeds, then the PATH.
 */
import {spawn, spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Outgoing} from './outbox.js'
import type {SearchHit, SearchQuery} from './search.js'
import type {FeedAccount, FeedChunk, FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

const PREFIX = 'hwai-feed-'
const ID_RE = /^[a-z][a-z0-9-]{0,30}$/
export const VERBS = ['read', 'search', 'sign-in', 'send', 'draft'] as const

/** Where helpers are looked for: ~/.headwaters/feeds first (HWAI_FEEDS_DIR overrides it), then the PATH. */
export function helperDirs(): string[] {
  const own = process.env.HWAI_FEEDS_DIR || path.join(os.homedir(), '.headwaters', 'feeds')
  const onPath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  return [own, ...onPath]
}

function runnable(p: string): boolean {
  try {
    const s = fs.statSync(p)
    if (!s.isFile()) return false
    fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The command that runs a helper: its own file, or Node with one of the CLI's own. */
export type Helper = string[]

/** The CLI's own helpers: dist/helpers/<id>.js */
export function ownHelpers(): Map<string, Helper> {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'helpers')
  const found = new Map<string, Helper>()
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return found
  }
  for (const n of names.sort()) {
    const id = n.endsWith('.js') ? n.slice(0, -3) : ''
    if (ID_RE.test(id)) found.set(id, [process.execPath, path.join(dir, n)])
  }
  return found
}

/** Each helper found, by id: the CLI's own first, then the first of a name, as on the PATH. */
export function findHelpers(): Map<string, Helper> {
  const found = ownHelpers()
  for (const dir of helperDirs()) {
    let names: string[]
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.startsWith(PREFIX)) continue
      const id = n.slice(PREFIX.length)
      if (!ID_RE.test(id) || found.has(id)) continue
      const p = path.join(dir, n)
      if (runnable(p)) found.set(id, [p])
    }
  }
  return found
}

export interface Described {
  title: string
  from: string
  medium: string
  can: string[]
  problem?: string
  goalsOnly?: boolean
  accounts?: FeedAccount[]
}

/** What went wrong, from a helper's answer: its {"error"}, else the end of its output. */
function failure(id: string, verb: string, stdout: string, code: number | null): Error {
  let msg = ''
  try {
    const e = (JSON.parse(stdout) as {error?: unknown}).error
    if (typeof e === 'string') msg = e
  } catch {
    // not JSON
  }
  return new Error(`The ${id} feed helper could not ${verb}: ${msg || stdout.trim().split('\n').pop() || `it exited with ${code}`}`)
}

const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)

/** Its answer to describe, run once a process. A helper that cannot describe itself shows as a problem. */
function describe(id: string, cmd: Helper): Described {
  const r = spawnSync(cmd[0]!, [...cmd.slice(1), 'describe'], {input: '{}', encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'inherit']})
  const fallback = {title: id, from: `the helper ${cmd.at(-1)}`, medium: 'text message', can: []}
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') return {...fallback, problem: `The ${id} feed helper took more than 10s to describe itself.`}
  if (r.error || r.status !== 0) return {...fallback, problem: failure(id, 'describe itself', r.stdout ?? '', r.status).message}
  try {
    const d = JSON.parse(r.stdout) as Record<string, unknown>
    const can = Array.isArray(d.can) ? d.can.filter((c): c is string => typeof c === 'string' && (VERBS as readonly string[]).includes(c)) : ['read']
    return {title: s(d.title, id), from: s(d.from, fallback.from), medium: s(d.medium, 'text message'), can,
      ...(typeof d.problem === 'string' && d.problem ? {problem: d.problem} : {}),
      ...(d.goals_only === true ? {goalsOnly: true} : {}),
      ...(Array.isArray(d.accounts) ? {accounts: d.accounts.filter((a) => s(a?.id)).map((a) => ({id: s(a.id), name: s(a.name, s(a.id))}))} : {})}
  } catch {
    return {...fallback, problem: `The ${id} feed helper's description is not JSON.`}
  }
}

/** an answer past this is not one: it is stopped before it fills the memory */
const MAX_ANSWER = 256 * 1024 * 1024

/** Run one verb: the request on stdin, the answer parsed from stdout. */
export function call<T>(id: string, cmd: Helper, verb: string, request: unknown, timeoutMs = 600_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, [...cmd.slice(1), verb], {stdio: ['pipe', 'pipe', 'inherit']})
    let out = ''
    const timer = setTimeout(() => {
      // one that ignores a polite stop would hold this run open
      child.kill('SIGKILL')
      reject(new Error(`The ${id} feed helper took more than ${Math.round(timeoutMs / 1000)}s to ${verb}.`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      out += d
      if (out.length <= MAX_ANSWER) return
      clearTimeout(timer)
      child.kill('SIGKILL')
      reject(new Error(`The ${id} feed helper's answer to ${verb} is too large.`))
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(`The ${id} feed helper could not be run: ${e.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return reject(failure(id, verb, out, code))
      try {
        resolve(JSON.parse(out || '{}') as T)
      } catch {
        reject(new Error(`The ${id} feed helper's answer to ${verb} is not JSON.`))
      }
    })
    child.stdin.on('error', () => {
      // a helper that does not read its request: fine
    })
    child.stdin.end(JSON.stringify(request))
  })
}

/** A helper's chunks, made safe to route: its own feed id, keys under it, every field the type it should be. */
export function cleanRead(id: string, raw: unknown): ReadResult {
  const r = (raw ?? {}) as Record<string, unknown>
  const chunks: FeedChunk[] = []
  for (const c of Array.isArray(r.chunks) ? r.chunks : []) {
    const o = (c ?? {}) as Record<string, unknown>
    const key = s(o.key)
    if (!key) continue
    const messages: FeedMessage[] = []
    for (const m of Array.isArray(o.messages) ? o.messages : []) {
      const x = (m ?? {}) as Record<string, unknown>
      const text = s(x.text)
      const at = s(x.at)
      if (!text.trim() || Number.isNaN(Date.parse(at))) continue
      messages.push({id: s(x.id, `${key}:${messages.length}`), at: new Date(at).toISOString(), self: x.self === true, who: s(x.who, x.self === true ? 'Me' : 'Someone'), text})
    }
    if (!messages.length) continue
    chunks.push({feed: id, key: key.startsWith(`${id}:`) ? key : `${id}:${key}`, title: s(o.title, key), medium: s(o.medium, 'text message'), solo: o.solo === true, messages})
  }
  const n = (r.next ?? {}) as Record<string, unknown>
  const next = {
    ...(typeof n.imported_through === 'string' ? {imported_through: n.imported_through} : {}),
    ...(typeof n.position === 'number' ? {position: n.position} : {}),
  }
  const counts: Record<string, number> = {}
  for (const [k, v] of Object.entries((r.counts ?? {}) as Record<string, unknown>)) if (typeof v === 'number') counts[k] = v
  return {chunks, next, counts}
}

function cleanHits(id: string, raw: unknown): SearchHit[] {
  const hits = ((raw ?? {}) as {hits?: unknown}).hits
  return (Array.isArray(hits) ? hits : []).flatMap((h) => {
    const x = (h ?? {}) as Record<string, unknown>
    const conv = (x.conversation ?? {}) as Record<string, unknown>
    if (!s(x.text) || Number.isNaN(Date.parse(s(x.at)))) return []
    return [{feed: id, conversation: {id: s(conv.id), label: s(conv.label, s(conv.id))}, from: s(x.from), self: x.self === true, at: new Date(s(x.at)).toISOString(), text: s(x.text)}]
  })
}

/** A helper as a feed: what it can do comes from describe, and each method runs one verb. */
export function helperFeed(id: string, file: Helper): FeedType {
  const d = describe(id, file)
  const can = (v: string) => d.can.includes(v)
  const t: FeedType = {
    id,
    title: d.title,
    from: d.from,
    medium: d.medium,
    ...(d.goalsOnly ? {goalsOnly: true} : {}),
    ...(d.accounts ? {accounts: () => d.accounts!} : {}),
    problem: () => d.problem ?? (can('read') ? undefined : `The ${id} feed helper says it cannot read.`),
    read: async (opts: ReadOptions) => cleanRead(id, await call(id, file, 'read', opts)),
  }
  if (can('search')) t.search = async (q: SearchQuery, self: string) => cleanHits(id, await call(id, file, 'search', {query: q, self}, 120_000))
  if (can('sign-in')) {
    t.signIn = async (write?: boolean) => {
      await call(id, file, 'sign-in', {write: write === true})
    }
    t.signOut = async () => {
      await call(id, file, 'sign-out', {}, 60_000)
    }
  }
  if (can('send')) t.send = async (o: Outgoing) => s((await call<{id?: unknown}>(id, file, 'send', o, 120_000)).id)
  if (can('send') && can('draft')) {
    t.draft = async (o: Outgoing) => `${id}-draft:${s((await call<{id?: unknown}>(id, file, 'draft', o, 120_000)).id)}`
    t.readDraft = async (draftId: string) => {
      const o = await call<Record<string, unknown>>(id, file, 'read-draft', {id: draftId}, 60_000)
      return {body: s(o.body), ...(o.to ? {to: s(o.to)} : {}), ...(o.subject ? {subject: s(o.subject)} : {}), ...(o.thread ? {thread: s(o.thread)} : {})}
    }
    t.sendDraft = async (draftId: string) => s((await call<{id?: unknown}>(id, file, 'send-draft', {id: draftId}, 120_000)).id)
  }
  return t
}
