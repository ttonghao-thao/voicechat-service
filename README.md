# Sophon Voicechat Service

基于固定版本的 qwen-audio-agent，默认使用 Sophon Live Client Delegation。配置增强模型时，同进程的 Vercel AI SDK 处理知识分析、条件澄清和工具查询。明确的当前时间委派直接读取服务端时钟。QWeather、Tavily 和 CueKB 按配置和账号权限开放。增强模型可空配以运行自主语音。默认后台执行方式为结构化查询计划，原生 `ToolLoopAgent` 的生产切换需要真实增强模型验收。 [V2 Live 验证规范](docs/production-validation-plan.md)

## 云主机部署

独立云主机通过 Docker Compose 运行 Gateway、ACME 验证入口和 HTTPS/WSS 入口。公网访问地址为 `https://122.51.233.77:8087/c`，云主机在私网 `10.0.0.5` 绑定端口。部署使用 Let’s Encrypt 公信 IP 证书，由宿主 systemd 定时调用 Certbot 容器续签，再平滑重载 Nginx。浏览器使用系统信任库。

- [从空主机部署、签发及自动续签](docs/deployment.md)
- [端口调整](docs/deployment.md#修改端口)与 [`.env` 字段说明](docs/deployment.md#env-字段说明)
- [已有部署升级与回滚](docs/deployment.md#后续版本升级)

## 本机 HTTP 调试

从 `.env.example` 复制 `.env` 并填写启动必填项。将 `COMPOSE_PROFILES` 留空，运行 `docker compose --env-file .env up -d --build --wait`，打开 `http://127.0.0.1:8080/c#d.<账号 token>`。宿主调试端口由 `VOICECHAT_HOST_PORT` 配置，容器监听由 `APP_PORT` 配置，默认 `1801`。 [启动必填项](docs/deployment.md#启动必填项)

## 本机运维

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
node --disable-warning=ExperimentalWarning --test --test-skip-pattern='^(?:[Rr]ealtime |A/B evaluation)' test/*.test.mjs
npm run test:browser
npm start
```

使用 Node `22.22.2`、Git 和 npm。浏览器冒烟需要本机安装 Google Chrome。开发启动读取 `.env`，不依赖容器。Docker 健康检查验证本地 Gateway 和配置，真实依赖使用独立探针。

- [当前架构与总体方案](sophon_qwen_audio_agent_codex_design.md)
- [逐项 Live 复验报告](docs/live-retest-2026-12-05.md)
- [当前验收与待验清单](docs/acceptance.md)
- [固定上游与补丁清单](docs/upstream.md)
