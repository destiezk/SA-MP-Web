/**
 * Session-liveness evidence (2026-10-30): which transport signals actually end
 * a session today, and how a stalled/frozen page recovers.  Characterization
 * tests — they pin CURRENT behavior with deterministic fakes (fake clock, mock
 * RTCPeerConnection / DataChannel, scripted worker); the report is
 * samp-web/docs/HISTORY.md#session-liveness-2026-10-30.
 *
 * Page-lifecycle freeze is modelled the way client-wire-fixture.ts models a
 * stalled thread: the wall clock (Date.now) jumps while no timer callback ran.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MessageChannel } from 'node:worker_threads';
import { WebSocketServer, type WebSocket } from 'ws';
import { type DatagramPort } from '../raknet/message-port-transport.js';
import { MessageId } from '../raknet/protocol.js';
import { connectedPair } from '../raknet/client-wire-fixture.js';
import {
  connectWebRTCTransport,
  type ConnectWebRTCTransportOptions,
  type RTCDataChannelLike,
  type RTCSignalingPeerConnectionLike,
  type WebRTCConnection,
} from '../raknet/webrtc-transport.js';
import { classifyClose, isRetryableClose } from './close-classification.js';
import { SampWorkerClient, type WorkerLike } from './samp-client.js';

// ---------------------------------------------------------------------------
// RTC fakes: a mock signal bridge, a PC that records every state-event hookup
// ---------------------------------------------------------------------------

class FakeChannel implements RTCDataChannelLike {
  readyState: RTCDataChannelLike['readyState'] = 'connecting';
  binaryType = '';
  bufferedAmount = 0;
  sent: unknown[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  send(data: unknown): void { this.sent.push(data); }
  close(): void { this.readyState = 'closed'; }
  openNow(): void { this.readyState = 'open'; this.onopen?.(undefined); }
  /** The browser-side remote close: the channel flips to closed and fires onclose. */
  remoteClose(): void { this.readyState = 'closed'; this.onclose?.(undefined); }
  remoteError(): void { this.onerror?.(undefined); }
}

type IceState = 'new' | 'checking' | 'connected' | 'completed' | 'disconnected' | 'failed' | 'closed';

class FakePeerConnection implements RTCSignalingPeerConnectionLike {
  readonly channel = new FakeChannel();
  /** Every addEventListener() hookup — the evidence that nothing subscribes to ICE/connection state. */
  readonly listenerTypes: string[] = [];
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: RTCSignalingPeerConnectionLike['onicecandidate'] = null;
  iceConnectionState: IceState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  closeCount = 0;
  createDataChannel(): FakeChannel { return this.channel; }
  async createOffer(): Promise<{ type: string; sdp: string }> { return { type: 'offer', sdp: 'OFFER' }; }
  async setLocalDescription(desc?: { type: string; sdp: string }): Promise<void> { this.localDescription = desc ?? null; }
  async setRemoteDescription(): Promise<void> { setTimeout(() => this.channel.openNow(), 5); }
  async addIceCandidate(): Promise<void> { /* accepted */ }
  addEventListener(type: string): void { this.listenerTypes.push(type); }
  close(): void { this.closeCount++; }
  /** Drive the browser's ICE state machine; fires whichever handler a consumer installed. */
  setIceState(state: IceState): void {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }
}

function startMockSignalBridge(): Promise<{ port: number; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.on('connection', (ws: WebSocket) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type?: string };
        if (msg.type === 'join') ws.send(JSON.stringify({ type: 'joined' }));
        else if (msg.type === 'offer') ws.send(JSON.stringify({ type: 'answer', sdp: 'ANSWER' }));
      });
    });
    wss.on('listening', () => resolve({
      port: (wss.address() as { port: number }).port,
      close: () => new Promise<void>((done) => { for (const c of wss.clients) c.terminate(); wss.close(() => done()); }),
    }));
  });
}

