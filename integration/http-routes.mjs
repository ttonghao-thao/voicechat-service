import { fileURLToPath } from 'node:url'
import { ZodError } from 'zod'
import { effectiveVoiceMode, profileSchema } from './config.mjs'
import { configuredServices } from './tools/index.mjs'

const asset = name => fileURLToPath(new URL(`./portal/${name}`, import.meta.url))

export function voicechatRoutes(config, monitor, backend) {
  return function register(app) {
    const owner = req => req.identity.ownerId
    const wrap = handler => (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store')
      try {
        return handler(req, res)
      } catch (error) {
        if (error instanceof ZodError) return res.status(400).json({ error: '参数无效。' })
        return next(error)
      }
    }
    const ops = handler => wrap((req, res) => {
      if (!config.monitor.adminOwners.has(owner(req))) return res.status(403).json({ error: '当前账户没有运维权限。' })
      return handler(req, res)
    })
    const serve = name => wrap((_req, res) => {
      if (name === 'index.html') {
        res.set('Content-Security-Policy', "default-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'")
        res.set('Referrer-Policy', 'no-referrer')
      }
      return res.sendFile(asset(name), { cacheControl: false })
    })
    app.get('/', serve('index.html'))
    app.get('/voicechat/portal.js', serve('portal.js'))
    app.get('/voicechat/portal.css', serve('portal.css'))

    app.get('/api/voicechat/status', wrap((req, res) => res.json({
      ready: true,
      mode: effectiveVoiceMode(config, monitor.profile(owner(req), config.defaults).mode),
      availableModes: config.voiceModes,
      canMonitor: config.monitor.adminOwners.has(owner(req)),
      configured: {
        live: Boolean(config.sophon.liveUrl), realtime: Boolean(config.sophon.realtimeUrl), llm: config.agent.configured,
        ...configuredServices(config.tools, owner(req)),
      },
    })))
    app.get('/api/voicechat/health', ops(async (_req, res) => {
      const health = await backend.health()
      return res.json({ ...health, executionMode: config.agent.executionMode })
    }))
    app.get('/api/voicechat/profile', wrap((req, res) => res.json(monitor.profile(owner(req), config.defaults))))
    app.put('/api/voicechat/profile', wrap((req, res) => {
      const saved = monitor.profile(owner(req), config.defaults)
      const value = profileSchema.parse(req.body?.mode === undefined && req.body
        ? { ...req.body, mode: saved.mode } : req.body)
      if (!config.voiceModes.includes(value.mode) && value.mode !== saved.mode) {
        return res.status(400).json({ error: '当前部署仅开放 Live 委派。' })
      }
      monitor.saveProfile(owner(req), value)
      return res.json(value)
    }))
    app.delete('/api/voicechat/profile', wrap((req, res) => {
      monitor.resetProfile(owner(req))
      return res.json(config.defaults)
    }))
    app.get('/api/voicechat/turns', ops((req, res) => res.json(monitor.list(owner(req), req.query))))
    app.get('/api/voicechat/turns.jsonl', ops((req, res) => {
      const { rows, total, page, monitorDropped } = monitor.list(owner(req), req.query)
      res.set('Content-Disposition', 'attachment; filename="voicechat-turns.jsonl"')
      res.type('application/x-ndjson')
      const metadata = { type: 'export', page, total, monitorDropped }
      const lines = [metadata, ...rows.map(({ id }) => monitor.detail(owner(req), id))]
      return res.send(`${lines.map(row => JSON.stringify(row)).join('\n')}\n`)
    }))
    app.get('/api/voicechat/turns/:id', ops((req, res) => {
      const result = monitor.detail(owner(req), req.params.id)
      return result ? res.json(result) : res.status(404).json({ error: '找不到此轮次。' })
    }))
    app.post('/api/voicechat/diagnostics/:sessionId', ops((req, res) => {
      const { sessionId } = req.params
      if (!/^[\w.:-]{1,180}$/u.test(sessionId)) return res.status(400).json({ error: '会话 ID 无效。' })
      const capture = monitor.armDiagnostic(owner(req), sessionId)
      return capture ? res.json(capture) : res.status(409).json({ error: '会话诊断未启用或已达到并发上限。' })
    }))
    app.delete('/api/voicechat/diagnostics/:sessionId', ops((req, res) => {
      monitor.disarmDiagnostic(owner(req), req.params.sessionId)
      return res.status(204).end()
    }))
    app.put('/api/voicechat/turns/:id/evaluation', ops((req, res) => {
      const result = monitor.saveEvaluation(owner(req), req.params.id, req.body)
      return result ? res.json(result) : res.status(404).json({ error: '找不到此轮次。' })
    }))
  }
}
