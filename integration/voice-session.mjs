import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { effectiveVoiceMode, providerKey, validTimeZone } from './config.mjs'
import { pcmActivity } from './providers/audio.mjs'
import { sophonLiveMedia, validLiveDelegationId } from './providers/live.mjs'
import { matchesCurrentWeatherCaption } from './providers/weather-caption.mjs'
import { calendarDaysIn, systemClock } from './time.mjs'
import { enabledToolNames, toolDefinitions, toolFailure, toolNames } from './tools/index.mjs'

const turnIdleMs = 12_000
const playbackStartToleranceMs = 150
const playbackEchoTailMs = 300
const captionSettleMs = 350
const captionRestartArrivalMs = 150
const inputQuietMs = 450
const deliveryPollMs = 100
const maxPendingResults = 8
const maxNativeIds = 4096
const validId = value => typeof value === 'string' && /^[\w.:-]{1,180}$/.test(value)
const clip = (value, limit) => typeof value === 'string' ? [...value.trim()].slice(0, limit).join('') : ''
const terminal = new Set(['completed', 'failed', 'cancelled'])
const businessFailure = new Set(['unauthorized', 'unsupported', 'error', 'timeout'])
const captionKey = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const resultCaptionKey = text => text.normalize('NFKC').toLowerCase()
  .replace(/[\s。！？、；，…“”‘’《》]|[.!?,;:](?!\d)/gu, '')

