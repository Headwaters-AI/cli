import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {seg} from '../../utils.js'

export default class GroupAdmin extends BaseCommand {

  static description = `Make a member of a team an admin, or an admin a member again

A team may have several admins. Each can invite, edit and delete the team, remove its faces,
and owns its states. Only an admin can change the admins; the account must already be a
member (an account with a face of its own on the team). \`--remove\` makes an admin an ordinary
member again (any admin, or yourself); the last admin cannot be removed. An admin with no face
of their own on the team who stops being an admin also stops being a member.`

  static examples = [
    '<%= config.bin %> group:admin <team id> alice',
    '<%= config.bin %> group:admin <team id> alice --remove',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    remove: Flags.boolean({description: 'Make the admin an ordinary member again', default: false}),
  }

  static args = {
    group_id: Args.string({description: 'Team ID', required: true}),
    username: Args.string({description: 'The member, by username', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(GroupAdmin)
    const client = this.makeClient(flags)
    const who = args.username.replace(/^@/, '')
    const base = `/v1/groups/${seg(args.group_id)}/managers`
    let data: unknown
    try {
      data = flags.remove
        ? await client.delete(`${base}/${seg(who)}`)
        : await client.post(base, {body: {username: who}})
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (this.jsonEnabled()) return data
    this.log(flags.remove ? `@${who} is a member again, no longer an admin.` : `@${who} is now an admin of the team.`)
    return data
  }

}
