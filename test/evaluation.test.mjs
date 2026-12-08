import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { maxReplyDrainMs, replyWindow } from '../voice-evaluation/reply-window.mjs'

test('voice evaluation keeps recording an active segment at the original observation deadline', () => {
  const assess = replyWindow({ timeoutMs: 30_000, quietMs: 4000 }, { start: 1000, end: 6100 }, 1000)
  const state = { lastSignalAt: 30_900, tasksActive: false, taskFinishedAt: 18_000, playbackPending: true }
  assert.equal(assess({ ...state, now: 31_000 }), false)
  assert.deepEqual(assess({ ...state, now: 39_000, lastSignalAt: 34_000, playbackPending: false }),
    { observed: true, reason: 'observed', afterDeadlineMs: 8000 })
  assert.deepEqual(assess({ ...state, now: 31_000 + maxReplyDrainMs }),
    { observed: false, reason: 'capture_limit', afterDeadlineMs: maxReplyDrainMs })
  assert.deepEqual(assess({ ...state, now: 31_000, lastSignalAt: 16_000, playbackPending: false }),
    { observed: false, reason: 'deadline', afterDeadlineMs: 0 })
  assert.equal(assess({ ...state, now: 31_000, lastSignalAt: 16_000, playbackPending: false, tasksActive: true }), false)
  assert.equal(assess({ ...state, now: 34_000, lastSignalAt: 16_000, playbackPending: false, taskFinishedAt: 33_000 }), false)
})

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
