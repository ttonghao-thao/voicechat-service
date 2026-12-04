import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { createService } from '../integration/service.mjs'
import { instrumentBrowserAudio } from '../voice-evaluation/browser-audio.mjs'
import { audio, complete, eventually, externalFixture, fixtureConfig, ownerA, requestTool, silentLogger, toneFrame } from './fixtures.mjs'

test('actual Chrome authenticates, starts browser voice, saves settings and displays owner operations', async t => {
  const upstream = await externalFixture(t)
  const config = fixtureConfig(t, upstream, {
    TAVILY_API_KEY: 'tavily-fixture', SOPHON_MODEL: 'Sophon-Realtime-32B-Flash-4bit',
  })
  const app = await createService(config, { logger: silentLogger })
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
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/c#d.${ownerA.token}`)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForURL(`${origin}/`)
  await page.getByRole('button', { name: '运维', exact: true }).waitFor()
  const voice = page.frameLocator('iframe[title="Qwen 实时语音对话"]')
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
  await turnOn.click()
  const native = await eventually(() => upstream.connections[0], 'browser Live connection')
  await eventually(() => native.wire.find(event => event.type === 'session.input_audio.append'), 'browser microphone frames', 4500)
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
  await page.getByLabel('角色名称').fill('浏览器角色')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('下次会话 · Realtime', { exact: true }).waitFor()
  assert.equal(upstream.connections.length, 1)
  await page.getByRole('button', { name: '对话', exact: true }).click()
  await turnOff.click()
  await voice.getByRole('button', { name: /新会话|New session/i }).click()
  await eventually(() => native.wire.some(event => event.type === 'session.close'), 'browser disconnect')
  await turnOn.click()
  const second = await eventually(() => upstream.connections[1], 'browser Realtime connection')
  assert.equal(second.live, false)
  const update = await eventually(() => second.wire.find(event => event.type === 'session.update'), 'browser profile')
  assert.match(update.session.instructions, /浏览器角色/)
  assert.equal(update.session.tools.some(tool => tool.name === 'web_search'), false)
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
  assert.deepEqual(errors, [])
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
