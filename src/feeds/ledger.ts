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
 * same feed at once. The premise's TTL lets a feed go stale on its own.
 */
import fs from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'
import {HwAPIError, HwClient} from '../client.js'
import {seg} from '../utils.js'
import type {FeedSettings, FeedType} from './types.js'

export const GOAL = 'all feeds up to date'
export const REFLECTS = 'the state reflects the feeds'
export const feedKey = (t: FeedType) => `the ${t.title} feed is up to date`
/** how long a pull keeps a feed "up to date" unless told otherwise: six and a half hours */
export const DEFAULT_TTL = 23_400

/** How often a feed is synced (#2578): its premise's TTL. A new feed takes the account's default, 4 hours unless
 * chosen (hwai account:preferences feed_sync_seconds); each feed then keeps its own (hwai feed:every). */
export const SYNC_DEFAULT = 4 * 3600
export const SYNC_MIN = 300
export const SYNC_MAX = 7 * 24 * 3600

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

/** set how often a connected feed is synced: its premise's TTL */
export async function setEvery(client: HwClient, stateId: string, t: FeedType, seconds: number): Promise<void> {
  await write(client, 'PATCH', item(stateId, feedKey(t)), {ttl_seconds: seconds})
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

async function premise(client: HwClient, stateId: string, key: string): Promise<Record<string, unknown> | undefined> {
  const r = await client.stateReply('GET', path(stateId, '/items'), {params: {key, format: 'json'}})
  if (!r.ok) return undefined
  const data = (r.data.data as Array<Record<string, unknown>> | undefined) ?? []
  return data.find((p) => p.key === key)
}

async function write(client: HwClient, method: 'POST' | 'PATCH', p: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await client.stateReply(method, p, {body})
  if (!r.ok) throw new Error(String(r.data.text ?? r.data.error ?? JSON.stringify(r.data)).slice(0, 400))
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

/** Every feed connected to this face, with its premise's status. */
/**
 * A sync that found nothing new writes nothing to the state (#2581): the state's log is replayed on every read,
 * and a row per idle check (288 a day per feed at 5 minutes) would slow every read of it. The time of that check
 * is kept on this machine instead, in ~/.headwaters/checked.json, by state and feed.
 */
const checkedFile = () => nodePath.join(os.homedir(), '.headwaters', 'checked.json')
function readChecked(): Record<string, string> {
  try {
    const v = JSON.parse(fs.readFileSync(checkedFile(), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, string> : {}
  } catch {
    return {}
  }
}
export function checkedAt(stateId: string, feed: string): string | undefined {
  return readChecked()[`${stateId}:${feed}`]
}
export function markChecked(stateId: string, feed: string, at = new Date()): void {
  const all = readChecked()
  all[`${stateId}:${feed}`] = at.toISOString()
  fs.mkdirSync(nodePath.dirname(checkedFile()), {recursive: true, mode: 0o700})
  const tmp = `${checkedFile()}.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1), {mode: 0o600})
  fs.renameSync(tmp, checkedFile())
}
/** A feed's premise as the state holds it, then moved on by an idle check made here since: verified until that check plus its interval. */
export function withCheck<T extends {status: string; until?: string; every?: number}>(stateId: string, feed: string, f: T): T {
  const at = checkedAt(stateId, feed)
  const every = f.every
  if (!at || !every) return f
  const until = new Date(Date.parse(at) + every * 1000).toISOString()
  if (f.until && Date.parse(f.until) >= Date.parse(until)) return f
  return {...f, status: 'verified', until}
}

export async function connected(client: HwClient, stateId: string): Promise<Array<{key: string; status: string; settings: FeedSettings; until?: string; every?: number; disabled: boolean}>> {
  const r = await client.stateReply('GET', path(stateId, '/items'), {params: {format: 'json', all: 'true'}})
  const all = (r.data.data as Array<Record<string, unknown>> | undefined) ?? []
  return all.filter((p) => p.type === 'premise' && p.value && typeof p.value === 'object' && (p.value as FeedSettings).feed && !(p.value as FeedSettings).disconnected)
    .map((p) => withCheck(stateId, (p.value as FeedSettings).feed, {key: String(p.key), status: String(p.status ?? 'open'),
      settings: p.value as FeedSettings,
      until: typeof p.verified_until === 'string' ? p.verified_until : undefined,
      every: typeof p.ttl_seconds === 'number' ? p.ttl_seconds : undefined,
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
    const ttl = every ?? (was?.disconnected ? await syncDefault(client) : undefined)
    await write(client, 'PATCH', item(stateId, key), {value: s, ...(ttl ? {ttl_seconds: ttl} : {})})
    return
  }
  await write(client, 'POST', path(stateId, '/items'), {type: 'premise', key, kind: 'test', and: GOAL, value: s,
    ttl_seconds: every ?? await syncDefault(client), description: `Pass when ${t.from} has been read up to now.`})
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
  ttlSeconds?: number): Promise<FeedSettings> {
  const {disabled: _was, ...rest} = s
  const value: FeedSettings = disabled ? {...rest, disabled: true} : rest
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value,
    ttl_seconds: disabled ? null : ttlSeconds ?? await syncDefault(client)})
  return value
}

/** Take the feed for this pull. False when another pull holds it. */
export async function lease(client: HwClient, stateId: string, t: FeedType, who: string, seconds: number): Promise<boolean> {
  const r = await client.stateReply('POST', path(stateId, '/task'), {body: {key: feedKey(t), author: who, ttl_seconds: seconds,
    prompt: `Pull the ${t.title} feed into this face and its state.`}})
  return r.ok
}

export async function release(client: HwClient, stateId: string, t: FeedType, who: string): Promise<void> {
  await client.stateReply('POST', path(stateId, '/release'), {body: {key: feedKey(t), author: who}})
}

/** Record a finished pull: the new cursor, and the run as the test's evidence. */
export async function finish(client: HwClient, stateId: string, t: FeedType, s: FeedSettings, evidence: string,
  who: string, ttlSeconds?: number): Promise<void> {
  // left out, the feed keeps its own interval; one that never had any (connected before #2578) takes the default
  const ttl = ttlSeconds ?? ((await premise(client, stateId, feedKey(t)))?.ttl_seconds ? undefined : await syncDefault(client))
  await write(client, 'PATCH', item(stateId, feedKey(t)), {value: s, status: 'verified', evidence, author: who,
    ...(ttl ? {ttl_seconds: ttl} : {})})
}

/** Write what a pull found for the state into its log, and reopen the evidence test for an agent. */
export async function writeEvidence(client: HwClient, stateId: string, t: FeedType, lines: string[], who: string): Promise<number> {
  let n = 0
  for (const content of lines) {
    await write(client, 'POST', path(stateId, '/items'), {type: 'message', role: 'assistant', content, about: [REFLECTS], author: who})
    n++
  }
  if (n) {
    await write(client, 'PATCH', item(stateId, REFLECTS), {status: 'open', author: who})
    await client.stateReply('POST', path(stateId, '/items'), {body: {type: 'message', role: 'assistant', author: who, about: [REFLECTS],
      content: `${n} new evidence message${n === 1 ? '' : 's'} from the ${t.title} feed, to be worked into this state.`}})
  }
  return n
}
