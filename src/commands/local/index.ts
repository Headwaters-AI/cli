import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'

export default class Local extends BaseCommand {
  static description = 'Open Headwaters Local: the Headwaters app, run on this computer and signed in through hwai. ' +
    'The first time, it is downloaded from its public releases and checked against their checksum. ' +
    'Signed out, it opens on the log-in page, then goes on to your dashboard. --kill closes it.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --kill',
    '<%= config.bin %> <%= command.id %> --update',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    kill: Flags.boolean({description: 'Close Headwaters Local', exclusive: ['update', 'port']}),
    update: Flags.boolean({description: 'Look for a newer version now rather than once a day, and install it'}),
    port: Flags.integer({description: 'The port to run it on (default 4747)', min: 1024, max: 65_535}),
    'no-browser': Flags.boolean({description: 'Print the link instead of opening it'}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(Local)
    const L = await import('../../local.js')

    if (flags.kill) {
      const closed = await L.stopAll()
      const result = {status: closed ? 'closed' : 'not_running'}
      if (!this.jsonEnabled()) this.log(closed ? 'Headwaters Local is closed.' : 'Headwaters Local is not running.')
      return result
    }

    const say = (line: string): void => {
      if (!this.jsonEnabled()) process.stderr.write(`${line}\n`)
    }

    const {url, version, started} = await L.open({port: flags.port, update: flags.update, say})

    if (!flags['no-browser']) {
      const {openInBrowser} = await import('../../open.js')
      openInBrowser(url)
    }

    const result = {status: started ? 'started' : 'running', version}
    if (!this.jsonEnabled()) {
      // the link is a secret until a browser opens it: printed only when it is not opened here
      if (flags['no-browser']) process.stderr.write(`\nOpen this link on this computer. It works once:\n\n    ${url}\n\n`)
      this.log(`Headwaters Local ${version} is ${started ? 'open' : 'already running, and opened'}. Close it with: hwai local --kill`)
    }

    return flags['no-browser'] ? {...result, url} : result
  }
}
