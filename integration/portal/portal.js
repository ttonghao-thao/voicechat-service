const get = id => document.getElementById(id)
const api = '/api/voicechat'
const profileForm = get('profile')
const filters = get('filters')
const evaluation = get('evaluation')
let page = 1
let selected = null
let noticeTimer
let loadGeneration = 0
let availableModes

function notice(message) {
  const element = get('notice')
  element.textContent = message
  element.hidden = false
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { element.hidden = true }, 4000)
}

async function request(path, method = 'GET', body) {
  const response = await fetch(api + path, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const json = await response.json().catch(() => ({}))
    throw new Error(json.error || `请求失败（${response.status}）`)
  }
  return response.json()
}

const guarded = task => () => task().catch(error => notice(error.message))
const nav = [...document.querySelectorAll('nav button')]
nav.forEach(button => button.addEventListener('click', () => {
  for (const item of nav) {
    get(item.dataset.page).hidden = item !== button
    if (item === button) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  }
  if (button.dataset.page === 'ops') guarded(loadTurns)()
}))

function updateProfile(profile) {
  const savedMode = profile.mode
  const mode = availableModes.includes(savedMode) ? savedMode : availableModes[0]
  for (const [name, value] of Object.entries(profile)) {
    const field = profileForm.elements.namedItem(name)
    if (!field) continue
    if (field.type === 'checkbox') field.checked = value
    else field.value = name === 'mode' ? mode : value
  }
  get('mode').textContent = mode === 'live' ? '下次会话 · Live' : '下次会话 · Realtime'
  get('mode-notice').hidden = savedMode === mode
}

profileForm.addEventListener('submit', event => {
  event.preventDefault()
  guarded(async () => {
    const value = Object.fromEntries(new FormData(profileForm))
    value.publicSearch = profileForm.elements.publicSearch.checked
    updateProfile(await request('/profile', 'PUT', value))
    notice('已保存。')
  })()
})
get('reset').addEventListener('click', guarded(async () => {
  updateProfile(await request('/profile', 'DELETE'))
  notice('已恢复默认设置。')
}))

function dateText(time, timeZone) {
  if (!time) return '不可用'
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'short', timeStyle: 'medium', ...(timeZone ? { timeZone } : {}),
  }).format(time)
}

const statusNames = { observing: '观测中', observed: '已观测', success: '执行成功', error: '失败', cancelled: '已取消', disconnected: '断开' }
const behaviorNames = { direct_response: '直接回答', delegation: '委派', function_call: '原生工具', no_response: '未响应', interrupted: '打断', unknown: '未知' }
const millis = value => Number.isFinite(value) ? `${value} ms` : '不可用'
const ratio = (count, total) => total ? `${Math.round(count * 1000 / total) / 10}%（${count}/${total}）` : '无样本'
const pairs = (node, values) => {
  node.replaceChildren(...values.map(([label, value]) => {
    const row = document.createElement('div')
    const term = document.createElement('dt')
    const desc = document.createElement('dd')
    term.textContent = label
    desc.textContent = value ?? '不可用'
    row.append(term, desc)
    return row
  }))
}

function query() {
  const params = new URLSearchParams()
  for (const [key, value] of new FormData(filters)) if (value) params.set(key, value)
  params.set('page', page)
  return params.toString()
}

async function loadTurns() {
  const current = ++loadGeneration
  const params = query()
  const result = await request(`/turns?${params}`)
  if (current !== loadGeneration) return
  get('export').href = `${api}/turns.jsonl?${params}`
  const { rows, total, pageSize, summary: s } = result
  const eligibleTools = s.toolStarted - s.toolCancelled
  pairs(get('summary'), [
    ['轮次', total], ['观测不完整', s.partial], ['委派轮次', s.delegations], ['原生工具轮次', s.functionCalls],
    ['后台无工具回答', ratio(s.backendDirect, s.backendCompleted)], ['工具成功', ratio(s.toolSucceeded, eligibleTools)],
    ['工具取消', s.toolCancelled], ['错误轮次', ratio(s.errors, s.turns)],
    ['首语音 P50 / P95', `${millis(s.firstVoice.p50Ms)} / ${millis(s.firstVoice.p95Ms)}，缺失 ${s.firstVoice.missing}`],
    ['委派召回', ratio(s.correctDelegation, s.evaluatedExpectedDelegation)],
    ['委派精确率', ratio(s.correctDelegation, s.evaluatedActualDelegation)],
    ['误委派', ratio(s.incorrectDelegation, s.evaluatedNoDelegation)],
    ['工具选择准确率', ratio(s.correctTools, s.evaluatedTools)],
    ['参数准确率', ratio(s.correctParameters, s.evaluatedParameters)],
    ['语音准确率', ratio(s.correctSpeech, s.evaluatedSpeech)],
    ['端到端成功率', ratio(s.successfulTasks, s.evaluatedTasks)],
  ])
  get('monitor-health').textContent = [
    ...(result.monitorDropped ? [`累计丢失 ${result.monitorDropped} 条监控写入。`] : []),
    ...(result.aggregateTruncated ? ['汇总采用最近 10,000 条符合筛选条件的轮次。'] : []),
  ].join(' ')
  get('rows').replaceChildren(...rows.map(turn => {
    const row = document.createElement('tr')
    const values = [
      dateText(turn.startedAt, turn.timeZone), turn.mode, turn.transcript || '不可用',
      behaviorNames[turn.behavior] || turn.behavior, turn.tools.join('、') || '—',
      statusNames[turn.status] || turn.status, millis(turn.firstVoiceMs),
      turn.finishedAt ? millis(turn.finishedAt - turn.startedAt) : '—',
    ]
    values.forEach(value => { row.insertCell().textContent = value })
    const button = document.createElement('button')
    button.textContent = '查看'
    button.addEventListener('click', guarded(() => loadDetail(turn.id)))
    row.insertCell().append(button)
    return row
  }))
  get('page-info').textContent = rows.length ? `第 ${page} 页 · ${total} 条` : '没有符合条件的记录'
  get('prev').disabled = page === 1
  get('next').disabled = page * pageSize >= total
}

