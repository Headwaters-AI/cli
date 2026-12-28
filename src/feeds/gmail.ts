/**
 * The Gmail feed: the mail in the threads the person has written in, read over Google's API with a sign-in
 * that can only read (scope gmail.messages.readonly), unless its mode lets agents write: then it may also
 * compose (gmail.compose), which keeps drafts and sends. The refresh token is kept in ~/.headwaters/gmail.json (mode
 * 0600) and dropped by hwai feed:disconnect. Nothing read is written to disk.
 */
import {createHash, randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {CONFIG_PATH} from '../config.js'
import {answered, type Api, failure, reach, sendOnce, signedIn, whyOf} from '../net.js'
import {contactName, speakerLabel} from './apple.js'
import {assemble, parseMessage, shorten, subjectOf, type MailItem} from './email.js'
import type {Outgoing} from './outbox.js'
import {fromMatches, hasWords, type SearchHit, type SearchQuery} from './search.js'
import type {FeedType, ReadOptions, ReadResult} from './types.js'

/**
 * Headwaters' Google client for installed apps, which this build signs in with (HWAI_GOOGLE_CLIENT_ID and
 * HWAI_GOOGLE_CLIENT_SECRET use another). Google treats a desktop client's secret as public: it ships in the
 * app, and PKCE is what protects each sign-in.
 */
export const SHIPPED_CLIENT = {id: '943581892503-jv8mkq3f4q33r3k8fm907dcdr15po9ld.apps.googleusercontent.com', secret: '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'}

export const SCOPE = 'https://www.googleapis.com/auth/gmail.messages.readonly'
export const COMPOSE = 'https://www.googleapis.com/auth/gmail.compose'
const canWrite = (s: Stored) => (s.scope ?? '').split(' ').includes(COMPOSE)
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const API = 'https://gmail.googleapis.com'
const BATCH = 25
const ATTEMPTS = 6
export const AGAIN = 'Google no longer accepts this sign-in: run hwai feed:connect gmail again.'

export const clientOf = () => ({
  id: process.env.HWAI_GOOGLE_CLIENT_ID || SHIPPED_CLIENT.id,
  secret: process.env.HWAI_GOOGLE_CLIENT_SECRET || SHIPPED_CLIENT.secret,
})

export const TOKEN_PATH = path.join(path.dirname(CONFIG_PATH), 'gmail.json')

interface Stored {refresh_token: string; scope?: string}
function stored(): Stored | undefined {
  try {
    const s = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')) as Stored
    return s.refresh_token ? s : undefined
  } catch {
    return undefined
  }
}
function store(s: Stored): void {
  fs.mkdirSync(path.dirname(TOKEN_PATH), {recursive: true, mode: 0o700})
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(s), {mode: 0o600})
  fs.chmodSync(TOKEN_PATH, 0o600)
}

// ---------- sign-in: OAuth for installed apps, PKCE, loopback redirect ----------
const b64url = (b: Buffer) => b.toString('base64url')
export const pkce = () => {
  const verifier = b64url(randomBytes(48))
  return {verifier, challenge: b64url(createHash('sha256').update(verifier).digest())}
}

export function authUrl(clientId: string, redirect: string, challenge: string, state: string, scope = SCOPE): string {
  const q = new URLSearchParams({client_id: clientId, redirect_uri: redirect, response_type: 'code', scope, access_type: 'offline',
    prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state})
  return `${AUTH}?${q}`
}

export function openBrowser(url: string): void {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]
  try {
    spawn(cmd, args as string[], {stdio: 'ignore', detached: true}).on('error', () => {}).unref()
  } catch {
    // the link is printed too
  }
}

async function tokenCall(body: Record<string, string>): Promise<Record<string, unknown>> {
  const c = clientOf()
  // a refresh can be asked twice; a sign-in's code works once
  const res = await reach(TOKEN, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: c.id, client_secret: c.secret, ...body})}, {again: body.grant_type === 'refresh_token'})
    .catch((err: unknown) => {
      const {why, reason} = whyOf(err)
      throw failure(`Could not reach Google (${why}). Check your network connection and try again.`, reason)
    })
  const j = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) {
    if (j.error === 'invalid_grant') throw failure(AGAIN, 'auth')
    if (res.status >= 500) throw failure(`Google is temporarily unavailable (${res.status}). Try again in a moment.`, 'upstream')
    throw failure(`Google refused the sign-in (${String(j.error ?? res.status)}).`, 'auth')
  }
  return j
}

