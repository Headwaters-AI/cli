import {BaseCommand} from '../../base.js'
import {clearConfig, resolveBaseUrl} from '../../config.js'

export default class AuthLogout extends BaseCommand {
  static description = 'Clear saved credentials, and end a browser or --device sign-in on the server too'

  static flags = {
    ...BaseCommand.baseFlags,
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(AuthLogout)
    const {revokeSaved} = await import('../../oauth.js')
    // a browser or device sign-in is ended where it was made, not only forgotten here
    const revoked = await revokeSaved(resolveBaseUrl(flags['base-url']))
    clearConfig()
    const kept = ['HEADWATERS_TOKEN', 'HEADWATERS_API_KEY'].filter((k) => process.env[k])
    this.log(revoked ? 'Logged out. The sign-in was ended and credentials cleared.' : 'Logged out. Credentials cleared.')
    if (kept.length) this.log(`You are still signed in here: ${kept.join(' and ')} ${kept.length > 1 ? 'are' : 'is'} set in your shell. Unset ${kept.length > 1 ? 'them' : 'it'}, and take ${kept.length > 1 ? 'them' : 'it'} out of your shell profile.`)
    return {status: 'logged_out', revoked, ...(kept.length ? {still_set: kept} : {})}
  }
}
