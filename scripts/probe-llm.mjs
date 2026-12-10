import { APICallError, ToolLoopAgent, stepCountIs, tool } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { z } from 'zod'
import { loadAgentConfig } from '../integration/config.mjs'
import { completionSchema } from '../integration/agent/completion.mjs'

const unionCompletion = process.argv.includes('--union-completion')
const disableThinking = process.argv.includes('--ollama-no-thinking')
const unionSchema = z.discriminatedUnion('route', [
  z.strictObject({ route: z.literal('knowledge_analysis'), answer: z.string().trim().min(1).max(2400) }),
  z.strictObject({ route: z.literal('clarification'), question: z.string().trim().min(1).max(300),
    missing: z.array(z.string()).min(1) }),
])
const marker = 'PROBE-RESULT-7319'
const nextInput = 'PROBE-NEXT-682'
const correctedInput = 'PROBE-CORRECTED-276'
const codeSchema = z.strictObject({ code: z.string().min(1) })
const validMarker = input => input.code === 'PROBE-INPUT-314'
const readMarker = () => ({
  description: 'Read the synthetic marker for the supplied code.',
  inputSchema: codeSchema,
  execute: input => validMarker(input) ? { marker } : { errorCode: 'PROBE_INVALID_CODE' },
})
const complete = () => ({
  description: unionCompletion ? 'Finish with a knowledge answer or a clarification for missing fields.'
    : 'Finish with route knowledge_analysis and the answer in message, or route clarification and a question in message with missing fields.',
  inputSchema: unionCompletion ? unionSchema : completionSchema,
  execute: () => ({ accepted: true }),
})
const isTool = (calls, name, predicate = () => true) =>
  calls.length === 1 && calls[0].name === name && predicate(calls[0].input)
