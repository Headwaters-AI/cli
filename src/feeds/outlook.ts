/**
 * The Outlook feed: the mail in the conversations the person has written in, from Outlook.com, Hotmail or
 * Microsoft 365, read over Microsoft Graph with a sign-in that can only read (Mail.Read), unless its mode lets
 * agents write: then it may also keep drafts and send (Mail.ReadWrite, Mail.Send). The refresh token is kept in
 * ~/.headwaters/outlook.json (mode 0600) and dropped by hwai feed:disconnect. Nothing read is written to disk.
 */
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {CONFIG_PATH} from '../config.js'
import {contactName, speakerLabel} from './apple.js'
import {assemble, subjectOf, type MailItem} from './email.js'
import {openBrowser, pkce} from './gmail.js'
import type {Outgoing} from './outbox.js'
import {fromMatches, hasWords, type SearchHit, type SearchQuery} from './search.js'
import type {FeedType, ReadOptions, ReadResult} from './types.js'

/** Headwaters' Microsoft app, a public client: it has no secret, and PKCE protects each sign-in. */
export const SHIPPED_CLIENT_ID = '61b58ac5-bbd5-4555-9791-4432a7001c9b'
export const clientId = () => process.env.HWAI_MICROSOFT_CLIENT_ID || SHIPPED_CLIENT_ID

const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const API = 'https://graph.microsoft.com/v1.0'
export const READ_SCOPES = ['offline_access', 'User.Read', 'Mail.Read']
export const WRITE_SCOPES = [...READ_SCOPES, 'Mail.ReadWrite', 'Mail.Send']
export const AGAIN = 'Microsoft no longer accepts this sign-in: run hwai feed:connect outlook again.'
const TEXT = {prefer: 'outlook.body-content-type="text"'}

export const TOKEN_PATH = path.join(path.dirname(CONFIG_PATH), 'outlook.json')

interface Stored {refresh_token: string; scope?: string}
const canWrite = (s: Stored) => /\bMail\.Send\b/i.test(s.scope ?? '')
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

export function authUrl(redirect: string, challenge: string, state: string, scopes: string[]): string {
  const q = new URLSearchParams({client_id: clientId(), redirect_uri: redirect, response_type: 'code', response_mode: 'query',
    scope: scopes.join(' '), prompt: 'select_account', code_challenge: challenge, code_challenge_method: 'S256', state})
  return `${LOGIN}/authorize?${q}`
}

async function tokenCall(body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`${LOGIN}/token`, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: clientId(), ...body})})
  const j = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) {
    if (j.error === 'invalid_grant' || j.error === 'interaction_required') throw new Error(AGAIN)
    throw new Error(`Microsoft refused the sign-in (${String(j.error ?? res.status)}).`)
  }
  return j
}

/** Browser sign-in, read only or able to write too. Resolves once the refresh token is stored. */
async function signInWithBrowser(say: (l: string) => void, write = false): Promise<void> {
  const scopes = write ? WRITE_SCOPES : READ_SCOPES
  const {verifier, challenge} = pkce()
  const state = randomBytes(16).toString('base64url')
  const code = await new Promise<{code: string; redirect: string}>((resolve, reject) => {
    let redirect = ''
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://localhost')
      if (u.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code')
      res.writeHead(ok ? 200 : 400, {'content-type': 'text/plain'}).end(ok ? 'Outlook is connected to hwai. You can close this tab.' : 'The sign-in did not complete. Go back to hwai.')
      clearTimeout(timer)
      srv.close()
      if (ok) resolve({code: String(u.searchParams.get('code')), redirect})
      else reject(new Error(`Microsoft did not sign you in${u.searchParams.get('error_description') ? ` (${u.searchParams.get('error_description')})` : ''}.`))
    })
    const timer = setTimeout(() => {
      srv.close()
      reject(new Error('Nobody signed in to Microsoft within 5 minutes.'))
    }, 300_000)
    // Microsoft accepts any port on http://localhost for an app registered with it
    srv.listen(0, '127.0.0.1', () => {
      redirect = `http://localhost:${(srv.address() as {port: number}).port}`
      const url = authUrl(redirect, challenge, state, scopes)
      say(`Opening your browser to sign in to Microsoft (${write ? 'read Outlook and write drafts and mail' : 'read-only access to Outlook'}). If it does not open, go to:\n${url}`)
      openBrowser(url)
    })
  })
  const t = await tokenCall({grant_type: 'authorization_code', code: code.code, redirect_uri: code.redirect, code_verifier: verifier, scope: scopes.join(' ')})
  if (typeof t.refresh_token !== 'string') throw new Error('Microsoft sent no refresh token: connect again.')
  const granted = String(t.scope ?? '')
  if (write && !/\bMail\.Send\b/i.test(granted)) throw new Error('Microsoft did not allow hwai to write drafts and send: accept that when you sign in.')
  store({refresh_token: t.refresh_token, scope: granted})
}

