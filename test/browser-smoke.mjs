import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { pcmActivity } from '../integration/providers/audio.mjs'
import { createService } from '../integration/service.mjs'
import { instrumentBrowserAudio } from '../voice-evaluation/browser-audio.mjs'
import { audio, complete, eventually, externalFixture, fixtureConfig, ownerA, requestTool, silentLogger, toneFrame } from './fixtures.mjs'

function instrumentBrowserSpeech({ autoComplete = false } = {}) {
  const calls = []
  let active = null
  window.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text }
  }
  Object.defineProperty(window, 'speechSynthesis', { value: {
    getVoices: () => speech.voiceAvailable ? [{ lang: 'zh-CN', localService: true }] : [],
    speak(utterance) {
      const call = { text: utterance.text, clicked: navigator.userActivation.isActive, end: utterance.onend, error: utterance.onerror }
      calls.push(call)
      active = call
      if (speech.emitStart) utterance.onstart()
      if (autoComplete) queueMicrotask(() => {
        if (active === call) speech.end()
      })
    },
    cancel() {
      if (!active) return
      const cancelled = active
      active = null
      cancelled.cancelled = true
      cancelled.error()
    },
  } })
  const speech = {
    calls,
    voiceAvailable: true,
    emitStart: true,
    end() {
      const ended = active
      active = null
      ended?.end()
    },
    fail() {
      const failed = active
      active = null
      failed?.error()
    },
  }
  window.testSpeech = speech
}

