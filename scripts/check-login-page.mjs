/**
 * Offline checks for the sign-in page `account:login` serves: who it answers, and where the key goes.
 *
 * Run by check.mjs in its own process with HOME pointed at an empty folder,
 * because these checks save a sign-in. Never run it against a real HOME.
 */
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import {spawn} from 'node:child_process'

if (!os.homedir().includes('headwaters-check-')) {
  console.error('check-login-page.mjs must run with HOME set to a temporary folder (check.mjs does this)')
  process.exit(2)
}

const {hold: holdPort, placeHere, serveLogin} = await import('../dist/login-page.js')
const C = await import('../dist/config.js')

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

// an API that knows one account, and keeps what it was sent
const KEY = 'eyJ-the-key'
const asked = []
let hold
const api = http.createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const sent = body ? JSON.parse(body) : {}
  asked.push([req.url, sent])
  const say = (status, o) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(o)) }
  if (req.url === '/auth/login') {
    if (hold) await hold
    return sent.password === 'Right-horse9' ? say(200, {success: true, data: {token: KEY, user_id: 'u1'}}) : say(401, {detail: 'Wrong username or password'})
  }

  if (req.url === '/auth/register-email') return sent.username === 'taken' ? say(422, {detail: 'That username is taken'}) : say(200, {success: true, data: {token: KEY + '-new', user_id: 'u2'}})
  if (req.url === '/auth/me') return say(200, {data: {username: 'ada', user_id: 'u1'}})
  return say(200, {message: 'ok'})
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${api.address().port}`

/** One request with exactly these headers, as another program could send it. */
const call = (url, {method = 'GET', headers = {}, body} = {}) => new Promise((ok, fail) => {
  const req = http.request(url, {method, headers, agent: false}, async (res) => {
    let text = ''
    try {
      for await (const c of res) text += c
    } catch (err) {
      return fail(err)
    }

    ok({status: res.statusCode, headers: res.headers, text})
  })
  req.on('error', fail)
  req.end(body)
})
const post = (page, what, cookie, sent, more = {}) => call(new URL(what, page.url).href.replace(/\?.*/, ''), {method: 'POST',
  headers: {Origin: new URL(page.url).origin, 'Content-Type': 'application/json', Cookie: cookie, ...more}, body: JSON.stringify(sent)})
const cookieOf = (r) => r.headers['set-cookie']?.[0].split(';')[0] ?? ''

// --- who is answered ---------------------------------------------------------
{
  const page = await serveLogin(BASE)
  page.signedIn.catch(() => {})
  const u = new URL(page.url)
  eq('listens on 127.0.0.1', u.hostname, '127.0.0.1')
  eq('only there', await new Promise((r) => {
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address
    if (!other) return r('refused')
    const s = net.connect(Number(u.port), other, () => { s.destroy(); r('answered') })
    s.on('error', () => r('refused')); s.setTimeout(500, () => { s.destroy(); r('refused') })
  }), 'refused')
  const bare = u.origin + u.pathname
  eq('no secret', (await call(bare)).status, 404)
  eq('a wrong secret', (await call(bare + '?key=x')).status, 404)
  eq('the root says nothing', (await call(u.origin + '/')).status, 404)
  eq('another name for this computer', (await call(page.url, {headers: {Host: `evil.test:${u.port}`}})).status, 404)
  eq('a form with no cookie', (await post(page, 'login', '', {login: 'ada', password: 'Right-horse9'})).status, 404)
  eq('a browser fetching ahead does not use the link up', (await call(page.url, {headers: {'Sec-Purpose': 'prefetch;prerender'}})).status, 503)

  const first = await call(page.url)
  const cookie = cookieOf(first)
  eq('the link opens', [first.status, first.text.includes('Welcome back')], [200, true])
  eq('the cookie is for this page alone, and no page can read it',
    ['HttpOnly', 'SameSite=Strict', `Path=${u.pathname}`].map((x) => first.headers['set-cookie'][0].includes(x)), [true, true, true])
  eq('nothing may be fetched, framed or kept', [first.headers['content-security-policy'].startsWith("default-src 'none'"),
    first.headers['x-frame-options'], first.headers['cache-control'], first.headers['referrer-policy']], [true, 'DENY', 'no-store', 'no-referrer'])
  eq('the secrets are not in the page', [u.searchParams.get('key'), cookie.split('=')[1]].some((s) => first.text.includes(s)), false)
  const second = await call(page.url)
  eq('the link works once', [second.status, second.text.includes('already used'), cookieOf(second)], [403, true, ''])
  eq('the same browser may reload', (await call(bare, {headers: {Cookie: cookie}})).status, 200)

  const sent = {login: 'ada', password: 'Right-horse9'}
  eq('another website', (await post(page, 'login', cookie, sent, {Origin: 'https://evil.test'})).status, 403)
  eq('another port', (await post(page, 'login', cookie, sent, {Origin: 'http://127.0.0.1:1'})).status, 403)
  eq('no origin at all', (await call(bare + 'login', {method: 'POST', headers: {Cookie: cookie, 'Content-Type': 'application/json'}, body: '{}'})).status, 403)
  eq('a plain form', (await post(page, 'login', cookie, sent, {'Content-Type': 'text/plain'})).status, 403)
  eq('too much', (await post(page, 'login', cookie, {login: 'a', password: 'x'.repeat(5000)})).status, 400)
  eq('none of these reached Headwaters', asked.length, 0)

  const wrong = await post(page, 'login', cookie, {login: 'ada', password: 'Wrong-horse9'})
  eq('a wrong password is said, and the page stays', [wrong.status, JSON.parse(wrong.text)], [400, {error: 'Wrong username or password'}])
  eq('nothing is saved for it', C.loadConfig().token, undefined)
  let go
  hold = new Promise((r) => { go = r })
  const slow = post(page, 'login', cookie, {login: 'ada', password: 'Wrong-horse9'})
  while (asked.filter(([p]) => p === '/auth/login').length < 2) await new Promise((r) => setTimeout(r, 5))
  eq('one try at a time', (await post(page, 'login', cookie, sent)).status, 409)
  hold = undefined; go(); await slow
  eq('a reset link is asked for', JSON.parse((await post(page, 'forgot', cookie, {email: 'a@b.co'})).text), {sent: true})

  const right = await post(page, 'login', cookie, {login: ' ada ', password: 'Right-horse9'})
  eq('signed in', [right.status, JSON.parse(right.text)], [200, {username: 'ada'}])
  eq('the key never reaches the browser', [right.text, JSON.stringify(right.headers)].some((t) => t.includes(KEY)), false)
  eq('who it was', await page.signedIn, {userId: 'u1', username: 'ada', created: false})
  eq('the key is where every sign-in is', [C.loadConfig().token, C.loadConfig().credentials_base_url, fs.statSync(C.CONFIG_PATH).mode & 0o777], [KEY, BASE, 0o600])
  eq('and the page is gone', await call(bare, {headers: {Cookie: cookie}}).then(() => 'answered', () => 'gone'), 'gone')
}

// --- where the browser goes next ------------------------------------------------
{
  eq('only a page on this computer', ['http://localhost:4747/', 'http://127.0.0.1:1/x', 'https://evil.test/', 'http://localhost.evil.test/', 'http://localhost@evil.test/', '//evil.test', 'javascript:alert(1)', ''].map(placeHere),
    ['http://localhost:4747/', 'http://127.0.0.1:1/x', null, null, null, null, null, null])
  const page = await serveLogin(BASE, {then: 'http://localhost:4747/'})
  const shown = await call(page.url)
  const cookie = cookieOf(shown)
  eq('it is served under the name of the page that asked', new URL(page.url).hostname, 'localhost')
  eq('only the page that asked may show it inside itself', [shown.headers['content-security-policy'].match(/frame-ancestors (.*)/)[1], shown.headers['x-frame-options']], ['http://localhost:4747', null])
  const six = new URL(page.url)
  const onSix = await new Promise((done) => http.get({host: '::1', port: six.port, path: '/', headers: {Host: six.host}}, (r) => { r.resume(); done(r.statusCode) }).on('error', (e) => done(e.code)))
  eq('the other address localhost has is held too, and answers as this does', onSix, 404)
  eq('it is told once signed in', JSON.parse((await post(page, 'login', cookie, {login: 'ada', password: 'Right-horse9'})).text), {username: 'ada', then: 'http://localhost:4747/'})
  await page.signedIn
}

// --- signing in on its own goes on into Headwaters Local ---------------------------
for (const [said, place] of [['it goes on into Local, asked for once signed in', 'http://localhost:4747/open?key=x'], ['where Local cannot open, it ends here', undefined]]) {
  let asked = 0
  const page = await serveLogin(BASE, {into: async () => { asked++; return place }})
  const shown = await call(page.url)
  eq('no other page may show it', [shown.headers['content-security-policy'].match(/frame-ancestors (.*)/)[1], shown.headers['x-frame-options'], asked], ["'none'", 'DENY', 0])
  eq('its typefaces come from ours and nowhere else', shown.headers['content-security-policy'].match(/font-src ([^;]*)/)[1], 'https://studio.headwaters.ai')
  const wrong = JSON.parse((await post(page, 'login', cookieOf(shown), {login: 'ada', password: 'no'})).text)
  eq('a wrong password asks for nothing', [!!wrong.error, asked], [true, 0])
  const {then} = JSON.parse((await post(page, 'login', cookieOf(shown), {login: 'ada', password: 'Right-horse9'})).text)
  eq(said, [then, asked], [place, 1])
  await page.signedIn
}

// --- another program on the port --------------------------------------------------
{
  const other = http.createServer()
  await new Promise((r) => other.listen(0, '::1', r))
  const taken = other.address().port
  const held = await holdPort('localhost', (req, res) => res.end(), taken)
  eq('a port whose ::1 another program holds is not used', [held.port === taken, held.servers.length], [false, 2])
  eq('and both of ours are the same port', held.servers.map((s) => [s.address().address, s.address().port]), [['127.0.0.1', held.port], ['::1', held.port]])
  const main = http.createServer()
  await new Promise((r) => main.listen(0, '127.0.0.1', r))
  const next = await holdPort('localhost', (req, res) => res.end(), main.address().port)
  eq('nor one whose 127.0.0.1 is held', next.port === main.address().port, false)
  for (const s of [main, other, ...held.servers, ...next.servers]) s.close()
}

// --- an account is made --------------------------------------------------------
{
  C.clearConfig()
  const page = await serveLogin(BASE)
  const cookie = cookieOf(await call(page.url))
  const make = (o) => post(page, 'create', cookie, {username: 'bea', email: 'bea@example.com', password: 'Right-horse9', ...o}).then((r) => JSON.parse(r.text))
  const before = asked.length
  eq('a username that will not do', (await make({username: 'Be'})).error.startsWith('A username is'), true)
  eq('a password that will not do', (await make({password: 'short'})).error, 'The password needs 8 to 64 characters, an uppercase letter, a digit, a special character (!@#$%^&* and the like).')
  eq('neither was sent', asked.length, before)
  eq('a taken username is said', (await make({username: 'taken'})).error, 'That username is taken')
  eq('made', await make({}), {username: 'bea', created: true})
  eq('made, and who', await page.signedIn, {userId: 'u2', username: 'bea', created: true})
  eq('made, and signed in', [C.loadConfig().token, C.loadConfig().username], [KEY + '-new', 'bea'])
}

// --- nobody came ---------------------------------------------------------------
{
  const page = await serveLogin(BASE, {waitMs: 300})
  const cookie = cookieOf(await call(page.url))
  const open = call(page.url.replace(/\?.*/, 'open'), {headers: {Cookie: cookie}}).then(() => 'ended', () => 'ended')
  eq('it gives up', await page.signedIn.catch((e) => e.message), 'The sign-in was not approved in time. Run it again.')
  eq('the open page is told', await Promise.race([open, new Promise((r) => setTimeout(r, 1000, 'still open'))]), 'ended')
}

// --- the command: one link, nothing secret printed ------------------------------
{
  C.clearConfig()
  const child = spawn(process.execPath, [new URL('../bin/run.js', import.meta.url).pathname, 'account:login', '--no-browser', '--json', '--base-url', BASE])
  let out = ''
  let err = ''
  child.stdout.on('data', (c) => { out += c })
  const url = await new Promise((r) => child.stderr.on('data', (c) => { err += c; const m = err.match(/https?:\/\/\S+/); if (m) r(m[0]) }))
  const page = {url}
  const cookie = cookieOf(await call(url))
  await post(page, 'login', cookie, {login: 'ada', password: 'Right-horse9'})
  eq('the command ends by itself', await new Promise((r) => child.on('exit', r)), 0)
  eq('and says who', JSON.parse(out), {status: 'logged_in', method: 'page', user_id: 'u1'})
  eq('with no key or password in what it prints', [KEY, 'Right-horse9'].some((s) => (out + err).includes(s)), false)
}

api.closeAllConnections()
api.close()
fs.rmSync(os.homedir(), {recursive: true, force: true})
console.log(`sign-in page: ${ran - failed}/${ran} checks passed`)
process.exit(failed > 0 ? 1 : 0)
