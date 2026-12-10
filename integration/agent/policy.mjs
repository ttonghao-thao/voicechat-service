import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { toolDefinitions, toolFailure } from '../tools/index.mjs'
import { calendarDayOffset, currentDateTimeOnly } from '../time.mjs'
import { weatherDateOptions } from '../tools/weather.mjs'
import { businessStatus } from './result.mjs'

const clockTool = 'get_current_datetime'
const weatherTool = 'get_weather'
const publicTool = 'web_search'
const knowledgeTool = 'search_product_knowledge'
const clockQuestion = /现在几点|当地几点|几点了|(?:几月)?几[日号]|星期几|礼拜几|周几|(?:今天|明天|昨天|后天|前天)是.{0,6}(?:日期|星期|周|几号)|(?:现在|当前|当地|具体|精确)(?:的)?(?:日期|时间|时刻)|本周.{0,8}(?:几号|哪天)|(?:自然日|日历|日期|时区).{0,8}(?:怎么算|换算|计算|日期范围)|(?:计算|换算|核对).{0,12}(?:日期|时区|日历|时间范围)|\b(?:what (?:is (?:the )?)?(?:time|day|date)|what(?:'s| is) (?:today's date|the (?:time|date))|current (?:time|date)|day of the week|calendar (?:date|range)|what date (?:is|was) (?:today|yesterday|tomorrow))\b/iu
const weatherRequest = /天气|气温|最高温|最低温|降水|几度|多少度|(?:会|下不下)下?雨|\b(?:weather|forecast|temperature|will it rain)\b/iu
const forecastTheory = /为什么会|什么是|如何形成|预报原理|\b(?:why does|how does|what is a)\b/iu
const privateRequest = /内部|机密|知识库|产品手册|员工手册|内部流程|\b(?:internal|confidential|knowledge base|employee handbook|product manual)\b/iu
const publicFact = /新闻|要闻|股价|股票.{0,20}(?:价格|价|多少钱|收盘|报价|行情|走势)|交易日.{0,8}(?:收盘|报价)|市值|汇率|今日.{0,15}(?:比赛|比分)|(?:最新|最近|过去|上周|今天|昨天).{0,30}(?:消息|动态|进展|发布|版本|发生了什么.{0,12}事件)|\b(?:news|headlines|stock (?:price|quote)|share price|closing price|exchange rate|market cap|latest (?:news|release|version|updates?))\b/iu
const explicitSearch = /查询|查一下|查一查|查找|搜索|检索|搜一下|联网|网上查|查(?:一条|下|看|证)|(?:^|[，。\s])(?:请|帮我|麻烦你)?查(?=\p{L})|\b(?:look up|search|check online|verify online|browse)\b/iu
const historicalDate = /成立|创立|创办|创立于|什么时候发布|\b(?:found(?:ed|ing)|incorporat\w*|established)\b/iu
const calendarQuestion = /(?:什么|哪一?[天日周年]|哪几[天日]|几号).{0,8}(?:日期|范围)|(?:本周|上周|下周|今[年天]|昨[天日儿]|明[年天儿]|后天|(?:过去|最近).{0,12}(?:小时|自然日)).{0,8}(?:是哪[一几]?[天日周年]|什么日期|什么范围)|\b(?:which dates|what date range|weekday)\b/iu
const comparison = /哪个更|哪天更|更暖|更冷|更热|更凉|对比|相比|比较|\b(?:compare|which is (?:warmer|colder|hotter|cooler))\b/iu
const warmComparison = /更暖|更热|\b(?:warmer|hotter)\b/iu
const complexWeather = /适合|建议|出行计划|分析原因|\b(?:suitable|recommend|plan a|why|should i)\b/iu
const nearbyWeather = /^(?:我这里|这里|那边|附近|当地|我家|我这边|本地|这边|户外|室外|外面|看看|什么地方|哪个城市|(?:未来|接下来|过去|最近|这|那)[零一二两三四五六七八九十百几\d]*个?天)$/u
const queryOpening = /^(?:(?:请|帮我|给我|查一下|查询|查|看看|想知道)\s*)+/u
const mentionedWeatherDate = /(?:今天|今日|明天|明儿|后天|昨(?:天|日|儿)|前天|现在|\d{4}年\d{1,2}月\d{1,2}[日号]?)(?:的)?/gu
const bareWeather = /^(?:的)?(?:天气(?:预报)?|气温|室外温度)(?:(?:怎么样|如何|预报|是多少|多少度|几度|吗|呢))?$/u
const genericAnalysis = /^(?:请|帮我)?(?:委派给后台|交给后台|让后台|后台)?(?:做|进行|处理)?(?:一次|一个)?(?:复杂|详细|深入)?(?:分析|比较)[。！？.!?]*$/u
const analysisScope = /(?:比较|对比|差异|区别|为什么|如何|举例|实例|\b(?:compare|difference|why|how|example)\b)/iu
const diagnosticIntent = { [clockTool]: 'DATETIME', [weatherTool]: 'WEATHER', [publicTool]: 'WEB_SEARCH',
  [knowledgeTool]: 'PRODUCT_KNOWLEDGE' }

