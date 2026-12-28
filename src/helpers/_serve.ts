/**
 * The plumbing every one of the CLI's own feed helpers shares: read the verb and the JSON request, run the
 * handler, write one JSON answer. A failure is {"error"} on stdout and exit code 1 (the protocol in
 * src/feeds/helpers.ts). Its name starts with "_", so the loader never takes it for a feed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {SearchQuery} from '../feeds/search.js'
import type {FeedAccount, FeedCursor, ReadOptions} from '../feeds/types.js'

export interface Description {
  title: string
  from: string
  medium: string
  can: string[]
  problem?: string
  /** it informs goals only: nothing of it is the person's writing */
  goals_only?: boolean
  /** what the person can choose between, when it holds several */
  accounts?: FeedAccount[]
}

export interface Handlers {
  describe(): Description
  read?(req: ReadOptions): unknown | Promise<unknown>
  search?(req: {query: SearchQuery; self: string}): unknown | Promise<unknown>
}

/** Where a person drops exports for a feed: ~/.headwaters/feeds/<id> */
export const dropDir = (id: string) => path.join(process.env.HWAI_FEEDS_DIR || path.join(os.homedir(), '.headwaters', 'feeds'), id)

export function serve(h: Handlers): void {
  const verb = process.argv[2] ?? ''
  const chunks: Buffer[] = []
  process.stdin.on('data', (d: Buffer) => chunks.push(d))
  process.stdin.on('end', async () => {
    const answer = (o: unknown) => process.stdout.write(JSON.stringify(o))
    try {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      const req = raw ? JSON.parse(raw) : {}
      if (verb === 'describe') return answer(h.describe())
      const fn = verb === 'read' ? h.read : verb === 'search' ? h.search : undefined
      if (!fn) throw new Error(`This feed cannot ${verb || 'do that'}.`)
      answer(await fn(req))
    } catch (err) {
      answer({error: (err as Error).message || String(err)})
      process.exitCode = 1
    }
  })
}

/** Whether a conversation is one the person left out (by its title or a handle, lower case). */
export const leftOut = (exclude: string[] | undefined, ...names: Array<string | null | undefined>) =>
  (exclude ?? []).some((x) => names.some((n) => n && n.toLowerCase() === x.toLowerCase()))

/** The search words in any of the parts, and the times and sender --since, --until and --from ask for. */
export function matches(q: SearchQuery, at: number, from: string, self: boolean, ...parts: string[]): boolean {
  if (q.since !== undefined && at < q.since) return false
  if (q.until !== undefined && at > q.until) return false
  if (q.from) {
    if (q.from.toLowerCase() === 'me' ? !self : !from.toLowerCase().includes(q.from.toLowerCase())) return false
  }
  const hay = parts.join('\n').toLowerCase()
  return q.words.every((w) => hay.includes(w))
}

/** The cursor after these items: the latest time, and the highest position where the source has one. */
export function nextCursor(prev: FeedCursor, items: Array<{at: string; pos?: number}>): FeedCursor {
  if (!items.length) return prev
  const at = items.reduce((m, x) => (x.at > m ? x.at : m), prev.imported_through ?? '')
  const pos = items.reduce((m, x) => (x.pos !== undefined && x.pos > m ? x.pos : m), prev.position ?? -1)
  return {...(at ? {imported_through: at} : {}), ...(pos >= 0 ? {position: pos} : {})}
}
