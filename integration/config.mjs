import { resolve } from 'node:path'
import { z } from 'zod'
import { validTimeZone } from './time.mjs'
export { validTimeZone } from './time.mjs'

export const modes = ['live', 'realtime']
export const providerKey = mode => `sophon-${mode}`
const text = (env, name) => String(env[name] || '').trim()

function required(env, name) {
  const value = text(env, name)
  if (!value) throw new Error(`${name} is required`)
  return value
}

function endpoint(env, name, protocols, optional = false) {
  const value = optional ? text(env, name) : required(env, name)
  if (!value) return ''
  const url = URL.parse(value)
  if (!url || !protocols.includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new Error(`${name} must be a ${protocols.join(' or ')} URL without embedded credentials or parameters`)
  }
  return url.href.replace(/\/+$/, '')
}

function integer(env, name, fallback, min, max) {
  const value = text(env, name)
  const number = value ? Number(value) : fallback
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`)
  }
  return number
}

function flag(env, name, fallback) {
  const value = text(env, name).toLowerCase()
  if (!value) return fallback
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error(`${name} must be true or false`)
}

function readJson(env, name, schema, fallback) {
  const value = text(env, name)
  if (!value) return fallback
  try {
    return schema.parse(JSON.parse(value))
  } catch {
    throw new Error(`${name} has an invalid JSON value`)
  }
}

const owner = z.string().regex(/^user_[A-Za-z0-9._-]{1,123}$/)
export const profileSchema = z.strictObject({
  mode: z.enum(modes),
  name: z.string().trim().min(1).max(50),
  // Existing SQLite profiles and cached forms may still send this property.
  greeting: z.unknown().optional(),
  instructions: z.string().trim().min(1).max(1600),
  style: z.string().trim().max(160),
  timeZone: z.string().trim().max(80).refine(value => !value || Boolean(validTimeZone(value))),
  publicSearch: z.boolean(),
}).transform(({ greeting, ...profile }) => profile)

export function loadSophonConfig(env = process.env) {
  return {
    liveUrl: endpoint(env, 'SOPHON_LIVE_URL', ['wss:', 'ws:']),
    realtimeUrl: endpoint(env, 'SOPHON_REALTIME_URL', ['wss:', 'ws:'], true),
    model: required(env, 'SOPHON_MODEL'),
    voice: text(env, 'SOPHON_VOICE'),
    liveKey: text(env, 'SOPHON_LIVE_API_KEY') || text(env, 'SOPHON_API_KEY'),
    realtimeKey: text(env, 'SOPHON_REALTIME_API_KEY') || text(env, 'SOPHON_API_KEY'),
    liveSampleRate: z.union([z.literal(16000), z.literal(24000)]).parse(
      integer(env, 'SOPHON_LIVE_PCM_RATE', 16000, 16000, 24000),
    ),
  }
}

export function loadAgentConfig(env = process.env) {
  const baseUrl = endpoint(env, 'LLM_BASE_URL', ['https:', 'http:'], true)
  const model = text(env, 'LLM_MODEL')
  const key = text(env, 'LLM_API_KEY')
  if (Boolean(baseUrl) !== Boolean(model) || (key && !baseUrl)) {
    throw new Error('Configure LLM_BASE_URL and LLM_MODEL together; LLM_API_KEY is optional')
  }
  const executionMode = text(env, 'AGENT_EXECUTION_MODE') || 'legacy'
  if (!['legacy', 'native'].includes(executionMode)) throw new Error('AGENT_EXECUTION_MODE must be legacy or native')
  const reasoningEffort = text(env, 'LLM_REASONING_EFFORT')
  if (reasoningEffort && !['none', 'low', 'medium', 'high'].includes(reasoningEffort)) {
    throw new Error('LLM_REASONING_EFFORT must be none, low, medium or high')
  }
  const timeoutMs = integer(env, 'AGENT_TIMEOUT_MS', 30000, 1000, 120000)
  return {
    baseUrl, model, key, configured: Boolean(baseUrl),
    executionMode, reasoningEffort, timeoutMs,
    maxSteps: integer(env, 'AGENT_MAX_STEPS', 5, 1, 12),
    maxToolCalls: integer(env, 'AGENT_MAX_TOOL_CALLS', 6, 1, 24),
    maxRepairs: integer(env, 'AGENT_MAX_REPAIRS', 1, 0, 2),
    maxToolRetries: integer(env, 'AGENT_MAX_TOOL_RETRIES', 1, 0, 2),
    resultReserveMs: integer(env, 'AGENT_RESULT_RESERVE_MS', Math.min(2000, Math.floor(timeoutMs / 2)), 0, timeoutMs - 100),
  }
}

export function effectiveVoiceMode(config, savedMode) {
  return config.voiceModes.includes(savedMode) ? savedMode : config.defaults.mode
}

export function loadToolConfig(env = process.env) {
  const kbScopes = readJson(env, 'CUEKB_OWNER_KB_IDS', z.record(owner, z.array(z.uuid()).min(1).max(50)), {})
  return {
    timeoutMs: integer(env, 'TOOL_TIMEOUT_MS', 8000, 100, 60000),
    weather: {
      baseUrl: endpoint(env, 'QWEATHER_API_BASE_URL', ['https:', 'http:'], true),
      key: text(env, 'QWEATHER_API_KEY'),
      token: text(env, 'QWEATHER_BEARER_TOKEN'),
    },
    cuekb: {
      baseUrl: endpoint(env, 'CUEKB_API_BASE_URL', ['https:', 'http:'], true),
      key: text(env, 'CUEKB_API_KEY'),
      kbScopes: new Map(Object.entries(kbScopes).map(([id, values]) => [id, [...new Set(values.map(value => value.toLowerCase()))]])),
      tokenBudget: integer(env, 'CUEKB_VOICE_TOKEN_BUDGET', 120, 32, 4096),
    },
    tavily: { key: text(env, 'TAVILY_API_KEY'), url: 'https://api.tavily.com/search' },
  }
}

export function loadAppPort(env = process.env) {
  return integer(env, 'APP_PORT', 1801, 0, 65535)
}

export function loadConfig(env = process.env) {
  const mode = text(env, 'SOPHON_MODE') || 'live'
  if (!modes.includes(mode)) throw new Error('SOPHON_MODE must be live or realtime')
  const secret = required(env, 'GATEWAY_AUTH_SECRET')
  if (secret.length < 32) throw new Error('GATEWAY_AUTH_SECRET must contain at least 32 characters')
  const access = readJson(env, 'GATEWAY_ACCESS_KEYS', z.array(z.strictObject({
    owner_id: owner,
    token: z.string().trim().min(24).max(256),
    label: z.string().max(80).optional(),
  })).min(1).max(100), [])
  if (!access.length) throw new Error('GATEWAY_ACCESS_KEYS must contain at least one owner credential')
  const adminOwners = new Set(text(env, 'MONITOR_ADMIN_OWNERS').split(',').map(value => value.trim()).filter(Boolean))
  if ([...adminOwners].some(id => !access.some(entry => entry.owner_id === id))) {
    throw new Error('MONITOR_ADMIN_OWNERS must reference configured Gateway owners')
  }
  const tools = loadToolConfig(env)
  const sophon = loadSophonConfig(env)
  if (mode === 'realtime' && !sophon.realtimeUrl) {
    throw new Error('SOPHON_REALTIME_URL is required when SOPHON_MODE is realtime')
  }
  return {
    host: text(env, 'APP_HOST') || '127.0.0.1',
    port: loadAppPort(env),
    stateDir: resolve(text(env, 'APP_STATE_DIR') || 'state'),
    origins: text(env, 'APP_ALLOWED_ORIGINS').split(',').map(value => value.trim()).filter(Boolean),
    gatewaySecret: secret,
    accessKeys: access,
    sophon,
    voiceModes: mode === 'live' ? ['live'] : modes,
    live: {
      captionMergeMs: integer(env, 'SOPHON_LIVE_CAPTION_MERGE_MS', 800, 120, 1500),
      deliveryTtlMs: integer(env, 'SOPHON_LIVE_RESULT_TTL_MS', 30000, 1000, 120000),
      resultHandoffMs: integer(env, 'SOPHON_LIVE_RESULT_HANDOFF_MS', 4500, 1000, 6000),
    },
    agent: loadAgentConfig(env),
    tools,
    monitor: {
      adminOwners,
      includeContent: flag(env, 'MONITOR_CONTENT_ENABLED', false),
      diagnosticsEnabled: flag(env, 'MONITOR_DIAGNOSTICS_ENABLED', false),
      retentionDays: integer(env, 'MONITOR_RETENTION_DAYS', 30, 1, 365),
    },
    defaults: {
      mode,
      name: '闹闹',
      instructions: '你是闹闹，一个开朗、幽默的语音伙伴，说话简短而自信，像朋友之间的聊天。',
      style: '自然口语，简短清晰，使用用户的语言。',
      timeZone: '',
      publicSearch: Boolean(tools.tavily.key),
    },
  }
}
