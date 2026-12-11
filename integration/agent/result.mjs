import { addDays, calendarDate, spokenCount, spokenCountPattern } from '../time.mjs'

export function runError(code, message, status = 'error') {
  return Object.assign(new Error(message), { code, publicMessage: true, businessStatus: status })
}

export function businessStatus(result) {
  if (result.ok) {
    return { ok: 'success', partial: 'partial', clarify: 'need_clarification', not_found: 'no_result', conflict: 'no_result' }[result.status] || 'error'
  }
  if (result.errorCode === 'TOOL_TIMEOUT') return 'timeout'
  if (result.errorCode === 'TOOL_CANCELLED') return 'cancelled'
  if (/FORBIDDEN|PUBLIC_SEARCH_RESTRICTED/u.test(result.errorCode)) return 'unauthorized'
  if (/NOT_CONFIGURED|UNSUPPORTED|OUT_OF_RANGE/u.test(result.errorCode)) return 'unsupported'
  if (/TIMEZONE|DATE_INVALID|RANGE_INVALID/u.test(result.errorCode)) return 'need_clarification'
  return 'error'
}

export function outcomeMessage(result, status) {
  return result.message || result.data?.message || ({
    no_result: '没有查到可核验的信息。',
    need_clarification: '请补充查询所需的条件。',
    unsupported: '当前查询能力不支持此请求。',
    unauthorized: '当前会话没有该查询权限。',
  })[status] || '查询暂时未能完成，请稍后重试。'
}

export function resultSources(outcomes) {
  return outcomes.flatMap(outcome => outcome.sources || []).slice(0, 20).map(source => ({
    ...(source.title ? { title: source.title } : {}),
    ...(source.url ? { url: source.url } : {}),
    ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
    ...(source.publisher ? { publisher: source.publisher } : {}),
    ...(source.document_id ? { documentId: source.document_id, chunkId: source.chunk_id } : {}),
  }))
}

function weatherSpeech(data, english) {
  const temp = ({ value, unit }) => `${value}${english ? ` degrees ${unit === '°F' ? 'Fahrenheit' : 'Celsius'}`
    : unit === '°F' ? '华氏度' : '摄氏度'}`
  return (data.forecasts || [data]).map(day => {
    const heading = `${data.place} ${day.date}`
    if (day.temperature) return english ? `${heading}, ${day.condition}, ${temp(day.temperature)}.`
      : `${heading}，${day.condition}，实况气温${temp(day.temperature)}。`
    const rain = day.precipitation?.daytime?.probability
    if (english) return `${heading}, ${day.day}, high ${temp(day.high)}, low ${temp(day.low)}${rain == null ? '' : `, ${Math.round(rain * 100)} percent chance of daytime precipitation`}.`
    return `${heading}，白天${day.day}，夜间${day.night}，最高${temp(day.high)}，最低${temp(day.low)}${rain == null ? '' : `，白天降水概率${Math.round(rain * 100)}%`}。`
  })
}

export function canonicalWeather(outcomes, english, comparison) {
  const locations = outcomes.map(({ value }) => value.data)
  const facts = locations.flatMap(data => weatherSpeech(data, english))
  const forecasts = locations.flatMap(data => (data.forecasts || [data]).map(day => ({ ...day, place: data.place })))
  const [first, second] = forecasts
  if (comparison !== false && forecasts.length === 2 && [first, second].every(data => data.high && data.low)
    && first.high.unit === second.high.unit && first.low.unit === second.low.unit) {
    const order = [Math.sign(first.high.value - second.high.value), Math.sign(first.low.value - second.low.value)]
    if (!order.some(Boolean)) {
      facts.push(english ? 'The forecast high and low temperatures are the same.' : '两项预报的最高温和最低温相同。')
    } else if (order.every(value => value >= 0) || order.every(value => value <= 0)) {
      const firstIsWarmer = order.every(value => value >= 0)
      const selected = firstIsWarmer === (comparison === 'warmer') ? first : second
      facts.push(english ? `${selected.place} ${selected.date} is ${comparison === 'warmer' ? 'warmer' : 'cooler'}.`
        : `${selected.place} ${selected.date}${comparison === 'warmer' ? '更暖' : '更冷'}。`)
    } else {
      facts.push(english ? 'The high and low temperatures do not identify a single colder forecast.' : '按最高温和最低温比较，无法得出同一个更冷的结论。')
    }
  }
  return facts.join(' ')
}

export const verifiedOutcome = outcome => outcome.executed && ['success', 'partial'].includes(outcome.status)

export function weatherFacts(outcomes) {
  return new Set(outcomes.filter(outcome => verifiedOutcome(outcome) && outcome.tool === 'get_weather')
    .flatMap(({ value: { data } }) => (data.forecasts || [data]).map(day => `${data.place}:${day.date}`))).size
}

export function canonicalFacts(outcomes, request, english) {
  const dates = outcomes.filter(outcome => outcome.tool === 'get_current_datetime').map(outcome => outcome.value.data.spoken).filter(Boolean)
  const weather = outcomes.filter(({ tool, value: { data } }) => tool === 'get_weather' && data.place
    && (data.temperature || data.high && data.low || data.forecasts?.length))
  if (weather.length) dates.push(canonicalWeather(weather, english,
    request.compareWeather ? request.warmer ? 'warmer' : 'cooler' : false))
  return dates.join(' ')
}

