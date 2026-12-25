import {readFileSync} from 'node:fs'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {type FaceTest, type FaceTests, fidelityWords, testLines} from '../../facetests.js'
import {seg} from '../../utils.js'

const BATCH = 10

export default class FaceTestCommand extends BaseCommand {
  static description =
    'Test a face you own: ask it what its person chose, and see how often it is right. That share is its fidelity ' +
    '(hwai face:fidelity). The file is a JSON list of tests: {"question", "options": [four], "answer": 0 to 3, ' +
    '"source"}. "answer" is the option the person chose, and the face is never told it. Draw the questions from a ' +
    'text before you compile it into the face; afterwards they measure memory. A face is asked a question once. ' +
    'Billed as decisions.'

  static examples = ['<%= config.bin %> <%= command.id %> me --file tests.json']

  static flags = {
    ...BaseCommand.baseFlags,
    file: Flags.string({description: 'The tests, as JSON ("-" for stdin)', required: true}),
  }

  static args = {alias: Args.string({description: 'Face alias', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceTestCommand)
    let tests: unknown
    try {
      tests = JSON.parse(readFileSync(flags.file === '-' ? 0 : flags.file, 'utf8'))
    } catch (err) {
      this.error(`Could not read the tests in ${flags.file}: ${(err as Error).message}`)
    }
    if (!Array.isArray(tests) || tests.length === 0) this.error('The file must hold a JSON list with at least one test.')
    const client = this.makeClient(flags)
    const data: FaceTest[] = []
    let last: FaceTests | undefined
    // ten at a time, as the API takes them: what an earlier batch answered is kept if a later one is refused
    for (let i = 0; i < tests.length; i += BATCH) {
      try {
        last = await client.post(`/v1/faces/${seg(args.alias)}/tests`, {body: {tests: tests.slice(i, i + BATCH)}}) as FaceTests
      } catch (err) {
        if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode} on tests ${i} to ${Math.min(i + BATCH, tests.length) - 1} (counted from 0): ${err.message}${i ? ` The first ${i} were answered and kept.` : ''}`)
        throw err
      }
      data.push(...last.data)
      if (!this.jsonEnabled()) for (const t of last.data) for (const line of testLines(t)) this.log(line)
    }
    const out = {data, fidelity: last!.fidelity, fidelity_tests: last!.fidelity_tests}
    if (!this.jsonEnabled()) {
      this.log(`\n${data.filter(t => t.right).length} of ${data.length} right.`)
      this.log(`fidelity: ${fidelityWords(out.fidelity, out.fidelity_tests)}`)
    }
    return out
  }
}
