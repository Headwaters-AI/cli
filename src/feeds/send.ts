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

/** The server's answer when every message sent is there already: a pull that stopped after its upload, sent again. */
const allSent = (err: unknown) => {
  if (!(err instanceof HwAPIError) || err.statusCode !== 422) return false
  const why = /^no valid messages: .*?First reasons: (.*)$/s.exec(err.message)?.[1]
  return !!why && why.split('; ').every((r) => /already uploaded to this face$/.test(r.trim()))
}

/** Upload one medium's messages as style material. Returns how many were stored: none, when all are there already. */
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
  try {
    const r = await client.postForm(`/v1/faces/${seg(alias)}/upload?${params}`, form) as Record<string, unknown>
    return Number(r.message_count ?? lines.length)
  } catch (err) {
    if (allSent(err)) return 0
    throw err
  }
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
export function sourceUri(c: Pick<FeedChunk, 'feed' | 'key' | 'uri'>): string {
  if (c.uri) return c.uri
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
  /** it is a document: all of it was the person's own */
  solo: boolean
  /** uploaded, and its compile never started (staged, or the start failed) */
  unmade: boolean
  source_uri: string
  /** the summary it opened with, or '' */
  summary: string
  /** the send time of the last message it covers (ISO), read from its label; undefined for a 0.3.7 thread or a renamed one */
  through?: string
  /** its messages after the summary: `name: content` for a thread, each piece of text for a document */
  entries: string[]
  /** its messages after the summary, as the API holds them (a document's: each piece, the person's own) */
  lines: ThreadLine[]
}

/** Where this sync of a conversation goes: the next segment's URI, and the segment before it, if any. */
export interface Segment {
  conversation: string
  uri: string
  previous?: Previous
}

/**
 * A segment's label names the send time of the last message it covers: `<title> to <ISO time>`. The server
 * keeps a message's upload time, not its send time, so the label is where the next pull reads it back.
 */
export const labelOf = (title: string, through: string) => `${title.replace(/[/\\]/g, '-')} to ${through}`
const THROUGH = / to (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)(?:\.txt)?$/
export const throughOf = (label: unknown) => THROUGH.exec(String(label ?? ''))?.[1]

/** One message of a chunk as an entry, the way the segment it is uploaded to will hold it. */
export const entryOf = (solo: boolean, m: {who: string; text: string}) => (solo ? m.text.trim() : `${m.who}: ${oneLine(m.text)}`)
const lineEntry = (m: ThreadLine) => `${m.name ?? ''}: ${m.content}`
const lastSegment = (uri: unknown) => String(uri ?? '').slice(String(uri ?? '').lastIndexOf('/') + 1)

export type Part = {x: Record<string, unknown>; solo: boolean}

/**
 * Every part the face holds, listed once for a pull (two calls, made when first needed) and matched by
 * series here: asking per conversation took four calls each, hundreds on a first sync. A list that says
 * it is cut short stops the pull, since a part left out could be sent again.
 */
export function partsOf(client: HwClient, alias: string): () => Promise<Part[]> {
  let all: Promise<Part[]> | undefined
  return () => (all ??= Promise.all([true, false].map(async (solo) => {
    const kind = solo ? 'documents' : 'threads'
    const r = await client.getAll(`/v1/compile/${kind}?${new URLSearchParams({alias})}`)
    if (r.truncated) throw new Error(`The list of this face's ${kind} came back incomplete, so nothing was sent. Try again later.`)
    return r.data.map((x) => ({x, solo}))
  })).then((a) => a.flat()))
}

/**
 * The next segment of a conversation, from the server alone: the parts of its series (the URI up to the
 * last `/`), and the highest number among them. With none, a thread made by an older CLI under the bare
 * conversation URI (an exact match: its own series is the URI's parent) counts as segment 0. Documents
 * and threads both count: a conversation only the person wrote in is a document until somebody answers.
 */