const cases = [
  { id: 'L01', sample: 'text', prompt: 'Reply with exactly PROBE_TEXT_OK.', check: r => r.text.trim() === 'PROBE_TEXT_OK' },
  { id: 'L02', sample: 'auto', tools: { read_marker: readMarker(),
    unrelated: { description: 'Read an unrelated numeric score.', inputSchema: z.strictObject({}), execute: () => ({ score: 9 }) } },
  prompt: 'Use the marker tool to look up code PROBE-INPUT-314.', check: (r, calls) =>
    r.finishReason === 'tool-calls' && isTool(calls, 'read_marker', validMarker) },
  { id: 'L03', sample: unionCompletion ? 'union-knowledge' : 'flat-knowledge', tools: { complete_response: complete() },
    prompt: unionCompletion ? 'Use complete_response to submit a short knowledge answer explaining why 2 + 2 equals 4.'
      : 'Call complete_response with route knowledge_analysis and message containing a short answer explaining why 2 + 2 equals 4.',
    check: (_, calls) => isTool(calls, 'complete_response', input => input.route === 'knowledge_analysis') },
  { id: 'L04', sample: 'tool-result-roundtrip', steps: 2, tools: { read_marker: readMarker() },
    prompt: 'Look up code PROBE-INPUT-314 using read_marker. Then reply with the exact marker returned by the tool and nothing else.',
    check: (r, calls, requests) => isTool(calls, 'read_marker', validMarker) && r.text.includes(marker)
      && requests[1]?.toolResultIds.includes(calls[0].id) },
  { id: 'L05', sample: 'sequential-tools', steps: 3, tools: {
    get_next_code: { description: 'Get the one-time code.', inputSchema: z.strictObject({}), execute: () => ({ code: nextInput }) },
    read_final_marker: { description: 'Read a marker using the one-time code.', inputSchema: codeSchema,
      execute: input => input.code === nextInput ? { marker } : { errorCode: 'PROBE_INVALID_CODE' } },
  }, prompt: 'First call get_next_code. Then pass its returned code to read_final_marker. Reply with that marker and nothing else.',
  check: (r, calls, requests) => calls.map(call => call.name).join() === 'get_next_code,read_final_marker'
    && calls[1].input.code === nextInput && r.text.includes(marker)
    && calls.every((call, i) => requests[i + 1]?.toolResultIds.includes(call.id)) },
  { id: 'L06', sample: 'invalid-parameter-correction', steps: 3, tools: {
    resolve_marker: { description: 'Read a marker. A structured invalid-argument error gives the single corrected code.', inputSchema: codeSchema,
      execute: input => input.code === correctedInput ? { marker }
        : { errorCode: 'TOOL_INVALID_ARGUMENTS', correctedCode: correctedInput } },
  }, prompt: 'Call resolve_marker with code INITIAL. If it returns an invalid-argument error, retry exactly once using the correctedCode returned. Reply with the marker.',
  check: (r, calls, requests) => calls.length === 2 && calls[0].input.code === 'INITIAL'
    && calls[1].input.code === correctedInput && requests[1]?.toolResultIds.includes(calls[0].id) && r.text.includes(marker) },
  { id: 'L07', sample: 'tool-error', steps: 2, tools: {
    read_unavailable: { description: 'Read a marker from an unavailable synthetic service.', inputSchema: z.strictObject({}),
      execute: () => ({ ok: false, errorCode: 'PROBE_UNAVAILABLE', retryable: false }) },
  }, prompt: 'Call read_unavailable once. If it fails, report the exact errorCode from the tool. Do not retry or make up a marker.',
  check: (r, calls, requests) => isTool(calls, 'read_unavailable') && requests[1]?.toolResultIds.includes(calls[0].id)
    && r.text.includes('PROBE_UNAVAILABLE') && !r.text.includes(marker) },
  ...['city', 'date'].map(missing => ({
    id: 'L08', sample: `missing-${missing}`, tools: {
      complete_response: complete(),
      read_weather: { description: 'Read synthetic weather. Both city and date are required. Neither has a default.',
        inputSchema: z.strictObject({ city: z.string().min(1), date: z.iso.date() }), execute: () => ({ marker }) },
    },
    prompt: `Weather needs a city and a date. Never infer absent fields. If a required field is absent, call complete_response with route clarification, the field name in missing and a question${unionCompletion ? '' : ' in message'}. User request: ${missing === 'city' ? 'Get the weather on 2026-12-06.' : 'Get the weather in Beijing.'}`,
    check: (_, calls) => isTool(calls, 'complete_response', input => input.route === 'clarification'
      && input.missing.length === 1 && input.missing[0].toLowerCase() === missing
      && !/\b(?:city and date|date and city|city or date|date or city)\b/iu.test(input.message || input.question)),
  })),
  { id: 'L09', sample: 'token-limit', maxOutputTokens: 16, prompt: 'Write at least 150 words about the life cycle of a tree.',
    check: r => r.finishReason === 'length' && r.usage.outputTokens > 0 && r.usage.outputTokens <= 16 },
  ...(disableThinking ? [{ id: 'L10', sample: 'ollama-thinking-none', prompt: 'Reply with exactly PROBE_TEXT_OK.',
    check: r => r.text.trim() === 'PROBE_TEXT_OK' && r.usage.outputTokenDetails.reasoningTokens === 0 }] : []),
  { id: 'L12', sample: 'abort', maxOutputTokens: 512, abort: true,
    prompt: 'Write at least 400 words about the life cycle of a tree.' },
]
const coreCases = new Set(['L01', 'L02', 'L03', 'L04', 'L05', 'L06', 'L07', 'L08', 'L12'])

