/**
 * What a pull sends to the face: everyday writing as style material (stored, never compiled), and the
 * writing worth learning from as compiles, within a ceiling. Everything is sent from memory: nothing
 * is written to disk on the way.
 */
import {HwAPIError, HwClient} from '../client.js'
import {seg} from '../utils.js'
import type {FeedChunk} from './types.js'

/** about 4 characters a token */
export const tokensOf = (chars: number) => Math.ceil(chars / 4)

const oneLine = (t: string) => t.replace(/\s*\n+\s*/g, ' / ').trim()

/** The thread text a compile reads: one `Speaker: words` line per message. */
export function threadText(c: FeedChunk): string {
  return c.messages.map((m) => entryOf(false, m)).join('\n') + '\n'
}

/** Between two pieces of a document's text. */
const DOC_SEPARATOR = '\n\n* * *\n\n'

export function documentText(c: FeedChunk): string {
  return c.messages.map((m) => m.text.trim()).join(DOC_SEPARATOR) + '\n'
}

export const sourceText = (c: FeedChunk) => (c.solo ? documentText(c) : threadText(c))

/** Upload one medium's messages as style material. Returns how many were stored. */
export async function uploadStyle(client: HwClient, alias: string, medium: string, chunks: FeedChunk[]): Promise<number> {
  const lines: string[] = []
  for (const c of chunks) {
    for (const m of c.messages) {
      lines.push(JSON.stringify({author: m.self ? 'self' : 'other', sender: m.who, date: m.at, plaintextBody: m.text, kind: medium,
        id: m.id, subject: c.title}))
    }
  }
  if (!lines.length) return 0
  const form = new FormData()
  form.append('file', new Blob([lines.join('\n') + '\n'], {type: 'application/json'}), `${medium.replace(/\s+/g, '-')}.jsonl`)
  const params = new URLSearchParams({type: 'jsonl', per_thread: '200'})
  const r = await client.postForm(`/v1/faces/${seg(alias)}/upload?${params}`, form) as Record<string, unknown>
  return Number(r.message_count ?? lines.length)
}

export interface Compiled {
  key: string
  title: string
  id: string
  /** a document (all the person's own writing) or a thread */
  type: 'document' | 'thread'
  tokens: number
  started: boolean
  /** the segment's source_uri: `<conversation uri>/<N>` */
  source_uri: string
}

/** A thread's message as the API holds it. */
export interface ThreadLine {
  role: 'user' | 'assistant'
  content: string
  name?: string
}

/**
 * The URI a conversation is filed under on the server, built from the conversation's stable key:
 * `imessage://<chat id>/<YYYY-MM>` for Messages, `sessions://<harness>/<session>` for agent sessions,
 * `notes://<YYYY-MM>` for Notes. Each sync of it is one segment below this URI (see `segmentUri`).
 */
export function sourceUri(c: Pick<FeedChunk, 'feed' | 'key'>): string {
  const rest = c.key.startsWith(`${c.feed}:`) ? c.key.slice(c.feed.length + 1) : c.key
  const cut = rest.lastIndexOf(':')
  const [head, tail] = cut < 0 ? [rest, ''] : [rest.slice(0, cut), rest.slice(cut + 1)]
  return `${c.feed}://${encodeURIComponent(head)}${tail ? `/${encodeURIComponent(tail)}` : ''}`
}

/**
 * Digits in a segment number. A series sorts by its source_uri as text, so every number has the same
 * width. Four covers a sync every five minutes for a month (Messages series are one conversation-month),
 * far past the default of one sync each six and a half hours. The next number is found numerically, so a
 * longer number still comes next; only the text order past 9999 would be off.
 */
export const SEGMENT_DIGITS = 4
export const segmentUri = (conversation: string, n: number) => `${conversation}/${String(n).padStart(SEGMENT_DIGITS, '0')}`

/**
 * The speaker of the summary that opens each thread segment after the first. It is never the face's
 * speaker, so the compile reads it as context, never as the person's own words.
 */
export const SUMMARY_SPEAKER = 'Summary'

/** The segment before this sync's: its summary (if it opened with one) and its messages, as entries. */
export interface Previous {
  id: string
  source_uri: string
  /** the summary it opened with, or '' */
  summary: string
  /** its messages after the summary: `name: content` for a thread, each piece of text for a document */
  entries: string[]
  /** its messages after the summary, as the API holds them (threads) */
  lines: ThreadLine[]
}

/** Where this sync of a conversation goes: the next segment's URI, and the segment before it, if any. */
export interface Segment {
  conversation: string
  uri: string
  previous?: Previous
}

/** One message of a chunk as an entry, the way the segment it is uploaded to will hold it. */
export const entryOf = (solo: boolean, m: {who: string; text: string}) => (solo ? m.text.trim() : `${m.who}: ${oneLine(m.text)}`)
const lineEntry = (m: ThreadLine) => `${m.name ?? ''}: ${m.content}`
const lastSegment = (uri: unknown) => String(uri ?? '').slice(String(uri ?? '').lastIndexOf('/') + 1)

/**
 * The next segment of a conversation, from the server alone: list the series (`?series=<conversation uri>`)
 * and take the highest number. With none, a thread made by an older CLI under the bare conversation URI
 * (`?source_uri=<conversation uri>`, an exact match: its own series is the URI's parent) counts as segment 0.
 */
