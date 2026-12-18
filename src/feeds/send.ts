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
  return c.messages.map((m) => `${m.who}: ${oneLine(m.text)}`).join('\n') + '\n'
}

export function documentText(c: FeedChunk): string {
  return c.messages.map((m) => m.text.trim()).join('\n\n* * *\n\n') + '\n'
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
  /** true when an existing thread was updated in place instead of a new one made */
  updated?: boolean
}

/** A thread's message as the API holds it. */
export interface ThreadLine {
  role: 'user' | 'assistant'
  content: string
  name?: string
}

/**
 * The thread a conversation becomes when a thread already holds its earlier part: the new messages go
 * after the old ones. A pull that read the window again from the start (the cursor was reset) brings
 * the old messages back first, so the longest run where the old thread's tail is the new messages'
 * head is counted once. A run of identical lines at that seam is read as the same lines.
 */
export function mergeThread(existing: ThreadLine[], incoming: FeedChunk): ThreadLine[] {
  const add: ThreadLine[] = incoming.messages.map((m) => ({role: m.self ? 'user' : 'assistant', content: oneLine(m.text), name: m.who}))
  const same = (a: ThreadLine, b: ThreadLine) => a.content === b.content && (a.name ?? '') === (b.name ?? '')
  let k = Math.min(existing.length, add.length)
  for (; k > 0; k--) {
    let ok = true
    for (let i = 0; i < k && ok; i++) ok = same(existing[existing.length - k + i]!, add[i]!)
    if (ok) break
  }
  return [...existing.map((m) => ({role: m.role, content: m.content, ...(m.name ? {name: m.name} : {})})), ...add.slice(k)]
}

/**
 * The URI a conversation's thread is filed under on the server, built from the conversation's stable key:
 * `imessage://<chat id>/<YYYY-MM>` for Messages, `sessions://<harness>/<session>` for agent sessions.
 * The server holds this as the only record of which thread a conversation became.
 */
export function sourceUri(c: FeedChunk): string {
  const rest = c.key.startsWith(`${c.feed}:`) ? c.key.slice(c.feed.length + 1) : c.key
  const cut = rest.lastIndexOf(':')
  const [head, tail] = cut < 0 ? [rest, ''] : [rest.slice(0, cut), rest.slice(cut + 1)]
  return `${c.feed}://${encodeURIComponent(head)}${tail ? `/${encodeURIComponent(tail)}` : ''}`
}

/**
 * Upload one chunk as a thread (or, when it is all the person's, a document), and start its compile when `start`.
 * A thread is uploaded with its `source_uri`. When the face already has a thread with that URI (409
 * `source_uri_exists`) the new messages are added to that thread in place (its id kept), so a conversation
 * stays one thread however often it is pulled.
 */
export async function compileChunk(client: HwClient, alias: string, self: string, c: FeedChunk, start: boolean): Promise<Compiled> {
  const text = sourceText(c)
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
    params.set('source_uri', sourceUri(c))
  }
  let up: Record<string, unknown>
  try {
    up = await client.postForm(`/v1/faces/${seg(alias)}/upload?${params}`, form) as Record<string, unknown>
  } catch (err) {
    const known = err instanceof HwAPIError && err.statusCode === 409 && err.errorCode === 'source_uri_exists' ? String(err.details?.thread_id ?? '') : ''
    if (!known) throw err
    const had = await client.get(`/v1/compile/threads/${seg(known)}`) as {messages?: ThreadLine[]}
    await client.patch(`/v1/compile/threads/${seg(known)}/messages`, {body: {messages: mergeThread(had.messages ?? [], c)}})
    if (start) await client.post(`/v1/compile/threads/${seg(known)}/make`, {})
    return {key: c.key, title: c.title, id: known, type: 'thread', tokens: tokensOf(text.length), started: start, updated: true}
  }
  const id = String((c.solo ? up.document_id : up.thread_id) ?? '')
  if (!id) throw new Error(`the upload of ${name} returned no id`)
  if (start) await client.post(`/v1/compile/${c.solo ? 'documents' : 'threads'}/${seg(id)}/make`, {})
  return {key: c.key, title: c.title, id, type: c.solo ? 'document' : 'thread', tokens: tokensOf(text.length), started: start}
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
