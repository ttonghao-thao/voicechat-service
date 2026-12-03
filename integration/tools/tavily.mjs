import { compactText, fetchJson, invalidResponse, publicUrl, ToolError, unavailable } from './http.mjs'

const privateText = /内部|机密|保密|凭据|密钥|令牌|密码|客户资料|身份证|未公开|合同号|工单号|\b(?:internal|confidential|secret|private|password|credential|api[-_ ]?key|access[-_ ]?token|customer data)\b|(?:https?:\/\/|www\.)|\b\S+@\S+\.[\p{L}]{2,}\b|\b[A-Z]{1,4}\d{4,}\b|\b\d{7,}\b|\b[a-f0-9]{24,}\b/iu
const normalized = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

export async function searchWeb(args, ctx, config, fetchImpl) {
  if (!config.key) throw unavailable('公开搜索尚未配置。')
  const inputs = [ctx.originalTask, ctx.transcript].filter(Boolean).map(normalized)
  const query = normalized(args.query)
  if (ctx.privateKnowledge || !ctx.publicSearch || !inputs.length
    || inputs.some(input => !input.includes(query) || privateText.test(input)) || privateText.test(query)) {
    throw new ToolError('PUBLIC_SEARCH_RESTRICTED', '公开搜索需要已授权、可与当前输入核对的公开查询。')
  }
  const payload = await fetchJson(fetchImpl, config.url, {
    signal: ctx.signal,
    headers: { Authorization: `Bearer ${config.key}` },
    json: {
      query: args.query, search_depth: 'basic', max_results: 3,
      include_answer: false, include_raw_content: false, ...(args.freshness ? { time_range: args.freshness } : {}),
    },
  })
  if (!Array.isArray(payload?.results)) throw invalidResponse('Tavily')
  const sources = payload.results.slice(0, 3).flatMap(item => {
    const url = publicUrl(item?.url)
    const title = compactText(item?.title, 150)
    const excerpt = compactText(item?.content, 480)
    const published = typeof item?.published_date === 'string' ? Date.parse(item.published_date) : NaN
    return url && title && excerpt
      ? [{ title, url, excerpt, publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : null }]
      : []
  })
  return { status: sources.length ? 'ok' : 'not_found', sources }
}
