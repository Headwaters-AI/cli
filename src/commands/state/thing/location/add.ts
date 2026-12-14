import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../../../base.js'
import {HwAPIError} from '../../../../client.js'
import {ReplyCommand, stateIdFlag} from '../../../../foreman.js'

export default class StateThingLocationAdd extends ReplyCommand {
  static description =
    'Say where a thing lives: a URL or a path. --shared shows it to everyone who can read the state; without it ' +
    'only you see it (a path on your machine). The same uri again returns the one already there. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> deck-v2 https://docs.example.com/d/1 --label "the deck" --shared',
    '<%= config.bin %> <%= command.id %> deck-v2 ~/Documents/Decks/v2.pptx',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    label: Flags.string({description: 'What it is, at most 128 characters'}),
    shared: Flags.boolean({description: 'Everyone who can read the state sees it', default: false}),
  }

  static args = {
    handle: Args.string({description: 'The thing (with or without the #)', required: true}),
    uri: Args.string({description: 'A URL or a path', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateThingLocationAdd)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    const handle = args.handle.replace(/^#/, '')
    let data: {id: string; thing: string; shared: boolean}
    try {
      data = (await client.post(this.statePath(id, `/things/${encodeURIComponent(handle)}/locations`), {
        body: {uri: args.uri, shared: flags.shared, ...(flags.label ? {label: flags.label} : {})},
      })) as {id: string; thing: string; shared: boolean}
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (!this.jsonEnabled()) this.log(`${data.thing} lives at ${args.uri} (${data.shared ? 'shared' : 'only you see it'}): ${data.id}`)
    return data
  }
}
