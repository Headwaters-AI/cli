/**
 * What the two mail feeds (Apple Mail and Gmail) share: reading one RFC-822 message into its own prose
 * (quoted replies, forwarded blocks and mobile signatures cut away), telling bulk mail from a person's,
 * and turning a pile of messages into threads and chunks with the cursor the other feeds use.
 * Nothing here touches disk or the network.
 */
import {createHash} from 'node:crypto'
import type {FeedChunk, FeedCursor, ReadOptions, ReadResult} from './types.js'

export const MAX_BODY = 4000

/** Someone else's mail as context: its first MAX_BODY characters, ending on a whole word. The person's own is never cut. */
export const shorten = (t: string) => (t.length > MAX_BODY ? t.slice(0, MAX_BODY).replace(/\s+\S*$/, '') + ' [...]' : t)

// ---------- headers and MIME (a small reader: no dependencies) ----------
export type Headers = Map<string, string[]>

function decodeBytes(buf: Buffer, charset: string | undefined): string {
  try {
    return new TextDecoder((charset || 'utf-8').toLowerCase()).decode(buf)
  } catch {
    return buf.toString('utf8')
  }
}

function qpBytes(s: string, header = false): Buffer {
  const t = (header ? s.replace(/_/g, ' ') : s).replace(/=\r?\n/g, '')
  const out: number[] = []
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) {
      out.push(parseInt(t.slice(i + 1, i + 3), 16))
      i += 2
    } else out.push(...Buffer.from(t[i], 'latin1'))
  }
  return Buffer.from(out)
}

/** RFC 2047 encoded words ("=?utf-8?B?...?=") in a header value, decoded. */
export function decodeWords(v: string): string {
  return v.replace(/(\?=)\s+(?==\?)/g, '$1').replace(/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, cs: string, enc: string, text: string) => {
    const bytes = enc.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : qpBytes(text, true)
    return decodeBytes(bytes, cs.split('*')[0])
  })
}

function splitHead(raw: string): {head: string; body: string} {
  const m = /\r?\n\r?\n/.exec(raw)
  return m ? {head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length)} : {head: raw, body: ''}
}

export function parseHeaders(head: string): Headers {
  const h: Headers = new Map()
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const k = line.slice(0, i).trim().toLowerCase()
    const list = h.get(k) ?? []
    list.push(line.slice(i + 1).trim())
    h.set(k, list)
  }
  return h
}

const first = (h: Headers, k: string) => h.get(k)?.[0] ?? ''

/** "text/plain; charset=utf-8" as its type and its parameters. */
function params(v: string): {type: string; p: Record<string, string>} {
  const [type, ...rest] = v.split(';')
  const p: Record<string, string> = {}
  for (const r of rest) {
    const m = /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|([^\s;]*))/.exec(r)
    if (m) p[m[1].toLowerCase()] = m[2] ?? m[3] ?? ''
  }
  return {type: type.trim().toLowerCase(), p}
}

function textParts(raw: string, out: {plain: string[]; html: string[]}, depth = 0): void {
  const {head, body} = splitHead(raw)
  const h = parseHeaders(head)
  const ct = params(first(h, 'content-type') || 'text/plain')
  if (ct.type.startsWith('multipart/') && ct.p.boundary && depth < 8) {
    const marker = `--${ct.p.boundary}`
    for (const part of body.split(marker).slice(1)) {
      if (part.startsWith('--')) break
      textParts(part.replace(/^\r?\n/, ''), out, depth + 1)
    }
    return
  }
  if ((ct.type !== 'text/plain' && ct.type !== 'text/html') || /attachment/i.test(first(h, 'content-disposition'))) return
  const cte = first(h, 'content-transfer-encoding').toLowerCase()
  const bytes = Buffer.from(body, 'latin1')
  const decoded = cte === 'base64' ? Buffer.from(body.replace(/\s+/g, ''), 'base64') : cte === 'quoted-printable' ? qpBytes(body) : bytes
  ;(ct.type === 'text/plain' ? out.plain : out.html).push(decodeBytes(decoded, ct.p.charset))
}

