import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, compact, stateIdFlag} from '../../foreman.js'

export default class PremiseClaim extends ReplyCommand {
  static description =
    'Claim a premise\'s branch (it and everything AND/OR under it, never its inputs) for 30 minutes, or --ttl ' +
    'seconds; a write into it by anyone but <who> (their --as) is refused. Claiming it again renews it. --release ' +
    'releases the claims on it; --release --agent <name> releases every claim that agent holds, which the ' +
    'session-end hook runs for the agent it names. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "the menu" builder-A',
    '<%= config.bin %> <%= command.id %> "the menu" --release',
    '<%= config.bin %> <%= command.id %> --release --agent builder-A',
    '<%= config.bin %> <%= command.id %> --release --agent "$HEADWATERS_AGENT"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    release: Flags.boolean({description: 'Release the claims on it (only <who>\'s, when given).', default: false}),
    agent: Flags.string({
      description: 'With --release and no key: release every claim this agent holds, taken under its name or sent ' +
        'with it as the writer (what the session-end hook runs). --session is its old name.',
      dependsOn: ['release'],
      aliases: ['session'],
      deprecateAliases: true,
    }),
    ttl: Flags.integer({description: 'How long it holds, in seconds (default 1800, at most 86400).', min: 1, max: 86400}),
  }

  static args = {
    key: Args.string({description: 'The premise.', required: false}),
    who: Args.string({description: 'Who claims it: the name their writes carry as --as.', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(PremiseClaim)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    if (flags.release && flags.agent && !args.key) return this.reply(client, 'POST', this.statePath(id, '/release-all'), {body: {agent: flags.agent}})
    if (!args.key) this.error('Name the premise: hwai state:claim "<key>" <who>')
    if (flags.release) return this.reply(client, 'POST', this.statePath(id, '/release'), {body: compact({key: args.key, agent: args.who})})
    if (!args.who) this.error('Name who claims it: hwai state:claim "<key>" <who>')
    return this.reply(client, 'POST', this.statePath(id, '/claim'), {body: compact({key: args.key, agent: args.who, ttl_seconds: flags.ttl})})
  }
}
