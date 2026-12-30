/**
 * The shared pull and the feeds read online: nothing sent twice, nothing lost, and failures a caller can
 * branch on. Made-up data, a temp HOME, and no network: `fetch` is replaced, or the server is on localhost.
 */
import {execFile} from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

const ROOT = process.env.HWAI_CHECK_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = (p) => import(pathToFileURL(path.join(ROOT, 'dist', p)).href)
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hwai-pull-'))
process.env.HOME = home

let failed = 0
let ran = 0
function eq(label, actual, expected) {
  ran++
  if (JSON.stringify(actual) === JSON.stringify(expected)) return
  failed++
  console.log(`FAIL ${label}\n  got      ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`)
}
/** One group of checks: a crash is a failure of that group, not of the run. */
async function group(name, fn) {
  const real = {fetch: globalThis.fetch, setTimeout: globalThis.setTimeout}
  // backoffs take no time here
  globalThis.setTimeout = (f, _ms, ...a) => real.setTimeout(f, 0, ...a)
  try {
    await fn()
  } catch (err) {
    eq(`${name}: ran`, String(err?.stack ?? err), '')
  } finally {
    Object.assign(globalThis, real)
  }
}
const said = (p) => p.then(() => ({message: 'no error'}), (e) => e)
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...headers}})

// ---------- Google and Microsoft, made up ----------
const b64 = (t) => Buffer.from(t).toString('base64url')
const T = (d) => Date.parse(`2026-12-${d}T10:00:00Z`)
const mail = (id, thread, day, sent, words = `words of ${id}`) => ({id, threadId: thread, internalDate: String(T(day)), labelIds: [sent ? 'SENT' : 'INBOX'],
  raw: b64(`From: ${sent ? 'Ada <ada@example.com>' : 'Ben <ben@example.com>'}\r\nSubject: Plan\r\nContent-Type: text/plain\r\n\r\n${words}`)})

/** A Gmail that holds `mails`; `part(id, n)` may answer one of a batch with an error, `on(url, init)` anything. */
function google(mails, {part = () => undefined, on = () => undefined} = {}) {
  const calls = []
  const seen = new Map()
  globalThis.fetch = async (url, init = {}) => {
    url = String(url)
    calls.push(`${init.method ?? 'GET'} ${url}`)
    const own = on(url, init, calls)
    if (own) return own
    if (url.includes('/token')) return json({access_token: 'tok'})
    if (url.includes('/batch/')) {
      const paths = [...String(init.body).matchAll(/^GET (\S+)/gm)].map((m) => m[1])
      const parts = paths.map((p, n) => {
        const [, kind, id] = /\/(threads|messages)\/(\w+)/.exec(p)
        const times = (seen.get(id) ?? 0) + 1
        seen.set(id, times)
        const reply = part(id, times) ?? (kind === 'threads' ? {messages: mails.filter((m) => m.threadId === id).map(({raw: _r, ...m}) => m)} : mails.find((m) => m.id === id))
        return `--resp\r\nContent-Type: application/http\r\nContent-ID: <response-i${n}>\r\n\r\nHTTP/1.1 200 OK\r\n\r\n${JSON.stringify(reply)}\r\n`
      })
      return new Response(`${parts.join('')}--resp--`, {headers: {'content-type': 'multipart/mixed; boundary=resp'}})
    }
    return json({messages: mails.filter((m) => m.labelIds.includes('SENT')).map(({id, threadId}) => ({id, threadId}))})
  }
  return calls
}

const headwaters = path.join(home, '.headwaters')
fs.mkdirSync(headwaters, {recursive: true})
fs.writeFileSync(path.join(headwaters, 'gmail.json'), JSON.stringify({refresh_token: 'r'}))
fs.writeFileSync(path.join(headwaters, 'outlook.json'), JSON.stringify({refresh_token: 'r', scope: 'Mail.Send'}))
const read = {self: 'Ada', cursor: {}, exclude: []}

