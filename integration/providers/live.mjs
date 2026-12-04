import { randomUUID } from 'node:crypto'
import { openAiCompatibleProtocol } from 'qwen-audio-agent/realtime-provider'
import { pcmActivity } from './audio.mjs'

function finishEvent(id, status) {
  return { type: 'response.done', response: { id, status }, __voicePlayback: true }
}

export function createLiveProtocol(rate, { emit } = {}) {
  let responseId = null
  let quietMs = 0
  let transcript = ''
  let discardUntilQuiet = false
  let earlyText = ''
  const outputIds = new Set()

  function repeated(event) {
    const id = event.event_id
    if (typeof id !== 'string' || !id || id.length > 180) return false
    if (outputIds.has(id)) return true
    outputIds.add(id)
    if (outputIds.size > 1024) outputIds.delete(outputIds.values().next().value)
    return false
  }

  function finish(status = 'completed') {
    if (!responseId) return []
    const id = responseId
    responseId = null
    earlyText = ''
    const text = transcript
    transcript = ''
    return [
      ...(text && status === 'completed'
        ? [{ type: 'response.output_audio_transcript.done', response_id: id, transcript: text }] : []),
      finishEvent(id, status),
    ]
  }

  function output(delta) {
    const { voiced, durationMs } = pcmActivity(delta, rate)
    if (!durationMs) return []
    quietMs = voiced ? 0 : quietMs + durationMs
    if (discardUntilQuiet) {
      if (quietMs >= 250) discardUntilQuiet = false
      return []
    }
    if (quietMs >= 300) return finish()
    if (!responseId && !voiced) return []
    const events = []
    if (!responseId) {
      responseId = `sophon_${randomUUID()}`
      transcript = earlyText
      earlyText = ''
      events.push({ type: 'response.created', response: { id: responseId }, __voicePlayback: true, __voiceAutomatic: true })
      if (transcript) events.push({ type: 'response.output_audio_transcript.delta', response_id: responseId, delta: transcript })
    }
    events.push({ type: 'response.output_audio.delta', response_id: responseId, delta, __sophonVoiced: voiced })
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
    interruptPlayback({ stop } = {}) {
      if (!stop) return null
      discardUntilQuiet = quietMs < 250
      earlyText = ''
      for (const event of finish('cancelled')) emit?.(event)
      return null
    },
    normalizeIncoming(event) {
      switch (event.type) {
        case 'session.started':
          if (!event.session?.id || (event.session.audio?.format?.rate ?? rate) !== rate
            || (event.session.delegation?.type ?? 'client') !== 'client') {
            return { type: 'error', error: { code: 'SOPHON_LIVE_SESSION_MISMATCH', message: 'Sophon Live 会话配置不匹配。' } }
          }
          return { type: 'session.updated', session: { id: event.session.id } }
        case 'session.delegation.created':
          return { type: 'sophon.delegation', eventId: event.event_id, delegation: event.delegation, offsetMs: event.offset_ms }
        case 'session.commentary.appended':
          return { type: 'sophon.commentary.ack', clientEventId: event.client_event_id, eventId: event.event_id }
        case 'session.input_transcript.delta':
          return { type: 'sophon.input_transcript', delta: event.delta, startMs: event.start_ms, endMs: event.end_ms, eventId: event.event_id }
        case 'session.output_audio.delta':
          return repeated(event) ? null : output(event.delta)
        case 'session.output_transcript.delta': {
          if (typeof event.delta !== 'string' || repeated(event) || discardUntilQuiet) return null
          if (!responseId) {
            earlyText = (earlyText + event.delta).slice(-256)
            return null
          }
          transcript = (transcript + event.delta).slice(0, 3000)
          return { type: 'response.output_audio_transcript.delta', response_id: responseId, delta: event.delta.slice(0, 256) }
        }
        case 'response.done':
          return event // Local completion on an explicit playback stop.
        case 'session.closed':
          return finish('cancelled')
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
