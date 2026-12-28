/**
 * The ledger of a face's feeds lives on the face's own state, never on this machine, so every
 * computer and harness the person uses sees the same thing:
 *
 *   goal "all feeds up to date"
 *     test "the Messages feed is up to date"   value: its settings and cursor; verified by each pull
 *     test "the Notes feed is up to date"
 *     test "the state reflects the feeds"      reopened by a pull that brings new evidence; an agent
 *                                              verifies it once the evidence is worked into the state
 *
 * A pull tasks its feed's premise first: the task's lease keeps a second machine from importing the
 * same feed at once, and a lock file a second pull on this one. The premise's TTL lets a feed go stale on its own.
 */
import fs from 'node:fs'
import os from 'node:os'
import {dirname, join} from 'node:path'
import {HwAPIError, HwClient} from '../client.js'
import {failure} from '../net.js'
import {seg} from '../utils.js'
import type {FeedSettings, FeedType} from './types.js'

export const GOAL = 'all feeds up to date'
export const REFLECTS = 'the state reflects the feeds'
export const feedKey = (t: FeedType) => `the ${t.title} feed is up to date`
/** how long a pull keeps a feed "up to date" unless told otherwise: six and a half hours */
export const DEFAULT_TTL = 23_400

/**
 * How often a feed is synced (#2578), kept in its settings (value.every): a new feed takes the account's default,
 * 4 hours unless chosen (hwai account:preferences feed_sync_seconds); each feed then keeps its own (hwai feed:every).
 *
 * Its premise's TTL is not that interval but how long a read stays true (#2581): twice the interval, and never
 * under a day. A sync that finds nothing new writes nothing until half of that is gone, then renews it once. So
 * a feed read every 5 minutes writes two to four rows a day to the state, not 288, and the state is never wrong:
 * every reader sees it up to date while its last read holds, and stale once none has renewed it.
 */
export const SYNC_DEFAULT = 4 * 3600
export const SYNC_MIN = 300
export const SYNC_MAX = 7 * 24 * 3600
/** how long a read keeps a feed "up to date": twice its interval, and at least a day */
export const staleness = (every: number) => Math.max(2 * every, 86_400)
/** a feed's interval: its own, else its premise's TTL from before #2581 (when that was the interval), else none */
export function everyOf(s: FeedSettings | undefined, ttl?: unknown): number | undefined {
  if (s && typeof s.every === 'number' && s.every > 0) return s.every
  return typeof ttl === 'number' && ttl > 0 ? ttl : undefined
}
/** an idle sync renews the read only once less than half of its TTL is left */
export function needsRenewal(until: string | undefined, ttl: number, now = Date.now()): boolean {
  if (!until) return true
  return Date.parse(until) - now < (ttl * 1000) / 2
}

/** "4h", "90m", "1d" or a number of seconds, as seconds; undefined when it is none of those */
export function parseEvery(s: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d)?\s*$/i.exec(s)
  if (!m) return undefined
  const n = Number(m[1]) * ({s: 1, m: 60, h: 3600, d: 86_400}[(m[2] ?? 's').toLowerCase() as 's'])
  return Number.isFinite(n) ? Math.round(n) : undefined
}

/** seconds as a person reads them: 4h, 90m, 1d 12h */
export function showEvery(n: number): string {
  const d = Math.floor(n / 86_400), h = Math.floor(n % 86_400 / 3600), m = Math.round(n % 3600 / 60)
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || `${n}s`
}

/** the account's default interval for a new feed, or 4 hours when the server does not say */
export async function syncDefault(client: HwClient): Promise<number> {
  try {
    const p = await client.get('/v1/user/preferences') as {feed_sync_seconds?: unknown}
    return typeof p.feed_sync_seconds === 'number' && p.feed_sync_seconds > 0 ? p.feed_sync_seconds : SYNC_DEFAULT
  } catch {
    return SYNC_DEFAULT
  }
}

/** set how often a connected feed is synced: its settings' every, and the TTL that goes with it */
export async function setEvery(client: HwClient, stateId: string, t: FeedType, seconds: number): Promise<void> {
  const s = await settingsOf(client, stateId, t)
  if (!s) throw new Error(`${t.title} is not connected: hwai feed:connect ${t.id}`)
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value: {...s, every: seconds}, ttl_seconds: staleness(seconds)})
}

export interface FaceInfo {
  alias: string
  name: string
  stateId: string
}

