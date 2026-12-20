import {imessage, notes} from './apple.js'
import {gmail} from './gmail.js'
import {mail} from './mail.js'
import {outlook} from './outlook.js'
import {sessions} from './sessions.js'
import {signal} from './signal.js'
import type {FeedType} from './types.js'

/** Every feed type this CLI can read. Calendar and social feeds join here as they are built. */
export const FEED_TYPES: FeedType[] = [imessage, notes, mail, gmail, outlook, signal, sessions]

export const COMING = [
  {id: 'calendar', title: 'Calendar', why: 'coming soon'},
  {id: 'social', title: 'X, Bluesky, Substack', why: 'coming soon'},
]

export function feedType(id: string): FeedType | undefined {
  return FEED_TYPES.find((f) => f.id === id)
}

export function feedIds(): string[] {
  return FEED_TYPES.map((f) => f.id)
}
