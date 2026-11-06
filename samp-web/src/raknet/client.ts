/**
 * RakNet 3.x (SA-MP / open.mp "RAKNET_LEGACY") reliability-layer client.
 *
 * Drives the full SA-MP 0.3.7 handshake over any Transport and then exchanges
 * user messages with reliability, ordering, split packets, ACKs and timer-based
 * retransmission — all byte-compatible with the open.mp RakNet fork.
 *
 * Handshake (see docs/RAKNET_NOTES.md for the byte-level walkthrough):
 *   1. [24 00 00] ID_OPEN_CONNECTION_REQUEST (raw UDP, obfuscated, retried 1/s)
 *      1a. optional [26 lo hi] ID_OPEN_CONNECTION_COOKIE -> retry with cookie^0x6969
 *   2. [25 00] ID_OPEN_CONNECTION_REPLY (raw UDP, plaintext)
 *   3. reliable msg [0B (+password)] ID_CONNECTION_REQUEST
 *   4. reliable msg [0C len str..00] ID_AUTH_KEY challenge  (SA-MP 0.3.7-R4+)
 *      -> reliable msg [0C 28 <40 hex chars>] response (SAMP_AUTH_TABLE)
 *   5. reliable msg [22 ip(4) port(2) pidx(2) token(4)] ID_CONNECTION_REQUEST_ACCEPTED
 *   6. reliable msg [1E ip(4) port(2)] ID_NEW_INCOMING_CONNECTION -> CONNECTED
 *
 * NOTE: this protocol has NO GUIDs, NO MTU negotiation and NO NAKs — those are
 * RakNet 4 features.  SA-MP's wire protocol (the authoritative fork) is the
 * older 3.x variant; retransmission is purely timer-based on both sides.
 */

import { promises as dns } from 'node:dns';
import type { Transport } from './transport.js';
import { UdpTransport, UDP_HEADER_SIZE, type UdpTransportOptions } from './udp-transport.js';
import {
  AckRangeList,
  MessageId,
  OrderingChannel,
  Reliability,
  authResponseFor,
  buildAuthKeyResponse,
  buildNewIncomingConnection,
  buildOpenConnectionRequest,
  encodeAckDatagram,
  encodeDatagram,
  isReliable,
  obfuscateDatagram,
  parseAuthKeyChallenge,
  parseConnectionRequestAccepted,
  parseDatagram,
  parseOpenConnectionCookie,
  planSplit,
  splitHeaderBytes,
  usesOrdering,
  type AckRange,
  type RaknetMessage,
} from './protocol.js';

export type UserReliability = 'unreliable' | 'reliable' | 'reliableOrdered' | 'unreliableSequenced';

export interface ConnectOptions {
  /** Server password bytes appended to ID_CONNECTION_REQUEST (default: none). */
  password?: Uint8Array | string;
  /** Overall handshake timeout in ms (default 10000, like the fork's timeout). */
  timeoutMs?: number;
  /** Interval between ID_OPEN_CONNECTION_REQUEST retries (default 1000). */
  openRetryMs?: number;
  /** Maximum open-request attempts (default 6, like the fork). */
  openMaxAttempts?: number;
  /** Local MTU (default 1500). */
  mtu?: number;
}

export interface ConnectedInfo {
  playerIndex: number;
  token: number;
  externalIp: number;
  externalPort: number;
}

export type UserMessageHandler = (id: number, payload: Uint8Array, channel: number) => void;
export type CloseHandler = (reason: string) => void;

interface ResendEntry {
  message: RaknetMessage;
  nextSendAt: number; // ms timestamp
  rto: number;
  firstSentAt: number;
}

interface SplitAssembly {
  parts: Map<number, Uint8Array>;
  count: number;
  reliability: number;
  orderingChannel?: number;
  orderingIndex?: number;
  createdAt: number;
}

const MAX_ORDERED_STREAMS = 32;
/** Out-of-order ordered messages held per channel before the connection is torn down (see the hold site). */
const ORDERED_HOLD_LIMIT = 8192;
/**
 * Upper bound of the reliable-number receive window (entries of `recvHoles`).
 *
 * RakNet 3.x numbers EVERY message (reliable or not) from one u16 counter, and a
 * receiver cannot tell an unreliable number it will never see from a reliable one
 * that was lost, so every unseen number is a "hole" that lives until the 12 s
 * connection timeout. The u16 duplicate test classifies a number as old when it is
 * >= 0x8000 ahead of the window base, so an unbounded window silently turns NEW
 * ACKed messages into "duplicates" once rate x timeout >= 32768 (2,731 numbers/s at
 * 12 s; RevolutionX sends ~2,500-2,700/s). The window is therefore capped well
 * below half the number space: it slides forward (giving up on the oldest unseen
 * numbers early, like the timeout would) instead of overflowing. 0x4000 numbers is
 * >= 4.7 s of resend horizon up to 3,500 numbers/s, >> RTO (3 x ping, >= 30 ms),
 * and leaves a 0x4000 headroom for forward jumps before the verdict flips.
 */
const RECV_WINDOW_MAX = 0x4000;
const SPLIT_ASSEMBLY_TIMEOUT_MS = 30_000;
const KEEPALIVE_INTERVAL_MS = 5_000;

function mapReliability(r: UserReliability): number {
  switch (r) {
    case 'unreliable':
      return Reliability.UNRELIABLE;
    case 'reliable':
      return Reliability.RELIABLE;
    case 'reliableOrdered':
      return Reliability.RELIABLE_ORDERED;
    case 'unreliableSequenced':
      return Reliability.UNRELIABLE_SEQUENCED;
  }
}

/** u16 "is a not older than b" with wraparound. */
function notOlder(a: number, b: number): boolean {
  return ((a - b) & 0xffff) < 0x8000;
}

