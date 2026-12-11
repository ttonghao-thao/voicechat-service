import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { loadToolConfig } from '../integration/config.mjs'
import { createBusinessTools } from '../integration/tools/index.mjs'
import { extractPublisherMetadata } from '../integration/tools/publisher.mjs'
import { currentNewsArgs, currentPublicSearchArgs, resolvePublicQuery } from '../integration/tools/tavily.mjs'
import { SafeUrlFetcher } from 'qwen-audio-agent/safe-url-fetcher'
import { kbId } from './fixtures.mjs'

const secondaryKb = '01234567-89ab-4def-8123-456789abcde0'
const serviceConfig = () => loadToolConfig({
  QWEATHER_API_BASE_URL: 'https://weather.fixture', QWEATHER_API_KEY: 'weather-fixture',
  CUEKB_API_BASE_URL: 'https://knowledge.fixture', CUEKB_API_KEY: 'cuekb-fixture',
  CUEKB_OWNER_KB_IDS: JSON.stringify({ user_alpha: [kbId] }),
  TAVILY_API_KEY: 'tavily-fixture', TOOL_TIMEOUT_MS: '250',
})
const context = () => ({
  ownerId: 'user_alpha', signal: new AbortController().signal, timeZone: 'Asia/Shanghai',
  locale: 'zh-CN', now: new Date('2026-11-28T13:00:00Z'),
})

function publisherDates(dates, key = url => Number(new URL(url).pathname.match(/\d+$/u)[0])) {
  return async url => {
    const value = dates()[key(url)]
    const html = value ? `<head><meta name="PubDate" content="${value}"></head>` : '<head></head>'
    return { url, ...extractPublisherMetadata(html, url) }
  }
}

test('publisher dates come from article metadata and exclude modified and unrelated dates', () => {
  const url = 'https://example.test/news'
  const html = `<html><head><meta name="PubDate" content="2026-12-09 09:05">
    <meta property="article:modified_time" content="2026-12-10T10:00:00+08:00">
    <meta name="SiteName" content="新闻来源">
    <script type="application/ld+json">{"@graph":[
      {"@type":"NewsArticle","url":"/other","datePublished":"2026-12-10"},
      {"@type":"NewsArticle","url":"/news","datePublished":"2026-12-09T09:05:00+08:00","headline":"原网页标题"}
    ]}</script></head><body><p>活动在 2026 年 12 月 10 日举行。</p></body></html>`
  assert.deepEqual(extractPublisherMetadata(html, url), {
    dates: ['2026-12-09', '2026-12-09T01:05:00.000Z'], title: '原网页标题', publisher: '新闻来源',
  })
})

test('publisher checks include a visibly labelled date without using the article event date', () => {
  const url = 'https://example.test/news'
  const html = `<head><meta property="article:published_time" content="2026-12-10T09:00:00+08:00"></head>
    <body><nav>发布日期 2025-01-01</nav><article><h1>报道</h1>
    <p>发布日期：<span>2026年12月09日</span></p><p>活动时间：2026年12月10日</p></article></body>`
  assert.deepEqual(extractPublisherMetadata(html, url).dates, ['2026-12-10T01:00:00.000Z', '2026-12-09'])
})

test('Eastmoney article byline verifies its own visible publication date', () => {
  const html = '<body><div id="topbox"><div class="infos"><div>2026年12月11日 08:06</div>'
    + '<div>来源：财联社</div></div></div><article>事件发生于2026年12月10日</article></body>'
  assert.deepEqual(extractPublisherMetadata(html, 'https://finance.eastmoney.com/a/202612113953027944.html').dates, ['2026-12-11'])
  assert.deepEqual(extractPublisherMetadata(html, 'https://test.example/a/202612113953027944.html').dates, [])
  assert.deepEqual(extractPublisherMetadata(html.replace('来源：', '活动：'), 'https://finance.eastmoney.com/a/123.html').dates, [])
})

test('newspaper edition indexes do not provide individual article publication dates', () => {
  const html = '<head><meta name="publishdate" content="2026年12月11日"></head>'
  assert.deepEqual(extractPublisherMetadata(html, 'https://zqb.cyol.com/pc/layout/202612/11/node_08.html'),
    { dates: [], article: false })
  assert.deepEqual(extractPublisherMetadata(html, 'https://zqb.cyol.com/pc/content/202612/11/content_123456.html').dates,
    ['2026-12-11'])
})

test('Sohu article URL supplies the site name when the original page omits publisher metadata', () => {
  const html = '<head><meta name="publishdate" content="2026-12-11"></head>'
  assert.equal(extractPublisherMetadata(html, 'https://www.sohu.com/a/1113181553_122542964').publisher, '搜狐')
  assert.equal(extractPublisherMetadata(html, 'https://www.sohu.com/news/').publisher, undefined)
})

test('publisher HTML reader limits article URLs to standard public HTTPS domains', async () => {
  const reader = new SafeUrlFetcher()
  for (const url of ['http://example.test/article', 'https://example.test:7443/article', 'https://127.0.0.1/article']) {
    await assert.rejects(reader.fetch(url, { rawHtml: true }), { code: 'unsupported_article_url' })
  }
  await assert.rejects(reader.fetch('https://localhost/article', { rawHtml: true }), { code: 'private_network_forbidden' })
})

test('dated news with conflicting publisher dates or failed reads yields no headline', async () => {
  const tools = createBusinessTools(serviceConfig(), {
    async publisherReader(url) {
      if (url.endsWith('/missing')) throw new Error('unavailable')
      return { url, dates: ['2026-12-09', '2026-12-10'] }
    },
    fetchImpl: async () => Response.json({ results: ['conflict', 'missing'].map(path => ({
      title: path, content: '受控摘要', url: `https://example.test/${path}`, published_date: '2026-12-10',
    })) }),
  })
  const result = await tools.execute('web_search', { query: '科技新闻' }, { ...context(), publicSearch: true,
    originalTask: '今天的科技新闻', now: new Date('2026-12-10T07:16:36Z') })
  assert.equal(result.status, 'not_found')
  assert.deepEqual(result.sources, [])
  assert.match(result.data.message, /新闻原网页/u)
})