test('actual Chrome authenticates, starts browser voice, saves settings and displays owner operations', async t => {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, {
    TAVILY_API_KEY: 'tavily-fixture', SOPHON_MODEL: 'Sophon-Realtime-32B-Flash-4bit',
  })
  const playbackCancellations = []
  const app = await createService(config, { logger: {
    ...silentLogger,
    info(type, event) {
      if (type === 'realtime.playback.cancelled') playbackCancellations.push(event)
    },
  } })
  const server = app.start()
  await once(server, 'listening')
  t.after(() => app.close())
  const browser = await chromium.launch({
    channel: process.env.VOICECHAT_CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  t.after(() => browser.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const page = await browser.newPage({ locale: 'zh-CN', permissions: ['microphone'] })
  await page.addInitScript(instrumentBrowserSpeech)
  const sent = []
  const received = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString())))
    socket.on('framereceived', ({ payload }) => received.push(JSON.parse(payload.toString())))
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const latestSessionId = () => received.findLast(event => event.type === 'session.ready')?.session_id
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForURL(`${origin}/`)
  await page.getByRole('button', { name: '运维', exact: true }).waitFor()
  const voice = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
  const appView = voice.locator('main.app')
  const spoken = () => appView.evaluate(() => window.testSpeech.calls.map(({ text, clicked }) => ({ text, clicked })))
  const greeting = voice.locator('.hero h1')
  await voice.getByRole('heading', { name: '你好，今天想聊点什么。', exact: true }).waitFor()
  assert.match(await voice.locator('header .brand > div').innerText(), /^voicechat-service\b/)
  const turnOn = voice.getByRole('button', { name: /开启麦克风|Enable microphone/i }).first()
  const turnOff = voice.getByRole('button', { name: /麦克风静音|Mute microphone/i }).first()
  for (const [width, height] of [[320, 740], [390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height })
    const layout = await voice.locator('main.app').evaluate(app => {
      const model = app.querySelector('.model-status b')
      const head = app.querySelector('header').getBoundingClientRect()
      const mic = app.querySelector('header button.voice').getBoundingClientRect()
      const composer = app.querySelector('.multimodal-composer').getBoundingClientRect()
      return {
        modelFits: model.scrollWidth <= model.clientWidth,
        micFits: mic.top >= head.top && mic.bottom <= head.bottom,
        inputFits: composer.top >= head.bottom && composer.bottom <= innerHeight,
      }
    })
    assert.deepEqual(layout, { modelFits: true, micFits: true, inputFits: true }, `${width}x${height}`)
    assert.ok(await voice.getByRole('textbox', { name: '输入文字或图片' }).isVisible())
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  const firstSessionId = await eventually(latestSessionId, 'Gateway available at standby')
  assert.equal(upstream.connections.length, 0)
  assert.deepEqual(await spoken(), [])
  await turnOn.click()
  const native = await eventually(() => upstream.connections[0], 'browser Live connection')
  assert.equal(latestSessionId(), firstSessionId)
  await eventually(() => received.some(event => event.type === 'voice.ready'), 'Sophon starts during the welcome')
  await eventually(() => sent.some(event => event.type === 'input.unmute'), 'microphone acquired during the welcome')
  await delay(120)
  assert.equal(sent.some(event => event.type === 'audio.append'), false)
  assert.equal(native.wire.some(event => event.type === 'session.input_audio.append'), false)
  assert.deepEqual(await spoken(), [{ text: '你好，今天想聊点什么。', clicked: true }])
  await appView.evaluate(() => window.testSpeech.end())
  await voice.getByText('麦克风已就绪，可以说话', { exact: true }).waitFor()
  await eventually(() => native.wire.find(event => event.type === 'session.input_audio.append'), 'browser microphone frames', 4500)
  const originalReply = '你好，今天聊聊语音吧。'
  native.send({ type: 'session.output_audio.delta', delta: audio(16000) })
  const originalResponse = await eventually(() => received.find(event => event.type === 'response.started'), 'first Live response')
  native.send({ type: 'session.output_transcript.delta', delta: originalReply })
  for (let i = 0; i < 3; i++) native.send({ type: 'session.output_audio.delta', delta: audio(16000, false) })
  const originalLabel = voice.locator('article.assistant').filter({ hasText: originalReply }).locator('label')
  assert.equal(await originalLabel.innerText(), '闹闹')
  await eventually(() => sent.some(event => event.type === 'playback.ended' && event.responseId === originalResponse.responseId),
    'original reply finished playing')

  native.send({
    type: 'session.delegation.created', event_id: 'browser-delegate', offset_ms: 1000,
    delegation: { id: 'browser-delegation', type: 'delegation', target: 'client', task: 'TCP 和 UDP 的区别' },
  })
  await eventually(() => native.wire.some(event => event.type === 'session.commentary.append'), 'browser commentary')
  native.send({ type: 'session.output_audio.delta', delta: audio(16000) })
  for (let i = 0; i < 5; i++) native.send({ type: 'session.output_audio.delta', delta: audio(16000, false) })

  await page.getByRole('button', { name: '角色与模式' }).click()
  const publicSearch = page.getByRole('checkbox', { name: '允许向 Tavily 发送当前已核对的公开查询原文' })
  assert.equal(await publicSearch.isChecked(), true)
  await publicSearch.uncheck()
  await page.getByLabel('语音模式').selectOption('realtime')
  await page.getByLabel('角色名称').fill('小兴')
  const customGreeting = '小兴来了，今天想聊什么？'
  await page.getByLabel('开场白').fill(customGreeting)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('下次会话 · Realtime', { exact: true }).waitFor()
  assert.equal(upstream.connections.length, 1)
  await page.getByRole('button', { name: '对话', exact: true }).click()
  assert.equal(await greeting.innerText(), '你好，今天想聊点什么。')
  assert.equal(await originalLabel.innerText(), '闹闹')
  const pendingReply = '这段还在播放。'
  const receivedBeforeReply = received.length
  for (let i = 0; i < 6; i++) native.send({ type: 'session.output_audio.delta', delta: audio(16000) })
  native.send({ type: 'session.output_transcript.delta', delta: pendingReply })
  const pendingResponse = await eventually(() => received.slice(receivedBeforeReply).find(event => event.type === 'response.started'),
    'new Live response during playback')
  await voice.getByText(pendingReply, { exact: true }).waitFor()
  await eventually(() => sent.some(event => event.type === 'playback.started' && event.responseId === pendingResponse.responseId),
    'browser began playing the reply before mute')
  await turnOff.click()
  await eventually(() => native.wire.some(event => event.type === 'session.close'), 'browser disconnect')
  assert.ok(sent.some(event => event.type === 'mute'))
  assert.ok(sent.some(event => event.type === 'playback.cancelled' && event.responseId === pendingResponse.responseId))
  await eventually(() => playbackCancellations.some(event => event.responseId === pendingResponse.responseId && event.accepted),
    'Gateway acknowledged cancellation of the playing reply')
  await voice.getByText(pendingReply, { exact: true }).waitFor({ state: 'detached' })
  assert.equal(await greeting.innerText(), '你好，今天想聊点什么。')
  assert.equal(await originalLabel.innerText(), '闹闹')
  assert.equal(upstream.connections.length, 1)
  const secondSessionId = await eventually(() => {
    const id = latestSessionId()
    return id !== firstSessionId && id
  }, 'mute creates a different standby Gateway session')
  await turnOn.click()
  const second = await eventually(() => upstream.connections[1], 'browser Realtime connection')
  assert.equal(latestSessionId(), secondSessionId)
  assert.equal(second.live, false)
  const update = await eventually(() => second.wire.find(event => event.type === 'session.update'), 'browser profile')
  assert.match(update.session.instructions, /小兴/)
  assert.equal(update.session.tools.some(tool => tool.name === 'web_search'), false)
  assert.equal(await greeting.innerText(), customGreeting)
  assert.deepEqual((await spoken()).at(-1), { text: customGreeting, clicked: true })
  assert.equal(second.wire.some(event => event.type === 'input_audio_buffer.append'), false)
  await appView.evaluate(() => window.testSpeech.end())
  await eventually(() => second.wire.find(event => event.type === 'input_audio_buffer.append'), 'Realtime microphone frames')
  const newReply = '你好，我是小兴。'
  second.send({ type: 'response.created', response: { id: 'new-role-voice' } })
  second.send({ type: 'response.output_audio.delta', response_id: 'new-role-voice', delta: audio(24000) })
  second.send({ type: 'response.output_audio_transcript.done', response_id: 'new-role-voice', transcript: newReply })
  second.send({ type: 'response.done', response: { id: 'new-role-voice', status: 'completed' } })
  const newLabel = voice.locator('article.assistant').filter({ hasText: newReply }).locator('label')
  assert.equal(await newLabel.innerText(), '小兴')
  await page.getByRole('button', { name: '运维', exact: true }).click()
  const row = page.getByRole('row').filter({ hasText: '委派' }).first()
  await row.getByRole('button', { name: '查看' }).click()
  await page.getByText('browser-delegation', { exact: false }).first().waitFor()
  await page.getByLabel('样本 ID').fill('browser-audio-1')
  await page.getByLabel('预期委派').selectOption('true')
  await page.getByRole('button', { name: '保存评估' }).click()
  await page.getByText('评估已保存。', { exact: true }).waitFor()
  await page.getByRole('button', { name: '角色与模式' }).click()
  assert.equal(await publicSearch.isChecked(), false)
  await page.getByRole('button', { name: '恢复默认值' }).click()
  await page.getByText('已恢复默认设置。', { exact: true }).waitFor()
  assert.equal(await publicSearch.isChecked(), true)
  await page.getByRole('button', { name: '对话', exact: true }).click()
  assert.equal(await greeting.innerText(), customGreeting)
  await turnOff.click()
  await turnOn.click()
  const third = await eventually(() => upstream.connections[2], 'voice connection after profile reset')
  assert.deepEqual(await spoken(), [
    { text: '你好，今天想聊点什么。', clicked: true },
    { text: customGreeting, clicked: true },
    { text: '你好，今天想聊点什么。', clicked: true },
  ])
  await appView.evaluate(() => window.testSpeech.fail())
  await eventually(() => third.wire.some(event => event.type === 'session.input_audio.append'), 'microphone available after speech synthesis fails')
  assert.equal(await greeting.innerText(), '你好，今天想聊点什么。')
  await voice.getByRole('button', { name: '新会话', exact: true }).click()
  await turnOn.waitFor()
  assert.equal(await voice.locator('article.assistant').count(), 0)
  const lastSent = sent.length
  const composer = voice.getByRole('textbox', { name: '输入文字或图片' })
  const manualText = '只发文字，保持麦克风静音。'
  await composer.fill(manualText)
  await voice.getByRole('button', { name: '发送', exact: true }).click()
  await voice.getByText(manualText, { exact: true }).waitFor()
  await turnOn.waitFor()
  assert.equal(sent.slice(lastSent).some(event => event.type === 'audio.append'), false)
  assert.equal((await spoken()).length, 3)
  assert.deepEqual(errors, [])
})

