# VoiceChat 独立线上验收

Live Client Delegation 专项使用 `VOICE_EVAL_REQUIRE_LIVE=1`。评估器在输入任何语音前检查授权和当前模式。使用同一输出目录续跑时会保留已完成的用例，之前中断且未写入终态的用例保存到新目录。对环境阻塞的用例重测时使用独立批次。

以 Playwright 打开真实 Gateway 门户。会话凭据只用于浏览器认证。用例串行执行，每个用例使用独立浏览器上下文。脚本使用当前账号的语音模式及工具权限。报告中的语音内容以浏览器播放录音、独立 ASR 和页面证据共同判断。

## 首轮实施与验收范围

| 阶段 | 验收产物 |
| --- | --- |
| 仓库与部署审计 | 核对 Qwen Web、Gateway、Sophon Live、后台工具和运维权限。记录浏览器、模型标签和可读取的构建指纹。 |
| 真实语音闭环 | 合成中文与稳态噪声样本、真实 WSS、送入浏览器采集链路、录制浏览器输出、保存接收音轨和页面截图。 |
| 规则与独立评审 | 记录语音活性和时序。Whisper.cpp 形成独立转录。人工或 Codex 依据用例预期复核结果，写入 `judgments.json`。 |
| 探索与回归 | 本机 Ollama 根据实际播放的独立转录生成同会话后续追问，最多三轮。复测用例与同环境版本对比使用相同输入素材和 ID。 |
| 扩展验收 | 真机声学、多浏览器、双账号、多噪声级别、现场服务端观测、隔离故障和容量分别记录。Realtime 由独立任务验收。 |

## 本机运行

使用 Node 22、已安装的 Chrome、FFmpeg。生成素材时使用 macOS `say` 中文 Tingting 和 Python 3。可用已装好的仓库依赖，或在本目录用 `npm ci --ignore-scripts` 安装固定的 Playwright。

创建权限为 `0600` 的私有文本文件，写入单行已授权门户 Connect 链接。公网使用 HTTPS，本机隔离验收可使用回环 HTTP。将绝对路径放入 `VOICE_EVAL_URL_FILE`。部署、账号能力或浏览器变化时使用新输出目录。生产重试使用新目录保留原始失败。

```sh
export VOICE_EVAL_URL_FILE=/absolute/private/portal.txt
make -C voice-evaluation eval-all OUT=../state/voice-evaluation/baseline
export VOICE_EVAL_WHISPER_MODEL=/absolute/models/ggml-small.bin
make -C voice-evaluation eval-transcribe OUT=../state/voice-evaluation/baseline
node voice-evaluation/report.mjs state/voice-evaluation/baseline
```

`eval-smoke`、`eval-completeness`、`eval-duplex`、`eval-tools`、`eval-ui` 运行对应子集。 `node voice-evaluation/run.mjs <输出目录> <用例ID...>` 可精确选择用例。当前五次重复用例为短问候与三要点完整性。音频目录包含每次实际使用的输入，续跑和对比时可用 `VOICE_EVAL_INPUT_DIR` 直接读取已授权的固定录音。目录名为逻辑用例 ID，文件名为 `input-1.wav`、`input-2.wav` 等。需要独立 ASR 处理浏览器接收分轨时，给 `transcribe.mjs` 添加 `--received`。

`VOICE_EVAL_REQUIRE_LIVE=1 VOICE_EVAL_SCENARIOS=voice-evaluation/live-search-coverage.json` 覆盖指定公司股价、公司新闻、科技热点、娱乐热点、人物和事件。复测使用首轮 WAV 和用例版本。验收核对是否实际出站、原网页日期和最终数字播放。无法验证报价或刊发时间时，检查对应的语音反馈。

专项用例使用 `VOICE_EVAL_SCENARIOS=voice-evaluation/realtime-interaction.json`，包含 200/600/1200 ms 停顿、指定时区、滚动新闻窗口及播放打断。`TIME-30MIN` 在同一个连接中等待 30 分钟，使用专用 Sophon 容量。`INT-STOP` 在 Chrome 观察到非静音后点击「停止播报」，记录同一浏览器时间基准下的清理回执及 Web Audio 播放尾部边界。 `SOPHON_PROBE_TRACE_FILE` 可令 `probe:sophon` 输出一份已替换服务端 ID、只含 PCM 活性数据的线路记录，请使用可公开复现的合成语音输入。