/** Peak events per wall-clock second since construction (diagnostics only; no behaviour depends on it). */
class PeakMeter {
  private bucket = -1;
  private count = 0;
  peak = 0;
  add(now: number, n = 1): void {
    const b = Math.floor(now / 1000);
    if (b !== this.bucket) {
      this.bucket = b;
      this.count = 0;
    }
    this.count += n;
    if (this.count > this.peak) this.peak = this.count;
  }
}

export class RakNetClient {
  private transport: Transport;
  private userCb: UserMessageHandler | null = null;
  private closeCb: CloseHandler | null = null;

  private state: 'idle' | 'opening' | 'connecting' | 'connected' | 'closing' | 'closed' = 'idle';

  // peer identity (needed for ID_NEW_INCOMING_CONNECTION + obfuscation mask)
  private serverHost = '';
  private serverPort = 0;
  private serverIp = 0; // inet_addr-style u32 (LE bytes on the wire)

  // handshake plumbing
  private connectResolve: ((info: ConnectedInfo) => void) | null = null;
  private connectReject: ((err: Error) => void) | null = null;
  private cookie = 0;
  private openAttempts = 0;
  private openTimer: NodeJS.Timeout | null = null;
  private handshakeDeadline = 0;

  // reliability layer — send side
  private mtuBytes: number;
  private nextMessageNumber = 0;
  private nextSplitId = 0;
  private outbox: RaknetMessage[] = [];
  private resend = new Map<number, ResendEntry>();
  private orderedWriteIndex = new Array<number>(MAX_ORDERED_STREAMS).fill(0);
  private sequencedWriteIndex = new Array<number>(MAX_ORDERED_STREAMS).fill(0);

  // reliability layer — receive side
  private acks = new AckRangeList();
  private recvBase = 0; // receivedPacketsBaseIndex
  private recvHoles: number[] = []; // 0 = got it, else expiry timestamp (ms)
  private orderedExpected = new Array<number>(MAX_ORDERED_STREAMS).fill(0);
  private orderedHeld: Array<Array<{ index: number; message: RaknetMessage }>> = [];
  private sequencedExpected = new Array<number>(MAX_ORDERED_STREAMS).fill(0);
  private splits = new Map<number, SplitAssembly>();
  // receive-side diagnostics (read via receiveStats(); no behaviour depends on them)
  private rxStats = {
    orderedHeldMax: 0,
    orderedGapMaxMs: 0,
    duplicatesDropped: 0,
    windowSlides: 0,
    windowSlidNumbers: 0,
    windowMax: 0,
    orderedRescued: 0,
    orderedOlderDropped: 0,
    orderedDelivered: 0,
  };
  // wire-level diagnostics (read via receiveStats(); no behaviour depends on them)
  private netStats = {
    datagramsIn: 0,
    messagesIn: 0,
    reliableIn: 0,
    ackDatagramsIn: 0,
    ackNumbersIn: 0,
    datagramsOut: 0,
    ackOnlyDatagramsOut: 0,
    ackRangesOut: 0,
    ackNumbersOut: 0,
    resendMessages: 0,
    resendRounds: 0,
    shortDatagrams: 0,
    shortLastId: 0,
    maxTickLagMs: 0,
    peakBufferedAmount: 0,
  };
  private peakDatagramsIn = new PeakMeter();
  private peakDatagramsOut = new PeakMeter();
  private peakAckRangesOut = new PeakMeter();
  private peakAckNumbersOut = new PeakMeter();
  private lastAckInAt = 0;
  /**
   * When the resend list last went empty→non-empty; 0 while the list is empty.
   * Together with `lastAckInAt` this mirrors the fork's single `lastAckTime`
   * variable for the teardown predicate: cleared when ACKs empty the resend list
   * (ReliabilityLayer.cpp:419), started when the first message enters it
   * (:2401-2403), and bumped by every inbound ACK (:423 — `lastAckInAt`).
   */
  private resendSince = 0;
  private lastRealDatagramAt = 0; // last datagram longer than 2 bytes
  private lastTickAt = 0;
  private orderedGapSince = new Array<number>(MAX_ORDERED_STREAMS).fill(0);

  // timers / stats
  private tickTimer: NodeJS.Timeout | null = null;
  private srtt = 50; // ms, EWMA
  private lastDataSentAt = 0;
  private connectedAt = 0;
  private lastAnythingReceivedAt = 0;
  private timeoutMs: number;

  constructor(transport: Transport, opts: { timeoutMs?: number } = {}) {
    this.transport = transport;
    this.mtuBytes = transport.mtu - UDP_HEADER_SIZE;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    transport.onReceive((bytes, addr) => this.handleDatagram(bytes, addr));
  }

  /**
   * Convenience factory: creates a RakNetClient over a UDP socket.
   * (Later, a WebRTC transport can be swapped in.)
   */
  static udp(host: string, port: number, opts: UdpTransportOptions = {}): RakNetClient {
    return new RakNetClient(new UdpTransport(host, port, opts));
  }

