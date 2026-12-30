/**
 * Checks for the feeds read on a Mac (Mail, Messages, Signal, Notes, Files, sessions), on made-up databases in a
 * temporary HOME. Run by scripts/check.mjs; alone: npm run build && node scripts/check-feeds-mac.mjs
 */
import {execFile, execFileSync} from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

const SQLITE = '/usr/bin/sqlite3'
if (!fs.existsSync(SQLITE)) {
  console.log('skip  Mac feeds: no sqlite3 on this machine')
  process.exit(0)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwai-mac-'))
const at = (...p) => path.join(tmp, ...p)
// every path a feed reads, set before anything is imported
Object.assign(process.env, {HOME: tmp, HWAI_MAIL_DIR: at('Mail'), HWAI_ACCOUNTS_DB: at('Accounts4.sqlite'), HWAI_CHAT_DB: at('chat.db'),
  HWAI_NOTES_DB: at('notes.sqlite'), HWAI_SIGNAL_DIR: at('Signal'), HWAI_SQLCIPHER: at('sqlcipher'),
  HWAI_CLAUDE_PROJECTS: at('claude'), HWAI_CODEX_SESSIONS: at('codex')})
const dist = (f) => import(pathToFileURL(path.resolve(process.env.HWAI_DIST || 'dist', f)).href)

let failed = 0
let ran = 0
function eq(label, actual, expected) {
  ran++
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return
  failed++
  console.error(`FAIL  ${label}\n      expected ${e}\n      got      ${a}`)
}
/** one area's checks: a throw in them is a failure, and the next area still runs */
async function area(name, fn) {
  try {
    await fn()
  } catch (err) {
    eq(`${name}: ran to the end`, err.message, null)
  }
}

const db = (file, text) => execFileSync(SQLITE, [file], {input: text})
const q = (s) => (s === null || s === undefined ? 'null' : `'${String(s).replace(/'/g, "''")}'`)
const T = (iso) => Date.parse(iso)
const DAY = 86_400_000
/** a time some days ago, to the second */
// one reading of the clock for the whole run: two calls a moment apart name the same second
const NOW = Date.now()
const ago = (days, secs = 0) => new Date(Math.floor(NOW / 1000 - days * 86_400 + secs) * 1000).toISOString()
const read = (feed, cursor = {}, o = {}) => feed.read({self: 'Me', cursor, exclude: [], since: ago(365), ...o})
const texts = (r) => r.chunks.flatMap((c) => c.messages.map((m) => m.text))
/** the cursor after a pull, as the feed's record keeps it */
const after = (cursor, r) => ({...cursor, ...r.next})

// ---------- Mail ----------
const root = at('Mail', 'V10')
const BOXES = {INBOX: 1, 'Sent Messages': 2, Junk: 3, Archive: 4}
/** An Envelope Index and its files. A row: {id, box, from, at, subject, body, conv, rid, file: false, sent} */
function mailbox(rows, boxes = BOXES) {
  fs.rmSync(at('Mail'), {recursive: true, force: true})
  fs.mkdirSync(path.join(root, 'MailData'), {recursive: true})
  const people = [...new Set(rows.flatMap((r) => [r.from, ...(r.to ?? [])]))]
  db(path.join(root, 'MailData', 'Envelope Index'), `
    create table messages (ROWID integer primary key, conversation_id int, mailbox int, sender int, subject int, date_received int, date_sent int, remote_id int, deleted int default 0);
    create table mailboxes (ROWID integer primary key, url text);
    create table addresses (ROWID integer primary key, address text, comment text);
    create table subjects (ROWID integer primary key, subject text);
    create table recipients (ROWID integer primary key, message int, address int, type int, position int);
    ${rows.flatMap((r) => (r.to ?? []).map((t) => `insert into recipients (message, address) values (${r.id}, ${people.indexOf(t) + 1});`)).join('')}
    ${Object.entries(boxes).map(([name, id]) => `insert into mailboxes values (${id}, ${q(`imap://acct1/${encodeURIComponent(name)}`)});`).join('')}
    ${people.map((p, i) => `insert into addresses values (${i + 1}, ${q(p)}, ${q(p.split('@')[0])});`).join('')}
    ${rows.map((r) => `insert or ignore into subjects (subject) select ${q(r.subject ?? 'Plans')} where not exists (select 1 from subjects where subject = ${q(r.subject ?? 'Plans')});
      insert into messages values (${r.id}, ${r.conv ?? 1}, ${boxes[r.box]}, ${people.indexOf(r.from) + 1}, (select ROWID from subjects where subject = ${q(r.subject ?? 'Plans')}),
      ${T(r.at) / 1000}, ${T(r.sent ?? r.at) / 1000}, ${r.rid ?? 'null'}, ${r.deleted ? 1 : 0});`).join('\n')}`)
  for (const r of rows.filter((x) => x.file !== false)) {
    const dir = path.join(root, 'acct1', `${r.box}.mbox`, 'Messages')
    fs.mkdirSync(dir, {recursive: true})
    const msg = `From: ${r.from}\r\nSubject: ${r.subject ?? 'Plans'}\r\nMessage-ID: <${r.mid ?? `m${r.id}`}@example.com>\r\n\r\n${r.body}`
    fs.writeFileSync(path.join(dir, `${r.id}.emlx`), `${Buffer.byteLength(msg)}\n${msg}`)
  }
}
const ME = 'ada@example.com'
const BEN = 'ben@example.com'

await area('mail', async () => {
  const {mail, mailAccounts, mailboxKind} = await dist('feeds/mail.js')

  // a row with no file whose server number is another message's
  mailbox([{id: 1, box: 'INBOX', from: BEN, at: ago(5), body: 'zebra', conv: 9, subject: 'Other'},
    {id: 2, box: 'INBOX', from: BEN, at: ago(2), body: '', file: false, rid: 1},
    {id: 3, box: 'Sent Messages', from: ME, at: ago(1), body: 'Fine.'}])
  eq('mail: a message with no file is never given another\'s', (await mail.search({words: ['zebra'], limit: 9}, 'Me')).map((h) => h.conversation.id), ['9'])
  eq('mail: ...nor in a pull', texts(await read(mail)), ['Fine.'])

  // subject from the index when there is no file, and how many there were
  mailbox([{id: 1, box: 'INBOX', from: BEN, at: ago(2), body: '', file: false, subject: 'Invoice 7'}])
  const query = {words: ['invoice'], limit: 9}
  eq('mail search: a message not downloaded is found by its subject, and counted', [(await mail.search(query, 'Me')).map((h) => h.conversation.label), query.unreadable], [['Invoice 7'], 1])

  // other languages
  eq('mail: Sent, trash, junk and drafts in other languages',
    ['Gesendet', 'Gesendete Elemente', 'Enviados', '[Gmail]/Messages envoye\u0301s', 'Papierkorb', 'Corbeille', 'Courrier inde\u0301sirable', 'Entw\u00fcrfe']
      .map((n) => mailboxKind(`imap://a/${n.split('/').map(encodeURIComponent).join('/')}`)), ['sent', 'sent', 'sent', 'sent', 'skip', 'skip', 'skip', 'skip'])

  // the person's addresses from Mail's accounts, when no folder name says
  const odd = {INBOX: 1, Sortie: 2}
  mailbox([{id: 1, box: 'INBOX', from: BEN, at: ago(3), body: 'Lunch?'}, {id: 2, box: 'Sortie', from: ME, at: ago(2), body: 'Yes.'}], odd)
  const problem = await read(mail).catch((e) => e)
  eq('mail: with no Sent mailbox known and no account, a problem a program can read', [problem.reason, /Sent mailbox/.test(problem.message)], ['not_set_up', true])
  db(at('Accounts4.sqlite'), `create table ZACCOUNT (Z_PK integer primary key, ZIDENTIFIER text, ZUSERNAME text, ZACCOUNTDESCRIPTION text, ZPARENTACCOUNT int);
    insert into ZACCOUNT values (1, 'parent', 'Ada@Example.com', 'Work', null), (2, 'acct1', null, null, 1), (3, 'calendar', 'other@example.com', 'x', null);`)
  eq('mail: the accounts Mail has mailboxes for, named by the one above them', mailAccounts(), [{id: 'acct1', name: 'Work', address: ME}])
  eq('mail: their addresses tell their messages apart', texts(await read(mail)), ['Lunch?', 'Yes.'])
  // which accounts are read
  eq('mail: its accounts, as a person chooses them', mail.accounts(), [{id: ME, name: `Work ${ME}`, sole: `${ME}/${ME}`}])
  eq('mail: the account chosen is read, and searched', [texts(await read(mail, {}, {accounts: [ME]})), (await mail.search({words: ['yes'], limit: 9, accounts: [ME]}, 'Me')).length], [['Lunch?', 'Yes.'], 1])
  const none = {accounts: ['gone@example.com']}
  eq('mail: with none of those chosen here, nothing is read, never all', [await read(mail, {}, none).then(texts, (e) => e.reason),
    await mail.search({words: ['yes'], limit: 9, ...none}, 'Me').then((h) => h.length, (e) => e.reason)], ['not_set_up', 'not_set_up'])
  const second = db.length && at('Mail/V10/MailData/Envelope Index')
  if (fs.existsSync(second)) {
    db(second, `update mailboxes set url = replace(url, 'acct1', 'acct2') where url like '%INBOX%'`)
    db(at('Accounts4.sqlite'), "insert into ZACCOUNT values (4, 'acct2', 'home@example.com', 'Home', null)")
    eq('mail: a second account', mail.accounts().map((a) => a.id), ['home@example.com', ME])
    db(second, "insert into mailboxes values (90, 'local://mac/Outbox')")
    eq('mail: On My Mac with no mail in it is not offered', mail.accounts().map((a) => a.id), ['home@example.com', ME])
    db(second, 'update messages set mailbox = 90 where ROWID = 1')
    eq('mail: ...and is once it holds some', mail.accounts().map((a) => a.id).includes('On My Mac'), true)
    db(second, `update messages set mailbox = ${odd.INBOX} where ROWID = 1; delete from mailboxes where ROWID = 90`)
    eq('mail: a conversation two accounts hold belongs to neither alone', [mail.heldBy([ME])('mail://1', 'x'), mail.heldBy([ME, 'home@example.com'])('mail://1', 'x')], [false, undefined])
    const [sentPart] = (await read(mail)).chunks
    const held = mail.heldBy([ME, 'home@example.com'])
    const when = sentPart.messages.at(-1).at
    eq('mail: a part is theirs by its number, its subject and its exact time together',
      [held('mail://1', `Plans to ${when}.txt`), held('mail://1', `Holidays to ${when}.txt`), held('mail://1', 'Plans to 2020-01-01T00:00:00.000Z.txt'), held('mail://2', `Plans to ${when}.txt`)], [true, undefined, undefined, false])
    eq('mail: the one left out is not read', texts(await read(mail, {}, {accounts: [ME]})), ['Yes.'])
  }
  // an account that writes from two addresses
  const HELP = 'help@example.com'
  const HELP_ID = `${ME}/${HELP}`
  const rows = [
    {id: 1, box: 'INBOX', from: BEN, to: [HELP], at: ago(9), body: 'It broke', conv: 1}, {id: 2, box: 'Sent Messages', from: HELP, to: [BEN], at: ago(8), body: 'Fixed', conv: 1},
    {id: 3, box: 'INBOX', from: BEN, to: [ME], at: ago(7), body: 'Lunch?', conv: 2}, {id: 4, box: 'Sent Messages', from: ME, to: [BEN], at: ago(6), body: 'Yes.', conv: 2},
    {id: 5, box: 'INBOX', from: BEN, to: [HELP], at: ago(5), body: 'Are you there?', conv: 3}, {id: 6, box: 'Sent Messages', from: ME, to: [BEN], at: ago(4), body: 'I am.', conv: 3},
    {id: 7, box: 'INBOX', from: BEN, to: ['list@example.com'], at: ago(3), body: 'To the list', conv: 4}, {id: 8, box: 'INBOX', from: BEN, to: [HELP], at: ago(2), body: 'Broken again', conv: 5}]
  mailbox(rows)
  fs.rmSync(at('Accounts4.sqlite'))
  db(at('Accounts4.sqlite'), `create table ZACCOUNT (Z_PK integer primary key, ZIDENTIFIER text, ZUSERNAME text, ZACCOUNTDESCRIPTION text, ZPARENTACCOUNT int);
    insert into ZACCOUNT values (1, 'acct1', '${ME}', 'Work', null);`)
  eq('mail: an account that writes from several addresses is followed by them, its own first', mail.accounts(),
    [{id: ME, name: 'Work'}, {id: `${ME}/${ME}`, name: ME, in: ME, main: true}, {id: HELP_ID, name: HELP, in: ME}])
  // --from: one of their own, and in a conversation the address of theirs it was sent to
  eq('mail: a reply goes from the address of theirs in the conversation, a new message from the one asked for, else Mail chooses',
    [mail.sender({body: 'x', thread: '3'}), mail.sender({body: 'x', thread: '5'}), mail.sender({body: 'x', to: BEN, from: HELP.toUpperCase()}), mail.sender({body: 'x', to: BEN})], [ME, HELP, HELP, undefined])
  let notMine; try { mail.sender({body: 'x', to: BEN, from: 'ceo@example.com'}) } catch (e) { notMine = e.message }
  eq('mail: an address that is not theirs is refused, and theirs are named', /not an address you send from/.test(notMine) && notMine.includes(HELP), true)
  // the account's own address never writes: the one that writes most is the person's
  const mains = () => mail.accounts().filter((a) => a.main).map((a) => a.name)
  const OTHER = 'ada.b@example.com'
  mailbox([...rows.map((r) => r.from === ME ? {...r, from: OTHER} : r), {id: 9, box: 'Sent Messages', from: OTHER, to: [BEN], at: ago(1), body: 'More', conv: 6}])
  eq('mail: the address that is surely theirs is the one that writes most, when the account\'s own never does', mains(), [OTHER])
  mailbox([...rows, ...[9, 10, 11].map((id) => ({id, box: 'Sent Messages', from: HELP, to: [BEN], at: ago(1), body: 'Fixed', conv: id}))])
  eq('mail: ...and its own as soon as it does, however much another writes', mains(), [ME])
  mailbox(rows)
  const only = {accounts: [ME, `${ME}/${ME}`]}
  // a teammate writes from the address left out, in a conversation they are both in
  mailbox([...rows, {id: 9, box: 'INBOX', from: HELP, to: [BEN, ME], at: ago(4.5), body: 'I will handle it', conv: 3}])
  const whose = async (o) => (await read(mail, {}, o)).chunks.flatMap((c) => c.messages).filter((m) => ['I am.', 'I will handle it'].includes(m.text)).map((m) => [m.self, m.who === 'Me'])
  eq('mail: what an address left out wrote is not credited to the person, in a pull', [await whose(only), await whose({accounts: [ME]})], [[[false, false], [true, true]], [[true, true], [true, true]]])
  const said = async (o) => (await mail.search({words: ['handle'], limit: 9, ...o}, 'Me')).map((h) => [h.self, h.from === 'Me'])
  eq('mail: ...nor in a search, nor from them', [await said(only), await said({...only, from: 'me'}), await said({accounts: [ME], from: 'me'})], [[[false, false]], [], [[true, true]]])
  mailbox(rows)
  const upTo = after({}, await read(mail, {}, only))
  mailbox([...rows, {id: 9, box: 'Sent Messages', from: HELP, to: [BEN, ME], at: ago(1), body: 'I will handle it', conv: 3}])
  eq('mail: ...and brings nothing new by itself', [texts(await read(mail, upTo, only)), texts(await read(mail, upTo, {accounts: [ME]})).includes('I will handle it')], [[], true])
  mailbox(rows)
  const found = async (o) => (await mail.search({words: [], limit: 9, ...o}, 'Me')).map((h) => h.conversation.id).filter((x, i, a) => a.indexOf(x) === i).sort()
  eq('mail: chosen as a whole, all its addresses are read', texts(await read(mail, {}, {accounts: [ME]})).length, 6)
  eq('mail: a conversation of an address left out is not read, but one answered from another is', texts(await read(mail, {}, only)), ['Lunch?', 'Yes.', 'Are you there?', 'I am.'])
  eq('mail: ...nor searched; what names none of the addresses still is', [await found(only), await found({accounts: [ME]})], [['2', '3', '4'], ['1', '2', '3', '4', '5']])
  eq('mail: none of the addresses chosen is here: nothing of the account is theirs to read', texts(await read(mail, {}, {accounts: [ME, `${ME}/gone@example.com`]})), [])
  // the next pull goes on from there, and a choice made since is read from then on
  const cur = after({}, await read(mail, {}, only))
  mailbox([...rows, {id: 9, box: 'Sent Messages', from: HELP, to: [BEN], at: ago(1), body: 'Mended', conv: 5}])
  eq('mail: written from the one left out: nothing new', [texts(await read(mail, cur, only)), texts(await read(mail, cur, {accounts: [ME]})).includes('Mended')], [[], true])
  const label = (r, conv) => r.chunks.find((x) => x.messages.some((m) => m.text === conv)).messages.at(-1).at
  const full = await read(mail, {}, {accounts: [ME]})
  const part = (id, conv) => mail.heldBy([id])(`mail://${conv[0]}`, `Plans to ${label(full, conv[1])}.txt`)
  eq('mail: the texts of an address are those of its conversations alone', [part(HELP_ID, [1, 'Fixed']), part(HELP_ID, [2, 'Yes.']), part(HELP_ID, [3, 'I am.']), part(ME, [1, 'Fixed'])], [true, false, false, true])
  // an earlier Mail's names for who a message went to, and an index without them
  const index = path.join(root, 'MailData', 'Envelope Index')
  db(index, 'alter table recipients rename column message to message_id; alter table recipients rename column address to address_id;')
  eq('mail: the same in an index laid out as earlier', await found(only), ['2', '3', '4'])
  db(index, 'alter table recipients rename column message_id to other;')
  eq('mail: with nobody it went to on record, an address left out is refused, never guessed', [await read(mail, {}, only).then(texts, (e) => [e.reason, /whole accounts/.test(e.message)]), await found(only).catch((e) => e.reason)], [['not_set_up', true], 'not_set_up'])
  eq('mail: ...no address is offered, and whole accounts are read', [mail.accounts(), texts(await read(mail, {}, {accounts: [ME]})).length], [[{id: ME, name: 'Work'}], 8])

  // mail to the address left out that landed in another account that is read
  const HOME = 'home@example.com'
  const two = [...rows, {id: 20, box: 'Archive', from: BEN, to: [HELP], at: ago(12), body: 'Forwarded to home', conv: 20}, {id: 21, box: 'Home sent', from: HOME, to: [BEN], at: ago(11), body: 'From home', conv: 21},
    {id: 22, box: 'Archive', from: BEN, to: [HELP, HOME], at: ago(11), body: 'To both', conv: 22}, {id: 23, box: 'Home sent', from: HOME, to: [BEN], at: ago(10), body: 'Answered from home', conv: 22},
    {id: 24, box: 'Archive', from: BEN, to: [HELP], at: ago(10), body: 'In no conversation', conv: 0}, {id: 25, box: 'Archive', from: BEN, to: [HOME], at: ago(10), body: 'For home', conv: 0}]
  const lay = (all) => {
    mailbox(all, {...BOXES, 'Home sent': 5})
    db(index, `update mailboxes set url = 'imap://acct2/' || case ROWID when 4 then 'INBOX' else 'Sent%20Messages' end where ROWID in (4, 5)`)
    fs.mkdirSync(path.join(root, 'acct2'), {recursive: true})
    fs.renameSync(path.join(root, 'acct1', 'Archive.mbox'), path.join(root, 'acct2', 'INBOX.mbox'))
    fs.renameSync(path.join(root, 'acct1', 'Home sent.mbox'), path.join(root, 'acct2', 'Sent Messages.mbox'))
  }
  lay(two)
  db(at('Accounts4.sqlite'), `insert into ZACCOUNT values (2, 'acct2', '${HOME}', 'Home', null);`)
  const both = {accounts: [ME, `${ME}/${ME}`, HOME, `${HOME}/${HOME}`]}
  const of = async (o) => { const t = JSON.stringify(await mail.search({words: [], limit: 99, ...o}, 'Me')); return ['Forwarded to home', 'From home', 'To both', 'In no conversation', 'For home', 'It broke', 'Lunch?'].filter((x) => t.includes(x)) }
  eq('mail: mail to an address left out is hidden in every account, but not what was answered from another address', await of(both), ['From home', 'To both', 'For home', 'Lunch?'])
  lay([...two, {id: 40, box: 'INBOX', from: BEN, to: [HELP], at: ago(9), body: 'Kept out', conv: 40}, {id: 41, box: 'INBOX', from: HOME, to: [HELP], at: ago(8), body: 'From the account left out', conv: 40}])
  const kept = async (o) => JSON.stringify(await mail.search({words: [], limit: 99, ...o}, 'Me')).includes('Kept out')
  eq('mail: an answer from an account left out keeps nothing readable', [await kept(only), await kept(both)], [false, true])
  lay(two)
  eq('mail: with it ticked again, all of it is there', (await of({accounts: [ME, HOME]})).length, 7)
  eq('mail: the texts of an address count what landed in another account', [mail.heldBy([HELP_ID])('mail://20', 'x'), mail.heldBy([HELP_ID])('mail://22', 'x'), mail.heldBy([HELP_ID])('mail://1', 'x')], [undefined, false, undefined])
  // an address both accounts write from, left out of one of them only
  lay([...two, {id: 30, box: 'Home sent', from: HELP, to: [BEN], at: ago(9), body: 'Helped from home', conv: 30}])
  const shared = {accounts: [ME, `${ME}/${ME}`, HOME, `${HOME}/${HOME}`, `${HOME}/${HELP}`]}
  eq('mail: an address read in one account and left out of another is hidden in the other only', await of(shared), ['Forwarded to home', 'From home', 'To both', 'In no conversation', 'For home', 'Lunch?'])

  fs.rmSync(at('Accounts4.sqlite'))
  db(at('Accounts4.sqlite'), 'create table ZACCOUNT (Z_PK integer primary key);')
  eq('mail: accounts laid out otherwise are none', mailAccounts(), [])
  fs.rmSync(at('Accounts4.sqlite'))

  if (process.platform === 'darwin') {
    fs.chmodSync(at('Mail'), 0o000)
    eq('mail: a folder macOS keeps from this app asks for access, not "not on this Mac"', /Full Disk Access/.test(mail.problem() ?? ''), true)
    fs.chmodSync(at('Mail'), 0o700)
  }

  // the cursor is the order of arrival
  const first = [{id: 1, box: 'INBOX', from: BEN, at: ago(9), body: 'Q one', conv: 1}, {id: 2, box: 'Sent Messages', from: ME, at: ago(8), body: 'A one', conv: 1}]
  mailbox(first)
  const r1 = await read(mail)
  eq('mail: the cursor is the newest number of their own', [texts(r1), r1.next.position, r1.next.imported_through], [['Q one', 'A one'], 2, ago(8)])
  const late = {id: 3, box: 'Sent Messages', from: ME, at: ago(10), body: 'From the phone', conv: 2}
  const lost = {id: 4, box: 'Sent Messages', from: ME, at: ago(7), body: '', file: false, conv: 3}
  // the same message as 2, filed again: a new row, not a new message
  const copy = {...first[1], id: 5, box: 'Archive'}
  mailbox([...first, late, lost, copy])
  const r2 = await read(mail, r1.next)
  eq('mail: what reaches the Mac late is read; a copy is not; one with no file is counted', [texts(r2), r2.counts.unreadable, r2.next.position], [['From the phone'], 1, 5])
  eq('mail: then nothing is new', [texts(await read(mail, r2.next)), (await read(mail, r2.next)).next], [[], r2.next])

  // a cursor of an earlier version is a time
  mailbox([...first, {id: 3, box: 'Sent Messages', from: ME, at: ago(2), body: 'Newer', conv: 2}])
  const old = {position: T(ago(8)), imported_through: ago(8)}
  const up = await read(mail, old)
  eq('mail: an earlier cursor reads only what is newer, and becomes a number', [texts(up), up.next.position], [['Newer'], 3])
  mailbox(first)
  const idle = await read(mail, old)
  eq('mail: ...also with nothing new', [texts(idle), idle.next], [[], {position: 2, imported_through: ago(8)}])
  const rebuilt = await read(mail, {position: 900, imported_through: ago(8)})
  eq('mail: an index numbered afresh is read by time', [texts(rebuilt), rebuilt.next.position], [[], 2])

  // --limit, when arrival is not the order of time
  mailbox([{id: 1, box: 'Sent Messages', from: ME, at: ago(2), body: 'newest', conv: 1}, {id: 2, box: 'Sent Messages', from: ME, at: ago(100), body: 'oldest', conv: 2},
    {id: 3, box: 'Sent Messages', from: ME, at: ago(50), body: 'middle', conv: 3}])
  const seen = []
  let cursor = {}
  for (let i = 0; i < 4; i++) {
    const r = await read(mail, cursor, {limit: 1})
    seen.push(...texts(r))
    cursor = after(cursor, r)
  }
  eq('mail: --limit takes the oldest first and loses none', [seen, cursor.position], [['oldest', 'middle', 'newest'], 3])
})

// ---------- Messages and Signal ----------
/** rows: [id, chat, me, iso, text] */
function chatDb(rows) {
  fs.rmSync(at('chat.db'), {force: true})
  db(at('chat.db'), `
    create table message (ROWID integer primary key, text text, attributedBody blob, is_from_me int, date int, handle_id int, associated_message_type int default 0, item_type int default 0);
    create table chat (ROWID integer primary key, chat_identifier text, display_name text, style int);
    create table handle (ROWID integer primary key, id text);
    create table chat_message_join (chat_id int, message_id int);
    create index cmj on chat_message_join (message_id);
    insert into handle values (1, '+15550100');
    insert into chat values (1, '+15550100', '', 45), (2, '+15550101', '', 45);
    ${rows.map(([id, chat, me, iso, text]) => `insert into message values (${id}, ${q(text)}, null, ${me}, ${(T(iso) / 1000 - 978307200) * 1e9}, 1, 0, 0);
      insert into chat_message_join values (${chat}, ${id});`).join('\n')}`)
}
function signalDb(rows) {
  fs.mkdirSync(at('Signal', 'sql'), {recursive: true})
  fs.rmSync(at('Signal', 'sql', 'db.sqlite'), {force: true})
  db(at('Signal', 'sql', 'db.sqlite'), `
    create table conversations (id text, type text, name text, profileFullName text, e164 text, serviceId text, groupId text);
    create table messages (conversationId text, type text, body text, sent_at int, sourceServiceId text, isViewOnce int);
    insert into conversations values ('1', 'private', 'Ben', null, '+15550100', null, null), ('2', 'private', 'Cy', null, '+15550101', null, null);
    ${rows.map(([id, chat, me, iso, text]) => `insert into messages (rowid, conversationId, type, body, sent_at) values (${id}, '${chat}', '${me ? 'outgoing' : 'incoming'}', ${q(text)}, ${T(iso)});`).join('\n')}`)
}
// a sqlcipher with nothing sealed: the key is dropped and sqlite reads the file
fs.writeFileSync(at('sqlcipher'), `#!/bin/sh\ngrep -v '^PRAGMA key' | ${SQLITE} -readonly "$2"\n`, {mode: 0o755})
fs.mkdirSync(at('.headwaters'), {recursive: true})
fs.writeFileSync(at('.headwaters', 'signal.json'), JSON.stringify({key: 'a'.repeat(64)}))

for (const [name, make, load] of [['Messages', chatDb, async () => (await dist('feeds/apple.js')).imessage], ['Signal', signalDb, async () => (await dist('feeds/signal.js')).signal]]) {
  await area(name, async () => {
    const feed = await load()
    const asked = [1, 1, 0, ago(3), 'Coming Friday?']
    const other = [2, 2, 1, ago(3, 60), 'Unrelated']
    make([asked, other])
    const r1 = await read(feed)
    eq(`${name}: a question waits for its answer`, [texts(r1), r1.next.position], [['Unrelated'], 2])
    const yes = [3, 1, 1, ago(3, 420), 'Yes, I will']
    const thanks = [4, 1, 0, ago(3, 430), 'Great']
    make([asked, other, yes, thanks])
    const r2 = await read(feed, after({}, r1))
    eq(`${name}: and goes with it, and with what they said since`, [texts(r2), r2.next.position], [['Coming Friday?', 'Yes, I will', 'Great'], 3])
    const bye = [5, 1, 1, ago(2), 'See you']
    make([asked, other, yes, thanks, bye])
    const r3 = await read(feed, after(after({}, r1), r2))
    eq(`${name}: what they said last comes again with the answer to it, nothing else does`, texts(r3), ['Great', 'See you'])
    eq(`${name}: --limit reaches their own message`, texts(await read(feed, {}, {limit: 1})), ['Unrelated'])
    make([asked, other, yes])
    eq(`${name}: an earlier version's cursor is not looked behind`, texts(await read(feed, {position: 2})), ['Yes, I will'])
    make([asked, other, [3, 1, 1, ago(900), 'from years ago']])
    eq(`${name}: the window holds after the first pull`, texts(await read(feed, {position: 2, from: 0})), [])
  })
}

await area('Messages pages', async () => {
  const {imessage} = await dist('feeds/apple.js')
  chatDb([[1, 1, 1, ago(3), 'first']])
  db(at('chat.db'), `with recursive n(i) as (select 2 union all select i + 1 from n where i < 45000)
    insert into message select i, 'x', null, 1, ${(T(ago(2)) / 1000 - 978307200) * 1e9}, 1, 0, 0 from n;
    insert into chat_message_join select 1, ROWID from message where ROWID > 1;`)
  const r = await read(imessage)
  eq('Messages: a long history is read a page at a time, whole', [r.counts.read, r.next.position], [45_000, 45_000])
})

await area('Signal search', async () => {
  const {signal} = await dist('feeds/signal.js')
  const newest = ago(100)
  signalDb([[1, 1, 0, ago(200), 'déjà vu']])
  db(at('Signal', 'sql', 'db.sqlite'), `with recursive n(i) as (select 2 union all select i + 1 from n where i < 7000)
    insert into messages (rowid, conversationId, type, body, sent_at) select i, '1', 'incoming', 'filler', ${T(newest)} from n;`)
  eq('Signal search: past the newest five thousand', (await signal.search({words: ['déjà'], limit: 9}, 'Me')).length, 1)
  const cut = {words: ['déjà'], limit: 9, budgetMs: -1}
  eq('Signal search: out of time, it says how far back it looked', [(await signal.search(cut, 'Me')).length, cut.cutAt], [0, T(newest)])
})

// ---------- errors ----------
await area('errors', async () => {
  const {notes} = await dist('feeds/apple.js')
  const {signal} = await dist('feeds/signal.js')
  fs.writeFileSync(at('notes.sqlite'), '')
  const empty = await read(notes).catch((e) => e)
  db(at('notes.sqlite'), 'create table ZICCLOUDSYNCINGOBJECT (x); create table ZICNOTEDATA (x);')
  const other = await read(notes).catch((e) => e)
  eq('errors: an empty store and another layout say so, without the query',
    [empty.reason, other.reason, /select|ZIC|sqlite3/i.test(empty.message + other.message)], ['not_set_up', 'schema', false])
  signalDb([])
  fs.writeFileSync(at('Signal', 'sql', 'db.sqlite'), 'sealed with another key, and long enough to be no database at all'.repeat(40))
  const key = await read(signal).catch((e) => e)
  eq('errors: a changed Signal key', [key.reason, /feed:connect signal/.test(key.message), /sqlcipher|Command failed/.test(key.message)], ['key_changed', true, false])
})

// ---------- Notes ----------
await area('Notes', async () => {
  const {notes} = await dist('feeds/apple.js')
  const {gzipSync} = await import('node:zlib')
  const field = (n, b) => Buffer.concat([Buffer.from([n * 8 + 2, b.length]), b])
  const data = gzipSync(field(2, field(3, field(2, Buffer.from('Buy flour'))))).toString('hex')
  const mod = T(ago(3)) / 1000 - 978307200 + 0.1234567
  fs.rmSync(at('notes.sqlite'), {force: true})
  db(at('notes.sqlite'), `create table ZICCLOUDSYNCINGOBJECT (Z_PK integer primary key, ZIDENTIFIER text, ZTITLE1 text, ZMODIFICATIONDATE1 real, ZNOTEDATA int,
      ZFOLDER int, ZMARKEDFORDELETION int, ZISPASSWORDPROTECTED int, ZSERVERSHAREDATA blob, ZFOLDERTYPE int);
    create table ZICNOTEDATA (Z_PK integer primary key, ZDATA blob);
    insert into ZICNOTEDATA values (1, X'${data}');
    insert into ZICCLOUDSYNCINGOBJECT (Z_PK, ZIDENTIFIER, ZTITLE1, ZMODIFICATIONDATE1, ZNOTEDATA) values (1, 'u1', 'List', ${mod}, 1);`)
  const r1 = await read(notes)
  const r2 = await read(notes, after({}, r1))
  eq('Notes: the newest note is sent once', [texts(r1), texts(r2), r2.next], [['Buy flour'], [], r1.next])
  eq('Notes: nor again for an earlier version\'s cursor', texts(await read(notes, {imported_through: r1.next.imported_through})), [])
})

// ---------- Files ----------
await area('Files', async () => {
  const F = await dist('feeds/files.js')
  const docs = at('docs')
  fs.mkdirSync(docs)
  const long = (w) => `${w} `.repeat(30).trim()
  const plan = path.join(docs, 'plan.md')
  fs.writeFileSync(plan, long('alpha'))
  const opts = (cursor) => ({self: 'Me', cursor, exclude: [], paths: [docs], key: 'st_1'})
  const a = await F.readFiles(opts({}))
  fs.appendFileSync(plan, `\n\n${long('beta')}`)
  // a second read at the same cursor, while the first is being sent
  await F.readFiles(opts({}))
  const c = await F.readFiles(opts(a.next))
  eq('files: a paragraph written while a pull is in flight is sent by the next', texts(c), [long('beta')])
  const d = await F.readFiles(opts(c.next))
  const e = await F.readFiles(opts(d.next))
  eq('files: with nothing changed the cursor stays', [texts(d), d.next, e.next], [[], c.next, c.next])

  // what an earlier version kept: a generation as the cursor
  const kept = at('.headwaters', 'files', 'st_1.json')
  const m = JSON.parse(fs.readFileSync(kept, 'utf8'))
  for (const v of Object.values(m.files)) { delete v.size; delete v.mtime }
  fs.writeFileSync(kept, JSON.stringify({generation: 3, files: m.files}))
  eq('files: an earlier version\'s cursor reads nothing again', texts(await F.readFiles(opts({position: 3}))), [])

  // too large to hold: not opened
  const big = path.join(docs, 'big.csv')
  fs.writeFileSync(big, '')
  fs.truncateSync(big, 101 * 1024 * 1024)
  const g = await F.readFiles(opts(c.next))
  eq('files: a very large file is counted, not read', [g.counts.unreadable, g.versions.length], [1, 0])
  eq('files: a hash read in pieces is the file\'s', F.hashOf(plan), (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(plan)).digest('hex'))
})

// ---------- sessions ----------
await area('sessions', async () => {
  const {sessions} = await dist('feeds/sessions.js')
  fs.mkdirSync(at('claude', 'p'), {recursive: true})
  const line = (content, timestamp) => JSON.stringify({type: 'user', timestamp, message: {content}})
  const t = ago(1)
  fs.writeFileSync(at('claude', 'p', 's.jsonl'), [line('first', ago(2)), line('second', t), line('third', t)].join('\n'))
  const r1 = await read(sessions, {}, {limit: 2})
  const r2 = await read(sessions, r1.next, {limit: 2})
  eq('sessions: a limit never stops between two turns of one moment', [...texts(r1), ...texts(r2)], ['first', 'second', 'third'])
  eq('sessions: one agent on this machine, one account', sessions.accounts(), [{id: 'claude', name: 'Claude Code'}])

  // what stands where a person's words go, and is not theirs
  const turn = (content, more = {}) => JSON.stringify({type: 'user', timestamp: ago(1), message: {content}, ...more})
  fs.writeFileSync(at('claude', 'p', 's.jsonl'), [
    turn('This session is being continued from a previous conversation. Summary: a lot'), turn('A summary in other words', {isCompactSummary: true}),
    turn([{type: 'text', text: '[Request interrupted by user]'}]), turn('<teammate-message from="x">do it</teammate-message>'),
    turn('Sent by an app', {origin: {kind: 'plugin', name: 'x'}}), turn([{type: 'tool_result', content: 'ok'}, {type: 'text', text: 'and a note'}]),
    turn([{type: 'image', source: {}}, {type: 'text', text: 'Make the button wider'}]), turn('Rename the map page', {origin: {kind: 'human'}}),
    turn('[3rdI unblock] I want to discuss "the lease is signed".\n===\nask for a longer lease'), turn('[3rdI unblock] Nothing added.\n===')].join('\n'))
  eq('sessions: only what the person typed', texts(await read(sessions)), ['Make the button wider', 'Rename the map page', 'ask for a longer lease'])

  fs.mkdirSync(at('codex'), {recursive: true})
  fs.writeFileSync(at('codex', 'r.jsonl'), JSON.stringify({type: 'response_item', timestamp: ago(1), payload: {type: 'message', role: 'user', content: [{type: 'input_text', text: 'said to Codex'}]}}))
  eq('sessions: two agents', sessions.accounts().map((x) => x.id), ['claude', 'codex'])
  eq('sessions: an agent left out is not read', [texts(await read(sessions, {}, {accounts: ['codex']})), texts(await read(sessions, {}, {accounts: ['claude']})).length, texts(await read(sessions)).length], [['said to Codex'], 3, 4])
})

// after Signal's: the registry loads every feed, and Signal finds its sqlcipher as it loads
await area('choosing accounts', async () => {
  const {choose, isRead} = await dist('feeds/registry.js')
  const tree = [{id: 'w', name: 'Work'}, {id: 'w/a', name: 'a', in: 'w'}, {id: 'w/b', name: 'b', in: 'w'}, {id: 'h', name: 'Home', sole: 'h/h'}]
  const reading = (c) => tree.filter((x) => isRead(tree, c, x.id)).map((x) => x.id).join(' ')
  eq('choosing: one address off, then on again', [choose(tree, undefined, [], ['w/b']), choose(tree, ['w'], [], ['w/b']), choose(tree, ['w', 'w/a'], ['w/b'])], [['w', 'w/a', 'h', 'h/h'], ['w', 'w/a'], ['w', 'w/a', 'w/b']])
  eq('choosing: the account goes with its last address, and comes back whole or with one', [choose(tree, ['w', 'w/a', 'h'], [], ['w/a']), choose(tree, ['h', 'h/h'], ['w']), choose(tree, ['h', 'h/h'], ['w/b'])], [['h', 'h/h'], ['h', 'h/h', 'w', 'w/a', 'w/b'], ['h', 'h/h', 'w', 'w/b']])
  eq('choosing: an account named with some of its addresses is those', [choose(tree, [], ['w', 'w/a', 'h']), choose(tree, ['w', 'w/a', 'h', 'h/h'], [], ['w'])], [['w', 'w/a', 'h', 'h/h'], ['h', 'h/h']])
  eq('choosing: what each choice reads', [reading(undefined), reading(['w']), reading(['w', 'w/b']), reading(['h']), reading(['w/a'])], ['w w/a w/b h', 'w w/a w/b', 'w w/b', 'h', ''])
  eq('choosing: an account taken back whole forgets an address that is gone', choose([{id: 'w', name: 'Work'}], ['w', 'w/gone'], ['w']), ['w'])
  const later = [...tree.slice(0, 3), {id: 'h', name: 'Home'}, {id: 'h/h', name: 'h', in: 'h'}, {id: 'h/new', name: 'new', in: 'h'}]
  eq('choosing: a second address found later is not read by itself', [isRead(later, ['h', 'h/h'], 'h/h'), isRead(later, ['h', 'h/h'], 'h/new')], [true, false])
})

// a connector's accounts come from the harness that holds it, so this one runs anywhere
await area('feed:accounts, calendars', async () => {
  const id = 'connector:claude_ai_Google_Calendar'
  let value = {feed: id}
  let asked = 0
  const srv = http.createServer((req, res) => {
    let body = ''
    asked++
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      const send = (x) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)) }
      if (req.method === 'PATCH') { value = JSON.parse(body).value ?? value; return send({ok: true}) }
      if (req.url.startsWith('/v1/faces/')) return send({alias: 'me', name: 'Ada', state: 'fs_1'})
      return send({data: [{key: 'the Google Calendar connector feed is up to date', type: 'premise', status: 'verified', ttl_seconds: 86400, value}]})
    })
  })
  await new Promise((ok) => { srv.listen(0, '127.0.0.1', ok) })
  const run = (given, ...args) => new Promise((ok) => {
    const p = execFile(process.execPath, [path.resolve('bin/run.js'), 'feed:accounts', id, '--json', '--token', 't', '--base-url', `http://127.0.0.1:${srv.address().port}`, ...(given ? ['--given', '-'] : []), ...args],
      {env: process.env}, (_e, out, err) => { try { ok(JSON.parse(out)) } catch { ok(String(out + err)) } })
    p.stdin.end(given ? JSON.stringify(given) : '')
  })
  const list = [{tool: 'list_calendars', args: {}, result: {calendars: [{id: 'ada@x.com', summary: 'Ada'}, {id: 'bakery@x.com', summary: 'Bakery'}, {id: 'en.uk#holiday@group.v.calendar.google.com', summary: 'Holidays'}]}}]
  const seen = (r) => r.accounts?.map((a) => [a.name, a.read]) ?? r
  eq('calendars: first the call to make, before anything is asked of the server', [(await run()).calls, asked], [[{tool: 'list_calendars', args: {}}], 0])
  eq('calendars: every one is read until one is left out; those Google keeps are not offered', seen(await run(list)), [['Ada', true], ['Bakery', true]])
  eq('calendars: one left out by its name', [seen(await run(list, '--remove', 'Bakery')), value.accounts], [[['Ada', true], ['Bakery', false]], ['ada@x.com']])
  eq('calendars: the last one stays', /at least one account/.test(JSON.stringify(await run(list, '--remove', 'Ada'))), true)
  eq('calendars: chosen again', [seen(await run(list, '--add', 'bakery@x.com')), value.accounts], [[['Ada', true], ['Bakery', true]], ['ada@x.com', 'bakery@x.com']])
  srv.close()
})

