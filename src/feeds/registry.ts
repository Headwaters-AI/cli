import {imessage, notes} from './apple.js'
import {gmail} from './gmail.js'
import {mail} from './mail.js'
import {outlook} from './outlook.js'
import {sessions} from './sessions.js'
import {files} from './files.js'
import {github, githubType} from './github.js'
import {signal} from './signal.js'
import {asker, readerOf} from './connectors.js'
import {findHelpers, helperFeed, type Helper} from './helpers.js'
import type {FeedAccount, FeedType, ReadOptions} from './types.js'

/** The feeds this CLI carries in itself. WhatsApp, Telegram and Calendar are its own helpers (dist/helpers). */
export const BUILT_IN: FeedType[] = [imessage, notes, mail, gmail, outlook, signal, sessions, files, github]

/** The helpers found on this machine (hwai-feed-<id>), but not one with a built-in feed's id: the built-in wins. */
function helpers(): Map<string, Helper> {
  const h = findHelpers()
  for (const t of BUILT_IN) h.delete(t.id)
  return h
}

const made = new Map<string, FeedType>()
function helperType(id: string, file: Helper): FeedType {
  let t = made.get(id)
  if (!t) made.set(id, (t = helperFeed(id, file)))
  return t
}

/** Every feed this machine can read: the built-in ones, then each helper found (each asked to describe itself). */
export function feedTypes(): FeedType[] {
  return [...BUILT_IN, ...[...helpers()].map(([id, file]) => helperType(id, file))]
}

export const COMING = [
  {id: 'social', title: 'X, Bluesky, Substack', why: 'coming soon'},
]

/**
 * A connector feed (#2578): an MCP connector the person already uses in their agent app (Gmail, Calendar, Slack),
 * named connector:<server>. This CLI holds no sign-in to it. One it has a reader for (feeds/connectors.ts) is
 * pulled like any feed, from the answers the harness hands in; any other is read by the person's agent, which
 * records what it read with hwai feed:mark. Its record is kept like any feed's, on the face's state.
 */
export const CONNECTOR_RE = /^connector:([A-Za-z0-9_.-]{1,80})$/
export function connectorType(id: string): FeedType | undefined {
  const m = CONNECTOR_RE.exec(id)
  if (!m) return undefined
  const r = readerOf(m[1]!)
  const name = m[1]!.replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '').replace(/_/g, ' ')
  return {
    // its writing is mail when the connector is a mail service's, else messages
    id, title: `${name} connector`, from: `the ${name} connector`, medium: /mail|outlook/i.test(name) ? 'email' : 'text message',
    problem: () => undefined,
    ...(r ? {medium: r.medium, ...(r.as ? {replaces: r.as} : {}), ...(r.goalsOnly ? {goalsOnly: true} : {}),
      ...(r.accounts ? {accounts: (given) => r.accounts!(asker(given ?? []))} : {})} : {}),
    async read(opts) {
      if (r) return r.read(asker(opts.given ?? []), opts)
      throw new Error(`${name} is read by your agent through its connector, not by hwai: it records what it read with hwai feed:mark ${id}.`)
    },
  }
}

/** A feed's accounts on this machine, for a listing: none when it holds only one or cannot be read. */
export function accountsHere(t: FeedType): FeedAccount[] {
  try {
    return t.accounts && !t.problem() ? t.accounts() : []
  } catch {
    return []
  }
}

/** The accounts named, by id: each is given by its address or its name. */
export function pickAccounts(t: FeedType, names: string[], given?: ReadOptions['given']): string[] {
  if (!names.length) return []
  const all = t.accounts?.(given) ?? []
  return [...new Set(names.map((n) => {
    const want = n.trim().toLowerCase()
    const a = all.find((x) => x.id.toLowerCase() === want) ?? all.find((x) => x.name.toLowerCase() === want)
    if (!a) throw new Error(`${t.title} has no account "${n}" here. It has: ${all.map((x) => x.id).join(', ') || 'none'}.`)
    return a.id
  }))]
}

export function feedType(id: string): FeedType | undefined {
  const b = BUILT_IN.find((f) => f.id === id)
  if (b) return b
  const k = connectorType(id) ?? githubType(id)
  if (k) return k
  const file = helpers().get(id)
  return file ? helperType(id, file) : undefined
}

/** The ids of every feed, read from names alone: no helper is run. */
export function feedIds(): string[] {
  return [...BUILT_IN.map((f) => (f.each ? `${f.id}:<owner>/<repo>` : f.id)), ...helpers().keys()]
}
