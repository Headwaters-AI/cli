/**
 * Searching a feed where it is: the words go to the feed's own data on this computer (Messages, Mail) or to
 * Gmail's own search, and nothing is sent to Headwaters. Every feed answers the same query with the same hits.
 */

/** What a person asked for. Times are epoch ms; `until` is the last instant included. */
export interface SearchQuery {
  /** lower case; every one must appear in the message (its subject for mail) */
  words: string[]
  since?: number
  until?: number
  /** a name, address, handle or conversation label the sender must contain; "me" is the person's own messages */
  from?: string
  /** the most hits, newest first */
  limit: number
  /** only in these accounts, for a feed that holds several (FeedType.accounts) */
  accounts?: string[]
  /** how long a feed that opens its messages one by one may look, in ms */
  budgetMs?: number
  /** set by a search that ran out of that time: every message newer than this one was looked at */
  cutAt?: number
  /** set by a search that met messages with no text on this computer: only their subject was searched */
  unreadable?: number
}

export interface SearchHit {
  feed: string
  conversation: {id: string; label: string}
  from: string
  /** written by the person themself */
  self: boolean
  /** ISO time */
  at: string
  text: string
}

/** The words of a search line, lower case, split on spaces. */
export const wordsOf = (line: string): string[] => line.toLowerCase().split(/\s+/).filter(Boolean)

/** Case-insensitive, and every word must appear somewhere in the parts. */
export function hasWords(words: string[], ...parts: string[]): boolean {
  const hay = parts.join('\n').toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** Whether a sender matches --from: their own messages for "me", else the name, address or handle contains it. */
export function fromMatches(from: string | undefined, self: boolean, ...names: Array<string | null | undefined>): boolean {
  if (!from) return true
  const f = from.toLowerCase()
  if (f === 'me') return self
  return names.some((n) => !!n && n.toLowerCase().includes(f))
}

export const inRange = (q: SearchQuery, ms: number) => (q.since === undefined || ms >= q.since) && (q.until === undefined || ms <= q.until)
