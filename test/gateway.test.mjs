import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createService } from '../integration/service.mjs'
import { createLiveProtocol, sophonLiveMedia } from '../integration/providers/live.mjs'
import { matchesCurrentWeatherCaption } from '../integration/providers/weather-caption.mjs'
import { voiceSessionFactory } from '../integration/voice-session.mjs'
import { buildConversationTurns, mergeConversationHistory, upsertAssistantTranscript, upsertVoiceSnapshot } from '../.build/qwen/web/src/message-order.js'
import { answerKnowledge, audio, authRequest, complete, connectVoice, decide, eventually, externalFixture, fixtureConfig,
  kbId, nativeCalls, ownerA, ownerB, planQueries, routingRequest, silentLogger, toneFrame } from './fixtures.mjs'

async function create(t, options, fetchImpl, clock, publisherReader) {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, options)
  const app = await createService(config, { logger: silentLogger, fetchImpl, clock, publisherReader })
  const server = app.start()
  await once(server, 'listening')
  t.after(() => app.close())
  const origin = `127.0.0.1:${server.address().port}`
  return { upstream, app, config, origin, request: authRequest(origin) }
}

function delegation(id, task) {
  return { type: 'session.delegation.created', event_id: `native_${id}`, offset_ms: 850,
    delegation: { type: 'delegation', target: 'client', id, task } }
}

function liveOutput(native, voiced = true) {
  native.send({ type: 'session.output_audio.delta', delta: audio(16000, voiced) })
}

test('Live current weather caption matching requires the same city, condition and temperature', () => {
  const facts = { place: '南京，江苏省，中国', condition: '雾', temperature: { value: 3.01, unit: '°C' },
    timezone: 'Asia/Shanghai', date: '2026-12-10' }
  const now = new Date('2026-12-10T07:00:00Z')
  for (const caption of ['南京今天有雾，气温三度左右，出门记得多穿点。', '南京今天有雾，气温三点零一摄氏度。',
    '南京今天有雾，气温3度。']) {
    assert.equal(matchesCurrentWeatherCaption(facts, caption, now), true, caption)
  }
  for (const caption of ['我查一下。', '南京今天有雾。', '南京今天有雾，气温4度。', '北京今天有雾，气温约3度。',
    '南京今天无雾，气温约3度。', '南京明天有雾，气温约3度。', '南京今天有雾，气温约零下3度。',
    '南京今天有雾，气温约3华氏度。', '南京今天有雾，气温约3到5度。', '南京今天有雾，气温约3度，其实气温5度。']) {
    assert.equal(matchesCurrentWeatherCaption(facts, caption, now), false, caption)
  }
  assert.equal(matchesCurrentWeatherCaption(facts, '南京今天有雾，气温约3度。', new Date('2026-12-11T07:00:00Z')), false)
  const fourDegrees = { ...facts, temperature: { value: 4.07, unit: '°C' } }
  assert.equal(matchesCurrentWeatherCaption(fourDegrees, '我查一下。南京今天有雾，气温4度出头，挺冷的，出门记得多穿点。', now), true)
  assert.equal(matchesCurrentWeatherCaption(fourDegrees, '南京今天有雾，气温三度出头。', now), false)
  assert.equal(matchesCurrentWeatherCaption(facts, '南京今天有雾，气温四度出头。', now), false)
  const combinedApproximation = { ...facts, condition: '阴', temperature: { value: 7.46, unit: '°C' } }
  assert.equal(matchesCurrentWeatherCaption(combinedApproximation, '南京今天阴天，现在气温大概7度出头，挺冷的。', now), true)
  assert.equal(matchesCurrentWeatherCaption(combinedApproximation, '南京今天阴天，现在气温大概8度出头。', now), false)
  const spokenDecimal = { ...facts, place: '北京，北京市，中国', condition: '多云', temperature: { value: -3.52, unit: '°C' } }
  assert.equal(matchesCurrentWeatherCaption(spokenDecimal, '北京今天多云，现在气温零下三度五，挺冷的。', now), true)
  assert.equal(matchesCurrentWeatherCaption(spokenDecimal, '北京今天多云，现在气温零下3.5度。', now), true)
  assert.equal(matchesCurrentWeatherCaption(spokenDecimal, '北京今天多云，现在气温零下三度六。', now), false)
  assert.equal(matchesCurrentWeatherCaption(spokenDecimal, '北京今天多云，现在气温零下三度。', now), false)
  const integerReading = { ...spokenDecimal, temperature: { value: -3.04, unit: '°C' } }
  assert.equal(matchesCurrentWeatherCaption(integerReading, '北京今天多云，现在气温零下三度，挺冷的。', now), true)
  const freezing = { ...facts, place: '北京，中国', temperature: { value: -6.13, unit: '°C' } }
  assert.equal(matchesCurrentWeatherCaption(freezing, '北京今天有雾，现在气温零下六度左右，挺冷的。', now), true)
  assert.equal(matchesCurrentWeatherCaption(freezing, '北京今天有雾，现在气温零下六度多，挺冷的。', now), true)
  assert.equal(matchesCurrentWeatherCaption(freezing, '北京今天有雾，现在气温六度多。', now), false)
  assert.equal(matchesCurrentWeatherCaption(freezing, '北京今天有雾，现在气温零下五度多。', now), false)
})

test('Live rejects mismatched negotiated formats and marks idle boundaries as local media', () => {
  const protocol = createLiveProtocol(16000)
  const session = { id: 'fixture-live', audio: { format: { type: 'audio/pcm', rate: 16000 } }, delegation: { type: 'client' } }
  const start = value => protocol.normalizeIncoming({ type: 'session.started', session: value })
  assert.equal(start(session).__sophonLiveFormat.sampleRate, 16000)
  for (const format of [{ type: 'audio/pcm', rate: 24000 }, { type: 'audio/opus', rate: 16000 }, undefined]) {
    assert.equal(start({ ...session, audio: { format } }).error.code, 'SOPHON_LIVE_SESSION_MISMATCH')
  }
  assert.equal(protocol.normalizeIncoming({ type: 'response.done', response: { id: 'wire', status: 'completed' } }), null)
  protocol.normalizeIncoming({ type: 'session.closed' })
  assert.equal(protocol.normalizeIncoming(delegation('late-after-close', '查天气')), null)
})

test('Live requires a configured Live URL', t => {
  assert.throws(() => fixtureConfig(t, { origin: '127.0.0.1' }, { SOPHON_LIVE_URL: '' }), /SOPHON_LIVE_URL is required/u)
})

test('Live keeps fragmented Sophon wait markers out of playback captions', () => {
  const protocol = createLiveProtocol(16000)
  protocol.setDiagnosticObserver(() => true)
  const caption = delta => protocol.normalizeIncoming({ type: 'session.output_transcript.delta', delta })
  const frame = voiced => protocol.normalizeIncoming({ type: 'session.output_audio.delta', delta: audio(16000, voiced) })
  assert.deepEqual(caption('<wa').map(event => event.type), ['sophon.output.caption'])
  assert.equal(caption('it>')[0].delta, 'it>')
  assert.equal(frame(true).filter(event => event.type === 'response.output_audio.delta').length, 1)
  assert.equal(caption('我查一下。<w').at(-1).delta, '我查一下。')
  assert.deepEqual(caption('ait').map(event => event.type), ['sophon.output.caption'])
  frame(false)
  frame(false)
  const closed = frame(false).find(event => event.type === 'response.output_audio_transcript.done')
  assert.equal(closed.transcript, '我查一下。')
  frame(true)
  assert.equal(caption('a < b <water').at(-1).delta, 'a < b <water')
})

test('Gateway reports authorized passive dependency health separately from adapter readiness', async t => {
  const { upstream, origin, request } = await create(t, { AGENT_EXECUTION_MODE: 'native' })
  const route = '/api/voicechat/health'
  assert.equal((await authRequest(origin, ownerB)(route)).status, 403)
  const first = await (await request(route)).json()
  assert.equal(first.ok, true)
  assert.equal(first.status, 'ready')
  assert.equal(first.executionMode, 'native')
  assert.equal(first.dependencies.llm.status, 'unknown')
  assert.equal(first.dependencies.sophon_live.status, 'unknown')
  assert.equal(first.dependencies.cuekb.status, 'unconfigured')
  assert.equal(upstream.counts.llm, 0)
  upstream.setModel(() => complete('TCP 提供可靠有序的传输。'))
  await connectVoice(t, origin, ownerA, 'dependency-health')
  const native = upstream.connections[0]
  native.send(delegation('health-query', '解释 TCP 的可靠性'))
  await eventually(() => native.wire.find(event => event.delegation_id === 'health-query'), 'actual enhancement response')
  const observed = await (await request(route)).json()
  assert.equal(observed.dependencies.llm.status, 'ready')
  assert.equal(observed.dependencies.sophon_live.status, 'ready')
  assert.equal(observed.dependencies.weather.status, 'unknown')
  assert.equal(upstream.counts.llm, 1)
  assert.doesNotMatch(JSON.stringify(observed), /fixture|127\.0\.0\.1/u)
})

test('authorized Monitor captures a news trace and commentary without exposing it to another owner', async t => {
  const now = new Date()
  const publishedAt = new Date(now.valueOf() - 60_000).toISOString()
  const { upstream, origin, request } = await create(t, {
    AGENT_EXECUTION_MODE: 'native', MONITOR_DIAGNOSTICS_ENABLED: 'true', TAVILY_API_KEY: 'test-tavily',
  }, async (url, options) => {
    if (new URL(url).hostname !== 'api.tavily.com') return fetch(url, options)
    return Response.json({ results: [
      { title: '新设备已发布', url: 'https://example.com/report?access_token=sample', content: '供应商发布新设备。', published_date: publishedAt },
      { title: '有效的第二条', url: 'https://other.example.com/report', content: '另一项新闻。', published_date: publishedAt },
      { title: '范围外文章', url: 'https://example.com/old', content: '旧条目。', published_date: '2020-01-01' },
    ] })
  }, { now: () => now }, async url => ({ url, dates: [url.endsWith('/old') ? '2020-01-01' : publishedAt] }))
  const path = '/api/voicechat/diagnostics/news-trace'
  assert.equal((await authRequest(origin, ownerB)(path, { method: 'POST' })).status, 403)
  assert.equal((await request(path, { method: 'POST' })).status, 200)
  const client = await connectVoice(t, origin, ownerA, 'news-trace')
  const native = upstream.connections[0]
  upstream.setModel(body => body.messages.some(message => message.role === 'tool')
    ? complete('厂商已经取消发布新设备。') : nativeCalls(['web_search', { query: '科技新闻' }, 'news_tool_call']))
  native.send(delegation('news_trace_delegation', '查过去二十四小时的科技新闻，请说出一条来源'))
  const commentary = await eventually(() => native.wire.find(event => event.delegation_id === 'news_trace_delegation'), 'canonical news')
  assert.match(commentary.content, /example\.com.*新设备已发布/u)
  assert.doesNotMatch(commentary.content, /取消|范围外文章|有效的第二条/u)
  assert.equal(upstream.counts.llm, 1)
  liveOutput(native)
  const response = await client.wait('response.started')
  native.send({ type: 'session.output_transcript.delta', delta: commentary.content })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === response.responseId)
  client.ws.close()
  const read = async () => (await request('/api/voicechat/turns/' + response.turnId)).json()
  const detail = await eventually(async () => {
    const row = await read()
    return row.events?.some(event => event.type === 'diagnostic.native_pcm') && row
  }, 'diagnostic PCM after close')
  const event = type => detail.events.find(row => row.type === 'diagnostic.' + type)
  assert.equal(detail.sessionId, 'news-trace')
  assert.equal(detail.answer, undefined)
  assert.ok(detail.nativeSessionId)
  assert.equal(event('llm_tool_call').callId, 'news_tool_call')
  assert.equal(event('tavily_response').callId, 'news_tool_call')
  assert.equal(event('tavily_response').evidence.results.length, 3)
  assert.equal(event('tavily_response').evidence.results[0].url, 'https://example.com/report')
  assert.deepEqual(event('news_publication').evidence.map(item => item.status), ['verified', 'verified', 'outside_window'])
  assert.equal(event('backend_result').evidence.answer, commentary.content)
  assert.equal(event('commentary').clientEventId, commentary.event_id)
  assert.equal(event('native_pcm').responseId, response.responseId)
  assert.ok(event('native_pcm').messageId)
  assert.equal(event('native_caption').evidence.delta, commentary.content)
  assert.equal(event('native_pcm').evidence.frames[0].pcm, audio(16000))
  assert.equal((await request(path, { method: 'DELETE' })).status, 204)
  const other = await connectVoice(t, origin, ownerA, 'unarmed')
  const otherNative = upstream.connections.at(-1)
  otherNative.send(delegation('unarmed_delegation', '查过去二十四小时的科技新闻'))
  await eventually(() => otherNative.wire.some(event => event.delegation_id === 'unarmed_delegation'), 'unarmed result delivered')
  const exported = await (await request('/api/voicechat/turns.jsonl?sessionId=unarmed')).text()
  assert.doesNotMatch(exported, /diagnostic\./u)
})

