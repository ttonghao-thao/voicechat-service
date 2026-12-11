import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createMonitor } from './monitor.mjs'
import { createBusinessTools, realtimeToolSource } from './tools/index.mjs'
import { voiceSessionFactory } from './voice-session.mjs'
import { voicechatRoutes } from './http-routes.mjs'
import { providerKey } from './config.mjs'
import { systemClock } from './time.mjs'

const require = createRequire(import.meta.url)
const upstream = dirname(require.resolve('qwen-audio-agent/package.json'))
const upstreamImport = path => import(pathToFileURL(resolve(upstream, path)))

function dependencyObservations(config) {
  const { agent, sophon, tools } = config
  const configured = {
    llm: agent.configured,
    sophon_live: Boolean(sophon.liveUrl && sophon.model),
    sophon_realtime: Boolean(sophon.realtimeUrl && sophon.model),
    clock: true,
    weather: Boolean(tools.weather.baseUrl && (tools.weather.key || tools.weather.token)),
    tavily: Boolean(tools.tavily.key),
    cuekb: Boolean(tools.cuekb.baseUrl && tools.cuekb.key),
  }
  const observations = new Map()
  const freshnessMs = 5 * 60_000
  return {
    configured,
    observe(name, status) {
      if (configured[name]) observations.set(name, { status, observedAt: Date.now(), observedMono: performance.now() })
    },
    snapshot() {
      const now = performance.now()
      return Object.fromEntries(Object.entries(configured).map(([name, present]) => {
        const observation = observations.get(name)
        const recent = observation && now - observation.observedMono <= freshnessMs
        return [name, { status: recent ? observation.status : present ? 'unknown' : 'unconfigured',
          observedAt: observation ? new Date(observation.observedAt).toISOString() : null }]
      }))
    },
  }
}

function taskMetadata(task) {
  const {
    id, scope, kind, status, ownerId, sessionId, turnId, createdAt, startedAt, completedAt,
    elapsedMs, submissionKey,
  } = task
  return {
    id, scope, kind, status, ownerId, sessionId, turnId, createdAt, startedAt, completedAt, elapsedMs,
    submissionKey, objective: 'Sophon 语音查询', notificationPolicy: 'silent', notificationStatus: 'none',
  }
}

