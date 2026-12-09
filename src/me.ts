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

function fingerprint(cred: string): string {
  return crypto.createHash('sha256').update(cred).digest('hex').slice(0, 16)
}

/** The saved credential, for display only (no request is sent with this name). A credential from the
 * environment is not the saved one, so none is trusted then. */
function savedCredential(): string | undefined {
  if (process.env.HEADWATERS_API_KEY || process.env.HEADWATERS_TOKEN) return undefined
  const c = loadConfig()
  return c.api_key || c.token || undefined
}

function cachedFor(cred: string | undefined): string | undefined {
  const c = loadConfig()
  if (!cred || !c.username || c.username_for !== fingerprint(cred)) return undefined
  return c.username
}

/** The cached username for the saved credential, or undefined. No network. For messages only: a
 * request never rewrites a face with it (see myUsername). */
export function cachedUsername(): string | undefined {
  return cachedFor(savedCredential())
}

/** Remember `username` for the saved credential. */
export function rememberUsername(username: string | undefined): void {
  const cred = savedCredential()
  if (!cred || !username) return
  saveConfig({username, username_for: fingerprint(cred)})
}

/**
 * The username of the credential `client` actually sends: from the cache only when that credential
 * is the saved one and the cache was filed under it, else from /auth/me. Cached only for the saved
 * credential, never one from a flag or the environment. Undefined if it cannot be read (the caller
 * then sends `owner:alias` as typed).
 */
export async function myUsername(client: {get(p: string): Promise<unknown>; sentCredential?: () => {value: string; saved: boolean} | undefined}): Promise<string | undefined> {
  const sent = client.sentCredential?.()
  if (!sent) return undefined
  if (sent.saved) {
    const cached = cachedFor(sent.value)
    if (cached) return cached
  }
  try {
    const data = (await client.get('/auth/me')) as Record<string, unknown>
    const inner = (data.data ?? data) as Record<string, unknown>
    const name = typeof inner.username === 'string' ? inner.username : undefined
    if (sent.saved && name) saveConfig({username: name, username_for: fingerprint(sent.value)})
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
