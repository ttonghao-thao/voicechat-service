import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, webkit } from 'playwright'
import { instrumentBrowserAudio } from './browser-audio.mjs'
import { explorerReady, nextExploration } from './explore.mjs'
import { maxReplyDrainMs, replyWindow } from './reply-window.mjs'

const scenarios = JSON.parse(readFileSync(process.env.VOICE_EVAL_SCENARIOS
  || new URL('./scenarios.json', import.meta.url)))
const output = resolve(process.argv[2] || 'state/voice-evaluation')
const selected = new Set(process.argv.slice(3))
const cases = scenarios.filter(spec => !selected.size || selected.has(spec.id))
const liveOnly = process.env.VOICE_EVAL_REQUIRE_LIVE === '1'
if (!cases.length || [...selected].some(id => !cases.some(spec => spec.id === id))) {
  throw new Error('Select existing case IDs from scenarios.json')
}

const targetValue = process.env.VOICE_EVAL_URL_FILE
  ? readFileSync(process.env.VOICE_EVAL_URL_FILE, 'utf8').trim()
  : process.env.VOICE_EVAL_URL
const target = new URL(targetValue || 'https://invalid.local')
const loopback = target.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname)
if (!targetValue || (!loopback && target.protocol !== 'https:') || !target.hash || target.username || target.password) {
  throw new Error('Set VOICE_EVAL_URL_FILE or VOICE_EVAL_URL to an authorized HTTPS or loopback HTTP portal connect link')
}
const baseURL = target.origin
function redact(value) {
  return String(value).replaceAll(target.hash, '#[redacted]')
    .replaceAll(target.hash.slice(3), '[redacted]')
    .replace(/\b(?:set-cookie|cookie):[^\r\n\x1b]*/giu, 'cookie: [redacted]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, '[redacted authorization]')
}
mkdirSync(output, { recursive: true, mode: 0o700 })
const json = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const sha256 = pcm => createHash('sha256').update(pcm).digest('hex')
const engine = process.env.VOICE_EVAL_BROWSER || 'chromium'
if (!['chromium', 'webkit'].includes(engine)) throw new Error('VOICE_EVAL_BROWSER must be chromium or webkit')
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({
  channel: process.env.VOICE_EVAL_CHROME === 'bundled' ? undefined : process.env.VOICE_EVAL_CHROME || 'chrome',
  ignoreDefaultArgs: ['--mute-audio'],
  args: ['--use-fake-device-for-media-stream'],
}))
const diagnosticsRequested = process.env.VOICE_EVAL_DIAGNOSTICS === '1'

function wav(path, rate, pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(pcm.length + 36, 4)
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
  writeFileSync(path, Buffer.concat([header, pcm]))
}

function speech(text, path, noiseDb, pauseMs = 2000) {
  const rate = 16000
  const pcm = Buffer.concat(text.split('|').flatMap((part, index) => {
    const aiff = path + '.' + index + '.aiff'
    execFileSync('say', ['-v', process.env.VOICE_EVAL_TTS_VOICE || 'Tingting', '-r', '185', '-o', aiff, part])
    const buffer = execFileSync('ffmpeg', ['-v', 'error', '-i', aiff, '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'])
    unlinkSync(aiff)
    let start = 0
    let end = buffer.length
    while (start < end && Math.abs(buffer.readInt16LE(start)) < 300) start += 2
    while (end > start && Math.abs(buffer.readInt16LE(end - 2)) < 300) end -= 2
    const clipped = buffer.subarray(Math.max(0, start - 640), Math.min(buffer.length, end + 960))
    return index === 0 ? [clipped] : [Buffer.alloc(Math.round(rate * pauseMs / 1000) * 2), clipped]
  }))
  if (noiseDb !== undefined) {
    const mix = execFileSync('python3', ['-c', [
      'import array, math, random, sys',
      'x = array.array("h", sys.stdin.buffer.read())',
      'rng = random.Random(377)',
      'amp = math.sqrt(sum(v*v for v in x) / len(x)) / (10 ** (float(sys.argv[1]) / 20))',
      'y = array.array("h", (max(-32768, min(32767, round(v + rng.gauss(0, amp)))) for v in x))',
      'sys.stdout.buffer.write(y.tobytes())',
    ].join('\n'), String(noiseDb)], { input: pcm })
    wav(path, rate, mix)
  } else {
    wav(path, rate, pcm)
  }
}

