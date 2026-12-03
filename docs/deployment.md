# 独立云主机部署

应用需要 Linux 容器环境、Docker Engine 及支持 `up --wait` 的 Compose v2 插件。按宿主发行版安装即可。获取代码和执行命令需要 Git 与常用 Shell 工具。Node、Nginx、Certbot 5.10 已放入镜像。项目签发脚本需支持 `config --environment` 的 Compose（已检查 v2.39.4），并在宿主调用 OpenSSL 进行 IP、证书链及私钥校验，自动续签由 systemd 调度。采用外部证书平台时由该平台调度续签。已在隔离 Ubuntu 26.04 ARM64 上验证此前的容器构建、签发及自动续签链路。 [Docker Engine 安装](https://docs.docker.com/engine/install/) · [验收记录](acceptance.md)

## 1. 获取代码并配置 .env

在云平台确认公网 `122.51.233.77` 的 TCP `80` 和 `8087` 映射到私网 `10.0.0.5` 的同端口。确认 `10.0.0.5` 已配置在宿主机网卡上，云安全组与主机防火墙允许对应入站连接，Certbot 可以访问外网 TCP `443`。使用 HTTP-01 签发与续签时，公网 `80/TCP` 需要持续到达挑战入口。 [HTTP-01 验证规则](https://letsencrypt.org/docs/challenge-types/#http-01-challenge)

```sh
ip -4 -br addr
sudo ss -ltn '( sport = :80 or sport = :8087 )'
sudo docker version
sudo docker compose version

sudo install -d -m 0755 -o "$(id -un)" /opt/voicechat-service
git clone --branch main https://github.com/ttonghao-thao/voicechat-service.git /opt/voicechat-service
cd /opt/voicechat-service
umask 077
test -f .env || cp .env.example .env
chmod 0600 .env
openssl rand -hex 32
openssl rand -hex 32
vi .env
```

### 配置 `.env`

仓库内的 `compose.yaml` 已包含云主机使用的端口、服务和证书挂载。把以下值写入 `.env` 原有的同名字段。`/etc/letsencrypt` 保存 Certbot 账号、证书和续期配置。改变 `WEB_TLS_CERTBOT_DIR` 时，后面的目录初始化和证书检查命令也使用该绝对路径。

```dotenv
COMPOSE_PROFILES=https
VOICECHAT_HTTPS_BIND_IP=10.0.0.5
VOICECHAT_HTTPS_PORT=8087
VOICECHAT_HOST_PORT=8080
APP_ALLOWED_ORIGINS=https://122.51.233.77:8087
WEB_TLS_CERTBOT_DIR=/etc/letsencrypt
WEB_TLS_CERT_NAME=122.51.233.77
WEB_TLS_PUBLIC_IP=122.51.233.77
WEB_TLS_EMAIL=
VOICECHAT_ACME_WEBROOT=
```

| 服务 | 端口或运行方式 |
| --- | --- |
| `voice-agent` | 容器内 `0.0.0.0:8080`，宿主 HTTP 调试为 `127.0.0.1:8080`，状态保存到 `voice-state` 卷。Compose 固定容器内的 `APP_HOST`、`APP_PORT` 和 `APP_STATE_DIR`。 |
| `acme` | 项目管理证书且使用独立 HTTP 入口时，签发脚本启动该服务。它在 `10.0.0.5:80` 提供 `state/acme-webroot` 的验证文件。 |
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

第一阶段部署可省略全部 `CUEKB_*` 字段，Compose 无需启动 CueKB。启用 CueKB 时，只有配置了服务地址、服务凭据且拥有非空知识库授权的账号才会获得企业知识工具。Tavily 需要服务 Key 和该账号在「角色与模式」中启用公网检索。角色、语言风格和公网检索偏好在新语音会话生效。基础知识问答可直接回答，最新公开信息才需要联网核对。

## 2. 生成或复用证书

在独立云主机执行下列命令。脚本读取 `.env`，初始化 HTTP-01 入口及目录，核对公信链、公网 IPv4 SAN、证书与私钥配对，以及剩余有效期是否超过 48 小时。可用时直接复用。需要替换时，Certbot 在指定 lineage 内签发并切换，验证通过后平滑重载正在运行的 Nginx。签发失败可以修复网络或证书配置后重试。建议在 `WEB_TLS_EMAIL` 填写运维邮箱，留空时使用无邮箱的 ACME 注册。 [Let’s Encrypt IPv4 签发说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

```sh
sudo ./deploy/ensure-https-certificate.sh
```

证书目录和 lineage 必须归负责签发的项目或平台管理，避免覆盖其他服务在用的证书。Certbot 在同一 lineage 归档被替换的证书，运行容器继续读取 `live` 中的有效链接。若 lineage 目录损坏导致 Certbot 拒绝更新，先保留原目录以便恢复，改用空的项目专用证书目录或未占用的 `WEB_TLS_CERT_NAME` 重跑。变更 lineage 时保留实际的 `WEB_TLS_PUBLIC_IP`，完成第 4 步后再处理旧目录。

云主机 TCP 80 已有 HTTP 入口时，可以让该入口提供同一个 `/.well-known/acme-challenge/` webroot。配置 `VOICECHAT_ACME_WEBROOT` 为该入口实际读取的宿主机绝对目录，再执行签发命令。如果已有平台负责证书签发和续期，按[同机多个项目的证书](#同机多个项目的证书)配置。

### 同机多个项目的证书

共用与否取决于访问身份和私钥权限。同一公网 IP 的不同端口可以共用覆盖该 IP 的证书。多域名共用时，SAN 需要覆盖各域名。项目间需要隔离私钥时分别签发。多个独立证书也可复用同一个 TCP 80 的挑战入口。HTTPS 端口须各自空闲，或由统一反向代理分流。 [TLS 身份匹配规则](https://datatracker.ietf.org/doc/html/rfc9525#section-6)

如果由已有平台统一管理证书，将 `.env` 中 `WEB_TLS_CERTBOT_DIR` 及 `WEB_TLS_CERT_NAME` 指向 Certbot 布局下的同一 lineage。容器只读挂载对应的 `live/<name>` 和 `archive/<name>`。该模式直接执行第 3 步和第 4 步，统一平台负责签发和续期。从旧部署切换时，先停用项目自己的续期 timer。若项目原来占用宿主 TCP 80，停止旧 `acme` 容器并由新入口接管。以下命令针对已安装项目 timer 的既有部署。

```sh
renew_timer=$(systemd-escape --path --template='voicechat-cert-renew@.timer' "$(pwd -P)")
sudo systemctl disable --now "$renew_timer"
while renew_state=$(systemctl show -p ActiveState --value "${renew_timer%.timer}.service"); do
  case "$renew_state" in inactive|failed) break ;; esac
  sleep 1
done
sudo docker compose --env-file .env --profile acme stop acme
```

在平台的续期成功钩子中调用以下命令，并让其他使用方各自重载服务。

```sh
cd /opt/voicechat-service
sudo docker compose --env-file .env --profile https exec -T https nginx -t &&
sudo docker compose --env-file .env --profile https exec -T https nginx -s reload
```

## 3. 构建镜像

```sh
sudo env VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose --env-file .env build voice-agent
```

## 4. 启动容器并开启自动续签

镜像构建成功后执行。

```sh
sudo docker compose --env-file .env up -d --no-build --wait
sudo docker compose --env-file .env ps
```

项目自管证书时，在同一个项目目录安装并启用 systemd timer。已经启动的 `acme` 容器会继续提供 HTTP-01 服务。

```sh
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

## 后续版本升级

沿用同一个项目目录、Compose 项目名、`voice-state` 数据卷、`.env` 和证书管理方式。以下命令在原部署目录执行。先备份配置、记下当前 Git 版本和运行中的旧镜像，再快进到 GitHub `main`，比较模板后手动补齐现有 `.env`。

```sh
cd /opt/voicechat-service
git status --short --branch
umask 077
backup_dir=$(mktemp -d "$HOME/voicechat-backup.XXXXXXXX")
cp .env "$backup_dir/.env"
git rev-parse HEAD > "$backup_dir/revision"
old_id=$(sudo docker compose --env-file .env ps -q voice-agent)
old_image=$(sudo docker inspect --format '{{.Image}}' "$old_id")
old_tag="rollback-$(date -u +%Y%m%d%H%M%S)"
sudo docker image tag "$old_image" "voicechat-service:$old_tag"
printf '%s\n' "$old_tag" > "$backup_dir/image-tag"
printf '%s\n' "$backup_dir"
git pull --ff-only origin main &&
git diff "$(cat "$backup_dir/revision")" HEAD -- .env.example
```

创建新镜像标签。镜像构建完成后，进入维护窗口，暂停 Gateway 并备份状态卷。备份校验成功后才更新 `.env` 的 `VOICECHAT_IMAGE_TAG` 并启动。公网入口、证书目录和 lineage 沿用现有配置。项目自管且仍使用独立挑战入口时，确认 `acme` 正在运行，必要时执行第 2 步命令。

```sh
(
  set -eu
  revision=$(git rev-parse HEAD)
  release_tag=$(git rev-parse --short=12 HEAD)
  sudo env VOICECHAT_REVISION="$revision" VOICECHAT_IMAGE_TAG="$release_tag" docker compose --env-file .env build voice-agent
  sudo docker compose --env-file .env stop voice-agent
  sudo docker run --rm --volumes-from "$old_id":ro --user 0 --entrypoint tar "$old_image" -C /data -cpf - . > "$backup_dir/voice-state.tar"
  tar -tf "$backup_dir/voice-state.tar"
  if grep -q '^VOICECHAT_IMAGE_TAG=' .env; then
    sed -i "s/^VOICECHAT_IMAGE_TAG=.*/VOICECHAT_IMAGE_TAG=$release_tag/" .env
  else
    printf '\nVOICECHAT_IMAGE_TAG=%s\n' "$release_tag" >> .env
  fi
  sudo docker compose --env-file .env up -d --no-build --wait
)
```

按第 5 步验证客户端 HTTPS 和通话。若启动失败，保留日志、旧镜像和升级前的卷备份。状态格式兼容时，可以恢复备份的 `.env` 并切回旧镜像。

```sh
(
  set -eu
  install -m 0600 "$backup_dir/.env" .env
  sed -i '/^VOICECHAT_IMAGE_TAG=/d' .env
  printf '\nVOICECHAT_IMAGE_TAG=%s\n' "$(cat "$backup_dir/image-tag")" >> .env
  sudo docker compose --env-file .env up -d --no-build --wait
)
```

如果发布包含不兼容的状态格式变化，按该版本的迁移说明从快照恢复到独立数据卷，并先验证旧版能读取。升级验收完成后再清理旧镜像和备份。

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
sudo docker compose --env-file .env --profile acme down
```
