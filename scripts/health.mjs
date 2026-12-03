import { loadAppPort } from '../integration/config.mjs'

try {
  const [credential] = JSON.parse(process.env.GATEWAY_ACCESS_KEYS || '[]')
  if (!credential?.token) throw new Error('missing health check credential')
  const response = await fetch(`http://127.0.0.1:${loadAppPort()}/api/voicechat/status`, {
    headers: { Authorization: `Bearer ${credential.token}` },
    signal: AbortSignal.timeout(4000),
  })
  if (!response.ok || (await response.json()).ready !== true) process.exitCode = 1
} catch {
  process.exitCode = 1
}
