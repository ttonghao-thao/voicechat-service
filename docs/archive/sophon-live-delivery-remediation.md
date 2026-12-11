# Sophon Live 委派结果归属与播报完整性

> 历史快照（代码基线 `db05a1c`）。现行规则和状态从 [文档入口](../../README.md) 查阅。

## 人物新闻的 ACK 后漏播与过渡语

2026-12-11 用原周杰伦 WAV 和同一份凤凰网报道固定结果直连实际 Live 服务。原生委派后 6.002 秒发送结果，收到 ACK 后原始 PCM 播报了「前天」、凤凰网及完整事件。6.652 秒及 8.504 秒发送相同结果，仍各获一次匹配 ACK，原始 PCM 只有查询提示。旧隔离漏播轮次在委派后 6.470 秒回传，实际成功轮次在 5.105 秒回传。复现链路不经过 VoiceChat Gateway 或浏览器。

固定公开 V2 Gateway 在 websocket 收到 commentary 时先回 ACK，再在 0.6 秒合并窗后提交。默认 7 秒的空进度仍可能先占用同一个 `call_id`。受控单次消费对照复现了「结果在 7 秒前到、合并后才写入，空进度已先消费」。补丁在接到非空终态时立即取消尚未触发的定时器，默认关闭空进度，并让仅含 thinking 的更新等待最终结果。向引擎提交时记录会话、委派、原调用和返回值。真实部署的内部 Adapter/Bridge 日志未开放，现有 ACK 只能证实入口收件。

VoiceChat 仅对 Live 确定只播一条的新闻并行核对原网页，首个日期核验成功后取消其余未完成的读取。多条或未取得可核实报道时沿用完整取证过程。单条新闻确认器对引号样式归一，按同轮 ACK 后完整渲染的音频、标题、发布方和刊发日核对。真实漏播仍显示未确认。

