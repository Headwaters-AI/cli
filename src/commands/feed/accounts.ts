import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connect, faceWithState, settingsOf} from '../../feeds/ledger.js'
import {feedType, pickAccounts} from '../../feeds/registry.js'

export default class FeedAccounts extends BaseCommand {
  static description =
    'The accounts of a feed that holds several (Apple Mail reads every account in the Mail app): list them, or choose ' +
    'which it reads. One left out is left out of every pull and of hwai feed:search. One added to this computer after ' +
    'you chose is not read until you add it, and one you add is read from then on. What was already brought in from an account stays on the face. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> mail',
    '<%= config.bin %> <%= command.id %> mail --remove work@example.com',
    '<%= config.bin %> <%= command.id %> mail --add work@example.com --face me',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds (default: me).', default: 'me'}),
    add: Flags.string({description: 'An account to read, by its address or name (repeatable).', multiple: true}),
    remove: Flags.string({description: 'An account to leave out (repeatable).', multiple: true}),
  }

  static args = {
    feed: Args.string({description: 'The feed: mail.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedAccounts)
    const t = feedType(args.feed)
    if (!t?.accounts) this.error(`${t?.title ?? args.feed} has no accounts to choose from.`)
    const problem = t.problem()
    if (problem) this.error(`${t.title} cannot be read on this machine: ${problem}`)
    const client = this.makeClient(flags)
    try {
      const face = await faceWithState(client, flags.face)
      const s = await settingsOf(client, face.stateId, t)
      const all = t.accounts()
      let chosen = s?.accounts
      const add = pickAccounts(t, flags.add ?? [])
      // one that is gone from this computer can still be taken off the list
      const drop = (flags.remove ?? []).map((n) => chosen?.find((x) => x.toLowerCase() === n.trim().toLowerCase()) ?? pickAccounts(t, [n])[0])
      if (add.length || drop.length) {
        if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --account <account> --face ${face.alias}`)
        chosen = [...new Set([...(chosen ?? all.map((x) => x.id)), ...add])].filter((x) => !drop.includes(x))
        if (!chosen.length) this.error(`${t.title} needs at least one account. To stop it, hwai feed:disconnect ${t.id}.`)
        await connect(client, face.stateId, t, {...s, accounts: chosen})
      }
      const accounts = all.map((x) => ({...x, read: chosen?.includes(x.id) ?? true}))
      if (!this.jsonEnabled()) this.log(accounts.map((x) => `${x.read ? '✓' : ' '} ${x.name}`).join('\n') || `${t.title} has no accounts here.`)
      return {feed: t.id, face: face.alias, connected: !!s, accounts, added: add, removed: drop}
    } catch (err) {
      this.error(err as Error)
    }
  }
}