const allowed = [
  'type', 'sessionId', 'provider', 'model', 'inputSampleRate', 'responseId', 'turnId', 'sampleRate',
  'role', 'origin', 'reason', 'state', 'content', 'delta', 'code', 'message', 'tool', 'name',
  'callId', 'phase', 'taskId', 'status', 'error',
  'messageId', 'connectionGeneration', 'eventSequence', 'revision', 'followupOf', 'interruptId', 'stopMs', 'renderedPcmMs',
  'delegationId', 'resultId', 'interruptReason', 'pending',
]
function wireObserver(page) {
  const events = []
  const received = new Map()
  const errors = []
  const taskProgress = { active: new Set(), finishedAt: 0, playback: new Map() }
  page.on('pageerror', error => errors.push({ at: Date.now(), type: 'pageerror', message: redact(error.message) }))
  page.on('console', message => {
    if (message.type() === 'error') errors.push({ at: Date.now(), type: 'console', message: redact(message.text()) })
  })
  page.on('requestfailed', request => {
    errors.push({ at: Date.now(), type: 'requestfailed', path: new URL(request.url()).pathname,
      message: redact(request.failure()?.errorText) })
  })
  page.on('websocket', socket => {
    const url = new URL(socket.url())
    events.push({ at: Date.now(), direction: 'browser', type: 'socket.open', path: url.pathname,
      sessionId: url.pathname.endsWith('/api/realtime') ? url.searchParams.get('sessionId') || 'main' : undefined })
    socket.on('close', () => events.push({ at: Date.now(), direction: 'browser', type: 'socket.close', path: url.pathname }))
    socket.on('socketerror', message => errors.push({ at: Date.now(), type: 'socketerror', message: redact(message) }))
    for (const [listener, direction] of [['framereceived','in'], ['framesent','out']]) {
      socket.on(listener, ({ payload }) => {
        let value
        try { value = JSON.parse(payload.toString()) } catch { return }
        if (typeof value.type !== 'string') return
        const event = { at: Date.now(), direction, type: value.type }
        for (const key of allowed.slice(1)) {
          const field = value[key]
          if (typeof field === 'string') event[key] = redact(field)
          else if (typeof field === 'number' || typeof field === 'boolean') event[key] = field
        }
        if (Array.isArray(value.responseIds)) event.responseIds = value.responseIds.filter(id => typeof id === 'string').map(redact)
        if (value.error && typeof value.error === 'object') {
          event.error = Object.fromEntries(['code','message'].filter(k => typeof value.error[k] === 'string')
            .map(k => [k, redact(value.error[k])]))
        }
        if (value.type.startsWith('task.') && typeof value.task === 'object' && value.task) {
          event.task = Object.fromEntries(['id','phase','status','title','summary','detail','errorCode']
            .filter(k => typeof value.task[k] === 'string').map(k => [k, redact(value.task[k])]))
          const { id, status } = event.task
          if (id && ['queued', 'running', 'cancelling'].includes(status)) taskProgress.active.add(id)
          if (id && ['completed', 'failed', 'cancelled'].includes(status)) {
            taskProgress.active.delete(id)
            taskProgress.finishedAt = event.at
          }
        }
        if (typeof value.audio === 'string') {
          const buffer = Buffer.from(value.audio, 'base64')
          event.bytes = buffer.length
          event.signal = false
          for (let i = 0; i + 1 < buffer.length; i += 2) {
            if (Math.abs(buffer.readInt16LE(i)) > (direction === 'out' ? 300 : 165)) {
              event.signal = true
              break
            }
          }
          if (value.type === 'audio.delta' && direction === 'in') {
            const id = value.responseId || 'unknown'
            const stream = received.get(id) || { rate: value.sampleRate, chunks: [] }
            stream.chunks.push(buffer)
            received.set(id, stream)
            if (event.signal && !taskProgress.playback.has(id)) taskProgress.playback.set(id, event.at)
          }
        }
        if (['playback.ended', 'playback.cancelled', 'playback.failed'].includes(value.type)) {
          taskProgress.playback.delete(value.responseId)
        }
        if (value.type === 'playback.clear') {
          for (const id of event.responseIds || []) taskProgress.playback.delete(id)
        }
        events.push(event)
      })
    }
  })
  return { events, received, errors, taskProgress }
}

