import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {seg} from '../../utils.js'

export default class GroupInvite extends BaseCommand {

  static description = `Invite someone to a team, by username or email

An admin of the team invites. A username invites that account: the team shows in its
\`hwai group:list\`. An email is sent a code (if it does not arrive, check spam); with an
account made with any email, they take the invite with \`hwai group:join <code>\`. An address
is emailed at most once per team in 10 days. An invited account joins by adding a face of
its own (\`hwai group:add <team> --face @me~<alias>\`). An invite lapses after 30 days.
\`--list\` shows the team's open invites; \`--cancel <id>\` withdraws one (or, invited, declines it).`

  static examples = [
    '<%= config.bin %> group:invite <team id> alice',
    '<%= config.bin %> group:invite <team id> partner@example.com',
    '<%= config.bin %> group:invite <team id> --list',
    '<%= config.bin %> group:invite <team id> --cancel <invite id>',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    list: Flags.boolean({description: "List the team's open invites (admins)", default: false,
      exclusive: ['cancel']}),
    cancel: Flags.string({description: 'Withdraw an invite (an admin) or decline yours: its id'}),
  }

  static args = {
    group_id: Args.string({description: 'Team ID', required: true}),
    to: Args.string({description: 'A username or an email address', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(GroupInvite)
    const client = this.makeClient(flags)
    const base = `/v1/groups/${seg(args.group_id)}/invites`
    let data: unknown
    try {
      if (flags.list) {
        data = await client.get(base)
      } else if (flags.cancel) {
        data = await client.delete(`${base}/${seg(flags.cancel)}`)
      } else {
        if (!args.to) this.error('Name who to invite: a username or an email address.')
        data = await client.post(base, {body: {to: args.to}})
      }
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (this.jsonEnabled()) return data
    if (flags.list) {
      const rows = (data as {data?: Array<Record<string, unknown>>}).data ?? []
      if (rows.length === 0) this.log('(no open invites)')
      for (const r of rows) this.log(`${r.id}  ${r.to}  until ${String(r.expires_at ?? '').slice(0, 10)}`)
    } else if (flags.cancel) {
      this.log('Invite withdrawn or declined.')
    } else {
      const r = data as Record<string, unknown>
      const how = String(r.to ?? '').includes('@') ? 'A code is emailed to them (if it does not arrive, it may be in spam).' : 'They see it in hwai group:list.'
      this.log(`Invited ${r.to} (until ${String(r.expires_at ?? '').slice(0, 10)}). ${how}`)
    }
    return data
  }

}
