/**
 * The sign-in page's looks: the website's sign-in card, on its paper, in one
 * answer with nothing to fetch. Our two typefaces are licensed and not in this
 * package, so it asks for them by name and falls back to the system's.
 */
const MARK = '<svg class="mark" viewBox="0 0 339.69 200" aria-hidden="true"><path d="M333.39,137.19c4.02-9.93-.79-13.79.07-16.55.87-2.79-.02-4.99-.65-7.68-.65-2.76.35-5.93.96-8.65.44-1.96-1.35-2.4-3.38-2.97-1.21-.34-1.99-.36-3.18-.29l-6.78.37-.94.05-4.09.26c-1.7.19-2.64.14-4.31.42-1.1.18-2.83.02-4.26.04-.33,0-.61.01-.9.02-.32.02-.65.05-.87-.03l-3.4-.57s-6.51-1.07-8.36-2.21c-2.14-1.32-2.62-2.51-4.48-4.17-1.91-1.7-4.05-3.53-5.9-5.38-2.95-2.94-4.56-5.91-7.04-9.87-.3-.76-.6-1.54-.9-2.3-.69-3.85-1.33-7.58-.82-11.34.86-6.36.34-7.09,3.76-13.53l3.34-6.27c1.46-2.75,2.66-5.17,2.85-8.21.59-9.54-4.02-11.97-3.28-20.26.24-2.69-1.08-7.19-5.62-10.17-.25-.26-.79-.25-1.62-.71l-6.92-2.78c-1.46-.59-2.92-.82-4.76-.95-4.36-.33-8.61-1.05-13.07-.47-1.9.25-3.75,1.95-5.45,2.51-1.35.44-2.1,1.15-3.16,1.86-7.6,5.12-8.98,11.62-10.28,19.11-.33,1.87-1.19,3.9-1.15,5.92.09,6.45,1.74,6.8,1.57,14.95-.1,4.66.18,9.33-1.24,13.88l-3.07,9.81c-.48,1.53-1.55,2.9-2.76,4.23-2.54,2.8-3.95,6.06-4.16,9.41-.12,1.92-8.41,9.24-10.27,10.57l-8.27,5.89c-.22,0-2.1,1.54-2.43,1.72l-3.84,1.86c-.72.41-3.09,1.83-3.71,1.81l-3.51.9c-2.35.46-3.67.74-4.75,1.17-4.83-.85-10.48-1.73-13.34-1.73-3.13,0-9.59,1.05-14.67,1.97-1.2-.59-2.53-.88-5.26-1.42l-3.51-.9c-.62.02-2.98-1.4-3.71-1.81l-3.84-1.86c-.33-.18-2.22-1.71-2.43-1.72l-8.27-5.89c-1.86-1.33-10.15-8.64-10.27-10.57-.21-3.35-1.62-6.61-4.16-9.41-1.21-1.33-2.28-2.7-2.76-4.23l-3.07-9.81c-1.42-4.55-1.14-9.22-1.24-13.88-.17-8.16,1.47-8.5,1.57-14.95.03-2.02-.83-4.04-1.15-5.92-1.3-7.49-2.68-13.99-10.28-19.11-1.05-.71-1.81-1.42-3.16-1.86-1.7-.56-3.55-2.27-5.45-2.51-4.46-.58-8.71.15-13.07.47-1.84.14-3.3.37-4.76.95l-6.92,2.78c-.83.46-1.36.45-1.62.71-4.53,2.98-5.86,7.48-5.62,10.17.74,8.29-3.87,10.72-3.28,20.26.19,3.04,1.38,5.46,2.85,8.21l3.34,6.27c3.42,6.44,2.9,7.17,3.76,13.53.51,3.75-.13,7.49-.82,11.34-.29.75-.6,1.52-.89,2.27-2.48,3.97-4.09,6.94-7.05,9.89-1.85,1.85-3.99,3.68-5.9,5.38-1.59,1.42-2.23,2.51-3.72,3.62-1.63,2.76-3.68,5.25-6.14,7.38-1.43,1.64-3.1,3.09-4.91,4.4l-.03-.17c-1.34.4-1.82.51-2.68.73-1.39.36-3.01.98-4.12,1.1-1.69.18-2.58.48-4.26.75l-4.01.84-.92.2-6.64,1.45c-1.16.26-1.91.48-2.98,1.13-1.81,1.1-3.42,1.99-2.47,3.76,1.32,2.46,3.12,5.25,3.23,8.08.11,2.76-.16,5.12,1.42,7.58,1.57,2.43-2.04,7.43,4.48,15.93,4.78,6.23-.27,9.96,2.93,12.74.94.81,2.89,1.08,4.09,1.6,2.03.89,3.88,1.61,5.96,2.39.06.02.12.05.18.07.21.61.41,1.16.63,1.51,1.32,2.14,2.51,2.62,4.17,4.48.37.41.76.84,1.15,1.27.86.39,1.68.82,2.47,1.28,1.79.47,3.51,1.04,5.09,1.77,3.55.21,6.91,1.11,10.07,2.76.43.14.78.41,1.2.57.5.18.99.39,1.49.59.5.15,1.02.21,1.51.39.17,0,.32-.05.49-.04h1.44c.7,0,1.39.09,2.08.14,1.21-.12,2.44-.18,3.7-.14h2.89c1.99,0,3.91.24,5.81.58,1.44-.19,2.87-.38,4.3-.58.91,0,1.8.11,2.69.18l2.29-1.22c2.75-1.46,5.17-2.66,8.21-2.85,9.54-.59,11.97,4.02,20.26,3.28,1.74-.16,4.23.46,6.58,2.06.14,0,.28,0,.42,0,5.9,0,11.3,1.74,16.17,4.58,8.66,1.43,17.29,2.92,25.77,5.26.3.08.55.24.85.33,2.9,0,5.67.48,8.32,1.41.3,0,.59-.03.89-.02h7.22c3.29.01,6.44.52,9.49,1.44h.63c.39,0,.77.06,1.16.08,1.04-.09,2.1-.12,3.17-.08h10.11c.6,0,1.18.09,1.77.12.37-.05.75-.12,1.12-.12h.33c.11-.02.22-.07.34-.09,3.85-.73,7.69-1.24,11.59-1.31,1.61-.56,3.25-1.01,4.95-1.24.51-.17.99-.38,1.52-.53,1.45-.2,2.91-.39,4.36-.59,1.83-.92,3.72-1.73,5.75-2.3,2.91-.39,5.81-.78,8.72-1.17,2.7,0,5.3.36,7.83.98,5.93.18,6.53,1.71,14.45,1.54,4.66-.1,9.33.19,13.88-1.24l9.81-3.07c1.53-.48,2.9-1.55,4.23-2.76,2.8-2.53,6.06-3.95,9.41-4.16,1.93-.12,9.24-8.41,10.57-10.27l.29-.41.33,3.59c-.28-2.09.48-4.11,1.62-5.89.36-.56.67-1.21,1.01-1.84l1.01-1.42c.24-.32.41-.69.72-.94,3.38-2.78,6.63-5.37,10.22-7.96,1.8-1.3,3.39-2.49,5.11-3.89,1.02-.83,2.82-1.6,3.51-2.64,2.35-3.53-3.51-5.77-.57-13.06Z M159.16,67.51l-6.57-8.52c-12.43-10.64-17.86-34.42-1.61-40.19,3.58-1.27,9.43-.91,14.25-.49,8.47.74,12.23,2.63,20.1,5.88,1.83.76,3.64,1.45,5.55,2.06,6.98,2.23,9.37,11.32,5.91,18.09-5.22,11.29-5.47,12.41-11.29,17.76l-11.48,7.14c-3.48,1.16-13.39,1.73-14.85-1.74Z"/></svg>'
const WORD = '<svg class="word" viewBox="0 0 400 60.42" role="img" aria-label="Headwaters"><path d="M5.19,52.77h5.08V7.63h-5.08v-2.91h8.89l4.63-1.2.37.37v23.09h.15c2.77-4.11,6.8-6.13,11.73-6.13,3.14,0,5.9,1.2,7.47,2.47,1.64,1.34,2.17,2.54,2.17,4.93v24.51h5.08v2.91h-4.63l-4.86-.07-4.86.07h-4.63v-2.91h5.08v-24.07c0-2.62-1.42-4.11-4.04-4.11-5.31,0-8.67,6.43-8.67,16.07v12.11h5.08v2.91h-4.56l-4.93-.07-4.78.07h-4.71v-2.91Z M46.89,38.87c0-9.79,8.3-18.01,17.34-18.01s14.8,7.32,15.4,17.26l-.75.67h-21.82v5.61c0,6.28,2.99,9.49,8,9.49,6.28,0,10.54-4.71,11.21-11.14h2.91c-.75,8.15-6.2,14.13-14.72,14.13-9.12,0-17.56-8.15-17.56-18.01ZM69.39,35.88v-4.48c0-4.86-2.02-7.62-5.68-7.62-1.42,0-3.06.6-4.11,1.49-1.87,1.57-2.54,3.51-2.54,8.45v2.17h12.33Z M128.41,38.8c0-9.04,7.77-17.94,16.07-17.94,3.44,0,6.5,1.49,8.89,4.04h.15V7.63h-6.95v-2.91h10.84l4.56-1.12.37.37v48.8h5.08v2.91h-8.67l-4.86.97-.37-.37v-4.33h-.15c-2.02,3.06-5.68,4.93-9.19,4.93-8.07,0-15.77-8.89-15.77-18.09ZM153.9,39.25v-.9c0-8.82-4.04-14.57-9.19-14.57-1.27,0-2.91.45-3.89,1.34-1.35,1.2-2.24,3.29-2.24,7.77v11.88c0,4.71.82,6.58,2.24,7.77.97.9,2.62,1.42,3.89,1.42,5.16,0,9.19-6.13,9.19-14.72Z M195.42,33.94h-.15l-7.1,22.65h-4.26l-12.11-31.61h-3.89v-2.91h3.06l5.38.07,5.31-.07h3.59v2.91h-3.96l7.47,19.66h.07l4.86-15.4-1.57-4.26h-3.36v-2.91h2.09l5.9.07,5.01-.07h4.41v2.91h-4.56l7.1,19.66h.07l6.58-19.66h-5.38v-2.91h12.93v2.91h-4.48l-10.54,31.61h-4.26l-8.22-22.65Z M271.99,53.07c-1.34-1.64-1.64-3.59-1.64-6.28v-21.82h-7.4v-2.91h1.72c6.13,0,8.89-3.59,10.02-14.65h4.48v14.65h10.16v2.91h-10.16v22.35c0,4.26,1.49,5.9,4.56,5.9,3.44,0,5.9-2.84,5.9-7.25v-7.7h2.91v7.62c0,7.92-5.38,10.99-11.29,10.99-3.51,0-7.1-1.12-9.27-3.81Z M297.25,38.87c0-9.79,8.3-18.01,17.34-18.01s14.8,7.32,15.4,17.26l-.75.67h-21.82v5.61c0,6.28,2.99,9.49,8,9.49,6.28,0,10.54-4.71,11.21-11.14h2.91c-.75,8.15-6.2,14.13-14.72,14.13-9.12,0-17.56-8.15-17.56-18.01ZM319.75,35.88v-4.48c0-4.86-2.02-7.62-5.68-7.62-1.42,0-3.06.6-4.11,1.49-1.87,1.57-2.54,3.51-2.54,8.45v2.17h12.33Z M333.21,52.77h5.08v-27.8h-5.08v-2.91h8.45l5.08-1.2.37.37v6.88h.15c2.09-4.71,5.75-7.25,10.01-7.25s7.32,2.54,7.32,6.28c0,3.14-2.39,5.75-5.46,5.75-4.11,0-6.05-3.81-4.48-7.03l.82-1.72-.07-.15c-4.78,1.05-8.3,8.22-8.3,17.64v11.14h7.47v2.91h-6.95l-4.93-.07-4.78.07h-4.71v-2.91Z M372.99,53.52l-2.09,3.14h-2.17v-14.65h2.39c1.42,8,6.2,11.96,11.36,11.96,3.66,0,5.98-2.02,5.98-4.93,0-2.24-1.49-3.81-4.18-4.78l-9.27-3.51c-3.51-1.34-6.13-4.86-6.13-9.34,0-5.83,5.16-10.54,11.51-10.54,2.84,0,5.53.75,8.15,2.69l1.64-2.54h2.24v12.33h-2.24c-1.34-5.98-5.01-9.64-9.72-9.64-2.99,0-5.6,1.79-5.6,4.63,0,2.09,1.27,3.59,4.26,4.63l10.46,3.89c2.99,1.12,5.23,4.48,5.23,8.67,0,5.98-4.71,11.36-12.26,11.36-3.59,0-6.58-1.05-9.57-3.36Z M93.94,44.88v-12.16c0-6.23,1.95-9.09,6-9.09,5.1,0,8.93,5.78,8.93,14.57v1.2c0,8.79-3.83,14.57-8.93,14.57-4.05,0-6-2.85-6-9.09M99.49,56.89c4.35,0,7.51-1.65,10.14-5.03h.15c1.2,3.08,3.9,4.5,7.21,4.5,4.66,0,7.95-2.85,7.95-9.23v-8.19h-2.93v8.11c0,3.68-1.13,5.26-2.7,5.26-1.35,0-2.1-.98-2.1-2.78v-28.3h-2.63l-2.93,5.03h-.15c-3-3.53-7.06-5.56-11.26-5.56-8.63,0-16.51,8.63-16.51,18.32,0,9.09,7.73,17.87,15.76,17.87 M232.14,44.88v-12.16c0-6.23,1.95-9.09,6-9.09,5.1,0,8.93,5.78,8.93,14.57v1.2c0,8.79-3.83,14.57-8.93,14.57-4.05,0-6-2.85-6-9.09M237.69,56.89c4.35,0,7.51-1.65,10.14-5.03h.15c1.2,3.08,3.9,4.5,7.21,4.5,4.66,0,7.95-2.85,7.95-9.23v-8.19h-2.93v8.11c0,3.68-1.13,5.26-2.7,5.26-1.35,0-2.1-.98-2.1-2.78v-28.3h-2.63l-2.93,5.03h-.15c-3-3.53-7.06-5.56-11.26-5.56-8.63,0-16.51,8.63-16.51,18.32,0,9.09,7.73,17.87,15.76,17.87"/></svg>'

