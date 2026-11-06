/** Proof-only, loopback-only FIFO WAN link. Never parses or changes RakNet payloads.
 * The direct attacker and delayed victim use the existing UDP bridge/server.
 * This is not a deployed bridge, server fixture, or production transport policy.
 */
const { WebSocket, WebSocketServer } = require('../node_modules/ws');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const PROFILE = Object.freeze([100, 120, 160, 140, 180]);
const UPSTREAM = 'ws://127.0.0.1:8765/?target=127.0.0.1:7777';
const MAX_CONNECTIONS = 2;
const MAX_MESSAGES = 100000;
const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const digest = (data) => createHash('sha256').update(data).digest('hex');
const direction = () => ({ received: 0, forwarded: 0, bytesReceived: 0, bytesForwarded: 0, modifiedMessages: 0, orderViolations: 0, requestedDelays: new Set(), elapsed: [], samples: [], nextSequence: 0, previousForwarded: -1, releaseAt: 0, queue: [], draining: false });
const summarize = (stats) => {
  const elapsed = [...stats.elapsed].sort((a, b) => a - b);
  const quantile = (fraction) => elapsed.length ? elapsed[Math.min(elapsed.length - 1, Math.floor(elapsed.length * fraction))] : null;
  return {
    received: stats.received, forwarded: stats.forwarded,
    bytesReceived: stats.bytesReceived, bytesForwarded: stats.bytesForwarded,
    pending: stats.received - stats.forwarded, modifiedMessages: stats.modifiedMessages,
    orderViolations: stats.orderViolations, requestedDelays: [...stats.requestedDelays].sort((a, b) => a - b),
    delay: { minMs: quantile(0), p50Ms: quantile(0.5), p95Ms: quantile(0.95), maxMs: quantile(1) },
    samples: stats.samples,
  };
};
async function createCombatLatencyRelay() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 1024 * 1024 });
  const connections = [];
  const timers = new Set();
  const errors = [];
  let closed = false;
  let pendingBytes = 0;
  const start = performance.now();
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const port = server.address().port;
  const fail = (message) => { errors.push(message); void close(); };
  const life = setTimeout(() => fail('Relay exceeded bounded240second lifetime'), 240000);
  server.on('error', (error) => fail(error.message));
  server.on('connection', (client, request) => {
    const incoming = new URL(request.url, 'ws://127.0.0.1');
    const profile = incoming.pathname.slice(1);
    if (closed || connections.length >= MAX_CONNECTIONS || !['direct', 'wan'].includes(profile) || incoming.searchParams.get('target') !== '127.0.0.1:7777') {
      client.close(1008, 'Proof relay only accepts two bounded local target connections');
      fail('Rejected invalid or excess proof relay connection');
      return;
    }
    const upstream = new WebSocket(UPSTREAM, { maxPayload: 1024 * 1024 });
    const row = { id: connections.length, profile, openedAtMs: performance.now() - start, client, upstream, clientToBridge: direction(), bridgeToClient: direction(), clientClosed: false, bridgeClosed: false };
    connections.push(row);
    const send = (destination, stats, data, binary) => {
      if (closed) return;
      const payload = Buffer.from(data);
      if (++stats.received > MAX_MESSAGES || pendingBytes + payload.length > MAX_PENDING_BYTES) {
        fail('Proof relay exceeded bounded traffic queue');
        return;
      }
      const receivedAt = performance.now();
      const sequence = stats.nextSequence++;
      const requestedDelayMs = profile === 'wan' ? PROFILE[sequence % PROFILE.length] : 0;
      stats.requestedDelays.add(requestedDelayMs);
      stats.bytesReceived += payload.length;
      pendingBytes += payload.length;
      const originalHash = digest(payload);
      // Retain FIFO when a later datagram requests less jitter than its predecessor.
      const releaseAt = Math.max(receivedAt + requestedDelayMs, stats.releaseAt + 0.01);
      stats.releaseAt = releaseAt;
      stats.queue.push({ destination, payload, binary, sequence, requestedDelayMs, receivedAt, releaseAt, originalHash });
      const drain = () => {
        stats.draining = true;
        while (!closed && stats.queue.length) {
          const next = stats.queue[0];
          const remaining = next.releaseAt - performance.now();
          if (remaining > 0 || next.destination.readyState === WebSocket.CONNECTING) {
            const timer = setTimeout(() => { timers.delete(timer); drain(); }, Math.max(2, Math.ceil(remaining)));
            timers.add(timer);
            return;
          }
          stats.queue.shift();
          pendingBytes -= next.payload.length;
          if (next.destination.readyState === WebSocket.OPEN) {
            const actualDelayMs = performance.now() - next.receivedAt;
            if (next.sequence <= stats.previousForwarded) stats.orderViolations++;
            stats.previousForwarded = next.sequence;
            if (digest(next.payload) !== next.originalHash) stats.modifiedMessages++;
            stats.elapsed.push(actualDelayMs);
            if (stats.samples.length < 256) stats.samples.push({ sequence: next.sequence, bytes: next.payload.length, binary: next.binary, requestedDelayMs: next.requestedDelayMs, actualDelayMs, receivedAtMs: next.receivedAt - start, forwardedAtMs: performance.now() - start, sha256: next.originalHash });
            next.destination.send(next.payload, { binary: next.binary });
            stats.forwarded++;
            stats.bytesForwarded += next.payload.length;
          }
        }
        stats.draining = false;
      };
      if (!stats.draining) drain();
    };
    const closeAfterDrain = (destination, stats) => {
      if (closed) return;
      if (!stats.queue.length) { destination.close(); return; }
      const timer = setTimeout(() => { timers.delete(timer); closeAfterDrain(destination, stats); }, 2);
      timers.add(timer);
    };
    client.on('message', (data, binary) => send(upstream, row.clientToBridge, data, binary));
    upstream.on('message', (data, binary) => send(client, row.bridgeToClient, data, binary));
    client.on('error', (error) => { if (!closed) fail('client: ' + error.message); });
    upstream.on('error', (error) => { if (!closed) fail('upstream: ' + error.message); });
    client.on('close', () => { row.clientClosed = true; closeAfterDrain(upstream, row.clientToBridge); });
    upstream.on('close', () => { row.bridgeClosed = true; closeAfterDrain(client, row.bridgeToClient); });
  });
  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(life);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const row of connections) { row.client.terminate(); row.upstream.terminate(); }
    await new Promise((resolve) => server.close(resolve));
  }
  return {
    url: (profile) => {
      if (!['direct', 'wan'].includes(profile)) throw new Error('Unsupported proof link profile');
      return `ws://127.0.0.1:${port}/${profile}`;
    },
    snapshot: () => ({
      host: '127.0.0.1', port, upstream: UPSTREAM, profileMs: [...PROFILE],
      semantics: 'Victim-to-server and server-to-victim data datagrams have deterministic100–180ms FIFO jitter; attacker-to-server link is direct. All payloads, including RakNet ACKs, remain unchanged. No loss, duplication or reordering is introduced.',
      elapsedMs: performance.now() - start, closed, pendingBytes, errors: [...errors],
      connections: connections.map((row) => ({ id: row.id, profile: row.profile, openedAtMs: row.openedAtMs, clientClosed: row.clientClosed, bridgeClosed: row.bridgeClosed, clientToBridge: summarize(row.clientToBridge), bridgeToClient: summarize(row.bridgeToClient) })),
    }),
    close,
  };
}
module.exports = { createCombatLatencyRelay };