test('Live single-report verification stops unfinished reads only after accepting a publisher date', async () => {
  const reads = []
  const events = []
  const tools = createBusinessTools(serviceConfig(), {
    async publisherReader(url, { signal }) {
      reads.push(url)
      if (url.endsWith('/slow')) {
        await delay(500, undefined, { signal })
        assert.fail('the unrelated publisher should no longer be awaited')
      }
      return { url, dates: [url.endsWith('/old') ? '2026-12-08' : '2026-12-10'] }
    },
    fetchImpl: async () => Response.json({ results: ['old', 'slow', 'verified'].map(path => ({
      title: path, url: `https://example.test/${path}`, content: '受控摘要',
    })) }),
  })
  const result = await tools.execute('web_search', { query: '科技新闻' }, { ...context(),
    originalTask: '今天的科技新闻', now: new Date('2026-12-10T07:16:36Z'),
    publicSearch: true, preferFirstNewsSource: true, record: (type, payload) => events.push({ type, ...payload }),
  })
  assert.deepEqual(result.sources.map(source => source.title), ['verified'])
  assert.equal(reads.length, 3)
  assert.deepEqual(events.find(event => event.type === 'backend.tool.news_publication').counts,
    { outside_window: 1, not_needed: 1, verified: 1 })
})

test('QWeather resolves the forecast date in the city timezone and preserves attribution and weather facts', async () => {
  const service = serviceConfig()
  const seen = []
  const tools = createBusinessTools(service, { fetchImpl: async (address, request) => {
    const url = new URL(address)
    seen.push({ url, request })
    if (url.pathname === '/geo/v2/city/lookup') {
      return Response.json({ code: '200', location: [{
        id: '101010100', name: '北京', adm1: '北京', country: '中国', tz: 'Asia/Shanghai', lat: '39.92', lon: '116.41',
      }] })
    }
    return Response.json({ metadata: { attributions: ['https://www.qweather.com/'] }, days: [{
      forecastStartTime: '2026-11-29T07:00:00+08:00',
      temperatureMin: { value: 0, unit: '°C' }, temperatureMax: { value: 9, unit: '°C' },
      daytime: { condition: { text: '晴' } }, nighttime: { condition: { text: '阴' } },
    }] })
  } })
  const result = await tools.execute('get_weather', { city: '北京', date: '明天' }, context())
  assert.equal(result.status, 'ok')
  assert.equal(result.data.date, '2026-11-29')
  assert.equal(result.data.timezone, 'Asia/Shanghai')
  assert.equal(result.data.forecastStartAt, '2026-11-29T07:00:00+08:00')
  assert.ok(result.data.fetchedAt)
  assert.equal(result.data.low.value, 0)
  assert.equal(result.sources[0].title, 'QWeather')
  assert.equal(seen[0].request.headers['X-QW-Api-Key'], 'weather-fixture')
  assert.equal(seen[0].url.searchParams.get('location'), '北京')
  assert.equal(seen[1].url.pathname, '/weather/v1/daily/39.92/116.41')
  const invalid = await tools.execute('get_weather', { city: '北京', date: '2026-02-30' }, context())
  assert.equal(invalid.errorCode, 'WEATHER_DATE_INVALID')
  assert.equal(seen.length, 2)
})

test('QWeather anchors tomorrow before a queue crosses local midnight and honors the requested date basis', async () => {
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async address => {
    const url = new URL(address)
    const beijing = url.searchParams.get('location') === '北京'
    if (url.pathname.startsWith('/geo/')) return Response.json({ code: '200', location: [beijing
      ? { id: '101010100', name: '北京', country: '中国', tz: 'Asia/Shanghai', lat: 39.9, lon: 116.4 }
      : { id: '2643743', name: '伦敦', country: '英国', tz: 'Europe/London', lat: 51.5, lon: -0.12 }] })
    const london = url.pathname.includes('/51.5/')
    return Response.json({ metadata: { attributions: ['https://www.qweather.com/'] }, days: [1, 2].map(day => ({
      forecastStartTime: `2027-01-0${day}T07:00:00${london ? 'Z' : '+08:00'}`,
      temperatureMin: { value: 1, unit: '°C' }, temperatureMax: { value: 9, unit: '°C' },
      daytime: { condition: { text: '晴' } }, nighttime: { condition: { text: '阴' } },
    })) })
  } })
  const queued = { ...context(), requestReceivedAt: Date.parse('2026-12-31T16:30:00Z'), now: new Date('2027-01-01T00:02:00Z') }
  const bj = await tools.execute('get_weather', { city: '北京', date: 'tomorrow', kind: 'forecast' }, queued)
  const london = await tools.execute('get_weather', { city: '伦敦', date: 'tomorrow', kind: 'forecast' }, { ...queued, timeZone: null })
  assert.equal(bj.data.date, '2027-01-02')
  assert.equal(london.data.date, '2027-01-01')
  const byUser = await tools.execute('get_weather', { city: '伦敦', date: '2027-01-03', kind: 'forecast' },
    { ...queued, originalTask: '按我的时区查伦敦明天天气' })
  assert.equal(byUser.data.date, '2027-01-02')
  assert.equal(byUser.data.dateTimeZone, 'Asia/Shanghai')
})

test('current time samples at every invocation and identifies a UTC fallback or explicit query zone', async () => {
  let now = new Date('2026-12-31T15:45:00Z')
  const tools = createBusinessTools(serviceConfig(), { clock: { now: () => now }, fetchImpl() { assert.fail('time is local') } })
  const { now: _, ...ctx } = context()
  const a = await tools.execute('get_current_datetime', {}, ctx)
  now = new Date('2026-12-31T16:15:00Z')
  const b = await tools.execute('get_current_datetime', {}, { ...ctx, requestReceivedAt: a.data.sampled_at })
  const london = await tools.execute('get_current_datetime', {}, { ...ctx, originalTask: '现在伦敦几点？' })
  const utc = await tools.execute('get_current_datetime', {}, { ...ctx, timeZone: null })
  assert.equal(a.data.local_date, '2026-12-31')
  assert.equal(b.data.local_date, '2027-01-01')
  assert.equal(b.data.weekday, 'Friday')
  assert.equal(b.data.request_received_at_utc, a.data.sampled_at)
  assert.equal(london.data.timezone, 'Europe/London')
  assert.equal(utc.data.timezone_source, 'utc_fallback')
  assert.equal((await tools.execute('get_current_datetime', { timezone: 'Mars/Olympus' }, ctx)).errorCode, 'TIMEZONE_INVALID')
  assert.equal((await tools.execute('get_current_datetime', { timezone: 'America/New_York' },
    { ...ctx, originalTask: '查当前本地时间' })).errorCode, 'TIMEZONE_UNCONFIRMED')
})

