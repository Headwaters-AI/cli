/**
 * The state's heads-up display (#2091): a short, fixed-layout summary of a state's proof that
 * keeps an agent and the people it works for oriented over a long session. It is read from the proof as
 * `state:get --json` reads it (GET /v1/states/{id}/proof?format=json), and never shows the tree;
 * the detail is one `hwai state:get "<key>"` away.
 *
 * Everything here is pure, so scripts/check.mjs covers it without a network: the layout, the
 * toggle file, which tool calls are state writes, and the post-tool throttle.
 */
import fs from 'node:fs'
import path from 'node:path'
import {STATE_DIR} from './foreman.js'

/** One premise as the proof's JSON gives it (only the fields the HUD reads). */
export interface ProofPremise {
  /** The outline's number: only to find the premise the server's last line names. Never shown. */
  number: string
  key: string
  role?: string | null
  truth?: string | null
  p?: number | null
  await?: string | null
  await_from?: string | null
  tasked_to?: string | null
  next_to_try?: string | null
  children?: string[] | null
}

export interface Proof {
  premises?: ProofPremise[]
  summary?: string[]
}

/** The proof from the state's items as JSON (GET /v1/states/{id}/items?format=json): its premises, in
 * outline order, and its last line. Messages, decisions and choices are not part of it. */
export function proofOf(data: Record<string, unknown>): Proof {
  const items = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : []
  return {
    premises: items.filter((i) => i.type === 'premise') as unknown as ProofPremise[],
    summary: Array.isArray(data.summary) ? (data.summary as string[]) : undefined,
  }
}

export type HudMode = 'on' | 'off' | 'auto'
export const HUD_MODES: HudMode[] = ['on', 'off', 'auto']
export const HUD_FILE = 'hud'
export const HUD_COUNT_FILE = 'hud.count'
/** Inject after this many tool calls without one, whatever they were. */
export const HUD_EVERY = 15
const KEY_MAX = 32

/** A key cut to `max` characters, with an ellipsis when cut. */
export function cut(s: string, max = KEY_MAX): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + '…'
}

/** fs_QPSOHe8tyW... as fs_QPSO… */
export function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 7) + '…'
}

function isRoot(p: ProofPremise): boolean {
  return typeof p.number === 'string' && !p.number.includes('.')
}

/**
 * The goal the HUD is about. Pinned (`--goal`), when that key is a premise. Otherwise the open
 * root goal with children that was written last; then any open root goal, any root goal, any
 * root. "Written last": the proof's JSON has no timestamps, and lists premises in the order the
 * server first stored each key, so the last such root in that list is the newest.
 */
export function chooseRoot(premises: ProofPremise[], pinned?: string): ProofPremise | undefined {
  if (pinned) {
    const hit = premises.find((p) => p.key === pinned)
    if (hit) return hit
  }
  const roots = premises.filter(isRoot)
  const tiers = [
    roots.filter((r) => r.role === 'goal' && r.truth === 'open' && (r.children ?? []).length > 0),
    roots.filter((r) => r.role === 'goal' && r.truth === 'open'),
    roots.filter((r) => r.role === 'goal'),
    roots,
  ]
  for (const t of tiers) if (t.length > 0) return t[t.length - 1]
  return undefined
}

/** The premise and everything refined under it, each once. */
export function treeOf(premises: ProofPremise[], root: ProofPremise): ProofPremise[] {
  const byKey = new Map(premises.map((p) => [p.key, p]))
  const seen = new Set<string>()
  const out: ProofPremise[] = []
  const stack = [root.key]
  while (stack.length > 0) {
    const k = stack.pop() as string
    if (seen.has(k)) continue
    seen.add(k)
    const p = byKey.get(k)
    if (!p) continue
    out.push(p)
    for (const c of [...(p.children ?? [])].reverse()) stack.push(c)
  }
  return out
}

