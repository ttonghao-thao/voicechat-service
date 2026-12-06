import { z } from 'zod'
import { addDays, calendarDate, calendarDaysIn, currentDateTimeOnly, explicitTimeZone, spokenCount, spokenCountPattern, startOfDay,
  startOfWeek, timeContext, validDate, validTimeZone } from '../time.mjs'
import { ToolError } from './http.mjs'

const offsetDays = z.int().min(-366).max(366)
const calendarRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('day_offset'), count: offsetDays }),
  z.strictObject({ kind: z.literal('date'), date: z.iso.date() }),
  z.strictObject({ kind: z.enum(['week_offset', 'year_offset']), count: z.int().min(-1).max(1) }),
  z.strictObject({ kind: z.literal('last_calendar_days'), count: z.int().min(1).max(365) }),
  z.strictObject({ kind: z.literal('last_hours'), count: z.int().min(1).max(8760) }),
])
export const datetimeArgs = z.strictObject({
  timezone: z.string().trim().min(1).max(80).optional(),
  calendar: z.array(calendarRequest).min(1).max(12).optional(),
})

const relativeWindows = new RegExp(
  `(?:最近|过去|近)\\s*(${spokenCountPattern})\\s*(?:个)?(小时|自然日|天)|\\b(?:last|past) (\\d+) (hours?|(?:calendar )?days?)\\b`, 'giu',
)
const weeksAndYears = /(?:上|本|这|下)(?:一)?(?:周|星期)|[今去明]年|\b(?:last|this|next) (?:week|year)\b/giu

function requestsFrom(text) {
  const input = text.normalize('NFKC')
  const counted = [...input.matchAll(relativeWindows)].map(match => ({
    kind: /小时|hour/u.test(match[2] || match[4]) ? 'last_hours' : 'last_calendar_days',
    count: spokenCount(match[1] || match[3]), index: match.index,
  }))
  const named = [...input.matchAll(weeksAndYears)].map(match => {
    const label = match[0].toLowerCase()
    return { kind: /年|year/u.test(label) ? 'year_offset' : 'week_offset', index: match.index,
      count: /^(?:去年|上|last)/u.test(label) ? -1 : /^(?:明年|下|next)/u.test(label) ? 1 : 0 }
  })
  const explicit = [...input.matchAll(/(\d{4})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})(?:日|号)?/gu)].map(match => ({
    kind: 'date', date: `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`, index: match.index,
  }))
  const days = calendarDaysIn(input)
  const offsets = days.length > 1 || days.some(({ offset }) => offset !== 0)
    ? days.map(({ offset, index }) => ({ kind: 'day_offset', count: offset, index })) : []
  return [...counted, ...named, ...explicit, ...offsets].sort((a, b) => a.index - b.index)
    .map(({ index, ...spec }) => spec)
}

function resolveCalendar(spec, anchor, timeZone) {
  const today = calendarDate(anchor, timeZone)
  let first = today
  let through = today
  if (spec.kind === 'last_hours') {
    return { ...spec, start: new Date(anchor.valueOf() - spec.count * 3_600_000).toISOString(), endExclusive: anchor.toISOString() }
  }
  if (spec.kind === 'date') first = through = spec.date
  if (spec.kind === 'day_offset') first = through = addDays(today, spec.count)
  if (spec.kind === 'last_calendar_days') first = addDays(today, 1 - spec.count)
  if (spec.kind === 'week_offset') {
    first = addDays(startOfWeek(today), spec.count * 7)
    through = addDays(first, 6)
  }
  if (spec.kind === 'year_offset') {
    const year = Number(today.slice(0, 4)) + spec.count
    first = `${year}-01-01`
    through = `${year}-12-31`
  }
  const start = startOfDay(first, timeZone)
  const end = startOfDay(addDays(through, 1), timeZone)
  if (start === end) throw new ToolError('TIME_DATE_INVALID', '该时区的日历跳过了所请求的日期，请确认日期。')
  return { ...spec, first, through, start: new Date(start).toISOString(), endExclusive: new Date(end).toISOString() }
}

