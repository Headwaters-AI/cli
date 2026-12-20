import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {contacts, findContacts} from '../../feeds/apple.js'

export default class FeedContacts extends BaseCommand {
  static description =
    'Who someone in your feeds is, from the Contacts on this Mac: the people whose name holds the words, or who have that number or ' +
    'address, each with their numbers and addresses. Read on this machine; nothing is sent to Headwaters. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> "Marie"',
    '<%= config.bin %> <%= command.id %> +33612345678',
    '<%= config.bin %> <%= command.id %> someone@example.com',
  ]

  static flags = {...BaseCommand.baseFlags}

  static args = {
    who: Args.string({description: 'A name, or part of one, a phone number or an email address.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args} = await this.parse(FeedContacts)
    const c = contacts()
    if (!c.people) this.error('No Contacts could be read here. On a Mac, allow your terminal to read Contacts (System Settings › Privacy & Security › Contacts, or Full Disk Access).')
    const found = findContacts(args.who)
    if (!this.jsonEnabled()) {
      if (!found.length) this.log(`No one in Contacts matches ${args.who}.`)
      for (const p of found) this.log(`${p.name}  ${p.handles.join(', ')}`)
    }
    return {query: args.who, people: found}
  }
}
