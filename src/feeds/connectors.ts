/**
 * Connectors hwai can read as it reads its own feeds. It holds no sign-in to them: the harness that has the
 * connector (3rdI, or any agent app) makes the calls. A read here is written as if it could call the connector
 * itself; each call whose result was not handed in stops it, and the pull answers with the calls it needs
 * ({"calls": [{tool, args}]}). The harness makes them, hands every result so far back, and asks again, until
 * the read has all it needs. Nothing handed in is written to disk.
 *
 * A connector with no reader here is read by the person's agent instead (hwai feed:mark).
 */
import {contactName, speakerLabel} from './apple.js'
import {assemble, isolate, type MailItem, NOREPLY} from './email.js'
import {eventText} from './event.js'
import {stripHtml} from './email.js'
import type {FeedAccount, FeedChunk, ReadOptions, ReadResult} from './types.js'

export interface Call {tool: string; args: Record<string, unknown>}
/** A call the harness made, with the JSON the connector answered. */
export interface Given extends Call {result: unknown}

/** What a read still needs: the calls to make before it can go on. */
export class NeedCalls extends Error {
  constructor(readonly calls: Call[]) {
    super(`This connector is read by the app that holds it: ${calls.length} calls to make first (--given).`)
  }
}

type Ask = <T>(calls: Call[]) => T[]
export interface Reader {
  /** the CLI's own feed this connector stands in for: its conversations keep their addresses, and its cursor carries over */
  as?: string
  medium: string
  goalsOnly?: boolean
  /** what the person can choose between, for a connector that holds several (calendars) */
  accounts?(ask: Ask): FeedAccount[]
  read(ask: Ask, opts: ReadOptions): ReadResult
}

const same = (c: Call) => JSON.stringify([c.tool, Object.entries(c.args).sort(([a], [b]) => a.localeCompare(b))])

/** The results of these calls, in order; the ones not handed in are asked for together. */
export function asker(given: Given[]): Ask {
  const had = new Map(given.map((g) => [same(g), g.result]))
  return <T>(calls: Call[]) => {
    const missing = calls.filter((c) => !had.has(same(c)))
    if (missing.length) throw new NeedCalls(missing)
    return calls.map((c) => had.get(same(c)) as T)
  }
}

/** Every page of a listing, one after another. */
function pages<T extends {nextPageToken?: string}>(ask: Ask, tool: string, args: Record<string, unknown>): T[] {
  const out: T[] = []
  for (let token = ''; ;) {
    const [r] = ask<T>([{tool, args: {...args, ...(token ? {pageToken: token} : {})}}])
    out.push(r ?? {} as T)
    if (!r?.nextPageToken || r.nextPageToken === token) return out
    token = r.nextPageToken
  }
}

const DAY = 86_400_000

// ---------- Gmail ----------
interface GmailMessage {
  id: string
  internalDate?: string
  date?: string
  labelIds?: string[]
  sender?: string
  addressDisplayNames?: Array<{displayName?: string; emailAddress?: string}>
  subject?: string
  plaintextBody?: string
}

/** Mail that is only HTML comes as Markdown, its layout as tables: the cells' words, without the pipes. */
const untable = (t: string) => /\|[ \t]*\|/.test(t) ? t.replace(/^[ \t|:-]*\|[ \t|:-]*$/gm, '').replace(/[ \t]*\|[ \t|]*/g, ' ') : t

