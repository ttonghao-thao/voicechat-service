import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { verifyBackendAdapterConformance } from 'qwen-audio-agent/backend-adapter-sdk'
import { createAiBackend, createSdkRunner } from '../integration/backend.mjs'
import { answerKnowledge, complete, decide, externalFixture, planQueries, routingRequest } from './fixtures.mjs'

const configFor = (service, overrides = {}) => ({
  baseUrl: `http://${service.origin}/v1`, model: 'private-test-model', key: 'fixture-private',
  maxSteps: 5, maxToolCalls: 6, timeoutMs: 1000, ...overrides,
})
const context = { ownerId: 'user_alpha', originalTask: '北京明天天气', timeZone: 'Asia/Shanghai', enabledTools: ['get_weather'] }

test('BackendPort conforms to upstream lifecycle, subscription and owner-scoped cancellation', async () => {
  await verifyBackendAdapterConformance({
    async createFixture({ hold }) {
      const started = Promise.withResolvers()
      const backend = createAiBackend({
        timeoutMs: 2500,
        getContext: () => ({ signal: new AbortController().signal }),
        async run({ signal }) {
          started.resolve()
          if (hold) await delay(5000, null, { signal })
          return { answer: '控制环境测试回答', branch: 'direct_text', sources: [] }
        },
      })
      return {
        backend,
        work: { id: 'task_1', ownerId: 'user_alpha', instruction: 'Question' },
        nextWork: { id: 'task_2', ownerId: 'user_beta', instruction: 'Follow-up' },
        started: started.promise,
      }
    },
  })
})

test('enhanced LLM selects analysis, clarification, and a program-executed query plan', async t => {
  const fixture = await externalFixture(t)
  const toolInvocations = []
  const results = []
  const run = createSdkRunner(configFor(fixture), {
    async execute(name, args, scope) {
      toolInvocations.push({ name, args, owner: scope.ownerId })
      return { ok: true, status: 'ok', data: { temperature: 22 }, sources: [{ title: 'Fixture' }] }
    },
  })
  const signal = new AbortController().signal
  fixture.setModel(() => answerKnowledge('TCP 是可靠传输协议。'))
  const direct = await run({ instruction: '解释 TCP', context, signal })
  assert.equal(direct.processingRoute, 'knowledge_analysis')
  assert.equal(direct.status, 'success')
  fixture.setModel(() => decide({ route: 'clarification', intent: 'WEATHER', question: '请问想查询哪个城市？', missing: 'location' }))
  const clarify = await run({ instruction: '查天气', context, signal })
  assert.equal(clarify.processingRoute, 'clarification')
  assert.equal(clarify.status, 'need_clarification')
  assert.match(clarify.answer, /哪个城市/)
  assert.equal(toolInvocations.length, 0)

  fixture.setModel(body => routingRequest(body)
    ? planQueries('WEATHER', { tool: 'get_weather', args: { city: '北京', date: '明天' } })
    : complete('北京明天是 22 度。'))
  const withTools = await run({ instruction: '北京明天天气', context: { ...context, record: (...args) => results.push(args) }, signal })
  assert.equal(withTools.processingRoute, 'tool_query')
  assert.equal(withTools.status, 'success')
  assert.equal(withTools.llmCalls, 2)
  assert.equal(toolInvocations[0].owner, 'user_alpha')
  assert.ok(routingRequest(fixture.all[2]))
  assert.ok(!fixture.all[3].tools?.length)
  assert.match(fixture.all[3].messages.at(-1).content, /"temperature":22/u)
  assert.equal(results.filter(([event]) => event === 'backend.tool.started').length, 1)
})

test('ToolLoopAgent fails closed on incomplete or empty model outputs and limits tool executions', async t => {
  const fixture = await externalFixture(t)
  let calls = 0
  const business = { execute: async () => { calls++; return { ok: true, status: 'ok', data: {}, sources: [] } } }
  const input = { instruction: '测试', context, signal: new AbortController().signal }
  const weather = city => ({ tool: 'get_weather', args: { city, date: '明天' } })
  fixture.setModel(() => planQueries('WEATHER', weather('北京')))
  await assert.rejects(createSdkRunner(configFor(fixture, { maxSteps: 1 }), business)(input), { code: 'AGENT_INCOMPLETE' })
  assert.equal(calls, 1)
  fixture.setModel(() => complete(''))
  await assert.rejects(createSdkRunner(configFor(fixture), business)(input), { code: 'AGENT_ROUTE_INVALID' })
  fixture.setModel(() => planQueries('WEATHER', weather('北京'), weather('上海')))
  await assert.rejects(createSdkRunner(configFor(fixture, { maxToolCalls: 1 }), business)(input), { code: 'AGENT_TOOL_LIMIT' })
  assert.equal(calls, 1)
})