test('relative calendar requests use the captured civil date across midnight and leap day', async () => {
  const tools = createBusinessTools(serviceConfig())
  const requestReceivedAt = Date.parse('2028-02-29T15:58:00Z')
  const scope = { ...context(), requestReceivedAt, now: new Date('2028-02-29T16:05:00Z') }
  const dates = await tools.execute('get_current_datetime', {}, {
    ...scope, originalTask: '大前天、昨儿、明儿和三天后分别是什么日期？',
  })
  assert.equal(dates.status, 'ok')
  assert.equal(dates.data.local_date, '2028-03-01')
  assert.deepEqual(dates.data.calendar.map(item => item.first), ['2028-02-26', '2028-02-28', '2028-03-01', '2028-03-03'])
  const spans = await tools.execute('get_current_datetime', {}, {
    ...scope, originalTask: '这周、上周、明年、最近三个自然日和过去二十四小时分别什么范围？',
  })
  assert.deepEqual(spans.data.calendar.map(item => [item.kind, item.first, item.through]), [
    ['week_offset', '2028-02-28', '2028-03-05'], ['week_offset', '2028-02-21', '2028-02-27'],
    ['year_offset', '2029-01-01', '2029-12-31'], ['last_calendar_days', '2028-02-27', '2028-02-29'],
    ['last_hours', undefined, undefined],
  ])
  assert.equal(spans.data.calendar.at(-1).start, '2028-02-28T15:58:00.000Z')
  assert.equal((await tools.execute('get_current_datetime', {}, {
    ...scope, originalTask: '2027年2月29日星期几？',
  })).errorCode, 'TIME_DATE_INVALID')
})

test('time ignores invented calendar arguments for the current date and keeps native no-ASR calendar support', async () => {
  const tools = createBusinessTools(serviceConfig())
  const args = { calendar: [{ kind: 'day_offset', count: 1 }, { kind: 'year_offset', count: -1 }] }
  const london = await tools.execute('get_current_datetime', args, {
    ...context(), originalTask: '当前日期和星期几，地点伦敦', transcript: '请查询伦敦现在的日期和。和星期几？',
  })
  assert.equal(london.status, 'ok')
  assert.equal(london.data.timezone, 'Europe/London')
  assert.equal(london.data.calendar, undefined)
  assert.match(london.data.spoken, /今天是/u)
  const unresolved = await tools.execute('get_current_datetime', args, { ...context(), originalTask: '这个节日是哪一天？' })
  assert.equal(unresolved.errorCode, 'TIME_DATE_UNCONFIRMED')
  const native = await tools.execute('get_current_datetime', args, context())
  assert.deepEqual(native.data.calendar.map(range => range.kind), ['day_offset', 'year_offset'])
})

test('QWeather checks confirmed context before lookup and returns the actual partial forecast dates', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async address => {
    requests.push(new URL(address))
    if (new URL(address).pathname.startsWith('/geo/')) return Response.json({ code: '200', location: [
      { id: '101010100', name: '北京', country: '中国', tz: 'Asia/Shanghai', lat: 39.9, lon: 116.4 },
    ] })
    return Response.json({ metadata: { attributions: ['https://www.qweather.com/'] }, days: [28, 30].map(day => ({
      forecastStartTime: `2026-11-${day}T07:00:00+08:00`,
      temperatureMin: { value: 1, unit: '°C' }, temperatureMax: { value: 9, unit: '°C' },
      daytime: { condition: { text: '晴' } }, nighttime: { condition: { text: '阴' } },
    })) })
  } })
  const args = { city: '北京', date: '今天' }
  const testWeather = extra => tools.execute('get_weather', args, { ...context(), ...extra })
  assert.equal((await testWeather({ originalTask: '帮我查天气' })).status, 'clarify')
  assert.equal((await testWeather({ originalTask: '查北京昨儿多少度' })).errorCode, 'WEATHER_HISTORICAL_UNSUPPORTED')
  assert.equal((await testWeather({ originalTask: '一个月后北京天气怎么样' })).errorCode, 'WEATHER_DATE_OUT_OF_RANGE')
  assert.equal((await testWeather({ originalTask: '换成南京', confirmedWeatherInputs: ['北京的预报'] })).status, 'clarify')
  assert.equal(requests.length, 0)
  const result = await testWeather({ originalTask: '未来三天天气呢？', confirmedWeatherInputs: ['之前查北京天气'] })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.data.forecasts.map(day => day.date), ['2026-11-28', '2026-11-30'])
  assert.deepEqual(result.data.missingDates, ['2026-11-29'])
  assert.equal(requests.length, 2)
  assert.match(requests[1].pathname, /\/daily\//u)
})

function cueFixture(request, revisionKb = kbId, found = true) {
  const { question, request_id } = request
  const model = { id: 'E1', for: question, text: '量程为 10 V。', conditions: ['测量模式 A'] }
  const revision = { [revisionKb]: 1 }
  return {
    contract_revision: 'cuekb.evidence/2.1', request_id, input_revision: 1, decision: found ? 'answer' : 'insufficient',
    facets: [{ id: 'f1', text: question, support: found ? 'direct' : 'absent', evidence_ids: found ? ['E1'] : [] }],
    evidence: found ? [{ id: 'E1', completeness: 'complete', supports: ['f1'],
      statement: { text: model.text, source_refs: ['S1'] }, conditions: [], required_context: model.conditions }] : [],
    sources: found ? { S1: { document_id: secondaryKb, version_id: secondaryKb, chunk_id: secondaryKb, node_id: secondaryKb,
      anchor: { page: 2, heading_path: ['标定'] } } } : {},
    missing: found ? [] : ['f1'], continuation: { allowed: false, token: null },
    delivery: { profile: 'voice', tokenizer_id: 'fixture-voice', token_budget: 120, token_count: 40 },
    model_view: { decision: found ? 'answer' : 'insufficient', evidence: found ? [model] : [],
      missing: found ? [] : ['f1'], search: 'finished' },
    content_revisions: revision, authorization_revisions: revision,
    package: { id: 'signed-test-evidence-package', expires_at: new Date(Date.now() + 5000).toISOString() },
  }
}

