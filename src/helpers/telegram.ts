/**
 * The Telegram feed: chats the person exported from Telegram Desktop as JSON (Settings > Advanced > Export
 * Telegram data, or a chat's Export chat history). Telegram keeps its own data encrypted, so the export is
 * what can be read. Every result.json under ~/.headwaters/feeds/telegram or ~/Downloads/Telegram Desktop is
 * read, newest export last, and a message seen in two exports counts once. Channels and bots are left out.
 * Read only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {SearchQuery} from '../feeds/search.js'
import type {ReadOptions} from '../feeds/types.js'
import {dropDir, leftOut, matches, serve} from './_serve.js'

const ROOTS = (process.env.HWAI_TELEGRAM_DIRS ? process.env.HWAI_TELEGRAM_DIRS.split(path.delimiter)
  : [dropDir('telegram'), path.join(os.homedir(), 'Downloads', 'Telegram Desktop')])
const HOW = 'In Telegram Desktop (telegram.org/apps): Settings > Advanced > Export Telegram data, with Personal chats ' +
  `(and Private groups if you want them) and the format "Machine-readable JSON". Save it in ${dropDir('telegram')}.`
const KINDS = new Set(['personal_chat', 'private_group', 'private_supergroup', 'public_supergroup', 'saved_messages'])

/** Every result.json under the roots, oldest first, at most four folders down. */
function exportsFound(): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let ents: fs.Dirent[]
    try {
      ents = fs.readdirSync(dir, {withFileTypes: true})
    } catch {
      return
    }
    for (const e of ents) {
      const p = path.join(dir, e.name)
      if (e.isFile() && e.name === 'result.json') out.push(p)
      else if (e.isDirectory() && depth < 4) walk(p, depth + 1)
    }
  }
  for (const r of ROOTS) walk(r, 0)
  return out.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
}

interface TgChat {id?: number; name?: string; type?: string; messages?: TgMessage[]}
interface TgMessage {id?: number; type?: string; date?: string; date_unixtime?: string; from?: string | null; from_id?: string; text?: unknown; forwarded_from?: string}
interface Msg {chat: string; chatName: string; group: boolean; saved: boolean; id: number; at: number; fromId: string; from: string; text: string}

/** A message's text: a string, or Telegram's list of strings and {text} parts. */
function textOf(t: unknown): string {
  if (typeof t === 'string') return t
  if (Array.isArray(t)) return t.map((p) => (typeof p === 'string' ? p : typeof (p as {text?: unknown})?.text === 'string' ? (p as {text: string}).text : '')).join('')
  return ''
}

/** Every message of every chat in the exports, once each, and which sender ids are the person. */
function load(): {msgs: Msg[]; me: Set<string>; exports: number} {
  const files = exportsFound()
  const seen = new Map<string, Msg>()
  const me = new Set<string>()
  for (const f of files) {
    let d: Record<string, unknown>
    try {
      d = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>
    } catch {
      continue
    }
    const info = d.personal_information as {user_id?: number} | undefined
    if (info?.user_id) me.add(`user${info.user_id}`)
    const chats: TgChat[] = Array.isArray((d.chats as {list?: unknown})?.list) ? (d.chats as {list: TgChat[]}).list : d.messages ? [d as TgChat] : []
    for (const c of chats) {
      if (!c.type || !KINDS.has(c.type) || !Array.isArray(c.messages)) continue
      const chat = String(c.id ?? c.name ?? '')
      // in a personal chat the other side's id is the chat's own: any other sender is the person
      if (c.type === 'personal_chat') for (const m of c.messages) if (m.from_id && m.from_id !== `user${c.id}`) me.add(m.from_id)
      for (const m of c.messages) {
        if (m.type !== 'message' || m.id === undefined) continue
        const text = textOf(m.text).trim()
        const at = m.date_unixtime ? Number(m.date_unixtime) * 1000 : Date.parse(m.date ?? '')
        if (!text || !Number.isFinite(at)) continue
        const fromId = c.type === 'saved_messages' ? 'self' : String(m.from_id ?? '')
        seen.set(`${chat}:${m.id}`, {chat, chatName: c.type === 'saved_messages' ? 'Saved Messages' : String(c.name ?? 'Telegram chat'),
          group: c.type !== 'personal_chat' && c.type !== 'saved_messages', saved: c.type === 'saved_messages', id: m.id, at, fromId, from: String(m.from ?? ''),
          text: m.forwarded_from ? `(forwarded from ${m.forwarded_from}) ${text}` : text})
      }
    }
  }
  me.add('self')
  return {msgs: [...seen.values()], me, exports: files.length}
}

function read(req: ReadOptions) {
  const {msgs, me} = load()
  const after = Date.parse(req.cursor?.imported_through ?? '') || 0
  const since = Date.parse(req.since ?? '') || 0
  let picked = msgs.filter((m) => m.at > after && m.at >= since && !leftOut(req.exclude, m.chatName)).sort((a, b) => a.at - b.at || a.id - b.id)
  if (req.limit) picked = picked.slice(0, req.limit)
  const chunks = new Map<string, {key: string; title: string; medium: string; solo: boolean; messages: unknown[]}>()
  for (const m of picked) {
    const month = new Date(m.at).toISOString().slice(0, 7)
    const key = `telegram:${m.chat}:${month}`
    if (!chunks.has(key)) chunks.set(key, {key, title: m.group ? `group chat: ${m.chatName}` : m.chatName, medium: 'text message', solo: m.saved, messages: []})
    const self = me.has(m.fromId)
    chunks.get(key)!.messages.push({id: `${m.chat}:${m.id}`, at: new Date(m.at).toISOString(), self, who: self ? req.self : m.from || 'Someone', text: m.text})
  }
  const last = picked.at(-1)
  return {chunks: [...chunks.values()], next: last ? {imported_through: new Date(last.at).toISOString()} : (req.cursor ?? {}),
    counts: {messages: picked.length, yours: picked.filter((m) => me.has(m.fromId)).length, conversations: new Set(picked.map((m) => m.chat)).size}}
}

function search(req: {query: SearchQuery; self: string}) {
  const {msgs, me} = load()
  const q = req.query
  const hits = msgs.filter((m) => matches(q, m.at, m.from, me.has(m.fromId), m.text)).sort((a, b) => b.at - a.at).slice(0, q.limit)
  return {hits: hits.map((m) => ({conversation: {id: m.chat, label: m.group ? `group chat: ${m.chatName}` : m.chatName},
    from: me.has(m.fromId) ? req.self : m.from, self: me.has(m.fromId), at: new Date(m.at).toISOString(), text: m.text}))}
}

serve({
  describe: () => ({title: 'Telegram', from: 'chats exported from Telegram Desktop as JSON', medium: 'text message', can: ['read', 'search'],
    ...(exportsFound().length ? {} : {problem: `No Telegram export yet. ${HOW}`})}),
  read,
  search,
})
