import { toolNames } from '../tools/index.mjs'

const conversationReceipts = new Set(['conversation.item.created', 'conversation.item.added', 'conversation.item.done'])
const relatedEvents = new Set([
  'session.created', 'session.updated', 'response.created', 'response.done',
  'response.output_audio.delta', 'response.audio.delta', 'response.output_audio.done',
  'response.output_audio_transcript.delta', 'response.output_audio_transcript.done',
  'response.audio_transcript.delta', 'response.audio_transcript.done', 'response.interrupted',
  'conversation.item.input_audio_transcription.completed', 'conversation.item.input_audio_transcription.delta',
  'input_audio_buffer.speech_started', 'input_audio_buffer.speech_stopped', 'input_audio_buffer.committed',
])

export function createRealtimeProtocol(ga) {
  let pendingOutput = false
  const seenCalls = new Set()
  return {
    ...ga,
    responseCancel: () => null, // The Sophon engine owns barge-in.
    conversationItemCreate(item) {
      return item.type === 'function_call_output' ? ga.conversationItemCreate(item) : null
    },
    responseCreate() {
      return pendingOutput ? ga.responseCreate() : null
    },
    encodeOutgoing(event) {
      if (event.type === 'conversation.item.create') pendingOutput = true
      if (event.type === 'response.create') pendingOutput = false
      return ga.encodeOutgoing(event)
    },
    normalizeIncoming(event) {
      if (conversationReceipts.has(event.type)) {
        if (event.item?.type !== 'function_call_output') return null
        return [
          // The upstream item waiter resolves on its canonical "created" event.
          { ...event, type: 'conversation.item.created' },
          { type: 'sophon.function.ack', callId: event.item.call_id, eventId: event.event_id },
        ]
      }
      if (event.type === 'response.function_call_arguments.done') {
        const id = event.call_id || event.item?.call_id
        if (typeof id !== 'string' || !/^[\w.:-]{1,180}$/.test(id) || seenCalls.has(id) || seenCalls.size >= 4096) return null
        seenCalls.add(id)
        const name = event.name || event.item?.name
        return { ...event, call_id: id, name: toolNames.includes(name) ? name : 'sophon_unsupported_tool' }
      }
      if (event.type === 'error') {
        return {
          type: 'error', error: { code: String(event.error?.code || 'SOPHON_REALTIME_ERROR').slice(0, 80),
            event_id: event.error?.event_id, message: 'Sophon Realtime 返回协议错误。' },
        }
      }
      if (relatedEvents.has(event.type)) return ga.normalizeIncoming(event)
      return null
    },
  }
}
