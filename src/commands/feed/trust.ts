import os from 'node:os'
import path from 'node:path'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {connect, faceWithState, settingsOf} from '../../feeds/ledger.js'
import {modeOf, modesFor, setFolderMode, setGoals, setMode, TRUST, type Trust, trustOf, trustParts} from '../../feeds/outbox.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export const TRUST_WORDS: Record<Trust, string> = {
  none: 'agents only read, and every change to your goals waits for you',
  some: 'agents write drafts for you to send, settle the steps your own acts prove done, and propose everything else',
  full: 'agents send for you, change your goals and start ready tasks without asking, unless they need more from you',
}

const FILE_WORDS: Record<Trust, string> = {
  none: 'agents only read its files, and every change to your goals waits for you',
  some: 'agents write a copy beside a file, settle the steps your own acts prove done, and propose everything else',
  full: 'agents edit its files in place, change your goals and start ready tasks without asking, unless they need more from you',
}

export default class FeedTrust extends BaseCommand {
  static description =
    'Show or set how far you trust agents with a feed: none (they only read, and every change to your goals waits ' +
    'for you), some (drafts for you to send; they settle what your own acts prove and propose the rest) or full ' +
    '(they send, change your goals and start ready tasks, asking only when they need more). It sets `feed:mode` and ' +
    '`feed:goals` together, and reads back as the lower of the two. Kept on this machine, not in a state, so ' +
    'nothing written to a state can raise it. It guides agents; what they can actually do is set by the permissions you grant each sign-in. A folder of the Files feed has its own (--path). Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> gmail',
    '<%= config.bin %> <%= command.id %> gmail some',
    '<%= config.bin %> <%= command.id %> files none --path ~/Documents/plans',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    path: Flags.string({description: 'Files only: the folder it is for.'}),
    face: Flags.string({description: 'The face whose ledger shows it (default: me).', default: 'me'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
    trust: Args.string({description: 'none, some or full. Left out: the trust now.', options: [...TRUST]}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedTrust)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    if (flags.path && !t.takesPaths) this.error(`${t.title} does not read folders: leave out --path.`)
    if (t.takesPaths && !flags.path && args.trust) this.error(`${t.title} has a trust for each folder: give --path.`)
    const folder = flags.path ? path.resolve(flags.path.replace(/^~(?=$|\/)/, os.homedir())) : undefined
    const was = trustOf(t, folder)
    const words = t.takesPaths ? FILE_WORDS : TRUST_WORDS
    const what = folder ? `${t.title} (${folder})` : t.title
    if (!args.trust) {
      if (!this.jsonEnabled()) this.log(`${what}: ${was}: ${words[was]}.`)
      return {feed: t.id, path: folder ?? null, trust: was}
    }
    const trust = args.trust as Trust
    const {mode, goals} = trustParts(trust)
    if (folder) setFolderMode(t.id, folder, mode)
    else if (modesFor(t).length > 1 && mode !== modeOf(t.id)) {
      // a feed that writes for you may need a wider sign-in (Gmail asks to draft or send) before the mode holds
      if (t.signIn) {
        try {
          await t.signIn(mode !== 'read')
        } catch (err) {
          this.error((err as Error).message)
        }
      }
      setMode(t.id, mode)
      const client = this.makeClient(flags)
      try {
        const face = await faceWithState(client, flags.face)
        const s = await settingsOf(client, face.stateId, t)
        if (s && s.mode !== mode) await connect(client, face.stateId, t, {...s, mode})
      } catch {
        // not connected to that face: the trust still holds on this machine
      }
    }
    setGoals(t.id, goals, folder)
    if (!this.jsonEnabled()) this.log(trust === was ? `${what} was already ${trust}.` : `${what} is now ${trust}: ${words[trust]}.`)
    return {feed: t.id, path: folder ?? null, trust, was, changed: trust !== was, mode, goals}
  }
}
