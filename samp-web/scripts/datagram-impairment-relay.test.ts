import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { connect as connectTcp, type Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { createDatagramImpairmentRelay, type RelayProfileName } from "./datagram-impairment-relay.js";

type Message = { hash: string; binary: boolean; id: number };
const hash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const packet = (id: number): Buffer => { const bytes = Buffer.alloc(32, 0xa5); bytes.writeUInt32LE(id); return bytes; };
const copy = (raw: RawData): Buffer => Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : Buffer.from(raw);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, message: string, timeoutMs = 4000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) assert.fail(`Timed out: ${message}`);
    await sleep(2);
  }
}

async function echoFixture(delayUpgradeMs = 0) {
  const server = createServer();
  const wsServer = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const peers = new Set<WebSocket>();
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const received: Message[] = [];
  let upgrades = 0;
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  server.on("upgrade", (request, socket, head) => {
    upgrades++;
    const upgrade = (): void => {
      if (socket.destroyed) return;
      wsServer.handleUpgrade(request, socket, head, (ws) => wsServer.emit("connection", ws, request));
    };
    if (delayUpgradeMs) {
      const timer = setTimeout(() => { timers.delete(timer); upgrade(); }, delayUpgradeMs);
      timers.add(timer);
    } else upgrade();
  });
  wsServer.on("connection", (peer: WebSocket) => {
    peers.add(peer);
    peer.on("error", () => undefined);
    peer.on("close", () => peers.delete(peer));
    peer.on("message", (raw, binary) => {
      const bytes = copy(raw);
      received.push({ hash: hash(bytes), binary, id: binary && bytes.length >= 4 ? bytes.readUInt32LE() : -1 });
      peer.send(bytes, { binary });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    port: address.port, peers, received, upgrades: () => upgrades,
    close: async (): Promise<void> => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const peer of peers) peer.terminate();
      for (const socket of sockets) socket.destroy();
      await Promise.all([
        new Promise<void>((resolve) => wsServer.close(() => resolve())),
        new Promise<void>((resolve) => server.close(() => resolve())),
      ]);
    },
  };
}

async function clientOf(url: string) {
  const peer = new WebSocket(url);
  const received: Message[] = [];
  peer.on("error", () => undefined);
  peer.on("message", (raw, binary) => {
    const bytes = copy(raw);
    received.push({ hash: hash(bytes), binary, id: binary && bytes.length >= 4 ? bytes.readUInt32LE() : -1 });
  });
  await new Promise<void>((resolve, reject) => { peer.once("open", resolve); peer.once("error", reject); });
  return { peer, received };
}

type Relay = Awaited<ReturnType<typeof createDatagramImpairmentRelay>>;
async function settledEcho(relay: Relay, fixture: Awaited<ReturnType<typeof echoFixture>>, client: Awaited<ReturnType<typeof clientOf>>, count: number): Promise<void> {
  await until(() => {
    const snapshot = relay.snapshot(), row = snapshot.connections[0];
    return row !== undefined && row.clientToBridge.received === count &&
      snapshot.pendingDatagrams === 0 && fixture.received.length === row.clientToBridge.written &&
      row.bridgeToClient.received === fixture.received.length && client.received.length === row.bridgeToClient.written;
  }, "two directions fully drained");
}
async function assertClean(relay: Relay, fixture: Awaited<ReturnType<typeof echoFixture>>): Promise<void> {
  await relay.close();
  await until(() => fixture.peers.size === 0, "upstream socket released");
  const snapshot = relay.snapshot();
  assert.equal(snapshot.mode, "closed");
  assert.equal(snapshot.activeSocketPeers, 0);
  assert.equal(snapshot.serverClients, 0);
  assert.equal(snapshot.incomingTcpSockets, 0);
  assert.equal(snapshot.incomingHandshakes, 0);
  assert.equal(snapshot.ownedTimers, 0);
  assert.equal(snapshot.pendingBytes, 0);
  assert.equal(snapshot.pendingDatagrams, 0);
  for (const row of snapshot.connections) {
    for (const direction of [row.clientToBridge, row.bridgeToClient]) {
      assert.equal(direction.pendingWrites, 0);
      assert.equal(direction.preopenDatagrams, 0);
      assert.equal(direction.timerActive, false);
    }
  }
}

describe("loopback complete-datagram impairment relay", () => {
  describe("negative cases", () => {
    it("rejects invalid targets/profiles/extra parameters and more than two lifetime connections before opening upstream peers", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      const clients: WebSocket[] = [];
      try {
        const base = relay.url("direct");
        for (const url of [base, `${base}?target=8.8.8.8:53`, `${base}?target=127.0.0.1:7777&extra=1`, `${base}?target=127.0.0.1:7777&target=127.0.0.1:7777`, base.replace("/direct", "/unknown") + "?target=127.0.0.1:7777"]) {
          await assert.rejects(clientOf(url));
        }
        assert.equal(fixture.upgrades(), 0);
        clients.push((await clientOf(`${base}?target=127.0.0.1:7777`)).peer);
        clients.push((await clientOf(`${base}?target=127.0.0.1:7777`)).peer);
        await until(() => fixture.peers.size === 2, "two allowed upstreams");
        await assert.rejects(clientOf(`${base}?target=127.0.0.1:7777`));
        assert.equal(relay.snapshot().rejectedConnections, 6);
        assert.equal(fixture.upgrades(), 2);
        assert.deepEqual(relay.snapshot().connections.map((row) => [row.clientToBridge.seed, row.bridgeToClient.seed]), [[1, 2], [3, 4]]);
        assert.equal(relay.snapshot().errors.length, 0);
      } finally { for (const client of clients) client.terminate(); await assertClean(relay, fixture); await fixture.close(); }
    });

    it("bounds the pre-open queue and cancels all queued datagrams after overflow", async () => {
      const fixture = await echoFixture(150);
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port, limits: { maxPreopenBytes: 40 } });
      try {
        const client = await clientOf(relay.url("direct") + "?target=127.0.0.1:7777");
        client.peer.send(packet(0)); client.peer.send(packet(1));
        await until(() => relay.snapshot().mode === "closed", "pre-open overflow teardown");
        assert.match(relay.snapshot().errors.join(" "), /Pre-open queue budget/);
        assert.equal(fixture.received.length, 0);
        assert.ok(relay.snapshot().peakPendingBytes <= relay.snapshot().limits.maxPendingBytes);
        await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });

    it("enforces aggregate queue bytes/copies before allocation across directions", async () => {
      for (const limits of [{ maxPendingBytes: 50 }, { maxPendingDatagrams: 1 }]) {
        const fixture = await echoFixture();
        const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port, limits });
        try {
          const client = await clientOf(relay.url("jitter80") + "?target=127.0.0.1:7777");
          await until(() => fixture.peers.size === 1, "open upstream");
          client.peer.send(packet(0)); client.peer.send(packet(1));
          await until(() => relay.snapshot().mode === "closed", "aggregate overflow closes");
          assert.match(relay.snapshot().errors.join(" "), /Aggregate queue admission budget/);
          assert.ok(relay.snapshot().peakPendingBytes <= relay.snapshot().limits.maxPendingBytes);
          assert.ok(relay.snapshot().peakPendingDatagrams <= relay.snapshot().limits.maxPendingDatagrams);
          assert.equal(fixture.received.length, 0);
          await assertClean(relay, fixture);
        } finally { await relay.close(); await fixture.close(); }
      }
    });

    it("bounds total received traffic, handshake, lifetime and graceful drain time", async () => {
      const cases = [
        { limits: { maxReceivedDatagrams: 1 }, upgrade: 0, expected: /received traffic budget/, send: true, drain: false },
        { limits: { handshakeTimeoutMs: 20 }, upgrade: 150, expected: /handshake timeout/, send: false, drain: false },
        { limits: { maxLifetimeMs: 30 }, upgrade: 0, expected: /lifetime exceeded/, send: false, drain: false },
        { limits: { drainTimeoutMs: 20 }, upgrade: 150, expected: /drain timeout/, send: true, drain: true },
      ];
      for (const example of cases) {
        const fixture = await echoFixture(example.upgrade);
        const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port, limits: example.limits });
        try {
          const client = await clientOf(relay.url("direct") + "?target=127.0.0.1:7777");
          if (example.send) client.peer.send(packet(0));
          if (example.drain) {
            await until(() => relay.snapshot().receivedDatagrams === 1, "accepted pending pre-open datagram");
            await relay.drain();
          }
          await until(() => relay.snapshot().mode === "closed", "bounded failure teardown");
          assert.match(relay.snapshot().errors.join(" "), example.expected);
          await assertClean(relay, fixture);
        } finally { await relay.close(); await fixture.close(); }
      }
    });

    it("bounds a stalled incoming HTTP handshake and closes its raw TCP socket", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port, limits: { handshakeTimeoutMs: 20 } });
      const socket = connectTcp({ host: "127.0.0.1", port: relay.snapshot().port });
      socket.on("error", () => undefined);
      try {
        await until(() => relay.snapshot().incomingHandshakes === 1, "incoming stalled handshake tracked");
        await until(() => socket.destroyed && relay.snapshot().incomingTcpSockets === 0, "stalled incoming handshake retired");
        assert.equal(fixture.upgrades(), 0);
        assert.equal(relay.snapshot().connections.length, 0);
        await assertClean(relay, fixture);
      } finally { socket.destroy(); await relay.close(); await fixture.close(); }
    });

    it("rejects excessive construction limits and unknown profile configuration without a listener", async () => {
      await assert.rejects(createDatagramImpairmentRelay({ upstreamPort: 0 }), RangeError);
      await assert.rejects(createDatagramImpairmentRelay({ seed: -1 }), RangeError);
      await assert.rejects(createDatagramImpairmentRelay({ limits: { maxConnections: 3 } }), RangeError);
      await assert.rejects(createDatagramImpairmentRelay({ profileOverrides: { direct: { lossRate: 2 } } }), RangeError);
    });
  });

  describe("positive cases", () => {
    it("preserves complete binary/text message bytes and flags over both real local sockets", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      try {
        const client = await clientOf(relay.url("direct") + "?target=127.0.0.1:7777");
        const expected: { hash: string; binary: boolean }[] = [];
        for (let i = 0; i < 8; i++) {
          const binary = i % 2 === 0, bytes = binary ? packet(i) : Buffer.from(`plain-${i}-ą`);
          expected.push({ hash: hash(bytes), binary });
          client.peer.send(bytes, { binary });
        }
        await settledEcho(relay, fixture, client, 8);
        assert.deepEqual(client.received.map(({ hash, binary }) => ({ hash, binary })), expected);
        assert.deepEqual(fixture.received.map(({ hash, binary }) => ({ hash, binary })), expected);
        assert.equal(relay.snapshot().errors.length, 0);
        assert.ok(relay.snapshot().connections.every((row) => row.clientToBridge.modifiedPayloads === 0 && row.bridgeToClient.modifiedPayloads === 0));
        await relay.drain();
        await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });

    for (const profile of ["loss1", "reorder2", "jitter80", "duplicate1"] satisfies RelayProfileName[]) {
      it(`runs the independent ${profile} fixture with actual hashes, inversions and full drainage`, async (test) => {
        const fixture = await echoFixture();
        const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port, seed: 42 });
        try {
          const client = await clientOf(relay.url(profile) + "?target=127.0.0.1:7777");
          await until(() => fixture.peers.size === 1, "open upstream");
          const count = profile === "jitter80" ? 80 : 1000;
          const hashes = new Set(Array.from({ length: count }, (_, id) => hash(packet(id))));
          for (let i = 0; i < count; i++) client.peer.send(packet(i));
          await settledEcho(relay, fixture, client, count);
          const row = relay.snapshot().connections[0]!;
          assert.ok(fixture.received.every((message) => hashes.has(message.hash)));
          assert.ok(client.received.every((message) => hashes.has(message.hash)));
          assert.ok([row.clientToBridge, row.bridgeToClient].every((direction) => direction.modifiedPayloads === 0 && direction.writeFailures === 0));
          if (profile === "loss1") {
            assert.ok(row.clientToBridge.lost > 0 && row.bridgeToClient.lost > 0);
            assert.equal(fixture.received.length, count - row.clientToBridge.lost);
            assert.equal(client.received.length, fixture.received.length - row.bridgeToClient.lost);
            assert.equal(new Set(fixture.received.map((message) => message.id)).size, fixture.received.length);
            assert.equal(new Set(client.received.map((message) => message.id)).size, client.received.length);
          } else if (profile === "duplicate1") {
            assert.ok(row.clientToBridge.duplicatesForwarded > 0 && row.bridgeToClient.duplicatesForwarded > 0);
            assert.equal(fixture.received.length, count + row.clientToBridge.duplicatesForwarded);
            assert.equal(client.received.length, fixture.received.length + row.bridgeToClient.duplicatesForwarded);
            assert.equal(new Set(fixture.received.map((message) => message.id)).size, count);
            assert.equal(new Set(client.received.map((message) => message.id)).size, count);
          } else if (profile === "reorder2") {
            assert.equal(client.received.length, count);
            assert.equal(new Set(client.received.map((message) => message.id)).size, count);
            assert.ok(row.clientToBridge.reorderedDeliveries > 0 && row.bridgeToClient.reorderedDeliveries > 0);
            assert.ok(fixture.received.some((message, i) => i > 0 && message.id < fixture.received[i - 1]!.id));
          } else {
            assert.deepEqual(client.received.map((message) => message.id), Array.from({ length: count }, (_, i) => i));
            assert.equal(row.clientToBridge.reorderedDeliveries, 0);
            assert.equal(row.bridgeToClient.reorderedDeliveries, 0);
            assert.ok(row.clientToBridge.samples.filter((sample) => sample.kind === "forwarded").every((sample) => sample.deliveredMs! >= sample.scheduledMs));
          }
          test.diagnostic(JSON.stringify({ profile, seed: 42, ingress: count, upstreamReceived: fixture.received.length, clientReceived: client.received.length, directions: [row.clientToBridge, row.bridgeToClient].map((direction) => ({ seed: direction.seed, lost: direction.lost, duplicateCopies: direction.duplicatesForwarded, selectedHolds: direction.selectedHolds, actualReorderedDeliveries: direction.reorderedDeliveries, modifiedPayloads: direction.modifiedPayloads })) }));
          assert.deepEqual(relay.snapshot().errors, []);
          await relay.drain();
          await assertClean(relay, fixture);
        } finally { await relay.close(); await fixture.close(); }
      });
    }

    it("drops an actual 200ms burst in both socket directions and recovers without retaining peers", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      try {
        const client = await clientOf(relay.url("burst200") + "?target=127.0.0.1:7777");
        await until(() => fixture.peers.size === 1, "open upstream");
        client.peer.send(packet(0));
        await until(() => client.received.length === 1, "initial echo");
        const start = relay.snapshot().connections[0]!.openedAtMs;
        await until(() => relay.snapshot().elapsedMs >= start + 1030, "burst window");
        for (let i = 1; i <= 4; i++) client.peer.send(packet(i));
        for (const peer of fixture.peers) for (let i = 100; i < 104; i++) peer.send(packet(i));
        await until(() => relay.snapshot().connections[0]!.clientToBridge.burstLost === 4 && relay.snapshot().connections[0]!.bridgeToClient.burstLost === 4, "both directions lost the burst");
        await until(() => relay.snapshot().elapsedMs >= start + 1220, "burst recovery");
        client.peer.send(packet(5));
        await until(() => client.received.length === 2, "recovered echo");
        assert.deepEqual(fixture.received.map((message) => message.id), [0, 5]);
        assert.deepEqual(client.received.map((message) => message.id), [0, 5]);
        assert.deepEqual(relay.snapshot().errors, []);
        await relay.drain();
        await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });

    it("retains pre-open messages, metadata and exact bytes until the delayed upstream becomes OPEN", async () => {
      const fixture = await echoFixture(60);
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      try {
        const client = await clientOf(relay.url("direct") + "?target=127.0.0.1:7777");
        for (let i = 0; i < 3; i++) client.peer.send(packet(i));
        await until(() => relay.snapshot().connections[0]!.clientToBridge.preopenDatagrams === 3, "bounded pre-open accumulation");
        await settledEcho(relay, fixture, client, 3);
        const direction = relay.snapshot().connections[0]!.clientToBridge;
        assert.equal(direction.preopenSamples.length, 3);
        assert.ok(direction.preopenSamples.every((sample) => sample.waitMs > 0));
        assert.deepEqual(client.received.map((message) => message.hash), [0, 1, 2].map((i) => hash(packet(i))));
        await relay.drain(); await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });

    it("a source close drains accepted upstream work once and frees both peer references", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      try {
        const client = await clientOf(relay.url("jitter80") + "?target=127.0.0.1:7777");
        await until(() => fixture.peers.size === 1, "open upstream");
        for (let i = 0; i < 4; i++) client.peer.send(packet(i));
        await until(() => relay.snapshot().connections[0]!.clientToBridge.received === 4, "accepted queued work");
        client.peer.close(1000);
        await until(() => relay.snapshot().activeSocketPeers === 0, "source-close drain frees peers");
        assert.equal(fixture.received.length, 4);
        assert.equal(relay.snapshot().pendingDatagrams, 0);
        assert.deepEqual(relay.snapshot().errors, []);
        await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });

    it("global graceful drain transmits accepted delayed work before closing sockets", async () => {
      const fixture = await echoFixture();
      const relay = await createDatagramImpairmentRelay({ upstreamPort: fixture.port });
      try {
        const client = await clientOf(relay.url("jitter80") + "?target=127.0.0.1:7777");
        await until(() => fixture.peers.size === 1, "open upstream");
        for (let i = 0; i < 4; i++) client.peer.send(packet(i));
        await until(() => relay.snapshot().connections[0]!.clientToBridge.received === 4, "accepted delayed work");
        await relay.drain();
        assert.equal(fixture.received.length, 4);
        assert.deepEqual(relay.snapshot().errors, []);
        await assertClean(relay, fixture);
      } finally { await relay.close(); await fixture.close(); }
    });
  });
});
