import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {GroupCatalogService} from '../../group-catalog.js'
import {myUsername} from '../../me.js'
import {faceArgOwner, resolveFace, seg, serverFaceArg, shownFace} from '../../utils.js'

export default class GroupAdd extends BaseCommand {

  static description =
    'Add face(s) to a group. Any face this account can reach may join: your own, a published one, or one ' +
    'shared with you. Write each face with its owner: @you~alice, @owner~alice.'

  static flags = {
    ...BaseCommand.baseFlags,
    face: Flags.string({description: 'Face to add, as @owner~alias (repeatable)', multiple: true, required: true}),
  }

  static args = {
    group_id: Args.string({description: 'Group ID', required: true}),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %> GROUP_ID --face @you~alice --face @you~bob',
    '<%= config.bin %> <%= command.id %> GROUP_ID --face @seed~editor',
  ]

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(GroupAdd)
    const client = this.makeClient(flags)

    // Your own faces go bare and another account's as owner:alias, the form the routes take.
    const me = flags.face.some((f) => faceArgOwner(f)) ? await myUsername(client) : undefined
    const faces = flags.face.map((f) => serverFaceArg(f, me))
    // Resolve to face ids. The members endpoint takes a uid or an owner:alias
    // and not a bare alias, so resolving here means a user can name any face
    // the way they already name it everywhere else. resolveFace also finds
    // published and shared faces, which the plain face route cannot.
    const faceIds: string[] = []
    for (const alias of faces) {
      // A qualified owner:alias goes straight through. The members endpoint
      // resolves it server-side, and asking the listing first would substitute
      // our view for the server's: a published face can be reachable before it
      // appears in the listing, so resolving here would refuse a face that
      // would have been accepted.
      if (alias.includes(':')) {
        faceIds.push(alias)
        continue
      }

      let resolved
      try {
        resolved = await resolveFace(client, alias)
      } catch (err) {
        if (err instanceof HwAPIError) {
          if (err.statusCode === 404) {
            this.error(
              `No face ${shownFace(alias, me)}. Write each face with its owner (@owner~alias). ` +
                'Find it with: hwai face:list --public',
            )
          }
          this.error(`Could not resolve ${shownFace(alias, me)} (HTTP ${err.statusCode}): ${err.message}`)
        }
        throw err
      }

      const face = resolved.face
      const id = (face.uid ?? face.id) as string
      if (!id) this.error(`Could not find the owner of face ${shownFace(alias, me)}.`)
      faceIds.push(id)
    }

    let data: unknown
    try {
      if (faceIds.length === 1) {
        data = await client.post(`/v1/groups/${seg(args.group_id)}/members`, {body: {face_id: faceIds[0]}})
      } else {
        data = await client.post(`/v1/groups/${seg(args.group_id)}/members`, {body: {face_ids: faceIds}})
      }
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    // Update local TEAM.md: find by group ID and add aliases
    try {
      const groupCatalog = new GroupCatalogService()
      for (const name of groupCatalog.listGroups()) {
        const group = groupCatalog.readGroup(name)
        if (group?.frontmatter.id === args.group_id) {
          const members = new Set(group.frontmatter.members ?? [])
          for (const alias of faces) members.add(alias)
          group.frontmatter.members = [...members]
          groupCatalog.writeGroup(name, group.frontmatter, group.body || undefined)
          break
        }
      }
    } catch { /* non-fatal */ }

    if (!this.jsonEnabled()) {
      this.log(`Added ${flags.face.join(', ')} to group.`)
    }

    return data
  }
}
