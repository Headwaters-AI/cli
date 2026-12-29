import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connected, faceWithState, GOAL, REFLECTS} from '../../feeds/ledger.js'
import {folderModeOf, goalsOf, modeOf, trustOf} from '../../feeds/outbox.js'
import {accountsHere, feedType, isRead} from '../../feeds/registry.js'

export default class FeedStatus extends BaseCommand {
  static description = 'The feeds connected to a face: how far each has read, when it last pulled, whether it is up to date, and whether it is disabled. Free.'

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(FeedStatus)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const all = await connected(client, face.stateId)
    const feeds = all.map((f) => {
      const t = feedType(f.settings.feed)
      return {feed: f.settings.feed, title: t?.title ?? f.settings.feed, status: f.status, disabled: f.disabled, verified_until: f.until ?? null,
        imported_through: f.settings.imported_through ?? null, last_pull: f.settings.last_pull ?? null,
        counts: f.settings.counts ?? {}, readable_here: t ? !t.problem() : false,
        mode: modeOf(f.settings.feed), goals: goalsOf(f.settings.feed), every_seconds: f.every ?? null,
        trust: t ? trustOf(t) : null, goal: f.settings.goal ?? null,
        ...(t?.accounts ? {accounts: accountsHere(t).map((x, _, all) => ({...x, read: isRead(all, f.settings.accounts, x.id)}))} : {}),
        ...(t?.takesPaths ? {folders: (f.settings.paths ?? []).map((p) => ({path: p, mode: folderModeOf(f.settings.feed, p), goals: goalsOf(f.settings.feed, p), trust: trustOf(t, p)}))} : {})}
    })
    const r = await client.stateReply('GET', `/v1/states/${face.stateId}/items`, {params: {key: REFLECTS, format: 'json'}})
    const reflects = ((r.data.data as Array<Record<string, unknown>> | undefined) ?? [])[0]?.status ?? null
    if (!this.jsonEnabled()) {
      if (!feeds.length) this.log(`No feeds are connected to ${face.alias}. hwai feed:list shows what can be.`)
      for (const f of feeds) {
        this.log(`${f.title}: ${f.disabled ? 'disabled' : f.status}${f.imported_through ? `, read through ${f.imported_through.slice(0, 16).replace('T', ' ')}` : ', not pulled yet'}` +
          `${f.readable_here ? '' : ' (not readable on this machine)'}`)
      }
      if (feeds.length) this.log(`"${REFLECTS}": ${reflects ?? 'missing'}`)
    }
    return {face: face.alias, state: face.stateId, goal: GOAL, feeds, state_reflects_feeds: reflects}
  }
}
