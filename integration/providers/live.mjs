import { randomUUID } from 'node:crypto'
import { openAiCompatibleProtocol } from 'qwen-audio-agent/realtime-provider'
import { pcmActivity } from './audio.mjs'

const playbackIdleMs = 300
const waitMarker = '<wait>'
const waitMarkerPrefix = /<(?:w(?:a(?:i(?:t)?)?)?)?$/u
export const sophonLiveMedia = Symbol('Sophon Live media')
const localEvent = Symbol('Sophon Live local event')

export function matchesLiveSession(session, rate) {
  const format = session?.audio?.format
  return typeof session?.id === 'string' && /^[\w.:-]{1,180}$/u.test(session.id)
    && format?.type === 'audio/pcm' && format.rate === rate && session.delegation?.type === 'client'
}

export function validLiveDelegationId(value) {
  return typeof value === 'string' && /^[\w.:-]{1,180}$/u.test(value)
}

export function createLiveProtocol(rate, { emit } = {}) {
  let segment = null
  let silenceMs = 0
  let hold = null
  let earlyText = ''
  let captionPrefix = ''
  let diagnosticEnabled
  let pcmSequence = 0
  let closed = false
  const outputIds = new Set()

  function captionDelta(delta) {
    // Sophon can stream its silence marker one token at a time.
    const text = (captionPrefix + delta).replaceAll(waitMarker, '')
    captionPrefix = text.match(waitMarkerPrefix)?.[0] || ''
    return captionPrefix ? text.slice(0, -captionPrefix.length) : text
  }

  function repeated(event) {
    const id = event.event_id
    if (typeof id !== 'string' || !id || id.length > 180) return false
    if (outputIds.has(id)) return true
    outputIds.add(id)
    if (outputIds.size > 1024) outputIds.delete(outputIds.values().next().value)
    return false
  }

  function finish(reason, status = 'completed') {
    if (!segment) return []
    const { id, transcript, frames, pcmMs, lowLevelMs } = segment
    segment = null
    earlyText = ''
    captionPrefix = ''
    return [
      ...(transcript && status === 'completed'
        ? [{ type: 'response.output_audio_transcript.done', response_id: id, transcript }] : []),
      {
        type: 'response.done', response: { id, status }, __voicePlayback: true,
        [sophonLiveMedia]: {
          reason, frames, pcmMs: Math.round(pcmMs), lowLevelMs: Math.round(lowLevelMs),
          silenceMs: Math.round(silenceMs), transcriptChars: transcript.length,
        },
      },
    ]
  }

  function releaseHold() {
    const { reason, discardedFrames } = hold
    hold = null
    return { type: 'sophon.playback.boundary', reason, discardedFrames, silenceMs, [localEvent]: true }
  }

  function output(delta) {
    const { voiced, nonZero, durationMs } = pcmActivity(delta, rate)
    if (!durationMs) return []
    // Sophon Live inserts zero PCM when the native playback queue is idle.
    // Energy is evidence for monitoring, independent of which samples we play.
    silenceMs = nonZero ? 0 : Math.min(playbackIdleMs, silenceMs + durationMs)
    if (hold) {
      if (nonZero) hold.discardedFrames++
      if (silenceMs >= playbackIdleMs && hold.hasNewInput) return [releaseHold()]
      return []
    }
    if (silenceMs >= playbackIdleMs) return finish('pcm_idle')
    if (!segment && !nonZero) return []
    const events = []
    if (!segment) {
      segment = { id: `sophon_${randomUUID()}`, transcript: earlyText, frames: 0, pcmMs: 0, lowLevelMs: 0 }
      earlyText = ''
      events.push({
        type: 'response.created', response: { id: segment.id }, __voicePlayback: true, __voiceAutomatic: true,
      })
      if (segment.transcript) events.push({
        type: 'response.output_audio_transcript.delta', response_id: segment.id, delta: segment.transcript,
      })
    }
    segment.frames++
    segment.pcmMs += durationMs
    if (nonZero && !voiced) segment.lowLevelMs += durationMs
    events.push({ type: 'response.output_audio.delta', response_id: segment.id, delta,
      __sophonVoiced: voiced, __sophonPcmMs: durationMs })
    return events
  }

  return {
    ...openAiCompatibleProtocol,
    connectionMessages: ({ session }) => [{ type: 'session.start', event_id: randomUUID(), session }],
    sessionUpdate: () => null,
    audioAppend: audio => ({ type: 'session.input_audio.append', audio }),
    imageAppend: () => null,
    sessionClose: () => ({ type: 'session.close' }),
    responseCreate: () => null,
    responseCancel: () => null,
    conversationItemCreate: () => null,
    resumeAfterInput() {
      if (!hold) return
      hold.hasNewInput = true
      if (silenceMs >= playbackIdleMs) emit?.(releaseHold())
    },
    outputIdle: () => !segment && (!hold || silenceMs >= playbackIdleMs),
    setDiagnosticObserver(enabled) { diagnosticEnabled = enabled },
    interruptPlayback({ stop, reason = 'client_stop' } = {}) {
      if (!stop) return null
      silenceMs = 0
      hold = { reason, hasNewInput: false, discardedFrames: 0 }
      earlyText = ''
      captionPrefix = ''
      for (const event of finish(reason, 'cancelled')) emit?.({ ...event, [localEvent]: true })
      return null
    },
    normalizeIncoming(event) {
      if (closed) return null
      switch (event.type) {
        case 'session.started':
          if (!matchesLiveSession(event.session, rate)) {
            return { type: 'error', error: { code: 'SOPHON_LIVE_SESSION_MISMATCH', message: 'Sophon Live 会话配置不匹配。' } }
          }
          return { type: 'session.updated', session: { id: event.session.id },
            __sophonLiveFormat: { sampleRate: rate, channels: 1, encoding: 'pcm_s16le', source: 'session.started' } }
        case 'session.delegation.created':
          return { type: 'sophon.delegation', eventId: event.event_id, delegation: event.delegation, offsetMs: event.offset_ms }
        case 'session.commentary.appended':
          return { type: 'sophon.commentary.ack', clientEventId: event.client_event_id, eventId: event.event_id }
        case 'session.input_transcript.delta':
          return { type: 'sophon.input_transcript', delta: event.delta, startMs: event.start_ms, endMs: event.end_ms, eventId: event.event_id }
        case 'session.output_audio.delta': {
          pcmSequence++
          const previousId = segment?.id
          const discarded = Boolean(hold)
          const duplicate = repeated(event)
          const events = duplicate ? [] : output(event.delta)
          if (diagnosticEnabled?.() && typeof event.delta === 'string') {
            const delta = events.find(item => item.type === 'response.output_audio.delta')
            events.push({ type: 'sophon.output.pcm', pcm: event.delta, sequence: pcmSequence,
              nativeEventId: validLiveDelegationId(event.event_id) ? event.event_id : undefined, duplicate, forwarded: Boolean(delta),
              responseId: delta?.response_id || previousId, discarded })
          }
          return events
        }
        case 'session.output_transcript.delta': {
          if (typeof event.delta !== 'string' || repeated(event)) return null
          const events = diagnosticEnabled?.() ? [{
            type: 'sophon.output.caption', responseId: segment?.id, delta: event.delta,
            startMs: event.start_ms, endMs: event.end_ms, discarded: Boolean(hold),
          }] : []
          if (hold) return events
          const delta = captionDelta(event.delta)
          if (!delta) return events
          if (!segment) {
            earlyText = (earlyText + delta).slice(-256)
            return events
          }
          segment.transcript = (segment.transcript + delta).slice(0, 3000)
          events.push({ type: 'response.output_audio_transcript.delta', response_id: segment.id, delta: delta.slice(0, 256) })
          return events
        }
        case 'response.done':
        case 'sophon.playback.boundary':
          return event[localEvent] ? event : null
        case 'session.closed':
          closed = true
          return finish('session_closed', 'cancelled')
        case 'error':
          return {
            type: 'error', error: { code: String(event.error?.code || 'SOPHON_LIVE_ERROR').slice(0, 80),
              event_id: event.error?.event_id, message: 'Sophon Live 返回协议错误。' },
          }
        default:
          return null
      }
    },
  }
}