/** A fresh access token. Microsoft may hand back a new refresh token each time: it replaces the stored one. */
async function accessToken(): Promise<string> {
  const s = stored()
  if (!s) throw new Error('Outlook is not signed in: run hwai feed:connect outlook.')
  const scopes = canWrite(s) ? WRITE_SCOPES : READ_SCOPES
  const t = await tokenCall({grant_type: 'refresh_token', refresh_token: s.refresh_token, scope: scopes.join(' ')})
  if (typeof t.refresh_token === 'string' && t.refresh_token !== s.refresh_token) store({refresh_token: t.refresh_token, scope: String(t.scope ?? s.scope ?? '')})
  return String(t.access_token)
}

// ---------- the API, with the backoff Graph asks for ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const RETRY = new Set([429, 500, 502, 503, 504])

async function call(token: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  for (let a = 0; ; a++) {
    const res = await fetch(url.startsWith('http') ? url : API + url, {method,
      headers: {authorization: `Bearer ${token}`, ...(body === undefined ? {} : {'content-type': 'application/json'}), ...headers},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})})
    if (res.ok) return res.status === 202 || res.status === 204 ? {} : res.json() as Promise<Record<string, unknown>>
    if (RETRY.has(res.status) && a < 6) {
      const wait = Number(res.headers.get('retry-after'))
      await sleep((Number.isFinite(wait) && wait > 0 ? Math.min(wait, 30) : Math.min(2 ** (a + 1), 16)) * 1000)
      continue
    }
    if (res.status === 401) throw new Error(AGAIN)
    if (res.status === 403) throw new Error('Outlook refused: this sign-in may only read. Run hwai feed:mode outlook drafts to sign in again with drafting.')
    const why = await res.json().then((b: {error?: {message?: string}}) => b.error?.message, () => undefined)
    throw new Error(`Outlook answered ${res.status}${why ? `: ${why}` : '.'}`)
  }
}

/** Every page of a list, following Graph's next links. */
async function all<T>(token: string, url: string, max = 100_000): Promise<T[]> {
  const out: T[] = []
  let next: string | undefined = url
  while (next && out.length < max) {
    const r = await call(token, 'GET', next, undefined, TEXT) as {value?: T[]; '@odata.nextLink'?: string}
    out.push(...(r.value ?? []))
    next = r['@odata.nextLink']
  }
  return out
}

interface GMessage {
  id: string
  conversationId: string
  sentDateTime?: string
  receivedDateTime?: string
  subject?: string
  isDraft?: boolean
  from?: {emailAddress?: {name?: string; address?: string}}
  toRecipients?: Array<{emailAddress?: {address?: string}}>
  uniqueBody?: {content?: string}
  body?: {content?: string}
}
const SELECT = 'id,conversationId,sentDateTime,receivedDateTime,subject,isDraft,from,uniqueBody'
const ms = (m: GMessage) => Date.parse(m.sentDateTime ?? m.receivedDateTime ?? '') || 0
// a notice nobody answers: Outlook has no list header to read here, so the sender tells
const bulkSender = (a: string) => /(^|[._-])(no-?reply|do-?not-?reply|notifications?|newsletter|mailer-daemon|bounce)[^@]*@/i.test(a)

