import {Args, Flags} from '@oclif/core'
import fs from 'node:fs'
import path from 'node:path'
import {BaseCommand} from '../../base.js'
import {HwAPIError} from '../../client.js'
import {MEDIUM_MISSING_MESSAGE, MEDIUM_REQUIRED_DESCRIPTION, readTextFile, seg} from '../../utils.js'
import {isUploaded, mediaFileProblem} from './compile/index.js'
import {parseMessages} from './thread/replace.js'

/** Extensions the upload takes, so a label can carry one. */
const LABEL_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.jsonl', '.xml', '.html', '.rst', '.pdf', '.docx'])

/**
 * The text a thread upload sends: one `Speaker: words` line per turn.
 *
 * A JSON array of {role, name, content} is written out as those lines (every message needs a name), and
 * a transcript is sent as it is. Throws a plain Error naming what is wrong with the file.
 */
export function threadUploadText(raw: string, faceSpeaker: string, file = 'the file'): string {
  const {messages, format} = parseMessages(raw, faceSpeaker)
  if (messages.length === 0) {
    throw new Error(
      `No messages found in ${file}. A thread needs one "SPEAKER: text" line per turn, or a JSON array of {role, name, content}.`,
    )
  }
  const speakers = [...new Set(messages.map((m) => m.name).filter(Boolean))] as string[]
  if (!messages.some((m) => m.role === 'user')) {
    throw new Error(
      `No speaker in ${file} is called "${faceSpeaker}". The speakers are: ${speakers.join(', ') || 'none found'}.`,
    )
  }
  if (format === 'transcript') return raw
  const unnamed = messages.findIndex((m) => !m.name?.trim())
  if (unnamed >= 0) throw new Error(`Message ${unnamed + 1} in ${file} has no "name". Every message needs the speaker's name.`)
  const bad = messages.find((m) => /[:\n]/.test(m.name as string))
  if (bad) throw new Error(`The speaker name "${bad.name}" in ${file} cannot contain a colon or a line break.`)
  return messages.map((m) => `${m.name}: ${m.content.replace(/\s*\n+\s*/g, ' ').trim()}`).join('\n') + '\n'
}

/** The filename the server stores as the source's label: it must end in a type the upload takes. */
export function uploadName(file: string, label: string | undefined, converted: boolean): string {
  if (label) return LABEL_EXTENSIONS.has(path.extname(label).toLowerCase()) ? label : `${label}.txt`
  const base = path.basename(file)
  return converted ? `${base.slice(0, base.length - path.extname(base).length)}.txt` : base
}

export default class FaceUpload extends BaseCommand {
  static description =
    'Upload a document or a thread to a face without compiling it. Nothing is generated and nothing is billed. ' +
    'Compile it later with face:doc:make (a document) or face:thread:make (a thread). A thread is a transcript of ' +
    '"SPEAKER: words" lines, or a JSON array of {role, name, content}; --face-speaker says which speaker is the face.'

  static examples = [
    '<%= config.bin %> <%= command.id %> alice --file essay.txt --kind document --medium essay',
    '<%= config.bin %> <%= command.id %> alice --file interview.txt --kind thread --face-speaker Alice --label "Radio interview"',
  ]

  static flags = {
    ...BaseCommand.baseFlags,
    file: Flags.string({description: 'The file to upload: text, PDF or Word .docx for a document; a transcript or JSON for a thread.', required: true}),
    kind: Flags.string({description: 'What the file is.', options: ['document', 'thread'], required: true}),
    'face-speaker': Flags.string({description: "With --kind thread, required: the speaker who is the face, as labelled in the file."}),
    medium: Flags.string({description: `With --kind document, required. ${MEDIUM_REQUIRED_DESCRIPTION}`}),
    label: Flags.string({description: 'A label for the source. Default: the file name.'}),
  }

  static args = {
    face_id: Args.string({description: 'Face alias', required: true}),
  }

  async run(): Promise<unknown> {
    const {args, flags} = await this.parse(FaceUpload)
    const thread = flags.kind === 'thread'
    const file = flags.file

    if (thread) {
      if (flags.medium) this.error('--medium applies to --kind document only; a thread carries a kind per message.')
      if (!flags['face-speaker']) this.error('A thread needs --face-speaker NAME: the speaker in the file who is the face.')
    } else {
      if (flags['face-speaker']) this.error('--face-speaker applies to --kind thread only.')
      if (!flags.medium) this.error(MEDIUM_MISSING_MESSAGE)
    }

    if (!fs.existsSync(file)) this.error(`File not found: ${file}`)
    const media = mediaFileProblem(file)
    if (media) this.error(media)

    let body: Uint8Array | string
    let converted = false
    try {
      if (thread) {
        if (isUploaded(file)) this.error('A thread is a text transcript or a JSON file, not a PDF or Word file.')
        const raw = readTextFile(file)
        body = threadUploadText(raw, flags['face-speaker'] as string, file)
        converted = body !== raw
      } else if (isUploaded(file)) {
        body = fs.readFileSync(file)
      } else {
        body = readTextFile(file)
        if (!body.trim()) throw new Error(`${file} is empty, or only whitespace.`)
      }
    } catch (err) {
      if (err instanceof Error && 'oclif' in err) throw err
      this.error(err instanceof Error ? err.message : String(err))
    }

    const name = uploadName(file, flags.label, converted)
    const form = new FormData()
    form.append('file', new Blob([body as BlobPart], {type: 'application/octet-stream'}), name)
    const params = new URLSearchParams()
    params.set('type', thread ? 'thread' : 'document')
    if (thread) params.set('face_speaker', flags['face-speaker'] as string)
    else {
      params.set('medium', flags.medium as string)
      params.set('perspective', 'first-person')
    }

    const client = this.makeClient(flags)
    let data: Record<string, unknown>
    try {
      data = (await client.postForm(`/v1/faces/${seg(args.face_id)}/upload?${params}`, form)) as Record<string, unknown>
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }

    const id = String((thread ? data.thread_id : data.document_id) ?? '')
    if (!id) this.error("The server did not return the new source's id.")
    const label = String(data.label ?? name)
    const type = thread ? 'thread' : 'document'
    if (this.jsonEnabled()) return {object: 'upload', id, type, label}
    this.log(`Uploaded ${type} ${id} (${label}), not compiled. Compile it: hwai face:${thread ? 'thread' : 'doc'}:make ${id}`)
    return undefined
  }
}
