import {BaseCommand} from '../../base.js'
import {COMING, FEED_TYPES} from '../../feeds/registry.js'

export default class FeedList extends BaseCommand {
  static description = 'The kinds of feed this machine can connect to a face, and whether each can be read here now.'

  static flags = {...BaseCommand.baseFlags}

  async run(): Promise<unknown> {
    await this.parse(FeedList)
    const feeds = FEED_TYPES.map((t) => ({feed: t.id, title: t.title, from: t.from, medium: t.medium, problem: t.problem() ?? null}))
    const coming = COMING.map((c) => ({feed: c.id, title: c.title, why: c.why}))
    if (!this.jsonEnabled()) {
      for (const f of feeds) this.log(`${f.feed.padEnd(10)} ${f.title}: ${f.from}${f.problem ? `\n${' '.repeat(11)}not readable here: ${f.problem}` : ''}`)
      for (const c of coming) this.log(`${c.feed.padEnd(10)} ${c.title}: ${c.why}`)
    }
    return {feeds, coming}
  }
}
