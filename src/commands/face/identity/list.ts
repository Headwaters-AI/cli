import {Args} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {seg, shownFace} from '../../../utils.js'

export default class FaceIdentityList extends BaseCommand {
  static description = 'List the names, emails, phone numbers and handles that mean one of your faces. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> investor']

  static flags = {...BaseCommand.baseFlags}

  static args = {alias: Args.string({description: 'Your face', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceIdentityList)
    const client = this.makeClient(flags)
    let data: {data: {kind: string; value: string}[]}
    try {
      data = (await client.get(`/v1/faces/${seg(args.alias)}/identities`)) as {data: {kind: string; value: string}[]}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    if (data.data.length === 0) this.log(`Nothing is set on ${shownFace(args.alias)}. Add one: hwai face:identity:add ${args.alias} email <address>`)
    for (const i of data.data) this.log(`${i.kind.padEnd(7)} ${i.value}`)
    return data
  }
}
