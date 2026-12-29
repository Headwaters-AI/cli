import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connect, faceWithState, feedKey, parseEvery, premise, settingsOf, SYNC_MAX, SYNC_MIN} from '../../feeds/ledger.js'
import {type Mode, MODES, modeOf, modesFor, setFolderMode, setGoals, setMode, TRUST, type Trust, trustParts} from '../../feeds/outbox.js'
import {choose, CONNECTOR_RE, feedIds, feedType, pickAccounts} from '../../feeds/registry.js'
import {GITHUB_RE, repository} from '../../feeds/github.js'
import {grantPaths, normalPaths} from '../../feeds/files.js'
import type {FeedSettings} from '../../feeds/types.js'

export default class FeedConnect extends BaseCommand {
  static description =
    'Connect a feed to a face. The face must have its own state (hwai state:create --face <alias>): the feed\'s ' +
    'settings and how far it has read are kept there, as a test under the goal "all feeds up to date", so every ' +
    'machine and agent sees the same. Connecting a feed that was disconnected picks up its record and resumes from ' +
    'its cursor. --trust sets how far agents are trusted with it (hwai feed:trust): none, some or full. It syncs every 4 hours unless --every or the account\'s default says otherwise. GitHub is one feed for each repository, github:<owner>/<repo>, read with your GitHub CLI sign-in (gh); it informs goals only, never the face. Gmail opens your browser to sign in to Google first. Nothing is read or sent until hwai feed:pull. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> imessage',
    '<%= config.bin %> <%= command.id %> notes --face me --window 730d',
    '<%= config.bin %> <%= command.id %> mail',
    '<%= config.bin %> <%= command.id %> gmail --exclude "newsletter@example.com"',
    '<%= config.bin %> <%= command.id %> gmail --trust some --every 2h',
    '<%= config.bin %> <%= command.id %> imessage --exclude "Dr. Lee" --exclude "+15550100"',
    '<%= config.bin %> <%= command.id %> github:acme/website --goal "the bakery is on solid ground"',
    '<%= config.bin %> <%= command.id %> files --path ~/Documents/plans --path ~/notes.md',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds: one of yours (default: me).', default: 'me'}),
    exclude: Flags.string({description: 'A contact, chat, note title or folder to leave out (repeatable).', multiple: true}),
    window: Flags.string({description: 'How far back the first pull reads, e.g. 90d (default: 365d, or what it was connected with).'}),
    trust: Flags.string({description: 'How far agents are trusted with it: none, some or full (hwai feed:trust). Kept on this machine.', options: [...TRUST]}),
    mode: Flags.string({description: 'What agents may do with it: read, drafts or full. Prefer --trust, which sets this with the goals setting.', options: [...MODES]}),
    every: Flags.string({description: 'How often it is synced: 4h, 90m, 1d (default: the account\'s, 4 hours unless set).'}),
    account: Flags.string({description: 'A feed with several accounts (mail): one it reads (repeatable). Left out, all of them. hwai feed:accounts lists them and changes the choice later.', multiple: true}),
    path: Flags.string({description: 'Files only: a folder or file it reads (repeatable). hwai feed:paths changes the list later.', multiple: true}),
    goal: Flags.string({description: 'The goal what it brings is about, by its key. Left out, each piece goes where it belongs; "" takes a goal off again.'}),
    'goal-state': Flags.string({description: 'The state that goal is in, when it is not the face\'s own (a team\'s).', dependsOn: ['goal']}),
    force: Flags.boolean({description: 'Connect even though it cannot be read on this machine now.', default: false}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedConnect)
    let t = feedType(args.feed)
    if (t?.each) this.error('Name the repository: github:<owner>/<repo>. hwai feed:repos lists yours.')
    if (!t) this.error(`No feed called ${args.feed}. These can be connected: ${feedIds().join(', ')} (hwai feed:list).`)
    if (flags.window !== undefined && !/^\d+d$/.test(flags.window)) this.error('--window is a number of days, like 365d.')
    if (flags.trust && flags.mode) this.error('Give --trust or --mode, not both: --trust sets the mode.')
    const parts = flags.trust ? trustParts(flags.trust as Trust) : undefined
    // a feed that can only be read takes its trust from the goals setting alone
    const asked = parts && !t.takesPaths ? (modesFor(t).includes(parts.mode) ? parts.mode : 'read') : flags.mode
    let mode = (t.takesPaths ? modeOf(t.id) : asked ?? modeOf(t.id)) as Mode
    if (!modesFor(t).includes(mode)) this.error(`${t.title} can only be read.`)
    let every: number | undefined
    if (flags.every) {
      every = parseEvery(flags.every)
      if (every === undefined || every < SYNC_MIN || every > SYNC_MAX) this.error('--every is from 5m to 7d, like 4h.')
    }
    let readOnly: string | undefined
    if (t.signIn) {
      try {
        await t.signIn(asked ? mode !== 'read' : undefined)
      } catch (err) {
        // it can be read, and only writing failed: connected to be read, said plainly, never half done
        if (!asked || mode === 'read' || !t.readsAlone || t.problem()) this.error((err as Error).message)
        readOnly = `${t.title} is connected to be read only. Writing was not set up: ${(err as Error).message} Then: hwai feed:mode ${t.id} ${mode}`
        mode = 'read'
      }
    }
    const problem = t.problem()
    if (problem && !flags.force) this.error(`${t.title} cannot be read on this machine: ${problem}`)
    const repo = GITHUB_RE.exec(t.id)?.[1]
    if (repo && !problem) {
      try {
        // as GitHub writes it, so one repository is never two feeds
        t = feedType(`github:${await repository(repo)}`)!
      } catch (err) {
        this.error((err as Error).message)
      }
    }
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    // a connector that takes the place of one of our feeds goes on from where that feed had read to
    const own = await settingsOf(client, face.stateId, t, true)
    const old = !own && t.replaces ? await settingsOf(client, face.stateId, feedType(t.replaces)!, true) : undefined
    const was = own ?? old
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
    if (flags.account?.length && !t.accounts) this.error(`${t.title} has no accounts to choose from.`)
    if (flags.account?.length && CONNECTOR_RE.test(t.id)) this.error(`Connect ${t.title} first, then choose with hwai feed:accounts ${t.id}.`)
    let accounts = was?.accounts
    if (flags.account?.length) {
      try {
        accounts = choose(t.accounts!(), [], pickAccounts(t, flags.account))
      } catch (err) {
        this.error((err as Error).message)
      }
    }
    let goal = was?.goal
    if (flags.goal !== undefined) {
      const state = flags['goal-state'] ?? face.stateId
      if (flags.goal && !await premise(client, state, flags.goal)) this.error(`No goal "${flags.goal}" in ${state}.`)
      goal = flags.goal ? {key: flags.goal, state} : undefined
    }
    const {disconnected: _off, goal: _goal, ...kept} = was ?? {} as FeedSettings
    setMode(t.id, mode)
    if (parts) {
      if (t.takesPaths) for (const p of normalPaths(flags.path ?? [])) {
        setFolderMode(t.id, p, parts.mode)
        setGoals(t.id, parts.goals, p)
      }
      else setGoals(t.id, parts.goals)
    }
    const settings: FeedSettings = {...kept, feed: t.id, window: flags.window ?? was?.window ?? '365d', mode,
      exclude: [...new Set([...(was?.exclude ?? []), ...(flags.exclude ?? []).map((e) => e.toLowerCase())])], ...(paths ? {paths} : {}), ...(accounts ? {accounts} : {}), ...(goal ? {goal} : {})}
    await connect(client, face.stateId, t, settings, every ?? old?.every)
    const out = {feed: t.id, face: face.alias, state: face.stateId, premise: feedKey(t), settings, ...(t.replaces ? {replaces: t.replaces} : {}), readable: !problem, ...(readOnly ? {read_only: readOnly} : {})}
    if (!this.jsonEnabled()) {
      this.log(`${was ? 'Updated' : 'Connected'} ${t.title} to ${face.alias}. Its ledger is "${feedKey(t)}" on ${face.stateId}.`)
      if (readOnly) this.log(readOnly)
      this.log(`Next: hwai feed:pull ${t.id} --face ${face.alias} --stock (counts only), then without --stock.`)
    }
    return out
  }
}
