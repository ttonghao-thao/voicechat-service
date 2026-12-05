export const systemClock = { now: () => new Date() }
const dayMs = 86_400_000

export function validTimeZone(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /^[+-]/u.test(value.trim())) return null
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value.trim() }).resolvedOptions().timeZone
  } catch {
    return null
  }
}

function fieldsAt(stamp, timeZone, options) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, ...options })
    .formatToParts(stamp).map(part => [part.type, part.value]))
}

const dateFields = { year: 'numeric', month: '2-digit', day: '2-digit' }
const isoDate = fields => `${fields.year.padStart(4, '0')}-${fields.month}-${fields.day}`

export function calendarDate(stamp, timeZone) {
  return isoDate(fieldsAt(stamp, timeZone, dateFields))
}

export function validDate(value) {
  return typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

export function addDays(date, days) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10)
}

export function startOfDay(date, timeZone) {
  const nominal = Date.parse(date)
  let low = nominal - dayMs
  let high = nominal + dayMs
  // Find the first instant of this civil date. Its elapsed duration can differ
  // from 24 hours, and some transitions skip local midnight.
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (calendarDate(mid, timeZone) < date) low = mid + 1
    else high = mid
  }
  return low
}

export function timeContext({ clock = systemClock, now = clock.now(), requestReceivedAt, timeZone, timeZoneSource } = {}) {
  const zone = validTimeZone(timeZone)
  const anchor = new Date(requestReceivedAt ?? now)
  const local = zone ? fieldsAt(now, zone, {
    ...dateFields, weekday: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset',
  }) : null
  return {
    request_received_at_utc: anchor.toISOString(), now_utc: now.toISOString(), timezone: zone,
    timezone_source: zone ? timeZoneSource || 'session' : 'unknown', source: 'server_clock',
    local_date: local ? isoDate(local) : null,
    now_local: local ? `${isoDate(local)}T${local.hour}:${local.minute}:${local.second}${local.timeZoneName.slice(3) || '+00:00'}` : null,
    weekday: local?.weekday ?? null,
  }
}

// These aliases name unambiguous clock regions in voice requests. Other
// places can be specified by IANA ID, or clarified with the user.
const namedZones = [
  [/北京时间|北京|上海|中国标准时间|\b(?:Beijing|Shanghai)\b/iu, 'Asia/Shanghai'],
  [/伦敦|\bLondon\b/iu, 'Europe/London'],
  [/东京|\bTokyo\b/iu, 'Asia/Tokyo'],
  [/纽约|\bNew York\b/iu, 'America/New_York'],
]

export function explicitTimeZone(text = '') {
  if (/\b(?:UTC|GMT)\s*[+-]\s*\d/iu.test(text)) return { zone: null, invalid: true }
  const ids = [...text.matchAll(/\b(?:[a-z][\w+-]*(?:\/[\w+-]+)+|UTC|GMT)\b/giu)].map(match => match[0])
  const matched = ids.length ? ids.map(validTimeZone) : namedZones.filter(([pattern]) => pattern.test(text)).map(([, zone]) => zone)
  const zones = [...new Set(matched)]
  return { zone: zones.length === 1 ? zones[0] : null, invalid: matched.length > 0 && (zones.length !== 1 || !zones[0]) }
}

export function currentDateTimeOnly(text) {
  let request = (text || '').normalize('NFKC')
    .replace(/\b(?:[a-z][\w+-]*(?:\/[\w+-]+)+|UTC|GMT)\b/giu, ' ')
  for (const [pattern] of namedZones) request = request.replace(pattern, ' ')
  request = request.replace(/[，。！？、：；,.?!:;]/gu, ' ').trim()
  const chinese = request.replace(/\s+/gu, '')
    .replace(/^(?:请|帮我|告诉我|问一下|查询|查一下|获取|核对|可信时钟|服务器时钟)+/u, '')
    .replace(/^(?:的|当地|时间|时区)+/u, '').replace(/时区$/u, '')
  const namedClock = /北京时间/u.test(text) && /^(?:现在|当前)?$/u.test(chinese)
  return namedClock || /^(?:(?:现在(?:是)?)?几点(?:钟|几分)?|现在是什么时间|(?:日期[和及])?(?:星期几|周几)|(?:当前|现在|实时)(?:的)?(?:准确|精确)?(?:时刻|时间|日期|日期[和及]时间|时间[和及]日期|日期[和及]星期(?:几)?)|(?:今天|今日)(?:是)?(?:几号|几月几[日号]|什么日期|日期|星期几|周几))$/u.test(chinese)
    || /^(?:(?:please\s+)?(?:tell me|check|look up|get)\s+)?(?:what(?: is|'s) (?:the (?:current )?(?:time|date)|today(?:'s date)?)|(?:the )?current (?:time|date|date and time)|what day is it)(?:\s+(?:in|at))?$/iu.test(request.replace(/\s+/gu, ' '))
}