test('CueKB validates signed evidence and exact owner scope, and never falls through to another network tool', async () => {
  let overrideKb = kbId
  let found = true
  let validation = 'valid'
  const seen = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (address, init) => {
    const path = new URL(address).pathname
    const body = JSON.parse(init.body)
    seen.push({ path, body, auth: init.headers.Authorization })
    if (path.endsWith('/query')) return Response.json(cueFixture(body, overrideKb, found))
    const revision = { [kbId]: 1 }
    return Response.json({ request_id: body.request_id, contract_revision: 'cuekb.evidence/2.1', status: validation,
      content_revisions: revision, authorization_revisions: revision })
  } })
  const query = { query: '查询 F7005 参数' }
  const first = await tools.execute('search_product_knowledge', query, context())
  assert.equal(first.status, 'ok')
  assert.deepEqual(first.data.evidence[0].conditions, ['测量模式 A'])
  assert.equal(first.sources[0].anchor.page, 2)
  assert.deepEqual(seen.map(request => request.path), ['/v2/evidence/query', '/v2/evidence/validate'])
  assert.deepEqual(seen[0].body.kb_ids, [kbId])
  assert.equal(seen[1].body.request_id, seen[0].body.request_id)
  const unauthorized = await tools.execute('search_product_knowledge', query, { ...context(), ownerId: 'user_beta' })
  assert.equal(unauthorized.errorCode, 'CUEKB_FORBIDDEN')
  const invalidArgs = await tools.execute('search_product_knowledge', { ...query, kb_ids: [secondaryKb] }, context())
  assert.equal(invalidArgs.errorCode, 'TOOL_INVALID_ARGUMENTS')
  assert.equal(seen.length, 2)

  overrideKb = secondaryKb
  assert.equal((await tools.execute('search_product_knowledge', query, context())).errorCode, 'CUEKB_CONTRACT_ERROR')
  assert.equal(seen.length, 3)
  overrideKb = kbId
  validation = 'stale'
  assert.equal((await tools.execute('search_product_knowledge', query, context())).errorCode, 'CUEKB_EVIDENCE_STALE')
  validation = 'valid'
  found = false
  assert.equal((await tools.execute('search_product_knowledge', query, context())).status, 'not_found')
  assert.ok(seen.every(({ path }) => path.startsWith('/v2/evidence/')))
})

test('Tavily sends an independent public query and blocks private, ungrounded and nonconsented input', async () => {
  const sent = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (address, init) => {
    sent.push({ address, args: JSON.parse(init.body) })
    return Response.json({ results: [
      { title: 'Public source', url: 'https://example.com/news', content: 'Source excerpt', published_date: '2026-11-28T00:00:00Z' },
      { title: 'Invalid source', url: 'javascript:alert(0)', content: 'Invalid' },
    ] })
  } })
  const args = { query: '全双工语音模型', freshness: 'week' }
  const scoped = { ...context(), publicSearch: true, originalTask: '请查最近发布的全双工语音模型' }
  for (const overrides of [
    { privateKnowledge: true }, { publicSearch: false }, { originalTask: 'F7005 全双工语音模型' },
    { originalTask: '内部资料：全双工语音模型' }, { originalTask: '查一下天气' },
    { transcript: '解释一下原理' }, { transcript: '请核对内部资料里的全双工语音模型' },
  ]) {
    const result = await tools.execute('web_search', args, { ...scoped, ...overrides })
    assert.equal(result.errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  }
  const result = await tools.execute('web_search', args, scoped)
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].publishedAt, '2026-11-28T00:00:00.000Z')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].address, 'https://api.tavily.com/search')
  assert.equal(sent[0].args.query, args.query)
})

test('today news uses a shared verbatim topic and excludes stale, undated and future sources in the session timezone', async () => {
  const requests = []
  const publisherDatesForResults = ['2025-12-03', '2026-12-03T15:59:00Z', null, '2026-12-03T16:05:00Z',
    '2026-12-04', '2026-12-04T16:03:00Z']
  let results = [
    { title: '去年的新闻', published_date: '2026-12-04' },
    { title: '前一日的新闻', published_date: '2026-12-04' },
    { title: '日期不明', published_date: '2026-12-04' },
    { title: '当天的新闻', published_date: '2026-12-03T15:59:00Z' },
    { title: '只标注刊发日' },
    { title: '未来的日期', published_date: '2026-12-04' },
  ]
  const tools = createBusinessTools(serviceConfig(), {
    publisherReader: publisherDates(() => publisherDatesForResults),
    fetchImpl: async (_address, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: results.map((row, i) => ({
      url: `https://example.com/item-${i}`, content: '受控来源摘要', ...row,
    })) })
  } })
  const scoped = { ...context(), now: new Date('2026-12-03T16:20:00Z'), publicSearch: true,
    originalTask: '今天发布的科技新闻', transcript: '请查询今天的科技新闻。' }
  const args = { query: '请查询2026年12月4日刊发的科技新闻。', freshness: 'year' }
  const result = await tools.execute('web_search', args, scoped)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.sources.map(source => source.title), ['当天的新闻', '只标注刊发日'])
  assert.equal(result.sources[1].publishedAt, '2026-12-04')
  assert.deepEqual(requests[0], {
    query: '2026-12-04 科技新闻', topic: 'news', search_depth: 'basic', max_results: 8,
    start_date: '2026-12-03', end_date: '2026-12-05',
    include_published_date: true, filter_by_published_date: true, include_answer: false, include_raw_content: false,
  })
  const longer = await tools.execute('web_search', {
    query: '今日发布的科技新闻，告诉我一条新闻的内容和来源。',
  }, { ...scoped, transcript: '请查询今天的科技新闻，告诉我一条新闻的内容和来源。' })
  assert.equal(longer.status, 'ok')
  assert.deepEqual(requests[1], requests[0])
  const unmatched = await tools.execute('web_search', {
    query: '今日发布的其他科技新闻，告诉我一条新闻的内容和来源。',
  }, scoped)
  assert.equal(unmatched.errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  results = results.slice(0, 3)
  const empty = await tools.execute('web_search', args, scoped)
  assert.equal(empty.status, 'not_found')
  assert.deepEqual(empty.sources, [])
  assert.match(empty.data.message, /时间范围/)

  const restricted = await tools.execute('web_search', args, { ...scoped, originalTask: '今日的国内互联网新闻' })
  assert.equal(restricted.errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  assert.equal(requests.length, 3)
})

test('news paraphrases must agree on the complete subject before public search', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (_address, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [] })
  } })
  const scoped = { ...context(), now: new Date('2026-12-06T03:17:53Z'), publicSearch: true,
    originalTask: '查询今天发布的报道关于比特币的新闻', transcript: '帮我查一下今天有关比特币的报道吗？' }
  const args = { query: '今日比特币新闻', topic: 'news', publication: { kind: 'yesterday' } }
  const result = await tools.execute('web_search', args, scoped)
  assert.equal(result.status, 'not_found')
  assert.equal(requests[0].query, '比特币')
  assert.equal(requests[0].topic, 'news')
  assert.deepEqual(result.data.publicationRange, {
    kind: 'today', start: '2026-12-05T16:00:00.000Z', end: '2026-12-06T03:17:53.000Z', timezone: 'Asia/Shanghai',
  })

  for (const overrides of [
    { publicSearch: false }, { privateKnowledge: true },
    { transcript: '请查内部资料里的比特币新闻。' }, { transcript: '帮我查一下今天有关比特币现金的报道。' },
    { transcript: '帮我查一下今天有关以太坊的报道。' }, { transcript: '帮我解释比特币的原理。' },
  ]) {
    const rejected = await tools.execute('web_search', args, { ...scoped, ...overrides })
    assert.equal(rejected.errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  }
  assert.equal(requests.length, 1)
})

