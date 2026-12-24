# PS3Upload for a home server or NAS: open http://<server>:19510 in a browser on your network and use
# PS3Upload there, with no app installed. Build context is the repo root:
#   docker build -f engine/Dockerfile -t ps3upload-engine-webui .
#
# Run it with engine/compose.yaml on a Linux server, or by hand:
#   docker run -d --network host -v ps3upload-data:/data -v /srv/ps3:/ps3:ro \
#     -e PS3UPLOAD_ALLOW_IP=192.168.1.0/24 ghcr.io/phantomptr/ps3upload-engine-webui
#
# Settings: engine/crates/ps3upload-engine/src/access.rs, and PS3UPLOAD_PORT (19510).
#
# SECURITY: there is NO password. Everybody PS3UPLOAD_ALLOW_IP lets in can change files on your PS3 and
# see the folders mounted here. Never open it to the internet.
#
# The programs for the PS3 are built in when ps3/dist is there (make -C ps3); without them the image works
# with webMAN MOD only.

FROM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS page
WORKDIR /repo/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --silent --no-audit --no-fund
COPY client/ .
RUN npm run build

FROM rust:1.100.1-alpine3.25@sha256:1906bb6dd3d6de828a5b0707f06fb35c1f1de4e79c3bceb0193df54e7caa6d32 AS engine
RUN apk add --no-cache musl-dev
WORKDIR /repo
COPY engine engine
# LICENSE is always there, so that a missing ps3/dist is no mistake.
COPY LICENSE ps3/dist* ps3/dist/
COPY --from=page /repo/client/dist client/dist
RUN cd engine && cargo build --locked --release -p ps3upload-engine
RUN mkdir -p /root-fs/tmp /root-data/data && chmod 1777 /root-fs/tmp /root-data/data

FROM scratch
COPY LICENSE /LICENSE
COPY --from=engine /repo/engine/target/release/ps3upload-engine /ps3upload-engine
COPY --from=engine /root-fs/ /
COPY --from=engine --chown=65532:65532 /root-data/ /
ENV HOME=/data TMPDIR=/tmp PS3UPLOAD_STATE_DIR=/data PS3UPLOAD_REPORT_DIR=/data PS3UPLOAD_HOME=/ PS3UPLOAD_BIND=0.0.0.0
VOLUME ["/data"]
EXPOSE 19510
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/ps3upload-engine", "--healthcheck"]
ENTRYPOINT ["/ps3upload-engine"]
