/**
 * Feeds: a person's own sources (messages, notes, agent sessions, and later mail and social posts),
 * read where they are and streamed through the pull circuit into a face and its state. Nothing read
 * here is written to disk: a pull holds one batch in memory, sends what it should, and drops it.
 */
import type {Outgoing} from './outbox.js'
import type {SearchHit, SearchQuery} from './search.js'

/** One message, note or post, after formatting and before any judgement. */
export interface FeedMessage {
  /** the source's own id for it, stable across pulls */
  id: string
  /** ISO time */
  at: string
  /** written by the face's person */
  self: boolean
  /** who wrote it, as a label a thread can carry ("Sam", "Someone") */
  who: string
  text: string
}

/** A conversation (or a month of notes) in one window: the unit a pull routes, compiles and cites. */
export interface FeedChunk {
  feed: string
  /** stable for this conversation and window, e.g. "imessage:chat42:2026-11" */
  key: string
  /** what a person would call it: "Sam", "group chat: climbing", "Notes, Nov 2026" */
  title: string
  /** the medium its writing is in (hwai media:list) */
  medium: string
  /** true when every message is the person's own (notes, a journal): it compiles as a document */
  solo: boolean
  messages: FeedMessage[]
  /** the source's own URI, when it has one (a file's file://...): the conversation is filed under it */
  uri?: string
}

/** Where a feed has read up to. Stored as the value of the feed's premise on the face's state. */
export interface FeedCursor {
  /** the latest item time sent, ISO */
  imported_through?: string
  /** a source position finer than time, when it has one (a database row id) */
  position?: number
  /** a chat feed: rows up to here were settled by an earlier version and are never read again */
  from?: number
}

export interface ReadOptions {
  /** the person's label in threads */
  self: string
  /** items after this cursor only */
  cursor: FeedCursor
  /** never read before this time (the first pull's window) */
  since?: string
  /** contacts or chats to leave out, as their titles or handles (lower case) */
  exclude: string[]
  /** at most this many items, oldest first: the cursor stops where they do */
  limit?: number
  /** the folders and files the person chose, for a feed that reads paths (Files) */
  paths?: string[]
  /** the accounts the person chose, by id, for a feed that holds several; left out, all of them */
  accounts?: string[]
  /** a connector's answers, handed in by the harness that holds it (feeds/connectors.ts) */
  given?: Array<{tool: string; args: Record<string, unknown>; result: unknown}>
  /** a name for what this machine keeps of the feed between pulls: the state's id */
  key?: string
  /** the time of the read, epoch ms; --apply gives its plan's, so a read that looks ahead asks the same */
  now?: number
  /** --apply: the plan's `next`. Read nothing newer than it, so a message since the plan waits for the next pull */
  upTo?: FeedCursor
}

export interface ReadResult {
  chunks: FeedChunk[]
  /** the cursor after these chunks */
  next: FeedCursor
  /** counts a person reads in status: messages read, theirs, conversations */
  counts: Record<string, number>
  /** sources whose version changed, reported after the pull so premises that ref them open again */
  versions?: Array<{uri: string; version: string}>
}

/**
 * One account of a feed that holds several. Its id is its address, or its name: the same on every machine. An account
 * that writes from several addresses is followed by them, each with the account's id in `in`; `sole` is the id of the
 * only one, kept with the choice so that a second one found later is not read by itself.
 * `main` marks the one of several that is surely the person's: another may be a team's.
 */
export interface FeedAccount {id: string; name: string; in?: string; sole?: string; main?: boolean}

export interface FeedType {
  id: string
  title: string
  /** where it reads from, in a line */
  from: string
  /** the medium its writing is in */
  medium: string
  /** it reads the folders and files the person chose (hwai feed:paths) */
  takesPaths?: boolean
  /** the accounts it can read, for one that holds several (hwai feed:accounts); a connector's come from what the harness handed in */
  accounts?(given?: ReadOptions['given']): FeedAccount[]
  /**
   * Whether a part filed under `source_uri` with `label` came from a conversation held only in these of its accounts.
   * `undefined`: its number is one of theirs, and its title or time is not, so it may be another conversation.
   */
  heldBy?(accounts: string[]): (sourceUri: string, label: string) => boolean | undefined
  /** it informs goals only: nothing of it is taken as the person's writing (no style, no compile) */
  goalsOnly?: boolean
  /** not a feed itself: one is connected for each of these (GitHub: each repository, github:<owner>/<repo>) */
  each?: string
  /** the feed whose place this one takes: connecting it carries that feed's record over (a connector for our own) */
  replaces?: string
  /** what the machine must allow first, or undefined when it can read now */
  problem(): string | undefined
  read(opts: ReadOptions): Promise<ReadResult>
  /** the messages that match a search, newest first, read where they are: nothing is sent anywhere (hwai feed:search) */
  search?(q: SearchQuery, self: string): Promise<SearchHit[]>
  /** a sign-in this feed needs before it can read (connect runs it); drops nothing and asks for nothing when already signed in.
   * With write true it must also be able to write (a mode other than read); with write false, read only. */
  signIn?(write?: boolean): Promise<void>
  /** it can be read when only the writing half of signIn failed: connect then connects it to be read, and says so */
  readsAlone?: boolean
  /** send one message now, from the person's own account; the channel's id for it */
  send?(o: Outgoing): Promise<string>
  /** the address a message goes from, for a feed with several; undefined leaves it to the app. Refuses one that is not theirs */
  sender?(o: Outgoing): string | undefined
  /** keep one message in the channel's own drafts, for feeds that have them; its pointer (<feed>-draft:<id>) */
  draft?(o: Outgoing): Promise<string>
  /** a draft from draft(): what it says */
  readDraft?(id: string): Promise<Outgoing>
  /** a draft from draft(): sent now; the channel's id for the message */
  sendDraft?(id: string): Promise<string>
  /** forget the sign-in (disconnect runs it) */
  signOut?(): void | Promise<void>
}

/** The value written to a feed's premise: its settings and cursor, nothing it read. */
export interface FeedSettings extends FeedCursor {
  feed: string
  exclude?: string[]
  /** the folders and files a Files feed reads */
  paths?: string[]
  /** the accounts it reads (hwai feed:accounts). Left out, all; one added to the machine later is not read until chosen */
  accounts?: string[]
  /** the window of the first pull, e.g. "365d" */
  window?: string
  last_pull?: string
  counts?: Record<string, number>
  /** true while the feed is disabled: it keeps its settings and cursor, and no pull reads it */
  disabled?: boolean
  /** how often it is synced, seconds (#2578); its premise's TTL is how long a read holds (#2581) */
  every?: number
  /** what agents may do with it, as set on the machine that holds its sign-in: read, drafts or full */
  mode?: string
  /** the goal what it brings is about, and that goal's state; left out, the goal step finds where each piece belongs */
  goal?: {key: string; state: string}
  /** true after hwai feed:disconnect: nothing syncs, and the cursor stays so a later connect resumes from it */
  disconnected?: boolean
}
