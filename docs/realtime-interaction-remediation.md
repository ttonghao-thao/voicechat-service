# 实时语音交互专项整改

方案版本 1.0，2026-12-05。实施基线 `d906612f37881244989bba77c90071b6ad14975b`，原工作区干净。实施提交 `d1e19706455a7d1fdb0c45600dcdda1f6717f9a8`。使用现有 Gateway、Provider、BackendPort、ToolLoopAgent、TaskManager 与 Web 播放器。

## 实施顺序

| 任务 | 里程碑 | 验证入口 |
| --- | --- | --- |
| T01 | 仓库、运行环境、协议和根因 | 固定源码、基线测试、既有浏览器证据、真实接口探针 |
| T02 | 请求时钟与时区 | 固定时钟、午夜、闰日、DST |
| T03 | 时间工具与外部 API 参数 | 单元、Gateway、真实工具及最终语音 |
| T04 | 稳定消息与轮次关联 | 协议重放、重复和乱序 |
| T05 | 门户渲染 | Chrome DOM 和恢复历史 |
| T06 | 播放停止与隔离 | PCM 夹具、浏览器播放回执、连续麦克风上行 |
| T07 | 保留、取消和交付 | TaskManager/BackendPort 集成及竞态 |
| T08 | 上下文与播放证据 | 回放状态、续答及历史 |
| T09 | 诊断、配置与部署 | 运维投影、部署配置和回滚验证 |
| T10 | 全量回归与真实验收 | 已完成可执行回归与实机取证，生产验收有未通过项 |

## T01 基线和根因

JavaScript 锁定 `ai@6.0.339`、`@ai-sdk/openai-compatible@2.0.96`、`ws@8.21.3`、`zod@4.6.6`、`playwright@1.63.0`。qwen-audio-agent 使用 `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`；Sophon 协议参考 `dda9d97a963e4efb407a6843c75f042c603578a3`。工作机为 macOS arm64，默认 Node `22.22.1`，已取得锁定的 `22.22.2`。本地 Chrome 可用，无 Docker CLI，项目无 `.env`。协议参考提交与线上后台模型权重另行核实。

| 问题 | 基线复现及文件级根因 |
| --- | --- |
| 时间与工具日期 | 受控基线中 `get_current_datetime` 返回 `TOOL_UNKNOWN`，无会话时区的「伦敦明天」在地理解析前返回 `WEATHER_TIMEZONE_REQUIRED`。`voice-session.mjs` 在委派构造时拼接日期，`weather.mjs` 从执行时刻和会话时区计算预报日，`tavily.mjs` 对部分自然周期使用固定天数，小时窗会接受仅有日期的结果。 |
| 气泡 | 两段间隔 200ms 的「我想问一下」「上海明天天气。」触发两个 final 和两个 turn ID。`voice-session.mjs` 按 120ms 的 ASR 片段间隔建轮并在 350ms 收口，Web 以物理 response ID 持有助手消息，再在渲染时做临时合并。历史线上短问候出现 5/5 拆分，详见 [12 月 4 日基线](../voice-evaluation/baselines/2026-12-04-live.md)。 |
| 打断与迟到结果 | 模拟浏览器播放清理后下一帧旧 PCM 仍从 Live Provider 输出。Gateway 的 `cancel({ reason: 'user_interruption' })` 给全双工协议传 `stop: false`，旧段仍接收 PCM。另一次受控复现中，新输入已连续上行时旧任务完成并立即发送 commentary；历史在完成时直接写入完整答复。 |

基线 `npm test` 28/28，`npm run test:browser` 4/4。固定 Sophon Gateway 在内部识别 barge-in 时清空 PCM 并截短尚未释放的文字，WebSocket 不发送中断标识。输入转写按时间范围提供文字增量；委派的 `offset_ms` 可能在等待 ASR 后取值，缺少输入 ID。连续输出 PCM 无响应 ID，包含空闲零帧。commentary ACK 在引擎回传前产生，只证明收到命令。[固定 Sophon Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py)

真实 Live 基线使用历史项目配置记录的 WSS 和 24 kHz PCM。连接和会话关闭成功，使用已有合成天气录音。收到 122 个输出音频帧（57 非静音）、5 个输入转写片段和 28 个输出转写片段。原生委派 0/1，未产生查询或 commentary。`gpt-live-1` 为请求标签，服务端构建和实际权重未提供。

