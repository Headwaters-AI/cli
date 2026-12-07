import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, asFlag, compact, keyList, premiseValue, stateIdFlag} from '../../foreman.js'

export default class PremiseEdit extends ReplyCommand {
  static description =
    'Change a premise; fails if the key does not exist. Only what you give changes. A test run is an edit: ' +
    '--status verified|invalidated --tested <candidate> --evidence "<what the run showed>". Filling a premise is ' +
    '--value with --await none. A goal\'s new value sets its refinement back to incomplete. The tree is yours to ' +
    'shape: --op switches all of a premise\'s children between AND and OR, and --and or --or moves a premise ' +
    'under another parent, keeping its own children. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "each guest can eat each dish" --status verified --tested "the vegan menu" --evidence "every dish checked"',
    '<%= config.bin %> <%= command.id %> "the budget" --value "60 euros" --await none --said "Sixty euros."',
    '<%= config.bin %> <%= command.id %> "the menu" --key "what we serve"',
    '<%= config.bin %> <%= command.id %> "the menu" --note "ask about allergies too"',
    '<%= config.bin %> <%= command.id %> "the dinner is planned" --op and',
    '<%= config.bin %> <%= command.id %> "the wine" --and "the menu"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ...asFlag,
    value: Flags.string({description: 'Its new value: JSON when it is JSON, text otherwise.'}),
    key: Flags.string({description: 'Rename it to this key; its edges, claims and messages follow.'}),
    status: Flags.string({description: 'stated, verified, assumed, unresolved or invalidated.'}),
    description: Flags.string({description: 'What the premise is, in a line.'}),
    await: Flags.string({description: 'What it waits on: human, environment, a test\'s key, or none.'}),
    tested: Flags.string({description: 'With --status on a test: the candidate the run was on.'}),
    evidence: Flags.string({description: 'What a test run showed (stored as a message).'}),
    note: Flags.string({description: 'A note about the premise: written as a message item linked to it.'}),
    on: Flags.string({description: 'Replace the inputs it reads: premise keys, or decision, choices or option ids, comma separated (repeatable).', multiple: true}),
    refinement: Flags.string({description: 'complete or incomplete: whether its refinement is sufficient (what state:refine records).', options: ['complete', 'incomplete']}),
    said: Flags.string({description: 'The human\'s words behind this change.'}),
    op: Flags.string({description: 'Switch all its children to sub-goals that are all needed (and) or alternatives, one of which settles it (or).', options: ['and', 'or']}),
    and: Flags.string({description: 'Move it under this parent as a sub-goal (AND), off the parent it had.', exclusive: ['or']}),
    or: Flags.string({description: 'Move it under this parent as an alternative (OR), off the parent it had.', exclusive: ['and']}),
  }

  static args = {key: Args.string({description: 'The premise to change.', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(PremiseEdit)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const body = compact({
      value: flags.value === undefined ? undefined : premiseValue(flags.value),
      to: flags.key,
      status: flags.status,
      description: flags.description,
      await: flags.await,
      tested: flags.tested,
      evidence: flags.evidence,
      on: flags.on === undefined ? undefined : (keyList(flags.on, '--on') ?? []),
      refinement: flags.refinement,
      said: flags.said,
      op: flags.op,
      and: flags.and,
      or: flags.or,
      as: flags.as,
    })
    const note = flags.note === undefined ? undefined
      // a note is a message item about the premise, under its new key when it is renamed
      : compact({type: 'message', role: 'assistant', content: flags.note, about: [flags.key ?? args.key], as: flags.as})
    const changes = Object.keys(body).some((k) => k !== 'as')
    if (!changes && !note) this.error('Nothing to change: give a field to change, or --note.')
    let out: Record<string, unknown> = {}
    if (changes) {
      out = await this.reply(client, 'PATCH', this.itemPath(id, args.key), {body})
      if (process.exitCode) return out
    }
    if (note) {
      if (changes && !this.jsonEnabled()) this.log('')
      const got = await this.reply(client, 'POST', this.statePath(id, '/items'), {body: note})
      out = changes ? {...out, note: (got.items as unknown[] | undefined)?.[0] ?? got} : got
    }
    return out
  }
}
