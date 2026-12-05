/**
 * Signing in by device code (RFC 8628): `hwai account:login --device`.
 *
 * The CLI registers itself once per API, asks for a device code, shows the
 * person a short code and a link, and waits while they approve on the website.
 * What comes back is an access token (an hour) and a refresh token (30 days)
 * that changes every time it is used.
 *
 * The access token is saved where the login token goes, so the newest sign-in
 * is the one used. A connected app spends only the plan's allowance, never
 * credits, so this sign-in is for subscribers; email and password stay the
 * default.
 */
import fs from 'node:fs'
import path from 'node:path'
import {CONFIG_PATH, loadConfig, originOf, saveConfig} from './config.js'

export const ACCESS_PREFIX = 'hwo_at_'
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
 * any saved login for this API, so the newest sign-in is the one used.
 */
export function saveTokens(baseUrl: string, t: Tokens, userId?: string): void {
  saveConfig({
    token: t.access_token,
    oauth_refresh_token: t.refresh_token,
    oauth_expires_at: String(Date.now() + Number(t.expires_in || 3600) * 1000),
    credentials_base_url: originOf(baseUrl),
    ...(userId ? {user_id: userId} : {}),
  })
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
      throw new SignInAgain('Your sign-in has ended. Sign in again: hwai account:login --device')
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
      throw new SignInAgain(`Your sign-in has ended (${describe(body, 'refused')}). Sign in again: hwai account:login --device`)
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
