/**
 * Headwaters Local: the signed-in Headwaters app, run on this computer. hwai
 * installs it from the Local repo's releases, starts it and stops it.
 *
 * It is kept in ~/.headwaters/local/<version>/. A release is a folder that runs
 * with Node alone, and it is checked against the checksum published beside it.
 * Local itself makes the links that open it (`bin/link.mjs`): each works once,
 * in the first browser that opens it, so hwai only passes them on.
 */
import {execFile, spawn} from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LOCAL_DIR = path.join(os.homedir(), '.headwaters', 'local')
const RELEASES = 'https://api.github.com/repos/Headwaters-AI/local/releases/latest'
const LATEST = path.join(LOCAL_DIR, 'latest.json')
const DAY = 24 * 60 * 60_000
const TAG = /^v\d+\.\d+\.\d+$/

interface Release {tag: string; tarball: string; checksum: string}

/** The versions installed here, newest first. */
export function installed(): string[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(LOCAL_DIR).filter((n) => TAG.test(n) && fs.existsSync(path.join(LOCAL_DIR, n, 'bin', 'start.mjs')))
  } catch {
    return []
  }

  const parts = (t: string): number[] => t.slice(1).split('.').map(Number)
  return names.sort((a, b) => {
    const [x, y] = [parts(a), parts(b)]
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
  })
}

/** The newest release, asked for at most once a day unless `fresh`. */
export async function latest(fresh = false): Promise<Release> {
  if (!fresh) {
    try {
      const kept = JSON.parse(fs.readFileSync(LATEST, 'utf8')) as Release & {at: number}
      if (Date.now() - kept.at < DAY && TAG.test(kept.tag)) return kept
    } catch {
      // asked for below
    }
  }

  const res = await fetch(RELEASES, {headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'hwai'}})
  if (!res.ok) throw new Error(`The list of Headwaters Local releases did not load (${res.status}). Try again later.`)
  const body = await res.json() as {tag_name?: string; assets?: {name: string; browser_download_url: string}[]}
  const tag = body.tag_name ?? ''
  const asset = (name: string): string | undefined => body.assets?.find((a) => a.name === name)?.browser_download_url
  const name = `headwaters-local-${tag.slice(1)}.tar.gz`
  const tarball = asset(name)
  const checksum = asset(`${name}.sha256`)
  if (!TAG.test(tag) || !tarball || !checksum) throw new Error('The latest Headwaters Local release has no download for hwai yet. Try again later.')
  const release = {tag, tarball, checksum}
  fs.mkdirSync(LOCAL_DIR, {recursive: true})
  fs.writeFileSync(LATEST, JSON.stringify({...release, at: Date.now()}))
  return release
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, {headers: {'User-Agent': 'hwai'}, redirect: 'follow'})
  // a release just published can list its files a minute before they download
  if (!res.ok) throw new Error(res.status === 404 ? 'Headwaters Local is not ready to download yet. Try again in a minute.' : `Headwaters Local did not download (${res.status}). Try again.`)
  return Buffer.from(await res.arrayBuffer())
}

const run = (cmd: string, args: string[], cwd?: string): Promise<{code: number; out: string}> =>
  new Promise((ok) => {
    execFile(cmd, args, {cwd, timeout: 60_000, encoding: 'utf8'}, (err, stdout, stderr) => {
      const exit = (err as {code?: unknown} | null)?.code
      const code = err ? (typeof exit === 'number' ? exit : 1) : 0
      ok({code, out: `${stdout}${stderr}`})
    })
  })

/** Download, check and unpack a release. Returns its folder. */
export async function install(release: Release): Promise<string> {
  const into = path.join(LOCAL_DIR, release.tag)
  if (fs.existsSync(path.join(into, 'bin', 'start.mjs'))) return into
  const [tarball, sum] = await Promise.all([download(release.tarball), download(release.checksum)])
  const want = sum.toString('utf8').trim().split(/\s+/)[0]?.toLowerCase()
  const got = crypto.createHash('sha256').update(tarball).digest('hex')
  if (!want || want !== got) throw new Error('The Headwaters Local download does not match its checksum, so it was not installed. Try again.')

  fs.mkdirSync(LOCAL_DIR, {recursive: true})
  const work = fs.mkdtempSync(path.join(LOCAL_DIR, '.unpack-'))
  try {
    const file = path.join(work, 'local.tar.gz')
    fs.writeFileSync(file, tarball)
    const out = path.join(work, 'out')
    fs.mkdirSync(out)
    // the system's tar refuses paths that climb out of the folder
    const {code, out: said} = await run('tar', ['-xzf', file, '-C', out])
    if (code !== 0) throw new Error(`Headwaters Local did not unpack: ${said.trim().split('\n')[0]}`)
    const top = fs.readdirSync(out)
    const root = top.length === 1 && fs.statSync(path.join(out, top[0])).isDirectory() ? path.join(out, top[0]) : out
    if (!fs.existsSync(path.join(root, 'bin', 'start.mjs'))) throw new Error('The Headwaters Local download is not a version hwai can run. Update hwai.')
    fs.renameSync(root, into)
  } finally {
    fs.rmSync(work, {recursive: true, force: true})
  }

  return into
}

