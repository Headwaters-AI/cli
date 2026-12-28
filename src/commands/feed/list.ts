import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {modeOf, modesFor} from '../../feeds/outbox.js'
import {connected, faceWithState} from '../../feeds/ledger.js'
import {accountsHere, COMING, feedTypes} from '../../feeds/registry.js'

export default class FeedList extends BaseCommand {
  static description = 'The kinds of feed this machine can connect to a face, and whether each can be read here now. With --face, also whether each is connected to that face and whether it is disabled.'

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'A face of yours: show which feeds are connected to it, and which are disabled.'}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(FeedList)
    let on: Map<string, boolean> | undefined
    if (flags.face) {
      const client = this.makeClient(flags)
      let face
      try {
        face = await faceWithState(client, flags.face)
      } catch (err) {
        this.error((err as Error).message)
      }
      on = new Map((await connected(client, face.stateId)).map((f) => [f.settings.feed, f.disabled]))
    }
    const feeds = feedTypes().map((t) => ({feed: t.id, title: t.title, from: t.from, medium: t.medium, problem: t.problem() ?? null, mode: modeOf(t.id), modes: modesFor(t),
      ...(t.each ? {each: t.each} : {}), ...(t.accounts ? {accounts: accountsHere(t)} : {}),
      ...(on ? {connected: on.has(t.id), disabled: on.get(t.id) === true} : {})}))
    const coming = COMING.map((c) => ({feed: c.id, title: c.title, why: c.why}))
    if (!this.jsonEnabled()) {
      for (const f of feeds) this.log(`${f.feed.padEnd(10)} ${f.title}: ${f.from}${on ? (f.disabled ? ' [disabled]' : f.connected ? ' [connected]' : '') : ''}${f.problem ? `\n${' '.repeat(11)}not readable here: ${f.problem}` : ''}`)
      for (const c of coming) this.log(`${c.feed.padEnd(10)} ${c.title}: ${c.why}`)
    }
    return {feeds, coming}
  }
}
