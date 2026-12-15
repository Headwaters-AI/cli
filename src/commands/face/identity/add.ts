import {Args} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {seg, shownFace} from '../../../utils.js'

export default class FaceIdentityAdd extends BaseCommand {
  static description =
    'Say that a name, email, phone number or handle means one of your faces, so hwai face:whois finds the face ' +
    'from it (for example, from the sender of a message). <kind> is name, email, phone (international form, + and ' +
    'the country code) or handle. Stored lowercased; a value means one face of yours. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> investor email investor@example.com',
    '<%= config.bin %> <%= command.id %> investor phone "+1 415 555 0123"',
    '<%= config.bin %> <%= command.id %> investor name "Pat Investor"',
  ]

  static flags = {...BaseCommand.baseFlags}

  static args = {
    alias: Args.string({description: 'Your face', required: true}),
    kind: Args.string({description: 'name, email, phone or handle', required: true, options: ['name', 'email', 'phone', 'handle']}),
    value: Args.string({description: 'The name, email, phone number or handle', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceIdentityAdd)
    const client = this.makeClient(flags)
    let data: {value: string; added: boolean}
    try {
      data = (await client.post(`/v1/faces/${seg(args.alias)}/identities`, {body: {kind: args.kind, value: args.value}})) as {value: string; added: boolean}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    this.log(data.added ? `${args.kind} ${data.value} now means ${shownFace(args.alias)}.` : `${args.kind} ${data.value} already means ${shownFace(args.alias)}.`)
    return data
  }
}
