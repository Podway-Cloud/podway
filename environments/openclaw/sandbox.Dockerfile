# The OpenClaw tool sandbox (agents.defaults.sandbox: mode "all"). Copied from upstream
# scripts/docker/sandbox/Dockerfile at v2026.11.3 (same base digest), minus the BuildKit cache mounts.
# Built on the pod at setup as openclaw-sandbox:bookworm-slim, the image name OpenClaw expects.
FROM debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git jq python3 ripgrep \
  && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash sandbox
USER sandbox
WORKDIR /home/sandbox
CMD ["sleep", "infinity"]
