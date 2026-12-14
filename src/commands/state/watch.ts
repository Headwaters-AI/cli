import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'

interface ItemsEvent {
  first: string
  last: string
  count: number
  author?: string | null
}

export default class StateWatch extends ReplyCommand {
  static description =
    'Watch a state live: print a line for each write to it, as it happens, until you stop it (Ctrl-C), you lose ' +
    'access, or the server asks you to reconnect (it reconnects by itself). --json prints each event as one JSON ' +
    'line. An account may hold 10 watches open at once. Free.'

  static examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --json']

  static enableJsonFlag = false

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    json: Flags.boolean({description: 'One JSON object per event, a line each', default: false}),
  }

  async run(): Promise<void> {
    const {flags} = await this.parse(StateWatch)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    for (;;) {
      const why = await this.once(client, id, flags.json)
      if (why !== 'reconnect') {
        if (why === 'access') this.error(`You can no longer read state ${id}.`)
        return
      }
    }
  }

  /** One stream, to its end: why it ended (`reconnect`, `access`, or `end`). */
  private async once(client: ReturnType<typeof this.makeClient>, id: string, json: boolean): Promise<string> {
    let resp: Response
    try {
      resp = await client.watch(this.statePath(id, '/events'))
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    const reader = resp.body?.getReader()
    if (!reader) return 'end'
    const decoder = new TextDecoder()
    let buf = ''
    let event = 'message'
    for (;;) {
      const {done, value} = await reader.read()
      if (done) return 'end'
      buf += decoder.decode(value, {stream: true})
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (line.startsWith('event: ')) event = line.slice(7)
        else if (line.startsWith('data: ')) {
          const data = JSON.parse(line.slice(6)) as Record<string, unknown>
          if (json) this.log(JSON.stringify({event, ...data}))
          else if (event === 'ready') this.log(`Watching state ${id}. Ctrl-C stops.`)
          else if (event === 'items') {
            const e = data as unknown as ItemsEvent
            const span = e.first === e.last ? e.first : `${e.first}..${e.last}`
            this.log(`${new Date().toLocaleTimeString()}  ${e.author ?? 'someone'} wrote ${e.count} item${e.count === 1 ? '' : 's'} (${span})`)
          }

          if (event === 'closed') return String(data.reason ?? 'end')
        }
      }
    }
  }
}
