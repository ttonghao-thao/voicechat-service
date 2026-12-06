# 实施计划与验收

## 当前验收状态

2026-12-05，修复提交 `a596d62`。Node 46/46、固定 qwen 上游 171/171、Chrome 5/5、Web 生产构建和 `git diff --check` 通过。修复过程中的完整隔离矩阵为 14 项，4 通过、5 失败、2 证据不足、3 工具配置阻塞。最终候选另有 9 项串行确认和 6 项定向补测。现有线上门户单独取证，Gateway 镜像与 Sophon 实际构建未核实。生产验收尚未通过。 [逐项复验报告](live-retest-2026-12-05.md) · [专项整改](realtime-interaction-remediation.md)

## 待验收与顺序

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
| Realtime | 受控原生工具与 Chrome 模式切换通过 | 同源真实语音组待测 |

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
