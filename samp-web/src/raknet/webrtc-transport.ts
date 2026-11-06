/**
 * WebRTC transport for the RakNet client — the production browser path.
 *
 * Implements the Transport interface (transport.ts) over an RTCPeerConnection
 * DataChannel configured unordered + unreliable:
 *
 *     { ordered: false, maxRetransmits: 0 }
 *
 * which is the closest a browser gets to UDP — no delivery guarantee, no
 * ordering, per-message boundaries preserved.  One send() = exactly one SCTP
 * message = one datagram equivalent, the same framing contract the WebSocket
 * transport gives (websocket-transport.ts) and the bridge relays 1:1 onto UDP.
 * Everything above the transport (RakNet reliability, splits, ACKs) is
 * transport-agnostic, so the server cannot tell which path a client used.
 *
 * Signaling (how two peers find each other before the DataChannel exists):
 * the bridge's WebSocket signal rooms (src/bridge/signal.ts + webrtc-relay.ts).
 * The browser joins a room, sends {"type":"join","target":HOST:PORT}, and the
 * BRIDGE answers the offer; on DataChannel open the bridge owns a UDP socket
 * to the SA-MP server.  connectWebRTCTransport() below is the complete browser
 * side of that dance (offer/answer + trickle ICE over the signal room).
 *
 *   browser tab ── DataChannel (unordered/unreliable, DTLS/SCTP) ── bridge ── UDP ── SA-MP server
 *        │                                                                   (webrtc-relay.ts)
 *        └── ws://HOST:PORT/?signal=ROOM (JSON: join/offer/answer/candidate)
 *
 * Types are structural (RTCDataChannelLike / RTCPeerConnectionLike): no DOM
 * lib required, tests drive mocks, and Node can stand in for the browser via
 * node-datachannel's polyfill (what `npm run connect:webrtc` does).
 */
import type { Transport } from './transport.js';
import { SignalClient, type SignalClientMessage } from '../bridge/signal.js';

// ---------------------------------------------------------------------------
// Structural WebRTC shapes (browser-compatible subsets)
// ---------------------------------------------------------------------------

