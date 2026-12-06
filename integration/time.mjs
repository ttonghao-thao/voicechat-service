export const systemClock = { now: () => new Date() }
const dayMs = 86_400_000
export const spokenCountPattern = '[0-9零一二两三四五六七八九十百]+'

export function spokenCount(value) {
  if (/^\d+$/u.test(value)) return Number(value)
  const digit = char => '零一二三四五六七八九'.indexOf(char === '两' ? '二' : char)
  if (!/^(?:[一二两三四五六七八九]百)?零?(?:[一二两三四五六七八九]?十)?[一二两三四五六七八九]?$/u.test(value) || !value) return NaN
  const hundred = value.indexOf('百')
  const tens = value.indexOf('十')
  const base = hundred < 0 ? 0 : digit(value[hundred - 1]) * 100
  const ten = tens < 0 ? 0 : tens === hundred + 1 ? 10 : digit(value[tens - 1]) * 10
  const last = digit(value.at(-1))
  return base + ten + Math.max(0, last)
}

const namedDays = new Map([
  ['大前天', -3], ['前天', -2], ['昨天', -1], ['昨日', -1], ['昨儿', -1], ['今天', 0], ['今日', 0], ['现在', 0],
  ['明天', 1], ['明日', 1], ['明儿', 1], ['后天', 2], ['大后天', 3],
  ['the day before yesterday', -2], ['day before yesterday', -2], ['yesterday', -1], ['today', 0], ['now', 0],
  ['tomorrow', 1], ['the day after tomorrow', 2], ['day after tomorrow', 2],
])
const relativeDays = new RegExp(`大前天|大后天|前天|昨(?:天|日|儿)|今(?:天|日)|明(?:天|日|儿)|后天|过(${spokenCountPattern})\\s*(?:个)?天|(${spokenCountPattern})\\s*(?:个)?天([前后])|\\b(?:(?:the )?day (?:before yesterday|after tomorrow)|yesterday|today|tomorrow|in \\d+ days?|\\d+ days? (?:from now|ago))\\b`, 'giu')

export function calendarDaysIn(value = '') {
  return [...value.normalize('NFKC').matchAll(relativeDays)].map(match => {
    const text = match[0].toLowerCase()
    const offset = namedDays.get(text) ?? (match[1] || match[2]
      ? spokenCount(match[1] || match[2]) * (match[3] === '前' ? -1 : 1)
      : Number(text.match(/\d+/u)?.[0]) * (text.endsWith('ago') ? -1 : 1))
    return { offset, index: match.index, text }
  })
}

export function calendarDayOffset(value) {
  const normalized = value.normalize('NFKC').trim().toLowerCase()
  const offset = namedDays.get(normalized)
  if (offset !== undefined) return offset
  const first = calendarDaysIn(normalized)[0]
  return first?.text === normalized ? first.offset : undefined
}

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

export function startOfLocalHour(date, timeZone, hour = 0) {
  const nominal = Date.parse(date) + hour * 3_600_000
  let low = nominal - dayMs
  let high = nominal + dayMs
  const boundary = date + String(hour).padStart(2, '0')
  const local = new Intl.DateTimeFormat('en-CA', { timeZone, ...dateFields, hour: '2-digit', hourCycle: 'h23' })
  // These callers use midnight and noon. Boundaries follow civil time even
  // when a zone transition shifts midnight or changes the length of the day.
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const fields = Object.fromEntries(local.formatToParts(mid).map(part => [part.type, part.value]))
    if (isoDate(fields) + fields.hour < boundary) low = mid + 1
    else high = mid
  }
  return low
}

export const startOfDay = (date, timeZone) => startOfLocalHour(date, timeZone)

export function startOfWeek(date) {
  return addDays(date, -((new Date(date).getUTCDay() + 6) % 7))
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
  const requestedZone = explicitTimeZone(text || '')
  let request = (text || '').normalize('NFKC')
    .replace(/\b(?:[a-z][\w+-]*(?:\/[\w+-]+)+|UTC|GMT)\b/giu, ' ')
  for (const [pattern] of namedZones) request = request.replace(pattern, ' ')
  // A Live delegation may append the resolved place after the actual question.
  if (requestedZone.zone) request = request.replace(/(?:[,，]\s*)?(?:地点|时区)\s*[:：]?\s*$/u, '')
  request = request.replace(/[，。！？、：；,.?!:;]/gu, ' ').trim()
  const chinese = request.replace(/\s+/gu, '')
    .replace(/^(?:请|帮我|告诉我|问一下|查询|查一下|获取|核对|可信时钟|服务器时钟)+/u, '')
    .replace(/^(?:的|当地|时间|时区)+/u, '').replace(/时区$/u, '')
    // Live ASR can repeat a conjunction on both sides of a fragment boundary.
    .replace(/([和及])\1+/gu, '$1')
  const namedClock = /北京时间/u.test(text) && /^(?:现在|当前)?$/u.test(chinese)
  return namedClock || /^(?:(?:现在(?:是)?)?几点(?:钟|几分)?|现在是什么时间|(?:日期[和及])?(?:星期几|周几)|(?:当前|现在|实时)(?:的)?(?:准确|精确)?(?:时刻|时间|日期|日期[和及]时间|时间[和及]日期|日期[和及]星期(?:几)?)|(?:今天|今日)(?:是)?(?:几号|几月几[日号]|什么日期|日期|星期几|周几))$/u.test(chinese)
    || /^(?:(?:please\s+)?(?:tell me|check|look up|get)\s+)?(?:what(?: is|'s) (?:the (?:current )?(?:time|date)|today(?:'s date)?)|(?:the )?current (?:time|date|date and time)|what day is it)(?:\s+(?:in|at))?$/iu.test(request.replace(/\s+/gu, ' '))
}