test('Chrome preserves speech captured during Live session startup at the negotiated PCM rate', async t => {
  const upstream = await externalFixture(t, { autoReady: false })
  const rate = 24000
  const config = fixtureConfig(t, upstream, { SOPHON_LIVE_PCM_RATE: String(rate) })
  const logs = []
  const app = await createService(config, {
    logger: { ...silentLogger, info: (type, fields) => logs.push({ type, ...fields }) },
  })
  app.monitor.saveProfile(ownerA.owner_id, { ...config.defaults, name: '小兴' })
  const server = app.start()
  await once(server, 'listening')
  let browser
  t.after(async () => {
    await browser?.close()
    await app.close()
  })
  browser = await chromium.launch({
    channel: process.env.VOICECHAT_CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const page = await browser.newPage({
    locale: 'zh-CN', permissions: ['microphone'], viewport: { width: 390, height: 844 },
  })
  await page.addInitScript(instrumentBrowserAudio, { inject: true })
  await page.addInitScript(instrumentBrowserSpeech, { autoComplete: true })
  const sent = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString()).type))
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForURL(`${origin}/`)
  const frame = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
  const turnOn = frame.getByRole('button', { name: '开启麦克风', exact: true }).first()
  const turnOff = frame.getByRole('button', { name: '麦克风静音', exact: true }).first()
  assert.equal(upstream.connections.length, 0)
  await turnOn.click()
  const native = await eventually(() => upstream.connections[0], 'Live connection after clicking the microphone')
  const start = await eventually(() => native.wire.find(event => event.type === 'session.start'), 'Live session.start before speech')
  assert.equal(start.session.audio.format.rate, rate)
  assert.match(start.session.instructions, /小兴/)
  assert.equal(sent.includes('audio.append'), false)

  const microphoneStatus = frame.locator('.hero small')
  const unmuted = await eventually(() => logs.find(entry => entry.type === 'voice.input.unmuted'),
    'microphone capture ready before Sophon ACK')
  assert.equal(unmuted.providerReady, false)
  await microphoneStatus.filter({ hasText: '正在连接语音前台' }).waitFor()
  const tone = Buffer.from(toneFrame(rate, 5000, 440), 'base64')
  const pcm = Buffer.concat([tone, tone])
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  const testWav = Buffer.concat([header, pcm]).toString('base64')
  const appView = frame.locator('main.app')
  const playEarlyTone = () => appView.evaluate((_element, wav) => window.voiceEvaluation.inject(wav), testWav)
  const injected = await playEarlyTone()
  // Leave more than the old 30-worklet-block window after the early speech.
  await delay(Math.max(0, injected.end + 180 - Date.now()))
  const audioBeforeReady = sent.includes('audio.append')
  assert.equal(native.wire.some(event => event.type === 'session.input_audio.append'), false)
  native.send({ type: 'session.started', session: { id: 'delayed-live', audio: start.session.audio, delegation: start.session.delegation } })

  function receivedVoiceMs() {
    return native.wire.filter(event => event.type === 'session.input_audio.append')
      .map(event => pcmActivity(event.audio, rate))
      .reduce((total, frame) => total + (frame.voiced ? frame.durationMs : 0), 0)
  }
  await eventually(() => receivedVoiceMs() >= 150, 'at least 150 ms of voiced PCM captured before session.started')
  assert.ok(receivedVoiceMs() <= 250, `voiced PCM at 24 kHz: ${receivedVoiceMs()} ms`)
  assert.equal(audioBeforeReady, false)
  await microphoneStatus.filter({ hasText: '麦克风已就绪，可以说话' }).waitFor()
  const first = logs.find(entry => entry.type === 'voice.input.first_pcm')
  assert.equal(first?.sampleRate, rate)
  assert.ok(first.sinceReadyMs >= 0)
  const firstVoice = logs.find(entry => entry.type === 'voice.input.first_voice')
  assert.equal(firstVoice?.connectionGeneration, first.connectionGeneration)
  const reply = '你好，我是小兴。'
  native.send({ type: 'session.output_audio.delta', delta: audio(rate) })
  native.send({ type: 'session.output_transcript.delta', delta: reply })
  for (let i = 0; i < 3; i++) native.send({ type: 'session.output_audio.delta', delta: audio(rate, false) })
  const firstReply = await eventually(() => logs.find(entry => entry.type === 'voice.output.first_non_silent'), 'first voiced output log')
  assert.equal(firstReply.connectionGeneration, first.connectionGeneration)
  assert.ok(firstReply.sinceFirstInputVoiceMs >= 0)
  assert.equal(await frame.locator('article.assistant').filter({ hasText: reply }).locator('label').innerText({ timeout: 5000 }), '小兴')
  t.diagnostic(`Early voiced PCM forwarded at 24 kHz: ${receivedVoiceMs()} ms`)

  // A mute during a later startup must discard that capture's pending speech.
  await turnOff.click()
  await turnOn.click()
  const next = await eventually(() => upstream.connections[1], 'next cold Live session')
  await eventually(() => next.wire.find(event => event.type === 'session.start'), 'next session.start')
  await eventually(() => logs.filter(entry => entry.type === 'voice.input.unmuted').length === 2, 'next microphone capture')
  const mutedTone = await playEarlyTone()
  await delay(Math.max(0, mutedTone.end - Date.now()))
  await turnOff.click()
  await eventually(() => appView.evaluate(() => window.voiceEvaluation.stats().activeTracks === 0), 'microphone capture released')
  await eventually(() => next.socket.readyState === 3, 'cancelled upstream startup socket closed')
  await turnOn.click()
  const fresh = await eventually(() => upstream.connections[2], 'fresh upstream session')
  const freshStart = await eventually(() => fresh.wire.find(event => event.type === 'session.start'), 'fresh session.start')
  fresh.send({ type: 'session.started', session: { id: 'fresh-live', audio: freshStart.session.audio, delegation: freshStart.session.delegation } })
  await eventually(() => fresh.wire.find(event => event.type === 'session.input_audio.append'), 'microphone restarted')
  assert.equal(fresh.wire.some(event => event.type === 'session.input_audio.append' && pcmActivity(event.audio, rate).voiced), false)
})

