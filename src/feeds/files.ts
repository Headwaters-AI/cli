/**
 * The Files feed: folders and files on this machine that the person chose (#2575). Each file is a
 * source named by its URI, `file://<host>/<absolute path>`, and a conversation of its own: its
 * paragraphs are its messages, each stamped with the first time it was seen, so a changed file sends
 * only its new paragraphs and a file that did not change is not read at all (its hash says so).
 *
 * What was seen is kept on this machine, in ~/.headwaters/files/<state>.json (mode 0600): each file's
 * hash and each paragraph's first-seen time. A pull writes it as pending under a new generation, and
 * the next read keeps it only if the feed's cursor reached that generation, so a pull that failed is
 * read again in full. Each changed file is returned as a version to report, which reopens the premises
 * that ref it (POST /v1/sources/report).
 */
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {HwClient} from '../client.js'
import {dropGrant, putGrant} from './sources.js'
import type {FeedChunk, FeedMessage, FeedType, ReadOptions, ReadResult} from './types.js'

/** this machine's name in a file URI */
export const host = () => os.hostname().replace(/\.local$/i, '').toLowerCase()

/** A path's URI: `file://<host>/<absolute path>`, each segment percent-encoded (a URI has no spaces). */
export function fileUri(p: string): string {
  const abs = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()))
  return `file://${host()}${abs.split(path.sep).map((s) => encodeURIComponent(s)).join('/')}`
}
/** The URI a folder grant covers: the folder's URI with a closing slash. */
export const folderUri = (p: string) => `${fileUri(p).replace(/\/$/, '')}/`

/** The chosen path a file:// URI sits under (the longest that holds it), or undefined. */
export function folderOf(uri: string, paths: string[]): string | undefined {
  return paths.filter((p) => uri === fileUri(p) || uri.startsWith(folderUri(p))).sort((a, b) => b.length - a.length)[0]
}

/** Paths as kept: absolute, with ~ expanded; each must exist and be a folder or a readable file. */
export function normalPaths(ps: string[]): string[] {
  return ps.map((p) => {
    const abs = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()))
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      throw new Error(`${p} does not exist on this machine.`)
    }
    if (!st.isDirectory() && !st.isFile()) throw new Error(`${p} is not a folder or a file.`)
    if (st.isFile() && !readable(abs)) throw new Error(`${p} is not a kind of file Files can read (text, Markdown, Word, RTF, HTML, OpenDocument, or PDF with pdftotext).`)
    return abs
  })
}
/** The prefix a path's grant covers: a folder's URI ends in a slash, a file's is the file's own. */
const grantPrefix = (abs: string) => (fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? folderUri(abs) : fileUri(abs))
/** Allow read on each path (a grant on its URI). */
export async function grantPaths(client: HwClient, paths: string[]): Promise<void> {
  for (const p of paths) await putGrant(client, grantPrefix(p), 'read')
}
/** Remove each path's grant. */
export async function ungrantPaths(client: HwClient, paths: string[]): Promise<void> {
  for (const p of paths) await dropGrant(client, grantPrefix(p))
}

/** A file's version: the SHA-256 of its bytes. */
export const hashOf = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const PLAIN = new Set(['.md', '.markdown', '.txt', '.text', '.org', '.rst', '.tex', '.csv'])
const TEXTUTIL = new Set(['.doc', '.docx', '.rtf', '.rtfd', '.html', '.htm', '.odt', '.webarchive'])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', '__pycache__', 'venv'])
/** at most this many files are read under one chosen path */
export const MAX_FILES = Number(process.env.HWAI_FILES_MAX || 2000)
/** text past this many characters of a file is left out */
const MAX_CHARS = 1_000_000

const readable = (f: string) => {
  const e = path.extname(f).toLowerCase()
  return PLAIN.has(e) || (process.platform === 'darwin' && TEXTUTIL.has(e)) || (e === '.pdf' && !!pdftotext())
}
const pdftotext = () => ['/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext', '/usr/bin/pdftotext'].find((p) => fs.existsSync(p))

