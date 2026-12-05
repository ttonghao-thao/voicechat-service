# 固定上游与补丁

- **qwen-audio-agent** 使用 Git 提交 `e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5`，对应源码版本 2.1.0。该提交包含 `concurrentVoicePlayback`、`pacedOutputAudio` 和 `toolOutputsBeforeResponse`。开发环境从 Git 取完整提交。Docker 从仓库内的源码归档装配 Gateway 和 Web，使用同一份上游 `package-lock.json` 构建。运行镜像包含上游许可证、NOTICE 和第三方许可信息。 [固定源码](https://github.com/QwenAudio/qwen-audio-agent/tree/e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5)
- **Sophon-Realtime** 的协议参考提交为 `dda9d97a963e4efb407a6843c75f042c603578a3`。上游模型服务和其权重独立部署。服务侧版本需由真实验收环境提供。 [Live Gateway](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/gateway.py) · [Realtime Gateway](https://github.com/adventists-ai/sophon-realtime/blob/dda9d97a963e4efb407a6843c75f042c603578a3/live/sophon_live/realtime.py)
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

## 装配补丁

[补丁](../patches/qwen-host.patch)保留普通 Qwen 宿主的默认行为。Voicechat 使用以下注入点。

- `gateway-application` 与 `gateway-http-routes` 接收宿主路由和语音连接生命周期扩展。认证从 upstream Gateway Access 取得身份。产品选项要求回环访问也出示凭据。
- `realtime-session-runtime` 在新语音连接启动时读取服务器保存的角色和模式，观察真实 provider 事件和浏览器播放回执。Live Web 按连接代次和逻辑消息快照显示。上游物理 response ID 仍用于播放生命周期，恢复记录使用逻辑消息 ID。
- `task-operations` 允许宿主以既有 Task 入口提交 canonical instruction，安排静默任务并沿用上游生命周期和取消。Live commentary 独立绑定原生 delegation ID，使用当前连接回传一次。
- Realtime 复用公开导出的 GA 协议和上游原生工具执行路径。宿主观察已经写入 socket 的结果与续答请求，绑定相关回执和播放证据。
- SQLite 保存角色设置、运维事件与评估。TaskStore 和上游 Journal 保留任务状态元数据。对话正文驻留在当前 Gateway 进程，监控正文采用独立开关和有界脱敏。

升级上游时核对 Provider、Gateway Access、TaskOperations 和 BackendPort 真实签名，检查补丁并运行验收记录中的测试。
