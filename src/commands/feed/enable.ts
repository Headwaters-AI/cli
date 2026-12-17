import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {DEFAULT_TTL, faceWithState, feedKey, setDisabled, settingsOf} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedEnable extends BaseCommand {
  static description =
    'Enable a disabled feed: pulls read it again, from where it stopped, and it is "up to date" for --ttl seconds ' +
    'after each pull. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> imessage --face me']

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
    ttl: Flags.integer({description: `Seconds a pull keeps the feed "up to date" (default ${DEFAULT_TTL}, six and a half hours).`,
      default: DEFAULT_TTL, min: 1}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedEnable)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const s = await settingsOf(client, face.stateId, t)
    if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --face ${face.alias}`)
    const settings = await setDisabled(client, face.stateId, t, s, false, flags.ttl)
    if (!this.jsonEnabled()) this.log(`Enabled ${t.title} on ${face.alias}. Next: hwai feed:pull ${t.id} --face ${face.alias}`)
    return {feed: t.id, face: face.alias, premise: feedKey(t), disabled: false, changed: s.disabled === true,
      ttl_seconds: flags.ttl, settings}
  }
}
