import {Args} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {seg} from '../../utils.js'

const WORDS = {
  none: 'agents leave this face alone, and it learns only from what you compile',
  some: 'it learns every night from what you did and wrote, and advises agents',
  full: 'it also decides for you when it is confident, and asks you about the rest',
} as const
type Trust = keyof typeof WORDS

export default class FaceTrust extends BaseCommand {
  static description =
    'Show or set how far agents may rely on a face you own: none (they leave it alone), some (it learns from what ' +
    'you do and advises them) or full (it also decides for you when it is confident). A feed\'s own trust still ' +
    'holds: the lower of the two wins. It guides agents and is yours to set, not theirs. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> me', '<%= config.bin %> <%= command.id %> me some']

  static flags = {...BaseCommand.baseFlags}

  static args = {
    alias: Args.string({description: 'Face alias', required: true}),
    trust: Args.string({description: 'none, some or full. Left out: the trust now.', options: Object.keys(WORDS)}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceTrust)
    const client = this.makeClient(flags)
    let trust = args.trust as Trust | undefined
    try {
      if (trust) await client.patch(`/v1/faces/${seg(args.alias)}`, {body: {trust}})
      else {
        const f = await client.get(`/v1/faces/${seg(args.alias)}`) as {trust?: Trust | null}
        if (!f.trust) this.error(`Only a face's owner can see its trust.`)
        trust = f.trust
      }
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (!this.jsonEnabled()) this.log(`${args.alias}: ${trust}: ${WORDS[trust]}.`)
    return {alias: args.alias, trust}
  }
}