export async function segmentOf(client: HwClient, alias: string, c: FeedChunk, parts = partsOf(client, alias)): Promise<Segment> {
  const conversation = sourceUri(c)
  const all = await parts()
  let n = 0
  let last: Part | undefined
  for (const y of all) {
    const uri = String(y.x.source_uri ?? '')
    const tail = lastSegment(uri)
    if (uri === `${conversation}/${tail}` && /^\d+$/.test(tail) && Number(tail) >= n) [n, last] = [Number(tail), y]
  }
  if (!last) last = all.find((y) => y.x.source_uri === conversation)
  const uri = segmentUri(conversation, n + 1)
  if (!last) return {conversation, uri}
  const {x: prev, solo} = last
  const id = String((solo ? prev.document_id : prev.thread_id) ?? prev.id ?? '')
  const unmade = prev.synced === false && !prev.prepare_status && prev.compilable !== false
  if (solo) {
    const content = typeof prev.content === 'string' ? prev.content
      : String((await client.get(`/v1/compile/documents/${seg(id)}`) as {content?: string}).content ?? '')
    const entries = content.split(DOC_SEPARATOR).map((t) => t.trim()).filter(Boolean)
    return {conversation, uri, previous: {id, solo, unmade, source_uri: String(prev.source_uri), summary: '', through: throughOf(prev.label), entries,
      lines: entries.map((content) => ({role: 'user' as const, content}))}}
  }
  const had = await client.get(`/v1/compile/threads/${seg(id)}`) as {messages?: ThreadLine[]}
  const held = had.messages ?? []
  const opens = held[0]?.name === SUMMARY_SPEAKER && held[0]?.role !== 'user'
  const lines = opens ? held.slice(1) : held
  return {conversation, uri, previous: {id, solo, unmade, source_uri: String(prev.source_uri), summary: opens ? held[0]!.content : '',
    through: throughOf(prev.label), entries: lines.map(lineEntry), lines}}
}

/** How many entries in a row a content match needs: the previous segment's last three (or all, when it has fewer). */
export const SEAM = 3

/**
 * For a segment with no time in its label (a 0.3.7 thread, or a label someone renamed): how many of
 * `incoming`'s entries the previous segment already holds, by content. The cut is where its last entries
 * appear in a row, in full, and only when every entry before the cut is one of its entries: a run that
 * recurs among new messages never drops them. When the cut cannot be shown, nothing is skipped (a
 * message may then be sent twice, never lost).
 */
export function alreadySent(previous: string[], incoming: string[]): number {
  const k = Math.min(SEAM, previous.length)
  if (!k) return 0
  const held = new Set(previous)
  for (let end = incoming.length; end >= k; end--) {
    let same = true
    for (let i = 0; i < k && same; i++) same = incoming[end - k + i] === previous[previous.length - k + i]
    if (same && incoming.slice(0, end).every((e) => held.has(e))) return end
  }
  return 0
}

/**
 * The chunk without what its previous segment already covers; undefined when nothing of the person's own
 * is left. A segment whose label names its last send time covers every message sent until then, so only
 * later ones are kept. Without one, the content match above decides.
 */
export function newPart(c: FeedChunk, s: Segment): FeedChunk | undefined {
  const p = s.previous
  let messages = c.messages
  if (p?.through) messages = messages.filter((m) => Date.parse(m.at) > Date.parse(p.through!))
  else if (p) messages = messages.slice(alreadySent(p.entries, messages.map((m) => entryOf(p.solo, m))))
  return messages.some((m) => m.self) ? {...c, messages} : undefined
}

/** The summary's line, as the first of a thread segment's `Speaker: words` lines. */
export const summaryLine = (summary: string) => `${SUMMARY_SPEAKER}: ${oneLine(summary)}\n`

/**
 * Upload one chunk as a new segment of its conversation: a thread (or, when it is all the person's, a
 * document) under `segment.uri`, a thread opening with `summary` when there is one; and start its compile
 * when `start`. Nothing already uploaded is changed, so a compile reads only this sync's messages. Its label
 * names `through`, the send time of the last message this pull read of the conversation (kept or not), so
 * the next pull knows what it covers; without one, the chunk's own last message.
 * A 409 means another pull took this number first: it is an error, never a merge.
 */
export async function compileChunk(client: HwClient, alias: string, self: string, c: FeedChunk, start: boolean,
  segment: {uri: string; summary?: string; through?: string}): Promise<Compiled> {
  const text = (!c.solo && segment.summary ? summaryLine(segment.summary) : '') + sourceText(c)
  const last = segment.through ?? c.messages.reduce((t, m) => (m.at > t ? m.at : t), '')
  const name = labelOf(c.title, new Date(last).toISOString()) + '.txt'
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
  if (start) await startCompile(client, c.solo, id)
  return {key: c.key, title: c.title, id, type: c.solo ? 'document' : 'thread', tokens: tokensOf(text.length), started: start,
    source_uri: segment.uri}
}

export async function startCompile(client: HwClient, solo: boolean, id: string): Promise<void> {
  await client.post(`/v1/compile/${solo ? 'documents' : 'threads'}/${seg(id)}/make`, {})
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
