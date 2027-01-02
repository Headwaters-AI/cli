import {BaseCommand} from '../../base.js'
import {resolveBaseUrl, resolveCredentials} from '../../config.js'
import {ACCESS_PREFIX, refreshSaved, savedTokenStale} from '../../oauth.js'

export default class AccountToken extends BaseCommand {
  static description =
    'Print the token of your sign-in, renewed if it is about to run out, for a program on this machine that calls the API as you. ' +
    'Anyone who has it can use your account until it runs out, so pass it to the program and do not save or paste it. An API key is never printed.'

  static examples = ['TOKEN=$(<%= config.bin %> account:token)']

  static flags = {
    ...BaseCommand.baseFlags,
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(AccountToken)
    const baseUrl = resolveBaseUrl(flags['base-url'])
    const {token, tokenSaved, withheld} = resolveCredentials(flags, baseUrl)
    if (!token) this.error(withheld ?? 'Not signed in. Sign in with: hwai account:login')

    const renew = tokenSaved && token.startsWith(ACCESS_PREFIX) && savedTokenStale()
    const current = renew ? await refreshSaved(baseUrl, token) : token
    if (!this.jsonEnabled()) this.log(current)
    return {token: current, base_url: baseUrl}
  }
}
