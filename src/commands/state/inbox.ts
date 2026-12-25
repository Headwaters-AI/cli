import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'

interface Entry {face?: string; state_id?: string; number?: string; key?: string; value?: string; goal?: {number?: string | null; key?: string}; await_from?: string}
interface Inbox {
  counts?: {blocked?: number; waiting?: number; proposed?: number; changes?: number}
  changes?: Array<{face?: string; state_id?: string; id?: string; kind?: string; note?: string | null; goal?: {key?: string} | null}>
  blocked?: Entry[]
  waiting?: Entry[]
  proposed?: Entry[]
  truncated?: boolean
  omitted?: number
}

export default class StateInbox extends BaseCommand {
  static description =
    'What is waiting on you, across the states of all your faces in one call: every premise blocked on you, those ' +
    'waiting for a date still to come, and every proposed goal waiting for you to accept or dismiss it. Each line names the face, the goal and the ' +
    'premise. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --json',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateInbox)
    const client = this.makeClient(flags)
    let box: Inbox
    try {
      box = (await client.get('/v1/inbox')) as Inbox
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (!this.jsonEnabled()) {
      const b = box.blocked ?? []
      const p = box.proposed ?? []
      if (b.length === 0 && p.length === 0 && !(box.waiting ?? []).length && !(box.changes ?? []).length) this.log('Nothing is waiting on you.')
      const line = (x: Entry) =>
        `  ~${x.face ?? '?'}  ${x.number ? `${x.number} ` : ''}${x.key ?? ''}${x.goal?.key && x.goal.key !== x.key ? `  (goal: ${x.goal.key})` : ''}  [${x.state_id ?? ''}]`
      if (b.length) {
        this.log(`Blocked on you (${box.counts?.blocked ?? b.length}):`)
        for (const x of b) this.log(line(x))
      }
      if (p.length) {
        if (b.length) this.log('')
        this.log(`Proposed goals (${box.counts?.proposed ?? p.length}):`)
        for (const x of p) this.log(line(x))
      }
      const later = box.waiting ?? []
      if (later.length) {
        if (b.length || p.length) this.log('')
        this.log(`Waiting, nothing to do yet (${box.counts?.waiting ?? later.length}):`)
        for (const x of later) this.log(`${line(x)}  from ${(x.await_from ?? '').slice(0, 10)}`)
      }
      const c = box.changes ?? []
      if (c.length) {
        if (b.length || p.length || later.length) this.log('')
        this.log(`Proposed changes (${box.counts?.changes ?? c.length}):`)
        for (const x of c) this.log(`  ~${x.face ?? '?'}  ${x.kind ?? ''}${x.goal?.key ? ` in "${x.goal.key}"` : ''}: ${x.note ?? ''}  [${x.state_id ?? ''} ${x.id ?? ''}]`)
      }
      if (box.truncated) this.log(`\n${box.omitted ?? 'Some'} more not shown.`)
    }
    return box
  }
}
