/**
 * state:choices and state:decide: billed calls to /v1/choices and /v1/decisions. Each call names
 * the state as its `causal_state` ({id, keys}: the premises it is about and what relates to them),
 * and the server writes what the call produced into the state's log: the `choices` item for what
 * the face proposed and the `decision` item for what was decided. The loop writes the candidates
 * under the premise, and each candidate's p.
 *
 * Before a proposal is written, a near match elsewhere in the state goes to a yes or no check, "is
 * it the same condition?". That check is the loop's own bookkeeping: it is asked with the exact
 * text a model reads for those keys (GET /v1/states/{id}?format=input), and recorded with
 * `gate: true`, so a model that later reads the log is never shown it.
 *
 * Refining a goal into sub-goals is the agent's own job, guided by the skill: state:refine was
 * removed (backend#2477).
 */
import {HwAPIError, HwClient} from './client.js'
import {CONVERSATIONS_PATH} from './conversation.js'
import {itemPath} from './foreman.js'
import {seg} from './utils.js'
import {tokens} from './billing.js'
import type {CausalSpec} from './causal-state.js'

// ---- the texts ---------------------------------------------------

/** Appended to every question whose options become keys: a short name per
 * option, the full statement in its description. */
export const NAME_LINE = 'Name each option by what it is, in a few words (e.g. the dishes themselves), and put the full statement in its description.'
export function named(question: string): string {
  return `${question}\n${NAME_LINE}`
}

/** The ranking question state:decide asks of an OR premise's candidates. */
export function rankQuestion(key: string): string {
  return `Which candidate for "${key}", if it works, settles it on its own and is most likely to work?`
}

/** Is a proposal the same condition as a premise elsewhere in the state? */
export const SAME = 'Is "{a}" the same condition as "{b}"?'

export const AT = 0.5
/** No clear winner among the candidates: the top p below this, or a lead under CLEAR_MARGIN. */
export const CLEAR_P = 0.6
export const CLEAR_MARGIN = 0.2
/** The duplicate matcher's bar (choices.SIMILAR_AT), for a near match elsewhere in the state. */
export const SIMILAR_AT = 0.85
export const DECISION_MODEL = process.env.HEADWATERS_REFINE_DECISION_MODEL?.trim() || 'jev-latest'
export const CONDITION_MODEL = process.env.HEADWATERS_REFINE_CONDITION_MODEL?.trim() || 'clef'
const MAX_PREDICATES = 10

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

  /** /v1/decisions about `dependsOn`. A question that needs a real answer (which candidate to try
   * first) names the state as its `causal_state`: the server writes the `decision` item, and its id
   * is each answer's `decision_id`. A yes or no check (the same condition?) is the loop's own:
   * asked with the text a model reads for those keys and recorded here with `gate: true`. */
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

  /** The premises that best match `text`, by meaning: [[key, score]], best first. */
  async search(text: string, within?: string): Promise<Array<[string, number]>> {
    const params: Record<string, string> = {query: text, format: 'json'}
    if (within !== undefined) params.key = within
    const d = await this.send('GET', this.state('/items'), {params})
    return ((d.matches as Array<{key: string; score: number}>) ?? []).map((m) => [m.key, m.score])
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
    const {probs, decision} = await this.choiceAnswer('rank', rankQuestion(key),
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

// ---- ranking -------------------------------------------------------------------------------

/** A decision ranks the candidates: the top one is next to try, and its tests settle it. A
 * ranking says what to try first; it never rules a candidate out. */
export async function rank(L: Loop, key: string): Promise<string[]> {
  const probs = await L.weigh(key)
  const order = Object.keys(probs).sort((a, b) => probs[b] - probs[a])
  return [`Ranked: ${order.map((k) => `"${k}" (p ${round(probs[k])})`).join(', ')}.`]
}

function round(p: number): string {
  return String(Math.round(p * 100) / 100)
}

/**
 * What a run of billed calls spent: how far the balance moved, and how many tokens of the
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
