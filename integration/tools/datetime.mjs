import { explicitTimeZone, timeContext, validTimeZone } from '../time.mjs'
import { ToolError } from './http.mjs'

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
  ctx.record?.('backend.tool.time_resolved', { tool: 'get_current_datetime', ...time })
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
  return { status: 'ok', ...time, sampled_at: time.now_utc,
    spoken: english ? `In ${zoneLabel}, it is ${spoken}.` : `按${zoneLabel}，${asksDate && !asksTime ? '今天是' : '现在是'} ${spoken}。` }
}
