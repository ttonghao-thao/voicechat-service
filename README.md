# VoiceChat Service

VoiceChat 基于固定版本的 qwen-audio-agent Gateway 与 Web，默认接入 Sophon Live Client Delegation。Sophon 负责实时听说与原生委派，VoiceChat 负责会话、权限、后台分析和业务查询，以及结果交付与播放证据。增强模型可以空配以使用自主语音，默认增强执行模式为 `legacy`。

## 本机启动

需要 Node `22.22.2`、npm、Git。先从模板配置启动必填项和本机 Origin。

```sh
cp -n .env.example .env
npm run bootstrap
npm run build
npm start
```

打开本机 Gateway 的 `/c`，使用授权账号建立会话。基础参数见 [部署说明](docs/deployment.md#启动必填项)。本机容器使用 `COMPOSE_PROFILES=` 和 `docker compose --env-file .env up -d --build --wait`，默认回环入口为 `http://127.0.0.1:8080/c`。云主机按 [Docker Compose、HTTPS/WSS 和自动续签流程](docs/deployment.md) 部署。

## 文档

| 查阅目的 | 入口 |
| --- | --- |
| 工程约束和按需阅读 | [AGENTS.md](AGENTS.md) |
| 当前任务和中断恢复 | [PLANS.md](PLANS.md) |
| 模块、协议、话轮及工具 | [现行架构](docs/architecture.md) |
| 运维、日志和故障定位 | [运维说明](docs/operations.md) |
| 固定版本与本地补丁 | [上游依赖](docs/upstream.md) |
| 验收与真实证据 | [验收规范](docs/production-validation-plan.md) · [验收状态](docs/acceptance.md) · [评估器](voice-evaluation/README.md) |
| 旧设计和详细报告 | [历史归档](docs/archive/README.md) |
