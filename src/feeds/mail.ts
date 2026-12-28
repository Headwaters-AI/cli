/**
 * The Apple Mail feed: the mail Mail.app keeps on this Mac (its Envelope Index database and the .emlx
 * files next to it), read where it is and never copied. Needs Full Disk Access, like Messages and Notes.
 * Junk, trash, drafts and bulk mail (lists, notices, no-reply senders) are left out; a conversation is
 * read when the person wrote in it, and a message is theirs when it came from an address they sent from.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {contactName, readable, sql, speakerLabel} from './apple.js'
import {assemble, parseMessage, shorten, shortId, subjectOf, type MailItem} from './email.js'
import {fromMatches, hasWords, inRange, type SearchHit, type SearchQuery} from './search.js'
import {MAIL_SEND, osascript} from './osa.js'
import type {Outgoing} from './outbox.js'
import type {FeedType, ReadOptions, ReadResult} from './types.js'

const MAIL_DIR = process.env.HWAI_MAIL_DIR || path.join(os.homedir(), 'Library/Mail')

/** The newest Mail data folder (V10, V9, ...). */
export function mailRoot(dir = MAIL_DIR): string | undefined {
  try {
    const v = fs.readdirSync(dir).filter((d) => /^V\d+$/.test(d)).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))
    return v.length ? path.join(dir, v[0]) : undefined
  } catch {
    return undefined
  }
}
const envelope = () => {
  const r = mailRoot()
  return r ? path.join(r, 'MailData', 'Envelope Index') : path.join(MAIL_DIR, 'V10', 'MailData', 'Envelope Index')
}

const SKIP = /^(?:junk(?: mail| e-?mail)?|spam|trash|bin|deleted(?: messages| items)?|drafts?|outbox|sendlater|send later)$/i
const SENT = /^(?:sent(?: messages| items| mail)?)$/i

