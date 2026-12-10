import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import { loadSophonConfig } from '../integration/config.mjs'
import { pcmActivity } from '../integration/providers/audio.mjs'
import { matchesLiveSession, validLiveDelegationId } from '../integration/providers/live.mjs'
import { realtimeTools } from '../integration/tools/index.mjs'

const [mode, file, expected, bargeFile] = process.argv.slice(2)
if (!['live', 'realtime'].includes(mode) || !file || !['direct', 'delegation', 'function'].includes(expected)
  || (expected === 'delegation' && mode !== 'live') || (expected === 'function' && mode !== 'realtime')) {
  console.error('Usage: npm run probe:sophon -- live|realtime input.pcm direct|delegation|function [barge-in.pcm]')
  process.exit(2)
}

const commentaryDelayMs = Number(process.env.SOPHON_PROBE_COMMENTARY_DELAY_MS ?? 0)
if (!Number.isSafeInteger(commentaryDelayMs) || commentaryDelayMs < 0 || commentaryDelayMs > 15_000) {
  console.error('SOPHON_PROBE_COMMENTARY_DELAY_MS must be an integer from 0 to 15000')
  process.exit(2)
}
const stats = {
  mode, expected, stage: 'configuration', events: {}, trace: [], callCount: 0, completeTasks: 0,
  receiptCount: 0, nonSilentFrames: 0, nonSilentAfterResult: 0, inputTranscript: false, commentaryDelayMs,
  startedAt: new Date().toISOString(),
}
const captureLimitMs = 45_000 + commentaryDelayMs
const timeout = AbortSignal.timeout(captureLimitMs)
const tracePath = process.env.SOPHON_PROBE_TRACE_FILE
const outputPath = process.env.SOPHON_PROBE_PCM_FILE
const commentaryPath = process.env.SOPHON_PROBE_COMMENTARY_FILE
const factsPath = process.env.SOPHON_PROBE_EXPECTED_FACTS_FILE
const wireTrace = []
const output = []
let outputBytes = 0
let receivedPcmBytes = 0
const identifiers = new Map()
const alias = value => {
  if (!value) return undefined
  if (!identifiers.has(value)) identifiers.set(value, `id${identifiers.size + 1}`)
  return identifiers.get(value)
}
let socket
let commentaryTimer

function capture(direction, event, ms, rate) {
  if (!tracePath || wireTrace.length >= 800 + Math.ceil(commentaryDelayMs / 100) * 2) return
  const row = { direction, ms, type: event.type, fields: Object.keys(event), event_id: alias(event.event_id) }
  for (const key of ['start_ms', 'end_ms', 'offset_ms']) if (Number.isFinite(event[key])) row[key] = event[key]
  if (event.client_event_id) row.client_event_id = alias(event.client_event_id)
  if (['session.output_audio.delta', 'session.input_audio.append', 'response.output_audio.delta', 'response.audio.delta'].includes(event.type)) {
    row.pcm = pcmActivity(event.delta || event.audio, rate)
    if (direction === 'in') row.pcmByteOffset = receivedPcmBytes
  }
  if (['session.input_transcript.delta', 'session.output_transcript.delta'].includes(event.type)) row.delta = event.delta
  if (event.type === 'session.started') {
    row.session = { id: alias(event.session?.id), model: event.session?.model, audio: { format: event.session?.audio?.format },
      delegation: { type: event.session?.delegation?.type } }
  }
  if (event.type === 'session.delegation.created') {
    const { id, type, target, task } = event.delegation || {}
    row.delegation = { id: alias(id), type, target, task }
  }
  if (event.type === 'session.commentary.append') row.delegation_id = alias(event.delegation_id)
  if (event.type === 'error') row.error = { code: event.error?.code }
  wireTrace.push(row)
}