两版会话提示词下的真实音轨均显示新闻、天气和分析使用固定的「我查一下」。固定发布包的推理网关在原生工具调用时直接把 `TOOL_FILL_ZH` 交给现有语音合成。补丁让 Live 的原生模型工具在生成任务时同时提供简短过渡语，推理网关校验长度、问法和主题，必要时按任务使用简短兜底表达。过渡语在调用交付前从推理内部参数移除，重试按原任务去重。后台收到的任务和公开 Live 事件完全沿用原格式。 [固定公开推理网关](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/gateway.py#L538)

原始证据保存在 `state/voice-evaluation/2026-12-11-live-progress/`。补丁使用固定公开源码、受控单次消费引擎和模拟 Thinker 流式回包验证。Sophon 独立主机仍需授权才能核对运行版本、实际 Adapter 和推理网关指纹并以原录音复测。 [固定公开 Live Gateway](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py) · [上游补丁](../../patches/sophon-v2-live-result.patch)

## 生产端点回传时机与重复内容

2026-12-10 对实际 Sophon Live 地址重放两条生产门户 WAV，天气与科技新闻各执行一次立即回传和一次延迟 8.5 秒回传。每轮只发送一条固定结果，四条 ACK 在 30–33 ms 返回。即时天气播报了小雨和零下三度，即时新闻说出了固定结果的报道来源和核心事件。晚回包时，天气第二段字幕比回传早 382 ms，原始语音播成多云和 18–26 度。晚回包新闻的第二段等待字幕比回传早 41 ms，原始语音没有固定结果。天气和新闻输入及每条回包在对应的两次试验保持一致。 [本轮语音复验](acceptance-through-2026-12-11.md#2026-12-10-生产-live-查询复验与修复)

公开 4-bit 构建的 model 模式默认在第 7 秒提交空进度结果，早、晚提交使用同一个内部 `call_id`。在单次消费的引擎上，空进度可先完成该调用的等待，后续真实结果仍会收到 Live ACK。生产时序与这条路径相符，是否经过同一 Adapter 和结果等待槽仍以实际服务的同轮内部日志为准。 [固定 Live Gateway 源码](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py#L280)

[Sophon 补丁](../../patches/sophon-v2-live-result.patch) 基于固定快照中两份源码。Live 入口 `live/sophon_live_v2/gateway.py` 的 SHA-256 为 `db4814398486ed1c0e2b3d83124da97846ccbad024d6b4869f2b87e1e6471a23`。推理入口 `gateway.py` 的 SHA-256 为 `c9477ab231f7ce745d1006bed637d2dc1627e922ebc8f50355ea2091a5031247`。应用补丁后，在使用单次终态回传的 Sophon Live model 模式实例上设 `SOPHON_LIVE_IDLE_UPDATE=0`，禁止空进度占用结果通道。未应用补丁的版本会把 `0` 当成立即触发。补丁同时按类型和内容去除合并窗内的重复块。使用相同源码函数和单次消费的受控引擎对照，关闭空进度后，延迟真实结果消费一次，重复回包在合并内容内保留一份。真实候选需沿用原人物新闻录音复测 6.65 秒和 8.5 秒的迟到条件，按同一 `call_id` 核对终态提交、消费和完整原始音轨。

## 北京实况回传时机对照

2026-12-10 用户确认 iPhone 未播报 `task_1` 的实际天气结果。为排除 VoiceChat 转发及浏览器的影响，用此前已授权的 Sophon 验收端点直连 `W01` 录音。四轮委派文本均为“查北京今天天气”。使用同一段 PCM 和同一个固定回包，测试真值为北京多云、零下六摄氏度。

| 固定结果回传 | 匹配 ACK | Sophon 原始 PCM 的独立转录 |
| --- | --- | --- |
| 原生委派后立即发送，实测均约 1 ms | 2/2 | 两次均播出北京多云、零下六度。 |
| 原生委派后延迟 8.5 秒，实测 8502–8504 ms | 2/2 | 两次均播出 18 至 26 度，均未播出固定结果。错误语音分别在发送回包前 492 ms、356 ms 起声。 |

这组直连确认验收端点能在真实结果到达前生成天气事实，并在回执后遗漏最终结果。公开 V2 的 `_idle_update` 默认在委派后 7 秒触发；它与最终 commentary 都调用同一个 `call_id` 的 `tool_result`。生产需以现场同次委派核对实际 Gateway、Adapter 和内部 `call_id`，确认是进度先消耗终态等待槽，还是引擎在结果前自行续答。修复应保证结果未到达时仅允许等待提示，最终结果能在原调用独立消费并触发播报。两个时间条件都需复测。 [V2 Gateway 源码](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py#L302)

原始材料在 `state/voice-evaluation/2026-12-10-weather-followup/`。`input.pcm` 的 SHA-256 为 `8c5ee7bb2e86f6a128987db3ce77410ca7bc50aa8fd9b54dd66e09965a0baebe`。第二对使用生产同名请求标签，协议回显无法确认实际权重或生产实例身份。

## V2 公开源码与生产证据

2026-12-10 使用生产门户观察到伦敦日期和星期完整播放，科技新闻仍只有进度提示。显式停止自我介绍后，浏览器在另一响应 ID 收到包含旧自我介绍和新算术答案的 PCM。读取本人任务详情可证实新闻任务有搜索活动和 28 秒分析超时。现有账号缺少同轮原生委派、commentary ACK、Sophon 原始音轨及服务日志。可以把停播后旧话题重现定位到浏览器播放之前，内部首个失败环节仍待验证。 [本轮基线](acceptance-through-2026-12-11.md#2026-12-10-sophon-v2-live-委派专项)

部署后南京天气样本在后台终态前就收到并播出未经查询结果支持的高低温。Chrome 样本后续获得实况 7.01°C，收件和播放都没有这条结果。四次现场复现的第二段音频集中在任务运行后约 8 秒。核对同一次 `sophon.result.sent` 和 `sophon.result.acknowledged`，再比较 Sophon 的 `_idle_update`、`_post_update` 对应的 `tool_result` 回执、等待槽消费和原始音轨。若确认空进度先消费调用，隔离环境用同源 WAV 分别在默认进度定时器前后提交同一条固定结果，对照禁止进度写入该调用槽后的终态消费及音轨。 [部署后复现](acceptance-through-2026-12-11.md#2026-12-10-部署后查询与播报复现) · [公开 V2 默认计时与回传](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py#L78)

| 公开 V2 源码证据 | 可核对的服务端整改与联合验证 |
| --- | --- |
| 固定模型包 `fcb44b6` 的 `serve.sh` 设置 `SOPHON_LIVE_ENGINE=v2`，但 Live `LiveSession.on_start` 直接构造 `VllmOmniAdapter`。其 `tool_result` 发 HTTP Bridge 请求。包内 `V2Adapter` 的回传走引擎现有的调用回执通道。公开包的装配差异可静态确认，生产是否使用这条路径未知。 | 先取部署进程的实际包 SHA、Adapter 类、回传状态及同一 `call_id`。如果实际配置命中错误 Adapter，按现有 V2 协议接入能提交原等待槽的适配器，先用已知调用和单条确定结果确认消费。 [启动脚本](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/serve.sh) · [Live Gateway](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py) · [V2Adapter](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/adapter_v2.py) |
| `LiveSession.on_event` 在校验委派前发送 ACK。模型模式的 `_idle_update` 和最终 `_post_update` 都可向同一调用提交内容。V2 `thinker_tools` 为每个调用只保留一个 Future，完成/过期后移除，结果处理分支对未知或已消费 ID 不会再次完成 Future。只有确认生产采用该通道时，才能验证进度抢占或过期丢弃。 | 为同一原生会话关联 Live 收件、委派查找、Adapter 发送、等待槽消费、最终 Thinker 结论、TTS 起止和音轨。隔离环境用同源 WAV 注入快速结果和晚于进度消息的结果。若证实抢占，进度和最终结果使用独立内部语义，最终结果只消费一次，过期/无效/重复分别记录。不得用增大客户端观察窗、重复 commentary 或 ACK 代替结果。 [Live 结果处理](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py#L260) · [V2 引擎](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/gateway.py#L268) |
| Live `_drop_playback` 处理 VAD 或引擎打断。线路 PCM 没有稳定的原生 response ID 与语义取消归属，新的本地播放 ID 无法证明旧引擎内容已结束。 | 同一输入对照引擎取消、历史保留、Talker/Decoder 输出、Live 队列和浏览器渲染。核查是否为旧帧迟到，或 Thinker/Talker 在新响应中重新生成旧主题。若证实前者，应按原响应归属清理队列并拒收迟到帧；若证实后者，应修正切题和历史拼接，用最小同源样本与真实外放复验。 [Live PCM 及打断处理](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py#L430) |

以下保留 V1.6.3 历史记录。

参考源码为 Sophon-Realtime `v1.6.3`，Git 指向 `f0fe89c52f7112e4b7779c75d9713c31ab82b354`。目标环境应先核对实际 Gateway、Adapter、Flash plugin 及权重版本。2026-12-07 生产门户在语音注入前失去 Live 连接，同次生产样本没有 Bridge、Thinker 或 Talker 内部证据。历史已授权隔离 Sophon WSS 证书在北京时间 18:59:59 到期，使用原 TLS 验证直连返回 `CERT_HAS_EXPIRED`。恢复连接时在运行中的 Gateway 容器核对实际目标、证书链、主机名和时钟，再重做同源对照。 [本轮验收](acceptance-through-2026-12-11.md#2026-12-07-生产播报联合诊断)

2026-12-08 恢复后，历史 Sophon WSS 直连收到 `session.started`。使用真实 Sophon 与隔离 VoiceChat 重放原伦敦日期 WAV，同一轮可信时钟给出 2026 年 12 月 8 日星期二，commentary ACK 在发出后约 412 ms 到达。Sophon 随后的字幕开始输出日期，2.0 秒回复 PCM 却重复查询提示。该段在 Sophon 到 VoiceChat 的输入和浏览器接收端 SHA-256 一致，浏览器回执记录了 2.0 秒的完整渲染。已排除该样本在 VoiceChat 转发或浏览器播放时被截断，待用服务端内部同会话的 Thinker、Talker/Decoder 和 Gateway 队列事件精确定位。 [恢复后的复验记录](acceptance-through-2026-12-11.md#2026-12-08-sophon-恢复后的生产复验)

## 待提交的服务端缺陷

| 问题 | 文件和函数 | 修改及回归要求 |
| --- | --- | --- |
| commentary 已 ACK 后仍可丢失 | `live/sophon_live/gateway.py` 的 `LiveSession.on_event` 在查询 `self.deleg` 前发送 ACK。`_post_update` 和 `_post` 发往 Bridge 后只记录布尔结果。 `live/sophon_live/adapters.py` 的 `tool_result` 将 HTTP 200 映射为成功。 | 入口明确记录无效 delegation 和有效入队，保留客户端 event ID。Bridge 投递结果单独记录已绑定、重复、可重试和永久拒绝。幂等处理同一次提交，失败后保留可恢复状态。用未知 ID、重复 event、Bridge 拒绝及临时连接故障验证。 |
| tool result 脱离原 call 与抢跑丢失 | `flash/plugin/sophon_realtime/duplex.py` 的 `_announce` 可以先于 `_finish_reply` 发布调用。`_bridge_result` 在 history 为空时返回失败，history 非空时总是附在 `history[-1]`，`call_id` 只用于日志。同一个布尔 `tool_followup` 不能区分多个到达的结果；`SophonBuffer` 的重置和续答消费均涉及该标记。 | 在发布调用前以会话和 `call_id` 注册调用归属，原始输出尚未提交历史时将结果暂存。按原调用归并结果并以待播队列驱动续答。保留启停、用户确认、旧结果暂停和切题语义。测试冷启动首问、提前回包、后一轮先出现、两个调用乱序、重复结果、重连和真实打断。 |
| 实况直答与过早委派 | `gateway.py` 的 `DELEGATE`、`LiveSession._engine_events` 和 `_delegate`。Flash 的 `SophonRealtimeDuplexPlugin._announce` 及 `tools.py` 的 `parse_tool_calls` 决定 Thinker 输出是否被发布为工具调用。真实候选的北京天气在有工具权限的情况下仍直接播出数值。知识比较的首次委派发生在问题条件尚不完整时。 | 用同源 WAV 对比 Thinker 选择直答、生成工具调用、工具解析和 Adapter 过桥。实时天气在有效查询结果前应保持等待或明确不可核验。对于包含多个短停顿的完整分析问题，单次输入应产生一条保留主题和全部条件的委派。若 Thinker 正确发出了工具调用，沿解析与桥接继续检查，若 Thinker 未发出工具调用，修复其工具路由和音频轮次判定。 |
| 正常短暂停和用户打断在 Live 线上难以区分 | `gateway.py` 的 `_barge_check`、`_drop_playback`、`_engine_events`、`_pump`、`_release_text`。`adapters.py` 的 `_recv` 已收到引擎完成状态，Gateway 的 `done` 分支只标记已完成，Live 泵空闲时仍发送全零音频。Gateway VAD 或引擎取消会清队列并截断字幕。 | 将引擎正常完成、明确取消、Gateway VAD 中断、PCM 欠载和终端队列排空分别记录。同一输出保留稳定的服务端响应标识与累计 PCM 计数，确认实际运行协议后协调下游消费显式中断与终态。保留合法短暂停。若声学交叠触发中断，必须记录输入时点与对应的帧、队列、触发方。 |
| Thinker 文本和声学生成阶段难以对账 | `flash/plugin/sophon_realtime/duplex.py` 的 `SophonDataPlane.project` 和 `_finish_reply`。工具续答分支只记录有限文本并提前返回。 `proc.py` 的 `thinker2talker_async_chunk`，`talker.py` 的 `SophonTTSTalker._segment`、`_prefill`、`_extend` 和 `compute_logits`。`pipeline.py` 定义 stage 2 `code2wav`，实际 Decoder 实现在部署的 vLLM-Omni 版本中核对。 | 工具续答的 Thinker 完整文本、提示版本和终止原因单独落点。按响应统计已交给 Talker 的文本 token、Talker EOS/取消/异常、Decoder 累计 PCM 帧与首末帧。仅在同一次对照发现 Thinker 接到全文却截断、完整文本未交给 Talker、或 Decoder 有帧而 Gateway 未发出时，针对该阶段修改生成或排程。 |

参考 [Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/f0fe89c52f7112e4b7779c75d9713c31ab82b354/live/sophon_live/gateway.py#L235) · [Adapter](https://github.com/adventists-ai/sophon-realtime/blob/f0fe89c52f7112e4b7779c75d9713c31ab82b354/live/sophon_live/adapters.py#L86) · [Flash Bridge](https://github.com/adventists-ai/sophon-realtime/blob/f0fe89c52f7112e4b7779c75d9713c31ab82b354/flash/plugin/sophon_realtime/bridge.py#L40) · [原生调用和结果注入](https://github.com/adventists-ai/sophon-realtime/blob/f0fe89c52f7112e4b7779c75d9713c31ab82b354/flash/plugin/sophon_realtime/duplex.py#L1083) · [生成流水线](https://github.com/adventists-ai/sophon-realtime/blob/f0fe89c52f7112e4b7779c75d9713c31ab82b354/flash/plugin/sophon_realtime/pipeline.py#L19)

## 联合验收

1. 使用发布输入 WAV 同源跑新闻、天气、知识查询和一次明确打断。确认服务、模型、权重和容器时钟。新闻证据固定保存工具实际响应及发布时间范围。
2. 用 VoiceChat 的 `sessionId`、`turnId`、`taskId`、`delegationId` 和 commentary client event ID 找到 Sophon Live 会话与内部 `call_id`。增强 LLM 工具 `callId` 是另一个命名空间。Sophon 的引擎响应 ID 和 VoiceChat 的物理播放 `responseId` 通过 PCM 帧和发送时间对齐。页面气泡用 `messageId` 对齐。
3. 针对授权会话导出入口接收、Adapter HTTP、Bridge 归属与续答入队、Thinker 最终文本、Talker/Decoder 终态、Gateway 发帧与丢帧原因。保留跨机的 UTC 时间，同时每阶段用本机单调时钟计算时延。按 [报告输入格式](../../voice-evaluation/README.md#授权会话联合诊断) 写入用例目录。
4. 逐层对照原始事实、后台最终答案、commentary、Thinker、原始 PCM 的独立转录、浏览器播放的独立转录。先记录出现差异的阶段，再由同 ID 的终止、队列及帧证据复核。无打断条件下至少完成同源核心样本复现与修复后复测，并保留 Chrome、物理 iPhone Safari、耳机和扬声器的分母。

准入要求为一次用户请求即可播完与证据一致的结果，且无意外清队列、误打断或跨会话结果。ACK、单个播放段完成、合成例程和缺失的服务端日志各自保留证据状态。
