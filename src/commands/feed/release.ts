import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {claim, drop, heldAt, parseRef, unclaim} from '../../feeds/outbox.js'
import {reasonOf} from '../../net.js'
import {feedType} from '../../feeds/registry.js'

export default class FeedRelease extends BaseCommand {
  static description =
    'Send a draft: you approving what an agent wrote. A draft held in an outbox is sent from the machine that holds ' +
    'it; a Gmail draft is sent from Gmail. Once sent, the draft is gone. Meant for you: 3rdI does not let an agent run ' +
    'it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> outbox://my-mac/3f2a9c1b04de',
    '<%= config.bin %> <%= command.id %> gmail-draft:r-123456789',
  ]

  static flags = {...BaseCommand.baseFlags}

  static args = {
    ref: Args.string({description: 'The draft\'s pointer, as hwai feed:send gave it.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args} = await this.parse(FeedRelease)
    const r = parseRef(args.ref)
    if (!r) this.error(`Not a draft pointer: ${args.ref}.`)
    try {
      if (r.kind === 'outbox') {
        const h = heldAt(r)
        const t = feedType(h.feed)
        if (!t?.send) this.error(`${h.feed} cannot send.`)
        // taken before it is sent: a second release, or one after this was cut off, never sends it again
        claim(h.id)
        let id
        try {
          id = await t.send(h)
        } catch (err) {
          // no answer is not a no: it may have gone out, so it is not offered again
          if (!['network', 'timeout', 'upstream'].includes(reasonOf(err).reason ?? '')) unclaim(h.id)
          throw err
        }
        drop(h.id)
        if (!this.jsonEnabled()) this.log(`Sent through ${t.title}.`)
        return {ref: args.ref, feed: t.id, sent: true, id}
      }
      const t = feedType(r.feed)
      if (!t?.sendDraft) this.error(`${r.feed} keeps no drafts.`)
      const id = await t.sendDraft(r.id)
      if (!this.jsonEnabled()) this.log(`Sent through ${t.title}.`)
      return {ref: args.ref, feed: t.id, sent: true, id}
    } catch (err) {
      // the error itself, so --json keeps its reason
      this.error(err as Error)
    }
  }
}