  /** Run the full handshake. Resolves once CONNECTED, rejects on failure. */
  async connect(host: string, port: number, opts: ConnectOptions = {}): Promise<ConnectedInfo> {
    if (this.state !== 'idle') throw new Error(`connect() called in state ${this.state}`);
    this.serverHost = host;
    this.serverPort = port;
    this.serverIp = await this.resolveIpv4(host);
    this.timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    this.cookie = 0;
    this.openAttempts = 0;
    this.handshakeDeadline = Date.now() + this.timeoutMs;
    this.password = opts.password
      ? typeof opts.password === 'string'
        ? new TextEncoder().encode(opts.password)
        : opts.password
      : null;
    this.openRetryMs = opts.openRetryMs ?? 1000;
    this.openMaxAttempts = opts.openMaxAttempts ?? 6;

    this.state = 'opening';
    return new Promise<ConnectedInfo>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
      this.sendOpenRequest();
      this.openTimer = setInterval(() => this.openRequestTick(), this.openRetryMs);
      this.tickTimer ??= setInterval(() => this.tick(), 25);
    });
  }

  onUserMessage(cb: UserMessageHandler): void {
    this.userCb = cb;
  }

  onClose(cb: CloseHandler): void {
    this.closeCb = cb;
  }

  get connected(): boolean {
    return this.state === 'connected';
  }

  get rtt(): number {
    return this.srtt;
  }

  /**
   * Receive-side reliability diagnostics for live measurement. The wire protocol
   * has no NAKs (see RAKNET_NOTES.md), so `naksSent` is always 0; loss recovery is
   * the peer's timer resend, observable as `orderedGapMaxMs`.
   */
  receiveStats(): {
    orderedHeld: number;
    orderedHeldMax: number;
    orderedGapMaxMs: number;
    duplicatesDropped: number;
    windowSlides: number;
    windowSlidNumbers: number;
    window: number;
    windowMax: number;
    orderedRescued: number;
    /** Reliable-ordered messages whose index was older than expected (true late/duplicate drops only). */
    orderedOlderDropped: number;
    /** Reliable-ordered messages delivered to the app (in order). */
    orderedDelivered: number;
    naksSent: 0;
    // wire diagnostics: cumulative counters unless noted
    datagramsIn: number;
    messagesIn: number;
    reliableIn: number;
    ackDatagramsIn: number;
    ackNumbersIn: number;
    datagramsOut: number;
    ackOnlyDatagramsOut: number;
    ackRangesOut: number;
    ackNumbersOut: number;
    resendMessages: number;
    resendRounds: number;
    /** Datagrams of <= 2 bytes received while connected (the open.mp 2-byte offline replies); shortLastId = first byte of the latest. */
    shortDatagrams: number;
    shortLastId: number;
    /** Worst delay of the 25 ms tick (worker event-loop stall indicator). */
    maxTickLagMs: number;
    peakDatagramsInPerS: number;
    peakDatagramsOutPerS: number;
    peakAckRangesOutPerS: number;
    peakAckNumbersOutPerS: number;
    // gauges at call time
    unacked: number;
    oldestUnackedAgeMs: number;
    rtoMs: number;
    outboxLen: number;
    msSinceLastDatagram: number;
    /** Same, ignoring datagrams of <= 2 bytes (those keep msSinceLastDatagram near 0 after the server went mute). */
    msSinceLastRealDatagram: number;
    msSinceLastAckIn: number;
    /** WebSocket.bufferedAmount now / peak seen at send time (0 when the transport does not expose it). */
    bufferedAmount: number;
    peakBufferedAmount: number;
  } {
    let held = 0;
    for (const h of this.orderedHeld) held = Math.max(held, h?.length ?? 0);
    const now = Date.now();
    let oldest = 0;
    for (const e of this.resend.values()) oldest = Math.max(oldest, now - e.firstSentAt);
    return {
      ...this.rxStats,
      ...this.netStats,
      orderedHeld: held,
      window: this.recvHoles.length,
      naksSent: 0,
      peakDatagramsInPerS: this.peakDatagramsIn.peak,
      peakDatagramsOutPerS: this.peakDatagramsOut.peak,
      peakAckRangesOutPerS: this.peakAckRangesOut.peak,
      peakAckNumbersOutPerS: this.peakAckNumbersOut.peak,
      unacked: this.resend.size,
      oldestUnackedAgeMs: oldest,
      rtoMs: this.currentRto(),
      outboxLen: this.outbox.length,
      msSinceLastDatagram: this.lastAnythingReceivedAt > 0 ? now - this.lastAnythingReceivedAt : 0,
      msSinceLastRealDatagram: this.lastRealDatagramAt > 0 ? now - this.lastRealDatagramAt : 0,
      msSinceLastAckIn: this.lastAckInAt > 0 ? now - this.lastAckInAt : 0,
      bufferedAmount: this.transportBufferedAmount(),
      peakBufferedAmount: this.netStats.peakBufferedAmount,
    };
  }

  /** `bufferedAmount` of the underlying transport when it has one (WebSocketTransport), else 0. */
  private transportBufferedAmount(): number {
    const v = (this.transport as { bufferedAmount?: unknown }).bufferedAmount;
    return typeof v === 'number' && v >= 0 ? v : 0;
  }

  /** Queue a user message. `id` is the first byte (200+ packet or 20 for RPC). */
  sendUserMessage(
    id: number,
    payload: Uint8Array,
    reliability: UserReliability,
    channel: number = OrderingChannel.SyncRPC,
  ): void {
    if (this.state !== 'connected' && this.state !== 'connecting') return;
    const data = new Uint8Array(1 + payload.length);
    data[0] = id & 0xff;
    data.set(payload, 1);
    this.enqueueUserBytes(data, mapReliability(reliability), channel);
  }

  close(reason = 'closed by user'): void {
    if (this.state === 'connected') {
      // best-effort graceful disconnect; defer teardown briefly so the
      // async UDP send actually hits the wire before the socket closes
      const bye = new Uint8Array([MessageId.ID_DISCONNECTION_NOTIFICATION]);
      this.enqueueUserBytes(bye, Reliability.RELIABLE_ORDERED, 0);
      this.state = 'closing';
      setTimeout(() => this.teardown(reason, true), 50);
      return;
    }
    this.teardown(reason, this.state !== 'idle');
  }

  // -------------------------------------------------------------------------
  // handshake
  // -------------------------------------------------------------------------

  private password: Uint8Array | null = null;
  private openRetryMs = 1000;
  private openMaxAttempts = 6;

  private async resolveIpv4(host: string): Promise<number> {
    const quad = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    let a: number, b: number, c: number, d: number;
    if (quad) {
      a = Number(quad[1]);
      b = Number(quad[2]);
      c = Number(quad[3]);
      d = Number(quad[4]);
    } else {
      const res = await dns.lookup(host, { family: 4 });
      const parts = res.address.split('.').map(Number) as [number, number, number, number];
      [a, b, c, d] = parts;
    }
    // Match inet_addr on a little-endian host: the u32 VALUE stored in memory
    // is the network-order byte sequence [a,b,c,d] read as LE, i.e. for
    // 127.0.0.1 the value is 0x0100007f (== the fork's LOCALHOST constant).
    // Writing that u32 with RakNet's LSB-first Write() emits bytes a,b,c,d.
    return ((d << 24) | (c << 16) | (b << 8) | a) >>> 0;
  }

  /** ID_OPEN_CONNECTION_REQUEST, obfuscated, with the current cookie. */
  private sendOpenRequest(): void {
    const plain = buildOpenConnectionRequest(this.cookie);
    this.transport.send(this.obfuscate(plain));
  }

  private openRequestTick(): void {
    if (this.state !== 'opening') {
      if (this.openTimer) clearInterval(this.openTimer);
      this.openTimer = null;
      return;
    }
    if (Date.now() > this.handshakeDeadline || this.openAttempts >= this.openMaxAttempts) {
      this.failHandshake('connection attempt failed (no ID_OPEN_CONNECTION_REPLY)');
      return;
    }
    this.sendOpenRequest();
  }

  private failHandshake(msg: string): void {
    const reject = this.connectReject;
    this.teardown(msg, false);
    if (reject) reject(new Error(msg));
  }

  // -------------------------------------------------------------------------
  // incoming
  // -------------------------------------------------------------------------

  private handleDatagram(bytes: Uint8Array, _addr: string): void {
    if (bytes.length <= 2 && this.state === 'connected') {
      this.netStats.shortDatagrams++;
      this.netStats.shortLastId = bytes[0] ?? 0;
    } else if (bytes.length > 2) {
      this.lastRealDatagramAt = Date.now();
    }
    if (bytes.length <= 1 || this.state === 'idle' || this.state === 'closed') return;
    this.lastAnythingReceivedAt = Date.now();

    if (this.state === 'opening') {
      this.handleOfflinePacket(bytes);
      return;
    }
    this.handleReliabilityDatagram(bytes);
  }

  /** Small raw packets exchanged before the reliability layer exists. */
  private handleOfflinePacket(bytes: Uint8Array): void {
    const id = bytes[0];
    if (id === MessageId.ID_OPEN_CONNECTION_COOKIE && bytes.length >= 3) {
      // open.mp/0.3.7-R4+ connection cookie: retry the open request with
      // cookie ^ SAMP_PETARDED (buildOpenConnectionRequest applies the XOR).
      const cookie = parseOpenConnectionCookie(bytes);
      if (cookie === null) return;
      this.cookie = cookie;
      this.sendOpenRequest();
      return;
    }
    if (id === MessageId.ID_OPEN_CONNECTION_REPLY && bytes.length <= 2) {
      // Server is willing: move to the reliability layer and send
      // ID_CONNECTION_REQUEST as a RELIABLE message on channel 0.
      if (this.openTimer) clearInterval(this.openTimer);
      this.openTimer = null;
      this.state = 'connecting';
      const req = new Uint8Array(1 + (this.password?.length ?? 0));
      req[0] = MessageId.ID_CONNECTION_REQUEST;
      if (this.password) req.set(this.password, 1);
      this.enqueueUserBytes(req, Reliability.RELIABLE, 0);
      this.tickTimer ??= setInterval(() => this.tick(), 25);
      return;
    }
    if (id === MessageId.ID_CONNECTION_ATTEMPT_FAILED && bytes.length <= 2) {
      this.failHandshake('server refused: connection attempt failed');
      return;
    }
    if (id === MessageId.ID_NO_FREE_INCOMING_CONNECTIONS && bytes.length <= 2) {
      this.failHandshake('server is full');
      return;
    }
    if (id === MessageId.ID_CONNECTION_BANNED && bytes.length <= 2) {
      this.failHandshake('banned by server');
      return;
    }
    if (id === MessageId.ID_INVALID_PASSWORD && bytes.length <= 2) {
      this.failHandshake('invalid password');
      return;
    }
    // unknown offline noise: ignore
  }

  private handleReliabilityDatagram(bytes: Uint8Array): void {
    let dgram;
    try {
      dgram = parseDatagram(bytes);
    } catch {
      return; // malformed; treat as loss
    }
    const now = Date.now();
    this.netStats.datagramsIn++;
    this.netStats.messagesIn += dgram.messages.length;
    this.peakDatagramsIn.add(now);

    // 1. process ACKs for our reliable messages
    if (dgram.ackRanges) {
      this.netStats.ackDatagramsIn++;
      for (const rg of dgram.ackRanges) this.netStats.ackNumbersIn += Math.max(0, rg.max - rg.min + 1);
      this.lastAckInAt = now;
      this.processAcks(dgram.ackRanges, now);
    }

    // 2. process messages (dedup + ack + splits + ordering + dispatch)
    for (const m of dgram.messages) {
      if (isReliable(m.reliability)) {
        this.netStats.reliableIn++;
        this.acks.insert(m.messageNumber);
        if (this.isDuplicateReliable(m.messageNumber, now)) {
          // The number test only knows the bounded window. A reliable-ordered message
          // that the ordering layer has NOT delivered or held yet is a late resend whose
          // number left the window (we ACKed it, so the peer will never resend again):
          // dropping it would leave an ordering gap that can never close.
          if (!this.isUndeliveredOrdered(m)) {
            this.rxStats.duplicatesDropped++;
            continue;
          }
          this.rxStats.orderedRescued++;
        }
      }
      if (m.split) {
        const assembled = this.addSplitPart(m, now);
        if (assembled === null) continue;
        this.dispatchMessage(assembled, now);
      } else {
        this.dispatchMessage(m, now);
      }
    }

    // 3. flush ACKs immediately (standalone ack datagram if nothing to send)
    this.flush(true);
  }

  private processAcks(ranges: readonly AckRange[], now: number): void {
    for (const rg of ranges) {
      // clamp absurd ranges defensively
      let n = rg.max - rg.min + 1;
      if (n < 0 || n > 0x10000) n = 1;
      for (let k = 0; k < n; k++) {
        const num = (rg.min + k) & 0xffff;
        const entry = this.resend.get(num);
        if (entry) {
          const sample = now - entry.firstSentAt;
          if (sample > 0 && sample < 10_000) {
            this.srtt = this.srtt * 0.875 + sample * 0.125;
          }
          this.resend.delete(num);
        }
      }
    }
    // all pending messages ACKed: the no-ACK clock resets until the next resend
    if (this.resend.size === 0) this.resendSince = 0;
  }

  /** Fork-style duplicate detection over reliable message numbers (window bounded by RECV_WINDOW_MAX). */
  private isDuplicateReliable(messageNumber: number, now: number): boolean {
    const hole = (messageNumber - this.recvBase) & 0xffff;
    if (hole === 0) {
      let retire = 1;
      // Successors may already have arrived ahead of this gap. Retire their
      // received-zero prefix too, or the u16 duplicate window stays behind.
      while (retire < this.recvHoles.length && this.recvHoles[retire] === 0) retire++;
      this.recvHoles.splice(0, Math.min(retire, this.recvHoles.length));
      this.recvBase = (this.recvBase + retire) & 0xffff;
      return false;
    }
    if (hole >= 0x8000) return true; // already counted past -> duplicate
    if (hole < this.recvHoles.length) {
      if (this.recvHoles[hole] !== 0) {
        this.recvHoles[hole] = 0; // filled a hole
        return false;
      }
      return true; // duplicate
    }
    // newer than anything seen: record the gaps as expiring holes
    const expiry = now + this.timeoutMs;
    while (this.recvHoles.length < hole) this.recvHoles.push(expiry);
    this.recvHoles.push(0);
    // prune expired holes (packets we gave up on)
    let retire = 0;
    while (retire < this.recvHoles.length && (this.recvHoles[retire] === 0 || this.recvHoles[retire] < now)) retire++;
    // never let the window reach half the u16 space (see RECV_WINDOW_MAX): give up on the
    // oldest unseen numbers early instead of misclassifying the NEWEST ones as duplicates
    const over = this.recvHoles.length - retire - RECV_WINDOW_MAX;
    if (over > 0) {
      retire += over;
      this.rxStats.windowSlides++;
      this.rxStats.windowSlidNumbers += over;
    }
    if (retire > 0) {
      this.recvHoles.splice(0, retire);
      this.recvBase = (this.recvBase + retire) & 0xffff;
    }
    if (this.recvHoles.length > this.rxStats.windowMax) this.rxStats.windowMax = this.recvHoles.length;
    return false;
  }

  /**
   * True for a non-split RELIABLE_ORDERED message that is neither delivered nor held:
   * its index is at/ahead of `orderedExpected` (within hold capacity) and not in the hold.
   */
  private isUndeliveredOrdered(m: RaknetMessage): boolean {
    if (m.reliability !== Reliability.RELIABLE_ORDERED || m.split) return false;
    const ch = m.orderingChannel ?? 0;
    if (ch >= MAX_ORDERED_STREAMS) return false;
    const idx = m.orderingIndex ?? 0;
    if (((idx - this.orderedExpected[ch]) & 0xffff) >= ORDERED_HOLD_LIMIT) return false;
    return !(this.orderedHeld[ch] ?? []).some((entry) => entry.index === idx);
  }

  private addSplitPart(m: RaknetMessage, now: number): RaknetMessage | null {
    const s = m.split!;
    let asm = this.splits.get(s.id);
    if (!asm) {
      if (s.count === 0 || s.count > 4096) return null;
      asm = {
        parts: new Map(),
        count: s.count,
        reliability: m.reliability,
        orderingChannel: m.orderingChannel,
        orderingIndex: m.orderingIndex,
        createdAt: now,
      };
      this.splits.set(s.id, asm);
    }
    if (!asm.parts.has(s.index)) asm.parts.set(s.index, m.data);
    if (asm.parts.size < asm.count) {
      // opportunistic GC of stale assemblies
      if (this.splits.size > 32) {
        for (const [id, a] of this.splits) {
          if (now - a.createdAt > SPLIT_ASSEMBLY_TIMEOUT_MS) this.splits.delete(id);
        }
      }
      return null;
    }
    this.splits.delete(s.id);
    const sortedParts = Array.from(asm.parts.entries()).sort((x, y) => x[0] - y[0]);
    let totalLen = 0;
    for (const [, part] of sortedParts) totalLen += part.length;
    const data = new Uint8Array(totalLen);
    let off = 0;
    for (const [, part] of sortedParts) {
      data.set(part, off);
      off += part.length;
    }
    const full: RaknetMessage = {
      messageNumber: m.messageNumber,
      reliability: asm.reliability,
      data,
    };
    if (asm.orderingChannel !== undefined) {
      full.orderingChannel = asm.orderingChannel;
      full.orderingIndex = asm.orderingIndex;
    }
    return full;
  }

  // -------------------------------------------------------------------------
  // message dispatch (ordering + sequenced + system/user split)
  // -------------------------------------------------------------------------

  private dispatchMessage(m: RaknetMessage, now: number): void {
    if (m.reliability === Reliability.RELIABLE_ORDERED) {
      const ch = m.orderingChannel ?? 0;
      if (ch >= MAX_ORDERED_STREAMS) return; // invalid
      const idx = m.orderingIndex ?? 0;
      const expected = this.orderedExpected[ch];
      if (idx === expected) {
        this.orderedExpected[ch] = (expected + 1) & 0xffff;
        this.rxStats.orderedDelivered++;
        this.deliver(m);
        // drain held successors
        const held = (this.orderedHeld[ch] ??= []);
        held.sort((a, b) => {
          const da = (a.index - this.orderedExpected[ch]) & 0xffff;
          const db = (b.index - this.orderedExpected[ch]) & 0xffff;
          return da - db;
        });
        let drained = 0;
        while (drained < held.length && held[drained].index === this.orderedExpected[ch]) {
          const entry = held[drained++];
          this.orderedExpected[ch] = (this.orderedExpected[ch] + 1) & 0xffff;
          this.rxStats.orderedDelivered++;
          this.deliver(entry.message);
        }
        if (drained > 0) {
          held.splice(0, drained);
          if (held.length === 0) {
            this.rxStats.orderedGapMaxMs = Math.max(this.rxStats.orderedGapMaxMs, now - this.orderedGapSince[ch]);
          }
        }
        return; // delivered in order: NOT an "older" message (the old fall-through counted every delivery as orderedOlderDropped)
      } else if (notOlder(idx, expected)) {
        // newer than expected: hold it. NEVER drop a held message — it was ACKed
        // above, so the server will not resend it and `orderedExpected` could never
        // advance past the gap (every later RPC on the channel would stall while
        // sync packets kept flowing). A public server's join burst holds hundreds
        // of RPCs across one lost datagram; a pathological backlog ends the
        // connection loudly instead.
        const held = (this.orderedHeld[ch] ??= []);
        if (held.length === 0) this.orderedGapSince[ch] = now;
        held.push({ index: idx, message: m });
        if (held.length > this.rxStats.orderedHeldMax) this.rxStats.orderedHeldMax = held.length;
        if (held.length > ORDERED_HOLD_LIMIT) {
          this.close(
            `ordered hold overflow (channel ${ch}, ${held.length} held, expected index ${this.orderedExpected[ch]}, gap ${now - this.orderedGapSince[ch]} ms)`,
          );
        }
        return;
      }
      // older than expected: duplicate/late -> drop
      this.rxStats.orderedOlderDropped++;
      return;
    }
    if (
      m.reliability === Reliability.UNRELIABLE_SEQUENCED ||
      m.reliability === Reliability.RELIABLE_SEQUENCED
    ) {
      const ch = m.orderingChannel ?? 0;
      if (ch >= MAX_ORDERED_STREAMS) return;
      const idx = m.orderingIndex ?? 0;
      if (notOlder(idx, this.sequencedExpected[ch])) {
        this.sequencedExpected[ch] = (idx + 1) & 0xffff;
        this.deliver(m);
      }
      return; // older sequenced: superseded -> drop
    }
    this.deliver(m); // UNRELIABLE / RELIABLE
    void now;
  }

  private deliver(m: RaknetMessage): void {
    if (m.data.length === 0) return;
    const id = m.data[0];
    const payload = m.data.subarray(1);
    const channel = m.orderingChannel ?? 0;

    // system messages we act on
    switch (id) {
      case MessageId.ID_AUTH_KEY: {
        if (this.state === 'connecting') {
          const challenge = parseAuthKeyChallenge(m.data);
          const recv = challenge ? authResponseFor(challenge.send) : null;
          if (recv === null) {
            // The challenge string in the error is load-bearing diagnostics: vanilla
            // 0.3.7 tables cover 512 known pairs (R1+R2); anything else is a server
            // with a CUSTOM auth table (e.g. the samp-akm plugin) — only a matching
            // modified client can answer those.
            this.failHandshake(
              `unknown ID_AUTH_KEY challenge "${challenge?.send ?? '<malformed>'}" (len ${challenge?.send.length ?? 0})`,
            );
            return;
          }
          this.enqueueUserBytes(buildAuthKeyResponse(recv), Reliability.RELIABLE, 0);
        }
        return;
      }
      case MessageId.ID_CONNECTION_REQUEST_ACCEPTED: {
        if (this.state === 'connecting') {
          const info = parseConnectionRequestAccepted(m.data);
          if (!info) {
            this.failHandshake('malformed ID_CONNECTION_REQUEST_ACCEPTED');
            return;
          }
          this.state = 'connected';
          this.connectedAt = Date.now();
          this.enqueueUserBytes(
            buildNewIncomingConnection(this.serverIp, this.serverPort),
            Reliability.RELIABLE,
            0,
          );
          const resolve = this.connectResolve;
          this.connectResolve = null;
          this.connectReject = null;
          if (resolve) resolve(info);
        }
        return;
      }
      case MessageId.ID_DISCONNECTION_NOTIFICATION:
        this.teardown('server disconnected', true);
        return;
      case MessageId.ID_CONNECTION_LOST:
        this.teardown('connection lost', true);
        return;
      case MessageId.ID_DETECT_LOST_CONNECTIONS:
        return; // keepalive probe; already ACKed
      case MessageId.ID_PING:
      case MessageId.ID_INTERNAL_PING: {
        if (m.data.length >= 5) {
          // RakNet 3.x only accepts [id, u32 sendPingTime, u32 sendPongTime]; a 5-byte
          // pong is dropped and the server keeps our ping at its initial 65535.
          const pong = new Uint8Array(9);
          pong.set(m.data.subarray(1, 5), 1);
          pong[0] = MessageId.ID_CONNECTED_PONG;
          new DataView(pong.buffer).setUint32(5, Date.now() >>> 0, true);
          this.enqueueUserBytes(pong, Reliability.UNRELIABLE, 0);
        }
        return;
      }
      case MessageId.ID_CONNECTED_PONG:
        return;
      case MessageId.ID_RECEIVED_STATIC_DATA:
        return; // server pushes its static data on connect; SA-MP ignores it
      case MessageId.ID_TIMESTAMP: {
        // [40, u32 time, innerId, ...innerPayload] — RakNet::Receive strips
        // the timestamp and processes the inner message (which may be an
        // ID_RPC envelope or a user packet) through the normal dispatch.
        if (payload.length >= 5) {
          const inner = m.data.subarray(5); // id byte + payload
          if (inner.length >= 1) this.deliverInner(inner, channel);
        }
        return;
      }
      default:
        break;
    }
    if (this.isUserMessageId(id)) this.userCb?.(id, payload, channel);
    // other low IDs: reserved system traffic we don't need — drop
  }

  private isUserMessageId(id: number): boolean {
    // SA-MP app packets are 200+ (above ID_USER_PACKET_ENUM=94); RPCs ride as
    // RakNet-internal ID_RPC messages whose payload is the RPC envelope.
    return id >= MessageId.ID_USER_PACKET_ENUM || id === 20 /* ID_RPC */;
  }

  /** Dispatch the message inside an ID_TIMESTAMP wrapper. */
  private deliverInner(inner: Uint8Array, channel: number): void {
    const id = inner[0];
    if (id === MessageId.ID_TIMESTAMP) return; // no nesting in practice
    const payload = inner.subarray(1);
    if (this.isUserMessageId(id)) this.userCb?.(id, payload, channel);
    // timestamped low system ids (pings etc.) need no action
  }

  // -------------------------------------------------------------------------
  // send path
  // -------------------------------------------------------------------------

  private obfuscate(plain: Uint8Array): Uint8Array {
    // SA-MP 0.3.7-R4+ obfuscates EVERY client->server datagram; see protocol.ts.
    return obfuscateDatagram(plain, this.serverPort);
  }

  private enqueueUserBytes(data: Uint8Array, reliability: number, channel: number): void {
    const messages = this.buildMessages(data, reliability, channel);
    for (const m of messages) this.outbox.push(m);
    this.flush(true);
  }

  private buildMessages(data: Uint8Array, reliability: number, channel: number): RaknetMessage[] {
    const base: RaknetMessage = { messageNumber: this.nextMessageNumber & 0xffff, reliability, data };
    this.nextMessageNumber = (this.nextMessageNumber + 1) & 0xffff;
    if (usesOrdering(reliability)) {
      base.orderingChannel = channel & 0x1f;
      base.orderingIndex =
        reliability === Reliability.RELIABLE_ORDERED
          ? (this.orderedWriteIndex[channel]++ & 0xffff)
          : (this.sequencedWriteIndex[channel]++ & 0xffff);
    }
    const budget = this.mtuBytes;
    const plan = planSplit(data.length, budget, splitHeaderBytes());
    if (!plan) return [base];
    // Split (ReliabilityLayer::SplitPacket): part 0 keeps the message number;
    // every further part consumes a fresh one; all parts share splitId,
    // reliability and ordering fields.
    const parts: RaknetMessage[] = [];
    const splitId = this.nextSplitId++ & 0xffff;
    for (let i = 0; i < plan.count; i++) {
      const off = i * plan.partBytes;
      const len = Math.min(plan.partBytes, data.length - off);
      const msg: RaknetMessage = {
        messageNumber: i === 0 ? base.messageNumber : (this.nextMessageNumber++ & 0xffff),
        reliability,
        data: data.slice(off, off + len),
        split: { id: splitId, index: i, count: plan.count },
      };
      if (base.orderingChannel !== undefined) {
        msg.orderingChannel = base.orderingChannel;
        msg.orderingIndex = base.orderingIndex;
      }
      parts.push(msg);
    }
    return parts;
  }

  /** Encode and transmit outbox + pending ACKs, respecting the MTU budget. */
  private flush(includeAcks: boolean): void {
    const maxBits = this.mtuBytes * 8;
    let batch: RaknetMessage[] = [];
    let batchBits = 0;
    const now = Date.now();
    const emit = () => {
      const acks = includeAcks && this.acks.size > 0 ? this.acks : null;
      if (batch.length === 0 && acks === null) return;
      this.noteDatagramOut(now, acks, batch.length === 0);
      if (batch.length === 0) {
        this.transport.send(this.obfuscate(encodeAckDatagram(acks!)));
        this.lastDataSentAt = now;
        return;
      }
      this.transport.send(this.obfuscate(encodeDatagram(batch, acks)));
      for (const m of batch) {
        if (isReliable(m.reliability)) {
          const prev = this.resend.get(m.messageNumber);
          this.resend.set(m.messageNumber, {
            message: m,
            nextSendAt: now + this.currentRto(),
            rto: this.currentRto(),
            // keep the ORIGINAL first-sent time across retransmits: it samples
            // the RTT on ACK and reports "oldest sent" in the teardown reason
            firstSentAt: prev ? prev.firstSentAt : now,
          });
        }
      }
      // the resend list went empty→non-empty: start the no-ACK clock here when
      // nothing has been ACKed yet (fork ReliabilityLayer.cpp:2401-2403); ACKs
      // move the clock (lastAckInAt) and emptying the list clears it (:419)
      if (this.resend.size > 0 && this.resendSince === 0) this.resendSince = now;
      this.lastDataSentAt = now;
      batch = [];
      batchBits = 0;
    };

    while (this.outbox.length > 0) {
      const m = this.outbox[0];
      const bits = messageWireBits(m);
      if (batch.length > 0 && batchBits + bits > maxBits) {
        emit();
        continue;
      }
      if (bits > maxBits) {
        // single message can't fit (should be impossible: splits were planned)
        this.outbox.shift();
        continue;
      }
      this.outbox.shift();
      batch.push(m);
      batchBits += bits;
    }
    emit();
  }

  /** Wire diagnostics for one outgoing datagram; must run BEFORE encoding (serialize() consumes the ACK ranges). */
  private noteDatagramOut(now: number, acks: AckRangeList | null, ackOnly: boolean): void {
    this.netStats.datagramsOut++;
    this.peakDatagramsOut.add(now);
    if (acks !== null) {
      let numbers = 0;
      for (const rg of acks.entries()) numbers += rg.max - rg.min + 1;
      this.netStats.ackRangesOut += acks.size;
      this.netStats.ackNumbersOut += numbers;
      this.peakAckRangesOut.add(now, acks.size);
      this.peakAckNumbersOut.add(now, numbers);
      if (ackOnly) this.netStats.ackOnlyDatagramsOut++;
    }
    const buffered = this.transportBufferedAmount();
    if (buffered > this.netStats.peakBufferedAmount) this.netStats.peakBufferedAmount = buffered;
  }

  private currentRto(): number {
    // PING_MULTIPLIER_TO_RESEND=3.0, MIN_PING_TO_RESEND=30 (ms); no doubling.
    return Math.max(3 * this.srtt, 30);
  }

  private tick(): void {
    if (this.state === 'closed' || this.state === 'idle') return;
    const now = Date.now();
    if (this.lastTickAt > 0) this.netStats.maxTickLagMs = Math.max(this.netStats.maxTickLagMs, now - this.lastTickAt - 25);
    this.lastTickAt = now;

    // retransmit due reliable messages
    const due: RaknetMessage[] = [];
    for (const entry of this.resend.values()) {
      if (entry.nextSendAt <= now) due.push(entry.message);
    }
    if (due.length > 0) {
      // Teardown predicate of the SA-MP RakNet fork (ReliabilityLayer.cpp:994):
      // dead only when NOTHING has been ACKed for timeoutMs while resends are
      // pending — ANY inbound ACK restarts the clock (lastAckInAt is bumped by
      // every ACK-bearing datagram), so a trickle stall (one message never ACKed
      // while the ACK stream keeps flowing; the 2026-10-30 WTLS drop shape) no
      // longer kills us. resendSince covers the never-ACKed peer and the fresh
      // batch after an empty list: the fork starts lastAckTime at the first
      // resend (:2401-2403), so a peer that never ACKed anything still dies
      // timeoutMs after its first pending send.
      const noAckSince = Math.max(this.lastAckInAt, this.resendSince);
      if (noAckSince > 0 && now - noAckSince > this.timeoutMs) {
        let oldestSentFor = 0;
        for (const e of this.resend.values()) oldestSentFor = Math.max(oldestSentFor, now - e.firstSentAt);
        this.teardown(
          `connection lost (reliable message unacknowledged; no ack for ${now - noAckSince} ms, oldest sent ${oldestSentFor} ms ago, ` +
            `${this.resend.size} unacked, ` +
            `last real datagram ${this.lastRealDatagramAt > 0 ? now - this.lastRealDatagramAt : -1} ms ago, ` +
            `last ack ${this.lastAckInAt > 0 ? now - this.lastAckInAt : -1} ms ago, ` +
            `${this.netStats.shortDatagrams} short datagrams, last short id ${this.netStats.shortLastId})`,
          this.state === 'connected',
        );
        return;
      }
      for (const m of due) {
        const entry = this.resend.get(m.messageNumber);
        if (!entry) continue;
        entry.nextSendAt = now + entry.rto;
        this.outbox.push(m);
        this.netStats.resendMessages++;
      }
      this.netStats.resendRounds++;
      this.flush(true);
    }

    // overall silence detector
    if (this.state === 'connected' && now - Math.max(this.lastAnythingReceivedAt, this.connectedAt) > this.timeoutMs + 5_000) {
      this.teardown('connection lost (silent peer)', true);
      return;
    }

    // keepalive: reliable 1-byte probe when idle (fork: ID_DETECT_LOST_CONNECTIONS every 5s)
    if (this.state === 'connected' && this.resend.size === 0 && now - this.lastDataSentAt > KEEPALIVE_INTERVAL_MS) {
      this.enqueueUserBytes(new Uint8Array([MessageId.ID_DETECT_LOST_CONNECTIONS]), Reliability.RELIABLE, 0);
    }

    // flush standalone acks that appeared outside datagram processing
    if (this.acks.size > 0 && now - this.lastDataSentAt > 5) this.flush(true);
  }

  // -------------------------------------------------------------------------

  private teardown(reason: string, notify: boolean): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this.openTimer) clearInterval(this.openTimer);
    this.openTimer = null;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.resend.clear();
    this.outbox = [];
    this.acks.clear();
    this.splits.clear();
    this.orderedHeld = [];
    this.recvHoles = [];
    this.transport.close();
    if (notify) this.closeCb?.(reason);
    // A teardown before the handshake resolved must surface as a connect()
    // rejection — otherwise the promise hangs forever (observed live).
    const reject = this.connectReject;
    this.connectReject = null;
    this.connectResolve = null;
    if (reject) reject(new Error(reason));
  }
}

