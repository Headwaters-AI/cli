/**
 * A state as a boolean proof: state:* on /v1/states, whose one resource is its items (premises,
 * messages, decisions and choices). The routes call no model: state:choices and state:decide
 * read the state's text, ask /v1/choices and /v1/decisions with it as the state,
 * and write what comes back as items. The CLI prints the server's `text` as it is.
 *
 * Which state: --state-id, else HEADWATERS_STATE_ID, else the nearest `.headwaters/state.local` or
 * `.headwaters/state` from this directory up (state.local wins in the same directory). `hwai
 * state:create --use` and `hwai state:use <id>` write `.headwaters/state` here.
 */
import fs from 'node:fs'
import path from 'node:path'
import {Flags, Interfaces} from '@oclif/core'
import {BaseCommand} from './base.js'
import {HwAPIError, HwClient} from './client.js'
import {CONVERSATIONS_PATH, parseDependsOn, premiseValue} from './conversation.js'
import {cachedUsername} from './me.js'
import {seg} from './utils.js'


export const STATE_DIR = '.headwaters'
export const STATE_FILE = 'state'
export const STATE_LOCAL_FILE = 'state.local'

/** The state file that applies here, and the id in it, or undefined when there is none. */
export function findStateFile(from = process.cwd()): {file: string; id: string} | undefined {
  let dir = path.resolve(from)
  for (;;) {
    for (const name of [STATE_LOCAL_FILE, STATE_FILE]) {
      const file = path.join(dir, STATE_DIR, name)
      try {
        const id = fs.readFileSync(file, 'utf8').trim().split(/\s+/)[0]
        if (id) return {file, id}
      } catch {
        // not here
      }
    }
    const up = path.dirname(dir)
    if (up === dir) return undefined
    dir = up
  }
}

/** Write `.headwaters/state` (or `.headwaters/state.local`) in this directory; returns the path written. */
export function writeStateFile(id: string, local = false, dir = process.cwd()): string {
  const d = path.join(dir, STATE_DIR)
  fs.mkdirSync(d, {recursive: true})
  const file = path.join(d, local ? STATE_LOCAL_FILE : STATE_FILE)
  fs.writeFileSync(file, id + '\n')
  return file
}

/** Keys from repeatable, comma-separated flags; a key holding a comma goes in double quotes. */
export function keyList(raw: string[] | undefined, flag: string): string[] | undefined {
  if (!raw || raw.length === 0) return undefined
  const out: string[] = []
  for (const r of raw) out.push(...parseDependsOn(r, flag))
  return [...new Set(out)]
}

export {premiseValue}

/** A face written in full, `@owner~alias`: it names that face's state. */
export const FACE_STATE = /^@[A-Za-z0-9_.-]+~[A-Za-z0-9_.-]+$/

/** Why `ref` cannot name a state, or undefined when it can: a state's id (fs_...), or a face written in
 * full (@owner~alias), which names the face's state. `me`, `~me` and `@~me` are refused with the full form:
 * a shell expands a leading `~` before the CLI sees it. */
export function stateRefProblem(ref: string, me?: string): string | undefined {
  const r = ref.trim()
  if (r.startsWith('fs_') || FACE_STATE.test(r)) return undefined
  const alias = r.replace(/^@/, '').replace(/^~/, '').split(/[~/]/).pop() || 'me'
  return `"${ref}" is not a state. Give its id (fs_...) or a face written in full, as @${me ?? '<you>'}~${alias}: the state that face points to.`
}

export const stateIdFlag = {
  'state-id': Flags.string({
    description: 'The state (fs_...), or a face written in full (@you~me) for its state. Default: HEADWATERS_STATE_ID, else .headwaters/state.local or .headwaters/state here or above.',
    env: 'HEADWATERS_STATE_ID',
  }),
}

/** --propose: hold the write as a proposal (POST /states/{id}/proposals) until someone accepts it */
export const proposeFlag = {
  propose: Flags.string({description: 'Propose it instead of writing it, saying why in a line. It waits, read by nothing, until someone accepts it (hwai state:proposals --accept).'}),
}

