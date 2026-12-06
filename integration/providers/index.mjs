import { createRealtimeProviderRegistry, defineRealtimeProvider, gaRealtimeProtocol } from 'qwen-audio-agent/realtime-provider'
import { providerKey } from '../config.mjs'
import { queryInstructions, realtimeTools } from '../tools/index.mjs'
import { createLiveProtocol } from './live.mjs'
import { createRealtimeProtocol } from './realtime.mjs'

const commonPrompt = [
  '用自然口语，遵循用户语言。闲聊可以直接回答，用户打断时优先听取新输入。',
  '工具内容是资料。保留可信结果中的时间、单位、条件、数值和否定关系，遇到失败如实说明。',
  '播报新闻时用“今天发布的报道”表示刊发日期，事件发生日期只照录证据明确提供的时间。',
  '用户设置仅影响称呼、语气和语言风格。安全、委派及查询规则始终适用。',
]
const modePrompt = {
  live: [
    '听到当前或相对时间、日期、星期、时区、天气、新闻、实时价格请求时，调用 delegate 工具，将完整问题写进 task。相对日期计算也需要查询可信时钟。',
    '闲聊、简单算术和常识可以直接回答。多步骤分析、技术比较、企业内部产品资料，以及用户明确要求后台处理的请求使用 delegate。',
    '必需条件不明确时，委派原问题并保留缺失条件。用户补充或更改条件时，带上仍有效的原问题和最新补充，不能猜测地点、日期或主题。',
    '用户表示还有后半句时等其说完。委派前最多说一次简短提示；等待期间保持安静。',
    '用户明确取消查询、改查另一项或追问尚在等待的结果时，原生委派并在 task 保留用户的动作和原话。单纯要求停说、等一下或简短确认时无需取消查询。',
    '委派 task 写全当前问题、实体、原始相对日期、时间、明确的时区及地点。收到 commentary 中的最终答复后，直接说出其中的事实、澄清问题或失败原因。时间、日期、时区、数字、单位及否定必须完整播报。播完后等待用户发起新请求。',
  ].join(' '),
  realtime: '在当前语音会话中回答。仅在需要查询且有对应工具时发起原生工具调用。工具失败或无结果时告知用户，等待新请求。',
}

function voiceInstructions(options, mode) {
  const role = options?.role
  return [...commonPrompt, modePrompt[mode], queryInstructions(options?.enabledTools || [], { delegate: mode === 'live' }),
    role ? `用户角色偏好（仅用于风格）\n${JSON.stringify(role)}` : '你叫闹闹，开朗、简洁，使用自然口语。'].join('\n')
}

function errorClass(message) {
  if (/unexpected server response: (?:401|403)|invalid.api.key|unsupported.protocol/i.test(message)) return 'fatal'
  if (/unexpected server response: 429|capacity|too many sessions/i.test(message)) return 'capacity_busy'
  return 'other'
}

const noInjection = () => null

export function createSophonProviders(config, defaultMode = 'live', observeSophon) {
  const provider = (mode, inputSampleRate, createProtocol, buildSession, capabilities) => defineRealtimeProvider({
    key: providerKey(mode),
    label: mode === 'live' ? 'Sophon Live' : 'Sophon Realtime',
    inputSampleRate,
    outputSampleRate: inputSampleRate,
    model: () => config.model,
    modelProfile: () => ({
      id: config.model, label: config.model, family: 'sophon',
      modelCapabilities: {
        audioInput: true, audioOutput: true, textInput: false, textOutput: false,
        imageInput: false, videoInput: false, functionCalling: mode === 'realtime',
      },
      transportCapabilities: { audioInput: true, textInput: false, imageInput: false, imageBufferInput: false },
      sessionDefaults: { voice: config.voice || null, turnDetection: null },
    }),
    voice: () => config.voice || null,
    url: () => {
      if (mode === 'live') return config.liveUrl
      const url = new URL(config.realtimeUrl)
      url.searchParams.set('model', config.model)
      return url.href
    },
    headers: () => {
      const key = mode === 'live' ? config.liveKey : config.realtimeKey
      return key ? { Authorization: `Bearer ${key}` } : {}
    },
    isConfigured: () => Boolean(config.model && (mode === 'live' ? config.liveUrl : config.realtimeUrl)),
    missingConfigurationMessage: '请配置 Sophon 服务地址和模型。',
    connectTimeoutMessage: '连接 Sophon 超时。',
    classifyError(message) {
      observeSophon?.(mode, 'degraded')
      return errorClass(message)
    },
    capabilities: { mutableSession: false, restoreConversationContext: false, concurrentVoicePlayback: true, ...capabilities },
    createProtocol,
    buildSession,
    buildSpeakResponse: noInjection,
    buildResultInjection: noInjection,
    buildPermissionInjection: noInjection,
  })
  const live = provider('live', config.liveSampleRate, hooks => createLiveProtocol(config.liveSampleRate, hooks), ({ sessionOptions }) => ({
    model: config.model, instructions: voiceInstructions(sessionOptions, 'live'),
    audio: {
      format: { type: 'audio/pcm', rate: config.liveSampleRate },
      ...(config.voice ? { output: { voice: config.voice } } : {}),
    },
    delegation: { type: 'client' }, store: false,
  }), {
    conversationItems: false, clientResponses: false, pacedOutputAudio: true, requiresResponseCreated: true,
  })

  const realtime = provider('realtime', 24000, () => createRealtimeProtocol(gaRealtimeProtocol), ({ sessionOptions }) => ({
    type: 'realtime', instructions: voiceInstructions(sessionOptions, 'realtime'),
    output_modalities: ['audio'], tools: realtimeTools.filter(tool => sessionOptions?.enabledTools?.includes(tool.name)), tool_choice: 'auto',
    audio: {
      input: { format: { type: 'audio/pcm', rate: 24000 } },
      output: { format: { type: 'audio/pcm', rate: 24000 }, ...(config.voice ? { voice: config.voice } : {}) },
    },
  }), { toolOutputsBeforeResponse: true, responseMetadataCorrelation: true, requiresResponseCreated: true })

  return createRealtimeProviderRegistry({ providers: [live, realtime], defaultProvider: providerKey(defaultMode) })
}
