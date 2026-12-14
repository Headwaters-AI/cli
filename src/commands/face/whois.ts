import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'

interface Found {
  kind: string
  value: string
  face: string
}

export default class FaceWhois extends BaseCommand {
  static description =
    'Find which of your faces a name, email, phone number or handle means (set with hwai face:identity:add), as ' +
    '@you~face. Only your own faces are searched. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> d.johnson@example.com', '<%= config.bin %> <%= command.id %> "David Johnson" --kind name']

  static flags = {
    ...BaseCommand.baseFlags,
    kind: Flags.string({description: 'What the value is (default: every kind it can be)', options: ['name', 'email', 'phone', 'handle']}),
  }

  static args = {value: Args.string({description: 'A name, email, phone number or handle', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceWhois)
    const client = this.makeClient(flags)
    let data: {data: Found[]}
    try {
      data = (await client.get('/v1/identities', {params: {value: args.value, ...(flags.kind ? {kind: flags.kind} : {})}})) as {data: Found[]}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    if (data.data.length === 0) this.log(`No face of yours is set to ${args.value}.`)
    for (const f of data.data) this.log(`${f.face}   (${f.kind} ${f.value})`)
    return data
  }
}
