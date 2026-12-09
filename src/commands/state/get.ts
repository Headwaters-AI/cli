import {Args, Flags} from '@oclif/core'
import {CONVERSATIONS_PATH} from '../../conversation.js'
import {seg} from '../../utils.js'
import {BaseCommand} from '../../base.js'
import {splitKeys} from '../../causal-state.js'
import {partLines} from '../../state-parts.js'
import {ReplyCommand, formatFlags, formatOf, stateIdFlag} from '../../foreman.js'

export default class StateGet extends ReplyCommand {
  static description =
    'Read a state. With no key, the whole proof: one line per premise, numbered (1, 1.2, 1.2.1), [x] proved, ' +
    '[ ] open, [-] refuted, the operator on each parent, candidates highest p first; then the last line: proved, ' +
    'refuted or open, the next candidate to try, and what would prove it. With a key, that premise and its ' +
    'branch, numbered the same way, then every message linked to it in full (what the human said, notes, ' +
    'evidence): --depth N levels (default all), --up the path from its root down to it. --query: the premises ' +
    'that best match a text, by meaning (limited to the branch when a key is given). --context writes the same ' +
    'selection for a model, each premise with what it says: send that to a model as the state. ' +
    'The parts a model call can read (see --causal-state on the model commands) are read here too: --graph (every ' +
    'premise in force), --log (the log, newest first, paged with --limit and --after), --keys (those premises and what ' +
    'relates to them), --query, --synopsis (each goal, and what can be worked on now). --at <id> reads them as they ' +
    'stood after that log item. --input shows the exact text a model would read for the parts named (--chat: the ' +
    'messages a chat call would receive). Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --query "dietary needs"',
    '<%= config.bin %> <%= command.id %> "the menu" --up --context',
    '<%= config.bin %> <%= command.id %> --problog > proof.pl',
    '<%= config.bin %> <%= command.id %> --keys "the venue" --keys "the team"',
    '<%= config.bin %> <%= command.id %> --log --limit 10',
    '<%= config.bin %> <%= command.id %> --synopsis',
    '<%= config.bin %> <%= command.id %> --graph --at dec_h1',
    '<%= config.bin %> <%= command.id %> --keys "the venue" --input',
    '<%= config.bin %> <%= command.id %> "the dinner is planned" --depth 2',
    '<%= config.bin %> <%= command.id %> "the menu" --up',
    '<%= config.bin %> <%= command.id %> "the menu" --query "allergies"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ...formatFlags,
    query: Flags.string({description: 'The premises that best match this text, by meaning (in the key\'s branch when a key is given).'}),
    depth: Flags.integer({description: 'With a key: how many levels below it, 0 to 50. Default: all.', min: 0, max: 50}),
    up: Flags.boolean({description: 'With a key: the path from its root down to it, instead of its branch.', default: false}),
    graph: Flags.boolean({description: 'Every premise in force, once, each with its kind, needs, status and context.', default: false}),
    log: Flags.boolean({description: 'The log, newest first (--order asc: oldest first).', default: false}),
    keys: Flags.string({description: 'These premises and what relates to them (comma separated, repeatable; a key holding a comma goes in double quotes).', multiple: true}),
    synopsis: Flags.boolean({description: 'Each goal, the facts, and what can be worked on now.', default: false}),
    at: Flags.string({description: 'Read the parts as they stood after this log item (an id).'}),
    input: Flags.boolean({description: 'Show the exact text a model would read for the parts named, instead of the parts.', default: false}),
    chat: Flags.boolean({description: 'With --input: the messages a chat call would receive, instead of the text of the other routes.', default: false, dependsOn: ['input']}),
    limit: Flags.integer({description: 'With --log: entries per page, 1 to 100.', min: 1, max: 100}),
    after: Flags.string({description: 'With --log: start after this log item\'s id.'}),
    order: Flags.string({description: 'With --log: desc (newest first, the default) or asc.', options: ['asc', 'desc']}),
    all: Flags.boolean({description: 'Also premises pruned by an earlier version.', default: false}),
  }

  static args = {key: Args.string({description: 'A premise. Left out, the whole proof.', required: false})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateGet)
    const client = this.makeClient(flags)
    const key = args.key
    // the parts a model call can read: GET /v1/states/{id}
    const parts = flags.graph || flags.log || flags.keys !== undefined || flags.synopsis || flags.at !== undefined || flags.input
    if (parts) {
      if (key !== undefined || flags.depth !== undefined || flags.up || flags.all) {
        this.error('--graph, --log, --keys, --synopsis, --at and --input read the state\'s parts: leave out the premise argument, --depth, --up and --all (--keys names premises).')
      }
      if (flags.context || flags.problog || flags.dot) this.error('--context, --problog and --dot read the older formats: leave out --graph, --log, --keys, --synopsis, --at and --input.')
      const params: Record<string, string | string[]> = {}
      if (flags.graph) params.graph = 'true'
      if (flags.log) params.log = 'true'
      if (flags.synopsis) params.synopsis = 'true'
      if (flags.query) params.query = flags.query
      const keys = splitKeys(flags.keys)
      if (keys) params.keys = keys
      if (flags.at) params.at = flags.at
      if (flags.input) { params.format = 'input'; if (flags.chat) params.route = 'chat' }
      if (flags.limit !== undefined) params.limit = String(flags.limit)
      if (flags.after) params.after = flags.after
      if (flags.order) params.order = flags.order
      const got = await client.stateReply('GET', `${CONVERSATIONS_PATH}/${seg(this.stateId(flags))}`, {params})
      if (!got.ok) {
        process.exitCode = 1
        if (this.jsonEnabled()) return {...got.data, error: {message: got.data.error ?? got.data.detail, status: got.status}}
        process.stderr.write(`HTTP ${got.status}: ${String(got.data.error ?? got.data.detail ?? JSON.stringify(got.data))}\n`)
        return got.data
      }
      if (!this.jsonEnabled()) for (const l of partLines(got.data)) this.log(l)
      return got.data
    }
    if (key === undefined && (flags.depth !== undefined || flags.up)) this.error('--depth and --up read one premise\'s branch: name the premise.')
    const params: Record<string, string> = key === undefined ? {} : {key}
    params.format = formatOf(flags, this.jsonEnabled())
    if (flags.depth !== undefined) params.depth = String(flags.depth)
    if (flags.up) params.up = 'true'
    if (flags.query) params.query = flags.query
    if (flags.all) params.all = 'true'
    return this.reply(client, 'GET', this.statePath(this.stateId(flags), '/items'), {params})
  }
}
