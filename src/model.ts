/**
 * `model`: the one parameter that names what answers, on every endpoint.
 *
 * An UPSTREAM model is ours: a face, or a composite of faces, with a maestro
 * (`@you~alice:maestro-1`). A DOWNSTREAM model is the model that generates the
 * answer (`gpt-5.4`, `jev-latest`). The `/` reads like a fraction, the
 * upstream model over the downstream one:
 *
 *   @you~alice:maestro-1/choices            hwai maestro:choices (our model answers)
 *   @you~alice:maestro-1/gpt-5.4            chat, decide (a downstream model answers)
 *   @dana~alice:maestro-1/gpt-5.4       another account's face (the owner is always written)
 *   (@you~alice | @you~bob):maestro-1-fast      a composite
 *
 * The prefix is ours only when `:maestro-N` ends it before the first `/`.
 * Everything after that `/` is the downstream id, verbatim, so its own `/`,
 * `:` or `@` never matter (`google/gemma-4-31b-it`).
 *
 * The server checks the grammar and answers a 422 that shows the right form;
 * this only splits what it needs to route a request, and gives the hint a
 * person needs before anything is sent.
 */

import {withOwner} from './me.js'

/** The maestros, the default first. */
export const MAESTROS = ['maestro-1', 'maestro-1-fast'] as const
export const DEFAULT_MAESTRO = MAESTROS[0]

/** The decoder /v1/choices runs, named after the `/`: `@you~alice:maestro-1/choices`. */
export const CHOICES_DECODER = 'choices'

export interface ModelName {
  /** Our part, `@you~alice:maestro-1`, or undefined when there is none. */
  upstream?: string
  /** The face expression, `@you~alice` or `(@you~alice | @you~bob)`. */
  faces?: string
  maestro?: string
  /** The model after the first `/`, verbatim, or undefined. */
  downstream?: string
}

const MAESTRO_END = /:\s*(maestro-[^\s:/()@|&^~]*)\s*$/i