/** The face a feed belongs to (one of the caller's own), and its state. */
export async function faceWithState(client: HwClient, face: string): Promise<FaceInfo> {
  const alias = face.replace(/^@[^~]*~/, '').replace(/^~/, '').trim() || 'me'
  let f: Record<string, unknown>
  try {
    f = await client.get(`/v1/faces/${seg(alias)}`) as Record<string, unknown>
  } catch (err) {
    if (err instanceof HwAPIError && err.statusCode === 404) throw new Error(`No face of yours named ${alias}.`)
    throw err
  }
  const st = f.state as string | {id?: string} | null | undefined
  const stateId = typeof st === 'string' ? st : st?.id
  if (!stateId) {
    throw new Error(`The face ${alias} has no state of its own, and a feed is kept on it. ` +
      `Make one: hwai state:create --face ${alias}`)
  }
  return {alias: String(f.alias ?? alias), name: String(f.name ?? alias), stateId}
}

const path = (id: string, route = '') => `/v1/states/${seg(id)}${route}`
const item = (id: string, key: string) => path(id, `/items/${seg(key)}`)

export async function premise(client: HwClient, stateId: string, key: string): Promise<Record<string, unknown> | undefined> {
  const r = await client.stateReply('GET', path(stateId, '/items'), {params: {key, format: 'json'}})
  if (!r.ok) return undefined
  const data = (r.data.data as Array<Record<string, unknown>> | undefined) ?? []
  return data.find((p) => p.key === key)
}

/** A refusal because someone holds the feed, in words for a person, or undefined when it is another refusal.
 * 3rdI before 0.25.1 knows it by "another pull is running", in small letters: keep those words. */
function heldWords(status: number, text: string): Error | undefined {
  const m = status === 409 ? /is tasked to (.+?)(?: until ([^,]+?))?(?:, and this write|\s+already|$)/.exec(text) : null
  if (!m) return undefined
  const until = m[2] ? ` until ${m[2].trim()}` : ''
  return failure(m[1]!.startsWith('feed:') ? `Not now: another pull is running on this feed${until}. Try again after it.`
    : `${m[1]} is working on this${until}. Try again after it.`, 'held', {statusCode: 409})
}
const textOf = (d: Record<string, unknown>) => String(d.text ?? d.error ?? JSON.stringify(d)).slice(0, 400)

async function write(client: HwClient, method: 'POST' | 'PATCH', p: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await client.stateReply(method, p, {body})
  if (!r.ok) throw heldWords(r.status, textOf(r.data)) ?? failure(textOf(r.data), undefined, {statusCode: r.status})
  return r.data
}

/** Make the goal and the evidence test if they are missing. */
export async function ensureGoal(client: HwClient, stateId: string): Promise<void> {
  if (!await premise(client, stateId, GOAL)) {
    await write(client, 'POST', path(stateId, '/items'), {type: 'premise', key: GOAL, kind: 'goal',
      value: 'Every connected feed has been read recently, and what it brought is in this state.'})
  }
  if (!await premise(client, stateId, REFLECTS)) {
    await write(client, 'POST', path(stateId, '/items'), {type: 'premise', key: REFLECTS, kind: 'test', and: GOAL,
      value: 'Pass when every evidence message the feeds wrote to this state\'s log has been worked into its premises.',
      status: 'verified'})
  }
}

/**
 * A feed's settings and cursor, or undefined when it is not connected to this face. A disconnected feed
 * counts as not connected, unless `kept` asks for the record it left behind (connect resumes from it).
 */
export async function settingsOf(client: HwClient, stateId: string, t: FeedType, kept = false): Promise<FeedSettings | undefined> {
  const p = await premise(client, stateId, feedKey(t))
  const v = p?.value as FeedSettings | undefined
  if (!v || typeof v !== 'object' || v.feed !== t.id) return undefined
  return v.disconnected && !kept ? undefined : v
}

/**
 * The accounts a search of this feed may look in: those chosen for the face it feeds, or undefined for all of them.
 * A face that does not have the feed is refused: whose choice would it be? When it cannot be asked, that is an error, not all of them.
 */
export async function accountsOf(client: HwClient, alias: string, t: FeedType): Promise<string[] | undefined> {
  if (!t.accounts) return undefined
  const face = await faceWithState(client, alias)
  const had = await settingsOf(client, face.stateId, t, true)
  if (!had) throw failure(`it is not connected to ${face.alias}: hwai feed:connect ${t.id} --face ${face.alias}`, 'not_connected')
  return had.accounts
}

