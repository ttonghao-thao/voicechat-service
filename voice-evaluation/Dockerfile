FROM node:22-bookworm
WORKDIR /opt/voice-evaluation
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright VOICE_EVAL_CHROME=bundled
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && npx --no-install playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY browser-audio.mjs run.mjs explore.mjs report.mjs transcribe.mjs scenarios.json ./
ENTRYPOINT ["node", "run.mjs"]
CMD ["/results"]