/** Browser sign-in, read only or able to write too. Resolves once the refresh token is stored. */
async function signInWithBrowser(say: (l: string) => void, write = false): Promise<void> {
  const want = write ? `${SCOPE} ${COMPOSE}` : SCOPE
  const {verifier, challenge} = pkce()
  const state = b64url(randomBytes(16))
  const code = await new Promise<{code: string; redirect: string}>((resolve, reject) => {
    let redirect = ''
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code')
      res.writeHead(ok ? 200 : 400, {'content-type': 'text/plain'}).end(ok ? 'Gmail is connected to hwai. You can close this tab.' : 'The sign-in did not complete. Go back to hwai.')
      clearTimeout(timer)
      srv.close()
      if (ok) resolve({code: String(u.searchParams.get('code')), redirect})
      else reject(new Error(`Google did not sign you in${u.searchParams.get('error') ? ` (${u.searchParams.get('error')})` : ''}.`))
    })
    const timer = setTimeout(() => {
      srv.close()
      reject(new Error('Nobody signed in to Google within 5 minutes.'))
    }, 300_000)
    srv.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${(srv.address() as {port: number}).port}`
      const url = authUrl(clientOf().id, redirect, challenge, state, want)
      say(`Opening your browser to sign in to Google (${write ? 'read Gmail and write drafts and mail' : 'read-only access to Gmail'}). If it does not open, go to:\n${url}`)
      openBrowser(url)
    })
  })
  const t = await tokenCall({grant_type: 'authorization_code', code: code.code, redirect_uri: code.redirect, code_verifier: verifier})
  if (typeof t.refresh_token !== 'string') throw new Error('Google sent no refresh token. Remove hwai under myaccount.google.com/permissions and connect again.')
  const granted = typeof t.scope === 'string' ? t.scope.split(' ') : want.split(' ')
  if (granted.some((s) => !want.split(' ').includes(s) && !/^(openid|email|profile)$|userinfo/.test(s))) {
    throw new Error('Google granted more access to Gmail than was asked for, so nothing was stored.')
  }
  if (!granted.includes(SCOPE)) throw new Error('Google did not allow hwai to read your mail: tick that box when you sign in.')
  if (write && !granted.includes(COMPOSE)) throw new Error('Google did not allow hwai to write drafts: tick that box when you sign in.')
  store({refresh_token: t.refresh_token, scope: granted.join(' ')})
}

/** Ask Google to end a sign-in (best effort: the token is dropped here either way). */
async function revoke(token: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({token})}`, {method: 'POST'}).catch(() => undefined)
}

async function accessToken(): Promise<string> {
  const s = stored()
  if (!s) throw failure('Gmail is not signed in: run hwai feed:connect gmail.', 'auth')
  const t = await tokenCall({grant_type: 'refresh_token', refresh_token: s.refresh_token})
  return String(t.access_token)
}

// ---------- the API, with the backoff Gmail asks for ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const RETRY = new Set([429, 500, 502, 503, 504])
const gmailApi = () => signedIn(accessToken, AGAIN)

/** Google says "too many requests" with a 429, or a 403 that names a limit. */
const limited = (code: number | undefined, why: unknown) => code === 429 || (code === 403 && /rate.?limit|quota|limit.?exceeded/i.test(JSON.stringify(why ?? '')))
/** Whether an error answer is worth asking again. */
async function passing(res: Response): Promise<boolean> {
  return RETRY.has(res.status) || (res.status === 403 && limited(403, await res.clone().text()))
}
async function refused(res: Response): Promise<Error> {
  const rate = limited(res.status, await res.clone().text())
  return Object.assign(await answered('Gmail', res), rate ? {reason: 'rate_limited'} : {})
}

