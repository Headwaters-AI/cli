import {Args} from '@oclif/core'
import {BaseCommand} from '../../../../base.js'
import {HwAPIError} from '../../../../client.js'
import {ReplyCommand, stateIdFlag} from '../../../../foreman.js'

export default class StateThingLocationRemove extends ReplyCommand {
  static description =
    'Take a location off a thing: one of yours, or, as the state\'s owner, a shared one (ids from hwai ' +
    'state:thing:list). Free.'

  static examples = ['<%= config.bin %> <%= command.id %> deck-v2 loc_AbC123']

  static flags = {...BaseCommand.baseFlags, ...stateIdFlag}

  static args = {
    handle: Args.string({description: 'The thing (with or without the #)', required: true}),
    location: Args.string({description: 'The location id (loc_...)', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateThingLocationRemove)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const handle = args.handle.replace(/^#/, '')
    let data: unknown
    try {
      data = await client.delete(this.statePath(id, `/things/${encodeURIComponent(handle)}/locations/${encodeURIComponent(args.location)}`))
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (!this.jsonEnabled()) this.log(`Took ${args.location} off #${handle}.`)
    return data
  }
}
