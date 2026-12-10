import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] || 'state/voice-evaluation')
const previous = process.argv[3] ? resolve(process.argv[3]) : null
const read = (base, name, fallback) => {
  const path = join(base, name)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback
}
const run = read(root, 'run.json', {})
const review = read(root, 'judgments.json', {})
const states = ['PASS', 'FAIL', 'BLOCKED', 'NOT_APPLICABLE', 'UNCERTAIN']
const textKey = value => (value || '').normalize('NFKC').replace(/\s+/gu, '')

function diagnose(folder, item, events, monitor, asr, judgment) {
  const turns = monitor.rows || []
  const service = existsSync(join(folder, 'sophon.jsonl'))
    ? readFileSync(join(folder, 'sophon.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const nativeAudio = monitor.nativeAudio || []
  const sources = read(folder, 'playback-sources.json', [])
  const anchor = item.inputs?.find(input => input.start)?.start || Date.parse(item.startedAt)
  const interruptions = events.filter(event => ['playback.clear', 'playback.cancelled', 'playback.interrupted', 'playback.error', 'playback.failed'].includes(event.type))
    .map(event => ({ type: event.type, responseId: event.responseId, responseIds: event.responseIds, interruptId: event.interruptId,
      reason: event.reason || event.message, sinceInputStartedMs: event.at - anchor }))
  const playback = (item.playback || []).map(track => {
    const blocks = read(folder, track.file.replace('.wav', '-timeline.json'), []).filter(block => block.active)
    const gaps = blocks.slice(1).flatMap((block, i) => {
      const start = blocks[i].at + track.blockMs
      return block.at - start >= 150 ? [{ sinceInputStartedMs: Math.round(start - anchor), durationMs: Math.round(block.at - start) }] : []
    })
    return { file: track.file, capturedMs: Math.round(read(folder, track.file.replace('.wav', '-timeline.json'), []).length * track.blockMs),
      activeMs: Math.round(blocks.length * track.blockMs), gaps }
  })
  const links = turns.map(turn => {
    const rows = turn.events || []
    const byType = type => rows.filter(event => event.type === type)
    const commentary = byType('diagnostic.commentary').at(-1)?.evidence?.content
    const result = byType('diagnostic.backend_result').at(-1)?.evidence?.answer
    const matchedService = turn.nativeSessionId && turn.delegationId
      ? service.filter(event => event.nativeSessionId === turn.nativeSessionId && event.delegationId === turn.delegationId) : []
    const thinker = matchedService.findLast(event => event.stage === 'thinker' && event.type === 'done')
    const comparisons = {
      tavilyToBackend: byType('diagnostic.tavily_response').length && result ? 'review_required' : 'missing_evidence',
      backendToCommentary: result && commentary ? textKey(result) === textKey(commentary) ? 'equal' : 'differs' : 'missing_evidence',
      commentaryToThinker: commentary && thinker?.text
        ? textKey(commentary) === textKey(thinker.text) ? 'equal' : 'review_required' : 'missing_evidence',
      thinkerToNativeAudio: thinker?.text && nativeAudio.some(track => track.turnId === turn.id && asr[track.file])
        ? 'review_required' : 'missing_evidence',
      nativeAudioToPlayback: nativeAudio.some(track => track.turnId === turn.id && asr[track.file])
        && playback.some(track => asr[track.file]) ? 'review_required' : 'missing_evidence',
    }
    return { sessionId: turn.sessionId, turnId: turn.id, nativeSessionId: turn.nativeSessionId,
      delegationId: turn.delegationId, taskId: turn.taskId, deliveryState: turn.deliveryState, deliveryFailureReason: turn.deliveryFailureReason,
      modelConsumption: turn.modelConsumption ?? 'unknown',
      callIds: [...new Set([...rows, ...matchedService].map(event => event.callId).filter(Boolean))],
      responseIds: [...new Set(rows.map(event => event.responseId).filter(Boolean))],
      messageIds: [...new Set(rows.map(event => event.messageId).filter(Boolean))],
      llmToCommentaryMs: turn.finishedAt && turn.resultSentAt ? turn.resultSentAt - turn.finishedAt : null,
      generated: byType('voice.output.generated'), receipt: byType('sophon.result.acknowledged').at(-1),
      upstreamStages: matchedService.map(({ at, stage, type, status, finishReason, callId }) => ({ at, stage, type, status, finishReason, callId })),
      comparisons: { ...comparisons, ...judgment?.chainComparisons?.[turn.id] }, incomplete: turn.eventsTruncated || byType('diagnostic.truncated').length > 0 }
  })
  const transport = nativeAudio.flatMap(track => track.forwarded.map(frame => {
    const received = item.inbound?.find(entry => entry.responseId === frame.responseId)
    return { responseId: frame.responseId, equalPcm: received ? received.sha256 === frame.sha256 : null }
  }))
  const connectionUnavailable = !item.inputs?.some(input => input.start)
    && events.some(event => event.type === 'voice.connection' && event.state === 'unavailable')
  const captureStoppedPlayback = item.windows?.some(window => !window.interrupt && !window.observed)
    && interruptions.some(event => event.type === 'playback.cancelled' && event.reason === 'voice_session_ended')
  const browserQueue = (item.inbound || []).map(track => {
    const phase = type => events.find(event => event.type === type && event.responseId === track.responseId)
    const received = phase('playback.received')
    const queued = phase('playback.queued')
    const started = phase('playback.started')
    const ended = phase('playback.ended')
    const interval = (left, right) => left && right ? right.at - left.at : null
    return { responseId: track.responseId, receiveToQueueMs: interval(received, queued), queueToStartMs: interval(queued, started),
      playbackElapsedMs: interval(started, ended), receivedPcmMs: Math.round(track.duration * 1000), renderedPcmMs: ended?.renderedPcmMs }
  })
  return { sessionId: item.sessionId, monitorHttp: monitor.http ?? item.monitorAccess, captureHttp: monitor.captureHttp ?? item.captureHttp,
    dropped: monitor.dropped, links, nativeAudio, transport, interruptions, playback,
    observationWindows: item.windows?.map(window => window.capture ?? null),
    scheduling: { browserQueue, sources: sources.length, maxScheduledAheadMs: sources.length ? Math.round(Math.max(...sources.map(source => source.leadMs))) : null,
      stoppedSources: sources.filter(source => source.stopAt !== undefined).length },
    completeness: judgment?.completeness ?? 'unverified',
    facts: judgment?.facts ?? 'unverified',
    faultModule: judgment?.faultModule ?? (connectionUnavailable ? 'Gateway → Sophon Live connection'
      : captureStoppedPlayback ? 'voice-evaluation stopped active playback'
        : transport.some(stream => stream.equalPcm === false) ? 'Gateway → browser PCM transport'
        : interruptions.some(event => event.reason === 'native_silence_after_overlap') ? 'VoiceChat Live playback invalidation'
          : null) }
}
const cases = readdirSync(root).sort().flatMap(id => {
  const folder = join(root, id)
  const item = read(folder, 'case.json', null)
  if (!item) return []
  const judgment = review.cases?.[id]
  const snapshots = read(folder, 'snapshots.json', [])
  const events = read(folder, 'wire.json', [])
  const taskDetails = read(folder, 'task-details.json', [])
  const monitor = read(folder, 'monitor.json', {})
  const files = readdirSync(folder)
  const asr = Object.fromEntries(files.filter(file => file.endsWith('-whisper.json')).map(file => [
    file.replace('-whisper.json', '.wav'),
    { text: read(folder, file, {}).transcription?.map(segment => segment.text.trim()).join(' '),
      raw: file },
  ]))
  const evidence = Object.fromEntries(['snapshots.json', 'wire.json', 'browser-errors.json', 'task-details.json',
    'monitor.json', 'playback-sources.json', 'sophon.jsonl'].filter(file => files.includes(file))
    .map(file => [file, id + '/' + file]))
  return [{ ...item, ...judgment, automatedState: item.state, automatedReason: item.reason, snapshots,
    files, evidence, asr, taskDetails, diagnosis: diagnose(folder, item, events, monitor, asr, judgment),
    events: events.filter(event => !['audio.delta','audio.append','transcript.delta'].includes(event.type)) }]
})
const counts = rows => Object.fromEntries(states.map(state => [state, rows.filter(row => row.state === state).length]))
function percentiles(numbers) {
  if (!numbers.length) return { n: 0, p50: null, p95: null, p99: null }
  const sorted = [...numbers].sort((a,b) => a-b)
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1]
  return { n: numbers.length, p50: percentile(0.50), p95: percentile(0.95), p99: percentile(0.99) }
}
const voice = cases.filter(row => Array.isArray(row.inputs))
const latency = voice.flatMap(row => (row.latency || []).flatMap((metrics, i) => {
  const input = row.inputs[i]
  return input?.start ? [{ ...metrics, id: row.id, turn: i + 1, hasToolIntent: Boolean(row.service || /^(TOOL|REG-WEATHER|TIME)-/.test(row.scenario)) }] : []
}))
const metric = (rows, key) => ({
  ...percentiles(rows.map(row => row[key]).filter(value => Number.isFinite(value) && value >= 0)),
  attempts: rows.length, early: rows.filter(row => Number.isFinite(row[key]) && row[key] < 0).length,
  missing: rows.filter(row => !Number.isFinite(row[key])).length,
})
const stops = voice.flatMap(row => row.interruptionReceipts || [])
const summary = {
  counts: counts(cases),
  sessionReadyMs: { ...percentiles(voice.map(row => row.readyMs).filter(value => Number.isFinite(value))),
    attempts: voice.length },
  playbackNonToolMs: metric(latency.filter(row => !row.hasToolIntent && !row.id.startsWith('DUPLEX-001')), 'playbackMs'),
  playbackToolIntentMs: metric(latency.filter(row => row.hasToolIntent), 'playbackMs'),
  receiveNonToolMs: metric(latency.filter(row => !row.hasToolIntent && !row.id.startsWith('DUPLEX-001')), 'clientReceiveMs'),
  playbackStopUpperMs: metric(stops.filter(stop => stop.trigger === 'client_stop'), 'browserStopUpperMs'),
  playbackStopDispatchMs: metric(stops, 'jsStopMs'),
  inputToInferredStopMs: metric(stops.filter(stop => stop.trigger === 'native_silence_after_overlap'), 'receivedAfterInputMs'),
}
const older = previous ? read(previous, 'report.json', {}) : {}
const compare = older.cases ? Object.fromEntries([...new Set([...cases, ...older.cases].map(row => row.scenario))].map(id => [
  id, { previous: counts(older.cases.filter(row => row.scenario === id)), current: counts(cases.filter(row => row.scenario === id)) },
])) : null
const report = { run, environment: read(root, 'environment.json', {}), summary, cases, comparison: compare, defects: review.defects || [],
  coverage: review.coverage || [], quality: review.quality || [], notes: review.notes || [] }
writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n')

const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]))
const link = (path, text) => '<a href="' + escape(path) + '">' + escape(text) + '</a>'
const pretty = value => '<pre>' + escape(JSON.stringify(value, null, 2)) + '</pre>'
function view(row) {
  const path = file => row.id + '/' + file
  const anchor = row.inputs?.find(input => input.start)?.start || Date.parse(row.startedAt)
  const audio = row.files.filter(file => /^(input|playback|received|native)-\d+\.wav$/.test(file))
    .sort((a,b) => a.localeCompare(b, 'en', { numeric: true })).map(file =>
    '<div class="track"><b>' + escape(file) + '</b><audio preload="none" controls src="' + escape(path(file)) + '"></audio>'
    + '<span>' + escape(row.asr[file]?.text) + '</span></div>').join('')
  const timeline = row.events.map(event => '<tr><td>' + ((event.at - anchor) / 1000).toFixed(3)
    + '</td><td>' + escape(event.direction + ' ' + event.type) + '</td><td>'
    + escape(event.content || event.message || event.reason || event.task?.summary || event.task?.id || event.responseId || '')
    + '</td></tr>').join('')
  return '<details class="case" data-state="' + escape(row.state) + '"><summary><strong>' + escape(row.id)
    + ' · ' + escape(row.name) + '</strong><span class="' + escape(row.state) + '">' + escape(row.state)
    + '</span></summary><p>' + escape(row.reason) + '</p><ul>'
    + row.required.map(requirement => '<li>' + escape(requirement) + '</li>').join('') + '</ul>'
    + (row.findings ? pretty(row.findings) : '')
    + '<h3>链路诊断</h3>' + pretty(row.diagnosis)
    + (row.exploration?.length ? '<h3>自主追问决策</h3>' + pretty(row.exploration) : '')
    + (row.taskDetails.length ? '<h3>当前账号可见的任务详情</h3>' + pretty(row.taskDetails) : '')
    + (audio ? '<h3>输入、浏览器播放与接收音频</h3>' + audio : '')
    + (row.snapshots.length ? '<h3>页面文字</h3>' + pretty(row.snapshots.map(snapshot => snapshot.messages)) : '')
    + (timeline ? '<h3>事件时间线</h3><div class="scroll"><table><thead><tr><th>相对输入开始（秒）</th><th>事件</th><th>内容或 ID</th></tr></thead><tbody>'
      + timeline + '</tbody></table></div>' : '')
    + '<p>' + row.files.filter(file => file.endsWith('.png') || row.evidence[file]
      || file.endsWith('-timeline.json') || file.endsWith('-whisper.json')).map(file => link(path(file), file)).join(' · ')
    + '</p></details>'
}
const coverage = report.coverage.map(row => '<tr><td>' + escape(row.id) + '</td><td>' + escape(row.name) + '</td><td>'
  + escape(row.status) + '</td><td>' + escape(row.detail) + '</td></tr>').join('')
