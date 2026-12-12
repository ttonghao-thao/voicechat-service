# VoiceChat 验收状态与证据

历史基线 `db05a1c`，T03 补录 2026-12-12 的 Live Client Delegation 证据。完整生产准入 **BLOCKED**。下表的通过状态仅覆盖所列版本、场景和证据类型。验收门槛见 [现行规范](production-validation-plan.md)，执行入口见 [PLANS](../PLANS.md)。

## 最后一次记录的部署

| 时点（北京时间） | 生产 VoiceChat 记录 |
| --- | --- |
| 12-10 22:36–22:49 | 历史 SSH 证据：服务器 Git `54fbc52a17d3`，镜像标签修订字段 `unknown`，容器及工作树 6 个受检文件哈希一致。工作树含未同步的 `voice-session.mjs`、`tavily.mjs`。运行配置观察为 Live、16 kHz、模型标签 `Sophon-Realtime-v2-29B-4bit`、`legacy`。 [全记录](archive/acceptance-through-2026-12-11.md#2026-12-10-生产-live-查询复验与修复) |
| 12-10 23:20 / 23:41 | 在原服务器树上增量发布原网页核验、实况确认镜像，分别保留回滚镜像、配置和状态快照。 [原页发布](archive/acceptance-through-2026-12-11.md#2026-12-10-新闻原网页日期核验与-live-部署) · [实况发布](archive/acceptance-through-2026-12-11.md#2026-12-10-live-实况播报确认复验) |
| 12-11 13:10 / 17:51 | 先发布 `54fbc52a17d3-live-882152992ab5`，再发布 `54fbc52a17d3-news-83dcce7a43de`。17:51 镜像 ID 为 `sha256:05cd13cdb275840d578dd2ab0626182c074155d5c27bc202c31c82932a8631f9`，回滚标签 `rollback-live-20261211095105`。五个发布文件与隔离镜像一致，范围外 81 个文件与部署前一致，沿用原状态卷。 [镜像、记录与备份路径](archive/acceptance-through-2026-12-11.md#2026-12-11-live-新闻问法与实况确认复验) |
| 12-11 人物专项结束 | 本地证据 `state/voice-evaluation/2026-12-11-live-progress/production-unchanged.txt` 记录同一 17:51 镜像健康、HTTP 200、运行树与专项前一致；最后的 VoiceChat 人物隔离候选与 Sophon 补丁仍待各自的发布/运行验收。 |

镜像标签中的 Git 前缀标识发布基线。12-12 的 VoiceChat 运行镜像、工作树差异路径和回滚镜像见 [T03 现场指纹](#2026-12-12-t03-晚回包专项)。Sophon 现场加载的 Gateway、Adapter、Engine、ASR 和权重指纹仍待服务方提供。 [公开版本与补丁](upstream.md#sophon-独立版本与候选补丁)

## 分项判定

| 场景及版本 | 状态 | 已核实范围与限制 |
| --- | --- | --- |
| 12-11 最终隔离 VoiceChat 人物候选 | ISOLATED_PASSED | 原 WAV 两轮 2/2，有真实原页、独立播放轨及确认。回传约 3.44 / 3.10 秒，仍为固定过渡语。候选有 Node 121/121、Chromium 2/2、Docker 构建启动记录。 [A] |
| 12-11 发布后的四项受影响新闻 | PRODUCTION_PASSED | 17:51 镜像下原科技、科技热点、娱乐热点、人物四条 4/4，范围为实际工具和生产浏览器数字音轨与事实。长期晚到、实体外放、真机与全部用例另验。 [B] |
| 12-11 13:10 发布批次的南京、北京实况 | PRODUCTION_PASSED | 三条同源实况 3/3 播一次结果并确认。公司新闻和报价样本仅有可验证能力限制，不能据此认定已取得新闻或价格。 [B] |
| 12-10 原页新闻与三条天气 | PRODUCTION_PASSED | 原页发布批次生产数字播放事实 4/4。两条南京曾出现确认提示；后续确认版另发现「四度出头」误判，12-11 批次已覆盖此类口语取整。 [B、C] |
| 人物晚回包（T03） | FAILED | Sophon 直连原音轨中，历史 6.002 秒播报完整，6.652 秒与 8.504 秒缺报道。12-12 的 8.501 秒样本再次缺报道，第二次等待语早于真实回包。 [历史 A、D](#证据索引) · [本轮 T03](#2026-12-12-t03-晚回包专项) |
| 自然过渡语（T02） | FAILED | 既有真实服务在新闻、天气、分析中用固定过渡语。补丁独立受控覆盖 12 个文本条件、重复委派与闲聊。这些证据尚不能确定新补丁真实 TTS 效果。 [A] |
| Sophon 晚回包候选补丁 | MOCK_PASSED | 公开 Gateway、V2Adapter 和 Engine 经受控模型服务跑通 31/31，真实候选验收 **BLOCKED**。 [本轮 T03](#2026-12-12-t03-晚回包专项) |
| 时间、连问、旧主题、长回答 | FAILED | 历史 5/5 正确时钟及 ACK、0/5 完整日期播报；另一旧门户有伦敦单次完整结果。历史连问两问顺序 5/5、两答正确 0/5。另有新播放 ID 重播旧主题及知识分析不完整样本。 [E、F] |
| Native Agent Loop 切换 | BLOCKED | 版本固定且代码已实现，受控通过。历史本机真实 2B 核心门禁 8/10，生产增强模型、真实工具与完整语音门禁尚未通过。保持既有 legacy 回滚。 [F] |
| 真实 ASR off、CueKB、设备与运行门禁 | BLOCKED | 有受控权限、ASR 缺事件及浏览器证据。生产 CueKB 授权、实体 iPhone 回归、真机声学、完整工具矩阵和实际 GPU 容量/24 小时稳定性待相应条件。 [E、F、G] |
| 联合诊断（T04） | TODO | 已有单侧 Monitor、日志与离线联合对账，生产曾返回 403；仍缺授权的 Sophon 同轮内部证据和联合监控落地。 [D、E] |

12 月 10 日现场 iPhone 的北京天气为实听 **FAILED**，后台成功且 ACK、候选 PCM 均存在。后续生产自动浏览器样本仅证明各自的数字播放，实体设备同源回归仍待执行。 [现场实听记录](archive/acceptance-through-2026-12-11.md#2026-12-10-iphone-两条查询现场复核)

## 2026-12-12 T03 晚回包专项

### 故障与调用时序

- 现网 Live API 重放原周杰伦录音和同一份固定结果。以客户端收到 `session.delegation.created` 为零点，8.501 秒发送 Commentary，32 毫秒后收到匹配 ACK。第二次「我查一下」的有声 PCM 早于回包 485 毫秒。Whisper small 对两段有声 PCM 的独立转录均为「我查一下」。原始 PCM 共 32.5 秒，末尾 17.5 秒为零样本，报道未出现。历史 6.652 秒与 8.504 秒也各获一次 ACK 并漏播，本轮没有重复它们的快速对照。 [历史原音轨摘要](archive/sophon-live-delivery-remediation.md#人物新闻的-ack-后漏播与过渡语)
- 生产 VoiceChat 日志中有一轮实况及时间工具成功，按同进程日志的 UTC 时间差，委派后 7.040 秒发送一次 Commentary，15 毫秒后 ACK，交付为 `result_alignment_unconfirmed`。另有一轮新闻返回 `PUBLIC_SEARCH_RESTRICTED`，连接结束前没有发送 Commentary。上述门户样本缺对应设备播放音轨。
- 受控对照固定同一 Engine 和模型替身，只替换 Live Gateway。原 Gateway 在委派后 7.001 / 7.002 秒提交空进度并消耗同一 `call_id` 的 Future，产生第二次等待语。真实结果在 6.651 / 8.501 秒到达，合并后在 7.253 / 9.104 秒进入 Engine，均被记录为 `no_pending_call`。两轮均 ACK，完整结果为 0/2。实际 Sophon API 提供收件和输出层证据，生产 Engine 首个失败点、实际空进度配置、Adapter 装配、等待槽提前过期或取消、以及消费后续答或音频异常均需内部证据确认。
- 候选 V2 Live 保留首次过渡语，将有效 Commentary 合并为一次终态，进度计时与 thinking 单独到达均无需写入原生结果槽。Gateway 在发送前锁定提交，记录 ACK、缓冲、flush、已发送或发送失败。Engine 只接收当前回复的 pending `call_id`，在取消和超期后截断该调用的结果归属。Adapter 的写入日志与 Engine 的接收、接受、实际消费、续答 ID 和 PCM 计数可独立核对。VoiceChat 用 `nativeSessionId`、`delegationId`、`taskId`、`clientEventId` 和播放 `responseId` 关联任务、ACK、转发和播放记录，新增委派到任务终态、委派到回传、任务终态到回传的单调耗时。

### 版本与服务器状态

| 对象 | 本轮核实 |
| --- | --- |
| 生产 VoiceChat | 服务器 Git `54fbc52a17d37159ee3bec78ee1addc80214daf5`，健康镜像 `54fbc52a17d3-news-83dcce7a43de`，镜像 ID `sha256:05cd13cdb275840d578dd2ab0626182c074155d5c27bc202c31c82932a8631f9`。容器中的 VoiceChat 会话、Live provider、Monitor、Tavily 文件与工作树哈希一致。两次只读取证的 Git 状态、镜像和这四个文件的指纹相同。服务器保留 22 个跟踪差异与两个未跟踪文件 `weather-caption.mjs`、`publisher.mjs`，沿用原数据卷。已核对 `rollback-live-20261211095105` 镜像存在。NTP 已同步，chrony 报告系统时钟快约 48 µs。 |
| 生产 Sophon | WSS Live 握手成功，16 kHz，配置模型 `Sophon-Realtime-v2-29B-4bit`。现场仅提供 API。运行目录、容器、加载权重、Adapter、Engine、进程环境及宿主时钟尚无证据。公开 `v2.0.0` 标签解析为 `3265dc2e37795bd5b57eb2c2ae3207b63ceb9440`，该标签的 Live 入口构造 `VllmOmniAdapter`。 |
| Sophon Gateway / Adapter 候选 | 基于公开 `a034d338d326be5b1744e16282f8c911f1cfe2ab` 的 `live/sophon_live/gateway.py` 和 `adapters.py`。 [补丁](../patches/sophon-v2-live-t03-gateway.patch) 的 SHA-256 为 `fe3b3df66f536391285faf16227318643385737cb1c43292854291ad332de185`。 |
| Sophon Engine 候选 | 基于 4bit 模型包 `fcb44b637ba4b5be839af89ba353efdbf3759879` 的推理 `gateway.py`。 [补丁](../patches/sophon-v2-live-t03-engine.patch) 的 SHA-256 为 `d09638c26c6b5e85767ba34bcc15e9eb5bd9e073abb7965336dbc3a94b53ab0f`。使用 Engine 已有的 `LOG` 路径取结构化消费证据。 |

### 验证计数

| 场景 | 受控候选通过 / 失败 | 真实候选通过 / 失败 |
| --- | ---: | ---: |
| LD01，6.65 秒 | 5 / 0 | 0 / 0 |
| LD02，8.5 秒 | 5 / 0 | 0 / 0 |
| LD03，6.95 秒 / 7.05 秒 | 3 / 0、3 / 0 | 0 / 0 |
| LD04，1 秒 | 3 / 0 | 0 / 0 |
| LD05，同一委派重复结果 | 3 / 0 | 0 / 0 |
| LD06，取消后晚到 | 3 / 0 | 0 / 0 |
| LD07，切题后晚到 | 3 / 0 | 0 / 0 |
| LD08，旧连接晚到 | 3 / 0 | 0 / 0 |

受控候选通过以一次终态消费、续答完成、网关音轨中检测到确定的测试信号为准。LD06–LD08 验证旧结果无消费、续答和对应音轨信号。另有 thinking 提前到达 1/1、V2 rules 配置 2/2、发送异常留痕 1/1。VoiceChat 相关测试 27/27，新增 Monitor 断言在 Node 22.22.2 复核通过，Chromium 查询与尾音测试 2/2。两份补丁通过应用核验，Python 文件编译通过。真实候选缺独立算力和服务端同轮日志，隔离和生产验收均 **BLOCKED**。T03 部署 0 次，回滚 0 次。

原 WAV 和固定业务结果位于证据 A，WAV SHA-256 `870a26bf5dcebe44adced1166b23f3541e4ae8af9b68594e9241163ea4cc5381`。本轮受控资料位于 `state/voice-evaluation/t03-late-delivery-2026-12-12/` 的 `controlled-pilot-2/`、`controlled-matrix/`、`controlled-rules/`。现网直连的原始 PCM、WAV、协议及独立转录在 `live-api-current/`，生产 VoiceChat 指纹和脱敏时序在 `voicechat-production-*.txt`、`voicechat-18h-turns.txt`。历史浏览器播放轨在证据 A 的 `isolated-quotes/NEWS-PERSON-*/playback-1.wav`。

恢复时由 Sophon 服务方核对上述补丁与实际部署文件，提供已应用候选的授权独立 Live 接口及同轮消费和生成日志。以原 WAV、固定结果、实际语音与浏览器播放完成 LD01–LD08 后，再启用生产部署与真实工具复验。

## 证据索引

在本工作区核对 A–F 的批次根目录。原始证据列为私有位置，仓库克隆从同列已提交的历史摘要恢复判定；报告缺失时记录来源缺口。详细早期问题编号、回归和历史验收见 [归档目录](archive/README.md)。

| 索引 | 摘要与本地材料 |
| --- | --- |
| A | [人物和过渡语](archive/acceptance-through-2026-12-11.md#2026-12-11-live-人物新闻漏播与过渡语)。`state/voice-evaluation/2026-12-11-live-progress/` 的 `isolated-quotes/report.html`、`direct-*-summary.json`、`direct-*-asr.json`、`upstream-*-simulation.txt`。原人物录音入口为该批次的 `inputs/NEWS-PERSON`。 |
| B | [新闻问法与实况](archive/acceptance-through-2026-12-11.md#2026-12-11-live-新闻问法与实况确认复验)。`state/voice-evaluation/2026-12-11-live-search-coverage/` 的 `production-news-final/report.html`、`production-rc/report.html` 与发布记录。 |
| C | [原页日期](archive/acceptance-through-2026-12-11.md#2026-12-10-新闻原网页日期核验与-live-部署)。`state/voice-evaluation/2026-12-10-live-publisher-verification/`、`state/voice-evaluation/2026-12-10-live-weather-confirmation/`。 |
| D | [时序、北京对照和上游点位](archive/sophon-live-delivery-remediation.md)。`state/voice-evaluation/2026-12-10-live-production-ssh/`、`state/voice-evaluation/2026-12-10-weather-followup/`、A。 |
| E | [V2 Live 旧基线](archive/acceptance-through-2026-12-11.md#2026-12-10-sophon-v2-live-委派专项)。`state/voice-evaluation/2026-12-10-sophon-v2/`。旧门户 16 项尝试为 3 通过、8 失败、3 证据不足、2 环境阻塞。 |
| F | [原生候选](archive/acceptance-through-2026-12-11.md#原生-agent-loop-候选与生产准入2026-12-06) · [生产全流程](archive/acceptance-through-2026-12-11.md#生产全流程整改与复验2026-12-06)。`state/voice-evaluation/2026-12-06-native-agent-loop/`、`state/voice-evaluation/2026-12-06-production-validation/`。历史线上 41 项包括 3 通过、27 失败、11 证据不足。 |
| G | [恢复后生产复验](archive/acceptance-through-2026-12-11.md#2026-12-08-sophon-恢复后的生产复验) · [12 月 5 日逐项复验](archive/live-retest-2026-12-05.md) · [12 月 4 日基线](archive/live-baseline-2026-12-04.md)。各摘要索引当次受控与真实批次。 |
