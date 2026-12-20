/**
 * The WhatsApp feed. With WhatsApp for Mac installed and linked to the phone, it reads the app's own store on
 * this Mac, fresh on every pull: one-to-one and group chats, people named from Contacts first. Without the
 * app, it reads chats exported from the phone (a chat's More > Export chat, without media), dropped as .txt or
 * .zip in ~/.headwaters/feeds/whatsapp. Status updates and broadcasts are left out. Read only.
 */
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {contacts, nameFor, NoAccess, readable, sql} from '../feeds/apple.js'
import type {SearchQuery} from '../feeds/search.js'
import type {ReadOptions} from '../feeds/types.js'
import {dropDir, leftOut, matches, serve} from './_serve.js'

const DB = process.env.HWAI_WHATSAPP_DB || path.join(os.homedir(), 'Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite')
const DROP = dropDir('whatsapp')
const SETTINGS = path.join(path.dirname(DROP), 'whatsapp.json')
const APPLE_EPOCH = 978307200
const HOW = 'Install WhatsApp for Mac from the App Store and link it to your phone, or export chats from the phone ' +
  `(open a chat, More > Export chat, Without media) and save them in ${DROP}.`

interface Msg {chat: string; chatName: string; group: boolean; id: string; pos?: number; at: number; self: boolean; from: string; text: string}

// ---------- WhatsApp for Mac's own store ----------
const NEED = {ZWAMESSAGE: ['ZTEXT', 'ZISFROMME', 'ZMESSAGEDATE', 'ZCHATSESSION', 'ZMESSAGETYPE', 'ZGROUPMEMBER', 'ZFROMJID'],
  ZWACHATSESSION: ['ZCONTACTJID', 'ZPARTNERNAME', 'ZSESSIONTYPE'], ZWAGROUPMEMBER: ['ZMEMBERJID', 'ZCONTACTNAME']}

/** Why the store cannot be read, or undefined when it can. */
function storeProblem(): string | undefined {
  const p = readable(DB)
  if (p) return p
  for (const [table, cols] of Object.entries(NEED)) {
    const have = new Set(sql(DB, `pragma table_info(${table})`).map((r) => String(r.name)))
    const missing = cols.filter((c) => !have.has(c))
    if (missing.length) return `This version of WhatsApp for Mac keeps its chats differently (${table} has no ${missing.join(', ')}). Export chats instead: ${HOW}`
  }
  return undefined
}

/** A WhatsApp id as a phone number Contacts knows (+33612345678), when it is one. */
function phoneOf(jid: string): string | null {
  const d = /^(\d{6,15})@s\.whatsapp\.net$/.exec(jid)?.[1]
  return d ? `+${d}` : null
}

function fromStore(where = '1'): Msg[] {
  const c = contacts()
  const rows = sql(DB, `
    select m.Z_PK as pk, m.ZTEXT as text, m.ZISFROMME as mine, m.ZMESSAGEDATE as d, m.ZFROMJID as fromjid,
      s.Z_PK as chat, s.ZCONTACTJID as jid, s.ZPARTNERNAME as partner, s.ZSESSIONTYPE as kind,
      g.ZMEMBERJID as memberjid, g.ZCONTACTNAME as membername,
      (select p.ZPUSHNAME from ZWAPROFILEPUSHNAME p where p.ZJID = coalesce(g.ZMEMBERJID, m.ZFROMJID) limit 1) as push
    from ZWAMESSAGE m
    join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
    left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
    where m.ZMESSAGETYPE = 0 and coalesce(trim(m.ZTEXT), '') <> '' and s.ZSESSIONTYPE in (0, 1)
      and coalesce(s.ZCONTACTJID, '') not like '%broadcast%' and (${where})`)
  return rows.map((r) => {
    const group = Number(r.kind) === 1
    const jid = String(r.jid ?? '')
    const chatName = (!group && nameFor(phoneOf(jid), c)) || String(r.partner ?? '') || phoneOf(jid) || 'WhatsApp chat'
    const sender = String(r.memberjid ?? r.fromjid ?? '')
    const from = group ? nameFor(phoneOf(sender), c) || String(r.membername ?? '') || String(r.push ?? '') || 'Someone' : chatName
    return {chat: String(r.chat), chatName, group, id: `db:${r.pk}`, pos: Number(r.pk), at: (Number(r.d) + APPLE_EPOCH) * 1000,
      self: Number(r.mine) === 1, from, text: String(r.text).trim()}
  })
}

