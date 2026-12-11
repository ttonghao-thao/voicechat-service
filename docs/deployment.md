# 独立云主机部署

应用需要 Linux 容器环境、Docker Engine 及支持 `up --wait` 的 Compose v2 插件。按宿主发行版安装即可。获取代码和执行命令需要 Git 与常用 Shell 工具。Node、Nginx、Certbot 5.10 已放入镜像。项目签发脚本需支持 `config --environment` 的 Compose（已检查 v2.39.4），并在宿主调用 OpenSSL 进行 IP、证书链及私钥校验，自动续签由 systemd 调度。采用外部证书平台时由该平台调度续签。已在隔离 Ubuntu 26.04 ARM64 上验证此前的容器构建、签发及自动续签链路。 [Docker Engine 安装](https://docs.docker.com/engine/install/) · [验收记录](acceptance.md)

## 1. 获取代码并配置 `.env`

以下命令以公网 IP `122.51.233.77`、宿主机私网 IP `10.0.0.5` 为例。先确认私网 IP 已配置在宿主机网卡上，云平台将公网 TCP `8087` 和 `80` 分别映射到宿主机的同端口，安全组和防火墙允许这些入站连接。Certbot 需要访问外网 TCP `443`。如果 `ss` 显示 Nginx 已监听 TCP `80`，签发前先按第 2 步配置共享 webroot。

```sh
ip -4 -br addr
sudo ss -ltn '( sport = :80 or sport = :8080 or sport = :8087 )'
sudo docker version
sudo docker compose version

sudo install -d -m 0755 -o "$(id -un)" /opt/voicechat-service
(umask 022; git clone --branch main https://github.com/ttonghao-thao/voicechat-service.git /opt/voicechat-service)
cd /opt/voicechat-service
(umask 077; test -f .env || cp .env.example .env)
chmod 0600 .env
openssl rand -hex 32
openssl rand -hex 32
vi .env
```

### 云主机端口与证书

在 `.env` 里更新同名字段，按实际云主机替换公私网 IP。所有监听和映射端口从 `.env` 读取。

```dotenv
COMPOSE_PROFILES=https
VOICECHAT_HTTPS_BIND_IP=10.0.0.5
APP_PORT=1801
VOICECHAT_HTTPS_CONTAINER_PORT=1802
VOICECHAT_ACME_CONTAINER_PORT=1803
VOICECHAT_HOST_PORT=8080
VOICECHAT_HTTPS_PORT=8087
VOICECHAT_ACME_HOST_PORT=80
APP_ALLOWED_ORIGINS=https://122.51.233.77:8087
WEB_TLS_CERTBOT_DIR=/etc/letsencrypt
WEB_TLS_CERT_NAME=122.51.233.77
WEB_TLS_PUBLIC_IP=122.51.233.77
WEB_TLS_EMAIL=
VOICECHAT_ACME_WEBROOT=
```

| 请求 | 云主机监听 | 容器监听 | 对应 `.env` 字段 |
| --- | --- | --- | --- |
| 公网 HTTPS/WSS | `10.0.0.5:8087` | `https:1802` | `VOICECHAT_HTTPS_PORT` → `VOICECHAT_HTTPS_CONTAINER_PORT` |
| 公网 HTTP-01 验证 | `10.0.0.5:80` | `acme:1803` | `VOICECHAT_ACME_HOST_PORT` → `VOICECHAT_ACME_CONTAINER_PORT` |
| 本机 HTTP 调试 | `127.0.0.1:8080` | `voice-agent:1801` | `VOICECHAT_HOST_PORT` → `APP_PORT` |

容器监听使用 `1800`–`1899`，公网业务入口使用 `8000`–`8099`。HTTPS 容器使用 `APP_PORT` 转发给 Gateway，Gateway 健康检查也使用同一字段。Certbot 按需运行，通过挂载目录写入挑战文件和证书。

Let’s Encrypt 在签发和续期时始终从公网 TCP `80` 发起 HTTP-01 验证。若将 `VOICECHAT_ACME_HOST_PORT` 改为 `8088` 等宿主端口，云平台或现有网关须把公网 `80` 转发到该端口。 [HTTP-01 验证规则](https://letsencrypt.org/docs/challenge-types/#http-01-challenge)

公网证书的 IP SAN 是 `122.51.233.77`，浏览器应使用 `https://122.51.233.77:8087` 验证 TLS 身份。私网访问方式见第 5 步。 [TLS 身份匹配规则](https://datatracker.ietf.org/doc/html/rfc9525#section-6)

### 启动必填项

| 字段 | 配置方式 |
| --- | --- |
| `GATEWAY_AUTH_SECRET` | 填第一段随机值，至少 32 个字符。 |
| `GATEWAY_ACCESS_KEYS` | 填 JSON 账号数组，例如 `GATEWAY_ACCESS_KEYS='[{"owner_id":"user_operator","token":"替换为第二段随机值"}]'`。每个账号使用各自的 `user_*` ID 和至少 24 个字符的随机 token。 |
| `SOPHON_LIVE_URL` | 填容器可访问的完整 `/v1/live/sessions` WebSocket 地址。公网链路使用 `wss://`。 |
| `SOPHON_MODEL` | 填目标 V2 部署接受的模型 ID，实际加载的权重由服务端指纹确认。 |

保持 `SOPHON_MODE=live`，`SOPHON_REALTIME_URL` 可留空。后台完整业务验收必须同时配置 `LLM_BASE_URL` 和 `LLM_MODEL`。自主语音部署可将两个字段及 `LLM_API_KEY` 一并留空。按服务的鉴权要求填入 Sophon 和增强模型的 API Key。QWeather、CueKB、Tavily 和运维管理员按需配置。模型和工具服务地址须从容器网络可达。 [`.env` 字段说明](#env-字段说明)

保存 `.env` 后检查 Compose 配置。

```sh
sudo docker compose --env-file .env config --quiet
```

## 2. 生成或复用证书

TCP `80` 空闲时，留空 `VOICECHAT_ACME_WEBROOT`，直接执行下方的签发命令。宿主机已有 Nginx 时先配置共享 webroot。如果已有平台负责签发和续期，使用该平台管理的证书。 [同机多个项目的证书](#同机多个项目的证书)

### 宿主机 Nginx 已占用 TCP 80

Nginx 监听 `0.0.0.0:80` 时占用所有本机 IPv4 地址的 TCP `80`。如果脚本报 `failed to bind host port ...:80/tcp: address already in use`，让现有 Nginx 提供 HTTP-01 文件，项目仍可通过 Certbot 签发并自动续期。 [HTTP-01 验证规则](https://letsencrypt.org/docs/challenge-types/#http-01-challenge)

用运行中的 Nginx 二进制和对应的 `-c`、`-p` 参数执行 `-T`，找到处理公网 IP 请求的 TCP `80` `server` 块。已配置 IP 名称时使用该 `server_name`，否则查看此监听上的默认站点。若该站点已有 `location /.well-known/acme-challenge/`，使用 `root` 指向的目录。例如 `root /var/www/html;` 对应 `VOICECHAT_ACME_WEBROOT=/var/www/html`。 [Nginx 请求路由](https://nginx.org/en/docs/http/request_processing.html) · [root 指令](https://nginx.org/en/docs/http/ngx_http_core_module.html#root)

如果该站点缺少挑战路径，在它的 `server` 块加入下方配置，webroot 使用 `/var/www/voicechat-acme`。

```nginx
location ^~ /.well-known/acme-challenge/ {
    root /var/www/voicechat-acme;
    default_type text/plain;
    try_files $uri =404;
}
```

首次添加或更新 `location` 后，运行配置检查并平滑重载。由 `nginx.service` 管理的系统 Nginx 可执行以下命令。面板管理的实例使用面板的检查和重载入口。 [Nginx 平滑重载](https://nginx.org/en/docs/control.html)

```sh
sudo nginx -t && sudo systemctl reload nginx
```

在项目 `.env` 中设定选定的共享目录。`COMPOSE_PROFILES=https` 启用业务 HTTPS 入口。容器 HTTPS 的宿主机绑定使用网卡上的私网 IP。以下示例复用 `/var/www/html`。

```dotenv
COMPOSE_PROFILES=https
VOICECHAT_ACME_WEBROOT=/var/www/html
VOICECHAT_HTTPS_BIND_IP=10.0.0.5
```

从项目目录检查 Compose 实际读取的绑定和共享目录。

```sh
sudo docker compose --env-file .env config --environment | grep -E '^(COMPOSE_PROFILES|VOICECHAT_ACME_WEBROOT|VOICECHAT_HTTPS_BIND_IP)='
```

在所选 webroot 下创建预检文件。以下命令使用 `/var/www/html`，新建目录时须与 `.env` 的配置一致。`umask 022` 让新目录可遍历、新文件可读取。

```sh
sudo sh -c 'umask 022; mkdir -p "$1/.well-known/acme-challenge" && set -C && printf "voicechat-acme-ok\n" > "$1/.well-known/acme-challenge/voicechat-probe"' sh /var/www/html
```

先在云主机以公网 IP 作为 `Host` 测试，再从外网测试同一路径。两处均应返回 `200` 和 `voicechat-acme-ok`，再执行签发。

```sh
# 云主机
curl --noproxy '*' --max-time 10 -i -H 'Host: 122.51.233.77' http://10.0.0.5/.well-known/acme-challenge/voicechat-probe
# 外网设备
curl --noproxy '*' --max-time 10 -i http://122.51.233.77/.well-known/acme-challenge/voicechat-probe
```

本机返回重定向或 `404` 时，检查所选站点、`server` 级重写规则、文件路径和 Nginx worker 读取权限。本机正常而外网超时时，检查公网 TCP `80` 映射、安全组和宿主防火墙。

### 执行签发脚本

在独立云主机执行下列命令。脚本读取 `.env`，初始化 HTTP-01 入口及目录，核对公信链、公网 IPv4 SAN、证书与私钥配对，以及剩余有效期是否超过 48 小时。可用时直接复用。需要替换时，Certbot 在指定 lineage 内签发并切换，验证通过后平滑重载正在运行的 Nginx。签发失败可以修复网络或证书配置后重试。建议在 `WEB_TLS_EMAIL` 填写运维邮箱，留空时使用无邮箱的 ACME 注册。 [Let’s Encrypt IPv4 签发说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

```sh
sudo ./deploy/ensure-https-certificate.sh
```

证书目录和 lineage 必须归负责签发的项目或平台管理，避免覆盖其他服务在用的证书。Certbot 在同一 lineage 归档被替换的证书，运行容器继续读取 `live` 中的有效链接。若 lineage 目录损坏导致 Certbot 拒绝更新，先保留原目录以便恢复，改用空的项目专用证书目录或未占用的 `WEB_TLS_CERT_NAME` 重跑。变更 lineage 时保留实际的 `WEB_TLS_PUBLIC_IP`，完成第 4 步后再处理旧目录。

## 3. 构建镜像

构建从仓库内的固定 Qwen 源码归档装配 Gateway 和 Web。若旧版本在 `git fetch` 阶段报 `GnuTLS recv error`，更新到包含 `vendor/qwen-audio-agent-source.tar.gz` 的版本后重新执行下方命令。基础镜像、系统包和 npm 依赖仍使用各自的仓库。 [上游源码归档](upstream.md#docker-源码归档)

```sh
sudo env VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose --env-file .env build voice-agent
```

## 4. 启动容器并开启自动续签

镜像构建成功后执行。

```sh
sudo docker compose --env-file .env up -d --no-build --wait
sudo docker compose --env-file .env ps
```

项目自管证书时，在同一个项目目录安装并启用 systemd timer。续期沿用签发时的 HTTP-01 入口和 webroot。复用宿主 Nginx 时应保留挑战路径的映射。

```sh
sudo install -m 0644 deploy/voicechat-cert-renew@.service deploy/voicechat-cert-renew@.timer /etc/systemd/system/
sudo systemctl daemon-reload
renew_timer=$(systemd-escape --path --template='voicechat-cert-renew@.timer' "$(pwd -P)")
sudo systemctl enable --now "$renew_timer"
sudo systemctl start "${renew_timer%.timer}.service"
systemctl list-timers "$renew_timer"
```

Let’s Encrypt 短期 IP 证书有效期为 160 小时。timer 每天检查两次，允许最多一小时随机延迟，开机后补跑停机期间错过的检查。Certbot 成功续期后记录待重载状态，脚本执行 `nginx -t` 和平滑重载。重载失败会保留待办状态，并在下一次检查重试。 [证书有效期](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) · [Certbot 续期钩子](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates) · [Nginx 平滑重载](https://nginx.org/en/docs/control.html)

项目自管证书时，执行一次续期演练并检查 timer 的日志。演练使用 `.env` 指定的 lineage。

```sh
sudo docker compose --env-file .env run --rm --no-deps --entrypoint /bin/sh certbot -ec \
  'exec certbot renew --cert-name "$WEB_TLS_CERT_NAME" --dry-run --no-random-sleep-on-renew'
sudo journalctl -u "${renew_timer%.timer}.service" -n 50 --no-pager
```

## 5. 验证公网和私网访问

先在项目目录核对 HTTPS 容器的实际发布地址。以下示例应输出 `10.0.0.5:8087`。

```sh
sudo docker compose --env-file .env --profile https port https 1802
```

若输出 `127.0.0.1:8087`，端口只发布在回环地址上。用 `ip -4 -br addr` 确认宿主机私网 IP 后，将 `.env` 中的 `VOICECHAT_HTTPS_BIND_IP` 改为该地址。如果 Gateway 已经健康，可单独重建 HTTPS 容器。 [Docker 端口发布规则](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)

```sh
sudo env -u VOICECHAT_HTTPS_BIND_IP docker compose --env-file .env --profile https up -d --no-build --no-deps --wait https
sudo docker compose --env-file .env --profile https port https 1802
```

然后在云主机或可达 `10.0.0.5` 的私网机器执行，预期返回 `200`。TCP 连接发往私网 IP，TLS 按 URL 中的公网 IP 校验证书。

```sh
curl --noproxy '*' --connect-timeout 5 --max-time 10 --connect-to 122.51.233.77:8087:10.0.0.5:8087 -fsS -o /dev/null -w '%{http_code}\n' https://122.51.233.77:8087/c
```

私网验证通过后，在外网设备执行以下命令，预期同样返回 `200`。外网超时时，检查云平台的 TCP `8087` 映射、安全组和宿主防火墙。

```sh
curl --noproxy '*' --connect-timeout 5 --max-time 10 -fsS -o /dev/null -w '%{http_code}\n' https://122.51.233.77:8087/c
```

用浏览器打开 `https://122.51.233.77:8087/c#d.<账号 token>`，确认页面直接通过系统信任库加载，再授权麦克风并开启语音。角色或模式保存后，点击 **新会话** 生效。

## 修改端口

在 `.env` 中修改对应字段。更换公网 HTTPS 端口时，同时更新云平台映射、安全组和防火墙，并把 `APP_ALLOWED_ORIGINS` 改为实际公网 URL 的 Origin。重建容器后新端口生效。 [端口映射与对应字段](#云主机端口与证书)

```sh
vi .env
sudo docker compose --env-file .env config --quiet
sudo docker compose --env-file .env up -d --no-build --wait
sudo docker compose --env-file .env ps
```

如果部署使用项目独立 ACME 入口，运行以下命令重建该服务，再从公网确认 TCP `80` 可到达新的监听端口。

```sh
sudo docker compose --env-file .env up -d --no-build --wait acme
```

## 同机多个项目的证书

同一公网 IP 的不同端口可以共用覆盖该 IP 的证书。多域名共用时，SAN 需要覆盖各域名。项目间需要隔离私钥时分别签发。多个独立证书也可复用同一个 TCP `80` 的挑战入口。HTTPS 端口须各自空闲，或由统一反向代理分流。 [TLS 身份匹配规则](https://datatracker.ietf.org/doc/html/rfc9525#section-6)

如果由已有平台统一管理证书，将 `.env` 中 `WEB_TLS_CERTBOT_DIR` 及 `WEB_TLS_CERT_NAME` 指向 Certbot 布局下的同一 lineage。容器只读挂载对应的 `live/<name>` 和 `archive/<name>`。该模式直接执行第 3 步和第 4 步中的容器启动命令，由统一平台负责签发和续期。从旧部署切换时，先停用项目自己的续期 timer。若项目原来占用宿主 TCP `80`，停止旧 `acme` 容器并由新入口接管。以下命令针对已安装项目 timer 的既有部署。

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

## 后续版本升级

沿用同一个项目目录、Compose 项目名、`voice-state` 数据卷、`.env` 和证书管理方式。将命令里的 `/opt/voicechat-service` 替换为原部署目录。先备份配置、记下当前 Git 版本和运行中的旧镜像，并核对已批准的发布分支和 SHA。以下命令假设工作树干净且发布分支为 `main`。Live 专项存在基于服务器工作树增量构建的历史镜像，部署前先核对已记录的未同步文件和运行镜像。若工作树有现场改动，单独备份和核对 Git 差异、与镜像的运行文件哈希，再在隔离 checkout 组装候选。保存原有配置及状态卷，待发布授权后切换。 [版本、历史差异与回滚索引](acceptance.md#最后一次记录的部署)

```sh
cd /opt/voicechat-service
git status --short --branch
backup_dir=$(mktemp -d "$HOME/voicechat-backup.XXXXXXXX")
install -m 0600 .env "$backup_dir/.env"
git rev-parse HEAD > "$backup_dir/revision"
old_id=$(sudo docker compose --env-file .env ps -q voice-agent)
old_image=$(sudo docker inspect --format '{{.Image}}' "$old_id")
old_tag="rollback-$(date -u +%Y%m%d%H%M%S)"
sudo docker image tag "$old_image" "voicechat-service:$old_tag"
printf '%s\n' "$old_tag" > "$backup_dir/image-tag"
printf '%s\n' "$backup_dir"
(umask 022; git pull --ff-only origin main) &&
git diff "$(cat "$backup_dir/revision")" HEAD -- .env.example
```

从旧版端口配置升级时，在现有 `.env` 中将 `APP_PORT=8080` 改为 `APP_PORT=1801`。补齐 `VOICECHAT_HTTPS_CONTAINER_PORT=1802`、`VOICECHAT_ACME_CONTAINER_PORT=1803` 和 `VOICECHAT_ACME_HOST_PORT=80`。使用原部署的公网端口、证书路径和凭据。运行 `sudo docker compose --env-file .env config --quiet` 检查后再继续。

创建新镜像标签。镜像构建完成后，进入维护窗口，暂停 Gateway 并备份状态卷。备份校验成功后更新 `.env` 的 `VOICECHAT_IMAGE_TAG` 并启动。

```sh
(
  set -eu
  revision=$(git rev-parse HEAD)
  release_tag=$(git rev-parse --short=12 HEAD)
  sudo env VOICECHAT_REVISION="$revision" VOICECHAT_IMAGE_TAG="$release_tag" docker compose --env-file .env build voice-agent
  sudo docker compose --env-file .env stop voice-agent
  (umask 077; sudo docker run --rm --volumes-from "$old_id":ro --user 0 --entrypoint tar "$old_image" -C /data -cpf - . > "$backup_dir/voice-state.tar")
  tar -tf "$backup_dir/voice-state.tar"
  if grep -q '^VOICECHAT_IMAGE_TAG=' .env; then
    sed -i "s/^VOICECHAT_IMAGE_TAG=.*/VOICECHAT_IMAGE_TAG=$release_tag/" .env
  else
    printf '\nVOICECHAT_IMAGE_TAG=%s\n' "$release_tag" >> .env
  fi
  sudo docker compose --env-file .env up -d --no-build --wait
)
```

项目使用独立 ACME 入口时，接着执行 `sudo docker compose --env-file .env up -d --no-build --wait acme`，应用新的 ACME 监听配置。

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

### V2 Live 候选验证与回滚

先将审核后的候选 SHA 放入独立 checkout，使用独立 Compose 项目名、镜像标签、端口、数据卷和测试账号。在候选 .env 中设置专用 `VOICECHAT_IMAGE_TAG`，例如 `v2-candidate-<短SHA>`。按第 3、4 步构建并启动，检查容器配置、实际镜像 SHA 以及经公信 TLS 到达的候选入口。

```sh
sudo docker compose -p voicechat-v2-candidate --env-file .env config --quiet
sudo env VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose -p voicechat-v2-candidate --env-file .env build voice-agent
sudo docker compose -p voicechat-v2-candidate --env-file .env up -d --no-build --wait
candidate_id=$(sudo docker compose -p voicechat-v2-candidate --env-file .env ps -q voice-agent)
sudo docker inspect --format '{{.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{.State.Health.Status}}' "$candidate_id"
```

账号认证后确认状态为 Live。无增强模型时先验证独立问答，完整业务验收使用配置了实际增强模型和授权工具的候选。复跑同源语音及留出集，核对事实、音轨、工具真值与打断。此版本沿用既有 SQLite 表和 TaskStore 格式。回滚时保留升级前的原 `.env` 与旧镜像配对，旧版启动仍需要其必填依赖。回滚后验证角色数据、Live WSS 和同源关键语音。 [生产验证规范](production-validation-plan.md)

证书续签后从公网核对入口实际提供的指纹。如果容器证书已更新而公网仍提供旧证书，先核对终止 TLS 的容器或前置代理，再用第 4 步的续期日志和重载命令定位。外网验证使用系统信任库。

```sh
openssl s_client -connect 122.51.233.77:8087 -servername 122.51.233.77 </dev/null 2>/dev/null | openssl x509 -noout -dates -fingerprint -sha256
curl --noproxy '*' -fsS --max-time 10 -o /dev/null https://122.51.233.77:8087/c
```
### 镜像源码权限错误

如果 `voice-agent` 日志出现 `EACCES` 读取 `/app/integration/` 或 `/app/scripts/health.mjs`，检查部署目录里的源码权限。Docker 从本地构建上下文保留文件权限，旧镜像可能拷入在 `umask 077` 下创建的源码，导致容器中的 `node` 用户无法读取。新 Dockerfile 在构建时为应用源码和健康检查脚本补足读取权限。修复既有部署时，先执行下面的权限调整与镜像构建，再启动容器。 [Docker COPY 文件元数据](https://docs.docker.com/reference/dockerfile/#copying-from-the-build-context)

```sh
sudo chmod -R a+rX integration
sudo chmod a+r scripts/health.mjs
sudo env VOICECHAT_REVISION="$(git rev-parse HEAD)" docker compose --env-file .env build voice-agent
sudo docker compose --env-file .env up -d --no-build --wait
sudo docker compose --env-file .env ps
```

## 容器与证书运维

从项目目录查看日志或重新执行一次续期检查。应用日志、Monitor、权限和语音证据见 [运维](operations.md)。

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
sudo docker compose --env-file .env --profile https --profile acme down
```

## `.env` 字段说明

「空」表示保留 `KEY=`，必填项须在启动前按实际部署填写。模型和工具 URL 可包含协议、主机、端口和路径，账号和密钥写在独立字段中。JSON 值用单引号包住。 [`.env.example`](../.env.example)

### Compose 与端口

| 字段 | 默认值 | 用途与可配置值 |
| --- | --- | --- |
| `COMPOSE_PROFILES` | 空 | 空值只启动 Gateway。填 `https` 启动 HTTPS/WSS。需要随应用启动独立 HTTP-01 入口时填 `https,acme`。证书脚本按需运行 `certbot`。 |
| `VOICECHAT_HOST_LOCALTIME_FILE` | `/etc/localtime` | Docker 守护进程所在主机上可读的 TZif 文件绝对路径，供各容器只读挂载。留空或省略时使用默认路径。其他路径需指向宿主实际使用的时区文件。 |
| `APP_PORT` | `1801` | Gateway 监听端口，也是 Compose 映射目标、HTTPS 上游和健康检查端口。Compose 部署使用 `1800`–`1899`。直接运行 `npm start` 时可用 `1`–`65535`，`0` 由系统分配临时端口。 |
| `VOICECHAT_HTTPS_CONTAINER_PORT` | `1802` | HTTPS/WSS 容器监听端口，使用 `1800`–`1899`。 |
| `VOICECHAT_ACME_CONTAINER_PORT` | `1803` | ACME 容器监听端口，使用 `1800`–`1899`。 |
| `VOICECHAT_HOST_PORT` | `8080` | Gateway 在宿主机 `127.0.0.1` 上的 HTTP 调试端口，使用空闲的 `8000`–`8099`。 |
| `VOICECHAT_HTTPS_BIND_IP` | `127.0.0.1` | HTTPS 和 ACME 在宿主机上的绑定地址。云部署填网卡绑定的私网 IPv4，`0.0.0.0` 绑定全部 IPv4 接口。 |
| `VOICECHAT_HTTPS_PORT` | `8087` | HTTPS/WSS 在宿主机发布的端口，使用空闲的 `8000`–`8099`。变更时同步更新云平台映射和浏览器 Origin。 |
| `VOICECHAT_ACME_HOST_PORT` | `80` | ACME 在宿主机发布的端口。直连使用 `80`。已有转发时可选空闲端口（如 `8088`），并将公网 `80` 转发到该端口。 |
| `VOICECHAT_IMAGE_TAG` | `local` | 应用镜像标签，可填 Git 短 SHA、发布版本或其他合法 Docker 标签。 |
| `VOICECHAT_REVISION` | `unknown` | 构建时写入镜像标签 `org.opencontainers.image.revision` 的源码版本，发布构建传入 Git commit SHA。 |

### HTTPS 与证书

| 字段 | 默认值 | 用途与可配置值 |
| --- | --- | --- |
| `WEB_TLS_CERTBOT_DIR` | `/etc/letsencrypt` | 存放 Certbot 账号、`live`、`archive` 和 `renewal` 的宿主机绝对路径。使用已有证书时填对应 Certbot 目录。 |
| `WEB_TLS_CERT_NAME` | `voicechat` | Certbot lineage 名，例如 `voicechat` 或 `122.51.233.77`。允许字母、数字、点、下划线和连字符。单独的 `.` 和 `..` 无效。 |
| `WEB_TLS_PUBLIC_IP` | 空 | 项目自管证书的公网 IPv4。空值时从 `WEB_TLS_CERT_NAME` 取 IPv4，非 IPv4 格式的 lineage 须填写此项。平台代管证书可留空。 |
| `WEB_TLS_EMAIL` | 空 | 注册和接收 ACME 通知的运维邮箱，例如 `ops@example.com`。空值使用无邮箱注册。 |
| `VOICECHAT_ACME_WEBROOT` | 空 | 空值使用 `./state/acme-webroot` 和项目独立 ACME 入口。共用现有 HTTP 入口时填写该入口提供挑战文件的已存在宿主机绝对目录。 |

### Gateway 与运维

| 字段 | 默认值 | 用途与可配置值 |
| --- | --- | --- |
| `APP_HOST` | `127.0.0.1` | `npm start` 的监听地址，可填本机 IP 或 `0.0.0.0`。Compose 容器使用 `0.0.0.0`，发布范围由端口绑定控制。 |
| `APP_STATE_DIR` | `./state` | `npm start` 的可写状态目录，支持绝对路径或相对当前目录。Compose 使用 `voice-state` 卷挂载到 `/data`。 |
| `APP_ALLOWED_ORIGINS` | 空 | 额外允许的浏览器 Origin，逗号分隔。支持 HTTPS 和本机 loopback HTTP。填写 scheme、主机和非默认端口，例如 `https://122.51.233.77:8087`。空值使用 Gateway 自身规则。 |
| `GATEWAY_AUTH_SECRET` | 空，必填 | Gateway 签名密钥，至少 32 字符。用 `openssl rand -hex 32` 生成并保存在 `.env`。 |
| `GATEWAY_ACCESS_KEYS` | 空，必填 | 1–100 条账号记录组成的 JSON 数组。`owner_id` 为唯一 `user_` 加 1–123 个字母、数字、点、下划线或连字符。`token` 为 24–256 字符的独立随机值。可选 `label` 最多 80 字符。 |
| `MONITOR_ADMIN_OWNERS` | 空 | 可查询运维信息的 owner ID，逗号分隔，须出现在 `GATEWAY_ACCESS_KEYS` 中。空值表示无运维管理员。 |
| `MONITOR_CONTENT_ENABLED` | `false` | 是否持久化运维记录正文，接受 `true` 或 `false`。 |
| `MONITOR_DIAGNOSTICS_ENABLED` | `false` | 是否允许管理员为其授权测试会话单独开启取证，接受 `true` 或 `false`。采集后立即导出，使用 `false` 重启后删除已有专项诊断记录。详情见 [授权会话联合诊断](../voice-evaluation/README.md#授权会话联合诊断)。 |
| `MONITOR_RETENTION_DAYS` | `30` | 运维记录保留天数，接受 `1`–`365` 的整数。 |
| `QWEN_AUDIO_LOG_LEVEL` | `info` | 生产使用 `info`，专项诊断使用 `debug`。沿用上游日志等级配置。 |
| `QWEN_AUDIO_LOG_MAX_BYTES` | `10485760` | Gateway 文件日志和 Compose 服务标准流共享的单文件轮转阈值，接受 1024–1073741824 字节的整数。 |
| `QWEN_AUDIO_LOG_MAX_FILES` | `5` | 接受 1–100。Gateway 每个日志文件基名保留的历史份数，Docker `json-file` 每个容器保留的总文件数包含当前文件。 |

修改 `QWEN_AUDIO_LOG_LEVEL` 后，Compose 部署需重新创建 Gateway 容器。直接启动的 Gateway 需重启进程。检查 `voicechat.logging.configured` 中的 `logLevel` 确认生效。专项诊断结束后改回 `info` 并按同样方式应用。

```sh
sudo docker compose --env-file .env up -d --no-deps voice-agent
sudo docker compose --env-file .env logs --tail 50 voice-agent
```

INFO 记录语音连接、委派、后台结果、工具状态、commentary 发送和 ACK、播放器回执。DEBUG 补充 Gateway 实际观察到的上游会话标识、参数字段、时间解析、HTTP 状态与耗时。容器默认写入 `/data/logs/gateway.log`，同时输出到标准流。按 `sessionId`、`connectionGeneration`、`turnId`、`taskId` 或 `delegationId` 筛选。查询内容、证据正文及音频只在相应权限和单独取证流程中处理。播放器回执和后续音频是链路观测点，语义交付由独立音轨核验。

Compose 为 Gateway、HTTPS、ACME 和 Certbot 的标准流配置 `json-file` 轮转。修改文件大小或份数后，重新创建相应容器以应用日志配置。 [Docker 日志轮转选项](https://docs.docker.com/engine/logging/drivers/json-file/)

### Sophon

| 字段 | 默认值 | 用途与可配置值 |
| --- | --- | --- |
| `SOPHON_MODE` | `live` | Live 部署新会话统一使用 Live，已有账号的历史模式值保留。历史部署显式设置 `realtime` 时沿用原模式选择。 |
| `SOPHON_LIVE_URL` | 空，必填 | Sophon Live 的 `wss://` 或 `ws://` URL，通常路径为 `/v1/live/sessions`。 |
| `SOPHON_REALTIME_URL` | 空 | 历史模式的 `wss://` 或 `ws://` URL，显式设置 `SOPHON_MODE=realtime` 时必填。 |
| `SOPHON_MODEL` | 空，必填 | Sophon 部署实际接受的模型 ID。 |
| `SOPHON_VOICE` | 空 | 服务端支持的音色 ID，空值使用服务端默认。 |
| `SOPHON_API_KEY` | 空 | Sophon 共用 Key。专用 Key 为空时使用，共用与专用 Key 均为空时发送无鉴权请求。 |
| `SOPHON_LIVE_API_KEY` | 空 | Live 专用 Key，空值使用 `SOPHON_API_KEY`。 |
| `SOPHON_REALTIME_API_KEY` | 空 | Realtime 专用 Key，空值使用 `SOPHON_API_KEY`。 |
| `SOPHON_LIVE_PCM_RATE` | `16000` | Live 双向单声道 PCM16 采样率，按服务端选 `16000` 或 `24000` Hz，须与握手回执一致。 |
| `SOPHON_LIVE_CAPTION_MERGE_MS` | `800` | 常规字幕合并间隔，接受 `120`–`1500` 整数毫秒。尚未完整且无独立轮次证据的句段可继续合并。重启 Gateway 生效。 |
| `SOPHON_LIVE_RESULT_TTL_MS` | `30000` | 待交付结果有效期和发送后观测的绝对上限，接受 `1000`–`120000` 整数毫秒。重启 Gateway 生效。 |
| `SOPHON_LIVE_RESULT_HANDOFF_MS` | `4500` | 普通 Live 查询已得到结果且同轮提示仍在播放时，超过该阈值即可回传。从原生委派起算，接受 `1000`–`6000` 整数毫秒。用户正在说话、停播或其他轮次待响应时仍按交付条件等待。重启 Gateway 生效。 |

Live ASR 由 Sophon 服务端管理，原生委派可在没有 ASR 转写的情况下执行。

### 时间同步和专项升级

Compose 启动 `voice-agent`、`https`、`acme` 和 `certbot` 时，分别将宿主时区文件只读挂载到容器的 `/etc/localtime`。标准 Linux 部署直接使用 `/etc/localtime`。原 `.env` 省略 `VOICECHAT_HOST_LOCALTIME_FILE` 时也采用此默认值。宿主更换时区文件后，重新创建运行中的容器以应用新的挂载。 [Docker Compose 挂载配置](https://docs.docker.com/reference/compose-file/services/#volumes) · [Linux 时区文件](https://man7.org/linux/man-pages/man5/localtime.5.html)

首次应用时间挂载时，按[后续版本升级](#后续版本升级)重建 Gateway 镜像并重新创建容器。新 Gateway 镜像将 `/etc/localtime` 准备为普通文件，Node 可从挂载内容识别默认时区。

Linux 容器读取宿主内核的实时时钟。宿主通过 NTP 或 chrony 保持时钟准确。`clock.host_sync_unverified` 表示需要在宿主核对同步状态。 [Linux 时间命名空间](https://man7.org/linux/man-pages/man7/time_namespaces.7.html)

```sh
timedatectl show -p NTPSynchronized --value
date '+%s %F %T %Z %z'
sudo docker compose --env-file .env exec -T voice-agent date '+%s %F %T %Z %z'
```

使用 chrony 的主机可用 `chronyc tracking` 核对同步状态。两条 `date` 输出的 Unix 时间应只相差命令执行耗时，时区和 UTC 偏移应一致。会话时区在「角色与模式」保存，未填写时使用浏览器的有效 IANA 时区。

Live 的字幕和结果交付参数均可省略，省略时使用上表默认值。升级前保存旧镜像标签和数据备份，在隔离入口验证 Live 麦克风、停止播报和真实工具。活动连接随 Gateway 重建重新建立，待播结果只存在原连接内。 [V2 Live 候选验证与回滚](#v2-live-候选验证与回滚)

`a596d62` 的真实 Live 证据来自隔离 Gateway。现有线上门户的 Web 指纹已记录，目标后端镜像与 Sophon 构建仍待核实。升级验收按待验清单记录镜像摘要、实际语音与回滚结果。 [待验收与顺序](archive/acceptance-through-2026-12-11.md#待验收与顺序)

### 增强模型与工具

| 字段 | 默认值 | 用途与可配置值 |
| --- | --- | --- |
| `LLM_BASE_URL` | 空 | OpenAI-compatible API 根 URL，支持 `https://` 或 `http://`，与 `LLM_MODEL` 同填或同空。 |
| `LLM_API_KEY` | 空 | 增强模型服务的 API Key，空值发送无鉴权请求。 |
| `LLM_MODEL` | 空 | 增强模型服务实际接受的模型 ID。完全空配时，Live 保留直接语音，后台状态为 `unconfigured`。 |
| `LLM_REASONING_EFFORT` | 空 | Native 模式可选的 Chat Completions `reasoning_effort`。接受 `none`、`low`、`medium`、`high`。空值遵循服务默认值，设置前用实际模型验证。 |
| `AGENT_EXECUTION_MODE` | `legacy` | `legacy` 使用已发布的结构化查询计划，`native` 候选由 SDK 执行 Function Calling。切换需要重启 Gateway。单任务使用开始时的模式。 |
| `AGENT_MAX_STEPS` | `5` | 单次 Agent 任务的步骤上限，接受 `1`–`12` 的整数。 |
| `AGENT_MAX_TOOL_CALLS` | `6` | 单次 Agent 任务的工具调用上限，接受 `1`–`24` 的整数。Native 按串行工具尝试计数，重试和任务内缓存命中也占用尝试数。 |
| `AGENT_MAX_REPAIRS` | `1` | 工具参数及决策纠正上限，接受 `0`–`2` 的整数。legacy 只尝试一次错配重规划，设为 `0` 可关闭。 |
| `AGENT_MAX_TOOL_RETRIES` | `1` | Native 的只读工具临时故障重试上限，接受 `0`–`2` 的整数。 |
| `AGENT_TIMEOUT_MS` | `30000` | 单次 Agent 任务超时，单位毫秒，接受 `1000`–`120000` 的整数。 |
| `AGENT_RESULT_RESERVE_MS` | `2000` 与总超时一半的较小值 | 结果封装和交付调度预留毫秒。legacy 的查询计划纠正、工具执行和结果整理使用扣除预留后的时间。接受从 0 到 `AGENT_TIMEOUT_MS - 100` 的整数。 |
| `TOOL_TIMEOUT_MS` | `8000` | 单次工具请求超时，单位毫秒，接受 `100`–`60000` 的整数。 |
| `QWEATHER_API_BASE_URL` | 空 | 账号专属的 HTTP(S) API 根 URL。启用天气须同时配置 Key 或 Bearer Token。 |
| `QWEATHER_API_KEY` | 空 | QWeather API Key，在 `QWEATHER_BEARER_TOKEN` 为空时使用。 |
| `QWEATHER_BEARER_TOKEN` | 空 | QWeather Bearer 的原始 token，优先于 `QWEATHER_API_KEY`。 |
| `CUEKB_API_BASE_URL` | 空 | CueKB HTTP(S) API 根 URL。启用企业检索须同时配置服务账号 Key 和该 Gateway 账号的知识库授权。 |
| `CUEKB_API_KEY` | 空 | CueKB 服务账号 API Key。空值关闭企业检索。 |
| `CUEKB_OWNER_KB_IDS` | `{}` | JSON 对象。键为 Gateway owner ID，值为该账号授权的 `1`–`50` 个知识库 UUID。空对象表示无授权。 |
| `CUEKB_VOICE_TOKEN_BUDGET` | `120` | 语音证据预算，单位 token，接受 `32`–`4096` 的整数。 |
| `TAVILY_API_KEY` | 空 | Tavily API Key。填入后公网检索默认开启，已保存的账号偏好优先。可在「角色与模式」关闭，恢复默认值会重新开启。 |

CueKB 未接入时可省略全部 `CUEKB_*` 字段。角色、语言风格和公网检索偏好在新语音会话生效。

带发布日期范围的新闻查询使用 Tavily 发现候选。Gateway 通过公网 HTTPS 读取原网页，以页面的明确发布日期筛选。每次至多核对 8 个候选，原页读取共用 2 秒预算。日期缺失、明确标注互相冲突、来源不可达或落在区间外的报道会被排除。容器需要能够解析并访问搜索结果的公网来源域名；定向日期查询从 `backend.tool.news_publication` 查看筛选计数，同轮授权诊断可核对每项来源和结果。

使用目标增强模型的私有环境文件运行 `node --env-file=/path/to/authorized.env scripts/probe-llm.mjs`。L01–L08 和 L12 的核心能力通过后，再用相同模型配置在隔离环境运行 Native Gateway。探针使用合成请求，逐项记录工具调用、回传、结束原因、耗时和使用量。默认保持 `legacy`。复验期间可以通过切回 `legacy` 并重启隔离 Gateway 恢复基线。

运维账号可通过 `GET /api/voicechat/health` 查看 Adapter 状态、当前执行模式及各依赖最近五分钟的观测。配置完成但尚未观测到请求结果的依赖显示 `unknown`，未配置的依赖显示 `unconfigured`。该接口读取内存观测记录。使用 `probe:llm`、`probe:sophon` 和 `probe:tools` 补充实际能力证据。
