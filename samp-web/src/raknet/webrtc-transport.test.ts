/**
 * WebRTCTransport tests with mocked RTCPeerConnection / RTCDataChannel (the
 * websocket-transport.test.ts pattern): pre-open queueing, 1:1 byte-exact
 * datagrams, close semantics, backpressure, and the connectWebRTCTransport()
 * signaling glue against an in-process mock signal server.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  connectWebRTCTransport,
  WebRTCTransport,
  DEFAULT_STUN_SERVERS,
  type WebRTCConnection,
  type RTCDataChannelLike,
  type RTCSignalingPeerConnectionLike,
} from './webrtc-transport.js';

/** Deterministic pseudo-random bytes (no flaky test vectors). */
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

class MockDataChannel implements RTCDataChannelLike {
  readyState: RTCDataChannelLike['readyState'];
  binaryType = '';
  bufferedAmount = 0;
  sent: Array<ArrayBuffer | ArrayBufferView | string> = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(state: RTCDataChannelLike['readyState'] = 'connecting') {
    this.readyState = state;
  }

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    if (this.readyState !== 'closed') {
      this.readyState = 'closed';
      this.onclose?.(undefined);
    }
  }

  /** Test controls. */
  openNow(): void {
    this.readyState = 'open';
    this.onopen?.(undefined);
  }

  deliver(data: ArrayBuffer | ArrayBufferView | string): void {
    this.onmessage?.({ data });
  }
}

// ---------------------------------------------------------------------------
// Transport over a mocked channel
// ---------------------------------------------------------------------------

test('datagrams sent before the channel opens are queued and flushed in order', async () => {
  const channel = new MockDataChannel('connecting');
  const peerConnection = {
    createDataChannelCalls: [] as Array<[string, unknown]>,
    closed: false,
    createDataChannel(label: string, opts: unknown): MockDataChannel {
      peerConnection.createDataChannelCalls.push([label, opts]);
      return channel;
    },
    close(): void {
      peerConnection.closed = true;
    },
  };
  const transport = new WebRTCTransport({ peerConnection });
  assert.deepEqual(peerConnection.createDataChannelCalls[0], [
    'raknet',
    { ordered: false, maxRetransmits: 0 },
  ]);
  assert.equal(transport.readyState, 'connecting');
  assert.ok(!transport.open);

  const first = seededBytes(11, 7);
  const second = new Uint8Array([24, 0, 0]); // ID_OPEN_CONNECTION_REQUEST shape
  const third = seededBytes(200, 8);
  transport.send(first);
  transport.send(second);
  transport.send(third);
  assert.equal(channel.sent.length, 0, 'nothing ships while connecting');

  channel.openNow();
  await transport.opened;
  assert.equal(channel.sent.length, 3, 'queue flushed on open');
  assert.deepEqual([...viewBytes(channel.sent[0] as ArrayBufferView)], [...first]);
  assert.deepEqual([...viewBytes(channel.sent[1] as ArrayBufferView)], [...second]);
  assert.deepEqual([...viewBytes(channel.sent[2] as ArrayBufferView)], [...third]);
});

test('one send() = one message, byte-exact both ways, boundaries preserved', async () => {
  const channel = new MockDataChannel('open');
  const transport = new WebRTCTransport({ channel });
  await transport.opened;

  const got: Uint8Array[] = [];
  transport.onReceive((bytes, addr) => {
    assert.equal(addr, 'webrtc');
    got.push(bytes.slice()); // copy: the transport hands out a view
  });

  // outbound: full buffer, subarray view (must be copied), empty, 1472, 1500
  const view = seededBytes(64, 3);
  const payloads: Uint8Array[] = [new Uint8Array(0), view.subarray(8, 40), seededBytes(1472, 42), seededBytes(1500, 0x5eed)];
  for (const p of payloads) transport.send(p);
  assert.equal(channel.sent.length, payloads.length, 'one message per send');
  const sent0 = channel.sent[0] as ArrayBufferView;
  assert.equal(sent0.byteLength, 0, 'empty datagram preserved');
  const sent1 = viewBytes(channel.sent[1] as ArrayBufferView);
  assert.deepEqual([...sent1], [...view.subarray(8, 40)], 'view copied byte-exact');
  for (let i = 2; i < payloads.length; i++) {
    assert.deepEqual([...viewBytes(channel.sent[i] as ArrayBufferView)], [...payloads[i]]);
  }

  // inbound: ArrayBuffer, subarray view, all-zero, string ignored
  channel.deliver(seededBytes(3, 5).buffer as ArrayBuffer);
  channel.deliver(seededBytes(64, 9).subarray(4, 20));
  channel.deliver(new ArrayBuffer(0));
  channel.deliver('{"not":"a datagram"}');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(got.length, 3, 'strings ignored, binaries delivered 1:1');
  assert.deepEqual([...got[0]], [...seededBytes(3, 5)]);
  assert.deepEqual([...got[1]], [...seededBytes(64, 9).subarray(4, 20)]);
  assert.equal(got[2].length, 0);
});