const STYLE = `
:root { color-scheme: light dark; --ch: 0 0 0; --strong: rgb(var(--ch) / .86); --body: rgb(var(--ch) / .7); --muted: rgb(var(--ch) / .5); --hair: rgb(var(--ch) / .5);
  --tight: rgb(var(--ch) / .45); --wide: rgb(var(--ch) / .14);
  --light: oklch(95% .01 220); --dark: oklch(82% .022 220); --sheet: oklch(97.5% .0075 220 / .5);
  --serif: 'ABC Synt', Georgia, serif; --mono: 'ABC Diatype Mono Condensed', ui-monospace, 'SF Mono', Menlo, monospace }
@media (prefers-color-scheme: dark) { :root { --ch: 255 255 255; --tight: rgb(var(--ch) / .3); --wide: rgb(var(--ch) / .1);
  --light: oklch(27% .018 220); --dark: oklch(19% .022 220); --sheet: oklch(45% .03 220 / .28) } }
* { box-sizing: border-box }
html { min-height: 100%; background: radial-gradient(ellipse 85% 75% at 45% 40%, var(--light) 35%, var(--dark)) fixed }
body { min-height: 100vh; margin: 0; padding: 32px 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 32px;
  color: var(--body); font: 15px/1.45 var(--serif); text-shadow: 0 0 .03em var(--tight), 0 0 .35em var(--wide) }
.logo { display: grid; justify-items: center; gap: 10px; fill: var(--strong) }
.mark { width: 76px } .word { width: 120px }
.card { width: min(400px, 100%); padding: 28px; background: var(--sheet) }
[hidden] { display: none !important }
.bar, label, .small, button { font: 11px/1.3 var(--mono); letter-spacing: .12em; text-transform: uppercase }
.bar { margin: 0 0 12px }
h1 { margin: 0 0 24px; font: 400 28px/1.15 var(--serif); color: var(--strong) }
.field { margin-bottom: 16px } .row { display: flex; justify-content: space-between; margin-bottom: 6px }
.pass { position: relative; display: block }
input { width: 100%; height: 36px; padding: 0 10px; border: 1px solid var(--hair); border-radius: 0; background: none; color: var(--strong); font: 15px var(--serif); outline: none }
input:focus { border-color: var(--strong) } .pass input { padding-right: 64px }
input:-webkit-autofill { -webkit-text-fill-color: var(--strong); transition: background-color 600000s }
button { padding: 0; border: 0; background: none; color: var(--muted); cursor: pointer }
button:hover, button:focus-visible { color: var(--strong); text-decoration: underline; text-underline-offset: .25em; outline: none }
.show { position: absolute; right: 10px; top: 50%; translate: 0 -50% }
.said { min-height: 1.45em; margin: 0 0 12px; overflow-wrap: anywhere } .said.bad { font-style: italic }
.acts { display: flex; justify-content: flex-end }
.go { padding: 7px 10px 6px 11px; border: 1px solid var(--strong); color: var(--strong); font-size: 13px; font-weight: 700; box-shadow: 0 0 1px var(--tight), 0 0 4px var(--wide) }
.go:hover, .go:focus-visible { background: rgb(var(--ch) / .07); text-decoration: none } .go:disabled { opacity: .45; cursor: default }
.ask { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 24px 0 0; padding-top: 16px; border-top: 1px solid rgb(var(--ch) / .14) }
.foot { width: min(400px, 100%); margin: 0; font-size: 13px; color: var(--muted); text-align: center }
`

