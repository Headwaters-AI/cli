/**
 * state:refine, state:choices and state:decide: a fixed loop of billed calls to
 * /v1/choices and /v1/decisions. Each call names the state as its `causal_state` ({id, keys}: the
 * premises it is about and what relates to them), and the server writes what the call produced into
 * the state's log: the `choices` item for what the face proposed and the `decision` item for what was
 * decided. The loop writes the premises under the one refined, and each candidate's p. The yes or no
 * judges (necessary? a condition? the same? still needed?) are the loop's own bookkeeping: they are
 * asked with the exact text a model reads for those keys (GET /v1/states/{id}?format=input), and
 * recorded with `gate: true`, so a model that later reads the log is never shown them.
 *
 * The loop (keep its order and texts as they are unless a change is measured):
 *   what it needs: a decision judges whether the premise needs AND (conditions that must all
 *       hold), OR (its meanings), a single test, or an authority;
 *   AND the face proposes the conditions (shown the premise, not its children); a proposal is
 *       kept only if it passes BOTH judges, necessity and the gate (predicates on clef); then
 *       what was kept is written, a copy of a child already there matched rather than written; the gap check proposes what the
 *       listed conditions leave out, judged the same way, at most 3 rounds; each new sub-goal
 *       that only an authority can settle awaits them, with a question for them;
 *   OR  the face proposes the meanings, written as candidates; a decision ranks them (p). With
 *       no clear winner the premise awaits an authority, with a question for them;
 *   test one test that settles it, unless a test already under it says the same; its "Reads:"
 *       names become its inputs, each matched to a premise by meaning;
 *   recheck a goal whose value was rewritten (its refinement reset to incomplete): each AND
 *       sub-goal is checked against the new value, and one it no longer needs is cut (deleted
 *       when nothing else rests on it); then the gap check.
 */
import {HwAPIError, HwClient} from './client.js'
import {CONVERSATIONS_PATH} from './conversation.js'
import {itemPath} from './foreman.js'
import {seg} from './utils.js'
import {tokens} from './billing.js'
import type {CausalSpec} from './causal-state.js'

// ---- the texts ---------------------------------------------------

/** AND-refinement: the conditions that together make it true. */
export const AND = 'Before anything is done, "{P}" has to be broken into the conditions that together make ' +
  'it true, and the choice here is which conditions to require. Propose each condition as an ' +
  'option, written as "It holds only if: <a statement that is true or false of the finished ' +
  'work>". Each must be needed: if it were false, "{P}" would be false. No two conditions ' +
  'may be the same condition reworded, and none may be "{P}" in other words.'
export const AND_LEAD = 'It holds only if:'

/** OR-refinement: the meanings it could be taken in. */
export const OR = 'Before anything is done, the words "{P}" have to be pinned to one meaning, and the choice ' +
  'here is which meaning to take them in. Propose each meaning they could be taken in as an ' +
  'option, written as "Take it to mean: <a statement that is true or false of the finished ' +
  'work>". Any two meanings must disagree about some concrete case.'
export const OR_LEAD = 'Take it to mean:'

/** The two judges, predicates on clef. */
export const NEEDED = 'Is "{k}: {v}" needed for "{P}"? It is needed if "{P}" would be false without it.'
export const GATE = 'Is "{k}: {v}" a condition on the finished work that covers only part of what "{P}" ' +
  'requires, rather than a step to take or "{P}" in other words?'
export const GAP_ROUNDS = 3

/** Sufficiency, by finding a gap. */
export const GAP_PROPOSE = 'The conditions already listed under "{P}" are required. Before anything is done, ' +
  'the choice here is whether they leave out a condition that "{P}" also needs. ' +
  'Propose each condition they leave out, as an option, written as "It holds only ' +
  'if: <a statement that is true or false of the finished work>". Each must be ' +
  'needed: if it were false, "{P}" would be false even with every listed condition ' +
  'true. None may be a listed condition reworded, and none may be "{P}" in other ' +
  'words.'
export const GAP_MAX = 4

/** What the premise needs. */
export const KIND = 'Before anything is done, "{P}" has to be settled, and the choice here is how it will be settled.'
export const KIND_OPTIONS: Array<[Kind, string, string]> = [
  ['and', 'split it into conditions',
    'Its meaning is clear, but it holds only if several separate things are all true of the ' +
    'finished work.'],
  ['or', 'pin it to one meaning',
    'Its words leave open what exactly would make it true (which cases count, how it is ' +
    'measured, how much is enough), and the possible meanings would change the finished work; ' +
    'they can be listed and one chosen.'],
  ['test', 'one test settles it',
    'It is already precise: one check, true or false of the finished work, settles it.'],
  ['human', 'ask the human',
    'It is about a person\'s own response (whether they accept, like, approve or agree), which ' +
    'no meaning of the words and no check of the work can settle.'],
]

/** The one test that settles a premise. */
export const TEST = 'Before anything is done, "{P}" has to be settled by one test run on the finished work. ' +
  'Propose the test as an option, written as "Passes only if: <a statement that is true or ' +
  'false of the finished work>. Reads: <the items or data it checks, by name>."'
export const TEST_LEAD = 'Passes only if:'

/** The question an await puts. The model-facing texts above and WHO are measured: they keep their words. */
export const AWAIT_QUESTION = 'Before anything is done, "{P}" has to be settled by asking {who}, because only ' +
  'they, or someone they can ask, know whether it holds. The choice here is which ' +
  'question to put to {who}. Propose each question as an option, written as "Ask ' +
  '{who}: <one question, ending with a question mark, about this case>, because ' +
  '<why their answer is needed>". Each must be a question {who} can answer, and ' +
  'its answer must settle "{P}".'
export const AWAIT_MAX = 2
export const WHO = 'the human'

