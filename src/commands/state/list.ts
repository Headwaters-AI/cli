import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {CONVERSATIONS_PATH, Conversation, conversationHint, stateListLines, stateListParams} from '../../conversation.js'

interface StatePage {
  object?: string
  data?: Conversation[]
  first_id?: string | null
  last_id?: string | null
  has_more?: boolean
}

export default class StateList extends BaseCommand {
  static description =
    'List your open states, newest first, each with its id, name and description. --search finds states by words: ' +
    'every word, in any case, in the name or description, names first (up to 200 characters and 10 words). ' +
    'A page holds up to 100: --limit sets it, --after continues from the last id of the page before, ' +
    'and --all reads every page. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --search "dinner friday"',
    '<%= config.bin %> <%= command.id %> --limit 20 --after fs_STATE_ID',
    '<%= config.bin %> <%= command.id %> --all --json',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    search: Flags.string({description: 'Only states with every one of these words in the name or description.'}),
    limit: Flags.integer({description: 'The most states in a page, 1 to 100.', min: 1, max: 100}),
    after: Flags.string({description: 'Go on after this state (fs_...): the last id of the page before.', exclusive: ['all']}),
    all: Flags.boolean({description: 'Read every page, not only the first.', default: false}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateList)
    let params: Record<string, string>
    try {
      params = stateListParams({search: flags.search, limit: flags.limit, after: flags.after})
    } catch (err) {
      return this.error((err as Error).message)
    }
    const client = this.makeClient(flags)
    let page: StatePage
    try {
      page = (await client.get(CONVERSATIONS_PATH, {params})) as StatePage
      if (flags.all) {
        // every page: the cursor is the last id of the page before
        const rows = [...(page.data ?? [])]
        let more = page
        for (let guard = 0; more.has_more && more.last_id && guard < 1000; guard++) {
          more = (await client.get(CONVERSATIONS_PATH, {params: {...params, after: more.last_id}})) as StatePage
          rows.push(...(more.data ?? []))
        }
        page = {...page, data: rows, last_id: more.last_id, has_more: more.has_more}
      }
    } catch (err) {
      if (err instanceof HwAPIError) {
        const hint = err.statusCode === 404 ? undefined : conversationHint(err)
        this.error(`HTTP ${err.statusCode}: ${err.message}${hint ? `\n${hint}` : ''}`)
      }
      throw err
    }
    if (!this.jsonEnabled()) for (const line of stateListLines(page, flags.search !== undefined)) this.log(line)
    return page
  }
}
