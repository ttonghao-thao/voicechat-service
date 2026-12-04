import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'
import { addDays, calendarDate } from './weather.mjs'

const privateText = /内部|机密|保密|凭据|密钥|令牌|密码|客户资料|身份证|未公开|合同号|工单号|\b(?:internal|confidential|secret|private|password|credential|api[-_ ]?key|access[-_ ]?token|customer data)\b|(?:https?:\/\/|www\.)|\b\S+@\S+\.[\p{L}]{2,}\b|\b[A-Z]{1,4}\d{4,}\b|\b\d{7,}\b|\b[a-f0-9]{24,}\b/iu
const normalized = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

const newsTerms = /新闻|要闻|头条|快讯|资讯|\b(?:news|headlines)\b/iu
const historical = /去年|前年|往年|历史|\b(?:19|20)\d{2}(?!\d)|\b(?:historical|last year)\b/iu
const today = /今天|今日|\btoday\b/iu
const yesterday = /昨天|昨日|\byesterday\b/iu
const latest = /最新|实时|刚刚|\b(?:latest|real-time|breaking)\b/iu
const requestPrefix = /^(?:(?:请|麻烦你?|帮我|为我|联网|查询|查找|查一下|查一查|搜索|搜一下|检索)\s*)+/u
const timePrefix = /^(?:(?:(?:今天|今日|昨天|昨日|最新|实时|近期|刚刚|\d{4}(?:年\d{1,2}月\d{1,2}日|-\d{2}-\d{2}))\s*)+(?:的?\s*(?:发布|刊发|报道|公布))?的?\s*|(?:today(?:['’]s)?|yesterday(?:['’]s)?|latest|recent)\s+)/iu
// The model may copy both the subject and the request about how to report it.
// Keep the topic before the output instruction and verify it against each input.
const newsOutputInstruction = /[，,。；;]\s*(?:请)?(?:告诉我|给我|列出|简述|总结|说明)(?:[一二两三四五\d]+条)?(?:新闻|报道|(?:其|这些|它的)?(?:内容|来源|标题|要点|摘要))/u
const periods = {
  week: /本周|这周|(?:最近|过去|近)(?:一周|七天|7天)|\b(?:this week|past week|last seven days)\b/iu,
  month: /本月|这个月|(?:最近|过去|近)(?:一[个]?月|三十天|30天)|\b(?:this month|past month)\b/iu,
  year: /今年|(?:最近|过去|近)一年|\b(?:this year|past year)\b/iu,
}
const daysByRange = { day: 1, week: 7, month: 30, year: 365 }
const dateOnly = /^\d{4}-\d{2}-\d{2}$/

function refuse(ctx, reason, matches = {}) {
  ctx.record?.('backend.tool.restricted', { tool: 'web_search', reason, ...matches })
  const message = reason === 'query_not_in_current_input'
    ? '没能核对本轮公开搜索的查询词。请直接说要查的公开主题。'
    : '公开搜索需要已授权、可与当前输入核对的公开查询。'
  throw new ToolError('PUBLIC_SEARCH_RESTRICTED', message)
}

function searchWindow(args, text, now, timeZone, news) {
  const localDate = calendarDate(now, timeZone)
  const day = news && (today.test(text) ? localDate : yesterday.test(text) ? addDays(localDate, -1) : null)
  if (day) {
    // Tavily filters by its publish-date estimate. Allow adjacent UTC dates
    // here and enforce the session's calendar day when reading the results.
    return { day, parameters: { start_date: addDays(day, -1), end_date: addDays(day, 1) } }
  }
  const requested = news && Object.keys(periods).find(range => periods[range].test(text))
  const range = requested || (news && latest.test(text) ? 'day' : args.freshness) || (news ? 'day' : null)
  return range ? {
    earliest: now.valueOf() - daysByRange[range] * 86_400_000,
    parameters: { time_range: range },
  } : null
}

function publishDate(value, now, timeZone, window) {
  const stamp = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(stamp)) return null
  const onlyDay = dateOnly.test(value)
  const iso = new Date(stamp).toISOString()
  if (onlyDay && iso.slice(0, 10) !== value) return null
  const localDay = onlyDay ? value : calendarDate(new Date(stamp), timeZone)
  if (onlyDay ? localDay > calendarDate(now, timeZone) : stamp > now.valueOf()) return null
  if (window?.day && localDay !== window.day) return null
  if (window?.earliest !== undefined) {
    const outside = onlyDay ? localDay < calendarDate(new Date(window.earliest), timeZone) : stamp < window.earliest
    if (outside) return null
  }
  return iso
}

export async function searchWeb(args, ctx, config, fetchImpl) {
  if (!config.key) throw unavailable('公开搜索尚未配置。')
  const inputs = [ctx.originalTask, ctx.transcript].filter(Boolean).map(normalized)
  if (ctx.privateKnowledge || !ctx.publicSearch) refuse(ctx, 'search_not_allowed')
  if (!inputs.length) refuse(ctx, 'missing_current_input')
  if (privateText.test(normalized(args.query)) || inputs.some(input => privateText.test(input))) refuse(ctx, 'sensitive_input')
  const text = normalized(ctx.transcript || ctx.originalTask)
  const archive = historical.test(text) && !today.test(text) && !yesterday.test(text)
  const news = !archive && (args.topic === 'news' || newsTerms.test(text))
  const matches = value => inputs.every(input => input.includes(normalized(value)))
  let query = args.query
  if (!matches(query) || (news && newsOutputInstruction.test(query))) {
    // A temporal prefix can differ between Live's paraphrase and the ASR
    // text. Search only an exact shared topic and carry time as parameters.
    const topic = news ? query.split(newsOutputInstruction, 1)[0]
      .replace(requestPrefix, '').replace(timePrefix, '').replace(/[。！？!?]+$/u, '').trim() : ''
    if (topic.length < 3 || !matches(topic)) {
      refuse(ctx, 'query_not_in_current_input', {
        taskMatches: ctx.originalTask ? normalized(ctx.originalTask).includes(normalized(query)) : null,
        transcriptMatches: ctx.transcript ? normalized(ctx.transcript).includes(normalized(query)) : null,
      })
    }
    query = topic
  }
  const now = ctx.now || new Date()
  const timeZone = ctx.timeZone || 'UTC'
  const window = searchWindow(args, text, now, timeZone, news)
  const payload = await fetchJson(fetchImpl, config.url, {
    signal: ctx.signal,
    headers: { Authorization: `Bearer ${config.key}` },
    json: {
      query, search_depth: 'basic', max_results: 3,
      ...(news ? { topic: 'news' } : {}),
      ...(window ? { ...window.parameters, include_published_date: true, filter_by_published_date: true } : {}),
      include_answer: false, include_raw_content: false,
    },
  })
  if (!Array.isArray(payload?.results)) throw invalidResponse('Tavily')
  const sources = payload.results.flatMap(item => {
    const url = publicUrl(item?.url)
    const title = compactText(item?.title, 150)
    const excerpt = compactText(item?.content, 480)
    const publishedAt = publishDate(item?.published_date, now, timeZone, window)
    return url && title && excerpt && (publishedAt || !window)
      ? [{ title, url, excerpt, publishedAt }]
      : []
  }).slice(0, 3)
  if (sources.length) return { status: 'ok', sources }
  const message = window ? '没有查到这个时间范围内可核验的公开来源。' : '没有查到可核验的公开来源。'
  return { status: 'not_found', message, sources }
}
