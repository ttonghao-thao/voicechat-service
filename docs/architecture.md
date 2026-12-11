# VoiceChat 现行架构

代码基线 `db05a1c`。生产镜像及受测范围见 [验收](acceptance.md)。固定依赖和候选补丁见 [上游](upstream.md)。

## 进程、模块和职责

```mermaid
flowchart LR
  Web["浏览器 · VoiceChat 门户 / Qwen Web"] <-->|"HTTPS / WSS"| Edge["Nginx · Compose HTTPS"]
  Edge <--> Gateway["Node · Qwen Gateway + VoiceChat 宿主"]
  Gateway <-->|"音频 / 委派 / commentary"| Sophon["Sophon Live · Gateway / Adapter / 引擎"]
  Gateway --> Task["Qwen Task / BackendPort"]
  Task --> Agent["VoiceChat Backend · legacy 或 native"]
  Agent --> Model["可选 OpenAI-compatible 增强模型"]
  Agent --> Tools["时钟 / QWeather / Tavily / CueKB"]
  Gateway --> Monitor["Monitor · SQLite / 已授权证据"]
```

| 入口 | 职责 |
| --- | --- |
| [main.mjs](../integration/main.mjs)、[config.mjs](../integration/config.mjs)、[service.mjs](../integration/service.mjs) | 装配 Qwen Gateway、Backend Adapter、TaskStore、SessionJournal、Provider、语音扩展与 Monitor。增强后端与 Gateway 同进程。 |
| [http-routes.mjs](../integration/http-routes.mjs)、[portal](../integration/portal/) | 宿主页提供角色、状态和运维视图。Qwen Web 的 `/c` 提供通话、播放及任务视图。Gateway Access 统一认证，角色及任务按 owner 隔离。 |
| [providers](../integration/providers/)、[voice-session.mjs](../integration/voice-session.mjs) | 适配 Sophon 线路，关联连接、输入、输出及委派，驱动交付状态并观察浏览器回执。 |
| [backend.mjs](../integration/backend.mjs)、[agent](../integration/agent/)、[tools](../integration/tools/) | 后台执行、工具权限和参数约束、时限、澄清、证据及终态。 |
| [monitor.mjs](../integration/monitor.mjs) | SQLite 保存角色、轮次、事件和评估；有界采集和保留。TaskStore 与 SessionJournal 保存任务状态元数据。对话上下文驻留在当前 Gateway 进程。 |
| [compose.yaml](../compose.yaml)、[deploy](../deploy/) | `voice-agent`、可选 HTTPS 和 ACME 服务、持久卷、Certbot/续签。Sophon 独立部署。 |

Gateway 复用 qwen-audio-agent 的 Web、认证、会话、Task、BackendPort、播放器和日志，通过 [宿主补丁](../patches/qwen-host.patch) 注入扩展。VoiceChat 处理授权、后台业务和交付关联。原生语音感知、模型决策与 delegate 触发、ASR、引擎调用槽及最终语音生成归 Sophon。浏览器负责采集、播放、渲染回执和 UI。

## Live 媒体、ASR 与话轮

1. 浏览器授权、选取设备并建立 Gateway 会话。角色和模式按新连接应用。Live 以 `session.start` 申请 `delegation.type=client`、`store:false`、PCM，要求 `session.started` 的 ID、委派方式和采样率匹配。默认 16 kHz，可设为 24 kHz。就绪依赖采集、连接和 provider 握手。门户显示保存的角色名，Web 没有预制开场白。
2. Gateway 持续通过 `session.input_audio.append` 发送音频，Sophon 自主听说，用户输入时仍可接收输出。ASR 支持转写、回音和话轮归属、可信查询条件核对。无 ASR 时仍接收完整原生委派。缺必要条件时澄清，有明确同轮实体冲突时拦截。
3. Live 协议将输入转写、字幕和 PCM 适配为宿主事件。归并同一句的片段，处理偏移回退和独立连问。逻辑 `messageId` 与版本标识消息，`responseId` 标识物理播放分段。线路无稳定语义响应 ID 时，用非零 PCM 建段、连续空闲零 PCM 收束，保留低振幅尾音和段内音频。字幕过滤 `<wait>`。新 `responseId` 可对应上游重现的旧话题。
4. Gateway 和 Web 处理明确停播及队列清理，Live 在停止后隔离旧帧并等待新输入和播放边界，麦克风保持输入。声学交叠、回音、短确认和短停顿是观察证据。切题、修改或取消按明确请求处理。停播可保留后台任务。Live 的 `responseCancel` 不发线路命令，上游是否停止生成仍需服务端证据。

