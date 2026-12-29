/**
 * Two-way feeds: a feed's mode (read, drafts or full) and the outbox that holds a draft on this machine.
 * The mode is kept here, on the machine, so nothing written to a state can raise it. A draft lives in the
 * channel's own drafts when it has them (Gmail) and otherwise in ~/.headwaters/outbox (mode 0600): its text
 * never goes to Headwaters. A premise holds only its pointer.
 */
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {CONFIG_PATH} from '../config.js'
import type {FeedType} from './types.js'

export const MODES = ['read', 'drafts', 'full'] as const
export type Mode = typeof MODES[number]

/** One message to write: to a person (a name, address or number), or into a thread the feed knows, or both. */
export interface Outgoing {
  /** who it goes to; left out in a thread, the thread's other side */
  to?: string
  body: string
  subject?: string
  /** the address it is sent from, one of the person's own (Apple Mail); left out, the app's own choice */
  from?: string
  /** the feed's own conversation id (as hwai feed:search names it): the message is a reply there */
  thread?: string
}

/** A draft held in the outbox. */
export interface Held extends Outgoing {
  id: string
  feed: string
  created: string
}

const HOME = path.dirname(CONFIG_PATH)
const MODES_PATH = path.join(HOME, 'modes.json')
export const OUTBOX = process.env.HWAI_OUTBOX || path.join(HOME, 'outbox')

/** This machine's name in a pointer: its host name, without .local, lower case. */
export const host = () => os.hostname().replace(/\.local$/i, '').toLowerCase()

function readModes(): Record<string, Mode> {
  try {
    return JSON.parse(fs.readFileSync(MODES_PATH, 'utf8')) as Record<string, Mode>
  } catch {
    return {}
  }
}

export const modeOf = (feed: string): Mode => readModes()[feed] ?? 'read'

export function setMode(feed: string, mode: Mode): void {
  fs.mkdirSync(HOME, {recursive: true, mode: 0o700})
  fs.writeFileSync(MODES_PATH, JSON.stringify({...readModes(), [feed]: mode}, null, 2), {mode: 0o600})
}

/** The modes a feed can take: read only, unless it can write. Files can: agents write beside a file (drafts) or
 * in it (full), on this machine. */
export const modesFor = (t: FeedType): Mode[] => t.send || t.takesPaths ? [...MODES] : ['read']

/**
 * What an agent may do to the goals with what a feed shows, kept beside the modes so nothing written to a state can
 * raise it (it guides agents; a sign-in's permissions are what bind them): ask (propose every change), settle (settle a step the person's own act shows, propose the rest) or
 * edit (write what it finds). A folder of the Files feed has its own; files default to ask, other feeds to settle.
 */
export const GOALS = ['ask', 'settle', 'edit'] as const
export type Goals = typeof GOALS[number]

const settingsKey = (kind: 'goals' | 'mode', feed: string, folder?: string) =>
  kind === 'goals' ? `goals:${feed}${folder ? `:${folder}` : ''}` : `${feed}:${folder}`

function readRaw(): Record<string, string> {
  return readModes() as unknown as Record<string, string>
}

function writeRaw(key: string, value: string): void {
  fs.mkdirSync(HOME, {recursive: true, mode: 0o700})
  fs.writeFileSync(MODES_PATH, JSON.stringify({...readRaw(), [key]: value}, null, 2), {mode: 0o600})
}

export const goalsOf = (feed: string, folder?: string): Goals => goalsFrom(readRaw(), feed, folder)

/** the setting in a modes record: the folder's own, else the feed's, else the default */
export function goalsFrom(raw: Record<string, string>, feed: string, folder?: string): Goals {
  const g = (folder && raw[settingsKey('goals', feed, folder)]) || raw[settingsKey('goals', feed)]
  return (GOALS as readonly string[]).includes(g ?? '') ? g as Goals : feed === 'files' ? 'ask' : 'settle'
}

export const setGoals = (feed: string, goals: Goals, folder?: string) => writeRaw(settingsKey('goals', feed, folder), goals)

/** a folder's own mode: read unless set */
export function folderModeOf(feed: string, folder: string): Mode {
  const m = readRaw()[settingsKey('mode', feed, folder)]
  return (MODES as readonly string[]).includes(m ?? '') ? m as Mode : 'read'
}