test('Chrome retires denied and quickly muted starts without letting an old greeting release the next microphone', async t => {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream)
  const app = await createService(config, { logger: silentLogger })
  const server = app.start()
  await once(server, 'listening')
  let browser
  t.after(async () => {
    await browser?.close()
    await app.close()
  })
  browser = await chromium.launch({
    channel: process.env.VOICECHAT_CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const page = await browser.newPage({ locale: 'zh-CN', permissions: ['microphone'] })
  await page.addInitScript(instrumentBrowserSpeech)
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return
    const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    let denied = false
    navigator.mediaDevices.getUserMedia = options => {
      if (denied) return acquire(options).then(stream => {
        window.latestMicrophone = stream.getAudioTracks()[0]
        return stream
      })
      return new Promise((_resolve, reject) => {
        window.rejectMicrophone = () => {
          denied = true
          reject(new DOMException('Permission denied', 'NotAllowedError'))
        }
      })
    }
  })
  const microphoneEvents = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      const { type } = JSON.parse(payload.toString())
      if (type === 'input.mute' || type === 'input.unmute') microphoneEvents.push(type)
    })
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForURL(`${origin}/`)
  const frame = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
  const appView = frame.locator('main.app')
  const turnOn = frame.getByRole('button', { name: '开启麦克风', exact: true })
  const turnOff = frame.getByRole('button', { name: '麦克风静音', exact: true })
  const microphoneStatus = frame.locator('.hero small')

  await turnOn.click()
  const first = await eventually(() => upstream.connections[0], 'provider connects while microphone permission is pending')
  await eventually(() => appView.evaluate(() => Boolean(window.rejectMicrophone)), 'browser requested microphone permission')
  await appView.evaluate(() => window.rejectMicrophone())
  await microphoneStatus.getByText('麦克风权限未开启，请在系统设置中允许后重试', { exact: true }).waitFor()
  await eventually(() => first.socket.readyState === 3, 'permission failure closes the voice session')
  assert.equal(first.wire.some(event => event.type === 'session.input_audio.append'), false)

  await turnOn.click()
  const second = await eventually(() => upstream.connections[1], 'next opening starts a separate provider session')
  await eventually(() => appView.evaluate(() => window.latestMicrophone?.readyState === 'live'), 'second opening acquired a microphone')
  await turnOff.click()
  assert.equal(await appView.evaluate(() => window.latestMicrophone.readyState), 'ended')
  await turnOn.click()
  const third = await eventually(() => upstream.connections[2], 'quick reopen starts the current provider session')
  await eventually(() => second.socket.readyState === 3, 'muted provider is closed')
  assert.deepEqual(await appView.evaluate(() => window.testSpeech.calls.map(call => ({
    clicked: call.clicked, cancelled: Boolean(call.cancelled),
  }))), [
    { clicked: true, cancelled: true }, { clicked: true, cancelled: true }, { clicked: true, cancelled: false },
  ])
  await appView.evaluate(() => {
    window.testSpeech.calls[0].end()
    window.testSpeech.calls[1].end()
  })
  await frame.getByText('正在播报开场白', { exact: true }).waitFor()
  assert.equal(third.wire.some(event => event.type === 'session.input_audio.append'), false)
  await appView.evaluate(() => window.testSpeech.end())
  await eventually(() => third.wire.some(event => event.type === 'session.input_audio.append'), 'current greeting releases current capture')
  const beforeRecovery = microphoneEvents.length
  await appView.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
  await eventually(() => microphoneEvents.slice(beforeRecovery).includes('input.unmute'), 'capture resumes after a device change')
  assert.deepEqual(microphoneEvents.slice(beforeRecovery), ['input.mute', 'input.unmute'])
  assert.equal(upstream.connections.length, 3)
  assert.equal(third.socket.readyState, 1)
  assert.equal(await appView.evaluate(() => window.testSpeech.calls.length), 3)

  await turnOff.click()
  await appView.evaluate(() => { window.testSpeech.emitStart = false })
  await turnOn.click()
  const timedOut = await eventually(() => upstream.connections[3], 'provider connects before the synthesis startup deadline')
  assert.equal(timedOut.wire.some(event => event.type === 'session.input_audio.append'), false)
  await eventually(() => timedOut.wire.some(event => event.type === 'session.input_audio.append'), 'capture resumes when synthesis does not start', 4500)
  assert.equal(await appView.evaluate(() => window.testSpeech.calls[3].cancelled), true)

  await turnOff.click()
  await appView.evaluate(() => { window.testSpeech.voiceAvailable = false })
  await turnOn.click()
  const noVoice = await eventually(() => upstream.connections[4], 'provider connects without a local voice')
  await eventually(() => noVoice.wire.some(event => event.type === 'session.input_audio.append'), 'capture resumes without a local voice')
  assert.equal(await appView.evaluate(() => window.testSpeech.calls.length), 4)
})

