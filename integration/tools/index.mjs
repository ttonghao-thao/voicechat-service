import { z } from 'zod'
import { getWeather } from './weather.mjs'
import { searchKnowledge } from './cuekb.mjs'
import { searchWeb } from './tavily.mjs'
import { ToolError } from './http.mjs'

export const toolDefinitions = {
  get_weather: {
    description: '查询已确认的城市当前天气或指定日期的预报。缺少城市时向用户澄清。',
    schema: z.strictObject({ city: z.string().trim().min(1).max(120), date: z.string().trim().min(1).max(32) }),
    invoke: getWeather, service: 'weather',
  },
  search_product_knowledge: {
    description: '在当前用户获授权的企业知识库中检索产品参数、手册和流程。',
    schema: z.strictObject({ query: z.string().trim().min(1).max(500) }),
    invoke: searchKnowledge, service: 'cuekb',
  },
  web_search: {
    description: '查询公开互联网资料。query 必须是用户本次输入中的原文片段，只能包含公开信息。',
    schema: z.strictObject({
      query: z.string().trim().min(3).max(400),
      freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
    }),
    invoke: searchWeb, service: 'tavily',
  },
}
export const toolNames = Object.keys(toolDefinitions)
export const realtimeTools = Object.entries(toolDefinitions).map(([name, spec]) => ({
  type: 'function', name, description: spec.description, parameters: z.toJSONSchema(spec.schema),
}))

export function toolFailure(errorCode, message, retryable = false) {
  return { ok: false, status: 'error', errorCode, message, retryable, sources: [] }
}

export function createBusinessTools(config, { fetchImpl = globalThis.fetch } = {}) {
  async function execute(name, args, context) {
    const spec = Object.hasOwn(toolDefinitions, name) ? toolDefinitions[name] : null
    if (!spec) return toolFailure('TOOL_UNKNOWN', '当前服务没有此工具。')
    const input = spec.schema.safeParse(args)
    if (!input.success) return toolFailure('TOOL_INVALID_ARGUMENTS', '工具参数缺失或无效。')
    if (!context?.ownerId || !context.signal) return toolFailure('TOOL_FORBIDDEN', '缺少可信执行身份。')
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(config.timeoutMs)])
    try {
      const data = await spec.invoke(input.data, { ...context, signal }, config[spec.service], fetchImpl)
      signal.throwIfAborted()
      const { sources = [], status, ...fields } = data
      const result = { ok: true, status, data: fields, sources, errorCode: null, retryable: false }
      if (Buffer.byteLength(JSON.stringify(result)) > 8192) {
        return toolFailure('TOOL_RESULT_TOO_LARGE', '完整查询结果超过语音链路的长度限制。')
      }
      return result
    } catch (error) {
      if (context.signal.aborted) return toolFailure('TOOL_CANCELLED', '查询已取消。')
      if (signal.aborted) return toolFailure('TOOL_TIMEOUT', '查询超时，请稍后重试。', true)
      if (error instanceof ToolError) return toolFailure(error.code, error.message, error.retryable)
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
