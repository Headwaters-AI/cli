import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {ReplyCommand, stateIdFlag} from '../../../foreman.js'

export default class StateThingVersion extends ReplyCommand {
  static description =
    'Record a new version of a thing by its content hash (a git commit, a file\'s sha256). Every premise read ' +
    'against an earlier version of it is open again until it is read again (hwai state:edit). The version it is ' +
    'at already writes nothing. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> deck-v2 3c07ab19 --note "slide 4 redone"',
    '<%= config.bin %> <%= command.id %> contract "$(shasum -a 256 contract.pdf | cut -c1-64)"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    note: Flags.string({description: 'What changed, at most 256 characters'}),
  }

  static args = {
    handle: Args.string({description: 'The thing, as premises name it (with or without the #)', required: true}),
    hash: Args.string({description: 'Its content hash: 7 to 128 letters, digits or : . _ + / = -', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateThingVersion)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const handle = args.handle.replace(/^#/, '')
    return this.reply(client, 'POST', this.statePath(id, `/things/${encodeURIComponent(handle)}/versions`),
      {body: {hash: args.hash, ...(flags.note ? {note: flags.note} : {})}})
  }
}