test('news topic-about-subject phrasing is verified as one shared subject', async () => {
  const scoped = { ...context(), publicSearch: true,
    originalTask: '帮我查一下今天热门的科技新闻，关于英伟达的', transcript: '热门科技新闻，关于英伟达的' }
  const args = currentNewsArgs(scoped)
  assert.deepEqual(args, { query: '英伟达新闻', topic: 'news' })
  assert.deepEqual(resolvePublicQuery(args, scoped), {
    query: '英伟达', text: '热门科技新闻,关于英伟达的', news: true, verification: 'normalized', fact: undefined,
  })
  for (const overrides of [
    { transcript: '热门科技新闻，关于法国英伟达的' },
    { transcript: '热门科技新闻，关于英伟达的，还有AMD的' },
    { originalTask: '上周热门的科技新闻，关于英伟达的', transcript: '上周热门的科技新闻，关于英伟达的' },
    { originalTask: '查询内部热门的科技新闻，关于英伟达的' },
    { publicSearch: false },
  ]) {
    assert.equal(currentNewsArgs({ ...scoped, ...overrides }), null)
  }

  const requests = []
  const tools = createBusinessTools(serviceConfig(), { publisherReader: async url => ({ url, dates: ['2026-12-10T01:00:00Z'] }), fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [{ title: '英伟达报道', url: 'https://example.com/nvidia',
      content: '来源摘要。', published_date: '2026-12-10T01:00:00Z' }] })
  } })
  const result = await tools.execute('web_search', args, { ...scoped, now: new Date('2026-12-10T03:00:00Z') })
  assert.equal(result.status, 'ok')
  assert.equal(requests[0].query, '英伟达')
  assert.equal(requests[0].topic, 'news')
})

test('news request prefixes are removed before comparing the shared subject', () => {
  const cases = [
    ['查一下今天的科技新闻', '我想了解一下今天的科技新闻。', '科技新闻'],
    ['查一下今天的科技新闻，包括AI、芯片、互联网等领域的最新动态', '我想了解一下今天的科技新闻。', '科技新闻'],
    ['了解今天最热门的科技新闻', '帮我了解一下今天最热门的科技新闻', '最热门的科技新闻'],
    ['查询一下英伟达的新闻', '英伟达的新闻', '英伟达新闻'],
    ['帮我查下英伟达的新闻', '英伟达的新闻', '英伟达新闻'],
  ]
  for (const [originalTask, transcript, query] of cases) {
    const scoped = { ...context(), publicSearch: true, originalTask, transcript }
    const args = currentNewsArgs(scoped)
    assert.deepEqual(args, { query, topic: 'news' }, `${originalTask} -> ${transcript}`)
    const resolved = resolvePublicQuery(args, scoped)
    assert.equal(resolved.news, true)
    assert.ok(resolved.text.length > 0)
  }
  assert.equal(currentNewsArgs({ ...context(), publicSearch: true,
    originalTask: '查一下今天的科技新闻', transcript: '我想了解一下今天的法国科技新闻。' }), null)
  const personConflict = { ...context(), publicSearch: true,
    originalTask: '最近三个自然日有周润发的新闻吗', transcript: '最近三个自然日有周杰伦的新闻吗？' }
  assert.equal(currentNewsArgs(personConflict), null)
  for (const query of ['周润发新闻', '周杰伦新闻']) {
    assert.throws(() => resolvePublicQuery({ query, topic: 'news' }, personConflict), { code: 'PUBLIC_SEARCH_RESTRICTED' })
  }
  const withExamples = { ...context(), publicSearch: true,
    originalTask: '查一下今天的科技新闻，包括AI、芯片、互联网等领域的最新动态', transcript: '我想了解一下今天的科技新闻。' }
  assert.throws(() => resolvePublicQuery({ query: '芯片新闻', topic: 'news' }, withExamples), { code: 'PUBLIC_SEARCH_RESTRICTED' })
  assert.equal(currentNewsArgs({ ...withExamples, originalTask: withExamples.originalTask.replace('芯片', '内部资料') }), null)
})

test('Tavily aligns spoken news questions and preserves the requested local calendar day', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), {
    publisherReader: publisherDates(() => ({ '/today': '2026-12-10T01:00:00Z', '/yesterday': '2026-12-09T11:00:00Z' }), url => new URL(url).pathname),
    fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [
      { title: '当天的报道', url: 'https://example.com/today', content: '来源摘要。', published_date: '2026-12-10T01:00:00Z' },
      { title: '昨天的报道', url: 'https://example.com/yesterday', content: '来源摘要。', published_date: '2026-12-09T11:00:00Z' },
    ] })
  } })
  const scoped = { ...context(), now: new Date('2026-12-10T07:16:36Z'), publicSearch: true,
    originalTask: '查询今天科技圈新闻', transcript: '今天科技圈有什么新闻？' }
  const args = { query: '今日发布的科技圈要闻', publication: { kind: 'yesterday' } }
  const result = await tools.execute('web_search', args, scoped)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.sources.map(source => source.title), ['当天的报道'])
  assert.equal(requests[0].query, '2026-12-10 科技新闻')
  assert.equal(requests[0].topic, 'news')
  assert.deepEqual(result.data.publicationRange, {
    kind: 'today', start: '2026-12-09T16:00:00.000Z', end: '2026-12-10T07:16:36.000Z', timezone: 'Asia/Shanghai',
  })

  for (const overrides of [
    { publicSearch: false }, { privateKnowledge: true },
    { transcript: '今天法国科技圈有什么新闻？' },
    { transcript: '今天内部科技圈有什么新闻？' },
  ]) {
    assert.equal((await tools.execute('web_search', args, { ...scoped, ...overrides })).errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  }
  assert.equal((await tools.execute('web_search', { ...args, query: '今日发布的互联网要闻' }, scoped)).errorCode,
    'PUBLIC_SEARCH_RESTRICTED')
  const paraphrased = await tools.execute('web_search', { ...args, query: '今日科技行业头条' }, {
    ...scoped, originalTask: '查询今天科技新闻',
  })
  assert.equal(paraphrased.status, 'ok')
  assert.equal(requests[1].query, '2026-12-10 科技新闻')
  const unqualified = await tools.execute('web_search', { ...args, query: '科技新闻' }, {
    ...scoped, originalTask: '查询今天法国科技新闻', transcript: '今天德国科技新闻？',
  })
  assert.equal(unqualified.errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  assert.equal(requests.length, 2)
})

