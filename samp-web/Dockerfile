# SA-MP Web gateway (WebSocket/WebRTC <-> UDP relay), see docs/BRIDGE.md and docs/RUNNING.md section 5.
#
# Build context is the samp-web/ directory:
#   docker build -t samp-web-gateway samp-web
#   docker run --rm --init -p 8765:8765 samp-web-gateway
#
# Like `npm run bridge`, the image has NO restrictions by default (any target, no token, no origin check, no limits).
# Restrictions are opt-in through BRIDGE_* variables; a public instance should at least set them as in
# docs/RUNNING.md section 5, e.g.:
#   docker run --rm --init -p 8765:8765 \
#     -e BRIDGE_ALLOW_TARGETS=game.example.com:7777 -e BRIDGE_BLOCK_PRIVATE_TARGETS=1 \
#     -e BRIDGE_ALLOWED_ORIGINS=https://play.example.com -e BRIDGE_ACCESS_TOKEN=... \
#     -e BRIDGE_MAX_SESSIONS_PER_IP=8 -e BRIDGE_RATE_MAX=30 samp-web-gateway
# Put a TLS reverse proxy in front (BRIDGE_PUBLIC=1 BRIDGE_TRUST_PROXY=1) or mount a certificate and set
# BRIDGE_TLS_CERT/BRIDGE_TLS_KEY. WebRTC needs UDP port ranges that Docker NAT does not forward; use
# BRIDGE_DISABLE_WEBRTC=1 for a WebSocket-only relay.
FROM node:22-bookworm-slim

WORKDIR /app

# tsx (a devDependency) runs the TypeScript sources directly, exactly as `npm run bridge` does, so all dependencies are installed.
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src

# A container must bind all interfaces to be reachable; this turns on the gateway's "public" startup warnings and checks,
# it restricts nothing by itself.
ENV BRIDGE_HOST=0.0.0.0 \
    BRIDGE_PORT=8765

USER node
EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const s=require('net').connect(+process.env.BRIDGE_PORT||8765,'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))"]

CMD ["node_modules/.bin/tsx", "src/bridge/server.ts"]
