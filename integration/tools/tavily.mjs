import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'
import { addDays, calendarDate, explicitTimeZone, spokenCount, spokenCountPattern, startOfDay, startOfLocalHour,
  startOfWeek, validDate } from '../time.mjs'

const privateText = /内部|机密|保密|凭据|密钥|令牌|密码|客户资料|身份证|未公开|合同号|工单号|\b(?:internal|confidential|secret|private|password|credential|api[-_ ]?key|access[-_ ]?token|customer data)\b|(?:https?:\/\/|www\.)|\b\S+@\S+\.[\p{L}]{2,}\b|\b[A-Z]{1,4}\d{4,}\b|\b\d{7,}\b|\b[a-f0-9]{24,}\b/iu
const normalized = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

const newsTerms = /新闻|要闻|头条|快讯|资讯|(?:最新|最近|过去|今天|昨天|上周).{0,40}(?:消息|动态|发生了什么.{0,12}事件)|\b(?:news|headlines)\b/iu
const historical = /去年|前年|往年|历史|\b(?:19|20)\d{2}(?!\d)|\b(?:historical|last year)\b/iu
const today = /今天|今日|\btoday\b/iu
const yesterday = /昨天|昨日|昨儿|\byesterday\b/iu
const latest = /最新|实时|刚刚|\b(?:latest|real-time|breaking)\b/iu
const priceRequest = /股价|股票.{0,24}(?:价格|报价|多少|收盘|行情)|最近交易日.{0,10}收盘价|\b(?:stock (?:price|quote)|share price|closing price)\b/iu
const closingAlternative = /(?:或者|或是|也可以(?:查)?)(?:它的)?\s*((?:最近|最新|上一|上一个)(?:一个)?(?:交易日)?(?:的)?收盘(?:价|报价))/u
const requestPrefix = /^(?:(?:请|麻烦你?|帮我|为我|给我|联网|查询|查找|查一下|查一查|搜索|搜一下|检索|查)\s*)+/u
const timePrefix = new RegExp(
  `^(?:(?:(?:昨天到今天|昨天至今天|今天上午|今日上午|今天|今日|昨天|昨日|昨儿|明天|明日|明儿|后天|最新|实时|近期|刚刚|本周|上周|本月|今年|(?:最近|过去|近)\\s*(?:${spokenCountPattern}|一)\\s*(?:个?小时|个?自然日|天|周|月)|\\d{4}(?:年\\d{1,2}月\\d{1,2}日|-\\d{2}-\\d{2}))\\s*)+(?:的?\\s*(?:发布|刊发|报道|公布))?的?\\s*|(?:today(?:['’]s)?|yesterday(?:['’]s)?|latest|recent|(?:past|last) \\d+ (?:hours?|(?:calendar )?days?))\\s+)`, 'iu',
)
// The model may copy both the subject and the request about how to report it.
// Keep the topic before the output instruction and verify it against each input.
const newsOutputInstruction = /[，,。；;]\s*(?:并|再)?\s*(?:请)?(?:告诉我|给我|说出|列出|简述|总结|说明)(?:[一二两三四五\d]+条)?(?:新闻|报道|(?:其|这些|它的)?(?:内容|来源|标题|要点|摘要))/u
const newsSubjectPrefix = /^(?:(?:新闻|报道)\s*)?(?:(?:有什么|有哪些|发生了什么|有啥|关于|有关)\s*)+/u
const newsSubjectSuffix = /(?:(?:有什么|有哪些|有啥)\s*|(?:(?:的\s*)?(?:相关|有关)\s*)?(?:的\s*)?)(?:新闻(?:报道)?|要闻|头条|快讯|资讯|报道|消息)(?:\s*[吗呢])?$/u
const newsHeading = /^(?:新闻|要闻|头条|快讯|资讯|报道)\s*(?:[:：]\s*|(?:关于|有关)\s*)/u
const simpleNews = /^(?<subject>[\p{L}\p{N}][\p{L}\p{N} .-]{1,59}?)(?:\s*(?:有什么|有哪些|有啥|的|相关))?\s*(?:新闻(?:报道)?|要闻|头条|快讯|资讯|报道|消息)(?:\s*[吗呢])?$/u
const daysByRange = { day: 1, week: 7, month: 30, year: 365 }
const countedWindow = new RegExp(
  `(?:最近|过去|近)\\s*(${spokenCountPattern})\\s*(?:个)?(小时|自然日|天)|\\b(?:past|last) (\\d+) (hours?|(?:calendar )?days?)\\b`, 'iu',
)

