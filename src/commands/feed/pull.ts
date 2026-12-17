import os from 'node:os'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError, HwClient} from '../../client.js'
import {emptyState, pullCircuit} from '../../feeds/circuit.js'
import {connected, DEFAULT_TTL, faceWithState, finish, lease, release, settingsOf, writeEvidence} from '../../feeds/ledger.js'
import {feedType} from '../../feeds/registry.js'
import {compileChunk, sourceText, tokensOf, uploadStyle, withinCeiling} from '../../feeds/send.js'
import type {FeedChunk, FeedSettings, FeedType} from '../../feeds/types.js'

export default class FeedPull extends BaseCommand {
  static description =
    'Pull what is new in a face\'s feeds and send it where it belongs. Each feed is read where it is (nothing is ' +
    'copied to disk), then a model sorts every conversation: everyday writing goes to the face as style material, ' +
    'writing where the person explains, decides or advises is compiled (only with --compile, richest first, up to ' +
    '--max-compile-tokens; --stage uploads the same set as the face\'s documents and threads without compiling them, ' +
    'to compile or delete each one later), and what bears on their goals and promises is written to the face\'s state log as ' +
    'evidence for an agent to work in. The pull is tasked on the feed\'s premise while it runs, so two machines never ' +
    'import the same feed at once, and the premise records how far it has read. A disabled feed (hwai feed:disable) is ' +
    'skipped. --stock reads and counts only: no ' +
    'model, nothing sent. The sorting model is billed at its listed price (free on a linked ChatGPT plan for ' +
    'eligible models); compiles at the compile price.'

  static examples = [
    '<%= config.bin %> <%= command.id %> imessage --stock',
    '<%= config.bin %> <%= command.id %> --all',
    '<%= config.bin %> <%= command.id %> --all --compile --max-compile-tokens 200000',
    '<%= config.bin %> <%= command.id %> --all --stage',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
    all: Flags.boolean({description: 'Every feed connected to the face.', default: false}),
    stock: Flags.boolean({description: 'Read and count only: who, how much, what span. No model, nothing sent, the cursor stays.', default: false}),
    model: Flags.string({description: 'The model that sorts and reads (hwai models:list).', default: 'gpt-6-luna'}),
    compile: Flags.boolean({description: 'Compile the writing worth learning from. Without it, the pull reports what it would compile and its estimate.', default: false}),
    stage: Flags.boolean({description: 'Upload the writing worth learning from (the set --compile would compile) as the face\'s documents and threads, without compiling it: compile or delete each one later.', default: false}),
    'max-compile-tokens': Flags.integer({description: 'The most this pull compiles, in tokens (default 200000). The richest conversations go first; the rest still shape the style, and are not compiled by a later pull.', default: 200_000}),
    self: Flags.string({description: 'How the person is named in threads (default: the face\'s name).'}),
    ttl: Flags.integer({description: `Seconds a pull keeps the feed "up to date" (default ${DEFAULT_TTL}, six and a half hours).`, default: DEFAULT_TTL}),
    limit: Flags.integer({description: 'At most this many items per feed, oldest first (for a first try); the next pull goes on from there.'}),
  }