const shell = (nonce: string, title: string, inside: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${STYLE}</style></head><body><div class="logo">${MARK}${WORD}</div>
${inside}</body></html>`

/** A page that only says something. */
export const noticeHtml = (nonce: string, title: string, line: string): string =>
  shell(nonce, title, `<main class="card"><h1>${title}</h1><p>${line}</p></main>`)

/** What the form does. Written out as the browser runs it. */
const SCRIPT = `
const $ = (id) => document.getElementById(id)
const WORDS = {
  login: ['Log in', 'Welcome back', 'Sign in', 'Signing in…', 'No account yet?', 'Create one'],
  create: ['Sign up', 'Create an account', 'Create', 'Creating…', 'Already have an account?', 'Log in'],
  forgot: ['Log in', 'Reset password', 'Send reset link', 'Sending…', 'Remembered it?', 'Back to log in'],
}
let mode = 'login', over = false
// the link's secret is spent: take it out of the address and the history
history.replaceState(null, '', location.pathname)
const say = (text, bad) => { $('said').textContent = text; $('said').className = bad ? 'said bad' : 'said' }
const reveal = (on) => { $('password').type = on ? 'text' : 'password'; $('show').textContent = on ? 'Hide' : 'Show'; $('show').setAttribute('aria-pressed', on) }
const show = (next) => {
  mode = next
  const [bar, title, go, , ask, other] = WORDS[mode]
  $('bar').textContent = bar; $('title').textContent = title; $('go').textContent = go; $('ask').textContent = ask; $('other').textContent = other
  for (const el of document.querySelectorAll('[data-in]')) {
    el.hidden = !el.dataset.in.includes(mode)
    for (const i of el.querySelectorAll('input')) i.disabled = el.hidden
  }
  $('password').autocomplete = mode === 'create' ? 'new-password' : 'current-password'
  $('go').hidden = false
  reveal(false); say('')
  document.querySelector('.field:not([hidden]) input').focus()
}
// nothing more can be sent from here: the password goes too
const end = (title, line) => {
  over = true
  $('password').value = ''
  $('form').remove()
  $('ended').hidden = false; $('ended-title').textContent = title; $('ended-line').textContent = line
  $('foot').hidden = true
}
$('other').onclick = () => show(mode === 'login' ? 'create' : 'login')
$('forgot').onclick = () => show('forgot')
$('show').onclick = () => reveal($('password').type === 'password')
$('form').onsubmit = async (e) => {
  e.preventDefault()
  if (over || $('go').disabled) return
  const was = mode, sent = Object.fromEntries(new FormData($('form')))
  $('go').disabled = $('other').disabled = true; $('go').textContent = WORDS[was][3]; say('')
  let answer
  try {
    answer = await (await fetch(was, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) })).json()
  } catch { answer = { error: 'hwai did not answer. Try again.' } }
  if (over) return
  $('go').disabled = $('other').disabled = false; $('go').textContent = WORDS[was][2]
  if (answer.error) return say(answer.error, true)
  if (answer.sent) { $('go').hidden = true; return say('Check your email for a reset link. Once it is changed, log in here.') }
  end(answer.created ? 'Your account is ready' : 'You are signed in', (answer.username ? 'Signed in as @' + answer.username + '. ' : '') + 'You can close this tab and go back to where you started.')
  setTimeout(() => window.close(), 1500)
}
show('login')
// open for as long as hwai waits
fetch('open').then(async (r) => { const from = r.body.getReader(); while (!(await from.read()).done); }).catch(() => {}).then(() => {
  // a sign-in that worked closes this too: let its answer be read first
  setTimeout(() => over || end('This sign-in has ended', 'hwai is no longer waiting, so nothing can be sent from this page. Go back to where you started and log in again.'), 300)
})
`

export const loginHtml = (nonce: string): string => shell(nonce, 'Log in to Headwaters', `<main class="card">
<form id="form" method="post" novalidate>
<p class="bar" id="bar">Log in</p><h1 id="title">Welcome back</h1>
<div class="field" data-in="login"><div class="row"><label for="login">Username or email</label></div><input id="login" name="login" autocomplete="username" autocapitalize="none" spellcheck="false"></div>
<div class="field" data-in="create" hidden><div class="row"><label for="username">Username</label></div><input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32"></div>
<div class="field" data-in="create forgot" hidden><div class="row"><label for="email">Email</label></div><input id="email" name="email" type="email" autocomplete="email"></div>
<div class="field" data-in="login create"><div class="row"><label for="password">Password</label><button type="button" id="forgot" data-in="login">Forgot?</button></div>
<span class="pass"><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256"><button type="button" class="show" id="show" aria-pressed="false">Show</button></span></div>
<p class="said" id="said" role="status"></p>
<div class="acts"><button class="go" id="go">Sign in</button></div>
<p class="ask small"><span id="ask">No account yet?</span><button type="button" id="other">Create one</button></p>
</form>
<div id="ended" role="status" hidden><h1 id="ended-title"></h1><p id="ended-line"></p></div>
<noscript><p>This page needs JavaScript. You can also log in from a terminal: hwai account:login, then your username.</p></noscript>
</main>
<p class="foot" id="foot">This page is on your computer. Your password goes to Headwaters through hwai and is not kept.</p>
<script nonce="${nonce}">${SCRIPT}</script>`)