function newsTopic(text) {
  return text.split(newsOutputInstruction, 1)[0]
    .replace(requestPrefix, '').replace(timePrefix, '').replace(/[^\p{L}\p{N})）]+$/u, '').trim()
}

function newsSubject(topic) {
  return topic.replace(newsHeading, '').replace(newsSubjectPrefix, '').replace(newsSubjectSuffix, '').trim()
}

function newsSubjectKey(subject) {
  return normalized(subject)
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '')
    .replace(/^科技(?:圈|界|行业|领域)$/u, '科技')
}

export function currentNewsArgs(context) {
  const { originalTask, transcript } = context
  if (!originalTask || !transcript || !context.publicSearch || context.isPrivate?.() || context.privateKnowledge) return null
  const inputs = [originalTask, transcript].map(normalized)
  if (inputs.some(input => privateText.test(input) || requestedPublication(input)?.kind !== 'today')) return null
  // Only shortcut a complete, single-topic question. Compound requests still
  // go through the model and the same outbound verification.
  const subjects = inputs.map(input => {
    const topic = input.replace(requestPrefix, '').replace(timePrefix, '').replace(/[。！？!?]+$/u, '').trim()
    return topic.match(simpleNews)?.groups.subject?.trim()
  })
  const [taskSubject, spokenSubject] = subjects
  if (!taskSubject || !spokenSubject || newsSubjectKey(taskSubject) !== newsSubjectKey(spokenSubject)) return null
  if (subjects.some(subject => /什么|哪些|怎么|为什么|以及|并且|还有|顺便|不要|不查|而是|根据/u.test(subject))) return null
  // Use the spoken, verified scope. resolvePublicQuery still checks both
  // inputs, and publicationIntent uses the user's original calendar terms.
  return { query: `${spokenSubject}新闻`, topic: 'news' }
}