export function stripHtml(t: string): string {
  return t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
}

// ---------- quoted history ----------
const DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
const QUOTES: RegExp[] = [
  new RegExp(`^[ \\t]*On\\s+${DAY}\\w*\\b[\\s\\S]{0,400}?\\bwrote:`, 'im'),
  /^[ \t]*Le\s[^\n]{0,200}(?:\n[^\n]{0,200}){0,2}\ba\s+écrit\s*:/im,
  /^\s*Begin forwarded message:\s*$/im,
  /^-{2,}\s*Forwarded message\s*-{2,}/im,
  /^-{2,}\s*Original Message\s*-{2,}/im,
  /^[ \t]*(?:From|Sent|To|Subject):[^\n]+\n(?:[ \t]*(?:From|Sent|To|Cc|Subject):[^\n]*(?:\n|$)){1,}/im,
  /^\s*>/m,
  /Sent from my (?:iphone|ipad|mobile|android|phone|samsung|blackberry|galaxy)\b/i,
]

/** The author's own prose: everything before the earliest quote, forward or mobile-signature marker. */
export function isolate(text: string): string {
  let cut = text.length
  for (const rx of QUOTES) {
    const m = rx.exec(text)
    if (m && m.index < cut) cut = m.index
  }
  return text.slice(0, cut).trim()
}

// ---------- one message ----------
export interface Address {name: string; address: string}

export function addresses(values: string[]): Address[] {
  const out: Address[] = []
  for (const v of values.map(decodeWords)) {
    for (const m of v.matchAll(/(?:"([^"]*)"|([^<,"]*?))\s*<([^>]+)>|([^\s,<>"]+@[^\s,<>"]+)/g)) {
      const address = (m[3] ?? m[4] ?? '').trim().toLowerCase()
      if (address.includes('@')) out.push({name: (m[1] ?? m[2] ?? '').trim(), address})
    }
  }
  return out
}

export interface Parsed {
  messageId: string
  at: string
  from: Address | undefined
  subject: string
  /** the message's own words, quoted history cut away ('' when there are none) */
  text: string
  bulk: boolean
}

export const NOREPLY = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|mailer-daemon|postmaster|bounces?|alerts?)\b/i

/** Mail a person did not write to this reader: a list, a notice, an automatic reply. */
export function isBulk(h: Headers, from: Address | undefined): boolean {
  if (h.has('list-unsubscribe') || h.has('list-id')) return true
  if (/^(?:bulk|list|junk)$/i.test(first(h, 'precedence'))) return true
  const auto = first(h, 'auto-submitted')
  if (auto && !/^no$/i.test(auto)) return true
  return !!from && NOREPLY.test(from.address.split('@')[0])
}

export function parseMessage(raw: Buffer | string): Parsed {
  const text = typeof raw === 'string' ? raw : raw.toString('latin1')
  const {head} = splitHead(text)
  const h = parseHeaders(head)
  const out = {plain: [] as string[], html: [] as string[]}
  textParts(text, out)
  const body = (out.plain.length ? out.plain.join('\n') : stripHtml(out.html.join('\n'))).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n')
  const from = addresses(h.get('from') ?? [])[0]
  const d = Date.parse(first(h, 'date'))
  return {
    messageId: first(h, 'message-id').replace(/^<|>$/g, '').trim(),
    at: Number.isNaN(d) ? '' : new Date(d).toISOString(),
    from,
    subject: decodeWords(first(h, 'subject')),
    text: isolate(body),
    bulk: isBulk(h, from),
  }
}

// ---------- threads ----------
/** One message with its place in a conversation, whichever mail source it came from. */
export interface MailItem {
  /** the source's own id, stable across pulls */
  id: string
  thread: string
  /** epoch ms */
  ms: number
  self: boolean
  /** the sender's display name or address */
  sender: string
  address: string
  subject: string
  text: string
  /** the person's own and new although it is older than what was read through: it reached this computer late */
  late?: boolean
}

