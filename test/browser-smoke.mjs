import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { pcmActivity } from '../integration/providers/audio.mjs'
import { createService } from '../integration/service.mjs'
import { calendarDate } from '../integration/time.mjs'
import { instrumentBrowserAudio } from '../voice-evaluation/browser-audio.mjs'
import { audio, complete, eventually, externalFixture, fixtureConfig, ownerA, planQueries, routingRequest, silentLogger, toneFrame } from './fixtures.mjs'

test('actual Chrome authenticates, starts browser voice, saves settings and displays owner operations', async t => {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, {
    TAVILY_API_KEY: 'tavily-fixture', SOPHON_MODEL: 'fixture-sophon-live', SOPHON_REALTIME_URL: '',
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
  await page.addInitScript(instrumentBrowserAudio, { inject: true })
  await page.addInitScript(() => {
    window.speechSynthesisAccesses = 0
    Object.defineProperty(window, 'speechSynthesis', { get() {
      window.speechSynthesisAccesses++
      throw new Error('Device speech synthesis unavailable')
    } })
  })
  const sent = []
  const received = []
  let voiceReadyAt = 0
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString())))
    socket.on('framereceived', ({ payload }) => {
      const event = JSON.parse(payload.toString())
      received.push(event)
      if (event.type === 'voice.ready') voiceReadyAt = performance.now()
    })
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
  const readyStatus = voice.locator('.hero small').getByText('麦克风已就绪，可以说话', { exact: true })
  assert.match(await voice.locator('header .brand > div').innerText(), /^voicechat-service\b/)
  assert.equal(await voice.getByText('你好，今天想聊点什么。', { exact: true }).count(), 0)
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
  await turnOn.click()
  const native = await eventually(() => upstream.connections[0], 'browser Live connection')
  assert.equal(latestSessionId(), firstSessionId)
  await eventually(() => native.wire.find(event => event.type === 'session.input_audio.append'), 'browser microphone frames', 4500)
  await readyStatus.waitFor()
  assert.equal(await voice.getByText('正在播报开场白', { exact: true }).count(), 0)
  assert.ok(!received.some(event => ['response.started', 'audio.delta', 'transcript.final'].includes(event.type)))
  const originalReply = '你没说地点，我查不了。'
  native.send({ type: 'session.output_audio.delta', delta: audio(16000) })
  const originalResponse = await eventually(() => received.find(event => event.type === 'response.started'), 'first Live response')
  native.send({ type: 'session.output_transcript.delta', delta: originalReply })
  for (let i = 0; i < 3; i++) native.send({ type: 'session.output_audio.delta', delta: audio(16000, false) })
  const originalLabel = voice.locator('article.assistant').filter({ hasText: originalReply }).locator('label')
  assert.equal(await originalLabel.innerText(), '闹闹')
  await eventually(() => sent.some(event => event.type === 'playback.started' && event.responseId === originalResponse.responseId),
    'browser began playing the previous answer')
  const overlapStart = Math.round(performance.now() - voiceReadyAt)
  await eventually(() => sent.some(event => event.type === 'playback.ended' && event.responseId === originalResponse.responseId),
    'original reply finished playing')
  native.send({
    type: 'session.input_transcript.delta', delta: '没说地点，查了。南京。', event_id: 'browser-echo-with-city',
    start_ms: overlapStart, end_ms: overlapStart + 700,
  })
  const cityBubble = voice.locator('article.user').getByText('南京。', { exact: true })
  await cityBubble.waitFor()
  assert.equal(await voice.locator('article.user').filter({ hasText: '没说地点' }).count(), 0)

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
  assert.equal(await page.getByLabel('语音模式').isDisabled(), true)
  assert.deepEqual(await page.getByLabel('语音模式').locator('option').allTextContents(), ['Live · 后台委派'])
  await page.getByLabel('角色名称').fill('小兴')
  assert.equal(await page.getByLabel('开场白', { exact: true }).count(), 0)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('下次会话 · Live', { exact: true }).waitFor()
  assert.equal(upstream.connections.length, 1)
  await page.getByRole('button', { name: '对话', exact: true }).click()
  assert.equal(await originalLabel.innerText(), '闹闹')
  const newQuestionStart = Math.max(overlapStart + 1000, Math.round(performance.now() - voiceReadyAt))
  native.send({ type: 'session.input_transcript.delta', delta: '能再说一个观点吗？',
    start_ms: newQuestionStart, end_ms: newQuestionStart + 800 })
  await voice.locator('article.user').getByText('能再说一个观点吗？', { exact: true }).waitFor()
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
  assert.equal(await readyStatus.count(), 0)
  assert.equal(await originalLabel.innerText(), '闹闹')
  assert.equal(upstream.connections.length, 1)
  const secondSessionId = await eventually(() => {
    const id = latestSessionId()
    return id !== firstSessionId && id
  }, 'mute creates a different standby Gateway session')
  await turnOn.click()
  const second = await eventually(() => upstream.connections[1], 'browser Live connection')
  assert.equal(latestSessionId(), secondSessionId)
  assert.equal(second.live, true)
  const update = await eventually(() => second.wire.find(event => event.type === 'session.start'), 'browser profile')
  assert.match(update.session.instructions, /小兴/)
  assert.equal(update.session.tools, undefined)
  assert.doesNotMatch(update.session.instructions, /最新新闻、会变化的公开事实/u)
  await eventually(() => second.wire.find(event => event.type === 'session.input_audio.append'), 'Live microphone frames')
  await readyStatus.waitFor()
  const newReply = '你好，我是小兴。'
  second.send({ type: 'session.output_audio.delta', delta: audio(16000) })
  second.send({ type: 'session.output_transcript.delta', delta: newReply })
  const newLabel = voice.locator('article.assistant').filter({ hasText: newReply }).locator('label')
  await newLabel.waitFor()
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
  await turnOff.click()
  await turnOn.click()
  const third = await eventually(() => upstream.connections[2], 'voice connection after profile reset')
  await eventually(() => third.wire.some(event => event.type === 'session.input_audio.append'), 'microphone available after profile reset')
  await readyStatus.waitFor()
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
  assert.equal(await appView.evaluate(() => window.speechSynthesisAccesses), 0)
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
  assert.equal(await microphoneStatus.getByText('麦克风已就绪，可以说话', { exact: true }).count(), 0)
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

