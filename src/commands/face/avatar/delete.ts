import {Args, Flags} from '@oclif/core'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {seg, shownFace} from '../../../utils.js'

export default class FaceAvatarDelete extends BaseCommand {
  static description =
    "Remove a picture you uploaded for a face before pictures were drawn from the face. It is no longer " +
    "shown; this deletes it."

  static flags = {
    ...BaseCommand.baseFlags,
    yes: Flags.boolean({description: 'Skip the confirmation', default: false}),
  }

  static args = {
    face_id: Args.string({description: 'Face alias (must be one of yours)', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceAvatarDelete)
    const client = this.makeClient(flags)

    if (!flags.yes) {
      // Refusing is not succeeding: a script reading exit 0 would take the picture for gone.
      this.error(
        `This deletes the picture once uploaded for ${shownFace(args.face_id)}.\nRe-run with --yes to go ahead.`,
      )
    }

    try {
      await client.delete(`/v1/faces/${seg(args.face_id)}/avatar/upload`)
    } catch (err) {
      if (err instanceof HwAPIError) {
        this.error(`HTTP ${err.statusCode}: ${err.message}`)
      }
      throw err
    }

    const result = {alias: args.face_id, deleted: true}
    if (!this.jsonEnabled()) {
      // The route answers the same whether there was a picture or not, so this says what is
      // true afterwards rather than claiming something was removed.
      this.log(`${shownFace(args.face_id)} has no uploaded picture now.`)
    }

    return result
  }
}
