import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { createService } from '../integration/service.mjs'
import { audio, eventually, externalFixture, fixtureConfig, ownerA, silentLogger } from './fixtures.mjs'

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
