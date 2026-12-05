import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createService } from '../integration/service.mjs'
import { createLiveProtocol, sophonLiveMedia } from '../integration/providers/live.mjs'
import { voiceSessionFactory } from '../integration/voice-session.mjs'
import { buildConversationTurns, mergeConversationHistory, upsertAssistantTranscript } from '../.build/qwen/web/src/message-order.js'
import { audio, authRequest, complete, connectVoice, eventually, externalFixture, fixtureConfig,
  kbId, ownerA, ownerB, requestTool, silentLogger, toneFrame } from './fixtures.mjs'

async function create(t, options, fetchImpl) {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, options)
  const app = await createService(config, { logger: silentLogger, fetchImpl })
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
  assert.doesNotMatch(instruction, /没说地点/)

  caption(['你没', '说地', '点，', '我查', '不了', '。'], overlappingStart)
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.some(row =>
    app.monitor.detail(ownerA.owner_id, row.id).events.some(event => event.type === 'voice.input.playback_echo'
      && event.remainingChars === 0)), 'echo-only ASR accounted for without a user caption')
  assert.equal(client.events.filter(event => event.type === 'transcript.final' && event.role === 'user').length, 1)

  caption(['南京', '玄武湖', '呢？'], overlappingStart)
  await client.wait('transcript.final', event => event.role === 'user' && event.content === '南京玄武湖呢？')
  caption([reply], offsetNow())
  await client.wait('transcript.final', event => event.role === 'user' && event.content === reply)
  assert.ok(native.wire.filter(event => event.type === 'session.input_audio.append').length >= 9)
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
  const next = push(quiet)
  assert.notEqual(next[0].response.id, id)
  assert.equal(next[1].delta, quiet)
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
  client.send({ type: 'audio.append', audio: audio(16000) })
  await eventually(() => native.wire.find(event => event.type === 'session.input_audio.append'), 'live audio input')
  native.send(delegation('original-id', '解释 TCP 和 UDP 的差异'))
  native.send(delegation('original-id', '被重复发送的内容'))
  const commentary = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'), 'commentary')
  assert.equal(commentary.delegation_id, 'original-id')
  assert.match(commentary.content, /TCP/)
  assert.equal(upstream.counts.llm, 1)
  assert.deepEqual(upstream.all[0].tools.map(tool => tool.function.name), ['get_weather'])
  assert.doesNotMatch(upstream.all[0].messages[0].content, /search_product_knowledge|web_search/)
  assert.match(upstream.all[0].messages.at(-1).content, /TCP 和 UDP/)
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)
  assert.equal(app.services.taskManager.list({ ownerId: ownerB.owner_id }).length, 0)
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.resultAcknowledgedAt), 'correlated response from Live')
  const turn = app.monitor.list(ownerA.owner_id, {}).rows[0]
  assert.equal(turn.asr, 'unobserved')
  assert.equal(turn.branch, 'direct_text')
  assert.equal(turn.llmCalls, 1)
  assert.equal(turn.task, undefined)
  assert.equal(turn.playbackStartedAt, undefined)
  const details = app.monitor.detail(ownerA.owner_id, turn.id)
  assert.equal(details.events.filter(event => event.type === 'sophon.result.acknowledged').length, 1)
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