/** A truth as the HUD says it: proved is verified. */
function truthWord(t: string | null | undefined): string {
  return t === 'proved' ? 'verified' : (t ?? 'open')
}

/** A premise as the HUD names it: its key, quoted and cut. */
function named(p: ProofPremise): string {
  return `"${cut(p.key)}"`
}

/** The server's last line for this root: "7 Open. ..." when there are several goals, the bare line when one. */
export function rootSummary(proof: Proof, root: ProofPremise): string | undefined {
  const lines = (proof.summary ?? []).filter(Boolean)
  const mine = lines.find((l) => l.startsWith(root.number + ' '))
  if (mine) return mine.slice(root.number.length + 1)
  const goals = (proof.premises ?? []).filter((p) => isRoot(p) && p.role === 'goal')
  if (goals.length <= 1 && lines[0] && /^(Open|Verified|Proved|Refuted)\b/.test(lines[0])) return lines[0]
  return undefined
}

/** The first item of a list the server joined with ", " and " and ", outside quotes. */
export function firstItem(list: string): string {
  let q = false
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '"') q = !q
    if (!q && (list.startsWith(', ', i) || list.startsWith(' and ', i))) return list.slice(0, i)
  }
  return list
}

/** What the last line's "Verified when" asks first, as a step: {verb: "refine", ref: "7.2"},
 * {verb: "test", ref: "1.4", on: "1.2.1"}. The refs are the server's; the HUD shows keys. Refining
 * is the agent's own job (backend#2477): "you refine [[X]] (add its sub-goals or candidates)" is
 * {verb: "refine", ref: "[[X]]", yourself: true}. */
export function stepOf(item: string): {verb: string; ref: string; on?: string; yourself?: boolean} | undefined {
  const mine = /^you refine (\[\[.+?\]\]|"[^"]*"|\S+) \(add its sub-goals or candidates\)$/.exec(item.trim())
  if (mine) return {verb: 'refine', ref: mine[1], yourself: true}
  const m = /^(\[\[.+?\]\]|\S+|"[^"]*") (is refined or tested|is refined|is stated|passes on (.+)|passes|waits on .+|is answered by .+)$/.exec(item.trim())
  if (!m) return undefined
  const ref = m[1]
  const what = m[2]
  if (what.startsWith('waits on') || what.startsWith('is answered by')) return undefined
  if (what === 'is refined') return {verb: 'refine', ref}
  if (what === 'is refined or tested') return {verb: 'refine or test', ref}
  if (what === 'is stated') return {verb: 'state', ref}
  if (what === 'passes') return {verb: 'run test', ref}
  return {verb: 'test', ref, on: m[3]}
}

export interface Next {
  text: string
  premise?: ProofPremise
}

/**
 * The next step for the root, from the server's last line: the candidate it names to try, else
 * the first thing "Verified when" asks that is not a wait. None when the goal is verified or
 * refuted, or when everything waits. Premises are named by key, never by number.
 */
export function nextStep(proof: Proof, root: ProofPremise): Next {
  const premises = proof.premises ?? []
  const byRef = (ref: string) => premises.find((p) => p.number === ref) ??
    premises.find((p) => `"${p.key}"` === ref || `[[${p.key}]]` === ref)
  const shown = (ref: string) => {
    const p = byRef(ref)
    return p ? named(p) : ref
  }
  if (root.truth === 'proved') return {text: 'none, verified'}
  if (root.truth === 'refuted') return {text: 'none, refuted'}
  const line = rootSummary(proof, root) ?? ''
  const tryNext = /Next to try: (.+?)\.(?: (?:Verified|Proved) when|$)/.exec(line)?.[1]
  if (tryNext) {
    const first = firstItem(tryNext)
    const ref = /^(\S+|"[^"]*")/.exec(first)?.[1] ?? first
    const p = byRef(ref)
    if (p) return {text: `try ${named(p)}${typeof p.p === 'number' ? ` (p ${p.p.toFixed(2)})` : ''}`, premise: p}
  }
  const when = /(?:Verified|Proved) when (.+)\.$/.exec(line)?.[1]
  if (when) {
    let rest = when
    while (rest) {
      const item = firstItem(rest)
      const s = stepOf(item)
      if (s) {
        return {text: `${s.verb} ${shown(s.ref)}${s.yourself ? ' yourself (add what it needs)' : ''}${s.on ? ` on ${shown(s.on)}` : ''}`,
          premise: byRef(s.ref)}
      }
      rest = rest.slice(item.length).replace(/^(, | and )/, '')
    }
    return {text: 'none, everything waits'}
  }
  return {text: 'none'}
}

