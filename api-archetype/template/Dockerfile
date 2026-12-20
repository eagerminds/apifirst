# Development environment of this contract project: the official Node.js LTS image (the apifirst
# CLI), git, with which the documentation portal reads the published versions of the contract (its
# tags), and the Docker CLI, with which apifirst build and install run each library in the image of
# ci-cd of its toolchain on the Docker engine of the machine (compose.yaml mounts its socket). The
# project is not copied into it: compose.yaml mounts it, so commands work on the files of the machine.
FROM docker:29-cli AS docker
FROM node:{{nodeVersion}}-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/
# Buildx fetches the registry tokens of the base images itself: it needs the CA certificates, which
# the slim Node.js image does not have.
COPY --from=docker /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