export async function createService(config, { fetchImpl, publisherReader, clock = systemClock, logger: customLogger } = {}) {
  Object.assign(process.env, {
    QWAUDIO_CONFIG_DIR: config.stateDir,
    QWAUDIO_STATE_DIR: config.stateDir,
    QWAUDIO_DATA_DIR: config.stateDir,
    QWAUDIO_CACHE_DIR: resolve(config.stateDir, 'cache'),
    QWEN_AUDIO_AGENT_ALLOWED_ORIGINS: config.origins.join(','),
    AGENT_PROTOCOL: 'none',
  })
  const [
    { createGatewayApplication }, { createBackendAgentHost }, { createAiBackend, createSdkRunner },
    { createSophonProviders }, { config: defaults }, { createLogger }, { frontendToolRegistry },
    { ConversationSync }, { TaskStore }, { SessionJournalRegistry },
  ] = await Promise.all([
    import('qwen-audio-agent/gateway-application'),
    import('qwen-audio-agent/backend-adapter-sdk'),
    import('./backend.mjs'),
    import('./providers/index.mjs'),
    upstreamImport('server/src/core/config.mjs'),
    upstreamImport('shared/logger.mjs'),
    upstreamImport('server/src/frontend/frontend-tools.mjs'),
    upstreamImport('server/src/conversation/conversation-sync.mjs'),
    upstreamImport('server/src/task/task-store.mjs'),
    upstreamImport('server/src/session/session-journal-registry.mjs'),
  ])
  const logger = customLogger || createLogger({
    component: 'voicechat', fileName: 'gateway.log',
  })
  logger.info('voicechat.logging.configured', { logLevel: logger.level || 'custom' })
  logger.warn('clock.host_sync_unverified', { source: 'server_clock' })
  const monitor = createMonitor(config.stateDir, config.monitor, {
    warn: (event, fields) => logger.warn(event, fields),
  })
  const executionContexts = new Map()
  const dependencies = dependencyObservations(config)
  const observeSophon = (mode, state) => dependencies.observe('sophon_' + mode, state)
  const business = createBusinessTools(config.tools, { fetchImpl, publisherReader, clock, observeService: dependencies.observe })
  const backend = createAiBackend({
    run: config.agent.configured
      ? createSdkRunner(config.agent, business, { fetchImpl, observeLlm: state => dependencies.observe('llm', state) })
      : null,
    dependencyHealth: dependencies.snapshot,
    getContext: (id, ownerId) => {
      const context = executionContexts.get(id)
      return context?.ownerId === ownerId ? context : null
    },
    timeoutMs: config.agent.timeoutMs,
  })
  class MetadataTaskStore extends TaskStore {
    save(tasks, options) { return super.save(tasks.map(taskMetadata), options) }
    saveDeferred(tasks, options) { return super.saveDeferred(tasks.map(taskMetadata), options) }
  }
  const taskStore = new MetadataTaskStore({
    filePath: resolve(config.stateDir, 'tasks.json'),
    onWarning: () => logger.warn('task.persistence_warning'),
  })
  const conversationSync = new ConversationSync()
  // Session journals retain Task transitions only. The upstream Web timeline
  // reads live conversation state, while monitor content follows one policy.
  const sessionJournal = new SessionJournalRegistry({
    directory: resolve(config.stateDir, 'sessions'),
    maxAgeMs: config.monitor.retentionDays * 86_400_000,
    logger,
  })
  const append = sessionJournal.append.bind(sessionJournal)
  sessionJournal.append = ({ ownerId, sessionId, event }) => {
    if (event.type !== 'qwaudio/task/event') return Promise.resolve(null)
    const { domainType, task } = event.payload
    return append({ ownerId, sessionId, event: { ...event, payload: { domainType, task: taskMetadata(task) } } })
  }

  await backend.start()
  try {
    const application = createGatewayApplication({
      autoStart: false, logger,
      config: {
        ...defaults,
        host: config.host, port: config.port, stateDirectory: config.stateDir,
        authSecret: config.gatewaySecret, gatewayRequireCredential: true,
        gatewayAccessToken: '', gatewayAccessKeys: JSON.stringify(config.accessKeys),
        gatewayDeviceStatePath: resolve(config.stateDir, 'gateway-devices.json'),
        allowedOrigins: config.origins, frontendDisabledTools: frontendToolRegistry.names(),
        taskMaxConcurrent: 8, taskMaxConcurrentPerOwner: 1,
        taskTerminalTtlMs: config.monitor.retentionDays * 86_400_000,
        sleepTimeoutMs: 0, domainLibraryEnabled: false, reminderSchedulerEnabled: false,
        memoryAutoEnabled: false, sessionDigestEnabled: false, preferenceLearningEnabled: false,
        announceIntoContext: false, webSkinsDirectory: '', frontendMcpConfigPath: '', frontendOpenApiConfigPath: '',
      },
      agent: createBackendAgentHost(backend), conversationSync, sessionJournal, taskStore,
      conversationHistory: {
        messages: ({ ownerId, sessionId }) => conversationSync.frontendContext({ ownerId, sessionId }),
      },
      realtimeProviderRegistry: createSophonProviders(config.sophon, config.defaults.mode, observeSophon),
      realtimeProvider: providerKey(config.defaults.mode),
      webSearchProvider: null, frontendMcp: null, frontendOpenApi: null, memoryProvider: null,
      publicEndpoint: null, webrtc: null,
      frontendToolSources: [realtimeToolSource(business)],
      createVoiceSessionExtension: voiceSessionFactory({ config, monitor, executionContexts, logger, clock, observeSophon,
        toolConfigured: service => dependencies.configured[service] }),
      registerHostRoutes: voicechatRoutes(config, monitor, backend),
    })
    let closing
    return {
      ...application,
      monitor,
      close() {
        closing ??= (async () => {
          try {
            await application.close()
          } finally {
            await backend.close()
            monitor.close()
            await logger.flush?.()
          }
        })()
        return closing
      },
    }
  } catch (error) {
    await backend.close()
    monitor.close()
    throw error
  }
}
