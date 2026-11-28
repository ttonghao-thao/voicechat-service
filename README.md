# Sophon Voicechat Service

基于固定版本的 qwen-audio-agent。默认使用 Sophon Live 的 Client Delegation，委派任务由同进程的 Vercel AI SDK `ToolLoopAgent` 处理。Realtime 对照模式由 Sophon 原生选择工具，两个模式共用 QWeather、CueKB 和 Tavily 适配器。

## 启动

```sh
git clone https://github.com/ttonghao-thao/voicechat-service.git
cd voicechat-service
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
vi .env
docker compose config --quiet
VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose build
docker compose up -d
docker compose ps
```

- 用两段随机值分别填 `GATEWAY_AUTH_SECRET` 和 `GATEWAY_ACCESS_KEYS`。每个账号使用独立的 `user_*` ID 和随机 token，例如 `GATEWAY_ACCESS_KEYS='[{"owner_id":"user_operator","token":"替换为随机值"}]'`。将可看本人运维记录的账号列入 `MONITOR_ADMIN_OWNERS`。
- 填写 `SOPHON_LIVE_URL`、`SOPHON_REALTIME_URL`、`SOPHON_MODEL`、`LLM_BASE_URL` 和 `LLM_MODEL`。Sophon URL 使用完整路径，分别为 `/v1/live/sessions` 和 `/v1/realtime`。增强 LLM 地址使用 OpenAI-compatible API 根路径，例如 `https://llm.example.internal/v1`。确认实际 Sophon 部署使用目标 32B-4bit 模型，Realtime 服务关闭 Sophon 自带的 back office。Live ASR 由 Sophon 服务端管理。
- 工具按部署填写。QWeather 使用账号专属 API Host 和 Key 或 Bearer Token。CueKB 使用服务账号 Key，并以 `CUEKB_OWNER_KB_IDS='{"user_operator":["<KB UUID>"]}'` 设置每个账号的可信范围。公开搜索填写 `TAVILY_API_KEY`，在角色与模式页启用公开搜索。原文匹配或授权条件不足时工具会明确拒绝。配置内网服务地址时使用容器可达的域名或 IP。
- 浏览器打开 `http://127.0.0.1:8080/c#d.<账号 token>`，点击 **Connect**，再开启麦克风。角色或模式保存后，在对话页点击 **新会话** 生效。外部访问通过已有 HTTPS 反向代理，保留 Host 和 WebSocket Upgrade。Compose 默认只发布到本机回环地址。

## 运维

```sh
docker compose logs --tail=100 voice-agent
docker compose restart voice-agent
docker compose down
```

容器重建继续使用 `voice-state` 卷。备份前先停止应用，将整个 `/data` 卷和部署配置分别备份。升级前保留旧镜像标签和备份，回滚时用相同 Compose 数据卷启动旧版本。运维页面按账号查看轮次、任务和播放证据，默认关闭正文持久化。公开搜索会校验当前输入原文，企业知识工具出现后，同一语音连接暂停公网搜索。

## 开发验证

```sh
npm run bootstrap
npm run build
npm test
npm run test:browser
npm start
```

使用 Node `22.22.2`、Git 和 npm。浏览器冒烟需要本机安装 Google Chrome。开发启动读取 `.env`，不依赖容器。Docker 健康检查验证本地 Gateway 和配置，真实依赖使用独立探针。

- [实施规格](sophon_qwen_audio_agent_codex_design.md)
- [实施计划、实机探针与验收记录](docs/acceptance.md)
- [固定上游与补丁清单](docs/upstream.md)
