import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {CONVERSATIONS_PATH, Conversation, conversationHint, conversationLines, stateTextBody} from '../../conversation.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'
import {seg} from '../../utils.js'

/**
 * state:rename: set, change or clear a state's name and description (PATCH /v1/states/{id}).
 * It is not state:edit, which changes a premise.
 */
export default class StateRename extends ReplyCommand {
  static description =
    'Name a state, or describe it, so you can find it again with state:list --search. --name is up to 128 characters ' +
    'and --description up to 1024. Only what you give changes; an empty text ("") clears it. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> --name "Dinner party" --description "Planning a dinner for six on Friday"',
    '<%= config.bin %> <%= command.id %> --state-id fs_STATE_ID --name "Lease decision"',
    '<%= config.bin %> <%= command.id %> --description ""',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    name: Flags.string({description: 'Its name, up to 128 characters. "" clears it.'}),
    description: Flags.string({description: 'What it is for, up to 1024 characters. "" clears it.'}),
    team: Flags.string({description: 'Give your state to a team (its id), whose members then write it. "" takes it back from its team (its manager only).'}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateRename)
    if (flags.name === undefined && flags.description === undefined && flags.team === undefined) this.error('Give --name, --description and/or --team. "" clears one.')
    let body: Record<string, string | null>
    try {
      body = stateTextBody(flags.name, flags.description)
    } catch (err) {
      return this.error((err as Error).message)
    }
    if (flags.team !== undefined) body.team = flags.team.trim() === '' ? null : flags.team.trim()
    const stateId = this.stateId(flags)
    const client = this.makeClient(flags)
    let data: Conversation
    try {
      data = (await client.patch(`${CONVERSATIONS_PATH}/${seg(stateId)}`, {body})) as Conversation
    } catch (err) {
      if (err instanceof HwAPIError) {
        const hint = conversationHint(err)
        this.error(`HTTP ${err.statusCode}: ${err.message}${hint ? `\n${hint}` : ''}`)
      }
      throw err
    }
    if (!this.jsonEnabled()) for (const line of conversationLines(data)) this.log(line)
    return data
  }
}