/** A write. A draft is made again only when Google said it was too early; a send is never made again. */
async function post(api: Api, url: string, body: unknown, send = false): Promise<Record<string, unknown>> {
  for (let a = 0; ; a++) {
    const res = await api(API + url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
    if (res.ok) return res.json() as Promise<Record<string, unknown>>
    const rate = limited(res.status, await res.clone().text())
    if (!send && rate && a < 3) {
      await sleep(Math.min(2 ** (a + 1), 16) * 1000)
      continue
    }
    if (res.status === 403 && !rate) {
      throw failure('Gmail refused: this sign-in may only read. Run hwai feed:mode gmail drafts to sign in again with drafting.', 'auth', {statusCode: 403})
    }
    throw await refused(res)
  }
}

async function get(api: Api, url: string): Promise<unknown> {
  for (let a = 0; ; a++) {
    const res = await api(url.startsWith('http') ? url : API + url)
    if (res.ok) return res.json()
    if (a < ATTEMPTS && await passing(res)) {
      await sleep(Math.min(2 ** (a + 1), 16) * 1000)
      continue
    }
    throw await refused(res)
  }
}

/** The JSON of each sub-response in a batch reply, by the index of the request it answers. */
export function batchReplies(contentType: string, body: string): Map<number, Record<string, unknown>> {
  const out = new Map<number, Record<string, unknown>>()
  const b = /boundary="?([^";]+)"?/.exec(contentType)?.[1]
  if (!b) return out
  for (const part of body.split(`--${b}`)) {
    const idx = /Content-ID:\s*<?response-i?(\d+)>?/i.exec(part)?.[1] ?? /Content-ID:[^\n]*?i(\d+)/i.exec(part)?.[1]
    const brace = part.indexOf('{')
    if (idx === undefined || brace < 0) continue
    try {
      out.set(Number(idx), JSON.parse(part.slice(brace, part.lastIndexOf('}') + 1)) as Record<string, unknown>)
    } catch {
      // a reply that is not JSON is retried like a throttled one
    }
  }
  return out
}

/**
 * Every path fetched, 25 at a time, the throttled ones again with backoff. `keep` takes what is wanted of each
 * answer as it arrives, so whole messages with their attachments are never held together. Only one that is gone
 * (404) is left out: anything else missing fails the read, since the cursor would move past it for good.
 */
