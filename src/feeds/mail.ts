/**
 * The Apple Mail feed: the mail Mail.app keeps on this Mac (its Envelope Index database and the .emlx
 * files next to it), read where it is and never copied. Needs Full Disk Access, like Messages and Notes.
 * Junk, trash, drafts and bulk mail (lists, notices, no-reply senders) are left out; a conversation is
 * read when the person wrote in it, and a message is theirs when it came from one of their addresses: those of
 * Mail's accounts, and whatever their Sent mailboxes hold.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {contactName, denied, FDA_HINT, FeedError, readable, sql, speakerLabel} from './apple.js'
import {assemble, parseMessage, shorten, shortId, subjectOf, type MailItem} from './email.js'
import {fromMatches, hasWords, inRange, type SearchHit, type SearchQuery} from './search.js'
import {MAIL_SEND, osascript} from './osa.js'
import {labelOf, sourceUri} from './send.js'
import type {Outgoing} from './outbox.js'
import type {FeedAccount, FeedType, ReadOptions, ReadResult} from './types.js'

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
const envelope = () => path.join(mailRoot() ?? MAIL_DIR, 'MailData', 'Envelope Index')

/** Why Mail cannot be read, or undefined. A folder macOS keeps from this app is not a missing one. */
function problem(): string | undefined {
  try {
    fs.readdirSync(MAIL_DIR)
  } catch (err) {
    if (process.platform === 'darwin' && denied(err)) return FDA_HINT
  }
  return readable(envelope())
}

// Mail names these mailboxes in its own language, and Gmail and Exchange in theirs
const SKIP = new Set(('junk,junk mail,junk e-mail,junk email,spam,trash,bin,deleted,deleted messages,deleted items,draft,drafts,outbox,sendlater,send later,' +
  // German
  'papierkorb,gelöscht,gelöschte elemente,gelöschte objekte,entwürfe,werbung,junk-e-mail,spamverdacht,postausgang,' +
  // French
  'corbeille,éléments supprimés,messages supprimés,courrier indésirable,indésirables,pourriel,brouillons,boîte d’envoi,' +
  // Spanish, Italian, Portuguese
  'papelera,elementos eliminados,mensajes eliminados,correo no deseado,borradores,bandeja de salida,cestino,posta indesiderata,elementi eliminati,bozze,posta in uscita,' +
  'lixo,lixeira,itens excluídos,itens eliminados,lixo eletrónico,lixo eletrônico,rascunhos,caixa de saída,' +
  // Dutch
  'prullenmand,prullenbak,verwijderde items,ongewenste e-mail,ongewenste reclame,reclame,concepten,postvak uit,' +
  // Swedish, Danish, Norwegian, Finnish
  'papperskorgen,skräppost,borttaget,borttagna objekt,utkast,utkorgen,papirkurv,søppelpost,uønsket post,slettede elementer,slettet post,kladder,udbakke,utboks,' +
  'roskakori,roskaposti,poistetut,luonnokset,' +
  // Japanese, Chinese, Korean
  '下書き,ゴミ箱,迷惑メール,削除済みアイテム,削除済みメール,送信トレイ,草稿,草稿箱,草稿匣,废纸篓,垃圾箱,已删除邮件,已删除,垃圾邮件,发件箱,垃圾桶,刪除的郵件,已刪除的郵件,垃圾郵件,寄件匣,' +
  '임시 보관함,임시보관함,휴지통,스팸함,정크 메일,지운 편지함,보낼 편지함,' +
  // Hebrew, Arabic, Greek, Ukrainian, Hungarian, Romanian
  'טיוטות,אשפה,דואר זבל,פריטים שנמחקו,المسودات,المهملات,البريد المزعج,العناصر المحذوفة,πρόχειρα,κάδος,ανεπιθύμητα,διαγραμμένα,' +
  'чернетки,кошик,видалені,piszkozatok,kuka,levélszemét,törölt elemek,ciorne,coș de gunoi,elemente șterse,' +
  // Polish, Czech, Russian, Turkish
  'kosz,wiadomości-śmieci,elementy usunięte,wersje robocze,robocze,koš,nevyžádaná pošta,koncepty,' +
  'корзина,спам,черновики,удаленные,çöp kutusu,taslaklar,gereksiz').split(','))