/** A rewritten goal's sub-goal, checked again: below 0.5 it is no longer needed. */
export const RECHECK = 'The premise "{P}" was rewritten and now reads: "{new}". Is "{k}: {v}" still a condition ' +
  'it needs, as it now reads?'

/** Appended to every question whose options become keys: a short name per
 * option, the full statement in its description. Not part of the measured texts above. */
export const NAME_LINE = 'Name each option by what it is, in a few words (e.g. the dishes themselves), and put the full statement in its description.'
export function named(question: string): string {
  return `${question}\n${NAME_LINE}`
}

/** Is a proposal the same condition as a premise elsewhere in the state? */
export const SAME = 'Is "{a}" the same condition as "{b}"?'

export const AT = 0.5
/** No clear winner among the candidates: the top p below this, or a lead under CLEAR_MARGIN. */
export const CLEAR_P = 0.6
export const CLEAR_MARGIN = 0.2
/** The duplicate matcher's bar (choices.SIMILAR_AT), for "Reads:" names and a repeated test. */
export const SIMILAR_AT = 0.85
export const DECISION_MODEL = process.env.HEADWATERS_REFINE_DECISION_MODEL?.trim() || 'jev-latest'
export const CONDITION_MODEL = process.env.HEADWATERS_REFINE_CONDITION_MODEL?.trim() || 'clef'
const MAX_PREDICATES = 10

export type Kind = 'and' | 'or' | 'test' | 'human'
export type Option = {name: string; description: string}

export function fill(t: string, vars: Record<string, string>): string {
  return t.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m))
}

// ---- pure helpers ---------------------------------------------------------------------------

/** `text` without the lead our own question prescribed for it, case aside, the colon optional,
 * the quotes around it dropped when the lead came inside them. */
