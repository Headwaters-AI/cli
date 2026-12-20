/**
 * The Signal feed: the conversations in Signal's Mac app, read from its own database on this Mac. Signal keeps
 * that database encrypted, its key sealed in the Keychain ("Signal Safe Storage"). Connecting asks macOS once to
 * open that seal; the database key is then kept in ~/.headwaters/signal.json (mode 0600) so later syncs ask
 * nothing, and hwai feed:disconnect drops it. Reading needs sqlcipher (brew install sqlcipher). Nothing read is
 * written to disk. Linking the Mac app to the phone with its history is what brings older messages here.
 */
import {execFileSync} from 'node:child_process'
import {createDecipheriv, pbkdf2Sync} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {CONFIG_PATH} from '../config.js'
import {nameFor, readContacts, speakerLabel} from './apple.js'
import {fromMatches, hasWords, type SearchHit, type SearchQuery} from './search.js'
import type {FeedChunk, FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

const DIR = process.env.HWAI_SIGNAL_DIR || path.join(os.homedir(), 'Library/Application Support/Signal')
const DB = path.join(DIR, 'sql', 'db.sqlite')
export const KEY_PATH = path.join(path.dirname(CONFIG_PATH), 'signal.json')
const SQLCIPHER = ['/opt/homebrew/bin/sqlcipher', '/usr/local/bin/sqlcipher'].find((p) => fs.existsSync(p))

/** The database key from Signal's config, opened with the Keychain's password (Electron's safeStorage on macOS). */
export function openKey(encryptedKeyHex: string, keychainPassword: string): string {
  const enc = Buffer.from(encryptedKeyHex, 'hex')
  if (enc.subarray(0, 3).toString() !== 'v10') throw new Error('Signal\'s key is sealed in a way hwai does not know.')
  const k = pbkdf2Sync(keychainPassword, 'saltysalt', 1003, 16, 'sha1')
  const d = createDecipheriv('aes-128-cbc', k, Buffer.alloc(16, 0x20))
  return Buffer.concat([d.update(enc.subarray(3)), d.final()]).toString('utf8')
}

function storedKey(): string | undefined {
  try {
    const k = String((JSON.parse(fs.readFileSync(KEY_PATH, 'utf8')) as {key?: string}).key ?? '')
    return /^[0-9a-f]{64}$/i.test(k) ? k : undefined
  } catch {
    return undefined
  }
}

function sql(query: string, key = storedKey()): Array<Record<string, unknown>> {
  if (!SQLCIPHER) throw new Error('Reading Signal needs sqlcipher: brew install sqlcipher.')
  if (!key) throw new Error('Signal is not connected: run hwai feed:connect signal.')
  const out = execFileSync(SQLCIPHER, ['-readonly', DB], {input: `PRAGMA key = "x'${key}'";\n.mode json\n${query};\n`,
    maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']})
  // the key pragma answers "ok" before the rows
  const json = out.slice(out.indexOf('['))
  return out.includes('[') ? JSON.parse(json) as Array<Record<string, unknown>> : []
}

interface Conv {title: string; group: boolean; handle: string}
/** Every conversation by id, and every person by their Signal id, named by Contacts first. */
function people(): {convs: Map<string, Conv>; byService: Map<string, string>} {
  const contacts = readContacts()
  const convs = new Map<string, Conv>()
  const byService = new Map<string, string>()
  for (const r of sql('select id, type, name, profileFullName pf, e164, serviceId from conversations')) {
    const group = r.type === 'group'
    const fromContacts = r.e164 ? nameFor(r.e164, contacts) : null
    const name = String(fromContacts || r.name || r.pf || r.e164 || '').trim()
    convs.set(String(r.id), {title: group ? `group chat: ${String(r.name || 'Signal group')}` : name || 'someone', group, handle: String(r.e164 ?? '')})
    if (r.serviceId && name) byService.set(String(r.serviceId), name)
  }
  return {convs, byService}
}

const KINDS = `type in ('incoming', 'outgoing') and body is not null and body <> '' and isViewOnce is not 1`

async function searchSignal(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const {convs, byService} = people()
  const like = q.words.filter((w) => /^[\x20-\x7e]+$/.test(w)).map((w) => `body like '%${w.replace(/'/g, "''").replace(/[\\%_]/g, '\\$&')}%' escape '\\'`)
  const rows = sql(`select conversationId c, type, body, sent_at at, sourceServiceId src from messages where ${KINDS}
    ${q.since === undefined ? '' : `and sent_at >= ${Math.floor(q.since)}`} ${q.until === undefined ? '' : `and sent_at <= ${Math.floor(q.until)}`}
    ${like.length ? `and ${like.join(' and ')}` : ''} order by sent_at desc limit 5000`)
  const hits: SearchHit[] = []
  for (const r of rows) {
    const text = String(r.body)
    if (!hasWords(q.words, text)) continue
    const c = convs.get(String(r.c))
    const me = r.type === 'outgoing'
    const who = me ? self : (c?.group ? byService.get(String(r.src)) : c?.title) || 'someone'
    if (!fromMatches(q.from, me, who, c?.handle, c?.title)) continue
    hits.push({feed: 'signal', conversation: {id: String(r.c), label: c?.title ?? 'Signal'}, from: who, self: me, at: new Date(Number(r.at)).toISOString(), text})
    if (hits.length >= q.limit) break
  }
  return hits
}

export const signal: FeedType = {
  id: 'signal',
  title: 'Signal',
  from: 'Signal on this Mac (its desktop app, linked to your phone)',
  medium: 'text message',
  problem() {
    if (process.platform !== 'darwin') return 'This feed reads a Mac\'s own data: run it on the Mac.'
    if (!fs.existsSync(DB)) return 'Signal is not on this Mac: install Signal for Mac and link it to your phone, with your message history.'
    if (!SQLCIPHER) return 'Reading Signal needs sqlcipher: brew install sqlcipher.'
    if (!storedKey()) return 'Signal is not connected: run hwai feed:connect signal.'
    return undefined
  },
  search: searchSignal,
  // connecting opens Signal's key once, with the Keychain (macOS asks), and keeps it for later syncs
  async signIn() {
    if (storedKey()) return
    const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')) as {encryptedKey?: string; key?: string}
    let key = cfg.key
    if (!key) {
      if (!cfg.encryptedKey) throw new Error('Signal\'s key was not found: open Signal for Mac once, then connect again.')
      process.stderr.write('macOS will ask to let hwai read "Signal Safe Storage" from your Keychain: choose Allow.\n')
      let pw: string
      try {
        pw = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'Signal Safe Storage', '-w'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
      } catch {
        throw new Error('The Keychain did not give Signal\'s key: choose Allow when macOS asks.')
      }
      key = openKey(cfg.encryptedKey, pw)
    }
    sql('select 1', key)
    fs.mkdirSync(path.dirname(KEY_PATH), {recursive: true, mode: 0o700})
    fs.writeFileSync(KEY_PATH, JSON.stringify({key}), {mode: 0o600})
    fs.chmodSync(KEY_PATH, 0o600)
  },
  signOut() {
    try {
      fs.unlinkSync(KEY_PATH)
    } catch {
      // already gone
    }
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const {convs, byService} = people()
    const after = opts.cursor.position ?? 0
    const since = !after && opts.since ? Date.parse(opts.since) : 0
    const rows = sql(`select rowid id, conversationId c, type, body, sent_at at, sourceServiceId src from messages
      where ${KINDS} and rowid > ${Number(after)} and sent_at > ${since} order by rowid${opts.limit ? ` limit ${Number(opts.limit)}` : ''}`)
    const chunks = new Map<string, FeedChunk>()
    let maxId = after
    let last = opts.cursor.imported_through
    let mine = 0
    let theirs = 0
    for (const r of rows) {
      maxId = Math.max(maxId, Number(r.id))
      const at = new Date(Number(r.at)).toISOString()
      if (!last || at > last) last = at
      const c = convs.get(String(r.c)) ?? {title: 'someone', group: false, handle: ''}
      if ([c.title, c.title.replace(/^group chat: /, ''), c.handle].some((n) => n && opts.exclude.includes(n.toLowerCase()))) continue
      const key = `signal:${String(r.c)}:${at.slice(0, 7)}`
      let ch = chunks.get(key)
      if (!ch) chunks.set(key, ch = {feed: 'signal', key, title: c.title, medium: 'text message', solo: false, messages: []})
      const me = r.type === 'outgoing'
      if (me) mine++
      else theirs++
      const who = me ? opts.self : speakerLabel(c.group ? byService.get(String(r.src)) ?? null : c.title, c.group ? 'Someone' : 'Them', opts.self)
      ch.messages.push({id: `signal:${String(r.id)}`, at, self: me, who, text: String(r.body).trim()} satisfies FeedMessage)
    }
    const kept = [...chunks.values()].filter((c) => c.messages.some((m) => m.self))
    return {chunks: kept, next: {position: maxId, imported_through: last}, counts: {read: rows.length, mine, theirs, conversations: kept.length}}
  },
}
