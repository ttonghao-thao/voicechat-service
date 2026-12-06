import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket, { WebSocketServer } from 'ws'
import { loadConfig } from '../integration/config.mjs'

export const ownerA = { owner_id: 'user_alpha', token: 'alpha-synthetic-gateway-token-A001' }
export const ownerB = { owner_id: 'user_beta', token: 'beta-synthetic-gateway-token-B0001' }
export const fakeKey = 'synthetic-test-credential-fixture'
export const kbId = '01234567-89ab-4def-8123-456789abcdef'
export const silentLogger = { info() {}, warn() {}, debug() {}, error() {}, child() { return this } }
export const audio = (rate, voiced = true) => {
  const bytes = Buffer.alloc(rate / 5)
  if (voiced) {
    for (let i = 0; i < bytes.length; i += 2) bytes.writeInt16LE(i % 12 ? 2300 : -1500, i)
  }
  return bytes.toString('base64')
}

export function toneFrame(rate, amplitude, frequency) {
  const samples = Math.round(rate / 10)
  const bytes = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) {
    bytes.writeInt16LE(Math.round(amplitude * Math.sin(2 * Math.PI * frequency * i / rate)), i * 2)
  }
  return bytes.toString('base64')
}

export function complete(text, toolCalls) {
  return {
    id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'synthetic-text',
    choices: [{
      index: 0,
      finish_reason: toolCalls ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content: text, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
    }],
    usage: { prompt_tokens: 13, completion_tokens: 15, total_tokens: 28 },
  }
}

export const decide = decision => complete(JSON.stringify({ decision }))
export const answerKnowledge = answer => decide({ route: 'knowledge_analysis', intent: 'GENERAL_QA', answer })
export const planQueries = (intent, ...calls) => decide({ route: 'tool_query', intent, calls })
export const routingRequest = body => Boolean(body.response_format)
export const nativeCalls = (...calls) => complete(null, calls.map(([name, input, id], index) => ({
  id: id || `call_fixture_${index}`, type: 'function',
  function: { name, arguments: typeof input === 'string' ? input : JSON.stringify(input) },
})))

export async function eventually(get, label, timeout = 2800) {
  const expires = Date.now() + timeout
  do {
    const value = await get()
    if (value) return value
    await delay(15)
  } while (Date.now() < expires)
  throw new Error(`Timed out waiting for ${label}`)
}

