import {imessage, notes} from './apple.js'
import {sessions} from './sessions.js'
import type {FeedType} from './types.js'

/** Every feed type this CLI can read. Mail, calendar and social feeds join here as they are built. */
export const FEED_TYPES: FeedType[] = [imessage, notes, sessions]

export const COMING = [
  {id: 'gmail', title: 'Gmail', why: 'needs Headwaters\' Google sign-in, coming soon'},
  {id: 'mail', title: 'Apple Mail', why: 'coming soon'},
  {id: 'calendar', title: 'Calendar', why: 'coming soon'},
  {id: 'outlook', title: 'Outlook', why: 'coming soon'},
  {id: 'social', title: 'X, Bluesky, Substack', why: 'coming soon'},
]

export function feedType(id: string): FeedType | undefined {
  return FEED_TYPES.find((f) => f.id === id)
}

export function feedIds(): string[] {
  return FEED_TYPES.map((f) => f.id)
}