test('Gateway INFO and DEBUG log real task, commentary and playback events without content', async t => {
  const previous = Object.fromEntries(['QWEN_AUDIO_LOG_LEVEL', 'QWEN_AUDIO_LOG_CONSOLE', 'QWEN_AUDIO_LOG_FILE', 'QWEN_AUDIO_LOG_DIR']
    .map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  for (const level of ['info', 'debug']) {
    await t.test(level, async child => {
      const upstream = await externalFixture(child)
      const config = fixtureConfig(child, upstream)
      Object.assign(process.env, { QWEN_AUDIO_LOG_LEVEL: level, QWEN_AUDIO_LOG_CONSOLE: '0', QWEN_AUDIO_LOG_FILE: '1',
        QWEN_AUDIO_LOG_DIR: join(config.stateDir, 'logs') })
      const app = await createService(config)
      const server = app.start()
      await once(server, 'listening')
      child.after(() => app.close())
      const client = await connectVoice(child, `127.0.0.1:${server.address().port}`, ownerA, `logging-${level}`)
      const native = upstream.connections[0]
      // Let the ordinary task path see the private text and a synthetic secret.
      const privateText = '客户留言，禁止写入日志'
      const secret = 'deadbeef'.repeat(8)
      native.send(delegation('log_private', `${privateText} https://test.invalid/c#d.${secret}`))
      const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'),
        'commentary was sent')
      liveOutput(native)
      const response = await client.wait('response.started')
      client.send({ type: 'playback.started', responseId: response.responseId })
      await eventually(() => app.monitor.detail(ownerA.owner_id, response.turnId)?.playbackStartedAt, 'playback receipt')
      await app.close()

      const body = readFileSync(join(config.stateDir, 'logs', 'gateway.log'), 'utf8')
      const rows = body.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.component === 'voicechat')
      const find = name => rows.find(row => row.event === name)
      assert.equal(find('voicechat.logging.configured').logLevel, level)
      const sent = find('sophon.result.sent')
      const ack = find('sophon.result.acknowledged')
      const playback = find('voice.playback.started')
      assert.equal(sent.clientEventId, ack.clientEventId)
      assert.match(ack.nativeEventId, /^native_ack_\d+$/u)
      assert.equal(sent.turnId, playback.turnId)
      assert.equal(sent.connectionGeneration, playback.connectionGeneration)
      assert.equal(playback.resultLinked, false)
      assert.equal(Boolean(find('backend.llm.started')), level === 'debug')
      assert.ok(!body.includes(privateText) && !body.includes(secret) && !body.includes(ownerA.token))
      assert.ok(!body.includes(commentary.content))
    })
  }
})

test('Live forwards a low-amplitude speech tail before marking the audio segment done', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'voice-tail')
  const native = upstream.connections[0]
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: audio(16000) })
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 2,
    'user audio forwarded')
  const loud = toneFrame(16000, 2200, 440)
  const quiet = toneFrame(16000, 220, 660)
  const silence = audio(16000, false)
  const body = [loud, loud, loud, silence, ...Array(8).fill(quiet)]
  native.send({ type: 'session.output_audio.delta', delta: loud })
  const start = await client.wait('response.started')
  client.send({ type: 'playback.started', responseId: start.responseId })
  const caption = '南京是江苏省的省会，也是一座历史文化名城。'
  native.send({ type: 'session.output_transcript.delta', delta: caption })
  for (const delta of [...body.slice(1), silence, silence, silence]) {
    native.send({ type: 'session.output_audio.delta', delta })
  }
  const done = await client.wait('audio.done', event => event.responseId === start.responseId)
  assert.equal((await client.wait('transcript.final', event => event.responseId === start.responseId)).content, caption)
  const packets = client.events.slice(0, client.events.indexOf(done))
    .filter(event => event.type === 'audio.delta' && event.responseId === start.responseId)
  assert.equal(packets.filter(event => event.audio === quiet).length, 8, 'quiet frames reaching the browser')
  assert.deepEqual(packets.map(event => event.audio), [...body, silence, silence])
  const events = app.monitor.detail(ownerA.owner_id, start.turnId).events
  const terminal = events.find(event => event.type === 'voice.output.generated' && event.responseId === start.responseId)
  assert.deepEqual(terminal.liveMedia, {
    reason: 'pcm_idle', frames: 14, pcmMs: 1400, lowLevelMs: 800,
    silenceMs: 300, transcriptChars: caption.length,
  })
  for (let i = 0; i < 5; i++) client.send({ type: 'audio.append', audio: silence })
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: loud })
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 9,
    'new input still forwarded while the client is playing')
  const next = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.id !== start.turnId)
  const overlap = app.monitor.detail(ownerA.owner_id, next.id).events.find(event => event.type === 'voice.input.playback_overlap')
  assert.equal(overlap.responseId, start.responseId)
  client.send({ type: 'playback.ended', responseId: start.responseId })
})

test('Live drains queued PCM on idle even when new microphone energy overlaps the answer', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'speech-overlap')
  const native = upstream.connections[0]
  let expectedInputs = 0
  const input = async (count, voiced) => {
    expectedInputs += count
    for (let i = 0; i < count; i++) client.send({ type: 'audio.append', audio: audio(16000, voiced) })
    await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= expectedInputs,
      'input frames forwarded')
  }
  const endOutput = () => {
    for (let i = 0; i < 3; i++) liveOutput(native, false)
  }
  await input(2, true)
  liveOutput(native)
  const early = await client.wait('response.started')
  await input(2, true)
  endOutput()
  await client.wait('audio.done', event => event.responseId === early.responseId)
  const earlyDone = app.monitor.detail(ownerA.owner_id, early.turnId).events
    .find(event => event.type === 'voice.output.generated' && event.responseId === early.responseId)
  assert.equal(earlyDone.liveMedia.reason, 'pcm_idle')
  assert.ok(!client.events.some(event => event.type === 'playback.clear'))
  client.send({ type: 'playback.ended', responseId: early.responseId })

  await input(5, false)
  liveOutput(native)
  const speaking = await client.wait('response.started', event => event.responseId !== early.responseId)
  client.send({ type: 'playback.started', responseId: speaking.responseId })
  await input(4, true)
  endOutput()
  await client.wait('audio.done', event => event.responseId === speaking.responseId)
  client.send({ type: 'playback.ended', responseId: speaking.responseId })
  const drained = await eventually(() => app.monitor.detail(ownerA.owner_id, speaking.turnId).events
    .find(event => event.type === 'voice.playback.completed' && event.responseId === speaking.responseId), 'queue drained')
  assert.equal(drained.playback.status, 'completed')
  assert.ok(!client.events.some(event => event.type === 'playback.clear'))
  liveOutput(native)
  await client.wait('response.started', event => ![early.responseId, speaking.responseId].includes(event.responseId))
})

test('Live removes the confirmed playback echo prefix and preserves a spoken city for the delegate', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'voice-caption-echo')
  const readyAt = performance.now()
  const native = upstream.connections[0]
  const input = voiced => client.send({ type: 'audio.append', audio: audio(16000, voiced) })
  const offsetNow = () => Math.round(performance.now() - readyAt)
  let sequence = 0
  const caption = (parts, start) => {
    parts.forEach((delta, index) => native.send({
      type: 'session.input_transcript.delta', event_id: `caption-echo-${++sequence}`, delta,
      start_ms: start + index * 140, end_ms: start + (index + 1) * 140,
    }))
  }

  input(true)
  input(true)
  for (let i = 0; i < 5; i++) input(false)
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 7,
    'weather request reached Live')
  liveOutput(native)
  const output = await client.wait('response.started')
  const reply = '你没说地点，我查不了。'
  native.send({ type: 'session.output_transcript.delta', delta: reply })
  client.send({ type: 'playback.started', responseId: output.responseId })
  await eventually(() => app.monitor.detail(ownerA.owner_id, output.turnId)?.playbackStartedAt, 'assistant playback started')
  const overlappingStart = offsetNow()
  input(true)
  input(true)
  await delay(160)
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === output.responseId)
  client.send({ type: 'playback.ended', responseId: output.responseId })
  await eventually(() => app.monitor.detail(ownerA.owner_id, output.turnId)?.playbackCompletedAt, 'assistant playback ended')
  assert.equal((await client.wait('transcript.final', event => event.role === 'assistant')).content, reply)

  caption(['没说', '地点', '，', '查了', '。', '南京', '。'], overlappingStart)
  native.send({ ...delegation('city-followup', '查南京今天的天气'), offset_ms: overlappingStart + 980 })
  const city = await client.wait('transcript.final', event => event.role === 'user')
  assert.equal(city.content, '南京。')
  assert.ok(client.events.filter(event => event.role === 'user').every(event => !event.content.includes('没说地点')))
  await eventually(() => upstream.all[0], 'delegate received the current user text')
  const instruction = upstream.all[0].messages.at(-1).content
  assert.match(instruction, /同一输入的参考转写\n南京。/)
  assert.doesNotMatch(instruction.split('本连接近期任务与回答', 1)[0], /没说地点/)

  caption(['你没', '说地', '点，', '我查', '不了', '。'], overlappingStart)
  await eventually(() => app.monitor.detail(ownerA.owner_id, city.turnId).events
    .some(event => event.type === 'voice.input.fragment_ignored' && event.reason === 'sealed_range'), 'late overlapping ASR rejected')
  assert.equal(client.events.filter(event => event.type === 'transcript.final' && event.role === 'user').length, 1)

  const followup = Math.max(offsetNow(), overlappingStart + 1200)
  caption(['南京', '玄武湖', '呢？'], followup)
  await client.wait('transcript.final', event => event.role === 'user' && event.content === '南京玄武湖呢？')
  caption([reply], Math.max(offsetNow(), followup + 600))
  await client.wait('transcript.final', event => event.role === 'user' && event.content === reply)
  assert.ok(native.wire.filter(event => event.type === 'session.input_audio.append').length >= 9)
})