/** A file's text, or undefined when it has none this machine can read. */
export function textOf(file: string): string | undefined {
  const e = path.extname(file).toLowerCase()
  let t: string
  if (PLAIN.has(e)) t = fs.readFileSync(file, 'utf8')
  else if (TEXTUTIL.has(e)) t = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], {encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore']})
  else if (e === '.pdf' && pdftotext()) t = execFileSync(pdftotext()!, ['-q', '-enc', 'UTF-8', file, '-'], {encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore']})
  else return undefined
  return t.slice(0, MAX_CHARS)
}

/** The paragraphs of a text: split at blank lines, the short ones joined to the next so none is a stray heading. */
export function paragraphs(text: string): string[] {
  const parts = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  const out: string[] = []
  let carry = ''
  for (const p of parts) {
    const t = carry ? `${carry}\n${p}` : p
    if (t.length < 80) carry = t
    else {
      out.push(t)
      carry = ''
    }
  }
  if (carry) out.push(carry)
  return out
}

/** Every readable file at or under a chosen path, sorted, at most MAX_FILES; and how many were past it. */
export function filesUnder(p: string): {files: string[]; over: number} {
  const root = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()))
  const files: string[] = []
  let over = 0
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(d, {withFileTypes: true})
    } catch {
      return
    }
    for (const x of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (x.name.startsWith('.')) continue
      const f = path.join(d, x.name)
      if (x.isDirectory()) {
        if (!SKIP_DIRS.has(x.name) && depth < 12) walk(f, depth + 1)
      } else if (x.isFile() && readable(f)) {
        if (files.length < MAX_FILES) files.push(f)
        else over++
      }
    }
  }
  let st: fs.Stats | undefined
  try {
    st = fs.statSync(root)
  } catch {
    return {files, over}
  }
  if (st.isDirectory()) walk(root, 0)
  else if (st.isFile() && readable(root)) files.push(root)
  return {files, over}
}

/** What was seen of one file: its hash, and each paragraph's first-seen time by the paragraph's own hash. */
interface Seen {hash: string; paras: Record<string, string>}
interface Manifest {generation: number; files: Record<string, Seen>}
// read each time, so a test's HOME is honoured
const dir = () => path.join(os.homedir(), '.headwaters', 'files')
const manifestPath = (key: string, pending = false) => path.join(dir(), `${key.replace(/[^\w.-]/g, '_')}${pending ? '.pending' : ''}.json`)
function load(file: string): Manifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest
  } catch {
    return undefined
  }
}
function save(file: string, m: Manifest) {
  fs.mkdirSync(dir(), {recursive: true, mode: 0o700})
  fs.writeFileSync(file, JSON.stringify(m), {mode: 0o600})
  fs.chmodSync(file, 0o600)
}

/** The manifest the feed's cursor says was reached: a pending one whose generation the cursor holds is kept. */
function current(key: string, generation: number): Manifest {
  const done = load(manifestPath(key))
  const pending = load(manifestPath(key, true))
  if (pending && pending.generation === generation) {
    save(manifestPath(key), pending)
    fs.rmSync(manifestPath(key, true), {force: true})
    return pending
  }
  if (pending) fs.rmSync(manifestPath(key, true), {force: true})
  return done && done.generation <= generation ? done : {generation, files: {}}
}

const paraHash = (p: string) => createHash('sha256').update(p).digest('hex').slice(0, 16)

