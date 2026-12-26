/**
 * What each step blocked on a person would set free, read from a state's own AND/OR logic
 * (faces-backend-shared#2825). Arithmetic over one read of the state: no model, nothing written.
 *
 * The steps a premise still needs are its cheapest open proof: an AND needs all its parts, an OR its
 * cheapest one (the one asking least of a person, then the shortest).
 */
import {GOAL as FEEDS_GOAL} from './feeds/ledger.js'

type Need = string | {and: Need[]} | {or: Need[]}
export interface StateItem {
  type?: string; key: string; number?: string | null; parent?: string | null; role?: string | null; purpose?: boolean
  truth?: string; status?: string; op?: string | null; needs?: unknown; children?: string[]; on?: string[]
  await?: string | null; await_from?: string | null; updated_at?: string | null
}
export interface GoalLeft {key: string; steps_left: number; asks_left: number}
export interface Ask {
  key: string; number: string | null
  /** what it counts for: 3 points for each step that reads it, 1 for each step it leaves to agents or makes true, and its share of what each goal needs from a person */
  score: number
  /** the goals it serves: the steps the goal still needs, how many wait on a person, and whether it can be reached without this one */
  goals: Array<GoalLeft & {other_way: boolean}>
  /** what becomes true with it */
  closes: string[]
  /** the largest part of the state that needs nothing more from a person once it is settled, and the steps agents can then do there */
  hands_over: {key: string; steps: number} | null
  /** open steps that read it, so cannot be done well before it */
  frees: string[]
  since: string | null
}
export interface Leverage {purpose: string | null; goals: GoalLeft[]; asks: Ask[]}

const isNeed = (x: unknown): x is Need => typeof x === 'string' || (!!x && typeof x === 'object' && (Array.isArray((x as {and?: unknown}).and) || Array.isArray((x as {or?: unknown}).or)))