  static args = {
    feed: Args.string({description: 'The feed to pull (or --all).', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedPull)
    if (!args.feed && !flags.all) this.error('Name a feed, or pass --all.')
    if (flags.stage && flags.compile) this.error('--stage and --compile cannot be used together: --stage uploads without compiling.')
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const self = flags.self ?? face.name
    const types: FeedType[] = []
    if (flags.all) {
      for (const f of await connected(client, face.stateId)) {
        const t = feedType(f.settings.feed)
        if (t) types.push(t)
      }
      if (!types.length) this.error(`No feeds are connected to ${face.alias}: hwai feed:connect <feed> --face ${face.alias}`)
    } else {
      const t = feedType(args.feed as string)
      if (!t) this.error(`No feed called ${args.feed}.`)
      types.push(t)
    }
    const say = (line: string) => {
      if (!this.jsonEnabled()) process.stderr.write(line + '\n')
    }
    const results = []
    for (const t of types) results.push(await this.pullOne(client, t, face, self, flags, say))
    if (!this.jsonEnabled()) for (const r of results) this.log(r.summary)
    // a feed that stopped fails the command, so a caller never builds on a pull that did not happen
    if (results.some((r) => !r.ok)) process.exitCode = 1
    return {face: face.alias, state: face.stateId, feeds: results}
  }

  private async pullOne(client: HwClient, t: FeedType, face: {alias: string; stateId: string}, self: string,
    flags: {stock: boolean; model: string; compile: boolean; stage: boolean; 'max-compile-tokens': number; ttl: number; limit?: number},
    say: (l: string) => void) {
    const settings = await settingsOf(client, face.stateId, t)
    if (!settings) return {feed: t.id, ok: false, error: 'not connected', summary: `${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --face ${face.alias}`}
    if (settings.disabled) {
      return {feed: t.id, ok: true, skipped: 'disabled',
        summary: `${t.title} is disabled on ${face.alias}, so it was not pulled: hwai feed:enable ${t.id} --face ${face.alias}`}
    }
    const problem = t.problem()
    if (problem) return {feed: t.id, ok: false, error: problem, summary: `${t.title}: not readable here. ${problem}`}
    const days = Number(/^(\d+)d$/.exec(settings.window ?? '365d')?.[1] ?? 365)
    const since = new Date(Date.now() - days * 86_400_000).toISOString()
    const read = t.read({self, cursor: settings, since, exclude: settings.exclude ?? [], limit: flags.limit})
    const chunks: FeedChunk[] = read.chunks

    if (flags.stock) {
      const people = new Map<string, {mine: number; theirs: number}>()
      for (const c of chunks) {
        const p = people.get(c.title) ?? {mine: 0, theirs: 0}
        for (const m of c.messages) m.self ? p.mine++ : p.theirs++
        people.set(c.title, p)
      }
      const top = [...people].sort((a, b) => (b[1].mine + b[1].theirs) - (a[1].mine + a[1].theirs)).slice(0, 15)
        .map(([title, n]) => ({title, ...n}))
      const ats = chunks.flatMap((c) => c.messages.map((m) => m.at)).sort()
      const chars = chunks.reduce((n, c) => n + sourceText(c).length, 0)
      return {feed: t.id, ok: true, stock: true, counts: read.counts, first: ats[0] ?? null, last: ats.at(-1) ?? null, top,
        estimate: {tokens: tokensOf(chars), sorting_calls: Math.ceil(chars / 24_000)},
        summary: `${t.title}: ${read.counts.read ?? 0} items, ${read.counts.mine ?? 0} yours, in ${chunks.length} conversations` +
          `${ats[0] ? `, ${ats[0].slice(0, 10)} to ${ats.at(-1)?.slice(0, 10)}` : ''}.`}
    }

    const who = `feed:${t.id}@${os.hostname().split('.')[0]}`
    if (!await lease(client, face.stateId, t, who, 3600)) {
      return {feed: t.id, ok: false, error: 'held', summary: `${t.title}: another pull is running for ${face.alias}; try later.`}
    }
    try {
      say(`${t.title}: ${chunks.length} conversations to sort`)
      const s = await pullCircuit({client, model: flags.model, self, log: (l) => say(`${t.title}: ${l}`)}).run('read', emptyState(chunks))

      // style: everyday writing per medium (agent prompts are not a medium of their own)
      const media = new Map<string, FeedChunk[]>()
      const routes = new Map(s.routes.map((r) => [r.key, r]))
      for (const c of s.face) if (routes.get(c.key)?.style && c.medium !== 'other') (media.get(c.medium) ?? media.set(c.medium, []).get(c.medium)!).push(c)
      let styled = 0
      for (const [medium, cs] of media) styled += await uploadStyle(client, face.alias, medium, cs)

      // compile: within the ceiling, richest first
      const worth = s.face.filter((c) => routes.get(c.key)?.compile)
      const {take, left, tokens} = withinCeiling(worth, flags['max-compile-tokens'])
      const compiled = []
      // --stage uploads the same set without starting a compile: each is compiled or deleted later
      if (flags.compile || flags.stage) for (const c of take) compiled.push(await compileChunk(client, face.alias, self, c, flags.compile))

      // evidence for the state
      const lines = s.evidence.map((e) => JSON.stringify({feed: t.id, ...e}))
      const evidence = await writeEvidence(client, face.stateId, t, lines, who)

      const next: FeedSettings = {...settings, ...read.next, feed: t.id, last_pull: new Date().toISOString(),
        counts: {...read.counts, styled, ...(flags.stage ? {staged: compiled.length, compiled: 0} : {compiled: compiled.length}), evidence}}
      const run = `Read ${read.counts.read ?? 0} items through ${next.imported_through ?? 'now'}: ${styled} messages to style, ` +
        (flags.stage ? `${compiled.length} staged to compile later (about ${tokens} tokens), ` :
          `${compiled.length} compiled (${flags.compile ? `${tokens} tokens` : `${take.length} worth it, about ${tokens} tokens, not started`}), `) +
        `${evidence} evidence messages, ${s.flagged.length} flagged.`
      await finish(client, face.stateId, t, next, run, who, flags.ttl)
      return {feed: t.id, ok: true, counts: next.counts, imported_through: next.imported_through,
        sorting: {calls: s.calls, tokens: s.tokens, model: flags.model},
        compile: {started: flags.compile, staged: flags.stage, worth: worth.length, within_ceiling: take.length, deferred: left.length, tokens,
          items: compiled.map((c) => ({title: c.title, id: c.id, type: c.type, tokens: c.tokens}))},
        flagged: s.flagged, summary: `${t.title}: ${run}`}
    } catch (err) {
      const msg = err instanceof HwAPIError ? `HTTP ${err.statusCode}: ${err.message}` : (err as Error).message
      return {feed: t.id, ok: false, error: msg, summary: `${t.title}: the pull stopped: ${msg}`}
    } finally {
      await release(client, face.stateId, t, who)
    }
  }
}
