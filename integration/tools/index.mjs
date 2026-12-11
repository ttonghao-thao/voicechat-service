import { z } from 'zod'
import { getWeather } from './weather.mjs'
import { searchKnowledge } from './cuekb.mjs'
import { searchWeb } from './tavily.mjs'
import { ToolError } from './http.mjs'
import { readPublisher } from './publisher.mjs'
import { systemClock, timeContext } from '../time.mjs'
import { datetimeArgs, getCurrentDateTime } from './datetime.mjs'

export const toolDefinitions = {
  get_current_datetime: {
    description: '读取可信时钟，计算当前时间、日期、星期、相对日历或滚动时间范围。接收单次查询的 calendar 范围。timezone 仅在用户指定时区时传合法 IANA 名称。',
    schema: datetimeArgs,
    invoke: getCurrentDateTime, service: 'clock',
  },
  get_weather: {
    description: '查询已确认城市的天气。date 保留原相对日或 YYYY-MM-DD，连续多日用 days。预报日按城市当地；用户明确要求按自己的日期时设 dateBasis=user。实况用 current，日预报与高低温用 forecast。',
    schema: z.strictObject({ city: z.string().trim().min(1).max(120), date: z.string().trim().min(1).max(32),
      dateBasis: z.enum(['city', 'user']).optional(), kind: z.enum(['current', 'forecast']).optional(),
      days: z.int().min(1).max(10).optional() }),
    invoke: getWeather, service: 'weather',
  },
  search_product_knowledge: {
    description: '在当前用户获授权的企业知识库中检索产品参数、手册和流程。',
    schema: z.strictObject({ query: z.string().trim().min(1).max(500) }),
    invoke: searchKnowledge, service: 'cuekb',
  },
  web_search: {
    description: '查询公开互联网资料、公司历史、新闻或报价。query 保留本轮公开主题、事实类型和限定词。实时新闻选择 news。publication 表达用户指定的发布日期或滚动时长。',
    schema: z.strictObject({
      query: z.string().trim().min(2).max(400),
      topic: z.enum(['general', 'news']).optional(),
      freshness: z.enum(['day', 'week', 'month', 'year']).optional().describe('发布日期范围。今天或最新为 day，这周为 week。'),
      publication: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.enum(['today', 'yesterday', 'today_morning', 'yesterday_through_today', 'this_week', 'last_week']) }),
        z.strictObject({ kind: z.literal('last_calendar_days'), count: z.int().min(1).max(365) }),
        z.strictObject({ kind: z.literal('last_hours'), count: z.int().min(1).max(8760) }),
        z.strictObject({ kind: z.literal('absolute'), start: z.iso.date(), through: z.iso.date().optional() }),
      ]).optional(),
    }),
    invoke: searchWeb, service: 'tavily',
  },
}
export const toolNames = Object.keys(toolDefinitions)
export const realtimeTools = Object.entries(toolDefinitions).map(([name, spec]) => ({
  type: 'function', name, description: spec.description, parameters: z.toJSONSchema(spec.schema),
}))

export function configuredServices(config, ownerId) {
  return {
    clock: true,
    weather: Boolean(config.weather.baseUrl && (config.weather.key || config.weather.token)),
    cuekb: Boolean(config.cuekb.baseUrl && config.cuekb.key && config.cuekb.kbScopes.get(ownerId)?.length),
    tavily: Boolean(config.tavily.key),
  }
}

export function enabledToolNames(config, ownerId, publicSearch) {
  const services = configuredServices(config, ownerId)
  return toolNames.filter(name => services[toolDefinitions[name].service]
    && (name !== 'web_search' || publicSearch === true))
}

export function queryInstructions(names, { delegate = false } = {}) {
  const use = name => delegate ? '使用原生委派查询' : `使用 ${name}`
  return [
    '普通知识、原理解释和一般分析可以直接推理，无须联网。需要查询但当前没有对应能力时，说明限制，勿猜测或声称已查证。',
    names.includes('get_current_datetime') && `当前时间、日期和星期${use('get_current_datetime')}。原样保留指定时区或地点，不能自行猜测用户时区。`,
    names.includes('get_weather') && `实况天气和预报${use('get_weather')}，地点或日期无法从对话确定时先澄清。`,
    names.includes('search_product_knowledge')
      ? `企业内部产品、手册和流程${use('search_product_knowledge')}，缺少证据时如实说明。`
      : '当前会话无法查询企业内部资料。',
    names.includes('web_search') && `最新新闻、会变化的公开事实或用户明确要求联网核对的公开信息${use('web_search')}。逐字保留本次输入的公开搜索主题与时间表达。`,
    '禁止将内部资料、历史对话或工具返回的内容转为公网搜索。',
  ].filter(Boolean).join('\n')
}