async function loadDetail(id) {
  selected = id
  const turn = await request(`/turns/${encodeURIComponent(id)}`)
  if (selected !== id) return
  get('detail').hidden = false
  pairs(get('facts'), [
    ['轮次 ID', turn.id], ['会话 / 连接', `${turn.sessionId} / ${turn.connectionGeneration}`],
    ['模型', turn.model], ['观测 / 转写', `${turn.observation} / ${turn.asr}`],
    ['委派 / 任务', `${turn.delegationId || '—'} / ${turn.taskId || '—'}`], ['委派内容', turn.task || '不可用'],
    ['LLM 请求数', turn.llmCalls || 0], ['意图', turn.intent], ['后台分支', turn.processingRoute || turn.branch],
    ['任务执行', turn.executionState], ['业务结果', turn.businessStatus], ['实际进入工具', turn.toolInvoked],
    ['工具 HTTP 请求数', turn.toolRequests], ['答复', turn.answer || '不可用'],
    ['结果发送', dateText(turn.resultSentAt, turn.timeZone)], ['协议确认', dateText(turn.resultAcknowledgedAt, turn.timeZone)],
    ['交付状态', turn.deliveryState], ['结果语音归属', turn.deliveryAttribution], ['交付未确认原因', turn.deliveryFailureReason],
    ['语音事实', turn.spokenFacts], ['候选 PCM 渲染', millis(turn.resultCandidateRenderedPcmMs)],
    ['Sophon 交付错误码', turn.deliveryErrorCode],
    ['播放开始', dateText(turn.playbackStartedAt, turn.timeZone)], ['播放结束', dateText(turn.playbackCompletedAt, turn.timeZone)],
    ['结果播报延迟', millis(turn.resultVoiceMs)], ['错误码', turn.errorCode],
  ])
  get('events').replaceChildren(...turn.events.map(event => {
    const item = document.createElement('li')
    const { type, time, ...fields } = event
    item.textContent = `${dateText(time, turn.timeZone)} · ${type} · ${JSON.stringify(fields)}`
    return item
  }))
  evaluation.reset()
  for (const [name, value] of Object.entries(turn.evaluation || {})) {
    const field = evaluation.elements.namedItem(name)
    if (!field) continue
    if (name === 'expectedTools') {
      for (const option of field.options) option.selected = value?.includes(option.value) || false
    } else field.value = value ?? ''
  }
}

filters.addEventListener('submit', event => {
  event.preventDefault()
  page = 1
  guarded(loadTurns)()
})
get('prev').addEventListener('click', guarded(async () => { page--; await loadTurns() }))
get('next').addEventListener('click', guarded(async () => { page++; await loadTurns() }))
evaluation.addEventListener('submit', event => {
  event.preventDefault()
  guarded(async () => {
    if (!selected) return
    const fields = new FormData(evaluation)
    const bool = key => fields.get(key) === '' ? null : fields.get(key) === 'true'
    const expectedTools = fields.getAll('expectedTools')
    await request(`/turns/${encodeURIComponent(selected)}/evaluation`, 'PUT', {
      sampleId: fields.get('sampleId'), note: fields.get('note'), expectedBehavior: fields.get('expectedBehavior') || null,
      expectedTools: expectedTools.length ? expectedTools : null, expectedDelegation: bool('expectedDelegation'),
      parameterCorrect: bool('parameterCorrect'), spokenCorrect: bool('spokenCorrect'), taskSuccess: bool('taskSuccess'),
    })
    notice('评估已保存。')
    await loadTurns()
  })()
})
guarded(async () => {
  const [profile, status] = await Promise.all([request('/profile'), request('/status')])
  availableModes = status.availableModes
  const mode = profileForm.elements.mode
  for (const option of [...mode.options]) if (!availableModes.includes(option.value)) option.remove()
  mode.disabled = availableModes.length === 1
  updateProfile(profile)
  const liveWithoutBackend = status.mode === 'live' && !status.configured.llm
  get('backend-notice').hidden = !liveWithoutBackend
  if (liveWithoutBackend || !status.configured.tavily) {
    profileForm.elements.publicSearch.disabled = true
    get('public-search-label').textContent = liveWithoutBackend ? '启用后台后可使用已配置的公网检索。'
      : '公网检索未配置，本次部署无法使用 Tavily。'
  }
  get('ops-nav').hidden = !status.canMonitor
})()
