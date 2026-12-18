import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {disconnect, faceWithState, feedKey} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedDisconnect extends BaseCommand {
  static description = 'Disconnect a feed from a face: it stops syncing and its sign-in, if it has one, is dropped. The record of what was imported stays on the face\'s state: the cursor, the settings, and which thread each conversation became. What it already sent stays too. hwai feed:connect picks the record up and resumes from the cursor, so nothing is read or sent twice. Free.'

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedDisconnect)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const ok = await disconnect(client, face.stateId, t)
    if (!ok) this.error(`${t.title} is not connected to ${face.alias}.`)
    if (!this.jsonEnabled()) this.log(`Disconnected ${t.title} from ${face.alias}.`)
    return {feed: t.id, face: face.alias, removed: feedKey(t)}
  }
}
