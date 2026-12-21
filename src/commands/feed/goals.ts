import os from 'node:os'
import path from 'node:path'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {GOALS, type Goals, goalsOf, setGoals} from '../../feeds/outbox.js'
import {feedIds, feedType} from '../../feeds/registry.js'

export const GOALS_WORDS: Record<Goals, string> = {
  ask: 'every change it finds for your goals waits for you to accept it',
  settle: 'it settles a step your own act shows (a payment you sent, a reply you wrote) and proposes the rest',
  edit: 'it writes what it finds into your goals',
}

export default class FeedGoals extends BaseCommand {
  static description =
    'Show or set what agents may do to your goals with what a feed shows: ask (propose every change for you to ' +
    'accept), settle (settle a step your own act shows, propose the rest) or edit (write what they find). Kept on ' +
    'this machine, not in a state, so nothing written to a state can raise it. It guides agents; what they can actually do is set by the permissions you grant each sign-in. A folder of the Files feed has its own ' +
    '(--path). Files default to ask, other feeds to settle. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> gmail',
    '<%= config.bin %> <%= command.id %> gmail ask',
    '<%= config.bin %> <%= command.id %> files edit --path ~/Documents/plans',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    path: Flags.string({description: 'Files only: the folder it is for.'}),
  }

  static args = {
    feed: Args.string({description: `The feed: ${feedIds().join(', ')}.`, required: true}),
    goals: Args.string({description: 'ask, settle or edit. Left out: the setting now.', options: [...GOALS]}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedGoals)
    const t = feedType(args.feed)
    if (!t) this.error(`No feed called ${args.feed}.`)
    if (flags.path && !t.takesPaths) this.error(`${t.title} does not read folders: leave out --path.`)
    const folder = flags.path ? path.resolve(flags.path.replace(/^~(?=$|\/)/, os.homedir())) : undefined
    const was = goalsOf(t.id, folder)
    const what = folder ? `${t.title} (${folder})` : t.title
    if (!args.goals) {
      if (!this.jsonEnabled()) this.log(`${what}: ${was}: ${GOALS_WORDS[was]}.`)
      return {feed: t.id, path: folder ?? null, goals: was}
    }
    const goals = args.goals as Goals
    setGoals(t.id, goals, folder)
    if (!this.jsonEnabled()) this.log(goals === was ? `${what} was already ${goals}.` : `${what} is now ${goals}: ${GOALS_WORDS[goals]}.`)
    return {feed: t.id, path: folder ?? null, goals, was, changed: goals !== was}
  }
}