function requestedPublicFact(text) {
  const query = normalized(text).split(/[，,。；;]|(?<=历史|发展历程)(?:与|和|及)(?=(?:公司)?(?:成立|创立))/u, 1)[0].replace(requestPrefix, '')
    .replace(/^(?:please\s+)?(?:look up|search for|check|find|tell me about)\s+/iu, '')
    .replace(/[。！？!?.]+$/u, '')
  const factPatterns = [
    ['close', /^(.+?)(?:的)?(?:股票)?(?:(?:最近|最新|上一个|上一)(?:一个)?(?:交易日)?(?:的)?)?收盘(?:价|报价)(?:是(?:多少|多少钱))?$/u],
    ['close', /^(?:the )?(?:last (?:trading day'?s? )?)?closing (?:price|quote) (?:of|for) (.+)$/iu],
    ['quote', /^(.+?)(?:的)?(?:(?:(?:现在|当前|目前|最新)(?:的)?)?股票(?:(?:现在|当前|目前|最新)(?:的)?)?(?:价格|报价|(?:是)?(?:多少|多少钱))|(?:(?:现在|当前|目前|最新)(?:的)?)?(?:股价|股票价格)(?:是?(?:多少|多少钱))?)(?:一股)?$/u],
    ['quote', /^(?:what is (?:the )?)?(?:latest |current )?(?:stock price|stock quote|share price) (?:of|for) (.+)$/iu],
    ['quote', /^(.+?)(?:'s)? (?:current |latest )?(?:stock price|share price|stock quote)$/iu],
    ['founding', /^(.+?)(?:公司|企业)?(?:的)?(?:成立|创立|创办)(?:的)?(?:时间|日期|年份|年代|于哪年)$/u],
    ['history', /^(.+?)(?:公司|企业)?(?:的)?(?:发展历程|发展历史|公司历史|企业历史|历史沿革|历史)$/u],
    ['history', /^(?:(?:company|corporate) )?history of (.+)$/iu],
    ['history', /^(.+?)(?:'s)? (?:company |corporate )?history$/iu],
  ]
  for (const [kind, pattern] of factPatterns) {
    const subject = query.match(pattern)?.[1]?.trim()
    if (subject?.length >= 2) {
      // Compare the full entity, including qualifiers. No inferred translation,
      // abbreviation or cross-language alias is sent to the public service.
      return { kind, query, subject: subject.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '') }
    }
  }
  return null
}

function refuse(ctx, reason, matches = {}) {
  ctx.record?.('backend.tool.restricted', { tool: 'web_search', reason, ...matches })
  const message = reason === 'query_not_in_current_input'
    ? '没能核对本轮公开搜索的查询词。请直接说要查的公开主题。'
    : '公开搜索需要已授权、可与当前输入核对的公开查询。'
  throw new ToolError('PUBLIC_SEARCH_RESTRICTED', message)
}

export function resolvePublicQuery(args, ctx) {
  const task = normalized(ctx.originalTask || '')
  const transcript = normalized(ctx.transcript || '')
  const inputs = [task, transcript].filter(Boolean)
  if (ctx.privateKnowledge || !ctx.publicSearch) refuse(ctx, 'search_not_allowed')
  if (!inputs.length) refuse(ctx, 'missing_current_input')
  const queryKey = normalized(args.query)
  if (privateText.test(queryKey) || inputs.some(input => privateText.test(input))) refuse(ctx, 'sensitive_input')
  const text = transcript || task
  const taskFact = requestedPublicFact(text)
  const matches = value => inputs.every(input => input.includes(normalized(value)))
  const unmatched = () => refuse(ctx, 'query_not_in_current_input', {
    taskMatches: task ? task.includes(queryKey) : null,
    transcriptMatches: transcript ? transcript.includes(queryKey) : null,
  })
  if (taskFact) {
    const candidate = requestedPublicFact(args.query)
    const alternateClose = taskFact.kind === 'quote' ? text.match(closingAlternative)?.[1] : null
    const sameFact = (other, similar) => other?.subject === taskFact.subject
      && (other.kind === taskFact.kind || (similar && other.kind === 'quote' && taskFact.kind === 'close')
        || (similar && other.kind === 'close' && alternateClose)
        || (similar && other.kind === 'founding' && taskFact.kind === 'history' && /成立|创立|founded/iu.test(text)))
    if (!inputs.every(input => sameFact(requestedPublicFact(input), true)) || !sameFact(candidate, true)) unmatched()
    const useAlternateClose = alternateClose && candidate.kind === 'close'
    return { query: useAlternateClose ? `${taskFact.subject} ${alternateClose}` : taskFact.query, text,
      news: false, fact: useAlternateClose ? 'close' : taskFact.kind,
      verification: matches(args.query) ? 'literal' : 'normalized' }
  }

  const archive = inputs.some(input => historical.test(input)) && !inputs.some(input => today.test(input) || yesterday.test(input))
  // ASR may contain the topic but omit "新闻". The native task can still
  // establish the format; every outbound term must match the current inputs.
  const news = !archive && (args.topic === 'news' || inputs.some(input => newsTerms.test(input)))
  if (news) {
    const topics = inputs.map(newsTopic)
    // A literal substring may drop a region or other qualifier shared by the
    // inputs. For explicit news phrases, also compare the complete subjects.
    if (topics.every(topic => newsSubjectSuffix.test(topic) || newsHeading.test(topic))) {
      const subject = newsSubjectKey(newsSubject(newsTopic(queryKey)))
      if (!topics.every(topic => newsSubjectKey(newsSubject(topic)) === subject)) unmatched()
    }
  }
  let query = args.query
  let verification = 'literal'
  if (!matches(query) || (news && newsOutputInstruction.test(query))) {
    const topic = news ? newsTopic(query) : ''
    if (topic.length >= 2 && matches(topic)) {
      query = topic
    } else {
      // News wording can surround the subject, as in "关于比特币的新闻".
      const subject = newsSubject(topic)
      const subjectKey = newsSubjectKey(subject)
      const trustedSubjects = inputs.map(input => newsSubject(newsTopic(input)))
      if (subjectKey.length < 2 || !trustedSubjects.every(value => newsSubjectKey(value) === subjectKey)) unmatched()
      query = trustedSubjects.at(-1)
    }
    if (privateText.test(normalized(query))) refuse(ctx, 'sensitive_input')
    verification = 'normalized'
  }
  return { query, text, news, verification, fact: priceRequest.test(text) ? 'quote' : undefined }
}

function requestedPublication(text) {
  const counted = text.match(countedWindow)
  if (counted) return { kind: /小时|hour/iu.test(counted[2] || counted[4]) ? 'last_hours' : 'last_calendar_days', count: spokenCount(counted[1] || counted[3]) }
  const dates = [...text.matchAll(/(\d{4})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})(?:日)?/gu)].map(match =>
    `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`)
  if (dates.length) return { kind: 'absolute', start: dates[0], through: dates[1] }
  if (/(?:昨天|昨日|昨儿)\s*(?:到|至|[-~～—])\s*(?:今天|今日)|\byesterday (?:through|to) today\b/iu.test(text)) {
    return { kind: 'yesterday_through_today' }
  }
  if (/(?:今天|今日)(?:的)?上午|\bthis morning\b/iu.test(text)) return { kind: 'today_morning' }
  if (today.test(text)) return { kind: 'today' }
  if (yesterday.test(text)) return { kind: 'yesterday' }
  if (/本周|这周|\bthis week\b/iu.test(text)) return { kind: 'this_week' }
  if (/上周|上星期|\blast week\b/iu.test(text)) return { kind: 'last_week' }
  if (/本月|这个月|\bthis month\b/iu.test(text)) return { kind: 'this_month' }
  if (/今年|\bthis year\b/iu.test(text)) return { kind: 'this_year' }
  const rolling = /过去一周|最近一周|\bpast week\b/iu.test(text) ? 'week'
    : /过去一个月|最近一个月|\bpast month\b/iu.test(text) ? 'month'
      : /过去一年|最近一年|\bpast year\b/iu.test(text) ? 'year' : null
  return rolling ? { kind: 'last_hours', count: daysByRange[rolling] * 24 } : null
}

function publicationIntent(args, text, news, nativeTask) {
  const primary = requestedPublication(nativeTask || '')
  const reference = requestedPublication(text)
  if (primary && reference && JSON.stringify(primary) !== JSON.stringify(reference)) {
    throw new ToolError('SEARCH_RANGE_INVALID', '这次查询的发布时间范围不明确，请确认要查哪几天。')
  }
  const rolling = latest.test(text) || latest.test(nativeTask || '') ? 'day' : args.freshness || (news ? 'day' : null)
  return primary || reference || args.publication || (rolling && { kind: 'last_hours', count: daysByRange[rolling] * 24 }) || null
}

function searchWindow(intent, anchor, timeZone) {
  if (!intent) return null
  const { kind, count } = intent
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > (kind === 'last_hours' ? 8760 : 365))) {
    throw new ToolError('SEARCH_RANGE_INVALID', '请确认要查的发布时间范围。')
  }
  if (kind === 'last_hours') return { start: anchor - count * 3_600_000, end: anchor }
  if (!timeZone) throw new ToolError('SEARCH_TIMEZONE_REQUIRED', '请确认要按哪个时区计算发布日期。')
  const localDate = calendarDate(anchor, timeZone)
  let first = localDate
  let through = localDate
  if (kind === 'yesterday') first = through = addDays(localDate, -1)
  if (kind === 'yesterday_through_today') first = addDays(localDate, -1)
  if (kind === 'last_calendar_days') first = addDays(localDate, 1 - count)
  if (kind === 'this_week' || kind === 'last_week') first = startOfWeek(localDate)
  if (kind === 'last_week') {
    through = addDays(first, -1)
    first = addDays(first, -7)
  }
  if (kind === 'this_month') first = `${localDate.slice(0, 7)}-01`
  if (kind === 'this_year') first = `${localDate.slice(0, 4)}-01-01`
  if (kind === 'absolute') {
    first = intent.start
    through = intent.through || first
    if (validDate(first) && validDate(through) && first >= localDate && through > localDate) {
      throw new ToolError('SEARCH_FUTURE_UNSUPPORTED', '未来发布的新闻还无法查询。可以查询已经发布的报道。')
    }
    if (!validDate(first) || !validDate(through) || through < first || through > localDate
      || Date.parse(through) - Date.parse(first) > 366 * 86_400_000) {
      throw new ToolError('SEARCH_RANGE_INVALID', '请确认有效的发布日期范围。')
    }
  }
  const end = kind === 'today_morning' ? startOfLocalHour(through, timeZone, 12) : startOfDay(addDays(through, 1), timeZone)
  return { first, through, start: startOfDay(first, timeZone), end: Math.min(end, anchor), timeRequired: kind === 'today_morning' }
}

function publishDate(value, now, timeZone, window) {
  if (validDate(value)) {
    if (value > calendarDate(now, timeZone)) return null
    if (!window) return value
    if (window.timeRequired) return null
    if (window.first) return value >= window.first && value <= window.through ? value : null
    return startOfDay(value, timeZone) >= window.start && startOfDay(addDays(value, 1), timeZone) <= window.end ? value : null
  }
  const stamp = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(stamp) || stamp > now.valueOf() || (window && (stamp < window.start || stamp >= window.end))) return null
  const date = new Date(stamp)
  const isoWithZone = validDate(value.slice(0, 10)) && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/iu.test(value)
  return isoWithZone || date.toUTCString() === value ? date.toISOString() : null
}

export async function searchWeb(args, ctx, config, fetchImpl) {
  if (!config.key) throw unavailable('公开搜索尚未配置。')
  const { query, text, news, fact, verification } = resolvePublicQuery(args, ctx)
  ctx.record?.('backend.tool.public_query', { tool: 'web_search', verification, fact })
  if (news && /(?:明天|明日|明儿|后天|未来\s*新闻|尚未发布|\b(?:tomorrow|day after tomorrow)\b)/iu.test(text)
    && !today.test(text) && !yesterday.test(text)) {
    throw new ToolError('SEARCH_FUTURE_UNSUPPORTED', '未来发布的新闻还无法查询。可以查询已经发布的报道。')
  }
  const now = ctx.now
  const zoneMentioned = /时区|\b(?:time\s?zone|UTC|GMT)\b|\w+\/[\w+-]+/iu.test(text)
  const explicit = zoneMentioned ? explicitTimeZone(text) : null
  if (explicit?.invalid) throw new ToolError('SEARCH_TIMEZONE_REQUIRED', '请确认要按哪个时区计算发布日期。')
  const requestedZone = explicit?.zone || ctx.timeZone
  const timeZone = requestedZone || 'UTC'
  // A company founding date or trading date is a requested fact. The
  // provider's published_date only describes the source page.
  const intent = fact ? null : publicationIntent(args, text, news, ctx.originalTask)
  const window = searchWindow(intent, ctx.requestReceivedAt ?? now.valueOf(), requestedZone)
  const range = window ? {
    start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), timezone: timeZone,
    kind: intent.kind,
  } : null
  if (range) ctx.record?.('backend.tool.time_resolved', { tool: 'web_search', timeIntent: intent, range,
    timeZoneSource: explicit?.zone ? 'request' : ctx.timeZoneSource || 'utc_fallback' })
  // Fetch with a wider date filter and enforce the half-open interval locally.
  // Tavily filters by the estimated publication date without a user IANA timezone.
  const dates = window ? {
    start_date: addDays(window.first || range.start.slice(0, 10), -1),
    end_date: addDays(window.through || range.end.slice(0, 10), 1),
  } : {}
  const request = {
    query, search_depth: 'basic', max_results: 3,
    ...(news ? { topic: 'news' } : {}),
    ...dates, include_published_date: true, ...(window ? { filter_by_published_date: true } : {}),
    include_answer: false, include_raw_content: false,
  }
  if (ctx.diagnosticEnabled?.()) ctx.capture?.('tavily_request', request)
  const payload = await fetchJson(fetchImpl, config.url, {
    signal: ctx.signal, headers: { Authorization: `Bearer ${config.key}` }, json: request,
  })
  if (ctx.diagnosticEnabled?.()) ctx.capture?.('tavily_response', payload)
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
  const evidence = { fetchedAt: ctx.clock.now().toISOString(), publicationRange: range, timezone: timeZone,
    dateMeaning: 'source_publication', ...(news && { topic: 'news' }) }
  if (fact === 'quote' || fact === 'close') {
    // Tavily excerpts do not provide structured, exchange-attributed quotes.
    // Keep source metadata for audit and withhold unverified prices from speech.
    return { status: sources.length ? 'partial' : 'not_found', ...evidence, quoteUnverified: true,
      message: '已检索公开信息，未取得可核验的价格、币种、交易日期及报价时间。',
      sources: sources.map(({ url, publishedAt }) => ({ url, publishedAt, title: new URL(url).hostname })) }
  }
  if (sources.length) return { status: 'ok', ...evidence, sources }
  const message = window ? '没有查到这个时间范围内可核验的公开来源。' : '没有查到可核验的公开来源。'
  return { status: 'not_found', ...evidence, message, sources }
}