export function leverage(items: StateItem[], me?: string, now = Date.now()): Leverage {
  const all = items.filter((x) => (x.type ?? 'premise') === 'premise' && x.status !== 'proposed')
  const under = all.find((x) => x.key === FEEDS_GOAL)?.number
  const P = new Map(all.filter((x) => x.key !== FEEDS_GOAL && !(under && x.number?.startsWith(`${under}.`))).map((x) => [x.key, x]))
  const need = new Map<string, Need | null>()
  for (const x of P.values()) {
    const kids = (x.children ?? []).filter((k) => P.has(k))
    need.set(x.key, isNeed(x.needs) ? x.needs : kids.length ? (x.op === 'or' ? {or: kids} : {and: kids}) : null)
  }
  const named = (n: Need | null): string[] => n === null ? [] : typeof n === 'string' ? [n] : ('and' in n ? n.and : n.or).flatMap(named)
  const proved = (k: string) => P.get(k)?.truth === 'proved'
  const person = (x: StateItem) => !!x.await && (x.await === 'authority' || x.await === 'human' || (!!me && x.await.toLowerCase() === `@${me.toLowerCase()}`))
    && !(x.await_from && Date.parse(x.await_from) > now)
  const asks = [...P.values()].filter((x) => !proved(x.key) && x.truth !== 'refuted' && person(x))
  const isAsk = new Set(asks.map((x) => x.key))

  // the open steps a premise still needs, or null when it cannot be reached; `without` takes one step as out of reach
  const cheapest = (root: string, without?: string): Set<string> | null => {
    const seen = new Map<string, Set<string> | null>()
    const cost = (s: Set<string>): [number, number] => [[...s].filter((k) => isAsk.has(k)).length, s.size]
    const of = (k: string): Set<string> | null => {
      if (seen.has(k)) return seen.get(k)!
      seen.set(k, null)                                      // a loop is no way to reach it
      const x = P.get(k)
      let r: Set<string> | null
      if (!x || proved(k)) r = new Set()
      else if (k === without || x.truth === 'refuted') r = null
      else {
        const n = need.get(k) ?? null
        r = n === null ? new Set([k]) : go(n)
        // what waits on a person itself, or stays open with all its parts true, is a step too
        if (r && n !== null && (r.size === 0 || isAsk.has(k))) r = new Set([...r, k])
      }
      seen.set(k, r)
      return r
    }
    const go = (n: Need): Set<string> | null => {
      if (typeof n === 'string') return of(n)
      if ('and' in n) {
        const sum = new Set<string>()
        for (const y of n.and) { const s = go(y); if (!s) return null; for (const k of s) sum.add(k) }
        return sum
      }
      let best: Set<string> | null = null
      for (const y of n.or) {
        const s = go(y); if (!s) continue
        if (!best) { best = s; continue }
        const [a, b] = [cost(s), cost(best)]
        if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) best = s
      }
      return best
    }
    return of(root)
  }
  // what holds each premise, all the way up
  const above = new Map<string, Set<string>>()
  for (const [k, n] of need) for (const c of named(n)) { if (!above.has(c)) above.set(c, new Set()); above.get(c)!.add(k) }
  const holders = (k: string): string[] => {
    const out = new Set<string>(), todo = [...(above.get(k) ?? [])]
    while (todo.length) { const x = todo.pop()!; if (out.has(x) || x === k) continue; out.add(x); todo.push(...(above.get(x) ?? [])) }
    return [...out]
  }
  const purpose = [...P.values()].find((x) => x.purpose)?.key ?? null
  // the goals: the purpose's own parts, or every goal at the top of a state without one
  const tops = [...P.values()].filter((x) => purpose ? x.parent === purpose : x.role === 'goal' && !x.parent)
  const left = (s: Set<string> | null) => ({steps_left: s?.size ?? 0, asks_left: s ? [...s].filter((k) => isAsk.has(k)).length : 0})
  const goals = tops.map((x) => ({key: x.key, ...left(cheapest(x.key))}))
  const topKeys = new Set(tops.map((x) => x.key))
  const readers = (k: string) => [...P.values()].filter((x) => (x.on ?? []).includes(k) && !proved(x.key) && x.truth !== 'refuted' && !isAsk.has(x.key)).map((x) => x.key)

  const out = asks.map((x): Ask => {
    const up = holders(x.key), mine = [...up, x.key].filter((k) => topKeys.has(k))
    const closes: string[] = []
    let hands: Ask['hands_over'] = null
    for (const k of up) {
      const s = cheapest(k)
      if (!s?.has(x.key)) continue
      if (s.size === 1) { closes.push(k); continue }
      const rest = [...s].filter((y) => y !== x.key)
      if (rest.some((y) => isAsk.has(y))) continue           // it needs a person for something else too
      const steps = rest.filter((y) => !P.get(y)?.await).length
      if (steps && (!hands || steps > hands.steps)) hands = {key: k, steps}
    }
    const gs = mine.map((k) => ({key: k, ...left(cheapest(k)), other_way: k !== x.key && cheapest(k, x.key) !== null}))
    const frees = readers(x.key)
    // the last thing a goal needs from the person counts 1 for it, one of four a quarter
    const share = gs.reduce((n, y) => n + (y.asks_left && cheapest(y.key)?.has(x.key) ? 1 / y.asks_left : 0), 0)
    const raw = 3 * frees.length + (hands?.steps ?? 0) + closes.length + share
    // a step its goals can be reached without counts for a quarter
    const score = Math.round(raw * (gs.length && gs.every((y) => y.other_way) ? 0.25 : 1) * 100) / 100
    return {key: x.key, number: x.number ?? null, score, goals: gs, closes, hands_over: hands, frees, since: x.updated_at ?? null}
  })
  // the same score: what has waited longest
  out.sort((a, b) => b.score - a.score || (a.since ?? '').localeCompare(b.since ?? ''))
  return {purpose, goals, asks: out}
}