test('backpressure: sends are dropped while bufferedAmount is above the high-water mark', async () => {
  const channel = new MockDataChannel('open');
  const transport = new WebRTCTransport({ channel, sendBufferHighWater: 1024 });
  await transport.opened;

  transport.send(new Uint8Array([1]));
  channel.bufferedAmount = 2048; // over the limit
  transport.send(new Uint8Array([2]));
  channel.bufferedAmount = 0;
  transport.send(new Uint8Array([3]));
  assert.equal(channel.sent.length, 2, 'the middle datagram was dropped like UDP loss');
  assert.deepEqual([...viewBytes(channel.sent[0] as ArrayBufferView)], [1]);
  assert.deepEqual([...viewBytes(channel.sent[1] as ArrayBufferView)], [3]);
});

test('close() stops delivery, drops further sends, closes channel and peer connection once', async () => {
  const channel = new MockDataChannel('open');
  const peerConnection = {
    closedCount: 0,
    createDataChannel: (): MockDataChannel => channel,
    close(): void {
      peerConnection.closedCount++;
    },
  };
  const transport = new WebRTCTransport({ peerConnection: peerConnection as never });
  await transport.opened;

  const got: Uint8Array[] = [];
  transport.onReceive((bytes) => got.push(bytes.slice()));
  transport.send(new Uint8Array([1]));

  transport.close();
  transport.send(new Uint8Array([2])); // must be dropped, not thrown
  channel.deliver(new Uint8Array([3]).buffer);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(channel.sent.length, 1, 'nothing sent after close');
  assert.equal(got.length, 0, 'nothing delivered after close');
  assert.ok(channel.closed);
  assert.equal(peerConnection.closedCount, 1);
  assert.ok(!transport.open);
  transport.close(); // idempotent
  assert.equal(peerConnection.closedCount, 1);
});

test('opened rejects when the channel closes before opening', async () => {
  const channel = new MockDataChannel('connecting');
  const transport = new WebRTCTransport({ channel });
  channel.close(); // the peer hung up before connectivity completed
  await assert.rejects(transport.opened, /datachannel closed/);
});

test('opened rejects on connect timeout and tears the channel down', async () => {
  const channel = new MockDataChannel('connecting');
  const transport = new WebRTCTransport({ channel, connectTimeoutMs: 40 });
  await assert.rejects(transport.opened, /did not open within 40 ms/);
  assert.ok(transport.open === false);
  assert.ok(channel.readyState === 'closed' || channel.closed);
});

// ---------------------------------------------------------------------------
// connectWebRTCTransport() — signaling glue against a mock bridge
// ---------------------------------------------------------------------------

interface MockSignalBridge {
  port: number;
  frames: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

function startMockSignalBridge(): Promise<MockSignalBridge> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const frames: Array<Record<string, unknown>> = [];
    wss.on('connection', (ws: WebSocket) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        frames.push(msg);
        if (msg.type === 'join') {
          ws.send(JSON.stringify({ type: 'joined', target: msg.target }));
        } else if (msg.type === 'offer') {
          ws.send(JSON.stringify({ type: 'answer', sdp: 'v=0 ANSWER' }));
          ws.send(
            JSON.stringify({ type: 'candidate', candidate: { candidate: 'c1', sdpMid: '0' } }),
          );
        }
      });
    });
    wss.on('listening', () => {
      resolve({
        port: (wss.address() as { port: number }).port,
        frames,
        close: () => new Promise((res) => wss.close(() => res())),
      });
    });
  });
}

interface MockSignalingPC extends RTCSignalingPeerConnectionLike {
  channel: MockDataChannel;
  remoteDescriptions: Array<{ type: string; sdp: string }>;
  candidates: Array<{ candidate: string }>;
  createDataChannelCalls: Array<[string, unknown]>;
  closedCount: number;
}

