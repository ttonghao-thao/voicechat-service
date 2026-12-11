# VoiceChat 验收状态与证据

基线 `db05a1c`，依据截至 2026-12-11 的既有记录。专项范围为 Live Client Delegation。完整生产准入 **BLOCKED**。下表的通过状态仅覆盖所列版本、场景和证据类型。验收门槛见 [现行规范](production-validation-plan.md)，执行入口见 [PLANS](../PLANS.md)。

## 最后一次记录的部署

| 时点（北京时间） | 生产 VoiceChat 记录 |
| --- | --- |
| 12-10 22:36–22:49 | 历史 SSH 证据：服务器 Git `54fbc52a17d3`，镜像标签修订字段 `unknown`，容器及工作树 6 个受检文件哈希一致。工作树含未同步的 `voice-session.mjs`、`tavily.mjs`。运行配置观察为 Live、16 kHz、模型标签 `Sophon-Realtime-v2-29B-4bit`、`legacy`。 [全记录](archive/acceptance-through-2026-12-11.md#2026-12-10-生产-live-查询复验与修复) |
| 12-10 23:20 / 23:41 | 在原服务器树上增量发布原网页核验、实况确认镜像，分别保留回滚镜像、配置和状态快照。 [原页发布](archive/acceptance-through-2026-12-11.md#2026-12-10-新闻原网页日期核验与-live-部署) · [实况发布](archive/acceptance-through-2026-12-11.md#2026-12-10-live-实况播报确认复验) |
| 12-11 13:10 / 17:51 | 先发布 `54fbc52a17d3-live-882152992ab5`，再发布 `54fbc52a17d3-news-83dcce7a43de`。17:51 镜像 ID 为 `sha256:05cd13cdb275840d578dd2ab0626182c074155d5c27bc202c31c82932a8631f9`，回滚标签 `rollback-live-20261211095105`。五个发布文件与隔离镜像一致，范围外 81 个文件与部署前一致，沿用原状态卷。 [镜像、记录与备份路径](archive/acceptance-through-2026-12-11.md#2026-12-11-live-新闻问法与实况确认复验) |
| 12-11 人物专项结束 | 本地证据 `state/voice-evaluation/2026-12-11-live-progress/production-unchanged.txt` 记录同一 17:51 镜像健康、HTTP 200、运行树与专项前一致；最后的 VoiceChat 人物隔离候选与 Sophon 补丁仍待各自的发布/运行验收。 |

镜像标签中的 Git 前缀仅标识发布基线。当前运行状态、服务器工作树相对 Git 的完整差异、备份留存，以及 Sophon 实际 Gateway/Adapter/Bridge、引擎、ASR 和加载权重指纹待授权核实。公开 Sophon 快照也不代表实际部署。 [版本与补丁](upstream.md#sophon-独立版本与候选补丁)

## 分项判定

| 场景及版本 | 状态 | 已核实范围与限制 |
| --- | --- | --- |
| 12-11 最终隔离 VoiceChat 人物候选 | ISOLATED_PASSED | 原 WAV 两轮 2/2，有真实原页、独立播放轨及确认。回传约 3.44 / 3.10 秒，仍为固定过渡语。候选有 Node 121/121、Chromium 2/2、Docker 构建启动记录。 [A] |
| 12-11 发布后的四项受影响新闻 | PRODUCTION_PASSED | 17:51 镜像下原科技、科技热点、娱乐热点、人物四条 4/4，范围为实际工具和生产浏览器数字音轨与事实。长期晚到、实体外放、真机与全部用例另验。 [B] |
| 12-11 13:10 发布批次的南京、北京实况 | PRODUCTION_PASSED | 三条同源实况 3/3 播一次结果并确认。公司新闻和报价样本仅有可验证能力限制，不能据此认定已取得新闻或价格。 [B] |
| 12-10 原页新闻与三条天气 | PRODUCTION_PASSED | 原页发布批次生产数字播放事实 4/4。两条南京曾出现确认提示；后续确认版另发现「四度出头」误判，12-11 批次已覆盖此类口语取整。 [B、C] |
| 人物晚回包（T03） | FAILED | 实际 Sophon 直连，6.002 秒原始轨完整；6.652 秒和 8.504 秒均 ACK、实质播报 0/2。另有隔离 6.470 秒漏播。北京固定天气即时 2/2，8.5 秒 0/2。正确事实在 Sophon 原始 PCM 中已缺失，生产内部首个失败点待核实。 [A、D] |
| 自然过渡语（T02） | FAILED | 既有真实服务在新闻、天气、分析中用固定过渡语。补丁独立受控覆盖 12 个文本条件、重复委派与闲聊。这些证据尚不能确定新补丁真实 TTS 效果。 [A] |
| Sophon 晚回包候选补丁 | MOCK_PASSED | 固定公开源码应用、编译及受控四个竞态条件有记录。无已部署候选的实际 Adapter、GPU、终态消费和原始轨证据。 [A、D] |
| 时间、连问、旧主题、长回答 | FAILED | 历史 5/5 正确时钟及 ACK、0/5 完整日期播报；另一旧门户有伦敦单次完整结果。历史连问两问顺序 5/5、两答正确 0/5。另有新播放 ID 重播旧主题及知识分析不完整样本。 [E、F] |
| Native Agent Loop 切换 | BLOCKED | 版本固定且代码已实现，受控通过。历史本机真实 2B 核心门禁 8/10，生产增强模型、真实工具与完整语音门禁尚未通过。保持既有 legacy 回滚。 [F] |
| 真实 ASR off、CueKB、设备与运行门禁 | BLOCKED | 有受控权限、ASR 缺事件及浏览器证据。生产 CueKB 授权、实体 iPhone 回归、真机声学、完整工具矩阵和实际 GPU 容量/24 小时稳定性待相应条件。 [E、F、G] |
| 联合诊断（T04） | TODO | 已有单侧 Monitor、日志与离线联合对账，生产曾返回 403；仍缺授权的 Sophon 同轮内部证据和联合监控落地。 [D、E] |

12 月 10 日现场 iPhone 的北京天气为实听 **FAILED**，后台成功且 ACK、候选 PCM 均存在。后续生产自动浏览器样本仅证明各自的数字播放，实体设备同源回归仍待执行。 [现场实听记录](archive/acceptance-through-2026-12-11.md#2026-12-10-iphone-两条查询现场复核)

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