test('Chrome waits for the first sent PCM frame and retires stale microphone captures', async t => {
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
  await page.addInitScript(() => {
    const bufferedAmount = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount').get
    Object.defineProperty(WebSocket.prototype, 'bufferedAmount', {
      get() { return window.holdMicrophoneFrames ? 1024 * 1024 : bufferedAmount.call(this) },
    })
    if (!navigator.mediaDevices) return
    const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const tracks = window.microphoneTracks = []
    let attempts = 0
    navigator.mediaDevices.getUserMedia = options => {
      const attempt = ++attempts
      const open = async () => {
        const stream = await acquire(options)
        tracks[attempt - 1] = stream.getAudioTracks()[0]
        return stream
      }
      if (attempt === 1) {
        return new Promise((_resolve, reject) => {
          window.rejectMicrophone = () => reject(new DOMException('Permission denied', 'NotAllowedError'))
        })
      }
      if (attempt === 2) {
        return new Promise(resolve => {
          window.resolveRetiredMicrophone = () => { resolve(open()) }
        })
      }
      return open()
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
  const readyStatus = microphoneStatus.getByText('麦克风已就绪，可以说话', { exact: true })

  await turnOn.click()
  const first = await eventually(() => upstream.connections[0], 'provider connects while microphone permission is pending')
  await eventually(() => appView.evaluate(() => Boolean(window.rejectMicrophone)), 'browser requested microphone permission')
  assert.equal(await readyStatus.count(), 0)
  await appView.evaluate(() => window.rejectMicrophone())
  await microphoneStatus.getByText('麦克风权限未开启，请在系统设置中允许后重试', { exact: true }).waitFor()
  await eventually(() => first.socket.readyState === 3, 'permission failure closes the voice session')
  assert.equal(first.wire.some(event => event.type === 'session.input_audio.append'), false)

  await turnOn.click()
  const second = await eventually(() => upstream.connections[1], 'second opening has a fresh provider session')
  await eventually(() => appView.evaluate(() => Boolean(window.resolveRetiredMicrophone)), 'second capture stays pending')
  await turnOff.click()
  await appView.evaluate(() => { window.holdMicrophoneFrames = true })
  const beforeThird = microphoneEvents.length
  await turnOn.click()
  const third = await eventually(() => upstream.connections[2], 'quick reopen starts the current provider session')
  await eventually(() => second.socket.readyState === 3, 'muted provider is closed')
  await eventually(() => microphoneEvents.slice(beforeThird).includes('input.unmute'), 'current capture is installed')
  await frame.locator('header .status span').getByText('待命', { exact: true }).waitFor()
  await microphoneStatus.getByText('正在启动麦克风', { exact: true }).waitFor()
  assert.equal(await readyStatus.count(), 0)
  assert.equal(third.wire.some(event => event.type === 'session.input_audio.append'), false)

  await appView.evaluate(() => window.resolveRetiredMicrophone())
  await eventually(() => appView.evaluate(() => window.microphoneTracks[1]?.readyState === 'ended'),
    'late media from the muted capture is released')
  assert.equal(await appView.evaluate(() => window.microphoneTracks[2].readyState), 'live')
  await appView.evaluate(() => { window.holdMicrophoneFrames = false })
  await eventually(() => third.wire.some(event => event.type === 'session.input_audio.append'), 'current capture sends PCM')
  await readyStatus.waitFor()

  const beforeRecovery = microphoneEvents.length
  await appView.evaluate(() => {
    window.holdMicrophoneFrames = true
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
  })
  await eventually(() => microphoneEvents.slice(beforeRecovery).includes('input.unmute'), 'capture resumes after a device change')
  assert.deepEqual(microphoneEvents.slice(beforeRecovery), ['input.mute', 'input.unmute'])
  assert.equal(upstream.connections.length, 3)
  assert.equal(third.socket.readyState, 1)
  await readyStatus.waitFor({ state: 'hidden' })
  const audioBeforeRecovery = third.wire.filter(event => event.type === 'session.input_audio.append').length
  await appView.evaluate(() => { window.holdMicrophoneFrames = false })
  await eventually(() => third.wire.filter(event => event.type === 'session.input_audio.append').length > audioBeforeRecovery,
    'device change restores PCM on the current connection')
  await readyStatus.waitFor({ timeout: 4500 })

  await turnOff.click()
  assert.equal(await appView.evaluate(() => window.microphoneTracks.at(-1).readyState), 'ended')
  await readyStatus.waitFor({ state: 'hidden' })
})

test('Chrome plays the quiet end of both a direct Live answer and a delegated search result', async t => {
  const upstream = await externalFixture(t)
  upstream.setModel(body => routingRequest(body) ? planQueries('WEB_SEARCH',
    { tool: 'web_search', args: { query: '股市情况' } },
  ) : complete('收到公开检索的受控股市摘要。'))
  const config = fixtureConfig(t, upstream, { TAVILY_API_KEY: 'tavily-fixture' })
  const searches = []
  const app = await createService(config, {
    logger: silentLogger,
    clock: { now: () => new Date('2026-12-05T08:00:00Z') },
    async fetchImpl(input, options) {
      if (String(input) !== config.tools.tavily.url) return fetch(input, options)
      searches.push(JSON.parse(options.body))
      return Response.json({ results: [{
        title: '受控股市摘要', content: '用于验收播报链路的测试内容。', url: 'https://example.com/market',
        published_date: '2026-12-05T07:59:59Z',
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
    await voice.locator('article.assistant').filter({ hasText: caption }).waitFor()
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

test('Chrome shows weather and news results when Live misses them and marks rejected news failed', async t => {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, { TAVILY_API_KEY: 'tavily-fixture', SOPHON_LIVE_RESULT_TTL_MS: '2000' })
  let weatherRequests = 0
  const newsRequests = []
  const now = new Date()
  const today = calendarDate(now, 'Asia/Shanghai')
  const app = await createService(config, {
    logger: silentLogger,
    clock: { now: () => now },
    publisherReader: async url => ({ url, dates: [today], publisher: '受控报道来源' }),
    async fetchImpl(input, options) {
      if (String(input) === config.tools.tavily.url) {
        newsRequests.push(JSON.parse(options.body))
        return Response.json({ results: [{ title: '受控科技新闻标题', url: 'https://example.com/today',
          content: '来源摘要。', published_date: today }] })
      }
      if (new URL(input).pathname.startsWith('/weather/v1/current/')) {
        weatherRequests++
        return Response.json({ metadata: { attributions: ['https://www.qweather.com/'] },
          validTime: now.toISOString(), condition: { text: '多云' }, temperature: { value: 5, unit: '°C' } })
      }
      return fetch(input, options)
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
  })
  const origin = `http://127.0.0.1:${server.address().port}`

  for (const [index, { tool, args, objective, transcript, outcome, phase, llmCalls, toolRequests, spokenWeather }] of [
    { tool: 'get_weather', args: { city: '北京', date: '今天' }, objective: '查询今天北京天气',
      transcript: '帮我查一下北京今天的天气。', outcome: '实况气温5摄氏度', phase: 'completed', llmCalls: 0, toolRequests: 2 },
    { tool: 'get_weather', args: { city: '北京', date: '今天' }, objective: '查询今天北京天气',
      transcript: '帮我查一下北京今天的天气。', outcome: '实况气温5摄氏度', phase: 'completed', llmCalls: 0, toolRequests: 2,
      spokenWeather: '北京今天多云，气温大概五度，出门记得多穿点。' },
    { tool: 'web_search', args: { query: '今日发布的科技要闻', publication: { kind: 'today' } }, objective: '查一下今天的科技新闻',
      transcript: '我想了解一下今天的科技新闻。', outcome: '受控科技新闻标题', phase: 'completed', llmCalls: 0, toolRequests: 1 },
    { tool: 'web_search', args: { query: '今日汽车要闻' }, objective: '查询今天科技圈新闻',
      transcript: '今天法国科技圈有什么新闻？', outcome: '没能核对本轮公开搜索的查询词', phase: 'failed', llmCalls: 1, toolRequests: 0 },
  ].entries()) {
    upstream.setModel(() => planQueries(tool === 'get_weather' ? 'WEATHER' : 'WEB_SEARCH', { tool, args }))
    const page = await browser.newPage({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', permissions: ['microphone'] })
    const received = []
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => received.push(JSON.parse(payload.toString()))))
    await page.goto(`${origin}/c#d.${ownerA.token}`)
    await page.getByRole('button', { name: 'Connect' }).click()
    await page.waitForURL(`${origin}/`)
    const voice = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
    await voice.getByRole('button', { name: /开启麦克风|Enable microphone/i }).first().click()
    const native = await eventually(() => upstream.connections[index], 'browser Live connection')
    await eventually(() => received.find(event => event.type === 'voice.ready'), 'browser voice ready')
    const id = `field-case-${index}`
    if (transcript) native.send({ type: 'session.input_transcript.delta', event_id: `${id}-transcript`,
      start_ms: 100, end_ms: 720, delta: transcript })
    native.send({ type: 'session.delegation.created', event_id: id, offset_ms: 800,
      delegation: { id, type: 'delegation', target: 'client', task: objective } })
    const commentary = await eventually(() => native.wire.find(event => event.delegation_id === id), 'same-delegation commentary')
    assert.ok(commentary.content.includes(outcome), commentary.content)
    if (tool === 'get_weather') {
      const loud = toneFrame(16000, 2200, 440)
      const silence = audio(16000, false)
      native.send({ type: 'session.output_audio.delta', delta: loud })
      native.send({ type: 'session.output_transcript.delta', delta: spokenWeather || '我查一下。' })
      for (const delta of [loud, loud, silence, silence, silence]) {
        await delay(95)
        native.send({ type: 'session.output_audio.delta', delta })
      }
    }
    await voice.locator(`.agent-task.${phase}`).filter({ hasText: outcome }).waitFor()
    if (spokenWeather) {
      await eventually(() => app.monitor.list(ownerA.owner_id, {}).rows.find(row =>
        row.delegationId === id && row.deliveryState === 'playback_completed'), 'equivalent weather rendered')
      await voice.locator('article.assistant').filter({ hasText: spokenWeather }).waitFor()
      assert.equal(await voice.locator('article.assistant').filter({ hasText: '未能确认播报' }).count(), 0)
    } else if (tool === 'get_weather') {
      // The spoken bubble stays authoritative; the verified result is on the task card.
      await voice.locator('article.assistant').filter({ hasText: '我查一下。' })
        .filter({ hasText: '未能确认播报' }).waitFor()
      assert.equal(await voice.locator('article.assistant').filter({ hasText: outcome }).count(), 0)
    } else {
      await voice.locator('article.assistant').filter({ hasText: outcome }).filter({ hasText: '未能确认播报' }).waitFor()
    }
    const turn = app.monitor.list(ownerA.owner_id, {}).rows.find(row => row.delegationId === id)
    assert.equal(turn.executionState, 'completed')
    assert.equal(turn.businessStatus, phase === 'failed' ? 'unauthorized' : 'success')
    assert.equal(turn.spokenFacts, 'unverified')
    assert.equal(turn.llmCalls || 0, llmCalls)
    assert.equal(turn.toolRequests || 0, toolRequests)
    assert.equal(turn.deliveryState, spokenWeather ? 'playback_completed' : 'delivery_failed')
    if (tool === 'get_weather' && !spokenWeather) {
      assert.equal(turn.deliveryFailureReason, 'result_alignment_unconfirmed')
      assert.ok(turn.resultCandidateRenderedPcmMs > 0)
    }
    await page.close()
  }
  assert.equal(weatherRequests, 2)
  assert.equal(upstream.counts.llm, 1)
  assert.deepEqual(newsRequests.map(request => [request.query, request.topic]), [[`${today} 科技新闻`, 'news']])
})

test('Chrome keeps stable question and answer bubbles and stops the active output without stopping the microphone', async t => {
  const upstream = await externalFixture(t)
  const app = await createService(fixtureConfig(t, upstream), { logger: silentLogger })
  const server = app.start()
  await once(server, 'listening')
  t.after(() => app.close())
  const browser = await chromium.launch({ channel: process.env.VOICECHAT_CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'zh-CN', permissions: ['microphone'] })
  await page.addInitScript(instrumentBrowserAudio, { inject: true })
  const sent = []
  const received = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString())))
    socket.on('framereceived', ({ payload }) => received.push(JSON.parse(payload.toString())))
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  const voice = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
  await voice.getByRole('button', { name: /开启麦克风|Enable microphone/i }).first().click()
  const native = await eventually(() => upstream.connections[0], 'Live connection')
  await eventually(() => received.find(event => event.type === 'voice.ready'), 'logical voice generation')
  const input = (delta, start_ms, end_ms) => native.send({ type: 'session.input_transcript.delta', delta, start_ms, end_ms })
  input('请告诉我', 10, 200)
  const user = voice.locator('article.user')
  await user.getByText('请告诉我', { exact: true }).waitFor()
  const questionId = await user.getAttribute('data-message-id')
  input('航天的三个特点？', 600, 1200)
  await user.getByText('请告诉我航天的三个特点？', { exact: true }).waitFor()
  assert.equal(await user.count(), 1)
  assert.equal(await user.getAttribute('data-message-id'), questionId)
  const output = (voiced = true) => native.send({ type: 'session.output_audio.delta', delta: audio(16000, voiced) })
  const text = delta => native.send({ type: 'session.output_transcript.delta', delta })
  output()
  text('航天需要可靠的推进系统。')
  for (let i = 0; i < 3; i++) output(false)
  const assistant = voice.locator('article.assistant')
  await assistant.getByText('航天需要可靠的推进系统。', { exact: true }).waitFor()
  const answerId = await assistant.getAttribute('data-message-id')
  await eventually(() => sent.find(event => event.type === 'playback.ended'), 'first segment complete')
  for (let i = 0; i < 9; i++) output()
  text('还需要精确控制。')
  await assistant.getByText('航天需要可靠的推进系统。还需要精确控制。', { exact: true }).waitFor()
  assert.equal(await assistant.count(), 1)
  assert.equal(await assistant.getAttribute('data-message-id'), answerId)
  const layout = await voice.locator('.messages').evaluate(list => {
    const user = list.querySelector('article.user').getBoundingClientRect()
    const assistant = list.querySelector('article.assistant').getBoundingClientRect()
    return user.right > assistant.right && user.left > assistant.left
  })
  assert.equal(layout, true)
  const secondId = (await eventually(() => received.filter(event => event.type === 'response.started')[1], 'second response')).responseId
  await eventually(() => sent.some(event => event.type === 'playback.started' && event.responseId === secondId), 'second segment rendering')
  const before = native.wire.filter(event => event.type === 'session.input_audio.append').length
  await voice.getByRole('button', { name: '停止播报', exact: true }).click()
  const stop = await eventually(() => sent.find(event => event.type === 'playback.cancelled' && event.interruptId
    && event.responseId === secondId), 'Chrome issued stop receipt after clearing sources')
  assert.ok(stop.stopMs >= 0 && stop.stopMs <= 300)
  assert.ok(stop.renderedPcmMs >= 0 && stop.renderedPcmMs < 900)
  await assistant.getByText('已打断，文字可能未全部播出', { exact: true }).waitFor()
  for (let i = 0; i < 4; i++) output()
  await eventually(() => native.wire.filter(event => event.type === 'session.input_audio.append').length >= before + 2, 'mic remained active')
  const wireStop = received.findIndex(event => event.interruptId === stop.interruptId)
  assert.ok(!received.slice(wireStop).some(event => event.type === 'audio.delta' && event.responseId === secondId))
  if (process.env.VOICECHAT_BROWSER_EVIDENCE) await page.screenshot({ path: process.env.VOICECHAT_BROWSER_EVIDENCE })
  t.diagnostic(`Browser source stop dispatch: ${stop.stopMs.toFixed(2)} ms, rendered PCM estimate: ${stop.renderedPcmMs} ms`)
})
