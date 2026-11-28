import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('A/B evaluation preserves the manifest denominator and reports missing samples by mode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'voicechat-ab-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const jsonl = join(dir, 'live.jsonl')
  const manifest = join(dir, 'evaluation.json')
  writeFileSync(jsonl, [
    { type: 'export', page: 1, total: 1 },
    { id: 'turn_1', mode: 'live', behavior: 'delegation', tools: ['get_weather'], status: 'success',
      firstVoiceMs: 330, evaluation: { sampleId: 'weather', taskSuccess: true, spokenCorrect: true } },
  ].map(row => JSON.stringify(row)).join('\n'))
  writeFileSync(manifest, JSON.stringify({
    cases: [
      { id: 'weather', live: { acceptableBehaviors: ['delegation'], tools: ['get_weather'] },
        realtime: { acceptableBehaviors: ['function_call'], tools: ['get_weather'] } },
      { id: 'smalltalk', live: { acceptableBehaviors: ['direct_response'] },
        realtime: { acceptableBehaviors: ['direct_response'] } },
    ],
    runs: [{ name: 'fixture-live', mode: 'live', asr: 'off', model: 'fixture', configuration: 'synthetic', exports: ['live.jsonl'] }],
  }))
  const { runs: [report] } = JSON.parse(execFileSync(process.execPath, ['scripts/evaluate-ab.mjs', manifest], { encoding: 'utf8' }))
  assert.equal(report.observed, 1)
  assert.equal(report.metrics.behaviorExpected, 2)
  assert.equal(report.metrics.behaviorCorrect, 1)
  assert.equal(report.metrics.requiredDelegation, 1)
  assert.equal(report.firstVoice.p95Ms, 330)
  assert.deepEqual(report.missing, ['smalltalk'])
})