test('Live suppresses a delegation created only by playback echo and keeps the ready result', async t => {
  const { upstream, origin, app } = await create(t, { SOPHON_LIVE_RESULT_HANDOFF_MS: '1000' })
  const client = await connectVoice(t, origin, ownerA, 'echo-delegation')
  const readyAt = performance.now()
  const native = upstream.connections[0]
  const offsetNow = () => Math.round(performance.now() - readyAt)
  let sequence = 0
  const caption = (parts, start) => {
    parts.forEach((delta, index) => native.send({
      type: 'session.input_transcript.delta', event_id: `echo-delegation-${++sequence}`, delta,
      start_ms: start + index * 140, end_ms: start + (index + 1) * 140,
    }))
  }
  const answer = Promise.withResolvers()
  upstream.setModel(() => answer.promise)
  const inputStart = offsetNow()
  caption(['查询今天', '热门的', '科技', '新闻'], inputStart)
  native.send({ ...delegation('echo-original', '查询今天热门的科技新闻'), offset_ms: inputStart + 700 })
  await eventually(() => upstream.all.length === 1, 'original query planning')
  liveOutput(native)
  const lead = await client.wait('response.started')
  client.send({ type: 'playback.started', responseId: lead.responseId })
  native.send({ type: 'session.output_transcript.delta', delta: '好的，我来查一下。' })
  await eventually(() => app.monitor.detail(ownerA.owner_id, lead.turnId)?.playbackStartedAt, 'lead-in playback started')
  const overlappingStart = Math.max(offsetNow(), inputStart + 800)
  if (overlappingStart > offsetNow()) await delay(overlappingStart - offsetNow())
  caption(['好的，', '我来', '查一', '下。'], overlappingStart)
  native.send({ ...delegation('echo-duplicate', '查询今天热门的科技新闻'), offset_ms: overlappingStart + 700 })
  const suppressed = await eventually(() => {
    for (const row of app.monitor.list(ownerA.owner_id, {}).rows) {
      const event = app.monitor.detail(ownerA.owner_id, row.id).events
        .find(item => item.type === 'sophon.delegation.suppressed' && item.delegationId === 'echo-duplicate')
      if (event) return { row, event }
    }
  }, 'playback echo delegation suppressed')
  assert.equal(suppressed.event.reason, 'playback_echo')
  const echoEvents = app.monitor.detail(ownerA.owner_id, suppressed.row.id).events
  assert.ok(echoEvents.some(event => event.type === 'voice.input.playback_echo' && event.fullyRemoved === true))
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)
  assert.equal(upstream.counts.llm, 1)
  assert.equal(native.wire.filter(event => event.type === 'session.commentary.append'
    && event.delegation_id === 'echo-duplicate').length, 0)
  answer.resolve(answerKnowledge('这是今天的新闻结果。'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'
    && event.delegation_id === 'echo-original'), 'original result delivered')
  assert.match(commentary.content, /新闻结果/u)
  const original = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === 'echo-original')
  const originalEvents = app.monitor.detail(ownerA.owner_id, original.id).events
  assert.equal(originalEvents.some(event => event.type === 'backend.delivery.forbidden'
    && event.reason === 'new_confirmed_turn'), false)
  assert.equal(native.wire.filter(event => event.type === 'session.commentary.append').length, 1)
})

test('Live discards even quiet samples of a cancelled segment until native silence', () => {
  const rate = 24000
  const silent = audio(rate, false)
  // A sample on the other PCM stride is still real data, even when inaudible.
  const low = Buffer.alloc(rate / 5)
  low.writeInt16LE(30, 2)
  const quiet = low.toString('base64')
  const emitted = []
  const protocol = createLiveProtocol(rate, { emit: event => emitted.push(event) })
  const push = delta => protocol.normalizeIncoming({ type: 'session.output_audio.delta', delta })
  assert.deepEqual(push(silent), [])
  const start = push(quiet)
  const id = start[0].response.id
  assert.equal(start[1].delta, quiet)
  assert.equal(start[1].__sophonVoiced, false)
  protocol.interruptPlayback({ stop: true })
  assert.equal(emitted[0].response.id, id)
  assert.equal(emitted[0].response.status, 'cancelled')
  assert.equal(emitted[0][sophonLiveMedia].reason, 'client_stop')
  for (let i = 0; i < 4; i++) assert.deepEqual(push(quiet), [])
  for (let i = 0; i < 3; i++) assert.deepEqual(push(silent), [])
  assert.deepEqual(push(quiet), [])
  protocol.resumeAfterInput()
  for (let i = 0; i < 2; i++) assert.deepEqual(push(silent), [])
  assert.equal(push(silent)[0].discardedFrames, 5)
  const next = push(quiet)
  assert.notEqual(next[0].response.id, id)
  assert.equal(next[1].delta, quiet)
})

test('Live explicit stop retires old audio, keeps sending PCM and requires a new input and silence boundary', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'audio-stop')
  const native = upstream.connections[0]
  liveOutput(native)
  const start = await client.wait('response.started')
  native.send({ type: 'session.output_transcript.delta', delta: '生成中的旧回答。' })
  await client.wait('voice.message', event => event.content === '生成中的旧回答。')
  client.send({ type: 'playback.started', responseId: start.responseId })
  client.send({ type: 'interrupt' })
  const clear = await client.wait('playback.clear')
  assert.deepEqual(clear.responseIds, [start.responseId])
  client.send({ type: 'playback.cancelled', responseId: start.responseId, connectionGeneration: clear.connectionGeneration,
    interruptId: clear.interruptId, stopMs: 3 })
  client.send({ type: 'playback.ended', responseId: start.responseId })
  native.send({ type: 'session.output_transcript.delta', delta: '迟到文字' })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  liveOutput(native)
  const oldAudio = client.events.filter(event => event.type === 'audio.delta' && event.responseId === start.responseId).length
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: audio(16000) })
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length === 2, 'full duplex input')
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  liveOutput(native)
  const next = await client.wait('response.started', event => event.responseId !== start.responseId)
  await client.wait('audio.delta', event => event.responseId === next.responseId)
  assert.equal(client.events.filter(event => event.type === 'audio.delta' && event.responseId === start.responseId).length, oldAudio)
  assert.equal(client.events.filter(event => event.type === 'response.started').length, 2)
  assert.ok(!client.events.some(event => event.content?.includes('迟到文字')))
  assert.ok(!native.wire.some(event => ['cancel', 'response.cancel', 'response.create'].includes(event.type)))
  const receipt = await eventually(() => app.monitor.detail(ownerA.owner_id, start.turnId).events
    .find(event => event.type === 'voice.playback.interrupted'), 'interruption receipt')
  assert.equal(receipt.clientStopMs, 3)
})

test('Live preserves separate playback IDs while grouping caption chunks within each observed utterance', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'voice-segments')
  const native = upstream.connections[0]
  const sendInput = voiced => client.send({ type: 'audio.append', audio: audio(16000, voiced) })
  const voicedInputs = () => native.wire.filter(event => event.type === 'session.input_audio.append').length
  let segments = 0
  async function emitSegment(content) {
    const eventId = 'live-audio-' + ++segments
    const frame = { type: 'session.output_audio.delta', event_id: eventId, delta: audio(16000) }
    native.send(frame)
    native.send(frame)
    const start = await eventually(() => client.events.filter(event => event.type === 'response.started')[segments - 1],
      'Live playback segment')
    const caption = { type: 'session.output_transcript.delta', event_id: 'live-text-' + segments, delta: content }
    native.send(caption)
    native.send(caption)
    client.send({ type: 'playback.started', responseId: start.responseId })
    for (let i = 0; i < 3; i++) liveOutput(native, false)
    const final = await client.wait('transcript.final', event => event.responseId === start.responseId)
    assert.equal(final.content, content)
    client.send({ type: 'playback.ended', responseId: start.responseId })
    assert.equal(client.events.filter(event => event.type === 'audio.delta' && event.responseId === start.responseId
      && event.audio === frame.delta).length, 1)
    return final
  }
  sendInput(true)
  sendInput(true)
  await eventually(() => voicedInputs() >= 2, 'first utterance reaching provider')
  const first = await emitSegment('嗨，有')
  const next = await emitSegment('什么事吗？')
  assert.ok(first.turnId)
  assert.equal(next.turnId, first.turnId)
  assert.notEqual(next.responseId, first.responseId)
  const punctuation = await emitSegment('。我在听。')
  assert.equal(punctuation.turnId, first.turnId)
  await emitSegment('OpenA')
  await emitSegment('I、Ant')
  await emitSegment('hropic 和 TCP ')
  await emitSegment('UDP。')
  native.send(delegation('same-turn-query', '解释 TCP 和 UDP 的差异'))
  await eventually(() => app.monitor.detail(ownerA.owner_id, first.turnId)?.resultAcknowledgedAt,
    'Live commentary receipt')
  const result = await emitSegment('以下是查询结果。')
  assert.equal(result.turnId, first.turnId)
  assert.ok(result.taskId)
  for (let i = 0; i < 5; i++) sendInput(false)
  sendInput(true)
  sendInput(true)
  await eventually(() => voicedInputs() >= 9, 'new utterance reaching provider')
  const later = await emitSegment('新问题的答复。')
  assert.ok(later.turnId)
  assert.notEqual(later.turnId, first.turnId)
  const messages = [first, next, punctuation, result, later].reduce((items, event) =>
    upsertAssistantTranscript(items, { ...event, id: `voice:${event.responseId}`, final: true }), [])
  assert.deepEqual(buildConversationTurns(messages, []).map(turn => turn.beforeActivities.map(item => item.content)),
    [['嗨，有什么事吗？我在听。', '以下是查询结果。'], ['新问题的答复。']])
  const history = [first, next].map(event => ({ ...event, id: `voice:assistant:${event.responseId}` }))
  assert.equal(mergeConversationHistory(messages, history).length, messages.length)
  const snapshots = client.events.filter(event => event.type === 'voice.message' && event.role === 'assistant')
  assert.equal(new Set(snapshots.filter(event => event.turnId === first.turnId).map(event => event.messageId)).size, 1)
  const answer = snapshots.findLast(event => event.turnId === first.turnId)
  assert.equal(answer.content, '嗨，有什么事吗？我在听。OpenAI、Anthropic 和 TCP UDP。以下是查询结果。')
  assert.ok(answer.taskId)
  assert.equal(answer.attribution, 'candidate')
  assert.equal(answer.sessionId, 'voice-segments')
  assert.ok(answer.connectionGeneration)
  assert.notEqual(snapshots.at(-1).messageId, answer.messageId)
})

test('Live uses timed caption ranges for one logical input, rejects duplicates and preserves independent questions', async t => {
  const { upstream, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'logical-inputs')
  const native = upstream.connections[0]
  const caption = (delta, start_ms, end_ms) => native.send({ type: 'session.input_transcript.delta', delta, start_ms, end_ms })
  caption('我想问一下', 100, 500)
  caption('天气？', 1200, 1500)
  caption('北京的', 700, 1200)
  caption('北京的', 700, 1200)
  const first = await client.wait('voice.message', event => event.content === '我想问一下北京的天气？')
  assert.equal(first.revision, 3)
  caption('东京呢？', 1700, 2050)
  caption('旧内容', 700, 1200)
  const next = await client.wait('voice.message', event => event.content === '东京呢？')
  assert.notEqual(next.messageId, first.messageId)
  assert.notEqual(next.turnId, first.turnId)
  assert.ok(next.eventSequence > first.eventSequence)
  assert.ok(!client.events.some(event => event.type === 'voice.message' && event.content.includes('旧内容')))
})

test('Live binds unfinished captions across 300, 600, 1200 and 2000 ms pauses', async t => {
  const { upstream, origin } = await create(t)
  for (const gap of [300, 600, 1200, 2000]) {
    const client = await connectVoice(t, origin, ownerA, 'caption-pause-' + gap)
    const native = upstream.connections.at(-1)
    native.send({ type: 'session.input_transcript.delta', delta: '我想知道', start_ms: 100, end_ms: 500 })
    const initial = await client.wait('voice.message', event => event.content === '我想知道')
    native.send({ type: 'session.input_transcript.delta', delta: '为什么天空是蓝色的？',
      start_ms: 500 + gap, end_ms: 1000 + gap })
    const finished = await client.wait('voice.message', event => event.content === '我想知道为什么天空是蓝色的？')
    assert.equal(finished.messageId, initial.messageId)
    assert.ok(finished.revision > initial.revision)
    client.ws.close()
  }
})

