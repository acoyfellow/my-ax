# Dockerfile for the my-ax Sandbox container.
#
# Per https://developers.cloudflare.com/sandbox/configuration/dockerfile/ —
# we extend Cloudflare's official sandbox base image. The version MUST match
# our @cloudflare/sandbox npm version (currently 0.12.14); a mismatch means
# the in-container HTTP server speaks a different protocol than the SDK.
#
# Container ships with a deliberately lean utility baseline for the agent's
# durable /home/user workspace. Repository mounting and self-deployment remain
# absent: my-ax is not a self-development environment. The GitHub CLI is the
# one exception, because `gh auth login` is an interactive device-code flow
# that the inline terminal exists to complete, and a per-container manual
# install does not survive a recycle.
FROM docker.io/cloudflare/sandbox:0.12.14

# Required for `wrangler dev` local development. Without this EXPOSE, the
# Worker can't talk to the local container and we get
#   "connect(): Connection refused: container port not found"
# even though the container's API server IS listening on :3000. In prod
# every port is auto-exposed and this directive is a no-op. See
# https://developers.cloudflare.com/containers/local-dev/#exposing-ports
EXPOSE 3000

# Lean cloud-computer baseline. Durability belongs to /home/user snapshots and
# user-local installs, not apt writes or hidden image drift.
# Keep install layers modest: very large compressed layers have repeatedly
# timed out while committing to Cloudflare Container Registry. Each command
# refreshes/removes apt metadata so the resulting layers remain reproducible.
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      ca-certificates curl jq procps python3 ripgrep sqlite3 iproute2 \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      unzip xz-utils zip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      git bubblewrap \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# Modern Python/user-tool path. Install uv as a small pair of static binaries;
# uv-managed tools can live under /home/user and persist with workspace backups.
COPY --from=ghcr.io/astral-sh/uv:0.11.6 /uv /uvx /usr/local/bin/

# GitHub CLI, pinned and checksum-verified. Installed into the image rather
# than /home/user so it survives a container recycle: a workspace-local copy
# disappears with the container and leaves `gh: command not found` again.
ARG TARGETARCH
ARG GH_VERSION=2.63.2
ARG GH_SHA256_AMD64=912fdb1ca29cb005fb746fc5d2b787a289078923a29d0f9ec19a0b00272ded00
ARG GH_SHA256_ARM64=0f31e2a8549c64b5c1679f0b99ce5e0dac7c91da9e86f6246adb8805b0f0b4bb
RUN set -eux; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) sha="${GH_SHA256_AMD64}" ;; \
      arm64) sha="${GH_SHA256_ARM64}" ;; \
      *) echo "unsupported arch for gh: $arch" >&2; exit 1 ;; \
    esac; \
    url="https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.tar.gz"; \
    curl -fsSL -o /tmp/gh.tgz "$url"; \
    echo "${sha}  /tmp/gh.tgz" | sha256sum -c -; \
    tar -xzf /tmp/gh.tgz -C /tmp; \
    install -m 0755 "/tmp/gh_${GH_VERSION}_linux_${arch}/bin/gh" /usr/local/bin/gh; \
    rm -rf /tmp/gh.tgz "/tmp/gh_${GH_VERSION}_linux_${arch}"; \
    gh --version

# Keep /home/user empty in the image. Runtime workspace restore repopulates
# it from the latest Sandbox backup when available; otherwise users get a
# clean fast local workspace that future snapshots make durable.
RUN rm -rf /home/user && mkdir -p /home/user

# ─── Per-user shell experience ───────────────────────────────────────────────
# Point XDG-aware CLIs at /home/user/.config so their state is part of the
# user workspace and its Sandbox snapshots instead of /root's container layer.
# /home/user/.local/bin is where uv-managed user tools live (persists via snapshots).
ENV BUN_INSTALL=/home/user/.local
ENV PATH=/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV XDG_CONFIG_HOME=/home/user/.config

RUN printf '%s\n' \
  '#!/bin/sh' \
  'set -eu' \
  'mkdir -p /home/user/.local/bin' \
  'export BUN_INSTALL=/home/user/.local' \
  'export PATH="/home/user/.local/bin:$PATH"' \
  'if ! command -v bun >/dev/null 2>&1; then' \
  '  curl -fsSL https://bun.sh/install | bash >/dev/null' \
  'fi' \
  'if ! command -v assay >/dev/null 2>&1 && [ -n "${ASSAY_CLI_PKG:-}" ]; then' \
  '  bun add -g "$ASSAY_CLI_PKG" >/dev/null' \
  'fi' \
  'command -v git >/dev/null 2>&1 && command -v bwrap >/dev/null 2>&1 && command -v bun >/dev/null 2>&1' \
  > /usr/local/bin/myax-ensure-assay \
  && chmod 0755 /usr/local/bin/myax-ensure-assay

# Default shell prompt. ENV ACCESS_EMAIL is injected per-session by the Worker
# (see workspace.ts) so the shell shows the actual authenticated user, e.g.
# "you@my-ax: /home/user $ ". Falls back to "user@my-ax" if unset.
ENV HOSTNAME=my-ax
# Append to /root/.bashrc (NOT /etc/bash.bashrc) because the latter is
# sourced before user bashrc, and the system /etc/bash.bashrc has a
# `PS1='\u@\h:\w\$ '` line near the top that wins over any append at the
# bottom of the same file (proven 2026-05-11). User-level ~/.bashrc is
# sourced LAST for interactive non-login shells, so PS1 there wins.
# Sandbox container runs as root, so /root/.bashrc is the right path.
RUN echo '' >> /root/.bashrc \
 && echo '# my-ax: per-session prompt + cd to shared workspace' >> /root/.bashrc \
 && echo 'ACCESS_EMAIL_SHORT="${ACCESS_EMAIL%%@*}"' >> /root/.bashrc \
 && echo 'export ACCESS_EMAIL_SHORT' >> /root/.bashrc \
 && echo 'export PS1="\[\e[36m\]${ACCESS_EMAIL_SHORT:-user}\[\e[90m\]@my-ax\[\e[0m\]:\[\e[33m\]\w\[\e[0m\] \$ "' >> /root/.bashrc \
 && echo 'cd /home/user 2>/dev/null || true' >> /root/.bashrc

