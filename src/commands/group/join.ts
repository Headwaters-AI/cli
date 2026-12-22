import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'

export default class GroupJoin extends BaseCommand {

  static description = `Accept a team invite with the code its email gave

The team then lists you as invited: join it by adding a face of your own
(\`hwai group:add <team id> --face @me~<alias>\`). The code works once.`

  static examples = ['<%= config.bin %> group:join <code>']

  static flags = {...BaseCommand.baseFlags}

  static args = {
    code: Args.string({description: 'The code from the invitation email', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(GroupJoin)
    const client = this.makeClient(flags)
    let data: unknown
    try {
      data = await client.post('/v1/groups/join', {body: {code: args.code.trim()}})
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (this.jsonEnabled()) return data
    const g = data as Record<string, unknown>
    const by = (g.invite as Record<string, unknown> | undefined)?.invited_by
    this.log(`Invited to the team ${g.name} (${g.id})${by ? ` by @${by}` : ''}.`)
    this.log(`Join it: hwai group:add ${g.id} --face @me~<alias>`)
    return data
  }

}