export async function externalFixture(t, { autoReady = true } = {}) {
  const counts = { llm: 0, geo: 0, weather: 0 }
  let model = body => routingRequest(body) ? answerKnowledge('TCP 是可靠传输协议。') : complete('根据工具，测试天气为晴。')
  const all = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const send = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname === '/v1/chat/completions') {
      counts.llm++
      const pieces = []
      for await (const piece of req) pieces.push(piece)
      const body = JSON.parse(Buffer.concat(pieces).toString('utf8'))
      all.push(body)
      try {
        const result = await model(body)
        if (result) send(result)
      } catch { res.destroy() }
    } else if (url.pathname === '/geo/v2/city/lookup') {
      counts.geo++
      send({ code: '200', location: [{
        id: '101010100', name: '北京', adm1: '北京', country: '中国', tz: 'Asia/Shanghai', lat: '39.92', lon: '116.41',
      }] })
    } else if (url.pathname.startsWith('/weather/v1/daily/')) {
      counts.weather++
      const last = new Date()
      last.setUTCDate(last.getUTCDate() + 1)
      const target = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(last)
      send({ metadata: { attributions: ['https://www.qweather.com/'] }, days: [{
        forecastStartTime: `${target}T07:00:00+08:00`,
        temperatureMin: { value: 7, unit: '°C' }, temperatureMax: { value: 16, unit: '°C' },
        daytime: { condition: { text: '晴' } }, nighttime: { condition: { text: '多云' } },
      }] })
    } else res.writeHead(404).end()
  })
  const wss = new WebSocketServer({ server })
  const connections = []
  wss.on('connection', (socket, req) => {
    const path = new URL(req.url, 'http://localhost').pathname
    const live = path === '/v1/live/sessions'
    const info = {
      live, wire: [], socket, authorization: req.headers.authorization,
      autoCommentaryAck: true,
      outputReceipts: ['conversation.item.done', 'conversation.item.created'],
      send: event => socket.send(JSON.stringify(event)),
    }
    connections.push(info)
    if (!live) info.send({ type: 'session.created', session: { id: 'native-realtime' } })
    socket.on('message', raw => {
      const event = JSON.parse(raw.toString('utf8'))
      info.wire.push(event)
      if (event.type === 'session.start') {
        if (autoReady) info.send({ type: 'session.started', session: { id: 'native-live', audio: event.session.audio, delegation: event.session.delegation } })
      } else if (event.type === 'session.update') {
        if (autoReady) info.send({ type: 'session.updated', session: { id: 'native-realtime' } })
      } else if (event.type === 'conversation.item.create') {
        for (const type of info.outputReceipts) info.send({ type, item: event.item })
      } else if (event.type === 'session.close') {
        info.send({ type: 'session.closed' })
        socket.close()
      } else if (info.autoCommentaryAck && event.type === 'session.commentary.append') {
        info.send({ type: 'session.commentary.appended', client_event_id: 'unrelated-event' })
        info.send({ type: 'session.commentary.appended', client_event_id: event.event_id, event_id: `native_ack_${info.wire.length}` })
      } else if (event.type === 'response.create') {
        const id = 'continuation_' + info.wire.length
        info.send({ type: 'response.created', response: { id, metadata: event.response?.metadata } })
        info.send({ type: 'response.output_audio.delta', response_id: id, delta: audio(24000) })
        info.send({ type: 'response.done', response: { id, status: 'completed' } })
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    for (const socket of wss.clients) socket.terminate()
    wss.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const origin = `127.0.0.1:${server.address().port}`
  return { origin, counts, all, connections, setModel(value) { model = value } }
}

export function fixtureConfig(t, upstream, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'voicechat-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return loadConfig({
    APP_PORT: '0', APP_STATE_DIR: dir, GATEWAY_AUTH_SECRET: fakeKey.repeat(2),
    GATEWAY_ACCESS_KEYS: JSON.stringify([ownerA, ownerB]), MONITOR_ADMIN_OWNERS: ownerA.owner_id,
    SOPHON_MODEL: 'fixture-32b', SOPHON_VOICE: 'fixture-voice',
    SOPHON_LIVE_URL: `ws://${upstream.origin}/v1/live/sessions`, SOPHON_REALTIME_URL: `ws://${upstream.origin}/v1/realtime`,
    SOPHON_LIVE_API_KEY: 'fixture-live', SOPHON_REALTIME_API_KEY: 'fixture-realtime',
    LLM_BASE_URL: `http://${upstream.origin}/v1`, LLM_MODEL: 'fixture-text', LLM_API_KEY: 'fixture-private-llm',
    QWEATHER_API_BASE_URL: `http://${upstream.origin}`, QWEATHER_API_KEY: 'fixture-weather',
    ...options,
  })
}

export async function connectVoice(t, origin, credential, sessionId) {
  const ws = new WebSocket(`ws://${origin}/api/realtime?sessionId=${sessionId}`, {
    headers: { Authorization: `Bearer ${credential.token}` },
  })
  t.after(() => ws.terminate())
  const events = []
  ws.on('message', item => events.push(JSON.parse(item.toString())))
  await once(ws, 'open')
  const send = event => ws.send(JSON.stringify(event))
  send({ type: 'connect', clientType: 'web', voiceEnabled: true, inputEnabled: true, outputEnabled: true,
    textOnly: false, timeZone: 'Asia/Shanghai' })
  const wait = (type, predicate = () => true) => eventually(() => events.find(event => event.type === type && predicate(event)), type)
  await wait('voice.ready')
  return { ws, events, send, wait }
}

export function authRequest(origin, owner = ownerA) {
  return (path, { method = 'GET', body } = {}) => fetch(`http://${origin}${path}`, {
    method,
    headers: {
      ...(owner ? { Authorization: `Bearer ${owner.token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}
