import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  DATAGRAM_IMPAIRMENT_PROFILES, DatagramImpairment,
  type Delivery, type ImpairmentClock, type ImpairmentProfile,
} from "./datagram-impairment.js";

export type RelayProfileName = keyof typeof DATAGRAM_IMPAIRMENT_PROFILES;
export type RelayLimits = {
  maxConnections: number;
  maxDatagramBytes: number;
  maxPendingBytes: number;
  maxPendingDatagrams: number;
  maxPreopenBytes: number;
  maxPreopenDatagrams: number;
  maxReceivedBytes: number;
  maxReceivedDatagrams: number;
  maxLifetimeMs: number;
  handshakeTimeoutMs: number;
  drainTimeoutMs: number;
  closeTimeoutMs: number;
};

const CEILINGS: Readonly<RelayLimits> = Object.freeze({
  maxConnections: 2, maxDatagramBytes: 1024 * 1024,
  maxPendingBytes: 8 * 1024 * 1024, maxPendingDatagrams: 4096,
  maxPreopenBytes: 256 * 1024, maxPreopenDatagrams: 256,
  maxReceivedBytes: 128 * 1024 * 1024, maxReceivedDatagrams: 100_000,
  maxLifetimeMs: 240_000, handshakeTimeoutMs: 5000,
  drainTimeoutMs: 15_000, closeTimeoutMs: 1000,
});
const TARGET = "127.0.0.1:7777";
type Pending = { payload: Uint8Array; metadata: Readonly<Delivery> };
type Write = { bytes: number };
type Timer = ReturnType<typeof setTimeout>;
type Direction = {
  scheduler: DatagramImpairment;
  seed: number;
  preopen: Pending[];
  preopenBytes: number;
  writes: Set<Write>;
  written: number;
  writtenBytes: number;
  writeFailures: number;
  modifiedPayloads: number;
  cancelledPreopen: number;
  cancelledWrites: number;
  peakPreopenBytes: number;
  peakPreopenDatagrams: number;
  preopenSamples: { sequence: number; copy: 0 | 1; sha256: string; waitMs: number }[];
};
type Row = {
  id: number;
  profile: RelayProfileName;
  openedAtMs: number;
  client: WebSocket | null;
  upstream: WebSocket | null;
  clientToBridge: Direction;
  bridgeToClient: Direction;
  handshake: Timer | null;
  closeGuard: Timer | null;
};

/** Separate proof-only WS relay. Every accepted message remains one complete datagram.
 * The upstream is always loopback, with the exact fixed local server target.
 * No production bridge, transport, RakNet or codec behavior is changed.
 */