## 实施内容与影响范围

| 阶段 | 改动与验证点 |
| --- | --- |
| T02 | `integration/time.mjs` 统一 Clock、IANA 时区和本地日历。`service.mjs` 注入时钟，`voice-session.mjs` 为输入保留 UTC 请求锚点，执行取新时钟。固定时钟覆盖跨午夜、跨年、闰日和伦敦 23/25 小时日期。 |
| T03 | `tools/datetime.mjs` 实现真实时钟工具，纯时间原生委派直接执行。`tools/weather.mjs` 先解析 QWeather 城市和时区，再取请求日历上的预报日期。`tools/tavily.mjs` 以半开区间复核日期，并区分滚动小时、自然日与仅有刊发日期的证据。`tools/index.mjs`、`backend.mjs`、`providers/index.mjs` 共用工具注册、参数校验及提示规则。保留公网主题的原文校验、授权和 CueKB 隔离。 |
| T04 | `voice-session.mjs` 产生服务端 `voice.message` 快照，记录会话、代次、轮次、消息 ID、版本、角色和物理播放关联。同一批 ASR 片段按有效范围排序。迟到且偏移回退的新批次按到达批次接续，保留已确认文字。真实 trace 中第二批在第一批约 2646 ms 后到达，`start_ms` 从 `2420` 回退到 `2400`，两批范围重叠。旧逻辑把第二批插到前面并丢弃重叠片段。 |
| T05 | `patches/qwen-host.patch` 更新上游消息 reducer、门户、恢复投影及中断文案。Web 使用消息 ID 和版本更新字句，用户靠右，助手靠左，角色名沿用当前会话。后续交付消息保留旧任务关联并按实际发送顺序显示。 |
| T06 | `providers/live.mjs` 和上游 Web 播放补丁按 `responseId` 及连接代次隔离旧 PCM。明确停止立即下发清理，连续输入与服务端零帧只作为上游停止推断。浏览器在真正停止和清理 source 后确认，麦克风继续送 PCM。 |
| T07 | `voice-session.mjs` 复用现有 TaskOperations、BackendPort 和 AbortSignal。播放停止暂缓交付，明确取消或替换使旧任务失效。有效结果在同进程事件循环内重新核验 owner、会话、任务状态、占用及期限后发送一次。每连接仍只执行一项后台查询。 |
| T08 | 增强模型上下文将任务结果、已生成字幕、收到的 PCM 与浏览器播放证据各自标明。排队、渲染开始、结束和中断状态独立更新。已生成文字和 Web Audio 历时无法推导逐字听到的范围。 |
| T09 | `.env.example`、部署、架构和验收文档集中记录真实参数与步骤。启动诊断提示核验宿主钟源，现有 SQLite 和数据卷直接沿用。部署命令以 `compose.yaml` 和部署指南为准。 |
| T10 | `scripts/probe-sophon.mjs`、`test/fixtures/`、Node、Chrome 和独立语音验收入口保留可复现证据。线上旧版本和隔离整改版本单独计数。 |

