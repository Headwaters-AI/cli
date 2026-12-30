import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {NeedCalls} from '../../feeds/connectors.js'
import {readGiven} from '../../feeds/given.js'
import {connect, faceWithState, settingsOf} from '../../feeds/ledger.js'
import {partsOf} from '../../feeds/send.js'
import {choose, feedType, isRead, pickAccounts} from '../../feeds/registry.js'
import {seg} from '../../utils.js'

export default class FeedAccounts extends BaseCommand {
  static description =
    'The accounts of a feed that holds several (every account in the Mail app, every calendar in Calendar or Google Calendar, every agent in Agent sessions): list them, or choose ' +
    'which it reads. A mail account that writes from several addresses lists them, each to read or leave out: a conversation sent to or written from ' +
    'one left out is not read, unless you wrote in it from another. One left out is left out of every pull and of hwai feed:search. One added after ' +
    'you chose is not read until you add it, and one you add is read from then on. What was already brought in from an account ' +
    'stays on the face, until --forget deletes it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> mail',
    '<%= config.bin %> <%= command.id %> mail --remove work@example.com',
    '<%= config.bin %> <%= command.id %> mail --remove work@example.com --forget work@example.com',
    '<%= config.bin %> <%= command.id %> mail --remove support@example.com',
    '<%= config.bin %> <%= command.id %> mail --add work@example.com --face me',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds (default: me).', default: 'me'}),
    add: Flags.string({description: 'An account to read, or one of its addresses, by its address or name (repeatable).', multiple: true}),
    forget: Flags.string({description: 'Delete from the face the texts an account already brought in (repeatable). Only for an account ' +
      'that is left out, and only conversations no other account holds. It cannot be undone; what was compiled from them stays compiled.', multiple: true}),
    texts: Flags.boolean({description: 'Also count the texts each account left out has on the face.'}),
    given: Flags.string({description: 'For a connector feed: the connector\'s answers, as JSON [{"tool","args","result"}] (a file, or - for stdin). Without them the reply is the calls to make.'}),
    remove: Flags.string({description: 'An account to leave out, or one of its addresses (repeatable).', multiple: true}),
  }

  static args = {
    feed: Args.string({description: 'The feed: mail, calendar, or connector:claude_ai_Google_Calendar.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedAccounts)
    const t = feedType(args.feed)
    if (!t?.accounts) this.error(`${t?.title ?? args.feed} has no accounts to choose from.`)
    const given = await readGiven(this, flags.given)
    const problem = t.problem()
    if (problem) this.error(`${t.title} cannot be read on this machine: ${problem}`)
    const client = this.makeClient(flags)
    try {
      // a connector's come first: until the harness has handed them in, nothing else is done
      const all = t.accounts(given)
      const face = await faceWithState(client, flags.face)
      const s = await settingsOf(client, face.stateId, t)
      let chosen = s?.accounts
      const add = pickAccounts(t, flags.add ?? [], given)
      // one that is gone from this computer can still be taken off the list
      const drop = (flags.remove ?? []).map((n) => chosen?.find((x) => x.toLowerCase() === n.trim().toLowerCase()) ?? pickAccounts(t, [n], given)[0])
      if (add.length || drop.length) {
        if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --account <account> --face ${face.alias}`)
        chosen = choose(all, chosen, add, drop)
        if (!chosen.length) this.error(`${t.title} needs at least one account. To stop it, hwai feed:disconnect ${t.id}.`)
        await connect(client, face.stateId, t, {...s, accounts: chosen})
      }
      const reads = (x: string) => isRead(all, chosen, x)
      const forget = pickAccounts(t, flags.forget ?? [], given)
      const still = forget.filter(reads)
      if (still.length) this.error(`${still.join(', ')} is still read: leave it out first (--remove).`)
      // the texts on the face that came only from this account
      const parts = partsOf(client, face.alias)
      const textsOf = async (x: string) => {
        const held = t.heldBy?.([x]) ?? (() => false)
        const is = (await parts()).map((p) => ({p, yes: held(String(p.x.source_uri ?? '').replace(/\/\d+$/, ''), String(p.x.label ?? ''))}))
        return {sure: is.filter((y) => y.yes).map((y) => y.p), unsure: is.filter((y) => y.yes === undefined).length}
      }
      let forgot = 0
      let kept = 0
      for (const x of forget) {
        const {sure, unsure} = await textsOf(x)
        kept += unsure
        for (const p of sure) {
          const id = String((p.solo ? p.x.document_id : p.x.thread_id) ?? p.x.id ?? '')
          await client.delete(`/v1/compile/${p.solo ? 'documents' : 'threads'}/${seg(id)}`)
          forgot++
        }
      }
      const accounts = []
      for (const {sole: _, ...x} of all) {
        // what an account left out brought in is said once, on the account
        accounts.push({...x, read: reads(x.id), ...(flags.texts && !reads(x.id) && (!x.in || reads(x.in)) ? {texts: forget.includes(x.id) ? 0 : (await textsOf(x.id)).sure.length} : {})})
      }
      if (!this.jsonEnabled()) this.log(accounts.map((x) => `${x.in ? '    ' : ''}${x.read ? '✓' : ' '} ${x.name}`).join('\n') || `${t.title} has no accounts here.`)
      if (kept && !this.jsonEnabled()) this.log(`${kept} text${kept === 1 ? '' : 's'} kept: Mail has renumbered its conversations since, so whose they are is not certain.`)
      return {feed: t.id, face: face.alias, connected: !!s, accounts, added: add, removed: drop, ...(forget.length ? {forgot, unsure: kept} : {})}
    } catch (err) {
      if (err instanceof NeedCalls) {
        if (!this.jsonEnabled()) this.log(`${t.title} is read by the app that holds it: make ${err.calls.length === 1 ? 'this call' : 'these calls'}, then ask again with --given.\n${JSON.stringify(err.calls)}`)
        return {feed: t.id, calls: err.calls}
      }
      this.error(err as Error)
    }
  }
}