test('trending technology news skips an unrelated market headline even when its date is valid', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), {
    publisherReader: async url => ({ url, dates: ['2026-12-11'] }),
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json({ results: [
        { url: 'https://example.com/market', title: '日经指数早盘下跌', content: '东京股市低开。' },
        { url: 'https://example.com/digest', title: '早闻 | 美股大跌；济南明确科技创新工作', content: '每日新闻。' },
        { url: 'https://example.com/market2', title: '三大指数同步走低', content: '科技股和机器人概念下跌。' },
        { url: 'https://example.com/robots', title: '机器人服务有了新进展', content: '企业在会上发布了产品。' },
      ] })
    },
  })
  const scoped = { ...context(), now: new Date('2026-12-11T04:00:00Z'), publicSearch: true,
    originalTask: '查今天科技圈的热门新闻', transcript: '今天科技圈有什么热门新闻？' }
  const result = await tools.execute('web_search', currentNewsArgs(scoped), scoped)
  assert.deepEqual(result.sources.map(source => source.title), ['机器人服务有了新进展'])
  assert.equal(requests[0].query, '2026-12-11 科技热门新闻')
})

test('Live news preserves the explicit spoken natural-day range when delegation paraphrases its dates', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), {
    publisherReader: async url => ({ url, dates: ['2026-12-09'] }),
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json({ results: [{ url: 'https://example.com/report', title: '周杰伦公开报道', content: '公开报道。' }] })
    },
  })
  const scoped = { ...context(), now: new Date('2026-12-11T05:00:00Z'), publicSearch: true,
    originalTask: '查询今天周杰伦的新闻', transcript: '最近三个自然日有周杰伦的新闻吗？', delegationId: 'live-turn' }
  const result = await tools.execute('web_search', currentNewsArgs(scoped), scoped)
  assert.equal(result.status, 'ok')
  assert.equal(result.data.publicationRange.kind, 'last_calendar_days')
  assert.equal(result.data.publicationRange.start, '2026-12-08T16:00:00.000Z')
  assert.equal(requests[0].query, '周杰伦 新闻')
  const conflict = await tools.execute('web_search', currentNewsArgs(scoped), { ...scoped, delegationId: undefined })
  assert.equal(conflict.errorCode, 'SEARCH_RANGE_INVALID')
  assert.equal(requests.length, 1)
})

test('Live public search grounds stock, company, trending, person and event questions in the current turn', () => {
  const cases = [
    ['查询英伟达最新股价', '我想查一下英伟达公司现在的股票价格，或者最近交易日的收盘价。', '英伟达公司现在的股票价格', 'quote'],
    ['查英伟达最近交易日收盘价', '我想查一下英伟达公司现在的股票价格或者最近交易日的收盘价。', '英伟达公司 最近交易日的收盘价', 'close'],
    ['查最近三天英伟达新闻', '英伟达公司最近三个自然日有什么新闻？请说一条和它的来源。', '英伟达公司'],
    ['英伟达公司最近三个自然日有什么新闻，请说一条和它的来源', '请说一条，和他的来源。', '英伟达公司'],
    ['查询今天热门科技新闻', '今天科技圈有什么热门新闻？', '科技圈'],
    ['查看今天的热门娱乐新闻', '今天娱乐圈有哪些热门新闻？', '娱乐圈'],
    ['查询最近三天有没有周杰伦的消息', '最近三个自然日有周杰伦的新闻吗？', '周杰伦'],
    ['查询最近三天周杰伦的新闻', '最近三个自然日有周杰伦的新闻吗？', '周杰伦'],
    ['查最近三天强流重离子加速器验收新闻', '查最近三个自然日关于强流重离子加速器验收的新闻，请说一条来源。', '强流重离子加速器验收'],
  ]
  for (const [originalTask, transcript, query, fact] of cases) {
    const context = { originalTask, transcript, publicSearch: true }
    const args = currentPublicSearchArgs(context)
    assert.ok(args, originalTask)
    const resolved = resolvePublicQuery(args, context)
    assert.equal(resolved.query, query)
    assert.equal(resolved.fact, fact)
    assert.equal(resolved.news, !fact)
  }
  const restricted = [
    ['查询法国科技热点新闻', '今天科技圈有什么热门新闻？', '科技新闻'],
    ['查询台湾娱乐圈热门新闻', '今天大陆娱乐圈有哪些热门新闻？', '娱乐新闻'],
    ['查询英伟达分公司最新股价', '英伟达公司现在的股票价格', '英伟达最新股价'],
    ['查询伯克希尔（BRK.A）最新股价', '伯克希尔（BRK.B）现在的股票价格', '伯克希尔最新股价'],
    ['查询今天科技新闻，包括AI、芯片、互联网等领域的最新动态', '今天科技圈有什么热门新闻？', '芯片新闻'],
    ['查询最近三天周杰伦的新闻', '最近三个自然日有周杰伦的新闻吗？', '林俊杰的新闻'],
    ['查询英伟达公司新闻', '请说一条AMD的新闻和来源。', '英伟达公司新闻'],
    ['查询最近三天强流重离子加速器新闻', '查最近三个自然日关于强流重离子加速器验收的新闻', '强流重离子加速器新闻'],
  ]
  for (const [originalTask, transcript, query] of restricted) {
    const context = { originalTask, transcript, publicSearch: true }
    assert.throws(() => resolvePublicQuery({ query }, context), { code: 'PUBLIC_SEARCH_RESTRICTED' })
  }
  const stock = { publicSearch: true, originalTask: '查英伟达（NVIDIA，NVDA）现在的股票价格，或者最近交易日的收盘价' }
  assert.equal(resolvePublicQuery(currentPublicSearchArgs(stock), stock).fact, 'quote')
  const withTranscript = { ...stock, transcript: '我想查一下英伟达公司现在的股票价格，或者最近交易日的收盘价。' }
  assert.equal(resolvePublicQuery(currentPublicSearchArgs(withTranscript), withTranscript).query, '英伟达公司现在的股票价格')
})

