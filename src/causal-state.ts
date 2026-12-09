import {Flags} from '@oclif/core'
import {parseDependsOn} from './conversation.js'

/**
 * `causal_state` on the inference routes: a call names a state and the parts of it a virtual model
 * reads (the graph, the log, a query, a set of keys, the synopsis). The id alone is refused: say which
 * parts, any mix. The server writes the call's output into that state's log and reports what it sent.
 */

export interface CausalSpec {
  id: string
  graph?: boolean
  log?: boolean
  query?: string
  keys?: string[]
  synopsis?: boolean
}

/** What a response says about a call that named a causal state. */
export interface CausalReport {
  id?: string
  premises?: number
  log_items?: number
  log_dropped?: number
  tokens?: number
  written?: string[]
}

/** The flags that name a causal state and its parts. --causal-state needs at least one part flag. */
export const causalStateFlags = {
  'causal-state': Flags.string({
    description: 'A state (fs_...) the model reads, beside its own input. Say which parts with --graph, --log, --query, --keys or --synopsis (any mix, at least one). ' +
      'What the call produces is written into that state\'s log.',
  }),
  graph: Flags.boolean({description: 'With --causal-state: every premise in force.', dependsOn: ['causal-state']}),
  log: Flags.boolean({description: 'With --causal-state: the log, newest first, as much as fits.', dependsOn: ['causal-state']}),
  query: Flags.string({description: 'With --causal-state: the 5 premises closest to this text by meaning, and what relates to them.', dependsOn: ['causal-state']}),
  keys: Flags.string({description: 'With --causal-state: these premises and what relates to them (comma separated, repeatable; a key holding a comma goes in double quotes).', multiple: true, dependsOn: ['causal-state']}),
  synopsis: Flags.boolean({description: 'With --causal-state: each goal, the facts, and what can be worked on now.', dependsOn: ['causal-state']}),
}

/** Keys from repeatable, comma-separated flags; a key holding a comma goes in double quotes. */
export function splitKeys(raw: string[] | undefined): string[] | undefined {
  if (!raw || raw.length === 0) return undefined
  const out = raw.flatMap((r) => parseDependsOn(r, '--keys'))
  return out.length ? [...new Set(out)] : undefined
}

/** The `causal_state` of a call from its flags, or undefined when none is named. */
export const NO_PARTS = 'Say which parts of the causal state to send: graph, log, query, keys or synopsis (any mix).'

export function causalSpec(flags: {
  'causal-state'?: string; graph?: boolean; log?: boolean; query?: string; keys?: string[]; synopsis?: boolean
}, fail: (message: string) => never = (m) => { throw new Error(m) }): CausalSpec | undefined {
  const id = flags['causal-state']
  if (!id) return undefined
  const keys = splitKeys(flags.keys)
  if (!flags.graph && !flags.log && flags.query === undefined && !keys && !flags.synopsis) fail(NO_PARTS)
  return {
    id,
    ...(flags.graph ? {graph: true} : {}),
    ...(flags.log ? {log: true} : {}),
    ...(flags.query !== undefined ? {query: flags.query} : {}),
    ...(keys ? {keys} : {}),
    ...(flags.synopsis ? {synopsis: true} : {}),
  }
}

/** The counts the server reports for a call that named a causal state, as one line a person reads. */
export function causalLines(body: unknown): string[] {
  const c = (body as {causal_state?: CausalReport} | undefined)?.causal_state
  if (!c || typeof c !== 'object') return []
  const n = (x: unknown) => (typeof x === 'number' ? x.toLocaleString('en-US') : '-')
  const parts = [`${n(c.premises)} premises`, `${n(c.log_items)} log items` +
    (typeof c.log_dropped === 'number' && c.log_dropped > 0 ? ` (${n(c.log_dropped)} left out to fit)` : '')]
  if (typeof c.tokens === 'number') parts.push(`${n(c.tokens)} tokens`)
  const lines = [`Read from ${c.id ?? 'the state'}: ${parts.join(', ')}.`]
  if (c.written?.length) lines.push(`Written to its log: ${[...new Set(c.written)].join(', ')}.`)
  return lines
}

/** The same counts from the `Headwaters-Causal-State` header (a streamed reply has no body to carry them). */
export function causalHeaderLines(headers: Record<string, string> | undefined, id?: string): string[] {
  const v = headers?.['headwaters-causal-state']
  if (!v) return []
  const c: CausalReport = {id}
  for (const part of v.split(';')) {
    const [k, n] = part.split('=').map((x) => x.trim())
    if (k === 'premises' || k === 'log_items' || k === 'log_dropped') c[k] = Number(n)
  }
  return causalLines({causal_state: c})
}

/** For a command already in one state (state:choices, state:decide): the part flags alone. Without
 * them each call reads the premise it is about and what relates to it (its keys). */
export const partsFlags = {
  graph: Flags.boolean({description: 'Show the model the whole graph, instead of the premise and what relates to it.', default: false}),
  log: Flags.boolean({description: 'Also show the log, newest first, as much as fits.', default: false}),
  query: Flags.string({description: 'Also show the 5 premises closest to this text by meaning, and what relates to them.'}),
  keys: Flags.string({description: 'Show these premises and what relates to them (comma separated, repeatable), instead of the one asked about.', multiple: true}),
  synopsis: Flags.boolean({description: 'Also show each goal, the facts, and what can be worked on now.', default: false}),
}

/** The parts the person chose, or undefined when none: then each call is about its own keys. */
export function partsOf(flags: {graph?: boolean; log?: boolean; query?: string; keys?: string[]; synopsis?: boolean}): Omit<CausalSpec, 'id'> | undefined {
  const keys = splitKeys(flags.keys)
  const out: Omit<CausalSpec, 'id'> = {
    ...(flags.graph ? {graph: true} : {}),
    ...(flags.log ? {log: true} : {}),
    ...(flags.query !== undefined ? {query: flags.query} : {}),
    ...(keys ? {keys} : {}),
    ...(flags.synopsis ? {synopsis: true} : {}),
  }
  return Object.keys(out).length > 0 ? out : undefined
}
