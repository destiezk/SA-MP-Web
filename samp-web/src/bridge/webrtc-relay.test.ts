/**
 * Bridge-side WebRTC relay tests: the signaling state machine with a mocked
 * peer-connection implementation (node-datachannel never loads here) plus a
 * REAL UDP echo target, and the server.ts signal-room routing (join -> WebRTC
 * endpoint; anything else -> legacy hub) against the full bridge.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { WebSocketServer, type WebSocket } from 'ws';
import WebSocketClient from 'ws';
import {
  createWebRtcRelay,
  type RtcAnswerConnectionLike,
  type RtcCandidateLike,
  type RtcChannelLike,
} from './webrtc-relay.js';
import { startBridge } from './server.js';

function seededBytes(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  let x = seed >>> 0;
  for (let i = 0; i < len; i++) {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    out[i] = (t ^ (t >>> 14)) & 0xff;
  }
  return out;
}

/** ArrayBuffer | view -> bytes (strict-mode friendly new Uint8Array()). */
function viewBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  return data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

class MockChannel implements RtcChannelLike {
  binaryType = '';
  readyState: RtcChannelLike['readyState'] = 'connecting';
  sent: Array<ArrayBuffer | ArrayBufferView | string> = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    if (this.readyState !== 'closed') {
      this.readyState = 'closed';
      this.onclose?.();
    }
  }

  openNow(): void {
    this.readyState = 'open';
    this.onopen?.();
  }

  deliver(data: ArrayBuffer | ArrayBufferView): void {
    this.onmessage?.({ data });
  }
}

class MockAnswerConnection implements RtcAnswerConnectionLike {
  onicecandidate: ((event: { candidate: RtcCandidateLike | null }) => void) | null = null;
  ondatachannel: ((event: { channel: RtcChannelLike }) => void) | null = null;
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescriptions: Array<{ type: string; sdp: string }> = [];
  addedCandidates: RtcCandidateLike[] = [];
  channels: MockChannel[] = [];
  closedCount = 0;

  async setRemoteDescription(desc: { type: string; sdp: string }): Promise<void> {
    this.remoteDescriptions.push(desc);
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: 'answer', sdp: 'v=0 ANSWER' };
  }

  async setLocalDescription(desc?: { type: string; sdp: string }): Promise<void> {
    this.localDescription = desc ?? { type: 'answer', sdp: 'v=0 ANSWER' };
  }

  async addIceCandidate(cand: RtcCandidateLike): Promise<void> {
    this.addedCandidates.push(cand);
  }

  close(): void {
    this.closedCount++;
  }

  /** Test control: the browser's (mocked) channel arrives + opens. */
  acceptChannel(): MockChannel {
    const ch = new MockChannel();
    this.channels.push(ch);
    this.ondatachannel?.({ channel: ch });
    ch.openNow();
    return ch;
  }
}

function mockRtcFactory(): { create: () => MockAnswerConnection; instances: MockAnswerConnection[] } {
  const instances: MockAnswerConnection[] = [];
  return {
    instances,
    create: () => {
      const pc = new MockAnswerConnection();
      instances.push(pc);
      return pc;
    },
  };
}

interface UdpEcho {
  port: number;
  received: Uint8Array[];
  dispose(): void;
}

function startUdpEcho(): Promise<UdpEcho> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const received: Uint8Array[] = [];
    socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      received.push(new Uint8Array(msg));
      socket.send(msg, rinfo.port, rinfo.address); // echo 1:1
    });
    socket.bind(0, '127.0.0.1', () => {
      resolve({ port: socket.address().port, received, dispose: () => socket.close() });
    });
  });
}

/** A ws server that hands raw sockets to a handler (the router normally does). */
interface RawWsServer {
  port: number;
  connections: WebSocket[];
  close(): Promise<void>;
}

function startRawWsServer(onConnection: (ws: WebSocket) => void): Promise<RawWsServer> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const connections: WebSocket[] = [];
    wss.on('connection', (ws: WebSocket) => {
      connections.push(ws);
      onConnection(ws);
    });
    wss.on('listening', () => {
      resolve({
        port: (wss.address() as { port: number }).port,
        connections,
        close: () => new Promise((res) => wss.close(() => res())),
      });
    });
  });
}

interface ClientHandle {
  ws: WebSocket;
  frames: Array<Record<string, unknown>>;
  waitFor(pred: (msg: Record<string, unknown>) => boolean, what: string, ms?: number): Promise<void>;
  send(obj: unknown): void;
  close(): void;
  closedCode(): Promise<number>;
}