// the command itself refuses a Mac's feed off a Mac, so it is run on one only (heldBy is checked above everywhere)
if (process.platform === 'darwin') await area('feed:accounts', async () => {
  const D = ago(2)
  mailbox([{id: 1, box: 'Sent Messages', from: ME, at: ago(3), body: 'One', conv: 7}, {id: 2, box: 'Archive', from: ME, at: D, body: 'Two', conv: 8}])
  db(path.join(root, 'MailData', 'Envelope Index'), "update mailboxes set url = replace(url, 'acct1', 'acct2') where url like '%Archive%'")
  db(at('Accounts4.sqlite'), `create table ZACCOUNT (Z_PK integer primary key, ZIDENTIFIER text, ZUSERNAME text, ZACCOUNTDESCRIPTION text, ZPARENTACCOUNT int);
    insert into ZACCOUNT values (1, 'acct1', '${ME}', 'Work', null), (2, 'acct2', 'home@example.com', 'Home', null);`)
  let value = {feed: 'mail'}
  const gone = []
  const iso = (d) => new Date(T(d)).toISOString()
  const docs = [{document_id: 'd7', source_uri: 'mail://7/0001', label: `Plans to ${iso(ago(3))}.txt`}, {document_id: 'd8', source_uri: 'mail://8/0001', label: `Plans to ${iso(D)}.txt`},
    {document_id: 'other', source_uri: 'notes://8/0001', label: `Plans to ${iso(D)}.txt`},
    // Mail gave the number 8 to another conversation since: another subject, or another time
    {document_id: 'subject', source_uri: 'mail://8/0003', label: `Holidays to ${iso(D)}.txt`}, {document_id: 'time', source_uri: 'mail://8/0004', label: `Plans to ${iso(ago(9))}.txt`}]
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      const send = (x) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)) }
      const url = decodeURIComponent(req.url)
      if (req.method === 'DELETE') { gone.push(url); return send({}) }
      if (req.method === 'PATCH') { value = JSON.parse(body).value ?? value; return send({ok: true}) }
      if (url.startsWith('/v1/faces/')) return send({alias: 'me', name: 'Ada', state: 'fs_1'})
      if (url.startsWith('/v1/compile/documents')) return send({data: docs, has_more: false})
      if (url.startsWith('/v1/compile/threads')) return send({data: [{thread_id: 't8', source_uri: 'mail://8/0002', label: `Plans to ${iso(D)}.txt`}], has_more: false})
      return send({data: [{key: 'the Apple Mail feed is up to date', type: 'premise', status: 'verified', ttl_seconds: 86400, value}]})
    })
  })
  await new Promise((ok) => { srv.listen(0, '127.0.0.1', ok) })
  const run = (...args) => new Promise((ok) => {
    execFile(process.execPath, [path.resolve('bin/run.js'), 'feed:accounts', 'mail', '--json', '--token', 't', '--base-url', `http://127.0.0.1:${srv.address().port}`, ...args],
      {env: process.env}, (_e, out, err) => { try { ok(JSON.parse(out)) } catch { ok(String(out + err)) } })
  })
  const seen = (r) => r.accounts?.map((a) => [a.id, a.read, a.texts ?? null]) ?? r
  eq('feed:accounts: every account is read until one is left out', seen(await run()), [['home@example.com', true, null], [ME, true, null]])
  eq('feed:accounts: the texts of one still read are not deleted', [/still read/.test(JSON.stringify(await run('--forget', 'Home home@example.com'))), gone], [true, []])
  eq('feed:accounts: one left out, and what it had brought', [seen(await run('--remove', 'home@example.com', '--texts')), value.accounts, gone], [[['home@example.com', false, 2], [ME, true, null]], [ME, `${ME}/${ME}`], []])
  eq('feed:accounts: the last one stays', /at least one account/.test(JSON.stringify(await run('--remove', ME))), true)
  const f = await run('--forget', 'home@example.com')
  eq('feed:accounts: --forget deletes only its own texts, and keeps what it cannot be sure of', [f.forgot, f.unsure, gone.sort()], [2, 2, ['/v1/compile/documents/d8', '/v1/compile/threads/t8']])
  srv.close()
})

