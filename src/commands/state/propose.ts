import fs from 'node:fs'
import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, compact, stateIdFlag} from '../../foreman.js'

export default class StatePropose extends ReplyCommand {
  static description =
    'Propose several changes to a state as one, to be accepted or dismissed together (a restructure): each op an ' +
    'add ({"op":"add","item":{premise}}), an edit ({"op":"edit","key","fields":{...}}) or a delete ' +
    '({"op":"delete","key"}), as state:add, state:edit and state:delete send them. They are checked against the ' +
    'state now and held, read by nothing, until accepted (hwai state:proposals). For one change, state:add, ' +
    'state:edit or state:delete with --propose. --task proposes work instead: one step that is open, waits on no one ' +
    'and is held by no one, for the person to start (accepting it writes nothing; whoever accepts starts the work). ' +
    'A proposal that only links a source is refused: write that with state:edit --context. --target holds it here ' +
    'for another state you can write (a team\'s): it is checked against that state, and accepting it writes it there; ' +
    'this state must be yours alone, and nothing else of it goes with it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> --ops ops.json --why "the plan moved the van under the packing"',
    'cat ops.json | <%= config.bin %> <%= command.id %> --ops - --why "..."',
    '<%= config.bin %> <%= command.id %> --task "the summary is written" --prompt "summarise the three episodes" --why "the recordings arrived today"',
    '<%= config.bin %> <%= command.id %> --ops goal.json --target <team state id> --why "read in my mail, for the team"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ops: Flags.string({description: 'A file (or - for stdin) holding a JSON list of ops.', exactlyOne: ['ops', 'task']}),
    task: Flags.string({description: 'Propose work on this step instead of changes: its key.', exactlyOne: ['ops', 'task']}),
    prompt: Flags.string({description: 'With --task: what the agent that takes it is asked to do.', dependsOn: ['task']}),
    why: Flags.string({description: 'Why, in a line, for the person who decides.', required: true}),
    author: Flags.string({description: 'Who proposes it (default: this agent).'}),
    target: Flags.string({description: "Hold it for another state you can write (a team's), by its id: accepting it writes it there."}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StatePropose)
    let ops: unknown
    if (flags.task) ops = [compact({op: 'task', key: flags.task, prompt: flags.prompt})]
    else {
      const raw = flags.ops === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(flags.ops!, 'utf8')
      try {
        ops = JSON.parse(raw)
      } catch {
        this.error('--ops is not JSON: a list of ops.')
      }
      if (!Array.isArray(ops)) this.error('--ops is a JSON list of ops.')
    }
    const client = this.makeClient(flags)
    return this.reply(client, 'POST', this.statePath(this.stateId(flags), '/proposals'),
      {body: compact({ops, note: flags.why, author: flags.author, target: flags.target})})
  }
}
