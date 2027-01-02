/**
 * The website's own log-in page, as hwai serves it: dark or light as the link
 * ends in #dark or #light, or else as the computer is. How it looks is all in
 * login-taken.ts, which is taken from the website; here is only what the form
 * does: the website's own words and steps, with hwai answering.
 */
import {TAKEN} from './login-taken.js'

const shell = (nonce: string, title: string, inside: string, script = ''): string => `<!doctype html>
<html lang="en" class="${TAKEN.pages.login.root}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${TAKEN.css}</style>
<script nonce="${nonce}">{const told = location.hash, dark = matchMedia('(prefers-color-scheme: dark)'), set = () => document.documentElement.classList.toggle('dark', told ? told === '#dark' : dark.matches); set(); dark.onchange = set}</script></head>
${inside}${script && `<script nonce="${nonce}">${script}</script>`}</html>`

const text = (s: string): string => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)

/** The website's page that says one thing. */
export const noteHtml = (nonce: string, title: string, line: string): string =>
  shell(nonce, title, `<body class="${TAKEN.pages.note.body}">${TAKEN.pages.note.html.replace('{title}', text(title)).replace('{line}', text(line))}</body>`)

const SCRIPT = `
const $ = (at) => document.querySelector(at), EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/
const BUSY = { login: 'Signing in…', create: 'Creating…', forgot: 'Sending…' }
let mode, over = false
// the link's secret is spent: take it out of the address and the history
history.replaceState(null, '', location.pathname + location.hash)
const say = (words, bad) => { const s = $('.auth-status'); s.textContent = words; s.classList.toggle('is-error', !!bad) }
const draw = (name) => { const t = $('#' + name); document.body.className = t.dataset.body; $('#page').replaceChildren(t.content.cloneNode(true)) }
// nothing can be sent from here any more: the password goes too
const end = (title, line) => { over = true; draw('note'); $('#page h1').textContent = title; $('#page h1 + p').textContent = line }
const show = (next, kept = '') => {
  mode = next; draw(mode)
  const form = $('.auth-card'), field = (n) => form.elements[n], go = form.querySelector('[type=submit]'), other = $('.guide-skip'), reveal = $('.auth-reveal')
  const first = form.querySelector('input'); first.focus()
  if (field('password')) field('password').value = kept
  other.onclick = () => show(mode === 'login' ? 'create' : 'login', field('password')?.value)
  if ($('.auth-forgot')) $('.auth-forgot').onclick = () => show('forgot')
  if (reveal) reveal.onclick = () => {
    const on = field('password').type === 'password'
    field('password').type = on ? 'text' : 'password'; reveal.textContent = on ? 'Hide' : 'Show'; reveal.setAttribute('aria-pressed', on)
  }
  if (mode === 'create') field('username').oninput = (e) => {
    const fits = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').replace(/^[0-9_]+/, '').slice(0, 32)
    if (fits !== e.target.value) e.target.value = fits
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (over || go.disabled) return
    const value = (n) => field(n)?.value ?? ''
    if (mode !== 'login' && !EMAIL.test(value('email'))) return say('enter a valid email address', true)
    const sent = { login: value('identity'), username: value('username'), email: value('email'), password: value('password') }
    const word = go.textContent, held = [go, other, ...form.querySelectorAll('input')]
    for (const x of held) x.disabled = true
    go.textContent = BUSY[mode]; say('')
    let answer
    try {
      answer = await (await fetch(mode, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) })).json()
    } catch { answer = { error: 'hwai did not answer. Try again.' } }
    if (over) return
    if (answer.then) { over = true; return location.replace(answer.then) }
    if (!answer.error && !answer.sent) return end(mode === 'create' ? 'Account created' : 'Signed in', 'You can return to your agent now.')
    for (const x of held) x.disabled = false
    go.textContent = word
    if (answer.error) return say(answer.error, true)
    go.hidden = true; say('Check your email for a reset link.')
  }
}
show('login')
// open for as long as hwai waits
fetch('open').then(async (r) => { const from = r.body.getReader(); while (!(await from.read()).done); }).catch(() => {}).then(() => {
  // a sign-in that worked closes this too: let its answer be read first
  // the page that asked starts another
  const then = $('#page').dataset.then
  setTimeout(() => over || (then ? location.replace(then) : end('This sign-in has ended', 'Log in again for a new one.')), 300)
})
`

export const loginHtml = (nonce: string, then = ''): string => shell(nonce, 'Log in to Headwaters',
  `<body><div id="page" data-then="${then.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}"></div><noscript>This page needs JavaScript. You can also log in from a terminal: hwai account:login, then your username.</noscript>
${Object.entries(TAKEN.pages).map(([name, p]) => `<template id="${name}" data-body="${p.body}">${p.html}</template>`).join('\n')}`, SCRIPT)
