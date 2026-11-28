import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { fetchJson, ToolError, unavailable } from './http.mjs'

const contractRevision = 'cuekb.evidence/2.1'
const decision = z.enum(['answer', 'partial_answer', 'clarify', 'insufficient', 'conflict'])
const support = z.enum(['direct', 'entailed', 'absent', 'unassessed', 'ambiguous', 'conflicting'])
const revisions = z.record(z.uuid(), z.number().int().nonnegative())
const conditions = z.array(z.string().min(1).max(4000)).max(40)
const evidenceId = z.string().regex(/^E[1-5]$/)
const sourceRef = z.object({
  document_id: z.uuid(), version_id: z.uuid(), chunk_id: z.uuid(), node_id: z.uuid(),
  anchor: z.object({ page: z.number().int().positive().nullish(), heading_path: z.array(z.string()).optional() }),
})
const resultSchema = z.object({
  contract_revision: z.literal(contractRevision),
  request_id: z.string(), input_revision: z.literal(1), decision,
  facets: z.array(z.object({ id: z.string(), text: z.string(), support, evidence_ids: z.array(evidenceId).max(5) })).length(1),
  evidence: z.array(z.object({
    id: evidenceId, completeness: z.literal('complete'), supports: z.array(z.string()).length(1),
    statement: z.object({ text: z.string().min(1).max(16000), source_refs: z.array(z.string()).min(1).max(21) }),
    conditions, required_context: conditions,
  })).max(5),
  sources: z.record(z.string(), sourceRef),
  missing: z.array(z.string()).max(1),
  clarification: z.object({ question: z.string().min(1).max(500) }).nullish(),
  model_view: z.object({
    decision, missing: z.array(z.string()).max(1), search: z.literal('finished'),
    evidence: z.array(z.object({ id: evidenceId, for: z.string(), text: z.string(), conditions })).max(5),
  }),
  continuation: z.object({ allowed: z.literal(false), token: z.null().nullish() }),
  delivery: z.object({
    profile: z.literal('voice'), tokenizer_id: z.string().min(1), token_budget: z.number().int(), token_count: z.number().int().positive(),
  }),
  content_revisions: revisions, authorization_revisions: revisions,
  package: z.object({ id: z.string().min(20).max(16384), expires_at: z.iso.datetime({ offset: true }) }),
})
const verificationSchema = z.object({
  contract_revision: z.literal(contractRevision), request_id: z.string(),
  status: z.enum(['valid', 'stale']), content_revisions: revisions, authorization_revisions: revisions,
})

function sameSet(left, right) {
  return new Set(left).size === left.length && isDeepStrictEqual([...left].sort(), [...right].sort())
}

function requireMatch(value) {
  if (!value) throw new ToolError('CUEKB_CONTRACT_ERROR', '知识库证据与本次查询不一致。')
}

export async function searchKnowledge(args, ctx, config, fetchImpl) {
  if (!config.baseUrl || !config.key) throw unavailable('企业知识查询尚未配置。')
  const kbIds = config.kbScopes.get(ctx.ownerId)
  if (!kbIds?.length) throw new ToolError('CUEKB_FORBIDDEN', '当前账户没有授权的知识库。')
  const question = ctx.originalTask && [...ctx.originalTask].length <= 500 ? ctx.originalTask : args.query
  const requestId = randomUUID()
  const facet = { id: 'f1', text: question, question_span: [0, [...question].length] }
  const post = (path, json, limit) => fetchJson(fetchImpl, `${config.baseUrl}${path}`, {
    signal: ctx.signal, json, limit, headers: { Authorization: `Bearer ${config.key}` },
  })
  const parsed = resultSchema.safeParse(await post('/v2/evidence/query', {
    contract_revision: contractRevision, request_id: requestId, input_revision: 1, question,
    search_query: args.query, kb_ids: kbIds, requested_facets: [facet], delivery_profile: 'voice',
    max_groups: 5, token_budget: config.tokenBudget,
  }, 262144))
  requireMatch(parsed.success)
  const result = parsed.data
  const model = result.model_view
  const [returnedFacet] = result.facets
  const ids = result.evidence.map(group => group.id)
  const sourceIds = [...new Set(result.evidence.flatMap(group => group.statement.source_refs))]
  const expectedDecision = {
    direct: 'answer', entailed: 'answer', ambiguous: 'clarify', conflicting: 'conflict',
    absent: 'insufficient', unassessed: 'insufficient',
  }[returnedFacet.support]
  requireMatch(result.request_id === requestId && returnedFacet.id === facet.id && returnedFacet.text === question
    && result.decision === expectedDecision
    && (result.decision !== 'answer' || ids.length > 0)
    && (result.decision !== 'insufficient' || ids.length === 0)
    && sameSet(result.missing, result.decision === 'insufficient' ? [facet.id] : [])
    && result.delivery.token_budget === config.tokenBudget && result.delivery.token_count <= config.tokenBudget
    && Date.parse(result.package.expires_at) > Date.now()
    && sameSet(Object.keys(result.content_revisions), kbIds) && sameSet(Object.keys(result.authorization_revisions), kbIds)
    && result.decision === model.decision && sameSet(model.missing, result.missing)
    && sameSet(returnedFacet.evidence_ids, ids) && sameSet(model.evidence.map(group => group.id), ids)
    && sameSet(Object.keys(result.sources), sourceIds)
    && result.evidence.every(group => {
      const item = model.evidence.find(candidate => group.id === candidate.id)
      return group.supports[0] === facet.id && item?.for === question && item.text === group.statement.text
        && isDeepStrictEqual(item.conditions, [...new Set([...group.conditions, ...group.required_context])])
    }))

  const validation = verificationSchema.safeParse(await post('/v2/evidence/validate', {
    contract_revision: contractRevision, package_id: result.package.id, request_id: requestId,
  }, 32768))
  requireMatch(validation.success && validation.data.request_id === requestId)
  if (validation.data.status !== 'valid') throw new ToolError('CUEKB_EVIDENCE_STALE', '知识库内容或授权已变更。', true)
  requireMatch(isDeepStrictEqual(validation.data.content_revisions, result.content_revisions)
    && isDeepStrictEqual(validation.data.authorization_revisions, result.authorization_revisions)
    && Date.parse(result.package.expires_at) > Date.now())
  const evidence = model.evidence.map(item => ({
    id: item.id, text: item.text, conditions: item.conditions,
    sources: result.evidence.find(group => group.id === item.id).statement.source_refs,
  }))
  return {
    status: { insufficient: 'not_found', clarify: 'clarify', conflict: 'conflict' }[result.decision] || 'ok',
    decision: result.decision,
    evidence,
    missing: result.missing.map(() => question),
    ...(result.clarification ? { message: result.clarification.question } : {}),
    sources: Object.entries(result.sources).map(([id, source]) => ({ id, ...source })),
  }
}
