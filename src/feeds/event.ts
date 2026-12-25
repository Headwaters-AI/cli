/** How a calendar event reads as evidence, whichever calendar it came from: a line or two, as the person would say it. */
export interface CalendarEvent {
  title: string
  /** epoch ms; an all-day event is midnight UTC of its first day, and ends at midnight UTC after its last */
  start: number
  end: number
  allDay: boolean
  /** how it repeats ("repeats every week"), when it does */
  repeats?: string
  cancelled?: boolean
  /** how the person answered the invitation, when it matters ("declined") */
  answer?: string
  where?: string
  with?: string[]
  notes?: string
}

const day = (ms: number, allDay: boolean) => new Date(ms).toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', ...(allDay ? {timeZone: 'UTC'} : {})})
const time = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})

export function eventText(e: CalendarEvent): string {
  let when = day(e.start, e.allDay)
  if (e.allDay) {
    const last = e.end - 86_400_000
    if (last > e.start) when += ` to ${day(last, true)}`
  } else {
    when += `, ${time(e.start)}`
    if (e.end > e.start) when += new Date(e.end).toDateString() === new Date(e.start).toDateString() ? ` to ${time(e.end)}` : ` to ${day(e.end, false)}, ${time(e.end)}`
  }
  const parts = [`${e.title.trim()}: ${when}${e.repeats ? ` (${e.repeats})` : ''}${e.cancelled ? ' (cancelled)' : ''}${e.answer ? ` (${e.answer})` : ''}.`]
  if (e.where) parts.push(`At ${e.where.replace(/\s+/g, ' ').trim()}.`)
  if (e.with?.length) parts.push(`With ${e.with.join(', ')}.`)
  const notes = (e.notes ?? '').trim()
  if (notes) parts.push(`Notes: ${notes.slice(0, 1500)}`)
  return parts.join(' ')
}
