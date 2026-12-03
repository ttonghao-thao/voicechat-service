import { createSdkRunner } from '../integration/backend.mjs'
import { loadAgentConfig } from '../integration/config.mjs'

try {
  const config = loadAgentConfig()
  const signal = AbortSignal.timeout(config.timeoutMs)
  const calls = []
  const run = createSdkRunner(config, { execute: async (name, args) => {
    calls.push({ name, argumentKeys: Object.keys(args).sort() })
    return { ok: true, status: 'ok', data: { city: 'Beijing', condition: 'synthetic test data' }, sources: [] }
  } })
  for (const [sample, instruction, branch] of [
    ['direct', 'Briefly explain TCP vs UDP without tools.', 'direct_text'],
    ['tools', 'Use get_weather for Beijing today and state exactly what the tool returned.', 'tool_calls'],
  ]) {
    const result = await run({ instruction, context: { ownerId: 'user_probe', originalTask: instruction, enabledTools: ['get_weather'] }, signal })
    console.log(JSON.stringify({ sample, branch: result.branch, llmCalls: result.llmCalls, calls: [...calls] }))
    if (result.branch !== branch || (sample === 'tools' && !calls.some(call => call.name === 'get_weather'))) process.exitCode = 1
  }
} catch (error) {
  process.stderr.write(`LLM probe failed (${error.code || error.name})\n`)
  process.exitCode = 1
}