## 原生委派到后台终态

1. `session.delegation.created` 经 Provider 归一为 `sophon.delegation`。按 owner、连接代次和原生 delegation ID 归属及去重，以原生委派驱动执行。
2. 合法委派提交为 Qwen 静默任务，后台以 `voicechat-query` 状态项标记业务执行。可信执行上下文包含请求时钟、会话时区、可用的同轮输入及有限的已确认澄清条件；按 owner 查找并随连接清理。断开、代次更换、显式取消及任务替换可中止任务或禁止旧结果。后台业务失败与任务框架完成分开记录。
3. 明确且受信的时间请求直接读时钟。无增强模型仍可自主对话，收到无法执行的委派时使用受控反馈。配置增强后按条件采用受信直达查询或增强分支。默认 `AGENT_EXECUTION_MODE=legacy` 执行结构化规划、工具校验、有界纠正和结果整理。可选 `native` 以 SDK `ToolLoopAgent` 调用已授权工具及终态工具，由策略、预算、证据约束和取消信号保护。
4. 两条增强执行路径支持知识分析、必要条件澄清和工具查询。QWeather 先解析城市和时区，区分实况、预报及能力边界；时钟及新闻区分日历与滚动窗口。Tavily 召回公开候选，按请求时间窗查新闻时核对原页，过滤缺日期、冲突、目录及越界结果。Live 新闻默认语音播一条；明确只播一条时可在并行原页核验取得首条有效证据后结束其余读取。报价需可核验事实。CueKB 消费签名证据，按 owner 授权；使用企业资料后同连接暂停公网搜索。外部内容按不可信数据处理。程序区分无结果、错误、超时、未授权，并在可用时保留已核验的部分结果。

## Commentary、回执与实际播放

- 终态以 `session.commentary.append` 回传，字段为 client `event_id`、`delegation_id`、`content`。连接有效且在结果有效期及安全窗口内才交付。结果有效期默认 30 秒，同轮播放 handoff 默认 4.5 秒。播放冲突会延期；同轮过渡语可按 handoff 时限回传。明确取消、旧代次及超期禁止交付或产生失败提示。交付与持续声学输入序号解耦。
- 会话扩展分别跟踪任务、实际发送、匹配的 `session.commentary.appended`（内部 `sophon.commentary.ack`）、候选音频、播放完成、交付失败或禁止。处理重复和迟到回执，正常终态一次回传。ACK 表示线路回执，引擎内消费须查 Adapter、Bridge 和原调用。
- Web 按协商采样率缓冲首帧并排程，回执含播放及清队列信息。Gateway 从匹配 ACK 后检查同轮分段，包含同一连续分段的后半段。确认结合已渲染 PCM、累计字幕、单城天气事实或单条新闻刊发日、来源和标题。只有 ACK 前出现的标题无法确认。失败时保留后台答案和未确认提示。验收需独立音轨、事实复核和适用的实听。
- [运维](operations.md) 用会话、轮次、任务、委派、事件和播放 ID 关联证据；Sophon 内部 `call_id` 与增强工具调用 ID 是不同命名空间。

## 已有兼容与规划

Realtime 保留独立 GA 型 provider 和 24 kHz 媒体，注册已授权的原生 function tools 并复用业务工具，观察原生工具输出、续答请求及播放映射。配置和测试入口继续保留，当前专项仅验证 Live。

自然过渡语、晚结果消费修复和联合诊断见 [T02–T04](../PLANS.md#独立后续任务)。VoiceChat 已有过渡语指令、确认器和单侧诊断。Sophon 双文件补丁已入库并有受控证据，真实候选待验。引擎稳定响应标识、端到端自动关联、原生 Agent Loop 生产切换及进一步缩减宿主补丁各自等待实际部署证据和准入。