await group('a send is never repeated', async () => {
  const {gmail} = await dist('feeds/gmail.js')
  const {outlook} = await dist('feeds/outlook.js')
  const o = {to: 'ben@example.com', body: 'hi'}
  for (const status of [500, 503, 429]) {
    const calls = google([], {on: (url) => (url.endsWith('/messages/send') ? json({error: {message: 'no'}}, status) : undefined)})
    const err = await said(gmail.send(o))
    eq(`gmail send answered ${status}: sent once`, calls.filter((c) => c.endsWith('/messages/send')).length, 1)
    eq(`gmail send answered ${status}: says whether it may have gone`, /may have been sent/.test(err.message), status >= 500)
  }
  let calls = google([], {on: (url) => { if (url.endsWith('/drafts/send')) throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}}); return undefined }})
  let err = await said(gmail.sendDraft('d1'))
  eq('gmail draft send, connection dropped: once, may have gone', [calls.filter((c) => c.endsWith('/drafts/send')).length, /may have been sent/.test(err.message), err.reason], [1, true, 'network'])
  let drafts = 0
  calls = google([], {on: (url) => (url.endsWith('/drafts') ? (drafts++ ? json({id: 'd'}) : json({error: {message: 'slow'}}, 429)) : undefined)})
  eq('gmail draft told to wait: made again', [await gmail.draft(o), drafts], ['gmail-draft:d', 2])
  calls = google([], {on: (url) => (url.endsWith('/drafts') ? json({error: {message: 'broke'}}, 503) : undefined)})
  await said(gmail.draft(o))
  eq('gmail draft answered 503: not made twice', calls.filter((c) => c.endsWith('/drafts')).length, 1)

  calls = google([], {on: (url, init) => {
    if (url.includes('/token')) return undefined
    if (url.endsWith('/send')) return json({}, 504)
    return init.method === 'POST' ? json({id: 'm1'}) : json({})
  }})
  err = await said(outlook.send(o))
  eq('outlook send answered 504: one draft, one send, may have gone',
    [calls.filter((c) => c.endsWith('/me/messages')).length, calls.filter((c) => c.endsWith('/send')).length, /may have been sent/.test(err.message)], [1, 1, true])
})

await group('gmail loses nothing', async () => {
  const {gmail} = await dist('feeds/gmail.js')
  const mails = [mail('a', 't1', '01', true), mail('b', 't2', '02', true)]
  const limit = {error: {code: 403, errors: [{reason: 'userRateLimitExceeded'}]}}
  google(mails, {part: (id, n) => (id === 'a' && n < 3 ? limit : undefined)})
  let r = await gmail.read(read)
  eq('a message refused for the rate is asked again', r.chunks.flatMap((c) => c.messages.map((m) => m.id)).sort(), ['gmail:a', 'gmail:b'])
  google(mails, {part: (id) => (id === 'a' ? limit : undefined)})
  let err = await said(gmail.read(read))
  eq('one that stays refused fails the read, so no cursor passes it', [/did not hand over/.test(err.message), err.reason], [true, 'rate_limited'])
  google(mails, {part: (id) => (id === 'a' ? {error: {code: 404}} : undefined)})
  r = await gmail.read(read)
  eq('only one that is gone is left out', r.chunks.flatMap((c) => c.messages.map((m) => m.id)), ['gmail:b'])

  let tokens = 0
  google(mails, {on: (url, init) => {
    if (url.includes('/token')) return json({access_token: `tok${++tokens}`})
    return init.headers.authorization === 'Bearer tok1' && url.includes('/batch/') ? json({}, 401) : undefined
  }})
  r = await gmail.read(read)
  eq('a token that ran out mid-read is renewed, not a lost sign-in', [r.chunks.length, tokens], [2, 2])
  google(mails, {on: (url) => (url.includes('/token') ? undefined : json({}, 401))})
  err = await said(gmail.read(read))
  eq('refused with a fresh token too: sign in again', [/feed:connect gmail/.test(err.message), err.reason], [true, 'auth'])
  let drops = 1
  google(mails, {on: (url) => { if (url.includes('/batch/') && drops-- > 0) throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}}); return undefined }})
  eq('one dropped connection does not end a read', (await gmail.read(read)).chunks.length, 2)

  // an --apply reads the same again after another message is sent
  google(mails)
  const plan = await gmail.read(read)
  google([...mails, mail('c', 't1', '03', true)])
  const apply = await gmail.read({...read, limit: plan.counts.read, upTo: plan.next})
  eq('apply reads what the plan read, not the newer mail', [apply.chunks, apply.next], [plan.chunks, plan.next])

  const many = Array.from({length: 60}, (_, i) => mail(`s${i}`, `t${i}`, '01', true, 'seed order'))
  google(many)
  const q = {words: ['seed'], limit: 100, budgetMs: -1}
  eq('search out of time: says how far back it looked', [(await gmail.search(q, 'Ada')).length, q.cutAt !== undefined], [25, true])
})