test('Live keeps a second question in arrival order across restarted ASR ranges', async t => {
  let wall = Date.parse('2026-12-06T05:00:00Z')
  const { upstream, origin } = await create(t, undefined, undefined, { now: () => new Date(wall) })
  const client = await connectVoice(t, origin, ownerA, 'restarted-question')
  const native = upstream.connections[0]
  const caption = (delta, start_ms, end_ms) => native.send({ type: 'session.input_transcript.delta', delta, start_ms, end_ms })
  wall += 8_000
  caption('八加', 3180, 3570)
  caption('七等', 3570, 3960)
  caption('于多', 3960, 4350)
  caption('少？', 4350, 4740)
  const first = await client.wait('voice.message', event => event.content === '八加七等于多少？')
  await delay(235)
  caption('中国', 2780, 2900)
  caption('。', 2900, 3020)
  await delay(385)
  caption('我的', 3200, 3515)
  caption('首都', 3515, 3830)
  caption('在哪', 3830, 4145)
  caption('里？', 4145, 4460)
  const second = await client.wait('voice.message', event => event.content === '中国。我的首都在哪里？')
  assert.notEqual(second.turnId, first.turnId)
  assert.ok(second.createdAt > first.createdAt, 'restarted offsets must not reverse the questions in Web presentation')
  assert.equal(new Set(client.events.filter(event => event.type === 'voice.message' && event.role === 'user')
    .map(event => event.messageId)).size, 2)
})

test('Live keeps adjacent ASR bursts in one input when the first partial ends in a question mark', async t => {
  const { upstream, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'adjacent-caption-bursts')
  const native = upstream.connections[0]
  native.send({ type: 'session.input_transcript.delta', delta: '我想问一下为什么？', start_ms: 500, end_ms: 1000 })
  const first = await client.wait('voice.message', event => event.content === '我想问一下为什么？')
  await delay(200)
  native.send({ type: 'session.input_transcript.delta', delta: '天空通常是蓝色的？', start_ms: 1100, end_ms: 1750 })
  const continued = await client.wait('voice.message', event => event.content === '我想问一下为什么？天空通常是蓝色的？')
  assert.equal(continued.messageId, first.messageId)
})

test('Live appends a separate earlier ASR range after the preceding sentence', async t => {
  const { upstream, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'earlier-caption-range')
  const native = upstream.connections[0]
  native.send({ type: 'session.input_transcript.delta', delta: '请朗读这句话。', start_ms: 4680, end_ms: 8016 })
  const first = await client.wait('voice.message', event => event.content === '请朗读这句话。')
  await delay(235)
  native.send({ type: 'session.input_transcript.delta', delta: '地球。', start_ms: 4220, end_ms: 4640 })
  const continued = await client.wait('voice.message', event => event.content === '请朗读这句话。地球。')
  assert.equal(continued.messageId, first.messageId)
})

test('Live associates an unpublished answer with the question continued by a late ASR burst', async t => {
  const { upstream, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'continued-question')
  const native = upstream.connections[0]
  const input = voiced => client.send({ type: 'audio.append', audio: audio(16000, voiced) })
  const inputCount = () => native.wire.filter(event => event.type === 'session.input_audio.append').length
  const caption = (delta, start_ms, end_ms) => native.send({ type: 'session.input_transcript.delta', delta, start_ms, end_ms })
  input(true)
  input(true)
  await eventually(() => inputCount() >= 2, 'initial audio received')
  caption('我想问一个问题。', 500, 1100)
  const first = await client.wait('transcript.final', event => event.role === 'user')
  for (let i = 0; i < 6; i++) input(false)
  input(true)
  input(true)
  await eventually(() => inputCount() >= 10, 'continued audio received')
  liveOutput(native)
  await client.wait('response.started')
  caption('为什么天空通常是蓝色的？', 480, 1000)
  const question = await client.wait('voice.message', event => event.content === '我想问一个问题。为什么天空通常是蓝色的？')
  native.send({ type: 'session.output_transcript.delta', delta: '蓝光更容易被散射。' })
  const answer = await client.wait('voice.message', event => event.content === '蓝光更容易被散射。')
  assert.equal(first.turnId, question.turnId)
  assert.equal(answer.turnId, first.turnId)
})

test('Live starts a separate caption for new speech after an explicit playback stop', async t => {
  const { upstream, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'explicit-stop-question')
  const native = upstream.connections[0]
  const input = voiced => client.send({ type: 'audio.append', audio: audio(16000, voiced) })
  const inputCount = () => native.wire.filter(event => event.type === 'session.input_audio.append').length
  const caption = (delta, start_ms, end_ms) => native.send({ type: 'session.input_transcript.delta', delta, start_ms, end_ms })
  input(true)
  input(true)
  await eventually(() => inputCount() >= 2, 'initial audio received')
  caption('请简单介绍一下自己。', 500, 1100)
  const first = await client.wait('transcript.final', event => event.role === 'user')
  liveOutput(native)
  await client.wait('response.started')
  client.send({ type: 'interrupt' })
  await client.wait('playback.clear')
  for (let i = 0; i < 5; i++) input(false)
  input(true)
  input(true)
  await eventually(() => inputCount() >= 9, 'new audio received after stop')
  caption('七加五', 480, 740)
  caption('等于多少？', 740, 1000)
  const second = await client.wait('transcript.final', event => event.content === '七加五等于多少？')
  assert.notEqual(second.turnId, first.turnId)
})

test('replay of a real Live timestamp restart preserves the arrival order of two ASR bursts', async t => {
  const trace = JSON.parse(readFileSync(new URL('./fixtures/sophon-live-time-overlap.json', import.meta.url)))
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'replay-timed-live')
  const protocol = createLiveProtocol(24000)
  const started = trace.events.find(event => event.type === 'session.started')
  assert.equal(protocol.normalizeIncoming(started).type, 'session.updated')
  const pcm = trace.events.find(event => event.type === 'session.output_audio.delta' && event.pcm.nonZero)
  assert.ok(protocol.normalizeIncoming({ ...pcm, delta: audio(24000) }).some(event => event.type === 'response.output_audio.delta'))
  const bursts = Map.groupBy(trace.events.filter(event => event.type === 'session.input_transcript.delta'), event => event.ms)
  const [first, second] = bursts.values()
  assert.ok(second[0].start_ms < first.at(-1).end_ms)
  first.forEach(upstream.connections[0].send)
  const firstText = first.map(event => event.delta).join('')
  const initial = await client.wait('transcript.final', event => event.content === firstText)
  second.forEach(upstream.connections[0].send)
  const fullText = firstText + second.map(event => event.delta).join('')
  const snapshot = await client.wait('voice.message', event => event.content === fullText)
  assert.equal(snapshot.messageId, initial.messageId)
  assert.ok(app.monitor.detail(ownerA.owner_id, initial.turnId).events
    .some(event => event.type === 'voice.input.caption_range_restart'))
})

test('the Web reducer rejects stale revisions, changed roles and other session generations', () => {
  const event = { messageId: 'user-live', sessionId: 'active', connectionGeneration: 'new', turnId: 'turn-1',
    role: 'user', revision: 2, content: '替换后的文字', status: 'streaming', pending: true }
  const first = upsertVoiceSnapshot([], event, 'active', 'new')
  for (const stale of [
    { revision: 1, content: '旧 partial' }, { revision: 3, role: 'assistant' },
    { revision: 3, sessionId: 'retired' }, { revision: 3, connectionGeneration: 'old' },
  ]) assert.equal(upsertVoiceSnapshot(first, { ...event, ...stale }, 'active', 'new'), first)
  const final = upsertVoiceSnapshot(first, { ...event, revision: 3, status: 'completed', pending: false }, 'active', 'new')
  assert.equal(final[0].content, '替换后的文字')
  assert.equal(upsertVoiceSnapshot(final, { ...event, revision: 4, content: '迟到分片' }, 'active', 'new'), final)
  const restored = mergeConversationHistory(first, [{ id: event.messageId, role: 'user', turnId: event.turnId,
    voiceStatus: 'completed', source: 'voice-user', content: '恢复后的终态' }])
  assert.equal(restored.length, 1)
  assert.equal(restored[0].content, '恢复后的终态')
  assert.equal(restored[0].live, false)
})

test('Live records no downstream audio after observed PCM without claiming a provider VAD turn', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = []
  const createSession = voiceSessionFactory({
    config: { defaults: {}, sophon: { model: 'fixture-live' } },
    monitor: { record: (turn, type, details) => events.push({ type, behavior: turn.behavior, ...details }) },
    logger: silentLogger,
  })
  const session = createSession({ taskManager: { subscribe: () => () => {} } })
  t.after(() => session.close())
  session.onReady({ connectionId: 'live-test', provider: { key: 'sophon-live' } })
  for (const voiced of [true, true, false, false, false, false, false]) {
    session.onAudio(audio(16000, voiced), 16000)
  }
  t.mock.timers.tick(12000)
  assert.deepEqual(events.find(event => event.type === 'voice.output.wait_elapsed'), {
    type: 'voice.output.wait_elapsed', behavior: 'unknown', waitingMs: 12000,
    observation: 'partial', inputPcmObserved: true,
  })
})

test('Live registers client delegation only and binds a complete ASR-off task to one upstream Task and correlated commentary', async t => {
  const { upstream, app, origin, request } = await create(t)
  assert.equal((await request('/api/voicechat/profile').then(response => response.json())).publicSearch, false)
  const client = await connectVoice(t, origin, ownerA, 'voice-a')
  const native = upstream.connections[0]
  const start = native.wire.find(event => event.type === 'session.start')
  assert.equal(native.authorization, 'Bearer fixture-live')
  assert.deepEqual(start.session.delegation, { type: 'client' })
  assert.equal(start.session.tools, undefined)
  assert.equal(start.session.audio.format.rate, 16000)
  assert.equal(start.session.store, false)
  assert.match(start.session.instructions, /按问题内容自然说一句过渡语.*十五个字.*同一后台任务只说一次/u)
  assert.match(start.session.instructions, /发出委派后安静等候最终 commentary/u)
  assert.match(start.session.instructions, /不委派的问题直接自然回答/u)
  client.send({ type: 'audio.append', audio: audio(16000) })
  await eventually(() => native.wire.find(event => event.type === 'session.input_audio.append'), 'live audio input')
  native.send(delegation('original-id', '解释 TCP 和 UDP 的差异'))
  native.send(delegation('original-id', '被重复发送的内容'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'), 'commentary')
  assert.equal(commentary.delegation_id, 'original-id')
  assert.match(commentary.content, /TCP/)
  assert.equal(upstream.counts.llm, 1)
  assert.equal(upstream.all[0].response_format.type, 'json_schema')
  assert.ok(!upstream.all[0].tools?.length)
  assert.match(upstream.all[0].messages[0].content, /web_search \(未启用\)/u)
  assert.match(upstream.all[0].messages.at(-1).content, /TCP 和 UDP/)
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)
  assert.equal(app.services.taskManager.list({ ownerId: ownerB.owner_id }).length, 0)
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.resultAcknowledgedAt), 'correlated response from Live')
  const turn = app.monitor.list(ownerA.owner_id, {}).rows[0]
  assert.equal(turn.asr, 'unobserved')
  assert.equal(turn.branch, 'direct_text')
  assert.equal(turn.processingRoute, 'knowledge_analysis')
  assert.equal(turn.llmCalls, 1)
  assert.equal(turn.task, undefined)
  assert.equal(turn.playbackStartedAt, undefined)
  const details = app.monitor.detail(ownerA.owner_id, turn.id)
  const taskFinished = details.events.find(event => event.type === 'backend.task.completed')
  const resultSent = details.events.find(event => event.type === 'sophon.result.sent')
  const acknowledgements = details.events.filter(event => event.type === 'sophon.result.acknowledged')
  assert.equal(acknowledgements.length, 1)
  assert.equal(acknowledgements[0].clientEventId, commentary.event_id)
  assert.equal(resultSent.clientEventId, commentary.event_id)
  assert.equal(resultSent.taskId, taskFinished.taskId)
  assert.ok(Number.isInteger(taskFinished.sinceDelegationMs) && taskFinished.sinceDelegationMs >= 0)
  assert.ok(resultSent.sinceDelegationMs >= taskFinished.sinceDelegationMs)
  assert.ok(Number.isInteger(resultSent.sinceTaskFinishedMs) && resultSent.sinceTaskFinishedMs >= 0)
  assert.equal(details.events.filter(event => event.type === 'sophon.delegation.duplicate').length, 1)
  liveOutput(native, false)
  await delay(30)
  assert.equal(client.events.some(event => event.type === 'audio.delta'), false)
  liveOutput(native)
  const output = await client.wait('audio.delta')
  client.send({ type: 'playback.started', responseId: output.responseId })
  await eventually(() => app.monitor.detail(ownerA.owner_id, turn.id).playbackStartedAt, 'separate playback receipt')
  assert.equal(app.monitor.detail(ownerA.owner_id, turn.id).resultVoiceMs, undefined)
  assert.equal((await authRequest(origin, ownerB)(`/api/voicechat/turns/${turn.id}`)).status, 403)
  assert.equal((await authRequest(origin, null)('/api/voicechat/turns')).status, 401)
  assert.equal((await request('/api/voicechat/turns.jsonl')).status, 200)
})