/** Every feed connected to this face, with its premise's status. */
export async function connected(client: HwClient, stateId: string): Promise<Array<{key: string; status: string; settings: FeedSettings; until?: string; every?: number; disabled: boolean}>> {
  const r = await client.stateReply('GET', path(stateId, '/items'), {params: {format: 'json', all: 'true'}})
  const all = (r.data.data as Array<Record<string, unknown>> | undefined) ?? []
  return all.filter((p) => p.type === 'premise' && p.value && typeof p.value === 'object' && (p.value as FeedSettings).feed && !(p.value as FeedSettings).disconnected)
    .map((p) => ({key: String(p.key), status: String(p.status ?? 'open'), settings: p.value as FeedSettings,
      until: typeof p.verified_until === 'string' ? p.verified_until : undefined,
      every: everyOf(p.value as FeedSettings, p.ttl_seconds),
      disabled: (p.value as FeedSettings).disabled === true}))
}

export async function connect(client: HwClient, stateId: string, t: FeedType, s: FeedSettings,
  every?: number): Promise<void> {
  await ensureGoal(client, stateId)
  const key = feedKey(t)
  const had = await premise(client, stateId, key)
  if (had) {
    // a feed that was disconnected has no TTL: give it one again, so it asks for a sync like any connected feed
    const was = had.value as FeedSettings | undefined
    const n = every ?? everyOf(was, had.ttl_seconds) ?? await syncDefault(client)
    await write(client, 'PATCH', item(stateId, key), {value: {...s, every: n}, ttl_seconds: staleness(n)})
    return
  }
  const n = every ?? await syncDefault(client)
  await write(client, 'POST', path(stateId, '/items'), {type: 'premise', key, kind: 'test', and: GOAL, value: {...s, every: n},
    ttl_seconds: staleness(n), description: `Pass when ${t.from} has been read up to now.`})
}

/**
 * Stop a feed: nothing pulls it, and it asks for no sync. Its record stays on the premise (the cursor, the
 * settings), so connecting it again resumes where it stopped. Returns false when it is not connected.
 * (A feed with a sign-in drops it in the command, through its signOut.)
 */
export async function disconnect(client: HwClient, stateId: string, t: FeedType): Promise<boolean> {
  const s = await settingsOf(client, stateId, t)
  if (!s) return false
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value: {...s, disconnected: true}, ttl_seconds: null})
  return true
}

/**
 * Disable a feed (its settings and cursor stay, no pull reads it, and its premise never expires, so
 * it never asks for a sync), or enable it again with a TTL. A disabled feed is still connected:
 * enabling it needs no new sign-in. Returns the settings written.
 */
export async function setDisabled(client: HwClient, stateId: string, t: FeedType, s: FeedSettings, disabled: boolean,
): Promise<FeedSettings> {
  const {disabled: _was, ...rest} = s
  const n = everyOf(s) ?? await syncDefault(client)
  const value: FeedSettings = disabled ? {...rest, disabled: true} : {...rest, every: n}
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value, ttl_seconds: disabled ? null : staleness(n)})
  return value
}

/** Take the feed for this pull. False when another pull holds it. */
/** This computer's own lock on a pull: the server holds a feed for a writer, and every pull here writes under one
 * name, so it cannot tell two of them apart. The file names the process that holds it; one that is gone holds nothing. */
const lockFile = (stateId: string, t: FeedType) => join(os.homedir(), '.headwaters', 'locks', `${stateId}-${t.id.replace(/\W+/g, '-')}.pid`)
function lockHere(file: string, seconds: number): boolean {
  fs.mkdirSync(dirname(file), {recursive: true, mode: 0o700})
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, String(process.pid), {flag: 'wx', mode: 0o600})
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      if (heldHere(file, seconds)) return false
      fs.rmSync(file, {force: true})
    }
  }
  return false
}
function heldHere(file: string, seconds: number): boolean {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > seconds * 1000) return false
    // nothing in it yet: it was made a moment ago
    const pid = Number(fs.readFileSync(file, 'utf8'))
    if (pid) process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Take the feed for one pull: undefined when it is ours, or why it is not. */