/** Read the chosen paths: each changed file's new paragraphs, and its version to report. */
export async function readFiles(opts: ReadOptions): Promise<ReadResult> {
  const paths = opts.paths ?? []
  const key = opts.key ?? 'files'
  const generation = opts.cursor.position ?? 0
  const was = current(key, generation)
  const now = new Date().toISOString()
  const next: Manifest = {generation: generation + 1, files: {}}
  const chunks: FeedChunk[] = []
  const versions: Array<{uri: string; version: string}> = []
  let files = 0
  let changed = 0
  let unreadable = 0
  let over = 0
  const seenFiles = new Set<string>()
  for (const p of paths) {
    const found = filesUnder(p)
    over += found.over
    for (const f of found.files) {
      if (seenFiles.has(f)) continue
      seenFiles.add(f)
      const uri = fileUri(f)
      if (opts.exclude.some((x) => f.toLowerCase().includes(x))) continue
      files++
      let hash: string
      try {
        hash = hashOf(f)
      } catch {
        unreadable++
        continue
      }
      const old = was.files[uri]
      if (old && old.hash === hash) {
        next.files[uri] = old
        continue
      }
      let text: string | undefined
      try {
        text = textOf(f)
      } catch {
        text = undefined
      }
      if (text === undefined) {
        unreadable++
        continue
      }
      changed++
      versions.push({uri, version: hash})
      const mtime = fs.statSync(f).mtime.toISOString()
      // a short key the sorting repeats exactly (it drops a "files:" prefix); the file's URI goes with it
      const key = `file-${createHash('sha256').update(uri).digest('hex').slice(0, 12)}`
      const paras: Record<string, string> = {}
      const messages: FeedMessage[] = []
      for (const para of paragraphs(text)) {
        const h = paraHash(para)
        if (paras[h]) continue
        // a paragraph already seen keeps its time, so the series sends only what is new; a new one is dated by the
        // file's change (never by the clock, so a plan and its apply read the same)
        paras[h] = old?.paras[h] ?? mtime
        // only what is new: a paragraph sent before is never sorted, compiled or cited again
        if (!old?.paras[h]) messages.push({id: `${key}.${h.slice(0, 8)}`, at: paras[h]!, self: true, who: opts.self, text: para})
      }
      next.files[uri] = {hash, paras}
      if (messages.length) {
        chunks.push({feed: 'files', key, uri, title: path.basename(f), medium: 'other', solo: true,
          messages: messages.sort((a, b) => a.at.localeCompare(b.at))})
      }
    }
  }
  save(manifestPath(key, true), next)
  return {chunks, next: {position: next.generation, imported_through: now}, versions,
    counts: {read: chunks.reduce((n, c) => n + c.messages.length, 0), mine: chunks.reduce((n, c) => n + c.messages.length, 0), files, changed, unreadable, ...(over ? {over_limit: over} : {})}}
}

export const files: FeedType = {
  id: 'files',
  title: 'Files',
  from: 'folders and files on this machine that you choose',
  medium: 'other',
  takesPaths: true,
  problem: () => undefined,
  read: readFiles,
}

/**
 * A premise's refs from --ref: each a URI as given, or a path on this machine, which becomes its file:// URI at
 * the hash of its bytes now (a folder: the hash of its files' URIs and hashes). A URI that is not a file is kept
 * at version `seen`, until a sync reports its real one. `none` clears them.
 */
export function refsOf(raw: string[] | undefined): Array<{uri: string; version: string}> | null | undefined {
  if (!raw?.length) return undefined
  if (raw.length === 1 && raw[0] === 'none') return null
  return raw.map((r) => {
    // a file:// URI of this machine is read as its path, so it is hashed now like one
    const here = `file://${host()}/`
    const local = r.startsWith(here) ? `/${r.slice(here.length).split('/').map((x) => decodeURIComponent(x)).join('/')}` : undefined
    if (!local && /^[a-z][a-z0-9+.-]*:\/\//.test(r)) return {uri: r, version: 'seen'}
    const abs = local ?? path.resolve(r.replace(/^~(?=$|\/)/, os.homedir()))
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      throw new Error(`--ref ${r}: no such file or folder here (give a URI for a source elsewhere)`)
    }
    if (st.isFile()) return {uri: fileUri(abs), version: hashOf(abs)}
    const h = createHash('sha256')
    for (const f of filesUnder(abs).files) h.update(`${fileUri(f)} ${hashOf(f)}\n`)
    return {uri: folderUri(abs), version: h.digest('hex')}
  })
}