export async function createDatagramImpairmentRelay(options: {
  upstreamPort?: number;
  seed?: number;
  limits?: Partial<RelayLimits>;
  profileOverrides?: Partial<Record<RelayProfileName, Readonly<ImpairmentProfile>>>;
} = {}) {
  const limits: Readonly<RelayLimits> = Object.freeze({
    ...CEILINGS, drainTimeoutMs: 2000, closeTimeoutMs: 500, ...options.limits,
  });
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > CEILINGS[key as keyof RelayLimits])
      throw new RangeError(`Invalid or excessive ${key}`);
  }
  const upstreamPort = options.upstreamPort ?? 8765;
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535)
    throw new RangeError("Invalid loopback upstream port");
  const seed = options.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new RangeError("Invalid uint32 seed");
  const upstreamUrl = `ws://127.0.0.1:${upstreamPort}/?target=${TARGET}`;
  const profiles = new Map<RelayProfileName, Readonly<ImpairmentProfile>>();
  const profileNames = Object.keys(DATAGRAM_IMPAIRMENT_PROFILES) as RelayProfileName[];
  for (const name of Object.keys(options.profileOverrides ?? {})) {
    if (!profileNames.includes(name as RelayProfileName)) throw new RangeError("Unknown profile override");
  }
  for (const name of profileNames) {
    const profile: Readonly<ImpairmentProfile> = options.profileOverrides?.[name] ?? DATAGRAM_IMPAIRMENT_PROFILES[name];
    const copy = Object.freeze({ ...profile, ...(profile.lossBurst ? { lossBurst: Object.freeze({ ...profile.lossBurst }) } : {}) });
    // Validate before opening a listener. This empty scheduler owns no timer.
    new DatagramImpairment({
      profile: copy, seed, forward: () => undefined,
      clock: { now: () => 0, setTimer: () => { throw new Error("Unexpected validation timer"); }, clearTimer: () => undefined },
    });
    profiles.set(name, copy);
  }
  const startedMs = performance.now();
  const rows: Row[] = [];
  const timers = new Set<Timer>();
  const errors: string[] = [];
  let mode: "open" | "draining" | "closing" | "closed" = "open";
  let rejectedConnections = 0;
  let receivedDatagrams = 0;
  let receivedBytes = 0;
  let discardedAfterClose = 0;
  let peakPendingBytes = 0;
  let peakPendingDatagrams = 0;
  let serverClosed = false;
  let listenerClosed = false;
  let wsServerClosed = false;
  const rawSockets = new Set<Socket>();
  const rawHandshakes = new Map<Socket, Timer>();
  let life: Timer | null = null;
  let drainDeadline: Timer | null = null;
  let finalCloseGuard: Timer | null = null;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });

  const requestProfile = (requestUrl: string | undefined): RelayProfileName | null => {
    if (requestUrl === undefined) return null;
    let parsed: URL;
    try { parsed = new URL(requestUrl, "ws://127.0.0.1"); } catch { return null; }
    const name = parsed.pathname.slice(1) as RelayProfileName;
    return parsed.origin === "ws://127.0.0.1" && !parsed.hash && profiles.has(name) &&
      parsed.searchParams.size === 1 && parsed.searchParams.get("target") === TARGET ? name : null;
  };
  const listener = createServer((_request, response) => {
    response.writeHead(426, { Connection: "close" });
    response.end("WebSocket proof endpoint only");
  });
  const server = new WebSocketServer({
    server: listener, maxPayload: limits.maxDatagramBytes,
    perMessageDeflate: false,
    verifyClient: (info: { req: IncomingMessage }) => {
      const allowed = mode === "open" && rows.length < limits.maxConnections && requestProfile(info.req.url) !== null;
      if (!allowed) rejectedConnections++;
      return allowed;
    },
  });

  function timer(callback: () => void, delayMs: number): Timer {
    const handle = setTimeout(() => {
      timers.delete(handle);
      try { callback(); inspectSchedulers(); progress(); }
      catch (error) { fail(`timer callback: ${error instanceof Error ? error.message : String(error)}`); }
    }, delayMs);
    timers.add(handle);
    return handle;
  }
  function clear(handle: Timer | null): void {
    if (handle === null) return;
    clearTimeout(handle);
    timers.delete(handle);
  }
  const clock: ImpairmentClock = {
    now: () => performance.now() - startedMs,
    setTimer: (callback, delayMs) => timer(callback, delayMs),
    clearTimer: (handle) => clear(handle as Timer),
  };
  function directions(): Direction[] { return rows.flatMap((row) => [row.clientToBridge, row.bridgeToClient]); }
  function pending() {
    let bytes = 0, datagrams = 0;
    for (const direction of directions()) {
      const state = direction.scheduler.snapshot();
      bytes += state.pendingBytes + direction.preopenBytes;
      datagrams += state.pendingDatagrams + direction.preopen.length;
      for (const write of direction.writes) { bytes += write.bytes; datagrams++; }
    }
    return { bytes, datagrams };
  }
  function budget(bytes: number, datagrams: number): boolean {
    const current = pending();
    return current.bytes + bytes <= limits.maxPendingBytes && current.datagrams + datagrams <= limits.maxPendingDatagrams;
  }
  function peaks(): void {
    const current = pending();
    peakPendingBytes = Math.max(peakPendingBytes, current.bytes);
    peakPendingDatagrams = Math.max(peakPendingDatagrams, current.datagrams);
  }
  function fail(reason: string): void {
    if (mode === "closing" || mode === "closed") return;
    errors.push(reason);
    beginClose(false);
  }
  function inspectSchedulers(): void {
    if (mode === "closing" || mode === "closed") return;
    const failed = directions().find((direction) => ["failed", "expired"].includes(direction.scheduler.snapshot().state));
    if (failed) fail(`scheduler: ${failed.scheduler.snapshot().error ?? "failed"}`);
  }
  function emptyDirection(direction: Direction): boolean {
    return direction.scheduler.snapshot().pendingDatagrams === 0 && direction.preopen.length === 0 && direction.writes.size === 0;
  }
  function cancelDirection(direction: Direction): void {
    direction.scheduler.cancel();
    direction.cancelledPreopen += direction.preopen.length;
    direction.cancelledWrites += direction.writes.size;
    direction.preopen = [];
    direction.preopenBytes = 0;
    direction.writes.clear();
  }
  function completeClose(): void {
    serverClosed = listenerClosed && wsServerClosed;
    if (!serverClosed || rawSockets.size > 0 || rows.some((row) => row.client !== null || row.upstream !== null)) return;
    for (const handle of timers) clearTimeout(handle);
    timers.clear();
    mode = "closed";
    resolveClosed();
  }
  function terminatePeers(): void {
    for (const row of rows) { row.client?.terminate(); row.upstream?.terminate(); }
    for (const socket of rawSockets) socket.destroy();
  }
  function beginClose(graceful: boolean): void {
    if (mode === "closed") return;
    if (mode === "closing") { if (!graceful) terminatePeers(); return; }
    mode = "closing";
    clear(life); life = null;
    clear(drainDeadline); drainDeadline = null;
    for (const row of rows) {
      clear(row.handshake); row.handshake = null;
      clear(row.closeGuard); row.closeGuard = null;
      cancelDirection(row.clientToBridge); cancelDirection(row.bridgeToClient);
      for (const peer of [row.client, row.upstream]) {
        if (!peer) continue;
        if (graceful && peer.readyState === WebSocket.OPEN) peer.close(1000, "Proof relay drained");
        else peer.terminate();
      }
    }
    finalCloseGuard = timer(() => { finalCloseGuard = null; terminatePeers(); }, limits.closeTimeoutMs);
    for (const socket of rawHandshakes.keys()) socket.destroy();
    server.close(() => { wsServerClosed = true; completeClose(); });
    listener.close(() => { listenerClosed = true; completeClose(); });
    completeClose();
  }
  function closeOtherWhenDrained(row: Row, direction: Direction, peer: WebSocket | null): void {
    if (!peer || !emptyDirection(direction)) return;
    if (peer.readyState === WebSocket.CONNECTING) peer.terminate();
    else if (peer.readyState === WebSocket.OPEN) peer.close(1000, "Source drained");
    if (row.closeGuard === null) row.closeGuard = timer(() => {
      row.closeGuard = null; row.client?.terminate(); row.upstream?.terminate();
    }, limits.closeTimeoutMs);
  }
  function progress(): void {
    if (mode === "closing") { completeClose(); return; }
    if (mode === "closed") return;
    for (const row of rows) {
      if (row.client === null) closeOtherWhenDrained(row, row.clientToBridge, row.upstream);
      if (row.upstream === null) closeOtherWhenDrained(row, row.bridgeToClient, row.client);
      if (row.client === null && row.upstream === null) { clear(row.closeGuard); row.closeGuard = null; }
    }
    if (mode === "draining" && pending().datagrams === 0) beginClose(true);
  }
  function send(direction: Direction, destination: WebSocket | null, item: Pending): void {
    if (destination?.readyState !== WebSocket.OPEN) throw new Error("Destination is not open");
    const digest = createHash("sha256").update(item.payload).digest("hex");
    if (digest !== item.metadata.sha256) { direction.modifiedPayloads++; fail("Modified queued datagram"); throw new Error("Modified payload"); }
    if (!budget(item.payload.length, 1)) { fail("Aggregate queue at socket write"); throw new Error("Aggregate budget"); }
    const write: Write = { bytes: item.payload.length };
    direction.writes.add(write);
    peaks();
    destination.send(item.payload, { binary: item.metadata.binary }, (error) => {
      if (!direction.writes.delete(write)) return;
      if (error) { direction.writeFailures++; fail(`socket write: ${error.message}`); }
      else { direction.written++; direction.writtenBytes += write.bytes; }
      progress();
    });
  }
  function makeDirection(row: Row, toBridge: boolean): Direction {
    const directionSeed = (seed + row.id * 2 + (toBridge ? 0 : 1)) >>> 0;
    const profile = profiles.get(row.profile)!;
    const direction: Direction = {
      scheduler: null!, seed: directionSeed, preopen: [], preopenBytes: 0, writes: new Set(),
      written: 0, writtenBytes: 0, writeFailures: 0, modifiedPayloads: 0,
      cancelledPreopen: 0, cancelledWrites: 0,
      peakPreopenBytes: 0, peakPreopenDatagrams: 0, preopenSamples: [],
    };
    direction.scheduler = new DatagramImpairment({ clock, seed: directionSeed, profile,
      limits: { maxDatagramBytes: limits.maxDatagramBytes, maxQueueBytes: limits.maxPendingBytes, maxQueueDatagrams: limits.maxPendingDatagrams },
      forward: (payload, metadata) => {
        const destination = toBridge ? row.upstream : row.client;
        if (destination?.readyState === WebSocket.CONNECTING) {
          if (direction.preopenBytes + payload.length > limits.maxPreopenBytes || direction.preopen.length >= limits.maxPreopenDatagrams || !budget(payload.length, 1)) {
            fail("Pre-open queue budget"); throw new Error("Pre-open queue budget");
          }
          direction.preopen.push({ payload, metadata });
          direction.preopenBytes += payload.length;
          direction.peakPreopenBytes = Math.max(direction.peakPreopenBytes, direction.preopenBytes);
          direction.peakPreopenDatagrams = Math.max(direction.peakPreopenDatagrams, direction.preopen.length);
          peaks();
        } else send(direction, destination, { payload, metadata });
        return undefined;
      },
    });
    return direction;
  }
  function flushPreopen(direction: Direction, peer: WebSocket): void {
    while (direction.preopen.length && mode !== "closing" && mode !== "closed") {
      const item = direction.preopen.shift()!;
      direction.preopenBytes -= item.payload.length;
      if (direction.preopenSamples.length < 256) direction.preopenSamples.push({
        sequence: item.metadata.sequence, copy: item.metadata.copy, sha256: item.metadata.sha256,
        waitMs: clock.now() - item.metadata.deliveredMs,
      });
      try { send(direction, peer, item); }
      catch (error) { fail(`pre-open flush: ${error instanceof Error ? error.message : String(error)}`); }
    }
    progress();
  }
  function receive(direction: Direction, data: RawData, binary: boolean, destination: WebSocket | null): void {
    if (mode !== "open" || destination === null) { discardedAfterClose++; return; }
    const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data;
    if (receivedDatagrams >= limits.maxReceivedDatagrams || receivedBytes + bytes.length > limits.maxReceivedBytes) { fail("Aggregate received traffic budget"); return; }
    receivedDatagrams++; receivedBytes += bytes.length;
    // Reserve the maximum owned copies before allocation; a selected loss may use less.
    const copies = direction.scheduler.snapshot().profile.duplicateRate > 0 ? 2 : 1;
    if (!budget(bytes.length * copies, copies)) { fail("Aggregate queue admission budget"); return; }
    const result = direction.scheduler.enqueue(bytes, binary);
    if (result === "rejected") fail(`scheduler admission: ${direction.scheduler.snapshot().error ?? "closed"}`);
    peaks();
  }

  server.on("connection", (client, request) => {
    const profile = requestProfile(request.url)!;
    const upstream = new WebSocket(upstreamUrl, { maxPayload: limits.maxDatagramBytes, perMessageDeflate: false });
    const row: Row = {
      id: rows.length, profile, openedAtMs: clock.now(), client, upstream, clientToBridge: null!, bridgeToClient: null!, handshake: null, closeGuard: null,
    };
    row.clientToBridge = makeDirection(row, true);
    row.bridgeToClient = makeDirection(row, false);
    rows.push(row);
    row.handshake = timer(() => { row.handshake = null; fail("Upstream handshake timeout"); }, limits.handshakeTimeoutMs);
    client.on("message", (data, binary) => receive(row.clientToBridge, data, binary, row.upstream));
    upstream.on("message", (data, binary) => receive(row.bridgeToClient, data, binary, row.client));
    upstream.on("open", () => { clear(row.handshake); row.handshake = null; flushPreopen(row.clientToBridge, upstream); });
    client.on("error", (error) => { if ((mode === "open" || mode === "draining") && row.upstream !== null) fail(`client: ${error.message}`); });
    upstream.on("error", (error) => { if ((mode === "open" || mode === "draining") && row.client !== null) fail(`upstream: ${error.message}`); });
    client.on("close", () => {
      row.client = null;
      cancelDirection(row.bridgeToClient);
      row.clientToBridge.scheduler.finish();
      progress();
    });
    upstream.on("close", () => {
      clear(row.handshake); row.handshake = null;
      row.upstream = null;
      cancelDirection(row.clientToBridge);
      row.bridgeToClient.scheduler.finish();
      progress();
    });
  });
  listener.on("connection", (socket) => {
    if (mode !== "open" || rawSockets.size >= limits.maxConnections) {
      rejectedConnections++; socket.destroy(); return;
    }
    rawSockets.add(socket);
    rawHandshakes.set(socket, timer(() => {
      rawHandshakes.delete(socket); socket.destroy();
    }, limits.handshakeTimeoutMs));
    socket.on("close", () => {
      clear(rawHandshakes.get(socket) ?? null);
      rawHandshakes.delete(socket); rawSockets.delete(socket); completeClose();
    });
  });
  listener.on("upgrade", (_request, socket) => {
    const incoming = socket as Socket;
    clear(rawHandshakes.get(incoming) ?? null); rawHandshakes.delete(incoming);
  });
  server.on("error", (error) => fail(`listener: ${error.message}`));
  listener.on("error", (error) => fail(`HTTP listener: ${error.message}`));
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  if (address === null || typeof address === "string") { beginClose(false); throw new Error("No local listener address"); }
  life = timer(() => { life = null; fail("Relay lifetime exceeded"); }, limits.maxLifetimeMs);

  return {
    url(profile: RelayProfileName): string {
      if (!profiles.has(profile)) throw new RangeError("Unknown impairment profile");
      return `ws://127.0.0.1:${address.port}/${profile}`;
    },
    snapshot() {
      const current = pending();
      const summarize = (direction: Direction) => ({
        ...direction.scheduler.snapshot(), seed: direction.seed,
        preopenDatagrams: direction.preopen.length, preopenBytes: direction.preopenBytes,
        pendingWrites: direction.writes.size, pendingWriteBytes: [...direction.writes].reduce((sum, write) => sum + write.bytes, 0),
        written: direction.written, writtenBytes: direction.writtenBytes,
        writeFailures: direction.writeFailures, modifiedPayloads: direction.modifiedPayloads,
        cancelledPreopen: direction.cancelledPreopen, cancelledWrites: direction.cancelledWrites,
        peakPreopenBytes: direction.peakPreopenBytes, peakPreopenDatagrams: direction.peakPreopenDatagrams,
        preopenSamples: direction.preopenSamples.map((sample) => ({ ...sample })),
      });
      return {
        host: "127.0.0.1", port: address.port, upstreamUrl, target: TARGET, seed, mode, elapsedMs: clock.now(),
        limits: { ...limits }, errors: [...errors], rejectedConnections,
        receivedDatagrams, receivedBytes, discardedAfterClose,
        pendingBytes: current.bytes, pendingDatagrams: current.datagrams,
        peakPendingBytes, peakPendingDatagrams, ownedTimers: timers.size,
        serverClients: server.clients.size, incomingTcpSockets: rawSockets.size, incomingHandshakes: rawHandshakes.size,
        activeSocketPeers: rows.reduce((sum, row) => sum + Number(row.client !== null) + Number(row.upstream !== null), 0),
        connections: rows.map((row) => ({
          id: row.id, profile: row.profile, openedAtMs: row.openedAtMs, clientClosed: row.client === null, upstreamClosed: row.upstream === null,
          clientToBridge: summarize(row.clientToBridge), bridgeToClient: summarize(row.bridgeToClient),
        })),
      };
    },
    drain(): Promise<void> {
      if (mode === "open") {
        mode = "draining";
        for (const direction of directions()) direction.scheduler.finish();
        drainDeadline = timer(() => { drainDeadline = null; fail("Relay drain timeout"); }, limits.drainTimeoutMs);
        progress();
      }
      return closed;
    },
    close(): Promise<void> { beginClose(false); return closed; },
  };
}