function mockPeerConnectionFactory(): { create: () => MockSignalingPC; instances: MockSignalingPC[] } {
  const instances: MockSignalingPC[] = [];
  return {
    instances,
    create: () => {
      const channel = new MockDataChannel('connecting');
      let localDesc: { type: string; sdp: string } | null = null;
      const pc: MockSignalingPC = {
        channel,
        remoteDescriptions: [],
        candidates: [],
        createDataChannelCalls: [] as Array<[string, unknown]>,
        closedCount: 0,
        onicecandidate: null,
        get localDescription(): { type: string; sdp: string } | null {
          return localDesc;
        },
        createDataChannel(label: string, opts: unknown): MockDataChannel {
          pc.createDataChannelCalls.push([label, opts]);
          return channel;
        },
        async createOffer(): Promise<{ type: string; sdp: string }> {
          return { type: 'offer', sdp: 'v=0 OFFER' };
        },
        async setLocalDescription(desc?: { type: string; sdp: string }): Promise<void> {
          localDesc = desc ?? { type: 'offer', sdp: 'v=0 OFFER' };
          // trickle: the glue must forward whatever ICE we produce
          pc.onicecandidate?.({ candidate: { candidate: 'local-c', sdpMid: '0', sdpMLineIndex: 0 } });
        },
        async setRemoteDescription(desc: { type: string; sdp: string }): Promise<void> {
          pc.remoteDescriptions.push(desc);
          if (desc.sdp === 'v=0 ANSWER') {
            // answer applied -> connectivity "completes" shortly after
            setTimeout(() => channel.openNow(), 20);
          }
        },
        async addIceCandidate(cand: { candidate: string }): Promise<void> {
          pc.candidates.push(cand);
        },
        close(): void {
          pc.closedCount++;
        },
      };
      instances.push(pc);
      return pc;
    },
  };
}

test('connectWebRTCTransport: join -> offer -> answer -> candidate -> open (browser glue)', async () => {
  const bridge = await startMockSignalBridge();
  const factory = mockPeerConnectionFactory();
  let rtc: Awaited<ReturnType<typeof connectWebRTCTransport>> | null = null;
  try {
    rtc = await connectWebRTCTransport({
      signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=room1`,
      target: '127.0.0.1:7777',
      iceServers: [],
      createPeerConnection: (_config: unknown) => factory.create(),
      timeoutMs: 2000,
    });

    // join goes first; offer and candidates trickle in arbitrary order
    assert.equal(bridge.frames[0]?.type, 'join');
    assert.equal((bridge.frames[0] as { target?: string }).target, '127.0.0.1:7777');
    const offer = bridge.frames.find((m) => m.type === 'offer') as { sdp?: string };
    assert.equal(offer.sdp, 'v=0 OFFER');
    assert.ok(bridge.frames.some((m) => m.type === 'candidate'), 'our ICE candidate was forwarded');

    const pc = factory.instances[0];
    assert.deepEqual(pc.createDataChannelCalls[0], ['raknet', { ordered: false, maxRetransmits: 0 }]);
    assert.deepEqual(pc.remoteDescriptions, [{ type: 'answer', sdp: 'v=0 ANSWER' }]);
    assert.deepEqual(pc.candidates, [{ candidate: 'c1', sdpMid: '0' }]);

    assert.ok(rtc.transport.open);
    // datagrams flow 1:1 on the resolved transport
    const got: Uint8Array[] = [];
    rtc.transport.onReceive((bytes) => got.push(bytes.slice()));
    rtc.transport.send(new Uint8Array([7, 7, 7]));
    pc.channel.deliver(new Uint8Array([9]).buffer as ArrayBuffer);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([...viewBytes(pc.channel.sent[0] as ArrayBufferView)], [7, 7, 7]);
    assert.deepEqual([...got[0]], [9]);

    rtc.close();
    assert.ok(pc.closedCount >= 1 || pc.channel.closed, 'transport closed its peer connection');
  } finally {
    rtc?.close(); // never leave the signal socket open (wss.close waits for it)
    await bridge.close();
  }
});

test('connectWebRTCTransport: a bridge error reply rejects the connect', async () => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const port = (wss.address() as { port: number }).port;
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as { type?: string };
      if (msg.type === 'join') {
        ws.send(JSON.stringify({ type: 'error', code: 4403, message: 'target not allowed' }));
      }
    });
  });
  const factory = mockPeerConnectionFactory();
  try {
    await assert.rejects(
      connectWebRTCTransport({
        signalUrl: `ws://127.0.0.1:${port}/?signal=room2`,
        target: '10.0.0.1:7777',
        iceServers: [],
        createPeerConnection: () => factory.create(),
        timeoutMs: 2000,
      }),
      /target not allowed/,
    );
  } finally {
    await new Promise<void>((res) => wss.close(() => res()));
  }
});

