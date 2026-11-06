/**
 * Bridge-side WebRTC endpoint: the answerer half of a signal room.
 *
 * A browser (or the Node demo stand-in) joins a signal room and sends
 * {"type":"join","target":"host:port"}; server.ts routes that connection here.
 * This module then plays the WebRTC ANSWERER:
 *
 *   browser                                     bridge (this module)
 *   ------                                      -----
 *   ws connect  ?signal=ROOM
 *   --> {"type":"join","target":HOST:PORT}      validate target; spawn answerer
 *   <-- {"type":"joined","target":...}
 *   --> {"type":"offer","sdp"}                  setRemoteDescription+answer
 *   <-- {"type":"answer","sdp"}
 *   <--> {"type":"candidate",...} (trickle ICE, both directions)
 *   === DataChannel open ===                    create a CONNECTED UDP socket
 *                                               to HOST:PORT (1:1 datagram
 *                                               relay, same semantics as the
 *                                               plain-WS RelaySession)
 *
 * Semantics (identical to the WS relay path): one DataChannel message = one
 * UDP datagram to the target; one UDP datagram = one DataChannel message; no
 * reordering, no coalescing, binary-only (string messages are dropped).
 * Teardown is cascade: WS close, channel close, peer connection failure or
 * idle timeout (idleTimeoutMs, traffic in any direction resets it) close the
 * other two sides too.
 *
 * node-datachannel note: Node has no built-in WebRTC.  The production factory
 * (wired in server.ts's CLI) is node-datachannel's W3C-shaped polyfill
 * ("node-datachannel/polyfill" — prebuilt native libdatachannel).  The factory
 * is INJECTED so tests drive pure mocks and the WS-only bridge never loads the
 * native module.
 */
import dgram from 'node:dgram';
import type { WebSocket as WsSocket } from 'ws';
import { MAX_DATAGRAM, parseTargetParam, type TargetAddr } from './server.js';

// ---------------------------------------------------------------------------
// Structural shapes the relay needs from a peer-connection implementation
// ---------------------------------------------------------------------------

/** DataChannel as seen by the ANSWERER (arrives via ondatachannel). */
export interface RtcChannelLike {
  binaryType: string;
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed';
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: ArrayBuffer | ArrayBufferView | string): void;
  close(): void;
}

export interface RtcCandidateLike {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

/** Peer connection in the answerer role (browser-shaped API). */
export interface RtcAnswerConnectionLike {
  onicecandidate: ((event: { candidate: RtcCandidateLike | null }) => void) | null;
  ondatachannel: ((event: { channel: RtcChannelLike }) => void) | null;
  readonly localDescription: { type: string; sdp: string } | null;
  setRemoteDescription(desc: { type: string; sdp: string }): Promise<void>;
  createAnswer(): Promise<{ type: string; sdp: string }>;
  setLocalDescription(desc?: { type: string; sdp: string }): Promise<void>;
  addIceCandidate(candidate: RtcCandidateLike): Promise<void>;
  close(): void;
}

/** Creates the answerer peer connection (polyfill in production, mock in tests). */
export type RtcConnectionFactory = (config: { iceServers: Array<{ urls: string }> }) => RtcAnswerConnectionLike;

// ---------------------------------------------------------------------------
// Options / stats
// ---------------------------------------------------------------------------

export interface WebRtcRelayOptions {
  /** Peer-connection factory (node-datachannel polyfill in production). */
  createPeerConnection: RtcConnectionFactory;
  /** ICE servers for the bridge side (default: none — host candidates only). */
  iceServers?: string[];
  /** Close sessions idle longer than this (default 60 s, like the WS relay). */
  idleTimeoutMs?: number;
  /** Wait this long for the offer after a join (default 15 s). */
  offerTimeoutMs?: number;
  /** Diagnostic logger. */
  log?: (...args: unknown[]) => void;
}

export type WebRtcSessionState = 'awaiting-offer' | 'answering' | 'connected' | 'closed';

export interface WebRtcSessionStats {
  id: number;
  /** Signal room this endpoint was paired in. */
  room: string;
  /** Relay target as host:port. */
  target: string;
  state: WebRtcSessionState;
  /** Local UDP port once connected (0 before). */
  localPort: number;
  connectedAt: number;
  /** JSON signal frames received/sent on the room socket. */
  signalIn: number;
  signalOut: number;
  /** DataChannel messages received from / sent to the peer. */
  dcIn: number;
  dcOut: number;
  /** UDP datagrams relayed to / received from the target. */
  udpOut: number;
  udpIn: number;
}

export interface WebRtcRelay {
  /** Route a ?signal= connection whose first frame was a join with a target. */
  handleJoinConnection(ws: WsSocket, room: string, target: string, connectHost?: string): void;
  /** Live snapshot of endpoint counters. */
  sessions(): WebRtcSessionStats[];
  /** Tear every endpoint down (bridge shutdown). */
  closeAll(code?: number, reason?: string): void;
}

function sendJson(ws: WsSocket, msg: unknown): boolean {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
    return true;
  }
  return false;
}