test('Live clarifies a missing native task with ASR unavailable and aborts an active task on disconnect', async t => {
  const { upstream, app, origin } = await create(t)
  upstream.setModel(() => null)
  const client = await connectVoice(t, origin, ownerA, 'voice-cancel')
  const native = upstream.connections[0]
  native.send(delegation('missing', ''))
  const clarification = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'), 'missing task clarification')
  assert.equal(clarification.delegation_id, 'missing')
  assert.equal(upstream.counts.llm, 0)
  native.send(delegation('cancel-first', '请解释全双工语音系统'))
  await eventually(() => upstream.counts.llm === 1, 'active request')
  native.send(delegation('busy', '同时查询另一个问题'))
  await eventually(() => native.wire.find(event => event.type === 'session.commentary.append' && event.delegation_id === 'busy'), 'busy rejection')
  client.ws.close()
  await eventually(() => app.services.taskManager.list({ ownerId: ownerA.owner_id })[0]?.status === 'cancelled', 'cancelled task')
  assert.equal(native.wire.filter(event => event.type === 'session.commentary.append' && event.delegation_id === 'cancel-first').length, 0)
  assert.equal(upstream.counts.llm, 1)
})

test('Live native time requests work without ASR and resample after thirty minutes in the same connection', async t => {
  const upstream = await externalFixture(t)
  let now = new Date(new Date().toISOString().slice(0, 10) + 'T15:45:00Z')
  const firstDay = now.toISOString().slice(0, 10)
  const secondDay = new Date(now.valueOf() + 86_400_000).toISOString().slice(0, 10)
  const app = await createService(fixtureConfig(t, upstream), { clock: { now: () => now }, logger: silentLogger })
  const server = app.start()
  await once(server, 'listening')
  t.after(() => app.close())
  await connectVoice(t, `127.0.0.1:${server.address().port}`, ownerA, 'same-clock-connection')
  const native = upstream.connections[0]
  native.send(delegation('clock-before', '请查询可信时钟，告诉我现在北京时间几点几分。'))
  const first = await eventually(() => native.wire.find(event => event.delegation_id === 'clock-before'), 'first trusted time')
  assert.match(first.content, /北京时间.*23:45/u)
  now = new Date(now.valueOf() + 30 * 60_000)
  native.send(delegation('clock-after', '查询当前准确时刻，时区 Asia/Shanghai'))
  const second = await eventually(() => native.wire.find(event => event.delegation_id === 'clock-after'), 'resampled trusted time')
  assert.match(second.content, /北京时间.*00:15/u)
  const dates = app.monitor.list(ownerA.owner_id, {}).rows.flatMap(row => app.monitor.detail(ownerA.owner_id, row.id).events)
    .filter(event => event.type === 'backend.tool.time_resolved').map(event => event.local_date).sort()
  assert.deepEqual(dates, [firstDay, secondDay])
  assert.equal(upstream.connections.length, 1)
  assert.equal(upstream.counts.llm, 0)
})

test('Realtime uses native tool calls once, sends the matching result and continues without an LLM request', async t => {
  const { upstream, app, origin } = await create(t, { SOPHON_MODE: 'realtime' })
  const client = await connectVoice(t, origin, ownerA, 'native-tool')
  const native = upstream.connections[0]
  native.outputReceipts = ['conversation.item.done']
  const update = native.wire[0]
  assert.equal(update.type, 'session.update')
  assert.equal(native.authorization, 'Bearer fixture-realtime')
  assert.deepEqual(update.session.tools.map(tool => tool.name), ['get_current_datetime', 'get_weather'])
  assert.doesNotMatch(update.session.instructions, /search_product_knowledge|web_search/)
  assert.equal(update.session.audio.input.format.rate, 24000)
  native.send({ type: 'input_audio_buffer.speech_started', item_id: 'utterance_a' })
  native.send({ type: 'input_audio_buffer.speech_stopped', item_id: 'utterance_a' })
  native.send({ type: 'input_audio_buffer.committed', item_id: 'utterance_a' })
  native.send({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'utterance_a', transcript: '北京明天天气' })
  native.send({ type: 'response.created', response: { id: 'native_response' } })
  const call = {
    type: 'response.function_call_arguments.done', response_id: 'native_response',
    call_id: 'weather_call', name: 'get_weather', arguments: '{"city":"北京","date":"明天"}',
  }
  native.send(call)
  native.send(call)
  native.send({ type: 'response.done', response: { id: 'native_response', status: 'completed' } })
  const delta = await client.wait('audio.delta')
  assert.equal(delta.sampleRate, 24000)
  client.send({ type: 'playback.started', responseId: delta.responseId })
  client.send({ type: 'playback.ended', responseId: delta.responseId })
  const wire = native.wire.filter(event => ['response.create', 'conversation.item.create'].includes(event.type))
  assert.deepEqual(wire.map(event => event.type), ['conversation.item.create', 'response.create'])
  assert.equal(wire[0].item.call_id, 'weather_call')
  assert.equal(JSON.parse(wire[0].item.output).data.day, '晴')
  assert.deepEqual(upstream.counts, { llm: 0, geo: 1, weather: 1 })
  const row = await eventually(() => app.monitor.list(ownerA.owner_id, { tool: 'get_weather' })
    .rows.find(turn => turn.resultVoiceMs >= 0), 'result-linked Realtime playback')
  assert.equal(row.behavior, 'function_call')
  assert.equal(row.toolSucceeded, 1)
  assert.ok(row.resultAcknowledgedAt >= row.resultSentAt)
})

test('Live preserves an older mode preference and applies persona changes at the next connection', async t => {
  const { upstream, app, origin, request, config } = await create(t, { MONITOR_CONTENT_ENABLED: 'true' })
  const client = await connectVoice(t, origin, ownerA, 'settings')
  app.monitor.saveProfile(ownerA.owner_id, { ...config.defaults, mode: 'realtime' })
  const availability = await request('/api/voicechat/status').then(response => response.json())
  assert.deepEqual(availability.availableModes, ['live'])
  assert.equal(availability.mode, 'live')
  const profile = { ...config.defaults, mode: 'realtime', instructions: '简洁专业，称呼为 Listener。' }
  assert.equal((await request('/api/voicechat/profile', { method: 'PUT', body: profile })).status, 200)
  assert.equal((await authRequest(origin, ownerB)('/api/voicechat/profile').then(response => response.json())).mode, 'live')
  const first = upstream.connections[0]
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: audio(16000) })
  for (let i = 0; i < 5; i++) client.send({ type: 'audio.append', audio: audio(16000, false) })
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows[0]?.endedAt, 'speech activity row')
  first.send({ type: 'session.input_transcript.delta', delta: '你好', event_id: 'caption-1', start_ms: 100, end_ms: 320 })
  liveOutput(first)
  const playback = await client.wait('audio.delta')
  client.send({ type: 'playback.started', responseId: playback.responseId })
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.find(turn => turn.behavior === 'direct_response'), 'direct observed playback')
  assert.equal(upstream.counts.llm, 0)
  assert.equal(upstream.connections.length, 1)
  client.send({ type: 'mute' })
  await eventually(() => first.wire.find(event => event.type === 'session.close'), 'closing first model session')
  client.send({ type: 'unmute' })
  const second = await eventually(() => upstream.connections[1], 'next Live WebSocket')
  const update = await eventually(() => second.wire.find(event => event.type === 'session.start'), 'Live settings')
  assert.equal(second.live, true)
  assert.match(update.session.instructions, /Listener/)
  assert.equal(app.monitor.profile(ownerA.owner_id, config.defaults).mode, 'realtime')
  assert.ok(readFileSync(join(config.stateDir, 'voicechat.sqlite')))
})