export function sourceSummary(outcomes, english) {
  const publicSources = outcomes.filter(outcome => outcome.tool === 'web_search').flatMap(({ value }) => value.sources)
  if (!publicSources.length) return ''
  // Attribute the source pages explicitly. A publication date describes the
  // page and never establishes the date of the fact reported by that page.
  const titles = publicSources.slice(0, 3).map(({ url, publishedAt }) => {
    const host = typeof url === 'string' && URL.parse(url)?.hostname
    return host && `${host}${publishedAt ? `（${english ? 'published' : '刊发'} ${publishedAt.slice(0, 10)}）` : ''}`
  }).filter(Boolean)
  return titles.length ? `${english ? 'Sources found' : '已找到公开来源'}：${titles.join('、')}。` : ''
}

export const isNewsOutcome = ({ tool, value }) => tool === 'web_search' && value.data?.topic === 'news'

const newsCount = new RegExp(`(${spokenCountPattern})\\s*(?:条|篇|则)\\s*(?:科技|财经|体育|国际|国内)?(?:新闻|报道|要闻|头条)`, 'u')
const countWithAttribution = new RegExp(`(?:说出?|讲|播报|告诉我|给我|列出)(${spokenCountPattern})\\s*(?:条|篇|则)[，,]?\\s*(?:和|及|以及)(?:它|他|其)的?来源`, 'u')
const sourceCount = new RegExp(`(${spokenCountPattern})\\s*(?:条|个|家)\\s*(?:可靠|公开)?来源`, 'u')
const englishNewsCount = /\b(\d+|one|two|three)\s+(?:news (?:items?|stories)|headlines?|reports?)\b/iu
const englishSourceCount = /\b(\d+|one|two|three)\s+sources?\b/iu
const requestedArticleDetails = /摘要|详述|详细|解读|(?:报道|新闻)(?:的)?(?:具体)?内容|\b(?:summari[sz]e|summary|details)\b/iu

export function newsDetailLimit(request, english) {
  if (![request.text, request.nativeTask].some(text => text && requestedArticleDetails.test(text))) return ''
  return english ? 'I could verify the published headlines. I have not verified the full articles.'
    : '本轮核对了刊发标题，报道正文和细节还需要核实。'
}

function newsCountValue(match) {
  const count = match?.[1]?.toLowerCase()
  const requested = count ? (({ one: 1, two: 2, three: 3 })[count] ?? spokenCount(count)) : undefined
  return requested > 0 ? requested : undefined
}

export function newsReportLimits(request) {
  // Sophon can insert a full stop between characters of a single phrase.
  const inputs = [request.text, request.nativeTask].filter(Boolean).map(text => text.normalize('NFKC').replaceAll('。', ''))
  const requestedLimit = (...patterns) => Math.min(Infinity,
    ...inputs.flatMap(text => patterns.map(pattern => newsCountValue(text.match(pattern)) ?? Infinity)))
  const sourcesLimit = requestedLimit(sourceCount, englishSourceCount)
  const newsLimit = requestedLimit(newsCount, englishNewsCount, countWithAttribution)
  const limit = Number.isFinite(newsLimit) ? newsLimit
    : Number.isFinite(sourcesLimit) ? sourcesLimit : request.defaultNewsCount ?? Infinity
  return { limit, sourcesLimit }
}

export function newsReports(outcomes, request, english) {
  const { limit, sourcesLimit } = newsReportLimits(request)
  const seenTitles = new Set()
  const seenHosts = new Set()
  const reports = []
  for (const { value } of outcomes.filter(isNewsOutcome)) {
    const { fetchedAt, timezone, publicationRange } = value.data
    const fetchedMs = Date.parse(fetchedAt)
    const checkedOn = Number.isFinite(fetchedMs) ? calendarDate(fetchedMs, timezone) : null
    for (const { url, title, publishedAt, publisher } of value.sources) {
      if (reports.length >= limit) break
      const host = typeof url === 'string' && URL.parse(url)?.hostname
      if (!host || !title || !publishedAt || seenTitles.has(title)
        || (!seenHosts.has(host) && seenHosts.size >= sourcesLimit)) continue
      seenTitles.add(title)
      seenHosts.add(host)
      const date = publishedAt.length === 10 ? publishedAt : new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date(publishedAt))
      const source = publisher || host
      const relative = checkedOn && (date === addDays(checkedOn, -1) ? '昨天'
        : date === addDays(checkedOn, -2) ? '前天' : null)
      const today = checkedOn ? date === checkedOn : publicationRange?.kind === 'today'
      const speech = english ? `${source} published “${title}” on ${date}.`
        : today ? `${source}今天发布的报道，标题是《${title}》。`
          : relative ? `${relative}（${date}），${source}刊发的报道标题是《${title}》。`
          : `${source}在${date}刊发的报道，标题是《${title}》。`
      reports.push({ title, publisher, spokenDay: today ? '今天' : relative, speech })
    }
  }
  return reports
}

export const newsHeadlines = (outcomes, request, english) =>
  newsReports(outcomes, request, english).map(report => report.speech).join(' ')
