import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'
import { addDays, calendarDate, calendarDayOffset, calendarDaysIn, explicitTimeZone, spokenCount,
  spokenCountPattern, validDate, validTimeZone } from '../time.mjs'

const daysAhead = new RegExp(`(?:未来|接下来)\\s*(${spokenCountPattern})\\s*(?:个)?天|\\bnext (\\d+) days?\\b`, 'iu')
const beyondForecast = new RegExp(`${spokenCountPattern}\\s*(?:个)?(?:月|年)后|\\b(?:in \\d+|next) (?:months?|years?)\\b`, 'iu')
const identity = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const vagueLocation = /^(?:这里|那边|当地|我家|我这边|附近|天气|明天|今天|未知|unknown|here|nearby|local|weather)$/iu
const replacesCity = /换成|改查|换查|\b(?:instead|switch to)\b/iu
const changesDate = /不是.{0,25}(?:，|,|而?是)|改(?:查|成|为)|换(?:查|成)|\b(?:not|instead)\b/iu
const dateBasis = /按(?:我的|我这里的|我所在|本地|北京时间|[^，。 ]{1,80}时区)|\b(?:my (?:local )?(?:time|time zone|timezone)|based on [^,.]{1,80} time)\b/iu
const currentWeather = /^(?:(?:请|帮我|给我|查一下|查询|查查|查|看一下|看看)\s*)*(?:今天|今日|现在|当前)?\s*([\p{Script=Han}]{2,12}?)\s*(?:今天|今日|现在|当前)?\s*(?:的)?\s*(?:天气实况|实时天气|实况天气|天气|气温)(?:怎么样|如何|是多少|多少度|几度|吗|呢)?[。！？!?]*$/u

export function currentWeatherArgs(context) {
  if (context.weatherContinuation || !context.originalTask || !context.transcript) return null
  const inputs = [context.originalTask, context.transcript].map(text => text.normalize('NFKC').trim())
  if (!inputs.some(text => /今天|今日|现在|当前|实时|实况/u.test(text))) return null
  // The date is determined from the original input by getWeather. Only
  // shortcut single-city current conditions with agreeing city names.
  if (inputs.some(text => weatherDateOptions(text).some(date => calendarDayOffset(date) !== 0)
    || /和|与|或|以及|比较|对比|为什么|怎么(?!样)|历史|过去|未来|预测|预报|不要|不是|别查/u.test(text))) return null
  const [taskCity, spokenCity] = inputs.map(text => text.match(currentWeather)?.[1])
  if (!taskCity || taskCity !== spokenCity || vagueLocation.test(spokenCity)) return null
  return { city: spokenCity, date: 'today', kind: 'current' }
}

export function weatherDateOptions(text) {
  const absolute = [...text.matchAll(/(\d{4})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})(?:日|号)?/gu)].map(match =>
    `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`)
  const relative = calendarDaysIn(text).map(item => item.text)
  const dates = absolute.length ? absolute : relative
  return changesDate.test(text) ? dates.slice(-1) : dates
}

function weatherDate(args, text) {
  if (!text) return args.date
  const dates = weatherDateOptions(text)
  if (!dates.length) {
    if (/哪[一几]?天|哪日|某[天日]|那天|\bwhich (?:day|date)\b/iu.test(text)) return ''
    return 'today'
  }
  if (dates.length === 1) return dates[0]
  const proposed = calendarDayOffset(args.date)
  return dates.find(date => date === args.date || (Number.isFinite(proposed) && calendarDayOffset(date) === proposed)) || ''
}

function resolveDate(value, zone, now) {
  const days = calendarDayOffset(value)
  if (Number.isFinite(days)) {
    if (zone) return addDays(calendarDate(now, zone), days)
    throw new ToolError('WEATHER_TIMEZONE_REQUIRED', '请确认要按哪个时区计算日期。')
  }
  if (!validDate(value)) {
    throw new ToolError('WEATHER_DATE_INVALID', '请确认要查询哪一天。')
  }
  return value
}

function locationLabel(row) {
  return [...new Set([row.name, row.adm2, row.adm1, row.country].filter(Boolean))].join('，')
}

function metric(field, units) {
  return Number.isFinite(field?.value) && units.includes(field.unit) ? { value: field.value, unit: field.unit } : null
}

function precipitation(value) {
  const amount = metric(value?.amount, ['mm', 'in'])
  const probability = Number.isFinite(value?.probability) && value.probability >= 0 && value.probability <= 1
    ? value.probability : null
  return amount || probability !== null ? { amount, probability } : null
}

