import { once } from 'node:events'
import { loadConfig } from './config.mjs'
import { createService } from './service.mjs'

try {
  const config = loadConfig()
  const application = await createService(config)
  const shutdown = async () => {
    try { await application.close() } catch { process.exitCode = 1 }
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  const server = application.start()
  try { await once(server, 'listening') } catch (error) { await application.close(); throw error }
} catch (error) {
  process.stderr.write(`Voicechat startup failed: ${error.message}\n`)
  process.exitCode = 1
}
