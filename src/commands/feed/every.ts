import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {faceWithState, parseEvery, setEvery, settingsOf, showEvery, SYNC_MAX, SYNC_MIN} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedEvery extends BaseCommand {
  static description =
    'Set how often a connected feed is synced: 4h, 90m, 1d or a number of seconds, from 15 minutes to 7 days. It is ' +
    'kept on the face\'s state, so every machine and app agrees. A new feed starts at the account\'s default (hwai ' +
    'account:preferences feed_sync_seconds, 4 hours unless set). Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> gmail 2h',
    '<%= config.bin %> <%= command.id %> files 1d --face me',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds (default: me).', default: 'me'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
    every: Args.string({description: 'How often: 4h, 90m, 1d, or seconds.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedEvery)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    const n = parseEvery(args.every)
    if (n === undefined) this.error(`${args.every} is not a time: say 4h, 90m, 1d or a number of seconds.`)
    if (n < SYNC_MIN || n > SYNC_MAX) this.error('A feed is synced from every 15 minutes to every 7 days.')
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const s = await settingsOf(client, face.stateId, t)
    if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id}`)
    await setEvery(client, face.stateId, t, n)
    if (!this.jsonEnabled()) this.log(`${t.title} on ${face.alias} now syncs every ${showEvery(n)}.`)
    return {feed: t.id, face: face.alias, every_seconds: n}
  }
}