export const setFolderMode = (feed: string, folder: string, mode: Mode) => writeRaw(settingsKey('mode', feed, folder), mode)

/**
 * TRUST (#2578): one setting for what agents may do with a feed or folder, in the world and with the goals.
 * none = read only and propose every change; some = drafts and settle what the person's own acts prove; full =
 * send (files: edit in place), write changes and start ready tasks. It is not stored apart: setting it writes the
 * mode and the goals setting together, and reading it gives the lower of the two, so `feed:mode` and `feed:goals`
 * stay its parts and nobody ends up trusted more than they chose. A feed that can only be read takes its trust
 * from the goals setting alone.
 */
export const TRUST = ['none', 'some', 'full'] as const
export type Trust = typeof TRUST[number]

export function trustOf(t: FeedType, folder?: string): Trust {
  const g = GOALS.indexOf(goalsOf(t.id, folder))
  if (t.takesPaths) return TRUST[Math.min(g, folder ? MODES.indexOf(folderModeOf(t.id, folder)) : g)]!
  if (modesFor(t).length === 1) return TRUST[g]!
  return TRUST[Math.min(g, MODES.indexOf(modeOf(t.id)))]!
}

/** the mode and goals setting a trust level stands for */
export const trustParts = (trust: Trust): {mode: Mode; goals: Goals} =>
  ({mode: MODES[TRUST.indexOf(trust)]!, goals: GOALS[TRUST.indexOf(trust)]!})

const OUT_RE = /^outbox:\/\/([^/]+)\/([a-f0-9]+)$/

function file(id: string): string {
  return path.join(OUTBOX, `${id}.json`)
}

/** Keep a draft in this machine's outbox; its pointer. */
export function hold(feed: string, o: Outgoing): string {
  fs.mkdirSync(OUTBOX, {recursive: true, mode: 0o700})
  const id = randomBytes(6).toString('hex')
  const h: Held = {id, feed, created: new Date().toISOString(), ...o}
  fs.writeFileSync(file(id), JSON.stringify(h, null, 2), {mode: 0o600})
  return `outbox://${host()}/${id}`
}

/** Every draft held on this machine, oldest first. */
export function held(): Array<Held & {ref: string}> {
  let names: string[]
  try {
    names = fs.readdirSync(OUTBOX).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const out: Array<Held & {ref: string}> = []
  for (const n of names) {
    try {
      const h = JSON.parse(fs.readFileSync(path.join(OUTBOX, n), 'utf8')) as Held
      out.push({...h, ref: `outbox://${host()}/${h.id}`})
    } catch {
      // a file that is not a draft is left alone
    }
  }
  return out.sort((a, b) => a.created.localeCompare(b.created))
}

export type Ref = {kind: 'outbox'; host: string; id: string} | {kind: 'native'; feed: string; id: string}

/** A pointer read: outbox://<host>/<id>, or <feed>-draft:<id> for a draft kept in the channel's own drafts. */
export function parseRef(ref: string): Ref | undefined {
  const o = OUT_RE.exec(ref)
  if (o) return {kind: 'outbox', host: o[1], id: o[2]}
  const n = /^([a-z][a-z0-9-]*)-draft:(\S+)$/.exec(ref)
  return n ? {kind: 'native', feed: n[1], id: n[2]} : undefined
}

/** A held draft on this machine, or why it cannot be read here. */
export function heldAt(r: Ref & {kind: 'outbox'}): Held {
  if (r.host !== host()) throw new Error(`That draft is held on ${r.host}, not on this machine (${host()}).`)
  try {
    return JSON.parse(fs.readFileSync(file(r.id), 'utf8')) as Held
  } catch {
    throw new Error('No such draft here: it was sent or dropped.')
  }
}

/** Take a held draft to send it: from here on nobody else can, and a send that is cut off is never made twice. */
export function claim(id: string): void {
  try {
    fs.renameSync(file(id), `${file(id)}.sending`)
  } catch {
    throw new Error('That draft is being sent already, or was sent or dropped.')
  }
}
/** The send did not go out: the draft is held again. */
export function unclaim(id: string): void {
  try {
    fs.renameSync(`${file(id)}.sending`, file(id))
  } catch {
    // gone
  }
}

export function drop(id: string): void {
  for (const f of [file(id), `${file(id)}.sending`]) fs.rmSync(f, {force: true})
}
