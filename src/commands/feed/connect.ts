import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connect, faceWithState, feedKey, parseEvery, settingsOf, SYNC_MAX, SYNC_MIN} from '../../feeds/ledger.js'
import {type Mode, MODES, modeOf, modesFor, setFolderMode, setGoals, setMode, TRUST, type Trust, trustParts} from '../../feeds/outbox.js'
import {feedIds, feedType} from '../../feeds/registry.js'
import {grantPaths, normalPaths} from '../../feeds/files.js'
import type {FeedSettings} from '../../feeds/types.js'

export default class FeedConnect extends BaseCommand {
  static description =
    'Connect a feed to a face. The face must have its own state (hwai state:create --face <alias>): the feed\'s ' +
    'settings and how far it has read are kept there, as a test under the goal "all feeds up to date", so every ' +
    'machine and agent sees the same. Connecting a feed that was disconnected picks up its record and resumes from ' +
    'its cursor. --trust sets how far agents are trusted with it (hwai feed:trust): none, some or full. It syncs every 4 hours unless --every or the account\'s default says otherwise. Gmail opens your browser to sign in to Google first. Nothing is read or sent until hwai feed:pull. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> imessage',
    '<%= config.bin %> <%= command.id %> notes --face me --window 730d',
    '<%= config.bin %> <%= command.id %> mail',
    '<%= config.bin %> <%= command.id %> gmail --exclude "newsletter@example.com"',
    '<%= config.bin %> <%= command.id %> gmail --trust some --every 2h',
    '<%= config.bin %> <%= command.id %> imessage --exclude "Dr. Lee" --exclude "+15550100"',
    '<%= config.bin %> <%= command.id %> files --path ~/Documents/plans --path ~/notes.md',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds: one of yours (default: me).', default: 'me'}),
    exclude: Flags.string({description: 'A contact, chat, note title or folder to leave out (repeatable).', multiple: true}),
    window: Flags.string({description: 'How far back the first pull reads, e.g. 365d (default) or 90d.', default: '365d'}),
    trust: Flags.string({description: 'How far agents are trusted with it: none, some or full (hwai feed:trust). Kept on this machine.', options: [...TRUST]}),
    mode: Flags.string({description: 'What agents may do with it: read, drafts or full. Prefer --trust, which sets this with the goals setting.', options: [...MODES]}),
    every: Flags.string({description: 'How often it is synced: 4h, 90m, 1d (default: the account\'s, 4 hours unless set).'}),
    path: Flags.string({description: 'Files only: a folder or file it reads (repeatable). hwai feed:paths changes the list later.', multiple: true}),
    force: Flags.boolean({description: 'Connect even though it cannot be read on this machine now.', default: false}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedConnect)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}. These can be connected: ${feedIds().join(', ')} (hwai feed:list).`)
    if (!/^\d+d$/.test(flags.window)) this.error('--window is a number of days, like 365d.')
    if (flags.trust && flags.mode) this.error('Give --trust or --mode, not both: --trust sets the mode.')
    const parts = flags.trust ? trustParts(flags.trust as Trust) : undefined
    // a feed that can only be read takes its trust from the goals setting alone
    const asked = parts && !t.takesPaths ? (modesFor(t).includes(parts.mode) ? parts.mode : 'read') : flags.mode
    const mode = (t.takesPaths ? modeOf(t.id) : asked ?? modeOf(t.id)) as Mode
    if (!modesFor(t).includes(mode)) this.error(`${t.title} can only be read.`)
    let every: number | undefined
    if (flags.every) {
      every = parseEvery(flags.every)
      if (every === undefined || every < SYNC_MIN || every > SYNC_MAX) this.error('--every is from 15m to 7d, like 4h.')
    }
    if (t.signIn) {
      try {
        await t.signIn(asked ? mode !== 'read' : undefined)
      } catch (err) {
        this.error((err as Error).message)
      }
    }
    const problem = t.problem()
    if (problem && !flags.force) this.error(`${t.title} cannot be read on this machine: ${problem}`)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const was = await settingsOf(client, face.stateId, t, true)
    let paths: string[] | undefined
    if (t.takesPaths) {
      try {
        paths = [...new Set([...(was?.paths ?? []), ...normalPaths(flags.path ?? [])])]
      } catch (err) {
        this.error((err as Error).message)
      }
      if (!paths.length) this.error(`${t.title} reads the folders and files you choose: give at least one with --path.`)
      await grantPaths(client, paths)
    } else if (flags.path?.length) this.error(`${t.title} does not read paths: --path is for files.`)
    const {disconnected: _off, ...kept} = was ?? {} as FeedSettings
    setMode(t.id, mode)
    if (parts) {
      if (t.takesPaths) for (const p of normalPaths(flags.path ?? [])) {
        setFolderMode(t.id, p, parts.mode)
        setGoals(t.id, parts.goals, p)
      }
      else setGoals(t.id, parts.goals)
    }
    const settings: FeedSettings = {...kept, feed: t.id, window: flags.window, mode,
      exclude: [...new Set([...(was?.exclude ?? []), ...(flags.exclude ?? []).map((e) => e.toLowerCase())])], ...(paths ? {paths} : {})}
    await connect(client, face.stateId, t, settings, every)
    const out = {feed: t.id, face: face.alias, state: face.stateId, premise: feedKey(t), settings, readable: !problem}
    if (!this.jsonEnabled()) {
      this.log(`${was ? 'Updated' : 'Connected'} ${t.title} to ${face.alias}. Its ledger is "${feedKey(t)}" on ${face.stateId}.`)
      this.log(`Next: hwai feed:pull ${t.id} --face ${face.alias} --stock (counts only), then without --stock.`)
    }
    return out
  }
}
