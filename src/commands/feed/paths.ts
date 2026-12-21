import os from 'node:os'
import path from 'node:path'
import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {grantPaths, normalPaths, ungrantPaths} from '../../feeds/files.js'
import {connect, faceWithState, settingsOf} from '../../feeds/ledger.js'
import {feedType} from '../../feeds/registry.js'

export default class FeedPaths extends BaseCommand {
  static description =
    'The folders and files a Files feed reads: list them, or add and remove some. Adding one allows read on it ' +
    '(a grant on its file:// URI); removing one takes that away. What was already sent from a removed path stays on ' +
    'the face. The next hwai feed:pull files reads the new list. Free.'

  static examples = [
    '<%= config.bin %> <%= command.id %> files',
    '<%= config.bin %> <%= command.id %> files --add ~/Documents/plans',
    '<%= config.bin %> <%= command.id %> files --remove ~/Documents/old --face me',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'The face it feeds (default: me).', default: 'me'}),
    add: Flags.string({description: 'A folder or file to read (repeatable).', multiple: true}),
    remove: Flags.string({description: 'A folder or file to stop reading (repeatable).', multiple: true}),
  }

  static args = {
    feed: Args.string({description: 'The feed: files.', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FeedPaths)
    const t = feedType(args.feed)
    if (!t?.takesPaths) this.error(`${args.feed} does not read paths. Files does: hwai feed:paths files.`)
    const client = this.makeClient(flags)
    let face
    try {
      face = await faceWithState(client, flags.face)
    } catch (err) {
      this.error((err as Error).message)
    }
    const s = await settingsOf(client, face.stateId, t)
    if (!s) this.error(`${t.title} is not connected to ${face.alias}: hwai feed:connect ${t.id} --path <folder> --face ${face.alias}`)
    let add: string[] = []
    try {
      add = normalPaths(flags.add ?? [])
    } catch (err) {
      this.error((err as Error).message)
    }
    const abs = (p: string) => normalAbs(p)
    const drop = new Set((flags.remove ?? []).map(abs))
    const was = s.paths ?? []
    const missing = [...drop].filter((p) => !was.includes(p))
    if (missing.length) this.error(`Not on the list: ${missing.join(', ')}. It reads: ${was.join(', ') || 'nothing'}.`)
    const paths = [...new Set([...was.filter((p) => !drop.has(p)), ...add])]
    if (add.length || drop.size) {
      if (!paths.length) this.error(`${t.title} needs at least one path. To stop it, hwai feed:disconnect ${t.id}.`)
      await grantPaths(client, add)
      await ungrantPaths(client, [...drop])
      await connect(client, face.stateId, t, {...s, paths})
    }
    if (!this.jsonEnabled()) this.log(paths.length ? `${t.title} on ${face.alias} reads:\n${paths.map((p) => `  ${p}`).join('\n')}` : `${t.title} reads nothing.`)
    return {feed: t.id, face: face.alias, paths, added: add, removed: [...drop]}
  }
}

/** a path as kept, without requiring it to exist (a removed folder may be gone) */
const normalAbs = (p: string) => path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()))
