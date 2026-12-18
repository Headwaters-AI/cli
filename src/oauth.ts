/**
 * Signing in through the website, two ways:
 *
 * - In the browser (`hwai account:login` with no account): the CLI listens on
 *   this computer (127.0.0.1, a free port), opens the website, and the person
 *   approves there; the website sends the browser back to the listener with a
 *   one-time code, which only this run can redeem (PKCE). It asks for the whole
 *   account, as a password sign-in has. The API grants that only to this CLI,
 *   only this way.
 * - By device code (RFC 8628, `--device`): the CLI shows a short code and a
 *   link, and waits while the person approves on any device. Anyone can type a
 *   code, so this sign-in stays limited: it spends only the plan's allowance,
 *   never credits, and cannot reach billing or API keys.
 *
 * Both give an access token (an hour) and a refresh token (30 days) that changes
 * every time it is used. The access token is saved where the login token goes,
 * so the newest sign-in is the one used.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {CONFIG_PATH, loadConfig, originOf, saveConfig} from './config.js'

export const ACCESS_PREFIX = 'hwo_at_'
/** This CLI's own client id at the API: fixed, never registered. */
export const FIRST_PARTY_CLIENT_ID = 'hwai'
/** The whole account, as a password sign-in has it. */
export const FULL_SCOPE = 'account'
/** How long the browser sign-in waits for the person to approve (the API's request lasts as long). */
export const BROWSER_WAIT_MS = 10 * 60_000
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
/** Refresh this long before the access token runs out. */
const EARLY_MS = 60_000
const LOCK_PATH = path.join(path.dirname(CONFIG_PATH), 'oauth.lock')
/**
 * Every sign-in request gives up after this long. It must stay well under
 * LOCK_STALE_MS: a refresh that hung past the point where another command may
 * take the lock would let that command spend the same refresh token again,
 * and the server ends the sign-in when it sees one used twice.
 */
export const LOCK_STALE_MS = 30_000
export const OAUTH_TIMEOUT_MS = Math.min(Number(process.env.HEADWATERS_OAUTH_TIMEOUT_MS) || 20_000, LOCK_STALE_MS - 5_000)

export class SignInAgain extends Error {}

type Json = Record<string, unknown>

async function post(baseUrl: string, p: string, form: Record<string, string>, fetchImpl = fetch): Promise<{status: number; body: Json}> {
  const resp = await fetchImpl(`${baseUrl.replace(/\/$/, '')}${p}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  })
  let body: Json = {}
  try {
    body = (await resp.json()) as Json
  } catch {
    // an empty or non-JSON answer reads as no fields
  }

  return {status: resp.status, body}
}

function describe(body: Json, fallback: string): string {
  return String(body.error_description ?? body.detail ?? body.error ?? fallback)
}

/** The client id this CLI registered for `baseUrl`, registering it the first time. */
export async function clientId(baseUrl: string, fetchImpl = fetch): Promise<string> {
  const cfg = loadConfig()
  if (cfg.oauth_client_id && cfg.oauth_base_url === originOf(baseUrl)) return cfg.oauth_client_id
  const resp = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/oauth/register`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json'},
    body: JSON.stringify({
      client_name: 'Headwaters CLI',
      client_uri: 'https://www.npmjs.com/package/@headwaters-ai/cli',
      grant_types: [DEVICE_GRANT, 'refresh_token'],
      token_endpoint_auth_method: 'none',
    }),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  })
  const body = (await resp.json().catch(() => ({}))) as Json
  if (resp.status !== 201 || typeof body.client_id !== 'string') {
    throw new Error(`Could not register this CLI for sign-in (${resp.status}): ${describe(body, resp.statusText)}`)
  }

  saveConfig({oauth_client_id: body.client_id, oauth_base_url: originOf(baseUrl)})
  return body.client_id
}

export interface DeviceStart {
  user_code: string
  verification_uri: string
  verification_uri_complete?: string
  expires_in: number
  interval: number
  device_code: string
}

export interface Tokens {
  access_token: string
  refresh_token: string
  expires_in: number
}

export async function startDevice(baseUrl: string, id: string, fetchImpl = fetch): Promise<DeviceStart> {
  const {status, body} = await post(baseUrl, '/oauth/device_authorization', {client_id: id}, fetchImpl)
  if (status !== 200) throw new Error(`Could not start sign-in (${status}): ${describe(body, 'no detail')}`)
  return body as unknown as DeviceStart
}

/**
 * Poll until the person approves, denies, or the code runs out. Waits
 * `interval` seconds between polls and five more each time the server says
 * slow_down, as RFC 8628 asks.
 */