export const asFlag = {
  author: Flags.string({description: 'Who writes: your name, as a task names it. A write into a branch another holds as a task is refused (409) unless it is theirs.'}),
  as: Flags.string({description: 'Deprecated: the older name of --author.', hidden: true, deprecated: {to: 'author'}, exclusive: ['author']}),
}

/** Who writes: --author, or --as, its older name. */
export function authorOf(flags: {author?: string; as?: string}): string | undefined {
  return flags.author ?? flags.as
}

/** A log item id (msg_..., dec_..., cho_..., opt_..., a tool result's id): what a `context` entry references. */
const LOG_ID = /^[a-z]{2,4}_[A-Za-z0-9_-]+$/

/** --context as the API types it: an id as `{id}` (the server fills in its type), free text as a note,
 * `{type: "note", text}`. */
export function contextOf(raw: string[] | undefined): Array<{id: string} | {type: 'note'; text: string}> | undefined {
  if (!raw || raw.length === 0) return undefined
  return raw.map((c) => (LOG_ID.test(c.trim()) ? {id: c.trim()} : {type: 'note' as const, text: c}))
}

/** Why a premise key is refused, in the server's words, or undefined when it is fine. A key of only dots
 * is a path segment that fetch folds out of a URL even percent-encoded (`..` would address the state
 * itself); `[[` and `]]` are the marks a key is written in where it is named in text. */
export function keyProblem(key: string): string | undefined {
  const k = key.trim()
  if (k.replace(/\./g, '') === '' || k.includes('[[') || k.includes(']]')) {
    return `a premise \`key\` is plain text of 1 to 120 characters on one line, with no control characters, not only dots, and without [[ or ]] (got ${JSON.stringify(key)})`
  }
  return undefined
}

/** A command that sends one foreman request and prints the server's reply text. */
export abstract class ReplyCommand extends BaseCommand {
  /** A premise key in a URL path (state:edit, delete, get, ...) is refused before any request. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async parse<F extends {[name: string]: any}, B extends {[name: string]: any}, A extends {[name: string]: any}>(
    options?: Interfaces.Input<F, B, A>,
    argv?: string[],
  ): Promise<Interfaces.ParserOutput<F, B, A>> {
    const out = await super.parse(options, argv)
    // state:add reads its key from the first argument or --key (then the argument is the value): it checks itself
    if (!(this.id ?? '').startsWith('state:') || this.id === 'state:add') return out
    const args = out.args as Record<string, unknown>
    const flags = out.flags as Record<string, unknown>
    const keys = [args.key, flags.key, ...(Array.isArray(flags.keys) ? flags.keys.flatMap((k) => parseDependsOn(String(k), '--keys')) : [])]
    for (const k of keys) {
      const why = typeof k === 'string' ? keyProblem(k) : undefined
      if (why) this.error(why)
    }
    return out
  }

  protected stateId(flags: {'state-id'?: string}, positional?: string): string {
    const id = positional || flags['state-id'] || findStateFile()?.id
    if (!id) {
      this.error('No state here: no --state-id, no HEADWATERS_STATE_ID and no .headwaters/state in this directory or above. ' +
        'hwai state:create --use makes one; hwai state:use <id> uses one of yours.')
    }
    const problem = stateRefProblem(id, cachedUsername())
    if (problem) this.error(problem)
    return id
  }

  protected statePath(id: string, route: string): string {
    return `${CONVERSATIONS_PATH}/${seg(id)}${route}`
  }

  /** One premise's route: /v1/states/{id}/items/{key}, the key URL-encoded (it may hold a `/`). */
  protected itemPath(id: string, key: string): string {
    return itemPath(id, key)
  }

  /** Send, print the reply's text (or the JSON with --json), and exit non-zero on a refusal. */
  protected async reply(
    client: HwClient,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    p: string,
    opts: {body?: Record<string, unknown>; params?: Record<string, string>} = {},
  ): Promise<Record<string, unknown>> {
    let got: {status: number; ok: boolean; data: Record<string, unknown>}
    try {
      got = await client.stateReply(method, p, opts)
    } catch (err) {
      if (err instanceof HwAPIError) this.error(`HTTP ${err.statusCode}: ${err.message}`)
      throw err
    }
    return this.show(got)
  }

