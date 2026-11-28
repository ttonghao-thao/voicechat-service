import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { toolNames } from '../integration/tools/index.mjs'

const behavior = z.enum(['direct_response', 'delegation', 'function_call', 'no_response', 'interrupted', 'unknown'])
const expectations = z.object({
  acceptableBehaviors: z.array(behavior).min(1),
  tools: z.array(z.enum(toolNames)).max(3).optional(),
})
const schema = z.object({
  cases: z.array(z.object({ id: z.string().min(1), live: expectations, realtime: expectations })).min(1),
  runs: z.array(z.object({
    name: z.string().min(1), mode: z.enum(['live', 'realtime']), asr: z.enum(['on', 'off', 'unknown']),
    model: z.string().min(1), configuration: z.string().min(1), exports: z.array(z.string().min(1)).min(1),
  })).min(1),
})

function percentile(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const pick = fraction => sorted.length ? sorted[Math.ceil(fraction * sorted.length) - 1] : null
  return { observed: sorted.length, missing: values.length - sorted.length, p50Ms: pick(0.5), p95Ms: pick(0.95) }
}

async function report(run, cases, directory) {
  const byId = new Map()
  for (const file of run.exports) {
    const body = await readFile(resolve(directory, file), 'utf8')
    for (const line of body.trim().split('\n').filter(Boolean)) {
      const row = JSON.parse(line)
      const id = row.evaluation?.sampleId
      if (!id || row.mode !== run.mode) continue
      const trials = byId.get(id) || new Map()
      trials.set(row.id, row)
      byId.set(id, trials)
    }
  }
  const missing = []
  const ambiguous = []
  const failures = []
  const observed = []
  const metrics = {
    behaviorCorrect: 0, behaviorExpected: cases.length, toolCorrect: 0, toolExpected: 0,
    requiredDelegation: 0, directOnly: 0, trueDelegation: 0, falseDelegation: 0, actualDelegation: 0,
    parameterCorrect: 0, parameterEvaluated: 0, spokenCorrect: 0, spokenEvaluated: 0, success: 0, successEvaluated: 0,
  }
  for (const sample of cases) {
    const expectation = sample[run.mode]
    const mustDelegate = expectation.acceptableBehaviors.every(value => value === 'delegation')
    const mustNotDelegate = !expectation.acceptableBehaviors.includes('delegation')
    if (run.mode === 'live' && mustDelegate) metrics.requiredDelegation++
    if (run.mode === 'live' && mustNotDelegate) metrics.directOnly++
    if (expectation.tools) metrics.toolExpected++
    const rows = byId.get(sample.id)
    if (!rows) { missing.push(sample.id); continue }
    if (rows.size !== 1) { ambiguous.push(sample.id); continue }
    const [row] = rows.values()
    observed.push(row)
    const behaviorMatches = expectation.acceptableBehaviors.includes(row.behavior)
    const toolMatch = !expectation.tools || [...expectation.tools].sort().join() === [...row.tools].sort().join()
    if (behaviorMatches) metrics.behaviorCorrect++
    if (expectation.tools && toolMatch) metrics.toolCorrect++
    if (row.behavior === 'delegation' && (mustDelegate || mustNotDelegate)) {
      metrics.actualDelegation++
      if (mustDelegate) metrics.trueDelegation++
      else metrics.falseDelegation++
    }
    for (const [key, passed, evaluated] of [
      ['parameterCorrect', 'parameterCorrect', 'parameterEvaluated'], ['spokenCorrect', 'spokenCorrect', 'spokenEvaluated'],
      ['taskSuccess', 'success', 'successEvaluated'],
    ]) {
      if (typeof row.evaluation[key] !== 'boolean') continue
      metrics[evaluated]++
      if (row.evaluation[key]) metrics[passed]++
    }
    if (!behaviorMatches || !toolMatch || row.evaluation.taskSuccess === false || row.evaluation.spokenCorrect === false) {
      failures.push({ sample: sample.id, actualBehavior: row.behavior, actualTools: row.tools, status: row.status,
        ...(row.errorCode ? { errorCode: row.errorCode } : {}) })
    }
  }
  return {
    name: run.name, mode: run.mode, asr: run.asr, model: run.model, configuration: run.configuration,
    metrics, observed: observed.length, missing, ambiguous, failures,
    firstVoice: percentile(observed.map(row => row.firstVoiceMs)),
    delegation: percentile(observed.filter(row => row.behavior === 'delegation').map(row => row.delegationMs)),
    backend: percentile(observed.filter(row => row.branch).map(row => row.backendMs)),
    resultVoice: percentile(observed.filter(row => row.resultSentAt).map(row => row.resultVoiceMs)),
  }
}

try {
  const [path] = process.argv.slice(2)
  if (!path) throw new Error('Usage: npm run evaluate:ab -- manifest.json')
  const manifest = schema.parse(JSON.parse(await readFile(path, 'utf8')))
  if (new Set(manifest.cases.map(sample => sample.id)).size !== manifest.cases.length) throw new Error('Duplicate sample IDs')
  const reports = await Promise.all(manifest.runs.map(run => report(run, manifest.cases, dirname(resolve(path)))))
  console.log(JSON.stringify({ samples: manifest.cases.length, runs: reports }, null, 2))
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
