/**
 * The sign-in page `hwai account:login` opens: served by hwai itself, on this
 * computer only, for one sign-in.
 *
 * The browser sends the password here, hwai sends it to the API, and the key
 * that comes back is saved where every sign-in is. The page is told only that
 * it worked.
 *
 * Who may use it. Listening on 127.0.0.1 keeps other computers out, but not
 * other programs and accounts on this one, which can send any header. So the
 * link carries a secret that works once, for the first browser that opens it;
 * that browser gets a second secret as a cookie no page can read, and nothing
 * is answered without it. What a browser says about a request (Host, Origin)
 * is checked as well, which keeps other websites out.
 *
 * The page holds one request open for as long as hwai waits. When that ends,
 * the page takes its form away: the port may be another program's by then, and
 * a password must not be sent to it.
 */
import crypto from 'node:crypto'
import http from 'node:http'
import {HwAPIError, HwClient} from './client.js'
import {loginHtml, noticeHtml} from './login-html.js'
import {createAccount, passwordNeeds, passwordSignIn, usernameFits} from './sign-in.js'

/** How long the page waits for someone to sign in. */
export const LOGIN_WAIT_MS = 10 * 60_000
const MOST_BYTES = 4096
const COOKIE = 'hwai_login'

export interface SignedIn {
  userId?: string
  username?: string
  /** The account was made here, just now. */
  created: boolean
}

export interface LoginPage {
  /** The link to open. It works once. */
  url: string
  signedIn: Promise<SignedIn>
  close: () => void
}

const secret = (): string => crypto.randomBytes(32).toString('base64url')
const hash = (s: string): Buffer => crypto.createHash('sha256').update(s).digest()
const same = (a: string | null | undefined, b: string): boolean => Boolean(a) && crypto.timingSafeEqual(hash(a as string), hash(b))

/** A refusal for the person to read on the page. */
class Say extends Error {}

