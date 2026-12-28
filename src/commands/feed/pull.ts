import crypto from 'node:crypto'
import os from 'node:os'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {folderOf} from '../../feeds/files.js'
import {goalsOf, trustOf} from '../../feeds/outbox.js'
import {HwAPIError, HwClient} from '../../client.js'
import {batches, BUDGET, type CircuitOptions, emptyState, planOf, pullCircuit, recorded, summarize, summarizeSystem, summaryInput} from '../../feeds/circuit.js'
import {connected, faceWithState, feedKey, finish, lease, needsRenewal, premise, release, settingsOf, writeEvidence} from '../../feeds/ledger.js'
import {type Given, NeedCalls} from '../../feeds/connectors.js'
import {readGiven} from '../../feeds/given.js'
import {CONNECTOR_RE, feedType} from '../../feeds/registry.js'
import {reportVersions} from '../../feeds/sources.js'
import {compileChunk, newPart, partsOf, type Segment, segmentOf, sourceText, startCompile, tokensOf, uploadStyle, withinCeiling} from '../../feeds/send.js'
import {reasonOf} from '../../net.js'
import type {FeedChunk, FeedCursor, FeedSettings, FeedType, ReadResult} from '../../feeds/types.js'
import {chatgptLinked} from '../../style.js'
import {readInput} from '../../utils.js'

/** What --plan pins, so --apply reads the same items: the person's label, the window's start, how many items. */
interface PlanToken {
  self: string
  since: string
  items: number
  /** the cursor the plan's read ended at */
  next?: FeedCursor
  /** the read, hashed: the feed, the face's state, the cursor it started from, and every message */
  hash: string
}
const encode = (p: PlanToken) => Buffer.from(JSON.stringify(p)).toString('base64url')
function decode(token: unknown): PlanToken | undefined {
  try {
    const p = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8')) as PlanToken
    return typeof p.self === 'string' && typeof p.since === 'string' && Number.isInteger(p.items) && typeof p.hash === 'string' ? p : undefined
  } catch {
    return undefined
  }
}
function readHash(t: FeedType, stateId: string, self: string, settings: FeedSettings, chunks: FeedChunk[]): string {
  return crypto.createHash('sha256').update(JSON.stringify({feed: t.id, state: stateId, self,
    cursor: {imported_through: settings.imported_through ?? null, position: settings.position ?? null}, chunks})).digest('hex')
}

export const WAITING = 'Waiting for your agent to sort. Link ChatGPT to sort overnight for free.'

