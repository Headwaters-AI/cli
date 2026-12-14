import {Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {ReplyCommand, stateIdFlag} from '../../foreman.js'

interface StateShared {
  id: string
  access?: string
  shared_with?: string[]
}

export default class StateShare extends ReplyCommand {
  static description =
    'Share a state so named accounts can read it, write its premises, take tasks on it and fork it. Only its ' +
    'owner shares it; renaming, closing, sharing and publishing stay the owner\'s. --everyone shares it with ' +
    'every account (read and write; it is not listed for them). --add keeps the current list; --with replaces it; ' +
    'anyone dropped loses access at once and their tasks on it are released. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> --list',
    '<%= config.bin %> <%= command.id %> --add dana',
    '<%= config.bin %> <%= command.id %> --with dana --with sam@example.com --yes',
    '<%= config.bin %> <%= command.id %> --everyone',
    '<%= config.bin %> <%= command.id %> --none --yes',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    ...stateIdFlag,
    list: Flags.boolean({description: 'Show who the state is shared with, and change nothing', default: false}),
    add: Flags.string({description: 'Add an account, keeping the rest. Username or email (repeatable)', multiple: true, exclusive: ['with', 'none']}),
    with: Flags.string({description: 'Set the list to exactly these accounts (repeatable)', multiple: true, exclusive: ['add', 'none']}),
    everyone: Flags.boolean({description: 'Share it with every account, read and write (with --add or --with, as well as them)', default: false, exclusive: ['none']}),
    none: Flags.boolean({description: 'Stop sharing it with anyone', default: false, exclusive: ['add', 'with', 'everyone']}),
    yes: Flags.boolean({description: 'Skip the confirmation shown when someone would lose access', default: false}),
  }

  async run(): Promise<unknown> {
    const {flags} = await this.parse(StateShare)
    const client = this.makeClient(flags)
    const id = this.stateId(flags)
    let state: StateShared
    try {
      state = (await client.get(this.statePath(id, ''))) as StateShared
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (state.access !== 'owner') this.error(`State ${id} is shared with you; only its owner can see or change who else it is shared with.`)
    const current = state.shared_with ?? []
    if (flags.list) {
      if (!this.jsonEnabled()) this.report(id, current)
      return {id, shared_with: current}
    }

    if (!flags.add && !flags.with && !flags.none && !flags.everyone) {
      this.error('Provide --list, --add <account>, --with <account> (replaces), --everyone, or --none.')
    }

    const named = current.filter((u) => u !== '*')
    let next: string[]
    if (flags.none) next = []
    else if (flags.with) next = [...new Set(flags.with)]
    else next = [...new Set([...named, ...(flags.add ?? [])])]
    if (flags.everyone || (current.includes('*') && !flags.none && !flags.with)) next = ['*', ...next]
    const lower = new Set(next.map((u) => u.toLowerCase()))
    const removed = current.filter((u) => !lower.has(u.toLowerCase()))
    if (removed.length > 0 && !flags.yes) {
      this.error(`This removes ${removed.join(', ')} from state ${id}: they lose access at once and their tasks on it ` +
        'are released. Re-run with --yes, or use --add to keep them.')
    }

    let data: StateShared
    try {
      data = (await client.patch(this.statePath(id, '/share'), {body: {shared_with: next}})) as StateShared
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    if (this.jsonEnabled()) return data
    if (removed.length > 0) this.log(`Revoked: ${removed.join(', ')}`)
    this.report(id, data.shared_with ?? [])
    return data
  }

  private report(id: string, users: string[]): void {
    if (users.length === 0) {
      this.log(`State ${id} is not shared with anyone.`)
      return
    }

    const everyone = users.includes('*')
    const named = users.filter((u) => u !== '*')
    this.log(`State ${id} is shared with ${[everyone ? 'every account' : '', ...named].filter(Boolean).join(', ')} (read and write).`)
  }
}
