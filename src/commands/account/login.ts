import {spawn} from 'node:child_process'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError, HwClient} from '../../client.js'
import {saveConfig, saveCredentials, resolveBaseUrl} from '../../config.js'
import {myUsername} from '../../me.js'

export default class AuthLogin extends BaseCommand {
  static description = 'Sign in with your username or your email, and save the session. Asks for the password without showing it. ' +
    'Or sign in with --device by approving a code on the website (for subscribers).'

  static examples = [
    '<%= config.bin %> <%= command.id %> alice',
    '<%= config.bin %> <%= command.id %> alice@example.com',
    '<%= config.bin %> <%= command.id %> --device',
  ]

  // a username never contains "@", so the server tells the two apart; both go in the one field
  static args = {
    account: Args.string({description: 'Your username, or your email (not needed with --device)'}),
  }

  static flags = {
    ...BaseCommand.baseFlags,
    password: Flags.string({description: 'Account password. Leave it out to be asked for it, without it showing as you type'}),
    device: Flags.boolean({
      description: 'Sign in by approving a short code on the website, with no password typed here. ' +
        'For subscribers: this sign-in spends your plan\'s allowance only, never credits, and cannot reach billing or API keys.',
      exclusive: ['password'],
    }),
    'no-browser': Flags.boolean({description: 'With --device, print the link instead of opening it'}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(AuthLogin)
    if (flags.device) {
      if (args.account) this.error('Leave out the account with --device: you choose it on the website.')
      return this.device(flags['base-url'], flags['no-browser'])
    }

    if (!args.account) this.error('Give your username or your email, or sign in with --device.')
    const password = await this.secretOrPrompt(flags.password, 'password', 'Password')
    const baseUrl = resolveBaseUrl(flags['base-url'])
    const {HwClient} = await import('../../client.js')
    const client = new HwClient(baseUrl)

    let data: Record<string, unknown>
    try {
      data = (await client.postNoAuth('/auth/login', {
        login: args.account.trim(),
        password,
      })) as Record<string, unknown>
    } catch (err) {
      if (err instanceof HwAPIError) {
        this.error(`Login failed (${err.statusCode}): ${err.message}`)
      }

      throw err
    }

    // Unwrap StandardResponse envelope if present
    const inner = (data.data ?? data) as Record<string, unknown>
    const token = (inner.access_token ?? inner.token) as string | undefined
    const userId = inner.user_id ?? inner.id ?? (inner.user as Record<string, unknown> | undefined)?.id

    if (!token) this.error(`Unexpected response: ${JSON.stringify(data)}`)

    saveCredentials({token, user_id: userId ? String(userId) : undefined}, baseUrl)
    // your username, for writing your own faces with their owner (@you~alice)
    await myUsername(new HwClient(baseUrl, token, undefined, undefined, false, true))
    const result = {status: 'logged_in', user_id: userId}
    if (!this.jsonEnabled()) this.printHuman(result)
    return result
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
    O.saveTokens(baseUrl, tokens, userId)
    saveConfig({username: undefined, username_for: undefined})
    await myUsername(new HwClient(baseUrl, tokens.access_token, undefined, undefined, false, true)).catch(() => undefined)
    const result = {status: 'logged_in', method: 'device', user_id: userId}
    if (!this.jsonEnabled()) this.printHuman(result)
    return result
  }
}

/** Open a link already checked by browserUrl. Never through a shell: on Windows
 * `cmd /c start` would read & and | in the link as commands. */
function openInBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  try {
    const child = spawn(cmd, args, {stdio: 'ignore', detached: true})
    child.on('error', () => { /* no browser here: the link is printed above */ })
    child.unref()
  } catch {
    // the link is printed above
  }
}