const weatherWording = text => text.normalize('NFKC').replace(queryOpening, '').replace(mentionedWeatherDate, '')
  .replace(/[\s。！？?]+/gu, '')

export function substantiveAnalysis(text, request) {
  const answer = text?.trim()
  if (!answer) return false
  const key = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  if (key(answer) === key(request) || (answer.length < 100 && /[?？]$/u.test(answer))) return false
  return !(/^[^。！？!?，,；:：.]{1,45}(?:分析|比较|对比|说明|解释|简介|概述|解析|答疑)[。.]?$/u.test(answer)
    || /^(?:here is|analysis of|comparison of|overview of) [^.?!]{1,110}[.]?$/iu.test(answer))
}

export function requestProfile(context) {
  const inputs = [context.originalTask, context.transcript].filter(Boolean)
  const text = context.transcript || context.originalTask || ''
  const combined = inputs.join('\n')
  const clockOnly = inputs.length > 0 && inputs.every(currentDateTimeOnly)
  const clock = clockOnly || ((clockQuestion.test(combined) || calendarQuestion.test(combined)) && !historicalDate.test(combined))
  const weatherDates = weatherDateOptions(text)
  const dateComparison = weatherDates.length && /更(?:冷|暖|热|凉)|\b(?:warmer|colder|cooler|hotter)\b/iu.test(combined)
  const weather = Boolean(context.weatherContinuation || dateComparison) || (weatherRequest.test(combined) && !forecastTheory.test(combined))
  const location = weather && weatherWording(text).match(/^([\p{Script=Han}]{2,14}?)(?:的)?(?:天气|气温|最高温|最低温)/u)?.[1]
  const knowledge = privateRequest.test(combined)
  const publicQuery = publicFact.test(combined)
    || (!clock && !weather && !knowledge && explicitSearch.test(combined))
  const required = new Set()
  if (clock) required.add(clockTool)
  if (weather) required.add(weatherTool)
  if (knowledge) required.add(knowledgeTool)
  if (publicQuery) required.add(publicTool)
  return {
    text, nativeTask: context.originalTask || '', clockOnly, required, knowledge, compareWeather: weather && comparison.test(combined),
    warmer: warmComparison.test(combined), complexWeather: weather && complexWeather.test(combined),
    weatherDates: new Set(weatherDates.map(date => calendarDayOffset(date) ?? date)).size,
    hasWeatherLocation: Boolean(location && !nearbyWeather.test(location)),
    missingWeatherCity: weather && !context.weatherContinuation?.city && !context.confirmedWeatherInputs?.length
      && inputs.length > 0 && inputs.every(input => bareWeather.test(weatherWording(input))),
    missingAnalysisSubject: genericAnalysis.test(context.originalTask?.trim() || '')
      && (!context.transcript || (!analysisScope.test(context.transcript) && context.transcript.length <= 32)),
    intent: required.size === 1 ? diagnosticIntent[[...required][0]] : required.size ? 'REASONING' : 'GENERAL_QA',
  }
}

const repairableCodes = new Set(['TOOL_REQUEST_MISMATCH', 'TOOL_INVALID_ARGUMENTS', 'PUBLIC_SEARCH_RESTRICTED',
  'AGENT_TOOL_BATCH_CONFLICT', 'AGENT_TOOL_CALL_REUSED', 'AGENT_EVIDENCE_REQUIRED', 'AGENT_COMPLETION_INVALID'])
const safeId = id => typeof id === 'string' && /^[\w.:-]{1,180}$/u.test(id) ? id : randomUUID()

