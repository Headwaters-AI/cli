import {Args, Flags} from '@oclif/core'
import {refsOf} from '../../feeds/files.js'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, proposeFlag, asFlag, authorOf, compact, contextOf, keyList, premiseValue, stateIdFlag, ttlFlag, ttlOf} from '../../foreman.js'

export default class PremiseEdit extends ReplyCommand {
  static description =
    'Change a premise; fails if the key does not exist. Only what you give changes. A test run is an edit: ' +
    '--status verified|refuted --context <id of what it showed> (or --note <what it showed>). On any other premise ' +
    '--status is an authority\'s verdict and needs --said (their words, or a msg_ id). --kind changes what it is, --needs replaces ' +
    'what it needs (one AND/OR expression over keys), --reads replaces what a test checks. The reply shows the ' +
    'value it replaced (was) and what the change reopened: run those tests again. Filling a premise is ' +
    '--value with --await none. A goal\'s new value sets its refinement back to incomplete. The tree is yours to ' +
    'shape: --op switches all of a premise\'s children between AND and OR, and --and or --or moves a premise ' +
    'under another parent, keeping its own children. --ttl sets how long a verification holds (none: never expires); ' +
    'verifying it again restarts the clock. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "each guest can eat each dish" --status verified --context msg_abc123',
    '<%= config.bin %> <%= command.id %> "the venue" --needs \'"the hotel" | "the town hall"\' --context dec_h1',
    '<%= config.bin %> <%= command.id %> "the budget" --value "11,000 for everything" --said msg_abc123',
    '<%= config.bin %> <%= command.id %> "the budget" --value "60 euros" --await none --said "Sixty euros."',
    '<%= config.bin %> <%= command.id %> "the menu" --key "what we serve"',
    '<%= config.bin %> <%= command.id %> "the menu" --note "ask about allergies too"',
    '<%= config.bin %> <%= command.id %> "the dinner is planned" --op and',
    '<%= config.bin %> <%= command.id %> "the wine" --and "the menu"',
    '<%= config.bin %> <%= command.id %> "the door is locked" --status verified --context msg_abc123 --ttl 3600',
    '<%= config.bin %> <%= command.id %> "the door is locked" --ttl none',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ...asFlag,
    ...ttlFlag,
    ...proposeFlag,
    value: Flags.string({description: 'Its new value: JSON when it is JSON, text otherwise.'}),
    key: Flags.string({description: 'Rename it to this key; its edges, tasks and messages follow.'}),
    kind: Flags.string({description: 'What it is: goal, condition, fact (stated by an authority) or test.', options: ['goal', 'condition', 'fact', 'test']}),
    needs: Flags.string({description: 'Replace what it needs: one AND/OR expression over premise keys, quoted keys joined by & and |: \'"a" & ("b" | "c")\'.'}),
    reads: Flags.string({description: 'Replace what a test checks: premise keys, comma separated (repeatable).', multiple: true}),
    context: Flags.string({description: 'What it was changed from, by reference: the id of a log item (msg_, dec_, cho_, opt_, a tool result) (repeatable). Free text is sent as a note.', multiple: true}),
    complete: Flags.boolean({description: 'Mark its refinement complete (--no-complete: not yet).', allowNo: true}),
    status: Flags.string({description: 'verified, refuted or open. A test: its result. Any other premise: an authority\'s verdict, with --said. (stated, assumed, unresolved, invalidated still work.) A proposed goal: stated spawns it, with no --said.'}),
    description: Flags.string({description: 'What the premise is, in a line.'}),
    await: Flags.string({description: 'What it waits on: authority, environment, a test\'s key, or none.'}),
    'await-from': Flags.string({description: 'With a wait: the date (2027-03-10) or ISO time before which there is nothing to do about it. Until then it is waiting, not blocked. none clears it.'}),
    ref: Flags.string({description: 'A source it was read from: a path on this machine (kept as its file:// URI and the hash of it now) or a URI (repeatable). When a sync reports that source at a new version, the premise is open again. none clears them.', multiple: true}),
    tested: Flags.string({description: 'With --status on a test: the candidate the run was on.'}),
    evidence: Flags.string({description: 'What a test run showed (stored as a message).'}),
    note: Flags.string({description: 'Free text it was changed from (a paraphrase or a remark), kept in its context as a note.'}),
    on: Flags.string({description: 'Deprecated: replace the inputs it reads (a test\'s go in --reads).', multiple: true, hidden: true}),
    refinement: Flags.string({description: 'complete or incomplete: whether you judge its children are enough.', options: ['complete', 'incomplete']}),
    said: Flags.string({description: 'An authority\'s words behind this change, or the id (msg_...) of a message of theirs already in the log.'}),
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
      key: flags.key,
      status: flags.status,
      description: flags.description,
      await: flags.await === 'human' ? 'authority' : flags.await,
      await_from: flags['await-from'] === 'none' ? null : flags['await-from'],
      tested: flags.tested,
      evidence: flags.evidence,
      kind: flags.kind,
      needs: flags.needs,
      reads: flags.reads === undefined ? undefined : (keyList(flags.reads, '--reads') ?? []),
      context: contextOf(flags.context),
      note: flags.note,
      complete: flags.complete,
      on: flags.on === undefined ? undefined : (keyList(flags.on, '--on') ?? []),
      refinement: flags.refinement,
      said: flags.said,
      refs: refsArg(flags.ref, (m) => this.error(m)),
      op: flags.op,
      and: flags.and,
      or: flags.or,
      ttl_seconds: this.ttl(flags.ttl),
      author: authorOf(flags),
    })
    if (!Object.keys(body).some((k) => k !== 'author')) this.error('Nothing to change: give a field to change, or --note.')
    if (flags.propose !== undefined) {
      const {author, ...fields} = body as Record<string, unknown>
      return this.reply(client, 'POST', this.statePath(id, '/proposals'),
        {body: compact({ops: [{op: 'edit', key: args.key, fields}], note: flags.propose, author})})
    }
    return this.reply(client, 'PATCH', this.itemPath(id, args.key), {body})
  }

  private ttl(raw: string | undefined): number | null | undefined {
    try {
      return ttlOf(raw)
    } catch (err) {
      this.error((err as Error).message)
    }
  }
}

/** --ref as the refs field; a path that is not here stops the command */
function refsArg(raw: string[] | undefined, fail: (m: string) => never) {
  try {
    return refsOf(raw)
  } catch (err) {
    return fail((err as Error).message)
  }
}