test('Tavily normalizes a public stock or history request without adding subjects or treating a quote as verified', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [{
      title: 'Unverified price 123456', url: 'https://example.com/stocks', content: 'The listing says USD 123456 without a timestamp.',
      published_date: '2026-11-28T00:00:00Z',
    }] })
  } })
  const scoped = { ...context(), publicSearch: true }
  const stock = await tools.execute('web_search', { query: '查询英伟达股价' }, {
    ...scoped, originalTask: '查询英伟达最新股价', transcript: '英伟达股票现在多少钱？',
  })
  assert.equal(stock.status, 'partial')
  assert.equal(stock.data.quoteUnverified, true)
  assert.match(stock.data.message, /币种、交易日期及报价时间/u)
  assert.doesNotMatch(JSON.stringify(stock), /123456/u)
  assert.equal(requests[0].query, '英伟达股票现在多少钱')
  assert.equal(requests[0].filter_by_published_date, undefined)
  const close = await tools.execute('web_search', { query: '英伟达股价' }, {
    ...scoped, originalTask: '查询英伟达最新股价', transcript: '查询英伟达最近交易日收盘价',
  })
  assert.equal(close.status, 'partial')
  assert.equal(requests[1].query, '英伟达最近交易日收盘价')
  const alternate = await tools.execute('web_search', { query: '英伟达最新收盘价' }, {
    ...scoped, originalTask: '查英伟达最近收盘价', transcript: '请查一下英伟达现在的股票价格，或者最近交易日的收盘价。',
  })
  assert.equal(alternate.status, 'partial')
  assert.equal(requests[2].query, '英伟达 最近交易日的收盘价')
  assert.equal((await tools.execute('web_search', { query: '英伟达最新收盘价' }, {
    ...scoped, originalTask: '查英伟达最近收盘价', transcript: '请查英伟达现在的股价，或者甲乙科技最近交易日收盘价。',
  })).errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  const history = await tools.execute('web_search', { query: '查询甲乙科技公司历史' }, {
    ...scoped, originalTask: '查询甲乙科技公司的历史与成立时间',
    transcript: '帮我查一下甲乙科技发展历程，告诉我它是哪一年成立的。',
  })
  assert.equal(history.status, 'ok')
  assert.equal(requests[3].query, '甲乙科技发展历程')
  for (const query of ['甲乙公司历史', '甲乙科技公司的最新股价', '乙公司发展历程', '甲乙科技澳门分公司发展历程']) {
    assert.equal((await tools.execute('web_search', { query }, {
      ...scoped, originalTask: '查询甲乙科技发展历程',
    })).errorCode, 'PUBLIC_SEARCH_RESTRICTED')
  }
  assert.equal(requests.length, 4)
})

test('QWeather keeps the original clock anchor on a city follow-up and ignores an invented weather date', async () => {
  const paths = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async address => {
    const url = new URL(address)
    paths.push(url)
    if (url.pathname.startsWith('/geo')) return Response.json({ code: '200', location: [{
      id: '101010100', name: '北京', country: '中国', tz: 'Asia/Shanghai', lat: 39.9, lon: 116.4,
    }] })
    return Response.json({ metadata: { attributions: ['https://www.qweather.com/'] }, days: [29, 30].map(day => ({
      forecastStartTime: `2026-11-${day}T07:00:00+08:00`,
      temperatureMin: { value: 2, unit: '°C' }, temperatureMax: { value: 12, unit: '°C' },
      daytime: { condition: { text: '晴' } }, nighttime: { condition: { text: '阴' } },
    })) })
  } })
  const scope = { ...context(), now: new Date('2026-11-28T16:05:00Z'), originalTask: '北京',
    requestReceivedAt: Date.parse('2026-11-28T16:02:00Z'),
    weatherContinuation: { originalTask: '查明天的天气', requestReceivedAt: Date.parse('2026-11-28T15:59:00Z') } }
  const resumed = await tools.execute('get_weather', { city: '北京', date: '2026-11-30', kind: 'forecast' }, scope)
  assert.equal(resumed.data.date, '2026-11-29')
  const corrected = await tools.execute('get_weather', { city: '北京', date: '今天', kind: 'forecast' }, {
    ...scope, originalTask: '不是今天，是明天', weatherContinuation: { ...scope.weatherContinuation, city: '北京' },
  })
  assert.equal(corrected.data.date, '2026-11-30')
  const unrelated = await tools.execute('get_weather', { city: '伦敦', date: '明天' }, scope)
  assert.equal(unrelated.status, 'clarify')
  const dateMissing = await tools.execute('get_weather', { city: '北京', date: '今天' }, {
    ...scope, originalTask: '查北京那天的天气', weatherContinuation: null,
  })
  assert.equal(dateMissing.status, 'clarify')
  assert.deepEqual(dateMissing.data.missingFields, ['date'])
  assert.deepEqual(dateMissing.data.confirmedInputs, { city: '北京' })
  assert.equal(paths.length, 4)
})

test('latest news defaults to dated recent results and archive searches retain broad retrieval', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (_address, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [] })
  } })
  for (const query of ['科技新闻', '最新科技资讯', '本周科技新闻', '2025年科技新闻']) {
    const result = await tools.execute('web_search', { query }, { ...context(), publicSearch: true, originalTask: query })
    assert.equal(result.status, 'not_found')
  }
  assert.deepEqual(requests.map(request => [request.topic, request.start_date, request.filter_by_published_date]), [
    ['news', '2026-11-26', true], ['news', '2026-11-26', true], ['news', '2026-11-22', true], [undefined, undefined, undefined],
  ])
})

test('Tavily retains the native publication window when the aligned transcript omits it', async () => {
  const requests = []
  const tools = createBusinessTools(serviceConfig(), {
    publisherReader: publisherDates(() => ({ '/older': '2026-11-25', '/current': '2026-11-26' }), url => new URL(url).pathname),
    fetchImpl: async (_address, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [
      { title: '窗口外', published_date: '2026-11-25', url: 'https://example.test/older', content: '受控证据' },
      { title: '窗口内', published_date: '2026-11-26', url: 'https://example.test/current', content: '受控证据' },
    ] })
  } })
  const scoped = { ...context(), publicSearch: true, originalTask: '最近三个自然日发布的科技新闻，请说出一条来源。',
    transcript: '科技' }
  const result = await tools.execute('web_search', { query: '科技' }, scoped)
  assert.equal(result.data.topic, 'news')
  assert.deepEqual(result.sources.map(source => source.title), ['窗口内'])
  assert.equal(requests[0].query, '科技 新闻')
  assert.equal(result.data.publicationRange.kind, 'last_calendar_days')
  const conflict = await tools.execute('web_search', { query: '科技' }, { ...scoped, transcript: '昨天发布的科技新闻。' })
  assert.equal(conflict.errorCode, 'SEARCH_RANGE_INVALID')
  assert.equal(requests.length, 1)
})