async function batchGet<T>(api: Api, paths: string[], okKey: string, keep: (reply: Record<string, unknown>) => T): Promise<Map<string, T>> {
  const got = new Map<string, T>()
  let todo = [...paths]
  let rate = false
  for (let a = 0; todo.length && a < ATTEMPTS; a++) {
    if (a) await sleep(Math.min(2 ** a, 16) * 1000)
    const again: string[] = []
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH)
      const boundary = 'hwai_batch'
      const payload = chunk.map((p, n) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <i${n}>\r\n\r\nGET ${p}\r\n`).join('') + `--${boundary}--`
      // a batch of reads: asking twice is safe
      const res = await api(`${API}/batch/gmail/v1`, {method: 'POST', headers: {'content-type': `multipart/mixed; boundary=${boundary}`}, body: payload}, {again: true})
      if (!res.ok) {
        if (!await passing(res)) throw await refused(res)
        rate ||= limited(res.status, await res.text())
        again.push(...chunk)
        continue
      }
      const replies = batchReplies(res.headers.get('content-type') ?? '', await res.text())
      chunk.forEach((p, n) => {
        const r = replies.get(n)
        const error = r?.error as {code?: number} | undefined
        if (r && okKey in r) got.set(p, keep(r))
        else if (error?.code !== 404) {
          rate ||= limited(error?.code, error)
          again.push(p)
        }
      })
    }
    todo = again
  }
  if (todo.length) {
    throw failure(`Gmail did not hand over ${todo.length} of the ${paths.length} it was asked for, so nothing was taken. Try again in a few minutes.`,
      rate ? 'rate_limited' : 'upstream')
  }
  return got
}

// ---------- writing ----------
const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64')
const encWord = (t: string) => (/^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${b64(t)}?=`)

/** An RFC 5322 message, base64url, as Gmail takes it. */
export function mime(o: {to: string; subject: string; body: string; inReplyTo?: string}): string {
  const head = [`To: ${o.to}`, `Subject: ${encWord(o.subject)}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64']
  if (o.inReplyTo) head.push(`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`)
  const body = b64(o.body).replace(/.{76}/g, '$&\r\n')
  return Buffer.from(`${head.join('\r\n')}\r\n\r\n${body}`, 'utf8').toString('base64url')
}

/** The message a write sends: To and Subject from the thread when it is a reply and they are not given. */
async function composed(api: Api, o: Outgoing): Promise<{raw: string; threadId?: string}> {
  let to = o.to
  let subject = o.subject
  let inReplyTo: string | undefined
  if (o.thread) {
    const t = await get(api,`/gmail/v1/users/me/threads/${encodeURIComponent(o.thread)}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=Message-ID`) as
      {messages?: Array<{labelIds?: string[]; payload?: {headers?: Array<{name: string; value: string}>}}>}
    const msgs = t.messages ?? []
    const h = (m: typeof msgs[number] | undefined, n: string) => m?.payload?.headers?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value
    const last = msgs.at(-1)
    const theirs = [...msgs].reverse().find((m) => !(m.labelIds ?? []).includes('SENT'))
    inReplyTo = h(last, 'Message-ID')
    to ||= h(theirs, 'Reply-To') || h(theirs, 'From')
    const s = h(last, 'Subject') ?? ''
    subject ||= /^re:/i.test(s) ? s : `Re: ${s}`
  }
  if (!to) throw new Error('Say who it goes to (--to), or the thread it answers (--thread).')
  if (!to.includes('@')) throw new Error(`Gmail needs an email address, not "${to}".`)
  return {raw: mime({to, subject: subject ?? '', body: o.body, inReplyTo}), ...(o.thread ? {threadId: o.thread} : {})}
}

// ---------- the feed ----------
interface Mini {id: string; threadId: string; ms: number; sent: boolean}

/** Gmail's own search for the words, then each message read and the words checked here, so what comes back is what a substring search would find. */
async function searchGmail(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const api = await gmailApi()
  const quoted = (w: string) => `"${w.replace(/"/g, '')}"`
  const terms = [...q.words.map(quoted)]
  if (q.from) terms.push(q.from.toLowerCase() === 'me' ? 'from:me' : `from:${quoted(q.from)}`)
  if (q.since !== undefined) terms.push(`after:${Math.floor(q.since / 1000)}`)
  if (q.until !== undefined) terms.push(`before:${Math.floor(q.until / 1000) + 1}`)
  const hits: SearchHit[] = []
  const stopAt = q.budgetMs === undefined ? Infinity : Date.now() + q.budgetMs
  let page = ''
  let oldest: number | undefined
  search: for (let n = 0; n < 50; n++) {
    const r = await get(api, `/gmail/v1/users/me/messages?${new URLSearchParams({q: terms.join(' '), maxResults: '100', ...(page ? {pageToken: page} : {})})}`) as
      {messages?: Array<{id: string}>; nextPageToken?: string}
    const paths = (r.messages ?? []).map((m) => `/gmail/v1/users/me/messages/${m.id}?format=raw`)
    // newest first, a batch at a time, so a search out of time can say how far back it looked
    for (let i = 0; i < paths.length; i += BATCH) {
      if (oldest !== undefined && Date.now() >= stopAt) {
        q.cutAt = oldest
        break search
      }
      const chunk = paths.slice(i, i + BATCH)
      const found = await batchGet(api, chunk, 'raw', (m) => {
        const p = parseMessage(Buffer.from(String(m.raw), 'base64url'))
        const at = Number(m.internalDate ?? 0)
        const me = ((m.labelIds ?? []) as string[]).includes('SENT')
        const hit: SearchHit | undefined = hasWords(q.words, p.subject, p.text) && fromMatches(q.from, me, p.from?.name, p.from?.address)
          ? {feed: 'gmail', conversation: {id: String(m.threadId ?? m.id), label: subjectOf(p.subject) || 'email'},
              from: me ? self : p.from?.name || p.from?.address || 'someone', self: me, at: new Date(at).toISOString(), text: shorten(p.text)}
          : undefined
        return {at, hit}
      })
      for (const key of chunk) {
        const m = found.get(key)
        if (!m) continue
        oldest = m.at
        if (m.hit) hits.push(m.hit)
      }
    }
    page = r.nextPageToken ?? ''
    if (hits.length >= q.limit || !page) break
  }
  return hits.sort((a, b) => b.at.localeCompare(a.at)).slice(0, q.limit)
}