test('STUN defaults are public Google servers and can be overridden', () => {
  assert.ok(DEFAULT_STUN_SERVERS.length >= 3);
  for (const s of DEFAULT_STUN_SERVERS) assert.match(s, /^stun:stun\d?\.l\.google\.com:19302$/);
});

test('explicit close while opening settles opened instead of leaving a pending future', async () => {
  const channel = new MockDataChannel('connecting');
  const transport = new WebRTCTransport({ channel });
  transport.close();
  await assert.rejects(transport.opened, /datachannel closed/);
});

test('connectWebRTCTransport: abort during an unfinished offer closes signal, channel and PC promptly', async () => {
  const bridge = await startMockSignalBridge();
  const factory = mockPeerConnectionFactory();
  const abort = new AbortController();
  let started!: () => void;
  const offerStarted = new Promise<void>((resolve) => { started = resolve; });
  try {
    const opening = connectWebRTCTransport({
      signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=abort`, target: '127.0.0.1:7777', signal: abort.signal,
      createPeerConnection: () => {
        const pc = factory.create();
        pc.createOffer = () => { started(); return new Promise(() => {}); };
        return pc;
      }, timeoutMs: 2000,
    });
    await offerStarted;
    abort.abort();
    await assert.rejects(opening, /cancelled/);
    assert.equal(factory.instances[0].closedCount, 1);
    assert.equal(factory.instances[0].channel.closed, true);
    assert.equal(factory.instances[0].onicecandidate, null);
  } finally { abort.abort(); await bridge.close(); }
});

test('connectWebRTCTransport: invalid remote SDP rejects and cleans up rather than waiting for channel timeout', async () => {
  const bridge = await startMockSignalBridge();
  const factory = mockPeerConnectionFactory();
  try {
    await assert.rejects(connectWebRTCTransport({
      signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=bad-answer`, target: '127.0.0.1:7777',
      createPeerConnection: () => {
        const pc = factory.create();
        pc.setRemoteDescription = async () => { throw new Error('invalid SDP'); };
        return pc;
      }, timeoutMs: 2000,
    }), /answer failed: Error: invalid SDP/);
    assert.equal(factory.instances[0].closedCount, 1);
    assert.equal(factory.instances[0].channel.closed, true);
  } finally { await bridge.close(); }
});

test('connectWebRTCTransport: signaling close after opening closes RTC and reports one lifecycle failure', async () => {
  const bridge = await startMockSignalBridge();
  const factory = mockPeerConnectionFactory();
  const reasons: string[] = [];
  let rtc: WebRTCConnection | null = null;
  try {
    rtc = await connectWebRTCTransport({
      signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=closed-signal`, target: '127.0.0.1:7777',
      createPeerConnection: factory.create, timeoutMs: 2000, onClose: (reason) => reasons.push(reason),
    });
    rtc.signal.close();
    rtc.close();
    assert.equal(rtc.transport.open, false);
    assert.equal(factory.instances[0].closedCount, 1);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /signaling socket closed/);
  } finally { rtc?.close(); await bridge.close(); }
});

test('connectWebRTCTransport: channel constructor failure still closes the allocated peer connection', async () => {
  const bridge = await startMockSignalBridge();
  const factory = mockPeerConnectionFactory();
  try {
    await assert.rejects(connectWebRTCTransport({
      signalUrl: `ws://127.0.0.1:${bridge.port}/?signal=bad-channel`, target: '127.0.0.1:7777',
      createPeerConnection: () => {
        const pc = factory.create();
        pc.createDataChannel = () => { throw new Error('channel creation failed'); };
        return pc;
      }, timeoutMs: 2000,
    }), /channel creation failed/);
    assert.equal(factory.instances[0].closedCount, 1);
  } finally { await bridge.close(); }
});