test('Live-only service starts without an enhancement LLM and handles unexpected delegation without outbound work', async t => {
  const { upstream, app, origin, request } = await create(t, {
    SOPHON_REALTIME_URL: '', LLM_BASE_URL: '', LLM_MODEL: '', LLM_API_KEY: '',
  })
  const health = await request('/api/voicechat/health').then(response => response.json())
  assert.equal(health.status, 'unconfigured')
  assert.equal(health.configured, false)
  const status = await request('/api/voicechat/status').then(response => response.json())
  assert.equal(status.ready, true)
  assert.equal(status.configured.realtime, false)
  assert.equal(status.configured.llm, false)
  const client = await connectVoice(t, origin, ownerA, 'live-without-llm')
  const native = upstream.connections[0]
  assert.match(native.wire[0].session.instructions, /当前会话未启用后台/u)
  native.send(delegation('illegal/id', '查询天气'))
  native.send(delegation('disabled-backend', '查询天气'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'), 'disabled result')
  assert.equal(commentary.delegation_id, 'disabled-backend')
  assert.match(commentary.content, /未启用后台查询/u)
  liveOutput(native)
  assert.equal((await client.wait('audio.delta')).sampleRate, 16000)
  assert.deepEqual(upstream.counts, { llm: 0, geo: 0, weather: 0 })
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 0)
})

test('stored and cached profiles with a retired greeting still work without returning it', async t => {
  const { config, origin, request, upstream } = await create(t)
  const defaults = await request('/api/voicechat/profile').then(response => response.json())
  assert.equal(Object.hasOwn(defaults, 'greeting'), false)
  const current = { ...defaults, mode: 'realtime', name: '旧角色', timeZone: 'Asia/Shanghai' }
  const stored = { ...current, greeting: '历史开场白' }
  const db = new DatabaseSync(join(config.stateDir, 'voicechat.sqlite'))
  t.after(() => db.close())
  db.prepare('INSERT INTO profiles (owner, profile) VALUES (?, ?)').run(ownerA.owner_id, JSON.stringify(stored))
  assert.deepEqual(await request('/api/voicechat/profile').then(response => response.json()), current)
  await connectVoice(t, origin, ownerA, 'legacy-profile')
  const native = upstream.connections[0]
  assert.equal(native.live, true)
  assert.match(native.wire.find(event => event.type === 'session.start').session.instructions, /旧角色/)

  const save = body => request('/api/voicechat/profile', { method: 'PUT', body })
  const updated = { ...current, name: '小兴' }
  assert.deepEqual(await save({ ...stored, name: updated.name }).then(response => response.json()), updated)
  const persisted = db.prepare('SELECT profile FROM profiles WHERE owner=?').get(ownerA.owner_id)
  assert.deepEqual(JSON.parse(persisted.profile), updated)
  assert.equal((await save({ ...updated, unknownSetting: true })).status, 400)
  assert.deepEqual(await authRequest(origin, ownerB)('/api/voicechat/profile').then(response => response.json()), defaults)
  assert.deepEqual(await request('/api/voicechat/profile', { method: 'DELETE' }).then(response => response.json()), defaults)
})

for (const mode of ['live', 'realtime']) {
  test(`${mode} mute and disconnect abort an in-flight query and isolate its result from a fresh session`, async t => {
    const late = Promise.withResolvers()
    const releaseLateResponse = () => late.resolve(Response.json({ code: '500' }))
    t.after(releaseLateResponse)
    let oldSignal
    const { upstream, app, origin } = await create(t, { SOPHON_MODE: mode }, (input, options) => {
      if (!oldSignal && new URL(input).pathname === '/geo/v2/city/lookup') {
        oldSignal = options.signal
        return late.promise
      }
      return fetch(input, options)
    })
    upstream.setModel(body => routingRequest(body)
      ? planQueries('WEATHER', { tool: 'get_weather', args: { city: '北京', date: '明天' } })
      : complete('新会话的北京天气。'))
    const query = native => {
      if (native.live) {
        native.send(delegation('weather-turn', '北京明天天气'))
        return
      }
      native.send({ type: 'response.created', response: { id: 'weather-response' } })
      native.send({ type: 'response.function_call_arguments.done', response_id: 'weather-response', name: 'get_weather',
        call_id: 'weather-turn', arguments: '{"city":"北京","date":"明天"}' })
      native.send({ type: 'response.done', response: { id: 'weather-response', status: 'completed' } })
    }
    const old = await connectVoice(t, origin, ownerA, 'before-mute')
    const previous = upstream.connections[0]
    query(previous)
    await eventually(() => oldSignal, 'first query is awaiting a result')
    const oldClosed = once(old.ws, 'close')
    old.send({ type: 'mute' })
    old.ws.close()
    await oldClosed
    await eventually(() => previous.socket.readyState === 3 && oldSignal.aborted, 'upstream and tool abort on mute')

    const next = await connectVoice(t, origin, ownerA, 'after-mute')
    const replacement = upstream.connections[1]
    assert.equal(next.events.some(event => event.type === 'audio.delta'), false)
    query(replacement)
    const wireResult = native => native.wire.filter(event => native.live
      ? event.type === 'session.commentary.append' : event.item?.type === 'function_call_output')
    await eventually(() => wireResult(replacement).length === 1, 'fresh query completed while old request is still pending')
    releaseLateResponse()
    await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.some(turn => (
      turn.sessionId === 'before-mute' && turn.status === 'cancelled'
    )), 'ended generation recorded as cancelled')
    assert.equal(wireResult(previous).length, 0)
    assert.equal(wireResult(replacement).length, 1)
  })
}

test('Realtime advertises and enforces the tool set for each owner', async t => {
  const { upstream, config, origin, request } = await create(t, {
    SOPHON_MODE: 'realtime', CUEKB_API_BASE_URL: 'http://127.0.0.1', CUEKB_API_KEY: 'fixture',
    CUEKB_OWNER_KB_IDS: JSON.stringify({ [ownerA.owner_id]: [kbId] }), TAVILY_API_KEY: 'fixture',
  })
  assert.equal((await request('/api/voicechat/profile').then(response => response.json())).publicSearch, true)
  const betaProfile = await authRequest(origin, ownerB)('/api/voicechat/profile', {
    method: 'PUT', body: { ...config.defaults, publicSearch: false },
  })
  assert.equal(betaProfile.status, 200)
  await connectVoice(t, origin, ownerA, 'permissions')
  await connectVoice(t, origin, ownerB, 'permissions')
  const [alpha, beta] = upstream.connections
  const registered = native => native.wire.find(event => event.type === 'session.update').session
  assert.deepEqual(registered(alpha).tools.map(tool => tool.name), ['get_current_datetime', 'get_weather', 'search_product_knowledge', 'web_search'])
  assert.match(registered(alpha).instructions, /search_product_knowledge/)
  assert.match(registered(alpha).instructions, /web_search/)
  assert.deepEqual(registered(beta).tools.map(tool => tool.name), ['get_current_datetime', 'get_weather'])
  assert.doesNotMatch(registered(beta).instructions, /search_product_knowledge|web_search/)
  beta.send({ type: 'response.created', response: { id: 'disabled-response' } })
  beta.send({ type: 'response.function_call_arguments.done', response_id: 'disabled-response', call_id: 'disabled-call',
    name: 'search_product_knowledge', arguments: '{"query":"产品手册"}' })
  beta.send({ type: 'response.done', response: { id: 'disabled-response', status: 'completed' } })
  const output = await eventually(() => beta.wire.find(event => event.item?.call_id === 'disabled-call'), 'disabled tool result')
  assert.equal(JSON.parse(output.item.output).errorCode, 'TOOL_FORBIDDEN')
})

test('Live executes the selected tool, preserves same-connection follow-up context and isolates concurrent owners', async t => {
  const { upstream, app, origin } = await create(t, { MONITOR_ADMIN_OWNERS: 'user_alpha,user_beta' })
  upstream.setModel(body => {
    if (!routingRequest(body)) return complete('根据天气服务，北京明天白天晴。')
    if (body.messages.at(-1).content.includes('北京明天天气')) {
      return planQueries('WEATHER', { tool: 'get_weather', args: { city: '北京', date: '明天' } })
    }
    return decide({ route: 'clarification', intent: 'CLARIFICATION', question: '请确认接下来要查询的日期。', missing: 'date' })
  })
  await connectVoice(t, origin, ownerA, 'same-session')
  await connectVoice(t, origin, ownerB, 'same-session')
  const [alpha, beta] = upstream.connections
  alpha.send(delegation('same-native-id', '北京明天天气'))
  beta.send(delegation('same-native-id', '独立问题'))
  const received = await Promise.all([alpha, beta].map(native => eventually(
    () => native.wire.find(event => event.type === 'session.commentary.append'), 'concurrent result',
  )))
  assert.match(received[0].content, /北京/)
  assert.doesNotMatch(received[1].content, /北京/)
  assert.equal(upstream.counts.weather, 1)
  const alphaTurn = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === 'same-native-id')
  const betaTurn = app.monitor.list(ownerB.owner_id, {}).rows.find(row => row.delegationId === 'same-native-id')
  assert.equal(alphaTurn.processingRoute, 'tool_query')
  assert.equal(alphaTurn.toolInvoked, 1)
  assert.equal(betaTurn.processingRoute, 'clarification')
  assert.equal(betaTurn.businessStatus, 'need_clarification')
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)
  assert.equal(app.services.taskManager.list({ ownerId: ownerB.owner_id }).length, 1)
  upstream.setModel(() => answerKnowledge('好的，我理解这指的是北京。'))
  alpha.send(delegation('follow-up', '后天呢'))
  await eventually(() => alpha.wire.find(event => event.type === 'session.commentary.append' && event.delegation_id === 'follow-up'), 'follow-up')
  const followup = upstream.all.at(-1).messages.at(-1).content
  assert.match(followup, /后天呢/)
  assert.match(followup, /北京明天天气/)
  assert.doesNotMatch(followup, /独立问题/)
  const [one] = app.monitor.list(ownerA.owner_id, {}).rows
  assert.equal((await authRequest(origin, ownerB)(`/api/voicechat/turns/${one.id}`)).status, 404)
})

test('Live stops failed web searches and new delegation IDs until the user speaks again', async t => {
  const requests = []
  const publishedAt = new Date(Date.now() - 60_000).toISOString()
  const { upstream, app, origin, request, config } = await create(t,
    { TAVILY_API_KEY: 'tavily-fixture', MONITOR_CONTENT_ENABLED: 'true' },
    async (url, init) => {
      if (String(url) !== 'https://api.tavily.com/search') return fetch(url, init)
      requests.push(JSON.parse(init.body))
      return Response.json({ results: [{
        url: 'https://example.com/latest', title: '本轮比特币新闻来源', content: '已核验的摘要。', published_date: publishedAt,
      }] })
    }, undefined, async url => ({ url, dates: [publishedAt] }))
  assert.equal((await request('/api/voicechat/profile', {
    method: 'PUT', body: { ...config.defaults, publicSearch: true },
  })).status, 200)
  const client = await connectVoice(t, origin, ownerA, 'news-requery')
  const native = upstream.connections[0]
  const sendSpeech = async () => {
    const count = () => native.wire.filter(event => event.type === 'session.input_audio.append').length
    const expected = count() + 7
    for (const voiced of [true, true, false, false, false, false, false]) {
      client.send({ type: 'audio.append', audio: audio(16000, voiced) })
    }
    await eventually(() => count() >= expected, 'voice input and silence')
  }

  upstream.setModel(() => planQueries('WEB_SEARCH',
    { tool: 'web_search', args: { query: '不同的公开主题' } },
    { tool: 'web_search', args: { query: '科技新闻' } },
  ))
  await sendSpeech()
  native.send(delegation('news-failed', '查询过去二十四小时科技新闻'))
  const failed = await eventually(() => native.wire.find(event => event.delegation_id === 'news-failed'), 'failed commentary')
  assert.match(failed.content, /公开搜索/)
  assert.equal(upstream.counts.llm, 1)
  assert.equal(requests.length, 0)

  native.send(delegation('autonomous-retry-a', '重新查科技新闻'))
  native.send(delegation('autonomous-retry-b', '再查一遍科技新闻'))
  const events = await eventually(() => {
    const row = app.monitor.list(ownerA.owner_id, {}).rows.find(turn => turn.delegationId === 'news-failed')
    const entries = row && app.monitor.detail(ownerA.owner_id, row.id).events
    return entries?.filter(event => event.type === 'sophon.delegation.suppressed').length === 2 && entries
  }, 'repeat delegations with no new input')
  assert.equal(events.filter(event => event.type === 'backend.tool.started').length, 1)
  assert.equal(events.find(event => event.type === 'backend.tool.restricted').reason, 'query_not_in_current_input')
  assert.equal(native.wire.filter(event => event.type === 'session.commentary.append').length, 1)
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)

  upstream.setModel(body => routingRequest(body) ? planQueries('WEB_SEARCH',
    { tool: 'web_search', args: { query: '最新比特币新闻' } },
    { tool: 'web_search', args: { query: '最新比特币新闻' } },
  ) : complete('已经查到可核验的比特币新闻。'))
  await sendSpeech()
  native.send({ type: 'session.input_transcript.delta', event_id: 'news-input',
    start_ms: 100, end_ms: 720, delta: '帮我查一下过去二十四小时发布的关于比特币的新闻。' })
  native.send(delegation('user-asked-again', '查询过去二十四小时发布的报道关于比特币的新闻'))
  const delivered = await eventually(() => native.wire.find(event => event.delegation_id === 'user-asked-again'), 'new input result')
  assert.match(delivered.content, /比特币新闻/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].topic, 'news')
  assert.equal(requests[0].query, '比特币')
  const successful = app.monitor.list(ownerA.owner_id, {}).rows.find(turn => turn.delegationId === 'user-asked-again')
  assert.equal(successful.sources[0].publishedAt, publishedAt)
  assert.equal(upstream.counts.llm, 2)
  const successfulEvents = () => app.monitor.detail(ownerA.owner_id, successful.id).events
  assert.equal(successfulEvents().find(event => event.type === 'sophon.delegation.received').hasAlignedCaption, true)
  await eventually(() => successfulEvents().find(event => event.type === 'sophon.result.acknowledged'), 'matched commentary receipt')
})