export const gmail: FeedType = {
  id: 'gmail',
  title: 'Gmail',
  from: 'your Gmail: the threads you have written in',
  medium: 'email',
  problem() {
    if (!clientOf().id) return 'Gmail is not available in this build yet.'
    if (!stored()) return 'Gmail is not signed in: run hwai feed:connect gmail.'
    return undefined
  },
  search: searchGmail,
  async signIn(write?: boolean) {
    if (!clientOf().id) throw new Error('Gmail is not available in this build yet.')
    const s = stored()
    if (s && (write === undefined || write === canWrite(s))) return
    // a new sign-in replaces the one on file only once Google has given it: until then the old one stays
    // and keeps working, so a sign-in left unfinished in the browser (or timed out) changes nothing
    await signInWithBrowser((l) => process.stderr.write(`${l}\n`), write === true)
  },
  async send(o: Outgoing) {
    const api = await gmailApi()
    const message = await composed(api, o)
    const r = await sendOnce(() => post(api, '/gmail/v1/users/me/messages/send', message, true))
    return String(r.id)
  },
  async draft(o: Outgoing) {
    const api = await gmailApi()
    const r = await post(api, '/gmail/v1/users/me/drafts', {message: await composed(api, o)})
    return `gmail-draft:${String(r.id)}`
  },
  async readDraft(id: string) {
    const api = await gmailApi()
    const d = await get(api,`/gmail/v1/users/me/drafts/${encodeURIComponent(id)}?format=raw`) as {message?: {raw?: string; threadId?: string}}
    if (!d.message?.raw) throw new Error('No such draft in Gmail: it was sent or deleted.')
    const p = parseMessage(Buffer.from(d.message.raw, 'base64url'))
    const to = /^To:\s*(.+)$/im.exec(Buffer.from(d.message.raw, 'base64url').toString('utf8'))?.[1]?.trim()
    return {to, subject: p.subject, body: p.text, thread: d.message.threadId}
  },
  async sendDraft(id: string) {
    const api = await gmailApi()
    const r = await sendOnce(() => post(api, '/gmail/v1/users/me/drafts/send', {id}, true))
    return String(r.id)
  },
  // disconnecting is where a sign-in ends: Google is told first, then the file goes
  async signOut() {
    const s = stored()
    if (s) await revoke(s.refresh_token)
    try {
      fs.unlinkSync(TOKEN_PATH)
    } catch {
      // already gone
    }
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const api = await gmailApi()
    const after = opts.cursor.position ?? 0
    const since = opts.since ? Date.parse(opts.since) : 0
    const floor = after || since
    // the threads the person has written in since the floor (a day's margin: Gmail's date is a calendar date)
    const q = `in:sent${floor ? ` after:${Math.floor(floor / 1000) - 86_400}` : ''}`
    const threads: string[] = []
    const seen = new Set<string>()
    let page = ''
    do {
      const r = await get(api, `/gmail/v1/users/me/messages?${new URLSearchParams({q, maxResults: '500',...(page ? {pageToken: page} : {})})}`) as
        {messages?: Array<{threadId?: string; id: string}>; nextPageToken?: string}
      for (const m of r.messages ?? []) {
        const t = m.threadId ?? m.id
        if (!seen.has(t)) {
          seen.add(t)
          threads.push(t)
        }
      }
      page = r.nextPageToken ?? ''
    } while (page)
    const minis: Mini[] = []
    const idx = await batchGet(api, threads.map((t) => `/gmail/v1/users/me/threads/${t}?format=minimal`), 'messages', (r) => r)
    for (const r of idx.values()) {
      for (const m of (r.messages as Array<{id: string; threadId: string; internalDate?: string; labelIds?: string[]}>) ?? []) {
        minis.push({id: m.id, threadId: m.threadId, ms: Number(m.internalDate ?? 0), sent: (m.labelIds ?? []).includes('SENT')})
      }
    }
    const upTo = opts.upTo?.position ?? Infinity
    let fresh = minis.filter((m) => m.sent && m.ms > floor && m.ms <= upTo).sort((a, b) => a.ms - b.ms)
    // --apply reads up to where its plan did, whatever that came to
    if (opts.limit !== undefined && !opts.upTo) fresh = fresh.slice(0, opts.limit)
    const boundary = fresh.length ? fresh[fresh.length - 1].ms : 0
    const convs = new Set(fresh.map((m) => m.threadId))
    const want = minis.filter((m) => convs.has(m.threadId) && m.ms > since && m.ms <= boundary)
    const raw = await batchGet(api, want.map((m) => `/gmail/v1/users/me/messages/${m.id}?format=raw`), 'raw',
      (r) => parseMessage(Buffer.from(String(r.raw), 'base64url')))
    const items: MailItem[] = []
    let bulk = 0
    for (const m of want) {
      const p = raw.get(`/gmail/v1/users/me/messages/${m.id}?format=raw`)
      if (!p) continue
      const self = m.sent
      if (!self && p.bulk) {
        bulk++
        continue
      }
      items.push({id: `gmail:${m.id}`, thread: m.threadId, ms: m.ms, self, sender: p.from?.name || p.from?.address || '', address: p.from?.address ?? '', subject: p.subject, text: p.text})
    }
    const res = assemble('gmail', 'email', items, {...opts, limit: undefined}, (it) => it.self ? opts.self : speakerLabel(contactName(it.address) ?? (it.sender.includes('@') ? null : it.sender), 'Someone', opts.self))
    return {...res, counts: {...res.counts, bulk}}
  },
}
