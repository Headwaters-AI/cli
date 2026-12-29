/**
 * The Signal feed: the conversations in Signal's Mac app, read from its own database on this Mac. Signal keeps
 * that database encrypted, its key sealed in the Keychain ("Signal Safe Storage"). Connecting asks macOS once to
 * open that seal; the database key is then kept in ~/.headwaters/signal.json (mode 0600) so later syncs ask
 * nothing, and hwai feed:disconnect drops it. Reading needs sqlcipher (brew install sqlcipher). Nothing read is
 * written to disk. Linking the Mac app to the phone with its history is what brings older messages here.
 *
 * Writing (a mode other than read) goes through signal-cli (brew install signal-cli), linked to the phone as one
 * more device, as Signal for Mac is: Signal for Mac has no way for another program to send. Choosing drafts or
 * send links it once: a code opens on screen (made with qrencode, on this Mac) and the person scans it in Signal
 * on the phone (Settings > Linked devices > Link new device). Drafts are held in the outbox; only a send reaches
 * Signal. Removing the device in the phone's Linked devices undoes the link.
 */
import {execFileSync, spawn} from 'node:child_process'
import {createDecipheriv, pbkdf2Sync} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {CONFIG_PATH} from '../config.js'
import {failure, MAYBE_SENT} from '../net.js'
import {allRows, chatBatch, dbError, FeedError, nameFor, PAGE, readContacts, speakerLabel} from './apple.js'
import {fromMatches, hasWords, type SearchHit, type SearchQuery} from './search.js'
import type {Outgoing} from './outbox.js'
import type {FeedChunk, FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

const DIR = process.env.HWAI_SIGNAL_DIR || path.join(os.homedir(), 'Library/Application Support/Signal')
const DB = path.join(DIR, 'sql', 'db.sqlite')
export const KEY_PATH = path.join(path.dirname(CONFIG_PATH), 'signal.json')
const brew = (tool: string) => [process.env[`HWAI_${tool.toUpperCase().replace(/-/g, '_')}`], `/opt/homebrew/bin/${tool}`, `/usr/local/bin/${tool}`]
  .find((p): p is string => !!p && fs.existsSync(p))

const SQLCIPHER = brew('sqlcipher')

/** The Signal account signal-cli is linked to on this Mac, or undefined. */
function linkedAccount(cli: string): string | undefined {
  if (process.env.HWAI_SIGNAL_ACCOUNT) return process.env.HWAI_SIGNAL_ACCOUNT
  const out = execFileSync(cli, ['listAccounts'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']})
  return /Number:\s*(\+\d+)/.exec(out)?.[1]
}
function sender(): {cli: string; account: string} {
  const cli = brew('signal-cli')
  if (!cli) throw new Error('Writing to Signal needs signal-cli: brew install signal-cli.')
  const account = linkedAccount(cli)
  if (!account) throw new Error('signal-cli is not linked to your Signal yet: set the Signal feed to drafts or send to link it.')
  return {cli, account}
}

/** Link signal-cli to the phone as one more device: the code opens on screen, the person scans it, and the link
 * ends when the phone confirms (or after five minutes). The code and its picture never leave this Mac. */
async function link(cli: string): Promise<void> {
  const qr = brew('qrencode')!
  const png = path.join(os.tmpdir(), `hwai-signal-link-${process.pid}.png`)
  await new Promise<void>((resolve, reject) => {
    const p = spawn(cli, ['link', '-n', `hwai on ${os.hostname().replace(/\.local$/i, '')}`], {stdio: ['ignore', 'pipe', 'pipe']})
    let out = ''
    let err = ''
    let shown = false
    const stop = setTimeout(() => { p.kill(); reject(new Error('Signal was not linked within five minutes: try again.')) }, 300_000)
    p.stdout.on('data', (d: Buffer) => {
      out += d.toString()
      const uri = /sgnl:\/\/linkdevice\S+/.exec(out)?.[0]
      if (uri && !shown) {
        shown = true
        execFileSync(qr, ['-o', png, '-s', '8', uri])
        fs.chmodSync(png, 0o600)
        process.stderr.write('Scan the code that opened, in Signal on your phone: Settings > Linked devices > Link new device. It works for a short time only.\n')
        execFileSync(process.env.HWAI_OPEN || '/usr/bin/open', [png])
      }
    })
    p.stderr.on('data', (d: Buffer) => { err += d.toString() })
    p.on('close', (code) => {
      clearTimeout(stop)
      fs.rmSync(png, {force: true})
      if (code === 0) resolve()
      else reject(new Error(`signal-cli could not link: ${err.trim().split('\n').pop() || `it stopped (${code})`}`))
    })
  })
  // a linked device learns its groups and contacts from the phone; what arrives is not kept
  try {
    execFileSync(cli, ['-a', linkedAccount(cli) ?? '', 'receive', '-t', '10', '--ignore-attachments'], {stdio: 'ignore', timeout: 60_000})
  } catch {
    // a slow first receive only delays the group list: sending to a person works without it
  }
}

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
  if (!SQLCIPHER) throw new FeedError('Reading Signal needs sqlcipher: brew install sqlcipher.', 'not_set_up')
  if (!key) throw new FeedError('Signal is not connected: run hwai feed:connect signal.', 'not_set_up')
  let out: string
  try {
    out = execFileSync(SQLCIPHER, ['-readonly', DB], {input: `.timeout 5000\nPRAGMA key = "x'${key}'";\n.mode json\n${query};\n`,
      maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000, killSignal: 'SIGKILL'})
  } catch (err) {
    throw dbError(err, DB, true)
  }
  // the key pragma answers "ok" before the rows
  const json = out.slice(out.indexOf('['))
  return out.includes('[') ? JSON.parse(json) as Array<Record<string, unknown>> : []
}

interface Conv {title: string; group: boolean; handle: string}

/** Who a message goes to, as signal-cli takes it: ['-g', group] or [number or Signal id]. */
function recipient(o: Outgoing): string[] {
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`
  if (o.thread) {
    const r = sql(`select type, e164, serviceId s, groupId g from conversations where id = ${q(o.thread)}`)[0]
    if (!r) throw new Error(`No conversation ${o.thread} in Signal.`)
    if (r.type === 'group') {
      if (!r.g) throw new Error('That Signal group cannot be written to from here.')
      return ['-g', String(r.g)]
    }
    const to = String(r.e164 || r.s || '')
    if (!to) throw new Error('That Signal conversation has no number or Signal id to write to.')
    return [to]
  }
  if (!o.to) throw new Error('Say who it goes to (--to), or the conversation it answers (--thread).')
  const to = o.to.trim()
  if (/^\+?[\d\s().-]{6,}$/.test(to)) return [to.replace(/[^\d+]/g, '')]
  // a name: the one Signal conversation with it, a person's before a group's
  const want = to.toLowerCase()
  const hits = [...people().convs].filter(([, c]) => c.title.toLowerCase() === want || c.title.toLowerCase() === `group chat: ${want}`)
  if (hits.length > 1) throw new Error(`More than one Signal conversation is called ${o.to}: give the number, or answer the conversation (--thread).`)
  if (!hits.length) throw new Error(`No one called ${o.to} in Signal: give their number.`)
  return recipient({...o, to: undefined, thread: hits[0][0]})
}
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

const SEARCH_PAGE = 5000
async function searchSignal(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const {convs, byService} = people()
  const like = q.words.filter((w) => /^[\x20-\x7e]+$/.test(w)).map((w) => `body like '%${w.replace(/'/g, "''").replace(/[\\%_]/g, '\\$&')}%' escape '\\'`)
  // newest first, a page at a time, until enough are found or the time is up
  const stopAt = q.budgetMs === undefined ? Infinity : Date.now() + q.budgetMs
  const hits: SearchHit[] = []
  let older = ''
  for (;;) {
    const rows = sql(`select rowid id, conversationId c, type, body, sent_at at, sourceServiceId src from messages where ${KINDS} ${older}
      ${q.since === undefined ? '' : `and sent_at >= ${Math.floor(q.since)}`} ${q.until === undefined ? '' : `and sent_at <= ${Math.floor(q.until)}`}
      ${like.length ? `and ${like.join(' and ')}` : ''} order by sent_at desc, rowid desc limit ${SEARCH_PAGE}`)
    for (const r of rows) {
      const text = String(r.body)
      if (!hasWords(q.words, text)) continue
      const c = convs.get(String(r.c))
      const me = r.type === 'outgoing'
      const who = me ? self : (c?.group ? byService.get(String(r.src)) : c?.title) || 'someone'
      if (!fromMatches(q.from, me, who, c?.handle, c?.title)) continue
      hits.push({feed: 'signal', conversation: {id: String(r.c), label: c?.title ?? 'Signal'}, from: who, self: me, at: new Date(Number(r.at)).toISOString(), text})
      if (hits.length >= q.limit) return hits
    }
    if (rows.length < SEARCH_PAGE) return hits
    const last = rows[rows.length - 1]
    if (Date.now() > stopAt) {
      q.cutAt = Number(last.at)
      return hits
    }
    older = `and (sent_at < ${Number(last.at)} or (sent_at = ${Number(last.at)} and rowid < ${Number(last.id)}))`
  }
}

