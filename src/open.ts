import {spawn} from 'node:child_process'

/** Open a link already checked by browserUrl. Never through a shell: on Windows
 * `cmd /c start` would read & and | in the link as commands. */
export function openInBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  try {
    const child = spawn(cmd, args, {stdio: 'ignore', detached: true})
    child.on('error', () => { /* no browser here: the link is printed above */ })
    child.unref()
  } catch {
    // the link is printed above
  }
}