function connectClient(port: number): Promise<ClientHandle> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocketClient(`ws://127.0.0.1:${port}/?signal=test`);
    const frames: Array<Record<string, unknown>> = [];
    let closedWith = -1;
    const waiters: Array<{ pred: (msg: Record<string, unknown>) => boolean; resolve: () => void; timer: NodeJS.Timeout; what: string }> = [];
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      frames.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          clearTimeout(waiters[i].timer);
          waiters[i].resolve();
          waiters.splice(i, 1);
        }
      }
    });
    ws.on('close', (code: number) => {
      closedWith = code;
    });
    ws.on('open', () =>
      resolve({
        ws,
        frames,
        waitFor: (pred, what, ms = 3000) =>
          new Promise((res, rej) => {
            const already = frames.find(pred);
            if (already !== undefined) {
              res();
              return;
            }
            const timer = setTimeout(() => rej(new Error(`timeout waiting for ${what}`)), ms);
            waiters.push({ pred, resolve: res, timer, what });
          }),
        send: (obj) => ws.send(JSON.stringify(obj)),
        close: () => ws.close(),
        closedCode: () =>
          new Promise((res) => {
            if (closedWith !== -1) res(closedWith);
            else ws.once('close', (code: number) => res(code));
          }),
      }),
    );
    ws.on('error', (err: Error) => reject(err));
  });
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------------------------------------------------------------------------
// Relay: signaling state machine + 1:1 datagram relay
// ---------------------------------------------------------------------------

test('webrtc relay: join -> offer -> answer -> candidate buffering -> 1:1 UDP relay -> teardown', async () => {
  const udp = await startUdpEcho();
  const factory = mockRtcFactory();
  let server: RawWsServer | null = null;
  server = await startRawWsServer((ws) => {
    relay.handleJoinConnection(ws, 'room', `127.0.0.1:${udp.port}`);
  });
  const relay = createWebRtcRelay({
    createPeerConnection: () => factory.create(),
  });
  const client = await connectClient(server.port);
  try {
    // 1. join acknowledged, endpoint spawned (the router already consumed join)
    await client.waitFor((m) => m.type === 'joined', 'joined');
    assert.equal((client.frames.at(-1) as { target?: string }).target, `127.0.0.1:${udp.port}`);
    assert.equal(relay.sessions().length, 1);
    assert.equal(relay.sessions()[0]?.state, 'awaiting-offer');

    // 2. a candidate BEFORE the offer is buffered, not applied
    client.send({ type: 'candidate', candidate: { candidate: 'early', sdpMid: '0' } });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(factory.instances[0]?.addedCandidates.length, 0, 'candidate buffered pre-offer');

    // 3. offer -> answer
    client.send({ type: 'offer', sdp: 'v=0 OFFER' });
    await client.waitFor((m) => m.type === 'answer', 'answer');
    assert.equal((client.frames.at(-1) as { sdp?: string }).sdp, 'v=0 ANSWER');
    assert.deepEqual(factory.instances[0]?.remoteDescriptions, [{ type: 'offer', sdp: 'v=0 OFFER' }]);
    await waitFor('buffered candidate flushed', () => (factory.instances[0]?.addedCandidates.length ?? 0) === 1);

    // 4. late candidates apply immediately
    client.send({ type: 'candidate', candidate: { candidate: 'late', sdpMid: '0' } });
    await waitFor('late candidate applied', () => (factory.instances[0]?.addedCandidates.length ?? 0) === 2);

    // 5. channel open -> connected; DataChannel message = UDP datagram (1:1, bytes)
    const channel = factory.instances[0]?.acceptChannel() as MockChannel;
    await waitFor('connected state', () => relay.sessions()[0]?.state === 'connected');
    const one = seededBytes(3, 1);
    const big = seededBytes(1472, 42);
    channel.deliver(one);
    channel.deliver(big);
    await waitFor('two datagrams relayed', () => udp.received.length === 2);
    assert.deepEqual([...udp.received[0]], [...one]);
    assert.deepEqual([...udp.received[1]], [...big]);
    assert.equal(relay.sessions()[0]?.dcIn, 2);
    assert.equal(relay.sessions()[0]?.udpOut, 2);

    // 6. UDP reply -> DataChannel message (echo)
    await waitFor('echoes shipped back', () => (channel.sent.length ?? 0) === 2);
    assert.deepEqual([...viewBytes(channel.sent[0] as ArrayBufferView)], [...one]);
    assert.deepEqual([...viewBytes(channel.sent[1] as ArrayBufferView)], [...big]);
    assert.equal(relay.sessions()[0]?.udpIn, 2);
    assert.equal(relay.sessions()[0]?.dcOut, 2);
    assert.ok((relay.sessions()[0]?.localPort ?? 0) > 0, 'udp socket bound');

    // 7. signal-socket close cascades: pc + channel + session torn down
    client.close();
    await waitFor('session removed', () => relay.sessions().length === 0);
    assert.ok((factory.instances[0]?.closedCount ?? 0) >= 1, 'peer connection closed');
  } finally {
    client.close();
    relay.closeAll();
    await server?.close();
    udp.dispose();
  }
});

