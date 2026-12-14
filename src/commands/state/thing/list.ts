import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {ReplyCommand, stateIdFlag} from '../../../foreman.js'

interface Location {id: string; uri: string; label?: string | null; shared: boolean; mine: boolean}
interface Thing {thing: string; keys: string[]; versions: {hash: string; note?: string | null; at?: string}[]; locations: Location[]}

export default class StateThingList extends ReplyCommand {
  static description =
    'List the things a state\'s premises name as #handle: the premises that name each, its versions, and where it ' +
    'lives (the shared locations and your own). Free.'

  static examples = ['<%= config.bin %> <%= command.id %>']

  static flags = {...BaseCommand.baseFlags, ...stateIdFlag}

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateThingList)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    let data: {data: Thing[]}
    try {
      data = (await client.get(this.statePath(id, '/things'))) as {data: Thing[]}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    if (data.data.length === 0) this.log('No premise names a thing. Write one as #handle, for example "#deck-v2 is approved".')
    for (const t of data.data) {
      const v = t.versions.at(-1)
      this.log(`${t.thing}${v ? `  at ${v.hash}` : ''}${t.versions.length > 1 ? ` (${t.versions.length} versions)` : ''}`)
      for (const k of t.keys) this.log(`  named by "${k}"`)
      for (const l of t.locations) this.log(`  ${l.shared ? 'shared' : 'yours '} ${l.uri}${l.label ? `  (${l.label})` : ''}  ${l.id}`)
    }

    return data
  }
}
