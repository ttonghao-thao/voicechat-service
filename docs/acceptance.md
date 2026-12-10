# 实施计划与验收

## 2026-12-10 Live 委派现场故障续做

基线为 `feat/sophon-v2-live` 的 `789db8bcea994f95170043c1040fa77905112877`。本轮仅测 `/v1/live/sessions` Client Delegation。生产端到端语音验收状态为 **BLOCKED**。

### 故障边界

| 现场问题 | 已核实与待验证 |
| --- | --- |
| 北京天气有真实结果，ACK 后短音频，最终 `result_alignment_unconfirmed` | 现场工具数据和 iPhone 实听见下节。既有独立直连对照在同一验收端点录得即时回包 2/2 正确，8.5 秒回包 0/2，后者的错误气温在结果发送前起声。该对照把该端点的内容缺失定位到 VoiceChat 和浏览器之前。实际生产的 Gateway、Adapter、Bridge、Thinker 与 Talker/Decoder 未能取得同一调用证据。 |
| 科技新闻结果未实际查询 | 现场的 `query_not_in_current_input` 在 Tavily HTTP 前拒绝，现场三份原文缺失。本轮测试覆盖“科技新闻”“科技圈有什么新闻”“科技行业头条”的安全等价，以及含不同地区限定的子串误匹配。保留账号授权、敏感输入拦截、主题限定及本地刊发窗口。 |
| 新闻 ACK 后 12 秒无音频 | ACK 关联到拒绝反馈，能确认线路收件。播放日志所见的早先段落在回注前已开始，不能归给回注。公开 V2 源码显示 7 秒进度和最终 commentary 可能复用同一服务端调用。是否存在等待槽被抢占、过期、合成未触发或队列丢弃，需要目标版本的同调用内部证据。 |
| 增强模型 7.304 秒及 23.025 秒 | 两个数值来自 iPhone 现场基线，覆盖增强模型规划。候选的 legacy 路径对符合条件的实况与当天新闻无需模型规划。复杂或未对齐的输入仍用 ToolLoopAgent，初次规划及结构化回退受结果预留预算约束。生产端实际耗时待测。 |
| 轮次、重复、回音、PCM | 受控回归覆盖旧代次隔离、重复委派/ACK、播放重叠和 ASR 回音过滤、短停顿、低振幅尾音、显式停止和 PCM 播放回执。当前生产 iPhone 外放、实际采集回音、原生旧话题重播及物理播放未复测。 |