/** Open Signal's database key once, with the Keychain (macOS asks), and keep it for later syncs. */
async function openSignal(): Promise<void> {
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
}

async function readSignal(opts: ReadOptions): Promise<ReadResult> {
  const {convs, byService} = people()
  const since = opts.since ? Date.parse(opts.since) : 0
  const messages = (with_: string, where: string, tail: string) => sql(`${with_}
    select rowid id, conversationId c, type, body, sent_at at, sourceServiceId src from messages m
    where ${KINDS} and sent_at > ${since} and ${where} order by rowid ${tail}`).map((r) => ({id: Number(r.id), chat: String(r.c),
    own: r.type === 'outgoing', at: new Date(Number(r.at)).toISOString(), body: String(r.body).trim(), src: String(r.src)}))
  const rows = allRows(opts.cursor.position ?? 0, (x) => messages('', `rowid > ${Number(x)}`, `limit ${PAGE}`))
  const batch = chatBatch(opts, rows, (chats, from, to) => {
    const in_ = chats.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')
    const prev = `with prev as (select conversationId c, max(rowid) id from messages
      where conversationId in (${in_}) and rowid <= ${to} and type = 'outgoing' and ${KINDS} group by conversationId)`
    return messages(prev, `conversationId in (${in_}) and rowid > ${from} and rowid <= ${to}
      and rowid > ifnull((select id from prev where prev.c = m.conversationId), 0)`, '')
  })
  const chunks = new Map<string, FeedChunk>()
  let mine = 0
  let theirs = 0
  for (const r of batch.send) {
    const {at, own: me} = r
    const c = convs.get(r.chat) ?? {title: 'someone', group: false, handle: ''}
    if ([c.title, c.title.replace(/^group chat: /, ''), c.handle].some((n) => n && opts.exclude.includes(n.toLowerCase()))) continue
    const key = `signal:${r.chat}:${at.slice(0, 7)}`
    let ch = chunks.get(key)
    if (!ch) chunks.set(key, ch = {feed: 'signal', key, title: c.title, medium: 'text message', solo: false, messages: []})
    if (me) mine++
    else theirs++
    const who = me ? opts.self : speakerLabel(c.group ? byService.get(r.src) ?? null : c.title, c.group ? 'Someone' : 'Them', opts.self)
    ch.messages.push({id: `signal:${r.id}`, at, self: me, who, text: r.body} satisfies FeedMessage)
  }
  const kept = [...chunks.values()].filter((c) => c.messages.some((m) => m.self))
  return {chunks: kept, next: batch.next, counts: {read: batch.read, mine, theirs, conversations: kept.length}}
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
  readsAlone: true,
  // connecting opens Signal's key; a mode other than read also links signal-cli, once
  async signIn(write?: boolean) {
    if (!storedKey()) await openSignal()
    if (!write) return
    const cli = brew('signal-cli')
    const linked = cli && linkedAccount(cli)
    const missing = [!cli && 'signal-cli', !linked && !brew('qrencode') && 'qrencode'].filter(Boolean).join(' ')
    if (missing) throw new Error(`Writing to Signal links this Mac to your phone with a code to scan, which needs: brew install ${missing}.`)
    if (!linked) await link(cli!)
    if (!linkedAccount(cli!)) throw new Error('signal-cli did not link: try again.')
  },
  signOut() {
    try {
      fs.unlinkSync(KEY_PATH)
    } catch {
      // already gone
    }
  },
  // sending goes through signal-cli, run as hwai's own linked device
  async send(o: Outgoing) {
    const {cli, account} = sender()
    try {
      const out = execFileSync(cli, ['-a', account, 'send', '--message-from-stdin', ...recipient(o)],
        {input: o.body, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000})
      return out.trim().split('\n').pop() || 'sent'
    } catch (err) {
      if ((err as {code?: string}).code === 'ETIMEDOUT') throw failure(MAYBE_SENT, 'timeout')
      throw err
    }
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    return readSignal(opts)
  },
}
