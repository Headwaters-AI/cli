import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {faceWithState, finish, settingsOf, writeEvidence} from '../../feeds/ledger.js'
import {goalsOf, trustOf} from '../../feeds/outbox.js'
import {CONNECTOR_RE, feedType} from '../../feeds/registry.js'
import type {FeedSettings} from '../../feeds/types.js'
import {readInput} from '../../utils.js'

export default class FeedMark extends BaseCommand {
  static description =
    'Record what an agent read from a connector feed (connector:<server>, a connector of the person\'s agent app): ' +
    'how far it read, and the evidence it found, one JSON object per line (kind, people, dates, text, sources), ' +
    'written to the face\'s state for the goal step as a pull writes it. The feed is then up to date until its next ' +
    'sync. Only for connector feeds: hwai reads every other feed itself (hwai feed:pull). Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> connector:claude_ai_Gmail --through 2026-12-21T09:00:00Z --evidence found.jsonl',
    '<%= config.bin %> <%= command.id %> connector:claude_ai_Gmail --through 2026-12-21T09:00:00Z',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds (default: me).', default: 'me'}),
    through: Flags.string({description: 'The time of the latest item read, ISO: the next read starts after it.', required: true}),
    evidence: Flags.string({description: 'A file (or - for stdin) of evidence, one JSON object per line. Left out: nothing found.'}),
    read: Flags.integer({description: 'How many items were read.', min: 0}),
  }

  static args = {
    feed: Args.string({description: 'The connector feed: connector:<server>.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedMark)
    if (!CONNECTOR_RE.test(args.feed)) this.error('feed:mark records connector feeds (connector:<server>); hwai reads every other feed with feed:pull.')
    const t = feedType(args.feed)!
    if (Number.isNaN(Date.parse(flags.through))) this.error('--through is a time, like 2026-12-21T09:00:00Z.')
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const s = await settingsOf(client, face.stateId, t)
    if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id}`)
    const raw = flags.evidence ? await readInput(flags.evidence) : ''
    const pieces: Record<string, unknown>[] = []
    for (const [i, line] of raw.split('\n').entries()) {
      if (!line.trim()) continue
      let o: unknown
      try {
        o = JSON.parse(line)
      } catch {
        this.error(`--evidence line ${i + 1} is not JSON.`)
      }
      if (!o || typeof o !== 'object' || Array.isArray(o)) this.error(`--evidence line ${i + 1} is not a JSON object.`)
      pieces.push(o as Record<string, unknown>)
    }
    const who = `feed:${t.id}`
    const lines = pieces.map((e) => JSON.stringify({...e, feed: t.id, goals: goalsOf(t.id), trust: trustOf(t), ...(s.goal ? {goal: s.goal} : {})}))
    const evidence = await writeEvidence(client, face.stateId, t, lines, who)
    const next: FeedSettings = {...s, feed: t.id, imported_through: flags.through, last_pull: new Date().toISOString(),
      counts: {...(flags.read === undefined ? {} : {read: flags.read}), evidence}}
    const run = `Read ${flags.read ?? 'its new'} items through ${flags.through}: ${evidence} evidence messages.`
    await finish(client, face.stateId, t, s, run, who, undefined, {feed: t.id, imported_through: next.imported_through, last_pull: next.last_pull, counts: next.counts})
    if (!this.jsonEnabled()) this.log(`${t.title}: read through ${flags.through}, ${evidence} evidence message${evidence === 1 ? '' : 's'}.`)
    return {feed: t.id, face: face.alias, imported_through: flags.through, counts: next.counts}
  }
}
