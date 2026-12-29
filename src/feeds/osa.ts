/**
 * Writing through the Mac's own apps (Messages, Mail) with AppleScript. The text goes in as arguments, never
 * as script source, so nothing in a message can run. The first send asks the person to let the app that runs
 * hwai control Messages or Mail (System Settings, Privacy & Security, Automation).
 */
import {execFileSync} from 'node:child_process'
import {failure, MAYBE_SENT} from '../net.js'

export const AUTOMATION_HINT = 'Let the app that runs hwai control it: System Settings, Privacy & Security, Automation.'

export function osascript(script: string, args: string[]): string {
  try {
    return execFileSync('/usr/bin/osascript', ['-e', script, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000}).trim()
  } catch (err) {
    // the app was still at it when the time ran out: it may send it yet
    if ((err as {code?: string}).code === 'ETIMEDOUT') throw failure(MAYBE_SENT, 'timeout')
    const why = String((err as {stderr?: string}).stderr ?? (err as Error).message)
    if (/-1743|not allowed|not authori[sz]ed/i.test(why)) throw new Error(`macOS did not let hwai send. ${AUTOMATION_HINT}`)
    throw new Error(`The message was not sent: ${why.replace(/^.*execution error:\s*/s, '').trim() || 'AppleScript failed.'}`)
  }
}

/** A message sent in Messages, to a chat (its guid) or a person (a phone number or address). */
export const MESSAGES_SEND = `on run argv
  set t to item 1 of argv
  set c to item 2 of argv
  set h to item 3 of argv
  tell application "Messages"
    if c is not "" then
      send t to chat id c
    else
      set s to 1st account whose service type = iMessage
      send t to participant h of s
    end if
  end tell
  return "sent"
end run`

/** A message sent in Mail, from the address given, else from its default account. */
export const MAIL_SEND = `on run argv
  tell application "Mail"
    set m to make new outgoing message with properties {subject:item 2 of argv, content:item 3 of argv, visible:false}
    if item 4 of argv is not "" then set sender of m to item 4 of argv
    tell m to make new to recipient at end of to recipients with properties {address:item 1 of argv}
    send m
  end tell
  return "sent"
end run`
