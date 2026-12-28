/**
 * The one way out to the network: what is asked again, how long it may take, and why it failed.
 * Only what can safely be asked twice is: a write is never sent again after a drop, since the
 * server may have done it before the connection went.
 */

/** How long to wait before each new try of a read whose connection dropped. */
const DROP_WAITS_MS = [500, 2000]
/** How long one try may take. */
export const TIMEOUT_MS = 90_000

/** Did the connection drop, or never open? Not a port that refuses. */
export function connectionDropped(err: unknown): boolean {
  const code = (err as {cause?: {code?: string}})?.cause?.code
  return ['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code ?? '')
}

function timedOut(err: unknown): boolean {
  const e = err as {name?: string; cause?: {code?: string}}
  return e?.name === 'TimeoutError' || ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(e?.cause?.code ?? '')
}

/** fetch says only "fetch failed"; the cause says whether the name did not resolve, the port refused, and so on. */
export function whyOf(err: unknown): {why: string; reason: 'network' | 'timeout'} {
  if (timedOut(err)) return {why: 'no answer in time', reason: 'timeout'}
  const cause = (err as {cause?: {code?: string; message?: string}})?.cause
  return {why: cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err)), reason: 'network'}
}

/** An error a caller can branch on. */
export const failure = (message: string, reason?: string, more: {statusCode?: number; retryAfter?: number} = {}) =>
  Object.assign(new Error(message), {reason, ...more})

/** The stable `reason` of a failure, and how long to wait when the server said. */
export function reasonOf(err: unknown): {reason?: string; retry_after?: number} {
  const e = (err ?? {}) as {reason?: unknown; statusCode?: number; retryAfter?: number}
  const s = e.statusCode
  const reason = typeof e.reason === 'string' ? e.reason : s === undefined ? undefined
    : s === 429 ? 'rate_limited' : s === 401 || s === 403 ? 'auth' : s >= 500 ? 'upstream' : undefined
  return {...(reason ? {reason} : {}), ...(e.retryAfter === undefined ? {} : {retry_after: e.retryAfter})}
}

interface Reach {
  /** safe to ask twice (a GET, unless said) */
  again?: boolean
  /** the longest one try may take; 0 leaves it to Node */
  ms?: number
  /** answers worth asking again, when `again` */
  statuses?: number[]
  /** hand the body back as it arrives: no time limit, not read here */
  stream?: boolean
}

/** fetch with a time limit, and a read asked again twice when it drops, with its body read while it still can be. */
export async function reach(url: string, init: RequestInit = {}, o: Reach = {}): Promise<Response> {
  const again = o.again ?? (!init.method || init.method === 'GET')
  const ms = o.stream ? 0 : o.ms ?? TIMEOUT_MS
  for (let n = 0; ; n++) {
    const last = !again || n >= DROP_WAITS_MS.length
    try {
      const res = await fetch(url, ms ? {...init, signal: AbortSignal.timeout(ms)} : init)
      if (!last && o.statuses?.includes(res.status)) await res.body?.cancel()
      else if (!again || o.stream) return res
      else {
        const body = await res.arrayBuffer()
        return new Response(body.byteLength ? body : null, res)
      }
    } catch (err) {
      if (last || !(connectionDropped(err) || timedOut(err))) throw err
    }
    await new Promise((r) => setTimeout(r, DROP_WAITS_MS[n]))
  }
}

export type Api = (url: string, init?: RequestInit, o?: Reach) => Promise<Response>

/**
 * Calls with a sign-in's access token. A token lasts an hour and one read can outlast it, so a 401 gets a
 * fresh one and asks once more; only when that is refused too has the sign-in ended (`denied`).
 */
export async function signedIn(refresh: () => Promise<string>, denied: string): Promise<Api> {
  let token = await refresh()
  return async (url, init = {}, o = {}) => {
    const ask = () => reach(url, {...init, headers: {...(init.headers as Record<string, string>), authorization: `Bearer ${token}`}}, o)
      .catch((err: unknown) => {
        const {why, reason} = whyOf(err)
        throw failure(`Could not reach ${new URL(url).host} (${why}). Check your network connection and try again.`, reason)
      })
    let res = await ask()
    if (res.status === 401) {
      token = await refresh()
      res = await ask()
    }
    if (res.status === 401) throw failure(denied, 'auth')
    return res
  }
}

/** A mail service's refusal, with what it said. */
export async function answered(who: string, res: Response): Promise<Error> {
  const why = await res.json().then((b: {error?: {message?: string}}) => b.error?.message, () => undefined)
  const wait = Number(res.headers.get('retry-after'))
  return failure(`${who} answered ${res.status}${why ? `: ${why}` : '.'}`, undefined,
    {statusCode: res.status, ...(wait > 0 ? {retryAfter: wait} : {})})
}

export const MAYBE_SENT = 'It may have been sent. Check your Sent folder, or the conversation, before sending it again.'

/** A send that failed without saying it was refused may have gone out: say so, and never send it again here. */
export async function sendOnce<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send()
  } catch (err) {
    const {reason} = reasonOf(err)
    const status = (err as {statusCode?: number}).statusCode
    if (reason === 'auth' || (status !== undefined && status < 500)) throw err
    throw failure(`${MAYBE_SENT} (${(err as Error).message})`, reason ?? 'network')
  }
}
