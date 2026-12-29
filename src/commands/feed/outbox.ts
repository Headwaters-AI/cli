import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {held, heldAt, parseRef} from '../../feeds/outbox.js'
import {feedType} from '../../feeds/registry.js'

export default class FeedOutbox extends BaseCommand {
  static description =
    'The drafts waiting to be sent: those held in this machine\'s outbox, or, given a pointer, what one draft says ' +
    '(a Gmail draft is read from Gmail). Nothing here is sent to Headwaters. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> outbox://my-mac/3f2a9c1b04de',
    '<%= config.bin %> <%= command.id %> gmail-draft:r-123456789',
  ]

  static flags = {...BaseCommand.baseFlags}

  static args = {
    ref: Args.string({description: 'A draft\'s pointer, as hwai feed:send gave it.'}),
  }

  async run(): Promise<unknown> {
    const {args} = await this.parse(FeedOutbox)
    if (!args.ref) {
      const all = held()
      if (!this.jsonEnabled()) {
        if (!all.length) this.log('No drafts held on this machine.')
        for (const h of all) this.log(`${h.ref}  ${h.feed}  to ${h.to ?? h.thread}  ${h.body.replace(/\s+/g, ' ').slice(0, 60)}`)
      }
      return {drafts: all}
    }
    const r = parseRef(args.ref)
    if (!r) this.error(`Not a draft pointer: ${args.ref}.`)
    try {
      if (r.kind === 'outbox') {
        const h = heldAt(r)
        if (!this.jsonEnabled()) this.log(`${h.feed}${h.from ? `, from ${h.from}` : ''}, to ${h.to ?? `conversation ${h.thread}`}${h.subject ? `, "${h.subject}"` : ''}:\n\n${h.body}`)
        return {ref: args.ref, ...h}
      }
      const t = feedType(r.feed)
      if (!t?.readDraft) this.error(`${r.feed} keeps no drafts.`)
      const d = await t.readDraft(r.id)
      if (!this.jsonEnabled()) this.log(`${t.title}, to ${d.to ?? ''}${d.subject ? `, "${d.subject}"` : ''}:\n\n${d.body}`)
      return {ref: args.ref, feed: t.id, ...d}
    } catch (err) {
      this.error((err as Error).message)
    }
  }
}