export async function pollDevice(baseUrl: string, id: string, start: DeviceStart,
  opts: {fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>} = {}): Promise<Tokens> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let interval = Math.max(1, Number(start.interval) || 5)
  const deadline = Date.now() + Number(start.expires_in || 600) * 1000
  while (Date.now() < deadline) {
    await sleep(interval * 1000)
    const {status, body} = await post(baseUrl, '/oauth/token', {
      grant_type: DEVICE_GRANT, device_code: start.device_code, client_id: id,
    }, fetchImpl)
    if (status === 200) return body as unknown as Tokens
    const err = String(body.error ?? '')
    if (err === 'authorization_pending') continue
    if (err === 'slow_down') {
      interval += 5
      continue
    }

    if (err === 'access_denied') throw new Error('Sign-in was denied on the website.')
    if (err === 'expired_token') throw new Error('The code expired before it was approved. Run the sign-in again.')
    throw new Error(`Sign-in failed (${status}): ${describe(body, 'no detail')}`)
  }

  throw new Error('The code expired before it was approved. Run the sign-in again.')
}

/**
 * Save a sign-in. The access token goes where the login token goes, replacing
 * any saved login for this API, so the newest sign-in is the one used. `client`
 * is the client id the tokens were issued to, which a refresh must send; left
 * out, the one already saved stays (a device sign-in saved it when registering).
 */
export function saveTokens(baseUrl: string, t: Tokens, userId?: string, client?: string): void {
  saveConfig({
    token: t.access_token,
    oauth_refresh_token: t.refresh_token,
    oauth_expires_at: String(Date.now() + Number(t.expires_in || 3600) * 1000),
    credentials_base_url: originOf(baseUrl),
    ...(userId ? {user_id: userId} : {}),
    ...(client ? {oauth_client_id: client, oauth_base_url: originOf(baseUrl)} : {}),
  })
}

// --- the browser sign-in (authorization code, PKCE S256, loopback redirect) ---------

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export function pkcePair(): {verifier: string; challenge: string} {
  const verifier = crypto.randomBytes(48).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return {verifier, challenge}
}

/** The API's authorize link for this CLI, asking for the whole account. */
export function authorizeUrl(baseUrl: string, redirectUri: string, challenge: string, state: string): string {
  const u = new URL(`${baseUrl.replace(/\/$/, '')}/oauth/authorize`)
  u.search = new URLSearchParams({
    response_type: 'code', client_id: FIRST_PARTY_CLIENT_ID, redirect_uri: redirectUri,
    code_challenge: challenge, code_challenge_method: 'S256', state, scope: FULL_SCOPE,
  }).toString()
  return u.href
}

const PAGE = (title: string, line: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
  `<h1 style="font-size:1.4rem">${title}</h1><p>${line}</p></body>`

export interface Loopback {
  /** http://127.0.0.1:<port>/callback */
  redirectUri: string
  /** Resolves with the code once the browser comes back with it (and the right state). */
  code: Promise<string>
  close: () => void
}

/**
 * Listen on 127.0.0.1, on a free port, for the browser to come back. Only a
 * request that carries the state this run made is taken; anything else is
 * answered 404 and ignored, so another page on this computer cannot end the
 * wait with a code of its own. An error the website sends back (the person
 * denied) ends it with that error.
 */
export async function listenLoopback(state: string, waitMs = BROWSER_WAIT_MS): Promise<Loopback> {
  let settle!: {ok: (code: string) => void; fail: (err: Error) => void}
  const code = new Promise<string>((ok, fail) => {
    settle = {ok, fail}
  })
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback' || u.searchParams.get('state') !== state) {
      res.writeHead(404, {'Content-Type': 'text/plain'})
      res.end('Not found')
      return
    }

    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'})
    const got = u.searchParams.get('code')
    if (got) {
      res.end(PAGE('Signed in', 'You are signed in to hwai. You can close this tab and go back to the terminal.'))
      settle.ok(got)
    } else {
      const why = u.searchParams.get('error_description') || u.searchParams.get('error') || 'no code came back'
      res.end(PAGE('Not signed in', 'The sign-in did not finish. Go back to the terminal to try again.'))
      settle.fail(new Error(u.searchParams.get('error') === 'access_denied' ? 'Sign-in was denied on the website.' : `Sign-in failed: ${why}`))
    }
  })
  await new Promise<void>((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => ok())
  })
  const timer = setTimeout(() => settle.fail(new Error('The sign-in was not approved in time. Run it again.')), waitMs)
  const close = (): void => {
    clearTimeout(timer)
    server.closeAllConnections?.()
    server.close()
  }

  code.then(close, close)
  const {port} = server.address() as {port: number}
  return {redirectUri: `http://127.0.0.1:${port}/callback`, code, close}
}

