import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { profileSchema } from './config.mjs'
import { toolNames } from './tools/index.mjs'

const dayMs = 86_400_000
const maxPending = 1024
const secretPattern = /\b(?:Bearer\s+[^\s]+|sk-[\w-]{10,}|tvly-[\w-]{10,}|(?:api[_ -]?key|token|password)\s*[:=：]\s*\S+)|(?:密码|密钥|令牌)\s*[:=：]\s*\S+|\b[a-f0-9]{32,}\b|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|\b\d{7,}\b|https?:\/\/\S+/giu
export function redact(value, limit = 1500) {
  return typeof value === 'string' ? value.replace(secretPattern, '[已脱敏]').trim().slice(0, limit) : ''
}

function diagnosticJson(value, audio) {
  return JSON.stringify(value, (key, item) => {
    if (/^(?:authorization|cookie|api[_-]?key|password|secret|access[_-]?token)$/iu.test(key)) return '[已脱敏]'
    if (typeof item !== 'string' || (audio && key === 'pcm')) return item
    if (key === 'url') {
      const address = URL.parse(item)
      if (address && ['http:', 'https:'].includes(address.protocol) && !address.username && !address.password) {
        address.search = ''
        address.hash = ''
        return address.href
      }
    }
    return item.replace(secretPattern, '[已脱敏]')
  })
}

const behavior = z.enum(['direct_response', 'delegation', 'function_call', 'no_response', 'interrupted', 'unknown'])
export const evaluationSchema = z.strictObject({
  sampleId: z.string().trim().max(80).default(''),
  expectedDelegation: z.boolean().nullable().default(null),
  expectedTools: z.array(z.enum(toolNames)).max(3).nullable().default(null),
  parameterCorrect: z.boolean().nullable().default(null),
  spokenCorrect: z.boolean().nullable().default(null),
  taskSuccess: z.boolean().nullable().default(null),
  expectedBehavior: behavior.nullable().default(null),
  note: z.string().trim().max(800).default(''),
})

const filterSchema = z.object({
  hours: z.coerce.number().int().min(1).max(8760).default(24),
  mode: z.enum(['live', 'realtime']).optional(),
  tool: z.enum(toolNames).optional(),
  status: z.enum(['observing', 'observed', 'success', 'error', 'cancelled', 'disconnected']).optional(),
  sessionId: z.string().regex(/^[\w.:-]{1,180}$/u).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
})

function latency(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const at = fraction => sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] : null
  return { count: sorted.length, p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), missing: values.length - sorted.length }
}