export const subjectOf = (s: string) => s.replace(/^\s*(?:(?:re|fwd?|aw|sv)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim()

export const shortId = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12)

/** Shorter than this many words, the same words twice are two messages ("Thanks, see you there"). */
const DRAFT_WORDS = 40
/** This share of a message's three-word runs found again in a later one makes it an earlier version of it. */
const DRAFT_SHARE = 0.8
const runs = (t: string) => {
  const w = t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return {words: w.length, all: new Set(w.slice(2).map((x, i) => `${w[i]} ${w[i + 1]} ${x}`))}
}

/** Whether `later` is `earlier` sent again, as it was or revised. */
export function isRevision(earlier: string, later: string): boolean {
  const a = runs(earlier)
  if (a.words < DRAFT_WORDS) return false
  const b = runs(later).all
  let held = 0
  for (const r of a.all) if (b.has(r)) held++
  return held >= a.all.size * DRAFT_SHARE
}

/**
 * Chunks and a cursor from the mail a source holds. `cursor.position` is the newest sent message already
 * read (epoch ms). A conversation is read when the person wrote in it after the cursor: its new messages
 * come, and when the person had not written in it before, so does everything earlier in the window (the mail
 * they were answering). Nothing newer than the newest sent message read is sent, so the next pull finds it.
 * `limit` counts the person's own new messages, oldest first.
 * A conversation nobody else wrote in is the person's own writing (`solo`), and of a text they sent again,
 * revised or not, the last version is kept.
 */
export function assemble(feed: string, medium: string, items: MailItem[], opts: ReadOptions, label: (it: MailItem) => string): ReadResult {
  const after = opts.cursor.position ?? 0
  const since = opts.since ? Date.parse(opts.since) : 0
  const floor = after || since
  const byThread = new Map<string, MailItem[]>()
  for (const it of items) byThread.set(it.thread, [...(byThread.get(it.thread) ?? []), it])
  // the person's own new messages across all conversations, oldest first, cut at the limit
  let fresh = items.filter((it) => it.self && (it.late || it.ms > floor)).sort((a, b) => a.ms - b.ms)
  if (opts.limit !== undefined) fresh = fresh.slice(0, opts.limit)
  const boundary = Math.max(after, fresh.at(-1)?.ms ?? 0)
  const threads = new Set(fresh.map((it) => it.thread))
  // someone left out takes the whole conversation with them: what the person wrote to them stays out too
  const out = (it: MailItem) => [it.address, it.sender.toLowerCase(), subjectOf(it.subject).toLowerCase()].some((x) => opts.exclude.includes(x))
  const chunks = new Map<string, FeedChunk>()
  let mine = 0
  let theirs = 0
  let read = 0
  for (const t of threads) {
    const all = (byThread.get(t) ?? []).sort((a, b) => a.ms - b.ms)
    if (all.some(out)) continue
    const wroteBefore = after > 0 && all.some((it) => it.self && !it.late && it.ms <= after)
    const lo = wroteBefore ? after : since
    for (const it of all) {
      if ((!it.late && it.ms <= lo) || it.ms > boundary || !it.text) continue
      read++
      const at = new Date(it.ms).toISOString()
      const key = `${feed}:${t}`
      let c = chunks.get(key)
      if (!c) chunks.set(key, c = {feed, key, title: subjectOf(it.subject) || 'email', medium, solo: false, messages: []})
      if (it.self) mine++
      else theirs++
      c.messages.push({id: it.id, at, self: it.self, who: label(it), text: it.self ? it.text : shorten(it.text)})
    }
    const c = chunks.get(`${feed}:${t}`)
    if (!c) continue
    c.solo = all.every((it) => it.self)
    c.messages = c.messages.filter((m, i) => !(m.self && c.messages.slice(i + 1).some((n) => n.self && isRevision(m.text, n.text))))
  }
  const kept = [...chunks.values()].filter((c) => c.messages.some((m) => m.self))
  const next: FeedCursor = {position: boundary, imported_through: boundary ? new Date(boundary).toISOString() : opts.cursor.imported_through}
  return {chunks: kept, next, counts: {read, mine, theirs, conversations: kept.length}}
}
