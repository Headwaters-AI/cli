/**
 * GitHub: one feed for each repository, github:<owner>/<repo>, so each has its own trust, interval and cursor.
 * It reads the issues and pull requests, and what is said on them, through the GitHub CLI (gh) with the
 * person's own sign-in, and never writes to GitHub. It informs goals only (goalsOnly): agents post under a
 * person's account there, so nothing of it is taken as the person's writing.
 */
import {execFile, spawnSync} from 'node:child_process'
import {promisify} from 'node:util'
import {failure} from '../net.js'
import type {FeedChunk,FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

export const GITHUB_RE = /^github:([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100})$/
const FROM = 'the issues and pull requests of a repository'
const bin = () => process.env.HWAI_GH || 'gh'
const run = promisify(execFile)

/** gh with its arguments as a list, never through a shell */
async function gh(args: string[]): Promise<string> {
  try {
    return (await run(bin(), args, {encoding: 'utf8', timeout: 120_000, maxBuffer: 256 * 1024 * 1024})).stdout
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {stderr?: string}
    if (e.code === 'ENOENT') throw new Error(INSTALL)
    if ((e as {killed?: boolean}).killed) throw failure('GitHub: it took over 2 minutes to answer, so it was stopped. Try again later.', 'timeout')
    const why = (e.stderr || e.message).trim().split('\n')[0]!.slice(0, 200)
    throw failure(`GitHub: ${why}`, /rate limit/i.test(why) ? 'rate_limited' : undefined)
  }
}
const INSTALL = 'Install the GitHub CLI (cli.github.com), then sign in with: gh auth login'
const pages = async (url: string) => (JSON.parse(await gh(['api', '--paginate', '--slurp', url])) as Raw[][]).flat()

let looked: {problem: string | undefined} | undefined
/** whether gh is here and signed in, asked once a process */
export function githubProblem(): string | undefined {
  if (!looked) {
    const r = spawnSync(bin(), ['auth', 'token'], {encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe']})
    looked = {problem: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? INSTALL
      : r.error || r.status !== 0 ? 'Sign in to GitHub first: gh auth login' : undefined}
  }
  return looked.problem
}

export interface Repo {repo: string; private: boolean; pushed_at: string | null; description: string | null}
/** the repositories this sign-in can see, the latest pushed first */
export async function repositories(): Promise<Repo[]> {
  const rows = JSON.parse(await gh(['api', 'user/repos?per_page=100&sort=pushed'])) as Raw[]
  return rows.map((r) => ({repo: String(r.full_name), private: r.private === true, pushed_at: r.pushed_at ?? null, description: r.description ?? null}))
}
/** a repository's name as GitHub writes it; throws when this sign-in cannot read it */
export async function repository(name: string): Promise<string> {
  return (await gh(['api', `repos/${name}`, '--jq', '.full_name'])).trim()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any

/** what was said on a repository's issues after a time: opened, comments, closed or merged; bots left out */
export function saidOn(repo: string, issues: Raw[], comments: Raw[], after: number, me: string, self: string): FeedChunk[] {
  const byNumber = new Map<number, Raw>(issues.map((i) => [i.number, i]))
  const all: Array<{n: number; m: FeedMessage}> = []
  const put = (n: number, id: string, at: string | null, who: string | undefined, text: string) => {
    if (!at || !text.trim() || Date.parse(at) <= after || /\[bot\]$/.test(who ?? '')) return
    all.push({n, m: {id, at: new Date(at).toISOString(), self: who === me, who: who === me ? self : who ?? 'someone', text}})
  }
  for (const i of issues) {
    const kind = i.pull_request ? 'pull request' : 'issue'
    const on = ((i.assignees ?? []) as Raw[]).map((a) => a.login)
    put(i.number, `${repo}#${i.number}`, i.created_at, i.user?.login,
      `Opened ${kind} #${i.number}: ${i.title}${on.length ? ` (assigned to ${on.join(', ')})` : ''}\n${String(i.body ?? '').slice(0, 4000)}`)
    if (i.closed_at) {
      const how = i.pull_request ? (i.pull_request.merged_at ? 'Merged' : 'Closed without merging') : i.state_reason === 'not_planned' ? 'Closed as not planned' : 'Closed'
      put(i.number, `${repo}#${i.number}:closed:${i.closed_at}`, i.closed_at, i.closed_by?.login, `${how}: ${kind} #${i.number}, ${i.title}`)
    }
  }
  for (const c of comments) {
    const n = Number(String(c.issue_url).split('/').pop())
    put(n, `${repo}#${n}:${c.id}`, c.created_at, c.user?.login, String(c.body ?? '').slice(0, 4000))
  }
  all.sort((a, b) => a.m.at.localeCompare(b.m.at))
  const chunks = new Map<string, FeedChunk>()
  for (const {n, m} of all) {
    const key = `github:${repo}#${n}:${m.at.slice(0, 7)}`
    const title = byNumber.get(n)?.title
    if (!chunks.has(key)) chunks.set(key, {feed: `github:${repo}`, key, title: `${repo}#${n}${title ? ` ${title}` : ''}`, medium: 'other', solo: false, messages: []})
    chunks.get(key)!.messages.push(m)
  }
  return [...chunks.values()]
}

/** at most `limit` messages, oldest first, never stopping between two of the same moment: the next read starts after it */
export function firstOf(chunks: FeedChunk[], limit: number | undefined): FeedChunk[] {
  const ats = chunks.flatMap((c) => c.messages.map((m) => m.at)).sort()
  if (!limit || ats.length <= limit) return chunks
  const last = ats[limit - 1]!
  return chunks.map((c) => ({...c, messages: c.messages.filter((m) => m.at <= last)})).filter((c) => c.messages.length)
}

/** The entry "GitHub" in hwai feed:list: which repositories it could be, not a feed itself. */
export const github: FeedType = {
  id: 'github', title: 'GitHub', from: FROM, medium: 'other', goalsOnly: true, each: 'repository',
  problem: githubProblem,
  async read() {
    throw new Error('GitHub is read one repository at a time: github:<owner>/<repo> (hwai feed:repos lists yours).')
  },
}

export function githubType(id: string): FeedType | undefined {
  const repo = GITHUB_RE.exec(id)?.[1]
  if (!repo) return undefined
  return {
    id, title: `GitHub ${repo}`, from: `the issues and pull requests of ${repo}`, medium: 'other', goalsOnly: true,
    problem: githubProblem,
    async read(o: ReadOptions): Promise<ReadResult> {
      // after the cursor, not before the first pull's window
      const after = Math.max(Date.parse(o.cursor.imported_through ?? '') || 0, (Date.parse(o.since ?? '') || 0) - 1)
      const q = `since=${new Date(after).toISOString()}&per_page=100&sort=updated&direction=asc`
      const [me, issues, comments] = await Promise.all([gh(['api', 'user', '--jq', '.login']),
        pages(`repos/${repo}/issues?state=all&${q}`), pages(`repos/${repo}/issues/comments?${q}`)])
      const out = new Set(o.exclude.map((x) => x.toLowerCase()))
      const chunks = firstOf(saidOn(repo, issues, comments, after, me.trim(), o.self)
        .filter((c) => !out.has(c.key.replace(/^github:/, '').replace(/:[^:]*$/, '').toLowerCase()) && !out.has(c.title.toLowerCase())), o.limit)
      const ms = chunks.flatMap((c) => c.messages)
      const last = ms.reduce((t, m) => (m.at > t ? m.at : t), '')
      return {chunks, next: last ? {imported_through: last} : {}, counts: {read: ms.length, mine: ms.filter((m) => m.self).length, conversations: chunks.length}}
    },
  }
}
