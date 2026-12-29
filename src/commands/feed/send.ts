import fs from 'node:fs'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {hold, modeOf, type Outgoing} from '../../feeds/outbox.js'
import {BUILT_IN, feedType} from '../../feeds/registry.js'

export default class FeedSend extends BaseCommand {
  static description =
    'Write a message through a feed, as its mode allows (hwai feed:mode). In drafts mode it becomes a draft for you ' +
    'to send: in the channel\'s own drafts where it has them (Gmail), otherwise in this machine\'s outbox ' +
    '(~/.headwaters/outbox). Either way its text is never sent to Headwaters, and you get a pointer to it (put it on ' +
    'the premise it serves). In full mode it is sent now. A feed in read mode refuses. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> gmail --to sam@example.com --subject "Friday" --body "Still on for Friday?"',
    '<%= config.bin %> <%= command.id %> gmail --thread 18c2f0a1b2c3d4e5 --body "Thanks, that works."',
    '<%= config.bin %> <%= command.id %> imessage --to "Sam Lee" --body "On my way."',
    '<%= config.bin %> <%= command.id %> mail --to sam@example.com --subject Invoice --body-file reply.txt',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    to: Flags.string({description: 'Who it goes to: an address, a number, or a name in Contacts (Messages). Left out in a thread: its other side.'}),
    thread: Flags.string({description: 'The conversation it answers, as hwai feed:search names it.'}),
    from: Flags.string({description: 'The address to send from, one of your own (Apple Mail). Left out: in a thread, the one of yours it was written to; else Mail\'s own choice.'}),
    subject: Flags.string({description: 'The subject (mail). Left out in a thread: Re: its subject.'}),
    body: Flags.string({description: 'The text.'}),
    'body-file': Flags.string({description: 'Read the text from this file.'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${BUILT_IN.filter((t) => t.send).map((t) => t.id).join(', ')}, or a feed helper that can send.`, required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedSend)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    if (!t.send) this.error(`${t.title} can only be read.`)
    const body = flags.body ?? (flags['body-file'] ? fs.readFileSync(flags['body-file'], 'utf8') : undefined)
    if (!body?.trim()) this.error('Give the text: --body or --body-file.')
    if (!flags.to && !flags.thread) this.error('Say who it goes to (--to), or the conversation it answers (--thread).')
    if (flags.from && !t.sender) this.error(`${t.title} sends from its one account: leave out --from.`)
    const o: Outgoing = {body, ...(flags.to ? {to: flags.to} : {}), ...(flags.thread ? {thread: flags.thread} : {}), ...(flags.subject ? {subject: flags.subject} : {})}
    const mode = modeOf(t.id)
    if (mode === 'read') this.error(`${t.title} is read-only on this machine, so nothing was written. Only you can change that: hwai feed:mode ${t.id} drafts.`)
    try {
      // settled now, so the draft shows the address it will go from
      const from = t.sender?.({...o, ...(flags.from ? {from: flags.from} : {})})
      if (from) o.from = from
      if (mode === 'full') {
        const id = await t.send(o)
        if (!this.jsonEnabled()) this.log(`Sent through ${t.title}.`)
        return {feed: t.id, mode, sent: true, id, ...(from ? {from} : {})}
      }
      const draft = t.draft ? await t.draft(o) : hold(t.id, o)
      if (!this.jsonEnabled()) this.log(`Drafted in ${t.draft ? `your ${t.title} drafts` : 'this machine\'s outbox'}: ${draft}. It is sent when you send it (hwai feed:release ${draft}).`)
      return {feed: t.id, mode, sent: false, draft, ...(from ? {from} : {})}
    } catch (err) {
      // the error itself, so --json keeps its reason
      this.error(err as Error)
    }
  }
}
