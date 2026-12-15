import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'

export default class StatePublish extends ReplyCommand {
  static description =
    'Publish a state so EVERY account can read it by its id and fork it; only you and the accounts it is shared ' +
    'with can write it. A published state is not listed for anyone. --off withdraws it. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> --yes', '<%= config.bin %> <%= command.id %> --off']

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    off: Flags.boolean({description: 'Withdraw it: only its owner and the accounts it is shared with can read it', default: false}),
    yes: Flags.boolean({description: 'Skip confirmation', default: false}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StatePublish)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    if (!flags.off && !flags.yes) this.error(`This lets every account read state ${id}. Re-run with --yes to confirm.`)
    let data: Record<string, unknown>
    try {
      data = (await client.patch(this.statePath(id, '/publish'), {body: {published: !flags.off}})) as Record<string, unknown>
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    this.log(flags.off ? `State ${id} is no longer published.` : `State ${id} is published: every account can read and fork it by its id.`)
    return data
  }
}
