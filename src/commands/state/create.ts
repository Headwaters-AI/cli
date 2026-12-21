import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {CONVERSATIONS_PATH, Conversation, conversationHint, stateTextBody} from '../../conversation.js'
import {writeStateFile} from '../../foreman.js'
import {seg} from '../../utils.js'

/**
 * state:create: a new, empty state. With --use, this directory uses it: its id goes in
 * .headwaters/state, which every state:* command here or below reads. Then build it
 * with state:add (the older state:create flags are not part of this surface).
 */
export default class StateCreate extends BaseCommand {
  static description =
    'Create a new, empty state: a proof in progress, built with state:add and read with state:get. ' +
    '--use makes this directory use it (.headwaters/state, read by every hwai call here or below). Free. ' +
    '--name and --description (up to 128 and 1024 characters) let you find it again with state:list --search. ' +
    'A state expires 30 days after it was last read or written; a state a face points to does not expire. ' +
    "--face points one of your faces at it: the face's state, named as @you~<alias> wherever a state goes."

  static examples = [
    '<%= config.bin %> <%= command.id %> --use',
    '<%= config.bin %> <%= command.id %> --use --local',
    '<%= config.bin %> <%= command.id %> --name "Dinner party" --description "Planning a dinner for six on Friday"',
    '<%= config.bin %> <%= command.id %> --name "Me" --face me',
    '<%= config.bin %> <%= command.id %>',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    name: Flags.string({description: 'Its name, up to 128 characters: state:list --search finds it by this.'}),
    description: Flags.string({description: 'What it is for, up to 1024 characters: state:list --search finds it by this.'}),
    use: Flags.boolean({description: 'Use it in this directory: write .headwaters/state, which every hwai call here or below reads.', default: false}),
    local: Flags.boolean({description: 'With --use: write .headwaters/state.local instead (overrides .headwaters/state, for you alone).', default: false, dependsOn: ['use']}),
    face: Flags.string({description: "One of your faces (its alias) to point at the new state: the face's state from now on.", exclusive: ['team']}),
    team: Flags.string({description: "A team's id (group:list shows yours): the state belongs to the team, whose members write it.", exclusive: ['face']}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateCreate)
    let body: Record<string, string | null>
    try {
      body = stateTextBody(flags.name, flags.description)
    } catch (err) {
      return this.error((err as Error).message)
    }
    if (flags.team) body.team = flags.team
    const client = this.makeClient(flags)
    let data: Conversation
    try {
      data = (await client.post(CONVERSATIONS_PATH, {body})) as Conversation
    } catch (err) {
      if (err instanceof HwAPIError) {
        const hint = conversationHint(err)
        this.error(`HTTP ${err.statusCode}: ${err.message}${hint ? `\n${hint}` : ''}`)
      }
      throw err
    }
    if (!data.id) this.error('The server returned no state id.')
    if (flags.face) {
      try {
        await client.patch(`/v1/faces/${seg(flags.face)}`, {body: {state: data.id}})
      } catch (err) {
        // the state exists; only the pointer failed, so say how to set it
        if (err instanceof HwAPIError) {
          this.error(`Created ${data.id}, but could not point ${flags.face} at it (HTTP ${err.statusCode}: ${err.message}). ` +
            `Try: hwai face:edit ${flags.face} --state ${data.id}`)
        }
        throw err
      }
      if (!this.jsonEnabled()) this.log(`${flags.face} now points to ${data.id}.`)
    }
    if (!flags.use) {
      if (this.jsonEnabled()) return data
      this.log(`Created an empty state, ${data.id}. hwai state:use ${data.id} makes this directory use it.`)
      return data
    }
    const file = writeStateFile(data.id, flags.local)
    if (this.jsonEnabled()) return {...data, state_file: file}
    this.log(`Created an empty state, ${data.id}. Every hwai call in this directory now uses it (${file}).`)
    try {
      const got = await client.stateReply('GET', `${CONVERSATIONS_PATH}/${seg(data.id)}/items`)
      if (typeof got.data.text === 'string') this.log('\n' + got.data.text)
    } catch {
      // the state is created and used; its proof is one hwai state:get away
    }
    return {...data, state_file: file}
  }
}
