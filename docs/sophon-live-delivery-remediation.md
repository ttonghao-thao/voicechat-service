# Sophon Live 委派结果归属与播报完整性

参考源码为 Sophon-Realtime `v1.6.3`，Git 指向 `f0fe89c52f7112e4b7779c75d9713c31ab82b354`。目标环境应先核对实际 Gateway、Adapter、Flash plugin 及权重版本。2026-12-07 生产门户在语音注入前失去 Live 连接，同次生产样本没有 Bridge、Thinker 或 Talker 内部证据。历史已授权隔离 Sophon WSS 证书在北京时间 18:59:59 到期，使用原 TLS 验证直连返回 `CERT_HAS_EXPIRED`。恢复连接时在运行中的 Gateway 容器核对实际目标、证书链、主机名和时钟，再重做同源对照。 [本轮验收](acceptance.md#2026-12-07-生产播报联合诊断)

2026-12-08 恢复后，历史 Sophon WSS 直连收到 `session.started`。使用真实 Sophon 与隔离 VoiceChat 重放原伦敦日期 WAV，同一轮可信时钟给出 2026 年 12 月 8 日星期二，commentary ACK 在发出后约 412 ms 到达。Sophon 随后的字幕开始输出日期，2.0 秒回复 PCM 却重复查询提示。该段在 Sophon 到 VoiceChat 的输入和浏览器接收端 SHA-256 一致，浏览器回执记录了 2.0 秒的完整渲染。已排除该样本在 VoiceChat 转发或浏览器播放时被截断，待用服务端内部同会话的 Thinker、Talker/Decoder 和 Gateway 队列事件精确定位。 [恢复后的复验记录](acceptance.md#2026-12-08-sophon-恢复后的生产复验)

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
3. 针对授权会话导出入口接收、Adapter HTTP、Bridge 归属与续答入队、Thinker 最终文本、Talker/Decoder 终态、Gateway 发帧与丢帧原因。保留跨机的 UTC 时间，同时每阶段用本机单调时钟计算时延。按 [报告输入格式](../voice-evaluation/README.md#授权会话联合诊断) 写入用例目录。
4. 逐层对照原始事实、后台最终答案、commentary、Thinker、原始 PCM 的独立转录、浏览器播放的独立转录。先记录出现差异的阶段，再由同 ID 的终止、队列及帧证据复核。无打断条件下至少完成同源核心样本复现与修复后复测，并保留 Chrome、物理 iPhone Safari、耳机和扬声器的分母。

准入要求为一次用户请求即可播完与证据一致的结果，且无意外清队列、误打断或跨会话结果。ACK、单个播放段完成、合成例程和缺失的服务端日志各自保留证据状态。