async function myAddresses(token: string): Promise<Set<string>> {
  const me = await call(token, 'GET', '/me?$select=mail,userPrincipalName,otherMails') as {mail?: string; userPrincipalName?: string; otherMails?: string[]}
  return new Set([me.mail, me.userPrincipalName, ...(me.otherMails ?? [])].filter(Boolean).map((a) => String(a).toLowerCase()))
}

async function conversation(token: string, id: string): Promise<GMessage[]> {
  const q = new URLSearchParams({$filter: `conversationId eq '${id.replace(/'/g, "''")}'`, $select: SELECT, $top: '100'})
  return all<GMessage>(token, `/me/messages?${q}`, 500)
}

// ---------- writing ----------
const textBody = (content: string) => ({contentType: 'Text', content})

/** A draft in Outlook: a reply in the conversation when it has one, else a new message. Its id. */
async function makeDraft(token: string, o: Outgoing): Promise<string> {
  if (o.thread) {
    const me = await myAddresses(token)
    const msgs = (await conversation(token, o.thread)).filter((m) => !m.isDraft).sort((a, b) => ms(a) - ms(b))
    const theirs = [...msgs].reverse().find((m) => !me.has(String(m.from?.emailAddress?.address ?? '').toLowerCase())) ?? msgs.at(-1)
    if (!theirs) throw new Error('No such conversation in Outlook.')
    const d = await call(token, 'POST', `/me/messages/${encodeURIComponent(theirs.id)}/createReply`, {})
    const patch: Record<string, unknown> = {body: textBody(o.body)}
    if (o.to) patch.toRecipients = [{emailAddress: {address: o.to}}]
    if (o.subject) patch.subject = o.subject
    await call(token, 'PATCH', `/me/messages/${encodeURIComponent(String(d.id))}`, patch)
    return String(d.id)
  }
  if (!o.to) throw new Error('Say who it goes to (--to), or the conversation it answers (--thread).')
  if (!o.to.includes('@')) throw new Error(`Outlook needs an email address, not "${o.to}".`)
  const d = await call(token, 'POST', '/me/messages', {subject: o.subject ?? '', body: textBody(o.body), toRecipients: [{emailAddress: {address: o.to}}]})
  return String(d.id)
}