async function connect(context) {
  const page = await context.newPage()
  const wire = wireObserver(page)
  await page.goto(target.href, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 8000 })
  await page.waitForURL('/', { timeout: 10000 })
  const frameElement = page.locator('iframe[title="Qwen 实时语音对话"]')
  const frame = await (await frameElement.elementHandle()).contentFrame()
  await frame.locator('header').waitFor({ timeout: 10000 })
  return { page, frame, ...wire }
}

async function waitFor(fn, millis) {
  const deadline = Date.now() + millis
  do {
    const result = await fn()
    if (result) return result
    await sleep(120)
  } while (Date.now() < deadline)
  return null
}
const controls = {
  on: /开启麦克风|Enable microphone/i,
  off: /麦克风静音|Mute microphone/i,
}
const currentDOM = frame => frame.evaluate(() => ({
  header: document.querySelector('header')?.innerText,
  messages: [...document.querySelectorAll('.messages article')].map(article => ({
    role: article.classList.contains('user') ? 'user' : 'assistant',
    messageId: article.dataset.messageId, status: article.dataset.messageStatus,
    className: article.className, text: article.querySelector('.message-body')?.innerText || '',
    interrupted: Boolean(article.querySelector('.interrupted')),
  })),
  tasks: [...document.querySelectorAll('.agent-task')].map(task => task.innerText),
}))

async function taskDetails(page, events) {
  const ids = [...new Set(events.filter(event =>
    /^task\.(accepted|completed|failed)$/.test(event.type) && event.task?.id).map(event => event.task.id))]
  return Promise.all(ids.map(async id => {
    const response = await page.request.get('/api/tasks/' + encodeURIComponent(id), { timeout: 5000 })
    const body = await response.json()
    const task = body.task || body
    const detail = Object.fromEntries(['id', 'scope', 'status', 'objective', 'error', 'errorCode', 'result', 'message', 'elapsedMs']
      .filter(key => Object.hasOwn(task, key)).map(key => [key, typeof task[key] === 'string' ? redact(task[key]) : task[key]]))
    detail.activity = Array.isArray(task.activity) ? task.activity.map(item => Object.fromEntries(
      ['id', 'kind', 'label', 'status'].filter(key => typeof item[key] === 'string')
        .map(key => [key, redact(item[key])]),
    )) : []
    return { id, http: response.status(), detail }
  }))
}

async function collectMonitor(page, sessionId) {
  const rows = []
  for (let index = 1; ; index++) {
    const params = new URLSearchParams({ sessionId, hours: '1', page: String(index) })
    const response = await page.request.get('/api/voicechat/turns.jsonl?' + params, { timeout: 12000 })
    if (!response.ok()) return { http: response.status(), rows }
    const [meta, ...batch] = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    rows.push(...batch.filter(row => row.sessionId === sessionId))
    if (!batch.length || index * 50 >= meta.total) return { http: response.status(), rows, dropped: meta.monitorDropped }
  }
}

function saveNativeAudio(dir, turns) {
  const tracks = []
  for (const turn of turns) {
    const batches = turn.events.filter(event => event.type === 'diagnostic.native_pcm')
    if (!batches.length) continue
    const chunks = []
    const frames = []
    const forwarded = new Map()
    const sampleRate = batches[0].evidence.sampleRate
    for (const batch of batches) {
      for (const frame of batch.evidence.frames) {
        const { pcm, ...metadata } = frame
        const bytes = Buffer.from(pcm, 'base64')
        chunks.push(bytes)
        frames.push({ ...metadata, responseId: batch.responseId, messageId: batch.messageId, bytes: bytes.length })
        if (frame.forwarded && batch.responseId) {
          if (!forwarded.has(batch.responseId)) forwarded.set(batch.responseId, [])
          forwarded.get(batch.responseId).push(bytes)
        }
      }
      delete batch.evidence.frames
    }
    const file = `native-${tracks.length + 1}.wav`
    const pcm = Buffer.concat(chunks)
    wav(join(dir, file), sampleRate, pcm)
    json(join(dir, file.replace('.wav', '-timeline.json')), frames)
    tracks.push({ file, turnId: turn.id, sampleRate, frames: frames.length, durationMs: pcm.length * 500 / sampleRate,
      forwarded: [...forwarded].map(([responseId, buffers]) => ({ responseId, sha256: sha256(Buffer.concat(buffers)) })) })
  }
  return tracks
}