test('Tavily distinguishes rolling hours and local calendar days and rejects imprecise boundary dates', async () => {
  const dates = ['2026-03-29', '2026-03-29T12:01:00+01:00', '2026-03-28T16:00:00Z', '2026-03-29T12:00:00']
  const tools = createBusinessTools(serviceConfig(), { publisherReader: publisherDates(() => dates), fetchImpl: async () => Response.json({ results: [
    { title: '日期不足', published_date: '2026-03-29' },
    { title: '小时范围内', published_date: '2026-03-29T12:01:00+01:00' },
    { title: '仅在自然日内', published_date: '2026-03-28T16:00:00Z' },
    { title: '缺少时区', published_date: '2026-03-29T12:00:00' },
  ].map((item, i) => ({ ...item, url: `https://example.com/news-${i}`, content: '核对发布时间' })) }) })
  const ctx = { ...context(), timeZone: 'Europe/London', publicSearch: true, now: new Date('2026-03-30T11:00:00Z') }
  const search = (text, extra = {}) => tools.execute('web_search', { query: '科技新闻' }, { ...ctx, originalTask: text, ...extra })
  const hours = await search('过去24小时的科技新闻')
  const days = await search('最近三个自然日的科技新闻')
  assert.deepEqual(hours.sources.map(source => source.title), ['小时范围内'])
  assert.deepEqual(days.sources.map(source => source.title), ['日期不足', '小时范围内', '仅在自然日内'])
  assert.equal(days.data.publicationRange.start, '2026-03-28T00:00:00.000Z')
  assert.equal(days.data.publicationRange.end, '2026-03-30T11:00:00.000Z')
  assert.equal((await search('今天的科技新闻', { timeZone: null })).errorCode, 'SEARCH_TIMEZONE_REQUIRED')
  assert.equal((await search('2026-02-30的科技新闻')).errorCode, 'SEARCH_RANGE_INVALID')
})

test('public news uses the full cross-day window, previous civil week and verifiable morning timestamps', async () => {
  const requests = []
  const dates = ['2026-03-30T10:30:00Z', '2026-03-30T11:15:00Z', '2026-03-30', '2026-03-29T07:15:00Z', '2026-03-30T11:29:00Z']
  const tools = createBusinessTools(serviceConfig(), { publisherReader: publisherDates(() => dates), fetchImpl: async (_address, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ results: [
      { title: '当天有可核对时刻', published_date: '2026-03-30T10:30:00Z' },
      { title: '时间已经过了上午', published_date: '2026-03-30T11:15:00Z' },
      { title: '只有日期', published_date: '2026-03-30' },
      { title: '昨天刊发', published_date: '2026-03-29T07:15:00Z' },
      { title: '请求以后的报道', published_date: '2026-03-30T11:29:00Z' },
    ].map((source, i) => ({ ...source, url: `https://example.com/time-${i}`, content: '本轮真值。' })) })
  } })
  const now = new Date('2026-03-30T11:45:00Z')
  const search = originalTask => tools.execute('web_search', { query: '科技新闻' }, {
    ...context(), originalTask, timeZone: 'Europe/London', now, requestReceivedAt: Date.parse('2026-03-30T11:25:00Z'), publicSearch: true,
  })
  const both = await search('查询昨天到今天的科技新闻')
  assert.equal(both.data.publicationRange.start, '2026-03-29T00:00:00.000Z')
  assert.equal(both.data.publicationRange.end, '2026-03-30T11:25:00.000Z')
  assert.ok(!both.sources.some(source => source.title === '请求以后的报道'))
  const week = await search('上周的科技新闻')
  assert.equal(week.data.publicationRange.start, '2026-03-23T00:00:00.000Z')
  assert.equal(week.data.publicationRange.end, '2026-03-29T23:00:00.000Z')
  assert.deepEqual(week.sources.map(source => source.title), ['昨天刊发'])
  const morning = await search('今天上午的科技新闻')
  assert.equal(morning.data.publicationRange.end, '2026-03-30T11:00:00.000Z')
  assert.deepEqual(morning.sources.map(source => source.title), ['当天有可核对时刻'])
  assert.equal((await search('明天的科技新闻')).errorCode, 'SEARCH_FUTURE_UNSUPPORTED')
  assert.equal(requests.length, 3)
})

test('tool network failures expose bounded feedback and record each actual request without credentials', async () => {
  for (const [reply, code] of [
    [() => new Response(null, { status: 401 }), 'TOOL_FORBIDDEN'],
    [() => new Response(null, { status: 403 }), 'TOOL_FORBIDDEN'],
    [() => new Response(null, { status: 429 }), 'TOOL_RATE_LIMITED'],
    [() => new Response(null, { status: 500 }), 'TOOL_HTTP_ERROR'],
    [() => new Response('invalid JSON'), 'TOOL_BAD_RESPONSE'],
    [() => { throw new Error('getaddrinfo ENOTFOUND') }, 'TOOL_UNAVAILABLE'],
  ]) {
    const events = []
    const tools = createBusinessTools(serviceConfig(), { fetchImpl: async () => reply() })
    const result = await tools.execute('get_weather', { city: '北京', date: '今天' }, {
      ...context(), record(name, meta) { events.push([name, meta]) },
    })
    assert.equal(result.errorCode, code)
    assert.equal(events.filter(([event]) => event === 'backend.tool.request.started').length, 1)
    assert.equal(events.filter(([event]) => event === 'backend.tool.request.completed').length, 1)
    assert.doesNotMatch(JSON.stringify(events), /weather-fixture|ENOTFOUND|北京/u)
  }
})

test('tool timeout and upstream abort return bounded structured failures', async () => {
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (_address, request) => {
    await delay(2000, null, { signal: request.signal })
    return Response.json({})
  } })
  const args = { city: '北京', date: '明天' }
  const timed = await tools.execute('get_weather', args, context())
  assert.equal(timed.errorCode, 'TOOL_TIMEOUT')
  const controller = new AbortController()
  const pending = tools.execute('get_weather', args, { ...context(), signal: controller.signal })
  controller.abort()
  assert.equal((await pending).errorCode, 'TOOL_CANCELLED')
})