function toBuffer(data: unknown): Buffer | null {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null; // string DataChannel messages are not part of the protocol
}

let nextWebRtcSessionId = 1;

/**
 * One browser peer ⇄ one UDP target, over a WebRTC DataChannel the bridge
 * answered.  Mirrors server.ts's RelaySession (connected UDP socket, bounded
 * pre-connect queue, idle timer) with the WebSocket leg replaced by SCTP.
 */
class WebRtcEndpoint {
  readonly stats: WebRtcSessionStats;

  private pc: RtcAnswerConnectionLike;
  private socket = dgram.createSocket('udp4');
  private idleTimer: NodeJS.Timeout | null = null;
  private udpReady = false;
  /** DataChannel messages that arrived before the UDP socket connected. */
  private pending: Buffer[] = [];
  /** ICE candidates that arrived before the offer. */
  private pendingCandidates: RtcCandidateLike[] = [];
  private remoteOfferSet = false;
  private channel: RtcChannelLike | null = null;
  private closed = false;
  private readonly idleTimeoutMs: number;
  private readonly log: (...args: unknown[]) => void;
  private readonly onEnd: (endpoint: WebRtcEndpoint) => void;

  constructor(
    private readonly ws: WsSocket,
    private readonly room: string,
    target: TargetAddr,
    opts: WebRtcRelayOptions,
    onEnd: (endpoint: WebRtcEndpoint) => void,
    /** Address the UDP socket connects to (the resolved IPv4 when the gateway enforces a target policy). */
    connectHost: string = target.host,
  ) {
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 60_000;
    this.log = opts.log ?? (() => undefined);
    this.onEnd = onEnd;
    this.stats = {
      id: nextWebRtcSessionId++,
      room,
      target: `${target.host}:${target.port}`,
      state: 'awaiting-offer',
      localPort: 0,
      connectedAt: Date.now(),
      signalIn: 0,
      signalOut: 0,
      dcIn: 0,
      dcOut: 0,
      udpOut: 0,
      udpIn: 0,
    };

    this.pc = opts.createPeerConnection({
      iceServers: [...(opts.iceServers ?? [])].map((url) => ({ urls: url })),
    });
    this.pc.onicecandidate = (ev) => {
      if (ev.candidate !== null) {
        if (sendJson(this.ws, { type: 'candidate', candidate: ev.candidate })) this.stats.signalOut++;
      }
    };
    this.pc.ondatachannel = (ev) => this.attachChannel(ev.channel);

    this.socket.on('message', (msg: Buffer) => {
      this.touch();
      this.stats.udpIn++;
      const dc = this.channel;
      if (dc !== null && dc.readyState === 'open') {
        dc.send(new Uint8Array(msg));
        this.stats.dcOut++;
      }
    });
    this.socket.on('error', (err: Error) => {
      this.log(`webrtc #${this.stats.id}: udp error: ${err.message}`);
      this.close('udp socket error', 1011);
    });
    this.socket.connect(target.port, connectHost, () => {
      if (this.closed) return;
      const addr = this.socket.address();
      if (addr !== null && typeof addr === 'object' && 'port' in addr) this.stats.localPort = addr.port;
      this.udpReady = true;
      for (const buf of this.pending) this.udpSend(buf);
      this.pending = [];
    });

    this.ws.on('message', (data, isBinary) => {
      this.touch();
      if (isBinary) return; // signaling is text (JSON) only
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return; // noise on the signaling channel; ignore
      }
      this.stats.signalIn++;
      this.handleSignal(msg as Record<string, unknown>);
    });
    this.ws.on('close', () => this.close('peer disconnected', 1000));
    this.ws.on('error', () => this.close('signal socket error', 1011));

