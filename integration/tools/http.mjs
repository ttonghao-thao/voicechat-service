export class ToolError extends Error {
  constructor(code, message, retryable = false, retryAfterMs) {
    super(message)
    this.code = code
    this.retryable = retryable
    this.retryAfterMs = retryAfterMs
  }
}

export function unavailable(message) {
  return new ToolError('TOOL_NOT_CONFIGURED', message)
}

export function invalidResponse(service) {
  return new ToolError('TOOL_BAD_RESPONSE', `${service} 返回了无法验证的数据。`)
}

export async function fetchJson(fetchImpl, address, { signal, limit = 65536, headers, json } = {}) {
  signal.throwIfAborted()
  const response = await fetchImpl(address, {
    method: json === undefined ? 'GET' : 'POST',
    signal,
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    const status = response.status
    const retryAfter = response.headers.get('retry-after')
    const retryAfterMs = /^\d+$/u.test(retryAfter || '') ? Number(retryAfter) * 1000
      : retryAfter ? Math.max(0, Date.parse(retryAfter) - Date.now()) : undefined
    if (status === 401 || status === 403) throw new ToolError('TOOL_FORBIDDEN', '服务拒绝了本次查询。')
    if (status === 429) throw new ToolError('TOOL_RATE_LIMITED', '查询服务繁忙，请稍后重试。', true, retryAfterMs)
    throw new ToolError('TOOL_HTTP_ERROR', `查询服务返回 HTTP ${status}。`, status >= 500, retryAfterMs)
  }
  const reader = response.body?.getReader()
  if (!reader) throw invalidResponse('查询服务')
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) throw new ToolError('TOOL_RESPONSE_TOO_LARGE', '服务响应超出大小限制。')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  signal.throwIfAborted()
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw invalidResponse('查询服务')
  }
}

export function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 1200) return null
  const url = URL.parse(value)
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
}

export function compactText(value, max) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}