/** A mailbox url as its path parts: imap://account/Shared%20Folders/x/INBOX -> [account, Shared Folders, x, INBOX]. */
export function mailboxParts(url: string): string[] {
  return url.replace(/^[a-z]+:\/\//i, '').split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  })
}
export const mailboxKind = (url: string): 'skip' | 'sent' | 'other' => {
  const last = mailboxParts(url).at(-1) ?? ''
  return SKIP.test(last) ? 'skip' : SENT.test(last) ? 'sent' : 'other'
}

/** message number -> .emlx path, for one mailbox folder (its own messages, not its sub-mailboxes') */
function emlxIn(dir: string, out = new Map<number, string>()): Map<number, string> {
  let names: fs.Dirent[]
  try {
    names = fs.readdirSync(dir, {withFileTypes: true})
  } catch {
    return out
  }
  for (const e of names) {
    if (e.isDirectory()) {
      if (!e.name.endsWith('.mbox')) emlxIn(path.join(dir, e.name), out)
    } else {
      const m = /^(\d+)\.(?:partial\.)?emlx$/.exec(e.name)
      if (m && (!out.has(Number(m[1])) || !e.name.includes('partial'))) out.set(Number(m[1]), path.join(dir, e.name))
    }
  }
  return out
}

/** Where Mail files a message under a mailbox's Data folder: its number's thousands, last digit first (123456 -> 3/2/1/Messages). */
export const shelfOf = (id: number) => path.join(...(id >= 1000 ? [...String(Math.floor(id / 1000))].reverse() : []), 'Messages')

/**
 * Finds a message's .emlx file. Its number says where it is, so a mailbox is never listed: a large one takes
 * minutes. Only a mailbox without Data folders (an older layout) is listed, once.
 */
function finder(root: string | undefined): (m: Meta) => string | undefined {
  const boxes = new Map<string, {shelves: string[]; listed?: Map<number, string>}>()
  return (m) => {
    const parts = mailboxParts(m.url)
    if (!root || parts.length < 2) return undefined
    const dir = path.join(root, parts[0], ...parts.slice(1).map((p) => `${p}.mbox`))
    let box = boxes.get(dir)
    if (!box) {
      let names: string[] = []
      try {
        names = fs.readdirSync(dir)
      } catch {
        // no such folder: nothing is found in it
      }
      const shelves = names.filter((n) => !n.endsWith('.mbox')).map((n) => path.join(dir, n, 'Data')).filter((d) => fs.existsSync(d))
      boxes.set(dir, box = {shelves, listed: shelves.length ? undefined : emlxIn(dir)})
    }
    for (const id of [m.id, m.rid]) {
      if (id == null) continue
      const listed = box.listed?.get(id)
      if (listed) return listed
      for (const name of [`${id}.emlx`, `${id}.partial.emlx`]) {
        for (const d of box.shelves) {
          const file = path.join(d, shelfOf(id), name)
          if (fs.existsSync(file)) return file
        }
      }
    }
    return undefined
  }
}

/** The message inside an .emlx: a byte count, that many bytes of RFC-822, then a property list. */
export function emlxMessage(buf: Buffer): Buffer {
  const nl = buf.indexOf(10)
  const n = Number(buf.subarray(0, nl).toString('latin1').trim())
  return Number.isInteger(n) && n > 0 ? buf.subarray(nl + 1, nl + 1 + n) : buf.subarray(nl + 1)
}

interface Meta {id: number; conv: number; url: string; addr: string | null; name: string | null; subj: string | null; ms: number; rid: number | null}

/** Every message the Envelope Index lists that is not deleted. */
function metasOf(): Meta[] {
  const rows = sql(envelope(), `
    select m.ROWID id, m.conversation_id conv, mb.url url, a.address addr, a.comment name, s.subject subj,
      coalesce(m.date_received, m.date_sent) d, m.remote_id rid
    from messages m join mailboxes mb on mb.ROWID = m.mailbox
      left join addresses a on a.ROWID = m.sender left join subjects s on s.ROWID = m.subject
    where m.deleted = 0`)
  return rows.map((r) => ({id: Number(r.id), conv: Number(r.conv), url: String(r.url), addr: r.addr ? String(r.addr).toLowerCase() : null,
    name: r.name ? String(r.name) : null, subj: r.subj ? String(r.subj) : null, ms: Number(r.d) * 1000, rid: r.rid == null ? null : Number(r.rid)}))
}

/** Messages that match, newest first: the newest are opened first and opening stops at the limit. */
async function searchMail(q: SearchQuery, self: string): Promise<SearchHit[]> {
  const root = mailRoot()
  const metas = metasOf()
  const mine = new Set(metas.filter((m) => mailboxKind(m.url) === 'sent' && m.addr).map((m) => m.addr as string))
  const f = q.from?.toLowerCase()
  const wanted = metas.filter((m) => mailboxKind(m.url) !== 'skip' && m.ms > 0 && inRange(q, m.ms) &&
    (!f || f === 'me' ? true : `${m.addr ?? ''} ${m.name ?? ''}`.toLowerCase().includes(f)) &&
    (f !== 'me' || (!!m.addr && mine.has(m.addr)))).sort((a, b) => b.ms - a.ms)
  const fileOf = finder(root)
  const seen = new Set<string>()
  const hits: SearchHit[] = []
  const stopAt = q.budgetMs === undefined ? Infinity : Date.now() + q.budgetMs
  for (const m of wanted) {
    if (Date.now() > stopAt) {
      q.cutAt = m.ms
      break
    }
    const file = fileOf(m)
    if (!file) continue
    let p
    try {
      p = parseMessage(emlxMessage(fs.readFileSync(file)))
    } catch {
      continue
    }
    const subject = p.subject || m.subj || ''
    if (!hasWords(q.words, subject, p.text)) continue
    // the same message filed in two mailboxes (Archive and Inbox) is one message
    const uid = p.messageId || `${m.url}:${m.id}`
    if (seen.has(uid)) continue
    seen.add(uid)
    const me = !!m.addr && mine.has(m.addr)
    const who = me ? self : p.from?.name || m.name || m.addr || 'someone'
    if (!fromMatches(q.from, me, p.from?.name, p.from?.address, m.name, m.addr)) continue
    hits.push({feed: 'mail', conversation: {id: String(m.conv), label: subjectOf(subject) || 'email'}, from: who, self: me,
      at: new Date(m.ms).toISOString(), text: shorten(p.text)})
    if (hits.length >= q.limit) break
  }
  return hits
}

export const mail: FeedType = {
  id: 'mail',
  title: 'Apple Mail',
  from: 'Mail on this Mac (Apple Mail)',
  medium: 'email',
  problem: () => readable(envelope()),
  search: searchMail,
  async send(o: Outgoing) {
    let to = o.to
    let subject = o.subject
    if (o.thread) {
      const metas = metasOf().filter((m) => String(m.conv) === o.thread).sort((a, b) => b.ms - a.ms)
      if (!metas.length) throw new Error(`No conversation ${o.thread} in Mail.`)
      const mine = new Set(metasOf().filter((m) => mailboxKind(m.url) === 'sent' && m.addr).map((m) => m.addr as string))
      to ||= metas.find((m) => m.addr && !mine.has(m.addr))?.addr ?? undefined
      const s = metas[0].subj ?? ''
      subject ||= /^re:/i.test(s) ? s : `Re: ${s}`
    }
    if (!to) throw new Error('Say who it goes to (--to), or the conversation it answers (--thread).')
    if (!to.includes('@')) throw new Error(`Mail needs an email address, not "${to}".`)
    osascript(MAIL_SEND, [to, subject ?? '', o.body])
    return to
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const root = mailRoot()
    const metas = metasOf()
    // their addresses: whatever they sent from
    const mine = new Set(metas.filter((m) => mailboxKind(m.url) === 'sent' && m.addr).map((m) => m.addr as string))
    const usable = metas.filter((m) => mailboxKind(m.url) !== 'skip' && m.ms > 0)
    const after = opts.cursor.position ?? 0
    const since = opts.since ? Date.parse(opts.since) : 0
    let fresh = usable.filter((m) => m.addr && mine.has(m.addr) && m.ms > (after || since)).sort((a, b) => a.ms - b.ms)
    if (opts.limit !== undefined) fresh = fresh.slice(0, opts.limit)
    const boundary = fresh.length ? fresh[fresh.length - 1].ms : 0
    const convs = new Set(fresh.map((m) => m.conv))
    // only the conversations that will be read are opened
    const fileOf = finder(root)
    const seen = new Set<string>()
    const items: MailItem[] = []
    let bulk = 0
    for (const m of usable.filter((x) => convs.has(x.conv) && x.ms > since && x.ms <= boundary).sort((a, b) => a.ms - b.ms)) {
      const file = fileOf(m)
      if (!file) continue
      let p
      try {
        p = parseMessage(emlxMessage(fs.readFileSync(file)))
      } catch {
        continue
      }
      // the same message filed in two mailboxes (Archive and Inbox) is one message
      const uid = p.messageId || `${m.url}:${m.id}`
      if (seen.has(uid)) continue
      seen.add(uid)
      const self = !!m.addr && mine.has(m.addr)
      if (!self && p.bulk) {
        bulk++
        continue
      }
      items.push({id: `mail:${shortId(uid)}`, thread: String(m.conv), ms: m.ms, self, sender: p.from?.name || m.name || m.addr || '', address: m.addr ?? '',
        subject: p.subject || m.subj || '', text: p.text})
    }
    const r = assemble('mail', 'email', items, opts, (it) => it.self ? opts.self : speakerLabel(contactName(it.address) ?? (it.sender.includes('@') ? null : it.sender), 'Someone', opts.self))
    return {...r, counts: {...r.counts, bulk}}
  },
}
