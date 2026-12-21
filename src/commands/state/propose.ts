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
    'state:edit or state:delete with --propose. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> --ops ops.json --why "the plan moved the van under the packing"',
    'cat ops.json | <%= config.bin %> <%= command.id %> --ops - --why "..."',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    ops: Flags.string({description: 'A file (or - for stdin) holding a JSON list of ops.', required: true}),
    why: Flags.string({description: 'Why, in a line, for the person who decides.', required: true}),
    author: Flags.string({description: 'Who proposes it (default: this agent).'}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StatePropose)
    const raw = flags.ops === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(flags.ops, 'utf8')
    let ops: unknown
    try {
      ops = JSON.parse(raw)
    } catch {
      this.error('--ops is not JSON: a list of ops.')
    }
    if (!Array.isArray(ops)) this.error('--ops is a JSON list of ops.')
    const client = this.makeClient(flags)
    return this.reply(client, 'POST', this.statePath(this.stateId(flags), '/proposals'),
      {body: compact({ops, note: flags.why, author: flags.author})})
  }
}
