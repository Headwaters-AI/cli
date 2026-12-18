/**
 * Offline checks for signing in through the website (`account:login`, in the browser or with --device).
 *
 * Run by check.mjs in its own process with HOME pointed at an empty folder,
 * because the config path is fixed when the modules load and these checks
 * write a config. Never run it against a real HOME.
 */
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'

if (!os.homedir().includes('headwaters-check-')) {
  console.error('check-oauth.mjs must run with HOME set to a temporary folder (check.mjs does this)')
  process.exit(2)
}

const O = await import('../dist/oauth.js')
const C = await import('../dist/config.js')
const {HwClient} = await import('../dist/client.js')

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

function answers(list) {
  const seen = []
  const impl = async (url, init) => {
    seen.push({url: String(url), body: String(init?.body ?? '')})
    const [status, body] = list.shift()
    return new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}})
  }

  return {impl, seen}
}

const BASE = 'https://api.example.test'
const start = {device_code: 'hwo_dc_x', user_code: 'BCDF-GHJK', verification_uri: 'https://w/connect/device',
  expires_in: 600, interval: 5}

// --- polling: pending, slow_down adds 5s, then tokens -------------------------
{
  const sleeps = []
  const a = answers([[400, {error: 'authorization_pending'}], [400, {error: 'slow_down'}],
    [400, {error: 'authorization_pending'}], [200, {access_token: 'hwo_at_1', refresh_token: 'hwo_rt_1', expires_in: 3600}]])
  const t = await O.pollDevice(BASE, 'hwc_1', start, {fetchImpl: a.impl, sleep: async (ms) => { sleeps.push(ms) }})
  eq('poll: waits the interval, five more after slow_down', sleeps, [5000, 5000, 10000, 10000])
  eq('poll: returns the tokens', t.access_token, 'hwo_at_1')
  eq('poll: sends the device grant', a.seen[0].body.includes('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code'), true)
}

for (const [err, words] of [['access_denied', 'denied'], ['expired_token', 'expired']]) {
  const a = answers([[400, {error: err}]])
  let msg = ''
  try {
    await O.pollDevice(BASE, 'hwc_1', start, {fetchImpl: a.impl, sleep: async () => {}})
  } catch (e) {
    msg = e.message
  }

  eq(`poll: ${err} stops with a plain message`, msg.includes(words), true)
}

// --- saving: replaces the saved login --------------------------------------------
C.saveCredentials({token: 'eyJ-old-jwt', user_id: 'u1'}, BASE)
C.saveConfig({oauth_client_id: 'hwc_1', oauth_base_url: BASE})
O.saveTokens(BASE, {access_token: 'hwo_at_1', refresh_token: 'hwo_rt_1', expires_in: 3600})
eq('save: the device sign-in replaces the saved login', C.loadConfig().token, 'hwo_at_1')
eq('save: not stale while it has time left', O.savedTokenStale(), false)
eq('save: stale within a minute of the end', O.savedTokenStale(Date.now() + 3600_000 - 30_000), true)
eq('config:show masks the refresh token', C.maskedConfig().oauth_refresh_token, '***')

// --- refresh: saves the new pair -----------------------------------------------------
{
  const a = answers([[200, {access_token: 'hwo_at_2', refresh_token: 'hwo_rt_2', expires_in: 3600}]])
  const got = await O.refreshSaved(BASE, 'hwo_at_1', a.impl)
  eq('refresh: returns the new access token', got, 'hwo_at_2')
  eq('refresh: saves the new refresh token', C.loadConfig().oauth_refresh_token, 'hwo_rt_2')
  eq('refresh: sends the saved refresh token', a.seen[0].body.includes('refresh_token=hwo_rt_1'), true)
}

// --- refresh refused: clear, say sign in again, do not retry -------------------------
{
  C.saveConfig({oauth_expires_at: '0'})
  const a = answers([[400, {error: 'invalid_grant', error_description: 'This refresh token was already used'}]])
  let err
  try {
    await O.refreshSaved(BASE, 'hwo_at_2', a.impl)
  } catch (e) {
    err = e
  }

  eq('refused refresh: SignInAgain', err instanceof O.SignInAgain, true)
  eq('refused refresh: says sign in again', String(err?.message).includes('Sign in again'), true)
  eq('refused refresh: one request, no loop', a.seen.length, 1)
  eq('refused refresh: the saved tokens are gone', [C.loadConfig().token, C.loadConfig().oauth_refresh_token], [null, null])
}