const gmailReader: Reader = {
  as: 'gmail',
  medium: 'email',
  read(ask, opts) {
    // a feed marked by an agent before this reader has a time and no position
    const position = opts.cursor.position ?? (opts.cursor.imported_through ? Date.parse(opts.cursor.imported_through) : 0)
    const since = opts.since ? Date.parse(opts.since) : 0
    const floor = position || since
    // the conversations the person has written in since the floor (a day's margin: Gmail's date is a calendar date)
    const after = floor ? ` after:${new Date(floor - DAY).toISOString().slice(0, 10).replace(/-/g, '/')}` : ''
    const found = pages<{threads?: Array<{id: string}>; nextPageToken?: string}>(ask, 'search_threads', {query: `in:sent${after}`, view: 'THREAD_VIEW_IDS_ONLY', pageSize: 50})
    const threads = [...new Set(found.flatMap((p) => (p.threads ?? []).map((t) => t.id)))]
    const items: MailItem[] = []
    let bulk = 0
    ask<{messages?: GmailMessage[]}>(threads.map((threadId) => ({tool: 'get_thread', args: {threadId, messageFormat: 'PLAIN_TEXT'}}))).forEach((t, i) => {
      for (const m of t?.messages ?? []) {
        const self = (m.labelIds ?? []).includes('SENT')
        const address = (m.sender ?? '').toLowerCase()
        if (!self && (NOREPLY.test(address.split('@')[0]!) || (m.labelIds ?? []).includes('CATEGORY_PROMOTIONS'))) {
          bulk++
          continue
        }
        const name = m.addressDisplayNames?.find((a) => a.emailAddress?.toLowerCase() === address)?.displayName
        const body = untable(m.plaintextBody ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n')
        items.push({id: `gmail:${m.id}`, thread: threads[i]!, ms: Number(m.internalDate ?? Date.parse(m.date ?? '')) || 0, self, sender: name || address, address,
          subject: m.subject ?? '', text: isolate(body)})
      }
    })
    const res = assemble('gmail', 'email', items, {...opts, cursor: {...opts.cursor, position}},
      (it) => it.self ? opts.self : speakerLabel(contactName(it.address) ?? (it.sender.includes('@') ? null : it.sender), 'Someone', opts.self))
    return {...res, counts: {...res.counts, bulk}}
  },
}

// ---------- Google Calendar ----------
interface When {date?: string; dateTime?: string}
interface GoogleEvent {
  id: string
  recurringEventId?: string
  summary?: string
  description?: string
  location?: string
  status?: string
  updated?: string
  start?: When
  end?: When
  attendees?: Array<{email?: string; displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string}>
}
const at = (w: When | undefined) => Date.parse(w?.dateTime ?? (w?.date ? `${w.date}T00:00:00Z` : ''))
const ANSWER: Record<string, string> = {declined: 'you declined', needsAction: 'you have not answered', tentative: 'you answered maybe'}

/** The person's calendars, without holidays, birthdays and others Google keeps. */
const calendarsOf = (ask: Ask): FeedAccount[] =>
  pages<{calendars?: Array<{id: string; summary?: string}>; nextPageToken?: string}>(ask, 'list_calendars', {}).flatMap((p) => p.calendars ?? [])
    .filter((c) => !/#.*@group\.v\.calendar\.google\.com$/i.test(c.id)).map((c) => ({id: c.id, name: c.summary ?? c.id}))

/** What was added or changed since the last read, up to a year ahead. A series counts once, by its next occurrence. */
const calendarReader: Reader = {
  medium: 'other',
  goalsOnly: true,
  accounts: calendarsOf,
  read(ask, opts) {
    const after = opts.cursor.imported_through ? Date.parse(opts.cursor.imported_through) : 0
    const now = opts.now ?? Date.now()
    // whole days, so a read asks for the same calls until the day turns
    const from = `${(opts.since ?? new Date(now - 30 * DAY).toISOString()).slice(0, 10)}T00:00:00`
    const to = `${new Date(now + 365 * DAY).toISOString().slice(0, 10)}T00:00:00`
    const calendars = calendarsOf(ask).filter((c) => (opts.accounts?.includes(c.id) ?? true) && !opts.exclude.includes(c.name.toLowerCase()))
    const found: Array<{e: GoogleEvent; cal: string; start: number; updated: number}> = []
    // each calendar's pages follow one another; the calendars go side by side
    const needed: Call[] = []
    for (const c of calendars) {
      let events: GoogleEvent[] = []
      try {
        events = pages<{events?: GoogleEvent[]; nextPageToken?: string}>(ask, 'list_events', {calendarId: c.id, startTime: from, endTime: to, orderBy: 'startTime', pageSize: 250}).flatMap((p) => p.events ?? [])
      } catch (err) {
        if (!(err instanceof NeedCalls)) throw err
        needed.push(...err.calls)
        continue
      }
      const series = new Map<string, {e: GoogleEvent; cal: string; start: number; updated: number}>()
      for (const e of events) {
        const start = at(e.start)
        const updated = Date.parse(e.updated ?? '') || 0
        if (!e.summary?.trim() || Number.isNaN(start) || updated <= after) continue
        const k = e.recurringEventId ?? e.id
        const had = series.get(k)
        // the next occurrence; before it, the latest one gone by
        if (!had || (had.start < now && start > had.start)) series.set(k, {e, cal: c.name, start, updated: Math.max(updated, had?.updated ?? 0)})
        else had.updated = Math.max(updated, had.updated)
      }
      found.push(...series.values())
    }
    if (needed.length) throw new NeedCalls(needed)
    let rows = found.sort((a, b) => a.updated - b.updated || a.e.id.localeCompare(b.e.id))
    if (opts.limit !== undefined) rows = rows.slice(0, opts.limit)
    const latest = rows.at(-1)?.updated ?? 0
    const feed = 'connector:claude_ai_Google_Calendar'
    const chunks = new Map<string, FeedChunk>()
    for (const {e, cal, start, updated} of rows.sort((a, b) => a.start - b.start)) {
      const month = new Date(start).toISOString().slice(0, 7)
      const key = `${feed}:${cal}:${month}`
      if (!chunks.has(key)) chunks.set(key, {feed, key, title: `${cal}, ${month}`, medium: 'other', solo: true, messages: []})
      const guests = (e.attendees ?? []).filter((x) => !x.self && !x.resource).map((x) => contactName((x.email ?? '').toLowerCase()) ?? x.displayName ?? x.email ?? '').filter(Boolean)
      chunks.get(key)!.messages.push({id: `${e.recurringEventId ?? e.id}@${updated}`, at: new Date(start).toISOString(), self: true, who: opts.self,
        text: eventText({title: e.summary!, start, end: at(e.end) || start, allDay: !e.start?.dateTime, repeats: e.recurringEventId ? 'repeats' : undefined,
          cancelled: e.status === 'cancelled', answer: ANSWER[e.attendees?.find((x) => x.self)?.responseStatus ?? ''], where: e.location,
          with: guests.length > 12 ? [...guests.slice(0, 12), `${guests.length - 12} more`] : guests, notes: stripHtml(e.description ?? '')})})
    }
    return {chunks: [...chunks.values()], next: latest ? {imported_through: new Date(latest).toISOString()} : {imported_through: opts.cursor.imported_through},
      counts: {read: rows.length, upcoming: rows.filter((r) => r.start > now).length, calendars: calendars.length}}
  },
}

/** The connectors with a reader, by their server's name in the harness. */
const READERS: Array<[RegExp, Reader]> = [
  [/^claude_ai_Gmail$/i, gmailReader],
  [/^claude_ai_Google_Calendar$/i, calendarReader],
]
export const readerOf = (server: string): Reader | undefined => READERS.find(([rx]) => rx.test(server))?.[1]