test('webrtc relay: malformed target is refused with error 4400', async () => {
  const factory = mockRtcFactory();
  const server = await startRawWsServer((ws) => {
    relay.handleJoinConnection(ws, 'room', 'not-a-target');
  });
  const relay = createWebRtcRelay({
    createPeerConnection: () => factory.create(),
  });
  const client = await connectClient(server.port);
  try {
    await client.waitFor((m) => m.type === 'error', 'error frame');
    assert.equal((client.frames.at(-1) as { code?: number }).code, 4400);
    assert.equal(await client.closedCode(), 4400);
  } finally {
    client.close();
    relay.closeAll();
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// server.ts routing: join upgrades to WebRTC; non-join keeps the legacy hub
// ---------------------------------------------------------------------------

test('bridge routing: a join frame creates a WebRTC session on the signal room', async () => {
  const factory = mockRtcFactory();
  const bridge = await startBridge({
    port: 0,
    webrtc: { createPeerConnection: () => factory.create() },
  });
  try {
    const ws = new WebSocketClient(`ws://127.0.0.1:${bridge.port}/?signal=webrtc-room`);
    const frames: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.on('message', (data) => frames.push(JSON.parse(data.toString()) as Record<string, unknown>));
    ws.send(JSON.stringify({ type: 'join', target: '127.0.0.1:7777' }));
    await waitFor('joined', () => frames.some((m) => m.type === 'joined'));
    assert.equal(bridge.webrtcSessions().length, 1);
    assert.equal(bridge.webrtcSessions()[0]?.target, '127.0.0.1:7777');
    ws.close();
    await waitFor('session removed', () => bridge.webrtcSessions().length === 0);
  } finally {
    await bridge.close();
  }
});

test('bridge routing: non-join first frames keep the legacy peer-pairing hub', async () => {
  const factory = mockRtcFactory();
  const bridge = await startBridge({
    port: 0,
    webrtc: { createPeerConnection: () => factory.create() },
  });
  try {
    const a = new WebSocketClient(`ws://127.0.0.1:${bridge.port}/?signal=legacy-room`);
    await new Promise<void>((resolve) => a.once('open', () => resolve()));
    const aFrames: Array<Record<string, unknown>> = [];
    a.on('message', (data) => aFrames.push(JSON.parse(data.toString()) as Record<string, unknown>));
    // first frame is NOT a join -> immediate legacy fallback, frame replayed
    a.send(JSON.stringify({ type: 'hello' }));

    const b = new WebSocketClient(`ws://127.0.0.1:${bridge.port}/?signal=legacy-room`);
    const bFrames: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve) => b.once('open', () => resolve()));
    b.on('message', (data) => bFrames.push(JSON.parse(data.toString()) as Record<string, unknown>));
    b.send(JSON.stringify({ type: 'answer', sdp: 'legacy-answer' }));

    await waitFor('peer-joined announced', () => aFrames.some((m) => m.type === 'peer-joined'));
    // with the room filled, legacy forwarding works verbatim (the pre-join
    // 'hello' replayed to an empty room is gone — same as the plain hub)
    a.send(JSON.stringify({ type: 'offer', sdp: 'legacy' }));
    await waitFor('B saw the offer', () => bFrames.some((m) => m.type === 'offer'));
    await waitFor('A saw the answer', () => aFrames.some((m) => m.type === 'answer'));
    assert.equal(
      factory.instances.length,
      0,
      'legacy pairing must not spawn a WebRTC endpoint',
    );
    assert.equal(bridge.webrtcSessions().length, 0);
    assert.ok(bridge.signalRooms().some((r) => r.id === 'legacy-room' && r.peers === 2));
    a.close();
    b.close();
  } finally {
    await bridge.close();
  }
});