export type Link = {url: string} | {starting: true} | {stopped: true}

/** A fresh link into the Local running from `dir`, to `to`. */
export async function link(dir: string, to = '/dashboard'): Promise<Link> {
  if (!fs.existsSync(path.join(dir, 'bin', 'link.mjs'))) return {stopped: true}
  const {code, out} = await run(process.execPath, [path.join(dir, 'bin', 'link.mjs'), to], dir)
  if (code === 3) return {stopped: true}
  if (code === 4) return {starting: true}
  const url = out.match(/^LOCAL_URL (http:\/\/(?:localhost|127\.0\.0\.1):\d+\/\S*)$/m)?.[1]
  if (code !== 0 || !url) throw new Error(`Headwaters Local did not give a link: ${out.trim().split('\n').pop() ?? code}`)
  return {url}
}

/** The installed Local that is running, if one is. */
export async function runningDir(): Promise<string | undefined> {
  for (const v of installed()) {
    const dir = path.join(LOCAL_DIR, v)
    if (!fs.existsSync(path.join(dir, '.running'))) continue
    const got = await link(dir).catch(() => ({stopped: true}) as Link)
    if (!('stopped' in got)) return dir
  }

  return undefined
}

/** This hwai, for Local to sign in through: the same one, not whichever is first on the PATH. */
function hwaiBin(): string | undefined {
  const me = process.argv[1]
  try {
    if (me) fs.accessSync(me, fs.constants.X_OK)
    return me
  } catch {
    return undefined
  }
}

/** Start the Local in `dir` in the background, and wait for its first link. */
export async function start(dir: string, {port, to}: {port?: number; to?: string} = {}): Promise<string> {
  const log = fs.openSync(path.join(dir, 'local.log'), 'a', 0o600)
  const bin = hwaiBin()
  const child = spawn(process.execPath, [path.join(dir, 'bin', 'start.mjs')], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', log, log],
    env: {...process.env, NO_OPEN: '1', ...(port ? {PORT: String(port)} : {}), ...(bin ? {HWAI_BIN: bin} : {})},
  })
  let exited: number | null = null
  child.on('exit', (code) => {
    exited = code ?? 1
  })
  child.unref()
  fs.closeSync(log)

  const until = Date.now() + 90_000
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 700))
    if (exited !== null) throw new Error(`Headwaters Local stopped as it started. Its log is ${path.join(dir, 'local.log')}`)
    const got = await link(dir, to)
    if ('url' in got) return got.url
  }

  throw new Error(`Headwaters Local did not start in time. Its log is ${path.join(dir, 'local.log')}`)
}

/** Local's own port, or any free one where another program has it. */
async function freePort(): Promise<number> {
  const {hold} = await import('./login-page.js')
  const {port, servers} = await hold('localhost', (_req, res) => res.end(), 4747)
  await Promise.all(servers.map((s) => new Promise((done) => {
    s.close(done)
  })))
  return port
}

/** The folder a version was unpacked in, without its path. */
const versionOf = (dir: string): string => path.basename(dir)

/** Open Local: the one running, or else the newest version, installed first if need be. */
export async function open({port, update, say = () => {}}: {port?: number; update?: boolean; say?: (line: string) => void} = {}): Promise<{dir: string; url: string; version: string; started: boolean}> {
  // one already running is used as it is: restarting it would end any call in it
  const running = await runningDir()
  if (running) {
    const got = await link(running, '/dashboard')
    if ('url' in got) return {dir: running, url: got.url, version: versionOf(running), started: false}
  }

  const have = installed()
  let dir = have[0] && path.join(LOCAL_DIR, have[0])
  try {
    const release = await latest(update)
    if (!have.includes(release.tag)) say(`Installing Headwaters Local ${release.tag}...`)
    dir = await install(release)
  } catch (error) {
    // offline, or the download failed: run what is here
    if (!dir) throw error
    say(`${(error as Error).message} Opening ${versionOf(dir)} for now.`)
  }

  say('Starting Headwaters Local...')
  return {dir, url: await start(dir, {port: port ?? await freePort(), to: '/dashboard'}), version: versionOf(dir), started: true}
}

/** Close every Local started here. Returns how many were running. */
export async function stopAll(): Promise<number> {
  let closed = 0
  for (const v of installed()) {
    const dir = path.join(LOCAL_DIR, v)
    if (!fs.existsSync(path.join(dir, '.running'))) continue
    const {out} = await run(process.execPath, [path.join(dir, 'bin', 'stop.mjs')], dir)
    if (/is closed/i.test(out)) closed++
  }

  return closed
}