// ---------------------------------------------------------------------------
// wire-size helpers (bit-exact so datagrams never exceed the MTU budget)
// ---------------------------------------------------------------------------

function compressedUintBits(value: number, size: 16 | 32): number {
  const bytes = size === 16 ? 2 : 4;
  const b = [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
  let cur = bytes - 1;
  let bits = 0;
  while (cur > 0) {
    if (b[cur] === 0) {
      bits += 1;
      cur--;
    } else {
      return bits + 1 + (cur + 1) * 8;
    }
  }
  if ((b[0] & 0xf0) === 0) return bits + 1 + 4;
  return bits + 1 + 8;
}

function messageWireBits(m: RaknetMessage): number {
  let header = 16 + 4; // messageNumber + reliability(4b)
  if (usesOrdering(m.reliability)) header += 5 + 16;
  header += 1; // split flag
  if (m.split) header += 16 + compressedUintBits(m.split.index, 32) + compressedUintBits(m.split.count, 32);
  header += compressedUintBits(m.data.length * 8, 16);
  // payload is byte-aligned in the stream; rounding the header up to a byte
  // boundary is exact for byte-aligned starts and a <=7-bit overestimate for
  // the first message after the ack block, which keeps us inside the budget.
  const alignedHeader = Math.ceil(header / 8) * 8;
  return alignedHeader + m.data.length * 8;
}