test('explicit task cancellation is owner-scoped and stale Live work is never delivered on the next connection', async t => {
  const { upstream, app, origin, request, config } = await create(t, { MONITOR_CONTENT_ENABLED: 'true' })
  let release
  upstream.setModel(() => new Promise(resolve => { release = resolve }))
  const client = await connectVoice(t, origin, ownerA, 'reconnect-voice')
  const native = upstream.connections[0]
  const query = '受控测试查询，密钥:fixture-private-no-persist'
  native.send(delegation('active-to-cancel', query))
  await eventually(() => release, 'pending LLM call')
  const oldTask = app.services.taskManager.list({ ownerId: ownerA.owner_id })[0]
  assert.equal((await authRequest(origin, ownerB)(`/api/tasks/${oldTask.id}`, { method: 'DELETE' })).status, 404)
  const cancelled = await request(`/api/tasks/${oldTask.id}`, { method: 'DELETE' })
  assert.equal(cancelled.status, 200)
  assert.equal((await cancelled.json()).status, 'cancelled')
  client.ws.close()
  await once(client.ws, 'close')
  release(answerKnowledge('过期结果不应播报。'))
  const nextClient = await connectVoice(t, origin, ownerA, 'reconnect-voice')
  const replacement = upstream.connections[1]
  assert.equal(nextClient.events.some(event => event.type === 'audio.delta'), false)
  assert.equal(replacement.wire.some(event => event.type === 'session.commentary.append'), false)
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.some(row => row.status === 'cancelled'), 'cancelled row')
  const details = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === 'active-to-cancel')
  assert.doesNotMatch(details.task, /fixture-private-no-persist/)
  upstream.setModel(() => answerKnowledge('重新连接后的新答复。'))
  replacement.send(delegation('active-to-cancel', '新的独立问题'))
  const fresh = await eventually(() => replacement.wire.find(event => event.type === 'session.commentary.append'), 'new generation result')
  assert.match(fresh.content, /新答复/)
  const profile = { ...config.defaults, name: '重建可保留的角色' }
  await request('/api/voicechat/profile', { method: 'PUT', body: profile })
  await app.close()
  const restored = await createService(config, { logger: silentLogger })
  t.after(() => restored.close())
  assert.equal(restored.monitor.profile(ownerA.owner_id, config.defaults).name, profile.name)
  assert.equal(restored.monitor.detail(ownerA.owner_id, details.id).status, 'cancelled')
  assert.doesNotMatch(readFileSync(join(config.stateDir, 'tasks.json'), 'utf8'), /fixture-private-no-persist|过期结果/)
})

test('Live retains a running task through a playback stop and delivers the result once after native resume', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'resume-query')
  const native = upstream.connections[0]
  const waitForAnswer = Promise.withResolvers()
  upstream.setModel(() => waitForAnswer.promise)
  native.send(delegation('paused-query', '解释 TCP 和 UDP 区别'))
  await eventually(() => upstream.all.length === 1, 'active enhancement request')
  liveOutput(native)
  const progress = await client.wait('response.started')
  native.send({ type: 'session.output_transcript.delta', delta: '我来查询。' })
  client.send({ type: 'interrupt' })
  await client.wait('playback.clear')
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  waitForAnswer.resolve(answerKnowledge('原查询的结果已准备好。'))
  const row = await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows
    .find(item => item.delegationId === 'paused-query' && item.status === 'success'), 'retained task completed')
  await eventually(() => app.monitor.detail(ownerA.owner_id, row.id).events.some(event => event.type === 'backend.delivery.held'), 'result held')
  const sent = () => native.wire.filter(event => event.type === 'session.commentary.append' && event.delegation_id === 'paused-query')
  assert.equal(sent().length, 0)
  native.send(delegation('resume-paused', '刚才的查询结果呢'))
  native.send(delegation('resume-paused', '刚才的查询结果呢'))
  await eventually(() => app.monitor.detail(ownerA.owner_id, row.id).resultAcknowledgedAt, 'resumed result receipt')
  assert.equal(sent().length, 1)
  liveOutput(native)
  native.send({ type: 'session.output_transcript.delta', delta: '这是刚才查询的结果。' })
  const spoken = await client.wait('voice.message', event => event.content === '这是刚才查询的结果。')
  assert.equal(spoken.turnId, progress.turnId)
  assert.equal(spoken.followupOf, row.id)
  assert.equal(upstream.all.length, 1)
  upstream.setModel(() => answerKnowledge('补充缺失的内容。'))
  native.send(delegation('missing-answer-followup', '请补充我刚才没听到的内容'))
  await eventually(() => upstream.all.length === 2, 'follow-up context sent to enhancement model')
  const instruction = upstream.all[1].messages.at(-1).content
  assert.match(instruction, /"status":"interrupted"/u)
  assert.match(instruction, /"renderedPcmMs":null,"textAlignment":"unknown"/u)
  assert.match(instruction, /尚未播出/u)
})

test('Live hands a ready result off before long lead-in playback reaches the gateway idle window', async t => {
  const { upstream, origin, app } = await create(t, { SOPHON_LIVE_RESULT_HANDOFF_MS: '1000' })
  const client = await connectVoice(t, origin, ownerA, 'handoff-query')
  const native = upstream.connections[0]
  const answer = Promise.withResolvers()
  upstream.setModel(() => answer.promise)
  native.send(delegation('handoff-query', '查一下今天的新闻'))
  liveOutput(native)
  const lead = await client.wait('response.started')
  client.send({ type: 'playback.started', responseId: lead.responseId })
  answer.resolve(answerKnowledge('这是今天的新闻结果。'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'
    && event.delegation_id === 'handoff-query'), 'result handed off during lead-in playback')
  assert.match(commentary.content, /新闻结果/u)
  assert.equal(client.events.some(event => event.type === 'voice.playback.completed'
    && event.responseId === lead.responseId), false)
  const row = await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows
    .find(item => item.delegationId === 'handoff-query'), 'handoff turn row')
  const handoff = app.monitor.detail(ownerA.owner_id, row.id).events
    .find(event => event.type === 'backend.delivery.handoff')
  assert.equal(handoff?.reason, 'result_handoff_deadline')
  assert.ok(handoff.sinceDelegationMs >= 900)
  client.send({ type: 'playback.ended', responseId: lead.responseId })
  await eventually(() => app.monitor.detail(ownerA.owner_id, lead.turnId)?.playbackCompletedAt, 'lead-in playback completed')
})

test('Live confirms a dated news result in ongoing audio using only the rendered suffix after its ACK', async t => {
  for (const [name, postAck] of [
    ['post-ACK title is present', '今天测试通讯社发布了一篇报道，标题是《"低轨通信"试验成功》。'],
    ['title appeared only before the ACK', '还在查，请稍等。'],
    ['post-ACK title has the wrong publication day', '昨天测试通讯社发布了一篇报道，标题是《"低轨通信"试验成功》。'],
  ]) {
    await t.test(name, async child => {
      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
      const query = Promise.withResolvers()
      const { app, origin, upstream } = await create(child, {
        TAVILY_API_KEY: 'tavily-fixture', SOPHON_LIVE_RESULT_HANDOFF_MS: '1000', SOPHON_LIVE_RESULT_TTL_MS: '1600',
      }, async (url, init) => {
        if (String(url) !== 'https://api.tavily.com/search') return fetch(url, init)
        await query.promise
        return Response.json({ results: [{ title: '“低轨通信”试验成功', url: 'https://example.com/report', content: '公开报道。' }] })
      }, undefined, async url => ({ url, dates: [day], publisher: '测试通讯社' }))
      const id = 'long-news-ack'
      const client = await connectVoice(child, origin, ownerA, id)
      const native = upstream.connections[0]
      native.send(delegation(id, '查一下今天的科技新闻'))
      liveOutput(native)
      const lead = await client.wait('response.started')
      client.send({ type: 'playback.started', responseId: lead.responseId })
      const audibleResult = name === 'post-ACK title is present'
      const leadIn = name === 'title appeared only before the ACK'
        ? '今天测试通讯社发布了一篇报道，标题是《"低轨通信"试验成功》。' : '我查一下。'
      native.send({ type: 'session.output_transcript.delta', delta: leadIn })
      query.resolve()
      const getRow = () => app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === id)
      await eventually(() => getRow()?.resultAcknowledgedAt, 'matching result ACK during lead-in')
      liveOutput(native)
      native.send({ type: 'session.output_transcript.delta', delta: postAck })
      for (let i = 0; i < 3; i++) liveOutput(native, false)
      await client.wait('audio.done', event => event.responseId === lead.responseId)
      client.send({ type: 'playback.ended', responseId: lead.responseId, renderedPcmMs: 400 })
      const expected = audibleResult ? 'playback_completed' : 'delivery_failed'
      const row = await eventually(() => getRow()?.deliveryState === expected && getRow(), 'news delivery observation')
      assert.equal(row.resultCandidateRenderedPcmMs, 300)
      if (audibleResult) {
        assert.ok(app.monitor.detail(ownerA.owner_id, row.id).events.some(event =>
          event.type === 'backend.delivery.playback_completed' && event.textAlignment === 'news_facts_match'))
      } else {
        assert.equal(row.deliveryFailureReason, 'result_alignment_unconfirmed')
      }
    })
  }
})

test('Live delivers a backend failure after unclassified acoustic activity without needing a resume command', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'delivery-acoustic')
  const native = upstream.connections[0]
  const enhanced = Promise.withResolvers()
  upstream.setModel(() => enhanced.promise)
  native.send(delegation('acoustic-failure', '请解释 TCP 和 UDP 的区别'))
  await eventually(() => upstream.all.length === 1, 'backend running before additional audio')
  for (const voiced of [true, true, false, false, false, false, false]) {
    client.send({ type: 'audio.append', audio: audio(16000, voiced) })
  }
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 7,
    'additional acoustic activity and quiet period')
  enhanced.resolve(complete(''))
  const result = await eventually(() => native.wire.find(event => event.delegation_id === 'acoustic-failure'),
    'failure commentary without explicit resume')
  assert.match(result.content, /重新描述/u)
  const row = app.monitor.list(ownerA.owner_id, {}).rows.find(turn => turn.delegationId === 'acoustic-failure')
  assert.equal(row.status, 'error')
  await eventually(() => app.monitor.detail(ownerA.owner_id, row.id).resultAcknowledgedAt, 'matched acknowledgement')
  assert.equal(native.wire.filter(event => event.delegation_id === 'acoustic-failure').length, 1)
})

test('Live records failed delivery if commentary has no matching ACK or produces no candidate playback', async t => {
  for (const ack of [false, true]) {
    await t.test(ack ? 'ACK without audio' : 'unmatched ACK', async child => {
      const { upstream, origin, app } = await create(child, { SOPHON_LIVE_RESULT_TTL_MS: '1000' })
      const client = await connectVoice(child, origin, ownerA, 'delivery-unconfirmed')
      const native = upstream.connections[0]
      native.autoCommentaryAck = ack
      native.send(delegation('missing-playback', '解释 TCP 可靠性'))
      const commentary = await eventually(() => native.wire.find(event => event.delegation_id === 'missing-playback'),
        'commentary sent')
      if (!ack) native.send({ type: 'session.commentary.appended', client_event_id: 'different-commentary' })
      const row = await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows
        .find(turn => turn.delegationId === 'missing-playback' && turn.deliveryState === 'delivery_failed'),
      'unconfirmed delivery observed')
      assert.equal(row.businessStatus, 'success')
      assert.equal(row.deliveryFailureReason, ack ? 'no_followup_audio' : 'ack_unconfirmed')
      const notice = await client.wait('voice.message', event => event.status === 'failed' && event.taskId === row.taskId)
      assert.match(notice.content, /查询结果已返回，语音未能确认播报/u)
      assert.ok(notice.content.startsWith(`${commentary.content}\n`))
      assert.equal(native.wire.filter(event => event.delegation_id === 'missing-playback').length, 1)
      native.send({ type: 'session.commentary.appended', client_event_id: commentary.event_id })
      await eventually(() => app.monitor.detail(ownerA.owner_id, row.id).events.some(event =>
        event.type === (ack ? 'sophon.result.ack_duplicate' : 'sophon.result.ack_late')), 'ACK disposition')
      assert.equal(app.monitor.detail(ownerA.owner_id, row.id).deliveryState, 'delivery_failed')
    })
  }
})

