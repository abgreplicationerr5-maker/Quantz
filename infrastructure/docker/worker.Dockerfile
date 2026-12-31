# syntax=docker/dockerfile:1.7
#
# Quantz worker (apps/worker): one static Go binary that gives the editor a real
# terminal, Git, tasks, files, databases and local GGUF models inside a container.
# Build context: repository root.
#   docker build -f infrastructure/docker/worker.Dockerfile -t quantz-worker .

FROM golang:1.24-alpine AS build

WORKDIR /src

# Cache module downloads before copying the source.
COPY apps/worker/go.mod apps/worker/go.sum ./
RUN go mod download

COPY apps/worker/ ./

# The worker uses creack/pty (Linux) and pure-Go libraries; CGO is not required.
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/quantz-worker ./cmd/quantz-worker \
 && /out/quantz-worker version

FROM alpine:3.21

# git + bash + common CLI tools for real tasks/terminals; nodejs/npm for JavaScript
# workspaces; ca-certificates for HTTPS (Hugging Face, GitHub, package registries).
RUN apk add --no-cache \
      ca-certificates \
      git \
      openssh-client \
      bash \
      curl \
      nodejs \
      npm \
      python3 \
      tini \
 && addgroup -g 1000 quantz \
 && adduser -D -u 1000 -G quantz -h /home/quantz -s /bin/bash quantz \
 && mkdir -p /workspace /data /home/quantz \
 && chown -R quantz:quantz /workspace /data /home/quantz

COPY --from=build /out/quantz-worker /usr/local/bin/quantz-worker

ENV HOME=/home/quantz \
    QUANTZ_WORKER_DATA_DIR=/data \
    QUANTZ_WORKER_WORKSPACE=/workspace \
    GIT_CONFIG_SYSTEM=/etc/gitconfig

# Sensible container defaults: safe directory for bind-mounted workspaces, no interactive prompts.
RUN git config --system --add safe.directory '*' \
 && git config --system --add init.defaultBranch main \
 && git config --system --add advice.detachedHead false

USER quantz
WORKDIR /workspace
VOLUME ["/data"]

EXPOSE 8790

ENTRYPOINT ["/sbin/tini", "--", "quantz-worker"]
CMD ["connect", "--workspace", "/workspace"]
