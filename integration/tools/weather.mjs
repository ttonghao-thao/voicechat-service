import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'
import { addDays, calendarDate, explicitTimeZone, validDate, validTimeZone } from '../time.mjs'

const offsetDays = new Map([
  ['今天', 0], ['today', 0], ['现在', 0], ['now', 0],
  ['明天', 1], ['tomorrow', 1], ['后天', 2], ['day after tomorrow', 2], ['the day after tomorrow', 2],
])

function resolveDate(value, zone, now) {
  const days = offsetDays.get(value.toLowerCase())
  if (days !== undefined) {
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

export async function getWeather(args, ctx, config, fetchImpl) {
  if (!config.baseUrl || !(config.key || config.token)) throw unavailable('天气查询尚未配置。')
  const now = ctx.now
  const anchor = new Date(ctx.requestReceivedAt ?? now)
  const input = ctx.transcript || ctx.originalTask || ''
  const relative = [...input.matchAll(/今天|明天|后天|\b(?:the day after tomorrow|day after tomorrow|tomorrow|today)\b/giu)]
  const dateIntent = relative.length === 1 ? relative[0][0] : args.date
  if (!offsetDays.has(dateIntent.toLowerCase()) && !validDate(dateIntent)) {
    throw new ToolError('WEATHER_DATE_INVALID', '请确认要查询哪一天。')
  }
  const lang = ctx.locale?.toLowerCase().startsWith('en') ? 'en' : 'zh'
  const headers = config.token ? { Authorization: `Bearer ${config.token}` } : { 'X-QW-Api-Key': config.key }
  const get = (path, params) => fetchJson(fetchImpl, `${config.baseUrl}${path}?${new URLSearchParams(params)}`, {
    signal: ctx.signal, headers,
  })
  const geo = await get('/geo/v2/city/lookup', { location: args.city, lang, number: '10' })
  if (geo?.code === '404') return { status: 'clarify', message: '没有找到该地点，请补充城市与地区。' }
  if (geo?.code !== '200' || !Array.isArray(geo.location) || !geo.location.every(validLocation)) {
    throw invalidResponse('QWeather GeoAPI')
  }
  const requested = args.city.toLowerCase()
  const exact = geo.location.filter(row => [row.id, row.name, locationLabel(row)].some(value => value.toLowerCase() === requested))
  const candidates = exact.length ? exact : geo.location
  if (candidates.length !== 1) {
    return { status: 'clarify', message: '请确认城市及所在地区。', places: candidates.slice(0, 5).map(locationLabel) }
  }
  const place = candidates[0]
  const zone = validTimeZone(place.tz)
  if (!zone) throw invalidResponse('QWeather GeoAPI')
  const dateBasis = input.match(/按(?:我的|我这里的|我所在|本地|北京时间|[^，。 ]{1,80}时区)|\b(?:my (?:local )?(?:time|time zone|timezone)|based on [^,.]{1,80} time)\b/iu)?.[0]
  const userBasis = Boolean(dateBasis) || (args.dateBasis === 'user' && !input)
  const requestedZone = userBasis ? explicitTimeZone(dateBasis || '') : null
  if (requestedZone?.invalid) throw new ToolError('WEATHER_TIMEZONE_REQUIRED', '请确认要按哪个时区计算日期。')
  const dateZone = userBasis ? requestedZone.zone || ctx.timeZone : zone
  const date = resolveDate(dateIntent, dateZone, anchor)
  const today = calendarDate(now, zone)
  ctx.record?.('backend.tool.time_resolved', { tool: 'get_weather', dateIntent, forecastDate: date, timeZone: zone,
    dateTimeZone: dateZone, timeZoneSource: userBasis ? requestedZone.zone ? 'request' : ctx.timeZoneSource : 'forecast_city' })
  if (date < today || date > addDays(today, 9)) {
    throw new ToolError('WEATHER_DATE_OUT_OF_RANGE', '天气接口只提供当地当天及之后九天的数据。')
  }
  const current = date === today && args.kind !== 'forecast'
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
  const forecasts = Array.isArray(payload.days) ? payload.days.filter(row => asDate(row?.forecastStartTime) === date) : []
  const [day] = forecasts
  const low = metric(day?.temperatureMin, ['°C', '°F'])
  const high = metric(day?.temperatureMax, ['°C', '°F'])
  const dayCondition = compactText(day?.daytime?.condition?.text, 80)
  const nightCondition = compactText(day?.nighttime?.condition?.text, 80)
  if (forecasts.length !== 1 || !low || !high || !dayCondition || !nightCondition) {
    throw invalidResponse('QWeather 预报')
  }
  return { status: 'ok', place: locationLabel(place), date, timezone: zone, dateTimeZone: dateZone, fetchedAt,
    day: dayCondition, night: nightCondition, low, high,
    precipitation: { daytime: precipitation(day.daytime.precipitation), nighttime: precipitation(day.nighttime.precipitation) },
    forecastStartAt: day.forecastStartTime, sources }
}
