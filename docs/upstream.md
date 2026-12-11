# 固定上游与补丁

- **qwen-audio-agent** 使用 Git 提交 `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`，对应源码版本 2.1.0。该提交包含 `concurrentVoicePlayback`、`pacedOutputAudio` 和 `toolOutputsBeforeResponse`。开发环境从 Git 取完整提交。Docker 从仓库内的源码归档装配 Gateway 和 Web，使用同一份上游 `package-lock.json` 构建。运行镜像包含上游许可证、NOTICE 和第三方许可信息。 [固定源码](https://github.com/QwenAudio/qwen-audio-agent/tree/e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5)
- **Sophon V2 Live** 的公开源码参考模型包 `fcb44b637ba4b5be839af89ba353efdbf3759879`。上游服务和权重独立部署，实际版本由验收环境确认。 [V2 Live Gateway](https://huggingface.co/adventists-ai/Sophon-Realtime-v2-29B-4bit/blob/fcb44b637ba4b5be839af89ba353efdbf3759879/live/sophon_live_v2/gateway.py) · [历史协议源码](https://github.com/adventists-ai/sophon-realtime/tree/dda9d97a963e4efb407a6843c75f042c603578a3/live)
- **AI SDK** `ai@6.0.339`，`@ai-sdk/openai-compatible@2.0.96`，`zod@4.6.6`，依赖由 npm lock 固定。 [ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent) · [OpenAI-compatible provider](https://ai-sdk.dev/providers/openai-compatible-providers)
- **业务接口** CueKB `30970e9` 的 `cuekb.evidence/2.1` 和旧语音项目 `fbef819` 的消费约束。QWeather 使用 v1 实况/预报和 GeoAPI，Tavily 使用 Search API。 [QWeather GeoAPI](https://dev.qweather.com/en/docs/api/geoapi/city-lookup/) · [QWeather 预报](https://dev.qweather.com/en/docs/api/weather/weather-daily-forecast/) · [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search)

## Docker 源码归档

`vendor/qwen-audio-agent-source.tar.gz` 是从固定提交导出的原始构建输入。构建镜像时，`scripts/upstream.mjs --bundled` 校验 SHA-256，在禁用网络的步骤中解包并应用 `patches/qwen-host.patch`。归档包含工作区清单、锁文件和许可证。 [Git archive](https://git-scm.com/docs/git-archive)

更新上游时，从项目根目录用已取得的官方提交重新生成归档。以下命令读取 `.build/qwen` 的 `HEAD`，应先确认它是选定的上游提交。

```sh
upstream_commit=$(git -C .build/qwen rev-parse HEAD)
git -C .build/qwen -c tar.tar.gz.command='gzip -n -9' archive --format=tar.gz \
  --output="$PWD/vendor/qwen-audio-agent-source.tar.gz" "$upstream_commit" \
  .npmrc LICENSE NOTICE THIRD_PARTY_NOTICES.md package.json package-lock.json \
  cli/package.json desktop/package.json mobile/package.json server/package.json tui/package.json \
  scripts/prepare-build.mjs config server/src shared web/index.html web/package.json web/src web/vite.config.js
gzip -dc vendor/qwen-audio-agent-source.tar.gz | git get-tar-commit-id
openssl dgst -sha256 vendor/qwen-audio-agent-source.tar.gz
```

同步更新 `scripts/upstream.mjs` 的提交和归档摘要、Dockerfile 的上游版本标签及本文的版本记录。检查归档文件与提交一致，再验证原部署命令的构建和容器启动。

当前工作区的忽略目录 `.build/qwen` 是装配副本。其 `.voicechat-source` 记录的提交、补丁和归档摘要与仓库版本及文件一致。历史隔离 worktree `c4fbe5e` 单独保留在原验收目录。

## 装配补丁

[补丁](../patches/qwen-host.patch)保留普通 Qwen 宿主的默认行为。Voicechat 使用以下注入点。

- `gateway-application` 与 `gateway-http-routes` 接收宿主路由和语音连接生命周期扩展。认证从 upstream Gateway Access 取得身份。产品选项要求回环访问也出示凭据。
- `realtime-session-runtime` 在新语音连接启动时读取服务器保存的角色和模式，观察真实 provider 事件和浏览器播放回执。Live Web 按连接代次和逻辑消息快照显示。上游物理 response ID 仍用于播放生命周期，恢复记录使用逻辑消息 ID。
- `task-operations` 允许宿主以既有 Task 入口提交 canonical instruction，安排静默任务并沿用上游生命周期和取消。Live commentary 独立绑定原生 delegation ID，使用当前连接回传一次。
- Realtime 复用公开导出的 GA 协议和上游原生工具执行路径。宿主观察已经写入 socket 的结果与续答请求，绑定相关回执和播放证据。
- SQLite 保存角色设置、运维事件与评估。TaskStore 和上游 Journal 保留任务状态元数据。对话正文驻留在当前 Gateway 进程，监控正文采用独立开关和有界脱敏。

升级上游时核对 Provider、Gateway Access、TaskOperations 和 BackendPort 真实签名，检查补丁并运行验收记录中的测试。

V2 专项继续使用上面固定的补丁。归档校验和补丁应用已通过。Chrome 验证了协商采样率、首帧缓冲、低振幅尾音、按响应 ID 清队列及稳定逻辑消息。公开 V2 Live 仍发送空闲零 PCM 且不提供稳定的语义响应 ID，保留本地分段、停止后的音频隔离、字幕偏移和回声过滤。删除其中任何一项需要目标 V2 的同源前后证据。 [本轮验收记录](archive/acceptance-through-2026-12-11.md#2026-12-10-sophon-v2-live-委派专项)

## Sophon 独立版本与候选补丁

| 对象 | 版本、依据及状态 |
| --- | --- |
| Live 生产接入配置 | 2026-12-10 只读记录为 WSS Live Client Delegation、16 kHz、模型标签 `Sophon-Realtime-v2-29B-4bit`。标签和握手不能识别实际权重、进程源码、Adapter 或引擎版本。详见 [生产版本](acceptance.md#最后一次记录的部署)。 |
| V2 公开源码快照 | `fcb44b637ba4b5be839af89ba353efdbf3759879`。Live 入口 `live/sophon_live_v2/gateway.py` SHA-256 为 `db4814398486ed1c0e2b3d83124da97846ccbad024d6b4869f2b87e1e6471a23`；推理入口 `gateway.py` 为 `c9477ab231f7ce745d1006bed637d2dc1627e922ebc8f50355ea2091a5031247`。 |
| 历史 Sophon v1.6.3 | 源码参考 `f0fe89c52f7112e4b7779c75d9713c31ab82b354`。12 月 7–8 日的独立服务证据按当时批次保留。 [历史协议与缺陷记录](archive/sophon-live-delivery-remediation.md) |
| Sophon 候选 | [sophon-v2-live-result.patch](../patches/sophon-v2-live-result.patch) 已在 `db05a1c` 入库。包含内部自然过渡语、空进度计时保护和合并窗重复块去重。固定公开源码应用、编译和受控验证已有记录，真实 Sophon 验收 **BLOCKED**。VoiceChat 的构建只应用 Qwen 补丁。 |

应用 Sophon 补丁前需经授权核对实际两个文件指纹、启动进程、实际 Adapter/引擎、配置及权重，再在隔离实例验证。补丁版 `SOPHON_LIVE_IDLE_UPDATE=0` 关闭空进度，未补丁版本会将 `0` 当作立即触发。该值属于 Sophon 服务侧。T02、T03 分别验收，保留原公开 Live 事件格式及一次终态语义。 [历史时序与补丁证据](archive/sophon-live-delivery-remediation.md#人物新闻的-ack-后漏播与过渡语)

历史 12 月 10 日实际运行的服务器工作树包含未同步的 `integration/voice-session.mjs`、`integration/tools/tavily.mjs`。其后在服务器基线上增量发布并留有范围外文件哈希、独立备份与回滚标签。当前服务器差异、备份可用性和运行修订待目标运维只读核实，操作入口见 [升级](deployment.md#后续版本升级)。
