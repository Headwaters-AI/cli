import {Args, Flags} from '@oclif/core'
import fs from 'node:fs'
import path from 'node:path'
import {BaseCommand} from '../../../base.js'
import {HwAPIError} from '../../../client.js'
import {seg, shownFace} from '../../../utils.js'

export default class FaceAvatarGet extends BaseCommand {
  static description =
    "Download a face's picture: its pattern, drawn from the face itself and busier the more it holds. Free."

  static flags = {
    ...BaseCommand.baseFlags,
    format: Flags.string({
      description: 'png or svg for an image; json for the pattern itself (holes and marks on a 32 by 57 grid)',
      options: ['png', 'svg', 'json'],
      default: 'png',
    }),
    width: Flags.integer({description: 'Width in pixels for png or svg (32-2048). Defaults to 288.', min: 32, max: 2048}),
    version: Flags.integer({
      description: "A version (1 to 21), as the face's avatar_version gives it. Omit for the picture now.",
      min: 1,
      max: 21,
    }),
    out: Flags.string({description: 'Where to write the file. Defaults to <alias>-avatar-v<version>.<ext> here.'}),
  }

  static args = {
    face_id: Args.string({
      description: 'The face, as @owner~alias (your own: @you~alias, or its alias alone)',
      required: true,
    }),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceAvatarGet)
    const client = this.makeClient(flags)

    const params = new URLSearchParams()
    params.set('format', flags.format)
    if (flags.width !== undefined) params.set('width', String(flags.width))
    if (flags.version !== undefined) params.set('v', String(flags.version))

    let result
    try {
      result = await client.getBinary(`/v1/faces/${seg(args.face_id)}/avatar?${params.toString()}`)
    } catch (err) {
      if (err instanceof HwAPIError) {
        if (err.statusCode === 404) this.error(`No face ${shownFace(args.face_id)} that you can read.`)
        this.error(`HTTP ${err.statusCode}: ${err.message}`)
      }
      throw err
    }

    // Which version came back, as the server reported it: a caller who asked for the picture
    // now learns which version that was.
    const h = result.headers
    const served = h['x-avatar-version']
    const safe = args.face_id.replace(/[^a-zA-Z0-9_-]/g, '-')
    const outPath = flags.out ?? path.join(process.cwd(), `${safe}-avatar-v${served ?? 'current'}.${flags.format}`)

    try {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), {recursive: true})
      fs.writeFileSync(outPath, result.bytes)
    } catch (err) {
      this.error(`Could not write ${outPath}: ${err instanceof Error ? err.message : String(err)}`)
    }

    const report = {
      alias: args.face_id,
      path: path.resolve(outPath),
      bytes: result.bytes.length,
      content_type: result.contentType,
      version: served ? Number(served) : null,
      owner: h['x-avatar-owner'] ?? null,
      etag: h.etag ?? null,
    }

    if (!this.jsonEnabled()) {
      this.log(`Saved ${report.path}`)
      this.log(`  ${report.bytes.toLocaleString()} bytes, ${report.content_type}, version ${report.version ?? 'unknown'}`)
    }

    return report
  }
}