// ---------- search ----------
async function searchOutlook(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const token = await accessToken()
  const me = await myAddresses(token)
  const terms = q.words.map((w) => w.replace(/"/g, '')).join(' ')
  const params = new URLSearchParams({$select: SELECT, $top: '50'})
  if (terms) params.set('$search', `"${terms}"`)
  const hits: SearchHit[] = []
  const msgs = await all<GMessage>(token, `/me/messages?${params}`, 1000)
  for (const m of msgs) {
    if (m.isDraft) continue
    const at = ms(m)
    if (q.since !== undefined && at < q.since) continue
    if (q.until !== undefined && at > q.until) continue
    const text = m.uniqueBody?.content ?? ''
    if (!hasWords(q.words, m.subject ?? '', text)) continue
    const addr = String(m.from?.emailAddress?.address ?? '').toLowerCase()
    const mine = me.has(addr)
    if (!fromMatches(q.from, mine, m.from?.emailAddress?.name, addr)) continue
    hits.push({feed: 'outlook', conversation: {id: m.conversationId, label: subjectOf(m.subject ?? '') || 'email'},
      from: mine ? self : m.from?.emailAddress?.name || addr || 'someone', self: mine, at: new Date(at).toISOString(), text})
    if (hits.length >= q.limit) break
  }
  return hits.sort((a, b) => b.at.localeCompare(a.at)).slice(0, q.limit)
}

export const outlook: FeedType = {
  id: 'outlook',
  title: 'Outlook',
  from: 'your Outlook, Hotmail or Microsoft 365 mail: the conversations you have written in',
  medium: 'email',
  problem() {
    if (!clientId()) return 'Outlook is not available in this build yet.'
    if (!stored()) return 'Outlook is not signed in: run hwai feed:connect outlook.'
    return undefined
  },
  search: searchOutlook,
  async signIn(write?: boolean) {
    const s = stored()
    if (s && (write === undefined || write === canWrite(s))) return
    // the sign-in on file stays, and keeps working, until Microsoft gives the new one
    await signInWithBrowser((l) => process.stderr.write(`${l}\n`), write === true)
  },
  async send(o: Outgoing) {
    const token = await accessToken()
    const id = await makeDraft(token, o)
    await call(token, 'POST', `/me/messages/${encodeURIComponent(id)}/send`)
    return id
  },
  async draft(o: Outgoing) {
    const token = await accessToken()
    return `outlook-draft:${await makeDraft(token, o)}`
  },
  async readDraft(id: string) {
    const token = await accessToken()
    const d = await call(token, 'GET', `/me/messages/${encodeURIComponent(id)}?$select=subject,body,toRecipients,conversationId,isDraft`, undefined, TEXT) as unknown as GMessage
    if (!d.isDraft) throw new Error('No such draft in Outlook: it was sent or deleted.')
    return {to: d.toRecipients?.map((r) => r.emailAddress?.address).filter(Boolean).join(', '), subject: d.subject ?? '', body: d.body?.content ?? '', thread: d.conversationId}
  },
  async sendDraft(id: string) {
    const token = await accessToken()
    await call(token, 'POST', `/me/messages/${encodeURIComponent(id)}/send`)
    return id
  },
  // Microsoft has no call that ends one sign-in: the token is dropped here, and the person can remove the
  // app's access at account.microsoft.com
  signOut() {
    try {
      fs.unlinkSync(TOKEN_PATH)
    } catch {
      // already gone
    }
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const token = await accessToken()
    const me = await myAddresses(token)
    const after = opts.cursor.position ?? 0
    const since = opts.since ? Date.parse(opts.since) : 0
    const floor = after || since
    // the conversations the person has written in since the floor
    const q = new URLSearchParams({$select: 'id,conversationId,sentDateTime', $top: '200', $orderby: 'sentDateTime asc',
      ...(floor ? {$filter: `sentDateTime gt ${new Date(floor).toISOString()}`} : {})})
    const sent = await all<GMessage>(token, `/me/mailFolders/sentitems/messages?${q}`)
    let fresh = sent.filter((m) => ms(m) > floor).sort((a, b) => ms(a) - ms(b))
    if (opts.limit !== undefined) fresh = fresh.slice(0, opts.limit)
    const convs = [...new Set(fresh.map((m) => m.conversationId))]
    const items: MailItem[] = []
    let bulk = 0
    for (const c of convs) {
      for (const m of await conversation(token, c)) {
        if (m.isDraft) continue
        const addr = String(m.from?.emailAddress?.address ?? '').toLowerCase()
        const self = me.has(addr)
        if (!self && bulkSender(addr)) {
          bulk++
          continue
        }
        items.push({id: `outlook:${m.id}`, thread: m.conversationId, ms: ms(m), self, sender: m.from?.emailAddress?.name || addr,
          address: addr, subject: m.subject ?? '', text: (m.uniqueBody?.content ?? '').trim()})
      }
    }
    const res = assemble('outlook', 'email', items, opts, (it) => it.self ? opts.self : speakerLabel(contactName(it.address) ?? (it.sender.includes('@') ? null : it.sender), 'Someone', opts.self))
    return {...res, counts: {...res.counts, bulk}}
  },
}
