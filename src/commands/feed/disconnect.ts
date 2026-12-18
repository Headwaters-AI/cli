import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {disconnect, faceWithState, feedKey} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedDisconnect extends BaseCommand {
  static description = 'Disconnect a feed from a face: its premise is removed from the face\'s state. What it already sent stays, and so does the note of which thread each conversation became, so a later connect updates those threads and makes no copies. Free.'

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
