import os from 'node:os'
import path from 'node:path'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connect, faceWithState, settingsOf} from '../../feeds/ledger.js'
import {folderModeOf, type Mode, MODES, modeOf, modesFor, setFolderMode, setMode} from '../../feeds/outbox.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export default class FeedMode extends BaseCommand {
  static description =
    'Show or set what agents may do with a feed on this machine: read (only read it, the default), drafts (write ' +
    'drafts that you send) or full (send for you: meant for an account of the agent\'s own). The mode is kept on this ' +
    'machine, not in a state, so nothing written to a state can raise it; the feed\'s ledger shows it. It guides agents; what they can actually do is set by the permissions you grant each sign-in. Gmail signs in ' +
    'again when the mode needs more or less of your account. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> gmail',
    '<%= config.bin %> <%= command.id %> gmail drafts',
    '<%= config.bin %> <%= command.id %> imessage read',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face whose ledger shows it (default: me).', default: 'me'}),
    path: Flags.string({description: 'Files only: the folder it is for. Files: read, drafts (agents write a copy beside a file) or full (agents edit it).'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
    mode: Args.string({description: 'read, drafts or full. Left out: the mode now.', options: [...MODES]}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedMode)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    if (t.takesPaths) {
      if (!flags.path) this.error(`${t.title} has a mode for each folder: give --path.`)
      const folder = path.resolve(flags.path.replace(/^~(?=$|\/)/, os.homedir()))
      const had = folderModeOf(t.id, folder)
      if (!args.mode) {
        if (!this.jsonEnabled()) this.log(`${t.title} (${folder}): ${had}. It can be: ${modesFor(t).join(', ')}.`)
        return {feed: t.id, path: folder, mode: had, modes: modesFor(t)}
      }
      const m = args.mode as Mode
      setFolderMode(t.id, folder, m)
      if (!this.jsonEnabled()) this.log(m === had ? `${folder} was already ${m}.` : `${folder} is now ${m}${m === 'full' ? ': agents edit its files' : m === 'drafts' ? ': agents write a copy beside a file for you to adopt' : ': agents only read it'}.`)
      return {feed: t.id, path: folder, mode: m, was: had, changed: m !== had}
    }
    if (flags.path) this.error(`${t.title} does not read folders: leave out --path.`)
    const was = modeOf(t.id)
    if (!args.mode) {
      if (!this.jsonEnabled()) this.log(`${t.title}: ${was}. It can be: ${modesFor(t).join(', ')}.`)
      return {feed: t.id, mode: was, modes: modesFor(t)}
    }
    const mode = args.mode as Mode
    if (!modesFor(t).includes(mode)) this.error(`${t.title} can only be read.`)
    if (t.signIn) {
      try {
        await t.signIn(mode !== 'read')
      } catch (err) {
        this.error((err as Error).message)
      }
    }
    setMode(t.id, mode)
    // the ledger shows it, so every surface can; it never decides it
    const client = this.makeClient(flags)
    try {
      const face = await faceWithState(client, flags.face)
      const s = await settingsOf(client, face.stateId, t)
      if (s && s.mode !== mode) await connect(client, face.stateId, t, {...s, mode})
    } catch {
      // not connected to that face: the mode still holds on this machine
    }
    if (!this.jsonEnabled()) {
      this.log(mode === was ? `${t.title} was already ${mode}.` : `${t.title} is now ${mode}${mode === 'full' ? ': agents send for you' : mode === 'drafts' ? ': agents write drafts and you send them' : ': agents only read it'}.`)
    }
    return {feed: t.id, mode, was, changed: mode !== was}
  }
}