// ---------- chats exported from the phone ----------
/** The .txt and .zip exports dropped in, or saved to Downloads under WhatsApp's own names. */
function exportsFound(): string[] {
  const pick = (dir: string, all: boolean) => {
    try {
      return fs.readdirSync(dir).filter((n) => /\.(txt|zip)$/i.test(n) && (all || /^WhatsApp Chat/i.test(n))).map((n) => path.join(dir, n))
    } catch {
      return []
    }
  }
  if (process.env.HWAI_WHATSAPP_DIRS) return process.env.HWAI_WHATSAPP_DIRS.split(path.delimiter).flatMap((d) => pick(d, true))
  return [...pick(DROP, true), ...pick(path.join(os.homedir(), 'Downloads'), false)]
}

/** The chat's text: the file itself, or the .txt inside a zip. */
function exportText(file: string): string {
  if (!/\.zip$/i.test(file)) return fs.readFileSync(file, 'utf8')
  const list = execFileSync('/usr/bin/unzip', ['-Z1', file], {encoding: 'utf8'}).split('\n').filter((n) => /\.txt$/i.test(n))
  return list.length ? execFileSync('/usr/bin/unzip', ['-p', file, list[0]!], {encoding: 'utf8', maxBuffer: 1 << 28}) : ''
}

/** "WhatsApp Chat with Sam.txt", "WhatsApp Chat - Sam.zip": Sam */
const chatNameOf = (file: string) => path.basename(file).replace(/\.(txt|zip)$/i, '').replace(/^WhatsApp Chat\s*(with|-)?\s*/i, '').trim() || 'WhatsApp chat'