type Mode = {kind: 'pull'} | {kind: 'plan'} | {kind: 'apply'; token: PlanToken; answers: unknown[]; summaries: Record<string, unknown>; given?: unknown}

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
    'eligible models); compiles at the compile price.\n\n' +
    'Each sync of a conversation that has something new is uploaded as a part of its own, under the conversation\'s ' +
    'address: <address>/0001, then /0002, and so on, so a compile reads only what is new (hwai lists a conversation\'s ' +
    'parts in order with ?series=<address>). A thread part after the first opens with a short summary of the ' +
    'conversation so far, spoken by "Summary" (never the person), written by the sorting model on the same terms ' +
    'from the previous part and its own summary. A document part carries no summary. Each part\'s label ends with the ' +
    'send time of the last message it covers ("<title> to <time>"): when a pull reads messages again (its cursor went ' +
    'back, or the feed was connected again), only those sent after that time are sent.\n\n' +
    'Sorting in your own agent: --plan reads the feed as a pull would and prints the work as JSON, calling no model ' +
    'and writing nothing: {"feed","face","plan","items","conversations","system":{"route","separate","extract"},' +
    '"batches":[{"route":"<input>","separate":[{"key","text"}],"extract":[{"key","text"}]}],"summarize":[{"key","text"}]}. For each batch, ask the ' +
    'model with system.route and the batch\'s route input; its answer must name each of the batch\'s conversations once, ' +
    'by its key. Then, from the conversations route sent to style or compile, join their separate texts in order with a blank line and ask with system.separate; from those it ' +
    'sent to the state, join their extract texts the same way and ask with system.extract. Skip a step with no ' +
    'conversations. For each entry of summarize (a conversation already uploaded before), ask with system.summarize and its ' +
    'text: the summary opens the conversation\'s next part. Then --apply <file> (or - for stdin) with {"plan":"<plan>","batches":[{"route":{"routes":[...]},' +
    '"separate":{"changes":[...]},"extract":{"evidence":[...]}}],"summaries":{"<key>":{"summary":"..."}}}, one batch entry per batch in order, ' +
    'and a summary for each summarize entry the pull uploads (one routed nowhere may be left out), each answer the JSON ' +
    'its step asks for (or the model\'s raw text). --apply checks the answers as a model\'s are checked and finishes ' +
    'the pull; it refuses a plan the feed has moved past. Keep neither file: both hold your messages.\n\n' +
    'A connector feed (connector:claude_ai_Gmail) is read through the app that holds the connector: --plan answers ' +
    '{"calls":[{"tool","args"}]} until it has what it needs. Make each call on the connector, then run --plan ' +
    'again with --given and every answer so far, as [{"tool","args","result"}]. Hand the same list to --apply as "given".\n\n' +
    '--unattended is for a schedule: it never bills credits. With ChatGPT linked it sorts there (oauth_only); ' +
    'without a link it calls no model, leaves the feed due and its cursor where it was, and says it is waiting for ' +
    'your agent.'

  static examples = [
    '<%= config.bin %> <%= command.id %> imessage --stock',
    '<%= config.bin %> <%= command.id %> --all',
    '<%= config.bin %> <%= command.id %> --all --compile --max-compile-tokens 200000',
    '<%= config.bin %> <%= command.id %> --all --stage',
    '<%= config.bin %> <%= command.id %> imessage --plan > plan.json',
    '<%= config.bin %> <%= command.id %> imessage --apply answers.json --stage',
    '<%= config.bin %> <%= command.id %> --all --unattended',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face (default: me).', default: 'me'}),
    all: Flags.boolean({description: 'Every feed connected to the face.', default: false}),
    stock: Flags.boolean({description: 'Read and count only: who, how much, what span. No model, nothing sent, the cursor stays.', default: false}),
    model: Flags.string({description: 'The model that sorts and reads (hwai models:list).', default: 'gpt-6-luna'}),
    compile: Flags.boolean({description: 'Compile the writing worth learning from, and start any compile of it that an earlier pull left unstarted. Without it, the pull reports what it would compile and its estimate.', default: false}),
    stage: Flags.boolean({description: 'Upload the writing worth learning from (the set --compile would compile) as the face\'s documents and threads, without compiling it: compile or delete each one later.', default: false}),
    'max-compile-tokens': Flags.integer({description: 'The most this pull compiles, in tokens (default 200000). The richest conversations go first; the rest still shape the style, and are not compiled by a later pull.', default: 200_000}),
    self: Flags.string({description: 'How the person is named in threads (default: the face\'s name).'}),
    ttl: Flags.integer({description: 'Seconds a pull keeps the feed "up to date". Left out: twice the feed\'s interval (hwai feed:every), and at least a day.', min: 1}),
    limit: Flags.integer({description: 'At most this many items per feed, oldest first (for a first try); the next pull goes on from there.'}),
    plan: Flags.boolean({description: 'Print the sorting work as JSON for your own agent to answer: no model, nothing sent, the cursor stays.', default: false}),
    apply: Flags.string({description: 'Finish a pull with your agent\'s answers to --plan (a file, or - for stdin).'}),
    given: Flags.string({description: 'With --plan, for a connector feed: the connector\'s answers so far, as JSON [{"tool","args","result"}] (a file, or - for stdin). With --apply they go in the answers, as "given".', dependsOn: ['plan']}),
    unattended: Flags.boolean({description: 'For a scheduled run: never bill credits. Sorts on a linked ChatGPT plan, or waits for your agent.', default: false}),
  }

  static args = {
    feed: Args.string({description: 'The feed to pull (or --all).', required: false}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedPull)
    if (!args.feed && !flags.all) this.error('Name a feed, or pass --all.')
    if (flags.stage && flags.compile) this.error('--stage and --compile cannot be used together: --stage uploads without compiling.')
    const sorted = [flags.plan && '--plan', flags.apply !== undefined && '--apply', flags.stock && '--stock', flags.unattended && '--unattended'].filter(Boolean)
    if (sorted.length > 1) this.error(`${sorted.join(' and ')} cannot be used together.`)
    if ((flags.plan || flags.apply !== undefined) && (flags.all || !args.feed)) this.error('--plan and --apply take one feed, by name.')
    let mode: Mode = flags.plan ? {kind: 'plan'} : {kind: 'pull'}
    if (flags.apply !== undefined) {
      let answers: Record<string, unknown>
      try {
        answers = JSON.parse(await readInput(flags.apply)) as Record<string, unknown>
      } catch (err) {
        this.error(`--apply: could not read the answers: ${(err as Error).message}`)
      }
      const token = decode(answers?.plan)
      if (!token) this.error('--apply: the answers carry no plan. Copy "plan" from the --plan output into them.')
      if (!Array.isArray(answers.batches)) this.error('--apply: the answers have no "batches" list.')
      const summaries = answers.summaries ?? {}
      if (typeof summaries !== 'object' || Array.isArray(summaries)) this.error('--apply: "summaries" must be an object, by conversation key.')
      mode = {kind: 'apply', token, answers: answers.batches, summaries: summaries as Record<string, unknown>, given: answers.given}
    }
    const given = await readGiven(this, flags.given, mode.kind === 'apply' ? mode.given : undefined)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const self = flags.self ?? (mode.kind === 'apply' ? mode.token.self : face.name)
    const types: FeedType[] = []
    if (flags.all) {
      for (const f of await connected(client, face.stateId)) {
        // a connector feed is read by the agent, through its connector (hwai feed:mark)
        const t = CONNECTOR_RE.test(f.settings.feed) ? undefined : feedType(f.settings.feed)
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
    let link: Promise<boolean | undefined> | undefined
    // asked once, and only when an unattended pull has something to sort
    const linked = () => (link ??= chatgptLinked(client))
    if (mode.kind === 'plan') {
      const r = await this.pullOne(client, types[0]!, face, self, flags, say, mode, linked, given)
      if (!this.jsonEnabled()) this.log(JSON.stringify(r, null, 2))
      if (!r.ok) process.exitCode = 1
      return r
    }
    const results = []
    for (const t of types) results.push(await this.pullOne(client, t, face, self, flags, say, mode, linked, given))
    if (!this.jsonEnabled()) for (const r of results) this.log(r.summary)
    // a feed that stopped fails the command, so a caller never builds on a pull that did not happen
    if (results.some((r) => !r.ok)) process.exitCode = 1
    return {face: face.alias, state: face.stateId, feeds: results}
  }

  /** One feed's pull. What stops it is its own answer, so the feeds after it are still pulled and those before it still told. */
  private async pullOne(...a: Parameters<FeedPull['pullFeed']>): Promise<Record<string, unknown> & {ok: boolean; summary: string}> {
    const t = a[1]
    try {
      return await this.pullFeed(...a)
    } catch (err) {
      const msg = err instanceof HwAPIError ? `HTTP ${err.statusCode}: ${err.message}` : (err as Error).message
      return {feed: t.id, ok: false, error: msg, ...reasonOf(err), summary: `${t.title}: the pull stopped: ${msg}`}
    }
  }

  private async pullFeed(client: HwClient, t: FeedType, face: {alias: string; stateId: string}, self: string,
    flags: {stock: boolean; model: string; compile: boolean; stage: boolean; 'max-compile-tokens': number; ttl?: number; limit?: number; unattended: boolean},
    say: (l: string) => void, mode: Mode, linked: () => Promise<boolean | undefined>, given: Given[] = []): Promise<Record<string, unknown> & {ok: boolean; summary: string}> {
    const settings = await settingsOf(client, face.stateId, t)
    if (!settings) return {feed: t.id, ok: false, error: 'not connected', reason: 'not_connected', summary: `${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --face ${face.alias}`}
    if (settings.disabled) {
      return {feed: t.id, ok: true, skipped: 'disabled', reason: 'disabled',
        summary: `${t.title} is disabled on ${face.alias}, so it was not pulled: hwai feed:enable ${t.id} --face ${face.alias}`}
    }
    const problem = t.problem()
    if (problem) return {feed: t.id, ok: false, error: problem, summary: `${t.title}: not readable here. ${problem}`}
    const days = Number(/^(\d+)d$/.exec(settings.window ?? '365d')?.[1] ?? 365)
    // --apply reads what its plan read: the same window, and as many items (new ones wait for the next pull)
    const now = mode.kind === 'apply' ? Date.parse(mode.token.since) + days * 86_400_000 : Date.now()
    const since = mode.kind === 'apply' ? mode.token.since : new Date(now - days * 86_400_000).toISOString()
    const limit = mode.kind === 'apply' ? mode.token.items : flags.limit
    const read: ReadResult | Error = limit === 0 ? {chunks: [], next: {}, counts: {read: 0}}
      : await t.read({self, cursor: settings, since, exclude: settings.exclude ?? [], limit, paths: settings.paths, accounts: settings.accounts, key: face.stateId, given, now,
        upTo: mode.kind === 'apply' ? mode.token.next : undefined}).catch((e: Error) => e)
    // a connector's read that needs more of it: the calls, for the harness that holds the connector to make
    if (read instanceof NeedCalls && mode.kind === 'plan') {
      return {feed: t.id, face: face.alias, ok: true, calls: read.calls, summary: `${t.title}: ${read.calls.length} calls to make`}
    }
    if (read instanceof Error) return {feed: t.id, ok: false, error: read.message, ...reasonOf(read), summary: `${t.title}: ${read.message}`}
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

    const hash = readHash(t, face.stateId, self, settings, chunks)
    if (mode.kind === 'plan') {
      const plan = encode({self, since, items: read.counts.read ?? 0, next: read.next, hash})
      const work = planOf(chunks, self, undefined, undefined, t.goalsOnly)
      // a conversation with a part on the server already: its next part opens with a summary, which the agent writes too
      const toSummarize = []
      const parts = partsOf(client, face.alias)
      for (const c of chunks) {
        if (c.solo || t.goalsOnly) continue
        const sg = await segmentOf(client, face.alias, c, parts)
        if (sg.previous) toSummarize.push({key: c.key, text: summaryInput(c.key, c.title, sg.previous)})
      }
      return {feed: t.id, face: face.alias, ok: true, plan, items: read.counts.read ?? 0, conversations: chunks.length,
        system: {...work.system, summarize: summarizeSystem(self)}, batches: work.batches, summarize: toSummarize,
        summary: `${t.title}: ${chunks.length} conversations to sort`}
    }
    if (mode.kind === 'apply') {
      if (mode.token.hash !== hash) {
        return {feed: t.id, ok: false, error: 'stale', reason: 'stale',
          summary: `${t.title}: the feed has moved since --plan (another pull ran, or what it read changed), so these answers no longer match. Run --plan again.`}
      }
      const want = batches(chunks, BUDGET).length
      if (mode.answers.length !== want) {
        return {feed: t.id, ok: false, error: 'answers', reason: 'answers', summary: `${t.title}: the plan has ${want} batches, and the answers have ${mode.answers.length}.`}
      }
    }
    // nothing new (#2581): no conversation, no changed file, the cursor where it was. The read is written to the
    // state only once the feed's last one is half gone (half-life renewal): a feed read every 5 minutes adds a
    // few log lines a day, not one per read, and stays up to date between them
    const moved = (['imported_through', 'position'] as const).some((k) => read.next[k] !== undefined && read.next[k] !== settings[k])
    if (!chunks.length && !(read.versions ?? []).length && !moved) {
      const had = await premise(client, face.stateId, feedKey(t))
      const ttl = typeof had?.ttl_seconds === 'number' ? had.ttl_seconds : 0
      const until = typeof had?.verified_until === 'string' && had.status === 'verified' ? had.verified_until : undefined
      let renew = !ttl || needsRenewal(until, ttl)
      if (renew) {
        const who = `feed:${t.id}@${os.hostname().split('.')[0]}`
        await finish(client, face.stateId, t, settings, `Read ${read.counts.read ?? 0} items: nothing new since ${settings.imported_through ?? 'the last read'}.`,
          who, flags.ttl, {last_pull: new Date().toISOString()}).catch((err: unknown) => {
          // another computer is reading it now, and will say so itself
          if (reasonOf(err).reason !== 'held') throw err
          renew = false
        })
      }
      return {feed: t.id, ok: true, idle: true, renewed: renew, counts: {read: read.counts.read ?? 0}, imported_through: settings.imported_through,
        checked_at: new Date().toISOString(),
        summary: `${t.title}: nothing new since ${settings.imported_through?.slice(0, 16).replace('T', ' ') ?? 'the last read'}.`}
    }
    // a schedule never bills credits: with no ChatGPT link (or none it can see) the sorting waits for the person's agent
    if (flags.unattended && chunks.length && await linked() !== true) {
      return {feed: t.id, ok: true, skipped: 'waiting', waiting: chunks.length, summary: `${t.title}: ${WAITING}`}
    }

    const who = `feed:${t.id}@${os.hostname().split('.')[0]}`
    const refused = await lease(client, face.stateId, t, who, 3600)
    if (refused) {
      const {reason} = reasonOf(refused)
      return {feed: t.id, ok: false, error: reason === 'held' ? 'held' : refused.message, ...(reason ? {reason} : {}), summary: `${t.title}: ${refused.message}`}
    }
    // a pull that is stopped (a harness's time limit) lets the feed go, so another computer need not wait an hour
    const stopped = () => {
      setTimeout(() => process.exit(143), 5000).unref()
      void release(client, face.stateId, t, who).finally(() => process.exit(143))
    }
    process.once('SIGTERM', stopped)
    try {
      // what was read is only good if no other pull finished between the read and the lock
      const now = await settingsOf(client, face.stateId, t)
      if (now?.imported_through !== settings.imported_through || JSON.stringify(now?.position) !== JSON.stringify(settings.position)) {
        return {feed: t.id, ok: false, error: 'stale', reason: 'stale', summary: `${t.title}: the feed has moved since --plan or since it was read (another pull ran). Run it again.`}
      }
      say(`${t.title}: ${chunks.length} conversations to sort`)
      const opts: CircuitOptions = {client, model: flags.model, self, log: (l) => say(`${t.title}: ${l}`), oauthOnly: flags.unattended, goalsOnly: t.goalsOnly,
        answers: mode.kind === 'apply' ? recorded(mode.answers) : undefined}
      const s = await pullCircuit(opts).run('read', emptyState(chunks))
      const routes = new Map(s.routes.map((r) => [r.key, r]))

      // compile: each conversation's next part holds only what its last part does not, within the ceiling, richest first
      const worth = s.face.filter((c) => routes.get(c.key)?.compile)
      const segments = new Map<string, Segment>()
      let candidates = worth
      let alreadySent = 0
      // parts an earlier pull uploaded whose compile never started: --compile starts them
      const unmade = new Set<string>()
      if (flags.compile || flags.stage) {
        candidates = []
        const parts = partsOf(client, face.alias)
        for (const c of worth) {
          const sg = await segmentOf(client, face.alias, c, parts)
          let part = newPart(c, sg)
          if (!part && flags.compile && sg.previous?.unmade) {
            part = c
            unmade.add(c.key)
          }
          if (!part) {
            alreadySent++
            continue
          }
          candidates.push(part)
          segments.set(c.key, sg)
        }
      }
      const {take, left, tokens} = withinCeiling(candidates, flags['max-compile-tokens'])
      // every summary before anything is written: a missing or failed one stops the pull with nothing sent
      const summaries = new Map<string, string>()
      for (const c of take) {
        const prev = segments.get(c.key)?.previous
        if (c.solo || !prev || unmade.has(c.key)) continue
        let answer: unknown
        if (mode.kind === 'apply') {
          answer = mode.summaries[c.key]
          if (answer === undefined || answer === null) throw new Error(`the answers have no summary for ${c.key}: --plan lists it under summarize`)
        }
        summaries.set(c.key, await summarize(opts, s, summaryInput(c.key, c.title, prev), answer))
      }

      // style: everyday writing per medium (agent prompts are not a medium of their own)
      const media = new Map<string, FeedChunk[]>()
      for (const c of s.face) if (routes.get(c.key)?.style && c.medium !== 'other') (media.get(c.medium) ?? media.set(c.medium, []).get(c.medium)!).push(c)
      let styled = 0
      for (const [medium, cs] of media) styled += await uploadStyle(client, face.alias, medium, cs)

      const compiled = []
      // --stage uploads the same set without starting a compile: each is compiled or deleted later
      if (flags.compile || flags.stage) {
        // a part covers every message read of its conversation, up to the last, including lines the cleaning dropped
        const readUpTo = new Map(chunks.map((c) => [c.key, c.messages.reduce((t, m) => (m.at > t ? m.at : t), '')]))
        for (const c of take) {
          if (unmade.has(c.key)) {
            const prev = segments.get(c.key)!.previous!
            await startCompile(client, prev.solo, prev.id)
            compiled.push({key: c.key, title: c.title, id: prev.id, type: prev.solo ? 'document' : 'thread', tokens: tokensOf(sourceText(c).length),
              started: true, source_uri: prev.source_uri})
            continue
          }
          compiled.push(await compileChunk(client, face.alias, self, c, flags.compile,
            {uri: segments.get(c.key)!.uri, summary: summaries.get(c.key), through: readUpTo.get(c.key) || undefined}))
        }
      }

      // evidence for the state
      // a source with its own URI (a file) goes with the evidence at the version read, so a premise written from it can ref it
      const refOf = new Map(chunks.filter((c) => c.uri).flatMap((c) => [[c.key, c.uri!] as const, ...c.messages.map((m) => [m.id, c.uri!] as const)]))
      const versionOf = new Map((read.versions ?? []).map((v) => [v.uri, v.version]))
      const lines = s.evidence.map((e) => {
        const refs = (e.sources ?? []).map((k) => refOf.get(k)).filter((u): u is string => !!u && versionOf.has(u)).map((uri) => ({uri, version: versionOf.get(uri)!}))
        // what the goal step may do with it: the folder's setting for a file, else the feed's (hwai feed:goals)
        const folder = refs.length && t.takesPaths ? folderOf(refs[0].uri, settings.paths ?? []) : undefined
        // `read` and `of` let a pull sent again see that this evidence is in the log
        return JSON.stringify({feed: t.id, ...e, read: hash.slice(0, 12), of: s.evidence.length, ...(refs.length ? {refs} : {}), goals: goalsOf(t.id, folder), trust: trustOf(t, folder), ...(settings.goal ? {goal: settings.goal} : {})})
      })
      const evidence = await writeEvidence(client, face.stateId, t, lines, who)

      const changes: Partial<FeedSettings> = {...read.next, feed: t.id, last_pull: new Date().toISOString(),
        counts: {...read.counts, styled, ...(flags.stage ? {staged: compiled.length, compiled: 0} : {compiled: compiled.length}), evidence}}
      const next: FeedSettings = {...settings, ...changes, feed: t.id}
      const run = `Read ${read.counts.read ?? 0} items through ${next.imported_through ?? 'now'}: ${styled} messages to style, ` +
        (flags.stage ? `${compiled.length} staged to compile later (about ${tokens} tokens), ` :
          `${compiled.length} compiled (${flags.compile ? `${tokens} tokens` : `${take.length} worth it, about ${tokens} tokens, not started`}), `) +
        (alreadySent ? `${alreadySent} already sent, ` : '') +
        `${evidence} evidence messages, ${s.flagged.length} flagged.`
      await finish(client, face.stateId, t, settings, run, who, flags.ttl, changes)
      // each changed source at its new version: every premise that refs it at an older one is open again
      const reopened = await reportVersions(client, read.versions ?? [])
      return {feed: t.id, ok: true, counts: next.counts, imported_through: next.imported_through,
        sorting: {calls: s.calls, tokens: s.tokens, model: mode.kind === 'apply' ? 'your agent' : flags.model},
        compile: {started: flags.compile, staged: flags.stage, worth: worth.length, already_sent: alreadySent, within_ceiling: take.length,
          deferred: left.length, tokens,
          items: compiled.map((c) => ({title: c.title, id: c.id, type: c.type, tokens: c.tokens, source_uri: c.source_uri,
            summary: summaries.has(c.key)}))},
        ...(read.versions?.length ? {reported: read.versions.length, reopened} : {}),
        flagged: s.flagged, summary: `${t.title}: ${run}${reopened.length ? ` ${reopened.length} premises that ref a changed source are open again.` : ''}`}
    } finally {
      process.removeListener('SIGTERM', stopped)
      await release(client, face.stateId, t, who)
    }
  }
}
