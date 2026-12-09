import fs from 'node:fs'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, asFlag, compact, keyList, keyProblem, premiseValue, stateIdFlag} from '../../foreman.js'

export default class PremiseAdd extends ReplyCommand {
  static description =
    'Add a premise to the state; fails if the key exists (state:edit changes one). --kind: goal (what is wanted), ' +
    'condition (what must hold; the default), fact (the person\'s word, verified by being written) or test (a check ' +
    'whose result settles it). --needs: what it needs, one AND/OR expression over premise keys, e.g. ' +
    '\'"a" & ("b" | "c")\'. --reads: what a test checks. --said: the person\'s words, or the id (msg_...) of a message ' +
    'of theirs already in the log. --context: what it was written from, by reference: ids of log items (a message, ' +
    'a tool result, a decision, a set of choices) and/or free text. The reply says what the write reopened. ' +
    '--and and --or still join a parent\'s needs. --role and --on are the older names of --kind and --reads. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "the dinner is planned" "A dinner party for six" --kind goal --said "Plan a dinner party for six."',
    '<%= config.bin %> <%= command.id %> "the guests" "Six, one vegan" --kind fact --said msg_abc123',
    '<%= config.bin %> <%= command.id %> "the venue" "Where we meet" --needs \'"the hotel" | "the town hall"\' --context dec_h1',
    '<%= config.bin %> <%= command.id %> "each guest can eat each dish" "Pass if ..." --kind test --and "the dinner is planned" --reads "the menu,the guests"',
    '<%= config.bin %> <%= command.id %> --jsonl premises.jsonl',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ...asFlag,
    key: Flags.string({description: 'The premise key (instead of the first argument).'}),
    value: Flags.string({description: 'Its value (instead of the second argument): JSON when it is JSON, text otherwise.'}),
    and: Flags.string({description: 'The parent it is a sub-goal of (AND).', exclusive: ['or']}),
    or: Flags.string({description: 'The parent it is a candidate for (OR).', exclusive: ['and']}),
    on: Flags.string({description: 'Inputs it reads: premise keys, or decision, choices or option ids (dec_, cho_, opt_), comma separated (repeatable). A key holding a comma goes in double quotes.', multiple: true}),
    kind: Flags.string({description: 'What it is: goal, condition (the default), fact (the person\'s word) or test.', options: ['goal', 'condition', 'fact', 'test']}),
    needs: Flags.string({description: 'What it needs: one AND/OR expression over premise keys, quoted keys joined by & and | (parentheses where they mix): \'"a" & ("b" | "c")\'.'}),
    reads: Flags.string({description: 'A test only: the premise keys it checks, comma separated (repeatable). A key holding a comma goes in double quotes.', multiple: true}),
    context: Flags.string({description: 'What it was written from, by reference: the id of a log item (msg_, dec_, cho_, a tool result) or free text (repeatable). An id not in the log is a 404.', multiple: true}),
    role: Flags.string({description: 'Older name of --kind: goal or test. None: a fact, a leaf.', options: ['goal', 'test']}),
    status: Flags.string({description: 'verified, refuted or open (older words, stated, assumed, unresolved, invalidated, still work).'}),
    origin: Flags.string({description: 'Who it comes from: human, agent, tool or web. Default: human with --said, else agent.'}),
    description: Flags.string({description: 'What the premise is, in a line.'}),
    said: Flags.string({description: 'The person\'s words it comes from, as they said them (stored once, linked), or the id (msg_...) of a message of theirs already in the log.'}),
    await: Flags.string({description: 'What it waits on: human, environment, a test\'s key, or none.'}),
    jsonl: Flags.string({description: 'Add many: a file (or - for stdin) with one JSON object per line, each with the fields above (key, value, kind, needs, reads, context, and, or, on, role, status, origin, description, said, await, as); on is a JSON array of keys or a comma list. A line with a type (message, decision, choices) is that item instead.'}),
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
      kind: flags.kind,
      needs: flags.needs,
      reads: keyList(flags.reads, '--reads'),
      context: flags.context,
      role: flags.role,
      status: flags.status,
      origin: flags.origin,
      description: flags.description,
      said: flags.said,
      await: flags.await,
      as: flags.as,
    })
    return this.reply(client, 'POST', p, {body})
  }
}