export async function segmentOf(client: HwClient, alias: string, c: FeedChunk): Promise<Segment> {
  const kind = c.solo ? 'documents' : 'threads'
  const conversation = sourceUri(c)
  const list = async (params: Record<string, string>) =>
    [await client.get(`/v1/compile/${kind}`, {params: {alias, ...params}})].flat().filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
  let n = 0
  let prev: Record<string, unknown> | undefined
  for (const x of await list({series: conversation})) {
    const tail = lastSegment(x.source_uri)
    if (/^\d+$/.test(tail) && Number(tail) >= n) [n, prev] = [Number(tail), x]
  }
  if (!prev) prev = (await list({source_uri: conversation})).find((x) => x.source_uri === conversation)
  const uri = segmentUri(conversation, n + 1)
  if (!prev) return {conversation, uri}
  const id = String((c.solo ? prev.document_id : prev.thread_id) ?? prev.id ?? '')
  if (c.solo) {
    const content = typeof prev.content === 'string' ? prev.content
      : String((await client.get(`/v1/compile/documents/${seg(id)}`) as {content?: string}).content ?? '')
    const entries = content.split(DOC_SEPARATOR).map((t) => t.trim()).filter(Boolean)
    return {conversation, uri, previous: {id, source_uri: String(prev.source_uri), summary: '', entries, lines: []}}
  }
  const had = await client.get(`/v1/compile/threads/${seg(id)}`) as {messages?: ThreadLine[]}
  const all = had.messages ?? []
  const opens = all[0]?.name === SUMMARY_SPEAKER && all[0]?.role !== 'user'
  const lines = opens ? all.slice(1) : all
  return {conversation, uri, previous: {id, source_uri: String(prev.source_uri), summary: opens ? all[0]!.content : '',
    entries: lines.map(lineEntry), lines}}
}

/** How many entries a seam is checked over: the previous segment's last three, found in a row. */
export const SEAM = 3

/**
 * How many of `incoming`'s entries are already in the previous segment. A sync after a normal one starts
 * after it (0). A sync whose cursor went back (reset, reconnected) reads earlier messages again, which
 * sit in this and earlier segments, ahead of the new ones: everything up to the last place the previous
 * segment's last entries appear in a row is old. Near the start of `incoming` a shorter run counts, for
 * a cursor that went back into the middle of the previous segment's last lines.
 */
export function alreadySent(previous: string[], incoming: string[]): number {
  if (!previous.length) return 0
  let cut = 0
  for (let end = 1; end <= incoming.length; end++) {
    const k = Math.min(SEAM, previous.length, end)
    let same = true
    for (let i = 0; i < k && same; i++) same = incoming[end - k + i] === previous[previous.length - k + i]
    if (same) cut = end
  }
  return cut
}

/** The chunk without what its previous segment already holds; undefined when nothing of the person's own is left. */
export function newPart(c: FeedChunk, s: Segment): FeedChunk | undefined {
  const skip = s.previous ? alreadySent(s.previous.entries, c.messages.map((m) => entryOf(c.solo, m))) : 0
  const messages = c.messages.slice(skip)
  return messages.some((m) => m.self) ? {...c, messages} : undefined
}

/** The summary's line, as the first of a thread segment's `Speaker: words` lines. */
export const summaryLine = (summary: string) => `${SUMMARY_SPEAKER}: ${oneLine(summary)}\n`

/**
 * Upload one chunk as a new segment of its conversation: a thread (or, when it is all the person's, a
 * document) under `segment.uri`, a thread opening with `summary` when there is one; and start its compile
 * when `start`. Nothing already uploaded is changed, so a compile reads only this sync's messages.
 * A 409 means another pull took this number first: it is an error, never a merge.
 */
export async function compileChunk(client: HwClient, alias: string, self: string, c: FeedChunk, start: boolean,
  segment: {uri: string; summary?: string}): Promise<Compiled> {
  const text = (!c.solo && segment.summary ? summaryLine(segment.summary) : '') + sourceText(c)
  const name = `${c.title} ${c.messages[0]?.at.slice(0, 7) ?? ''}`.replace(/[/\\]/g, '-').trim() + '.txt'
  const form = new FormData()
  form.append('file', new Blob([text], {type: 'text/plain'}), name)
  const params = new URLSearchParams()
  if (c.solo) {
    params.set('type', 'document')
    params.set('medium', c.medium === 'other' ? 'other' : c.medium)
    params.set('perspective', 'first-person')
  } else {
    params.set('type', 'thread')
    params.set('face_speaker', self)
  }
  params.set('source_uri', segment.uri)
  let up: Record<string, unknown>
  try {
    up = await client.postForm(`/v1/faces/${seg(alias)}/upload?${params}`, form) as Record<string, unknown>
  } catch (err) {
    if (err instanceof HwAPIError && err.statusCode === 409 && err.errorCode === 'source_uri_exists') {
      throw new Error(`${segment.uri} was uploaded by another pull at the same time; pull again to send what is new`)
    }
    throw err
  }
  const id = String((c.solo ? up.document_id : up.thread_id) ?? '')
  if (!id) throw new Error(`the upload of ${name} returned no id`)
  if (start) await client.post(`/v1/compile/${c.solo ? 'documents' : 'threads'}/${seg(id)}/make`, {})
  return {key: c.key, title: c.title, id, type: c.solo ? 'document' : 'thread', tokens: tokensOf(text.length), started: start,
    source_uri: segment.uri}
}

/** The chunks to compile, richest in the person's own words first, within a token ceiling. */
export function withinCeiling(chunks: FeedChunk[], ceiling: number): {take: FeedChunk[]; left: FeedChunk[]; tokens: number} {
  const own = (c: FeedChunk) => c.messages.filter((m) => m.self).reduce((n, m) => n + m.text.length, 0)
  const sorted = [...chunks].sort((a, b) => own(b) - own(a))
  const take: FeedChunk[] = []
  const left: FeedChunk[] = []
  let tokens = 0
  for (const c of sorted) {
    const t = tokensOf(sourceText(c).length)
    if (tokens + t <= ceiling) {
      take.push(c)
      tokens += t
    } else left.push(c)
  }
  return {take, left, tokens}
}
