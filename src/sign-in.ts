/** Signing in with a password, and making an account: shared by the commands and the page `account:login` opens. */
import {HwClient} from './client.js'
import {saveCredentials} from './config.js'
import {myUsername, rememberUsername} from './me.js'

type Json = Record<string, unknown>

// the server answers {success, data} or the data itself
const inside = (body: unknown): Json => ((body as Json).data ?? body) as Json

function tokenIn(data: Json): string {
  const token = data.access_token ?? data.token
  // never print the answer: it may hold part of a sign-in
  if (typeof token !== 'string' || !token) throw new Error('Headwaters answered without a sign-in. Try again.')
  return token
}

/** Sign in and save the session. `login` is a username or an email: a username never contains "@", so the server tells them apart. */
export async function passwordSignIn(baseUrl: string, login: string, password: string): Promise<{userId?: string; username?: string}> {
  const data = inside(await new HwClient(baseUrl).postNoAuth('/auth/login', {login: login.trim(), password}))
  const token = tokenIn(data)
  const id = data.user_id ?? data.id ?? (data.user as Json | undefined)?.id
  const userId = id ? String(id) : undefined
  saveCredentials({token, user_id: userId}, baseUrl)
  // your username, for writing your own faces with their owner (@you~alice)
  const username = await myUsername(new HwClient(baseUrl, token, undefined, undefined, false, true)).catch(() => undefined)
  return {userId, username}
}

/** The server's rule for a username, checked first so a typo is not a validator error. */
export const usernameFits = (username: string): boolean => /^[a-z][a-z0-9_]{2,31}$/.test(username)

/** What the password still needs; empty when it will do. */
export function passwordNeeds(password: string): string[] {
  return [
    password.length < 8 || password.length > 64 ? '8 to 64 characters' : '',
    /[A-Z]/.test(password) ? '' : 'an uppercase letter',
    /[a-z]/.test(password) ? '' : 'a lowercase letter',
    /\d/.test(password) ? '' : 'a digit',
    /[!@#$%^&*()_+\-=[\]{}|;:,.<>?/~`]/.test(password) ? '' : 'a special character (!@#$%^&* and the like)',
  ].filter(Boolean)
}

/** Make an account and save its session. Returns the server's answer, and the token. */
export async function createAccount(baseUrl: string, account: {username: string; email: string; password: string}): Promise<{data: Json; token: string}> {
  const data = inside(await new HwClient(baseUrl).postNoAuth('/auth/register-email', {...account, source: 'cli'}))
  const token = tokenIn(data)
  saveCredentials({token, user_id: data.user_id ? String(data.user_id) : undefined}, baseUrl)
  rememberUsername(account.username)
  return {data, token}
}
