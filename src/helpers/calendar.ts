/**
 * The Apple Calendar feed: the events in Calendar on this Mac (iCloud, Google, Exchange and local calendars,
 * as Calendar shows them), read from its own store. An event is evidence of what the person has planned, so a
 * pull reads what was added or changed since the last one, from a year back to a year ahead. Birthdays,
 * subscribed calendars (holidays), hidden events and reminders (what has a due date) are left out. Read only.
 */
import os from 'node:os'
import path from 'node:path'
import {readable, sql} from '../feeds/apple.js'
import {eventText} from '../feeds/event.js'
import type {SearchQuery} from '../feeds/search.js'
import type {FeedAccount, ReadOptions} from '../feeds/types.js'
import {leftOut, matches, serve} from './_serve.js'

const DB = process.env.HWAI_CALENDAR_DB || path.join(os.homedir(), 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb')
const APPLE_EPOCH = 978307200
const YEAR = 365 * 86400
const toApple = (ms: number) => ms / 1000 - APPLE_EPOCH
const fromApple = (s: number) => (s + APPLE_EPOCH) * 1000

interface Row {
  id: number
  uuid: string
  summary: string | null
  notes: string | null
  start: number
  end: number | null
  allDay: number
  modified: number | null
  repeats: number
  cal: string | null
  store: string | null
  place: string | null
  address: string | null
  status: number | null
  freq: number | null
  every: number | null
}

// a calendar is known by its account and its name, which are the same on each of the person's Macs
const idOf = (store: unknown, title: unknown) => `${store || 'On My Mac'}/${title || 'Calendar'}`
function calendars(): FeedAccount[] {
  const rows = sql(DB, "select distinct s.name as store, c.title from Calendar c left join Store s on s.ROWID = c.store_id where c.subcal_url is null and coalesce(c.title, '') <> ''")
  return rows.map((r) => ({id: idOf(r.store, r.title), name: `${r.title} (${r.store || 'On My Mac'})`})).sort((a, b) => a.name.localeCompare(b.name))
}

/** Events in the window, with their calendar and place, in the calendars chosen; `where` narrows it further. */
function events(where: string, chosen?: string[]): Row[] {
  const now = toApple(Date.now())
  return sql(DB, `
    select i.ROWID as id, i.UUID as uuid, i.summary, i.description as notes, i.start_date as start, i.end_date as "end",
      i.all_day as allDay, i.last_modified as modified, i.has_recurrences as repeats, i.status,
      c.title as cal, s.name as store, l.title as place, l.address,
      (select r.frequency from Recurrence r where r.owner_id = i.ROWID limit 1) as freq,
      (select r.interval from Recurrence r where r.owner_id = i.ROWID limit 1) as every
    from CalendarItem i
    join Calendar c on c.ROWID = i.calendar_id
    left join Store s on s.ROWID = c.store_id
    left join Location l on l.ROWID = i.location_id
    where i.due_date is null and coalesce(i.hidden, 0) = 0 and coalesce(i.birthday_id, -1) <= 0
      and c.subcal_url is null and coalesce(i.summary, '') <> ''
      and (i.start_date between ${now - YEAR} and ${now + YEAR}
        or (i.has_recurrences = 1 and i.start_date < ${now + YEAR}
          and exists (select 1 from Recurrence r where r.owner_id = i.ROWID and (r.end_date is null or r.end_date > ${now - YEAR}))))
      and (${where})`).filter((r) => chosen?.includes(idOf(r.store, r.cal)) ?? true) as unknown as Row[]
}

/** Everyone invited to these events, by event, as names (the person left out). */
function guests(ids: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  if (!ids.length) return out
  const rows = sql(DB, `
    select p.owner_id as item, coalesce(nullif(trim(x.display_name), ''), nullif(trim(x.first_name || ' ' || coalesce(x.last_name, '')), ''), p.email) as name
    from Participant p left join Identity x on x.ROWID = p.identity_id
    where coalesce(p.is_self, 0) = 0 and p.owner_id in (${ids.join(',')})`)
  for (const r of rows) {
    const name = String(r.name ?? '').replace(/^mailto:/i, '').trim()
    if (!name) continue
    const k = Number(r.item)
    out.set(k, [...(out.get(k) ?? []), name])
  }
  return out
}

/** An event in a line or two, as the person would say it. */
function said(e: Row, with_: string[]): string {
  const start = fromApple(e.start)
  const unit = ({1: 'day', 2: 'week', 3: 'month', 4: 'year'} as Record<number, string>)[e.freq ?? 0]
  return eventText({title: e.summary!, start, end: e.end ? fromApple(e.end) : start, allDay: e.allDay === 1,
    repeats: !e.repeats ? undefined : unit ? `repeats every ${(e.every ?? 1) > 1 ? `${e.every} ${unit}s` : unit}` : 'repeats',
    cancelled: e.status === 3, where: [e.place, e.address && e.address !== e.place ? e.address : ''].filter(Boolean).join(', '),
    with: with_, notes: e.notes ?? ''})
}

const iso = (s: number) => new Date(fromApple(s)).toISOString()

function read(req: ReadOptions) {
  // the cursor keeps milliseconds and Calendar finer, so what is within a millisecond of it was read already
  const after = req.cursor?.imported_through ? toApple(Date.parse(req.cursor.imported_through)) : undefined
  // a first pull reads every event from its window on; later ones, what was added or changed since
  const since = req.since ? toApple(Date.parse(req.since)) : -Infinity
  // a series still running counts on a first pull, however long ago it started
  let rows = events(after !== undefined ? `coalesce(i.last_modified, 0) >= ${after + 0.001}` : `i.start_date >= ${Number.isFinite(since) ? since : -1e12} or i.has_recurrences = 1`, req.accounts)
    .filter((e) => !leftOut(req.exclude, e.cal))
    .sort((a, b) => (a.modified ?? 0) - (b.modified ?? 0) || a.id - b.id)
  if (req.limit) rows = rows.slice(0, req.limit)
  const who = guests(rows.map((r) => r.id))
  const chunks = new Map<string, {key: string; title: string; medium: string; solo: boolean; messages: unknown[]}>()
  for (const e of rows.sort((a, b) => a.start - b.start)) {
    const month = iso(e.start).slice(0, 7)
    const key = `calendar:${e.cal ?? 'Calendar'}:${month}`
    if (!chunks.has(key)) chunks.set(key, {key, title: `${e.cal ?? 'Calendar'}, ${month}`, medium: 'other', solo: true, messages: []})
    chunks.get(key)!.messages.push({id: `${e.uuid}@${e.modified ?? 0}`, at: iso(e.start), self: true, who: req.self, text: said(e, who.get(e.id) ?? [])})
  }
  const latest = rows.reduce((m, e) => Math.max(m, e.modified ?? 0), after ?? 0)
  const future = rows.filter((e) => fromApple(e.start) > Date.now()).length
  return {
    chunks: [...chunks.values()],
    next: latest ? {imported_through: iso(latest)} : (req.cursor ?? {}),
    counts: {events: rows.length, upcoming: future, calendars: new Set(rows.map((e) => e.cal)).size},
  }
}

function search(req: {query: SearchQuery; self: string}) {
  const q = req.query
  const rows = events('1', q.accounts).filter((e) => matches(q, fromApple(e.start), req.self, true, e.summary ?? '', e.notes ?? '', e.place ?? '', e.address ?? ''))
    .sort((a, b) => b.start - a.start).slice(0, q.limit)
  const who = guests(rows.map((r) => r.id))
  return {hits: rows.map((e) => ({conversation: {id: e.cal ?? 'Calendar', label: e.cal ?? 'Calendar'}, from: req.self, self: true, at: iso(e.start), text: said(e, who.get(e.id) ?? [])}))}
}

serve({
  describe: () => {
    const problem = readable(DB)
    return {title: 'Calendar', from: 'the events in Calendar on this Mac, a year back and a year ahead', medium: 'other', can: ['read', 'search'], goals_only: true,
      ...(problem ? {problem} : {accounts: calendars()})}
  },
  read,
  search,
})