export async function lease(client: HwClient, stateId: string, t: FeedType, who: string, seconds: number): Promise<Error | undefined> {
  const file = lockFile(stateId, t)
  if (!lockHere(file, seconds)) return failure('Not now: another pull is running on this feed, on this computer. Try again after it.', 'held')
  let ok = false
  try {
    const r = await client.stateReply('POST', path(stateId, '/task'), {body: {key: feedKey(t), author: who, ttl_seconds: seconds,
      prompt: `Pull the ${t.title} feed into this face and its state.`}})
    ok = r.ok
    return ok ? undefined : heldWords(r.status, textOf(r.data)) ?? failure(textOf(r.data), undefined, {statusCode: r.status})
  } finally {
    if (!ok) fs.rmSync(file, {force: true})
  }
}

/** Let the feed go. A server that cannot be told keeps it for an hour, which the next pull from here renews:
 * not a reason to fail a pull that finished. */
export async function release(client: HwClient, stateId: string, t: FeedType, who: string): Promise<void> {
  try {
    await client.stateReply('POST', path(stateId, '/release'), {body: {key: feedKey(t), author: who}})
  } catch {
    // see above
  } finally {
    fs.rmSync(lockFile(stateId, t), {force: true})
  }
}

/**
 * Record a finished pull: what it changed, and the run as the test's evidence. `changes` go on top of the
 * settings as they are now, so what was set while the pull ran (disabled, paths, an interval) stays.
 */
export async function finish(client: HwClient, stateId: string, t: FeedType, s: FeedSettings, evidence: string,
  who: string, ttlSeconds?: number, changes: Partial<FeedSettings> = s): Promise<void> {
  const had = await premise(client, stateId, feedKey(t))
  const value: FeedSettings = {...s, ...(had?.value as FeedSettings | undefined), ...changes}
  // the feed's own interval (one connected before #2581 kept it as its TTL), else the account's default
  const n = everyOf(value, had?.ttl_seconds) ?? await syncDefault(client)
  // one stopped while the pull ran asks for no sync
  const ttl = value.disabled || value.disconnected ? null : ttlSeconds ?? staleness(n)
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value: {...value, every: n}, status: 'verified', evidence, author: who, ttl_seconds: ttl})
}

/** The most items the server takes in one request. */
const BATCH = 20

/** The pull an evidence line says it came from (`read`, one of `of` lines). */
function readOf(line: string): {read: string; of: number} | undefined {
  try {
    const {read, of} = JSON.parse(line) as {read?: unknown; of?: unknown}
    return typeof read === 'string' && typeof of === 'number' ? {read, of} : undefined
  } catch {
    return undefined
  }
}

/** The evidence in the state's log already. */
async function written(client: HwClient, stateId: string): Promise<string[]> {
  const r = await client.stateReply('GET', path(stateId, '/items'), {params: {key: REFLECTS, format: 'json'}})
  // no such premise: nothing is written there yet. Anything else unread could mean writing it all twice.
  if (!r.ok && r.status !== 404) throw new Error(String(r.data.text ?? r.data.error ?? r.status).slice(0, 400))
  return ((r.data.data as Array<{type?: string; content?: Array<{text?: string}>}> | undefined) ?? [])
    .filter((m) => m.type === 'message').map((m) => (Array.isArray(m.content) ? m.content.map((p) => p.text ?? '').join('') : ''))
}

/**
 * Write what a pull found for the state into its log, and reopen the evidence test for an agent. A pull that
 * stopped partway is run again, so only what the log does not hold is written: a line that is there, and
 * every line of a read whose evidence is all there (a model words it differently the second time).
 */
export async function writeEvidence(client: HwClient, stateId: string, t: FeedType, lines: string[], who: string): Promise<number> {
  if (!lines.length) return 0
  const had = await written(client, stateId)
  const pull = readOf(lines[0]!)
  const done = pull && had.filter((l) => readOf(l)?.read === pull.read).length >= pull.of
  const held = new Set(had)
  const fresh = done ? [] : lines.filter((l) => !held.has(l))
  const message = (content: string) => ({type: 'message', role: 'assistant', content, about: [REFLECTS], author: who})
  for (let i = 0; i < fresh.length; i += BATCH) {
    await write(client, 'POST', path(stateId, '/items'), {items: fresh.slice(i, i + BATCH).map(message)})
  }
  await write(client, 'PATCH', item(stateId, REFLECTS), {status: 'open', author: who})
  if (fresh.length) {
    await client.stateReply('POST', path(stateId, '/items'), {body: message(
      `${fresh.length} new evidence message${fresh.length === 1 ? '' : 's'} from the ${t.title} feed, to be worked into this state.`)})
  }
  return lines.length
}