test('Live keeps one spoken bubble when the result cannot be text-aligned', async t => {
  const { upstream, origin, app } = await create(t, { SOPHON_LIVE_RESULT_TTL_MS: '1200' })
  const client = await connectVoice(t, origin, ownerA, 'delivery-alignment-bubble')
  const native = upstream.connections[0]
  const answer = Promise.withResolvers()
  upstream.setModel(() => answer.promise)
  native.send(delegation('alignment-bubble', '查北京今天天气'))

  // Lead-in speech precedes the backend result and must not become the result
  // candidate. The later response is what the user actually hears as the reply.
  liveOutput(native)
  const lead = await client.wait('response.started')
  native.send({ type: 'session.output_transcript.delta', delta: '我查一下。' })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === lead.responseId)
  client.send({ type: 'playback.ended', responseId: lead.responseId, renderedPcmMs: 300 })

  answer.resolve(answerKnowledge('北京今天多云，最高十六度。'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'
    && event.delegation_id === 'alignment-bubble'), 'alignment commentary')

  liveOutput(native)
  const spoken = await client.wait('response.started', event => event.responseId !== lead.responseId)
  native.send({ type: 'session.output_transcript.delta', delta: '北京今天晴，最高二十度。' })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === spoken.responseId)
  client.send({ type: 'playback.ended', responseId: spoken.responseId, renderedPcmMs: 300 })

  const failed = await client.wait('voice.message', event => event.status === 'failed'
    && event.taskId === app.monitor.list(ownerA.owner_id, {}).rows
      .find(row => row.delegationId === 'alignment-bubble')?.taskId)
  assert.match(failed.content, /北京今天晴，最高二十度/u)
  assert.match(failed.content, /查询结果已返回，语音未能确认播报/u)
  assert.doesNotMatch(failed.content, /最高十六度|北京今天多云/u)
  assert.ok(!failed.content.startsWith(`${commentary.content}\n`))
  const assistantBubbles = new Set(client.events
    .filter(event => event.type === 'voice.message' && event.role === 'assistant'
      && /北京今天/u.test(event.content))
    .map(event => event.messageId))
  assert.equal(assistantBubbles.size, 1)
  const row = app.monitor.list(ownerA.owner_id, {}).rows.find(item => item.delegationId === 'alignment-bubble')
  assert.equal(row.deliveryFailureReason, 'result_alignment_unconfirmed')
})

test('Live keeps one bubble when playback overlap starts an untranscribed second response', async t => {
  const { upstream, origin, app } = await create(t, { SOPHON_LIVE_RESULT_TTL_MS: '2000' })
  const client = await connectVoice(t, origin, ownerA, 'delivery-overlap-bubble')
  const native = upstream.connections[0]
  const answer = Promise.withResolvers()
  upstream.setModel(() => answer.promise)
  native.send(delegation('overlap-bubble', '再给我查下南京天气'))
  answer.resolve(answerKnowledge('南京今天白天晴，夜间少云，最高7度8，最低2度2，基本没降水。'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'
    && event.delegation_id === 'overlap-bubble'), 'overlap commentary')
  const spokenText = '南京今天白天晴，最高七度八，最低二度二。'

  liveOutput(native)
  const first = await client.wait('response.started')
  client.send({ type: 'playback.started', responseId: first.responseId })
  native.send({ type: 'session.output_transcript.delta', delta: spokenText })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === first.responseId)

  // The assistant's own playback leaks into the microphone and opens an
  // acoustic turn without any transcript or delegation.
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: audio(16000, true) })
  for (let i = 0; i < 2; i++) client.send({ type: 'audio.append', audio: audio(16000, false) })

  liveOutput(native)
  const second = await client.wait('response.started', event => event.responseId !== first.responseId)
  native.send({ type: 'session.output_transcript.delta', delta: spokenText })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === second.responseId)
  client.send({ type: 'playback.ended', responseId: second.responseId, renderedPcmMs: 300 })

  const row = await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows
    .find(item => item.delegationId === 'overlap-bubble' && item.deliveryState === 'delivery_failed'),
  'overlap delivery failure')
  assert.equal(row.deliveryFailureReason, 'result_alignment_unconfirmed')
  const failed = await client.wait('voice.message', event => event.status === 'failed' && event.taskId === row.taskId)
  assert.match(failed.content, /南京今天白天晴/u)
  assert.match(failed.content, /查询结果已返回，语音未能确认播报/u)
  assert.doesNotMatch(failed.content, /夜间少云|基本没降水/u)
  assert.equal(failed.content.match(/南京今天白天晴/gu)?.length, 1)
  assert.ok(!failed.content.startsWith(`${commentary.content}\n`))
  const bubbles = new Set(client.events
    .filter(event => event.type === 'voice.message' && event.role === 'assistant'
      && /南京今天白天晴/u.test(event.content))
    .map(event => event.messageId))
  assert.equal(bubbles.size, 1)
})

test('Live short acknowledgements preserve running work while a confirmed new question fences the old result', async t => {
  const { upstream, app, origin } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'new-confirmed-topic')
  const native = upstream.connections[0]
  const gate = Promise.withResolvers()
  upstream.setModel(() => gate.promise)
  function input() {
    for (const voiced of [true, true, false, false, false, false, false]) {
      client.send({ type: 'audio.append', audio: audio(16000, voiced) })
    }
  }
  input()
  native.send(delegation('old-analysis', '请分析交换机的运行方式'))
  await eventually(() => upstream.counts.llm === 1, 'original background work')
  input()
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 14, 'acknowledgement PCM')
  native.send({ type: 'session.input_transcript.delta', delta: '嗯，对。', start_ms: 1600, end_ms: 2000 })
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.some(row =>
    app.monitor.detail(ownerA.owner_id, row.id).events.some(event => event.type === 'voice.input.transcript')),
  'short acknowledgement observed')
  assert.equal(client.events.some(event => event.type === 'voice.message' && event.content === '嗯，对。'), false)
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id })[0].status, 'running')
  input()
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= 21, 'new question PCM')
  native.send({ type: 'session.input_transcript.delta', delta: '七加五等于多少？', start_ms: 3100, end_ms: 3600 })
  await eventually(() => app.services.taskManager.list({ ownerId: ownerA.owner_id })[0].status === 'cancelled', 'old task fenced')
  gate.resolve(answerKnowledge('迟到的旧结果'))
  assert.equal(native.wire.some(event => event.delegation_id === 'old-analysis'), false)
})

test('Live pairs playback before ACK and resumes weather after the heard city clarification', async t => {
  const { upstream, origin, app } = await create(t, { AGENT_EXECUTION_MODE: 'native' })
  const client = await connectVoice(t, origin, ownerA, 'clarification-continuation')
  const native = upstream.connections[0]
  native.autoCommentaryAck = false
  upstream.setModel(body => body.messages.at(-1).content.includes('已有天气请求')
    ? nativeCalls(['get_weather', { city: '北京', date: '今天' }])
    : nativeCalls(['complete_response', { route: 'clarification', message: '哪座城市？', missing: ['city'] }]))
  native.send(delegation('missing-city', '查明天的天气'))
  const commentary = await eventually(() => native.wire.find(event => event.delegation_id === 'missing-city'), 'weather question sent')
  assert.equal(commentary.content, '请问想查询哪个城市的天气？')
  liveOutput(native)
  const progress = await client.wait('response.started')
  native.send({ type: 'session.output_transcript.delta', delta: '我先确认一下。' })
  client.send({ type: 'playback.started', responseId: progress.responseId })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === progress.responseId)
  client.send({ type: 'playback.ended', responseId: progress.responseId, renderedPcmMs: 300 })
  native.send({ type: 'session.commentary.appended', client_event_id: commentary.event_id })
  await eventually(() => app.monitor.detail(ownerA.owner_id, progress.turnId)?.resultAcknowledgedAt, 'matched ACK')
  assert.equal(app.monitor.detail(ownerA.owner_id, progress.turnId).deliveryState, 'audio_observed')

  liveOutput(native)
  const response = await client.wait('response.started', event => event.responseId !== progress.responseId)
  assert.equal(response.turnId, progress.turnId)
  native.send({ type: 'session.output_transcript.delta', delta: commentary.content })
  client.send({ type: 'playback.started', responseId: response.responseId })
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await client.wait('audio.done', event => event.responseId === response.responseId)
  client.send({ type: 'playback.ended', responseId: response.responseId, renderedPcmMs: 300 })
  await eventually(() => app.monitor.detail(ownerA.owner_id, response.turnId)?.playbackCompletedAt, 'browser playback timestamp')
  native.send({ type: 'session.commentary.appended', client_event_id: commentary.event_id })
  const completed = await eventually(() => {
    const row = app.monitor.detail(ownerA.owner_id, response.turnId)
    return row?.deliveryState === 'playback_completed' && row
  }, 'matched ACK after already-observed audio')
  assert.equal(completed.events.filter(event => event.type === 'sophon.result.acknowledged').length, 1)
  assert.equal(completed.events.find(event => event.type === 'backend.delivery.playback_completed').textAlignment, 'caption_match')
  assert.equal(upstream.counts.geo, 0)
  native.send(delegation('city-confirmed', '北京'))
  const forecast = await eventually(() => native.wire.find(event => event.delegation_id === 'city-confirmed'), 'continued forecast sent')
  assert.match(forecast.content, /北京.*最高16摄氏度/u)
  assert.equal(upstream.counts.geo, 1)
  assert.equal(upstream.counts.weather, 1)
})

test('Live native replacement and cancellation fence late tasks without needing input transcription', async t => {
  const { upstream, origin, app } = await create(t)
  const client = await connectVoice(t, origin, ownerA, 'replace-query')
  const native = upstream.connections[0]
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  upstream.setModel(body => body.messages.at(-1).content.includes('查上海') ? second.promise : first.promise)
  native.send(delegation('beijing-query', '查询北京天气'))
  await eventually(() => upstream.all.length === 1, 'old execution started')
  native.send(delegation('shanghai-query', '不查北京了，查上海的天气'))
  await eventually(() => upstream.all.length === 2, 'new execution started after the older task was cancelled')
  first.resolve(answerKnowledge('北京旧结果'))
  native.send(delegation('cancel-shanghai', '别查了'))
  await eventually(() => app.services.taskManager.list({ ownerId: ownerA.owner_id })
    .filter(task => task.status === 'cancelled').length === 2, 'both affected tasks cancelled')
  second.resolve(answerKnowledge('上海迟到结果'))
  for (let i = 0; i < 3; i++) liveOutput(native, false)
  await eventually(() => native.wire.find(event => event.delegation_id === 'cancel-shanghai'), 'cancel-only commentary')
  assert.ok(!native.wire.some(event => ['beijing-query', 'shanghai-query'].includes(event.delegation_id)))
  assert.ok(!client.events.some(event => event.type === 'voice.message' && event.role === 'user'))
})
