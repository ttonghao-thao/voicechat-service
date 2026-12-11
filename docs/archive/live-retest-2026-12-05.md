# VoiceChat Live 复验与修复结果

> 历史快照（代码基线 `db05a1c`）。现行规则和状态从 [文档入口](../../README.md) 查阅。

2026-12-05，Asia/Shanghai。生产验收未通过。基线为 `d9a80ef`，复验后的修复提交为 `a596d62`，最终候选差异的 SHA-256 前缀为 `e054ac4fa1e6`。Chrome 为 `158.0.8127.108`。隔离环境使用 `gpt-live-1` 请求标签和 24 kHz PCM，观测到了 ASR 事件。线上 Gateway 镜像和 Sophon 构建未核实。线上与隔离 Web 的 JS 和 CSS SHA-256 一致。

## 逐项实测

| 场景 | 基线 | 修复后 | 实测证据及首个失败点 |
| --- | --- | --- | --- |
| `TIME-NOW` | 真实失败 | 真实失败 | 5 次均有时钟结果和 ACK，0/5 听到时刻。最终采样为北京时间 21:47，ACK 后 13 个非零 PCM 帧全量转发，独立音轨仍只有查询提示。 |
| `TIME-ZONE` | 真实失败 | 真实失败 | 5 次中两次有时钟结果和 ACK，三次漏委派。0/5 播出完整伦敦日期和星期。 |
| `MSG-200` | 真实通过 | 真实失败 | 完整矩阵中保留一条用户问句，却额外出现提前启动后被打断的助手气泡。 |
| `MSG-600` | 真实通过 | 真实通过 3/3 | 同份 WAV 在最终版连续三次保持一组问答，播放均有完整蓝光散射解释。 |
| `MSG-1200` | 真实失败 | 真实失败 | 句中停顿的两段输入归为同一问，完整答复归回同轮。原生音轨仍先播出「好」，DOM 留有额外中断气泡。 |
| `MSG-FAST` | 真实失败 | 真实失败 | 两个问题已按顺序独立成轮。北京可听，第一问的算术结果 15 仍缺失。 |
| `INT-STOP` | 真实失败 | 真实通过 1/3 | 按钮停播 3/3 形成独立新问，旧 ID 在清理回执后均为零帧。Web Audio 采样上界 11、39、39 ms。两次新 ID 又播旧主题。 |
| `INT-VOICE` | 证据不足 | 真实通过 2/3 | 两次在实质朗读时切题，清理后旧 ID 零帧，听到 12。由新输入到浏览器收到推断清理约 540、483 ms。一次缺旧播报前提。 |
| `INT-ACK` | 证据不足 | 证据不足 | 获得短朗读和确认语样本。确认语前已有清理，缺少持续旧播报对照。 |
| `REG-DIRECT` | 真实通过 | 真实通过 | 单句自我介绍可独立核对，无后台委派。最后一次完整矩阵取证。 |
| `REG-ANALYSIS` | 真实失败 | 真实失败 | 增强分析最初曾因录音先结束而取消。修正采集窗口后，最终样本的原生委派漏触发，播放内容与 TCP/UDP 不符。 |
| `TIME-LONDON-WEATHER` | 线上真实失败 | 隔离阻塞 | 现有线上账号可用 QWeather。复验未出现可核对的天气任务及完整高低温播报。隔离环境缺 QWeather 配置。 |
| `TIME-NEWS-24H` | 线上真实失败 | 隔离阻塞 | 现有线上 Tavily 任务完成，播放只有查询提示。隔离关闭公网检索。 |
| `TIME-NEWS-DAYS` | 线上真实失败 | 隔离阻塞 | 现有线上 Tavily 有来源日期，独立播放中日期与来源不完整。隔离关闭公网检索。 |
| `TIME-30MIN` | 历史建链 429 | 阻塞 | 两条短时钟用例均未达到可听门槛，长会话未进入本轮测量。 |

