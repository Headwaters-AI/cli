import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, compact, stateIdFlag} from '../../foreman.js'

export default class StateTask extends ReplyCommand {
  static description =
    'Give an agent a premise\'s branch (it and everything AND/OR under it, never its inputs) for 30 minutes, or --ttl ' +
    'seconds, with the prompt it was given (--prompt), the virtual models it may call (--model), the ' +
    'cookbooks it reads (--cookbook) and rules for using them (--rules). While it holds, a write into the branch by ' +
    'anyone but <who> (their --author) is refused. Tasking it again renews it. --release releases the tasks on it; ' +
    '--release --author <name> releases every task that author holds, which the session-end hook runs for the agent ' +
    'it names. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "the menu" builder-A',
    '<%= config.bin %> <%= command.id %> "the deck is approved" deck-agent --prompt "Design the deck from the brief" ' +
      '--model "@me~me:maestro-1/gpt-6.2-sol" --cookbook design',
    '<%= config.bin %> <%= command.id %> "the menu" --release',
    '<%= config.bin %> <%= command.id %> --release --author "$HEADWATERS_AGENT"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    release: Flags.boolean({description: 'Release the tasks on it (only <who>\'s, when given).', default: false}),
    author: Flags.string({
      description: 'With --release and no key: release every task this author holds, taken under its name or sent ' +
        'with it as the writer (what the session-end hook runs).',
      dependsOn: ['release'],
    }),
    ttl: Flags.integer({description: 'How long it holds, in seconds (default 1800, at most 86400).', min: 1, max: 86400}),
    prompt: Flags.string({description: 'What the agent was asked to do: the prompt it was given.', exclusive: ['release']}),
    model: Flags.string({
      description: 'A virtual model it may call, whole (@owner~face:maestro-1/<decoder>) or any part of one: @owner, @owner~face, @owner~face:maestro-1, maestro-1/<decoder>, <decoder>, @owner/<decoder>, @owner~face/<decoder> (repeatable).',
      multiple: true,
      exclusive: ['release'],
    }),
    cookbook: Flags.string({description: 'A cookbook it reads (repeatable).', multiple: true, exclusive: ['release']}),
    rules: Flags.string({description: 'Rules for using those models and cookbooks.', exclusive: ['release']}),
  }

  static args = {
    key: Args.string({description: 'The premise.', required: false}),
    who: Args.string({description: 'Who takes it: the name their writes carry as --author.', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateTask)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    if (flags.release && flags.author && !args.key) {
      return this.reply(client, 'POST', this.statePath(id, '/release-all'), {body: {author: flags.author}})
    }

    if (!args.key) this.error('Name the premise: hwai state:task "<key>" <who>')
    if (flags.release) return this.reply(client, 'POST', this.statePath(id, '/release'), {body: compact({key: args.key, author: args.who})})
    if (!args.who) this.error('Name who takes it: hwai state:task "<key>" <who>')
    return this.reply(client, 'POST', this.statePath(id, '/task'), {body: compact({
      key: args.key, author: args.who, ttl_seconds: flags.ttl, prompt: flags.prompt, models: flags.model,
      cookbooks: flags.cookbook, rules: flags.rules,
    })})
  }
}