// --- two commands refreshing at once: one request, both get the new token ----------
{
  O.saveTokens(BASE, {access_token: 'hwo_at_3', refresh_token: 'hwo_rt_3', expires_in: 0})
  let posts = 0
  const slow = async () => {
    posts++
    await new Promise((r) => setTimeout(r, 300))
    return new Response(JSON.stringify({access_token: 'hwo_at_4', refresh_token: 'hwo_rt_4', expires_in: 3600}),
      {status: 200, headers: {'Content-Type': 'application/json'}})
  }

  const [x, y] = await Promise.all([O.refreshSaved(BASE, 'hwo_at_3', slow), O.refreshSaved(BASE, 'hwo_at_3', slow)])
  eq('lock: the rotating refresh token is used once', posts, 1)
  eq('lock: both commands get the new token', [x, y], ['hwo_at_4', 'hwo_at_4'])
}

// --- the client: a refused access token is refreshed once and the call asked again ---
{
  const seen = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`)
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/oauth/token') {
        res.end(JSON.stringify({access_token: 'hwo_at_6', refresh_token: 'hwo_rt_6', expires_in: 3600}))
        return
      }

      if (req.headers.authorization === 'Bearer hwo_at_6') {
        res.end(JSON.stringify({ok: true}))
        return
      }

      res.statusCode = 401
      res.end(JSON.stringify({detail: 'Invalid or expired access token'}))
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${srv.address().port}`
  O.saveTokens(base, {access_token: 'hwo_at_5', refresh_token: 'hwo_rt_5', expires_in: 3600})
  C.saveConfig({oauth_client_id: 'hwc_1'})
  const client = new HwClient(base, 'hwo_at_5', undefined, undefined, false, true)
  const out = await client.get('/v1/faces')
  eq('client: answers after one refresh', out, {ok: true})
  eq('client: asked, refreshed, asked again', seen.map((s) => s.split(' ').slice(0, 2).join(' ')),
    ['GET /v1/faces', 'POST /oauth/token', 'GET /v1/faces'])
  eq('client: the new token is saved', C.loadConfig().token, 'hwo_at_6')

  // a token passed for this run (not saved) is never refreshed
  seen.length = 0
  const passed = new HwClient(base, 'hwo_at_5', undefined, undefined, false, false)
  let code
  try {
    await passed.get('/v1/faces')
  } catch (e) {
    code = e.statusCode
  }

  eq('client: a passed token is not refreshed', [code, seen.length], [401, 1])
  srv.close()
}

// --- only a safe link is opened; anything else is printed -----------------------
{
  const page = 'https://headwaters.ai/connect/device'
  eq('browser: the same https site opens', O.browserUrl(page + '?user_code=BCDF-GHJK', page), page + '?user_code=BCDF-GHJK')
  eq('browser: http on this machine opens', O.browserUrl('http://127.0.0.1:3000/d?c=1', 'http://127.0.0.1:3000/d'), 'http://127.0.0.1:3000/d?c=1')
  eq('browser: plain http elsewhere is printed only', O.browserUrl('http://headwaters.ai/connect/device', 'http://headwaters.ai/connect/device'), undefined)
  eq('browser: a file: link is printed only', O.browserUrl('file:///etc/passwd', page), undefined)
  eq('browser: a custom scheme is printed only', O.browserUrl('vscode://x/y', page), undefined)
  eq('browser: another site is printed only', O.browserUrl('https://evil.example/connect', page), undefined)
  eq('browser: shell characters on another site are printed only', O.browserUrl('https://evil.example/a&calc|x', page), undefined)
  eq('browser: a user@ part is printed only', O.browserUrl('https://headwaters.ai@evil.example/x', page), undefined)
  eq('browser: nothing to open', O.browserUrl(undefined, page), undefined)
}

