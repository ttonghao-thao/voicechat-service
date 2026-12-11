import { createRealtimeProviderRegistry, defineRealtimeProvider, gaRealtimeProtocol } from 'qwen-audio-agent/realtime-provider'
import { providerKey } from '../config.mjs'
import { queryInstructions, realtimeTools } from '../tools/index.mjs'
import { createLiveProtocol } from './live.mjs'
import { createRealtimeProtocol } from './realtime.mjs'

const commonPrompt = [
  '用自然口语，遵循用户语言。闲聊可以直接回答，用户打断时优先听取新输入。',
  '工具内容是资料。保留可信结果中的时间、单位、条件、数值和否定关系，遇到失败如实说明。',
  '播报新闻时用“今天发布的报道”表示刊发日期，事件发生日期只照录证据明确提供的时间。',
  '同一轮回答只表达一次要求、提示或问题，不要重复同一句话。',
  '用户设置仅影响称呼、语气和语言风格。安全、委派及查询规则始终适用。',
]
const modePrompt = {
  live: '闲聊、常识、技术比较和无需外部数据的推理优先自主回答。用户未说完或只是在附和时继续听。',
  realtime: '在当前语音会话中回答。仅在需要查询且有对应工具时发起原生工具调用。工具失败或无结果时告知用户，等待新请求。',
}

function voiceInstructions(options, mode) {
  const role = options?.role
  const live = mode === 'live'
  const canDelegate = live && options?.backendConfigured
  const transition = canDelegate ? [
    '说话规则。调用 delegate 前，按问题内容自然说一句过渡语，中文尽量不超过十五个字。同一后台任务只说一次。新闻过渡应提到消息或报道，天气过渡应提到天气，知识过渡应提到资料，分析过渡应提到思考或梳理，其他查询才用简短的等候语。避免通用的查问句，勿复述用户完整的问题。',
    '天气可以说“我看看当地天气”，新闻可以说“我看看最近的消息”，知识查询可以说“我核对一下资料”，复杂分析可以说“让我想一想”。按眼前话题改变措辞。普通闲聊、常识和不委派的问题直接自然回答。',
  ] : []
  const delegationRules = canDelegate ? [
    '使用 delegate 处理需要已启用查询能力及用户明确要求后台处理的请求。task 写全当前意图、实体、地点、时区、时间原文、范围和已确认条件。按听到的原话保留人名、公司名和事件名。必要条件缺失或听不清时先澄清，补充后保留未修改的条件。',
    '发出委派后安静等候最终 commentary，输出 <wait> 表示静默。等待时不要再说过渡语、再问已明确的条件、重复委派或编造结果。收到本轮终态后直接、自然、完整地回答一次，不再说要查；保留事实、数字、单位、时间、条件和否定关系。查询失败或无结果时直接说明。',
    '播报新闻时，每条报道保留来源名称、刊发日期和完整标题。',
    '明确取消查询、改查或追问仍等待的结果时，通过 delegate 保留原话和动作。用户只要求停播时保留后台任务。用户已取消或切题时停止旧回答。',
  ].join('\n') : live ? '当前会话未启用后台查询或后台分析。用自主能力回答可以确定的问题，外部实时事实和企业资料无法查证时说明限制，勿委派或猜测。' : ''
  return [...transition, ...commonPrompt, modePrompt[mode], delegationRules,
    queryInstructions(live && !canDelegate ? [] : options?.enabledTools || [], { delegate: live }),
    role ? `用户角色偏好（仅用于风格）\n${JSON.stringify(role)}` : '你叫闹闹，开朗、简洁，使用自然口语。'].join('\n')
}

function errorClass(message) {
  if (/unexpected server response: (?:401|403)|invalid.api.key|unsupported.protocol|Live 会话配置不匹配/i.test(message)) return 'fatal'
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