// the command itself, against a stand-in server: what holds a feed up is said, and holds up nothing else
if (process.platform === 'darwin') await area('feed:pull', async () => {
  const MAIL = 'the Apple Mail feed is up to date', SESSIONS = 'the Agent sessions feed is up to date'
  mailbox([{id: 1, box: 'Sent Messages', from: ME, at: ago(3), conv: 1, subject: 'Fwd: Brochure', body: 'Begin forwarded message:\n\nFrom: x\nSubject: y\n\nstuff'},
    {id: 2, box: 'Sent Messages', from: ME, at: ago(2), conv: 2, subject: 'Tuesday', body: 'Sure, Tuesday works for me.'}])
  const premise = (key, value, more = {}) => ({type: 'premise', key, status: 'verified', ttl_seconds: 86_400, value, ...more})
  let state = {[MAIL]: premise(MAIL, {feed: 'mail', window: '365d'})}
  let refuse = () => undefined
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname)
      const send = (x, status = 200) => { res.writeHead(status, {'content-type': 'application/json'}); res.end(JSON.stringify(x)) }
      const no = refuse(req.method, p)
      if (no) return send({object: 'state.reply', error: no[1], text: no[1]}, no[0])
      if (p === '/v1/faces/me') return send({alias: 'me', name: 'Ada', state: 'fs_1'})
      if (p === '/v1/faces/other') return send({alias: 'other', name: 'Other', state: 'fs_2'})
      if (p.startsWith('/v1/faces/')) return send({detail: 'no face'}, 404)
      if (p === '/v1/states/fs_2/items') return send({data: []})
      if (p === '/v1/states/fs_1/items' && req.method === 'GET') {
        const key = u.searchParams.get('key')
        return send({data: key ? (state[key] ? [state[key]] : []) : Object.values(state)})
      }
      const m = /^\/v1\/states\/fs_1\/items\/(.+)$/.exec(p)
      if (m && req.method === 'PATCH') { const b = JSON.parse(body); state[m[1]] = {...(state[m[1]] ?? premise(m[1])), ...(b.value ? {value: b.value} : {})}; return send({object: 'state.reply'}) }
      if (p.startsWith('/v1/compile/')) return send([])
      return send({object: 'state.reply'})
    })
  })
  await new Promise((ok) => { srv.listen(0, '127.0.0.1', ok) })
  const run = (...args) => new Promise((ok) => {
    execFile(process.execPath, [path.resolve('bin/run.js'), ...args, '--json', '--token', 't', '--base-url', `http://127.0.0.1:${srv.address().port}`], {env: process.env}, (_e, out) => { try { ok(JSON.parse(out)) } catch { ok(String(out)) } })
  })
  const plan = await run('feed:pull', 'mail', '--plan')
  const file = at('mail-answers.json')
  fs.writeFileSync(file, JSON.stringify({plan: plan.plan, batches: plan.batches.map((b) => ({route: {routes: b.extract.map((x) => ({key: x.key, style: false, compile: false, state: false, why: 'w'}))}, separate: {changes: []}}))}))
  // the forward has no words of the person's: it is their message, and no item of the plan
  const done = (await run('feed:pull', 'mail', '--apply', file)).feeds?.[0]
  eq('mail: a forward with no words of its own does not make the plan stale', [done?.ok, done?.error ?? null, state[MAIL].value.position], [true, null, 2])

  const until = {verified_until: new Date(Date.now() + 3_600_000).toISOString()}
  state = {[MAIL]: premise(MAIL, {feed: 'mail', window: '365d', position: 2, imported_through: ago(2)}, until)}
  const held = `Not written: "${MAIL}" is tasked to feed:mail@studio until 10:42, and this write is by feed:mail@laptop`
  refuse = (method, p) => method === 'PATCH' && p.endsWith(MAIL) ? [409, held] : undefined
  const idle = (await run('feed:pull', 'mail')).feeds?.[0]
  eq('an idle feed another computer is reading is still idle', [idle?.ok, idle?.idle, idle?.renewed], [true, true, false])
  const off = (await run('feed:disable', 'mail')).error
  eq('a setting changed while the feed is read: said in plain words, with a reason', [off?.message, off?.reason], ['Not now: another pull is running on this feed until 10:42. Try again after it.', 'held'])

  state = {[MAIL]: premise(MAIL, {feed: 'mail', window: '365d'}), [SESSIONS]: premise(SESSIONS, {feed: 'sessions', window: '365d', disabled: true})}
  refuse = (method, p) => p.endsWith('/task') ? [409, 'Not tasked: "all feeds up to date" is tasked to claude-7f3 until 11:15'] : undefined
  const all = (await run('feed:pull', '--all', '--stage', '--model', 'x')).feeds
  eq('every feed answers for itself, and who holds one is said', all?.map((f) => [f.feed, f.ok, f.reason, f.summary]).sort(), [
    ['mail', false, 'held', 'Apple Mail: claude-7f3 is working on this until 11:15. Try again after it.'],
    ['sessions', true, 'disabled', 'Agent sessions is disabled on me, so it was not pulled: hwai feed:enable sessions --face me']])
  refuse = (method, p) => p.endsWith('/task') ? [422, 'ttl_seconds is too long'] : undefined
  const bad = (await run('feed:pull', 'mail', '--stage', '--model', 'x')).feeds?.[0]
  eq('a refusal that is not a pull is not called one', [bad?.ok, bad?.error, bad?.reason ?? null], [false, 'ttl_seconds is too long', null])

  refuse = () => undefined
  const asked = async (face) => { const r = await run('feed:search', 'mail', 'Tuesday', '--face', face); return r.error ? r.error.reason ?? r.error.message : r.matches?.length }
  eq('a search for a face without the feed looks in no account', [await asked('me'), await asked('other')], [1, 'not_connected'])
  srv.close()
})

fs.rmSync(tmp, {recursive: true, force: true})
console.log(`${ran - failed}/${ran} Mac feed checks passed`)
if (failed > 0) process.exit(1)
