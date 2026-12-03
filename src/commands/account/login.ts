import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError, HwClient} from '../../client.js'
import {saveCredentials, resolveBaseUrl} from '../../config.js'
import {myUsername} from '../../me.js'

export default class AuthLogin extends BaseCommand {
  static description = 'Sign in with your username or your email, and save the session. Asks for the password without showing it.'

  static examples = [
    '<%= config.bin %> <%= command.id %> alice',
    '<%= config.bin %> <%= command.id %> alice@example.com',
  ]

  // a username never contains "@", so the server tells the two apart; both go in the one field
  static args = {
    account: Args.string({description: 'Your username, or your email', required: true}),
  }

  static flags = {
    ...BaseCommand.baseFlags,
    password: Flags.string({description: 'Account password. Leave it out to be asked for it, without it showing as you type'}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(AuthLogin)
    const password = await this.secretOrPrompt(flags.password, 'password', 'Password')
    const baseUrl = resolveBaseUrl(flags['base-url'])
    const {HwClient} = await import('../../client.js')
    const client = new HwClient(baseUrl)

    let data: Record<string, unknown>
    try {
      data = (await client.postNoAuth('/auth/login', {
        email: args.account.trim(),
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
    await myUsername(new HwClient(baseUrl, token))
    const result = {status: 'logged_in', user_id: userId}
    if (!this.jsonEnabled()) this.printHuman(result)
    return result
  }
}