function list(items: string[], max = 2): string {
  return items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} +${items.length - max}`
}

/** What is waiting, and on whom: 'an authority on "the venue"', 'environment on "the menu"',
 * 'test "each dish" on "the menu"'. */
export function waiting(premises: ProofPremise[], all: ProofPremise[] = premises): string[] {
  const out: string[] = []
  for (const p of premises) {
    if (!p.await || p.await === 'none' || p.truth !== 'open') continue
    // a day still to come: there is nothing to do about it yet
    if (p.await_from && Date.parse(p.await_from) > Date.now()) {
      out.push(`${p.await_from.slice(0, 10)} on ${named(p)}`)
    } else if (p.await === 'human' || p.await === 'authority') {
      out.push(`an authority on ${named(p)}`)
    } else if (p.await === 'environment') {
      out.push(`environment on ${named(p)}`)
    } else {
      out.push(`test "${cut(p.await, 16)}" on ${named(p)}`)
    }
  }
  return out
}

/** The tasks: with `author`, only theirs ('you hold: "the menu"'); without, every one
 * ('held: "the menu" builder-A'). */
export function tasks(premises: ProofPremise[], author?: string): string | undefined {
  const held = premises.filter((p) => p.tasked_to)
  if (author) {
    const mine = held.filter((p) => p.tasked_to === author).map(named)
    return `you hold: ${mine.length > 0 ? list(mine, 3) : 'nothing'}`
  }
  if (held.length === 0) return undefined
  return `held: ${list(held.map((p) => `${named(p)} ${cut(p.tasked_to as string, 16)}`))}`
}

/**
 * The HUD: three lines, fixed layout, about 60 to 120 tokens whatever the size of the state. It is
 * about one root goal (see chooseRoot); its status is the server's truth for that root, its count
 * the root's own tree, and its next step the server's last line for that root.
 */
export function hudLines(proof: Proof, id: string, author?: string, goal?: string): string[] {
  const premises = proof.premises ?? []
  if (premises.length === 0) {
    return [`HUD · ${shortId(id)} · empty`, 'next: add the goal: hwai state:add "<goal>" "<what it is>" --kind goal']
  }
  const root = chooseRoot(premises, goal) as ProofPremise
  const others = premises.filter(isRoot).filter((r) => r.key !== root.key).length
  const tree = treeOf(premises, root)
  const verified = tree.filter((p) => p.truth === 'proved').length
  const head = `HUD · ${shortId(id)} · ${named(root)}${others > 0 ? ` +${others} other root${others === 1 ? '' : 's'}` : ''}` +
    ` · ${truthWord(root.truth)} · ${verified}/${tree.length} verified`

  const next = nextStep(proof, root)
  const parts = [`next: ${next.text}`]
  const w = waiting(tree, premises)
  if (w.length > 0) parts.push(`waiting: ${list(w)}`)
  const c = tasks(premises, author)
  if (c) parts.push(c)

  return [head, parts.join(' · '), `drill: hwai state:get "${(next.premise ?? root).key}"`]
}

/** One line for a status bar: the HUD's first two lines, shorter. */
export function hudStatusLine(proof: Proof, id: string, author?: string, width?: number, goal?: string): string {
  const [head, second] = hudLines(proof, id, author, goal)
  const line = `${head.replace(/^HUD · /, '')} · ${second}`
  return width && width > 10 ? cut(line, width) : line
}

// ---- the toggle and the pinned goal -------------------------------------------------------------

export interface HudSettings {
  mode: HudMode
  goal?: string
  /** Whether the stop hook prints the state's last line. Off unless asked for: harnesses frame a
   *  stop hook's message as an alert ("Stop says: ..."), which reads as alarming. */
  stop?: boolean
}

/** .headwaters/hud: the mode on its first line, then `goal: <key>` when a goal is pinned. */
export function parseHud(text: string): HudSettings {
  const lines = text.split('\n').map((l) => l.trim())
  const mode = (HUD_MODES as string[]).includes(lines[0]) ? lines[0] as HudMode : 'auto'
  const g = lines.find((l) => l.startsWith('goal: '))?.slice(6).trim()
  const stop = lines.includes('stop: on')
  return {mode, ...(g ? {goal: g} : {}), ...(stop ? {stop} : {})}
}

export function formatHud(s: HudSettings): string {
  return s.mode + '\n' + (s.goal ? `goal: ${s.goal}\n` : '') + (s.stop ? 'stop: on\n' : '')
}

/** The nearest .headwaters/hud from `from` up; auto and no goal when there is none. */
export function readHud(from: string): HudSettings & {file?: string} {
  let dir = path.resolve(from)
  for (;;) {
    const file = path.join(dir, STATE_DIR, HUD_FILE)
    try {
      return {...parseHud(fs.readFileSync(file, 'utf8')), file}
    } catch {
      // not here
    }
    const up = path.dirname(dir)
    if (up === dir) return {mode: 'auto'}
    dir = up
  }
}

export function readHudMode(from: string): HudMode {
  return readHud(from).mode
}

/** Whether a hook shows the HUD: off never, on always, auto when there is a state. */
export function hudShows(mode: HudMode, hasState: boolean): boolean {
  return mode === 'on' || (mode === 'auto' && hasState)
}

// ---- the post-tool throttle -------------------------------------------------------------------

const WRITE = /\bhwai\s+state:(add|edit|delete|choices|decide|task)\b/

/** Whether a hook event's tool call was an `hwai state:` write (Claude Code and Codex both name it Bash). */
export function isStateWrite(event: Record<string, unknown>): boolean {
  const input = event.tool_input as Record<string, unknown> | string | undefined
  if (input === undefined || input === null) return false
  let cmd: unknown = typeof input === 'string' ? input : input.command ?? input.cmd
  if (Array.isArray(cmd)) cmd = cmd.join(' ')
  return typeof cmd === 'string' && WRITE.test(cmd)
}

/** Who the counter is for: the session, and the subagent when the call is a subagent's. */
export function throttleKey(event: Record<string, unknown>): string {
  const s = typeof event.session_id === 'string' && event.session_id ? event.session_id : 'none'
  return typeof event.agent_id === 'string' && event.agent_id ? `${s}:${event.agent_id}` : s
}

/**
 * One post-tool event against the counters: inject after a state write, or once HUD_EVERY calls
 * have gone by since the last injection. Returns whether to inject and the counters to keep.
 */
export function throttleStep(counts: Record<string, number>, key: string, write: boolean, every = HUD_EVERY
): {inject: boolean; counts: Record<string, number>} {
  const n = (counts[key] ?? 0) + 1
  const inject = write || n >= every
  const next = {...counts}
  delete next[key]
  next[key] = inject ? 0 : n
  // keep the most recent sessions only
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete next[k]
  return {inject, counts: next}
}

/** The hook output that adds `text` to the model's context (Claude Code and Codex take the same shape). */
export function contextOutput(hookEventName: string, text: string): string {
  return JSON.stringify({hookSpecificOutput: {hookEventName, additionalContext: text}})
}
