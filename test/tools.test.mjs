import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { loadToolConfig } from '../integration/config.mjs'
import { createBusinessTools } from '../integration/tools/index.mjs'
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

test('QWeather resolves the date in the user timezone and preserves attribution and weather facts', async () => {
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
  assert.equal(result.data.low.value, 0)
  assert.equal(result.sources[0].title, 'QWeather')
  assert.equal(seen[0].request.headers['X-QW-Api-Key'], 'weather-fixture')
  assert.equal(seen[0].url.searchParams.get('location'), '北京')
  assert.equal(seen[1].url.pathname, '/weather/v1/daily/39.92/116.41')
  const invalid = await tools.execute('get_weather', { city: '北京', date: '2026-02-30' }, context())
  assert.equal(invalid.errorCode, 'WEATHER_DATE_INVALID')
  assert.equal(seen.length, 2)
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
      { title: 'Public source', url: 'https://example.com/news', content: 'Source excerpt', published_date: '2026-11-28' },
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
  let results = [
    { title: '去年的新闻', published_date: '2025-12-03' },
    { title: '前一日的新闻', published_date: '2026-12-03T15:59:00Z' },
    { title: '日期不明' },
    { title: '当天的新闻', published_date: '2026-12-03T16:05:00Z' },
    { title: '只标注刊发日', published_date: '2026-12-04' },
    { title: '未来的日期', published_date: '2026-12-04T16:03:00Z' },
  ]
  const tools = createBusinessTools(serviceConfig(), { fetchImpl: async (_address, init) => {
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
  assert.deepEqual(requests[0], {
    query: '科技新闻', topic: 'news', search_depth: 'basic', max_results: 3,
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
  assert.deepEqual(requests.map(request => [request.topic, request.time_range, request.filter_by_published_date]), [
    ['news', 'day', true], ['news', 'day', true], ['news', 'week', true], [undefined, undefined, undefined],
  ])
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
