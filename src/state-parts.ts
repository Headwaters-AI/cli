/** A state read by its parts (GET /v1/states/{id}), as lines a person reads. */

const WORD: Record<string, string> = {verified: '[x]', refuted: '[-]', open: '[ ]'}

function shown(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v)
}

export function partLines(data: Record<string, unknown>): string[] {
  const out: string[] = []
  const input = data.input as {text?: string; messages?: unknown; frame?: unknown; log_dropped?: number | null} | undefined
  if (input) {
    if (typeof input.text === 'string') out.push(input.text)
    else out.push(JSON.stringify({messages: input.messages, frame: input.frame}, null, 2))
    if (typeof input.log_dropped === 'number') out.push('', `${input.log_dropped} log entries left out to fit.`)
    return out
  }
  const graph = data.graph as {premises?: Array<Record<string, unknown>>; not_shown?: number; matches?: Array<{key: string; score: number}>} | undefined
  if (graph) {
    const ps = graph.premises ?? []
    out.push(`${ps.length} premise(s)${graph.not_shown ? `, ${graph.not_shown} not shown` : ''}:`)
    for (const p of ps) {
      out.push(`${WORD[String(p.status)] ?? '[ ]'} ${JSON.stringify(p.key)} (${String(p.kind ?? 'condition')}): ${shown(p.value)}`)
      if (p.needs) out.push(`      needs: ${shown(p.needs)}`)
      const ctx = p.context as unknown[] | undefined
      if (ctx?.length) out.push(`      context: ${ctx.map(shown).join('; ')}`)
    }
    if (graph.matches?.length) out.push('', `Closest: ${graph.matches.map((m) => `${JSON.stringify(m.key)} (${m.score})`).join(', ')}`)
  }
  const log = data.log as {data?: Array<Record<string, unknown>>; has_more?: boolean; last_id?: string} | undefined
  if (log) {
    if (out.length) out.push('')
    for (const e of log.data ?? []) {
      const raw = e.content ?? e.text ?? e.question ?? e.name ?? e.arguments ?? e.output ?? ''
      const body = Array.isArray(raw) ? raw.map((x) => (x as {text?: string}).text ?? JSON.stringify(x)).join(' ') : raw
      out.push(`${String(e.id ?? '')}  ${String(e.type ?? '')}  ${String(e.author ?? '')}  ${shown(body).slice(0, 120)}`)
    }
    if (log.has_more && log.last_id) out.push(`More: --after ${log.last_id}`)
  }
  const syn = data.synopsis as Record<string, unknown> | undefined
  if (syn) {
    if (out.length) out.push('')
    out.push('Synopsis:', JSON.stringify(syn, null, 2))
  }
  if (typeof data.summary === 'string' && data.summary) out.push('', data.summary)
  return out
}
