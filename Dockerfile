ARG NODE_IMAGE=node:22.22.2-bookworm-slim@sha256:9f6d5975c7dca860947d3915877f85607946403fc55349f39b4bc3688448bb6e
FROM ${NODE_IMAGE} AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY scripts/upstream.mjs scripts/upstream.mjs
COPY patches/ patches/
COPY vendor/qwen-audio-agent-source.tar.gz vendor/
RUN --network=none node scripts/upstream.mjs --bundled
RUN QWEN_AUDIO_AGENT_PREPARE=1 npm ci --omit=dev --ignore-scripts --no-fund && npm run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ARG VOICECHAT_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/ttonghao-thao/voicechat-service" \
      org.opencontainers.image.revision="${VOICECHAT_REVISION}" \
      io.voicechat.qwen-audio-agent.revision="e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5"
ENV NODE_ENV=production APP_HOST=0.0.0.0 APP_STATE_DIR=/data
# Give the timezone bind mount a regular target so Node detects its contents.
RUN install -d -o node -g node -m 0700 /data \
    && if [ -L /etc/localtime ]; then \
        cp -L /etc/localtime /etc/localtime.image \
        && mv -f /etc/localtime.image /etc/localtime; \
    fi
COPY --from=build /app/node_modules/ node_modules/
COPY --from=build /app/.build/qwen/package.json /app/.build/qwen/LICENSE /app/.build/qwen/NOTICE /app/.build/qwen/THIRD_PARTY_NOTICES.md .build/qwen/
COPY --from=build /app/.build/qwen/server/src/ .build/qwen/server/src/
COPY --from=build /app/.build/qwen/shared/ .build/qwen/shared/
COPY --from=build /app/.build/qwen/config/ .build/qwen/config/
COPY --from=build /app/.build/qwen/web/dist/ .build/qwen/web/dist/
COPY integration/ integration/
COPY scripts/health.mjs scripts/health.mjs
# The build context may have been checked out under a restrictive umask.
RUN chmod -R a+rX integration && chmod a+r scripts/health.mjs
USER node
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 CMD ["node", "scripts/health.mjs"]
CMD ["node", "--disable-warning=ExperimentalWarning", "integration/main.mjs"]