### Live 直连固定结果

使用仅供测试的固定结果和人工标注的事实 JSON 数组。将输入 WAV 转为实际握手采样率的单声道 PCM16。保留原始输出和送达 commentary、ACK 时的 PCM 字节偏移，再独立转录并判定每项事实。探针的内容状态默认为 `INSUFFICIENT_EVIDENCE`，协议烟测单独报告。

```sh
export SOPHON_PROBE_COMMENTARY_FILE=/absolute/private/fixed-commentary.txt
export SOPHON_PROBE_EXPECTED_FACTS_FILE=/absolute/private/fixed-facts.json
export SOPHON_PROBE_TRACE_FILE=/absolute/private/live-trace.json
export SOPHON_PROBE_PCM_FILE=/absolute/private/live-output.pcm
node --env-file=/absolute/private/authorized-live.env scripts/probe-sophon.mjs live /absolute/private/input.pcm delegation
```

比较固定结果的回传时机时，复用同一输入和同一结果，分别使用默认立即回传和 `SOPHON_PROBE_COMMENTARY_DELAY_MS=8500`。延时从首条原生委派开始计算，只回传一次。每次使用新的 trace 和 PCM 路径，核对真实发出时间、对应 ACK 和原始语音中的事实。

Live 委派的 `protocolPassed` 记录协商、完整委派和匹配回执。它和 `nonSilentAfterResult`、`firstVoicedAfterSendMs`、`firstVoicedAfterAckMs` 分开记录。首声时点和事件 trace 使用同一会话的单调时钟。参照 `pcmOffsetAtSend`、`pcmOffsetAtAck` 和逐帧偏移对齐原始音轨。观察回包前后的连续播放，避免把回包前已起声的内容算作结果。结果事实需独立转录并实听，终端退出成功只表示协议和音频观察条件成立。

自主探索使用独立本机模型，向其提供用户已说的话与独立 ASR 的播放结果，评审预期留在用例清单。下列示例要求本机 Ollama 已监听且模型已存在。

```sh
export VOICE_EVAL_OLLAMA_URL=http://127.0.0.1:11434
export VOICE_EVAL_OLLAMA_MODEL=qwen3.5:2b
make -C voice-evaluation eval-explore OUT=../state/voice-evaluation/baseline
```

将经人工或独立评审核对过的用例结论写入输出目录里的 `judgments.json`。键 `cases` 按运行 ID 定位，包含 `state`、`reason`、`findings`。可再提供 `defects`、`coverage` 和 `notes`。报告保留设备采集的原始自动状态，只有明确评审才覆盖最终状态。版本对比先生成两次报告，再执行 `node voice-evaluation/report.mjs <本次目录> <上次目录>`。比较前核对用例版本、输入录音、浏览器、模式与部署配置。无独立转录的语义用例保持待核对。

## 容器入口

独立 Compose 工程安装锁定的 Playwright 和无头 Chromium，以只读方式挂载输入录音和 URL 秘密。预生成录音的目录结构见上。将运行结果写到独立目录，转录和评审在宿主运行。容器运行需在装有 Docker 的环境验证。

```sh
export VOICE_EVAL_URL_FILE=/absolute/private/portal.txt
export VOICE_EVAL_FIXTURES=/absolute/fixtures
export VOICE_EVAL_RESULTS=/absolute/results
docker compose -f voice-evaluation/compose.yaml run --rm --build evaluation /results BASIC-001
```

## 证据和判定