async function waitForReply(frame, spec, input, taskProgress) {
  const assess = replyWindow(spec, input, Date.now())
  return await waitFor(async () => {
    const state = await frame.evaluate(() => window.voiceEvaluation.stats())
    return assess({ now: Date.now(), lastSignalAt: state.lastSignalAt, tasksActive: taskProgress.active.size > 0,
      taskFinishedAt: taskProgress.finishedAt,
      playbackPending: [...taskProgress.playback.values()].some(at => at >= input.start) })
  }, spec.timeoutMs + maxReplyDrainMs + 1000)
}

async function voiceCase(context, spec, dir, auth) {
  if (spec.service && !auth.configured[spec.service]) {
    return { state: 'BLOCKED', reason: '工具在测试账号不可用' }
  }
  if (spec.service === 'tavily' && !auth.publicSearch) {
    return { state: 'BLOCKED', reason: '测试账号未开启公网检索' }
  }
  if (spec.explore && !explorerReady()) {
    return { state: 'BLOCKED', reason: '自主探索需要独立的本机 Ollama、Whisper 模型和 TTS' }
  }
  const source = process.env.VOICE_EVAL_INPUT_DIR && join(process.env.VOICE_EVAL_INPUT_DIR, spec.id)
  const recordedCase = source && join(source, 'case.json')
  const questions = spec.utterances.map(speechText => speechText.replace('|', `（停顿 ${spec.pauseMs ?? 2000}ms）`))
  if (recordedCase && existsSync(recordedCase)) {
    const original = JSON.parse(readFileSync(recordedCase, 'utf8'))
    if (original.scenario !== spec.id || questions.some((question, index) => original.inputs?.[index]?.text !== question)) {
      return { state: 'BLOCKED', reason: '原录音的场景或问题版本与当前用例不符' }
    }
  }
  const inputs = spec.utterances.map((speechText, index) => {
    const file = 'input-' + (index + 1) + '.wav'
    if (source) {
      copyFileSync(join(source, file), join(dir, file))
    } else {
      speech(speechText, join(dir, file), spec.noiseDb, spec.pauseMs)
    }
    return { text: questions[index], file, sha256: sha256(readFileSync(join(dir, file))) }
  })
  await context.grantPermissions(['microphone'])
  await context.addInitScript(instrumentBrowserAudio, { inject: true })
  const { page, frame, events, received, errors, taskProgress } = await connect(context)
  const readyStart = Date.now()
  let ready
  let mute
  let stopReason = ''
  let screenSaved = false
  let diagnosticRoute
  let captureHttp
  const windows = []
  const snapshots = []
  const exploration = []
  try {
    await frame.getByRole('button', { name: controls.on }).first().click({ timeout: 8000 })
    ready = await waitFor(() => events.some(event => event.type === 'audio.append' && event.direction === 'out')
      && events.find(event => event.type === 'voice.ready' && event.direction === 'in'), 12000)
    if (!ready) {
      const lastConnection = events.findLast(event => event.type === 'voice.connection')
      if (lastConnection?.state === 'unavailable') throw new Error('Sophon 语音连接 unavailable，未注入测试语音')
      throw new Error('等待 voice.ready 和麦克风数据超时')
    }
    const sessionId = events.find(event => event.type === 'socket.open' && event.sessionId)?.sessionId
    if (diagnosticsRequested && auth.canMonitor && sessionId) {
      diagnosticRoute = '/api/voicechat/diagnostics/' + encodeURIComponent(sessionId)
      const arm = await page.request.post(diagnosticRoute, { timeout: 5000, headers: { Origin: baseURL } })
      captureHttp = arm.status()
    }
    await sleep(350)
    if (!inputs.length) {
      const start = Date.now()
      await sleep(spec.minAfterMs)
      windows.push({ start, end: Date.now(), silence: true })
    }
    for (let index = 0; index < inputs.length; index++) {
      const input = inputs[index]
      const data = readFileSync(join(dir, input.file)).toString('base64')
      Object.assign(input, await frame.evaluate(wavData => window.voiceEvaluation.inject(wavData), data))
      const interrupt = ['duringPlayback', 'stopPlayback'].includes(spec.next) && index === 0
      let observed
      let capture
      if (interrupt) {
        const earliest = spec.next === 'stopPlayback' ? input.start + 500 : input.end - 250
        observed = await waitFor(async () => {
          const stats = await frame.evaluate(() => window.voiceEvaluation.stats())
          return stats.lastSignalAt >= earliest && Date.now() - stats.lastSignalAt < 220
            && (spec.next !== 'stopPlayback' || await frame.getByRole('button', { name: '停止播报', exact: true }).isVisible())
        }, 12000)
        if (observed) {
          if (spec.next === 'stopPlayback') {
            await frame.getByRole('button', { name: '停止播报', exact: true }).click({ timeout: 3500 })
            await waitFor(() => events.some(event => event.type === 'playback.cancelled' && event.interruptId), 2500)
            await sleep(Math.max(350, input.end - Date.now() + 350))
          } else {
            await sleep(spec.interruptDelayMs ?? 550)
          }
        }
      } else {
        capture = await waitForReply(frame, spec, input, taskProgress)
        observed = capture?.observed
      }
      windows.push({ start: input.start, end: Date.now(), observed: Boolean(observed), interrupt, capture })
      snapshots.push({ at: Date.now(), ...await currentDOM(frame) })
      if (!observed && interrupt) break
      if (index + 1 < inputs.length && spec.afterTurnDelayMs) {
        await frame.evaluate(() => window.voiceEvaluation.recordPlayback(false))
        await sleep(spec.afterTurnDelayMs)
        await frame.evaluate(() => window.voiceEvaluation.recordPlayback(true))
      }
      if (spec.explore && observed && index < 2) {
        const preview = await frame.evaluate(at => window.voiceEvaluation.preview(at), input.start)
        if (!preview) break
        const stem = 'exploration-turn-' + (index + 1)
        const recording = join(dir, stem + '.wav')
        wav(recording, preview.rate, Buffer.concat(preview.chunks.map(chunk => Buffer.from(chunk.pcm, 'base64'))))
        const decision = await nextExploration(recording, inputs.slice(0, index + 1).map(item => item.text), exploration)
        exploration.push(decision)
        if (!decision.utterance) break
        const file = 'input-' + (index + 2) + '.wav'
        speech(decision.utterance, join(dir, file))
        inputs.push({ text: decision.utterance, file })
      }
    }
    await page.screenshot({ path: join(dir, 'portal.png'), timeout: 5000 })
    screenSaved = true
    await frame.getByRole('button', { name: controls.off }).first().click({ timeout: 6000 })
    await sleep(400)
    const index = events.length
    await sleep(700)
    mute = { tracks: (await frame.evaluate(() => window.voiceEvaluation.stats())).activeTracks,
      subsequentInputFrames: events.slice(index).filter(event => event.type === 'audio.append').length }
  } catch (error) {
    stopReason = redact(error.message)
    snapshots.push({ at: Date.now(), ...await currentDOM(frame).catch(() => ({})) })
    if (!screenSaved) {
      await page.screenshot({ path: join(dir, 'portal.png'), timeout: 4000 }).then(() => { screenSaved = true }, () => {})
    }
  }
  const tracks = (await frame.evaluate(() => window.voiceEvaluation.drain())).filter(track => track.chunks.length)
  const playbackClears = await frame.evaluate(() => window.voiceEvaluation.playbackClears())
  const playbackSources = await frame.evaluate(() => window.voiceEvaluation.playbackSources())
  await frame.evaluate(() => window.voiceEvaluation.close())
  try {
    const details = await taskDetails(page, events)
    if (details.length) json(join(dir, 'task-details.json'), details)
  } catch (error) {
    errors.push({ at: Date.now(), type: 'taskDetails', message: redact(error.message) })
  }
  const sessionId = events.find(event => event.type === 'socket.open' && event.sessionId)?.sessionId
  if (auth.canMonitor && sessionId && ready) {
    try {
      const monitor = await collectMonitor(page, sessionId)
      const nativeAudio = saveNativeAudio(dir, monitor.rows)
      json(join(dir, 'monitor.json'), { ...monitor, captureHttp, nativeAudio })
    } catch (error) {
      errors.push({ at: Date.now(), type: 'monitor', message: redact(error.message) })
    } finally {
      if (captureHttp === 200) await page.request.delete(diagnosticRoute,
        { timeout: 5000, headers: { Origin: baseURL } }).catch(() => {})
    }
  }
  await page.close()
  json(join(dir, 'wire.json'), events.filter(e => e.type !== 'audio.append' || e.signal))
  json(join(dir, 'snapshots.json'), snapshots)
  json(join(dir, 'playback-sources.json'), playbackSources)
  json(join(dir, 'browser-errors.json'), errors)
  const rendered = tracks.map(({ rate, chunks }, index) => {
    const file = 'playback-' + (index + 1) + '.wav'
    wav(join(dir, file), rate, Buffer.concat(chunks.map(chunk => Buffer.from(chunk.pcm, 'base64'))))
    const blocks = chunks.map(({ at, active }) => ({ at: Math.round(at), active }))
    json(join(dir, 'playback-' + (index + 1) + '-timeline.json'), blocks)
    return { file, rate, blocks, blockMs: 2048000 / rate }
  })
  const inbound = [...received].map(([responseId, stream], index) => {
    const file = 'received-' + (index + 1) + '.wav'
    const rate = stream.rate || (auth.mode === 'live' ? 16000 : 24000)
    const pcm = Buffer.concat(stream.chunks)
    wav(join(dir, file), rate, pcm)
    return { responseId, rate, file, duration: pcm.length / rate / 2, sha256: sha256(pcm) }
  })
  const active = rendered.flatMap(track => track.blocks.filter(block => block.active).map(block => block.at))
  const interruptionReceipts = playbackClears.map(clear => {
    const receipt = events.find(event => event.type === 'playback.cancelled' && event.interruptId === clear.id)
    const before = inputs.findLast(input => input.start <= clear.at)
    const next = inputs.find(input => input.start > clear.at)
    const bounds = rendered.flatMap(track => track.blocks.map(block => ({ ...block, end: block.at + track.blockMs })))
    const previouslyActive = bounds.some(block => block.active && block.end >= clear.at - 200 && block.at < clear.at)
    const measuredTo = Math.min(next?.start ?? Infinity, clear.at + 350)
    const oldBlocks = bounds.filter(block => block.active && block.end > clear.at && block.at < measuredTo)
    const lastActive = Math.max(clear.at, ...oldBlocks.map(block => block.end))
    const quietConfirmed = bounds.filter(block => !block.active && block.at >= lastActive && block.end <= measuredTo).length >= 2
    const browserStopUpperMs = spec.next === 'stopPlayback' && previouslyActive && quietConfirmed
      ? Math.ceil(lastActive - clear.at) : null
    return { id: clear.id, trigger: receipt?.reason, jsStopMs: receipt?.stopMs ?? null, browserStopUpperMs,
      receivedAfterInputMs: before && before !== inputs[0] && spec.next === 'duringPlayback' ? Math.round(clear.at - before.start) : null }
  })
  const latency = inputs.filter(input => input.start).map((input, index) => {
    const next = inputs[index + 1]?.start || Infinity
    const signal = active.find(at => at >= input.start && at < next)
    const frameEvent = events.find(event => event.type === 'audio.delta' && event.signal
      && event.at >= input.start && event.at < next)
    return { playbackMs: signal === undefined ? null : Math.round(signal - input.end),
      clientReceiveMs: frameEvent ? Math.round(frameEvent.at - input.end) : null }
  })
  const silentResponse = windows.some(window => window.silence && active.some(at => at >= window.start && at <= window.end))
  let state = 'UNCERTAIN'
  let reason = '待用独立转录和链路证据核对'
  const occupied = events.some(event => [event.code, event.error?.code].includes('client_occupied'))
  if (occupied) {
    state = 'BLOCKED'
    reason = 'client_occupied，请等测试账号的现有会话自行释放'
  } else if (stopReason.startsWith('Sophon 语音连接 unavailable')) {
    state = 'BLOCKED'
    reason = stopReason
  } else if (!ready || stopReason) {
    state = 'FAIL'
    reason = stopReason || '会话未就绪'
  } else if (!inputs.length) {
    state = silentResponse ? 'FAIL' : rendered.length ? 'PASS' : 'UNCERTAIN'
    reason = silentResponse ? '静音期间出现输出' : rendered.length ? '静音窗口没有播放能量' : '没有可验证的播放采样'
  } else if (windows.some(window => window.interrupt && !window.observed)) {
    reason = '观察窗口内未取得可打断的旧播报'
  } else if (inputs.some(input => !input.start) || windows.some(window => !window.observed)) {
    state = 'FAIL'
    reason = '在场景观察窗口内未确认预期语音响应或打断前提'
  }
  const inputProvenance = source ? existsSync(recordedCase) ? 'scenario_metadata_checked' : 'wav_only' : 'generated'
  return { state, reason, sessionId, monitorAccess: auth.operations, captureHttp, inputProvenance,
    inputs, windows, readyMs: ready ? ready.at - readyStart : null, mute,
    latency, interruptionReceipts, inbound, exploration, playback: rendered.map(({ blocks, ...track }) => ({ ...track, activeBlocks: blocks.filter(b => b.active).length })), screenshot: screenSaved,
    protocol: Object.fromEntries([...new Set(events.map(event => event.type))].map(type => [type, events.filter(event => event.type === type).length])) }
}