更正首轮 `INT-STOP` 的 WAV 后，基线 11 条有 3 通过、6 失败、2 证据不足。误用朗读版的原始尝试单独保留。后续完整矩阵 14 条有 4 通过、5 失败、2 证据不足、3 工具配置阻塞。最终版另有 9 条三次串行确认和 6 条专项补测。线上三个工具用例和权限探测单列。

## 首个失败点与修复

- 时钟工具、回传和 PCM 转发逐级核对。可匹配的回执后非零 PCM 在 Sophon 原始接收与 Gateway 转发之间没有丢帧，归一化 PCM 与浏览器接收轨逐段逐字节一致。Sophon 原始音轨已缺所需事实，北京样本的字幕显示了正确时刻。固定协议先发 ACK 再处理有已知委派 ID 的 commentary，当前 Live 适配器没有独立的可验证播报入口。 [Sophon 固定参考实现](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py#L236-L247)
- Gateway 按 ASR 批次处理偏移回退，识别独立问句和显式停播后的新输入。现有稳定消息 ID 用于展示迟到转写所确认的问答关联。实现与回归分别在 `integration/voice-session.mjs` 和 `test/gateway.test.mjs`。
- `voice-evaluation/run.mjs` 核验来源场景元数据，缺打断前提时保留证据不足，观察到正在运行的任务时等待终态和后续有声输出。错版输入复用已实测拦截。

受控验证通过 Node 46/46、固定 qwen 上游 171/171、Chrome 5/5、Web 构建和 `git diff --check`。Web 构建保留体积提示。回滚点为 `d9a80ef`。真实 ASR 关闭、Realtime、iPhone Safari、外放回音和部署回滚待验。

## 批次与证据

`state/voice-evaluation/2026-12-05-focused-n4809l/` 为本地证据根目录。报告正文随仓库发布。双轨录音、截图、逐次事件和任务详情沿用本地 runner 输出。

| 批次 | 本地子目录 | 结果 |
| --- | --- | --- |
| 基线和按钮更正 | `isolated-before`、`isolated-before-stop` | 校正后 11 条。错版朗读样本单列 |
| 修复过程 | `isolated-after`、`isolated-task-capture` | 首轮改动与录音等待逻辑的复核 |
| 修复过程中的完整矩阵 | `isolated-final` | 14 项，4 通过、5 失败、2 证据不足、3 阻塞 |
| 最终候选确认 | `isolated-confirmation` | 9 项，6 通过、2 失败、1 证据不足 |
| 最终候选定向补测 | `isolated-verified-focus` | 6 项，5 失败、1 证据不足 |
| 现有线上账号能力、天气和检索 | `production-access`、`production-weather`、`production-search` | 权限检查通过。3 条工具语音失败 |

音轨逐段比对及转发计数在 `time-pcm-comparison.json`，环境和 Web 资源指纹在 `version-evidence.json`，输入校验在 `input-sha256.txt`。各批次的 `report.json` 与 `judgments.json` 保留原始自动判定和复核结论。

## 复现

在仓库根目录使用对应 Gateway 版本、原 WAV 和权限为 `0600` 的私有 Connect 链接文件。

```sh
export VOICE_EVAL_SCENARIOS=voice-evaluation/realtime-interaction.json
export VOICE_EVAL_INPUT_DIR="$PWD/state/voice-evaluation/2026-12-05-focused-n4809l/inputs"
export VOICE_EVAL_URL_FILE=/absolute/private/portal.txt
OUT=$(mktemp -d state/voice-evaluation/live-focus.XXXXXX)
node voice-evaluation/run.mjs "$OUT" TIME-NOW TIME-ZONE MSG-200 MSG-600 MSG-1200 MSG-FAST INT-STOP INT-VOICE INT-ACK REG-DIRECT REG-ANALYSIS
VOICE_EVAL_WHISPER_MODEL=/absolute/models/ggml-small.bin node voice-evaluation/transcribe.mjs "$OUT" --received
node voice-evaluation/report.mjs "$OUT"
```

[专项整改与历史证据](realtime-interaction-remediation.md) · [待验收与顺序](acceptance-through-2026-12-11.md#待验收与顺序)