export function stripLead(text: string, lead: string): string {
  const esc = lead.replace(/:$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`^\\s*(["“]?)\\s*${esc}(?:\\s*:\\s*|\\s+)`, 'i').exec(text)
  if (!m) return text
  let rest = text.slice(m[0].length)
  if (m[1] && /["”]\s*$/.test(rest)) rest = rest.trimEnd().slice(0, -1)
  return rest.trim() || text
}

/** A premise key from a proposal's own words: one line, at most 120 characters cut at a word. */
export function plainKey(text: string, limit = 120): string {
  // eslint-disable-next-line no-control-regex
  let t = text.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim()
  if (t.length > limit) {
    const cut = t.slice(0, limit + 1)
    const at = cut.lastIndexOf(' ')
    t = at > limit / 3 ? cut.slice(0, at) : t.slice(0, limit)
  }
  t = t.replace(/[\s,;:.\-\u2013\u2014]+$/, '').trim()
  // a cut never leaves a parenthesis open: drop the unclosed part
  while ((t.match(/\(/g) ?? []).length > (t.match(/\)/g) ?? []).length) {
    t = t.slice(0, t.lastIndexOf('(')).replace(/[\s,;:.\-\u2013\u2014]+$/, '').trim()
  }
  return t
}

/** Each option with its lead taken off and, when it was written in our form, named by its
 * statement rather than the writer's short label. */
export function stripOptions(opts: Option[], lead = ''): Option[] {
  const base = (n: string) => norm(n).replace(/\s+\d+$/, '')
  const count = new Map<string, number>()
  for (const o of opts) count.set(base(o.name ?? ''), (count.get(base(o.name ?? '')) ?? 0) + 1)
  return opts.map((o) => {
    const bare = lead ? stripLead(o.description ?? o.name, lead) : (o.description ?? o.name)
    const name = plainKey(lead ? stripLead(o.name ?? '', lead) : (o.name ?? ''))
    // keyed by the face's short name for it (NAME_LINE asks for one) when that name is this
    // option's alone; a name several options share ("Safe menu 1", "Safe menu 2") says nothing
    // of what each is, so those are keyed by their statement, cut at a word boundary
    const own = name && count.get(base(o.name ?? '')) === 1
    return {name: (own ? name : plainKey(String(bare ?? '').replace(/\.$/, ''))) || name, description: bare}
  })
}

/** The test's statement (before "Reads:") and the names on its "Reads:" line. */
export function readsOf(definition: string): {statement: string; reads: string[]} {
  const [head, tail] = definition.split(/\bReads:/, 2)
  const statement = head.trim().replace(/\.$/, '').trim()
  if (tail === undefined) return {statement, reads: []}
  const reads = tail.replace(/\.\s*$/, '').split(/\s*[,;]\s*/)
    .map((x) => x.trim().replace(/^and\s+/, '').replace(/^["“]|["”]$/g, '').replace(/\.$/, '').trim())
    .filter(Boolean)
  return {statement, reads}
}

/** A question option as the question itself: "Ask the human: <q>?, because <why>" -> <q>?. */
export function asked(o: Option): string {
  // "Ask the human: <q>?, because ..." as the question prompt asks, or the question alone, quoted or not
  const re = /^\s*(?:Ask [^:,]{1,60}[:,]\s*)?["“‘']?(.+?\?)["”’']?(?:\s*,?\s*because\b[\s\S]*)?\s*$/
  for (const t of [o.description, o.name]) {
    const m = re.exec(t ?? '')
    if (m) return m[1].trim()
  }
  return (o.description || o.name || '').trim()
}

/** The judge's question on one condition: `"{k}: {v}"`, or the statement alone when the key is
 * the statement. */
export function condition(template: string, p: string, o: Option): string {
  const same = norm(o.name) === norm(o.description.replace(/[.\s]+$/, ''))
  return same ? fill(template.replace('"{k}: {v}"', '"{v}"'), {P: p, v: o.description})
    : fill(template, {P: p, k: o.name, v: o.description})
}

function norm(x: string): string {
  return x.toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Is one candidate clearly ahead? (top p at least CLEAR_P, ahead of the next by CLEAR_MARGIN) */
export function clearWinner(probs: Record<string, number>): string | undefined {
  const order = Object.keys(probs).sort((a, b) => probs[b] - probs[a])
  if (order.length === 0) return undefined
  const top = probs[order[0]]
  const next = order.length > 1 ? probs[order[1]] : 0
  return top >= CLEAR_P - 1e-9 && top - next >= CLEAR_MARGIN - 1e-9 ? order[0] : undefined
}

// ---- the calls ------------------------------------------------------------------------------

export type Premise = {
  key: string; value: unknown; role: string | null; origin: string | null;
  status: string; truth: string; op: string | null; children: string[]; on: string[];
  refinement: string | null; await: string | null
  p?: number | null; candidates?: string[] | null; next_to_try?: string | null
  /** The messages linked to it (message items whose `about` names it). */
  messages?: Array<{kind: string | null; author: string}>
}

type Answer = Record<string, unknown>

/** A fact: stated by an authority (`origin` human, its older name, or authority), never refined. */
export function isFact(n: Premise): boolean {
  return n.role === null && (n.origin === 'human' || n.origin === 'authority')
}

/** The message authors that are an authority's words (`human` is the older name). */
const AUTHORITY = new Set(['human', 'authority'])

/** An answered /v1/decisions question as a `decision` item: its options, the one chosen and each
 * one's p. Undefined for an answer that carries none. */
export function decisionItem(q: Record<string, unknown>, a: Answer): Record<string, unknown> | undefined {
  let options: string[] = []
  let p: Record<string, number> = {}
  let chosen: string | undefined
  if (q.type === 'choice') {
    options = ((q.choices as Array<{value: string}>) ?? []).map((c) => c.value)
    for (const x of (a.probabilities as Array<{value: string; probability: number}>) ?? []) p[x.value] = Number(x.probability)
    chosen = typeof a.choice === 'string' ? a.choice : undefined
  } else if (q.type === 'predicate') {
    if (typeof a.probability !== 'number') return undefined
    options = ['true', 'false']
    p = {true: a.probability, false: Math.round((1 - a.probability) * 1e6) / 1e6}
    chosen = a.probability >= 0.5 ? 'true' : 'false'
  } else {
    return undefined
  }
  p = Object.fromEntries(Object.entries(p).filter(([k, v]) => options.includes(k) && Number.isFinite(v)))
  if (options.length === 0 || Object.keys(p).length === 0) return undefined
  return {type: 'decision', question: String(q.instructions ?? q.name ?? 'the decision'), options,
    ...(chosen !== undefined && options.includes(chosen) ? {chosen} : {}), p}
}

/** Every call the loop makes, and what it wrote; `log` gets one line per step. */
export class Loop {
  calls = 0
  usage = {input_tokens: 0, output_tokens: 0}
  constructor(
    readonly client: HwClient, readonly sid: string, readonly face: string,
    readonly author?: string, readonly log: (line: string) => void = () => {},
    /** Parts the person chose (state:choices, state:decide flags): sent in place of the keys of each call. */
    readonly parts?: Omit<CausalSpec, 'id'>,
  ) {}

  /** The call's `causal_state`: the state and the keys it is about (the graph when none), or the parts the person chose. */
  causal(keys: string[]): CausalSpec {
    if (this.parts && Object.keys(this.parts).length > 0) return {id: this.sid, ...this.parts}
    return keys.length > 0 ? {id: this.sid, keys} : {id: this.sid, graph: true}
  }

  /** The counts a model call reported, summed, for the report line. */
  read = {calls: 0, premises: 0, log_items: 0, log_dropped: 0}

  /** What the model calls read, summed, as a line: undefined when no call named a causal state. */
  readLine(): string | undefined {
    const r = this.read
    if (r.calls === 0) return undefined
    return `Read from the state over ${r.calls} call(s): ${r.premises} premises, ${r.log_items} log items` +
      (r.log_dropped > 0 ? ` (${r.log_dropped} left out to fit)` : '') + '.'
  }

  private counted(d: Record<string, unknown>): string[] {
    const c = d.causal_state as {premises?: number; log_items?: number; log_dropped?: number; written?: string[]} | undefined
    if (!c) return []
    this.read.calls++
    this.read.premises += c.premises ?? 0
    this.read.log_items += c.log_items ?? 0
    this.read.log_dropped += c.log_dropped ?? 0
    return c.written ?? []
  }

  /** The exact text a model would read for these keys (the whole graph with none), without sending it. */
  async inputText(keys: string[]): Promise<string> {
    const params: Record<string, string | string[]> = {format: 'input'}
    if (keys.length > 0) params.keys = keys
    else params.graph = 'true'
    const d = await this.send('GET', this.state(''), {params})
    return String((d.input as {text?: string} | undefined)?.text ?? '')
  }

  private state(route: string): string {
    return `${CONVERSATIONS_PATH}/${seg(this.sid)}${route}`
  }

  /** One premise's route, its key URL-encoded (a key may hold a `/`). */
  private item(key: string): string {
    return itemPath(this.sid, key)
  }

  /** Who writes, on every POST and PATCH body. */
  private writer(): Record<string, string> {
    return this.author ? {author: this.author} : {}
  }

  async send(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', p: string,
    opts: {body?: Record<string, unknown>; params?: Record<string, string | string[]>} = {}): Promise<Record<string, unknown>> {
    const got = await this.client.stateReply(method, p, opts)
    if (!got.ok) throw new HwAPIError(got.status, String(got.data.error ?? got.data.text ?? 'refused'))
    const u = got.data.usage as {input_tokens?: number; output_tokens?: number} | undefined
    if (u && (p === '/v1/choices' || p === '/v1/decisions')) {
      if ((u.input_tokens ?? 0) + (u.output_tokens ?? 0) > 0) this.calls++
      this.usage.input_tokens += u.input_tokens ?? 0
      this.usage.output_tokens += u.output_tokens ?? 0
    }
    return got.data
  }

  /** Items written back, up to 20 a request. A write-back that is refused does not undo what was
   * asked and paid for: it is said, and the loop goes on. -> each written item's id, in order. */
  async record(items: Array<Record<string, unknown>>, what: string): Promise<Array<string | undefined>> {
    const ids: Array<string | undefined> = []
    for (let i = 0; i < items.length; i += 20) {
      const part = items.slice(i, i + 20).map((x) => ({...x, ...this.writer()}))
      try {
        const d = await this.send('POST', this.state('/items'), {body: {items: part}})
        for (const x of (d.items as Array<{id?: string}>) ?? []) ids.push(x?.id)
      } catch (err) {
        if (!(err instanceof HwAPIError)) throw err
        this.log(`The ${what} could not be recorded in the state (${err.statusCode}: ${err.message}).`)
        ids.push(...part.map(() => undefined))
      }
    }
    return ids
  }

  async premises(): Promise<Record<string, Premise>> {
    const d = await this.send('GET', this.state('/items'), {params: {format: 'json', all: 'true'}})
    const out: Record<string, Premise> = {}
    const data = (d.data as Array<Record<string, unknown>>) ?? []
    for (const x of data) if (x.type === 'premise') out[String(x.key)] = {...(x as unknown as Premise), messages: []}
    for (const m of data) {
      if (m.type !== 'message') continue
      for (const k of (m.about as string[]) ?? []) {
        out[k]?.messages?.push({kind: (m.kind as string | null) ?? null, author: String(m.author ?? (m.role === 'user' ? 'authority' : 'agent'))})
      }
    }
    return out
  }

  /** /v1/choices about `keys`: the server writes the options into the state's log as a `choices` item. */
  private async choices(keys: string[], question?: string, max?: number): Promise<Option[]> {
    const model = `${this.face}:maestro-1`
    const body: Record<string, unknown> = {model, causal_state: this.causal(keys)}
    if (question) body.instructions = question
    if (max) body.max_choices = max
    const d = await this.send('POST', '/v1/choices', {body})
    this.counted(d)
    return ((d.choices as Option[]) ?? []).map((c) => ({name: c.name, description: c.description}))
  }

  /** The face's options for `key`, shown that premise and what relates to it (what it needs, and what rests on it). */
  async propose(key: string, question: string | undefined, max?: number): Promise<Option[]> {
    return this.choices([key], question, max)
  }

  /** The face's own question for `key` (no question asked). */
  async ownQuestion(key: string): Promise<string> {
    const d = await this.send('POST', '/v1/choices', {body: {model: `${this.face}:maestro-1`, causal_state: this.causal([key])}})
    this.counted(d)
    return String(d.question ?? '')
  }

  /** The options as `kind` children of `into`, in one write (all or none). An option that says
   * what a child already there says, or names one, is matched, not written; one that is a premise
   * elsewhere in the state is not written under `into`, because a premise has one parent. */
  async write(into: string, kind: 'and' | 'or', options: Option[]): Promise<{new: string[]; matched: string[]}> {
    if (options.length === 0) return {new: [], matched: []}
    const P = await this.premises()
    const kids = new Set(P[into]?.children ?? [])
    const said = new Map<string, string>()
    for (const c of kids) if (P[c]) said.set(norm(String(P[c].value ?? '')).replace(/[.\s]+$/, ''), c)
    const send: Option[] = []
    const matched: string[] = []
    for (const o of options) {
      const t = norm(o.description ?? '').replace(/[.\s]+$/, '')
      const was = kids.has(o.name) ? o.name : (t ? said.get(t) : undefined)
      if (was !== undefined) { if (!matched.includes(was)) matched.push(was); continue }
      if (t) said.set(t, o.name)
      send.push(o)
    }
    const same = await this.sameElsewhere(into, send, P)
    const items: Array<Record<string, unknown>> = []
    const written: string[] = []
    for (const o of send) {
      const k = same.get(o.name) ?? (P[o.name] ? o.name : undefined)
      if (k !== undefined) {
        const p = this.sameP.get(k)
        this.log(`"${o.name}" is "${k}", a premise elsewhere in the state${p === undefined ? '' : ` (the same condition, p ${round(p)})`}; ` +
          `a premise has one parent, so it was not written under "${into}".`)
        continue
      }
      if (written.includes(o.name)) continue
      written.push(o.name)
      items.push({type: 'premise', key: o.name, value: o.description || o.name, [kind]: into,
        status: kind === 'or' ? 'assumed' : 'unresolved', ...this.writer()})
    }
    if (items.length > 0) await this.send('POST', this.state('/items'), {body: {items}})
    return {new: written, matched}
  }

  /** The p of each same-condition decision that kept an option from being written, by the key it matched. */
  sameP = new Map<string, number>()

  /** State-wide duplicates: an option near a premise outside the target's children and above it
   * (the state search, at SIMILAR_AT) goes to a billed decision, "is it the same condition?", on
   * clef. -> {option name: the premise it is}. */
  async sameElsewhere(into: string, options: Option[], P: Record<string, Premise>): Promise<Map<string, string>> {
    const siblings = new Set(P[into]?.children ?? [])
    const above = new Set<string>([into])
    const todo = [into]
    while (todo.length) {
      const x = todo.pop() as string
      for (const [k, p] of Object.entries(P)) if (p.children.includes(x) && !above.has(k)) { above.add(k); todo.push(k) }
    }
    const out = new Map<string, string>()
    for (const o of options) {
      const hits = (await this.search(`${o.name}: ${o.description}`))
        .filter(([k, s]) => s >= SIMILAR_AT && !siblings.has(k) && !above.has(k) && P[k])
      for (const [k] of hits.slice(0, 3)) {
        const [p] = await this.predicates([fill(SAME, {a: `${o.name}: ${o.description}`, b: `${k}: ${String(P[k].value ?? '')}`})],
          [into, k], `${this.face}:maestro-1/${CONDITION_MODEL}`)
        if (p >= AT) { out.set(o.name, k); this.sameP.set(k, p); break }
      }
    }
    return out
  }

  /** /v1/decisions about `dependsOn`. A question that needs a real answer (what it needs, which
   * candidate, which question) names the state as its `causal_state`: the server writes the
   * `decision` item, and its id is each answer's `decision_id`. The yes or no judges are the loop's
   * own: asked with the text a model reads for those keys and recorded here with `gate: true`. */
  async decide(questions: Array<Record<string, unknown>>, dependsOn: string[], model?: string): Promise<Answer[]> {
    const m = model ?? `${this.face}:maestro-1/${DECISION_MODEL}`
    const gate = questions.every((q) => q.type === 'predicate')
    if (!gate) {
      const d = await this.send('POST', '/v1/decisions', {body: {model: m, questions, causal_state: this.causal(dependsOn),
        ...(dependsOn.length ? {depends_on: dependsOn} : {})}})
      const written = this.counted(d)
      const answers = (d.answers as Answer[]) ?? []
      // one decision written for each answered question, in order
      answers.filter((a) => a.type !== 'refusal').forEach((a, i) => { if (written[i]) a.decision_id = written[i] })
      return answers
    }
    const d = await this.send('POST', '/v1/decisions', {body: {model: m, input: await this.inputText(dependsOn), questions}})
    const answers = (d.answers as Answer[]) ?? []
    const byName = new Map(questions.map((q) => [String(q.name), q]))
    const back: Array<Record<string, unknown>> = []
    for (const a of answers) {
      const item = decisionItem(byName.get(String(a.name)) ?? {}, a)
      if (item) back.push({...item, model: m, gate: true, ...(dependsOn.length ? {depends_on: dependsOn} : {})})
    }
    await this.record(back, 'decision')
    return answers
  }

  async predicates(texts: string[], dependsOn: string[], model?: string): Promise<number[]> {
    const out: number[] = []
    for (let i = 0; i < texts.length; i += MAX_PREDICATES) {
      const part = texts.slice(i, i + MAX_PREDICATES)
      const ans = await this.decide(part.map((t, j) => ({type: 'predicate', name: `q${i + j}`, instructions: t})), dependsOn, model)
      for (let j = 0; j < part.length; j++) {
        const a = ans.find((x) => x.name === `q${i + j}`)
        if (!a || a.type === 'refusal') throw new HwAPIError(503, `the decision model gave no answer to q${i + j}; retry`)
        out.push(Number(a.probability ?? 0))
      }
    }
    return out
  }

  async choice(name: string, instructions: string, values: Array<[string, string]>, dependsOn: string[]): Promise<Record<string, number>> {
    return (await this.choiceAnswer(name, instructions, values, dependsOn)).probs
  }

  private async choiceAnswer(name: string, instructions: string, values: Array<[string, string]>, dependsOn: string[])
    : Promise<{probs: Record<string, number>; decision?: string}> {
    const ans = await this.decide([{type: 'choice', name, instructions,
      choices: values.map(([value, description]) => ({value, description: description.slice(0, 1000)}))}], dependsOn)
    const a = ans.find((x) => x.name === name)
    if (!a || a.type === 'refusal') throw new HwAPIError(503, `the decision model gave no answer to ${name}; retry`)
    const probs: Record<string, number> = {}
    for (const p of (a.probabilities as Array<{value: string; probability: number}>) ?? []) probs[p.value] = Number(p.probability)
    return {probs, decision: typeof a.decision_id === 'string' ? a.decision_id : undefined}
  }

  /** What the premise needs, and its p. */
  async kind(key: string): Promise<[Kind, number]> {
    const probs = await this.choice('kind', fill(KIND, {P: key}), KIND_OPTIONS.map(([, v, d]) => [v, d]), [key])
    const best = Object.keys(probs).sort((a, b) => probs[b] - probs[a])[0]
    const k = KIND_OPTIONS.find(([, v]) => v === best)
    if (!k) throw new HwAPIError(503, `the decision model chose no refinement for "${key}"; retry`)
    return [k[0], probs[best]]
  }

  /** Each proposal through both judges. -> [kept, dropped names]. */
  async judged(key: string, opts: Option[]): Promise<[Option[], string[]]> {
    if (opts.length === 0) return [[], []]
    const texts = opts.flatMap((o) => [condition(NEEDED, key, o), condition(GATE, key, o)])
    const ps = await this.predicates(texts, [key], `${this.face}:maestro-1/${CONDITION_MODEL}`)
    const kept = opts.filter((_o, i) => Math.min(ps[2 * i], ps[2 * i + 1]) >= AT)
    return [kept, opts.filter((o) => !kept.includes(o)).map((o) => o.name)]
  }

  /** The questions to put to an authority, and a decision picks one. */
  async question(key: string, also: string[] = []): Promise<string> {
    const q = fill(AWAIT_QUESTION, {P: key, who: WHO})
    const deps = [key, ...also]
    const opts = await this.choices(deps, q, AWAIT_MAX)
    if (opts.length === 0) throw new HwAPIError(503, `the face proposed no question about "${key}"; retry`)
    let best = opts[0]
    if (opts.length > 1) {
      const probs = await this.choice('question', q, opts.map((o) => [o.name, o.description ?? '']), deps)
      best = opts.reduce((a, b) => ((probs[b.name] ?? 0) > (probs[a.name] ?? 0) ? b : a))
    }
    return asked(best)
  }

  /** Edit a premise. A `message` is an agent's message item about it (under its new key when renamed). */
  async edit(key: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const {message, ...rest} = body
    let out: Record<string, unknown> = {}
    if (Object.keys(rest).length > 0) out = await this.send('PATCH', this.item(key), {body: {...rest, ...this.writer()}})
    if (typeof message === 'string' && message) {
      out = await this.send('POST', this.state('/items'), {body: {type: 'message', role: 'assistant', content: message,
        about: [typeof rest.key === 'string' ? rest.key : key], ...this.writer()}})
    }
    return out
  }

  async add(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.send('POST', this.state('/items'), {body: {type: 'premise', ...body, ...this.writer()}})
  }

  /** The delete route takes the writer as `as` only: its query has no `author`. */
  async remove(key: string): Promise<Record<string, unknown>> {
    return this.send('DELETE', this.item(key), {params: this.author ? {as: this.author} : {}})
  }

  /** The premises that best match `text`, by meaning: [[key, score]], best first. */
  async search(text: string, within?: string): Promise<Array<[string, number]>> {
    const params: Record<string, string> = {query: text, format: 'json'}
    if (within !== undefined) params.key = within
    const d = await this.send('GET', this.state('/items'), {params})
    return ((d.matches as Array<{key: string; score: number}>) ?? []).map((m) => [m.key, m.score])
  }

  /** The premise awaits an authority, and the question put to them is a message about it. */
  async awaitAuthority(key: string, also: string[] = []): Promise<string> {
    const q = await this.question(key, also)
    await this.edit(key, {await: 'authority', message: q})
    return q
  }

  /** A decision ranks an OR premise's candidates, and each one's p is written on its edge, the
   * decision named as what set it. -> {candidate: p}. */
  async weigh(key: string): Promise<Record<string, number>> {
    const P = await this.premises()
    const n = P[key]
    if (!n) throw new HwAPIError(404, `no premise "${key}" in this state`)
    const cands = (n.candidates ?? n.children ?? []).filter((c) => P[c])
    if (n.op !== 'or' || cands.length < 2) {
      throw new HwAPIError(422, `"${key}" has no candidates to rank: rank an OR premise with two or more (state:choices adds them)`)
    }
    const {probs, decision} = await this.choiceAnswer('rank', `Which candidate for "${key}" should be tried first?`,
      cands.map((c) => [c, String(P[c].value ?? c)]), [key])
    const out: Record<string, number> = {}
    for (const c of cands) {
      if (typeof probs[c] !== 'number' || !Number.isFinite(probs[c])) continue
      await this.send('PATCH', this.item(c), {body: {p: probs[c], ...(decision ? {decision} : {}), ...this.writer()}})
      out[c] = probs[c]
    }
    if (Object.keys(out).length === 0) throw new HwAPIError(503, 'the ranking was not written: the decision model gave no probabilities; retry')
    return out
  }
}

// ---- the refine loop ------------------------------------------------------------------------

/** state:refine: -> the lines it reports. Throws HwAPIError on a refusal. */
export async function refine(L: Loop, key: string): Promise<string[]> {
  const P = await L.premises()
  const n = P[key]
  if (!n) throw new HwAPIError(404, `no premise "${key}" in this state`)
  if (n.role === 'test') throw new HwAPIError(422, `"${key}" is a test: it is a leaf, settled by its runs (state:edit --status --tested)`)
  if (isFact(n)) throw new HwAPIError(422, `"${key}" is a fact, stated by an authority: nothing refines it`)
  if (n.refinement === 'incomplete' && n.op === 'and' && n.children.length > 0) return recheck(L, key, P)
  // a premise already refined one way keeps its one operator: no needs decision, the same kind again
  if (n.op === 'and') return refineAnd(L, key)
  if (n.op === 'or') return refineOr(L, key)
  const [kind, p] = await L.kind(key)
  L.log(`"${key}" needs ${({and: 'an AND-refinement', or: 'an OR-refinement', test: 'one test', human: 'an authority'})[kind]} (p ${round(p)}).`)
  if (kind === 'and') return refineAnd(L, key)
  if (kind === 'or') return refineOr(L, key)
  if (kind === 'test') return refineTest(L, key, P)
  const q = await L.awaitAuthority(key)
  return [`Only an authority can settle "${key}": it awaits their answer to: ${q}`]
}

function round(p: number): string {
  return String(Math.round(p * 100) / 100)
}

async function refineAnd(L: Loop, key: string): Promise<string[]> {
  const out: string[] = []
  const opts = stripOptions(await L.propose(key, named(fill(AND, {P: key}))), AND_LEAD)
  const [kept, dropped] = await L.judged(key, opts)
  const w = await L.write(key, 'and', kept)
  out.push(`The face proposed ${opts.length} condition(s); ${kept.length} passed both judges.` +
    (dropped.length ? ` Not written: ${dropped.map((d) => `"${d}"`).join(', ')}.` : '') +
    (w.matched.length ? ` Matched one already there: ${w.matched.map((d) => `"${d}"`).join(', ')}.` : ''))
  const gap = await gapLoop(L, key)
  out.push(...gap.lines)
  for (const c of [...w.new, ...gap.added]) {
    const [ck, cp] = await L.kind(c)
    if (ck === 'human') {
      const q = await L.awaitAuthority(c)
      out.push(`Only an authority can settle "${c}" (p ${round(cp)}): it awaits their answer to: ${q}`)
    } else if (ck === 'or') {
      out.push(`"${c}" needs alternatives (state:refine "${c}").`)
    }
  }
  if (gap.empty) return out
  out.push(gap.sufficient ? `Together they are sufficient for "${key}".`
    : `After ${GAP_ROUNDS} rounds the gap check still finds conditions they leave out: its refinement is incomplete.`)
  return out
}

/** The gap check, under the two judges: what the listed conditions leave out, judged, written, until
 * a round adds nothing (at most GAP_ROUNDS); it records the refinement. */
async function gapLoop(L: Loop, key: string): Promise<{added: string[]; sufficient: boolean; lines: string[]; empty?: boolean}> {
  const added: string[] = []
  const lines: string[] = []
  let sufficient = false
  for (let round = 1; round <= GAP_ROUNDS; round++) {
    const gaps = stripOptions(await L.propose(key, named(fill(GAP_PROPOSE, {P: key})), GAP_MAX), AND_LEAD)
    const [passing] = await L.judged(key, gaps)
    if (passing.length === 0) { sufficient = true; break }
    const more = await L.write(key, 'and', passing)
    if (more.new.length === 0) { sufficient = true; break }
    lines.push(`The gap check added ${more.new.map((d) => `"${d}"`).join(', ')}.`)
    added.push(...more.new)
  }
  if ((await L.premises())[key]?.children.length === 0) {
    // nothing passed: there is no refinement to call sufficient
    lines.push(`No condition passed both judges, so "${key}" has no refinement; nothing was recorded.`)
    return {added, sufficient: false, lines, empty: true}
  }
  await L.edit(key, {refinement: sufficient ? 'complete' : 'incomplete', refined_by: 'refine'})
  return {added, sufficient, lines}
}

async function refineOr(L: Loop, key: string): Promise<string[]> {
  const out: string[] = []
  const opts = stripOptions(await L.propose(key, named(fill(OR, {P: key}))), OR_LEAD)
  const w = await L.write(key, 'or', opts)
  out.push(`Wrote ${w.new.length} candidate(s) under "${key}"` + (w.matched.length ? `; ${w.matched.length} matched one already there.` : '.'))
  await L.edit(key, {refinement: 'complete', refined_by: 'refine'})
  const P = await L.premises()
  if (P[key].children.length < 2) return out
  out.push(...(await rank(L, key, true)))
  return out
}

/** A decision ranks the candidates: the top one is next to try, and its tests settle it. With
 * `awaitOnTie` (refine's meanings, where which meaning is meant is an authority's to say), no clear winner
 * makes the premise await an authority. */
export async function rank(L: Loop, key: string, awaitOnTie = false): Promise<string[]> {
  const probs = await L.weigh(key)
  const order = Object.keys(probs).sort((a, b) => probs[b] - probs[a])
  const out = [`Ranked: ${order.map((k) => `"${k}" (p ${round(probs[k])})`).join(', ')}.`]
  if (awaitOnTie && !clearWinner(probs)) {
    const q = await L.awaitAuthority(key)
    out.push(`No candidate is clearly ahead, so only an authority can settle which is meant: "${key}" awaits their answer to: ${q}`)
  }
  return out
}

async function refineTest(L: Loop, key: string, P: Record<string, Premise>): Promise<string[]> {
  const opts = await L.propose(key, fill(TEST, {P: key}), 1)
  if (opts.length === 0) throw new HwAPIError(503, `the face proposed no test for "${key}"; retry`)
  const raw = opts[0].description ?? opts[0].name
  const desc = stripLead(raw, TEST_LEAD)
  const {statement, reads} = readsOf(desc)
  const name = (desc !== raw && plainKey(statement)) || plainKey(opts[0].name)
  // a test already under it that says the same is not written again
  const tests = P[key].children.filter((c) => P[c]?.role === 'test')
  if (tests.length > 0) {
    const same = tests.find((t) => norm(t) === norm(statement) || norm(String(P[t].value ?? '')) === norm(statement))
    const hit = same ?? (await L.search(statement, key)).find(([k, s]) => tests.includes(k) && s >= SIMILAR_AT)?.[0]
    if (hit) {
      await L.edit(key, {refinement: 'complete', refined_by: 'refine'})
      return [`"${key}" is settled by one test: the face proposed "${name}", which matches the test already under it, "${hit}". Nothing was written twice.`]
    }
  }
  // its inputs: each "Reads:" name matched by meaning to a premise that is neither below nor above it
  const below = new Set(descendants(P, key).concat(key))
  const above = new Set(ancestors(P, key).concat(key))
  const ins: string[] = []
  const left: string[] = []
  for (const r of reads) {
    const exact = Object.keys(P).find((k) => norm(k) === norm(r))
    let hit = exact && ok(P, exact, below, above) ? exact : undefined
    if (!hit) hit = (await L.search(r)).find(([k, s]) => s >= SIMILAR_AT && ok(P, k, below, above))?.[0]
    if (hit && !ins.includes(hit)) ins.push(hit)
    else if (!hit) left.push(r)
  }
  let tk = name
  for (let i = 2; P[tk]; i++) tk = `${name} (${i})`
  await L.add({key: tk, value: desc, description: `the test of ${key}`, kind: 'test', and: key, ...(ins.length ? {reads: ins} : {})})
  await L.edit(key, {refinement: 'complete', refined_by: 'refine'})
  return [`"${key}" is settled by one test, "${tk}": ${desc}`,
    ins.length ? `It reads ${ins.map((x) => `"${x}"`).join(', ')}.` : 'It reads no premise of this state.',
    ...(left.length ? [`On its "Reads:" line, ${left.map((x) => `"${x}"`).join(', ')} match no premise of this state.`] : [])]
}

function ok(P: Record<string, Premise>, k: string, below: Set<string>, above: Set<string>): boolean {
  const p = P[k]
  return Boolean(p) && !below.has(k) && !above.has(k) && p.role !== 'goal' && p.role !== 'test'
}

function descendants(P: Record<string, Premise>, k: string): string[] {
  const out: string[] = []
  const todo = [...(P[k]?.children ?? [])]
  while (todo.length) {
    const x = todo.shift() as string
    if (!out.includes(x)) { out.push(x); todo.push(...(P[x]?.children ?? [])) }
  }
  return out
}

function ancestors(P: Record<string, Premise>, k: string): string[] {
  const out: string[] = []
  const todo = Object.keys(P).filter((x) => P[x].children.includes(k))
  while (todo.length) {
    const x = todo.shift() as string
    if (!out.includes(x)) { out.push(x); todo.push(...Object.keys(P).filter((y) => P[y].children.includes(x))) }
  }
  return out
}

/** The recheck: a rewritten goal. Each AND sub-goal checked against the new value; one it no longer needs
 * is cut (deleted when nothing else rests on it); then the gap check, which sets its refinement. */
async function recheck(L: Loop, key: string, P: Record<string, Premise>): Promise<string[]> {
  const out: string[] = []
  const now = String(P[key].value ?? '')
  // only what the agent wrote is cut: never a test, an authority's word or what they said, or a
  // sub-goal that has its own refinement
  const authority = (c: string) => isFact(P[c]) || AUTHORITY.has(String(P[c].origin)) || (P[c].messages ?? []).some((m) => AUTHORITY.has(m.author))
  const kids = P[key].children.filter((c) => P[c] && P[c].role !== 'test' && !authority(c) && P[c].children.length === 0)
  if (kids.length) {
    const still = await L.predicates(kids.map((c) => fill(RECHECK, {P: key, new: now, k: c, v: String(P[c].value ?? '')})), [key, ...kids])
    for (const [i, c] of kids.entries()) {
      if (1 - still[i] < AT) continue
      const shared = Object.values(P).some((p) => p.key !== key && (p.children.includes(c) || p.on.includes(c)))
      if (shared) {
        await L.edit(key, {message: `"${c}" may no longer be needed for "${key}" as it now reads (p ${round(1 - still[i])}); other premises rest on it, so it stays.`})
        out.push(`"${c}" may no longer be needed, but other premises rest on it, so it stays (noted).`)
      } else {
        await L.remove(c)
        out.push(`Cut "${c}": "${key}" no longer needs it as it now reads (p ${round(1 - still[i])}).`)
      }
    }
  }
  const gap = await gapLoop(L, key)
  out.push(...gap.lines)
  out.push(gap.sufficient ? `Its sub-goals make "${key}" true as it now reads: its refinement is complete again.`
    : `After ${GAP_ROUNDS} rounds the gap check still finds conditions they leave out: its refinement is incomplete.`)
  return out
}

// ---- state:refine -r ------------------------------------------------------------------------

/** state:refine -r : breadth first from `root`, down to `depth` levels below it. A
 * branch stops at a test, a fact or an await; on an OR premise only its next candidate
 * (the highest p not refuted) is refined. A premise already refined is not refined again: its
 * children are visited. `depth` Infinity: no limit. -> {refined, awaits, beyond: the premises the
 * depth limit left unrefined, when it stopped the walk before every branch ended}. */
export async function refineTree(L: Loop, root: string, depth: number, log: (line: string) => void = () => {})
  : Promise<{refined: string[]; awaits: string[]; beyond: string[]}> {
  const refined: string[] = []
  const beyond: string[] = []
  const awaits = new Set<string>()
  const seen = new Set<string>()
  let level: string[] = [root]
  for (let d = 0; level.length > 0; d++) {
    const next: string[] = []
    for (const key of level) {
      if (seen.has(key)) continue
      seen.add(key)
      let P = await L.premises()
      let n = P[key]
      if (!n || stops(n)) {
        if (n?.await) awaits.add(key)
        continue
      }
      const done = n.refinement === 'complete' && n.children.length > 0
      if (!done && d >= depth) {
        beyond.push(key)
        continue
      }
      if (!done) {
        log(`== ${key}`)
        for (const line of await refine(L, key)) log(line)
        refined.push(key)
        P = await L.premises()
        n = P[key]
      }
      if (!n) continue
      if (n.await) { awaits.add(key); continue }
      if (n.op === 'or') {
        const c = (n as Premise & {next_to_try?: string | null}).next_to_try
        if (c) next.push(c)
      } else if (n.op === 'and') {
        next.push(...n.children.filter((c) => P[c] && !stops(P[c])))
        for (const c of n.children) if (P[c]?.await) awaits.add(c)
      }
    }
    level = next
  }
  return {refined, awaits: [...awaits], beyond}
}

function stops(n: Premise): boolean {
  return n.role === 'test' || isFact(n) || Boolean(n.await)
}

/**
 * What a refine spent: how far the balance moved, and how many tokens of the
 * plan's allowance it used (`upstream_month` before and after; undefined on
 * Free, which has none). Calls the allowance covered move no dollars, so they
 * are named as covered rather than shown as "$0.0000 spent" (backend#2129).
 */
export function spentText(before: number | undefined, after: number | undefined,
  usedBefore?: number, usedAfter?: number): string {
  const covered = usedBefore !== undefined && usedAfter !== undefined ? Math.max(0, usedAfter - usedBefore) : 0
  const plan = `${tokens(covered)} tokens of your plan's allowance`
  if (before === undefined || after === undefined) return covered ? `covered by ${plan}` : 'spend unknown'
  const usd = before - after
  if (usd >= 0.00005) return covered ? `$${usd.toFixed(4)} spent, plus ${plan}` : `$${usd.toFixed(4)} spent`
  return covered ? `covered by ${plan}, no credit spent` : `$${usd.toFixed(4)} spent`
}
