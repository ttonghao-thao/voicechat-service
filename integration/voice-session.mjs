import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { providerKey, validTimeZone } from './config.mjs'
import { pcmActivity } from './providers/audio.mjs'
import { sophonLiveMedia } from './providers/live.mjs'
import { calendarDate } from './tools/weather.mjs'
import { enabledToolNames, toolFailure, toolNames } from './tools/index.mjs'

const turnIdleMs = 12_000
const playbackStartToleranceMs = 150
const playbackEchoTailMs = 300
const maxNativeIds = 4096
const validId = value => typeof value === 'string' && /^[\w.:-]{1,180}$/.test(value)
const clip = (value, limit) => typeof value === 'string' ? [...value.trim()].slice(0, limit).join('') : ''
const terminal = new Set(['completed', 'failed', 'cancelled'])
const captionKey = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function matchesPlaybackPrefix(prefix, anchor, played) {
  for (let start = played.indexOf(anchor); start >= 0; start = played.indexOf(anchor, start + 1)) {
    let cursor = start + anchor.length
    let skipped = 0
    for (const letter of prefix.slice(anchor.length)) {
      const next = played.indexOf(letter, cursor)
      skipped = next < 0 ? Infinity : skipped + next - cursor
      if (skipped > 2) break
      cursor = next + letter.length
    }
    if (skipped <= 2) return true
  }
  return false
}

function removePlaybackPrefix(text, reference) {
  const played = captionKey(reference)
  if (!played) return text
  let prefix = ''
  let end = 0
  // Keep the user's next clause intact. Require a literal anchor before
  // allowing ASR to have skipped up to two characters from the playback.
  for (const clause of text.matchAll(/[^。！？.!?，,、；;：:\n]+[。！？.!?，,、；;：:\n]*/gu)) {
    prefix += captionKey(clause[0])
    const han = prefix.match(/^\p{Script=Han}{4}/u)?.[0]
    if (!han && prefix.length < 8) continue
    if (!matchesPlaybackPrefix(prefix, han || prefix.slice(0, 8), played)) break
    end = clause.index + clause[0].length
  }
  return end ? text.slice(end).trimStart() : text
}

function smallSet(map, key, value, max = 128) {
  map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value)
}

function semanticInstruction(task, transcript, history, settings) {
  const end = settings.timeZone
    ? `当前日期 ${calendarDate(new Date(), settings.timeZone)}（${settings.timeZone}）。`
    : '用户未提供时区；必要时询问。'
  return [
    `当前任务\n${task}`,
    ...(transcript && transcript !== task ? [`同一输入的参考转写\n${transcript}`] : []),
    ...(history.length ? [`本连接近期任务与回答（供指代参考）\n${JSON.stringify(history)}`] : []),
    end,
  ].join('\n\n')
}