    this.touch();
  }

  private handleSignal(msg: Record<string, unknown>): void {
    const type = msg.type;
    if (type === 'offer' && typeof msg.sdp === 'string') {
      if (this.stats.state !== 'awaiting-offer') return; // glare: ignore extra offers
      this.stats.state = 'answering';
      void this.pc
        .setRemoteDescription({ type: 'offer', sdp: msg.sdp })
        .then(() => this.pc.createAnswer())
        .then(async (answer) => {
          await this.pc.setLocalDescription(answer);
          const sdp = this.pc.localDescription?.sdp ?? answer.sdp;
          if (sendJson(this.ws, { type: 'answer', sdp })) this.stats.signalOut++;
          this.flushPendingCandidates();
        })
        .catch((err: Error) => {
          this.log(`webrtc #${this.stats.id}: answer failed: ${err.message}`);
          this.close('answer failed', 1011);
        });
      return;
    }
    if (type === 'candidate') {
      const cand = msg.candidate as RtcCandidateLike | undefined;
      if (cand === undefined || typeof cand.candidate !== 'string') return;
      if (!this.remoteOfferSet) {
        if (this.pendingCandidates.length < 64) this.pendingCandidates.push(cand);
        return;
      }
      void this.pc.addIceCandidate(cand).catch(() => undefined);
      return;
    }
    // join/answer/unknown frames are not the answerer's business; ignore
  }

  private flushPendingCandidates(): void {
    this.remoteOfferSet = true;
    while (this.pendingCandidates.length > 0) {
      const cand = this.pendingCandidates.shift();
      if (cand !== undefined) void this.pc.addIceCandidate(cand).catch(() => undefined);
    }
  }

  private attachChannel(channel: RtcChannelLike): void {
    if (this.channel !== null || this.closed) {
      try {
        channel.close();
      } catch {
        /* second channel in one PC: not ours, drop */
      }
      return;
    }
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      this.stats.state = 'connected';
      this.log(`webrtc #${this.stats.id} (${this.stats.target}) datachannel open`);
      this.touch();
    };
    channel.onmessage = (ev) => {
      this.touch();
      const buf = toBuffer(ev.data);
      if (buf === null) return; // strings are not part of the protocol
      if (buf.length > MAX_DATAGRAM) return;
      this.stats.dcIn++;
      if (!this.udpReady) {
        // RakNet retries lost datagrams; bounding the queue is safe
        if (this.pending.length < 64) this.pending.push(buf);
        return;
      }
      this.udpSend(buf);
    };
    channel.onclose = () => this.close('datachannel closed', 1000);
  }

  private udpSend(buf: Buffer): void {
    // fire and forget — UDP semantics; send errors surface as peer silence
    this.socket.send(buf, () => undefined);
    this.stats.udpOut++;
  }

  private touch(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.log(`webrtc #${this.stats.id} (${this.stats.target}) idle for ${this.idleTimeoutMs} ms — closing`);
      this.close('idle timeout', 4408);
    }, this.idleTimeoutMs);
  }

  close(reason: string, code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.stats.state = 'closed';
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.pending = [];
    this.pendingCandidates = [];
    if (this.channel !== null) {
      this.channel.onopen = null;
      this.channel.onmessage = null;
      this.channel.onclose = null;
      try {
        this.channel.close();
      } catch {
        /* already closed */
      }
    }
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
    try {
      this.socket.close();
    } catch {
      /* never bound / already closed */
    }
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      try {
        this.ws.close(code, reason.slice(0, 120));
      } catch {
        /* already closing */
      }
    }
    this.onEnd(this);
  }
}

/**
 * Create the WebRTC relay.  `handleJoinConnection` expects the connection's
 * FIRST frame ({"type":"join","target"}) was already consumed by the router in
 * server.ts; everything after that (offer / candidates) is handled here.
 */
export function createWebRtcRelay(opts: WebRtcRelayOptions): WebRtcRelay {
  const endpoints = new Set<WebRtcEndpoint>();
  const log = opts.log ?? (() => undefined);

  return {
    handleJoinConnection(ws, room, rawTarget, connectHost): void {
      const target = parseTargetParam(rawTarget);
      if (target === null) {
        sendJson(ws, { type: 'error', code: 4400, message: `malformed target "${rawTarget}" (expected host:port)` });
        try {
          ws.close(4400, 'malformed target');
        } catch {
          /* ignore */
        }
        return;
      }
      const endpoint = new WebRtcEndpoint(ws, room, target, opts, (e) => endpoints.delete(e), connectHost);
      endpoints.add(endpoint);
      log(`webrtc #${endpoint.stats.id} relay -> ${endpoint.stats.target} (room "${room}")`);
      // the peer may offer immediately; ack the join so it knows we are ready
      if (sendJson(ws, { type: 'joined', target: `${target.host}:${target.port}` })) {
        endpoint.stats.signalOut++;
      }
    },

    sessions: () => Array.from(endpoints, (e) => ({ ...e.stats })),

    closeAll(code = 1001, reason = 'bridge shutting down'): void {
      for (const e of endpoints) e.close(reason, code);
      endpoints.clear();
    },
  };
}
