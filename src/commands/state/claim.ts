import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, compact, stateIdFlag} from '../../foreman.js'

export default class PremiseClaim extends ReplyCommand {
  static description =
    'Claim a premise\'s branch (it and everything AND/OR under it, never its inputs) for 30 minutes, or --ttl ' +
    'seconds; a write into it by anyone but <who> (their --author) is refused. Claiming it again renews it. --release ' +
    'releases the claims on it; --release --author <name> releases every claim that author holds, which the ' +
    'session-end hook runs for the agent it names. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "the menu" builder-A',
    '<%= config.bin %> <%= command.id %> "the menu" --release',
    '<%= config.bin %> <%= command.id %> --release --author builder-A',
    '<%= config.bin %> <%= command.id %> --release --author "$HEADWATERS_AGENT"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    release: Flags.boolean({description: 'Release the claims on it (only <who>\'s, when given).', default: false}),
    author: Flags.string({
      description: 'With --release and no key: release every claim this author holds, taken under its name or sent ' +
        'with it as the writer (what the session-end hook runs).',
      dependsOn: ['release'],
    }),
    agent: Flags.string({description: 'Deprecated: the older name of --author.', hidden: true, deprecated: {to: 'author'}, dependsOn: ['release'], exclusive: ['author']}),
    ttl: Flags.integer({description: 'How long it holds, in seconds (default 1800, at most 86400).', min: 1, max: 86400}),
  }

  static args = {
    key: Args.string({description: 'The premise.', required: false}),
    who: Args.string({description: 'Who claims it: the name their writes carry as --author.', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(PremiseClaim)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const all = flags.author ?? flags.agent
    if (flags.release && all && !args.key) return this.reply(client, 'POST', this.statePath(id, '/release-all'), {body: {author: all}})
    if (!args.key) this.error('Name the premise: hwai state:claim "<key>" <who>')
    if (flags.release) return this.reply(client, 'POST', this.statePath(id, '/release'), {body: compact({key: args.key, author: args.who})})
    if (!args.who) this.error('Name who claims it: hwai state:claim "<key>" <who>')
    return this.reply(client, 'POST', this.statePath(id, '/claim'), {body: compact({key: args.key, author: args.who, ttl_seconds: flags.ttl})})
  }
}