const quality = report.quality.map(row => '<tr><td>' + escape(row.metric) + '</td><td>'
  + escape(row.successes + '/' + row.attempts) + '</td><td>' + escape(row.ci95) + '</td><td>'
  + escape(row.scope) + '</td></tr>').join('')
const defects = report.defects.map(row => '<article><h3>' + escape(row.id + ' · ' + row.severity + ' · ' + row.title)
  + '</h3><p>' + escape(row.observed) + '</p><p>' + escape(row.cause) + '</p><p>' + escape(row.followup)
  + '</p><p>' + (row.evidence || []).map(file => link(file, file)).join(' · ') + '</p></article>').join('')
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>VoiceChat 线上语音验收</title><style>
:root{font-family:system-ui,sans-serif;color:#1e2937;background:#f4f6fa}body{margin:0}main{max-width:1080px;margin:auto;padding:25px 20px 50px}header,section,.case{background:white;border:1px solid #dce2e9;border-radius:12px;padding:16px 20px;margin-bottom:12px}h1,h2,h3{line-height:1.25}a{color:#144eb2;overflow-wrap:anywhere}summary{cursor:pointer;display:flex;justify-content:space-between;gap:8px}article{border-top:1px solid #dce2e9}pre,.scroll{overflow:auto;max-height:380px}pre{white-space:pre-wrap;background:#f4f6fa;padding:10px}table{width:100%;border-collapse:collapse;text-align:left}th,td{border-bottom:1px solid #e3e8ef;padding:7px;overflow-wrap:anywhere}.track{display:grid;grid-template-columns:minmax(100px,150px) minmax(160px,290px) 1fr;gap:8px;align-items:center;margin:7px 0}audio{width:100%}.FAIL{color:#a72a25}.PASS{color:#18683b}.BLOCKED,.UNCERTAIN{color:#8b590e}select{font:inherit;padding:3px}@media(max-width:600px){.track{grid-template-columns:1fr}summary{display:block}}
</style><main><header><h1>VoiceChat 线上语音验收</h1><p>${escape(run.portal)} · ${escape(run.browser || 'chromium')} ${escape(run.chrome)} · ${escape(run.auth?.mode)} · ${escape(run.startedAt)}</p>
<p>${escape(Object.entries(summary.counts).map(([state,n]) => state + ' ' + n).join(' · '))}</p>
<p>${link('report.json','机器可读报告')}</p>
${report.notes.map(note => '<p>' + escape(note) + '</p>').join('')}</header>
${defects ? '<section><h2>已确认缺陷</h2>' + defects + '</section>' : ''}
${quality ? '<section><h2>专项结果</h2><table><thead><tr><th>指标</th><th>样本分子/分母</th><th>Wilson 95% 区间</th><th>口径</th></tr></thead><tbody>' + quality + '</tbody></table></section>' : ''}
<section><h2>时延</h2><p>单位毫秒。用户输入截止由 WAV 排程给出。首播放按浏览器采样块估计。提前和缺失保留计数。</p>${pretty(summary)}</section>
${coverage ? '<section><h2>测试矩阵</h2><table><thead><tr><th>维度</th><th>项目</th><th>状态</th><th>覆盖</th></tr></thead><tbody>' + coverage + '</tbody></table></section>' : ''}
${compare ? '<section><h2>版本或环境对比</h2>' + pretty(compare) + '</section>' : ''}
<h2>用例证据</h2><p><label>筛选状态 <select id="state"><option value="">全部</option>${states.map(state => '<option>' + state + '</option>').join('')}</select></label></p>
${cases.map(view).join('')}</main><script>
document.querySelector('#state').onchange = event => {
  const selected = event.target.value;
  document.querySelectorAll('.case').forEach(item => {item.hidden = Boolean(selected && item.dataset.state !== selected)});
};
</script></html>`
writeFileSync(join(root, 'report.html'), html)