/** `model` taken apart, as far as the CLI needs it. Never throws: the server judges the grammar. */
export function parseModel(raw: string): ModelName {
  const s = raw.trim()
  const slash = s.indexOf('/')
  const prefix = slash >= 0 ? s.slice(0, slash) : s
  const m = MAESTRO_END.exec(prefix)
  if (!m || !/^[@(]/.test(prefix.trim())) return {downstream: s || undefined}
  const faces = prefix.slice(0, m.index).trim()
  return {
    upstream: `${faces}:${m[1]}`,
    faces,
    maestro: m[1],
    downstream: slash >= 0 ? s.slice(slash + 1).trim() || undefined : undefined,
  }
}

/** `alice` or `dana~alice` as a face in the grammar: `@you~alice`, `@dana~alice`. Anything already marked is left as it is. */
export function asFace(face: string): string {
  const f = face.trim()
  return /^[@(]/.test(f) ? f : `@${f}`
}

/**
 * What to say before sending a `model` that cannot be right, or undefined.
 * `needs` is what the command sends: the upstream model alone (choices), or
 * the upstream model over a downstream one (chat, decide).
 */
export function modelProblem(raw: string, needs: 'upstream' | 'both', example = 'gpt-5.4'): string | undefined {
  const s = raw.trim()
  if (!s) return 'Name the model: @<owner>~<face>:maestro-1' + (needs === 'both' ? `/<model>, e.g. @you~alice:maestro-1/${example}` : ', e.g. @you~alice:maestro-1')
  const p = parseModel(s)
  if (!p.upstream) {
    // The old forms, each with the new one.
    const at = s.indexOf('@')
    if (at > 0 && !s.startsWith('(')) {
      const face = s.slice(0, at)
      const down = s.slice(at + 1)
      return `face@model is gone: write ${withOwner(asFace(face.replace(':', '~')), '<you>')}:${DEFAULT_MAESTRO}${needs === 'both' ? `/${down}` : ''}`
    }
    if (/^[@(]/.test(s)) {
      const faces = s.split('/')[0].trim()
      const rest = s.includes('/') ? s.slice(s.indexOf('/') + 1) : needs === 'both' ? '<model>' : ''
      return `Name the maestro after the face: ${withOwner(faces, '<you>')}:${DEFAULT_MAESTRO}${rest ? `/${rest}` : ''}`
    }
    if (/^[a-z0-9][a-z0-9~:-]*$/i.test(s) && !/^maestro-/i.test(s) && needs === 'upstream') {
      const face = s.replace(':', '~')
      return `Write the face with its owner: ${asFace(face.includes('~') ? face : `<you>~${face}`)}:${DEFAULT_MAESTRO}`
    }
    if (needs === 'both' && /^[a-z0-9][a-z0-9-]*$/i.test(s)) {
      return `Add a face: @<owner>~<face>:${DEFAULT_MAESTRO}/${s}, or, if ${s} is your face, @<you>~${s}:${DEFAULT_MAESTRO}/<model>`
    }
    return `Add a face: @<owner>~<face>:${DEFAULT_MAESTRO}${needs === 'both' ? `/${s}` : ''}`
  }
  if (needs === 'upstream' && p.downstream && p.downstream.toLowerCase() !== CHOICES_DECODER) return `maestro:choices takes the ${CHOICES_DECODER} decoder after the maestro: ${p.upstream}/${CHOICES_DECODER}`
  if (needs === 'both' && !p.downstream) return `Name the model that answers after the maestro: ${p.upstream}/<model>, e.g. ${p.upstream}/${example}`
  return undefined
}

/** The maestro the --fast flag picks. */
export const FAST_MAESTRO = MAESTROS[1]

/**
 * The `model` the maestro:* commands send, from --face, --fast and the decoder.
 *
 * --face is the face alone (`@owner~face`, a composite), and the maestro and the
 * decoder are added here. A full model string (`@owner~face:maestro-1/<decoder>`)
 * in --face is sent as it is, so it must not also be given its parts.
 */
export function maestroModel(face: string, opts: {fast?: boolean; decoder?: string; needsDecoder: boolean}): {model?: string; problem?: string} {
  const raw = face.trim()
  if (!raw) return {problem: 'Name the face with its owner: --face @<owner>~<face>, your own faces too (hwai account:whoami gives your username).'}
  const p = parseModel(raw)
  if (p.upstream) {
    if (opts.fast) return {problem: `--face already names its maestro (${p.maestro}): drop --fast, or name the face alone.`}
    // The same decoder named twice is no conflict: take it (#2485). Two different ones are.
    const decoder = opts.decoder?.trim()
    const same = Boolean(p.downstream && decoder && p.downstream.toLowerCase() === decoder.toLowerCase())
    if (p.downstream && decoder && !same) {
      return {problem: `--face names the decoder ${p.downstream} and --decoder names ${decoder}: keep one. Drop --decoder, or name the face alone (--face ${p.faces}) with --decoder ${decoder}.`}
    }
    if (!opts.needsDecoder && p.downstream) return {problem: `This takes no decoder after the maestro: --face ${p.upstream}`}
    const model = decoder && !same ? `${p.upstream}/${decoder}` : raw
    if (opts.needsDecoder && !parseModel(model).downstream) return {problem: `Name the decoder: --decoder <model>, or --face ${p.upstream}/<model>.`}
    return {model}
  }
  if (raw.includes('/') || /:maestro/i.test(raw)) return {problem: `Write --face as the face alone (@you~alice, @owner~alice) or as @owner~face:${DEFAULT_MAESTRO}/<decoder>.`}
  const upstream = `${asFace(raw)}:${opts.fast ? FAST_MAESTRO : DEFAULT_MAESTRO}`
  if (!opts.needsDecoder) return {model: upstream}
  if (!opts.decoder?.trim()) return {problem: `Name the decoder: --decoder <model>, e.g. --decoder gpt-5.4.`}
  return {model: `${upstream}/${opts.decoder.trim()}`}
}