export function createToolPolicy({ context, business, activity, budget, request }) {
  const evidence = []
  const outcomes = []
  const cached = new Map()
  const toolCallIds = new Set()
  let serial = Promise.resolve()
  let batch = []
  let rejection
  let searchFinished = false
  let terminal
  let flags
  const canUse = name => context.enabledTools?.includes(name) && (context.canUseTool?.(name) ?? true)
  const isPrivate = () => request.knowledge || flags?.private || context.isPrivate?.()
  const activeTools = names => names.filter(name => !searchFinished && !isPrivate() || name !== publicTool)
  function observeNonExecution(name, id, result, cached = false) {
    const stamp = new Date().toISOString()
    evidence.push({ tool: name, toolCallId: id, value: result, status: businessStatus(result), executed: false,
      startedAt: stamp, completedAt: stamp, durationMs: 0, cached })
  }
  const reject = (name, id, code, message) => {
    const result = toolFailure(code, message)
    rejection = { value: result, status: businessStatus(result), repairable: repairableCodes.has(code) }
    budget.count('toolRejections')
    observeNonExecution(name, id, result)
    context.record?.('backend.tool.rejected', { tool: name, callId: id, errorCode: code, executed: false })
    return result
  }
  function beginStep() {
    batch = []
    rejection = null
    flags = { private: false, conflict: false, repeatedId: false }
  }
  function observeCalls(calls) {
    const controls = calls.filter(call => call.toolName === 'complete_response')
    flags.conflict = controls.length > 0 && calls.length !== 1
    flags.private = calls.some(call => call.toolName === knowledgeTool)
    const ids = calls.map(call => call.toolCallId)
    flags.repeatedId = new Set(ids).size !== ids.length || ids.some(id => toolCallIds.has(id))
    ids.forEach(id => toolCallIds.add(id))
  }
  const conflict = (name, id) => flags?.repeatedId
    ? reject(name, id, 'AGENT_TOOL_CALL_REUSED', '工具调用标识重复，请重新选择。')
    : flags?.conflict ? reject(name, id, 'AGENT_TOOL_BATCH_CONFLICT', '工具查询与直接结束必须分开。') : null

  async function invoke(name, args, id) {
    let executed = false
    const start = performance.now()
    const startedAt = new Date().toISOString()
    const requestSignal = budget.signal
    requestSignal.throwIfAborted()
    context.record?.('backend.tool.started', { tool: name, callId: id })
    activity({ id, kind: 'tool', label: name, status: 'running' })
    let value
    try {
      value = await business.execute(name, args, {
        ...context, signal: requestSignal, privateKnowledge: isPrivate(), timeoutMs: budget.remainingMs(),
        capture: (point, details) => context.capture?.(point, details, { callId: id }),
        record(event, details) {
          if (!executed && (event === 'backend.tool.request.started'
            || (name === clockTool && event === 'backend.tool.invoked'))) {
            executed = true
            budget.count('toolExecutions')
          }
          context.record?.(event, { ...details, callId: id })
        },
      })
    } finally {
      const status = requestSignal.aborted ? 'cancelled' : value?.ok ? value.status : 'error'
      context.record?.('backend.tool.completed', { tool: name, callId: id, status,
        businessStatus: requestSignal.aborted ? 'cancelled' : value && businessStatus(value),
        executed, durationMs: Math.round(performance.now() - start), errorCode: value?.errorCode,
        sourceCount: value?.sources?.length, forecastDate: name === weatherTool ? value?.data?.date : undefined,
        publishedAt: name === publicTool ? value?.sources?.map(source => source.publishedAt).filter(Boolean) : undefined,
      })
      activity({ id, kind: 'tool', label: name, status: value?.ok && !requestSignal.aborted ? 'completed' : 'failed' })
    }
    requestSignal.throwIfAborted()
    const outcome = { tool: name, toolCallId: id, value, status: businessStatus(value), executed,
      startedAt, completedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - start),
      ...(name === weatherTool && value.ok && ['ok', 'partial'].includes(value.status) && { confirmedInputs: args }),
    }
    evidence.push(outcome)
    return outcome
  }

  async function execute(name, args, sdkId) {
    const id = safeId(sdkId)
    budget.signal.throwIfAborted()
    const conflictResult = conflict(name, id)
    if (conflictResult) return conflictResult
    if (!canUse(name)) return reject(name, id, 'TOOL_FORBIDDEN', '当前会话没有启用这项查询。')
    const parsed = toolDefinitions[name].schema.safeParse(args)
    if (!parsed.success) return reject(name, id, 'TOOL_INVALID_ARGUMENTS', '工具参数缺失或无效。')
    if (!request.required.has(name)) return reject(name, id, 'TOOL_REQUEST_MISMATCH', '该工具与当前请求的事实需求不符。')
    if (name === publicTool && (isPrivate() || !context.publicSearch)) {
      return reject(name, id, 'TOOL_FORBIDDEN', '当前请求不能使用公开搜索。')
    }
    if (!budget.take('toolAttempts')) return reject(name, id, 'AGENT_TOOL_LIMIT', '本次查询达到工具调用上限。')
    const fingerprint = JSON.stringify([name, parsed.data], (_, value) =>
      typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : value)
    if (cached.has(fingerprint)) {
      budget.count('cacheHits')
      context.record?.('backend.tool.cached', { tool: name, callId: id, executed: false })
      observeNonExecution(name, id, cached.get(fingerprint), true)
      return cached.get(fingerprint)
    }
    if (name === publicTool && searchFinished) return toolFailure('AGENT_SEARCH_FINISHED', '本轮公开搜索已经结束。')
    if (name === knowledgeTool) context.markPrivate?.()
    let result = await invoke(name, parsed.data, id)
    const waitMs = Math.max(100, result.value.retryAfterMs ?? 0)
    if (result.value.retryable && canUse(name) && budget.remainingMs() > waitMs + 100
      && budget.available('toolAttempts') && budget.take('retries')) {
      await delay(waitMs, undefined, { signal: budget.signal })
      if (canUse(name) && budget.take('toolAttempts')) {
        context.record?.('backend.tool.retry', { tool: name, callId: id, errorCode: result.value.errorCode, waitMs })
        result = await invoke(name, parsed.data, randomUUID())
      }
    }
    const { value } = result
    if (name === publicTool && value.errorCode !== 'PUBLIC_SEARCH_RESTRICTED') searchFinished = true
    if (repairableCodes.has(value.errorCode)) rejection = { value, status: result.status, repairable: true }
    else {
      batch.push(result)
      outcomes.push(result)
    }
    if (['success', 'partial', 'no_result', 'unsupported'].includes(result.status)) cached.set(fingerprint, value)
    // The backoff interval is process policy and need not enter model context.
    const { retryAfterMs, ...modelResult } = value
    return modelResult
  }

  function complete(input, { toolCallId }) {
    const conflictResult = conflict('complete_response', safeId(toolCallId))
    if (conflictResult) return conflictResult
    budget.signal.throwIfAborted()
    budget.count('controlCalls')
    const clarification = input.route === 'clarification'
    if (clarification ? !input.missing?.length : input.missing?.length) {
      return reject('complete_response', safeId(toolCallId), 'AGENT_COMPLETION_INVALID', '请为澄清指明缺失条件。')
    }
    if (request.required.size && !clarification) {
      return reject('complete_response', safeId(toolCallId), 'AGENT_EVIDENCE_REQUIRED', '当前请求需要实际查询结果。')
    }
    if (!clarification && !substantiveAnalysis(input.message, request.text)) {
      return reject('complete_response', safeId(toolCallId), 'AGENT_COMPLETION_INVALID', '请给出能直接播报的完整结论和必要解释。')
    }
    if (clarification && request.required.has(weatherTool)) {
      // The weather adapter permits a local-today default. Never ask for a
      // date the caller already gave, or for a city confirmed on this turn.
      const missing = input.missing.filter(field => (field !== 'city' || !(context.weatherContinuation?.city || request.hasWeatherLocation))
        && (field !== 'date' || (!request.weatherDates && /哪[一几]?天|哪日|某[天日]|which (?:day|date)/iu.test(request.text))))
      if (!missing.length || missing.some(field => !['city', 'date'].includes(field))) {
        return reject('complete_response', safeId(toolCallId), 'AGENT_COMPLETION_INVALID', '请核对已给出的天气条件。')
      }
      terminal = { ...input, missing, message: missing.includes('city')
        ? '请问想查询哪个城市的天气？' : '请问想查哪一天的天气？' }
    } else {
      terminal = clarification ? { ...input, message: [...input.message].slice(0, 300).join('') } : input
    }
    return { accepted: true }
  }

  return {
    beginStep, observeCalls, canUse, activeTools, complete, evidence, outcomes,
    observeInvalid(call) {
      const name = Object.hasOwn(toolDefinitions, call.toolName) ? call.toolName : 'unknown'
      const id = safeId(call.toolCallId)
      const result = toolFailure('TOOL_INVALID_ARGUMENTS', '模型工具调用未通过 SDK 校验。')
      budget.count('toolRejections')
      observeNonExecution(name, id, result)
      context.record?.('backend.tool.rejected', { tool: name, callId: id, errorCode: result.errorCode, executed: false })
    },
    get batch() { return batch },
    get rejection() { return rejection },
    get terminal() { return terminal },
    execute(name, args, { toolCallId }) {
      // The SDK invokes sibling execute callbacks concurrently. The chained
      // operations re-check authorization and budget just before each query.
      const next = serial.then(() => execute(name, args, toolCallId))
      serial = next.catch(() => {})
      return next
    },
  }
}
