# Development environment of apifirst: the official Node.js LTS image (.tool-versions) plus git, with
# which generators read the published versions of a contract (its release tags) and their tests
# build repositories, and the Docker CLI, with which apifirst build and install run the ci-cd images
# of the libraries on the Docker engine of the machine (compose.yaml mounts its socket). The
# repository is not copied into it: compose.yaml mounts it, so commands work on the files of the
# machine. CI/CD runs the same commands in the node image of ci-cd.
FROM docker:29-cli AS docker
FROM node:26.15.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
