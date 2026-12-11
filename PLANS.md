# VoiceChat 工作与恢复

## 当前断点

2026-12-11（Asia/Shanghai）。T01 文档整理的代码基线为 `db05a1c`，开始时 `feat/sophon-v2-live` 与 GitHub 同分支一致，工作区无未提交修改或 stash。历史验收 worktree 停在 `c4fbe5e`，本次只读。现行架构、部署及运维、验收规范、状态证据和历史归档已整理。T01 只涉及 Markdown。归档保全、源码与配置入口、相对链接、敏感信息和 Git 交付范围均纳入静态检查。后续独立任务需另行启动，当前停在下表和 T02–T04 的恢复入口。

最后一次有证据的生产是 12 月 11 日 17:51 镜像 `54fbc52a17d3-news-83dcce7a43de`。服务器基线曾有未同步文件，现网工作树及 Sophon 实际进程构建待授权核实。新任务先查 Git，再按目标读取对应条目；无需读取历史全文。 [部署指纹](docs/acceptance.md#最后一次记录的部署)

## 状态口径

| 状态 | 意义 |
| --- | --- |
| TODO | 待实施 |
| IMPLEMENTED | 已编码，尚未验证 |
| UNIT_PASSED | 单元测试通过 |
| MOCK_PASSED | 模拟验证通过 |
| ISOLATED_PASSED | 真实隔离环境验证通过 |
| PRODUCTION_PASSED | 特定版本和范围的生产端到端验证通过 |
| FAILED | 有明确失败样本 |
| BLOCKED | 缺少条件或证据 |
| DEFERRED | 暂缓执行 |

问题状态依据未解决的范围。已复现失败、补丁受控通过与真实候选阻塞可以同时存在。工程任务 T02–T04 与历史同名 T 编号分属不同命名空间，历史编号保留在 [归档](docs/archive/README.md)。

## 独立后续任务

### T02 Sophon 自然过渡语 · FAILED

- 现象与影响。新闻、天气、分析的实际音轨使用固定「我查一下」。涉及 Sophon 原生工具、推理 Gateway 及现有 TTS，VoiceChat Provider 已有按任务说一次的提示规则。
- 根因与进展。固定公开源码中工具触发直接使用固定填充语，这个行为与实测相符；目标部署的实际推理入口尚未取得。 `db05a1c` 已提供上游补丁，内部 `spoken_transition` 校验主题、长度、随任务兜底和重复委派去重。公开事件与后台 task 沿用原格式。12 个过渡文本条件已受控覆盖，真实结论仍为旧服务固定过渡语。
- 阻塞与恢复。获得 Sophon 隔离服务授权和实际版本后，从补丁的推理入口与 `voice-evaluation/live-transition-coverage.json` 开始。复用原新闻、天气、分析和普通闲聊，核对按需出现一次、无假事实、终态完整。单独复核实际 TTS 和音轨。 [补丁与证据 A](docs/acceptance.md#证据索引) · [专项门槛](docs/production-validation-plan.md#后续专项准入)

### T03 Sophon 晚回包漏播 · FAILED

- 现象与影响。原周杰伦 WAV 直连实际 Sophon，6.002 秒回包完整，6.652 秒及 8.504 秒均有 ACK、均无报道内容。北京同源天气即时 2/2，8.5 秒 0/2，用户曾在 iPhone 实听漏掉确切天气。影响需要后台结果的新闻、天气、时间及其他较慢任务。
- 根因与进展。直连复现确认故障发生在 Sophon 侧的原始音轨产生链，公开 V2 的 7 秒空进度、0.6 秒合并窗和单次调用槽可在受控环境复现竞态。实际部署内部消费及 Adapter 首个断点仍未确认。 `54fbc52` / `db05a1c` 优化 VoiceChat 回传及确认、限制重复和查询延时；其人物快速隔离 2/2。 `db05a1c` 的 Sophon 补丁受控通过，包含终态到达时取消未触发进度定时器、默认关闭空进度及保留去重。关联 V02、V08、R03、R04。
- 阻塞与恢复。需授权的实际 Candidate Sophon、原生会话及调用链日志以及 GPU 音轨。先从 [补丁](docs/upstream.md#sophon-独立版本与候选补丁)、证据 A/D 的原人物录音和固定结果、`scripts/probe-sophon.mjs` 开始。独立验证立即、约 6 秒、6.65 秒、8.5 秒实际时点，按同一 `call_id` 核对终态一次消费和完整可听事实，再经门户复验天气和新闻。 [时序报告](docs/archive/sophon-live-delivery-remediation.md#人物新闻的-ack-后漏播与过渡语)

### T04 联合运维、监控及全链路诊断 · TODO

- 现象与影响。生产测试 owner 曾遇 Monitor 403，VoiceChat 可以独立记录执行、ACK 与浏览器回执，跨进程的 Adapter、Bridge、Thinker、Talker/Decoder 与 PCM 缺少统一取证。造成漏播、旧话题、新旧轮及延迟首个失败点难定位。关联 V01、V12 及历史 Sophon 上游缺陷明细。
- 根因与进展。访问限制及已有证据边界已确认，生产内部 ID 和缺失环节待运营方核实。 `571f9e5`、`97b04b1`、`d8008b0`、`04dac9a` 提供日志、被动健康、Session Monitor 与独立音轨；已支持按授权导入上游日志离线关联。 `51882e4` 补齐容器日志轮转。涉及 `integration/monitor.mjs`、`http-routes.mjs`、评估器及实际 Sophon 运维入口。
- 阻塞与恢复。授权测试 owner、同轮 Sophon 日志和运行指纹可用后，在 [运维点位](docs/operations.md#语音事件定位顺序) 验证成功及失败链路，明确 ID、时钟、脱敏、留存、阶段耗时、告警与访问控制，按专项门槛独立验收。 [历史联合诊断](docs/archive/sophon-live-delivery-remediation.md#联合验收)

## 其他未关闭事项

证据字母见 [验收索引](docs/acceptance.md#证据索引)。相关 V/R 编号及原提交见 [历史执行记录](docs/archive/execution-log-through-2026-12-11.md)。同一故障按下面一个主条目恢复。

| 号 / 状态 | 现象、影响模块与根因 | 已实施、提交与证据 | 剩余工作、阻塞与入口 |
| --- | --- | --- | --- |
| VC-01 BLOCKED | 生产运行树曾含未同步修改，实际 Sophon Adapter、引擎、权重与 ASR 无身份核验。影响发布、回滚和所有版本归因；历史差异有证据，现状未知。 | `db05a1c` 含 VoiceChat 本地候选和上游补丁；A/B/D 留有运行哈希、镜像和工作树记录。 | 缺目标只读授权。按验收部署节核对 Git、容器、工作树、备份可恢复性、实际加载配置；保留差异再组装候选。 |
| VC-02 BLOCKED | Native Agent Loop 模型能力不足或未知，可能错选工具、补造事实或重复澄清。涉及 Backend/Runner/Policy。2B 的 L06/L08 不稳定已确认，目标模型未知。R01/R05、V05。 | `2c4d019`、`578e393`、`9e61888` 已实现原生循环、权限/预算和终态约束，F 有 8/10 真模型兼容证据。 | 需生产等效增强模型及业务工具授权。从 `probe:llm` 的 L01–L12 恢复；完成真实分支与工具准入才切换 native。 |
| VC-03 FAILED | 部分时间意图未委派或只播提示，长期时钟无有效结论。输入重复连词和参数越界在旧版确认，其余原生委派及消费原因待证。V02/V06/V08、R04。 | `c4fbe5e`、`bc82dfe`、`9e61888` 修正日历、连词和参数，F 记录 5/5 真实正确读取及 ACK、0/5 完整语音，E 有伦敦单样本成功。 | 需目标 Sophon 及日志，优先 TIME-NOW/ZONE，依 T03 排除交付因素，再复验 TIME-30MIN、跨时区和真实 ASR off。 |
| VC-04 FAILED | 抢答、连问首答缺失、切题后旧内容用新 ID 重播。涉及 Live provider/voice-session/Web/Sophon 队列。ASR 偏移回退已证实；引擎迟到帧或重新生成待证。V03/V07/V11。 | `b8013de`、`16d6e54`、`d8008b0`、`04dac9a` 修复打断、消息顺序及采集；连问 5/5 顺序正确、0/5 两答正确（F），E 有旧话题新 ID。 | 需上游响应与取消轨迹及设备。从 MSG-200/600/1200/FAST、INT-STOP、短确认、保留任务/取消/续答开始，关联 T04。 |
| VC-05 FAILED | 复杂分析委派缺对象、结论不完整、长答缺事实。涉及 Sophon 委派与增强模型、终态和 TTS。个案已确认不完整委派与错时钟的首个偏差；长期原因仍待证。V04/V10、R05/R06。 | `fde3be4`、`578e393`、`9e61888` 拒绝无关工具和空结论，实际隔离播出澄清；完整分析仍失败（E/F/G）。 | 需实际模型、同源 WAV 和上游各阶段。先复验 REG-ANALYSIS，逐段对齐 10/30/60/120 秒长答。 |
| VC-06 BLOCKED | 天气多城市/预报与澄清续接、公开股价公司历史/地点、CueKB 授权业务仍缺完整真实语音证据。影响 tools/Backend/Sophon。已知旧版主题误拒、规划错配和原页证据不足。V04/V05/V06、R01/R02/R07。 | `c51c511`、`bfc6ac1`、`659fb47`、`5d93da8`、`789db8b`、`54fbc52`、`db05a1c` 有受控或分场景生产证据（B/C/F）。未核实报价的语音是降级反馈。 | 需绑定实际工具和授权 owner，按验收 W01–W12、N01–N14、T04/T05 补发实测；优先 W06/W09–W11、N13/N14、地点及企业查询。 |
| VC-07 BLOCKED | 真实 ASR 开关、物理 iPhone Safari、耳机和外放回音未闭环。涉及 Web、Provider 和 VAD；旧 iPhone 天气实际漏听，缺同次独立音轨。 | `d906612`、`d8008b0`、`04dac9a` 建立就绪、防回音、媒体证据，F/G 有受控及桌面证据。 | 需独立实例可控 ASR、真机和设备授权；按 T06 和验收现场记录跑同源，并核对数字与声学。 |
| VC-08 BLOCKED | 目标 GPU 容量、24 小时、回滚/续签韧性、时钟实际同步仍待现网证据。涉及 Compose、宿主及 Sophon。历史证书故障与弱网模拟偏差已确认。V12/V13。 | `c5d36eb`、`51882e4`，F 有隔离构建、回滚、日志轮转、500 轮受控和严格 FIFO 重连证据。 | 缺资产、目标统计及隔离容量窗口。按部署及验收 T07/T08 复核，线上只在批准范围取证。 |
| VC-09 DEFERRED | Realtime GA 真实三工具、切换、设备及 A/B 的完整复验。涉及 Realtime provider、注册工具和 Web，历史只完成部分本地或实机检查。 | `d906612`、`04dac9a` 对应 Web/配置受控证据，F16/F24 和 P4 历史保留。 | 等独立范围、授权 Realtime 服务和相同素材，按 [历史实时报告](docs/archive/realtime-interaction-remediation.md) 与 [历史 A/B](docs/archive/acceptance-through-2026-12-11.md#双模式-ab) 恢复。 |
| VC-10 BLOCKED | 无增强模型、ASR 缺失、回执缺失、业务错误/取消/重连下的真实 Live 边界仍需综合验收。涉及 Provider、Backend 和交付状态。公开源码可复核部分限制，目标异常行为待测。R03、F14/F15/F19/F20。 | `599c23b`、`04dac9a`、`5d93da8` 修复结果暂停/恢复、有限重规划及终态反馈，E/F 有受控证据。 | 需独立 Live 实例和权限矩阵。按验收 G/B/T05/T06 检查，不以音轨缺失时的 ACK 作通过。 |
| VC-11 DEFERRED | 评估新版原生委派运行时与 Qwen 宿主补丁缩减。涉及 Gateway/BackendPort 与协议装配，需确认上游实际兼容能力。 | 当前固定 `e43cf3f` + 宿主补丁持续可装配，`04dac9a` 有归档、补丁和浏览器证据。 | 等独立升级任务，从 [上游](docs/upstream.md) 核对签名、能力和回归。保留现行装配到替代验收通过。 |

历史已修复的 V01 日志级别、V03 评估窗口、V09 依赖审计和 V12 轮转保留当时证据；线上高级诊断、真实时延与目标运维门禁仍按 T04/VC-08 跟进。其余 V/R、历史 C01–C12、F01–F30、TIME/MSG/INT/REG 的详细状态与提交从 [归档目录](docs/archive/README.md) 检索。