await group('outlook reads the same again', async () => {
  const {outlook} = await dist('feeds/outlook.js')
  const m = (id, conv, day, me) => ({id, conversationId: conv, sentDateTime: new Date(T(day)).toISOString(), subject: 'Plan',
    from: {emailAddress: {address: me ? 'ada@example.com' : 'ben@example.com'}}, uniqueBody: {content: id}})
  const serve = (all, sent) => {
    globalThis.fetch = async (url) => {
      url = decodeURIComponent(String(url)).replace(/\+/g, ' ')
      if (url.includes('/token')) return json({access_token: 'tok'})
      if (url.includes('/me?')) return json({mail: 'ada@example.com'})
      if (url.includes('sentitems')) return json({value: sent})
      return json({value: all.filter((x) => url.includes(`'${x.conversationId}'`))})
    }
  }
  // one of the person's own was moved out of Sent: it is in the conversation, not in the sent list
  const all = [m('a', 'c1', '01', true), m('moved', 'c1', '02', true), m('b', 'c1', '03', true)]
  const sent = [all[0], all[2]]
  serve(all, sent)
  const plan = await outlook.read(read)
  serve([...all, m('new', 'c1', '04', true)], [...sent, m('new', 'c1', '04', true)])
  const apply = await outlook.read({...read, limit: plan.counts.read, upTo: plan.next})
  eq('outlook: apply reads what the plan read', [apply.chunks, apply.next], [plan.chunks, plan.next])
})

await group('a connector read asks the same calls on --apply', async () => {
  const {asker, readerOf} = await dist('feeds/connectors.js')
  const calls = (now) => {
    try {
      readerOf('claude_ai_Google_Calendar').read(asker([{tool: 'list_calendars', args: {}, result: {calendars: [{id: 'ada'}]}}]), {...read, since: '2026-01-01T00:00:00Z', now})
    } catch (err) {
      return err.calls
    }
  }
  eq('the calendar looks ahead from the time of the plan, not of the day it is applied', calls(T('01'))[0].args.endTime, '2027-12-01T00:00:00')
})

// ---------- Headwaters, made up ----------
const {HwClient} = await dist('client.js')

async function server(answer) {
  const calls = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      calls.push({method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body})
      const send = (status, b, type = 'application/json') => { res.writeHead(status, {'content-type': type}); res.end(typeof b === 'string' ? b : JSON.stringify(b)) }
      answer({req, res, u, body, send, calls})
    })
  })
  await new Promise((r) => srv.listen(0, r))
  return {calls, srv, base: `http://127.0.0.1:${srv.address().port}`}
}