/** The real browser glue (connectWebRTCTransport) over the fake PC + mock bridge, already open. */
async function openRtc(reasons: string[]): Promise<{ rtc: WebRTCConnection; pc: FakePeerConnection; stop: () => Promise<void> }> {
  const bridge = await startMockSignalBridge();
  const pc = new FakePeerConnection();
  const rtc = await connectWebRTCTransport({
    signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=liveness`,
    target: '127.0.0.1:7777',
    iceServers: [],
    createPeerConnection: () => pc,
    timeoutMs: 2000,
    onClose: (reason) => reasons.push(reason),
  });
  return { rtc, pc, stop: async () => { rtc.close(); await bridge.close(); } };
}

// ---------------------------------------------------------------------------
// SampWorkerClient over a fake connectWebRTC (the samp-client-rtc.test.ts pattern)
// ---------------------------------------------------------------------------

const RTC_OPTIONS = { url: 'wss://bridge.test/?signal=room', host: '127.0.0.1', port: 7777, name: 'tester', connectionType: 'webrtc' as const };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

class FakeWorker implements WorkerLike {
  readonly listeners: ((event: { data: unknown }) => void)[] = [];
  terminated = false;
  postMessage(): void { /* the connect message; nothing else is exercised */ }
  terminate(): void { this.terminated = true; }
  addEventListener(_type: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.push(listener); }
  emit(data: unknown): void { for (const listener of this.listeners) listener({ data }); }
}

async function onlineRtcClient(): Promise<{ client: SampWorkerClient; options: ConnectWebRTCTransportOptions; worker: FakeWorker; ports: DatagramPort[] }> {
  const workers: FakeWorker[] = [];
  const ports: DatagramPort[] = [];
  let captured: ConnectWebRTCTransportOptions | null = null;
  const connection = { transport: { onReceive: () => undefined, send: () => undefined }, close: () => undefined } as unknown as WebRTCConnection;
  const client = new SampWorkerClient({
    createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; },
    connectWebRTC: (options) => { captured = options; return Promise.resolve(connection); },
    createMessageChannel: () => {
      const channel = new MessageChannel() as unknown as { port1: DatagramPort; port2: DatagramPort };
      ports.push(channel.port1, channel.port2);
      return channel;
    },
  });
  client.connect(RTC_OPTIONS);
  await flush();
  workers[0]!.emit({ type: 'state', state: { connection: 'online', detail: '', session: 'spawned', players: 1 } });
  assert.equal(client.status().connection, 'online');

  return { client, options: captured!, worker: workers[0]!, ports };
}

// ---------------------------------------------------------------------------
// Scenario 1 — RTC transport liveness
// ---------------------------------------------------------------------------

describe('RTC liveness: which transport signals reach the session', () => {
  describe('negative cases', () => {
    test('ICE disconnected/failed/closed never reach the transport: no handler or listener is installed on the peer connection', async () => {
      const reasons: string[] = [];
      const { rtc, pc, stop } = await openRtc(reasons);
      try {
        assert.equal(rtc.transport.open, true);
        assert.equal(pc.oniceconnectionstatechange, null, 'no iceconnectionstatechange handler');
        assert.equal(pc.onconnectionstatechange, null, 'no connectionstatechange handler');
        assert.deepEqual(pc.listenerTypes, [], 'no addEventListener hookups either');
        for (const state of ['disconnected', 'failed', 'closed'] as const) pc.setIceState(state);
        assert.deepEqual(reasons, [], 'a dead ICE path produces no onClose notification');
        assert.equal(rtc.transport.open, true, 'transport still reports open (the channel did not close)');
        rtc.transport.send(new Uint8Array([1, 2, 3]));
        assert.equal(pc.channel.sent.length, 1, 'sends keep flowing into the (dead) channel');
      } finally { await stop(); }
    });
  });

  describe('positive cases', () => {
    test('a DataChannel close after open reports "WebRTC datachannel closed" once, classified as a retryable webrtc drop', async () => {
      const reasons: string[] = [];
      const { rtc, pc, stop } = await openRtc(reasons);
      try {
        pc.channel.remoteClose();
        pc.channel.remoteClose(); // handlers are detached after the first close
        assert.deepEqual(reasons, ['WebRTC datachannel closed']);
        assert.equal(rtc.transport.open, false);
        assert.equal(pc.closeCount, 1, 'the peer connection is released');
        assert.equal(classifyClose({ detail: reasons[0]!, denied: undefined }), 'webrtc');
        assert.equal(isRetryableClose(classifyClose({ detail: reasons[0]!, denied: undefined })), true);
      } finally { await stop(); }
    });

    test('a DataChannel error after open reports "WebRTC datachannel failed", also retryable', async () => {
      const reasons: string[] = [];
      const { pc, stop } = await openRtc(reasons);
      try {
        pc.channel.remoteError();
        assert.deepEqual(reasons, ['WebRTC datachannel failed']);
        assert.equal(isRetryableClose(classifyClose({ detail: reasons[0]!, denied: undefined })), true);
      } finally { await stop(); }
    });

    test('a signaling-socket loss after open tears the whole established session down with a retryable webrtc reason', async () => {
      const reasons: string[] = [];
      const bridge = await startMockSignalBridge();
      const pc = new FakePeerConnection();
      const rtc = await connectWebRTCTransport({
        signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=signal-loss`, target: '127.0.0.1:7777', iceServers: [],
        createPeerConnection: () => pc, timeoutMs: 2000, onClose: (reason) => reasons.push(reason),
      });
      try {
        await bridge.close(); // terminates the signaling WebSocket from the bridge side
        for (let i = 0; i < 50 && reasons.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(reasons.length, 1);
        assert.match(reasons[0]!, /^WebRTC signaling socket closed/);
        assert.equal(rtc.transport.open, false, 'a healthy DataChannel is closed too — the signal socket is load-bearing');
        assert.equal(isRetryableClose(classifyClose({ detail: reasons[0]!, denied: undefined })), true);
      } finally { rtc.close(); await bridge.close(); }
    });

    test('through the worker client: each remote drop ends the session once, publishes the reason, notifies close callbacks but NOT onStatus', async () => {
      for (const reason of ['WebRTC datachannel closed', 'WebRTC datachannel failed', 'WebRTC signaling socket closed (1006: peer disconnected)']) {
        const { client, options, worker } = await onlineRtcClient();
        try {
          const closes: string[] = [];
          const statuses: string[] = [];
          client.onClose(() => closes.push(client.status().detail));
          client.onStatus((status) => statuses.push(status.connection));
          options.onClose?.(reason);
          options.onClose?.(reason); // a duplicate drop notification is a no-op (generation guard)
          assert.deepEqual(closes, [reason]);
          assert.equal(client.status().connection, 'closed');
          assert.equal(worker.terminated, true, 'the RakNet worker is torn down with the transport');
          assert.deepEqual(statuses, [], 'failRTC bypasses the onStatus fan-out (no consumer depends on it today)');
          assert.equal(isRetryableClose(classifyClose({ detail: client.status().detail, denied: undefined })), true);
        } finally { client.dispose(); }
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Scenario 2 — stalled/frozen page: the RakNet liveness backstop
// ---------------------------------------------------------------------------

const FREEZE_MS = 6 * 60_000;

describe('page freeze/resume: the RakNet liveness backstop', () => {
  describe('negative cases', () => {
    test('a healthy idle session is NOT torn down (control: keepalives are acked for 60 s)', async (context) => {
      const { clock, closed, client } = await connectedPair(context, { timeoutMs: 'worker' });
      clock.advance(60_000);
      assert.equal(closed.length, 0);
      assert.equal(client.connected, true);
    });

    test('a live peer datagram that is processed before the first post-resume tick keeps the session', async (context) => {
      const { clock, server, closed, client } = await connectedPair(context, { timeoutMs: 'worker' });
      clock.advance(200); // acks settled: nothing unacknowledged when the page freezes
      clock.skewMs += FREEZE_MS; // the freeze: the wall clock jumped, no timer callback ran
      server.toClient(Uint8Array.of(MessageId.ID_RECEIVED_STATIC_DATA, 0, 0)); // queued traffic drains first
      clock.advance(25); // first tick after resume
      assert.equal(closed.length, 0, 'receive refreshed the silence window before the detector ran');
      assert.equal(client.connected, true);
    });
  });

  describe('positive cases', () => {
    test('a freeze with nothing queued closes on the FIRST tick after resume: "connection lost (silent peer)", retryable', async (context) => {
      const { clock, closed, client } = await connectedPair(context, { timeoutMs: 'worker' });
      clock.advance(200);
      clock.skewMs += FREEZE_MS;
      clock.advance(25);
      assert.equal(closed.length, 1);
      assert.equal(closed[0]!.reason, 'connection lost (silent peer)');
      assert.equal(client.connected, false);
      assert.equal(isRetryableClose(classifyClose({ detail: closed[0]!.reason, denied: undefined })), true);
    });

    test('a freeze with a reliable message in flight closes on the first tick with the unacknowledged-reliable reason', async (context) => {
      const { clock, server, closed } = await connectedPair(context, { timeoutMs: 'worker' });
      clock.advance(200);
      server.mute = true; // peer gone: the next keepalive is never acked
      clock.advance(5_100); // keepalive queued + sent, unacked
      clock.skewMs += FREEZE_MS;
      clock.advance(25);
      assert.equal(closed.length, 1);
      assert.match(closed[0]!.reason, /^connection lost \(reliable message unacknowledged/);
      assert.equal(classifyClose({ detail: closed[0]!.reason, denied: undefined }), 'connection-lost');
    });

    test('a half-dead transport (peer/ICE path silently dead, channel "open") is detected within the RakNet bound', async (context) => {
      const { clock, server, closed } = await connectedPair(context, { timeoutMs: 'worker' });
      clock.advance(200);
      server.mute = true;
      const mutedAt = clock.nowMs;
      while (closed.length === 0 && clock.nowMs - mutedAt < 60_000) clock.advance(25);
      assert.equal(closed.length, 1);
      const detectedAfterMs = closed[0]!.at - mutedAt;
      assert.ok(detectedAfterMs >= 10_000, `not before the 10 s reliable timeout (got ${detectedAfterMs})`); // measured: 14 795 ms (silence window)
      assert.ok(detectedAfterMs <= 16_000, `within timeoutMs + 5 s silence window (got ${detectedAfterMs})`);
      assert.equal(isRetryableClose(classifyClose({ detail: closed[0]!.reason, denied: undefined })), true);
    });
  });
});