try {
  if (tracePath && outputPath && tracePath === outputPath) throw new Error('Trace and PCM files must differ')
  if ([tracePath, outputPath].some(path => path && existsSync(path))) throw new Error('Use new probe evidence files')
  const config = loadSophonConfig()
  const live = mode === 'live'
  const rate = live ? config.liveSampleRate : 24000
  stats.sampleRate = rate
  const fixedCommentary = commentaryPath ? (await readFile(commentaryPath, 'utf8')).trim() : null
  if (commentaryPath && (expected !== 'delegation' || !fixedCommentary || [...fixedCommentary].length > 2600)) {
    throw new Error('A fixed commentary file requires Live delegation and 1–2600 characters')
  }
  if (commentaryDelayMs && !fixedCommentary) throw new Error('A commentary delay requires a fixed Live commentary file')
  if (factsPath) {
    if (!fixedCommentary || !tracePath || !outputPath) throw new Error('Fixed fact review requires commentary, trace and PCM files')
    const facts = JSON.parse(await readFile(factsPath, 'utf8'))
    if (!Array.isArray(facts) || !facts.length || !facts.every(fact => typeof fact === 'string' && fact.trim())) {
      throw new Error('Expected facts must be a non-empty JSON array of strings')
    }
    stats.contentReview = { status: 'INSUFFICIENT_EVIDENCE', expectedFacts: facts, source: 'fixed_test_commentary' }
  }
  const input = await readFile(file)
  const barge = bargeFile ? await readFile(bargeFile) : null
  if (input.length < rate / 5 || input.length > rate * 2 * 15 || input.length % 2
    || (barge && (barge.length < rate / 5 || barge.length > rate * 2 * 5 || barge.length % 2))) {
    throw new Error('PCM must be mono PCM16 with a 0.1–15 second first segment and optional 0.1–5 second second segment')
  }
  stats.input = { bytes: input.length, sha256: createHash('sha256').update(input).digest('hex') }
  if (fixedCommentary) stats.commentarySha256 = createHash('sha256').update(fixedCommentary).digest('hex')
  const url = new URL(live ? config.liveUrl : config.realtimeUrl)
  if (!live) url.searchParams.set('model', config.model)
  const key = live ? config.liveKey : config.realtimeKey
  stats.stage = 'upgrade'
  socket = new WebSocket(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, handshakeTimeout: 8000 })
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const send = value => {
    capture('out', value, elapsed(), rate)
    socket.send(JSON.stringify(value))
  }
  const ready = Promise.withResolvers()
  const callIds = new Map()
  const receipts = new Map()
  const pendingResponses = new Set()
  let sent = false
  let commentaryScheduled = false
  const addTrace = (type, fields = {}) => {
    if (stats.trace.length < 250) stats.trace.push({ type, ms: elapsed(), ...fields })
  }
  socket.on('error', error => {
    const status = error.message.match(/Unexpected server response: (\d{3})/u)?.[1]
    if (status) stats.httpStatus = Number(status)
  })
  socket.on('message', raw => {
    let event
    try { event = JSON.parse(raw.toString()) } catch { return }
    capture('in', event, elapsed(), rate)
    const type = event.type
    stats.events[type] = (stats.events[type] || 0) + 1
    if (type === 'session.started' && live) {
      stats.negotiatedPcm = matchesLiveSession(event.session, rate)
      ready.resolve(stats.negotiatedPcm)
    } else if (type === 'session.updated' && !live) ready.resolve(true)
    if (type === 'error') {
      addTrace(type, { code: String(event.error?.code || 'UNKNOWN').slice(0, 80) })
      if (stats.stage === 'session') ready.resolve(false)
    } else if (type === 'session.delegation.created') {
      const delegation = event.delegation
      if (!validLiveDelegationId(delegation?.id) || delegation.type !== 'delegation'
        || delegation.target !== 'client' || callIds.has(delegation.id)) return
      const seq = ++stats.callCount
      const hasTask = Boolean(delegation.task?.trim())
      if (hasTask) stats.completeTasks++
      callIds.set(delegation.id, seq)
      addTrace(type, { seq, target: delegation.target, hasTask })
      if (expected === 'delegation' && (!fixedCommentary || !commentaryScheduled)) {
        commentaryScheduled = true
        const submitCommentary = () => {
          if (timeout.aborted || socket.readyState !== WebSocket.OPEN) return
          const id = 'probe_' + randomUUID()
          receipts.set(id, { seq, sentMs: elapsed() })
          stats.pcmOffsetAtSend ??= receivedPcmBytes
          if (stats.contentReview) stats.contentReview.pcmOffsetAtSend = receivedPcmBytes
          send({ type: 'session.commentary.append', event_id: id, delegation_id: delegation.id,
            content: hasTask ? fixedCommentary || '这是一条协议测试结果，查询结果是晴天。' : '没有收到完整查询任务，请重新说明。' })
          addTrace('session.commentary.append', { seq })
          sent = true
        }
        if (commentaryDelayMs) commentaryTimer = setTimeout(submitCommentary, commentaryDelayMs)
        else submitCommentary()
      }
    } else if (type === 'session.commentary.appended' && receipts.has(event.client_event_id)) {
      const { seq, sentMs } = receipts.get(event.client_event_id)
      receipts.delete(event.client_event_id)
      stats.receiptCount++
      stats.pcmOffsetAtAck ??= receivedPcmBytes
      if (stats.contentReview) stats.contentReview.pcmOffsetAtAck = receivedPcmBytes
      addTrace(type, { seq, correlated: true, sinceSendMs: elapsed() - sentMs })
    } else if (type === 'response.function_call_arguments.done' && event.call_id && !callIds.has(event.call_id)) {
      const seq = ++stats.callCount
      callIds.set(event.call_id, seq)
      const hasArguments = typeof event.arguments === 'string' && Boolean(event.arguments.trim())
      if (hasArguments) stats.completeTasks++
      addTrace(type, { seq, name: realtimeTools.some(tool => tool.name === event.name) ? event.name : 'unknown', hasArguments })
      if (expected === 'function') {
        pendingResponses.add(event.response_id)
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', id: `fco_probe_${seq}`,
          call_id: event.call_id, output: '{"status":"ok","condition":"晴","test":true}' } })
        addTrace('conversation.item.create', { seq })
      }
    } else if (type === 'response.done' && pendingResponses.delete(event.response?.id)) {
      send({ type: 'response.create' })
      addTrace('response.create')
      sent = true
    } else if (type === 'conversation.item.created' && event.item?.type === 'function_call_output'
      && callIds.has(event.item.call_id) && !receipts.has(event.item.call_id)) {
      stats.receiptCount++
      receipts.set(event.item.call_id, {})
      addTrace(type, { correlated: true })
    } else if (type === 'session.input_transcript.delta' || type === 'conversation.item.input_audio_transcription.completed') {
      stats.inputTranscript = true
    } else if (['session.output_audio.delta', 'response.output_audio.delta', 'response.audio.delta'].includes(type)) {
      if (typeof event.delta === 'string') {
        const pcm = Buffer.from(event.delta, 'base64')
        if (outputPath && outputBytes + pcm.length <= rate * 2 * captureLimitMs / 1000) {
          output.push(pcm)
          outputBytes += pcm.length
        }
        receivedPcmBytes += pcm.length
      }
      if (pcmActivity(event.delta, rate).voiced) {
        stats.nonSilentFrames++
        if (sent) {
          stats.nonSilentAfterResult++
          stats.firstVoicedAfterSendMs ??= elapsed()
        }
        if (stats.receiptCount) stats.firstVoicedAfterAckMs ??= elapsed()
      }
    } else if (['session.closed', 'input_audio_buffer.speech_started', 'input_audio_buffer.speech_stopped', 'response.interrupted'].includes(type)) {
      addTrace(type)
    }
  })
  try {
    await once(socket, 'open', { signal: timeout })
  } catch (error) {
    stats.error = error.code || error.name
    throw error
  }
  stats.stage = 'session'
  const fmt = { type: 'audio/pcm', rate }
  const instructions = '你是语音助手。普通问题直接答；天气和外部实时查询使用已提供的查询能力。'
  const voice = config.voice ? { voice: config.voice } : {}
  if (live) {
    send({ type: 'session.start', session: { model: config.model, instructions, delegation: { type: 'client' },
      audio: { format: fmt, output: voice }, store: false } })
  } else {
    send({ type: 'session.update', session: { type: 'realtime', instructions, tools: realtimeTools, tool_choice: 'auto',
      audio: { input: { format: fmt }, output: { format: fmt, ...voice } }, output_modalities: ['audio'] } })
  }
  const sessionDeadline = delay(12000, false, { signal: timeout, ref: false })
  if (await Promise.race([ready.promise, sessionDeadline]) !== true) throw new Error('session not confirmed')
  stats.stage = 'audio'
  const stream = async buffer => {
    const bytes = rate / 5
    for (let offset = 0; offset < buffer.length; offset += bytes) {
      send({ type: live ? 'session.input_audio.append' : 'input_audio_buffer.append',
        audio: buffer.subarray(offset, offset + bytes).toString('base64') })
      await delay(100, undefined, { signal: timeout })
    }
  }
  await stream(input)
  if (barge) {
    await stream(Buffer.alloc(rate * 2))
    addTrace('probe.barge_audio')
    await stream(barge)
  }
  await stream(Buffer.alloc(rate * 2 * (10 + Math.ceil(commentaryDelayMs / 1000))))
  if (stats.contentReview && sent) await stream(Buffer.alloc(rate * 2 * 10))
  if (live) {
    send({ type: 'session.close' })
    await Promise.race([once(socket, 'close'), delay(1500)])
  }
  stats.stage = 'completed'
  const matchedDelegation = stats.completeTasks > 0 && stats.receiptCount > 0
  stats.protocolPassed = expected === 'delegation' ? matchedDelegation
    : expected === 'direct' ? stats.callCount === 0 && stats.nonSilentFrames > 0
      : matchedDelegation && stats.nonSilentAfterResult > 0
  if (!stats.protocolPassed || !(expected === 'direct' ? stats.nonSilentFrames : stats.nonSilentAfterResult)) process.exitCode = 1
} catch (error) {
  stats.error ??= error.code || error.name
  process.exitCode = 1
} finally {
  clearTimeout(commentaryTimer)
  socket?.close()
  stats.receivedPcmBytes = receivedPcmBytes
  stats.finishedAt = new Date().toISOString()
  if (socket && outputPath) {
    await writeFile(outputPath, Buffer.concat(output), { mode: 0o600, flag: 'wx' })
    stats.capturedPcmBytes = outputBytes
  }
  if (socket && tracePath) {
    await writeFile(tracePath, JSON.stringify({ mode, expected, events: wireTrace }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  }
  console.log(JSON.stringify(stats, null, 2))
}
