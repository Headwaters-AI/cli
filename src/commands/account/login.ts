import {randomBytes} from 'node:crypto'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError, HwClient} from '../../client.js'
import {saveConfig, resolveBaseUrl} from '../../config.js'
import {myUsername} from '../../me.js'
import {openInBrowser} from '../../open.js'

export default class AuthLogin extends BaseCommand {
  static description = 'Sign in and save the session. On its own, opens a sign-in page in your browser, served by hwai on this computer, ' +
    'where you can also create an account. Or give your username or email to type the password here, ' +
    'use --website to approve it on the website, or use --device to approve a short code from another device (for subscribers).'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> alice',
    '<%= config.bin %> <%= command.id %> alice@example.com',
    '<%= config.bin %> <%= command.id %> --website',
    '<%= config.bin %> <%= command.id %> --device',
  ]

  // a username never contains "@", so the server tells the two apart; both go in the one field
  static args = {
    account: Args.string({description: 'Your username, or your email, to sign in with a password. Leave it out to sign in on a page in your browser'}),
  }

  static flags = {
    ...BaseCommand.baseFlags,
    password: Flags.string({description: 'Account password. Leave it out to be asked for it, without it showing as you type'}),
    device: Flags.boolean({
      description: 'Sign in by approving a short code on the website, with no password typed here. ' +
        'For subscribers: this sign-in spends your plan\'s allowance only, never credits, and cannot reach billing or API keys.',
      exclusive: ['password', 'website'],
    }),
    website: Flags.boolean({description: 'Approve the sign-in on the website, where you may be signed in already, with no password typed here', exclusive: ['password']}),
    then: Flags.string({description: 'A page on this computer to go to once signed in, for a program that opens the sign-in page', exclusive: ['password', 'device', 'website'], hidden: true}),
    'no-browser': Flags.boolean({description: 'Print the sign-in link instead of opening it'}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(AuthLogin)
    if ((flags.device || flags.website) && args.account) this.error(`Leave out the account with --${flags.device ? 'device' : 'website'}: you choose it on the website.`)
    if (flags.device) {
      return this.device(flags['base-url'], flags['no-browser'])
    }

    if (!args.account) {
      if (flags.password) this.error('Give your username or your email with --password, or leave both out to sign in on a page in your browser.')
      return flags.website ? this.website(flags['base-url'], flags['no-browser']) : this.page(flags['base-url'], flags['no-browser'], flags.then)
    }

    const password = await this.secretOrPrompt(flags.password, 'password', 'Password')
    const {passwordSignIn} = await import('../../sign-in.js')
    try {
      const {userId} = await passwordSignIn(resolveBaseUrl(flags['base-url']), args.account, password)
      const result = {status: 'logged_in', user_id: userId}
      if (!this.jsonEnabled()) this.printHuman(result)
      return result
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`Login failed (${err.statusCode}): ${err.message}`)
      throw err
    }
  }

  /** Sign in, or make an account, on a page hwai serves on this computer. */
  private async page(baseFlag: string | undefined, noBrowser: boolean, next?: string): Promise<unknown> {
    const {placeHere, serveLogin} = await import('../../login-page.js')
    const then = next === undefined ? undefined : placeHere(next)
    if (next !== undefined && !then) this.error('--then takes a page on this computer, such as http://localhost:4747/')
    // on its own, it goes on into Headwaters Local, not to a page that only says so
    const page = await serveLogin(resolveBaseUrl(baseFlag), then ? {then} : {into: openingLocal()})
    // stderr, so --json output stays a single JSON value on stdout
    process.stderr.write(`\nTo sign in, use the page in your browser. If it does not open, open this link on this computer. It works once:\n\n    ${page.url}\n\n` +
      'Waiting for you to sign in...\n')
    if (!noBrowser) openInBrowser(page.url)
    const {userId, created} = await page.signedIn
    const result = {status: created ? 'registered' : 'logged_in', method: 'page', user_id: userId}
    if (!this.jsonEnabled()) this.printHuman(result)
    return result
  }

  /** Approve on the website: a listener here, PKCE, the whole account. */
  private async website(baseFlag: string | undefined, noBrowser: boolean): Promise<unknown> {
    const baseUrl = resolveBaseUrl(baseFlag)
    const O = await import('../../oauth.js')
    const {verifier, challenge} = O.pkcePair()
    const state = randomBytes(16).toString('base64url')
    const loop = await O.listenLoopback(state)
    const link = O.authorizeUrl(baseUrl, loop.redirectUri, challenge, state)
    // stderr, so --json output stays a single JSON value on stdout
    process.stderr.write(`\nTo sign in, approve it in your browser. If it does not open, open this link on this computer:\n\n    ${link}\n\n` +
      'Waiting for you to approve it...\n')
    const safe = O.browserUrl(link, link)
    if (!noBrowser && safe) openInBrowser(safe)
    let code: string
    try {
      code = await loop.code
    } finally {
      loop.close()
    }

    const tokens = await O.exchangeCode(baseUrl, code, loop.redirectUri, verifier)
    return this.finish(baseUrl, tokens, O.FIRST_PARTY_CLIENT_ID, 'browser')
  }

  private async device(baseFlag: string | undefined, noBrowser: boolean): Promise<unknown> {
    const baseUrl = resolveBaseUrl(baseFlag)
    const O = await import('../../oauth.js')
    const id = await O.clientId(baseUrl)
    const start = await O.startDevice(baseUrl, id)
    // stderr, so --json output stays a single JSON value on stdout
    process.stderr.write(`\nTo sign in, open ${start.verification_uri} and enter the code:\n\n    ${start.user_code}\n\n` +
      `It expires in ${Math.round(start.expires_in / 60)} minutes. Waiting for you to approve it...\n`)
    const link = O.browserUrl(start.verification_uri_complete, start.verification_uri)
    if (!noBrowser && process.stdout.isTTY && link) openInBrowser(link)
    const tokens = await O.pollDevice(baseUrl, id, start)
    return this.finish(baseUrl, tokens, id, 'device')
  }

  private async finish(baseUrl: string, tokens: {access_token: string; refresh_token: string; expires_in: number},
    clientId: string, method: 'browser' | 'device'): Promise<unknown> {
    const O = await import('../../oauth.js')
    let userId: string | undefined
    try {
      const me = (await new HwClient(baseUrl, tokens.access_token).get('/auth/me')) as Record<string, unknown>
      const inner = (me.data ?? me) as Record<string, unknown>
      userId = inner.user_id ? String(inner.user_id) : undefined
    } catch {
      // the sign-in worked; who it is can be asked later with account:whoami
    }

    // replaces any saved login for this API, so this sign-in is the one used;
    // it may be another account, so forget the username cached for the old one
    O.saveTokens(baseUrl, tokens, userId, clientId)
    saveConfig({username: undefined, username_for: undefined})
    await myUsername(new HwClient(baseUrl, tokens.access_token, undefined, undefined, false, true)).catch(() => undefined)
    const result = {status: 'logged_in', method, user_id: userId}
    if (!this.jsonEnabled()) this.printHuman(result)
    return result
  }
}

/**
 * Headwaters Local, opening while the person signs in: gives a fresh link to its
 * dashboard when asked, or nothing where it cannot open here or takes too long.
 */
function openingLocal(): () => Promise<string | undefined> {
  const opening = import('../../local.js').then(async (L) => ({L, dir: (await L.open()).dir})).catch(() => undefined)
  return async () => {
    const late = new Promise<undefined>((ok) => {
      setTimeout(() => ok(undefined), 45_000).unref()
    })
    const local = await Promise.race([opening, late])
    const got = await local?.L.link(local.dir, '/dashboard').catch(() => undefined)
    return got && 'url' in got ? got.url : undefined
  }
}