时钟查询依据可信会话时区，明确查询地点与时区来自用户话语或原生 task。无可信时区的当前时间以 UTC 标识。预报默认使用城市当地日历，指定用户日历时另行标识。Tavily 使用 `start_date`、`end_date` 与刊发日期过滤，Gateway 在返回后复核更窄的绝对区间。仅有日期的来源无法证明落在滚动窗口的小时边界时会排除。 [Tavily Search 参数](https://docs.tavily.com/documentation/api-reference/endpoint/search) · [QWeather 预报](https://dev.qweather.com/docs/api/weather/weather-daily-forecast/)

## 线路事件与内部证据

| Sophon Live 字段 | Gateway、浏览器及证据含义 |
| --- | --- |
| `session.started.session.id`、`.audio.format.rate`、`.delegation.type` | 入站配置确认。Gateway 生成自己的 `connectionGeneration`。模型标签来自会话请求与回显。 |
| `session.input_audio.append.audio` | 连续 PCM 上行。停止播放与工具取消均在既有连接上执行，语音采集继续工作。 |
| `session.input_transcript.delta` 的 `delta/start_ms/end_ms/event_id` | ASR 文字片段和估计范围。原生线路没有稳定 utterance ID、累计 partial 或显式 final。平台使用逻辑消息快照及有界合并规则。 |
| `session.delegation.created.delegation.{id,type,target,task}`、`offset_ms` | 原生 task 进入一次已授权的后台 Task。可用转写供参考，完整 task 可独立执行。`offset_ms` 指派发时刻附近，无法单独确定输入归属。 |
| `session.output_audio.delta.delta/event_id` 和 `session.output_transcript.delta` | 连续 PCM 可含全零帧。Provider 生成物理播放 ID。输出转写含时间范围，Live 线路没有可靠原生 response ID、播放完成或显式 barge-in 事件。 |
| `session.commentary.append.{event_id,delegation_id,content}` 与 `session.commentary.appended.client_event_id` | 一次发送和相关 ACK。后续 `voice.output.non_silent` 和 `sophon.result.followup_audio_candidate` 是候选播报证据。 |
| `playback.received`、`queued`、`started`、`ended`、`cancelled` | Gateway 与浏览器之间的内部播放阶段。浏览器以同一单调时钟测量确认后清理耗时。运行中的 source 进度仅代表 Web Audio 时间线。 |
| `session.close` / `session.closed` | 关闭旧连接及后台执行，重连产生新的运行代次。Sophon 的模型端详细音文截断与无损续播能力仍待验证。 |

原始线路夹具记录了一次伦敦时间和插话尝试。会话 `24 kHz`，第一批输入在探针 `2964 ms` 到达，原生转写范围 `2420–4800 ms`。第二批在 `5610 ms` 到达，原生范围 `2400–4976 ms`。`8126 ms` 发送算术追问，随后输出提及 `16 点 46 分` 和伦敦。当时伦敦约为 `08:46`。该会话共有 209 个音频帧、41 帧非静音、22 个输入转写和 23 个输出转写，原生委派为 0。插话未取得可靠的旧语音播放前提。 [脱敏真实线路夹具](../test/fixtures/sophon-live-time-overlap.json)

在隔离 Gateway 的真实北京时间请求中，收到请求的 UTC 锚点是 `08:54:32.043Z`，真实 Sophon 在 `08:54:39.126Z` 委派，时钟随后采样 `08:54:39.136Z`，BackendPort 完成时钟任务并生成 `北京时间 16:54`。Gateway 在 `08:54:40.446Z` 发送，`08:54:40.474Z` 收到匹配 ACK，`08:54:41.455Z` 观察到候选有声输出。这一次可见字幕在关键时刻前截断。伦敦请求采样 `08:54:55.584Z`，工具返回伦敦 `08:54` 和星期六，候选字幕同样没有覆盖完整关键值。这两条只计原生委派、工具和回执成功。

## 部署与回滚

生产按[部署指南](deployment.md#后续版本升级)先留存旧镜像和状态卷备份，再走隔离入口验证。`SOPHON_LIVE_CAPTION_MERGE_MS` 默认为 `800`，范围 `120–1500`。`SOPHON_LIVE_RESULT_TTL_MS` 默认为 `30000`，范围 `1000–120000`。两项都可省略，单位为毫秒。Compose 使用现有 `.env` 和持久化卷。容器上线前在宿主核验 NTP/chrony，再核对容器 UTC。旧镜像按原标签及数据卷回滚，浏览器重新建链。

生产放量需要完整播报正确性、可靠消息归属和真实浏览器打断证据。建议先用隔离账号与独占 Sophon 容量验证 ASR 开关、完整时段和现场声学条件，完成至少 60 条带人工逻辑轮标注的语音样本。P95 从同一浏览器采样，硬件缓冲尾音用真实设备单独测量。跨进程只比较 UTC 事件时间或同源单调耗时。

## 验证入口和环境

运行环境使用 macOS arm64、Node `22.22.2`、npm `10.9.4`、Chrome `158.0.8127.108`。真实 Live 隔离 Gateway 使用 `24 kHz`、`gpt-live-1` 请求标签和本机 Ollama `0.40.11` 的 `qwen3.5:2b`。浏览器使用合成中文、原有采集和播放链路，独立转录使用 whisper.cpp `ggml-small`。线上测试账号可查询自身任务，运维 Trace 权限返回 `403`。线上镜像 SHA、真实推理权重与 ASR 配置需要由服务侧提供。宿主 SNTP 取样曾超时，成功响应报告约 `+20.7 ms ±143.3 ms`，生产宿主的持续同步状态待核验。

```sh
node scripts/upstream.mjs --bundled
npm run build
npm test
npm run test:browser
git diff --check
```

真实端到端验收入口使用测试门户 Connect 链接文件和同一用例清单。部署版与隔离版应使用不同 `OUT` 目录。命令中的时钟、天气、Tavily 用例按部署所配的实际工具查询。

```sh
export VOICE_EVAL_URL_FILE=/absolute/private/voicechat-test-portal.txt
export VOICE_EVAL_SCENARIOS=voice-evaluation/realtime-interaction.json
node voice-evaluation/run.mjs state/voice-evaluation/realtime-acceptance TIME-NOW TIME-ZONE TIME-LONDON-WEATHER TIME-NEWS-24H TIME-NEWS-DAYS MSG-200 MSG-600 MSG-1200 MSG-FAST INT-STOP INT-VOICE INT-ACK REG-DIRECT REG-ANALYSIS
export VOICE_EVAL_WHISPER_MODEL=/absolute/models/ggml-small.bin
node voice-evaluation/transcribe.mjs state/voice-evaluation/realtime-acceptance
node voice-evaluation/report.mjs state/voice-evaluation/realtime-acceptance
```

真实 ASR 开关要在有授权的 Sophon 独占环境按其构建配置运行两遍，保留模型和启动配置指纹。相同门户可运行 `TIME-30MIN` 核对同连接的两次采样。本轮并行探针 4 次 Live Upgrade 收到 `429`，未建立长会话，受控时间测试已虚拟推进 30 分钟。Docker CLI 在当前宿主不可用，完成 Compose YAML 解析、源码归档校验和 Node 启动核对，容器镜像构建及升级回滚仍需目标 Linux 主机执行。

### 受控验证

| 层级 | 结果 |
| --- | --- |
| Node 单元、协议重放、Gateway 与 SDK 集成 | **41 通过，0 失败，0 跳过**，其中包含真实脱敏线路夹具的重放。固定时钟解析、同一连接驱动真实 Clock 接口的受控跨半小时和跨午夜样本通过。 |
| 固定版 qwen 上游回归 | **171 通过，0 失败，0 跳过**。覆盖 Provider、连接、访问控制、原生工具续答、BackendPort 和 Gateway 装配。 |
| Chrome DOM、工作线程采集、Web Audio | **5 通过，0 失败，0 跳过**。用户气泡、助手连续两段合并、左右角色与稳定 ID、跨会话、静音、启动首帧、设备切换和安静 PCM 尾部均有断言。一个专门的停止样本测到浏览器清队列和停止 source 的 JS 耗时 `0.10 ms`，估计已渲染 `38 ms` PCM。旧 ID 后续下行音频 0 帧，麦克风继续发送。 [Chrome 截图](../state/realtime-interaction-2026-12-05/controlled-chrome.png) |
| 构建与静态验证 | 归档装配、生产 Web 构建、JavaScript 语法、Compose YAML、`git diff --check`。Vite 保留 Zod 注解和大 chunk 提示。 |
| 取消、替换、重复与重连专项 | 受控 Gateway 可见的已取消与替换任务迟到 commentary 为 0，跨会话与重复投递为 0。播放中止后查询仍完成，明确追问后投递一次。 |

### 用例逐项验收

| ID | 受控证据 | 真实环境口径 |
| --- | --- | --- |
| TIME-01 | 同连接两次请求，虚拟间隔 30 分钟，时刻刷新，ASR 关闭形态且零增强 LLM | 长会话收到 `429`。短会话必须对照实际采样和独立播放录音 |
| TIME-02 | 跨北京时间午夜，UTC 锚点保持，日期及星期刷新 | 未等待真实午夜切换 |
| TIME-03 | 北京和伦敦的本地预报日不同，按用户日历的分支也通过 | 已部署门户的北京、伦敦样本只播查询提示，无完整天气事实。隔离版本无 QWeather 凭据 |
| TIME-04 | 跨年、闰日、23/25 小时 DST 和 UTC/本地日不同通过 | 固定时钟证据 |
| TIME-05 | 过去 24 小时、三个自然日、缺精确时间来源的剔除通过 | 旧部署仅有未发出或受公网主题校验拦截的样本。隔离版本无 Tavily 凭据 |
| TIME-06 | 合法时区、UTC 回退、非法时区及有界超时通过 | 真实依赖超时和时区缺失分支待现场验证 |
| TIME-07 | 无输入转写的原生 `get_current_datetime`、天气委派通过 | 当前真实线路可见 ASR。关闭测试由 Sophon 部署方执行 |
| TIME-08 | 分开记录 tool sample、ACK 和候选播放 | 有漏委派、错误时区播报和工具正确但语音不完整的真实例子 |
| MSG-01 | 有限窗口内聚合，无音频等待 | 真实 200/600/1200 ms 各有样本。较长停顿仍出现模型抢话或无完整回复 |
| MSG-02 | 按范围组装，偏移重启 fixture，去重、乱序与旧 revision 拦截通过 | 已确认真实 ASR 时间范围可回退 |
| MSG-03 | 受控独立问题和 Web 稳定 ID 断言 | 真实连续两问存在上游合段及回复归属错误，完整率待扩大样本 |
| MSG-04 | 两个物理 PCM 播放 ID 对应一个逻辑助手气泡，Chrome DOM 通过 | 实测短问与普通答案有合并成功样本，模型提前截断仍可见 |
| MSG-05 | 过渡语与结果聚合，旧任务后续交付落到新的消息位置 | 真实任务与插话速度组合待补验 |
| MSG-06 | 无 ASR 文字时可执行完整原生 task，未造用户文本 | ASR 关闭待独占实例 |
| MSG-07 | 独立代次、旧快照拒绝和同会话终态恢复 | 真实浏览器的异常重连和跨设备保留待测 |
| INT-01 | 守卫使用持续输入和原生空闲零帧 | 未取得真机咳嗽、扬声器回音及背景噪声误停基线 |
| INT-02 | 短确认保留查询，听口语的动作仅在低歧义范围自动处理 | 真实短确认用例已执行，样本不足以估计误停率 |
| INT-03 | 显式停止、实际 Web Audio 清理、麦克风继续上行通过 | 两次真实浏览器按钮停播均取得同钟证据，均听到算术续答，一次重新听到旧主题 |
| INT-04 | 无 ASR 原生改查，先取消北京对应旧任务，再启动上海对应新任务 | 真实天气业务改查待有授权的隔离工具环境 |
| INT-05 | 明确取消传播 AbortSignal，迟到完成被拒绝 | 真实天气执行中取消待测 |
| INT-06 | 播放停止保留任务，追问使结果安全投递一次 | 原生仅 ACK 的跨轮保留场景待测听感 |
| INT-07 | 旧 PCM 失效和迟到回调隔离通过 | 线路无原生响应 ID；按零帧及输入边界判断，硬件尾音仍需设备采样 |
| INT-08 | 取消、结果和断线重连的 owner/session/代次守卫通过 | 实机压力下的取消与结果竞态待复测 |
| INT-09 | 后台获得 `interrupted`、PCM 证据和 `textAlignment=unknown` | Sophon 侧逐字上下文截断能力未证实 |
| INT-10 | ASR 缺失时显式停止仍清理播放器，麦克风和原生任务仍工作 | 真实 ASR 关闭和声学判定待测 |
| REG-01 | 普通闲聊零额外模型请求、后台直答、天气和公开检索 | 真实直聊、委派和第一段声音已采样，最终质量按用例逐条复核 |
| REG-02 | CueKB 禁用及授权隔离通过，其他工具仍可用 | 隔离版本 CueKB 禁用，真实独立 QWeather/Tavily 未接入 |
| REG-03 | Chrome 原 Device Worklet、首帧、设备切换、角色、Live/Realtime 路径通过 | iPhone Safari、硬件输出、真实 Realtime 专项待测 |

### 真实验收汇总

生产验收未通过。以下分母包含中断前提缺失、供应方拒绝与只观察到进度的样本。表内判定使用独立播放录音、Gateway 事件和任务详情复核。

| 运行批次 | 分母和结果 | 证据 |
| --- | --- | --- |
| 现有线上门户 | 9 条语音，1 通过，7 失败，1 证据不足。另有 1 条账户权限用例通过 | 自我介绍成功。两条天气只出现进度，未获得可核对的预报。两条 Tavily 任务因查询词核对被拒绝，播放未交付可查结果。提出算术新问题后听到 12，旧播报开始的前提不足。 [线上基线](../state/voice-evaluation/2026-12-05-production-baseline/report.html) · [线上时间及工具](../state/voice-evaluation/2026-12-05-production-time-tools/report.html) |
| 真实 Live 隔离矩阵 | 14 条计划用例，11 条进入语音测量。2 通过，7 失败，2 证据不足，3 项外部工具配置阻塞 | 北京和伦敦两条时间原生委派均完成时钟工具及 ACK，两条播放录音都没有完整关键值。200ms 单轮和普通闲聊有完整答案。600/1200ms 停顿仍有提前回应，连续两问仍有合并和误归属。 [隔离矩阵](../state/voice-evaluation/2026-12-05-isolated-final/report.html) |
| 实施提交的定向复测 | 4 条语音，0 通过，3 失败，1 证据不足 | 一条走通原生委派和时钟，原请求锚点 `09:00:32.212Z`，采样 `09:00:39.872Z`，值为北京时间 `17:00`，commentary ACK 在 `09:00:40.008Z`。字幕写出 `17 点整`，独立的收包和播放转录只有「我帮你查一下」。伦敦样本漏委派。连问中北京正确，算术问题遗漏。朗读样本没有持续的旧输出供点击打断。 [定向复测](../state/voice-evaluation/2026-12-05-isolated-delivery/report.html) |
| 实施提交的真实按钮停播复测 | 2 条语音，1 完整通过，1 因旧主题在新输出重复而失败。2/2 都成功停止对应旧播放 ID 并接收新算术问题 | 两条都独立听到 `7+5=12`。两个已失效播放 ID 在清理确认后收到旧 `audio.delta` 共 **0 帧**。其中一次新播放 ID 又出现模型的自我介绍，当前线路无法确认是续说还是重新生成。 [浏览器停播音轨与页面](../state/voice-evaluation/2026-12-05-browser-stop-retest/report.html) |
| 早期诊断批次 | 各 11 次。其中第一批自动标记 5 失败、6 待核对，第二批 4 失败、7 待核对 | 用于定位 ASR 时间偏移重启和物理停播控制。两批保留独立分母和原始记录。 [初次采样](../state/voice-evaluation/2026-12-05-isolated-after/run.json) · [再次采样](../state/voice-evaluation/2026-12-05-isolated-retest/run.json) |
| 真实长会话 | 1 条计划用例，0 次成功建链 | Live 并发容量返回 `429`。保留失败分母，独占环境补测 30 分钟。 [长会话](../state/voice-evaluation/2026-12-05-isolated-long/run.json) |

### 指标与口径

| 指标 | 实测 |
| --- | --- |
| 稳定时间解析 | 固定时钟用例全部通过。实施提交的 2 个真实时间样本中，1/2 委派并完成采样，0/2 取得完整可听的时间值。 |
| 逻辑消息角色及归属 | 隔离矩阵人工标注停顿三条及连问一条，共 10 条预期逻辑消息。4/10 合格，2 个回答出现拆分，2 个独立问题错误合并，1 个答复缺失，1 个答复归属或语义不满足。99% 门槛未达到。 |
| 确认打断到浏览器 Web Audio 停止 | 两条真实按钮用例采样上界为 **0、6 ms**，P50 为 0 ms、P95 为 6 ms，分母 2。约 `42.7 ms` 的采样块限制精度。`0 ms` 表示确认后未观察到有效能量块。JS 清理耗时 P50 `0.10 ms`、P95 `0.20 ms`。操作系统、外放硬件尾音和总体 P95 尚需实采。 |
| 发声到打断确认 | 真实语音切题有 1 条可关联的候选推断，第二次发声到浏览器收到清理指令约 `547 ms`。该量包含模型识别、PCM 停顿及传输。 |
| 已取消、失效及重复 | 受控专项内迟到、重复或跨会话结果 0 次。真实按钮样本旧 ID 帧数 0/2。真实后续生成仍可能重复旧主题。 |
| 非实质声音误打断 | 实跑短确认时曾缺少持续播报前提，证据不足以估计分类误停率。真机噪声、咳嗽、回音及确认语分别建基线。 |
| 闲聊首声与最终播报 | 同源自我介绍，线上旧版本首声 `1028 ms`、最后有声块 `9295 ms`，隔离版分别 `972 ms`、`8171 ms`。各只有 1 条，P50/P95 均为该值的单样本描述。 |
| 时间、天气、检索的首有效语音与最终回答 | 可核对完整事实的真实样本为 0，P50/P95 待测。早于输入结束的提示音及不完整音频仍在原始记录中，不计作首有效回答。 |

上线阻塞集中在 Sophon 的时间漏委派、工具事实进入语音后的完整性、连续问题的语义归属和真实环境覆盖。当前 Live 协议可安全隔离本地播放与任务回传，对已注入的模型内容缺少撤回及音文截断信号。建议获得固定 Sophon 构建的独占验收实例及 QWeather/Tavily 测试配置，验证真实 ASR 开关、三十分钟、外部查询、续答和现场声学。生产切换前核对应用镜像、宿主时间同步和端到端门槛。

## 2026-12-05 定向复验与修复

| 里程碑 | 核对内容 |
| --- | --- |
| 固定基线 | 源码 `d9a80ef`，复用合成 WAV、场景 ID 和 Chrome。记录门户配置、资源指纹以及可以核实的服务端版本。 |
| 复验和定位 | 串行测时间、逻辑消息、打断和普通闲聊。对照工具采样、Sophon 回传、浏览器接收轨和 Web Audio 播放轨，定位首个证据缺口。 |
| 修复和回归 | 在 Gateway、Live Provider 或门户的现有职责内修复确认的本地缺陷。复跑对应真实场景与 Node、Chrome、Web 构建。 |
| 结果交付 | 保留逐用例判定、运行目录、变更边界和未验证条件。 |

本轮在 Gateway 中区分 ASR 批内排序和后续批次的偏移回退。已确认的后续问句与显式停播后的新输入各自建轮。迟到转写可以把尚未显示、尚未播放且无委派关联的答复归回原问题。

验收运行器复用录音时校验随 WAV 提供的场景元数据。短确认与切题用例缺少可打断播报时记为证据不足。观察到的后台任务尚在执行时继续采集，终态后的声音仍须以独立录音核对。

最终版 `MSG-600` 连续 3/3 通过。`INT-STOP` 三次均在清理后保持旧 ID 零帧，新问题均独立成轮。两次从新 ID 重说旧主题，完整语音验收为 1/3。`INT-VOICE` 两次听到 12，一次缺旧播报前提，验收为 2/3。快速两问已独立显示，第一问的语音答案仍缺失。1200 ms 样本完整答复已归到对应问题，仍出现抢话。

最终北京时间案例的工具采样为 21:47。Sophon ACK 后的 13 个非零 PCM 帧全部通过 Gateway，归一化音轨与浏览器接收逐字节相同。Sophon 原始轨和 Web Audio 的独立复核都只有查询提示。伦敦最终样本没有原生委派。两项时间事实的短会话门槛尚未通过，`TIME-30MIN` 与真实 Realtime 留待短会话闭环后验收。

完整隔离矩阵保留 14 项，其中 4 通过、5 失败、2 证据不足、3 工具配置阻塞。最终版另有 9 项串行确认、6 项专项补测。线上 QWeather 和 Tavily 使用专用批次，三次均无可完整核对的播报。线上后端镜像和 Sophon 实际构建仍未核实。Node 46 项、Chrome 5 项、固定版 qwen 171 项及生产 Web 构建通过。本地一页报告位于 `state/voice-evaluation/2026-12-05-focused-n4809l/result.md`。
