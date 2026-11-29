# 独立云主机部署

本流程使用 Linux、systemd、Docker Engine 和 Compose 插件。宿主机需要 Git、curl 和 OpenSSL。先按发行版安装 Docker Engine 和 Compose 插件，再从项目目录执行部署命令。 [Docker Engine 安装](https://docs.docker.com/engine/install/)

## 1. 核对云网络并拉取代码

在云平台确认公网 `122.51.233.77` 的 TCP `80` 和 `8087` 映射到私网 `10.0.0.5` 的同端口。确认 `10.0.0.5` 已配置在宿主机网卡上，云安全组与主机防火墙允许对应入站连接，Certbot 可以访问外网 TCP `443`。公网 `80/TCP` 在整个运行期间都用于 HTTP-01 验证。 [HTTP-01 验证规则](https://letsencrypt.org/docs/challenge-types/#http-01-challenge)

```sh
ip -4 -br addr
sudo ss -ltn '( sport = :80 or sport = :8087 )'
sudo systemctl enable --now docker.service
sudo docker version
sudo docker compose version

sudo install -d -m 0755 -o "$(id -un)" /opt/voicechat-service
git clone https://github.com/ttonghao-thao/voicechat-service.git /opt/voicechat-service
cd /opt/voicechat-service
umask 077
test -f .env || cp .env.example .env
chmod 0600 .env
openssl rand -hex 32
openssl rand -hex 32
vi .env
```

## 2. 配置 `.env`

仓库内的 `compose.yaml` 已包含云主机使用的端口、服务和证书挂载。把以下值写入 `.env` 原有的同名字段。`/etc/letsencrypt` 保存 Certbot 账号、证书和续期配置。改变 `WEB_TLS_CERTBOT_DIR` 时，后面的目录初始化和证书检查命令也使用该绝对路径。

```dotenv
COMPOSE_PROFILES=https
VOICECHAT_HTTPS_BIND_IP=10.0.0.5
VOICECHAT_HTTPS_PORT=8087
VOICECHAT_HOST_PORT=8080
APP_ALLOWED_ORIGINS=https://122.51.233.77:8087
WEB_TLS_CERTBOT_DIR=/etc/letsencrypt
WEB_TLS_CERT_NAME=122.51.233.77
```

| 服务 | 端口或运行方式 |
| --- | --- |
| `voice-agent` | 容器内 `0.0.0.0:8080`，宿主 HTTP 调试为 `127.0.0.1:8080`，状态保存到 `voice-state` 卷。Compose 固定容器内的 `APP_HOST`、`APP_PORT` 和 `APP_STATE_DIR`。 |
| `acme` | `10.0.0.5:80`，从 `state/acme-webroot` 只读提供 HTTP-01 验证文件。 |
| `https` | `10.0.0.5:8087`，处理浏览器 HTTPS 和 WSS，再转发给 Gateway。Nginx 只读挂载指定的证书 lineage。 |
| `certbot` | 按需运行的 Certbot 5.10 容器。它写入验证目录和证书目录，续期时沿用签发保存的 webroot 配置。 |

`10.0.0.5` 用于宿主机端口绑定和云平台映射。公网证书的 IP SAN 是 `122.51.233.77`，浏览器直接打开 `https://10.0.0.5:8087` 会遇到名称校验错误。私网用户也从 `https://122.51.233.77:8087` 登录，前提是其网络可以访问该公网 IP。私网链路的独立检查见第 5 步。 [RFC 1918 私网范围](https://www.rfc-editor.org/rfc/rfc1918#section-3) · [CA/Browser Forum 公信证书规则](https://cabforum.org/working-groups/server/baseline-requirements/requirements/)

### 启动必填项

| 字段 | 配置方式 |
| --- | --- |
| `GATEWAY_AUTH_SECRET` | 填第一段随机值，至少 32 个字符。 |
| `GATEWAY_ACCESS_KEYS` | 填 JSON 账号数组，例如 `GATEWAY_ACCESS_KEYS='[{"owner_id":"user_operator","token":"替换为第二段随机值"}]'`。每个账号使用各自的 `user_*` ID 和至少 24 个字符的随机 token。 |
| `SOPHON_LIVE_URL`、`SOPHON_REALTIME_URL` | 填容器可访问的完整 WebSocket 地址，路径分别是 `/v1/live/sessions` 和 `/v1/realtime`。公网链路使用 `wss://`。 |
| `SOPHON_MODEL` | 填 Sophon 实际部署的模型 ID。项目实机验收以目标 32B-4bit 为准。 |
| `LLM_BASE_URL`、`LLM_MODEL` | 填增强模型的 OpenAI-compatible API 根路径及实际模型 ID，例如 `https://llm.example.internal/v1`。 |

### 按部署填写的字段

| 字段 | 配置方式 |
| --- | --- |
| `SOPHON_API_KEY`、`SOPHON_LIVE_API_KEY`、`SOPHON_REALTIME_API_KEY` | 按 Sophon 的鉴权要求填写。协议专用 Key 优先于共用 Key。 |
| `SOPHON_MODE`、`SOPHON_LIVE_PCM_RATE`、`SOPHON_VOICE` | 默认 `live`。Live 采样率按服务端设为 `16000` 或 `24000`，音色可留空。Live ASR 与 Realtime 自带的 back office 开关在 Sophon 服务端管理，Realtime 对照部署关闭自带 back office。 |
| `LLM_API_KEY` | 按增强 LLM API 的鉴权要求填写。 |
| `MONITOR_ADMIN_OWNERS`、`MONITOR_CONTENT_ENABLED`、`MONITOR_RETENTION_DAYS` | 可将助理运维账号按逗号加入列表，ID 必须出现在 `GATEWAY_ACCESS_KEYS`。默认关闭正文持久化，记录保留 30 天。 |
| `QWEATHER_API_BASE_URL`、`QWEATHER_API_KEY`、`QWEATHER_BEARER_TOKEN` | 启用天气时填账号专属 API 地址和 API Key 或 Bearer Token，Bearer Token 优先。 |
| `CUEKB_API_BASE_URL`、`CUEKB_API_KEY`、`CUEKB_OWNER_KB_IDS`、`CUEKB_VOICE_TOKEN_BUDGET` | 启用企业知识检索时填服务地址、服务账号 Key 和按 owner 授权的知识库 UUID 列表，例如 `CUEKB_OWNER_KB_IDS='{"user_operator":["<KB UUID>"]}'`。语音证据默认预算 120 token。 |
| `TAVILY_API_KEY` | 启用公开搜索时填 API Key，然后在角色与模式页面打开公开搜索。 |
| `AGENT_MAX_STEPS`、`AGENT_MAX_TOOL_CALLS`、`AGENT_TIMEOUT_MS`、`TOOL_TIMEOUT_MS` | 可保留模板默认值 `5`、`6`、`30000`、`8000`。 |

内网模型及工具地址也以容器网络可达为准。宿主机上额外运行的服务需要提供容器可访问的地址。

## 3. 启动 ACME 入口并签发证书

在云主机的项目目录执行。此时仅启动 `acme` 容器，首次签发完成后再启动 HTTPS。

```sh
sudo install -d -m 0700 /etc/letsencrypt
sudo install -d -m 0755 state/acme-webroot state/acme-webroot/.well-known \
  state/acme-webroot/.well-known/acme-challenge
sudo docker compose --env-file .env config --quiet
sudo docker compose --env-file .env up -d acme
printf '%s\n' acme-ready | sudo tee state/acme-webroot/.well-known/acme-challenge/voice-check >/dev/null
sudo chmod 0644 state/acme-webroot/.well-known/acme-challenge/voice-check
```

从外网机器确认以下命令返回 `acme-ready`。若失败，先查公网 TCP `80` 的映射、安全组和 `acme` 日志。

```sh
curl -fsS http://122.51.233.77/.well-known/acme-challenge/voice-check
```

回到云主机。将 `ops@example.com` 替换为运维联系邮箱，接受 Let’s Encrypt 使用条款后签发。`--cert-name` 与 `.env` 中的 `WEB_TLS_CERT_NAME` 一致，`--ip-address` 取公网 IP。 [Let’s Encrypt IPv4 签发说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

```sh
sudo unlink state/acme-webroot/.well-known/acme-challenge/voice-check
sudo docker compose --env-file .env run --rm --no-deps certbot --version
sudo docker compose --env-file .env run --rm --no-deps certbot certonly \
  --non-interactive --agree-tos --email ops@example.com \
  --webroot -w /var/www/letsencrypt --preferred-profile shortlived \
  --cert-name 122.51.233.77 --ip-address 122.51.233.77
sudo openssl x509 -in /etc/letsencrypt/live/122.51.233.77/fullchain.pem \
  -noout -issuer -dates -ext subjectAltName
```

## 4. 启动应用并开启自动续签

```sh
sudo env VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose --env-file .env up -d --build --wait
sudo docker compose --env-file .env ps

sudo install -m 0644 deploy/voicechat-cert-renew@.service deploy/voicechat-cert-renew@.timer /etc/systemd/system/
sudo systemctl daemon-reload
renew_timer=$(systemd-escape --path --template='voicechat-cert-renew@.timer' "$(pwd -P)")
sudo systemctl enable --now "$renew_timer"
sudo systemctl start "${renew_timer%.timer}.service"
systemctl list-timers "$renew_timer"
```

Let’s Encrypt 短期 IP 证书有效期为 160 小时。timer 每天检查两次，允许最多一小时随机延迟，开机后补跑停机期间错过的检查。Certbot 成功续期后记录待重载状态，脚本执行 `nginx -t` 和平滑重载。重载失败会保留待办状态，并在下一次检查重试。 [证书有效期](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) · [Certbot 续期钩子](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates) · [Nginx 平滑重载](https://nginx.org/en/docs/control.html)

执行一次续期演练并检查 timer 的日志。

```sh
sudo docker compose --env-file .env run --rm --no-deps certbot renew \
  --cert-name 122.51.233.77 --dry-run --no-random-sleep-on-renew
sudo journalctl -u "${renew_timer%.timer}.service" -n 50 --no-pager
```

## 5. 验证公网和私网访问

在外网设备执行，预期返回 `200`。用浏览器打开 `https://122.51.233.77:8087/c#d.<账号 token>`，确认页面直接通过系统信任库加载，再授权麦克风并开启语音。角色或模式保存后，点击 **新会话** 生效。

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' https://122.51.233.77:8087/c
```

在云主机或可达 `10.0.0.5` 的私网机器执行，预期同样返回 `200`。命令把 TCP 连接发往私网 IP，TLS 仍按 URL 中的公网 IP 校验证书。这可以单独检查私网监听与证书，即使所在私网无法经公网 IP 回到云主机。

```sh
curl --noproxy '*' --connect-to 122.51.233.77:8087:10.0.0.5:8087 \
  -fsS -o /dev/null -w '%{http_code}\n' https://122.51.233.77:8087/c
```

## 运维命令

从项目目录查看日志或重新执行一次续期检查。

```sh
sudo docker compose --env-file .env logs --tail=100 acme https voice-agent
renew_timer=$(systemd-escape --path --template='voicechat-cert-renew@.timer' "$(pwd -P)")
systemctl list-timers "$renew_timer"
sudo systemctl start "${renew_timer%.timer}.service"
sudo journalctl -u "${renew_timer%.timer}.service" -n 50 --no-pager
```

备份 `.env`、`voice-state` 卷及整个 `WEB_TLS_CERTBOT_DIR`。Certbot 的 `live` 目录包含指向 `archive` 的相对链接，恢复时保留目录结构、权限和链接。下线部署时先停用 timer，再停止容器。

```sh
sudo systemctl disable --now "$renew_timer"
sudo docker compose --env-file .env down
```