function matchesNewsCaption(news, caption) {
  if (!news) return false
  const newsKey = text => resultCaptionKey(text).replace(/["'「」『』]/gu, '')
  const normalized = newsKey(caption)
  const title = newsKey(news.title)
  const start = normalized.indexOf(title)
  if (start < 0) return false
  const attribution = normalized.slice(Math.max(0, start - 100), start)
  const days = [...attribution.matchAll(/今天|今日|昨天|昨日|前天|明天|明日/gu)]
    .map(([day]) => ({ 今日: '今天', 昨日: '昨天' })[day] || day)
  return attribution.includes(newsKey(news.publisher)) && days.length > 0
    && days.every(day => day === news.spokenDay)
    && !/(?:并非|不是)(?:今天|今日|昨天|昨日|前天)|\d{4}(?:年|-)/u.test(attribution)
}
const sentenceEnd = /[。！？.!?]\s*$/u
const terminalMessage = new Set(['completed', 'interrupted', 'failed'])
const observingDelivery = new Set(['sent', 'acknowledged', 'audio_observed'])
const closedDelivery = new Set(['playback_completed', 'delivery_failed', 'forbidden'])
const playbackPhaseOrder = { received: 1, queued: 2, started: 3, completed: 4, interrupted: 4 }
const stopSpeech = /^(?:(?:请|先|麻烦你)?(?:停(?:一下|下|止(?:播报|播放)?)?|别(?:再)?说了|不要(?:再)?说了)|(?:please)?stop(?:please)?)$/iu
const acknowledgement = /^(?:嗯|哦|啊|对的?|是的|好的?|明白|等一下|等一等|等等|yeah|yes|okay|ok|mhm|wait|holdon)+$/iu
const dateCorrection = /^(?:[\p{Script=Han}\d ，,、-]{1,32})$/u
const locationReply = /^(?:(?:查|是|就查|改查|换成|城市是)\s*)?[\p{Script=Han}]{2,12}$|^(?:(?:in|for|check|switch to)\s+)?[\p{Script=Latin}][\p{Script=Latin} .'-]{1,30}$/iu
const weatherWords = /天气|预报|气温|\b(?:weather|forecast|temperature)\b/iu
const infoEvents = new Set([
  'voice.input.playback_overlap', 'voice.input.playback_echo', 'voice.input.ended', 'voice.output.wait_elapsed',
  'voice.output.non_silent', 'voice.playback.started', 'voice.playback.completed', 'voice.playback.interrupted',
  'sophon.delegation.received', 'sophon.delegation.suppressed', 'sophon.function.received',
  'sophon.result.sent', 'sophon.result.acknowledged', 'sophon.result.no_followup_audio', 'sophon.error',
  'backend.decision', 'backend.route.transition', 'backend.result.ready', 'backend.result.failed', 'backend.tool.restricted',
  'backend.tool.completed', 'backend.tool.rejected', 'backend.task.started', 'backend.task.completed',
  'backend.task.failed', 'backend.task.cancelled', 'backend.task.rejected', 'backend.delivery.forbidden', 'backend.delivery.failed',
])

function interactionIntent(text) {
  const key = captionKey(text)
  if (/^(?:请|先|那就)?(?:别查了|不用查了|不用了|不查了|取消(?:刚才|之前|当前|这个)?(?:的)?(?:查询|任务)|cancel(?:the)?(?:search|query|task)|stopsearching)$/iu.test(key)) return 'cancel'
  if (/^(?:请|那)?(?:继续(?:说|查|刚才的查询|刚才的任务)?|(?:刚才|之前|前面)(?:的)?(?:查询)?结果(?:呢|是什么)?|(?:请)?说一下刚才的结果|continue|resume|whats?theresult)$/iu.test(key)) return 'resume'
  if (/^(?:请|先|帮我)?(?:改查|换查|改为查询|改成查询).+/u.test(text)
    || /(?:不查|不要查|别查|取消查询)[^。！？]{1,80}(?:了[，,\s]*查|[，,\s]+查|改查|改为|换成|换查)|不对[，,\s]*(?:请)?(?:改)?查|\b(?:instead of|rather than)\b.*\b(?:search|weather)\b/iu.test(text)) return 'replace'
  return ''
}

function joinText(left, right, { contiguous = false } = {}) {
  if (!left) return right.replace(/^\s*[。！？、，；]+/u, '')
  if (sentenceEnd.test(left)) right = right.replace(/^\s*。+/u, '')
  const space = !contiguous && /[a-z\d]$/iu.test(left) && /^[a-z\d]/iu.test(right) ? ' ' : ''
  return left + space + right
}

// A second assistant response in the same turn can repeat the first one
// verbatim. Keep one copy instead of rendering the same sentence twice.
function appendAssistantText(left, right) {
  const base = String(left || '')
  const text = String(right || '')
  if (!base) return text
  if (!text) return base
  const key = value => resultCaptionKey(value).replace(/[\s。！？!?，,、；;：:]+/gu, '')
  const before = key(base)
  const after = key(text)
  if (before && after) {
    if (before === after || before.endsWith(after)) return base
    if (after.startsWith(before)) return text
  }
  return joinText(base, text, { contiguous: true })
}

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

function semanticInstruction(task, transcript, history) {
  return [
    `当前任务\n${task}`,
    ...(transcript && transcript !== task ? [`同一输入的参考转写\n${transcript}`] : []),
    ...(history.length ? [`本连接近期任务与回答（供指代参考）\n${JSON.stringify(history)}\n后台结果与已生成字幕可能尚未播出。仅凭播放回执无法确定用户听到了哪些文字。遇到追问时补充用户可能没听到的内容。`] : []),
  ].join('\n\n')
}

function playbackEvidence(response) {
  return {
    status: response.invalidated ? 'interrupted' : response.playbackPhase || 'unconfirmed',
    receivedPcmMs: Math.round(response.receivedPcmMs || 0),
    renderedPcmMs: response.renderedPcmMs ?? null,
    textAlignment: 'unknown',
  }
}

export function voiceSessionFactory({ config, monitor, executionContexts, logger, clock = systemClock, observeSophon, toolConfigured }) {
  return function createSession({ ownerId, sessionId, taskOperations, taskManager, isActive, getFrontend, emit, recordMessage }) {
    let settings = { ...config.defaults, locale: 'zh-CN' }
    let enabledTools = []
    let generation = null
    let readyCount = 0
    const nativeSessions = new WeakMap()

    function record(turn, type, data = {}, key) {
      monitor.record(turn, type, data, key)
      if (type === 'voice.message.updated') return
      // Conversation and evidence bodies are available only through the
      // existing access-controlled monitor policy, never through log levels.
      const { task, transcript, answer, sources, ...metadata } = data
      logger[infoEvents.has(type) ? 'info' : 'debug'](type, {
        ownerId, sessionId, turnId: turn.id, connectionGeneration: turn.connectionGeneration,
        nativeSessionId: turn.nativeSessionId, delegationId: turn.delegationId, taskId: turn.taskId, ...metadata,
        ...(typeof answer === 'string' ? { answerChars: answer.length } : {}),
        ...(Array.isArray(sources) ? { sourceCount: sources.length } : {}),
      })
    }

    const diagnosticEnabled = () => monitor.diagnosticEnabled?.(ownerId, sessionId)
    function capture(turn, point, details, links) {
      monitor.captureDiagnostic(turn, point, details, {
        sessionId, turnId: turn.id, connectionGeneration: turn.connectionGeneration,
        nativeSessionId: turn.nativeSessionId, delegationId: turn.delegationId, taskId: turn.taskId, ...links,
      })
    }

    function flushNativePcm(g) {
      const batch = g.nativePcm
      g.nativePcm = null
      if (batch) capture(batch.turn, 'native_pcm', { sampleRate: g.frontend.provider.outputSampleRate, frames: batch.frames },
        { responseId: batch.responseId, messageId: batch.messageId })
    }

    function captureNativePcm(g, event) {
      const response = g.responses.get(event.responseId)
      const turn = response?.turn || g.turn
      if (!turn) return
      if (g.nativePcm && (g.nativePcm.turn !== turn || g.nativePcm.responseId !== event.responseId)) flushNativePcm(g)
      g.nativePcm ??= { turn, responseId: event.responseId, messageId: response?.message?.messageId, frames: [] }
      g.nativePcm.frames.push({ at: Date.now(), sinceReadyMs: Math.round(performance.now() - g.readyMono),
        pcm: event.pcm, sequence: event.sequence, nativeEventId: event.nativeEventId,
        forwarded: event.forwarded, discarded: event.discarded, duplicate: event.duplicate })
      if (g.nativePcm.frames.length >= 10) flushNativePcm(g)
    }

    function newTurn(g, observation, { at = clock.now().valueOf(), mono = performance.now() } = {}) {
      if (g.mode === 'live' && g.turn && !turnHasOutstandingDelivery(g, g.turn)
        && g.frontend.protocol?.outputIdle?.() && !browserPlaying(g)) {
        finishAnswer(g, g.turn)
      }
      const turn = {
        id: randomUUID(), ownerId, sessionId, connectionGeneration: g.id, nativeSessionId: g.nativeSessionId,
        mode: g.mode, model: config.sophon.model, startedAt: at, startedMono: mono,
        timeZone: settings.timeZone || null, timeZoneSource: settings.timeZoneSource, asr: 'unobserved', observation,
        behavior: 'unknown', status: 'observing', tools: new Set(),
      }
      g.turn = turn
      record(turn, 'voice.turn.observed', { requestReceivedAtUtc: new Date(at).toISOString(), timeZoneSource: turn.timeZoneSource })
      return turn
    }

    function endInput(g, turn, anchor = performance.now(), stamp = clock.now().valueOf()) {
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
        if (generation !== g || turnHasOutstandingDelivery(g, turn) || browserPlaying(g, turn)
          || [...g.responses.values()].some(response => response.turn === turn && response.message && !response.outputClosed)) return
        if (g.caption?.turn === turn) finishCaption(g, { seal: true })
        finishAnswer(g, turn)
        if (turn.status !== 'observing') return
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

    function turnHasOutstandingDelivery(g, turn) {
      return g.active?.turn === turn || [...g.deliveries.values(), ...g.resultTimers.keys()].some(entry => entry.turn === turn)
    }

    function newMessage(turn, role, createdAt) {
      return { messageId: `live_${randomUUID()}`, turnId: turn.id, role, content: '', revision: 0, createdAt }
    }

    function publishMessage(g, turn, message, { content, status, pending = false, reason, ...links }) {
      if (!content?.trim() || terminalMessage.has(message.status)) return
      if (message.content === content && message.status === status && message.pending === pending
        && Object.entries(links).every(([key, value]) => message[key] === value)) return
      Object.assign(message, links, { content, status, pending, revision: message.revision + 1, updatedAt: clock.now().valueOf() })
      const snapshot = { ...message, sessionId, connectionGeneration: g.id, eventSequence: ++g.messageSequence }
      emit({ type: 'voice.message', ...snapshot })
      if (terminalMessage.has(status)) recordMessage?.(snapshot)
      record(turn, 'voice.message.updated', { messageId: message.messageId, role: message.role,
        revision: message.revision, eventSequence: snapshot.eventSequence, status, reason, responseId: message.responseId,
        delegationId: message.delegationId, taskId: message.taskId })
    }

    function finishAnswer(g, turn, status = 'completed') {
      const message = g.assistantMessages.get(turn.id)
      if (message) publishMessage(g, turn, message, { content: message.content, status, reason: 'turn_boundary' })
    }

    function publishCaption(g, caption, phase) {
      if (!caption.text.trim()) return
      const { turn, text, message } = caption
      turn.transcript = text
      turn.asr = 'observed'
      if (!g.asrObserved) {
        g.asrObserved = true
        logger.debug('sophon.session.asr_observed', { ownerId, sessionId, connectionGeneration: g.id })
      }
      if (acknowledgement.test(captionKey(text))) return
      publishMessage(g, turn, message, { content: text, status: caption.sealed ? 'completed' : 'streaming',
        pending: phase === 'delta', reason: caption.reason })
      if (caption.lastLegacy?.phase !== phase || caption.lastLegacy?.text !== text) {
        emit({ type: `transcript.${phase}`, role: 'user', content: text, turnId: turn.id, messageId: message.messageId })
        caption.lastLegacy = { phase, text }
      }
    }

    function finishCaption(g, { seal = false } = {}) {
      const caption = g.caption
      if (!caption || caption.sealed || (caption.final && !seal)) return
      caption.sealed = seal
      caption.final = true
      if (seal) g.captionWatermark = Math.max(g.captionWatermark, caption.maxEnd)
      caption.text = caption.raw
      if (caption.playback) {
        const { response, id } = caption.playback
        const cleaned = removePlaybackPrefix(caption.text, response.caption || '')
        if (cleaned !== caption.text) {
          caption.echoRemovedChars = caption.text.length - cleaned.length
          caption.echoOnly = !cleaned.trim()
          record(caption.turn, 'voice.input.playback_echo', {
            responseId: id, removedChars: caption.echoRemovedChars, remainingChars: cleaned.length,
            fullyRemoved: caption.echoOnly,
          })
          caption.text = cleaned
        }
      }
      publishCaption(g, caption, 'final')
      if (diagnosticEnabled() && caption.raw.trim()) capture(caption.turn, 'input_transcript',
        { raw: caption.raw, aligned: caption.text }, { messageId: caption.message.messageId })
      if (caption.text.trim()) record(caption.turn, 'voice.input.transcript')
      if (generation === g && !caption.commandHandled && caption.turn === g.turn && caption.inputSequence === g.inputSequence) {
        const key = captionKey(caption.text)
        const intent = interactionIntent(caption.text)
        if (key && (intent || stopSpeech.test(key)) && caption.playback
          && captionKey(caption.playback.response.caption || '').includes(key)) {
          record(caption.turn, 'voice.input.control_ambiguous', { responseId: caption.playback.id })
          return
        }
        if (stopSpeech.test(key)) {
          caption.commandHandled = true
          pauseForPlaybackStop(g, 'spoken_stop')
        } else if (intent) {
          caption.commandHandled = true
          handleInteraction(g, intent)
        } else if (key && !acknowledgement.test(key)) {
          // Only clear an older result on a confirmed new question. Acoustic
          // activity and detached transcript fragments can be a continuation.
          advanceTopic(g, caption.turn, /[？?]\s*$/u.test(caption.text))
        }
      }
    }

    function advanceInput(g) {
      g.inputSequence++
    }

    function advanceTopic(g, turn, confirmed = false) {
      g.semanticTurn = turn
      if (!confirmed) return
      const older = entry => entry && entry.turn !== turn && entry.inputSequence < g.inputSequence
      for (const entry of [...g.deliveries.values(), ...g.resultTimers.keys()]) {
        if (older(entry)) {
          forbidResult(g, entry, 'new_confirmed_turn')
          clearLivePlayback(g, 'new_confirmed_turn', entry.turn)
        }
      }
      if (older(g.replacement)) {
        forbidResult(g, g.replacement, 'new_confirmed_turn')
        g.replacement = null
      }
      if (older(g.active)) cancelEntry(g, g.active, 'new_confirmed_turn')
      if (g.liveResult?.turn !== turn) g.liveResult = null
    }

    function rejoinCaptionTurn(g, caption, end, gap) {
      const acousticTurn = g.liveTurn
      if (!acousticTurn || acousticTurn !== g.turn || acousticTurn === caption.turn
        || acousticTurn.delegationId || acousticTurn.transcript
        || g.readyMono + end < acousticTurn.startedMono - playbackStartToleranceMs) return
      const [match, additional] = [...g.responses].filter(([, item]) => item.turn === acousticTurn)
      const response = match?.[1]
      // The provider can start audio just before releasing ASR for its input.
      // Only move the presentation while no assistant text or task link exists.
      if (additional || (response && (caption.turn.delegationId || response.message.revision || response.liveResult || response.invalidated
        || response.outputClosed || response.playbackEnded || response.playbackPhase === 'started'))) return
      if (response) {
        const previous = g.assistantMessages.get(caption.turn.id)
        if (previous && !terminalMessage.has(previous.status)) {
          response.message = previous
          response.baseContent = previous.content
        } else {
          response.message.turnId = caption.turn.id
          smallSet(g.assistantMessages, caption.turn.id, response.message)
        }
        response.turn = caption.turn
        if (response.voiced) caption.turn.audioObserved = true
        g.assistantMessages.delete(acousticTurn.id)
      }
      acousticTurn.status = 'observed'
      acousticTurn.finishedAt = clock.now().valueOf()
      record(acousticTurn, 'voice.input.caption_merged', { displayTurnId: caption.turn.id, gapMs: gap, responseId: match?.[0] })
      g.turn = g.liveTurn = caption.turn
      caption.inputSequence = g.inputSequence
      if (!caption.turn.delegationId) {
        caption.turn.endedMono = acousticTurn.endedMono
        caption.turn.endedAt = acousticTurn.endedAt
      }
      clearTimeout(g.timers.get(caption.turn))
      g.timers.delete(caption.turn)
    }

    function observeCaption(g, event) {
      const text = typeof event.delta === 'string' ? event.delta.slice(0, 96) : ''
      if (!text || !Number.isFinite(event.startMs) || !Number.isFinite(event.endMs)
        || event.startMs < 0 || event.endMs <= event.startMs) return
      if (event.eventId && g.transcriptEvents.has(event.eventId)) return
      if (event.eventId) smallSet(g.transcriptEvents, event.eventId, true, 512)
      const prev = g.caption
      const start = event.startMs
      const end = event.endMs
      const now = performance.now()
      const rangeKey = JSON.stringify([start, end, text])
      if (g.transcriptRanges.has(rangeKey)) return
      smallSet(g.transcriptRanges, rangeKey, true, 512)
      const gap = prev ? start - prev.end : 0
      const arrivalGap = prev ? now - prev.received : 0
      const questionEnded = /[？?]\s*$/u.test(prev?.text || '')
      const newAcousticInput = prev && prev.inputSequence !== g.inputSequence
      const separated = gap > 120
      // Native offsets can restart between recognition bursts. Inside one
      // burst, preserve timestamp ordering and its explicit question breaks.
      const separateEarlierRange = prev && end <= prev.start && arrivalGap >= captionRestartArrivalMs
      const restart = prev?.parts.length && start < prev.end
        && (arrivalGap >= captionSettleMs || separateEarlierRange)
      const nextInOrder = gap >= 0 && (arrivalGap < captionRestartArrivalMs || separated || newAcousticInput)
      const nextQuestion = questionEnded && /^[\p{L}\p{N}]/u.test(text)
        && (nextInOrder || (!prev.sealed && separateEarlierRange))
      const nextAfterStop = prev && prev.inputSequence <= (g.pausedAtSequence ?? -1)
        && g.inputSequence > g.pausedAtSequence && arrivalGap >= captionSettleMs
        && g.readyMono + end >= (g.voiceStart?.mono ?? Infinity) - playbackStartToleranceMs
      const newAcousticSentence = prev && (prev.sealed || newAcousticInput) && separated
        && (sentenceEnd.test(prev.text) || prev.turn.audioObserved)
      const independent = nextQuestion || nextAfterStop || newAcousticSentence
      const continuationGap = prev && !prev.sealed && !independent && !prev.turn.delegationId
        && !prev.turn.audioObserved && !sentenceEnd.test(prev.text) && gap <= 2000
      const resetWatermark = restart && (nextQuestion || nextAfterStop)
      if (start < g.captionWatermark && !resetWatermark) {
        if (prev) record(prev.turn, 'voice.input.fragment_ignored', { startMs: start, endMs: end, reason: 'sealed_range' })
        return
      }
      if (!prev || prev.sealed || (gap > config.live.captionMergeMs && !continuationGap) || independent) {
        const reason = !prev ? 'first_caption' : prev.sealed || independent ? 'input_boundary' : 'caption_gap'
        finishCaption(g, { seal: true })
        if (resetWatermark) g.captionWatermark = start
        const current = g.turn
        const capturedAt = Math.min(clock.now().valueOf(), g.readyAt + start)
        const turn = current && current !== prev?.turn && !current.transcript && !current.finishedAt
          ? current : newTurn(g, 'partial', { at: capturedAt })
        if (prev && independent && prev.inputSequence === g.inputSequence) advanceInput(g)
        g.liveTurn = turn
        // Sophon offsets are measured from the Live session. Use that estimate
        // to check when the input was captured, even when ASR arrives later.
        const received = now
        const started = g.readyMono + event.startMs
        const playback = [...g.playbackWindows.values()].findLast(window =>
          started >= window.started - playbackStartToleranceMs
          && started <= (window.ended ?? received) + playbackEchoTailMs)
        // Restarted native offsets cannot order two confirmed independent
        // questions. Use the actual arrival time for presentation in that case.
        const reordered = independent && turn.startedAt < prev.message.createdAt
        const displayedAt = reordered ? clock.now().valueOf() : turn.startedAt
        g.caption = { turn, text: '', raw: '', prefix: '', parts: [], start, end, maxEnd: end, received, final: false, playback,
          inputSequence: g.inputSequence, message: newMessage(turn, 'user', displayedAt), reason }
        if (reordered) record(turn, 'voice.input.caption_clock_restarted', { previousTurnId: prev.turn.id, nativeStartMs: start })
      }
      const caption = g.caption
      if (caption.parts.length >= 1600) return
      const continuedRange = restart && caption === prev
      if (continuedRange) {
        // Separate ASR bursts can restart the estimated interval. Preserve
        // the confirmed words and sort ranges only inside the current burst.
        // There is still no proof that a restarted range identifies an input.
        record(caption.turn, 'voice.input.caption_range_restart', { startMs: start, endMs: end, previousEndMs: caption.end })
        Object.assign(caption, { prefix: caption.text, parts: [], start, end, reason: 'native_range_restart' })
      }
      if (caption.parts.some(part => start < part.end && end > part.start)) {
        record(caption.turn, 'voice.input.fragment_ignored', { startMs: start, endMs: end, reason: 'overlap' })
        return
      }
      if (start < caption.start && caption.start - end > config.live.captionMergeMs) return
      if (continuedRange || start >= caption.end) rejoinCaptionTurn(g, caption, end, gap)
      caption.parts.push({ start, end, text })
      caption.parts.sort((left, right) => left.start - right.start)
      const burst = caption.parts.reduce((content, part, index, all) => {
        const paused = index && part.start > all[index - 1].end + 120
        return paused ? joinText(content, part.text) : content + part.text
      }, '')
      caption.raw = joinText(caption.prefix, burst).slice(0, 1600)
      caption.text = caption.raw
      caption.start = Math.min(caption.start, start)
      caption.end = Math.max(caption.end, end)
      caption.maxEnd = Math.max(caption.maxEnd, end)
      caption.final = false
      caption.received = performance.now()
      if (!caption.playback) publishCaption(g, caption, 'delta')
      clearTimeout(g.captionTimer)
      g.captionTimer = setTimeout(() => {
        if (generation !== g) return
        finishCaption(g)
        scheduleClose(g, caption.turn)
      }, captionSettleMs)
      g.captionTimer.unref()
    }

    function sendCommentary(g, entry, answer) {
      if (generation !== g || g.signal.aborted || !isActive() || getFrontend() !== g.frontend
        || g.delegations.get(entry.id) !== entry || !['pending', 'deferred'].includes(entry.delivery)) return false
      const eventId = `commentary_${randomUUID()}`
      const content = clip(answer, 2600)
      const wire = g.frontend.send({
        type: 'session.commentary.append', event_id: eventId, delegation_id: entry.id,
        content,
      })
      if (!wire) {
        record(entry.turn, 'sophon.result.send_failed', { delegationId: entry.id, taskId: entry.taskId })
        return false
      }
      setDelivery(entry, 'sent')
      if (entry.taskId) g.lastSentResult = entry
      entry.clientEventId = eventId
      entry.commentaryKey = resultCaptionKey(content)
      entry.sentInputSequence = g.inputSequence
      entry.followup = entry.resumeRequested || (g.semanticTurn && g.semanticTurn !== entry.turn)
      entry.turn.resultSentAt = Date.now()
      entry.turn.sentMono = performance.now()
      smallSet(g.receipts, eventId, entry, 512)
      g.liveResult = entry
      if (diagnosticEnabled()) capture(entry.turn, 'commentary', { content }, { clientEventId: eventId, resultId: entry.resultId })
      record(entry.turn, 'sophon.result.sent', { delegationId: entry.id, taskId: entry.taskId, clientEventId: eventId,
        resultId: entry.resultId, businessStatus: entry.turn.businessStatus,
        commentaryChars: content.length,
        sinceDelegationMs: entry.turn.delegatedMono === undefined ? undefined : Math.round(entry.turn.sentMono - entry.turn.delegatedMono),
        sinceTaskFinishedMs: entry.finishedMono === undefined ? undefined : Math.round(entry.turn.sentMono - entry.finishedMono),
        sinceInputEndedMs: entry.turn.endedMono === undefined ? undefined : Math.round(entry.turn.sentMono - entry.turn.endedMono) })
      const observationMs = Math.min(turnIdleMs, config.live.deliveryTtlMs)
      const observeDelivery = () => {
        if (generation !== g || !observingDelivery.has(entry.delivery)) return
        const now = performance.now()
        const progress = entry.acknowledged ? entry.lastDeliveryProgressMono ?? entry.turn.sentMono : entry.turn.sentMono
        const remaining = Math.min(progress + observationMs, entry.turn.sentMono + config.live.deliveryTtlMs) - now
        if (remaining > 0) {
          const timer = setTimeout(observeDelivery, remaining)
          timer.unref()
          g.resultTimers.set(entry, timer)
          return
        }
        if (!entry.followupAudioObserved) {
          record(entry.turn, 'sophon.result.no_followup_audio', {
            delegationId: entry.id, taskId: entry.taskId,
            acknowledged: entry.acknowledged === true, waitingMs: Math.round(now - entry.turn.sentMono),
          })
        }
        failDelivery(g, entry, !entry.acknowledged ? 'ack_unconfirmed'
          : !entry.followupAudioObserved ? 'no_followup_audio'
            : entry.lastRenderedResponseId ? 'result_alignment_unconfirmed' : 'playback_unconfirmed')
      }
      const timer = setTimeout(observeDelivery, observationMs)
      g.resultTimers.set(entry, timer)
      timer.unref()
      return true
    }

    function setDelivery(entry, state) {
      entry.delivery = entry.turn.deliveryState = state
      if (state === 'audio_observed' || state === 'playback_completed') entry.turn.deliveryAttribution = 'candidate'
      if (state === 'sent') {
        entry.turn.modelConsumption = 'unknown'
        entry.turn.spokenFacts = 'unverified'
      }
    }

    function closeDelivery(g, entry) {
      entry.answer = null
      g.deliveries.delete(entry.id)
      if (g.liveResult === entry) g.liveResult = null
      clearTimeout(g.resultTimers.get(entry))
      g.resultTimers.delete(entry)
      if (generation === g) scheduleClose(g, entry.turn)
    }

    function failDelivery(g, entry, reason) {
      if (closedDelivery.has(entry.delivery)) return
      const previousDelivery = entry.delivery
      const answer = clip(entry.turn.answer || entry.answer, 2600)
      setDelivery(entry, 'delivery_failed')
      entry.turn.deliveryFailureReason = reason
      closeDelivery(g, entry)
      record(entry.turn, 'backend.delivery.failed', { taskId: entry.taskId, delegationId: entry.id,
        resultId: entry.resultId, previousDelivery, reason,
        candidateResponseId: entry.firstCandidateResponseId,
        renderedResponseId: entry.lastRenderedResponseId,
        renderedPcmMs: entry.turn.resultCandidateRenderedPcmMs,
        renderedCaptionChars: entry.renderedCaption?.length })
      if (generation !== g || g.signal.aborted || !isActive() || getFrontend() !== g.frontend) return
      const notice = ['success', 'partial'].includes(entry.turn.businessStatus)
        ? '查询结果已返回，语音未能确认播报。'
        : '本次查询的反馈未能确认播报。'
      // A spoken bubble already represents what the user heard. Appending the
      // delivery notice keeps that record in one place; the verified result
      // remains available on the task card. Creating a second assistant bubble
      // with the unspoken answer shows two conflicting weather texts.
      const spoken = ['result_alignment_unconfirmed', 'playback_unconfirmed'].includes(reason)
        ? (entry.lastRenderedResponseId && g.responses.get(entry.lastRenderedResponseId)?.message)
          || g.assistantMessages.get(entry.turn.id)
        : null
      if (spoken?.content?.trim() && !terminalMessage.has(spoken.status)) {
        publishMessage(g, entry.turn, spoken, {
          content: `${spoken.content}\n${notice}`, status: 'failed', reason,
          taskId: entry.taskId, delegationId: entry.id,
        })
        return
      }
      const message = newMessage(entry.turn, 'assistant', clock.now().valueOf())
      publishMessage(g, entry.turn, message, { content: answer ? `${answer}\n${notice}` : notice,
        status: 'failed', reason, taskId: entry.taskId, delegationId: entry.id })
    }

    function updateDeliveryObservation(g, entry) {
      if (!observingDelivery.has(entry.delivery)) return
      const textAlignment = entry.commentaryKey && entry.renderedCaption?.includes(entry.commentaryKey)
        ? 'caption_match' : entry.weatherCaptionMatched ? 'weather_facts_match'
          : entry.newsCaptionMatched ? 'news_facts_match' : null
      if (entry.acknowledged && textAlignment) {
        setDelivery(entry, 'playback_completed')
        closeDelivery(g, entry)
        record(entry.turn, 'backend.delivery.playback_completed', { taskId: entry.taskId, delegationId: entry.id,
          resultId: entry.resultId, responseId: entry.lastRenderedResponseId, attribution: 'candidate',
          textAlignment, spokenFacts: 'unverified' })
        if (entry.clarificationMatched && entry.clarification?.missingFields?.length) {
          g.pendingClarification = {
            originalTask: entry.weatherContinuation?.originalTask || entry.transcript || entry.task,
            requestReceivedAt: entry.weatherContinuation?.requestReceivedAt ?? entry.turn.startedAt,
            city: entry.clarification.confirmedInputs?.city || entry.weatherContinuation?.city,
            missingFields: entry.clarification.missingFields,
            deadline: performance.now() + config.live.deliveryTtlMs,
          }
          record(entry.turn, 'backend.clarification.played', { taskId: entry.taskId, delegationId: entry.id,
            missingFields: entry.clarification.missingFields })
        }
      } else if (entry.followupAudioObserved) {
        setDelivery(entry, 'audio_observed')
      } else if (entry.acknowledged) {
        setDelivery(entry, 'acknowledged')
      }
    }

    function forbidResult(g, entry, reason) {
      if (!entry || closedDelivery.has(entry.delivery)) return
      const previousDelivery = entry.delivery
      setDelivery(entry, 'forbidden')
      closeDelivery(g, entry)
      record(entry.turn, 'backend.delivery.forbidden', { taskId: entry.taskId, delegationId: entry.id,
        resultId: entry.resultId, reason, previousDelivery })
    }

    function cancelEntry(g, entry, reason) {
      if (!entry || entry.delivery === 'forbidden') return
      forbidResult(g, entry, reason)
      if (entry === g.active) {
        entry.controller.abort()
        void taskOperations.cancel(entry.taskId, { ownerId }).catch(() => logger.warn('backend.cancel_failed', { taskId: entry.taskId }))
      }
    }

    function handleInteraction(g, intent) {
      const awaiting = [...g.deliveries.values()].at(-1)
      const lastSent = g.lastSentResult && observingDelivery.has(g.lastSentResult.delivery)
        ? g.lastSentResult : null
      const entry = intent === 'resume' ? awaiting || g.active : g.active || awaiting || lastSent
      if (intent === 'resume') {
        if (!entry || closedDelivery.has(entry.delivery)) return false
        if (entry.resumeRequested && !entry.pausedForStop) return true
        entry.resumeRequested = true
        entry.pausedForStop = false
        g.frontend.protocol?.resumeAfterInput?.()
        record(entry.turn, 'backend.delivery.resume_requested', { taskId: entry.taskId, delegationId: entry.id })
        scheduleDelivery(g)
        return true
      }
      if (entry || browserPlaying(g)) interruptPlayback(g, intent === 'replace' ? 'task_replaced' : 'task_cancelled')
      if (g.replacement) {
        forbidResult(g, g.replacement, intent)
        g.replacement = null
      }
      g.pendingClarification = null
      cancelEntry(g, entry, intent)
      return Boolean(entry)
    }

    function browserPlaying(g, turn) {
      return [...g.responses.values()].some(response => (!turn || response.turn === turn)
        && !response.invalidated && !response.playbackEnded && ['queued', 'started'].includes(response.playbackPhase))
    }

    function deliveryWindowOpen(g, entry, now) {
      const inputActive = g.voiceMs && g.gapMs < inputQuietMs && now - (g.lastVoice?.mono ?? -Infinity) < inputQuietMs
      const topic = g.semanticTurn
      const awaitingCurrentReply = !entry.resumeRequested && !entry.control && topic && topic !== entry.turn
        && topic.startedMono >= entry.turn.startedMono && !topic.audioObserved && !topic.finishedAt
        && now - topic.startedMono < turnIdleMs
      const playbackBusy = browserPlaying(g) || g.frontend.protocol?.outputIdle?.() === false
      // A long lead-in can outlast the Live gateway's idle update. Once an
      // ordinary result has waited the handoff budget, send it while the model
      // is still speaking; the gateway queues it against the same delegation.
      const handoffDue = !entry.control && !entry.resumeRequested && browserPlaying(g, entry.turn)
        && now - (entry.turn.delegatedMono ?? entry.turn.startedMono) >= config.live.resultHandoffMs
      return !inputActive && !awaitingCurrentReply && !observingDelivery.has(g.liveResult?.delivery)
        && (!playbackBusy || handoffDue)
    }

    function scheduleDelivery(g) {
      if (g.deliveryTimer || !g.deliveries.size || generation !== g || g.signal.aborted) return
      g.deliveryTimer = setTimeout(() => {
        g.deliveryTimer = null
        if (generation !== g || g.signal.aborted) return
        const now = performance.now()
        for (const entry of g.deliveries.values()) {
          if (now >= entry.deliveryDeadline) {
            failDelivery(g, entry, 'delivery_expired')
            continue
          }
          if (entry.pausedForStop || !deliveryWindowOpen(g, entry, now)) {
            const reason = entry.pausedForStop ? 'playback_stopped' : 'interaction_busy'
            if (entry.deferredReason !== reason) {
              entry.deferredReason = reason
              setDelivery(entry, 'deferred')
              record(entry.turn, 'backend.delivery.held', { taskId: entry.taskId, delegationId: entry.id, reason })
            }
            continue
          }
          if (entry.taskId && taskOperations.get) {
            const current = taskOperations.get(entry.taskId, { ownerId })
            if (current?.ownerId !== ownerId || current.sessionId !== sessionId || current.turnId !== entry.turn.id
              || current.status !== entry.execution) {
              forbidResult(g, entry, 'task_no_longer_current')
              continue
            }
          }
          if (browserPlaying(g) && !entry.control && !entry.resumeRequested
            && now - (entry.turn.delegatedMono ?? entry.turn.startedMono) >= config.live.resultHandoffMs) {
            record(entry.turn, 'backend.delivery.handoff', { taskId: entry.taskId, delegationId: entry.id,
              reason: 'result_handoff_deadline',
              sinceDelegationMs: Math.round(now - (entry.turn.delegatedMono ?? entry.turn.startedMono)) })
          }
          // Native websocket send and all invalidations run on this event
          // loop. No await may separate the final guard from the send.
          if (!sendCommentary(g, entry, entry.answer)) failDelivery(g, entry, 'send_failed')
          g.deliveries.delete(entry.id)
          entry.answer = null
          break
        }
        scheduleDelivery(g)
      }, deliveryPollMs)
      g.deliveryTimer.unref()
    }

    function queueResult(g, entry, answer) {
      if (entry.delivery !== 'none') return
      if (g.deliveries.size >= maxPendingResults) failDelivery(g, g.deliveries.values().next().value, 'delivery_capacity')
      entry.answer = clip(answer, 2600)
      entry.resultId = randomUUID()
      setDelivery(entry, 'pending')
      entry.deliveryDeadline = performance.now() + config.live.deliveryTtlMs
      g.deliveries.set(entry.id, entry)
      record(entry.turn, 'backend.delivery.pending', { taskId: entry.taskId, delegationId: entry.id,
        resultId: entry.resultId, businessStatus: entry.turn.businessStatus })
      scheduleDelivery(g)
    }

    function weatherFollowup(g, entry) {
      const text = (entry.transcript || entry.task).replace(/[。！？!?]+$/u, '').trim()
      const key = captionKey(text)
      const pending = g.pendingClarification
      g.pendingClarification = null
      const datesProvided = calendarDaysIn(text).length || /\d{4}(?:-|年)\d{1,2}(?:-|月)\d{1,2}/u.test(text)
      const dateOnly = datesProvided && dateCorrection.test(text)
        && /^(?:不是|改成|改到|日期改|换成|就查|查|明|后|今|昨|前|大|\d)/u.test(text)
      const placeOnly = locationReply.test(text) && !acknowledgement.test(key) && !weatherWords.test(text)
        && !dateOnly && !interactionIntent(text) && !/谢谢|再见|你好|不用了|thanks|goodbye|hello/iu.test(text)
      if (pending && pending.deadline > performance.now()
        && ((pending.missingFields.includes('city') && placeOnly) || (pending.missingFields.includes('date') && dateOnly))) {
        return pending
      }
      const prior = g.confirmedWeather
      if (prior && prior.deadline > performance.now()
        && (dateOnly || /^(?:换成|改查|换查|switch to)\s*\p{L}/iu.test(text))) return prior
      return null
    }

    function onDelegation(g, event) {
      const delegation = event.delegation
      if (!isActive()) return
      if (!validLiveDelegationId(delegation?.id) || delegation.type !== 'delegation' || delegation.target !== 'client') {
        const evidence = { reason: 'invalid_client_delegation', nativeEventId: validId(event.eventId) ? event.eventId : undefined }
        if (g.turn) record(g.turn, 'sophon.delegation.rejected', evidence)
        else logger.debug('sophon.delegation.rejected', { ownerId, sessionId, connectionGeneration: g.id, ...evidence })
        return
      }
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
      const taskTooLong = typeof delegation.task === 'string' && [...delegation.task.trim()].length > 1600
      const task = taskTooLong ? '' : clip(delegation.task, 1600)
      const intent = interactionIntent(task)
      const caption = g.caption
      // Live has no stable input ID. A recent caption within the service offset
      // window is supplemental evidence; another input may never supply its text.
      const aligned = caption && caption.turn === g.turn && caption.inputSequence === g.inputSequence && !caption.turn.delegationId
        && Math.abs(event.offsetMs - caption.end) <= 5000 && performance.now() - caption.received < 4000
      if (aligned) finishCaption(g, { seal: true })
      const transcript = aligned ? clip(caption.text, 1600) : ''
      // Live can defer the assistant's own playback back as a new delegation.
      // When the aligned caption was entirely removed as playback echo and no
      // user text survives, there is no confirmed input to advance: keep the
      // earlier result and its delivery instead of replacing it.
      if (!intent && task && aligned && !transcript && caption.echoOnly && !caption.commandHandled) {
        g.delegations.set(id, { id, turn: caption.turn, taskId: null })
        record(caption.turn, 'sophon.delegation.suppressed', {
          delegationId: id, reason: 'playback_echo', responseId: caption.playback?.id,
          removedChars: caption.echoRemovedChars, taskChars: task.length,
        }, `suppressed:${id}`)
        return
      }
      const closedSearch = g.closedSearch
      if (!intent && !transcript && closedSearch?.inputSequence === g.inputSequence) {
        const { turn, taskId } = closedSearch
        g.delegations.set(id, { id, turn, taskId })
        record(turn, 'sophon.delegation.suppressed', { delegationId: id, taskId, reason: 'no_new_user_input' }, `suppressed:${id}`)
        return
      }
      const turn = g.turn && !g.turn.delegationId && !g.turn.finishedAt ? g.turn : newTurn(g, 'unknown')
      const entry = { id, turn, taskId: null, task, transcript, inputSequence: g.inputSequence, delivery: 'none' }
      g.delegations.set(id, entry)
      turn.behavior = 'delegation'
      turn.delegationId = id
      turn.task = task
      turn.delegatedMono = performance.now()
      if (turn.endedMono !== undefined && turn.observation === 'complete') {
        turn.delegationMs = Math.round(turn.delegatedMono - turn.endedMono)
      }
      record(turn, 'sophon.delegation.received', {
        delegationId: id, nativeEventId: validId(event.eventId) ? event.eventId : undefined,
        offsetMs: Number.isFinite(event.offsetMs) ? event.offsetMs : undefined,
        hasTask: Boolean(task), hasAlignedCaption: Boolean(transcript), taskChars: task.length, taskTooLong,
      }, `delegation:${id}`)
      if (diagnosticEnabled()) capture(turn, 'delegation', { task: delegation.task, alignedTranscript: transcript },
        { delegationId: id, nativeEventId: validId(event.eventId) ? event.eventId : undefined })
      if (intent === 'cancel' || (intent === 'resume' && handleInteraction(g, 'resume'))) {
        turn.status = 'observed'
        if (intent === 'cancel') {
          const hadTask = handleInteraction(g, intent)
          entry.control = true
          queueResult(g, entry, hadTask ? '已停止这次查询。' : '当前没有仍在处理的查询。')
        } else {
          record(turn, 'backend.delegation.resume_only', { delegationId: id })
        }
        return
      }
      if (!taskTooLong && (task || transcript)) advanceTopic(g, turn, !intent)
      if (taskTooLong || (!task && !transcript)) {
        turn.status = 'error'
        turn.errorCode = taskTooLong ? 'SOPHON_TASK_TOO_LONG' : 'SOPHON_TASK_MISSING'
        queueResult(g, entry, taskTooLong ? '这次的查询条件太长了，请先说最重要的查询内容。'
          : '我没有听清要查询的内容，可以具体说一下吗？')
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode })
        return
      }
      if (!config.agent.configured) {
        turn.status = 'error'
        turn.businessStatus = 'unsupported'
        turn.errorCode = 'AGENT_NOT_CONFIGURED'
        queueResult(g, entry, '当前会话未启用后台查询，无法替你核实这项信息。')
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode, businessStatus: turn.businessStatus })
        return
      }
      if (intent === 'replace') {
        if (g.replacement) forbidResult(g, g.replacement, 'superseded_replacement')
        const previous = g.active || [...g.deliveries.values()].at(-1) || g.liveResult
        if (g.active) g.replacement = entry
        interruptPlayback(g, 'task_replaced')
        g.frontend.protocol?.resumeAfterInput?.()
        cancelEntry(g, previous, 'replace')
        if (g.replacement === entry || g.active === entry) return
      }
      if (g.active) {
        if (g.active.delivery === 'forbidden' && !g.replacement) {
          g.replacement = entry
          record(turn, 'backend.task.waiting_for_cancel', { delegationId: id })
          return
        }
        turn.status = 'error'
        turn.errorCode = 'SOPHON_TASK_BUSY'
        if (g.busySequence !== g.inputSequence) {
          g.busySequence = g.inputSequence
          queueResult(g, entry, '我正在处理前一个查询。可以等结果、取消它，或者稍后再查这项内容。')
        }
        record(turn, 'backend.task.rejected', { errorCode: turn.errorCode })
        return
      }
      submitDelegation(g, entry)
    }

    function submitDelegation(g, entry) {
      if (generation !== g || g.signal.aborted || entry.delivery === 'forbidden' || !isActive()) return
      const { id, task, transcript, turn } = entry
      const objective = task || transcript
      const previousWeather = weatherFollowup(g, entry)
      const weatherContinuation = previousWeather && { originalTask: previousWeather.originalTask,
        requestReceivedAt: previousWeather.requestReceivedAt, city: previousWeather.city }
      entry.weatherContinuation = weatherContinuation
      const taskHistory = g.history.filter(record => record.entry.delivery !== 'forbidden').map(({ entry: recent, task: question, answer }) => ({
        task: question, answer, delivery: recent.delivery,
      }))
      const heardHistory = [...g.responses.values()].filter(response => response.text?.trim()).slice(-4).map(response => ({
        generated: clip(response.text, 440), playback: playbackEvidence(response),
      }))
      const instruction = [
        semanticInstruction(objective, transcript, [...taskHistory, ...heardHistory]),
        weatherContinuation && '本次补充已有天气请求的条件，保留未修改的条件。\n' + JSON.stringify(weatherContinuation),
      ].filter(Boolean).join('\n\n')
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
        entry.controller = new AbortController()
        entry.execution = 'running'
        turn.executionState = snapshot.status
        executionContexts.set(entry.taskId, {
          ownerId, sessionId, connectionGeneration: g.id, turnId: turn.id, taskId: entry.taskId, delegationId: id,
          signal: AbortSignal.any([g.signal, entry.controller.signal]), clock, requestReceivedAt: turn.startedAt,
          timeZone: turn.timeZone, timeZoneSource: turn.timeZoneSource, locale: settings.locale, deadline, instruction,
          originalTask: objective, transcript, publicSearch: settings.publicSearch, enabledTools, weatherContinuation,
          canUseTool: name => generation === g && !g.signal.aborted && isActive() && enabledTools.includes(name)
            && (name !== 'web_search' || (settings.publicSearch && !g.privateKnowledge)),
          isToolConfigured: name => toolConfigured?.(toolDefinitions[name]?.service),
          onResult(result) {
            entry.currentWeather = result.currentWeather
            entry.currentNews = result.currentNews
            if (result.clarification && (weatherContinuation || weatherWords.test(transcript || objective))) {
              entry.clarification = result.clarification
            }
            const weather = result.evidence?.filter(row => row.tool === 'get_weather' && row.confirmedInputs
              && row.executed && ['success', 'partial'].includes(row.status))
            if (weather?.length === 1 || result.confirmedWeather) {
              const city = weather?.[0]?.confirmedInputs.city || result.confirmedWeather?.city
              const current = transcript || objective
              const currentHasDates = calendarDaysIn(current).length || /\d{4}(?:-|年)\d{1,2}(?:-|月)\d{1,2}/u.test(current)
              const retainDate = !currentHasDates && weatherContinuation
              entry.confirmedWeather = { city, originalTask: retainDate ? weatherContinuation.originalTask : current,
                requestReceivedAt: retainDate ? weatherContinuation.requestReceivedAt : turn.startedAt }
            }
          },
          confirmedWeatherInputs: g.history.filter(item => item.entry.delivery !== 'forbidden'
            && item.entry.turn.tools.has('get_weather') && ['success', 'partial'].includes(item.entry.turn.businessStatus))
            .map(item => item.entry.transcript || item.entry.task),
          role: { name: settings.name, instructions: settings.instructions, style: settings.style },
          diagnosticEnabled,
          capture: (point, details, links) => capture(turn, point, details, links),
          markPrivate: () => { g.privateKnowledge = true },
          isPrivate: () => g.privateKnowledge,
          record(type, details) {
            if (type === 'backend.llm.started') turn.llmCalls = (turn.llmCalls || 0) + 1
            if (type === 'backend.decision' || type === 'backend.route.transition') {
              turn.intent = details.intent
              turn.processingRoute = details.processingRoute
            }
            if (type === 'backend.tool.started') {
              turn.tools.add(details.tool)
              turn.toolStarted = (turn.toolStarted || 0) + 1
            }
            if (type === 'backend.tool.invoked') turn.toolInvoked = (turn.toolInvoked || 0) + 1
            if (type === 'backend.tool.request.started') turn.toolRequests = (turn.toolRequests || 0) + 1
            if (type === 'backend.tool.completed') {
              if (details.status === 'ok') turn.toolSucceeded = (turn.toolSucceeded || 0) + 1
              if (details.status === 'cancelled') turn.toolCancelled = (turn.toolCancelled || 0) + 1
              if (details.tool === 'web_search' && ['error', 'not_found'].includes(details.status)) entry.searchStopped = true
            }
            if (type === 'backend.result.ready' || type === 'backend.result.failed') {
              if (diagnosticEnabled()) capture(turn, 'backend_result',
                { answer: details.answer, sources: details.sources, status: details.businessStatus })
              turn.businessStatus = details.businessStatus
              turn.branch = details.branch
              turn.answer = details.answer
              turn.sources = details.sources
              if (entry.startedMono !== undefined) turn.backendMs = Math.round(performance.now() - entry.startedMono)
            }
            if (type === 'backend.result.failed' || type === 'backend.result.ready') turn.errorCode = details.errorCode
            record(turn, type, { ...details, taskId: entry.taskId, delegationId: id })
          },
        })
        record(turn, 'backend.task.submitted', { taskId: entry.taskId, delegationId: id })
      } catch {
        turn.status = 'error'
        turn.errorCode = 'TASK_ADMISSION_FAILED'
        queueResult(g, entry, '这次查询没有开始，请稍后重试。')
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
        turn.executionState = task.status
        record(turn, 'backend.task.started', { taskId: task.id })
      }
      if (type === 'task.cancelling') forbidResult(g, entry, 'task_manager_cancel')
      if (!terminal.has(task.status) || type !== `task.${task.status}`) return
      executionContexts.delete(entry.taskId)
      g.active = null
      entry.execution = turn.executionState = task.status
      turn.status = { completed: 'success', failed: 'error', cancelled: 'cancelled' }[task.status]
      if (task.status === 'completed' && businessFailure.has(turn.businessStatus)) turn.status = 'error'
      if (task.status === 'failed') turn.answer ??= task.error
      turn.finishedAt = Date.now()
      entry.finishedMono = performance.now()
      if (task.status === 'failed' || entry.searchStopped) g.closedSearch = entry
      record(turn, `backend.task.${task.status}`, { taskId: task.id, errorCode: turn.errorCode,
        sinceDelegationMs: turn.delegatedMono === undefined ? undefined : Math.round(entry.finishedMono - turn.delegatedMono) })
      if (task.status === 'cancelled') forbidResult(g, entry, 'cancelled')
      if (task.status === 'completed' && entry.delivery !== 'forbidden') {
        if (entry.confirmedWeather) g.confirmedWeather = { ...entry.confirmedWeather,
          deadline: performance.now() + config.live.deliveryTtlMs }
        g.history.push({ entry, task: clip(entry.task || turn.transcript, 320), answer: clip(task.result, 440) })
        if (g.history.length > 4) g.history.shift()
      }
      if (task.status !== 'cancelled') queueResult(g, entry, task.status === 'completed' ? task.result : task.error || '后台查询失败，请稍后重试。')
      const replacement = g.replacement
      if (replacement) {
        g.replacement = null
        submitDelegation(g, replacement)
      }
    })

    function clearLivePlayback(g, reason, turn) {
      const ids = [...g.responses].filter(([, response]) => (!turn || response.turn === turn)
        && !response.invalidated && !response.playbackEnded && (!response.outputClosed || response.playbackQueued))
        .map(([id]) => id)
      if (!ids.length) return
      const interruptId = randomUUID()
      if (ids.includes(g.livePlayback)) g.livePlayback = null
      for (const id of ids) {
        const response = g.responses.get(id)
        response.invalidated = true
        response.interruptId = interruptId
        response.interruptedMono = performance.now()
        record(response.turn, 'voice.playback.invalidate', { responseId: id, messageId: response.message.messageId,
          interruptId, reason, connectionGeneration: g.id, sinceInputMs: g.lastVoice ? Math.round(performance.now() - g.voiceStart.mono) : null })
        publishMessage(g, response.turn, response.message, {
          content: response.message.content, responseId: id, status: 'interrupted', reason,
        })
      }
      emit({ type: 'playback.clear', responseIds: ids, connectionGeneration: g.id, interruptId, reason })
    }

    function interruptPlayback(g, reason) {
      clearLivePlayback(g, reason)
      g.frontend.protocol?.interruptPlayback?.({ stop: true, reason })
    }

    function pauseForPlaybackStop(g, reason) {
      g.pausedAtSequence = g.inputSequence
      if (g.active) g.active.pausedForStop = true
      for (const entry of g.deliveries.values()) {
        if (!entry.control) entry.pausedForStop = true
      }
      interruptPlayback(g, reason)
    }

    function responseTurn(g, event) {
      const responseId = event.response?.id || event.response_id
      if (!validId(responseId)) return null
      if (event.type === 'response.created') {
        const requestId = event.response?.metadata?.qwen_audio_request_id
        const continued = g.continuations.get(requestId)
        if (continued) g.continuations.delete(requestId)
        const recentSpeech = g.mode === 'live'
          && performance.now() - Math.max(g.lastLiveOutputMono ?? -Infinity, g.lastVoice?.mono ?? -Infinity) < turnIdleMs
        const candidate = g.liveResult
        // Acoustic evidence can make a new PCM segment ambiguous without
        // invalidating the submitted result or any matching late ACK.
        // A turn created only by playback leaking into the microphone has no
        // confirmed user input yet; keep the active result attached to it.
        const overlapOnly = g.liveTurn?.playbackOverlap && !g.liveTurn.transcript
          && !g.liveTurn.delegationId && g.liveTurn.behavior === 'unknown'
        const newerInput = candidate && g.inputSequence !== candidate.sentInputSequence
          && g.liveTurn !== candidate.turn && !overlapOnly
        const liveResult = candidate && !newerInput
          && performance.now() - (candidate.lastDeliveryProgressMono ?? candidate.turn.sentMono) < turnIdleMs ? candidate : null
        const liveTurn = liveResult?.turn || (recentSpeech ? g.liveTurn : null)
        const turn = continued || liveTurn
          || (g.turn && Date.now() - (g.turn.endedAt || g.turn.startedAt) < turnIdleMs ? g.turn : null)
        const observed = turn || (g.mode === 'live' ? newTurn(g, 'unknown') : null)
        if (observed) {
          const response = { turn: observed, liveResult, resultSpeech: Boolean(continued), voiced: false }
          if (g.mode === 'live') {
            let message = g.assistantMessages.get(observed.id)
            if (message && liveResult?.followup && message.followupOf !== observed.id) {
              finishAnswer(g, observed)
              message = null
            }
            if (!message || terminalMessage.has(message.status)) {
              message = newMessage(observed, 'assistant', clock.now().valueOf())
              if (liveResult?.followup) message.followupOf = observed.id
              smallSet(g.assistantMessages, observed.id, message)
            }
            Object.assign(response, { message, baseContent: message.content, text: '' })
            event.__voiceLivePresentation = { turnId: observed.id, taskId: liveResult?.taskId || null }
          }
          smallSet(g.responses, responseId, response)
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
          ownerId, sessionId, connectionGeneration: g.id, turnId: response?.turn?.id,
          responseId: id, status: event.response?.status, ...liveMedia,
        })
      }
      const isAudio = event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta'
      if (isAudio && response?.invalidated) return true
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
        response.text = (response.text + event.delta).slice(0, 3000)
        if (diagnosticEnabled()) capture(response.turn, 'output_caption', { delta: event.delta },
          { responseId: id, messageId: response.message.messageId })
        publishMessage(g, response.turn, response.message, {
          content: appendAssistantText(response.baseContent, response.text).slice(0, 3200), status: 'streaming', pending: true,
          responseId: id, ...(response.liveResult ? { taskId: response.liveResult.taskId, delegationId: response.liveResult.id,
            attribution: 'candidate' } : {}), reason: 'output_transcript_delta',
        })
      }
      if (!response?.turn) return
      const { turn } = response
      if (isAudio) {
        if (g.mode === 'live') {
          response.playbackQueued = true
          response.receivedPcmMs = (response.receivedPcmMs || 0) + (event.__sophonPcmMs || 0)
          if (response.liveResult) {
            response.resultVoiced ||= voiced
            response.liveResult.lastDeliveryProgressMono = performance.now()
          }
        }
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
        }
        if (voiced && response.liveResult && !response.liveResult.followupAudioObserved) {
          const entry = response.liveResult
          entry.followupAudioObserved = true
          entry.firstCandidateResponseId = id
          turn.resultCandidateAudioMs = Math.round(performance.now() - turn.sentMono)
          updateDeliveryObservation(g, entry)
          record(turn, 'sophon.result.followup_audio_candidate', {
            delegationId: entry.id, taskId: entry.taskId, responseId: id, attribution: 'candidate',
            sinceSendMs: turn.resultCandidateAudioMs, afterAck: entry.acknowledged === true,
          })
        }
      } else if (['response.output_audio_transcript.done', 'response.audio_transcript.done'].includes(event.type)) {
        if (!turn.answer) turn.answer = clip(event.transcript, 1600)
        record(turn, 'voice.output.transcript', { responseId: id })
      } else if (event.type === 'response.done') {
        if (g.mode === 'live') {
          response.outputClosed = true
          const status = event.response?.status === 'cancelled' ? 'interrupted'
            : g.active?.turn === turn ? 'waiting_tool' : 'streaming'
          publishMessage(g, turn, response.message, { content: response.message.content, status, responseId: id, reason: liveMedia?.reason })
          scheduleClose(g, turn)
        }
        record(turn, 'voice.output.generated', {
          responseId: id, messageId: response.message?.messageId, status: event.response?.status,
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
      flushNativePcm(g)
      logger.info('voicechat.session.disconnected', { ownerId, sessionId, connectionGeneration: g.id, mode: g.mode,
        durationMs: Math.round(performance.now() - g.readyMono), asr: g.asrObserved ? 'observed' : 'unobserved' })
      clearTimeout(g.captionTimer)
      clearTimeout(g.deliveryTimer)
      if (g.mode === 'live') {
        finishCaption(g, { seal: true })
        const sealed = new Set()
        for (const response of [...g.responses.values()].reverse()) {
          if (sealed.has(response.turn.id)) continue
          sealed.add(response.turn.id)
          const interrupted = !response.outputClosed || browserPlaying(g, response.turn) || response.invalidated
          finishAnswer(g, response.turn, interrupted ? 'interrupted' : 'completed')
        }
      }
      for (const timer of g.resultTimers.values()) clearTimeout(timer)
      for (const timer of g.timers.values()) clearTimeout(timer)
      g.controller.abort()
      for (const entry of [...g.deliveries.values(), ...g.resultTimers.keys()]) forbidResult(g, entry, 'disconnect')
      if (g.replacement) forbidResult(g, g.replacement, 'disconnect')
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
        const savedZone = validTimeZone(profile.timeZone)
        const browserZone = validTimeZone(client.timeZone)
        settings = { ...profile, mode: effectiveVoiceMode(config, profile.mode), timeZone: savedZone || browserZone, locale: client.locale,
          timeZoneSource: savedZone ? 'profile' : browserZone ? 'browser' : 'unknown' }
        enabledTools = enabledToolNames(config.tools, ownerId, settings.publicSearch)
        return providerKey(settings.mode)
      },
      assistantName: () => settings.name,
      messageGeneration: () => generation?.mode === 'live' ? generation.id : undefined,
      ownsPlayback: id => generation?.mode === 'live' && generation.responses.has(id),
      onInterrupt() {
        if (generation?.mode !== 'live') return false
        pauseForPlaybackStop(generation, 'client_stop')
        return true
      },
      sessionOptions() {
        const { name, instructions, style } = settings
        return { role: { name, instructions, style }, enabledTools, backendConfigured: config.agent.configured, onWireSent }
      },
      onReady(frontend) {
        disconnected()
        const controller = new AbortController()
        generation = {
          id: frontend.connectionId, mode: frontend.provider.key === providerKey('realtime') ? 'realtime' : 'live',
          readyMono: performance.now(), readyAt: clock.now().valueOf(),
          nativeSessionId: nativeSessions.get(frontend),
          frontend, controller, signal: controller.signal, delegations: new Map(), calls: new Map(), receipts: new Map(),
          items: new Map(), continuations: new Map(), responses: new Map(), transcriptEvents: new Map(),
          transcriptRanges: new Map(), playbackWindows: new Map(),
          assistantMessages: new Map(), messageSequence: 0, captionWatermark: 0, deliveries: new Map(),
          timers: new Map(), resultTimers: new Map(), history: [], voiceMs: 0, gapMs: 0, inputSequence: 0, privateKnowledge: false,
        }
        frontend.protocol?.setDiagnosticObserver?.(diagnosticEnabled)
        observeSophon?.(generation.mode, 'ready')
        logger.info('voicechat.session.ready', { ownerId, sessionId, connectionGeneration: generation.id,
          nativeSessionId: generation.nativeSessionId, mode: generation.mode, model: config.sophon.model, inputSampleRate: frontend.provider.inputSampleRate,
          outputSampleRate: frontend.provider.outputSampleRate,
          timeZone: settings.timeZone, timeZoneSource: settings.timeZoneSource, asr: 'unobserved', reconnect: ++readyCount > 1 })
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
          if (!g.voiceMs) g.voiceStart = { at: clock.now().valueOf(), mono: performance.now() }
          const inputStarted = g.mode === 'live' && g.voiceMs < 120 && g.voiceMs + durationMs >= 120
          if (inputStarted) {
            advanceInput(g)
            g.frontend.protocol?.resumeAfterInput?.()
          }
          g.voiceMs += durationMs
          g.gapMs = 0
          g.lastVoice = { at: clock.now().valueOf(), mono: performance.now() }
          if (g.firstInputVoiceMono === undefined && g.voiceMs >= 120) {
            g.firstInputVoiceMono = g.voiceStart.mono
            logger.info('voice.input.first_voice', {
              ownerId, sessionId, connectionGeneration: g.id,
              sinceReadyMs: Math.round(g.firstInputVoiceMono - g.readyMono),
            })
          }
          if (g.voiceMs >= 120 && (!g.turn || g.turn.endedAt || g.turn.finishedAt)) {
            newTurn(g, 'partial', g.voiceStart)
            // Playback leaking into the microphone starts an acoustic turn but
            // is not confirmed user input until a transcript or delegation arrives.
            if (g.livePlayback) g.turn.playbackOverlap = true
          }
          if (inputStarted) {
            g.liveTurn = g.turn
            if (g.livePlayback) {
              record(g.liveTurn, 'voice.input.playback_overlap', { responseId: g.livePlayback })
            }
          }
        } else if (g.voiceMs) {
          g.gapMs += durationMs
          if (g.gapMs >= inputQuietMs) {
            if (g.turn?.observation === 'partial' && !g.turn.endedAt) {
              endInput(g, g.turn, g.lastVoice.mono, g.lastVoice.at)
            }
            g.voiceMs = 0
          }
        }
      },
      onProviderEvent(event) {
        const g = generation
        if (['session.created', 'session.updated'].includes(event.type) && validId(event.session?.id)) {
          const frontend = getFrontend()
          if (frontend) nativeSessions.set(frontend, event.session.id)
          if (g && g.frontend === frontend) g.nativeSessionId = event.session.id
          logger.debug('sophon.session.observed', { ownerId, sessionId, connectionGeneration: frontend?.connectionId,
            nativeSessionId: event.session.id, type: event.type, liveFormat: event.__sophonLiveFormat })
        }
        if (!g) return event.type.startsWith('sophon.')
        if (g.mode === 'live' && event.type === 'sophon.delegation') {
          onDelegation(g, event)
        } else if (g.mode === 'live' && event.type === 'sophon.input_transcript') {
          observeCaption(g, event)
        } else if (g.mode === 'live' && event.type === 'sophon.output.pcm') {
          captureNativePcm(g, event)
        } else if (g.mode === 'live' && event.type === 'sophon.output.caption') {
          const response = g.responses.get(event.responseId)
          const turn = response?.turn || g.turn
          if (turn) capture(turn, 'native_caption', { delta: event.delta, startMs: event.startMs,
            endMs: event.endMs, discarded: event.discarded },
          { responseId: event.responseId, messageId: response?.message?.messageId })
        } else if (g.mode === 'live' && event.type === 'sophon.playback.boundary') {
          if (g.turn) record(g.turn, 'voice.playback.boundary', {
            reason: event.reason, discardedFrames: event.discardedFrames, silenceMs: event.silenceMs,
          })
        } else if (g.mode === 'live' && event.type === 'sophon.commentary.ack') {
          const entry = g.receipts.get(event.clientEventId)
          if (entry && !entry.acknowledged && observingDelivery.has(entry.delivery)) {
            entry.acknowledged = true
            entry.turn.resultAcknowledgedAt = Date.now()
            const playback = g.responses.get(g.livePlayback)
            if (playback?.turn === entry.turn && !playback.liveResult && !playback.outputClosed && !playback.invalidated
              && !playback.playbackEnded && g.inputSequence === entry.sentInputSequence) {
              playback.liveResult = entry
              playback.resultPcmOffset = playback.receivedPcmMs || 0
              playback.resultCaptionOffset = playback.text.length
            }
            updateDeliveryObservation(g, entry)
            record(entry.turn, 'sophon.result.acknowledged', { delegationId: entry.id, taskId: entry.taskId,
              clientEventId: event.clientEventId, nativeEventId: validId(event.eventId) ? event.eventId : undefined,
              sinceSendMs: Math.round(performance.now() - entry.turn.sentMono) })
          } else if (entry) {
            const type = entry.acknowledged ? 'sophon.result.ack_duplicate' : 'sophon.result.ack_late'
            record(entry.turn, type, { delegationId: entry.id, taskId: entry.taskId, clientEventId: entry.clientEventId }, type)
          } else if (!g.unknownAckObserved) {
            g.unknownAckObserved = true
            const data = { nativeEventId: validId(event.eventId) ? event.eventId : undefined }
            if (g.turn) record(g.turn, 'sophon.result.ack_unknown', data)
            else logger.debug('sophon.result.ack_unknown', { ownerId, sessionId, connectionGeneration: g.id, ...data })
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
          record(turn, 'sophon.function.received', { callId: id, responseId: entry.responseId,
            tool: toolNames.includes(event.name) ? event.name : undefined })
        } else if (event.type.startsWith('response.')) {
          if (observeResponse(g, event)) return true
        }
        else if (g.mode === 'realtime') observeRealtimeInput(g, event)
        if (event.type === 'error' && g.turn) {
          const failedDelivery = g.receipts.get(event.error?.event_id)
          const errorCode = /^[A-Za-z][A-Za-z_0-9-]{0,79}$/u.test(event.error?.code || '')
            ? event.error.code : 'SOPHON_PROTOCOL_ERROR'
          if (failedDelivery) failedDelivery.turn.deliveryErrorCode = errorCode
          if (failedDelivery) failDelivery(g, failedDelivery, 'upstream_rejected')
          const turn = failedDelivery?.turn || g.turn
          if (!failedDelivery) turn.errorCode ??= errorCode
          record(turn, 'sophon.error', { errorCode })
        }
        return event.type.startsWith('sophon.')
      },
      onPlayback(id, phase, details = {}) {
        const g = generation
        const response = g?.responses.get(id)
        if (g?.mode === 'live' && response) {
          if ((details.connectionGeneration && details.connectionGeneration !== g.id) || response.playbackEnded
            || (response.invalidated && phase !== 'interrupted')
            || playbackPhaseOrder[phase] <= (playbackPhaseOrder[response.playbackPhase] || 0)) return false
          if (phase === 'interrupted' && details.interruptId && response.interruptId !== details.interruptId) return false
          response.playbackPhase = phase
          if (phase === 'completed' || phase === 'interrupted') response.playbackEnded = true
          if (response.playbackEnded && Number.isFinite(details.renderedPcmMs) && details.renderedPcmMs >= 0
            && details.renderedPcmMs <= (response.receivedPcmMs || 0) + 5) {
            response.renderedPcmMs = Math.round(details.renderedPcmMs)
          }
          const window = g.playbackWindows.get(id)
          if (phase === 'started' && !window) {
            g.livePlayback = id
            smallSet(g.playbackWindows, id, { id, response, started: performance.now() }, 8)
          } else if (response.playbackEnded && window) {
            window.ended ??= performance.now()
            if (g.livePlayback === id) g.livePlayback = null
          }
          if (response.liveResult && observingDelivery.has(response.liveResult.delivery)
            && phase === 'completed' && response.resultVoiced
            && response.renderedPcmMs > (response.resultPcmOffset || 0)
            && response.renderedPcmMs + 5 >= response.receivedPcmMs) {
            const entry = response.liveResult
            const caption = response.text.slice(response.resultCaptionOffset || 0)
            entry.renderedCaption = ((entry.renderedCaption || '') + resultCaptionKey(caption)).slice(-6000)
            entry.weatherCaptionMatched ||= response.outputClosed
              && matchesCurrentWeatherCaption(entry.currentWeather, caption, clock.now())
            entry.newsCaptionMatched ||= response.outputClosed && matchesNewsCaption(entry.currentNews, caption)
            entry.lastRenderedResponseId = id
            entry.turn.resultCandidateRenderedPcmMs = (entry.turn.resultCandidateRenderedPcmMs || 0)
              + response.renderedPcmMs - (response.resultPcmOffset || 0)
            entry.lastDeliveryProgressMono = performance.now()
            const missing = entry.clarification?.missingFields || []
            entry.clarificationMatched ||= (missing.includes('city')
              && /(?:哪个|哪座|什么).{0,5}(?:城市|地方)|which (?:city|location)/iu.test(response.text))
              || (missing.includes('date') && /哪[一几]?天|哪日|which (?:day|date)/iu.test(response.text))
            updateDeliveryObservation(g, entry)
          }
          if (phase === 'interrupted') {
            response.invalidated = true
            if (response.liveResult && observingDelivery.has(response.liveResult.delivery)) {
              response.liveResult.renderedCaption = ''
              response.liveResult.weatherCaptionMatched = false
              response.liveResult.newsCaptionMatched = false
            }
            publishMessage(g, response.turn, response.message, { content: response.message.content,
              status: 'interrupted', responseId: id, reason: 'browser_stop_receipt' })
          }
          if (response.playbackEnded && response.outputClosed) scheduleClose(g, response.turn)
        }
        if (response?.turn && (phase === 'received' || phase === 'queued')) {
          record(response.turn, `voice.playback.${phase}`, { responseId: id, messageId: response.message?.messageId })
          return true
        }
        if (!response?.turn || (!response.voiced && phase !== 'interrupted')) return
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
        record(turn, `voice.playback.${phase}`, { responseId: id, messageId: response.message?.messageId, resultLinked: response.resultSpeech,
          interruptId: response.interruptId,
          ...(g.mode === 'live' ? { playback: playbackEvidence(response) } : {}),
          clientStopMs: phase === 'interrupted' && Number.isFinite(details.stopMs) && details.stopMs >= 0 && details.stopMs <= 10000
            ? details.stopMs : undefined,
        })
        return true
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
          ownerId, signal, clock, requestReceivedAt: turn.startedAt,
          timeZone: turn.timeZone, timeZoneSource: turn.timeZoneSource, locale: settings.locale,
          transcript: turn.transcript, publicSearch: settings.publicSearch, privateKnowledge: g.privateKnowledge,
          record(type, details) {
            if (type === 'backend.tool.invoked') turn.toolInvoked = (turn.toolInvoked || 0) + 1
            record(turn, type, { ...details, callId: entry.id })
          },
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