test('Realtime uses native tool calls once, sends the matching result and continues without an LLM request', async t => {
  const { upstream, app, origin } = await create(t, { SOPHON_MODE: 'realtime' })
  const client = await connectVoice(t, origin, ownerA, 'native-tool')
  const native = upstream.connections[0]
  native.outputReceipts = ['conversation.item.done']
  const update = native.wire[0]
  assert.equal(update.type, 'session.update')
  assert.equal(native.authorization, 'Bearer fixture-realtime')
  assert.deepEqual(update.session.tools.map(tool => tool.name), ['get_weather'])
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

test('mode and persona change at the next connection, profiles persist, and ordinary speech remains observable', async t => {
  const { upstream, app, origin, request, config } = await create(t, { MONITOR_CONTENT_ENABLED: 'true' })
  const client = await connectVoice(t, origin, ownerA, 'settings')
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
  const second = await eventually(() => upstream.connections[1], 'new Realtime WebSocket')
  const update = await eventually(() => second.wire.find(event => event.type === 'session.update'), 'Realtime settings')
  assert.equal(second.live, false)
  assert.match(update.session.instructions, /Listener/)
  assert.equal(app.monitor.profile(ownerA.owner_id, config.defaults).mode, 'realtime')
  assert.ok(readFileSync(join(config.stateDir, 'voicechat.sqlite')))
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
  assert.equal(native.live, false)
  assert.match(native.wire.find(event => event.type === 'session.update').session.instructions, /旧角色/)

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
    upstream.setModel(body => body.messages.at(-1).role === 'tool'
      ? complete('新会话的北京天气。')
      : complete(null, [requestTool('get_weather', { city: '北京', date: '明天' })]))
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
  assert.deepEqual(registered(alpha).tools.map(tool => tool.name), ['get_weather', 'search_product_knowledge', 'web_search'])
  assert.match(registered(alpha).instructions, /search_product_knowledge/)
  assert.match(registered(alpha).instructions, /web_search/)
  assert.deepEqual(registered(beta).tools.map(tool => tool.name), ['get_weather'])
  assert.doesNotMatch(registered(beta).instructions, /search_product_knowledge|web_search/)
  beta.send({ type: 'response.created', response: { id: 'disabled-response' } })
  beta.send({ type: 'response.function_call_arguments.done', response_id: 'disabled-response', call_id: 'disabled-call',
    name: 'search_product_knowledge', arguments: '{"query":"产品手册"}' })
  beta.send({ type: 'response.done', response: { id: 'disabled-response', status: 'completed' } })
  const output = await eventually(() => beta.wire.find(event => event.item?.call_id === 'disabled-call'), 'disabled tool result')
  assert.equal(JSON.parse(output.item.output).errorCode, 'TOOL_FORBIDDEN')
})

test('Live executes an SDK tool loop, preserves same-connection follow-up context and isolates concurrent owners', async t => {
  const { upstream, app, origin } = await create(t, { MONITOR_ADMIN_OWNERS: 'user_alpha,user_beta' })
  upstream.setModel(body => {
    const message = body.messages.at(-1)
    if (message.role === 'tool') return complete('根据天气服务，北京明天白天晴。')
    if (message.content.includes('北京明天天气')) {
      return complete(null, [requestTool('get_weather', { city: '北京', date: '明天' })])
    }
    return complete('请确认接下来要查询的日期。')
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
  assert.equal(app.services.taskManager.list({ ownerId: ownerA.owner_id }).length, 1)
  assert.equal(app.services.taskManager.list({ ownerId: ownerB.owner_id }).length, 1)
  upstream.setModel(() => complete('好的，我理解这指的是北京。'))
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
        url: 'https://example.com/latest', title: '本轮科技新闻来源', content: '已核验的摘要。', published_date: publishedAt,
      }] })
    })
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

  upstream.setModel(() => complete(null, [
    requestTool('web_search', { query: '不同的公开主题' }, 'rejected'),
    requestTool('web_search', { query: '科技新闻' }, 'queued_after_rejection'),
  ]))
  await sendSpeech()
  native.send(delegation('news-failed', '查询科技新闻'))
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

  upstream.setModel(body => body.messages.at(-1).role === 'tool'
    ? complete('已经查到可核验的科技新闻。')
    : complete(null, [
      requestTool('web_search', { query: '科技新闻' }, 'first_allowed'),
      requestTool('web_search', { query: '科技新闻' }, 'same_query'),
    ]))
  await sendSpeech()
  native.send(delegation('user-asked-again', '查询科技新闻'))
  await eventually(() => native.wire.find(event => event.delegation_id === 'user-asked-again'), 'new input result')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].topic, 'news')
  const successful = app.monitor.list(ownerA.owner_id, {}).rows.find(turn => turn.delegationId === 'user-asked-again')
  assert.equal(successful.sources[0].publishedAt, publishedAt)
  assert.equal(upstream.counts.llm, 3)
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
  release(complete('过期结果不应播报。'))
  const nextClient = await connectVoice(t, origin, ownerA, 'reconnect-voice')
  const replacement = upstream.connections[1]
  assert.equal(nextClient.events.some(event => event.type === 'audio.delta'), false)
  assert.equal(replacement.wire.some(event => event.type === 'session.commentary.append'), false)
  await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.some(row => row.status === 'cancelled'), 'cancelled row')
  const details = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === 'active-to-cancel')
  assert.doesNotMatch(details.task, /fixture-private-no-persist/)
  upstream.setModel(() => complete('重新连接后的新答复。'))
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