function calendarSpeech(range, zone, english) {
  const locale = english ? 'en-US' : 'zh-CN'
  const dateFields = { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }
  const formatDay = value => new Intl.DateTimeFormat(locale, { ...dateFields, timeZone: 'UTC' }).format(new Date(value))
  if (range.kind === 'last_hours') {
    const format = new Intl.DateTimeFormat(locale, {
      ...dateFields, timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    const start = format.format(new Date(range.start))
    const end = format.format(new Date(range.endExclusive))
    return english ? `The past ${range.count} hours run from ${start} to ${end}.` : `过去${range.count}小时从${start}到${end}。`
  }
  const relative = {
    week_offset: english ? ['Last week', 'This week', 'Next week'] : ['上周', '本周', '下周'],
    year_offset: english ? ['Last year', 'This year', 'Next year'] : ['去年', '今年', '明年'],
  }
  if (range.kind === 'year_offset') return `${relative.year_offset[range.count + 1]} ${range.first.slice(0, 4)}${english ? '.' : '年。'}`
  if (range.kind === 'day_offset') {
    const count = range.count
    const label = english ? (count < 0 ? `${-count} days ago` : count > 0 ? `In ${count} days` : 'Today')
      : (count < 0 ? `${-count}天前` : count > 0 ? `${count}天后` : '今天')
    return `${label}${english ? ': ' : '是'}${formatDay(range.first)}${english ? '.' : '。'}`
  }
  if (range.kind === 'date') return `${formatDay(range.first)}${english ? '.' : '。'}`
  const label = range.kind === 'week_offset' ? relative.week_offset[range.count + 1]
    : english ? `The last ${range.count} calendar days` : `最近${range.count}个自然日`
  return `${label}${english ? ': ' : '从'}${formatDay(range.first)}${english ? ' through ' : '到'}${formatDay(range.through)}${english ? '.' : '。'}`
}

export function getCurrentDateTime(args, ctx) {
  const captionZone = explicitTimeZone(ctx.transcript)
  const requested = captionZone.zone || captionZone.invalid ? captionZone : explicitTimeZone(ctx.originalTask)
  const argumentZone = args.timezone ? validTimeZone(args.timezone) : null
  if (requested.invalid || (args.timezone && !argumentZone)) {
    throw new ToolError('TIMEZONE_INVALID', '请确认一个有效的 IANA 时区。')
  }
  if (argumentZone && !requested.zone && (ctx.transcript || ctx.originalTask) && argumentZone !== ctx.timeZone) {
    throw new ToolError('TIMEZONE_UNCONFIRMED', '请确认要查询的时区或城市。')
  }
  const timeZone = requested.zone || argumentZone || ctx.timeZone || 'UTC'
  const time = timeContext({ ...ctx, timeZone, timeZoneSource: requested.zone ? 'request'
    : argumentZone && argumentZone !== ctx.timeZone ? 'tool_argument' : ctx.timeZone ? ctx.timeZoneSource : 'utc_fallback' })
  const stamp = new Date(time.now_utc)
  const english = ctx.locale?.toLowerCase().startsWith('en')
  const request = [ctx.originalTask, ctx.transcript].filter(Boolean).join(' ')
  const asksDate = /日期|星期|周几|几号|几月|\b(?:date|weekday|what day)\b/iu.test(request)
  const asksTime = /几点|几分|时刻|准确时间|\b(?:what time|current time)\b/iu.test(request)
  const dateFields = { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }
  const clockFields = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  const fields = asksDate ? { ...dateFields, ...(asksTime ? clockFields : {}) } : clockFields
  const spoken = new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', { timeZone, ...fields }).format(stamp)
  const localizedZone = { 'Asia/Shanghai': '北京时间', 'Europe/London': '伦敦时间' }
  const zoneLabel = english ? timeZone : localizedZone[timeZone] || `${timeZone} 时区`
  const currentInput = ctx.transcript || ctx.originalTask || ''
  const separateCurrentTime = asksTime && !asksDate && /天气|新闻|预报|\b(?:weather|news|forecast)\b/iu.test(currentInput)
  const fromInput = separateCurrentTime ? [] : requestsFrom(currentInput)
  // A native Realtime call without a transcript can carry the requested
  // range. The Live enhancement has current input text to ground the range.
  if (currentInput && args.calendar?.length && !fromInput.length && !currentDateTimeOnly(currentInput) && !separateCurrentTime) {
    throw new ToolError('TIME_DATE_UNCONFIRMED', '请确认要计算的日期或时间范围。')
  }
  const calendar = currentInput ? fromInput : args.calendar || []
  const checked = z.array(calendarRequest).max(12).safeParse(calendar)
  if (!checked.success || calendar.some(item => item.kind === 'date' && !validDate(item.date))) {
    throw new ToolError('TIME_DATE_INVALID', '请确认要查询的日期或时间范围。')
  }
  const ranges = [...new Map(checked.data.map(item => [JSON.stringify(item), item])).values()]
    .map(item => resolveCalendar(item, new Date(time.request_received_at_utc), timeZone))
  ctx.record?.('backend.tool.time_resolved', { tool: 'get_current_datetime', ...time, calendar: ranges.length ? ranges : undefined })
  if (ranges.length) {
    const clock = asksTime && !ranges.some(range => range.kind === 'last_hours')
      ? new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', { timeZone, ...clockFields }).format(stamp) : null
    const sections = ranges.map(range => calendarSpeech(range, timeZone, english))
    if (clock) sections.push(english ? `The current time is ${clock}.` : `现在是${clock}。`)
    return { status: 'ok', ...time, sampled_at: time.now_utc, calendar: ranges,
      spoken: (english ? `In ${zoneLabel}, ` : `按${zoneLabel}，`) + sections.join(english ? ' ' : '') }
  }
  return { status: 'ok', ...time, sampled_at: time.now_utc,
    spoken: english ? `In ${zoneLabel}, it is ${spoken}.` : `按${zoneLabel}，${asksDate && !asksTime ? '今天是' : '现在是'} ${spoken}。` }
}