[原始现场记录](#2026-12-10-iphone-两条查询现场复核) · [既有直连对照及源码假设](sophon-live-delivery-remediation.md#北京实况回传时机对照)

### 版本、验证、证据

| 项目 | 结果 |
| --- | --- |
| 配置指纹 | 附件标签 `789db8bcea99`，修订字段 `unknown`，配置模型 `Sophon-Realtime-v2-29B-4bit`，16 kHz PCM，增强模型 `deepseek-v4.1-flash-1017`，`legacy`。这些字段描述配置。生产实际镜像摘要、模型权重、Gateway/Adapter/Bridge/推理服务修订待核。 |
| Cloud 出站 | 对 Live Gateway、生产门户、增强 LLM、QWeather、Tavily 的代理 CONNECT 均为 403，未收到应用层响应。放行变更未获批准。 |
| 目标原生探针 | 北京实况、当天科技新闻各做即时和延后 8500 ms 两种固定 Mock Backend 回包计划。4 次连接尝试均以 `EAI_AGAIN` 停在 WSS upgrade 阶段。0 次握手、0 条委派、0 字节 PCM，未进入回包阶段。 |
| 受控直连 | 回环 Mock Gateway，真实探针发送固定天气 PCM。1 次委派和 1 次关联 ACK，另外 2 条无关或重复回执未计入。原始 PCM 6400 字节、0.2 秒，由两帧测试音组成。切分、哈希与轨道可核对，语音事实证据不足。 |
| 受控门户与工具 | Chromium 156 烟测 6/6。捕获天气 2 次工具 HTTP 调用和新闻 1 次工具 HTTP 调用，实况及 Tavily 响应由测试夹具提供，两个案例均 0 次 LLM 请求。地域限定不一致的负例 0 次搜索调用，任务执行完成、业务失败。天气回注有 ACK 和候选提示音，结果未对齐。新闻回注有 ACK，缺少后续音频。 |
| Node、Web 与补丁 | Node 22.22.2 选择 Live 和共用模块，93/93。固定 Qwen 归档校验与补丁装配通过，Vite 构建通过。浏览器首轮缺 Playwright 下载版，复跑使用系统 Chromium。 |
| 本机候选部署 | 镜像 ID `sha256:720f7a87018b0fb6fded2143184d133c348215173da4eac1fc56308d5960e955`，修订标签 `789db8bcea994f95170043c1040fa77905112877-worktree.5ec20dfb854b`，上游 Qwen `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`。标准 Docker 构建在 npm 网络步骤失败，离线重试完成 Web 构建，在运行层复制时遇到磁盘空间限制。用相同锁定依赖、源码、Web 产物和 Node 基础镜像在临时构建上下文组装运行层，成功启动回环容器。用附件凭据通过健康检查和 Chromium 门户登录，仅开启 Live。服务验证后停止。 |

执行状态、业务结果、`toolRequests`、协议 ACK、候选 PCM 渲染和语音事实分别记录。数字播放和字幕相符时，运行态可以记为候选段播放完成，`spokenFacts` 保持 `unverified`。生产准入根据实际实听与来源真值判定。

本轮证据根目录 `state/voice-evaluation/2026-12-10-live-remediation/`。两条新输入是 eSpeak NG 1.52.0 生成的 16 kHz 单声道 PCM16 测试问句，`inputs/SHA256SUMS` 记录 WAV 和 PCM 摘要。天气使用新录制样本，历史 W01 样本未随本任务提供。即时和晚回包使用同一份对应输入。真实端点未返回可独立转写或实听的音轨。受控测试音位于 `mock-direct/weather-tone-only.wav`，`real-direct/` 中的空轨和事件记录体现连接阻塞。

### 剩余问题与准入

1. 核验目标实际镜像摘要、权重和 Gateway/Adapter/Bridge/推理服务的版本与配置，确认部署是否使用与公开源码一致的结果消费路径。
2. 在目标 Live 直连跑两对同源测试，保留实际委派、发送与 ACK、Bridge 等待槽/调用、Thinker 文本、Talker/Decoder 和原始 PCM。分别对照首个有效结果前的提示、实际结果后续答、以及失效或重复回包。根据首个断点整改对应环节。
3. 在授权候选门户复放，取得真实 QWeather 与 Tavily 的请求、响应和新闻刊发窗口。保留浏览器接收轨、数字渲染轨、独立转录，并以实听核对完整业务事实。补同源多轮、重复、打断、物理 iPhone Safari 耳机和扬声器测试。全程检查语音是在本轮结果之后生成且归属一致。

## 2026-12-10 iPhone 两条查询现场复核

以下时间为北京时间，依据现场截图和 VoiceChat 日志。两个查询都收到了 Sophon 原生委派，并关联了当前发言转写。

| 请求 | 现场业务结果 | 现场播报 |
| --- | --- | --- |
| 北京今天天气 `task_1` | `get_weather` 两次 HTTP 200，工具用时 234 ms，所用实况为 15:00，查得北京多云。增强模型规划用时 7.304 秒。 | **播报失败。用户在 iPhone 实听未听到天气结果。** 15:14:34.005 发送 36 字结果，15 ms 后收到 ACK。浏览器另报告渲染 2.9 秒候选 PCM，字幕 10 字，最终为 `result_alignment_unconfirmed`。现场没有该段独立音轨。 |
| 今天科技圈新闻 `task_2` | 增强模型用时 23.025 秒，选择 `web_search`。当前输入的查询词校验未通过，返回 `PUBLIC_SEARCH_RESTRICTED`，实际出站请求为零。截图绿色卡片来自上游的执行终态 `completed`。 | 15:17:04.012 发回拒绝反馈，16 ms 后收到 ACK。观察窗内无结果音频。15:16:48.696 开始的另一段音频早于拒绝反馈发送约 15 秒。 |

本地用委派、问句和增强模型参数三种合成表述复现新闻误拒。已补齐“主题 + 有什么／有哪些／有啥 + 新闻类词”的完整主题比较，保留授权、敏感内容检查及用户的当天时区窗口。现场日志没有记录三份查询正文，尚无法核对实际模型是否改写了主题。Web 对明确的业务失败使用现有任务活动显示「处理失败」。Live 播报未确认时将后台答复与提示一起显示，供用户直接读取。

Node 22.22.2 回归 97/97、Chrome 6/6、Web 构建及 `git diff --check` 通过。受控浏览器回归覆盖北京实况遇到未对齐音频、同主题新闻实际发出一次受控搜索、异主题新闻拦截零出站。候选未部署，iPhone 端到端播报待复验。原生直连已用历史验收端点完成回传时机对照。 [直连证据](sophon-live-delivery-remediation.md#北京实况回传时机对照)

新闻在任务开始约 7.84 秒后的额外语音可与公开 V2 `_idle_update` 作为对照点。实际部署仍需用这两条委派关联内部 `call_id`、进度与终态 `tool_result`、模型消费和原始 PCM。 [联合验收](sophon-live-delivery-remediation.md#联合验收)

## 2026-12-10 部署后查询与播报复现

12:58–13:05（北京时间）在生产门户用 Chrome 158 和桌面 WebKit 26.6 完成四次请求。天气两次使用同一 WAV 和场景定义。所有用例都取得浏览器接收 PCM、Web Audio 播放轨及独立 Whisper.cpp 转录。生产结果为 0/4 通过。

| 请求 | 后台任务 | 浏览器收到并渲染的语音 |
| --- | --- | --- |
| 今天的科技新闻 · Chrome | `web_search` 活动完成，30.00 秒后整单超时，任务结果为空 | 两段共 6.6 秒，内容为两次查询提示，无新闻结果或超时播报 |
| 南京今天天气 · Chrome | `get_weather` 完成，25.79 秒返回南京多云、实况 7.01°C | 任务完成前播了“18 到 27 度，空气质量优”，完成后未收到正确结果的音频 |
| 南京金鹰天地在哪里 · Chrome | 6.64 秒触发 `AGENT_TOOL_MISMATCH`，任务活动无工具调用 | 接收和播放轨均包含未经工具查询支持的地址，无后台失败反馈播报 |
| 南京今天天气 · 桌面 WebKit | 同源输入在 17.22 秒触发 `AGENT_TOOL_MISMATCH`，任务活动无工具调用 | 同样播了“18 到 27 度，空气质量优”，随后只出现可见的未确认播报提示 |

四次样本的第二段音频均在任务进入运行后 7.89–8.10 秒开始。这个时序与公开 V2 Live Gateway 默认 7 秒的 `_idle_update` 相符，需用实际镜像、配置、同一 `delegationId` 和内部 `call_id` 确认。当前账号运维接口返回 403，无法确认天气结果是否被 Sophon 接收、消费或合成。没有收到正确结果的 PCM，因此本次证据已经排除浏览器播放器丢弃该段正确 PCM。 [对照点位](sophon-live-delivery-remediation.md#v2-公开源码与生产证据)

本地候选为默认结构化查询计划补充一次有界错配重规划，工具及整理阶段复用既有结果预留，以便保留可核实的部分结果。Live 适配器清理流式 `<wait>` 标记，保持原始诊断和 PCM，页面区分查询成功及播报未确认。有效的生产验收仍需同部署复测后台事实及终态后的正确播放。原始证据保留在本地 `state/voice-evaluation/2026-12-10-field-report/`。 [执行记录](../PLANS.md#2026-12-10-部署后查询与播报回归)

## 2026-12-10 Sophon V2 Live 委派专项

**生产准入受阻。** 下表是线上现有部署的整改前基线。浏览器为 Chrome 158.0.8127.108，数字注入使用已有同源 WAV。账号状态确认 Live，Monitor 返回 403。已采集浏览器接收 PCM（16 kHz）、独立 Web Audio 渲染轨（44.1 kHz）、页面和自有任务详情。使用独立 Whisper.cpp 转录，并与用例事实和播放时间线复核。镜像修订、V2 实际加载权重、原生 ACK/上游 PCM 和后端日志仍需目标运维提供。

| 语音用例 | 本轮基线 | 证据 |
| --- | --- | --- |
| 伦敦日期与星期 | PASS | 后台实际进入可信时钟工具，结果为 2026 年 12 月 10 日星期四。接收分轨与浏览器播放均完整说出日期和星期。单样本。 |
| 最近三个自然日的科技新闻 | FAIL | 后台有 `web_search` 完成活动，约 28 秒后返回三条来源及分析超时。采集比原截止多约 10.2 秒，播放只有两次提示。没有取得 Tavily HTTP 请求/响应、线上 commentary 发送记录或上游原始音轨。 |
| 停止自我介绍并追问七加五 | FAIL | 旧 ID 的 Web Audio 渲染停止估计上界 19 ms，麦克风继续输入。新 ID 的接收 PCM 及渲染轴先播放旧自我介绍，再说“十二”。旧话题重播在浏览器收到新 PCM 时已存在。 |
| TCP/UDP 分析、北京实况 | BLOCKED ×2 | 证书到期后浏览器报 `ERR_CERT_DATE_INVALID`，两条均无音频注入。 |

首批 5 项为 1 PASS、2 FAIL、2 BLOCKED。证书在北京时间 11:17:04 到期，旧叶证书 SHA-256 前缀为 `14:17:83:53:5E:90`。公网 TLS 在 11:29:45 通过校验，新证书指纹前缀为 `C3:52:31:81:42:72`。

| 续签后批次 | 结果 | 观察 |
| --- | --- | --- |
| 同源恢复 `baseline-after-renewal` | 0 PASS、2 FAIL | 北京实况任务返回 −1.98°C，浏览器接收及独立播放都播出 12–24°C 及未经核对的空气质量。TCP/UDP 后台分析超时，实际播放只有提示。 |
| 交互扩展 `baseline-coverage` | 2 PASS、2 FAIL、3 证据不足 | 600 和 1200 ms 停顿的问答和气泡通过。连问音轨含十五和北京，但共用一个助手气泡。直接自我介绍有第二句推广，超出语音要求。主动切题和附和均缺旧朗读前提。南京补城市后的播放事实与后台一致，缺少 QWeather HTTP 真值，页面仍显示未确认播报。 |
| 新闻和两秒停顿 `baseline-pause-long` | 0 PASS、2 FAIL | 新闻后台无来源，实际只播提示。两秒停顿样本在输入结束约 1.79 秒前播放“好”，语音会话在注入结束前收到停用，无后续完整答案证据。 |

合计 16 项为 3 PASS、8 FAIL、3 证据不足、2 BLOCKED。原始输入、接收轨、数字渲染轨、独立转录、机器报告与评审留在 `state/voice-evaluation/2026-12-10-sophon-v2/`，各批分别计数。

**候选整改范围。** Live 握手严格确认格式和委派类型。后台可空配，保留自主语音并对合法但不可执行的委派返回明确反馈。原生委派校验、确认新话题时取消旧工作、结果有效期、ACK 分类、迟到事件隔离、稳定消息 revision 和无音频事实确认有受控回归。对新闻部分结果复现了多余正文生成及漏用原生 task 中日期/条数条件的路径，已复用经验证的标题、来源和刊发日，保留缺正文的说明及公网原文核验。线上具体触发链路仍需同轮日志确认。

候选 `04dac9a` 在 Node 22.22.2 下通过 Live 和共享模块 88 项、Chrome 5 项、Web 构建、归档补丁、语法及差异检查。固定结果探针在回环受控协议中验证握手、原生委派、ACK 和 PCM 写盘。内容判定仍为 `INSUFFICIENT_EVIDENCE`。本机没有 Docker CLI，未执行本候选的容器部署或回滚。首次筛选参数误带入本地 Realtime 和 A/B 夹具，纠正后的门禁只统计 Live 和共用模块。

当前准入缺口包括同一 V2 候选的 L1 原生直连、L2 真实工具、L3 完整播报、停播后旧主题排除、无 LLM 的实际自主语音、长会话、弱网和实际设备。须先完成同源重复复验，再按原门槛扩展。 [执行记录](../PLANS.md) · [联合定位](sophon-live-delivery-remediation.md#v2-公开源码与生产证据) · [部署与回滚](deployment.md#v2-live-候选验证与回滚)

## 2026-12-08 Sophon 恢复后的生产复验

生产 Chrome 158 和桌面 WebKit 26.6 的两批核心用例共 12/12 注入成功，Chrome 补测 3/3 注入成功。历史隔离 Sophon WSS 直连在 178 ms 收到 `session.started`。生产测试账户的 Monitor 仍返回 403，生产运行修订、Tavily 原始响应和 Sophon 内部阶段不能用该账号核对。任务结果和活动可从该账号自己的任务详情读取。

| 场景 | 生产证据与结论 |
| --- | --- |
| 最近三个自然日的科技新闻 | 首批 Chrome 与 WebKit 各有一次在 30 秒观察截止时由评估器关麦造成录音截断，事件为 `voice_session_ended`。修复评估器后两个浏览器都采完，观察窗分别延后 15.4 秒和 20.3 秒。两次后台结果均显示三个域名并说明分析未完成，独立转录主要为域名和泛化类别，仍缺实质新闻标题，0/2 通过。首批提到的暂停研究事件有媒体报道，但将三个公司的最初报道统一归给同一家媒体缺少支持。 [Reuters 报道转载](https://www.investing.com/news/stock-market-news/exclusiveus-nsa-weighing-restrictions-on-aipowered-cryptography-work-5069735) |
| 北京今天天气 | 四次均有播报，四次均没有可见的 VoiceChat 后台任务，生产 QWeather 真实请求与当时站点实况证据不足。公开 QWeather 页面可交叉核对预报口径，页面实时值随观测时间变化。独立候选启用天气适配器后，原 WAV 仍直接播报温度，Monitor 没有收到原生委派或任何 QWeather 调用。 [北京和风天气](https://www.qweather.com/weather/beijing-101010100.html) |
| TCP/UDP 可靠性和例子 | 首批 Chrome 已有后台完成但实际只播提示，首批 WebKit 的迟到任务被旧评估器关闭会话时取消。新版 Chrome 收到两条后台任务，后段播出了两个使用例子，但已达到采集上限。新版 WebKit 一次用户输入播出了两种协议的可靠性和应用例子，等待期间有重复提示，完成观察比原截止晚 12.0 秒。 |
| 停播与下一问 | 生产和隔离真实 Sophon 的 Chrome 各 1/1 取得明确停止回执，随后保留麦克风输入并播出“七加五等于十二”。隔离环境 Web Audio 停播上界约 39 ms。 |
| 伦敦日期、北京明天天气 | 生产伦敦后台给出 2026 年 12 月 8 日星期二，独立播放仅有查询提示。北京明天没有可见后端任务，实际播放混入了今天的高低温，两项均失败。 |

### 编码整改及真实 Sophon 对照

- `voice-evaluation` 在原观察截止后按任务和播放回执继续采集，超时信息保留。报告将评估器关闭仍在播放的会话与服务端或浏览器自行中断分别标记。同源重放记录 WAV SHA-256，并在随附原 `case.json` 时确认场景版本。
- Live 的同一逻辑答复跨 PCM 段拼字幕时保留 Sophon 原有空格。生产曾把 `OpenAI`、`Anthropic` 拆成 `OpenA I`、`Ant hropic`。回归覆盖拆分词以及真实分隔空格。
- Native 新闻按用户要求限制结果条数与来源数，原始结果留在授权 Monitor。以真实 Sophon、隔离本机增强 LLM 和两条受控 Tavily 结果重放同源 WAV，后台只交付一条标题、域名和本地刊发日期。实际播放独立转录核对三项均齐，四段转发和浏览器接收 PCM 的 SHA-256 一致。
- 同源伦敦时钟在隔离真实 Sophon 环境的后台生成了正确日期和星期，得到匹配 ACK。Sophon 的后续字幕开始出现日期，原始音频却重复查询提示，浏览器渲染完相同的 2.0 秒 PCM 仍缺日期。知识对照还收到一个不含完整比较对象的原生委派，只能得到澄清。 [Sophon 专项整改](sophon-live-delivery-remediation.md)

证据根目录为 `state/voice-evaluation/2026-12-08-sophon-restored/`。生产批次为 `production-chrome`、`production-webkit`、`production-chrome-drain`、`production-webkit-drain`、`production-chrome-extra`，候选真实 Sophon 为 `candidate-real-sophon`、`candidate-real-stop`。候选的新闻与天气使用受控业务数据。最终生产准入还需核验候选部署和同次 Sophon 内部轨迹，完成物理 iPhone Safari、耳机和扬声器验证。

Node 测试 84/84、Chrome 集成 5/5、应用 Web 构建及 `git diff --check` 通过。

## 2026-12-07 生产播报联合诊断

**生产验收受阻。** 使用历史同源 WAV 测试最近三个自然日科技新闻、北京今天天气、TCP 与 UDP 可靠性。Chrome 158 首批和复测各 3 次，桌面 WebKit 26.6 复测 3 次。门户认证为 HTTP 200，Gateway WebSocket 握手和占用状态正常。9/9 尝试均在注入前进入 Sophon Live `unavailable`，收到的非静音输出为零，Monitor 返回 403。因此本轮未取得生产 Tavily 请求、真实天气、Sophon 生成文本或任何生产播放样本。

已授权的历史隔离 Sophon WSS 直连返回 `CERT_HAS_EXPIRED`。TLS 叶证书在北京时间 2026-12-07 18:59:59 到期。生产 Web 门户的外层证书有效至北京时间 12 月 10 日 11:17:04。需核对生产 Gateway 正在配置的 `SOPHON_LIVE_URL` 与同时间连接错误，确认该过期证书是否就是生产失败点。隔离真实 Sophon 候选的知识样本同样在连接阶段阻塞，新闻和天气样本因隔离配置缺业务凭据而未发出。

| 整改 | 验证口径 |
| --- | --- |
| Live `pcm_idle` 结束播放段时正常排空 | 旧实现将声学交叠后零 PCM 判成 `native_silence_after_overlap`，立即广播 `playback.clear`，可截断浏览器还未播放的队列。新实现允许该段自然结束，后续 PCM 继续，保留明确停止、取消和切题路径。 |
| 确认分段与完整结果 | `response.done` 和浏览器 `playback.ended` 分别记录。仅一段回执时保留候选观察，累积已完整渲染分段的字幕覆盖 commentary 后才记录候选交付。字幕复述、真实声学内容与完整性的判定仍来自独立播放轨。 |
| Native 新闻事实 | 旧版对自由文本主要检查数字是否出现于证据，实体和肯否关系可能改变。新路径在通过发布区间校验后，按同一来源的域名、刊发日期及原题播报，正文细节未核验时明确反馈。固定样本验证过滤窗外文章和不采用虚构的否定句。 |
| 授权取证 | 同一测试会话通过现有 Monitor 导出 `sessionId`、`turnId`、`delegationId`、`taskId`、增强模型 `callId`、`responseId`、`messageId`。生产 Sophon 内部 `call_id` 须由原生会话和委派映射取得。工具调用、Tavily 原始 JSON、最终文本、commentary、原始 PCM 与播放轨按相同 ID 对照。 |

使用同一新闻 WAV 对隔离 Gateway 执行受控试验。Chrome 和桌面 WebKit 共 2/2 播出受控来源、刊发日和完整标题，2/2 的原始已转发 PCM 与浏览器接收 PCM 的 SHA-256 完全一致，独立 ASR 核对了两条播放轨，未出现清队列。浏览器混音活性约 7.43 秒和 7.48 秒。新闻来源、增强模型和 Sophon 输出均由受控用例提供。

Node 22.22.2 的 `npm test` 通过 82/82，Chrome `npm run test:browser` 通过 5/5，应用 Web 构建和 `git diff --check` 通过。构建保留既有 Zod 注释和包体积告警。

证据根目录为 `state/voice-evaluation/2026-12-07-production-audio/`。线上查看 `chrome-baseline`、`chrome-recheck` 和 `webkit-recheck`。隔离验证查看 `chrome-live-candidate`、`chrome-controlled-final`、`webkit-controlled-final`。物理 iPhone Safari 与耳机、扬声器均未测。正式复验使用原 WAV，检查首轮播报的事实、完整性、连续性和来源，再执行停播、切题、后台结果保留的回归。 [Sophon 服务端整改和联调清单](sophon-live-delivery-remediation.md) · [自动采集与报告](../voice-evaluation/README.md)

## 原生 Agent Loop 候选与生产准入（2026-12-06）

**生产准入受阻。** 本轮交付原生候选、Gateway 交付整改、隔离容器和脱敏复验记录。当前默认模式为 `legacy`。线上门户仅用于授权的正常语音查询。候选运行、故障注入和回滚均在隔离环境执行。阶段和提交见 [执行记录](../PLANS.md)。

### 增强模型原生兼容性

固定 Node 22.22.2、AI SDK 6.0.339、OpenAI Compatible SDK 2.0.96、Zod 4.6.6。探针使用合成工具与合成任务。可复现的实际模型是本机 Ollama 0.40.11 的 `qwen3.5:2b`，模型 ID 前缀为 `0689d44085e0`。生产增强模型 API、实际模型及推理参数未提供本机授权配置。

| 组别 | 实际结果 |
| --- | --- |
| 联合终态 Schema，模型默认思考 | 核心 7/10。L03 无效原生参数、L08 的缺城市和缺日期用例未通过。 |
| 扁平终态 Schema，关闭思考 | 首版断言 9/10。细化澄清措辞核对后复测为 8/10，L06 参数纠正与 L08 缺城市仍失败。分别观察到有效的 auto 调用、真实消息回传、多步调用、结构化错误回传和请求中止。 |
| L09–L12 | 隔离样本验证了 `max_tokens` 及 Ollama `reasoning_effort=none`。L12 验证了客户端真实 Chat Completions 请求中止。流式能力待另验，当前候选使用非流式生成。 |
| 原生 Runner 实际模型复测 | 清晰的缺城市样本由程序在零 LLM 请求、零工具出站下正确澄清 5/5。TCP/UDP 对照仍出现语义错误或多余追问。默认思考的两次对照耗时约 10.7 和 21.9 秒，也未取得可靠的完整事实。 |
| 隔离替代模型 | `qwen3.5:4b` 下载在 Registry 的制品跳转处失败，目标解析为非公网地址。替代模型尚未加载。 |

证据为 `llm-ollama-0.40.11.jsonl`、`llm-ollama-final.jsonl`、`native-real-model-final.jsonl` 和 `native-real-model-default-thinking.jsonl`。真实模型通过分支语义和业务正确性的门槛仍需单列。 [Ollama Chat Completions 兼容项](https://docs.ollama.com/api/openai-compatibility)

### 线上门户和真实语音

线上 Chrome 158.0.8127.108 取得匿名 401、认证 200、运维 403。测试账号可见天气、时钟和 Tavily 启用。Gateway 镜像、增强模型实际配置、Sophon 加载权重及双卡资源仍待平台核对。

| 批次 | 分母 | 独立判断 |
| --- | ---: | --- |
| `production-public-baseline` | 2 | 0 通过，2 失败。N13 后台错误加入当前时间，搜索主题拒绝，实际播放重复查询提示。N14 后台同样拒绝主题，播放只说会查询。两任务耗时约 18.75 和 29.13 秒。 |
| `production-weather-baseline` | 2 | 0 通过，2 证据不足。W01 播出了北京实况与当日数字。W09 询问地点后播出南京天气。授权账号未取得对应 QWeather 出站、来源及真值证据。 |
| `candidate-live-clock` | 5 | 0 通过，5 失败。隔离候选的可信时钟执行和原生 ACK 均为 5/5，独立播放和接收分轨均没有日期及星期。 |
| `sophon-direct` | 1 | 0 通过，1 失败。原生直连完整委派 1、commentary ACK 1。ACK 后的 336000 字节原始 PCM，独立转录只有查询提示。 |
| `final-live-key` | 7 | 2 通过，3 失败，2 证据不足。MSG-600 的完整一问一答和 INT-STOP 的本地停播及新答复通过。MSG-FAST 漏第一答，REG-ANALYSIS 缺完整比较。TIME-ZONE 播报截断，后台另出现了日历参数问题。MSG-1200 和 INT-ACK 保留语义时机及确认前提的证据限制。 |
| `clock-fence-live` · `9e61888` | 5 | 0 通过，5 失败。真实委派、正确可信日期及星期、零增强 LLM 请求、已发送结果及匹配 ACK 分别为 5/5。全部实际播放仍缺日期及星期。 |
| `analysis-fence-live` · `9e61888` | 1 | 原用例 0 通过，1 失败。缺比较对象时程序正确澄清，实际播放完整播出追问。原始 TCP/UDP 比较仍未交付。 |
| `final-realtime` · `578e393` | 3 | 2 通过，1 失败。当前北京时间的原生时钟调用、ACK 和实际播报相符，自我介绍通过。伦敦仍只播查询提示。 |

修正前的五次伦敦批次从 Gateway 推断的输入结束计时，T1 委派 P50/P95/P99 为 3104/4010/4010 ms，T5 结果就绪为 3110/4016/4016 ms，T6 发送为 5534/6905/6905 ms。修正后独立的五次样本对应 2916/3428/3428、2922/3438/3438、5331/5787/5787 ms。两个批次的 T7 有效事实首声和 T8 完整播放样本均为 0。各时间戳见 `candidate-live-clock/timeline-final.json` 和 `clock-fence-live/evidence-summary.json`。

在 `final-live-key/TIME-ZONE-01` 中，Sophon 委派附加了“地点伦敦”。旧时钟快路径因此漏判，增强模型又补造明日和去年，旧日历参数回退把两项都当作真实用户条件。提交 `9e61888` 让快路径识别已核实地点后缀，并限制 Live 使用本轮可核对的日历条件。同一提交把缺少比较对象的泛指分析委派映射为澄清。完整分析依赖 Sophon 捕获两个比较对象。提交 `659fb47` 增加天气日期不明确时的结构化缺失字段，并在受控测试中确认可保留用户已经提供的城市。

Sophon 官方 v1.6.3 Live Gateway 在查找委派及调用 Bridge 之前发送 ACK。官方默认模型模式通过 `_post_update` 把结果交给 `engine.tool_result`，Adapter 向 Bridge 转交实际 `call_id`。当前实际部署模式尚未经平台核验。需围绕同一原生委派核对 `_flush_deleg`、Bridge `/result` 回执及消费的 `call_id`，随后对照 Thinker 的事实文本和 Talker/Decoder 输出。可在独立 Sophon 环境比较现有规则模式和已验证的原生语音入口。 [Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/v1.6.3/live/sophon_live/gateway.py#L251-L305) · [Adapter](https://github.com/adventists-ai/sophon-realtime/blob/v1.6.3/live/sophon_live/adapters.py#L77-L95)

### 准入分项

| 范围 | 本轮证据与准入缺口 |
| --- | --- |
| T01 时钟与日期 | 固定时钟、跨日、相对日期与输入约束受控通过。真实时钟语音仍不完整。 |
| T02 天气 | 受控验证城市、日期、跨午夜补地点、天气事实编排和能力边界。候选缺 QWeather 实测配置。 |
| T03 公开查询 | 受控出站验证主题、合法改述、收盘价限定词、公司历史、权限和发布日期。线上股票和历史业务失败。Tavily 缺可核验报价时只返回来源及限制。 |
| T04 三分支 | 实际 2B 和受控 OpenAI-compatible 接口均已运行。受控的分支、权限与事实约束通过。实际生产模型和完整知识分析仍未通过门禁。 |
| T05 异常 | 隔离验证非法 Schema、未知工具、429 重试、权限、异常、空结果、取消和失败交付。线上两次业务失败的准确语音反馈仍缺失。 |
| T06 全双工 | Chrome 和 WebKit 注入回归通过。真实按钮停止取得 22 ms 浏览器播放停止上界并播出十二。真实连问、完整结果、长回答及外放回音仍有失败或缺少实机证据。 |
| T07 性能与容量 | Native 受控 1/2/4 并发共 500 轮通过。INFO/DEBUG 各 250 轮，委派到 commentary 的 P95 范围为 126–129 ms，适用于本地夹具。40–180 ms 严格 FIFO 弱网下，受控及真实 Sophon 断连后均恢复新连接和首声，分别为 1976 和 6732 ms，各 1 次。实际双 4090 上限、30 分钟以上会话及 24 小时稳定性待目标环境。 |
| T08 运维与安全 | Node 81/81、Chrome 5/5、WebKit 26.6 注入 1/1、生产 Web 构建及运行依赖审计 0 项。隔离 Linux ARM64 Docker 29.10.1 / Compose v5.8.1 验证镜像标签、HTTPS、ACME 验证路径、日志切换、健康和同卷回滚。真实设备、目标主机时钟同步、权重指纹及生产运维恢复待平台证据。 |

候选固定 qwen-audio-agent 修订 `e43cf3f`。已查看上游 `5cadefd` 的 `NativeDelegationRuntime`，其结果队列调用 `sendDelegationUpdate`，当前 Sophon 适配用 commentary 提交并等待安全交付窗口。等待独立的 Provider 契约及真实音轨兼容验证后再替换。 [上游候选源码](https://github.com/QwenAudio/qwen-audio-agent/blob/5cadefd1b06ecf24b89bc96d5c2841fdef30722c/server/src/voice/native-delegation-runtime.mjs)

隔离回滚候选修订为 `659fb47`，镜像 ID 为 `sha256:53ba60400fbebb58a2b5749f893d28686c051845356cb835c64a6878736dd70e`。候选启动校验了 `native`、依赖未探测状态、INFO/DEBUG 切换及跨镜像保存的角色数据，回滚到 `a8777e4` 后健康与数据仍通过。SQLite 变更使用已有的 JSON 观测字段。

环境证据以 `state/voice-evaluation/2026-12-06-native-agent-loop/` 为根。历史批次、线上现状实测、受控测试和本轮隔离实际模型各自保留分母。核心真实失败及目标环境缺口仍阻止启用原生生产模式。

## 生产全流程整改与复验（2026-12-06）

**生产验收未通过。** 线上门户复现了时钟事实缺失、实时天气和检索证据缺失以及语音截断。隔离候选使用真实 Sophon 复现了后台结果已回传、ACK 已收到、上游原始音频仍缺关键信息的问题。阶段、缺陷、提交和恢复位置见 [执行记录](../PLANS.md)。

### 目标部署核验

启动时，本地与 GitHub `main` 一致，均为 `c5d36eba812827ae7bedc105a184dadadea54342`。目标门户 TLS 1.3，证书 IP SAN 与公网地址匹配。Chrome 158.0.8127.108 通过 Connect 认证，Live WSS 有实际双向 PCM。线上 JS、CSS 的 SHA-256 分别为 `72269c9b3bd6` 和 `51ab843e1874` 开头，与本地固定 Qwen 源码构建逐字节相同。Qwen 固定源码为 `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`。

测试账号的匿名状态接口返回 401，认证后返回 200，运维接口返回 403。配置显示时钟、天气和 Tavily 可用，CueKB 不在该账号授权内。生产 Gateway Git 修订和容器镜像、增强模型、Sophon 服务及插件构建、12 月 2 日 Talker 权重指纹、上下文和输出限额、ASR 配置、宿主时间同步、双卡分配和显存均需平台只读核验。Web 文件指纹只对应前端构建。取证为 `online-version.json` 与各批次的 `run.json`。

### 线上真实语音基线

语音由授权录音经 Chrome 的正常采集、WebSocket 和播放器路径送入真实门户。用 Browser Web Audio 独立播放轨、接收 PCM、独立 Whisper.cpp 转录、DOM 与账号可读的任务详情核对。原始自动判定与复核互相独立保留。

| 批次 | 总数 | 真实通过 | 真实失败 | 证据不足 |
| --- | ---: | ---: | ---: | ---: |
| `online-baseline` 同源重点回放 | 9 | 2 | 6 | 1 |
| `online-tools` 扩展日期、天气、公开检索及交互 | 32 | 1 | 21 | 10 |

- 时间和日期。北京时间 12:52 与伦敦日期、星期均作为后台答复返回，播放只有查询提示。相对年份用例播报了 2024 年。历史、未来、自然日和自然周的详细范围由 `DATE-*` 用例分别记录。
- 天气 W01–W12。未观察到可核对的天气后台任务。部分样本播出了气温、降水或历史天气，实际 QWeather 调用与真值证据缺失。W05、W07、W08、W11、W12 分别缺三日结果、双城比较、双日比较、正确日期或超范围反馈。W09 实际问了城市并接受补充，补充后的查询实参和天气源仍不足以核验。
- 新闻 N01–N12。任务详情可见 `web_search` 活动。N02 比特币与 N04 黄金在后台返回无可核验来源，播放没有交付该反馈。N08、N10、N11 的后台话题校验失败，N12 首轮后台模型不可用，后续日期追问也未完成。可见的任务活动不足以证明 Tavily 实际请求体、成功回执或源发布时间。
- 全双工。200 ms 和 600 ms 各有一组完整问答的通过样本。1200 ms 有提前响应与额外气泡。快速连问在一次线上播放中听到了十五和北京，DOM 把两个答案合到了第二轮。主动插话和短确认在扩展批次均缺持续旧播报的前置证据。

工具意图样本的首个 Web Audio 信号常是查询提示。`online-tools` 29 个首声样本的 P50/P95/P99 为 1198/2445/9555 ms，32 个会话就绪样本为 454/807/819 ms。用户听到首个业务事实的时延和整轮完整交付单独评价。

### 整改与真实 Sophon 复验

| 范围 | 修复 | 真实证据 |
| --- | --- | --- |
| INFO/DEBUG 和业务关联 | `571f9e5` 生效现有日志等级，关联委派、任务、工具实发、commentary、ACK 和播放器回执 | 隔离日志的内容保护、等级切换、两个模式下的运行对比与 Compose 重建通过 |
| 知识、澄清与工具三路 | `c4fbe5e` 结构化意图决定、程序执行策略、权限和失败状态。 `fde3be4` 将无时间证据且只计划时钟的不完整分析转为澄清 | 受控通过。真实分析复验未再次执行无关时钟，原生委派和参考转写仍缺分析对象，实际播放未交付 TCP/UDP 比较 |
| 相对日期、天气和新闻 | `c4fbe5e` 程序化自然日/滚动窗口、天气城市与能力校验、部分预报、跨日与上午新闻区间。 `bc82dfe` 修复重复 ASR 连词打断确定性时钟路由 | 5 次同源伦敦复验全部真实读取时钟、取得 ACK，但均未播出日期及星期。QWeather、Tavily 和 CueKB 的隔离候选缺该账号授权配置 |
| 打断和连问 | `b8013de` 只在新起声后推断打断。 `16d6e54` 修复位移重置后确定独立用户问句的 Web 展示倒序 | `b8013de` 真实 200/600 ms 各一项通过。1200 ms 仍抢答。 `16d6e54` 同源连问 5/5 顺序正确，0/5 分别交付正确的两个答复 |
| 运行时依赖 | `4a4668e` 将 `ws` 更新至 8.23.0，`cross-spawn` 更新至 7.1.2 | `npm audit --omit=dev` 由 1 项 high 和 1 项 critical 降为 0 项。 [ws 公告](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [cross-spawn 公告](https://github.com/advisories/GHSA-w3gc-668g-rf8f) |

`candidate-clock` 用 `c4fbe5e` 真实串行重放 10 项。北京时间 5/5 漏原生委派。伦敦 5/5 有原生委派及 ACK，其中 2 次增强模型绕过时钟，并有一次附加未经查询的天气。`candidate-post-clock-live` 用 `bc82dfe` 重放相同伦敦录音 5 次，时钟调用 5/5，ACK 5/5，10/10 浏览器接收分轨与 Gateway 从 Sophon 转发的 PCM 逐字节一致。ACK 后的原始 Sophon 音轨及实际播放全是查询提示，完整语音交付 0/5。

这条证据把交付失败定位到 Sophon 的原始输出侧。官方 v1.6.3 源码先发 commentary ACK，再按委派关联调用 Adapter 和 Tool Bridge。Adapter 通过 `say` 提供会话播报能力。需要目标部署的同一委派 ID、原生 call ID、Bridge 处理结果、Thinker 产出和 Talker/Decoder 音频，才能细分丢失环节。先复核现有 commentary 处理及结果声道，再由 Sophon 侧联合评估原生播报入口。 [Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/v1.6.3/live/sophon_live/gateway.py#L251-L262) · [Adapter 的结果注入与原生播报](https://github.com/adventists-ai/sophon-realtime/blob/v1.6.3/live/sophon_live/adapters.py#L77-L95)

| 候选和批次 | 尝试 | 真实通过 / 失败 / 证据不足 | 观测 |
| --- | ---: | --- | --- |
| `c4fbe5e` · `candidate-clock` | 10 | 0 / 10 / 0 | 北京漏委派 5/5。伦敦有路由和交付故障 |
| `b8013de` · `candidate-final-live` | 11 | 3 / 7 / 1 | 200、600 ms 和直接问候通过。按钮清理的 Web Audio 上界为 11 ms，新响应又说了旧主题。主动插话样本从新输入到推断清理为 481 ms，缺目标新答复 |
| `bc82dfe` · `candidate-post-clock-live` | 5 | 0 / 5 / 0 | 后台时钟及 ACK 5/5，可听交付 0/5 |
| `fde3be4` · `release-clock` | 5 | 0 / 5 / 0 | 升级依赖后再次获得 5/5 时钟结果与 ACK，实际播放仍只有提示 |
| `fde3be4` · `release-key-cases` | 3 | 1 / 2 / 0 | 600 ms 样本通过。北京时刻、复杂分析失败 |
| `fde3be4` · `release-long` | 4 | 0 / 4 / 0 | 10 秒场景无可听回复。30/60/120 秒场景实测首尾有声跨度约 6.32/18.30/9.20 秒，均缺所要求的完整内容 |
| `16d6e54` · `chronology-live-cases` | 5 | 0 / 5 / 0 | 两句用户消息 5/5 顺序正确。两问的事实与关联仍未通过 |
| `16d6e54` · `release-realtime` | 3 | 2 / 1 / 0 | Realtime 北京时钟原生调用以 13:46:04 采样，浏览器实际播出北京时间 13:46。自我介绍通过。伦敦只播查询提示。该批次未观测到输入 ASR 事件 |

隔离候选使用此前验证过的真实 Sophon 入口和 `gpt-live-1` 请求标签，Live PCM 24 kHz。增强模型使用本机 Ollama `qwen3.5:2b`，部分批次关闭模型的长推理以匹配语音交互限时。各环境的实际运行版本证据和配置单列。生产验收统计与这些候选批次分别保留。

`release-clock/timeline-latency.json` 以浏览器注入末端为 T0，T2 取 Gateway 实际收到委派的时刻，时延单位均为毫秒。

| 点位 | 样本数 | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| T1 首个浏览器有声输出 | 5 | 2356 | 2972 | 2972 |
| T2 收到原生委派 | 5 | 2555 | 3240 | 3240 |
| T3 路由决定 | 5 | 2565 | 3244 | 3244 |
| T4 进入可信时钟工具 | 5 | 2566 | 3245 | 3245 |
| T5 工具完成 | 5 | 2568 | 3245 | 3245 |
| T6 发出 commentary | 5 | 4674 | 5359 | 5359 |
| T7 首个业务事实、T8 完整播放 | 0 | — | — | — |

### 回归、安全与容量

- 固定 Node 22.22.2。应用 Node 59/59。固定 qwen 上游 Server 2249 通过、6 跳过，Web 168/168，额外日志、访问及 Live Provider 回归 17/17。固定 Qwen bundle 的生产构建完成。构建保留原有依赖注释与主包体积提示。
- Chrome 受控语音测试最终 5/5。一次无进展的运行已停止，设置单用例时间上限后完整重跑通过。WebKit 26.6 的移动视口、注入麦克风上传、Web Audio 输出和静音断连 1/1。真机声学须单列验收。
- Linux ARM64 隔离容器使用 Docker 29.10.1 和 Compose v5.8.1。最终代码 `16d6e54` 对应镜像 ID `sha256:3efd0e8c833e96b40658f71b3c53ce51fb6535a7289bab18f475b5d39a66a52f`。Gateway 健康检查、HTTPS、ACME webroot、宿主时区文件、日志等级切换、从候选到基线的镜像回滚和保留账号配置通过。实际生产证书续签、生产回滚与服务端故障恢复仍需目标环境验证。
- 原隔离 Compose 的 `json-file` 日志没有设置文件数上限。提交 `51882e4` 为 Gateway、HTTPS、ACME、Certbot 加入轮转。用旧版环境文件校验四个服务的默认值，另用 4096 字节与 2 文件的配置写入 90 条隔离 ACME 访问日志，实际保留当前文件和 1 份轮转文件。
- 局部弱网通过隔离浏览器与 Gateway 之间的 WebSocket 注入 40–180 ms 波动延迟并主动断开该测试连接。严格 FIFO 下，从断开到新 generation 的首段浏览器有声输出，受控环境为 2009 ms，真实 Sophon 为 6886 ms，各 1 次。最初用独立定时器的两个真实样本缺音频且传输顺序不可保证，原始失败保留，采用严格 FIFO 批次判定。
- 隔离 Gateway 以 1、2、4 路运行，INFO 与 DEBUG 各 250 轮，合计 500 轮。使用模拟 Sophon 和工具服务，时延从收到委派到发出 commentary。此时间指标用于 Gateway 处理的回归，实际双 RTX 4090 的业务容量待测。

| 并发 | 每等级样本 | INFO P50/P95/P99，ms | DEBUG P50/P95/P99，ms |
| ---: | ---: | --- | --- |
| 1 | 100 | 116 / 132 / 134 | 116 / 132 / 133 |
| 2 | 50 | 116 / 132 / 134 | 116 / 131 / 132 |
| 4 | 100 | 117 / 135 / 135 | 116 / 134 / 134 |

500 轮均返回程序预期结果。单路 100 轮采样 INFO 写入 434678 字节、DEBUG 写入 992223 字节。CPU、进程 RSS 与各负载实际样本见 `gateway-load.jsonl`。生产时钟工具语音仍有失败。目标部署的 30 分钟和 1 小时业务会话、逐级真实并发、双卡资源和 24 小时稳定性缺真实证据。正式生产样本尚未达到方案建议的 340 项。

原始证据根目录为 `state/voice-evaluation/2026-12-06-production-validation/`。各批次包含 `environment.json`、`run.json`、逐项输入与音轨、`wire.json`、独立转录、DOM 截图和评审。原生 PCM 比对为各隔离批次的 `native-comparison.json`，输入指纹为 `input-sha256.txt`，容器记录为 `compose-*.log`。复验使用同一份伦敦录音。原始记录受本机文件权限保护。

### 再验收条件

1. 由目标平台提供只读镜像修订、镜像摘要、时钟同步、设备占用和 Sophon 原生版本清单。Sophon 侧为同一个失败样本关联 Live Gateway 的委派、Adapter 和 Tool Bridge 的处理结果、Thinker 输出、Talker/Decoder 音轨及稳定的轮次证据。重点先复现 `TIME-NOW` 原生委派缺失，以及 `TIME-ZONE` 已注入的结果未出现在原始语音。
2. 将同一候选部署到授权的验收环境，配置真实的 QWeather、Tavily 和需要验收的 CueKB scope。使用双方一致的录音和时钟条件，逐项复跑 W01–W12、N01–N12、知识分析与条件不足。按实收请求、来源真值和独立播放轨判断。核心同源用例连续复验后扩展到规范的正式功能样本。
3. 核心 Live 语音通过后，在有资源观测的双卡环境执行长会话、逐级并发、24 小时运行、故障恢复和真实回滚。安排可切换 ASR 的对照环境、iPhone Safari 真机、外放与回音测试。

## 2026-12-05 验收状态

2026-12-05 历史阶段，修复提交 `a596d62`。Node 46/46、固定 qwen 上游 171/171、Chrome 5/5、Web 生产构建和 `git diff --check` 通过。修复过程中的完整隔离矩阵为 14 项，4 通过、5 失败、2 证据不足、3 工具配置阻塞。最终候选另有 9 项串行确认和 6 项定向补测。 [逐项复验报告](live-retest-2026-12-05.md) · [专项整改](realtime-interaction-remediation.md)

## 待验收与顺序

下表保留 2026-12-05 的执行基线。当前执行顺序及准入门槛见 [V2 Live 生产验证规范](production-validation-plan.md)。

| 顺序 | 范围与当前缺口 | 完成条件 |
| --- | --- | --- |
| 1 | Live 时间事实。北京时间已经有工具、ACK 和完整转发证据，Sophon 原始音轨缺时刻。伦敦仍有漏委派 | 用同源 WAV 复验 `TIME-NOW`、`TIME-ZONE`。独立播放轨分别能核对时区、分钟及当地日期、星期，与工具采样一致。通过后跑 `TIME-30MIN`，核对同一连接两次独立采样与可听输出 |
| 2 | Live 轮次和打断。600 ms 连续 3/3 通过。200 和 1200 ms 在修复批次仍有抢答样本，快速连问第一问漏答。按钮 1/3、切题 2/3、短确认缺对照证据 | 保留同源用例及 DOM、接收与播放轨。连问都给出对应答复，句中停顿没有额外抢话。停播和切题后旧 ID 无迟到帧，新 ID 不重说旧主题。用持续旧播报复验短确认 |
| 3 | 真实工具和后台任务。隔离缺天气与 Tavily 配置，线上天气和两条检索均无完整可听交付，增强分析存在漏委派 | 使用有授权工具的同版本隔离环境，核对 QWeather 城市、日期和高低温，Tavily 时间窗与来源，CueKB 证据与账号权限，增强分析的原生任务与实际回答。补验旧任务保留、明确取消、改查、迟到结果和续答 |
| 4 | 协议模式与设备。已观测 Live ASR 事件。真实 ASR 关闭、Realtime 同源 A/B、异常重连、iPhone Safari 与外放待验 | 明确服务端开关和模型构建，按模式分别记录原生事件、任务和独立播放。真机核对麦克风、外放尾音、回音、噪声及确认语，达到既有样本门槛后报告延迟分布 |
| 5 | 目标部署。Web 静态指纹已采集，生产后端镜像、Sophon 构建和宿主持续时钟同步待核实 | 核对目标镜像摘要、版本和配置，执行 Compose 构建、部署、HTTPS/WSS、续签、数据持久化与回滚。以目标版本通过语音业务门槛作为生产验收依据 |

后续各节保留历史实施、探针和阶段验证记录。环境核验和升级命令见部署指南。 [目标部署与回滚](deployment.md#后续版本升级)

## 容器宿主时钟与时区（2026-12-06）

隔离 Ubuntu 26.04 ARM64 使用 Docker 29.10.1 和 Compose v5.8.1 构建并启动服务。直接挂载时，容器 `date` 显示 `+0800`，Node 从基础镜像的 `/etc/localtime` 符号链接识别到 UTC。将镜像内挂载点改为普通文件后，Node 识别到 `Asia/Shanghai` 和 `GMT+0800`。

`voice-agent`、`https`、`acme` 和 `certbot` 的挂载均为只读，文件哈希与宿主一致。容器 Unix 时间落在宿主调用前后的采样之间，时区偏移均为 `+0800`。显式指定 UTC 文件时显示 `+0000`，源文件缺失时启动报错。Compose v2.39.4 通过旧 `.env`、空值和自定义路径的配置检查。Gateway 健康检查、HTTP 和 HTTPS 页面、ACME 测试文件访问通过。生产云主机的同步和容器重建待核验。 [部署和核对命令](deployment.md#时间同步和专项升级)

## Live 公开新闻主题校验（2026-12-06）

11:17（Asia/Shanghai）的 `task_57` 收到原生委派及对齐转写。增强模型选择了 `web_search`，Gateway 在发送 Tavily 请求前以 `query_not_in_current_input` 拒绝了查询。同一发言内出现的后续委派被 `no_new_user_input` 拦截。日志只保留匹配标记，截图展示的是助手播报字幕。这两份材料可定位拒绝环节，无法还原当时三份查询文本。

Sophon v1.6.3 的 Live Gateway 使用 `session.delegation.created` 发送委派，事件里的 `delegation.task` 为引擎给出的任务文本。 [v1.6.3 Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/v1.6.3/live/sophon_live/gateway.py#L520-L526)

1. 用比特币新闻的不同句式复现当前 Gateway 拒绝查询的分支。
2. 在 Tavily 适配器核对每份可用的本轮输入，覆盖主题相同、新闻句式不同的情况。检查账号授权、敏感内容拦截及用户给出的时间范围。
3. 在受控 Live 链路验证实际请求主题、来源日期、commentary 回执及同轮失败后的去重。结合目标 Talker 12.02、引擎 v1.6.3 和门户复测完整可听答复。

受控回放用「关于比特币的新闻」和「最新比特币新闻」复现错误。现有字面匹配无法通过时，适配器从各份本轮输入和工具参数提取完整新闻主题，仅在主题一致时提交。当天的区间按本轮原文和会话时区计算。回归确认 Tavily 测试端只收到一次「比特币」查询，来源发布日期随任务保存，commentary 回执与委派匹配。主题不符、账号关闭公开搜索、会话进入私有查询和敏感文本均保持零出站请求。

Node 22.22.2 的全量回归 47/47、Chrome 5/5、Web 生产构建及差异检查通过。构建输出包含依赖注释和主包体积提示。目标环境的 Tavily 实际检索及语音播报待验收。

## Web 开麦就绪与开场白移除（2026-12-05）

1. 核对浏览器本地合成与 Sophon 的实际协议入口，按 IMG_0523 的无音频、无字幕现象验证开麦依赖。
2. 移除开场白和对应设置入口，兼容已有 SQLite 角色配置。在 Sophon 就绪且首个 PCM 帧成功发送后显示「麦克风已就绪，可以说话」。
3. 验证 Live 和 Realtime、延迟上游就绪、麦克风权限、静音重开、设备切换及首帧上行。

IMG_0523 等待期间无开场语音和字幕。旧版通过浏览器 `speechSynthesis` 请求设备合成，先设置播报提示，再等待设备回调。Sophon Live 的 `session.started` 确认会话初始化，`session.commentary.append` 需要当前委派 ID。当前接入缺少原生开场白触发，Realtime 的 `response.create` 用于工具结果续答。 [Sophon Live 协议实现](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py#L208-L255)

Chrome 设备切换回归中，重绑默认输出后共享的 `AudioContext` 留在 `suspended`，新麦克风已启用，但 AudioWorklet 没有输出。修复在重绑完成后恢复此前运行的上下文。回归确认 PCM 在同一会话恢复，并且提示随首帧上行重新出现。

Node 28/28、Chrome 4/4、WebKit 26.6 注入麦克风专项 1/1 通过。Chrome 覆盖 Live 与 Realtime、浏览器语音合成不可用、上游延迟、发送缓冲限流、权限拒绝、静音重开和设备切换。WebKit 验证了有声 PCM 到达 Gateway 后可进入待命。Web 生产构建、源码归档补丁应用和静态检查通过。云端部署及 iPhone 真机采集和播放待验收。

## Web 开麦卡在开场白（2026-12-04）

1. 用已连接的受控 Sophon 和不回调结束的设备语音复现开麦等待。核对 `voice.ready`、麦克风启用和首个 PCM 的先后顺序。
2. 让 Sophon 建链与设备播报并行，设备播报完成、失败或超时后启动麦克风。验证开麦上行、拒绝授权、静音和快速重开。

IMG_0523 对应日志中 Sophon 连接耗时 64 ms，之后 Gateway 收到 `input.unmute`，`providerReady=true`。旧 Web 页面同时启动设备播报和采集，在播报结束前拦截上行 PCM，并把播报等待显示成语音前台连接中。设备报告起声却缺少结束回调时，默认开场白也会等待 25 秒。WebKit 有设备语音合成打断音频采集的公开记录。 [WebKit 记录](https://bugs.webkit.org/show_bug.cgi?id=218815)

旧 Chrome 构建复现了就绪后仍显示连接中以及播报未结束已申请麦克风。修复后，前台连接提示与播报进度各自更新。起声时限为 2 秒，默认开场白的总时限约 5.8 秒。Chrome 4/4 通过，覆盖无起声、已起声无结束、读取音色失败、取消合成抛错、拒绝授权和快速重开。自动化 WebKit 26.6 使用注入麦克风和真实 AudioWorklet，验证缺少结束回调时 Sophon 收到有声 PCM。iPhone 真机设备播报、权限及采集仍需复测。

## Live 用户转写混入上一句播报

1. 复现「你没说地点，我查不了。」的播放和混合输入转写「没说地点，查了。南京。」。核对播放回执、Live ASR 偏移和委派上下文。
2. 保留浏览器回声消除，依据实际播放区间识别转写中可确认的助手话语。验证纯回声、混合输入、用户打断和正常复述。

IMG_0521 的用户气泡来自 Live 输入 ASR。旧 Gateway 会直接发布该转写，受控 Sophon 重放后复现了混合文字。新 Gateway 根据已确认播放的响应和原生转写时间偏移核对重合的前缀。Chrome 页面和后台委派参考文字均保留「南京。」。纯回声未生成用户气泡，重合期间的不同文字及播放结束后的原句复述均通过回归。`voice.input.playback_echo` 记录播放 ID 和字符数供运维关联。真机外放拾音和实际天气补地点委派仍需复测。 [Sophon 原生转写](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py#L410-L437)

Node 22.22.2 的 Node 测试 28/28、Web 生产构建、源码归档补丁应用和 `git diff --check` 均通过。

## Web 静音与开麦问候（2026-12-04）

1. 扩展已认证的个人配置，验证旧配置、空白与超长文案，以及同页保存后重新开麦。
2. 复用 Gateway 关停和断连取消，在 Web 显式静音时轮换会话。验证已完成记录留在页面、进行中的 Live 委派和 Realtime 工具取消，以及迟到结果隔离。
3. 从点击动作启动设备播报，与采集和建链并行。验证首句、重复开关、拒绝授权和播报降级，再用 iPhone Safari 复测可听与麦克风上行。

本地 Node 22.22.2 测试通过 27/27，Chrome 通过 4/4，Web 生产构建和归档补丁检查通过。受控 Sophon 验证 Live 和 Realtime 工具各自收到取消信号，旧上游连接关闭。旧工具请求挂起期间，新会话完成查询，迟到结果没有被投递。Chrome 验证了 Gateway 接受正在播放响应的取消回执，已完成记录及角色署名仍在页面。

Chrome 使用虚拟麦克风、实际 AudioWorklet 和受控语音合成回调，验证默认、自定义及恢复默认的开场白。播报期间无 PCM 上行，拒绝麦克风权限和快速重开时会取消旧播报，合成失败、起声超时或没有音色时可以继续说话。模拟设备切换时复用同一会话的 `input.mute` 和 `input.unmute`。延迟上游就绪时，受控 Sophon 收到按协商的 24 kHz 转发的 220 ms 有声输入。

iPhone Safari 的 HTTPS 听测待真机验证，覆盖默认和自定义语音、静音立即停播、开场白期间无上行，以及「可以说话」后首句可达。

## 容器源码读取权限（2026-12-04）

在隔离 Ubuntu 上用更新前后的 `voice-session.mjs` 复现了 `umask 077` 下的 Git 快进更新。变更文件写成 `0600`，保留模式复制为 `root:root` 后，非 root 用户读取失败。执行 Dockerfile 的权限调整后，源码和健康检查脚本为 `0644`，受限门户目录为 `0755`，非 root 用户可以读取这些文件。验证覆盖 Linux 权限模型与 Dockerfile 的调整命令，目标云主机镜像重建与健康状态待核验。

## 角色署名与麦克风首帧（2026-12-04）

1. 核对已保存角色、Sophon 会话配置与消息气泡，验证新会话按实际生效的角色署名。
2. 按浏览器连接、Gateway 发起 Sophon 会话、采集就绪、首帧与首段有声输出核对时序。延迟上游就绪，复现刚开启麦克风时的音频丢失。
3. 保留对话页预连接。补足采集状态与首帧诊断，验证短暂等待中的语音、静音和重开会话。

Chrome 在麦克风关闭时即观察到 Gateway 向 Sophon Live 发送 `session.start`。用户开启麦克风后，浏览器在采集可用时发送 `input.unmute`。旧 Web 客户端可能在 `voice.ready` 前发送 PCM，Gateway 的 30 块队列在 48 kHz、128 个采样点的 AudioWorklet 回调下只能保留约 80 ms，协商 24 kHz 的会话还可能先按默认 16 kHz 转采样。浏览器现为正在建立的语音连接暂存最近最多 750 ms 的采集数据，并在 `voice.ready` 后按实际采样率转发。切换连接和关闭采集会丢弃该缓冲。

对话气泡使用 `voice.ready` 携带的实际角色名称。Chrome 验证 Live 默认署名「闹闹」、保存设置后活动会话的署名，以及新 Live 和 Realtime 会话的署名「小兴」。将 Sophon Live 的 `session.started` 延迟到合成语音结束约 180 ms 后，旧版本未达到收到 150 ms 有声 PCM 的门槛，修复后受控 Sophon 在协商的 24 kHz 下收到早期语音。测试同时验证等候时的连接提示、静音清理及重新开启。

`voice.input.unmuted` 记录采集启用事件到达 Gateway 时的上游状态。结合已有的 `realtime.connected` 与播放回执，可以按会话关联 `voice.input.first_pcm`、`voice.input.first_voice` 和 `voice.output.first_non_silent`，定位就绪后首帧与有声输出之间的间隔。新事件仅记录关联标识、观测时刻、采样率与活动状态。

本地 Node 22.22.2 测试通过 24/24，Chrome 通过 3/3，Web 生产构建和源码归档补丁检查通过。

已有线上用例 `CONTENT-001-02` 在输入开始前 495 ms 已收到 `voice.ready`，有用户转写，测试截止时未收到助手音频。此次本地修复覆盖冷启动期间的采集数据流失，具体线上长静音仍待目标环境与 iPhone 真机复测。 [线上 Live 基线](../voice-evaluation/baselines/2026-12-04-live.md)

## Live 播报截断排查与修复（2026-12-04）

南京介绍和股市查询均报告字幕多于实际播报。南京日志中同一个响应 ID 的客户端播放回执相隔约 2.31 秒。`response.done` 属于 Gateway 创建的播放段，随后 `voice.output.wait_elapsed` 对应另一个输入轮次。Sophon Live 使用原生委派事件，`hasFunctionCall=false` 只表示该播放段没有 Realtime 函数事件。[Sophon Live 协议](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/README.md#protocol-coverage)

1. 核对 Sophon 的原生 PCM、Gateway 分段与浏览器播放队列。通过受控 Live 帧复现低振幅尾段丢失。
2. 按 Live 连续 PCM 协议使用零值补帧划分闲置区间。语音能量阈值继续用于输入端与监控判定，播放传输保留非零 PCM。
3. 用真实本地 Gateway 和 Chrome 验证直接回答、委派回传、真正静音及取消路径。记录每段音频时长与结束原因，便于与线上日志对照。

旧 Gateway 在字幕完整的受控场景中只转发了 8 帧低振幅尾音中的 1 帧。修复后 8 帧按原字节顺序转发，并在其后真实零值补帧达到 300 ms 时结束该段。Chrome 的 Web Audio 输出采样确认直接回答和模拟 Tavily 检索回传均渲染了低振幅尾音。显式取消仍丢弃旧 PCM，等待零值补帧后才接受新一段。[固定 Sophon 上游补帧实现](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py#L493-L523)

运维日志的 `voice.output.segment_closed` 包含段结束原因、转发帧数、PCM 时长和低振幅时长。`voice.input.playback_overlap` 记录客户端开始播放后、结束回执前确认的新输入活动，可用于定位声学回授或用户打断。`sophon.delegation.received` 单独记录原生委派。这些记录用于关联音频段、用户输入及工具，保留原有正文记录设置。

当前线上门户连接返回 `client_occupied`，未取得这两次线上响应的原生 PCM。以上根因和修复范围来自受控复现，南京和股市原始场景的复测待部署后进行。本地 Node 测试 24/24、Chrome 测试 2/2、Web 生产构建和源码归档补丁检查通过。

## Live 线上首轮问题修复（2026-12-04）

以 [线上基线](../voice-evaluation/baselines/2026-12-04-live.md) 为输入。主要涉及 Sophon Live 适配、Gateway 话轮关联、公开查询输入核对和 Web 窄屏布局。

1. 将播放段与会话话轮关联，按已关联的 Live 话轮呈现直接字幕。保留独立播放回执、取消、委派结果和真正的新话轮。
2. 按原生事件标识处理重发，改进合法新闻主题核对与终态回传指令。保留外发授权、原文字面核对、新闻时间窗口和失败重试限制。
3. 修正 Web 窄屏顶部与输入区，验证手机宽度、横屏、键盘与桌面。
4. 补足无响应、早播及委派结果接收后的诊断，对仍需部署日志或真机播放确认的缺陷记录验证状态。

| 基线问题 | 实现与本地证据 |
| --- | --- |
| D-01 分气泡与标点 | 保留分段的响应 ID 和播放回执，Web 使用已有 turn ID 与 task ID 呈现同组字幕。受控 Gateway 回归覆盖一轮多段、查询结果分开、新用户话轮和历史去重。 |
| D-02 提示重复 | 按 Sophon 原生输出事件 ID 去重，允许内容相同但事件 ID 不同的帧。受控回归覆盖重发音频和字幕。模型重新生成的重复提示采用单次提示指令，真实播报和字幕差异仍需线上复测。 |
| D-03 天气闭环 | Live 指令要求实时天气委派，后台只报本轮天气证据并保留查询日期与温度单位。QWeather 终态日志增加可关联日期、来源数和错误码。原线上天气是否发生原生委派、是否取得正确返回，仍需重测。 |
| D-04 新闻核对 | 剥离查询中独立的播报要求，再要求主题逐字出现在每份可用的当前输入里。受控测试覆盖「告诉我一条新闻的内容和来源」、不匹配主题、授权与日期过滤。匹配的 commentary ACK 后无后续音频会单独记录，ACK 及候选音频均不能证明用户听到最终结果。 |
| D-05 无应答 | PCM 输入超过现有 12 秒观察窗无输出时记录运维事件，仍标记部分观察。定时器回归验证。无应答的 Sophon 原因待真实 Trace。 |
| D-06 抢话 | 增加等待未完句指令，并记录首个有声包相对上次输入的人声间隔。当前 Live 协议没有提供客户端可配置的原生端点判定，需用原两秒停顿录音复测。[固定 Sophon Live 协议](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/README.md#protocol-coverage) |
| D-07 窄屏 | 调整门户 iframe 视口、窄屏头部与输入区。Chrome 验证 320、390 像素竖屏和 844 × 390 横屏的实际元素边界及输入框可访问名称。 |

此轮使用本地 Gateway、受控 Sophon 与工具。Node 测试 22/22，Chrome 冒烟 1/1，Web 生产构建及原始源码归档补丁检查通过。本机 Node 22.22.1 构建时报告上游要求 22.22.2 的版本警告。生产部署与同源真实录音复跑待进行。

## 新闻时效与失败停止（2026-12-03）

线上 `task_18` 的答复将检索材料称为当天新闻，任务详情没有发布日期。`task_19` 至 `task_21` 各自启动后均报 `PUBLIC_SEARCH_RESTRICTED`。使用同一个公开查询实测 Tavily，默认搜索返回了数月前的结果，指定新闻类型和日期范围后返回了当天的来源。[Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search)

1. 在 Tavily 适配器按新闻时间范围请求并核验发布日期，空结果要明确告知。
2. 在后台工具执行和 Live 委派入口限制失败后的重复调用，记录可关联的拒绝原因和工具结果。
3. 回归公开查询原文、授权和日期边界，以真实 Tavily 和 Sophon Live 验证新闻结果及失败后的停止行为。

Live 复测时，Sophon 将「请查询今天的科技新闻」委派成「今天发布的科技新闻」。增强模型采用后一个说法时会触发原文校验。适配器现在核对两份输入都含有的公开主题「科技新闻」，由本轮原文确定时间范围。拒绝详情由 `backend.tool.restricted` 记录，工具终态和来源发布日期由 `backend.tool.completed` 记录，两条日志可按任务关联。

| 检查 | 结果 |
| --- | --- |
| 新闻日期和来源 | 使用真实 Tavily 搜索。请求启用新闻类型及发布日期过滤，Gateway 按会话时区检查当天发布的结果。实测返回两条 2026-12-03 发布的来源，双方原文均包含实际外发主题。 |
| Live 新闻语音 | 隔离 Gateway 接收合成语音、取得原生委派，增强模型用当日来源生成答复。Sophon 确认结果回传，随后收到非静音播报音频及对应新闻的输出转写。 |
| 失败停止 | 在同样的语音链路注入一次 Tavily HTTP `429`，记录一次工具请求和一条失败任务。失败结果回传后静默观察 11 秒，任务和请求计数保持为 1。受控测试另覆盖同一轮的不同委派 ID 被抑制，用户重新发话后可提交新任务。 |
| 标准验证 | Node 22.22.2 执行 `npm test`，20 项通过。`npm run build` 和 Chrome 的 `npm run test:browser` 通过。 |

上述语音复测使用隔离 Gateway 和真实 Sophon、增强模型。云主机应用本次修复后的部署验证待进行。

## Docker 构建源码归档（2026-12-03）

目标云主机构建在 Qwen 固定提交的 `git fetch` 阶段收到 `GnuTLS recv error (-110)`。Docker 现在使用随仓库交付的源码归档，校验 SHA-256 后在禁用网络的步骤中装配源码和补丁。

| 检查 | 结果 |
| --- | --- |
| 归档来源与完整性 | 677782 字节，356 个文件与上游固定提交的 Git blob 和文件权限一致。阻断 `git fetch` 后装配通过。篡改归档在解包前被拒绝，已生成的源码保持可用。 |
| 原部署命令 | 隔离 Ubuntu 26.04 ARM64、Docker 29.10.1、Compose v5.8.1 中，原 `docker compose --env-file .env build voice-agent` 构建成功。镜像源码标签和 Qwen 标签正确，Gateway 达到 `healthy`，授权状态请求成功，`/c` 返回 `200`。 |
| 应用回归 | 从归档安装锁定依赖后，Web 生产构建和 16 项 Node 测试通过。生产依赖安装报告 1 项 Critical 和 1 项 High 审计告警。 |

目标云主机上的重新构建待验收。

## 部署端口与 `.env`（2026-12-03）

| 阶段 | 验证结果 |
| --- | --- |
| 参数化监听与映射 | Compose v2.39.4 验证了模板默认值、缺少新字段时的回退和自定义端口。Gateway、健康检查和 HTTPS 上游共用 `APP_PORT`。 |
| 核对配置手册 | `.env.example` 的 47 项默认值与手册逐项一致，手册的 Shell 命令通过 `sh -n`。 |
| 容器部署回归 | 隔离 Ubuntu 26.04 ARM64、Docker 29.10.1、Compose v5.8.1 构建通过。默认 `8080→1801`、`8087→1802`、`80→1803` 和自定义 `8081→1811`、`8089→1812`、`8088→1813` 均通过 Gateway 健康检查、HTTPS、WSS 升级和 Pong、HTTP-01 挑战文件与根路径 `404` 检查。只改 `.env` 并重建容器后，角色设置仍可读取，证书重载脚本通过。下线命令移除了全部三个容器。 |
| 应用回归 | Node 测试 16 项、Chrome 冒烟测试 1 项和前端生产构建通过。生产依赖审计报告既有 `cross-spawn` 1 项 Critical、`ws` 1 项 High。 |

容器回归使用测试证书。目标云主机公网端口映射和 Let’s Encrypt 生产签发、续期仍需现场验收。

## 第一阶段功能检查（2026-12-03）

| 检查项 | 代码处理 |
| --- | --- |
| 可选依赖与账号权限 | Live 后台和 Realtime 按同一配置与授权生成工具清单和提示词。无 CueKB 配置或账号授权时省略企业知识工具。 |
| 问答、澄清与角色 | 普通知识可直接回答，实时信息按可用工具查询。增强模型获得当前会话的角色和语言风格。Live 在有同轮转写时同时用其核对公网查询词，无转写时沿用原生委派文本。 |
| 重连和结果回传 | Live 将原生委派去重限定到当前模型连接。Realtime 将已识别的函数结果回执送入上游等待队列，同一调用只记录一次确认。 |

本次按功能检查和优化交付。真实语音用例 **0 条**，构建、运行时回归、ASR 开关、业务接口及最终播报均未在本次变更后验证。前置连通性检查中，公网门户未完成 TLS 握手，历史 Sophon 地址的一次 Live 握手返回 HTTP 429，Realtime 返回 `session.created`。这些观测没有产生音频或阶段时延样本。以下保留既有用例和历史证据。

## 历史实施计划

| 阶段 | 交付与验证 |
| --- | --- |
| P0 | 固定源码，核对 Sophon 两种协议、Gateway 装配和 BackendPort。先试真实服务，留存脱敏证据及阻塞。 |
| P1 | 两个 Provider、Gateway Task 桥接、共享 Realtime 工具入口、Web 会话和角色配置。用原生事件形状回归连接、取消和重复投递。 |
| P2 | ToolLoopAgent、三个业务工具、权限、取消、期限、澄清和有限上下文。运行 BackendPort conformance 和业务接口测试。 |
| P3 | 补齐轮次、关联 ID、结果与播放证据、持久化、运维查询及评估。验证访问控制和缺失样本统计。 |
| P4 | 固定依赖和容器，执行启动和重建检查，保存双模式测试结果，核对发布引用。 |
| 独立云主机部署 | 核对 Compose 的公私网绑定和 HTTP-01 引导顺序，验证 Certbot 续期任务、Nginx 证书重载及活动 WSS 连接，再发布部署配置和命令。 |

## P0 源码基线

- qwen-audio-agent `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`。复用 `gateway-application.mjs`、`realtime-provider-extension.mjs`、`ga-protocol.mjs`、`task-operations.mjs`、`backend-adapter-sdk.mjs` 和原 Web 语音页面。该提交已包含全双工能力和工具结果续答机制。
- sophon-realtime `dda9d97a963e4efb407a6843c75f042c603578a3`。核对 `live/sophon_live/gateway.py` 与 `realtime.py`。Live 的 `delegation.id` 对应 commentary 的 `delegation_id`，`event_id` 对应 `client_event_id`。ACK 仅证实收到命令。Realtime 由 `conversation.item.create(function_call_output)` 和 `response.create` 推进。
- AI SDK `6.0.339`、OpenAI-compatible provider `2.0.96`、Node `22.22.2`。
- 旧 `voice-service-agent` 的 `fbef819` 提供 QWeather v1、Tavily 和 CueKB evidence/2.1 契约。新服务不依赖旧项目运行时。

## P0 首次实机连通性

2026-11-28，从旧项目配置模板定位 Sophon WSS 服务。Live 和 Realtime 路径都在 WebSocket Upgrade 前收到连接重置，HTTPS 探针也未完成 TLS 握手。当时两条路径均收到 0 条协议事件，未发送录音，增强 LLM 地址及模型配置也未就绪。12 月 5 日的隔离 Gateway 已连接真实 Live 并采集音轨、ASR、委派及 ACK，已观测的范围见当前验收状态。实际 32B-4bit 权重和配对的 ASR 开关仍待服务侧确认。 [逐项复验报告](live-retest-2026-12-05.md)

同一地址经宿主 HTTPS 代理重试，两条路径均在 Upgrade 前重置。失败阶段和事件计数由探针输出。该条件无法产生实机事件夹具。

## P1–P3 已执行的检查

| 检查 | 结果 |
| --- | --- |
| `npm test` | 15 项通过。在真实 Qwen Gateway、TaskManager、BackendPort 和 AI SDK 中接入本地协议及 Chat Completions 测试服务。覆盖原生委派/函数调用、采样率、回传、ASR 可选、去重、多轮上下文、明确取消、所有者隔离、签名证据校验与评估。 |
| `npm run test:browser` | 1 项通过。Chrome 以测试音频设备执行 Gateway 登录、采集、会话模式切换、运维详情与评估保存。 |
| 上游相关回归 | 171 项通过。覆盖 Provider Registry、Provider Session、Provider Behavior、Backend Adapter Conformance、原生工具续答、Gateway 握手、访问控制和应用装配。 |
| `npm run build` | 上游 Web 生产构建通过。Vite 报告上游 Zod 注解和大 chunk 警告。 |
| npm 依赖审计 | 生产依赖审计 0 项。完整开发依赖审计报告上游 VitePress、Electron 和 ESLint 相关的 10 项告警，含 1 项 High。容器仅安装生产依赖，Web 构建单独按上游 web workspace 锁安装。 |
| 真实 QWeather | 北京明天预报返回 `ok`、1 个归属来源。 |
| 真实 Tavily | 公共查询返回 `ok`、3 个来源。 |
| 真实 CueKB | 待提供可用于本项目的服务账号、知识库范围及 voice tokenizer。已验证受控 HTTP 契约、签名复核、隔离和未命中。 |
| 真实增强 LLM | 待提供 API 根路径和部署模型。已使用标准 Chat Completions 受控验证直接回答、工具循环、步数耗尽、空答和取消。 |

上游回归命令

```sh
cd .build/qwen
node --test server/test/realtime-provider-registry.test.mjs \
  server/test/realtime-provider-session.test.mjs server/test/realtime-provider-behavior.test.mjs \
  server/test/backend-adapter-conformance.test.mjs server/test/native-tool-continuation.test.mjs \
  server/test/gateway-client-handshake.test.mjs server/test/gateway-access.test.mjs \
  server/test/gateway-application.test.mjs
```

## 功能用例记录

| ID | 能力 | 当前证据 |
| --- | --- | --- |
| F01 | 普通问候，零委派 | `REG-DIRECT` 在隔离矩阵独立听到完整自我介绍，未触发委派 |
| F02 | 闲聊和打断 | 闲聊真实通过。最终按钮完整通过 1/3，语音切题 2/3 |
| F03 | TCP/UDP 复杂问答 | 无工具后台回答受控通过。最终 `REG-ANALYSIS` 漏原生委派，输出偏题 |
| F04 | 全双工架构分析 | 直接推理链路通过，真实模型回答待验收 |
| F05 | 北京明天天气 | 早期真实 QWeather API 查询通过。最近伦敦专项线上未取得可核对的工具任务或高低温播报，隔离缺工具配置 |
| F06 | F7005 技术参数 | CueKB 签名证据与来源投影受控通过，真实资料和语音待验收 |
| F07 | 最新公开语音模型 | 早期真实 Tavily 查询通过。最近两条新闻时窗任务完成，完整事实和来源未播出 |
| F08 | 天空为什么是蓝色 | `MSG-600` 在最终版独立播放中连续 3/3 通过，200 和 1200 ms 有提前回应样本 |
| F09 | 缺少天气地点 | 受控 LLM 无工具追问通过 |
| F10 | 追问后的城市 | 同连接历史装配通过，真实模型完整多轮待验收 |
| F11 | 追问后天 | 同连接上下文及日期适配测试通过，真实模型选择待验收 |
| F12 | 企业知识无命中 | 受控 `not_found` 与无公网回退通过 |
| F13 | 先检索后分析 | SDK 工具结果再推理受控通过，真实分析待验收 |
| F14 | ASR 关闭且 task 完整 | 无转写事件时仍执行和回传，真实服务 ASR 开关待验收 |
| F15 | ASR 关闭且 task 缺失 | 受控澄清通过，真实服务 ASR 开关待验收 |
| F16 | Realtime 查三个工具 | 工具注册、天气原生执行、匹配后续播报事件及零 LLM 请求通过，真实三工具语音待验收 |
| F17 | 原生 ID 重复 | Live 和 Realtime 受控去重通过 |
| F18 | 工具超时、模型不可用 | 受控失败、期限与取消通过 |
| F19 | 普通打断并保留旧查询 | 停播、保留任务和续答受控通过。最终真实切题 2/3，保留旧业务任务后的真实续答待验 |
| F20 | 明确取消及连接结束 | 跨账号取消拒绝、连接结束取消、迟到结果隔离均通过 |
| F21 | 步数耗尽或空答 | 受控未完成/错误通过 |
| F22 | 数据中夹带指令 | 公网程序边界受控通过，真实模型抗提示注入待验收 |
| F23 | 角色与风格 | Chrome 验证角色随新会话生效 |
| F24 | 双模式切换 | Chrome 验证保存时活跃模式保持，新会话切换 |
| F25 | 两个 owner 并发 | 同会话名、同原生 ID 的受控并发及访问隔离通过 |
| F26 | 重启/重建 | 本机状态重开和取消状态保留通过，容器检查见 P4 |
| F27 | 无委派语音 | 受控 PCM 和静音检查通过，`REG-DIRECT` 已取得真实无委派播放 |
| F28 | 运维未授权 | 受控无凭据 401、非管理员 403、其他管理员跨 owner 404 通过，线上非管理员运维权限探测符合预期 |
| F29 | 企业内容外发 | 受控拒绝私有、无授权和无法与输入核对的公网查询 |
| F30 | 后台无工具与工具回答 | 两种 SDK 分支及运维事件受控通过，真实语音待验收 |

## P4 容器和实机复测

在隔离 Linux ARM64 环境执行 Docker 29.10.1 和 Compose v5.8.1 构建及实跑检查。通过 `docker compose config --quiet`、`docker compose build`、`docker compose up -d --wait` 和健康检查。应用 UID 1000，未认证的运维请求返回 401。修改角色后以 `--force-recreate` 创建了新容器，角色配置与对话页面正常，`docker compose down` 正常退出。容器验证使用独立测试配置。

### 独立云主机部署验证

2026-11-29，在隔离 Linux ARM64 环境使用系统级 Docker、Compose、systemd、Certbot 5.10.0 和本地 ACME 测试 CA Pebble 执行以下检查。

| 检查 | 结果 |
| --- | --- |
| Compose 和 HTTP-01 | 默认只启用 Gateway。`https` profile 渲染私网 `80`、`8087` 和宿主 loopback `8080` 三个绑定。空证书目录即可启动 `acme`，私网 `80` 返回预检文件，验证路径之外返回 `404`。 |
| 签发与 HTTPS | Certbot 使用 IP、webroot 和 `shortlived` 从 Pebble 签发证书。证书的 IP SAN、HTTPS 私网路由检查、`Secure` 会话 Cookie 和 Origin 校验通过。 |
| 自动续签与 WSS | systemd timer 启用后列出下一次调度。证书未到续期窗口时保持原证书。通过测试专用短间隔和强制续期，timer 实际触发 Certbot 签出新证书并平滑重载 Nginx。新连接获得新证书，HTTPS 容器 ID 保持一致，既有 WSS 连接仍收到 Pong。 |
| 重载失败后重试 | 续期成功后注入 Nginx 配置错误，`nginx -t` 失败并保留待办。恢复配置后再次执行，Nginx 加载待生效的证书，Certbot 继续使用同一证书文件版本。 |

公网端口映射、Let’s Encrypt 生产签发和续期演练、实际设备的浏览器信任与麦克风验收待在目标云主机执行。 [部署与验收命令](deployment.md)

### Sophon、模型和工具实机复测

容器与证书验收后，使用授权音频和实际依赖配置执行以下探针。

```sh
ffmpeg -i authorized.wav -ac 1 -ar 16000 -f s16le /tmp/sophon-live.pcm
ffmpeg -i authorized.wav -ac 1 -ar 24000 -f s16le /tmp/sophon-realtime.pcm
npm run probe:sophon -- live /tmp/sophon-live.pcm delegation
npm run probe:sophon -- realtime /tmp/sophon-realtime.pcm function
npm run probe:llm
npm run probe:tools -- search_product_knowledge user_operator '{"query":"查询 F7005 技术参数"}'
```

Live PCM 采样率按部署的 `SOPHON_LIVE_PCM_RATE` 生成。Sophon 探针可选第二段 PCM 观察打断，用 `direct` 预期验证闲聊。探针记录事件形状、原生调用和匹配回执的数量、非静音输出，不保存原始音频和转写。最终播报内容需要使用授权音频、实机听音及业务真值核验。Live 的 commentary ACK 只纳入回执统计。缺少可确定的发言时间或结果归属时，运维口径保留缺失值。

### 双模式 A/B

| 组别 | 当前证据 | 配对验收 |
| --- | --- | --- |
| Live，观测到 ASR | 已用 `gpt-live-1` 请求标签跑真实隔离矩阵和专项复测 | 实际权重及对照部署待核验 |
| Live，ASR 关 | 受控无转写场景的原生委派通过 | 真实 ASR 关闭组待测 |
| Realtime | 受控原生工具与 Chrome 模式切换通过，隔离真实语音初查 2/3 通过 | 正式同源配对组待测 |

配对比较计划每组至少 40 条同源授权音频。现有 Live 样本的独立播放和时延证据见逐项报告，配对委派准确率、工具选择和对照延迟分布待测。保存相同的模型版本、时区、服务配置和样本顺序，在页面按样本 ID 标注参数、语音内容和最终完成状态。按模式及 ASR 组分别导出覆盖全部分页的 JSONL。 [逐项复验报告](live-retest-2026-12-05.md)

```sh
npm run evaluate:ab -- /path/to/ab-manifest.json
```

清单示例

```json
{
  "cases": [
    {
      "id": "weather-01",
      "live": {"acceptableBehaviors": ["delegation"], "tools": ["get_weather"]},
      "realtime": {"acceptableBehaviors": ["function_call"], "tools": ["get_weather"]}
    }
  ],
  "runs": [
    {
      "name": "live-asr-on",
      "mode": "live",
      "asr": "on",
      "model": "记录实际模型与量化",
      "configuration": "记录服务版本与测试时区",
      "exports": ["live-asr-on-page-1.jsonl"]
    }
  ]
}
```
