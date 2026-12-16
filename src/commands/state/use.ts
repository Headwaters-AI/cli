import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {FACE_STATE, ReplyCommand, stateRefProblem, writeStateFile} from '../../foreman.js'
import {HwAPIError} from '../../client.js'
import {CONVERSATIONS_PATH} from '../../conversation.js'
import {cachedUsername} from '../../me.js'
import {seg} from '../../utils.js'

export default class StateUse extends ReplyCommand {
  static description =
    'Use a state in this directory: writes .headwaters/state (or .headwaters/state.local with --local, which overrides it), ' +
    'so every hwai call run here or below finds it. Prints its synopsis. Free. ' +
    "A face written in full (@you~me) uses that face's state: the file keeps the state's id, so pointing the face " +
    'at another state later does not move this directory.'

  static examples = [
    '<%= config.bin %> <%= command.id %> fs_STATE_ID',
    '<%= config.bin %> <%= command.id %> fs_STATE_ID --local',
    '<%= config.bin %> <%= command.id %> @you~me',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    local: Flags.boolean({description: 'Write .headwaters/state.local (yours, not shared) instead of .headwaters/state.', default: false}),
  }

  static args = {state_id: Args.string({description: 'The state (fs_...), or a face written in full (@you~me) for its state.', required: true})}

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(StateUse)
    const problem = stateRefProblem(args.state_id, cachedUsername())
    if (problem) this.error(problem)
    const client = this.makeClient(flags)
    if (FACE_STATE.test(args.state_id.trim())) {
      // the file keeps the state's own id, never the face
      try {
        const s = (await client.get(`${CONVERSATIONS_PATH}/${seg(args.state_id.trim())}`)) as {id?: string}
        if (!s.id) this.error('The server returned no state id.')
        args.state_id = s.id
      } catch (err) {
        if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
        throw err
      }
    }
    // read it first: a state that is not yours, or has expired, is not written to the file
    const got = await client.stateReply('GET', this.statePath(args.state_id, '/synopsis'), {params: {reply: '1'}})
      .catch((err: Error) => this.error(err.message))
    if (got.ok) {
      const file = writeStateFile(args.state_id, flags.local)
      if (!this.jsonEnabled()) this.log(`${args.state_id} is used here (${file}).`)
    }
    return this.show(got)
  }
}