test('ToolLoopAgent ends an empty public search with an explicit answer and skips queued searches', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => planQueries('WEB_SEARCH',
    { tool: 'web_search', args: { query: '科技新闻' } },
    { tool: 'web_search', args: { query: '科技新闻要闻' } },
  ))
  const message = '没有查到这个时间范围内可核验的公开来源。'
  let searches = 0
  const run = createSdkRunner(configFor(fixture), {
    async execute() {
      searches++
      return { ok: true, status: 'not_found', data: { message }, sources: [] }
    },
  })
  const result = await run({ instruction: '查科技新闻', context: { ...context, enabledTools: ['web_search'] },
    signal: new AbortController().signal })
  assert.equal(result.answer, message)
  assert.equal(result.status, 'no_result')
  assert.equal(result.processingRoute, 'tool_query')
  assert.equal(searches, 1)
  assert.equal(fixture.counts.llm, 1)
})

test('query compatibility and permission checks prevent incorrect or unlicensed calls', async t => {
  const fixture = await externalFixture(t)
  const run = createSdkRunner(configFor(fixture), { execute() { assert.fail('must not invoke tools') } })
  const input = { instruction: '查天气', context, signal: new AbortController().signal }
  fixture.setModel(() => planQueries('WEATHER', { tool: 'web_search', args: { query: '天气预报' } }))
  await assert.rejects(run(input), { code: 'AGENT_TOOL_MISMATCH' })
  fixture.setModel(() => planQueries('WEATHER', { tool: 'get_weather', args: { city: '北京', date: '今天' } }))
  const result = await run({ ...input, context: { ...context, enabledTools: [] } })
  assert.equal(result.status, 'unauthorized')
  assert.equal(result.processingRoute, 'tool_query')
  assert.equal(result.llmCalls, 1)
})

test('an unambiguous clock task stays grounded when a transcript repeats a connective', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => answerKnowledge('This output should never be requested.'))
  const calls = []
  const run = createSdkRunner(configFor(fixture), { async execute(name, args) {
    calls.push({ name, args })
    return { ok: true, status: 'ok', data: { spoken: '按伦敦时间，今天是 2026 年 12 月 6 日星期日。' }, sources: [] }
  } })
  const result = await run({ instruction: '当前任务', signal: new AbortController().signal, context: {
    originalTask: '查询伦敦现在的日期和星期几', transcript: '请查询伦敦现在的日期和。和星期几？',
    enabledTools: ['get_current_datetime'],
  } })
  assert.deepEqual(calls, [{ name: 'get_current_datetime', args: {} }])
  assert.equal(fixture.counts.llm, 0)
  assert.equal(result.processingRoute, 'tool_query')
  assert.match(result.answer, /伦敦时间.*星期日/u)
})

test('an incomplete analysis request cannot turn into an unrelated clock result', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => planQueries('REASONING', { tool: 'get_current_datetime', args: {} }))
  const run = createSdkRunner(configFor(fixture), { execute() { assert.fail('unrelated clock call') } })
  const result = await run({ instruction: '请做一次复杂分析', signal: new AbortController().signal, context: {
    originalTask: '请做一次复杂分析', transcript: '请分析两个产品的差异',
    enabledTools: ['get_current_datetime'],
  } })
  assert.equal(result.status, 'need_clarification')
  assert.equal(result.processingRoute, 'clarification')
  assert.match(result.answer, /分析的对象/u)
})

test('tool failure bypasses answer generation and clarification preserves the route change', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => planQueries('WEATHER', { tool: 'get_weather', args: { city: '南京', date: '今年' } }))
  const signal = new AbortController().signal
  const events = []
  const scope = { ...context, record: (...entry) => events.push(entry) }
  const timeout = createSdkRunner(configFor(fixture), { execute: async () => ({
    ok: false, errorCode: 'TOOL_TIMEOUT', message: '查询超时，请稍后重试。', sources: [],
  }) })
  await assert.rejects(timeout({ instruction: '查天气', context: scope, signal }), { code: 'TOOL_TIMEOUT', businessStatus: 'timeout' })
  assert.equal(fixture.counts.llm, 1)
  const needsClarification = createSdkRunner(configFor(fixture), { execute: async () => ({
    ok: true, status: 'clarify', data: { message: '请指出要查询的日期。' }, sources: [],
  }) })
  const result = await needsClarification({ instruction: '查天气', context: scope, signal })
  assert.equal(result.status, 'need_clarification')
  assert.equal(result.processingRoute, 'clarification')
  assert.equal(fixture.counts.llm, 2)
  assert.equal(events.find(([name]) => name === 'backend.route.transition')[1].previousRoute, 'tool_query')
})

test('BackendPort enforces task timeout and cancels the private Chat Completions request', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => null)
  const backend = createAiBackend({
    run: createSdkRunner(configFor(fixture), { execute() { throw new Error('unexpected tool') } }),
    getContext: () => ({ ...context, signal: new AbortController().signal }),
    timeoutMs: 100,
  })
  t.after(() => backend.close())
  await backend.start()
  await assert.rejects(backend.submit({ id: 'task_hang', ownerId: 'user_alpha', instruction: '这项查询会超时' }), { code: 'AGENT_TIMEOUT' })
  assert.equal(fixture.counts.llm, 1)
  assert.equal(backend.status('task_hang').state, 'not_found')
})