// [01/12/2026, 10:00:05] Sam: text      (iPhone)
// 01/12/2026, 10:00 - Sam: text         (Android)
// 12/1/26, 10:00 PM - Sam: text
const LINE = /^\u200e?\[?(\d{1,4})[./-](\d{1,2})[./-](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s?([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:-\s)?(.+?):\s(.*)$/
const STAMP = /^\u200e?\[?\d{1,4}[./-]\d{1,2}[./-]\d{2,4},?\s+\d{1,2}[:.]\d{2}/

interface Raw {a: number; b: number; c: number; h: number; mi: number; s: number; ampm: string; from: string; text: string}

/** The lines of one export, with continuation lines joined to their message. */
function parse(txt: string): Raw[] {
  const out: Raw[] = []
  for (const line of txt.replace(/\r/g, '').split('\n')) {
    const m = LINE.exec(line)
    if (m) {
      out.push({a: +m[1]!, b: +m[2]!, c: +m[3]!, h: +m[4]!, mi: +m[5]!, s: +(m[6] ?? 0), ampm: (m[7] ?? '').replace(/[.\s]/g, '').toLowerCase(),
        // iPhone marks its own notices and media lines with a left-to-right mark before the text: not messages
        from: m[8]!.replace(/\u200e/g, '').trim(), text: m[9]!.startsWith('\u200e') ? '' : m[9]!})
    } else if (out.length && line.trim() && !STAMP.test(line)) {
      out.at(-1)!.text += '\n' + line
    }
  }
  return out
}

/** Day-month or month-day: whichever the file's own dates allow (day first when both could be). */
function toTime(r: Raw, dayFirst: boolean): number {
  let y: number, mo: number, d: number
  if (r.a > 31) [y, mo, d] = [r.a, r.b, r.c]
  else [d, mo, y] = dayFirst ? [r.a, r.b, r.c] : [r.b, r.a, r.c]
  if (y < 100) y += 2000
  let h = r.h
  if (r.ampm === 'pm' && h < 12) h += 12
  if (r.ampm === 'am' && h === 12) h = 0
  return new Date(y, mo - 1, d, h, r.mi, r.s).getTime()
}

const OMITTED = /^(<media omitted>|<attached: .*>|(image|video|audio|sticker|gif|document|contact card) omitted|this message was deleted\.?|you deleted this message\.?|null|(missed )?(voice|video) call.*|messages and calls are end-to-end encrypted.*|<this message was edited>)$/i

/** Which sender is the person: as set in whatsapp.json, else the one sender in every chat, else one named exactly as they are. */
function whoIsMe(chats: Map<string, Raw[]>, self: string): string | undefined {
  try {
    const me = (JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) as {me?: unknown}).me
    if (typeof me === 'string' && me.trim()) return me.trim()
  } catch {
    // none set
  }
  const senders = [...chats.values()].map((rs) => new Set(rs.map((r) => r.from)))
  if (senders.length > 1) {
    const common = [...senders[0]!].filter((s) => senders.every((x) => x.has(s)))
    if (common.length === 1) return common[0]
  }
  // else a sender named exactly as the person is
  const exact = [...new Set(senders.flatMap((s) => [...s]))].filter((s) => s.toLowerCase() === self.trim().toLowerCase())
  return exact.length === 1 ? exact[0] : undefined
}

function fromExports(self: string): Msg[] {
  const chats = new Map<string, Raw[]>()
  for (const f of exportsFound()) {
    const rows = parse(exportText(f))
    if (rows.length) chats.set(chatNameOf(f), [...(chats.get(chatNameOf(f)) ?? []), ...rows])
  }
  if (!chats.size) return []
  const me = whoIsMe(chats, self)
  if (!me) throw new Error(`Which sender in the WhatsApp exports is you? Write {"me": "<your name as WhatsApp shows it>"} to ${SETTINGS}.`)
  const out = new Map<string, Msg>()
  for (const [chatName, rows] of chats) {
    const dayFirst = !rows.some((r) => r.a <= 12 && r.b > 12) || rows.some((r) => r.a > 12 && r.a <= 31)
    const group = new Set(rows.map((r) => r.from)).size > 2
    for (const r of rows) {
      const text = r.text.trim()
      if (!text || OMITTED.test(text)) continue
      const at = toTime(r, dayFirst)
      if (!Number.isFinite(at)) continue
      // the same message in two exports of one chat counts once
      const id = `x:${chatName}:${at}:${r.from}:${text.length}`
      out.set(id, {chat: chatName, chatName, group, id, at, self: r.from === me, from: r.from, text})
    }
  }
  return [...out.values()]
}

/** The store when it can be read, else the exports. */
function load(self: string, where?: string): Msg[] {
  if (fs.existsSync(DB)) {
    const p = storeProblem()
    if (!p) return fromStore(where)
    if (!exportsFound().length) throw new NoAccess(p)
  }
  return fromExports(self)
}

function read(req: ReadOptions) {
  const after = Date.parse(req.cursor?.imported_through ?? '') || 0
  const since = Date.parse(req.since ?? '') || 0
  // in the store, a row id finer than time; a pull reads what came after it
  const useStore = fs.existsSync(DB) && !storeProblem()
  const where = useStore && req.cursor?.position !== undefined ? `m.Z_PK > ${Number(req.cursor.position)}` : '1'
  let picked = load(req.self, where).filter((m) => (useStore && req.cursor?.position !== undefined ? true : m.at > after) && m.at >= since && !leftOut(req.exclude, m.chatName))
    .sort((a, b) => a.at - b.at || (a.pos ?? 0) - (b.pos ?? 0))
  if (req.limit) picked = picked.slice(0, req.limit)
  const chunks = new Map<string, {key: string; title: string; medium: string; solo: boolean; messages: unknown[]}>()
  for (const m of picked) {
    const key = `whatsapp:${m.chat}:${new Date(m.at).toISOString().slice(0, 7)}`
    if (!chunks.has(key)) chunks.set(key, {key, title: m.group ? `group chat: ${m.chatName}` : m.chatName, medium: 'text message', solo: false, messages: []})
    chunks.get(key)!.messages.push({id: m.id, at: new Date(m.at).toISOString(), self: m.self, who: m.self ? req.self : m.from, text: m.text})
  }
  const last = picked.at(-1)
  const pos = picked.reduce((n, m) => Math.max(n, m.pos ?? -1), req.cursor?.position ?? -1)
  return {chunks: [...chunks.values()],
    next: last ? {imported_through: new Date(last.at).toISOString(), ...(pos >= 0 ? {position: pos} : {})} : (req.cursor ?? {}),
    counts: {messages: picked.length, yours: picked.filter((m) => m.self).length, conversations: new Set(picked.map((m) => m.chat)).size}}
}

function search(req: {query: SearchQuery; self: string}) {
  const q = req.query
  const hits = load(req.self).filter((m) => matches(q, m.at, m.from, m.self, m.text)).sort((a, b) => b.at - a.at).slice(0, q.limit)
  return {hits: hits.map((m) => ({conversation: {id: m.chat, label: m.group ? `group chat: ${m.chatName}` : m.chatName},
    from: m.self ? req.self : m.from, self: m.self, at: new Date(m.at).toISOString(), text: m.text}))}
}

serve({
  describe: () => {
    const from = fs.existsSync(DB) ? 'WhatsApp for Mac on this Mac' : 'chats exported from WhatsApp on your phone'
    let problem: string | undefined
    if (fs.existsSync(DB)) problem = storeProblem() && !exportsFound().length ? storeProblem() : undefined
    else if (!exportsFound().length) problem = `Nothing to read yet. ${HOW}`
    return {title: 'WhatsApp', from, medium: 'text message', can: ['read', 'search'], ...(problem ? {problem} : {})}
  },
  read,
  search,
})
