/**
 * The signed-in account's username, kept beside the credentials it belongs to.
 *
 * Every face is written with its owner, your own too (`@you~alice`). The CLI
 * needs your username to carry a thread saved with a bare face (before that
 * rule) forward, and to tell your own face from someone else's in a hint.
 * It is cached in the config with a fingerprint of the credential it was read
 * with, so signing in as another account, or setting HEADWATERS_API_KEY,
 * never reuses the wrong name.
 */
import crypto from 'node:crypto'

import {loadConfig, saveConfig} from './config.js'

/** The credential requests are sent with, in the order the client uses them. */
function credential(): string | undefined {
  const c = loadConfig()
  return process.env.HEADWATERS_API_KEY || c.api_key || c.token || undefined
}

function fingerprint(cred: string): string {
  return crypto.createHash('sha256').update(cred).digest('hex').slice(0, 16)
}

/** The cached username for the credential in use, or undefined. No network. */
export function cachedUsername(): string | undefined {
  const cred = credential()
  const c = loadConfig()
  if (!cred || !c.username || c.username_for !== fingerprint(cred)) return undefined
  return c.username
}

/** Remember `username` for the credential in use. */
export function rememberUsername(username: string | undefined): void {
  const cred = credential()
  if (!cred || !username) return
  saveConfig({username, username_for: fingerprint(cred)})
}

/** The username, from the cache or from /auth/me (then cached). Undefined if it cannot be read. */
export async function myUsername(client: {get(p: string): Promise<unknown>}): Promise<string | undefined> {
  const cached = cachedUsername()
  if (cached) return cached
  try {
    const data = (await client.get('/auth/me')) as Record<string, unknown>
    const inner = (data.data ?? data) as Record<string, unknown>
    const name = typeof inner.username === 'string' ? inner.username : undefined
    rememberUsername(name)
    return name
  } catch {
    return undefined
  }
}

/**
 * A face expression with the owner written into every face that has none:
 * `@alice` and `(@alice | @dana~bob)` with `me` = `you` become `@you~alice`
 * and `(@you~alice | @dana~bob)`. Only for a model saved before every face
 * carried its owner, when a bare face always meant your own.
 */
export function withOwner(expr: string, me: string): string {
  return expr.replace(/(^|[^\w~-])@([A-Za-z0-9_][A-Za-z0-9_-]*)(?![\w~-])(?!~)/g, (_m, pre: string, name: string) => `${pre}@${me}~${name}`)
}