const SENT = new Set(('sent,sent messages,sent items,sent mail,' +
  'gesendet,gesendete elemente,gesendete objekte,envoyés,messages envoyés,éléments envoyés,' +
  'enviados,elementos enviados,mensajes enviados,inviati,inviata,posta inviata,elementi inviati,' +
  'itens enviados,mensagens enviadas,e-mails enviados,correio enviado,' +
  'verzonden,verzonden items,verzonden berichten,verzonden e-mail,' +
  '送信済み,送信済みメール,送信済みアイテム,已发送,已发送邮件,寄件備份,已傳送,已寄出,보낸 메일함,보낸편지함,보낸 편지함,' +
  'נשלח,פריטים שנשלחו,المرسلة,العناصر المرسلة,απεσταλμένα,надіслані,elküldött,elküldött elemek,trimise,elemente trimise,' +
  'skickat,skickade,skickade objekt,sendt,sendt post,sendt e-post,sendte elementer,lähetetyt,' +
  'wysłane,elementy wysłane,odeslané,odeslaná pošta,отправленные,отправленные письма,gönderilenler,gönderilmiş öğeler,gönderilmiş postalar').split(','))

const ROOTS = new Set(['[gmail]', '[google mail]', 'inbox'])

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
  const parts = mailboxParts(url).slice(1).map((p) => p.normalize('NFC').toLowerCase())
  const last = parts.at(-1) ?? ''
  if (SKIP.has(last)) return 'skip'
  // the person's own Sent is at the top of its account, or in Gmail's or the inbox's folder. One deeper down is a shared
  // mailbox's, or a folder of the same name: what it holds may be someone else's writing
  return SENT.has(last) && parts.slice(0, -1).every((p) => ROOTS.has(p)) ? 'sent' : 'other'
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
    // a file is named by the row's own number, never the server's: another message can have that one
    const listed = box.listed?.get(m.id)
    if (listed) return listed
    for (const name of [`${m.id}.emlx`, `${m.id}.partial.emlx`]) {
      for (const d of box.shelves) {
        const file = path.join(d, shelfOf(m.id), name)
        if (fs.existsSync(file)) return file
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

interface Meta {id: number; conv: number; url: string; addr: string | null; name: string | null; subj: string | null; ms: number}

/** Messages the Envelope Index lists and has not deleted, only those `where` holds for: a mailbox can hold hundreds of thousands. */
function metas(where: string): Meta[] {
  const rows = sql(envelope(), `
    select m.ROWID id, m.conversation_id conv, mb.url url, a.address addr, a.comment name, s.subject subj,
      coalesce(m.date_received, m.date_sent) d
    from messages m join mailboxes mb on mb.ROWID = m.mailbox
      left join addresses a on a.ROWID = m.sender left join subjects s on s.ROWID = m.subject
    where m.deleted = 0 and coalesce(m.date_received, m.date_sent) > 0 and ${where}`)
  return rows.map((r) => ({id: Number(r.id), conv: Number(r.conv), url: String(r.url), addr: r.addr ? String(r.addr).toLowerCase() : null,
    name: r.name ? String(r.name) : null, subj: r.subj ? String(r.subj) : null, ms: Number(r.d) * 1000}))
}

interface Box {id: number; url: string; kind: ReturnType<typeof mailboxKind>}
const mailboxes = (): Box[] => sql(envelope(), 'select ROWID id, url from mailboxes')
  .map((r) => ({id: Number(r.id), url: String(r.url), kind: mailboxKind(String(r.url))}))

/**
 * The accounts Mail has mailboxes for, as macOS keeps them: the first part of a mailbox's url is the account's
 * identifier. An account may leave its name and address to the one above it. Empty when they cannot be read.
 */
export function mailAccounts(boxes: Array<{url: string}> = mailboxes()): Array<{id: string; name: string; address: string}> {
  const db = process.env.HWAI_ACCOUNTS_DB || path.join(os.homedir(), 'Library/Accounts/Accounts4.sqlite')
  const ids = new Set(boxes.map((b) => mailboxParts(b.url)[0]))
  let rows: Array<Record<string, unknown>>
  try {
    if (!fs.existsSync(db)) return []
    rows = sql(db, `select a.ZIDENTIFIER id, a.ZACCOUNTDESCRIPTION name, a.ZUSERNAME user, p.ZACCOUNTDESCRIPTION pname, p.ZUSERNAME puser
      from ZACCOUNT a left join ZACCOUNT p on p.Z_PK = a.ZPARENTACCOUNT`)
  } catch {
    return []
  }
  return rows.filter((r) => ids.has(String(r.id))).map((r) => ({id: String(r.id), name: String(r.name || r.pname || ''),
    address: String([r.user, r.puser].find((u) => String(u ?? '').includes('@')) ?? '').toLowerCase()}))
}

/** What Mail keeps on this Mac outside any account. */
const LOCAL = 'On My Mac'

/** Each account's own part of a mailbox url -> the account, as a person chooses it. */
function accountsByPart(boxes: Box[]): Map<string, FeedAccount> {
  const known = new Map(mailAccounts(boxes).map((a) => [a.id, {id: a.address || a.name || a.id, name: a.name || a.address || a.id}]))
  return new Map(boxes.map((b) => {
    const part = mailboxParts(b.url)[0]
    return [part, known.get(part) ?? (/^local:/i.test(b.url) ? {id: LOCAL, name: LOCAL} : {id: part, name: `Another account (${part.slice(0, 8)})`})]
  }))
}

/** Account id -> the addresses it writes from: its own first, then every other its Sent mailboxes hold (an alias). */
function addressesOf(boxes: Box[]): Map<string, string[]> {
  const of = accountsByPart(boxes)
  const out = new Map<string, Set<string>>([...of.values()].map((a) => [a.id, new Set()]))
  for (const a of mailAccounts(boxes)) if (a.address) out.get(of.get(a.id)!.id)!.add(a.address)
  const box = new Map(boxes.map((b) => [b.id, of.get(mailboxParts(b.url)[0])!.id]))
  for (const r of sql(envelope(), `select distinct m.mailbox box, lower(a.address) addr from messages m join addresses a on a.ROWID = m.sender
    where m.deleted = 0 and a.address like '%@%' and m.mailbox in (${list(boxes.filter((b) => b.kind === 'sent').map((b) => b.id))}) order by addr`)) {
    out.get(box.get(Number(r.box))!)!.add(String(r.addr))
  }
  return new Map([...out].map(([id, s]) => [id, [...s]]))
}

/** The one address of each account that is surely the person's: its own if it has written, else the one that has written most (an
 *  Apple Account's own address often never writes). The others may be a team's. */
function mainAddresses(boxes: Box[], addresses: Map<string, string[]>): Map<string, string> {
  const of = accountsByPart(boxes)
  const account = new Map(boxes.map((b) => [b.id, of.get(mailboxParts(b.url)[0])!.id]))
  const wrote = new Map<string, number>()
  for (const r of sql(envelope(), `select m.mailbox box, lower(a.address) addr, count(*) n from messages m join addresses a on a.ROWID = m.sender
    where m.deleted = 0 and m.mailbox in (${list(boxes.filter((b) => b.kind === 'sent').map((b) => b.id))}) group by 1, 2`)) {
    const k = `${account.get(Number(r.box))}/${r.addr}`
    wrote.set(k, (wrote.get(k) ?? 0) + Number(r.n))
  }
  const own = new Map(mailAccounts(boxes).map((a) => [of.get(a.id)!.id, a.address]))
  return new Map([...addresses].flatMap(([id, all]) => {
    const n = (a: string) => wrote.get(`${id}/${a}`) ?? 0
    const mine = own.get(id)
    const main = mine && n(mine) ? mine : [...all].sort((a, b) => n(b) - n(a))[0]
    return main ? [[id, main] as const] : []
  }))
}

/** What a person chooses among: each account with its address, or followed by its addresses when it has several. */
function accounts(): FeedAccount[] {
  // Mail always has an outbox outside any account: On My Mac is offered only when there is mail in it
  const held = new Set(sql(envelope(), 'select distinct mailbox box from messages where deleted = 0').map((r) => Number(r.box)))
  const boxes = mailboxes().filter((b) => !/^local:/i.test(b.url) || held.has(b.id))
  const addresses = addressesOf(boxes)
  // with nobody it went to on record an address cannot be left out, so none is offered
  const told = !!sentTo()
  const mains = mainAddresses(boxes, addresses)
  return [...new Map([...accountsByPart(boxes).values()].map((a) => [a.id, a])).values()].sort((a, b) => a.name.localeCompare(b.name)).flatMap((a) => {
    const own = addresses.get(a.id)!.map((name) => ({id: `${a.id}/${name}`, name, in: a.id, ...(mains.get(a.id) === name ? {main: true} : {})}))
    if (own.length > 1) return told ? [a, ...own] : [a]
    return [own.length ? {id: a.id, name: a.name.toLowerCase().includes(own[0].name) ? a.name : `${a.name} ${own[0].name}`, sole: own[0].id} : a]
  })
}

/**
 * The mailboxes, those of an account that was not chosen marked to skip. When none of the chosen accounts is on
 * this Mac, nothing is read: reading all of them instead would read what the person left out.
 */
function chosen(boxes: Box[], accounts: string[] | undefined): Box[] {
  if (!accounts) return boxes
  const of = accountsByPart(boxes)
  if (![...of.values()].some((a) => accounts.includes(a.id))) {
    throw new FeedError('None of the mail accounts you chose is in Mail on this Mac: hwai feed:accounts mail shows those that are.', 'not_set_up')
  }
  return boxes.map((b) => accounts.includes(of.get(mailboxParts(b.url)[0])!.id) ? b : {...b, kind: 'skip'})
}

/**
 * A conversation with a message in any other account is that one's too, and is not theirs alone. Mail numbers its
 * conversations itself, on each Mac and again when it rebuilds its index, so the number alone proves nothing: the
 * part's label must also name the subject and the exact time of a message that is in the conversation now.
 */
function heldBy(accounts: string[]): (uri: string, label: string) => boolean | undefined {
  const boxes = mailboxes()
  const of = accountsByPart(boxes)
  const part = (b: Box) => of.get(mailboxParts(b.url)[0])!.id
  const theirs = new Set(boxes.filter((b) => accounts.includes(part(b))).map((b) => b.id))
  const only = new Map<string, boolean>()
  for (const r of sql(envelope(), `select distinct m.conversation_id conv, m.mailbox box from messages m where m.deleted = 0 and ${skipped(boxes)}`)) {
    only.set(String(r.conv), (only.get(String(r.conv)) ?? true) && theirs.has(Number(r.box)))
  }
  // an address: what is hidden once it is left out. One that two accounts write from holds only what lies in its own alone
  const addresses = addressesOf(boxes)
  const open = boxes.filter((b) => b.kind !== 'skip')
  for (const [id, all] of addresses) for (const a of all.filter((x) => accounts.includes(`${id}/${x}`))) {
    const shared = [...addresses].some(([o, xs]) => o !== id && xs.includes(a))
    const own = shared ? open.filter((b) => part(b) === id) : open
    const elsewhere = list(open.filter((b) => !own.includes(b)).map((b) => b.id))
    for (const r of sql(envelope(), `select distinct m.conversation_id conv from messages m where m.conversation_id > 0 and ${onlyTo(own, [a], ownAddresses(boxes))}
      and m.conversation_id not in (select conversation_id from messages where deleted = 0 and conversation_id is not null and mailbox in (${elsewhere}))`)) only.set(String(r.conv), true)
  }
  const convs = new Map([...only].filter(([, yes]) => yes).map(([conv]) => [sourceUri({feed: 'mail', key: `mail:${conv}`}), conv]))
  const labels = new Map<string, Set<string>>()
  return (uri, label) => {
    const conv = convs.get(uri)
    if (conv === undefined) return false
    if (!labels.has(conv)) {
      const ms = metas(`m.conversation_id = ${Number(conv)}`)
      const titles = new Set(ms.map((m) => subjectOf(m.subj ?? '') || 'email'))
      labels.set(conv, new Set(ms.flatMap((m) => [...titles].map((t) => labelOf(t, new Date(m.ms).toISOString())))))
    }
    return labels.get(conv)!.has(label.replace(/\.txt$/, '')) || undefined
  }
}

const list = (ids: number[]) => ids.map(Number).join(',')
const quoted = (ss: Iterable<string>) => [...ss].map((s) => `'${s.replace(/'/g, "''")}'`).join(',')

/** The person's addresses: their accounts', and whatever their Sent mailboxes hold (an alias). */
function ownAddresses(boxes: Box[]): Set<string> {
  const sent = sql(envelope(), `select distinct a.address addr from messages m join addresses a on a.ROWID = m.sender
    where m.deleted = 0 and m.mailbox in (${list(boxes.filter((b) => b.kind === 'sent').map((b) => b.id))})`)
  return new Set([...mailAccounts(boxes).map((a) => a.address), ...sent.map((r) => String(r.addr ?? '').toLowerCase())].filter(Boolean))
}

const skipped = (boxes: Box[]) => `m.mailbox not in (${list(boxes.filter((b) => b.kind === 'skip').map((b) => b.id))})`
const from = (mine: Set<string>) => `m.sender in (select ROWID from addresses where lower(address) in (${quoted(mine)}))`

/** The columns that say who a message was sent to (an earlier Mail names them otherwise), or undefined when Mail does not say. */
function sentTo(): {message: string; address: string} | undefined {
  const cols = new Set(sql(envelope(), "select name from pragma_table_info('recipients')").map((r) => String(r.name)))
  return cols.has('message') && cols.has('address') ? {message: 'message', address: 'address'} :
    cols.has('message_id') && cols.has('address_id') ? {message: 'message_id', address: 'address_id'} : undefined
}

/**
 * A condition: the message is in a conversation, in these mailboxes, sent to or written from these addresses, with
 * nothing in it the person wrote from another of `mine`. Refused when it cannot be told: a guess would read what was left out.
 */
function onlyTo(boxes: Box[], addresses: string[], mine: Set<string>): string {
  const to = sentTo()
  if (!to) throw new FeedError('Mail does not say here who a message was sent to, so one address cannot be left out. Choose whole accounts: ' +
    'hwai feed:accounts mail --add <account>, or --remove <account>.', 'not_set_up')
  const ids = (a: Iterable<string>) => `(select ROWID from addresses where lower(address) in (${quoted(a)}))`
  const here = (m: string) => `${m}.deleted = 0 and ${m}.mailbox in (${list(boxes.map((b) => b.id))})`
  const named = (m: string) => `(${m}.sender in ${ids(addresses)} or ${m}.ROWID in (select ${to.message} from recipients where ${to.address} in ${ids(addresses)}))`
  const convs = `select l.conversation_id from messages l where ${here('l')} and l.conversation_id > 0 and ${named('l')}
    except select w.conversation_id from messages w where ${here('w')} and w.sender in ${ids([...mine].filter((a) => !addresses.includes(a)))}`
  // one Mail put in no conversation stands alone
  return `(${here('m')} and (coalesce(m.conversation_id, 0) in (${convs}) or (coalesce(m.conversation_id, 0) = 0 and ${named('m')})))`
}

/** The addresses of each account chosen: those read, and those left out. An account chosen as a whole names none of them. */
const choice = (boxes: Box[], accounts: string[]) => [...addressesOf(boxes)].filter(([id]) => accounts.includes(id)).map(([id, all]) => {
  const whole = !accounts.some((c) => c.startsWith(`${id}/`))
  return {id, read: all.filter((a) => whole || accounts.includes(`${id}/${a}`)), left: all.filter((a) => !whole && !accounts.includes(`${id}/${a}`))}
})

/** The addresses that count as the person: those read. One left out may be a team's, and its words are not credited to them. */
const theirAddresses = (boxes: Box[], accounts: string[] | undefined) =>
  accounts ? new Set(choice(boxes, accounts).flatMap((c) => c.read)) : ownAddresses(boxes)

/** What may be read of the mailboxes chosen: nothing of an address left out, in whichever account its mail landed. */
function mayRead(boxes: Box[], accounts: string[] | undefined): string {
  const of = accountsByPart(boxes)
  const open = boxes.filter((b) => b.kind !== 'skip')
  const chosen = accounts ? choice(boxes, accounts) : []
  // only what they wrote from an address that is read keeps a conversation: an account left out is no exception
  const read = theirAddresses(boxes, accounts)
  const out = [...new Set(chosen.flatMap((c) => c.left))].filter((a) => !read.has(a))
  // an address two accounts write from, left out of one and read in the other: only the one's mailboxes are without it
  const parts = chosen.map((c) => ({c, both: c.left.filter((a) => read.has(a))})).filter((x) => x.both.length)
    .map(({c, both}) => onlyTo(open.filter((b) => of.get(mailboxParts(b.url)[0])!.id === c.id), both, read))
  return [skipped(boxes), ...[...(out.length ? [onlyTo(open, out, read)] : []), ...parts].map((x) => `not ${x}`)].join(' and ')
}

/** The message in a file, or undefined when it is not on this Mac or cannot be read. */
function open(file: string | undefined) {
  if (!file) return undefined
  try {
    return parseMessage(emlxMessage(fs.readFileSync(file)))
  } catch {
    return undefined
  }
}

/** Messages that match, newest first: the newest are opened first and opening stops at the limit. */
async function searchMail(q: SearchQuery, self: string): Promise<SearchHit[]> {
  // the clock covers reading the index too
  const stopAt = q.budgetMs === undefined ? Infinity : Date.now() + q.budgetMs
  const root = mailRoot()
  const all = mailboxes()
  const boxes = chosen(all, q.accounts)
  const mine = theirAddresses(all, q.accounts)
  const f = q.from?.toLowerCase()
  const date = 'coalesce(m.date_received, m.date_sent)'
  const where = [mayRead(boxes, q.accounts), ...(f === 'me' ? [from(mine)] : []), ...(q.since === undefined ? [] : [`${date} >= ${Math.floor(q.since / 1000)}`]),
    ...(q.until === undefined ? [] : [`${date} <= ${Math.floor(q.until / 1000)}`])]
  const wanted = metas(where.join(' and ')).filter((m) => inRange(q, m.ms) &&
    (!f || f === 'me' || `${m.addr ?? ''} ${m.name ?? ''}`.toLowerCase().includes(f))).sort((a, b) => b.ms - a.ms)
  const fileOf = finder(root)
  const seen = new Set<string>()
  const hits: SearchHit[] = []
  // a message with no file here is tried by its subject, and is not a second hit beside a copy that has one
  const whole = new Set<string>()
  const bare = new Map<SearchHit, string>()
  let unreadable = 0
  for (const m of wanted) {
    if (Date.now() > stopAt) {
      q.cutAt = m.ms
      break
    }
    const p = open(fileOf(m))
    if (!p) unreadable++
    const subject = p?.subject || m.subj || ''
    if (!hasWords(q.words, subject, p?.text ?? '')) continue
    // the same message filed in two mailboxes (Archive and Inbox) is one message
    const same = `${m.addr}|${m.ms}|${subject}`
    const uid = p ? p.messageId || `${m.url}:${m.id}` : same
    if (seen.has(uid)) continue
    seen.add(uid)
    const me = !!m.addr && mine.has(m.addr)
    const who = me ? self : p?.from?.name || m.name || m.addr || 'someone'
    if (!fromMatches(q.from, me, p?.from?.name, p?.from?.address, m.name, m.addr)) continue
    const hit = {feed: 'mail', conversation: {id: String(m.conv), label: subjectOf(subject) || 'email'}, from: who, self: me,
      at: new Date(m.ms).toISOString(), text: p ? shorten(p.text) : `${subject} (not downloaded on this Mac)`}
    if (p) whole.add(same)
    else bare.set(hit, same)
    hits.push(hit)
    if (hits.length >= q.limit) break
  }
  if (unreadable) q.unreadable = unreadable
  return hits.filter((h) => !whole.has(bare.get(h) ?? ''))
}

/** A cursor past this is a time (an earlier version's, or a pull that --limit cut); below it, a message's number. */
const TIME = 1e11
/** How long after it was written a message of the person's may still reach this Mac and be read. */
const LATE = 30 * 86_400_000

/**
 * The person's messages not read yet, by their number in the index: it grows as mail arrives, so one sent from
 * another device is found however old its date. A copy of a message already read (moved, archived, filed twice)
 * is not new. `through` is the time of the newest one read.
 */
function newOwn(opts: ReadOptions, visible: string, mine: Set<string>) {
  const stored = opts.cursor.position
  const through = opts.cursor.imported_through ? Date.parse(opts.cursor.imported_through) : 0
  const since = opts.since ? Date.parse(opts.since) : 0
  const max = (where: string) => Number(sql(envelope(), `select max(m.ROWID) id from messages m where ${where}`)[0]?.id ?? 0)
  // Mail can rebuild its index and number it afresh: a number past every row is then read as a time
  const byTime = stored !== undefined && (stored >= TIME || stored > max('1'))
  const after = byTime ? 0 : stored ?? 0
  const t = stored !== undefined && stored >= TIME ? stored : through
  const floor = Math.max(since, byTime ? t : t - LATE)
  const own = `${visible} and ${from(mine)}`
  let found = metas(`m.ROWID > ${after} and coalesce(m.date_received, m.date_sent) > ${Math.floor(floor / 1000)} and ${own}`)
  if (after && found.length) {
    const sent = 'coalesce(m.date_sent, m.date_received)'
    const key = (r: Record<string, unknown>) => `${String(r.addr).toLowerCase()}|${r.d}|${r.subj}`
    const rows = (where: string) => sql(envelope(), `select m.ROWID id, a.address addr, ${sent} d, s.subject subj from messages m
      join addresses a on a.ROWID = m.sender left join subjects s on s.ROWID = m.subject where ${where}`)
    const now = rows(`m.ROWID in (${list(found.map((m) => m.id))})`)
    const keys = new Map(now.map((r) => [Number(r.id), key(r)]))
    const had = new Set(rows(`m.ROWID <= ${after} and m.deleted = 0 and ${visible} and ${sent} in (${list(now.map((r) => Number(r.d)))})`).map(key))
    found = found.filter((m) => !had.has(keys.get(m.id)!))
  }
  // --apply stops where its plan did: what came since waits for the next pull
  const top = opts.upTo?.position
  if (top !== undefined) found = found.filter((m) => (top >= TIME ? m.ms : m.id) <= top)
  // --limit takes the oldest newer than what was read through; the late ones always come
  const late = found.filter((m) => m.ms <= t)
  const ahead = found.filter((m) => m.ms > t).sort((a, b) => a.ms - b.ms)
  const take = opts.limit === undefined || top !== undefined ? ahead : ahead.slice(0, Math.max(0, opts.limit - late.length))
  const taken = [...late, ...take]
  const boundary = taken.reduce((n, m) => Math.max(n, m.ms), t)
  // cut by --limit, the cursor is the time it got to; else the newest number of theirs there is
  const newest = max(`m.deleted = 0 and ${own}`)
  const position = take.length < ahead.length ? boundary : (byTime ? newest : Math.max(newest, after)) || stored
  return {taken, through: t, boundary, position: top ?? position}
}

export const mail: FeedType = {
  id: 'mail',
  title: 'Apple Mail',
  from: 'Mail on this Mac (Apple Mail)',
  medium: 'email',
  problem,
  accounts,
  heldBy,
  search: searchMail,
  // the address asked for, one of the person's own; in a conversation, the one of theirs it was written from or sent to
  sender(o: Outgoing) {
    const mine = ownAddresses(mailboxes())
    const asked = o.from?.toLowerCase()
    if (asked) {
      if (!mine.has(asked)) throw new Error(`${o.from} is not an address you send from in Mail. Yours: ${[...mine].sort().join(', ')}.`)
      return asked
    }
    if (!o.thread || !/^\d+$/.test(o.thread)) return undefined
    const thread = metas(`m.conversation_id = ${o.thread}`).sort((a, b) => b.ms - a.ms)
    const wrote = thread.find((m) => m.addr && mine.has(m.addr))?.addr
    if (wrote) return wrote
    const to = sentTo()
    if (!to || !thread.length) return undefined
    return sql(envelope(), `select lower(a.address) addr from recipients r join addresses a on a.ROWID = r.${to.address}
      where r.${to.message} in (${thread.map((m) => m.id).join(',')}) order by r.${to.message} desc`).map((r) => String(r.addr)).find((a) => mine.has(a))
  },
  async send(o: Outgoing) {
    let to = o.to
    let subject = o.subject
    if (o.thread) {
      const thread = /^\d+$/.test(o.thread) ? metas(`m.conversation_id = ${o.thread}`).sort((a, b) => b.ms - a.ms) : []
      if (!thread.length) throw new Error(`No conversation ${o.thread} in Mail.`)
      const mine = ownAddresses(mailboxes())
      to ||= thread.find((m) => m.addr && !mine.has(m.addr))?.addr ?? undefined
      const s = thread[0].subj ?? ''
      subject ||= /^re:/i.test(s) ? s : `Re: ${s}`
    }
    if (!to) throw new Error('Say who it goes to (--to), or the conversation it answers (--thread).')
    if (!to.includes('@')) throw new Error(`Mail needs an email address, not "${to}".`)
    osascript(MAIL_SEND, [to, subject ?? '', o.body, o.from ?? ''])
    return to
  },
  async read(opts: ReadOptions): Promise<ReadResult> {
    const root = mailRoot()
    const all = mailboxes()
    if (!ownAddresses(all).size && !all.some((b) => b.kind === 'sent')) {
      throw new FeedError('No Sent mailbox was found in Mail, so your own messages cannot be told apart. Open Mail, check that your ' +
        'account shows a Sent mailbox, then try again.', 'not_set_up')
    }
    const visible = mayRead(chosen(all, opts.accounts), opts.accounts)
    const mine = theirAddresses(all, opts.accounts)
    const own = newOwn(opts, visible, mine)
    const taken = new Map(own.taken.map((m) => [m.id, m]))
    const since = opts.since ? Date.parse(opts.since) : 0
    // only the conversations that will be read are opened
    const convs = list([...new Set(own.taken.map((m) => m.conv))])
    const thread = metas(`${visible} and m.conversation_id in (${convs})
      and coalesce(m.date_received, m.date_sent) > ${Math.floor(since / 1000)}
      and coalesce(m.date_received, m.date_sent) <= ${Math.floor(own.boundary / 1000)}`).filter((m) => m.ms > since).sort((a, b) => a.ms - b.ms)
    const fileOf = finder(root)
    const seen = new Set<string>()
    const items: MailItem[] = []
    let bulk = 0
    let unreadable = 0
    for (const m of thread) {
      const p = open(fileOf(m))
      if (!p) {
        if (taken.has(m.id)) unreadable++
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
      items.push({id: `mail:${shortId(uid)}`, thread: String(m.conv), ms: m.ms, self, late: taken.has(m.id) && m.ms <= own.through,
        sender: p.from?.name || m.name || m.addr || '', address: m.addr ?? '', subject: p.subject || m.subj || '', text: p.text})
    }
    const r = assemble('mail', 'email', items, {...opts, limit: undefined, cursor: {position: own.through || undefined, imported_through: opts.cursor.imported_through}},
      (it) => it.self ? opts.self : speakerLabel(contactName(it.address) ?? (it.sender.includes('@') ? null : it.sender), 'Someone', opts.self))
    const imported_through = own.boundary ? new Date(own.boundary).toISOString() : opts.cursor.imported_through
    return {...r, next: {position: own.position, imported_through}, counts: {...r.counts, bulk, unreadable}}
  },
}
