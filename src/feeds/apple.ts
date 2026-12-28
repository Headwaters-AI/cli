/**
 * The Apple feeds: Messages, Notes, and Contacts (only to name the people in a thread). Read-only,
 * straight from the local databases with the system's sqlite3, which needs Full Disk Access for the
 * app that runs this. Message text stored as an attributed string is decoded the way
 * faces-sh/apple-mcp does it (utils/typedstream.ts, MIT).
 */
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {MESSAGES_SEND, osascript} from './osa.js'
import type {Outgoing} from './outbox.js'
import {fromMatches, hasWords, type SearchHit, type SearchQuery} from './search.js'
import type {FeedChunk, FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

const HOME = os.homedir()
const CHAT_DB = process.env.HWAI_CHAT_DB || path.join(HOME, 'Library/Messages/chat.db')
const NOTES_DB = process.env.HWAI_NOTES_DB || path.join(HOME, 'Library/Group Containers/group.com.apple.notes/NoteStore.sqlite')
const AB_DIR = path.join(HOME, 'Library/Application Support/AddressBook')
const APPLE_EPOCH = 978307200
const SQLITE = '/usr/bin/sqlite3'
export const FDA_HINT = 'Give Full Disk Access to the app that runs hwai (your terminal, or the desktop app): System ' +
  'Settings > Privacy & Security > Full Disk Access. Then open it again.'

/** Why a feed's own data could not be read, for a program to act on. */
export type Reason = 'no_access' | 'not_set_up' | 'locked' | 'schema' | 'key_changed'
export class FeedError extends Error {
  constructor(message: string, readonly reason?: Reason) {
    super(message)
  }
}
export class NoAccess extends FeedError {
  constructor(message: string) {
    super(message, 'no_access')
  }
}

/** macOS refusing to let this app see a file */
export const denied = (err: unknown) => ['EPERM', 'EACCES'].includes((err as {code?: string}).code ?? '')

/** A failed database read as words for a person. Never the query, the command or what sqlite printed. */
export function dbError(err: unknown, db: string, sealed = false): FeedError {
  const e = err as {stderr?: string; message?: string; code?: string}
  const msg = String(e.stderr || e.message || err)
  const name = path.basename(db)
  if (denied(err) || /authorization denied|unable to open|not authorized|not permitted/i.test(msg)) return new NoAccess(FDA_HINT)
  if (e.code === 'ETIMEDOUT' || /database is (locked|busy)/i.test(msg)) return new FeedError(`${name} is busy. Try again in a minute.`, 'locked')
  if (/file is not a database/i.test(msg) && sealed) {
    return new FeedError('Signal\'s key has changed. Run hwai feed:disconnect signal, then hwai feed:connect signal.', 'key_changed')
  }
  if (/no such (table|column)|file is not a database|malformed/i.test(msg)) {
    return fs.statSync(db, {throwIfNoEntry: false})?.size === 0
      ? new FeedError(`${name} is empty. Open its app on this Mac once, then try again.`, 'not_set_up')
      : new FeedError(`${name} is not laid out as hwai expects. Update hwai; if it is up to date, report this.`, 'schema')
  }
  return new FeedError(`Could not read ${name}.`)
}

export function sql(db: string, query: string): Array<Record<string, unknown>> {
  try {
    // an app writing to its database holds it for a moment: wait, and never for ever
    const txt = execFileSync(SQLITE, ['-readonly', '-json', '-cmd', '.timeout 5000', db, query],
      {maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, killSignal: 'SIGKILL'})
    return txt.trim() ? JSON.parse(txt) as Array<Record<string, unknown>> : []
  } catch (err) {
    throw dbError(err, db)
  }
}

export function readable(db: string): string | undefined {
  if (process.platform !== 'darwin') return 'This feed reads a Mac\'s own data: run it on the Mac.'
  try {
    fs.statSync(db)
    sql(db, 'select 1')
    return undefined
  } catch (err) {
    if (denied(err)) return FDA_HINT
    return (err as {code?: string}).code === 'ENOENT' ? `Nothing to read: ${path.basename(db)} is not on this Mac.` : (err as Error).message
  }
}

// ---------- chats (Messages, Signal) ----------
/** A database row of a chat: its number (in the order rows arrived), its chat, and whether it is the person's, with words. */
export interface ChatRow {id: number; chat: string; own: boolean; at: string}

/** Rows read a page at a time: a long history is more than one answer holds. */
export const PAGE = 20_000
export function allRows<T extends ChatRow>(after: number, page: (after: number) => T[]): T[] {
  const out: T[] = []
  for (;;) {
    const rows = page(after)
    for (const r of rows) out.push(r)
    if (rows.length < PAGE) return out
    after = rows[rows.length - 1].id
  }
}

/**
 * What a chat feed sends of the rows past its cursor: the chats the person wrote in, whole, so what they were just
 * asked is there too. One where only others wrote waits until the person does. The cursor is the person's newest
 * message, so what others said after it is read again with the answer (an upload leaves out the lines it already sent), and `earlier` reads what each chat they now wrote in holds before the cursor,
 * back to their own message before. `from` is where an older version's cursor stood: nothing there is read again.
 * `limit` counts rows, and never ends before the person's first one, so a pull always gets further.
 */
export function chatBatch<T extends ChatRow>(opts: ReadOptions, rows: T[], earlier: (chats: string[], from: number, to: number) => T[]) {
  const after = opts.cursor.position ?? 0
  const from = opts.cursor.from ?? after
  const fresh = opts.limit === undefined ? rows : rows.slice(0, Math.max(opts.limit, rows.findIndex((r) => r.own) + 1))
  const last = new Map(fresh.filter((r) => r.own).map((r) => [r.chat, r.id]))
  const position = [...last.values()].reduce((a, b) => Math.max(a, b), 0) || opts.cursor.position
  const before = last.size && after > from ? earlier([...last.keys()], from, after) : []
  const send = [...before, ...fresh].filter((r) => last.has(r.chat))
  const imported_through = fresh.reduce((t, r) => (r.id <= (position ?? 0) && (!t || r.at > t) ? r.at : t), opts.cursor.imported_through)
  return {send, read: fresh.length, next: {position, imported_through, from}}
}

const iso = (appleSecs: number) => new Date((appleSecs + APPLE_EPOCH) * 1000).toISOString()
/** chat.db dates are nanoseconds since 2001 on a current macOS, seconds on an old one */
const appleSecs = (d: number) => (d > 1e12 ? d / 1e9 : d)
const toApple = (isoTime: string) => (Date.parse(isoTime) / 1000 - APPLE_EPOCH)

// ---------- attributed string text (typedstream) ----------
const ARCHIVE = ['$classname', '$classes', '$archiver', 'NSAttributedString', 'NSMutableString', 'NSDictionary', 'NSObject',
  'NSValue', 'NSNumber', 'NSString', 'streamtyped', '__kIM']
function bookkeeping(t: string): boolean {
  const s = t.trim()
  return !s || ARCHIVE.some((k) => s.includes(k)) || /^at_\d+_[0-9A-Fa-f-]{8,}$/.test(s) || /^[0-9A-Fa-f-]{16,}$/.test(s)
}
export function typedstreamText(blob: Buffer): string | undefined {
  let i = 0
  const n = blob.length
  while (i < n) {
    const plus = blob.indexOf(0x2b, i)
    if (plus === -1 || plus + 1 >= n) break
    let j = plus + 1
    let len = blob[j]
    j += 1
    if (len === 0x81) {
      len = blob.readUInt16LE(j)
      j += 2
    } else if (len === 0x82) {
      len = blob[j] | (blob[j + 1] << 8) | (blob[j + 2] << 16)
      j += 3
    } else if (len >= 0x80) {
      i = plus + 1
      continue
    }
    if (len <= 0 || j + len > n) {
      i = plus + 1
      continue
    }
    const text = blob.subarray(j, j + len).toString('utf8')
    if (text && !text.includes('�') && !bookkeeping(text)) return text
    i = j + len
  }
  return undefined
}

// ---------- contacts: names for the people in a thread ----------
const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')
const phoneKey = (s: unknown) => {
  const d = digits(s)
  return d.length >= 7 ? d.slice(-10) : null
}
export interface Contacts { byHandle: Map<string, string>; people: number }
export function readContacts(): Contacts {
  const byHandle = new Map<string, string>()
  let people = 0
  const dbs = [path.join(AB_DIR, 'AddressBook-v22.abcddb')]
  try {
    for (const s of fs.readdirSync(path.join(AB_DIR, 'Sources'))) dbs.push(path.join(AB_DIR, 'Sources', s, 'AddressBook-v22.abcddb'))
  } catch {
    // no synced sources
  }
  for (const db of dbs.filter((f) => fs.existsSync(f))) {
    let recs: Array<Record<string, unknown>>
    try {
      recs = sql(db, 'select Z_PK id, ZFIRSTNAME f, ZLASTNAME l, ZORGANIZATION o from ZABCDRECORD where ZFIRSTNAME is not null or ZLASTNAME is not null or ZORGANIZATION is not null')
    } catch {
      continue
    }
    const name = new Map(recs.map((r) => [r.id, [r.f, r.l].filter(Boolean).join(' ') || String(r.o ?? '')]))
    people += recs.length
    for (const p of sql(db, 'select ZOWNER o, ZFULLNUMBER n from ZABCDPHONENUMBER')) {
      const k = phoneKey(p.n)
      if (k && name.has(p.o)) byHandle.set(k, name.get(p.o) as string)
    }
    for (const e of sql(db, 'select ZOWNER o, lower(ZADDRESS) a from ZABCDEMAILADDRESS')) {
      if (e.a && name.has(e.o)) byHandle.set(String(e.a), name.get(e.o) as string)
    }
  }
  return {byHandle, people}
}
/** Contacts, read once per run: every feed names people with it. */
let CONTACTS: Contacts | undefined
export const contacts = (): Contacts => (CONTACTS ??= readContacts())

/** The name Contacts has for a phone number or an email address, if any. */
export const contactName = (handle: unknown): string | null => nameFor(handle, contacts())

/** People in Contacts whose name holds `q`, or who have `q` as a number or address: each with every handle they have. */
export function findContacts(q: string): Array<{name: string; handles: string[]}> {
  const c = contacts()
  const want = q.trim().toLowerCase()
  const byName = new Map<string, string[]>()
  for (const [h, n] of c.byHandle) byName.set(n, [...(byName.get(n) ?? []), h])
  const hit = nameFor(q, c)
  return [...byName].filter(([n]) => (want && n.toLowerCase().includes(want)) || n === hit)
    .map(([name, handles]) => ({name, handles: handles.map((h) => (h.includes('@') ? h : `…${h}`))}))
}

export function nameFor(handle: unknown, c: Contacts): string | null {
  if (!handle) return null
  const h = String(handle)
  return c.byHandle.get(h.includes('@') ? h.toLowerCase() : (phoneKey(h) ?? '')) || null
}

/** A speaker label a thread's `Speaker: text` lines accept, and never one that reads as the person. */
export function speakerLabel(name: string | null, fallback: string, self: string): string {
  let l = String(name ?? '').replace(/[^\p{L}\p{N}\s.\-'’,&()/+]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!l || !/^[\p{L}\p{N}]/u.test(l)) l = fallback
  if (l.toLowerCase() === self.toLowerCase()) l = `${l} (contact)`
  return l
}

const excluded = (opts: ReadOptions, ...names: Array<string | null | undefined>) =>
  names.some((n) => n && opts.exclude.includes(n.toLowerCase()))

// ---------- Messages ----------
/** A SQL LIKE test for one word, for words plain enough that SQLite's ASCII-only case folding cannot miss one. */
const likeWord = (w: string) => (/^[\x20-\x7e]+$/.test(w) ? `m.text like '%${w.replace(/'/g, "''").replace(/[\\%_]/g, '\\$&')}%' escape '\\'` : '1')

/** Messages that match, newest first: pages of the database are read from the newest back, and reading stops at the limit. */
async function searchMessages(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const contacts = readContacts()
  const hits: SearchHit[] = []
  const PAGE = 2000
  const lo = q.since === undefined ? '0' : String(BigInt(Math.floor((q.since / 1000 - APPLE_EPOCH) * 1e6)) * 1000n)
  // the date column is a 64-bit integer, larger than a number holds exactly: the page's last date is carried as the text SQLite gave
  const hi = q.until === undefined ? '9223372036854775807' : String(BigInt(Math.floor((q.until / 1000 - APPLE_EPOCH) * 1e6)) * 1000n + 999n)
  // messages with text only in attributedBody cannot be tested in SQL, so they always come through
  const plain = q.words.map(likeWord).join(' and ')
  let d = hi
  let rowid = Number.MAX_SAFE_INTEGER
  for (;;) {
    const rows = sql(CHAT_DB, `
      select m.ROWID id, m.is_from_me me, m.date d, cast(m.date as text) ds, m.text t,
        case when (m.text is null or m.text = '') and m.attributedBody is not null then hex(m.attributedBody) end ab,
        c.chat_identifier cid, c.display_name dn, c.style st, h.id hid
      from message m
        join chat_message_join cmj on cmj.message_id = m.ROWID
        join chat c on c.ROWID = cmj.chat_id
        left join handle h on h.ROWID = m.handle_id
      where m.associated_message_type = 0 and m.item_type = 0 and m.date >= ${lo}
        and (m.date < ${d} or (m.date = ${d} and m.ROWID < ${rowid}))
        and ((m.text is null or m.text = '') or (${plain}))
      order by m.date desc, m.ROWID desc limit ${PAGE}`)
    for (const r of rows) {
      const text = (r.t ? String(r.t) : (r.ab ? typedstreamText(Buffer.from(String(r.ab), 'hex')) : '') || '').replace(/￼/g, '').trim()
      if (!text || !hasWords(q.words, text)) continue
      const group = Number(r.st) === 43
      const other = group ? null : nameFor(r.cid, contacts)
      const label = String(r.dn || '') || (group ? 'group chat' : other || String(r.cid || 'someone'))
      const me = Number(r.me) === 1
      const handle = me ? '' : String(r.hid || (group ? '' : r.cid || ''))
      const who = me ? self : (group ? nameFor(r.hid, contacts) : other) || handle || 'someone'
      if (!fromMatches(q.from, me, who, handle, label)) continue
      hits.push({feed: 'imessage', conversation: {id: String(r.cid ?? ''), label}, from: who, self: me, at: iso(appleSecs(Number(r.d))), text})
      if (hits.length >= q.limit) return hits
    }
    if (rows.length < PAGE) return hits
    const last = rows[rows.length - 1]
    d = String(last.ds)
    rowid = Number(last.id)
  }
}
export const imessage: FeedType = {
  id: 'imessage',
  title: 'Messages',
  from: 'Messages on this Mac (iMessage and SMS)',
  medium: 'text message',
  problem: () => readable(CHAT_DB),
  search: searchMessages,
  async send(o: Outgoing) {
    const q = (v: string) => `'${v.replace(/'/g, "''")}'`
    let chat = ''
    let handle = ''
    if (o.thread) {
      chat = String(sql(CHAT_DB, `select guid from chat where chat_identifier = ${q(o.thread)} order by ROWID desc limit 1`)[0]?.guid ?? '')
      if (!chat) throw new Error(`No conversation ${o.thread} in Messages.`)
    } else if (o.to) {
      handle = o.to.trim()
      // a name: the number or address Contacts has for it, as Messages knows it
      if (!/^[+\d][\d\s().-]{5,}$|@/.test(handle)) {
        const want = handle.toLowerCase()
        const keys = [...readContacts().byHandle].filter(([, n]) => n.toLowerCase() === want).map(([k]) => k)
        if (!keys.length) throw new Error(`No one called ${o.to} in Contacts: give their number or address.`)
        const ids = sql(CHAT_DB, 'select id from handle').map((r) => String(r.id))
        handle = ids.find((h) => keys.includes(h.includes('@') ? h.toLowerCase() : (phoneKey(h) ?? ''))) ?? keys[0]
      }
    } else {
      throw new Error('Say who it goes to (--to), or the conversation it answers (--thread).')
    }
    osascript(MESSAGES_SEND, [o.body, chat, handle])
    return chat || handle
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const contacts = readContacts()
    const since = opts.since ? Math.floor(toApple(opts.since) * 1e9) : 0
    const messages = (with_: string, where: string, tail: string) => sql(CHAT_DB, `${with_}
      select m.ROWID id, m.is_from_me me, m.date d, m.text t,
        case when (m.text is null or m.text = '') and m.attributedBody is not null then hex(m.attributedBody) end ab,
        c.ROWID chat, c.chat_identifier cid, c.display_name dn, c.style st, h.id hid
      from message m
        join chat_message_join cmj on cmj.message_id = m.ROWID
        join chat c on c.ROWID = cmj.chat_id
        left join handle h on h.ROWID = m.handle_id
      where m.associated_message_type = 0 and m.item_type = 0 and m.date > ${since} and ${where}
      order by m.ROWID ${tail}`).map((r) => {
      const text = (r.t ? String(r.t) : (r.ab ? typedstreamText(Buffer.from(String(r.ab), 'hex')) : '') || '').replace(/\uFFFC/g, '').trim()
      return {id: Number(r.id), chat: String(r.chat), own: Number(r.me) === 1 && !!text, at: iso(appleSecs(Number(r.d))), text,
        me: Number(r.me) === 1, group: Number(r.st) === 43, cid: String(r.cid ?? ''), dn: String(r.dn || ''), hid: r.hid}
    })
    const rows = allRows(opts.cursor.position ?? 0, (x) => messages('', `m.ROWID > ${Number(x)}`, `limit ${PAGE}`))
    const batch = chatBatch(opts, rows, (chats, from, to) => {
      const in_ = chats.map(Number).join(',')
      // the person's message before, in each chat: one with words, or one whose words are only in attributedBody
      const prev = `with prev as (select j.chat_id chat, max(o.ROWID) id from message o join chat_message_join j on j.message_id = o.ROWID
        where j.chat_id in (${in_}) and o.ROWID <= ${to} and o.is_from_me = 1 and o.associated_message_type = 0 and o.item_type = 0
          and case when ifnull(o.text, '') <> '' then replace(o.text, char(65532), '') <> '' else o.attributedBody is not null end
        group by j.chat_id)`
      return messages(prev, `c.ROWID in (${in_}) and m.ROWID > ${from} and m.ROWID <= ${to}
        and m.ROWID > ifnull((select id from prev where prev.chat = c.ROWID), 0)`, '')
    })
    const chunks = new Map<string, FeedChunk>()
    let mine = 0
    let theirs = 0
    for (const r of batch.send) {
      const {id, at, text, me, group} = r
      if (!text) continue
      const other = group ? null : nameFor(r.cid, contacts)
      const title = r.dn || (group ? 'group chat' : other || r.cid || 'someone')
      if (excluded(opts, title, r.cid, other)) continue
      const key = `imessage:${r.chat}:${at.slice(0, 7)}`
      let c = chunks.get(key)
      if (!c) chunks.set(key, c = {feed: 'imessage', key, title: group ? `group chat: ${title}` : title, medium: 'text message', solo: false, messages: []})
      if (me) mine++
      else theirs++
      const who = me ? opts.self : speakerLabel(group ? nameFor(r.hid, contacts) : other, group ? 'Someone' : 'Them', opts.self)
      c.messages.push({id: `imessage:${id}`, at, self: me, who, text} satisfies FeedMessage)
    }
    // a conversation with nothing of the person's own in this window says nothing about them
    const kept = [...chunks.values()].filter((c) => c.messages.some((m) => m.self))
    return {chunks: kept, next: batch.next, counts: {read: batch.read, mine, theirs, conversations: kept.length}}
  },
}

// ---------- Notes (gzipped protobuf: document 2 > note 3 > text 2) ----------
function pbField(buf: Buffer, want: number): Buffer | null {
  let i = 0
  const varint = () => {
    let r = 0
    let s = 0
    let b: number
    do {
      b = buf[i++]
      r += (b & 0x7f) * 2 ** s
      s += 7
    } while (b & 0x80 && i < buf.length)
    return r
  }
  while (i < buf.length) {
    const key = varint()
    const field = Math.floor(key / 8)
    const wt = key & 7
    if (wt === 0) varint()
    else if (wt === 1) i += 8
    else if (wt === 5) i += 4
    else if (wt === 2) {
      const len = varint()
      if (field === want) return buf.subarray(i, i + len)
      i += len
    } else return null
  }
  return null
}
function noteText(hex: string): string | null {
  try {
    const raw = gunzipSync(Buffer.from(hex, 'hex'))
    const doc = pbField(raw, 2)
    const note = doc && pbField(doc, 3)
    const text = note && pbField(note, 2)
    return text ? text.toString('utf8') : null
  } catch {
    return null
  }
}

export const notes: FeedType = {
  id: 'notes',
  title: 'Notes',
  from: 'Apple Notes on this Mac',
  medium: 'journal entry',
  problem: () => readable(NOTES_DB),
  async read(opts: ReadOptions): Promise<ReadResult> {
    // the cursor is the newest note's own number, an older one its time cut to a millisecond: the note itself is just past either
    const cut = opts.cursor.imported_through
    const since = opts.cursor.position !== undefined ? opts.cursor.position + 1e-6 : cut ? toApple(cut) + 0.001 : opts.since ? toApple(opts.since) : 0
    // locked, shared and deleted notes are never read
    const rows = sql(NOTES_DB, `
      select n.ZIDENTIFIER uid, n.ZTITLE1 title, printf('%!.20g', n.ZMODIFICATIONDATE1) mod, hex(d.ZDATA) data
      from ZICCLOUDSYNCINGOBJECT n
        join ZICNOTEDATA d on d.Z_PK = n.ZNOTEDATA
        left join ZICCLOUDSYNCINGOBJECT fo on fo.Z_PK = n.ZFOLDER
      where ifnull(n.ZMARKEDFORDELETION, 0) = 0 and ifnull(n.ZISPASSWORDPROTECTED, 0) = 0
        and n.ZSERVERSHAREDATA is null and ifnull(fo.ZFOLDERTYPE, 0) != 1 and d.ZDATA is not null
        and n.ZMODIFICATIONDATE1 > ${since}
      order by n.ZMODIFICATIONDATE1${opts.limit ? ` limit ${Number(opts.limit)}` : ''}`)
    const chunks = new Map<string, FeedChunk>()
    let last = opts.cursor.imported_through
    let position = opts.cursor.position
    let kept = 0
    for (const r of rows) {
      position = Math.max(position ?? 0, Number(r.mod))
      const at = iso(Number(r.mod ?? 0))
      if (!last || at > last) last = at
      const text = (noteText(String(r.data)) ?? '').replace(/￼/g, '').replace(/\n{3,}/g, '\n\n').trim()
      if (!text || excluded(opts, String(r.title ?? ''))) continue
      kept++
      const month = at.slice(0, 7)
      const key = `notes:${month}`
      let c = chunks.get(key)
      if (!c) chunks.set(key, c = {feed: 'notes', key, title: `Notes, ${month}`, medium: 'journal entry', solo: true, messages: []})
      // a note edited again comes back under its own id with its new time: the latest wins downstream
      c.messages.push({id: `notes:${r.uid}:${Math.floor(Number(r.mod ?? 0))}`, at, self: true, who: opts.self, text})
    }
    return {chunks: [...chunks.values()], next: {position, imported_through: last}, counts: {read: rows.length, mine: kept, months: chunks.size}}
  },
}