function validLocation(row) {
  return row && ['id', 'name', 'country', 'tz'].every(field => typeof row[field] === 'string' && row[field])
    && row.lat != null && row.lon != null && String(row.lat).trim() && String(row.lon).trim()
    && Math.abs(Number(row.lat)) <= 90 && Math.abs(Number(row.lon)) <= 180
}

function forecast(days, date, asDate) {
  const matches = days.filter(row => asDate(row?.forecastStartTime) === date)
  const [day] = matches
  const low = metric(day?.temperatureMin, ['°C', '°F'])
  const high = metric(day?.temperatureMax, ['°C', '°F'])
  const daytime = compactText(day?.daytime?.condition?.text, 80)
  const nighttime = compactText(day?.nighttime?.condition?.text, 80)
  if (matches.length !== 1 || !low || !high || low.unit !== high.unit || low.value > high.value || !daytime || !nighttime) return null
  return { date, day: daytime, night: nighttime, low, high,
    precipitation: { daytime: precipitation(day.daytime.precipitation), nighttime: precipitation(day.nighttime.precipitation) },
    forecastStartAt: day.forecastStartTime }
}

export async function getWeather(args, ctx, config, fetchImpl) {
  if (!config.baseUrl || !(config.key || config.token)) throw unavailable('天气查询尚未配置。')
  const now = ctx.now
  const input = ctx.transcript || ctx.originalTask || ''
  const continuation = ctx.weatherContinuation
  const timingInput = weatherDateOptions(input).length || daysAhead.test(input) || beyondForecast.test(input) ? input
    : continuation?.originalTask || input
  const anchor = new Date((timingInput !== input ? continuation?.requestReceivedAt : ctx.requestReceivedAt) ?? now)
  const city = identity(args.city)
  const cityConfirmed = city && !vagueLocation.test(city) && (identity(input).includes(city) || (!replacesCity.test(input)
    && (city === identity(continuation?.city || '') || ctx.confirmedWeatherInputs?.some(previous => identity(previous).includes(city)))))
  if (input && !cityConfirmed) {
    ctx.record?.('backend.tool.restricted', { tool: 'get_weather', reason: 'location_not_confirmed' })
    return { status: 'clarify', message: '请确认要查询的城市和地区。', missingFields: ['city'] }
  }
  const count = timingInput.match(daysAhead)
  const days = count ? spokenCount(count[1] || count[2]) : !timingInput ? args.days || 1 : 1
  const dateIntent = weatherDate(args, timingInput)
  if (!dateIntent) {
    return { status: 'clarify', message: '请问想查哪一天的天气？',
      missingFields: ['date'], confirmedInputs: { city: args.city } }
  }
  const offset = calendarDayOffset(dateIntent)
  if (beyondForecast.test(timingInput) || days > 10 || offset > 9) {
    throw new ToolError('WEATHER_DATE_OUT_OF_RANGE', '天气接口只提供当地当天及之后九天的预报。')
  }
  if (offset < 0) throw new ToolError('WEATHER_HISTORICAL_UNSUPPORTED', '当前天气接口不提供历史天气。')
  if (!Number.isSafeInteger(days) || days < 1 || (!Number.isFinite(offset) && !validDate(dateIntent))) {
    throw new ToolError('WEATHER_DATE_INVALID', '请确认要查询哪一天。')
  }
  const lang = ctx.locale?.toLowerCase().startsWith('en') ? 'en' : 'zh'
  const headers = config.token ? { Authorization: `Bearer ${config.token}` } : { 'X-QW-Api-Key': config.key }
  const get = (path, params) => fetchJson(fetchImpl, `${config.baseUrl}${path}?${new URLSearchParams(params)}`, {
    signal: ctx.signal, headers,
  })
  const geo = await get('/geo/v2/city/lookup', { location: args.city, lang, number: '10' })
  if (geo?.code === '404') return { status: 'clarify', message: '没有找到该地点，请补充城市与地区。', missingFields: ['city'] }
  if (geo?.code !== '200' || !Array.isArray(geo.location) || !geo.location.every(validLocation)) {
    throw invalidResponse('QWeather GeoAPI')
  }
  const requested = args.city.toLowerCase()
  const exact = geo.location.filter(row => [row.id, row.name, locationLabel(row)].some(value => value.toLowerCase() === requested))
  const candidates = exact.length ? exact : geo.location
  if (candidates.length !== 1) {
    return { status: 'clarify', message: '请确认城市及所在地区。', missingFields: ['city'], places: candidates.slice(0, 5).map(locationLabel) }
  }
  const place = candidates[0]
  const zone = validTimeZone(place.tz)
  if (!zone) throw invalidResponse('QWeather GeoAPI')
  const statedBasis = input.match(dateBasis)?.[0] || timingInput.match(dateBasis)?.[0]
  const userBasis = Boolean(statedBasis) || (args.dateBasis === 'user' && !input)
  const requestedZone = userBasis ? explicitTimeZone(statedBasis || '') : null
  if (requestedZone?.invalid) throw new ToolError('WEATHER_TIMEZONE_REQUIRED', '请确认要按哪个时区计算日期。')
  const dateZone = userBasis ? requestedZone.zone || ctx.timeZone : zone
  const date = resolveDate(dateIntent, dateZone, anchor)
  const through = addDays(date, days - 1)
  const today = calendarDate(now, zone)
  ctx.record?.('backend.tool.time_resolved', { tool: 'get_weather', dateIntent, forecastDate: date, timeZone: zone,
    forecastThrough: through, dateTimeZone: dateZone,
    timeZoneSource: userBasis ? requestedZone.zone ? 'request' : ctx.timeZoneSource : 'forecast_city' })
  if (date < today) {
    throw new ToolError('WEATHER_HISTORICAL_UNSUPPORTED', '当前天气接口不提供历史天气。')
  }
  if (through > addDays(today, 9)) {
    throw new ToolError('WEATHER_DATE_OUT_OF_RANGE', '天气接口只提供当地当天及之后九天的预报。')
  }
  const asksForecast = /最高|最低|预报|会下雨|降水|哪个更|哪天更|更冷|更暖|对比|\b(?:forecast|high temperature|low temperature|will it rain|warmer|colder)\b/iu
    .test(`${input} ${timingInput}`)
  const current = date === today && days === 1 && !asksForecast && args.kind !== 'forecast'
  const path = `/weather/v1/${current ? 'current' : 'daily'}/${Number(place.lat)}/${Number(place.lon)}`
  const payload = await get(path, { lang, localTime: 'true', ...(current ? {} : { days: '10' }) })
  const attributions = payload?.metadata?.attributions
  if (!Array.isArray(attributions) || !attributions.length || !attributions.every(publicUrl)) {
    throw invalidResponse('QWeather')
  }
  const sources = attributions.slice(0, 3).map(url => ({ title: 'QWeather', url: publicUrl(url) }))
  const fetchedAt = ctx.clock.now().toISOString()
  const asDate = value => {
    const stamp = typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? new Date(value) : new Date(NaN)
    return Number.isFinite(stamp.valueOf()) ? calendarDate(stamp, zone) : ''
  }
  if (current) {
    const temperature = metric(payload.temperature, ['°C', '°F'])
    const condition = compactText(payload.condition?.text, 80)
    if (!temperature || !condition || asDate(payload.validTime) !== date) {
      throw invalidResponse('QWeather 实况')
    }
    if (Math.abs(Date.parse(payload.validTime) - now.valueOf()) > 3600000) {
      throw new ToolError('WEATHER_STALE', '气象站实况时间超出可用范围，请稍后重试。')
    }
    return { status: 'ok', place: locationLabel(place), date, timezone: zone, dateTimeZone: dateZone, fetchedAt, condition,
      temperature, precipitation: precipitation(payload.precipitation), observedAt: payload.validTime, sources }
  }
  const dates = Array.from({ length: days }, (_, index) => addDays(date, index))
  const forecasts = dates.map(item => forecast(Array.isArray(payload.days) ? payload.days : [], item, asDate))
  const found = forecasts.filter(Boolean)
  if (!found.length) throw invalidResponse('QWeather 预报')
  const evidence = { place: locationLabel(place), timezone: zone, dateTimeZone: dateZone, fetchedAt, sources }
  if (days === 1) return { status: 'ok', ...evidence, ...found[0] }
  const missingDates = dates.filter((_, index) => !forecasts[index])
  return { status: missingDates.length ? 'partial' : 'ok', ...evidence, date, through, forecasts: found, missingDates,
    ...(missingDates.length ? { message: `未查到 ${missingDates.join('、')} 的有效预报。` } : {}) }
}
