import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'

interface Proposal {
  id: string
  kind: string
  note?: string | null
  author?: string | null
  created_at?: string
  goal?: {number?: string | null; key?: string} | null
  target?: string | null
  applies?: boolean
  why_not?: string | null
  says?: Array<{changes?: Array<{what?: string; text?: string}>}>
}

/** what a proposal does, as a person reads it */
export const KIND_WORDS: Record<string, string> = {
  new_goal: 'new goal', new_step: 'new step', settles: 'settles a step', changed_step: 'changed step',
  deleted_step: 'deleted step', restructure: 'restructure', task: 'task',
  connect_feed: 'connect a feed', create_face: 'create a face', update_face: 'update a face', create_team: 'create a team',
}

export default class StateProposals extends ReplyCommand {
  static description =
    'The changes proposed to a state and not yet accepted (by a feed, or by state:add, state:edit or state:delete ' +
    'with --propose): what each would do, to which goal, and why. --accept writes one, all or none, against the ' +
    'state as it is now (refused when it no longer applies); --dismiss closes one without writing it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --accept prp_abc123',
    '<%= config.bin %> <%= command.id %> --dismiss prp_abc123',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    accept: Flags.string({description: 'Accept this proposal: write its changes.', exclusive: ['dismiss']}),
    dismiss: Flags.string({description: 'Dismiss this proposal without writing it.', exclusive: ['accept']}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateProposals)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const one = flags.accept ?? flags.dismiss
    if (one) {
      const p = this.statePath(id, `/proposals/${encodeURIComponent(one)}`)
      return this.reply(client, flags.accept ? 'POST' : 'DELETE', flags.accept ? `${p}/accept` : p)
    }
    let got: {data?: Proposal[]}
    try {
      got = (await client.get(this.statePath(id, '/proposals'))) as {data?: Proposal[]}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    const list = got.data ?? []
    if (!this.jsonEnabled()) {
      if (list.length === 0) this.log('No proposals wait on this state.')
      for (const p of list) {
        const where = p.goal?.key ? ` in "${p.goal.key}"` : ''
        this.log(`${p.id}  ${KIND_WORDS[p.kind] ?? p.kind}${where}${p.author ? `  (${p.author})` : ''}`)
        const offered = p.says?.[0]?.changes?.find((c) => c.what === 'offer')?.text
        if (offered) this.log(`  ${offered}`)
        if (p.note) this.log(`  ${p.note}`)
        if (p.applies === false) this.log(`  No longer applies: ${p.why_not ?? ''}`)
      }
    }
    return {proposals: list}
  }
}