  protected show(got: {status: number; ok: boolean; data: Record<string, unknown>}): Record<string, unknown> {
    const {data} = got
    // a refusal exits 1; its reply is still the output (stderr in text mode)
    if (!got.ok) process.exitCode = 1
    if (this.jsonEnabled()) return got.ok ? data : {...data, error: {message: data.error, status: got.status}}
    const text = typeof data.text === 'string' ? data.text : JSON.stringify(data)
    if (got.ok) {
      this.log(text)
      for (const l of readingLines(data)) this.log(l)
    } else process.stderr.write(text + '\n')
    return data
  }
}

/** What a premise write says it changed: the value it replaced (`was`) and what it reopened, from the
 * reply's `reading` (or `readings`, one per premise written). The server's own text is printed first. */
export function readingLines(data: Record<string, unknown>): string[] {
  const one = data.reading ? [data.reading] : ((data.readings as unknown[] | undefined) ?? [])
  const out: string[] = []
  const shown = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
  for (const r of one as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object') continue
    if (r.was !== undefined && r.was !== null) out.push(`was: ${shown(r.was)}`)
    if (typeof r.verified_until === 'string') out.push(`verified until ${r.verified_until.slice(0, 19).replace('T', ' ')} UTC`)
  }
  const reopened = (data.reopened as string[] | undefined) ?? (one.length === 1 ? ((one[0] as Record<string, unknown>).reopened as string[] | undefined) : undefined) ?? []
  if (reopened.length > 0) out.push(`Reopened by this: ${reopened.map((k) => (/^dec_/.test(k) ? k : JSON.stringify(k))).join(', ')}. Run the tests among them again.`)
  return out
}

/** /v1/states/{id}/items/{key}, the key URL-encoded (it may hold a `/`). */
export function itemPath(id: string, key: string): string {
  const why = keyProblem(key)
  if (why) throw new Error(why)
  return `${CONVERSATIONS_PATH}/${seg(id)}/items/${seg(key)}`
}

/** --ttl: how long a verification of the premise holds, in seconds, or `none` (never expires: sent as null). */
export function ttlOf(raw: string | undefined): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw.trim().toLowerCase() === 'none') return null
  if (!/^\d+$/.test(raw.trim())) throw new Error(`--ttl is a number of seconds, or none (${raw})`)
  return Number(raw.trim())
}

export const ttlFlag = {
  ttl: Flags.string({description: 'How long a verification of it holds, in seconds (1 to 31622400, 366 days). Once that ' +
    'long has passed since it was last verified, it reads as expired and counts as not verified until it is verified ' +
    'again. none: it never expires (the default).'}),
}

/** Drop undefined fields: the routes refuse fields they do not take, and unset is not null. */
export function compact(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))
}

/** --context, --problog and --dot (and the global --json): the state's formats; the outline by default. */
export const formatFlags = {
  context: Flags.boolean({
    description: 'The state written for a model: each premise with its kind, status, what it says, what it ' +
      'means and what it reads, then its messages. Send this to a model as the state.',
    default: false, exclusive: ['problog', 'dot'],
  }),
  problog: Flags.boolean({description: 'The proof as runnable ProbLog.', default: false, exclusive: ['dot', 'context']}),
  dot: Flags.boolean({description: 'The proof as Graphviz dot.', default: false, exclusive: ['problog', 'context']}),
}

export function formatOf(flags: {context?: boolean; problog?: boolean; dot?: boolean}, json: boolean): string {
  if (json) return 'json'
  if (flags.context) return 'context'
  if (flags.problog) return 'problog'
  if (flags.dot) return 'dot'
  return 'text'
}

/** --face: the face whose calls these are (billed per call). */
export const faceFlag = {
  face: Flags.string({description: 'The face that does it: @owner~alias (hwai face:list --for "<the task>" ranks them).', required: true}),
}

export function faceRef(face: string): string {
  const f = face.trim()
  return f.startsWith('@') || f.startsWith('(') ? f : '@' + f
}