/** Redeem the code the browser brought back for tokens. */
export async function exchangeCode(baseUrl: string, code: string, redirectUri: string, verifier: string,
  fetchImpl = fetch): Promise<Tokens & {scope?: string}> {
  const {status, body} = await post(baseUrl, '/oauth/token', {
    grant_type: 'authorization_code', code, redirect_uri: redirectUri,
    client_id: FIRST_PARTY_CLIENT_ID, code_verifier: verifier,
  }, fetchImpl)
  if (status !== 200) throw new Error(`Sign-in failed (${status}): ${describe(body, 'no detail')}`)
  return body as unknown as Tokens & {scope?: string}
}

export function clearTokens(): void {
  saveConfig({token: undefined, oauth_refresh_token: undefined, oauth_expires_at: undefined})
}

/** Is the saved token an OAuth one that has run out, or is about to? */
export function savedTokenStale(now = Date.now()): boolean {
  const cfg = loadConfig()
  if (!cfg.token?.startsWith(ACCESS_PREFIX) || !cfg.oauth_refresh_token) return false
  return Number(cfg.oauth_expires_at || 0) - EARLY_MS <= now
}

/**
 * Hold a lock while refreshing. The refresh token changes on every use and the
 * server treats a second use of an old one as theft, ending the sign-in. Two
 * commands refreshing at the same moment would do exactly that, so one waits
 * for the other and then uses what it saved.
 */
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  fs.mkdirSync(path.dirname(LOCK_PATH), {recursive: true, mode: 0o700})
  const until = Date.now() + 15_000
  for (;;) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx', 0o600)
      fs.closeSync(fd)
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      try {
        // a lock left by a process that died is older than any real refresh
        if (Date.now() - fs.statSync(LOCK_PATH).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(LOCK_PATH)
      } catch {
        // gone already
      }

      if (Date.now() > until) throw new Error('Another hwai command is refreshing the sign-in. Try again.')
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  try {
    return await fn()
  } finally {
    try {
      fs.unlinkSync(LOCK_PATH)
    } catch {
      // already removed
    }
  }
}

/**
 * Swap the saved refresh token for new tokens and save them. Returns the new
 * access token. If the server refuses the refresh token (used before, revoked,
 * expired), the saved tokens are cleared and SignInAgain is thrown: retrying
 * would only fail the same way.
 */
export async function refreshSaved(baseUrl: string, sentToken: string | undefined, fetchImpl = fetch): Promise<string> {
  return withLock(async () => {
    const cfg = loadConfig()
    // another command refreshed while this one waited for the lock
    if (cfg.token && cfg.token !== sentToken && cfg.token.startsWith(ACCESS_PREFIX) && !savedTokenStale()) {
      return cfg.token
    }

    if (!cfg.oauth_refresh_token || !cfg.oauth_client_id) {
      clearTokens()
      throw new SignInAgain('Your sign-in has ended. Sign in again: hwai account:login')
    }

    const {status, body} = await post(baseUrl, '/oauth/token', {
      grant_type: 'refresh_token', refresh_token: cfg.oauth_refresh_token, client_id: cfg.oauth_client_id,
    }, fetchImpl)
    if (status === 200) {
      saveTokens(baseUrl, body as unknown as Tokens)
      return String(body.access_token)
    }

    if (body.error === 'invalid_grant' || body.error === 'unauthorized_client' || status === 401) {
      clearTokens()
      throw new SignInAgain(`Your sign-in has ended (${describe(body, 'refused')}). Sign in again: hwai account:login`)
    }

    throw new Error(`Could not refresh the sign-in (${status}): ${describe(body, 'no detail')}`)
  })
}

/**
 * The link to open in a browser, or undefined when it must only be printed.
 * The server chose it, and a server named with --base-url can be anyone's, so
 * it is opened only when it is https (http only on this machine) and on the
 * same site as the verification page the server named. Anything else, a file:
 * link or a custom scheme or another site, is printed for the person to judge.
 */
export function browserUrl(complete: string | undefined, verificationUri: string): string | undefined {
  if (!complete) return undefined
  let u: URL
  let page: URL
  try {
    u = new URL(complete)
    page = new URL(verificationUri)
  } catch {
    return undefined
  }

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) return undefined
  if (u.origin !== page.origin || u.username || u.password) return undefined
  return u.href
}

/** End the saved sign-in on the server too, then forget it. Best effort on the server side. */
export async function revokeSaved(baseUrl: string, fetchImpl = fetch): Promise<boolean> {
  const cfg = loadConfig()
  const tok = cfg.oauth_refresh_token || (cfg.token?.startsWith(ACCESS_PREFIX) ? cfg.token : undefined)
  if (!tok) return false
  try {
    await post(baseUrl, '/oauth/revoke', {token: tok}, fetchImpl)
  } catch {
    // offline: the tokens are still forgotten here
  }

  return true
}
