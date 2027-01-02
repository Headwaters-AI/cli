import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError, HwClient} from '../../client.js'
import {resolveBaseUrl} from '../../config.js'
import {readInput} from '../../utils.js'
import {createAccount, passwordNeeds, usernameFits} from '../../sign-in.js'

export default class AuthRegister extends BaseCommand {
  static description = 'Create a new Headwaters account'

  static flags = {
    ...BaseCommand.baseFlags,
    email: Flags.string({description: 'Email address', required: true}),
    password: Flags.string({
      description:
        'Password: 8 to 64 characters, with an uppercase letter, a lowercase letter, a digit and a special character. ' +
        'Leave it out to be asked for it, without it showing as you type, or "-" to read it from stdin. ' +
        'Written here, other programs on this computer can see it',
    }),
    username: Flags.string({
      description: 'Username: 3 to 32 characters, starting with a lowercase letter, then lowercase letters, numbers or underscores (no dashes). It can never be changed',
      required: true,
    }),
    plan: Flags.string({
      description:
        'Plan to subscribe to: "free" ($5 activation, then pay as you go), "connect" ($17/mo) or "pro" ' +
        '($49/mo), neither with an activation fee',
      options: ['free', 'connect', 'pro'],
      default: 'free',
    }),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(AuthRegister)
    // The server's rules, checked first so a typo is not a validator error.
    if (!usernameFits(flags.username)) {
      this.error('--username must be 3 to 32 characters, start with a lowercase letter, and use only lowercase letters, numbers or underscores (no dashes).')
    }
    const password = flags.password === '-'
      ? (await readInput('-')).replace(/\r?\n$/, '')
      : await this.secretOrPrompt(flags.password, 'password', 'Password')
    const missing = passwordNeeds(password)
    if (missing.length > 0) this.error(`The password needs ${missing.join(', ')}.`)

    const baseUrl = resolveBaseUrl(flags['base-url'])
    let inner: Record<string, unknown>
    let token: string
    try {
      ({data: inner, token} = await createAccount(baseUrl, {username: flags.username, email: flags.email, password}))
    } catch (err) {
      if (err instanceof HwAPIError) {
        this.error(`Registration failed (${err.statusCode}): ${err.message}`)
      }

      throw err
    }

    const result: Record<string, unknown> = {
      status: 'registered',
      user_id: inner.user_id,
    }

    // Get the appropriate checkout URL based on plan
    if (token) {
      const authedClient = new HwClient(baseUrl, token)

      if (flags.plan === 'connect' || flags.plan === 'pro') {
        // A subscription, with no $5 activation needed
        try {
          const checkoutResp = await authedClient.post(`/v1/billing/checkout?plan=${flags.plan}&source=cli`) as Record<string, unknown>
          result.checkout_url = checkoutResp.checkout_url
          result.plan = flags.plan
          result.amount = flags.plan === 'pro' ? '$49/mo' : '$17/mo'
        } catch (err) {
          if (err instanceof HwAPIError) {
            result.checkout_error = `Failed to get ${flags.plan === 'pro' ? 'Pro' : 'Connect'} checkout URL: ${err.message}`
          }
        }
      } else {
        // Free plan: $5 activation
        if (inner.activation_checkout_url) {
          result.checkout_url = inner.activation_checkout_url
          result.plan = 'free'
          result.amount = '$5 (added as API credits)'
        } else {
          try {
            const activate = await authedClient.post('/v1/billing/activate') as Record<string, unknown>
            result.checkout_url = activate.checkout_url
            result.plan = 'free'
            result.amount = '$5 (added as API credits)'
          } catch (err) {
            if (err instanceof HwAPIError) {
              result.checkout_error = `Failed to get activation URL: ${err.message}`
            }
          }
        }
      }
    }

    if (!this.jsonEnabled()) this.printHuman(result)
    return result
  }
}