async function interfaceCase(context, dir) {
  await context.addInitScript(instrumentBrowserAudio, { inject: false })
  const { page, frame, events, errors } = await connect(context)
  const dimensions = []
  const audit = () => frame.evaluate(() => {
    const detail = selector => {
      const element = document.querySelector(selector)
      if (!element) return
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { text: element.innerText || element.placeholder || '', x: rect.x, y: rect.y,
        width: rect.width, height: rect.height, contentWidth: element.scrollWidth,
        clientWidth: element.clientWidth, overflow: style.overflow, whiteSpace: style.whiteSpace,
        ellipsis: style.textOverflow, accessible: element.getAttribute('aria-label') || element.title || undefined }
    }
    return { viewport: [innerWidth, innerHeight], documentWidth: document.documentElement.scrollWidth,
      elements: Object.fromEntries(['header', '.brand', 'header .backend', 'header .model-status b', 'header .voice',
        'header .status', 'textarea'].map(selector => [selector, detail(selector)])),
      controls: [...document.querySelectorAll('header button,header [title], textarea')].map(el => ({
        text: el.innerText, aria: el.getAttribute('aria-label'), title: el.title,
      })) }
  })
  for (const [name, width, height] of [['desktop',1440,900],['mobile-390',390,844],['mobile-320',320,740],['landscape',844,390]]) {
    await page.setViewportSize({ width, height })
    await sleep(160)
    dimensions.push({ name, ...(await audit()) })
    await page.screenshot({ path: join(dir, name + '.png') })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const button = frame.getByRole('button', { name: controls.on }).first()
  await button.focus()
  await button.press('Enter')
  await sleep(3200)
  const permissions = await frame.evaluate(async () => ({
    microphone: (await navigator.permissions.query({ name: 'microphone' })).state,
    visible: document.body.innerText.split('\n').filter(line => /麦克风|权限/.test(line)).slice(-10),
  }))
  const sentAudio = events.filter(event => event.type === 'audio.append').length
  await page.screenshot({ path: join(dir, 'microphone-ungranted.png') })
  await page.close()
  json(join(dir, 'browser-errors.json'), errors)
  json(join(dir, 'wire.json'), events)
  return { state: 'UNCERTAIN', reason: '按视口截图和控件测量复核', dimensions, permissions, sentAudio }
}

async function accessCase(context) {
  const response = await context.request.get('/api/voicechat/status', { maxRedirects: 0 })
  const { page } = await connect(context)
  const status = await page.request.get('/api/voicechat/status')
  const profile = await page.request.get('/api/voicechat/profile')
  const operations = await page.request.get('/api/voicechat/turns?hours=1&page=1')
  const capabilities = status.ok() ? await status.json() : {}
  const stored = profile.ok() ? await profile.json() : {}
  const health = capabilities.canMonitor ? await page.request.get('/api/voicechat/health') : null
  const healthState = health?.ok() ? await health.json() : {}
  await page.close()
  const passed = [401,403].includes(response.status()) && status.status() === 200
    && (capabilities.canMonitor ? operations.status() === 200 : operations.status() === 403)
  return { state: passed ? 'PASS' : 'FAIL', reason: '常规未登录及授权访问与当前账号权限一致性',
    anonymous: response.status(), authenticated: status.status(), operations: operations.status(),
    ...capabilities, publicSearch: stored.publicSearch, executionMode: healthState.executionMode }
}

const setup = { baseURL, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
  viewport: engine === 'webkit' ? { width: 390, height: 844 } : { width: 1440, height: 900 } }
const runPath = join(output, 'run.json')
const run = existsSync(runPath)
  ? JSON.parse(readFileSync(runPath, 'utf8'))
  : { portal: baseURL, browser: engine, chrome: browser.version(), startedAt: new Date().toISOString(), cases: [] }
try {
  if (run.portal !== baseURL || (run.browser || 'chromium') !== engine || run.chrome !== browser.version()) {
    throw new Error('Use a new result directory for a different portal or browser')
  }
  const check = await browser.newContext(setup)
  const auth = await accessCase(check)
  await check.close()
  if (liveOnly && (auth.authenticated !== 200 || auth.mode !== 'live')) {
    throw new Error('The authorized portal must report Live before any voice case runs')
  }
  if (run.auth && JSON.stringify(run.auth) !== JSON.stringify(auth)) {
    throw new Error('Use a new result directory when the portal capabilities or preferences change')
  }
  run.auth = auth
  delete run.finishedAt
  json(runPath, run)
  console.log(JSON.stringify({ chrome: run.chrome, auth: run.auth }))
  suite: for (const spec of cases) {
    const count = Number(process.env.VOICE_EVAL_REPEAT || spec.repeat || 1)
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Repeat count must be a positive integer')
    for (let attempt = 1; attempt <= count; attempt++) {
      const slot = spec.id + '-' + String(attempt).padStart(2, '0')
      let id = slot
      let recovery = 1
      while (existsSync(join(output, id)) && !existsSync(join(output, id, 'case.json'))) {
        id = slot + '-recovery-' + ++recovery
      }
      const dir = join(output, id)
      if (existsSync(join(dir, 'case.json'))) {
        const recorded = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'))
        if (recorded.scenario !== spec.id || JSON.stringify(recorded.required) !== JSON.stringify(spec.required)
          || recorded.inputs?.some((input, index) =>
            input.text !== spec.utterances?.[index]?.replace('|', `（停顿 ${spec.pauseMs ?? 2000}ms）`))) {
          throw new Error('Use a new result directory after changing a case: ' + id)
        }
        if (!run.cases.includes(id)) run.cases.push(id)
        console.log('SKIP ' + id + ' ' + recorded.state)
        continue
      }
      mkdirSync(dir, { mode: 0o700 })
      console.log('START ' + id)
      const context = await browser.newContext(setup)
      const record = { id, scenario: spec.id, name: spec.name, dimensions: spec.dimensions, service: spec.service,
        required: spec.required, startedAt: new Date().toISOString() }
      try {
        const result = spec.type === 'access' ? run.auth
          : spec.type === 'interface' ? await interfaceCase(context, dir)
          : await voiceCase(context, spec, dir, run.auth)
        Object.assign(record, result)
      } catch (error) {
        record.state = 'BLOCKED'
        record.reason = redact(error.message)
      } finally {
        await context.close()
      }
      record.finishedAt = new Date().toISOString()
      json(join(dir, 'case.json'), record)
      run.cases.push(id)
      json(runPath, run)
      console.log(id + ' ' + record.state + ' ' + record.reason.split('\n')[0])
      if (record.state === 'BLOCKED' && record.reason.startsWith('client_occupied')) {
        run.halted = 'client_occupied'
        break suite
      }
    }
  }
  run.finishedAt = new Date().toISOString()
  if (process.env.VOICE_EVAL_WHISPER_MODEL) {
    try {
      execFileSync(process.execPath, [fileURLToPath(new URL('./transcribe.mjs', import.meta.url)), output, '--received'],
        { stdio: ['ignore', 'inherit', 'inherit'] })
    } catch {
      run.transcription = 'failed'
      process.exitCode = 1
    }
  }
  json(runPath, run)
  execFileSync(process.execPath, [fileURLToPath(new URL('./report.mjs', import.meta.url)), output])
} catch (error) {
  console.error(redact(error.message))
  process.exitCode = 1
} finally {
  await browser.close()
}