async function bodyOf(req: http.IncomingMessage): Promise<Record<string, string>> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    size += (part as Buffer).length
    if (size > MOST_BYTES) throw new Say('That is too long.')
    parts.push(part as Buffer)
  }

  let sent: unknown
  try {
    sent = JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new Say('That did not arrive whole. Try again.')
  }

  const text = (k: string): string => {
    const v = (sent as Record<string, unknown> | null)?.[k]
    return typeof v === 'string' ? v : ''
  }

  return {login: text('login').trim(), username: text('username').trim(), email: text('email').trim(), password: text('password')}
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function serveLogin(baseUrl: string, waitMs = LOGIN_WAIT_MS): Promise<LoginPage> {
  const key = secret()
  const cookie = secret()
  const at = `/${crypto.randomBytes(9).toString('base64url')}/`
  let opened = false
  let busy = false
  let done = false
  let settle!: {ok: (who: SignedIn) => void; fail: (err: Error) => void}
  const signedIn = new Promise<SignedIn>((ok, fail) => {
    settle = {ok, fail}
  })

  const headers = (nonce = ''): Record<string, string> => ({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; ${nonce ? `script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; ` : ''}` +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  })
  const html = (res: http.ServerResponse, status: number, page: (nonce: string) => string, more: Record<string, string> = {}): void => {
    const nonce = crypto.randomBytes(16).toString('base64url')
    res.writeHead(status, {...headers(nonce), 'Content-Type': 'text/html; charset=utf-8', ...more})
    res.end(page(nonce))
  }

  const json = (res: http.ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, {...headers(), 'Content-Type': 'application/json'})
    res.end(JSON.stringify(body))
  }

  const no = (res: http.ServerResponse, status = 404): void => {
    res.writeHead(status, {...headers(), 'Content-Type': 'text/plain', Connection: 'close'})
    res.end(status === 404 ? 'Not found' : 'Refused')
  }

  /** One thing the form asked for. */
  const act = async (what: string, req: http.IncomingMessage): Promise<{said: Record<string, unknown>; who?: SignedIn}> => {
    const f = await bodyOf(req)
    if (what === 'forgot') {
      if (!EMAIL.test(f.email)) throw new Say('Enter your email address.')
      await new HwClient(baseUrl).postNoAuth('/auth/forgot-password', {email: f.email})
      return {said: {sent: true}}
    }

    if (what === 'login') {
      if (!f.login || !f.password) throw new Say('Enter your username or email, and your password.')
      const who = await passwordSignIn(baseUrl, f.login, f.password)
      return {said: {username: who.username}, who: {...who, created: false}}
    }

    if (!usernameFits(f.username)) throw new Say('A username is 3 to 32 lowercase letters, numbers or underscores, and starts with a letter.')
    if (!EMAIL.test(f.email)) throw new Say('Enter your email address.')
    const needs = passwordNeeds(f.password)
    if (needs.length > 0) throw new Say(`The password needs ${needs.join(', ')}.`)
    const {data} = await createAccount(baseUrl, {username: f.username, email: f.email, password: f.password})
    return {said: {username: f.username, created: true},
      who: {userId: data.user_id ? String(data.user_id) : undefined, username: f.username, created: true}}
  }

  const server = http.createServer(async (req, res) => {
    const {port} = server.address() as {port: number}
    const origin = `http://127.0.0.1:${port}`
    // another name for this computer is another website's doing
    if (done || req.headers.host !== `127.0.0.1:${port}` || !req.url?.startsWith('/')) return no(res)
    const u = new URL(req.url, origin)
    if (!u.pathname.startsWith(at)) return no(res)
    const what = u.pathname.slice(at.length)
    const known = (req.headers.cookie ?? '').split(/;\s*/).some((c) => c.startsWith(`${COOKIE}=`) && same(c.slice(COOKIE.length + 1), cookie))

    if (req.method === 'GET' && what === '') {
      if (known) return html(res, 200, loginHtml)
      if (!same(u.searchParams.get('key'), key)) return no(res)
      // a browser fetching the link ahead of a press must not use it up
      if (/prefetch|preview|prerender/i.test(`${req.headers['sec-purpose'] ?? ''} ${req.headers.purpose ?? ''}`)) return no(res, 503)
      if (opened) {
        return html(res, 403, (n) => noticeHtml(n, 'This link was already used',
          'It works once, in the first browser that opens it. Go back to where you started and log in again for a new one. If you did not open it before, do that now: the old link stops working.'))
      }

      opened = true
      return html(res, 200, loginHtml, {
        'Set-Cookie': `${COOKIE}=${cookie}; Path=${at}; Max-Age=${Math.ceil(waitMs / 1000)}; HttpOnly; SameSite=Strict`,
      })
    }

    if (!known) return no(res)

    if (req.method === 'GET' && what === 'open') {
      res.writeHead(200, {...headers(), 'Content-Type': 'text/plain'})
      res.write('.')
      return
    }

    if (req.method !== 'POST' || !['login', 'create', 'forgot'].includes(what)) return no(res)
    if (req.headers.origin !== origin || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(res, 403)
    // one at a time, so this is no faster a way to guess than asking the API
    if (busy) return json(res, 409, {error: 'One moment: the last try is still being checked.'})
    busy = true
    try {
      const {said, who} = await act(what, req)
      if (who) {
        done = true
        res.once('close', () => settle.ok(who))
      }

      json(res, 200, said)
    } catch (err) {
      const words = err instanceof Say || err instanceof HwAPIError ? err.message.split('\n')[0] : 'Something went wrong here. Try again.'
      json(res, 400, {error: words})
    } finally {
      busy = false
    }
  })
  await new Promise<void>((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => ok())
  })
  const timer = setTimeout(() => {
    done = true
    settle.fail(new Error('The sign-in was not approved in time. Run it again.'))
  }, waitMs)
  const close = (): void => {
    done = true
    clearTimeout(timer)
    server.closeAllConnections?.()
    server.close()
  }

  signedIn.then(close, close)
  const {port} = server.address() as {port: number}
  return {url: `http://127.0.0.1:${port}${at}?key=${key}`, signedIn, close}
}
