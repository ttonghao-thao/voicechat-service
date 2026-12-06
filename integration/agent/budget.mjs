export function executionBudget(config, context, signal) {
  const started = performance.now()
  const deadline = Math.min(context.deadline ?? Infinity, started + config.timeoutMs)
  // Preserve a useful execution window for existing configurations below 4s.
  const reserve = config.resultReserveMs ?? Math.min(2000, Math.floor(config.timeoutMs / 2))
  const remainingMs = () => Math.max(0, Math.floor(deadline - reserve - performance.now()))
  const workDeadline = AbortSignal.timeout(remainingMs())
  const workSignal = AbortSignal.any([signal, workDeadline])
  const limits = { agentSteps: config.maxSteps, toolAttempts: config.maxToolCalls,
    repairs: config.maxRepairs ?? 1, retries: config.maxToolRetries ?? 1 }
  const counts = { agentSteps: 0, toolAttempts: 0, repairs: 0, retries: 0, toolExecutions: 0,
    toolRejections: 0, cacheHits: 0, controlCalls: 0, llmCalls: 0 }
  const available = kind => !workSignal.aborted && remainingMs() > 0 && counts[kind] < limits[kind]
  return {
    remainingMs, signal: workSignal,
    expired: () => workDeadline.aborted || remainingMs() === 0,
    available,
    take(kind) {
      if (!available(kind)) return false
      counts[kind]++
      return true
    },
    count(kind) { return ++counts[kind] },
    snapshot: () => ({ ...counts, durationMs: Math.round(performance.now() - started) }),
  }
}