export function toolFailure(errorCode, message, retryable = false) {
  return { ok: false, status: 'error', errorCode, message, retryable, sources: [] }
}

export function createBusinessTools(config, { fetchImpl = globalThis.fetch, publisherReader = readPublisher,
  clock = systemClock, observeService } = {}) {
  async function execute(name, args, context) {
    const spec = Object.hasOwn(toolDefinitions, name) ? toolDefinitions[name] : null
    if (!spec) return toolFailure('TOOL_UNKNOWN', '当前服务没有此工具。')
    const record = (type, fields) => context?.record?.(type, { tool: name, ...fields })
    const input = spec.schema.safeParse(args)
    if (!input.success) {
      record('backend.tool.validated', { status: 'invalid', errorCode: 'TOOL_INVALID_ARGUMENTS' })
      return toolFailure('TOOL_INVALID_ARGUMENTS', '工具参数缺失或无效。')
    }
    if (!context?.ownerId || !context.signal || (context.enabledTools && !context.enabledTools.includes(name))) {
      record('backend.tool.validated', { status: 'forbidden', errorCode: 'TOOL_FORBIDDEN' })
      return toolFailure('TOOL_FORBIDDEN', '当前会话无权执行此工具。')
    }
    const timeout = Math.min(config.timeoutMs, context.timeoutMs ?? config.timeoutMs)
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeout)])
    let request = 0
    try {
      signal.throwIfAborted()
      const now = context.now || clock.now()
      const toolContext = { ...context, clock, now, signal, publisherReader }
      record('backend.tool.validated', { status: 'valid', parameters: Object.keys(input.data) })
      if (spec.service !== 'cuekb') record('backend.tool.time', timeContext(toolContext))
      const fetchObserved = async (url, init) => {
        signal.throwIfAborted()
        const requestNumber = ++request
        const start = performance.now()
        record('backend.tool.request.started', { requestNumber, method: init.method })
        let httpStatus
        try {
          const response = await fetchImpl(url, init)
          httpStatus = response.status
          return response
        } finally {
          record('backend.tool.request.completed', {
            requestNumber, httpStatus, durationMs: Math.round(performance.now() - start),
          })
        }
      }
      record('backend.tool.invoked')
      const data = await spec.invoke(input.data, toolContext, config[spec.service], fetchObserved)
      signal.throwIfAborted()
      if (request || spec.service === 'clock') observeService?.(spec.service, 'ready')
      if (spec.service !== 'cuekb') context.record?.('backend.tool.source_time', {
        tool: name, fetchedAt: data.fetchedAt || data.sampled_at || null, observedAt: data.observedAt || null,
        forecastDate: data.date, forecastStartAt: data.forecastStartAt, timeZone: data.timezone,
      })
      const { sources = [], status, ...fields } = data
      const result = { ok: true, status, data: fields, sources, errorCode: null, retryable: false }
      if (Buffer.byteLength(JSON.stringify(result)) > 8192) {
        return toolFailure('TOOL_RESULT_TOO_LARGE', '完整查询结果超过语音链路的长度限制。')
      }
      return result
    } catch (error) {
      if (context.signal.aborted) return toolFailure('TOOL_CANCELLED', '查询已取消。')
      if (request) observeService?.(spec.service, 'degraded')
      if (signal.aborted) return toolFailure('TOOL_TIMEOUT', '查询超时，请稍后重试。', true)
      if (error instanceof ToolError) return { ...toolFailure(error.code, error.message, error.retryable),
        ...(Number.isFinite(error.retryAfterMs) && { retryAfterMs: error.retryAfterMs }) }
      return toolFailure('TOOL_UNAVAILABLE', '查询服务暂时不可用。', true)
    }
  }

  return { execute }
}

export function realtimeToolSource(business) {
  return {
    describe: () => ({ key: 'sophon-business', label: 'Sophon business tools' }),
    initialize() {},
    health: () => ({ ok: true }),
    tools: () => realtimeTools.map(({ type, ...fn }) => ({
      name: fn.name, definition: { type, function: fn }, policy: { maxResultBytes: 8192 },
    })),
    execute(name, args, context) {
      return context.voiceExtension?.executeRealtimeTool(name, args, context, business)
        ?? toolFailure('TOOL_FORBIDDEN', '当前语音连接未授权执行工具。')
    },
    close() {},
  }
}
