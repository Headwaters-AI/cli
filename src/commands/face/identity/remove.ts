import {Args} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {seg, shownFace} from '../../../utils.js'

export default class FaceIdentityRemove extends BaseCommand {
  static description = 'Take a name, email, phone number or handle off one of your faces. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> investor email investor@example.com']

  static flags = {...BaseCommand.baseFlags}

  static args = {
    alias: Args.string({description: 'Your face', required: true}),
    kind: Args.string({description: 'name, email, phone or handle', required: true, options: ['name', 'email', 'phone', 'handle']}),
    value: Args.string({description: 'The value, as it was set', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceIdentityRemove)
    const client = this.makeClient(flags)
    let data: unknown
    try {
      data = await client.delete(`/v1/faces/${seg(args.alias)}/identities/${seg(args.kind)}/${seg(args.value)}`)
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (!this.jsonEnabled()) this.log(`Took ${args.kind} ${args.value} off ${shownFace(args.alias)}.`)
    return data
  }
}
