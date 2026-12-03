import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'

const offsetDays = new Map([
  ['今天', 0], ['today', 0], ['现在', 0], ['now', 0],
  ['明天', 1], ['tomorrow', 1], ['后天', 2], ['day after tomorrow', 2], ['the day after tomorrow', 2],
])

export function calendarDate(stamp, timeZone) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(stamp)
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${fields.year}-${fields.month}-${fields.day}`
}

export function addDays(iso, days) {
  const utc = new Date(`${iso}T00:00:00Z`)
  utc.setUTCDate(utc.getUTCDate() + days)
  return utc.toISOString().slice(0, 10)
}

function resolveDate(value, zone, now) {
  const days = offsetDays.get(value.toLowerCase())
  if (days !== undefined) {
    if (zone) return addDays(calendarDate(now, zone), days)
    throw new ToolError('WEATHER_TIMEZONE_REQUIRED', '请确认要按哪个时区计算日期。')
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value) {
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
  const now = ctx.now || new Date()
  const date = resolveDate(args.date, ctx.timeZone, now)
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
  let today
  try { today = calendarDate(now, place.tz) } catch { throw invalidResponse('QWeather GeoAPI') }
  if (date < today || date > addDays(today, 9)) {
    throw new ToolError('WEATHER_DATE_OUT_OF_RANGE', '天气接口只提供当地当天及之后九天的数据。')
  }
  const current = date === today
  const path = `/weather/v1/${current ? 'current' : 'daily'}/${Number(place.lat)}/${Number(place.lon)}`
  const payload = await get(path, { lang, localTime: 'true', ...(current ? {} : { days: '10' }) })
  const attributions = payload?.metadata?.attributions
  if (!Array.isArray(attributions) || !attributions.length || !attributions.every(publicUrl)) {
    throw invalidResponse('QWeather')
  }
  const sources = attributions.slice(0, 3).map(url => ({ title: 'QWeather', url: publicUrl(url) }))
  const asDate = value => {
    const stamp = typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? new Date(value) : new Date(NaN)
    return Number.isFinite(stamp.valueOf()) ? calendarDate(stamp, place.tz) : ''
  }
  if (current) {
    const temperature = metric(payload.temperature, ['°C', '°F'])
    const condition = compactText(payload.condition?.text, 80)
    if (!temperature || !condition || asDate(payload.validTime) !== date
      || Math.abs(Date.parse(payload.validTime) - now.valueOf()) > 3600000) {
      throw invalidResponse('QWeather 实况')
    }
    return { status: 'ok', place: locationLabel(place), date, condition,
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
  return { status: 'ok', place: locationLabel(place), date,
    day: dayCondition, night: nightCondition, low, high,
    precipitation: { daytime: precipitation(day.daytime.precipitation), nighttime: precipitation(day.nighttime.precipitation) },
    observedAt: day.forecastStartTime, sources }
}
