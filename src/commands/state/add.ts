import fs from 'node:fs'
import {Args, Flags} from '@oclif/core'
import {refsOf} from '../../feeds/files.js'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, asFlag, authorOf, proposeFlag, compact, contextOf, keyList, keyProblem, premiseValue, stateIdFlag, ttlFlag, ttlOf} from '../../foreman.js'

export default class PremiseAdd extends ReplyCommand {
  static description =
    'Add a premise to the state; fails if the key exists (state:edit changes one). --kind: goal (what is wanted), ' +
    'condition (what must hold; the default), fact (stated by an authority, verified by being written) or test (a check ' +
    'whose result settles it). --needs: what it needs, one AND/OR expression over premise keys, e.g. ' +
    '\'"a" & ("b" | "c")\'. --reads: what a test checks. --said: an authority\'s words, or the id (msg_...) of a message ' +
    'of theirs already in the log. --context: what it was written from, by reference: ids of log items (a message, ' +
    'a tool result, a decision, a set of choices); --note: free text it was written from. The reply says what the ' +
    'write reopened. --ttl: how long a verification of it holds, in seconds; after that it reads as expired until it is ' +
    'verified again. --and and --or still join a parent\'s needs. --author: who writes it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "the dinner is planned" "A dinner party for six" --kind goal --said "Plan a dinner party for six."',
    '<%= config.bin %> <%= command.id %> "the guests" "Six, one vegan" --kind fact --said msg_abc123',
    '<%= config.bin %> <%= command.id %> "the venue" "Where we meet" --needs \'"the hotel" | "the town hall"\' --context dec_h1',
    '<%= config.bin %> <%= command.id %> "each guest can eat each dish" "Pass if ..." --kind test --and "the dinner is planned" --reads "the menu,the guests"',
    '<%= config.bin %> <%= command.id %> "the door is locked" "Checked by hand" --kind test --status verified --ttl 3600',
    '<%= config.bin %> <%= command.id %> "the beta is launched" "Launch the beta by March" --kind goal --status proposed',
    '<%= config.bin %> <%= command.id %> "the van is booked" "Book it for Saturday" --and "the move is done" --propose "the mail from the movers says so"',
    '<%= config.bin %> <%= command.id %> --jsonl premises.jsonl',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ...asFlag,
    ...ttlFlag,
    ...proposeFlag,
    key: Flags.string({description: 'The premise key (instead of the first argument).'}),
    value: Flags.string({description: 'Its value (instead of the second argument): JSON when it is JSON, text otherwise.'}),
    and: Flags.string({description: 'The parent it is a sub-goal of (AND).', exclusive: ['or']}),
    or: Flags.string({description: 'The parent it is a candidate for (OR).', exclusive: ['and']}),
    on: Flags.string({description: 'Deprecated: inputs it reads (a test\'s go in --reads, a record it was written from in --context).', multiple: true, hidden: true}),
    kind: Flags.string({description: 'What it is: goal, condition (the default), fact (stated by an authority) or test.', options: ['goal', 'condition', 'fact', 'test']}),
    needs: Flags.string({description: 'What it needs: one AND/OR expression over premise keys, quoted keys joined by & and | (parentheses where they mix): \'"a" & ("b" | "c")\'.'}),
    reads: Flags.string({description: 'A test only: the premise keys it checks, comma separated (repeatable). A key holding a comma goes in double quotes.', multiple: true}),
    context: Flags.string({description: 'What it was written from, by reference: the id of a log item (msg_, dec_, cho_, opt_, a tool result) (repeatable). Free text is sent as a note. An id not in the log is a 404.', multiple: true}),
    note: Flags.string({description: 'Free text it was written from (a paraphrase or a remark), kept in its context as a note.'}),
    role: Flags.string({description: 'Deprecated: the older name of --kind (goal or test).', options: ['goal', 'test'], hidden: true, exclusive: ['kind']}),
    status: Flags.string({description: 'verified, refuted or open (older words, stated, assumed, unresolved, invalidated, still work). A goal added with proposed is only suggested: nothing works on it until it is spawned (state:edit --status stated), and state:delete dismisses it.'}),
    origin: Flags.string({description: 'Deprecated: use --kind (fact for an authority\'s word, condition otherwise).', hidden: true, exclusive: ['kind']}),
    description: Flags.string({description: 'What the premise is, in a line.'}),
    said: Flags.string({description: 'An authority\'s words it comes from, as they said them (stored once, linked), or the id (msg_...) of a message of theirs already in the log.'}),
    await: Flags.string({description: 'What it waits on: authority, environment, a test\'s key, or none.'}),
    'await-from': Flags.string({description: 'With a wait: the date (2027-03-10) or ISO time before which there is nothing to do about it. Until then it is waiting, not blocked.', dependsOn: ['await']}),
    ref: Flags.string({description: 'A source it was read from: a path on this machine (kept as its file:// URI and the hash of it now) or a URI (repeatable). When a sync reports that source at a new version, the premise is open again. none clears them.', multiple: true}),
    jsonl: Flags.string({description: 'Add many: a file (or - for stdin) with one JSON object per line, each with the fields above (key, value, kind, needs, reads, context, note, and, or, status, description, said, await, await_from, ttl_seconds, author). A line with a type (message, decision, choices) is that item instead.'}),
  }

  static args = {
    key: Args.string({description: 'The premise key: plain text, 1 to 120 characters.', required: false}),
    value: Args.string({description: 'Its value: JSON when it is JSON, text otherwise.', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(PremiseAdd)
    const client = this.makeClient(flags)
    const p = this.statePath(this.stateId(flags), '/items')
    if (flags.jsonl) {
      const raw = flags.jsonl === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(flags.jsonl, 'utf8')
      const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean)
      const out: unknown[] = []
      for (const [i, line] of lines.entries()) {
        let body: Record<string, unknown>
        try {
          body = JSON.parse(line) as Record<string, unknown>
        } catch {
          this.error(`--jsonl line ${i + 1} is not JSON: ${line.slice(0, 80)}`)
        }
        if (typeof body.key === 'string' && keyProblem(body.key)) this.error(`--jsonl line ${i + 1}: ${keyProblem(body.key)}`)
        // `on` as a JSON array is taken as it is; as text it is a comma list, read as --on reads it
        // (a key holding a comma goes in double quotes)
        if (typeof body.on === 'string') {
          try {
            body.on = keyList([body.on], `--jsonl line ${i + 1}: on`) ?? []
          } catch (err) {
            this.error(err instanceof Error ? err.message : String(err))
          }
        }
        if (i > 0 && !this.jsonEnabled()) this.log('')
        // a line is a premise unless it says what else it is (message, decision, choices)
        out.push(await this.reply(client, 'POST', p, {body: {type: 'premise', ...body}}))
        if (process.exitCode) break
      }
      return out
    }
    const key = flags.key ?? args.key
    if (typeof key === 'string' && keyProblem(key)) this.error(keyProblem(key) as string)
    const rawValue = flags.value ?? (flags.key === undefined ? args.value : args.key)
    const body = compact({
      type: 'premise',
      key,
      value: rawValue === undefined ? undefined : premiseValue(rawValue),
      and: flags.and,
      or: flags.or,
      on: keyList(flags.on, '--on'),
      // --role is sent as the kind it names, unless --origin (an older name too) comes with it
      kind: flags.kind ?? (flags.role && !flags.origin ? flags.role : undefined),
      needs: flags.needs,
      reads: keyList(flags.reads, '--reads'),
      context: contextOf(flags.context),
      note: flags.note,
      role: flags.origin ? flags.role : undefined,
      status: flags.status,
      origin: flags.origin === 'human' ? 'authority' : flags.origin,
      description: flags.description,
      said: flags.said,
      refs: refsArg(flags.ref, (m) => this.error(m)),
      await: flags.await === 'human' ? 'authority' : flags.await,
      await_from: flags['await-from'],
      ttl_seconds: this.ttl(flags.ttl),
      author: authorOf(flags),
    })
    if (flags.propose !== undefined) {
      const {author, ...item} = body as Record<string, unknown>
      return this.reply(client, 'POST', this.statePath(this.stateId(flags), '/proposals'),
        {body: compact({ops: [{op: 'add', item}], note: flags.propose, author})})
    }
    return this.reply(client, 'POST', p, {body})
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
