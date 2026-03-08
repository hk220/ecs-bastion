# ---- Build stage ----
FROM node:20-slim AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY bin/ ./bin/
COPY src/ ./src/
RUN npm run build

# ---- Runtime stage ----
FROM node:20-slim

# Install session-manager-plugin (amd64/arm64 を自動判別)
# dpkg --print-architecture でビルド環境のアーキテクチャを検出する
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && \
    ARCH=$(dpkg --print-architecture) && \
    if [ "$ARCH" = "arm64" ]; then \
      SMP_URL="https://s3.amazonaws.com/session-manager-downloads/plugin/latest/ubuntu_arm64/session-manager-plugin.deb"; \
    else \
      SMP_URL="https://s3.amazonaws.com/session-manager-downloads/plugin/latest/ubuntu_64bit/session-manager-plugin.deb"; \
    fi && \
    curl -fsSL "$SMP_URL" -o /tmp/session-manager-plugin.deb && \
    dpkg -i /tmp/session-manager-plugin.deb && \
    rm /tmp/session-manager-plugin.deb && \
    apt-get purge -y curl && \
    apt-get autoremove -y && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy only production dependencies and built output
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
# bootstrap.js は dist/src/commands/ にあるため __dirname から ../../templates → dist/templates/
COPY templates/ ./dist/templates/

RUN chmod +x dist/bin/bastionctl.js && \
    ln -s /app/dist/bin/bastionctl.js /usr/local/bin/bastionctl

# AWS credentials and bastionctl config are mounted at runtime
VOLUME ["/root/.aws", "/root/.bastionctl"]

ENTRYPOINT ["bastionctl"]
CMD ["--help"]
