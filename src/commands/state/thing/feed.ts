import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {ReplyCommand, stateIdFlag} from '../../../foreman.js'
import {
  LAUNCH_LABEL, Tether, TooBig, contentOf, cronWith, due, expandHome, loadTethers, parseEvery, plist,
  runArgs, same, saveTethers, step,
} from '../../../thing-feed.js'

const LOG = path.join(os.homedir(), '.headwaters', 'feeds.log')
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCH_LABEL}.plist`)

export default class StateThingFeed extends ReplyCommand {
  static description =
    'Tether a thing to a file or folder on this machine: when its content changes, a new version is recorded, ' +
    'and every premise read against the old one is open again. Only what you tether is fed; a thing that is not ' +
    'tethered changes only by hand (hwai state:thing:version). --settle waits until the content has stopped ' +
    'changing for that long, so saving drafts records one version, not one per save. The checks run on this ' +
    'machine every few minutes while it is on. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> deck ~/Documents/Decks/deck.pptx --every 15m --settle 30m',
    '<%= config.bin %> <%= command.id %> site ~/code/site/dist --every 1h',
    '<%= config.bin %> <%= command.id %> --list',
    '<%= config.bin %> <%= command.id %> deck --off',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    every: Flags.string({description: 'How often to check it: 5m, 15m, 6h, 1d (default 15m)', default: '15m'}),
    settle: Flags.string({description: 'Record a change only once it has held this long: 0s, 10m, 1h (default 0s)', default: '0s'}),
    off: Flags.boolean({description: 'Untether it', default: false}),
    list: Flags.boolean({description: 'The tethers on this machine', default: false, exclusive: ['off', 'run']}),
    run: Flags.boolean({description: 'Check every tether that is due now (what the scheduler runs)', default: false, exclusive: ['off']}),
  }

  static args = {
    handle: Args.string({description: 'The thing (with or without the #)'}),
    path: Args.string({description: 'The file or folder it is'}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateThingFeed)
    if (flags.list) return this.list()
    if (flags.run) return this.runDue(flags)
    if (!args.handle) this.error('Name the thing: hwai state:thing:feed <thing> <path>, or --list.')
    const handle = args.handle.replace(/^#/, '').toLowerCase()
    const id = this.stateId(flags)
    const ts = loadTethers()
    if (flags.off) {
      const left = ts.filter((t) => !same(t, {state_id: id, handle}))
      if (left.length === ts.length) this.error(`#${handle} is not tethered on this machine for ${id}.`)
      saveTethers(left)
      if (!left.length) this.unschedule()
      this.log(`#${handle} is untethered. Its versions so far stay on the state.`)
      return {thing: `#${handle}`, tethered: false}
    }
    if (!args.path) this.error('Give the file or folder: hwai state:thing:feed <thing> <path>.')
    const every = parseEvery(flags.every)
    const settle = parseEvery(flags.settle)
    if (!every || every < 60) this.error('--every is a time of at least 1m, such as 15m, 6h or 1d.')
    if (settle === undefined) this.error('--settle is a time, such as 0s, 10m or 1h.')
    const abs = path.resolve(expandHome(args.path))
    if (!fs.existsSync(abs)) this.error(`${abs} does not exist.`)
    try {
      contentOf(abs)
    } catch (err) {
      this.error(err instanceof TooBig ? err.message : `${abs} cannot be read: ${(err as Error).message}`)
    }
    const t: Tether = {
      state_id: id, handle, path: abs, every_s: every, settle_s: settle,
      ...(flags['base-url'] ? {base_url: flags['base-url']} : {}),
    }
    const prior = ts.find((x) => same(x, t))
    if (prior) Object.assign(t, {recorded: prior.recorded, seen: prior.seen, seen_at: prior.seen_at})
    // the first check now, so a mistake (a wrong state, no access) shows here and not in a log
    const out = await this.check(t, flags, Date.now() / 1000, true)
    saveTethers([...ts.filter((x) => !same(x, t)), t])
    this.schedule()
    this.log(`#${handle} is tethered to ${abs}, checked every ${flags.every}` +
      (settle ? `, recorded once a change has held ${flags.settle}` : '') + `. ${out}`)
    return {thing: `#${handle}`, tethered: true, path: abs, every_s: every, settle_s: settle}
  }

  private list(): unknown {
    const ts = loadTethers()
    if (this.jsonEnabled()) return {tethers: ts}
    if (!ts.length) this.log('Nothing is tethered on this machine.')
    for (const t of ts) {
      this.log(`#${t.handle}  ${t.state_id}  ${t.path}  every ${t.every_s}s` + (t.settle_s ? `, settle ${t.settle_s}s` : '') +
        (t.recorded ? `  at ${t.recorded.slice(0, 15)}` : ''))
    }
    return {tethers: ts}
  }

  private async runDue(flags: Record<string, unknown>): Promise<unknown> {
    const ts = loadTethers()
    const now = Date.now() / 1000
    const done: string[] = []
    for (const t of ts.filter((x) => due(x, now))) {
      done.push(`${new Date().toISOString()} #${t.handle} ${t.state_id}: ${await this.check(t, flags, now, false)}`)
    }
    saveTethers(ts)
    for (const l of done) this.log(l)
    return {checked: done.length}
  }

  /** One check; records a version when the content changed and has settled. Returns what happened. */
  private async check(t: Tether, flags: Record<string, unknown>, now: number, first: boolean): Promise<string> {
    let hash: string
    try {
      hash = contentOf(t.path).hash
    } catch (err) {
      t.checked_at = now
      return err instanceof TooBig ? `${err.message} Nothing recorded.` : `${t.path} is gone; nothing recorded.`
    }
    const s = step(t, now, hash)
    if (!s.record) return s.why === 'settling' ? 'It changed; waiting for it to settle.' : 'Unchanged.'
    const client = this.makeClient({...flags, ...(t.base_url ? {'base-url': t.base_url} : {})} as {'base-url'?: string})
    try {
      const got = await client.stateReply('POST', this.statePath(t.state_id, `/things/${encodeURIComponent(t.handle)}/versions`),
        {body: {hash, note: 'from a feed'}})
      if (!got.ok) {
        const msg = String(got.data.text ?? got.data.error ?? got.status)
        if (first) this.error(msg)
        return `refused: ${msg}`
      }
      t.recorded = hash
      return String(got.data.text ?? 'Recorded.')
    } catch (err) {
      const msg = err instanceof HwAPIError ? `HTTP ${err.statusCode}: ${err.message}` : String(err)
      if (first) this.error(msg)
      return msg
    }
  }

  private schedule(): void {
    const args = runArgs(process.execPath, process.argv[1])
    if (process.platform === 'darwin') {
      fs.mkdirSync(path.dirname(PLIST), {recursive: true})
      fs.writeFileSync(PLIST, plist(args, LOG))
      const uid = String(os.userInfo().uid)
      spawnSync('launchctl', ['bootout', `gui/${uid}/${LAUNCH_LABEL}`], {stdio: 'ignore'})
      const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, PLIST], {encoding: 'utf8'})
      if (r.status !== 0) this.warn(`launchctl could not load ${PLIST}: ${r.stderr || r.error}. Run hwai state:thing:feed --run to check by hand.`)
    } else if (process.platform === 'win32') {
      this.warn('This machine has no scheduler hwai can set up: run hwai state:thing:feed --run from Task Scheduler.')
    } else {
      const cur = spawnSync('crontab', ['-l'], {encoding: 'utf8'})
      const r = spawnSync('crontab', ['-'], {input: cronWith(cur.status === 0 ? cur.stdout : '', args, LOG), encoding: 'utf8'})
      if (r.status !== 0) this.warn(`crontab refused: ${r.stderr || r.error}. Run hwai state:thing:feed --run to check by hand.`)
    }
  }

  private unschedule(): void {
    if (process.platform === 'darwin') {
      spawnSync('launchctl', ['bootout', `gui/${os.userInfo().uid}/${LAUNCH_LABEL}`], {stdio: 'ignore'})
      fs.rmSync(PLIST, {force: true})
    } else if (process.platform !== 'win32') {
      const cur = spawnSync('crontab', ['-l'], {encoding: 'utf8'})
      if (cur.status === 0) spawnSync('crontab', ['-'], {input: cronWith(cur.stdout, undefined, LOG), encoding: 'utf8'})
    }
  }
}