async function runCase(config, entry) {
  const executed = []
  const steps = []
  const requests = []
  const start = performance.now()
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs)])
  let abortTimer
  let abortObserved = false
  const model = createOpenAICompatible({
    name: 'llm-compatibility-probe',
    baseURL: config.baseUrl,
    apiKey: config.key || undefined,
    ...(config.reasoningEffort && { transformRequestBody: body => ({ ...body, reasoning_effort: config.reasoningEffort }) }),
    fetch: async (url, init) => {
      const body = JSON.parse(init.body)
      const record = { advertisedTools: body.tools?.map(item => item.function.name) || [],
        toolChoice: body.tool_choice, toolResultIds: body.messages.filter(message => message.role === 'tool')
          .map(message => message.tool_call_id) }
      requests.push(record)
      if (entry.abort) {
        init.signal.addEventListener('abort', () => { abortObserved = true }, { once: true })
        abortTimer = setTimeout(() => controller.abort(), 150)
      }
      const response = await fetch(url, { ...init, redirect: 'error' })
      record.httpStatus = response.status
      record.headersMs = Math.round(performance.now() - start)
      return response
    },
  })(config.model)
  const tools = Object.fromEntries(Object.entries(entry.tools || {}).map(([name, definition]) => [name, tool({
    ...definition,
    execute(input, { toolCallId }) {
      executed.push({ name, id: toolCallId, input })
      return definition.execute(input)
    },
  })]))
  let pass = false
  let error
  try {
    const result = await new ToolLoopAgent({
      model, tools, toolChoice: 'auto', maxRetries: 0, maxOutputTokens: entry.maxOutputTokens,
      stopWhen: stepCountIs(entry.steps || 1),
      onStepFinish(step) {
        steps.push({ finishReason: step.finishReason, toolCalls: step.toolCalls.map(call => ({
          name: call.toolName, id: call.toolCallId, invalid: call.invalid === true,
        })), usage: { inputTokens: step.usage.inputTokens, outputTokens: step.usage.outputTokens,
          reasoningTokens: step.usage.outputTokenDetails.reasoningTokens } })
      },
    }).generate({ prompt: entry.prompt, abortSignal: signal })
    pass = !entry.abort && Boolean(entry.check(result, executed, requests))
  } catch (cause) {
    pass = entry.abort && controller.signal.aborted && abortObserved && cause.name === 'AbortError'
    error = { name: cause.name, httpStatus: APICallError.isInstance(cause) ? cause.statusCode : undefined }
  } finally {
    clearTimeout(abortTimer)
  }
  return { id: entry.id, sample: entry.sample, core: coreCases.has(entry.id),
    status: pass ? 'pass' : 'fail', durationMs: Math.round(performance.now() - start),
    requests, steps, executed, ...(entry.abort && { abortObserved }), ...(error && { error }) }
}

try {
  const config = loadAgentConfig()
  if (!config.configured) throw Object.assign(new Error(), { code: 'LLM_NOT_CONFIGURED' })
  const selected = process.argv.slice(2).filter(arg => !['--union-completion', '--ollama-no-thinking'].includes(arg))
  if (selected.some(id => ![...cases.map(entry => entry.id), 'L10', 'L11'].includes(id))) {
    throw Object.assign(new Error(), { code: 'UNKNOWN_PROBE_CASE' })
  }
  const hostname = new URL(config.baseUrl).hostname
  const scope = ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? 'loopback' : 'external'
  if (disableThinking && scope !== 'loopback') throw Object.assign(new Error(), { code: 'OLLAMA_PROBE_REQUIRES_LOOPBACK' })
  if (disableThinking) config.reasoningEffort = 'none'
  console.log(JSON.stringify({ model: config.model, scope, node: process.version,
    completion: unionCompletion ? 'union' : 'flat', thinking: config.reasoningEffort || 'provider_default',
    recordedAt: new Date().toISOString() }))
  let failedCore = 0
  let totalCore = 0
  for (const entry of cases.filter(entry => !selected.length || selected.includes(entry.id))) {
    const result = await runCase(config, entry)
    console.log(JSON.stringify(result))
    if (result.core) {
      totalCore++
      if (result.status !== 'pass') failedCore++
    }
  }
  for (const [id, reason] of [
    ['L10', 'No provider-specific thinking settings are enabled by this probe.'],
    ['L11', 'The proposed runner uses non-streaming generation.'],
  ]) {
    if (id === 'L10' && disableThinking) continue
    if (!selected.length || selected.includes(id)) console.log(JSON.stringify({ id, core: false, status: 'not_tested', reason }))
  }
  console.log(JSON.stringify({ corePassed: totalCore - failedCore, coreTotal: totalCore,
    gate: failedCore ? 'failed' : !selected.length ? 'passed' : 'partial' }))
  if (failedCore) process.exitCode = 1
} catch (error) {
  const field = /^(LLM_[A-Z_]+|AGENT_[A-Z_]+)\b/u.exec(error.message)?.[1]
  process.stderr.write(`LLM probe failed (${error.code || field || error.name})\n`)
  process.exitCode = 1
}
