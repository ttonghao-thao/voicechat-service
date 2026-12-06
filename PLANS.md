# VoiceChat 生产验证执行记录

规范见 [生产验证方案](docs/production-validation-plan.md)。历史结果见 [验收记录](docs/acceptance.md) 和 [2026-12-05 Live 复验](docs/live-retest-2026-12-05.md)。

启动于 2026-12-06，Asia/Shanghai。整改分支为 `codex/voicechat-production-validation`。起点 `c5d36eba812827ae7bedc105a184dadadea54342` 已与 GitHub `main` 比对。部署授权范围是正常使用已提供的门户和只读核对。代码、故障注入与候选验证在隔离环境执行。

## 阶段和验收条件

| 阶段 | 验收条件 | 当前状态 |
| --- | --- | --- |
| 1. 版本与真实基线 | 记录可核实的版本和限制，同一语音素材取得浏览器实际播放轨、独立转录及链路证据 | 首批 9 条语音和只读版本核验完成，专项线上批次执行中 |
| 2. 链路诊断与分支 | INFO/DEBUG 受控验证，关联原生委派、后台任务、工具、回执和播放。知识、澄清、工具三条路径有程序级回归 | 日志整改及受控回归通过，分支整改执行中 |
| 3. 时间、天气、公开检索与异常 | T01–T05 覆盖必要条件、时区及查询范围、真实调用、权限、失败反馈、取消和结果安全 | 待实施 |
| 4. 语音、打断与复验 | T06 对照上游与播放轨判定首个失败点。核心修复使用同一录音至少五次真测，并开展完整回归 | 待执行 |
| 5. 性能与运维 | T07–T08 执行可授权的容量、稳定性、安全、回滚和设备验证，保留实际分母和阻塞 | 待执行 |
| 6. 准入 | 以相同环境和版本的真实证据逐项判定，保留全部失败、证据不足和阻塞 | 待判定 |

## 当前执行位置

原版 Node 47/47。线上首批同源语音重放为 2 通过、6 失败、1 证据不足。使用同仓库 Playwright、Chrome 158.0.8127.108 和独立 Whisper.cpp 转录。原始证据在 `state/voice-evaluation/2026-12-06-production-validation/`，目录供本机受控访问。用例原始状态与独立评审分别保存在 `online-baseline/run.json` 和 `online-baseline/judgments.json`。扩充的 T01–T03 及部分 T06 用例在 `online-tools/` 串行运行。

端口使用 TLS 1.3，证书 IP SAN 匹配，门户授权后 Live WSS 能传送双向音频。线上部署的 Web JS/CSS 与本地固定上游构建逐字节 SHA-256 一致。证据在 `online-version.json`。API 和响应头未公开部署修订。测试账号已认证但运维访问返回 403。当前可观察到时钟、天气和 Tavily 启用，CueKB 未授权。Gateway 镜像、Sophon Live Gateway、Adapter、Tool Bridge、Thinker/Talker 权重、GPU 和服务端时钟同步需要平台只读证据。

## 缺陷、提交和复验

| 编号 | 现场证据及首个已知失败点 | 整改和状态 |
| --- | --- | --- |
| V01 | Gateway 初始化硬编码 `level: 'info'`，按旧日志无法贯穿工具到浏览器播放。 | 复用 `QWEN_AUDIO_LOG_LEVEL`，关联任务、HTTP、原生事件和浏览器回执，补 INFO/DEBUG 防泄漏回归。受控 Node 50/50。提交主题 `Correlate voice task and playback diagnostics`。 |
| V02 | 两个真实时钟任务在后台生成正确文本，独立播放轨只有提示。现有账号无法取得 ACK 与原始 Sophon 音轨。历史同路径曾确认 ACK 后上游音轨即缺所需事实。 | 线上失败。需要目标部署同一次的原生事件、原始音轨和 Tool Bridge/Thinker/Talker 关联。 |
| V03 | `MSG-600` 和 `REG-DIRECT` 自动窗口失败，DOM 与独立播放都包含完整回答。评估器将从输入结束前 250 ms 才开始的声音视为候选。 | 采集保留全双工提前输出，后台终态后的音频仍单独观测。语义判断仍需独立评审。 |
| V04 | 线上伦敦预报没有可核验天气任务及播报。三自然日检索播报遗漏事实和来源。复杂知识分析的两个后台任务只生成澄清文案，播放没有 TCP/UDP 比较。 | 保留在线基线，进入意图、工具与音轨分层定位。 |