/** Structural subset of RTCDataChannel this transport needs (browser shape). */
export interface RTCDataChannelLike {
  readyState: 'connecting' | 'open' | 'closing' | 'closed';
  binaryType: string;
  readonly bufferedAmount: number;
  send(data: ArrayBuffer | ArrayBufferView | string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** Structural subset of RTCPeerConnection used to create the channel. */
export interface RTCPeerConnectionLike {
  createDataChannel(
    label: string,
    options?: { ordered?: boolean; maxRetransmits?: number; maxPacketLifeTime?: number },
  ): RTCDataChannelLike;
  close(): void;
}

/** SDP description (offer/answer) as serialized over the signal room. */
export interface RTCSessionDescriptionLike {
  type: string;
  sdp: string;
}

/** Trickle-ICE candidate as serialized over the signal room. */
export interface RTCIceCandidateLike {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

/** Full browser-shaped peer connection the signaling glue drives. */
export interface RTCSignalingPeerConnectionLike extends RTCPeerConnectionLike {
  createOffer(): Promise<RTCSessionDescriptionLike>;
  setLocalDescription(desc?: RTCSessionDescriptionLike): Promise<void>;
  setRemoteDescription(desc: RTCSessionDescriptionLike): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateLike): Promise<void>;
  readonly localDescription: RTCSessionDescriptionLike | null;
  onicecandidate: ((event: { candidate: RTCIceCandidateLike | null }) => void) | null;
}

/** Constructs a peer connection from an RTCConfiguration-shaped object. */
export type RTCPeerConnectionFactory = (config: {
  iceServers: Array<{ urls: string | string[] }>;
}) => RTCSignalingPeerConnectionLike;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Public Google STUN servers; enough to discover server-reflexive candidates. */
export const DEFAULT_STUN_SERVERS: readonly string[] = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun3.l.google.com:19302',
  'stun:stun4.l.google.com:19302',
];

export interface WebRTCTransportOptions {
  /** Use an already-negotiated DataChannel (created by your own signaling). */
  channel?: RTCDataChannelLike;
  /** Or let the transport create the channel on this peer connection. */
  peerConnection?: RTCPeerConnectionLike;
  /** Channel label when creating from a peer connection (default "raknet"). */
  channelLabel?: string;
  /** Reported MTU (default 1500 — the same wire budget the server enforces). */
  mtu?: number;
  /**
   * Drop sends while the channel's bufferedAmount is above this (default
   * 256 KiB).  SCTP buffers unboundedly; dropping mirrors UDP loss, which the
   * RakNet layer above is built to absorb (retransmits for reliable messages,
   * sequenced drop for sync packets).
   */
  sendBufferHighWater?: number;
  /** Upper bound on datagrams queued before the channel opens (default 512). */
  maxQueued?: number;
  /** Fail `opened` if the channel never opens (default 15 s, like the WS transport). */
  connectTimeoutMs?: number;
  /** Notification when the remote channel closes or fails. */
  onClose?: (reason: string) => void;
}

export interface ConnectWebRTCTransportOptions {
  /** Cancel a pending negotiation or close an established connection. */
  signal?: AbortSignal;
  /** Remote channel/signaling failure after opening. */
  onClose?: (reason: string) => void;
  /** Signal room URL on the bridge: ws://HOST:PORT/?signal=ROOM */
  signalUrl: string;
  /** SA-MP server the BRIDGE should relay to: "host:port" (allowlist-checked there). */
  target: string;
  /** STUN server URLs (default DEFAULT_STUN_SERVERS; empty array = host candidates only). */
  iceServers?: string[];
  /** Peer-connection factory (default: the global RTCPeerConnection — the browser). */
  createPeerConnection?: RTCPeerConnectionFactory;
  /** Signal-room / open deadline per stage (default 10 s; channel open 15 s). */
  timeoutMs?: number;
  /** Reported MTU (default 1500). */
  mtu?: number;
  /** Upper bound on datagrams queued before the channel opens (default 512). */
  maxQueued?: number;
}

/** Result of connectWebRTCTransport(): an open transport plus its plumbing. */
export interface WebRTCConnection {
  transport: WebRTCTransport;
  /** The signal-room WebSocket client (close() it to release the room). */
  signal: SignalClient;
  peerConnection: RTCSignalingPeerConnectionLike;
  /** Close everything (transport + signal). Idempotent. */
  close(): void;
}

/** Queued datagrams are copied — callers may reuse their buffers. */
function copy(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null; // strings are not part of the protocol
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export class WebRTCTransport implements Transport {
  readonly mtu: number;
  /** Peer description reported to onReceive (there is no addressable peer). */
  readonly addr: string;

  /** Resolves once the DataChannel is open; rejects if it closes/fails first. */
  readonly opened: Promise<void>;

  private channel: RTCDataChannelLike;
  private peerConnection: RTCPeerConnectionLike | null;
  private cb: ((bytes: Uint8Array, addr: string) => void) | null = null;
  private queue: Uint8Array[] = [];
  private closed = false;
  private openSettled = false;
  private failOpen: ((error: Error) => void) | null = null;
  private readonly highWater: number;
  private readonly maxQueued: number;

  constructor(opts: WebRTCTransportOptions, addr = 'webrtc') {
    this.mtu = opts.mtu ?? 1500;
    this.highWater = opts.sendBufferHighWater ?? 256 * 1024;
    this.maxQueued = opts.maxQueued ?? 512;
    this.addr = addr;

    if (opts.channel !== undefined) {
      this.channel = opts.channel;
      this.peerConnection = null;
    } else if (opts.peerConnection !== undefined) {
      this.peerConnection = opts.peerConnection;
      // unordered + unreliable: the UDP-like configuration. maxRetransmits: 0
      // disables retransmission entirely; ordered: false removes head-of-line
      // blocking between messages.
      this.channel = this.peerConnection.createDataChannel(opts.channelLabel ?? 'raknet', {
        ordered: false,
        maxRetransmits: 0,
      });
    } else {
      throw new Error('WebRTCTransport requires { channel } or { peerConnection }');
    }

    this.channel.binaryType = 'arraybuffer';

    this.opened = new Promise<void>((resolve, reject) => {
      const settle = (err: Error | null) => {
        if (this.openSettled) return;
        this.openSettled = true;
        clearTimeout(connectTimer);
        if (err !== null) {
          this.queue = [];
          reject(err);
          return;
        }
        const queued = this.queue;
        this.queue = [];
        for (const bytes of queued) this.sendRaw(bytes);
        resolve();
      };
      this.failOpen = (error) => settle(error);
      const connectTimer = setTimeout(() => {
        // still not open after connectTimeoutMs: pull the plug; the RakNet
        // layer above sees silence and fails its own deadline
        settle(new Error(`datachannel did not open within ${opts.connectTimeoutMs ?? 15_000} ms`));
        this.close();
      }, opts.connectTimeoutMs ?? 15_000);

      this.channel.onopen = () => settle(null);
      this.channel.onclose = () => {
        settle(new Error('datachannel closed'));
        this.close();
        opts.onClose?.('WebRTC datachannel closed');
      };
      if (this.channel.readyState === 'open') {
        // handed an already-open channel (signaling finished earlier)
        settle(null);
      }
    });
    // a caller that never awaits `opened` must not get an unhandled rejection
    void this.opened.catch(() => undefined);

    this.channel.onmessage = (event: { data: unknown }) => {
      const bytes = toBytes(event.data);
      if (bytes !== null && this.cb !== null) this.cb(bytes, this.addr);
    };
    this.channel.onerror = () => {
      this.close();
      opts.onClose?.('WebRTC datachannel failed');
    };
  }

  get readyState(): RTCDataChannelLike['readyState'] {
    return this.channel.readyState;
  }

  get open(): boolean {
    return this.channel.readyState === 'open' && !this.closed;
  }

  send(bytes: Uint8Array): void {
    if (this.closed) return;
    if (this.channel.readyState === 'connecting') {
      if (this.queue.length < this.maxQueued) this.queue.push(copy(bytes));
      return; // beyond the cap: drop — datagram loss, RakNet retransmits
    }
    if (this.channel.readyState !== 'open') return;
    this.sendRaw(bytes);
  }

  private sendRaw(bytes: Uint8Array): void {
    if (this.channel.bufferedAmount > this.highWater) return; // backpressure -> loss
    // send the view only when it covers its whole buffer; otherwise copy so
    // every implementation ships exactly `bytes`
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      this.channel.send(bytes);
    } else {
      this.channel.send(copy(bytes));
    }
  }

  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void {
    this.cb = cb;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failOpen?.(new Error('datachannel closed'));
    this.queue = [];
    this.channel.onopen = null;
    this.channel.onclose = null;
    this.channel.onerror = null;
    this.channel.onmessage = null; // a straggler event must not reach onReceive
    try {
      this.channel.close();
    } catch {
      /* already closed */
    }
    if (this.peerConnection !== null) {
      try {
        this.peerConnection.close();
      } catch {
        /* already closed */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Full browser signaling: join a bridge signal room, offer, answer, ICE
// ---------------------------------------------------------------------------

/** {type:"answer",sdp} from the signal stream, or null if not one. */
function asAnswer(msg: SignalClientMessage): { sdp: string } | null {
  const m = msg as { type?: unknown; sdp?: unknown };
  return m.type === 'answer' && typeof m.sdp === 'string' ? { sdp: m.sdp } : null;
}

/** {type:"candidate",candidate} from the signal stream, or null if not one. */
function asCandidate(msg: SignalClientMessage): RTCIceCandidateLike | null {
  const c = (msg as { type?: unknown; candidate?: { candidate?: unknown } });
  if (c.type !== 'candidate' || typeof c.candidate?.candidate !== 'string') return null;
  return c.candidate as RTCIceCandidateLike;
}

/** "stun:host" strings -> RTCConfiguration iceServers entries. */
function normalizeIceServers(iceServers: string[] | undefined): Array<{ urls: string }> {
  return [...(iceServers ?? DEFAULT_STUN_SERVERS)].map((url) => ({ urls: url }));
}

/** Read the global RTCPeerConnection (browser) — absent in plain Node. */
function globalPeerConnectionFactory(): RTCPeerConnectionFactory {
  const ctor = (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection;
  if (typeof ctor !== 'function') {
    throw new Error(
      'no global RTCPeerConnection (not a browser?) — pass createPeerConnection explicitly',
    );
  }
  return ((config: unknown) => new (ctor as new (c: unknown) => unknown)(config)) as unknown as RTCPeerConnectionFactory;
}

/**
 * The complete browser connect path (initiator role — the bridge answers):
 *
 *   1. open the signal-room WebSocket (bridge)
 *   2. {"type":"join","target":"host:port"}  -> bridge validates the allowlist
 *      and spawns its answerer; it replies {"type":"joined"}
 *   3. createDataChannel("raknet", {ordered:false, maxRetransmits:0})
 *      (the channel rides IN the offer SDP)
 *   4. createOffer + setLocalDescription -> {"type":"offer","sdp"}
 *   5. apply {"type":"answer","sdp"} and every {"type":"candidate"} as they
 *      trickle (candidates that arrive before the answer are buffered)
 *   6. resolve once the DataChannel opens; datagrams sent before that were
 *      queued inside the transport and flush in order on open
 */
export async function connectWebRTCTransport(
  opts: ConnectWebRTCTransportOptions,
): Promise<WebRTCConnection> {
  if (opts.signal?.aborted) throw new Error('WebRTC connection cancelled');
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const createPeerConnection = opts.createPeerConnection ?? globalPeerConnectionFactory();
  const signal = new SignalClient(opts.signalUrl, { timeoutMs });
  let transport: WebRTCTransport | null = null;
  let peerConnection: RTCSignalingPeerConnectionLike | null = null;
  let closed = false;
  let connected = false;
  let rejectFailure!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
  // A rejection remains observed even after the final race resolved successfully.
  void failure.catch(() => undefined);
  const cancel = (error: Error): void => {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    opts.signal?.removeEventListener('abort', onAbort);
    if (peerConnection) peerConnection.onicecandidate = null;
    rejectFailure(error); // preserve the signaling error before teardown rejects opened
    if (transport) transport.close();
    else peerConnection?.close(); // constructor failure still owns a native PC
    signal.close();
    if (connected) opts.onClose?.(error.message);
  };
  const onAbort = (): void => cancel(new Error('WebRTC connection cancelled'));
  const deadline = setTimeout(() => cancel(new Error(`WebRTC negotiation timed out after ${timeoutMs + 5000} ms`)), timeoutMs + 5000);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  signal.onClose((reason) => cancel(new Error(reason)));
  const stage = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, failure]);
  try {
    await stage(signal.waitOpen());
    peerConnection = createPeerConnection({ iceServers: normalizeIceServers(opts.iceServers) });
    const pc = peerConnection;
    transport = new WebRTCTransport({
      peerConnection: pc,
      mtu: opts.mtu,
      maxQueued: opts.maxQueued,
      connectTimeoutMs: timeoutMs + 5000,
      onClose: (reason) => cancel(new Error(reason)),
    });
    let resolveJoined!: () => void;
    const joined = new Promise<void>((resolve) => { resolveJoined = resolve; });
    const pendingCandidates: RTCIceCandidateLike[] = [];
    let remoteDescriptionSet = false;
    let answerReceived = false;
    let candidateCount = 0;
    const addCandidate = (candidate: RTCIceCandidateLike): void => {
      if (!closed) void pc.addIceCandidate(candidate).catch((error: unknown) => cancel(new Error(`WebRTC ICE failed: ${String(error)}`)));
    };
    signal.onMessage((message) => {
      if (closed) return;
      if (message.type === 'joined') resolveJoined();
      if (message.type === 'error' || message.type === 'peer-left') {
        cancel(new Error(`WebRTC signaling: ${String((message as { message?: unknown }).message ?? 'bridge left the signal room')}`));
        return;
      }
      const answer = asAnswer(message);
      if (answer && !answerReceived) {
        answerReceived = true;
        void pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp }).then(() => {
          if (closed) return;
          remoteDescriptionSet = true;
          for (const candidate of pendingCandidates.splice(0)) addCandidate(candidate);
        }).catch((error: unknown) => cancel(new Error(`WebRTC answer failed: ${String(error)}`)));
      }
      const candidate = asCandidate(message);
      if (candidate) {
        if (++candidateCount > 256) {
          cancel(new Error('WebRTC signaling exceeded ICE candidate limit'));
        } else if (remoteDescriptionSet) {
          addCandidate(candidate);
        } else {
          pendingCandidates.push(candidate);
        }
      }
    });
    signal.send({ type: 'join', target: opts.target });
    await stage(joined);
    pc.onicecandidate = (event) => {
      if (!closed && event.candidate) signal.send({ type: 'candidate', candidate: {
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid ?? null,
        sdpMLineIndex: event.candidate.sdpMLineIndex ?? null,
      } });
    };
    const offer = await stage(pc.createOffer());
    await stage(pc.setLocalDescription(offer));
    signal.send({ type: 'offer', sdp: pc.localDescription?.sdp ?? offer.sdp });
    await stage(transport.opened);
    connected = true;
    clearTimeout(deadline);
    return { transport, signal, peerConnection: pc, close: () => cancel(new Error('WebRTC connection closed')) };
  } catch (error) {
    cancel(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}