await group('the client', async () => {
  let mode = 'cut'
  let n = 0
  const s = await server(({req, res, send}) => {
    n++
    if (mode === 'cut' && n === 1) {
      res.writeHead(200, {'content-type': 'application/json', 'content-length': '20'})
      res.write('{"ok"')
      return setImmediate(() => req.socket.destroy())
    }
    if (mode === '503' && n < 3) return send(503, '<html>busy</html>', 'text/html')
    if (mode === 'down') return send(503, '<html>busy</html>', 'text/html')
    if (mode === 'broke') return send(500, 'Internal Server Error', 'text/plain')
    if (mode === 'portal') return send(200, '<html>Sign in to the wifi</html>', 'text/html')
    send(200, {ok: true})
  })
  const client = new HwClient(s.base, undefined, 'sk-check')
  const run = async (m, fn) => { mode = m; n = 0; const r = await fn().then((x) => x, (e) => e); return [r, n] }
  try {
    eq('a body cut off: a read is asked again', await run('cut', () => client.get('/v1/x')), [{ok: true}, 2])
    let [err, count] = await run('cut', () => client.post('/v1/x', {body: {}}))
    eq('a body cut off on a write: said, never sent again', [/Could not reach/.test(err.message), err.reason, count], [true, 'network', 1])
    eq('502, 503, 504 on a read: asked again', await run('503', () => client.get('/v1/x')), [{ok: true}, 3])
    ;[err, count] = await run('down', () => client.get('/v1/x'))
    eq('still down: says so, not a wrong address', [/temporarily unavailable/.test(err.message), count], [true, 3])
    ;[err, count] = await run('broke', () => client.get('/v1/x'))
    eq('a plain 500: ours, not a wrong address, asked once', [/temporarily unavailable \(HTTP 500\)/.test(err.message), count], [true, 1])
    eq('a write is not repeated on 503', (await run('down', () => client.post('/v1/x', {body: {}})))[1], 1)
    ;[err] = await run('portal', () => client.get('/v1/x'))
    eq('a sign-in page is named', [/Something other than Headwaters answered/.test(err.message), err.reason], [true, 'network'])
    const limits = []
    const real = globalThis.fetch
    globalThis.fetch = (url, init) => { limits.push(!!init.signal); return real(url, init) }
    mode = 'ok'
    await client.watch('/v1/x')
    await client.get('/v1/x')
    eq('a watch has no time limit, a read has one', limits, [false, true])
  } finally {
    s.srv.close()
  }
})

// ---------- a whole pull, of made-up agent sessions ----------
const KEY = 'the Agent sessions feed is up to date'
const REFLECTS = 'the state reflects the feeds'
const projects = path.join(home, 'claude', 'p')
fs.mkdirSync(projects, {recursive: true})
fs.mkdirSync(path.join(home, 'codex'))
const session = (name, ...lines) => fs.writeFileSync(path.join(projects, `${name}.jsonl`),
  lines.map(([text, day]) => JSON.stringify({type: 'user', message: {content: text}, timestamp: `2026-12-${day}T09:00:00Z`, cwd: '/work/garden'})).join('\n') + '\n')
for (let i = 0; i < 30; i++) session(`s${String(i).padStart(2, '0')}`, [`I will water bed ${i} every morning until the seedlings hold.`, '10'])