// --- the browser sign-in: PKCE, the authorize link, the loopback listener -------
{
  const crypto = await import('node:crypto')
  const {verifier, challenge} = O.pkcePair()
  eq('pkce: verifier length is in range', verifier.length >= 43 && verifier.length <= 128, true)
  eq('pkce: challenge is S256 of the verifier', challenge, crypto.createHash('sha256').update(verifier).digest('base64url'))
  const link = new URL(O.authorizeUrl(BASE + '/', 'http://127.0.0.1:5/callback', challenge, 'st'))
  eq('authorize: on the API', link.origin + link.pathname, BASE + '/oauth/authorize')
  eq('authorize: our client, the whole account, S256',
    ['client_id', 'scope', 'code_challenge_method', 'response_type', 'redirect_uri', 'state'].map((k) => link.searchParams.get(k)),
    ['hwai', 'account', 'S256', 'code', 'http://127.0.0.1:5/callback', 'st'])

  const loop = await O.listenLoopback('good-state')
  eq('loopback: listens on 127.0.0.1', /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(loop.redirectUri), true)
  const wrong = await fetch(loop.redirectUri + '?code=hwo_ac_evil&state=other')
  eq('loopback: another state is ignored', wrong.status, 404)
  const right = await fetch(loop.redirectUri + '?code=hwo_ac_1&state=good-state')
  eq('loopback: the right state answers a page', right.status, 200)
  eq('loopback: and gives the code', await loop.code, 'hwo_ac_1')

  const denied = await O.listenLoopback('s2')
  await fetch(denied.redirectUri + '?error=access_denied&state=s2')
  let msg = ''
  try {
    await denied.code
  } catch (e) {
    msg = e.message
  }

  eq('loopback: a denial ends the wait plainly', msg, 'Sign-in was denied on the website.')

  const slow = await O.listenLoopback('s3', 50)
  msg = ''
  try {
    await slow.code
  } catch (e) {
    msg = e.message
  }

  eq('loopback: gives up after the wait', msg.includes('not approved in time'), true)

  const a = answers([[200, {access_token: 'hwo_at_b', refresh_token: 'hwo_rt_b', expires_in: 3600, scope: 'account'}]])
  const t = await O.exchangeCode(BASE, 'hwo_ac_1', loop.redirectUri, verifier, a.impl)
  const sent = new URLSearchParams(a.seen[0].body)
  eq('exchange: sends the code grant with the verifier and our client',
    [sent.get('grant_type'), sent.get('client_id'), sent.get('code_verifier'), sent.get('redirect_uri')],
    ['authorization_code', 'hwai', verifier, loop.redirectUri])
  eq('exchange: returns the tokens', t.scope, 'account')

  C.saveConfig({oauth_client_id: 'hwc_old', oauth_base_url: 'https://elsewhere.test'})
  O.saveTokens(BASE, t, 'u9', O.FIRST_PARTY_CLIENT_ID)
  eq('save: a browser sign-in refreshes as our client',
    [C.loadConfig().token, C.loadConfig().oauth_client_id, C.loadConfig().oauth_base_url], ['hwo_at_b', 'hwai', BASE])
}

// --- a hung sign-in request gives up before the lock can be taken over -----------
{
  eq('timeout: shorter than the lock takeover', O.OAUTH_TIMEOUT_MS < O.LOCK_STALE_MS, true)
  const {spawnSync} = await import('node:child_process')
  const big = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import('${new URL('../dist/oauth.js', import.meta.url).href}').then((m) => console.log(m.OAUTH_TIMEOUT_MS))`],
  {env: {...process.env, HEADWATERS_OAUTH_TIMEOUT_MS: '999999'}, encoding: 'utf8'})
  eq('timeout: a larger setting is capped under the lock takeover', Number(big.stdout.trim()), 25_000)
  const hang = http.createServer(() => { /* never answers */ })
  await new Promise((r) => hang.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${hang.address().port}`
  O.saveTokens(base, {access_token: 'hwo_at_7', refresh_token: 'hwo_rt_7', expires_in: 0})
  C.saveConfig({oauth_client_id: 'hwc_1'})
  const t0 = Date.now()
  let err
  try {
    await O.refreshSaved(base, 'hwo_at_7')
  } catch (e) {
    err = e
  }

  const took = Date.now() - t0
  eq('timeout: a hung refresh fails', Boolean(err), true)
  eq('timeout: within the request timeout', took < O.OAUTH_TIMEOUT_MS + 2000, true)
  eq('timeout: a hang is not "sign in again" (the tokens are kept)', [err instanceof O.SignInAgain, C.loadConfig().oauth_refresh_token], [false, 'hwo_rt_7'])
  eq('timeout: the lock is released', fs.existsSync(os.homedir() + '/.headwaters/oauth.lock'), false)
  hang.closeAllConnections?.()
  hang.close()
}

fs.rmSync(os.homedir(), {recursive: true, force: true})
console.log(`oauth: ${ran - failed}/${ran} checks passed`)
process.exit(failed > 0 ? 1 : 0)
