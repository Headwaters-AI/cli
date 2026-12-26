import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'
import {leverage, type StateItem} from '../../leverage.js'
import {myUsername} from '../../me.js'

export default class StateLeverage extends ReplyCommand {
  static description =
    'What each step blocked on you would set free, worked out from the state\'s AND/OR logic, the one that frees the ' +
    'most first. For each: what becomes true with it (closes), the part of the state that then needs nothing more ' +
    'from you and how many steps agents can do there (hands over), the open steps that read it (frees), and for each ' +
    'goal it serves how many steps are left and whether the goal can be reached without it. It is arithmetic: it ' +
    'does not know how long a step takes or what it costs. It only reads. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --limit 3',
    '<%= config.bin %> <%= command.id %> --state-id @you~me --json',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    limit: Flags.integer({description: 'At most this many steps (default: all).', min: 1}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateLeverage)
    const client = this.makeClient(flags), id = this.stateId(flags)
    const got = await client.stateReply('GET', this.statePath(id, '/items'), {params: {format: 'json'}})
    const items = got.data.data
    if (!got.ok || !Array.isArray(items)) this.error(`HTTP ${got.status}: ${String(got.data.error ?? got.data.detail ?? 'the state could not be read')}`)
    const all = leverage(items as StateItem[], await myUsername(client))
    const out = {state_id: id, purpose: all.purpose, goals: all.goals, total: all.asks.length, asks: all.asks.slice(0, flags.limit)}
    if (this.jsonEnabled()) return out
    if (!out.asks.length) this.log('Nothing is blocked on you here.')
    out.asks.forEach((x, i) => {
      if (i) this.log('')
      this.log(`${i + 1}. ${x.number ? `${x.number} ` : ''}${x.key}  (${x.score})`)
      if (x.hands_over) this.log(`   hands over: "${x.hands_over.key}", ${x.hands_over.steps} step${x.hands_over.steps === 1 ? '' : 's'} agents can do`)
      if (x.closes.length) this.log(`   closes: ${x.closes.map((k) => `"${k}"`).join(', ')}`)
      if (x.frees.length) this.log(`   frees: ${x.frees.map((k) => `"${k}"`).join(', ')}`)
      for (const y of x.goals) this.log(`   goal: "${y.key}", ${y.steps_left} step${y.steps_left === 1 ? '' : 's'} left, ${y.asks_left} on you${y.other_way ? '; it can be reached without this one' : ''}`)
    })
    return out
  }
}
