import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {CHOICES_PATH, MAX_CHOICES, choicesHint, choicesLines, type ChoicesResponse} from '../../choices.js'
import {CHOICES_DECODER, maestroModel, parseModel} from '../../model.js'
import {heldDecisionError, readStateFlags} from '../../decisions.js'
import {retryOnceOnWarmUp, sayWarmUp} from '../../utils.js'
import {causalLines, causalSpec, causalStateFlags} from '../../causal-state.js'

export default class MaestroChoices extends BaseCommand {
  static description =
    'Ask a face what it would do (POST /v1/choices). Stateless: describe the state with --state (prose, at ' +
    'most 3,000 tokens) or --state-file, ask with --question, and the face proposes the options it would weigh, ' +
    'strongest first. Leave --question out and it proposes the question it would ask. --face names the face ' +
    '(@you~alice for your own, @owner~alice for one shared with you, or a composite such as "(@you~alice | @you~bob)"); it runs on ' +
    'maestro-1, or maestro-1-fast with --fast, which answers sooner and costs 10 times more. ' +
    '--causal-state <id> has it read a causal state beside --state (or instead of it): name the parts to send with --graph --log --query --keys --synopsis (any mix, at least one); the options are written into that state\'s log (state:choices does that for one premise). Billed on the tokens it processes (see hwai models:list --kind upstream). ' +
    'Takes about 10 to 30 seconds.'

  static examples = [
    '<%= config.bin %> <%= command.id %> --face @you~alice --state "A startup offers me a lead role at a lower salary." --question "Should I take the offer?"',
    '<%= config.bin %> <%= command.id %> --face @seed~editor --state "A chain bakery opened across the street."',
    '<%= config.bin %> <%= command.id %> --face "(@you~alice | @you~bob)" --fast --state-file state.txt -q "What next?" --json',
    '<%= config.bin %> <%= command.id %> --face @you~alice:maestro-1/choices --state "The lease is up in March." --max-choices 3',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({
      description:
        'The face with its owner: @you~alice for your own (hwai account:whoami gives your username), @owner~alice for one shared with you, a composite such as "(@you~a | @owner~b)" (operators | & - ^), or @owner alone for every face of that account you may use. A composite has no name or personal facts: only what shapes the answer is combined. ' +
        'The full model, @owner~face:maestro-1/choices, is accepted too.',
      required: true,
    }),
    fast: Flags.boolean({description: 'Run on maestro-1-fast: sooner, and 10 times the price.', default: false}),
    question: Flags.string({char: 'q', description: 'The question. Leave it out to have the face propose the question it would ask.'}),
    state: Flags.string({description: 'The state: the text a virtual model considers, as prose, at most 3,000 tokens. See https://docs.headwaters.ai/concepts/virtual-models#state', exclusive: ['state-file']}),
    'state-file': Flags.string({description: 'Read the state from this file. See https://docs.headwaters.ai/concepts/virtual-models#state', exclusive: ['state']}),
    ...causalStateFlags,
    'max-choices': Flags.integer({description: `The most options to return, 1 to ${MAX_CHOICES}. Default 8.`, min: 1, max: MAX_CHOICES}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(MaestroChoices)
    const client = this.makeClient(flags)
    const json = this.jsonEnabled()
    // The model string names the face, the encoder and the decoder: `@you~alice:maestro-1/choices`
    const named = parseModel(flags.face)
    if (named.upstream && named.downstream && named.downstream.toLowerCase() !== CHOICES_DECODER) {
      this.error(`maestro:choices runs the ${CHOICES_DECODER} decoder: --face ${named.upstream}/${CHOICES_DECODER}, or the face alone.`)
    }
    const {model, problem} = maestroModel(flags.face, {fast: flags.fast, decoder: named.upstream && named.downstream ? undefined : CHOICES_DECODER, needsDecoder: true})
    if (problem || !model) this.error(problem ?? 'Name the face.')

    const body: Record<string, unknown> = {model}
    const fail = (m: string): never => this.error(m)
    if (flags.state !== undefined || flags['state-file'] !== undefined) {
      const state = readStateFlags(flags, fail)
      if (typeof state === 'string' && state.trim() === '') this.error('The state is empty.')
      body.state = state
    }
    const causal = causalSpec(flags, (m) => this.error(m))
    if (causal) body.causal_state = causal
    if (body.state === undefined && !causal) this.error('Describe the state: --state "..." (or --state-file), or name a causal state with --causal-state <id>.')
    if (flags.question !== undefined) {
      if (flags.question.trim() === '') this.error('--question is empty. Leave it out to have the face propose the question.')
      body.instructions = flags.question
    }
    if (flags['max-choices'] !== undefined) body.max_choices = flags['max-choices']

    let data: ChoicesResponse
    try {
      data = (await retryOnceOnWarmUp(async () => {
        const res = await client.post(CHOICES_PATH, {body})
        const held = heldDecisionError(res)
        if (held) throw held
        return res
      }, json ? undefined : sayWarmUp)) as ChoicesResponse
    } catch (err) {
      if (err instanceof HwAPIError) {
        const hint = choicesHint(err.statusCode, err.message, model)
        this.error(`HTTP ${err.statusCode}: ${err.message}${hint ? `\n${hint}` : ''}`)
      }
      throw err
    }

    if (json) return data
    for (const line of choicesLines(data)) this.log(line)
    for (const line of causalLines(data)) this.log(line)
    return data
  }
}
