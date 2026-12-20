import {imessage, notes} from './apple.js'
import {gmail} from './gmail.js'
import {mail} from './mail.js'
import {outlook} from './outlook.js'
import {sessions} from './sessions.js'
import {files} from './files.js'
import {signal} from './signal.js'
import {findHelpers, helperFeed, type Helper} from './helpers.js'
import type {FeedType} from './types.js'

/** The feeds this CLI carries in itself. WhatsApp, Telegram and Calendar are its own helpers (dist/helpers). */
export const BUILT_IN: FeedType[] = [imessage, notes, mail, gmail, outlook, signal, sessions, files]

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

export function feedType(id: string): FeedType | undefined {
  const b = BUILT_IN.find((f) => f.id === id)
  if (b) return b
  const file = helpers().get(id)
  return file ? helperType(id, file) : undefined
}

/** The ids of every feed, read from names alone: no helper is run. */
export function feedIds(): string[] {
  return [...BUILT_IN.map((f) => f.id), ...helpers().keys()]
}
