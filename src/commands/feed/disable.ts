import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {faceWithState, feedKey, setDisabled, settingsOf} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedDisable extends BaseCommand {
  static description =
    'Disable a feed: no pull reads it, and it never asks for a sync. It stays connected, with its settings and how far ' +
    'it has read, so hwai feed:enable turns it back on with no new sign-in. To remove it, hwai feed:disconnect. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> imessage --face me']

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedDisable)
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
    if (!s) this.error(`${t.title} is not connected to ${face.alias}.`)
    const was = s.disabled === true
    const settings = was ? s : await setDisabled(client, face.stateId, t, s, true)
    if (!this.jsonEnabled()) {
      this.log(was ? `${t.title} was already disabled on ${face.alias}.`
        : `Disabled ${t.title} on ${face.alias}. hwai feed:enable ${t.id} --face ${face.alias} turns it back on.`)
    }
    return {feed: t.id, face: face.alias, premise: feedKey(t), disabled: true, changed: !was, ttl_seconds: null, settings}
  }
}
