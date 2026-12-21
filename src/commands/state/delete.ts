import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, asFlag, authorOf, compact, proposeFlag, stateIdFlag} from '../../foreman.js'

export default class PremiseDelete extends ReplyCommand {
  static description = 'Remove a premise and its edges. Its history keeps it; no status changes, nothing cascades. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> "the old menu"']

  static flags = {...BaseCommand.baseFlags, ...stateIdFlag, ...asFlag, ...proposeFlag}

  static args = {key: Args.string({description: 'The premise to remove.', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(PremiseDelete)
    const client = this.makeClient(flags)
    const params: Record<string, string> = {}
    // the delete route takes the writer as `as` only (its query has no `author` yet)
    const author = authorOf(flags)
    if (flags.propose !== undefined) {
      return this.reply(client, 'POST', this.statePath(this.stateId(flags), '/proposals'),
        {body: compact({ops: [{op: 'delete', key: args.key, author}], note: flags.propose, author})})
    }
    if (author) params.as = author
    return this.reply(client, 'DELETE', this.itemPath(this.stateId(flags), args.key), {params})
  }
}