function summarize(turns) {
  const metrics = {
    turns: turns.length, partial: 0, delegations: 0, functionCalls: 0, backendCompleted: 0,
    backendDirect: 0, toolStarted: 0, toolInvoked: 0, toolSucceeded: 0, toolCancelled: 0, errors: 0,
    evaluatedExpectedDelegation: 0, evaluatedActualDelegation: 0, correctDelegation: 0,
    evaluatedNoDelegation: 0, incorrectDelegation: 0, evaluatedTools: 0, correctTools: 0,
    evaluatedParameters: 0, correctParameters: 0, evaluatedSpeech: 0, correctSpeech: 0,
    evaluatedTasks: 0, successfulTasks: 0,
  }
  for (const turn of turns) {
    if (turn.observation !== 'complete') metrics.partial++
    if (turn.behavior === 'delegation') metrics.delegations++
    if (turn.behavior === 'function_call') metrics.functionCalls++
    if (turn.branch) metrics.backendCompleted++
    if (turn.processingRoute === 'knowledge_analysis' || (!turn.processingRoute && turn.branch === 'direct_text')) metrics.backendDirect++
    if (turn.status === 'error') metrics.errors++
    metrics.toolStarted += turn.toolStarted || 0
    metrics.toolInvoked += turn.toolInvoked || 0
    metrics.toolSucceeded += turn.toolSucceeded || 0
    metrics.toolCancelled += turn.toolCancelled || 0
    const evaluation = turn.evaluation
    if (!evaluation) continue
    if (typeof evaluation.expectedDelegation === 'boolean') {
      if (evaluation.expectedDelegation) metrics.evaluatedExpectedDelegation++
      else metrics.evaluatedNoDelegation++
      if (turn.behavior === 'delegation') {
        metrics.evaluatedActualDelegation++
        if (evaluation.expectedDelegation) metrics.correctDelegation++
        else metrics.incorrectDelegation++
      }
    }
    if (evaluation.expectedTools?.length && ['delegation', 'function_call'].includes(turn.behavior)) {
      metrics.evaluatedTools++
      if ([...new Set(evaluation.expectedTools)].sort().join() === [...turn.tools].sort().join()) metrics.correctTools++
    }
    for (const [key, total, pass] of [
      ['parameterCorrect', 'evaluatedParameters', 'correctParameters'], ['spokenCorrect', 'evaluatedSpeech', 'correctSpeech'],
      ['taskSuccess', 'evaluatedTasks', 'successfulTasks'],
    ]) {
      if (typeof evaluation[key] !== 'boolean') continue
      metrics[total]++
      if (evaluation[key]) metrics[pass]++
    }
  }
  return {
    ...metrics,
    firstVoice: latency(turns.map(turn => turn.firstVoiceMs)),
    delegation: latency(turns.filter(turn => turn.behavior === 'delegation').map(turn => turn.delegationMs)),
    backend: latency(turns.filter(turn => turn.branch).map(turn => turn.backendMs)),
    resultVoice: latency(turns.filter(turn => turn.resultSentAt).map(turn => turn.resultVoiceMs)),
  }
}

