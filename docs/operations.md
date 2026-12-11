# VoiceChat 运维与诊断

部署前置条件、配置默认值、升级、恢复和证书操作见 [部署](deployment.md)。以下取证先记录实际运行版本和授权范围。

## 健康、日志和页面

```sh
docker compose --env-file .env ps
docker compose --env-file .env logs --tail=100 voice-agent https acme
voicechat_container=$(docker compose --env-file .env ps -q voice-agent)
docker inspect --format '{{.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{.State.Health.Status}}' "$voicechat_container"
```

- [容器健康探针](../scripts/health.mjs) 检查本地入口。门户 `/api/voicechat/status` 返回当前模式、可用配置和运维权限，配置存在仅代表已配置。管理员健康接口 `/api/voicechat/health` 返回执行模式及被动依赖状态，有实际请求观察才更新。过期回到 `unknown`。实际 WSS、LLM 和工具分别使用已有授权探针，入口见 [验收规范](production-validation-plan.md)。
- Gateway 文件日志默认在容器 `/data/logs/gateway.log`。标准流由 Compose 的 `json-file` 轮转，文件日志也独立轮转，大小和份数复用 `QWEN_AUDIO_LOG_MAX_BYTES`、`QWEN_AUDIO_LOG_MAX_FILES`。用 `voicechat.logging.configured` 核对 `QWEN_AUDIO_LOG_LEVEL`。更改后按部署文档重新创建 Gateway，专项结束恢复 `info`。
- `clock.host_sync_unverified` 要求核对宿主 NTP 及容器时区。发现握手失败先核对 HTTPS/WSS 证书链、时钟、目标端点、采样率和并发错误。 [部署与时钟配置](deployment.md#时间同步和专项升级)
- Monitor 由 `MONITOR_ADMIN_OWNERS` 按当前 owner 授权。轮次列表 `/api/voicechat/turns`、详情 `/api/voicechat/turns/:id`、导出 `/api/voicechat/turns.jsonl`、评审 `/api/voicechat/turns/:id/evaluation` 均使用现有 Gateway 身份且受 owner 隔离。生产曾返回 403，按授权从服务端取同轮日志或由运维授权专用 owner。
- 常规正文默认关闭。独立诊断由 `MONITOR_DIAGNOSTICS_ENABLED` 和 `/api/voicechat/diagnostics/:sessionId` 对授权测试会话临时启停。最长五分钟、单会话存量 8 MiB，有并发与保留限制。关闭开关重启会清除已有专项事件。采集后及时导出到受控目录。 [授权会话取证命令](../voice-evaluation/README.md#授权会话联合诊断)

## 语音事件定位顺序

| 层 | 要关联的数据 |
| --- | --- |
| 浏览器输入与会话 | owner、`sessionId`、连接代次、`turnId`、`messageId`，同源 WAV 哈希、就绪状态和实际模式。 |
| 委派和工具 | 原生会话、`delegationId`、`taskId`、真实工具请求/响应、语义结论与执行终态；增强模型工具调用 ID 单独记录。 |
| 回传 | `sophon.result.sent`、`sophon.result.acknowledged`、`backend.delivery.*`，按同一原生委派和 client event ID；分开看暂停、超期、无 ACK、候选及完成。 |
| 上游内部 | 由 Sophon 运维导出同原生会话和委派对应的 `call_id`、Adapter/Bridge 投递与消费、Thinker 终态、Talker/Decoder 和 PCM 发送。 |
| 浏览器交付 | 同一物理 `responseId` 的转发及收件 PCM 指纹、播放器渲染/清队列回执、数字播放音轨、独立转录及实听。 |

跨机对账记 UTC 和偏移，同一阶段时延用本机单调时钟。从最早发生偏差的层开始查。工具成功但 ACK 后只有过渡语时，先比对 Sophon 原始 PCM 与浏览器接收、播放，再查上游消费。若原始 PCM 含事实但播放缺失，检查 Gateway 转发、采样率、排程、分段和队列。若数字播放已含事实但门户报未确认，查 ACK 偏移、累计字幕和事实匹配。旧话题在新播放 ID 下重现时，向上游核对引擎响应、取消和 PCM 归属。

目前能够做 VoiceChat 单侧诊断和已授权日志离线关联。生产跨主机的统一查询、完整阶段指标、告警、权限与留存协同属于 [T04](../PLANS.md#独立后续任务)。 [历史联合诊断](archive/sophon-live-delivery-remediation.md#联合验收)