/** The state, the face's parts and a model, kept in memory. `fail(req)` may answer a request with a status. */
async function faces(key = KEY) {
  const f = {premise: {type: 'premise', key, status: 'verified', value: {feed: 'sessions', window: '365d', imported_through: '2026-12-01T00:00:00Z'}, ttl_seconds: 86_400},
    messages: [], parts: [], made: [], fail: () => undefined, onUpload: () => {}, word: 'water', evidence: (keys) => keys}
  const s = await server(({req, u, body, send}) => {
    const no = f.fail(req.method, u, body)
    if (no) return send(no, {detail: 'not now'})
    const p = u.pathname
    if (p === '/v1/faces/me') return send(200, {alias: 'me', name: 'Ada', state: 'st1'})
    if (p === '/v1/user/preferences') return send(200, {})
    if (p === '/v1/states/st1/items' && req.method === 'GET') {
      const asked = u.searchParams.get('key')
      return send(200, {data: asked === key ? [f.premise] : asked === REFLECTS ? f.messages.map((content) => ({type: 'message', content: [{type: 'input_text', text: content}]})) : []})
    }
    if (p === '/v1/states/st1/items' && req.method === 'POST') {
      const b = JSON.parse(body)
      for (const item of b.items ?? [b]) if (item.type === 'message') f.messages.push(item.content)
      return send(200, {})
    }
    if (p === `/v1/states/st1/items/${encodeURIComponent(key)}`) {
      const b = JSON.parse(body)
      if (b.value) f.premise.value = b.value
      if ('ttl_seconds' in b) f.premise.ttl_seconds = b.ttl_seconds
      return send(200, {})
    }
    if (p === '/v1/responses') {
      const b = JSON.parse(body)
      const keys = [...b.input.matchAll(/^### (\S+)/gm)].map((m) => m[1])
      if (b.instructions.startsWith('You sort')) return send(200, {output_text: JSON.stringify({routes: keys.map((key) => ({key, style: false, compile: true, state: true, why: 'w'}))})})
      if (b.instructions.startsWith('You prepare')) return send(200, {output_text: '{"changes":[]}'})
      return send(200, {output_text: JSON.stringify({evidence: f.evidence(keys).map((k) => ({kind: 'promise', text: `${f.word} ${k}`, sources: [k]}))})})
    }
    const list = /^\/v1\/compile\/(documents|threads)$/.exec(p)
    if (list) return send(200, f.parts.filter((x) => x.kind === list[1]))
    if (p === '/v1/faces/me/upload') {
      f.onUpload()
      const uri = u.searchParams.get('source_uri')
      if (f.parts.some((x) => x.source_uri === uri)) return send(409, {detail: {code: 'source_uri_exists', message: 'taken'}})
      const id = `d${f.parts.length}`
      f.parts.push({kind: 'documents', document_id: id, source_uri: uri, label: /filename="([^"]*)"/.exec(body)[1], content: 'x', synced: false, prepare_status: null, compilable: true})
      return send(200, {document_id: id})
    }
    const make = /^\/v1\/compile\/documents\/(\w+)\/make$/.exec(p)
    if (make) {
      f.made.push(make[1])
      f.parts.find((x) => x.document_id === make[1]).prepare_status = 'queued'
      return send(202, {status: 'queued'})
    }
    send(200, {})
  })
  Object.assign(f, s)
  f.count = (method, re) => f.calls.filter((c) => c.method === method && re.test(c.path)).length
  f.env = {...process.env, HOME: home, HEADWATERS_BASE_URL: f.base, HEADWATERS_API_KEY: 'sk-check', HEADWATERS_TOKEN: '',
    HWAI_CLAUDE_PROJECTS: path.join(home, 'claude'), HWAI_CODEX_SESSIONS: path.join(home, 'codex')}
  f.run = (args) => new Promise((r) => {
    const child = execFile(process.execPath, [path.join(ROOT, 'bin/run.js'), ...args], {env: f.env}, (err, stdout, stderr) => {
      let out
      try { out = JSON.parse(stdout) } catch { out = undefined }
      r({code: err ? err.code : 0, stdout, stderr, out, feed: out?.feeds?.[0]})
    })
    child.stdin.end()
  })
  f.pull = (...args) => f.run(['feed:pull', 'sessions', ...args, '--json'])
  return f
}
const evidenceIn = (f) => f.messages.filter((m) => m.startsWith('{'))
const lockFiles = () => { try { return fs.readdirSync(path.join(headwaters, 'locks')) } catch { return [] } }

await group('lookups and evidence', async () => {
  const f = await faces()
  try {
    // the finish never lands: everything before it was written
    f.fail = (method, u) => (method === 'PATCH' && u.pathname.includes(encodeURIComponent(KEY)) ? 500 : undefined)
    let r = await f.pull('--stage')
    eq('lookups: the parts are listed once, not per conversation', f.count('GET', /^\/v1\/compile\//), 2)
    eq('evidence: in requests of 20', f.calls.filter((c) => c.method === 'POST' && c.body.startsWith('{"items"')).map((c) => JSON.parse(c.body).items.length), [20, 10])
    eq('a failed pull: says why in a stable word', [r.code, r.feed?.ok, r.feed?.reason], [1, false, 'upstream'])
    f.fail = () => undefined
    f.word = 'tend'  // the model words it differently the second time
    r = await f.pull('--stage')
    eq('run again: the evidence is not written twice, nothing uploaded twice', [r.code, evidenceIn(f).length, f.parts.length], [0, 30, 30])
    eq('run again: the cursor moved', f.premise.value.imported_through, '2026-12-10T09:00:00Z')

    // one request of the two fails, and the same answers are applied again
    f.messages = []
    f.parts = []
    f.premise.value = {feed: 'sessions', window: '365d'}
    const plan = (await f.run(['feed:pull', 'sessions', '--plan', '--json'])).out
    const answers = {plan: plan.plan, batches: plan.batches.map((b) => ({route: {routes: b.extract.map((x) => ({key: x.key, compile: true, state: true}))}, separate: {changes: []},
      extract: {evidence: b.extract.map((x) => ({kind: 'fact', text: x.key, sources: [x.key]}))}}))}
    const file = path.join(home, 'answers.json')
    fs.writeFileSync(file, JSON.stringify(answers))
    let writes = 0
    f.fail = (method, u, body) => (method === 'POST' && body.startsWith('{"items"') && writes++ === 1 ? 500 : undefined)
    r = await f.pull('--apply', file, '--stage')
    eq('apply stopped partway', [r.code, evidenceIn(f).length], [1, 20])
    f.fail = () => undefined
    r = await f.pull('--apply', file, '--stage')
    eq('the same --apply again: each line once, each part once', [r.code, evidenceIn(f).length, new Set(evidenceIn(f)).size, f.parts.length], [0, 30, 30, 30])
    r = await f.pull('--apply', file, '--stage')
    eq('and once more: refused as stale', [r.feed?.error, r.feed?.reason, evidenceIn(f).length], ['stale', 'stale', 30])

    f.premise.value = {feed: 'sessions', window: '365d'}
    f.fail = (method, u) => (u.pathname === '/v1/compile/threads' ? 500 : undefined)
    const before = f.count('POST', /upload/)
    r = await f.pull('--stage')
    eq('a list that fails stops the pull before anything is sent', [r.code, f.count('POST', /upload/) - before], [1, 0])
  } finally {
    f.srv.close()
  }
})

await group('compile, settings and the lease', async () => {
  const f = await faces()
  try {
    // the first start of a compile fails: the part is there, never made
    let first = true
    f.fail = (method, u) => (u.pathname.endsWith('/make') && first ? !(first = false) && 500 : undefined)
    let r = await f.pull('--compile')
    eq('a compile that failed to start stops the pull', [r.code, f.parts.length, f.made.length], [1, 1, 0])
    f.parts.push({kind: 'documents', document_id: 'other', source_uri: 'sessions://claude/other/0001', synced: false, prepare_status: 'failed'})
    r = await f.pull('--compile')
    eq('the next pull starts it, and each part once', [r.code, f.parts.length, f.made.length, new Set(f.made).size], [0, 31, 30, 30])

    // disabled while the pull ran
    f.premise.value = {feed: 'sessions', window: '365d'}
    f.parts = []
    f.onUpload = () => { f.premise.value = {...f.premise.value, disabled: true, every: 900}; f.premise.ttl_seconds = null }
    r = await f.pull('--stage')
    eq('what was set during the pull stays', [r.code, f.premise.value.disabled, f.premise.value.every, f.premise.ttl_seconds, f.premise.value.imported_through],
      [0, true, 900, null, '2026-12-10T09:00:00Z'])

    f.onUpload = () => {}
    f.premise.value = {feed: 'sessions', window: '365d'}
    f.fail = (method, u) => (u.pathname.endsWith('/release') ? 500 : undefined)
    r = await f.pull('--stage')
    eq('a release that fails does not fail a finished pull', [r.code, r.feed?.ok, lockFiles()], [0, true, []])

    f.fail = () => undefined
    f.premise.value = {feed: 'sessions', disabled: true}
    eq('disabled: a reason', (await f.pull()).feed?.reason, 'disabled')
    f.premise.value = {feed: 'mail'}
    eq('not connected: a reason, and the old words', (await f.pull()).feed, {feed: 'sessions', ok: false, error: 'not connected', reason: 'not_connected',
      summary: 'Agent sessions is not connected to me: hwai feed:connect sessions --face me'})

    f.fail = () => 429
    r = await f.run(['feed:pull', 'sessions', '--json'])
    eq('--json errors carry a reason', [r.out?.error?.reason, r.out?.error?.status], ['rate_limited', 429])

    // stopped by its caller while it holds the feed
    f.fail = () => undefined
    f.parts = []
    f.premise.value = {feed: 'sessions', window: '365d'}
    const released = f.count('POST', /release$/)
    const child = execFile(process.execPath, [path.join(ROOT, 'bin/run.js'), 'feed:pull', 'sessions', '--stage'], {env: f.env}, () => {})
    const gone = new Promise((done) => child.on('exit', done))
    f.onUpload = () => { f.onUpload = () => {}; child.kill('SIGTERM') }
    await gone
    eq('a pull that is stopped lets the feed go', [f.count('POST', /release$/) - released, lockFiles()], [1, []])
  } finally {
    f.srv.close()
  }
})

await group('gmail by --plan and --apply', async () => {
  const f = await faces('the Gmail feed is up to date')
  // the CLI's own process asks the made-up Gmail, which reads its mail from a file
  const box = path.join(home, 'mail.json')
  const preload = path.join(home, 'google.mjs')
  fs.writeFileSync(preload, `import fs from 'node:fs'
const real = globalThis.fetch
const json = (b) => new Response(JSON.stringify(b), {headers: {'content-type': 'application/json'}})
globalThis.fetch = async (url, init = {}) => {
  url = String(url)
  if (!url.includes('googleapis.com')) return real(url, init)
  if (url.includes('/token')) return json({access_token: 'tok'})
  const mails = JSON.parse(fs.readFileSync(${JSON.stringify(box)}, 'utf8'))
  if (!url.includes('/batch/')) return json({messages: mails.map(({id, threadId}) => ({id, threadId}))})
  const parts = [...String(init.body).matchAll(/^GET \\S+\\/(threads|messages)\\/(\\w+)/gm)].map((m, n) => '--resp\\r\\nContent-ID: <response-i' + n + '>\\r\\n\\r\\n' +
    JSON.stringify(m[1] === 'threads' ? {messages: mails.filter((x) => x.threadId === m[2])} : mails.find((x) => x.id === m[2])) + '\\r\\n')
  return new Response(parts.join('') + '--resp--', {headers: {'content-type': 'multipart/mixed; boundary=resp'}})
}
`)
  try {
    f.env.NODE_OPTIONS = `--import ${pathToFileURL(preload).href}`
    f.premise.value = {feed: 'gmail', window: '3650d'}
    fs.writeFileSync(box, JSON.stringify([mail('a', 't1', '01', true)]))
    const plan = (await f.run(['feed:pull', 'gmail', '--plan', '--json'])).out
    // another is sent while the agent sorts
    fs.writeFileSync(box, JSON.stringify([mail('a', 't1', '01', true), mail('b', 't2', '02', true)]))
    const file = path.join(home, 'gmail-answers.json')
    fs.writeFileSync(file, JSON.stringify({plan: plan.plan, batches: plan.batches.map((b) => ({route: {routes: b.extract.map((x) => ({key: x.key}))}}))}))
    const r = await f.run(['feed:pull', 'gmail', '--apply', file, '--json'])
    eq('mail sent since the plan does not make it stale, and waits for the next pull', [r.code, r.feed?.ok, f.premise.value.position], [0, true, T('01')])
  } finally {
    f.srv.close()
  }
})

fs.rmSync(home, {recursive: true, force: true})
console.log(`${ran - failed}/${ran} pull checks passed`)
if (failed > 0) process.exit(1)