export function createMonitor(stateDir, config, { warn = () => {} } = {}) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(resolve(stateDir, 'voicechat.sqlite'))
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 1000;
    CREATE TABLE IF NOT EXISTS profiles (owner TEXT PRIMARY KEY, profile TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, mode TEXT NOT NULL, started INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS turns_owner_time ON turns(owner, started DESC);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, key TEXT NOT NULL,
      time INTEGER NOT NULL, type TEXT NOT NULL, tool TEXT, data TEXT NOT NULL, UNIQUE(turn_id, key)
    );
    CREATE TABLE IF NOT EXISTS evaluations (
      turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS monitor_state (id INTEGER PRIMARY KEY CHECK (id=1), dropped INTEGER NOT NULL);
    INSERT OR IGNORE INTO monitor_state VALUES (1, 0);
  `)
  const now = Date.now()
  db.prepare(`UPDATE turns SET status='disconnected',
    data=json_set(data,'$.status','disconnected','$.finishedAt',?)
    WHERE status='observing'`).run(now)
  if (!config.includeContent) {
    db.exec(`UPDATE turns SET data=json_remove(data,'$.task','$.transcript','$.answer','$.sources');
      UPDATE evaluations SET data=json_set(data,'$.note','');
      UPDATE events SET data=json_remove(data,'$.task','$.transcript','$.answer','$.sources');`)
  }
  if (!config.diagnosticsEnabled) db.exec("DELETE FROM events WHERE type LIKE 'diagnostic.%'")
  const prune = db.prepare('DELETE FROM turns WHERE started < ?')
  prune.run(now - config.retentionDays * dayMs)
  const pruneTimer = setInterval(() => {
    try { prune.run(Date.now() - config.retentionDays * dayMs) } catch { warn('monitor.retention_failed') }
  }, 60 * 60 * 1000)
  pruneTimer.unref()
  const writeTurn = db.prepare(`INSERT INTO turns VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data`)
  const writeEvent = db.prepare('INSERT OR IGNORE INTO events(turn_id,key,time,type,tool,data) VALUES(?,?,?,?,?,?)')
  const writes = []
  const getLoss = db.prepare('SELECT dropped FROM monitor_state WHERE id=1')
  const putLoss = db.prepare('UPDATE monitor_state SET dropped=dropped+? WHERE id=1')
  let dropped = 0
  let scheduled = null
  let closed = false
  const diagnostics = new Map()
  const diagnosticKey = (ownerId, sessionId) => JSON.stringify([ownerId, sessionId])
  const diagnosticSession = (ownerId, sessionId) => {
    const key = diagnosticKey(ownerId, sessionId)
    const capture = diagnostics.get(key)
    if (capture && capture.expiresAt <= Date.now()) diagnostics.delete(key)
    return diagnostics.get(key)
  }

  const flush = () => {
    if (scheduled) clearImmediate(scheduled)
    scheduled = null
    if (!writes.length && !dropped) return
    const batch = writes.splice(0)
    try {
      db.exec('BEGIN')
      for (const { snapshot, type, data, key, at } of batch) {
        writeTurn.run(snapshot.id, snapshot.ownerId, snapshot.mode, snapshot.startedAt, snapshot.status, JSON.stringify(snapshot))
        if (type) writeEvent.run(snapshot.id, key, at, type, data.tool || null, JSON.stringify(data))
      }
      if (dropped) putLoss.run(dropped)
      db.exec('COMMIT')
      dropped = 0
    } catch {
      try { db.exec('ROLLBACK') } catch { /* SQLite may have rolled back already. */ }
      dropped += batch.length
      warn('monitor.write_failed', { dropped })
    }
  }

  const snapshotOf = turn => {
    const { startedMono, endedMono, sentMono, delegatedMono, ownerId, task, transcript, answer, sources, ...snapshot } = turn
    return {
      ...snapshot, ownerId, tools: [...turn.tools],
      ...(config.includeContent ? {
        task: redact(task), transcript: redact(transcript), answer: redact(answer),
        sources: sources?.map(({ title, url, ...source }) => {
          const address = typeof url === 'string' ? URL.parse(url) : null
          if (address) { address.search = ''; address.hash = '' }
          return { ...source, ...(title ? { title: redact(title, 150) } : {}), ...(address ? { url: address.href } : {}) }
        }),
      } : {}),
    }
  }
  const record = (turn, type = null, meta = {}, eventKey = randomUUID()) => {
    if (closed) return
    if (writes.length >= maxPending) {
      dropped++
      if (dropped === 1) warn('monitor.buffer_full')
      return
    }
    const { task, transcript, answer, sources, ...data } = meta
    writes.push({ snapshot: snapshotOf(turn), type, data, key: eventKey, at: Date.now() })
    scheduled ??= setImmediate(flush)
  }

  function armDiagnostic(ownerId, sessionId) {
    if (!config.diagnosticsEnabled) return null
    for (const [key, capture] of diagnostics) {
      if (capture.expiresAt <= Date.now()) diagnostics.delete(key)
    }
    const key = diagnosticKey(ownerId, sessionId)
    if (!diagnostics.has(key) && diagnostics.size >= 16) return null
    const capture = { expiresAt: Date.now() + 5 * 60_000, bytes: 0, truncated: false }
    diagnostics.set(key, capture)
    return { expiresAt: capture.expiresAt }
  }

  function captureDiagnostic(turn, point, details, links) {
    const capture = diagnosticSession(turn.ownerId, turn.sessionId)
    if (!capture || capture.truncated) return
    const json = diagnosticJson(details, point === 'native_pcm')
    const size = Buffer.byteLength(json)
    capture.bytes += size
    if (capture.bytes > 8 * 1024 * 1024 || size > 256 * 1024) {
      capture.truncated = true
      record(turn, 'diagnostic.truncated', { ...links, point })
      return
    }
    record(turn, 'diagnostic.' + point, { ...links, evidence: JSON.parse(json) })
  }

  const loadProfile = db.prepare('SELECT profile FROM profiles WHERE owner=?')
  const saveProfile = db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET profile=excluded.profile')
  const deleteProfile = db.prepare('DELETE FROM profiles WHERE owner=?')
  function profile(ownerId, defaults) {
    const row = loadProfile.get(ownerId)
    return row ? profileSchema.parse({ ...defaults, ...JSON.parse(row.profile) }) : { ...defaults }
  }

  function filtered(ownerId, parameters) {
    const filters = filterSchema.parse(parameters)
    const where = ['turns.owner = ?', 'turns.started >= ?']
    const args = [ownerId, Date.now() - filters.hours * 3600 * 1000]
    if (filters.mode) { where.push('turns.mode = ?'); args.push(filters.mode) }
    if (filters.status) { where.push('turns.status = ?'); args.push(filters.status) }
    if (filters.sessionId) { where.push("json_extract(turns.data, '$.sessionId') = ?"); args.push(filters.sessionId) }
    if (filters.tool) {
      where.push('EXISTS(SELECT 1 FROM events WHERE turn_id=turns.id AND tool=?)')
      args.push(filters.tool)
    }
    return { filters, args, where: where.join(' AND ') }
  }

  const projection = 'turns.data, evaluations.data AS evaluation'
  const decode = row => ({ ...JSON.parse(row.data), evaluation: row.evaluation ? JSON.parse(row.evaluation) : null })
  const select = 'FROM turns LEFT JOIN evaluations ON evaluations.turn_id=turns.id'
  const order = 'ORDER BY turns.started DESC, turns.id DESC'
  function list(ownerId, parameters) {
    flush()
    const { args, where, filters } = filtered(ownerId, parameters)
    const rows = db.prepare(`SELECT ${projection} ${select} WHERE ${where} ${order} LIMIT 50 OFFSET ?`)
      .all(...args, (filters.page - 1) * 50).map(decode)
    const total = db.prepare(`SELECT COUNT(*) AS total FROM turns WHERE ${where}`).get(...args).total
    const aggregate = db.prepare(`SELECT ${projection} ${select} WHERE ${where} ${order} LIMIT 10000`).all(...args).map(decode)
    return {
      rows, total, page: filters.page, pageSize: 50,
      monitorDropped: getLoss.get().dropped + dropped, aggregateTruncated: total > aggregate.length,
      summary: summarize(aggregate),
    }
  }

  function detail(ownerId, id) {
    flush()
    const row = db.prepare(`SELECT ${projection} ${select} WHERE turns.owner=? AND turns.id=?`).get(ownerId, id)
    if (!row) return null
    const events = db.prepare('SELECT time,type,data FROM events WHERE turn_id=? ORDER BY id LIMIT 1001').all(id)
      .map(event => ({ time: event.time, type: event.type, ...JSON.parse(event.data) }))
    return { ...decode(row), events: events.slice(0, 1000), eventsTruncated: events.length > 1000 }
  }

  return {
    record, profile, flush, list, detail, armDiagnostic, captureDiagnostic,
    diagnosticEnabled: (ownerId, sessionId) => Boolean(diagnosticSession(ownerId, sessionId)),
    disarmDiagnostic: (ownerId, sessionId) => diagnostics.delete(diagnosticKey(ownerId, sessionId)),
    saveProfile(ownerId, value) { saveProfile.run(ownerId, JSON.stringify(profileSchema.parse(value))) },
    resetProfile: ownerId => deleteProfile.run(ownerId),
    saveEvaluation(ownerId, id, input) {
      const turn = detail(ownerId, id)
      if (!turn) return null
      const label = evaluationSchema.parse(input)
      label.note = config.includeContent ? redact(label.note, 800) : ''
      label.sampleId = redact(label.sampleId, 80)
      label.rater = ownerId
      label.at = Date.now()
      db.prepare('INSERT INTO evaluations VALUES(?,?) ON CONFLICT(turn_id) DO UPDATE SET data=excluded.data')
        .run(id, JSON.stringify(label))
      return label
    },
    close() { if (closed) return; clearInterval(pruneTimer); flush(); db.close(); closed = true },
  }
}
