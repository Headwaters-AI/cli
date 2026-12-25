import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {type FaceTests, fidelityWords, testLines} from '../../facetests.js'
import {seg} from '../../utils.js'

export default class FaceFidelity extends BaseCommand {
  static description =
    'Show how often a face you own picks what its person chose, over its latest 100 tests, and the latest tests ' +
    'themselves. It is not known until the face has answered 100. Each test has four options, so guessing scores ' +
    '25%. Add tests with hwai face:test. Free.'

  static examples = ['<%= config.bin %> <%= command.id %> me', '<%= config.bin %> <%= command.id %> me --limit 20']

  static flags = {
    ...BaseCommand.baseFlags,
    limit: Flags.integer({description: 'How many of the latest tests to show', default: 10, min: 1, max: 500}),
  }

  static args = {alias: Args.string({description: 'Face alias', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceFidelity)
    let got: FaceTests
    try {
      got = await this.makeClient(flags).get(`/v1/faces/${seg(args.alias)}/tests?limit=${flags.limit}`) as FaceTests
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    if (!this.jsonEnabled()) {
      this.log(`fidelity: ${fidelityWords(got.fidelity, got.fidelity_tests)}`)
      for (const t of got.data) for (const line of testLines(t)) this.log(line)
    }
    return got
  }
}
