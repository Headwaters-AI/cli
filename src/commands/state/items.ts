import {BaseCommand} from '../../base.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'
import {HwAPIError} from '../../client.js'
import {CONVERSATIONS_PATH, PremiseState, conversationHint, itemLines, premiseLines} from '../../conversation.js'
import {seg} from '../../utils.js'

export default class StateItems extends ReplyCommand {
  static description =
    'List a state\'s history in order, every write: each premise as written, messages and notes, decisions ' +
    'with their choice and status, and the options a face proposed. Ends with the premises in force now, each ' +
    'with its status. state:get reads the state as it is now. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --json',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateItems)
    const stateId = this.stateId(flags)
    const client = this.makeClient(flags)

    type Page = {data?: Array<Record<string, unknown>>; premises?: Record<string, PremiseState>; has_more?: boolean; last_id?: string}
    const all: Array<Record<string, unknown>> = []
    let premises: Record<string, PremiseState> | undefined
    try {
      // oldest first, a page at a time, until the last page
      let after = ''
      for (;;) {
        const page = (await client.get(
          `${CONVERSATIONS_PATH}/${seg(stateId)}/history?order=asc&limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
        )) as Page
        all.push(...(page.data ?? []))
        premises = page.premises ?? premises
        if (!page.has_more || !page.last_id) break
        after = page.last_id
      }
    } catch (err) {
      if (err instanceof HwAPIError) {
        const hint = conversationHint(err)
        this.error(`HTTP ${err.statusCode}: ${err.message}${hint ? `\n${hint}` : ''}`)
      }
      throw err
    }

    const data = {object: 'list', data: all, first_id: all[0]?.id ?? null, last_id: all.at(-1)?.id ?? null,
      has_more: false, premises}
    if (!this.jsonEnabled()) {
      const items = data.data
      if (items.length === 0) this.log('No items yet.')
      for (const line of itemLines(items)) this.log(line)
      this.log('')
      for (const line of premiseLines(data.premises)) this.log(line)
    }
    return data
  }
}