test('Chrome plays the quiet end of both a direct Live answer and a delegated search result', async t => {
  const upstream = await externalFixture(t)
  upstream.setModel(body => body.messages.at(-1)?.role === 'tool'
    ? complete('收到公开检索的受控股市摘要。')
    : complete(null, [requestTool('web_search', { query: '股市情况' })]))
  const config = fixtureConfig(t, upstream, { TAVILY_API_KEY: 'tavily-fixture' })
  const searches = []
  const app = await createService(config, {
    logger: silentLogger,
    async fetchImpl(input, options) {
      if (String(input) !== config.tools.tavily.url) return fetch(input, options)
      searches.push(JSON.parse(options.body))
      return Response.json({ results: [{
        title: '受控股市摘要', content: '用于验收播报链路的测试内容。', url: 'https://example.com/market',
      }] })
    },
  })
  const server = app.start()
  await once(server, 'listening')
  let browser
  t.after(async () => {
    await browser?.close()
    await app.close()
  })
  browser = await chromium.launch({
    channel: process.env.VOICECHAT_CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    ignoreDefaultArgs: ['--mute-audio'],
  })
  const page = await browser.newPage({ locale: 'zh-CN', permissions: ['microphone'] })
  await page.addInitScript(instrumentBrowserAudio, { inject: true })
  await page.addInitScript(instrumentBrowserSpeech, { autoComplete: true })
  const received = []
  const sent = []
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => received.push(JSON.parse(payload.toString())))
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString())))
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForURL(`${origin}/`)
  const voice = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
  await voice.getByRole('button', { name: /开启麦克风|Enable microphone/i }).first().click()
  const native = await eventually(() => upstream.connections[0], 'browser Live connection')
  await eventually(() => received.find(event => event.type === 'voice.ready'), 'browser voice ready')

  const loud = toneFrame(16000, 2200, 440)
  const quiet = toneFrame(16000, 220, 660)
  const silence = audio(16000, false)
  async function verifyPlayback(caption) {
    const startIndex = received.length
    native.send({ type: 'session.output_audio.delta', delta: loud })
    const response = await eventually(() => received.slice(startIndex).find(event => event.type === 'response.started'),
      'browser response start')
    native.send({ type: 'session.output_transcript.delta', delta: caption })
    for (const delta of [loud, loud, ...Array(8).fill(quiet), silence, silence, silence]) {
      await delay(95)
      native.send({ type: 'session.output_audio.delta', delta })
    }
    await eventually(() => sent.find(event => event.type === 'playback.ended' && event.responseId === response.responseId),
      'browser playback ended', 4500)
    await voice.locator('article.assistant').getByText(caption, { exact: true }).waitFor()
    assert.equal(received.filter(event => event.responseId === response.responseId
      && event.type === 'audio.delta' && event.audio === quiet).length, 8)
    const rendered = await voice.locator('main.app').evaluate(() => window.voiceEvaluation.drain())
    const quietSeconds = rendered.reduce((seconds, track) => seconds + track.chunks.reduce((duration, block) => {
      const pcm = Buffer.from(block.pcm, 'base64')
      let peak = 0
      for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
      return duration + (peak >= 120 && peak <= 350 ? pcm.length / 2 / track.rate : 0)
    }, 0), 0)
    assert.ok(quietSeconds >= 0.55, `quiet PCM rendered by Chrome: ${quietSeconds.toFixed(3)} s`)
    return quietSeconds
  }

  const directTail = await verifyPlayback('南京是江苏省的省会，也是一座历史文化名城。')
  assert.equal(searches.length, 0)
  assert.equal(upstream.counts.llm, 0)
  native.send({
    type: 'session.delegation.created', event_id: 'market-delegation-event', offset_ms: 2400,
    delegation: { id: 'market-delegation', type: 'delegation', target: 'client', task: '查询今天的股市情况' },
  })
  const result = await eventually(() => native.wire.find(event => event.type === 'session.commentary.append'),
    'search result returned to Live')
  assert.equal(result.delegation_id, 'market-delegation')
  assert.match(result.content, /受控股市摘要/)
  assert.equal(searches.length, 1)
  assert.equal(searches[0].query, '股市情况')
  const searchTail = await verifyPlayback('收到公开检索的受控股市摘要。')
  t.diagnostic(`Quiet PCM rendered by Chrome: direct ${directTail.toFixed(3)} s, search ${searchTail.toFixed(3)} s`)
})
