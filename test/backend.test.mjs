import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { verifyBackendAdapterConformance } from 'qwen-audio-agent/backend-adapter-sdk'
import { createAiBackend, createSdkRunner } from '../integration/backend.mjs'
import { complete, externalFixture, requestTool } from './fixtures.mjs'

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

test('ToolLoopAgent exercises standard Chat Completions messages, optional tool choice and natural clarification', async t => {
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
  fixture.setModel(() => complete('请问您想查询哪个城市？'))
  const direct = await run({ instruction: '查天气', context, signal })
  assert.equal(direct.branch, 'direct_text')
  assert.match(direct.answer, /哪个城市/)
  assert.equal(toolInvocations.length, 0)

  fixture.setModel(body => body.messages.at(-1).role === 'tool'
    ? complete('北京明天是 22 度。')
    : complete(null, [requestTool('get_weather', { city: '北京', date: '明天' })]))
  const withTools = await run({ instruction: '北京明天天气', context: { ...context, record: (...args) => results.push(args) }, signal })
  assert.equal(withTools.branch, 'tool_calls')
  assert.equal(withTools.llmCalls, 2)
  assert.equal(toolInvocations[0].owner, 'user_alpha')
  assert.equal(fixture.all[1].tool_choice, 'auto')
  assert.equal(fixture.all[2].messages.at(-1).tool_call_id, 'sdk_call_1')
  assert.match(fixture.all[2].messages.at(-1).content, /22/)
  assert.equal(results.filter(([event]) => event === 'backend.tool.started').length, 1)
})

test('ToolLoopAgent fails closed on incomplete or empty model outputs and limits tool executions', async t => {
  const fixture = await externalFixture(t)
  let calls = 0
  const business = { execute: async () => { calls++; return { ok: true, status: 'ok', data: {}, sources: [] } } }
  const input = { instruction: '测试', context, signal: new AbortController().signal }
  fixture.setModel(() => complete(null, [requestTool('get_weather', { city: '北京', date: '明天' })]))
  await assert.rejects(createSdkRunner(configFor(fixture, { maxSteps: 1 }), business)(input), { code: 'AGENT_INCOMPLETE' })
  assert.equal(calls, 1)
  fixture.setModel(() => complete(''))
  await assert.rejects(createSdkRunner(configFor(fixture), business)(input), { code: 'AGENT_EMPTY_ANSWER' })
  fixture.setModel(() => complete(null, [
    requestTool('get_weather', { city: '北京', date: '明天' }, 'first'),
    requestTool('get_weather', { city: '上海', date: '明天' }, 'second'),
  ]))
  await assert.rejects(createSdkRunner(configFor(fixture, { maxToolCalls: 1 }), business)(input), { code: 'AGENT_INCOMPLETE' })
  assert.equal(calls, 2)
})

test('ToolLoopAgent ends an empty public search with an explicit answer and skips queued searches', async t => {
  const fixture = await externalFixture(t)
  fixture.setModel(() => complete(null, [
    requestTool('web_search', { query: '科技新闻' }, 'first'),
    requestTool('web_search', { query: '科技新闻要闻' }, 'second'),
  ]))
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
  assert.equal(result.branch, 'tool_calls')
  assert.equal(searches, 1)
  assert.equal(fixture.counts.llm, 1)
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