export function voiceSessionFactory({ config, monitor, executionContexts, logger }) {
  return function createSession({ ownerId, sessionId, taskOperations, taskManager, isActive, getFrontend, emit }) {
    let settings = { ...config.defaults, locale: 'zh-CN' }
    let enabledTools = []
    let generation = null

    function record(turn, type, data = {}, key) {
      monitor.record(turn, type, data, key)
      if (['sophon.delegation.received', 'sophon.delegation.suppressed', 'voice.output.wait_elapsed', 'voice.input.playback_overlap', 'voice.input.playback_echo',
        'sophon.result.no_followup_audio'].includes(type) || (
        ['web_search', 'get_weather'].includes(data.tool)
        && ['backend.tool.restricted', 'backend.tool.completed'].includes(type)
      )) {
        logger.info(type, { ownerId, sessionId, turnId: turn.id, ...data })
      }
    }

    function newTurn(g, observation, { at = Date.now(), mono = performance.now() } = {}) {
      const turn = {
        id: randomUUID(), ownerId, sessionId, connectionGeneration: g.id,
        mode: g.mode, model: config.sophon.model, startedAt: at, startedMono: mono,
        timeZone: settings.timeZone || null, asr: 'unobserved', observation,
        behavior: 'unknown', status: 'observing', tools: new Set(),
      }
      g.turn = turn
      record(turn, 'voice.turn.observed')
      return turn
    }

    function endInput(g, turn, anchor = performance.now(), stamp = Date.now()) {
      if (turn.endedMono !== undefined) return
      turn.endedMono = anchor
      turn.endedAt = stamp
      if (turn.delegatedMono !== undefined && turn.observation === 'complete') {
        turn.delegationMs = Math.round(turn.delegatedMono - anchor)
      }
      record(turn, 'voice.input.ended', { observation: turn.observation })
      scheduleClose(g, turn)
    }

    function scheduleClose(g, turn) {
      clearTimeout(g.timers.get(turn))
      const timer = setTimeout(() => {
        g.timers.delete(turn)
        if (generation !== g || g.active?.turn === turn || turn.status !== 'observing') return
        if (turn.behavior === 'unknown' && (turn.observation === 'complete' || g.liveTurn === turn) && !turn.audioObserved) {
          if (turn.observation === 'complete') turn.behavior = 'no_response'
          record(turn, 'voice.output.wait_elapsed', {
            waitingMs: turnIdleMs, observation: turn.observation,
            inputPcmObserved: g.mode === 'live' ? g.liveTurn === turn : undefined,
          })
        }
        turn.status = 'observed'
        turn.finishedAt = Date.now()
        record(turn, 'voice.turn.closed')
      }, turnIdleMs)
      timer.unref()
      g.timers.set(turn, timer)
    }

    function publishCaption(caption, phase) {
      if (!caption.text.trim()) return
      const { turn, text } = caption
      turn.transcript = text
      turn.asr = 'observed'
      emit({ type: `transcript.${phase}`, role: 'user', content: text, turnId: turn.id })
    }

    function finishCaption(g) {
      const caption = g.caption
      if (!caption || caption.final) return
      caption.final = true
      if (caption.playback) {
        const { response, id } = caption.playback
        const cleaned = removePlaybackPrefix(caption.text, response.caption || '')
        if (cleaned !== caption.text) {
          record(caption.turn, 'voice.input.playback_echo', {
            responseId: id, removedChars: caption.text.length - cleaned.length, remainingChars: cleaned.length,
          })
          caption.text = cleaned
        }
      }
      publishCaption(caption, 'final')
      if (caption.text.trim()) record(caption.turn, 'voice.input.transcript')
    }

    function observeCaption(g, event) {
      const text = typeof event.delta === 'string' ? event.delta.slice(0, 96) : ''
      if (!text || !Number.isFinite(event.startMs) || !Number.isFinite(event.endMs)) return
      if (event.eventId && g.transcriptEvents.has(event.eventId)) return
      if (event.eventId) smallSet(g.transcriptEvents, event.eventId, true, 512)
      const prev = g.caption
      if (!prev || prev.final || event.startMs < prev.end - 30 || event.startMs - prev.end > 120) {
        finishCaption(g)
        const current = g.turn
        const turn = current && !current.transcript && !current.finishedAt ? current : newTurn(g, 'partial')
        // Sophon offsets are measured from the Live session. Use that estimate
        // to check when the input was captured, even when ASR arrives later.
        const received = performance.now()
        const started = g.readyMono + event.startMs
        const playback = [...g.playbackWindows.values()].findLast(window =>
          started >= window.started - playbackStartToleranceMs
          && started <= (window.ended ?? received) + playbackEchoTailMs)
        g.caption = { turn, text: '', end: event.endMs, received, final: false, playback }
      }
      const caption = g.caption
      caption.text = (caption.text + text).slice(0, 1600)
      caption.end = event.endMs
      caption.received = performance.now()
      if (!caption.playback) publishCaption(caption, 'delta')
      clearTimeout(g.captionTimer)
      g.captionTimer = setTimeout(() => {
        if (generation !== g) return
        finishCaption(g)
        scheduleClose(g, caption.turn)
      }, 350)
      g.captionTimer.unref()
    }

    function sendCommentary(g, entry, answer) {
      if (generation !== g || g.signal.aborted || !isActive() || getFrontend() !== g.frontend) return false
      const eventId = `commentary_${randomUUID()}`
      const wire = g.frontend.send({
        type: 'session.commentary.append', event_id: eventId, delegation_id: entry.id,
        content: clip(answer, 2600),
      })
      if (!wire) {
        record(entry.turn, 'sophon.result.send_failed', { delegationId: entry.id, taskId: entry.taskId })
        return false
      }
      entry.turn.resultSentAt = Date.now()
      entry.turn.sentMono = performance.now()
      smallSet(g.receipts, eventId, entry, 512)
      record(entry.turn, 'sophon.result.sent', { delegationId: entry.id, taskId: entry.taskId, clientEventId: eventId })
      const timer = setTimeout(() => {
        g.resultTimers.delete(entry)
        if (generation === g && g.inputSequence === entry.inputSequence && !entry.followupAudioObserved) {
          record(entry.turn, 'sophon.result.no_followup_audio', {
            delegationId: entry.id, taskId: entry.taskId,
            acknowledged: Boolean(entry.turn.resultAcknowledgedAt), waitingMs: turnIdleMs,
          })
        }
      }, turnIdleMs)
      g.resultTimers.set(entry, timer)
      timer.unref()
      return true
    }

    function onDelegation(g, event) {
      const delegation = event.delegation
      if (!validId(delegation?.id) || delegation.type !== 'delegation' || delegation.target !== 'client' || !isActive()) return
      const id = delegation.id
      if (g.delegations.has(id)) {
        const { turn, taskId } = g.delegations.get(id)
        record(turn, 'sophon.delegation.duplicate', { delegationId: id, taskId }, `dup:${id}`)
        return
      }
      if (g.delegations.size >= maxNativeIds) {
        logger.warn('sophon.delegation.capacity')
        return
      }
      const closedSearch = g.closedSearch
      if (closedSearch?.inputSequence === g.inputSequence) {
        const { turn, taskId } = closedSearch
        g.delegations.set(id, { id, turn, taskId })
        record(turn, 'sophon.delegation.suppressed', { delegationId: id, taskId, reason: 'no_new_user_input' }, `suppressed:${id}`)
        return
      }
      const caption = g.caption
      // Live has no stable input ID. A recent caption within the service offset
      // window is supplemental evidence; another input may never supply its text.
      const aligned = caption && caption.turn === g.turn && !caption.turn.delegationId
        && Math.abs(event.offsetMs - caption.end) <= 5000 && performance.now() - caption.received < 4000
      if (aligned) finishCaption(g)
      const transcript = aligned ? clip(caption.text, 1600) : ''
      const task = clip(delegation.task, 1600)
      const turn = g.turn && !g.turn.delegationId && !g.turn.finishedAt ? g.turn : newTurn(g, 'unknown')
      const entry = { id, turn, taskId: null, task, inputSequence: g.inputSequence }
      g.delegations.set(id, entry)
      turn.behavior = 'delegation'
      turn.delegationId = id
      turn.task = task
      turn.delegatedMono = performance.now()
      if (turn.endedMono !== undefined && turn.observation === 'complete') {
        turn.delegationMs = Math.round(turn.delegatedMono - turn.endedMono)
      }
      record(turn, 'sophon.delegation.received', {
        delegationId: id, offsetMs: event.offsetMs, hasTask: Boolean(task), hasAlignedCaption: Boolean(transcript),
      }, `delegation:${id}`)
      if (!task && !transcript) {
        turn.status = 'error'
        turn.errorCode = 'SOPHON_TASK_MISSING'
        sendCommentary(g, entry, '我没有听清要查询的内容，可以具体说一下吗？')
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode })
        return
      }
      if (g.active) {
        turn.status = 'error'
        turn.errorCode = 'SOPHON_TASK_BUSY'
        sendCommentary(g, entry, '我正在处理前一个查询，请稍后再说一次。')
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode })
        return
      }
      const objective = task || transcript
      const instruction = semanticInstruction(objective, transcript, g.history, settings)
      const deadline = performance.now() + config.agent.timeoutMs
      try {
        const snapshot = taskOperations.submit({
          objective: 'Sophon 语音查询',
          instruction,
          notificationPolicy: 'silent',
          submissionKey: `sophon-live:${JSON.stringify([sessionId, g.id, id])}`,
        }, { ownerId, sessionId, turnId: turn.id })
        entry.taskId = snapshot.id
        turn.taskId = snapshot.id
        if (snapshot.reused) {
          turn.status = 'observed'
          record(turn, 'sophon.delegation.duplicate', { delegationId: id, taskId: snapshot.id })
          return
        }
        g.active = entry
        executionContexts.set(entry.taskId, {
          ownerId, signal: g.signal, timeZone: settings.timeZone, locale: settings.locale, deadline, instruction,
          originalTask: objective, transcript, publicSearch: settings.publicSearch, enabledTools,
          role: { name: settings.name, instructions: settings.instructions, style: settings.style },
          markPrivate: () => { g.privateKnowledge = true },
          isPrivate: () => g.privateKnowledge,
          record(type, details) {
            if (type === 'backend.llm.started') turn.llmCalls = (turn.llmCalls || 0) + 1
            if (type === 'backend.tool.started') {
              turn.tools.add(details.tool)
              turn.toolStarted = (turn.toolStarted || 0) + 1
            }
            if (type === 'backend.tool.completed') {
              if (details.status === 'ok') turn.toolSucceeded = (turn.toolSucceeded || 0) + 1
              if (details.status === 'cancelled') turn.toolCancelled = (turn.toolCancelled || 0) + 1
              if (details.tool === 'web_search' && ['error', 'not_found'].includes(details.status)) entry.searchStopped = true
            }
            if (type === 'backend.result.ready') {
              turn.branch = details.branch
              turn.answer = details.answer
              turn.sources = details.sources
              if (entry.startedMono !== undefined) turn.backendMs = Math.round(performance.now() - entry.startedMono)
            }
            if (type === 'backend.result.failed') turn.errorCode = details.errorCode
            record(turn, type, { ...details, taskId: entry.taskId, delegationId: id })
          },
        })
        record(turn, 'backend.task.submitted', { taskId: entry.taskId, delegationId: id })
      } catch {
        turn.status = 'error'
        turn.errorCode = 'TASK_ADMISSION_FAILED'
        sendCommentary(g, entry, '这次查询没有开始，请稍后重试。')
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode })
      }
    }

    const ignoreTaskEvents = taskManager.subscribe(({ task, type }) => {
      const g = generation
      const entry = g?.active
      if (!entry || task.id !== entry.taskId || task.ownerId !== ownerId || task.sessionId !== sessionId) return
      const { turn } = entry
      if (type === 'task.running') {
        entry.startedMono = performance.now()
        record(turn, 'backend.task.started', { taskId: task.id })
      }
      if (!terminal.has(task.status) || type !== `task.${task.status}`) return
      executionContexts.delete(entry.taskId)
      g.active = null
      turn.status = { completed: 'success', failed: 'error', cancelled: 'cancelled' }[task.status]
      turn.finishedAt = Date.now()
      if (task.status === 'failed' || entry.searchStopped) g.closedSearch = entry
      record(turn, `backend.task.${task.status}`, { taskId: task.id, errorCode: turn.errorCode })
      if (task.status === 'cancelled') return
      if (task.status === 'completed') {
        g.history.push({ task: clip(entry.task || turn.transcript, 320), answer: clip(task.result, 440) })
        if (g.history.length > 4) g.history.shift()
      }
      sendCommentary(g, entry, task.status === 'completed' ? task.result : task.error || '后台查询失败，请稍后重试。')
    })

    function responseTurn(g, event) {
      const responseId = event.response?.id || event.response_id
      if (!validId(responseId)) return null
      if (event.type === 'response.created') {
        const requestId = event.response?.metadata?.qwen_audio_request_id
        const continued = g.continuations.get(requestId)
        if (continued) g.continuations.delete(requestId)
        const recentSpeech = g.mode === 'live'
          && performance.now() - (g.lastLiveOutputMono ?? g.lastVoice?.mono ?? -Infinity) < turnIdleMs
        const liveResult = g.liveResult && (recentSpeech
          || Date.now() - g.liveResult.turn.resultAcknowledgedAt < turnIdleMs) ? g.liveResult : null
        const liveTurn = liveResult?.turn || (recentSpeech ? g.liveTurn : null)
        const turn = continued || liveTurn
          || (g.turn && Date.now() - (g.turn.endedAt || g.turn.startedAt) < turnIdleMs ? g.turn : null)
        if (turn || g.mode === 'live') {
          smallSet(g.responses, responseId, { turn, liveResult, resultSpeech: Boolean(continued), voiced: false })
          if (liveTurn) event.__voiceLivePresentation = { turnId: turn.id, taskId: liveResult?.taskId || null }
        }
      }
      return g.responses.get(responseId) || null
    }

    function observeResponse(g, event) {
      const response = responseTurn(g, event)
      const id = event.response?.id || event.response_id
      const liveMedia = event[sophonLiveMedia]
      if (liveMedia) {
        logger.info('voice.output.segment_closed', {
          ownerId, sessionId, turnId: response?.turn?.id, responseId: id, status: event.response?.status, ...liveMedia,
        })
      }
      const isAudio = event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta'
      const voiced = isAudio && (event.__sophonVoiced ?? (
        (!g.firstOutputObserved || response?.voiced === false)
        && pcmActivity(event.delta, g.frontend.provider.outputSampleRate).voiced
      ))
      if (voiced && !g.firstOutputObserved) {
        g.firstOutputObserved = true
        const now = performance.now()
        logger.info('voice.output.first_non_silent', {
          ownerId, sessionId, connectionGeneration: g.id, responseId: id,
          sinceReadyMs: Math.round(now - g.readyMono),
          sinceFirstInputVoiceMs: g.firstInputVoiceMono === undefined ? undefined : Math.round(now - g.firstInputVoiceMono),
        })
      }
      if (g.mode === 'live' && response && event.type === 'response.output_audio_transcript.delta') {
        response.caption = ((response.caption || '') + event.delta).slice(-512)
      }
      if (!response?.turn) return
      const { turn } = response
      if (isAudio) {
        if (voiced && g.mode === 'live') g.lastLiveOutputMono = performance.now()
        if (!response.voiced && voiced) {
          response.voiced = true
          turn.audioObserved = true
          record(turn, 'voice.output.non_silent', {
            responseId: id, ...(g.mode === 'live' && g.lastVoice ? {
              sinceInputVoiceMs: Math.round(performance.now() - g.lastVoice.mono),
              inputEndedObserved: Boolean(turn.endedAt),
            } : {}),
          })
          if (response.liveResult && !response.liveResult.followupAudioObserved) {
            response.liveResult.followupAudioObserved = true
            clearTimeout(g.resultTimers.get(response.liveResult))
            g.resultTimers.delete(response.liveResult)
            record(turn, 'sophon.result.followup_audio_candidate', {
              delegationId: response.liveResult.id, taskId: response.liveResult.taskId, responseId: id,
            })
          }
        }
      } else if (['response.output_audio_transcript.done', 'response.audio_transcript.done'].includes(event.type)) {
        if (!turn.answer) turn.answer = clip(event.transcript, 1600)
        record(turn, 'voice.output.transcript', { responseId: id })
      } else if (event.type === 'response.done') {
        record(turn, 'voice.output.generated', {
          responseId: id, status: event.response?.status,
          ...(liveMedia ? { liveMedia } : {}),
        })
      } else if (event.type === 'response.interrupted') {
        record(turn, 'voice.output.interrupted', { responseId: id, evidence: 'provider' })
      }
    }

    function onWireSent(event) {
      const g = generation
      if (g?.mode !== 'realtime') return
      if (event.type === 'conversation.item.create' && event.item?.type === 'function_call_output') {
        const entry = g.calls.get(event.item.call_id)
        if (!entry) return
        entry.sent = true
        entry.turn.sentMono ??= performance.now()
        entry.turn.resultSentAt ??= Date.now()
        record(entry.turn, 'sophon.result.sent', { callId: entry.id, clientEventId: event.event_id })
      } else if (event.type === 'response.create' && validId(event.response?.metadata?.qwen_audio_request_id)) {
        const calls = [...g.calls.values()].filter(entry => entry.acked && !entry.continued)
        for (const entry of calls) entry.continued = true
        if (calls.length && calls.every(entry => entry.turn === calls[0].turn)) {
          smallSet(g.continuations, event.response.metadata.qwen_audio_request_id, calls[0].turn)
        }
      }
    }

    function observeRealtimeInput(g, event) {
      if (!validId(event.item_id)) return
      const known = g.items.get(event.item_id)
      if (event.type === 'input_audio_buffer.speech_started' && !known) {
        const current = g.turn
        const turn = current?.observation === 'partial' && !current.endedAt ? current : newTurn(g, 'complete')
        turn.observation = 'complete'
        smallSet(g.items, event.item_id, turn)
        record(turn, 'voice.input.started', { itemId: event.item_id })
      } else if (known && event.type === 'input_audio_buffer.speech_stopped') {
        endInput(g, known)
      } else if (known && event.type === 'conversation.item.input_audio_transcription.completed') {
        known.transcript = clip(event.transcript, 1600)
        if (known.transcript) known.asr = 'observed'
        record(known, 'voice.input.transcript', { itemId: event.item_id })
      }
    }

    function disconnected() {
      const g = generation
      generation = null
      if (!g) return
      clearTimeout(g.captionTimer)
      for (const timer of g.resultTimers.values()) clearTimeout(timer)
      for (const timer of g.timers.values()) clearTimeout(timer)
      g.controller.abort()
      if (g.active) {
        const { turn, taskId } = g.active
        executionContexts.delete(taskId)
        turn.status = 'cancelled'
        turn.finishedAt = Date.now()
        record(turn, 'backend.task.cancelled', { taskId, reason: 'disconnect' })
        void taskOperations.cancel(taskId, { ownerId }).catch(() => logger.warn('backend.cancel_failed', { taskId }))
      }
      if (g.turn) {
        if (g.turn.status === 'observing') g.turn.status = 'disconnected'
        g.turn.finishedAt ??= Date.now()
        record(g.turn, 'session.disconnected')
      }
    }

    return {
      configure(client) {
        const profile = monitor.profile(ownerId, config.defaults)
        settings = { ...profile, timeZone: validTimeZone(profile.timeZone || client.timeZone), locale: client.locale }
        enabledTools = enabledToolNames(config.tools, ownerId, settings.publicSearch)
        return providerKey(settings.mode)
      },
      assistantName: () => settings.name,
      sessionOptions() {
        const { name, instructions, style } = settings
        return { role: { name, instructions, style }, enabledTools, onWireSent }
      },
      onReady(frontend) {
        disconnected()
        const controller = new AbortController()
        generation = {
          id: frontend.connectionId, mode: frontend.provider.key === providerKey('realtime') ? 'realtime' : 'live',
          readyMono: performance.now(),
          frontend, controller, signal: controller.signal, delegations: new Map(), calls: new Map(), receipts: new Map(),
          items: new Map(), continuations: new Map(), responses: new Map(), transcriptEvents: new Map(), playbackWindows: new Map(),
          timers: new Map(), resultTimers: new Map(), history: [], voiceMs: 0, gapMs: 0, inputSequence: 0, privateKnowledge: false,
        }
      },
      onDisconnected: disconnected,
      close() { disconnected(); ignoreTaskEvents() },
      onAudio(audio, rate) {
        const g = generation
        if (!g) return
        const { voiced, durationMs } = pcmActivity(audio, rate)
        if (!durationMs) return
        if (!g.firstPcmObserved) {
          g.firstPcmObserved = true
          logger.info('voice.input.first_pcm', {
            ownerId, sessionId, connectionGeneration: g.id, sampleRate: rate,
            sinceReadyMs: Math.round(performance.now() - g.readyMono),
          })
        }
        if (voiced) {
          if (!g.voiceMs) g.voiceStart = { at: Date.now(), mono: performance.now() }
          const inputStarted = g.mode === 'live' && g.voiceMs < 120 && g.voiceMs + durationMs >= 120
          if (inputStarted) {
            g.inputSequence++
            g.liveResult = null
            g.lastLiveOutputMono = null
          }
          g.voiceMs += durationMs
          g.gapMs = 0
          g.lastVoice = { at: Date.now(), mono: performance.now() }
          if (g.firstInputVoiceMono === undefined && g.voiceMs >= 120) {
            g.firstInputVoiceMono = g.voiceStart.mono
            logger.info('voice.input.first_voice', {
              ownerId, sessionId, connectionGeneration: g.id,
              sinceReadyMs: Math.round(g.firstInputVoiceMono - g.readyMono),
            })
          }
          if (g.voiceMs >= 120 && (!g.turn || g.turn.endedAt || g.turn.finishedAt)) {
            newTurn(g, 'partial', g.voiceStart)
          }
          if (inputStarted) {
            g.liveTurn = g.turn
            if (g.livePlayback) {
              record(g.liveTurn, 'voice.input.playback_overlap', { responseId: g.livePlayback })
            }
          }
        } else if (g.voiceMs) {
          g.gapMs += durationMs
          if (g.gapMs >= 450) {
            if (g.turn?.observation === 'partial' && !g.turn.endedAt) {
              endInput(g, g.turn, g.lastVoice.mono, g.lastVoice.at)
            }
            g.voiceMs = 0
          }
        }
      },
      onProviderEvent(event) {
        const g = generation
        if (!g) return event.type.startsWith('sophon.')
        if (g.mode === 'live' && event.type === 'sophon.delegation') {
          onDelegation(g, event)
        } else if (g.mode === 'live' && event.type === 'sophon.input_transcript') {
          observeCaption(g, event)
        } else if (g.mode === 'live' && event.type === 'sophon.commentary.ack') {
          const entry = g.receipts.get(event.clientEventId)
          if (entry) {
            g.receipts.delete(event.clientEventId)
            entry.turn.resultAcknowledgedAt = Date.now()
            if (entry.inputSequence === g.inputSequence) g.liveResult = entry
            record(entry.turn, 'sophon.result.acknowledged', { delegationId: entry.id, taskId: entry.taskId, clientEventId: event.clientEventId })
          }
        } else if (g.mode === 'realtime' && event.type === 'sophon.function.ack') {
          const entry = g.calls.get(event.callId)
          if (entry?.sent && !entry.acked) {
            entry.acked = true
            entry.turn.resultAcknowledgedAt = Date.now()
            record(entry.turn, 'sophon.result.acknowledged', { callId: entry.id, eventId: event.eventId })
          }
        } else if (g.mode === 'realtime' && event.type === 'response.function_call_arguments.done') {
          const id = event.call_id || event.item?.call_id
          if (!validId(id) || g.calls.has(id) || g.calls.size >= maxNativeIds) return true
          const turn = g.responses.get(event.response_id)?.turn || g.turn || newTurn(g, 'unknown')
          const entry = { id, turn, name: event.name, responseId: event.response_id, entered: false }
          g.calls.set(id, entry)
          turn.behavior = 'function_call'
          if (toolNames.includes(event.name)) turn.tools.add(event.name)
          if (event.name === 'search_product_knowledge' && enabledTools.includes(event.name)) g.privateKnowledge = true
          record(turn, 'sophon.function.received', { callId: id, responseId: entry.responseId, tool: event.name })
        } else if (event.type.startsWith('response.')) observeResponse(g, event)
        else if (g.mode === 'realtime') observeRealtimeInput(g, event)
        if (event.type === 'error' && g.turn) {
          const turn = g.receipts.get(event.error?.event_id)?.turn || g.turn
          turn.errorCode = event.error?.code
          record(turn, 'sophon.error', { errorCode: turn.errorCode })
        }
        return event.type.startsWith('sophon.')
      },
      onPlayback(id, phase) {
        const g = generation
        const response = g?.responses.get(id)
        if (g?.mode === 'live' && response) {
          const window = g.playbackWindows.get(id)
          if (phase === 'started' && !window) {
            g.livePlayback = id
            smallSet(g.playbackWindows, id, { id, response, started: performance.now() }, 8)
          } else if (phase !== 'started' && window) {
            window.ended ??= performance.now()
            if (g.livePlayback === id) g.livePlayback = null
          }
        }
        if (!response?.voiced || !response.turn) return
        const { turn } = response
        if (phase === 'started') {
          turn.playbackStartedAt ??= Date.now()
          if (turn.observation === 'complete' && turn.endedMono !== undefined && turn.firstVoiceMs === undefined) {
            turn.firstVoiceMs = Math.round(performance.now() - turn.endedMono)
          }
          if (response.resultSpeech && turn.sentMono !== undefined) {
            turn.resultVoiceMs ??= Math.round(performance.now() - turn.sentMono)
          }
          if (['unknown', 'no_response'].includes(turn.behavior)) turn.behavior = 'direct_response'
        } else if (phase === 'completed') {
          turn.playbackCompletedAt = Date.now()
        } else {
          if (turn.behavior === 'unknown' || turn.behavior === 'direct_response') turn.behavior = 'interrupted'
        }
        record(turn, `voice.playback.${phase}`, { responseId: id, resultLinked: response.resultSpeech })
      },
      async executeRealtimeTool(name, args, context, business) {
        const g = generation
        const entry = g?.calls.get(context.callId)
        if (!entry || g.mode !== 'realtime' || entry.name !== name || entry.responseId !== context.responseId
          || entry.entered || g.signal.aborted || !isActive()) {
          return toolFailure('SOPHON_CALL_REQUIRED', '工具需要当前语音连接的原生调用。')
        }
        entry.entered = true
        const { turn } = entry
        if (!enabledTools.includes(name)) {
          turn.status = 'error'
          turn.errorCode = 'TOOL_FORBIDDEN'
          turn.finishedAt = Date.now()
          record(turn, 'backend.tool.rejected', { tool: name, callId: entry.id, errorCode: turn.errorCode })
          return toolFailure(turn.errorCode, '当前连接未启用此查询。')
        }
        const signal = AbortSignal.any([g.signal, context.signal])
        if ((turn.toolStarted || 0) >= config.agent.maxToolCalls) {
          return toolFailure('AGENT_TOOL_LIMIT', '本轮已达到工具调用上限。')
        }
        turn.toolStarted = (turn.toolStarted || 0) + 1
        const start = performance.now()
        record(turn, 'backend.tool.started', { tool: name, callId: entry.id })
        if (name === 'web_search' && settings.publicSearch && !turn.transcript && !g.privateKnowledge) {
          await delay(550, undefined, { signal }).catch(() => {})
        }
        const result = generation === g ? await business.execute(name, args, {
          ownerId, signal, timeZone: settings.timeZone, locale: settings.locale,
          transcript: turn.transcript, publicSearch: settings.publicSearch, privateKnowledge: g.privateKnowledge,
          record: (type, details) => record(turn, type, { ...details, callId: entry.id }),
        }) : toolFailure('TOOL_CANCELLED', '语音连接已结束。')
        const status = signal.aborted ? 'cancelled' : result.ok ? result.status : 'error'
        if (status === 'ok') turn.toolSucceeded = (turn.toolSucceeded || 0) + 1
        if (status === 'cancelled') turn.toolCancelled = (turn.toolCancelled || 0) + 1
        if (turn.status !== 'error') {
          turn.status = status === 'cancelled' ? 'cancelled' : result.ok ? 'success' : 'error'
          turn.errorCode = result.errorCode
        }
        turn.finishedAt = Date.now()
        if (result.sources?.length) turn.sources = result.sources.map(source => ({
          ...(source.title ? { title: source.title } : {}),
          ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
          ...(source.document_id ? { documentId: source.document_id, chunkId: source.chunk_id } : {}),
        }))
        record(turn, 'backend.tool.completed', {
          tool: name, callId: entry.id, status, errorCode: result.errorCode,
          durationMs: Math.round(performance.now() - start),
          ...(name === 'web_search' ? {
            sourceCount: result.sources.length,
            publishedAt: result.sources.map(source => source.publishedAt).filter(Boolean),
          } : {}),
        })
        return result
      },
    }
  }
}
