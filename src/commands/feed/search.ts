import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {accountsOf} from '../../feeds/ledger.js'
import {feedIds, feedType} from '../../feeds/registry.js'
import {type SearchHit, type SearchQuery, wordsOf} from '../../feeds/search.js'
import {isCalendarDate, localTime} from '../../utils.js'

/** A calendar date as the start (or the very end) of that day on this computer's clock. */
function dayMs(s: string, end: boolean): number {
  const [y, m, d] = s.split('-').map(Number)
  return end ? new Date(y, m - 1, d + 1).getTime() - 1 : new Date(y, m - 1, d).getTime()
}

const searchable = () => feedIds().filter((f) => feedType(f)?.search)

/** How long one search looks. A mailbox of hundreds of thousands of messages cannot be read to its end each time. */
const BUDGET_MS = 30_000

export default class FeedSearch extends BaseCommand {
  static strict = false

  static description =
    'Search a feed\'s own messages, not only what a pull sent to a face. Messages and Mail are read on this computer; ' +
    'Gmail is searched through Google with the sign-in hwai feed:connect gmail kept. Nothing is sent to Headwaters. ' +
    'Case-insensitive, and every word must appear. Newest first, each with the conversation (its id and label as the ' +
    'feed names it), who sent it, when, and the text. In a very large mailbox it looks for 30 seconds, then says how far ' +
    'back it got: --from and --since make it quicker, and --until looks further back. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> imessage "dinner friday"',
    '<%= config.bin %> <%= command.id %> mail invoice --from acme --since 2026-01-01 --limit 5',
    '<%= config.bin %> <%= command.id %> gmail "flight confirmation" --json',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face the feed is connected to: only the accounts chosen for it are searched (default: me).', default: 'me'}),
    limit: Flags.integer({description: 'The most messages to return.', default: 20, min: 1}),
    since: Flags.string({description: 'Only messages on or after this date (YYYY-MM-DD, this computer\'s clock).'}),
    until: Flags.string({description: 'Only messages on or before this date (YYYY-MM-DD, this computer\'s clock).'}),
    from: Flags.string({description: 'Only messages whose sender\'s name, address or number contains this ("me" for your own).'}),
  }

  static args = {
    feed: Args.string({description: 'The feed: imessage, mail or gmail.', required: true}),
    words: Args.string({description: 'The words to find, all of them. Quote them, or write them after the feed.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, argv, flags} = await this.parse(FeedSearch)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    if (!t.search) this.error(`${t.title} cannot be searched: hwai feed:search takes ${searchable().join(', ')}.`)
    for (const [name, v] of [['--since', flags.since], ['--until', flags.until]] as const) {
      if (v !== undefined && !isCalendarDate(v)) this.error(`${name} takes a date as YYYY-MM-DD, not "${v}".`)
    }
    const words = wordsOf(argv.slice(1).map(String).join(' '))
    if (!words.length) this.error('Give the words to search for.')
    const q: SearchQuery = {words, limit: flags.limit, budgetMs: BUDGET_MS, from: flags.from?.trim() || undefined,
      since: flags.since ? dayMs(flags.since, false) : undefined, until: flags.until ? dayMs(flags.until, true) : undefined}
    if (q.since !== undefined && q.until !== undefined && q.since > q.until) this.error('--since is after --until.')
    const problem = t.problem()
    if (problem) this.error(`${t.title}: not readable here. ${problem}`)
    let hits: SearchHit[]
    try {
      q.accounts = await accountsOf(this.makeClient(flags), flags.face, t)
      hits = await t.search(q, 'me')
    } catch (err) {
      // the same error, so its reason goes with it
      this.error(Object.assign(err as Error, {message: `${t.title}: ${(err as Error).message}`}))
    }
    const conversations = new Set(hits.map((h) => h.conversation.id)).size
    const back = q.cutAt === undefined ? null : new Date(q.cutAt).toISOString()
    const day = back && localTime(back).slice(0, 10)
    if (!this.jsonEnabled()) {
      for (const h of hits) {
        this.log(`${localTime(h.at)}  ${h.from} in ${h.conversation.label} [${h.conversation.id}]`)
        this.log(h.text.split('\n').map((l) => `  ${l}`).join('\n'))
        this.log('')
      }
      this.log(`${hits.length} message${hits.length === 1 ? '' : 's'} in ${conversations} conversation${conversations === 1 ? '' : 's'}` +
        `${hits.length >= q.limit ? ` (stopped at --limit ${q.limit})` : ''}.`)
      if (q.unreadable) this.log(`${q.unreadable} message${q.unreadable === 1 ? ' is' : 's are'} not downloaded on this computer: only the subject was searched.`)
      if (back) this.log(`Looked back to ${localTime(back)}, then stopped after ${BUDGET_MS / 1000} seconds. --until ${day} looks further back.`)
    }
    return {feed: t.id, words, limit: q.limit, since: flags.since ?? null, until: flags.until ?? null, from: q.from ?? null,
      count: hits.length, conversations, more: hits.length >= q.limit || back !== null, searched_back_to: back,
      ...(q.unreadable ? {unreadable: q.unreadable} : {}),
      ...(back ? {next: `Not every message was looked at. --until ${day} looks further back.`} : {}), matches: hits}
  }
}