| 点位 | 数据 |
| --- | --- |
| T1 | 实际送入浏览器的 WAV、排程起止与场景。Browser 假设备先完成 getUserMedia 权限流程，再由 Web Audio 送入原采集链路。 |
| T2 | Gateway 处理前后音频需服务端支持。浏览器出站仅记录网关输入帧元数据。 |
| T3、T4 | 浏览器能收到的流式模型文本、响应 ID、公开任务事件。原生上游事件、Router 实参、工具响应和服务端回执依赖已有授权观测。 |
| T5 | 浏览器接收的音频按 responseId 归档。 |
| T6 | 页面真实 Web Audio 播放调度后，在 destination 入口旁路采样，保留静音、间隙和停止。首音频以采样块估计，块长随浏览器采样率变化。外放、操作系统输出和声学链路需设备验收。 |
| T7 | DOM 消息、事件、浏览器错误、移动布局与截图。 |

用例和报告保存在被 Git 忽略的 `state/`。报告记录工具状态及实质播放，时延首包使用客户端时钟，首音频分布保留提前、缺失和样本数。样本量、真实设备、隔离故障和容量遵循 [现行验收规范](../docs/production-validation-plan.md)。

## 授权会话联合诊断

用专用测试 owner，管理员通过现有 `MONITOR_ADMIN_OWNERS` 授权运维访问，部署需启用 `MONITOR_DIAGNOSTICS_ENABLED=true`。常规正文记录可维持 `MONITOR_CONTENT_ENABLED=false`。设置 `VOICE_EVAL_DIAGNOSTICS=1` 后，运行器在麦克风就绪且注入语音前按当前 Web `sessionId` 开启采集。采集最长五分钟、每会话 8 MiB，结束后请求关闭。达到限额或分页截断会记录在报告中。正文、Tavily 响应与 PCM 只写入受现有访问权限和保留策略约束的 Monitor。常规 INFO/DEBUG 只保留关联 ID、计数或时延。导出的文件应保留在私有证据目录。

```sh
export VOICE_EVAL_URL_FILE=/absolute/private/portal.txt
export VOICE_EVAL_INPUT_DIR=/absolute/authorized/same-inputs
export VOICE_EVAL_WHISPER_MODEL=/absolute/models/ggml-small.bin
export VOICE_EVAL_DIAGNOSTICS=1
export VOICE_EVAL_SCENARIOS=voice-evaluation/realtime-interaction.json
node voice-evaluation/run.mjs state/voice-evaluation/chrome TIME-NEWS-DAYS W01 REG-ANALYSIS
VOICE_EVAL_BROWSER=webkit node voice-evaluation/run.mjs state/voice-evaluation/webkit TIME-NEWS-DAYS W01 REG-ANALYSIS
```

运行器生成 `report.json` 和 `report.html`。提供 Whisper 模型时会独立转录浏览器播放、浏览器接收和 Sophon Live 原始音轨。每段保留播放队列回执、Web Audio 排程、实际混音活性、静音间隔和清队列位置。原始 PCM 的实际到达时序见 `native-*-timeline.json`，其中含帧字节数、相对就绪时间与转发状态。报告按 `responseId` 比对已转发原始 PCM 和浏览器所收字节的 SHA-256。桌面 WebKit 用移动视口模拟页面尺寸，物理 iPhone、耳机和扬声器需实机证据。

达到用例的观察截止时间时，如果该轮还有任务正在执行或浏览器仍在排空已收到的语音，运行器继续采集最多 30 秒。报告单独记录超过原截止的时长和采集上限。未出现后续语音或达到采集上限的结果仍需按证据复核。

同源复验时，把原 `case.json` 与 `input-*.wav` 一并放入输入场景目录，运行器会核对场景 ID 和问题版本。每条测试输入还会记录 WAV 的 SHA-256。只有 WAV 的输入保留 `wav_only` 标记，场景版本需要另行核对。

有权读取 Sophon 服务端日志时，将同用例的脱敏事件写入 `sophon.jsonl`。每行携带 `nativeSessionId`、`delegationId`、`callId`、`stage`、`type` 和 `at`。`thinker` 的 `done` 事件记录完整 `text` 与 `finishReason`。报告只关联原生会话 ID 和委派 ID 均匹配的记录。通过 `judgments.json` 记录独立复核的 `completeness`、`facts`、`faultModule` 以及按 `turnId` 索引的 `chainComparisons`，再运行 `report.mjs` 更新。 [Sophon 日志点位](../docs/archive/sophon-live-delivery-remediation.md)
