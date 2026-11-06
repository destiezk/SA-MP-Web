/**
 * WebSocket <-> UDP bridge service.
 *
 * Browsers cannot send raw UDP, so browser clients (WebSocket today, WebRTC
 * DataChannel later) need a relay next to the game server:
 *
 *   browser tab ── WS binary frames (1:1 datagrams) ── bridge ── UDP ── SA-MP server
 *
 * Protocol (full documentation in docs/BRIDGE.md):
 *   - Connect to ws://HOST:PORT/?target=HOST:PORT
 *   - The target syntax is validated; the default listener binds to loopback.
 *   - Every binary WS message becomes exactly ONE UDP datagram to the target;
 *     every UDP datagram from the target becomes exactly ONE binary WS message.
 *     No reordering, no coalescing — datagram semantics are preserved exactly,
 *     the RakNet reliability layer on top depends on it.
 *   - Each WS client gets a dedicated UDP socket (ephemeral port, connected to
 *     the target so only the target's replies come back).
 *   - Sessions idle for idleTimeoutMs (default 60 s, traffic in either
 *     direction resets the timer) are closed on both sides.
 *   - Signaling rooms live on the same port: ws://HOST:PORT/?signal=ROOM
 *     (see src/bridge/signal.ts).  With a WebRTC factory configured (the CLI
 *     wires node-datachannel's polyfill), a room connection whose first frame
 *     is {"type":"join","target":HOST:PORT} is upgraded to a WebRTC endpoint:
 *     the BRIDGE answers the offer and relays DataChannel messages 1:1 onto
 *     UDP (src/bridge/webrtc-relay.ts).  Everything else keeps the legacy
 *     two-browser room behavior.
 *
 * Close codes: 4400 missing/malformed target, 4403 target not allowed,
 * 4409 signal room full, 4408 idle timeout, 1000/1001 normal.
 * Upgrade-time refusals (before the WebSocket exists) are HTTP statuses:
 * 401 bad/missing token, 403 origin, 429 rate/per-IP cap, 503 total cap.
 *
 * Access control (src/bridge/access.ts, docs/BRIDGE.md §6) is strictly
 * opt-in: target allowlist and internal-range blocking (evaluated AFTER name
 * resolution), Origin allowlist, shared access token, session caps,
 * new-session rate limit, built-in TLS.  With no options set the behaviour is
 * the historical unrestricted relay (any valid target, loopback/LAN included).
 *
 * CLI: npm run bridge   (env: BRIDGE_* — see src/bridge/gateway-config.ts)
 */
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  AccessConfigError,
  BRIDGE_SUBPROTOCOL,
  SessionLimiter,
  clientAddress,
  createLookup,
  evaluateTarget,
  extractTokenCandidates,
  isLoopbackHost,
  limiterKey,
  originAllowed,
  parseAllowTargets,
  parseAllowedOrigins,
  tokenMatches,
  type LookupFn,
  type OriginPolicy,
  type TargetPolicy,
  type TargetRule,
} from './access.js';
import { buildGatewayConfig } from './gateway-config.js';
import { createSignalHub, type SignalHub } from './signal.js';
import {
  createWebRtcRelay,
  type RtcConnectionFactory,
  type WebRtcRelay,
  type WebRtcSessionStats,
} from './webrtc-relay.js';

export const BRIDGE_DEFAULT_PORT = 8765;
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

/** Largest UDP datagram payload (IPv4) — larger WS messages cannot be relayed. */
export const MAX_DATAGRAM = 65_507;

export interface TargetAddr {
  host: string;
  port: number;
}

export interface BridgeOptions {
  /** Listen port (default 8765; 0 = ephemeral, for tests). */
  port?: number;
  /** Listen address (default 127.0.0.1 — not exposed by default). */
  host?: string;
  /** Close sessions idle longer than this (default 60 s). */
  idleTimeoutMs?: number;
  /**
   * Enable bridge-side WebRTC endpoints for signal rooms (production: the
   * node-datachannel polyfill, wired by the CLI; tests inject a mock).  When
   * absent, signal rooms keep the legacy two-browser pairing behavior.
   */
  webrtc?: {
    createPeerConnection: RtcConnectionFactory;
    /** ICE servers for the bridge side (default: none — host candidates only). */
    iceServers?: string[];
  };
  /** Diagnostic logger (the CLI wires console; tests stay silent). */
  log?: (...args: unknown[]) => void;

  // ---- access control (all optional; none set + loopback bind = legacy behaviour) ----
  /**
   * Treat the gateway as publicly reachable (default: true when `host` is not
   * loopback).  Only effect: a `*` Origin entry is refused.  Nothing is
   * restricted unless the options below are set.
   */
  publicMode?: boolean;
  /** Target allowlist: BRIDGE_ALLOW_TARGETS syntax or parsed rules.  Absent = no allowlist; [] = deny all. */
  allowTargets?: string | readonly TargetRule[];
  /** Opt-in (default false): refuse loopback/link-local/private/reserved targets unless an IP/CIDR allowlist rule names them. */
  blockInternalTargets?: boolean;
  /** Origin allowlist (BRIDGE_ALLOWED_ORIGINS syntax or parsed).  Absent = Origin not checked. */
  allowedOrigins?: string | OriginPolicy;
  /** With allowedOrigins as a string: also accept upgrades that carry no Origin header. */
  allowMissingOrigin?: boolean;
  /** Shared secret: clients send ?token=... or Sec-WebSocket-Protocol: samp-bridge, bridge-token.<token>. */
  accessToken?: string;
  /** Session caps and new-session rate limit (0/undefined = unlimited). */
  limits?: { maxSessions?: number; maxSessionsPerIp?: number; rateMax?: number; rateWindowMs?: number };
  /** Key limits on the last X-Forwarded-For entry (only behind a reverse proxy you control). */
  trustProxy?: boolean;
  /** Built-in TLS (PEM): the listener serves wss://. */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /** Hostname resolver (tests inject; default dns.lookup, IPv4, 3 s timeout). */
  lookup?: LookupFn;
}

/** Live counters of one relay session (snapshot via BridgeHandle.sessions()). */
export interface SessionStats {
  id: number;
  /** Relay target as host:port. */
  target: string;
  /** Local UDP port of this session's dedicated socket. */
  localPort: number;
  connectedAt: number;
  /** Binary WS messages received from the client. */
  wsIn: number;
  /** Binary WS messages sent to the client. */
  wsOut: number;
  /** UDP datagrams relayed to the target. */
  udpOut: number;
  /** UDP datagrams received from the target. */
  udpIn: number;
}

export interface BridgeHandle {
  readonly port: number;
  readonly host: string;
  /** True when the listener serves TLS (wss://). */
  readonly tls: boolean;
  /** Connections currently holding a session slot (handshakes in progress included). */
  activeConnections(): number;
  /** Convenience URL of a relay session to a given target. */
  wsUrl(target: string): string;
  /** Live snapshot of relay session counters. */
  sessions(): SessionStats[];
  /** Live snapshot of signaling rooms. */
  signalRooms(): Array<{ id: string; peers: number }>;
  /** Live snapshot of WebRTC relay endpoints (empty when webrtc is off). */
  webrtcSessions(): WebRtcSessionStats[];
  /** Shut the bridge down (closes every session and the listener). */
  close(): Promise<void>;
}

/**
 * Parse the ?target= query parameter (host:port).  IPv4 literals and
 * hostnames; IPv6 is rejected (the relay sockets are udp4 — SA-MP is IPv4).
 */
export function parseTargetParam(value: string): TargetAddr | null {
  const m = value.match(/^([^\[\]:]+):(\d{1,5})$/);
  if (m === null) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (m[1].length === 0 || m[1].length > 253) return null;
  return { host: m[1], port };
}

/** ws RawData (Buffer | ArrayBuffer | Buffer[]) → Buffer. */
function toBuffer(data: unknown): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof Buffer) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data as ArrayBufferLike);
}

function rejectConnection(ws: WebSocket, code: number, message: string, log?: (...a: unknown[]) => void): void {
  log?.(`rejecting connection: ${code} ${message}`);
  try {
    ws.send(JSON.stringify({ bridge: 'error', code, message }));
    ws.close(code, message.slice(0, 120));
  } catch {
    /* socket died mid-handshake; nothing else to do */
  }
}

let nextSessionId = 1;

// ---------------------------------------------------------------------------
// Signal-room routing: WebRTC join vs legacy two-browser pairing
// ---------------------------------------------------------------------------

function isJoinWithTarget(msg: unknown): msg is { type: 'join'; target: string } {
  if (msg === null || typeof msg !== 'object') return false;
  const m = msg as { type?: unknown; target?: unknown };
  return m.type === 'join' && typeof m.target === 'string' && m.target.length > 0;
}

/** How long a silent ?signal= connection waits for a join frame before falling back. */
const SIGNAL_SNIFF_TIMEOUT_MS = 2_500;

/**
 * Outcome of the join-target policy check (restricted gateways only).
 * `address` is the resolved IPv4 to connect to (null = target not parseable:
 * the relay answers its own 4400).
 */
export type JoinVerdict =
  | { ok: true; address: string | null }
  | { ok: false; code: number; message: string };

type JoinGuard = (rawTarget: string) => Promise<JoinVerdict>;

/**
 * Route one ?signal=ROOM connection.  If its first frame is
 * {"type":"join","target":...} and a WebRTC relay exists, the connection is
 * upgraded to a bridge-side WebRTC endpoint (the bridge answers the offer).
 * Anything else — binary frames, other text, or silence past the sniff
 * timeout — goes to the legacy hub unchanged, with buffered frames replayed
 * so the hub sees the exact byte stream it would have seen without routing.
 *
 * When a `guard` is present (target allowlist / internal-range blocking) the
 * join target is checked — after name resolution — before any endpoint, UDP
 * socket or peer connection exists; frames that arrive meanwhile (the offer)
 * are held and replayed to the endpoint.
 */
function routeSignalConnection(
  ws: WebSocket,
  roomId: string,
  hub: SignalHub,
  relay: WebRtcRelay | null,
  log: (...args: unknown[]) => void,
  guard: JoinGuard | null,
): void {
  if (relay === null) {
    hub.handleConnection(ws, roomId);
    return;
  }
  const buffered: Array<[data: unknown, isBinary: boolean]> = [];
  const held: Array<[data: unknown, isBinary: boolean]> = [];
  let settled = false;
  let deciding = false;
  const sniffTimer = setTimeout(() => finish(null), SIGNAL_SNIFF_TIMEOUT_MS);

  function detach(): void {
    ws.off('message', onMessage);
    ws.off('close', onDone);
    ws.off('error', onDone);
  }

  function finish(joinTarget: string | null): void {
    if (settled) return;
    settled = true;
    clearTimeout(sniffTimer);
    if (joinTarget !== null && relay !== null) {
      if (guard === null) {
        detach();
        log(`signal room "${roomId}": webrtc join -> ${joinTarget}`);
        relay.handleJoinConnection(ws, roomId, joinTarget);
        return;
      }
      deciding = true;
      void guard(joinTarget)
        .then((verdict) => {
          detach();
          if (ws.readyState !== ws.OPEN) return;
          if (!verdict.ok) {
            log(`signal room "${roomId}": join refused: ${verdict.code} ${verdict.message}`);
            try {
              ws.send(JSON.stringify({ type: 'error', code: verdict.code, message: verdict.message }));
              ws.close(verdict.code, verdict.message.slice(0, 120));
            } catch {
              /* socket died mid-handshake */
            }
            return;
          }
          log(`signal room "${roomId}": webrtc join -> ${joinTarget}`);
          relay.handleJoinConnection(ws, roomId, joinTarget, verdict.address ?? undefined);
          for (const [data, isBinary] of held) ws.emit('message', data, isBinary);
        })
        .catch(() => {
          detach();
          try {
            ws.close(1011, 'join check failed');
          } catch {
            /* ignore */
          }
        });
      return;
    }
    detach();
    hub.handleConnection(ws, roomId);
    for (const [data, isBinary] of buffered) ws.emit('message', data, isBinary);
  }

  function onMessage(data: unknown, isBinary: boolean): void {
    if (settled) {
      if (deciding) held.push([data, isBinary]); // offer/candidates racing the policy check
      return;
    }
    if (isBinary || buffered.length >= 8) {
      finish(null);
      return;
    }
    buffered.push([data, isBinary]);
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return; // keep sniffing: not decodable yet
    }
    if (isJoinWithTarget(msg)) finish(msg.target);
    else finish(null); // first text frame decided it: legacy room peer
  }

  function onDone(): void {
    settled = true;
    clearTimeout(sniffTimer);
    ws.off('message', onMessage);
  }

  ws.on('message', onMessage);
  ws.on('close', onDone);
  ws.on('error', onDone);
}

/** The ICMP-derived errnos a CONNECTED UDP socket reports for path errors. */
const ICMP_DERIVED_UDP_ERRNOS = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']);

/**
 * Whether a relay-socket error is ICMP-derived: the far edge (or a router on
 * the way) sent an ICMP unreachable/reset for one datagram, and the kernel
 * surfaces it on the connected UDP socket (macOS: ECONNREFUSED — see the
 * galaxy-rpg join evidence, run 2).  For UDP these are ordinary loss in
 * disguise — the direct path (src/raknet/udp-transport.ts) ignores them the
 * same way, and the RakNet retry/backstop on top handles a truly dead peer.
 * Everything else (ENOTFOUND, EACCES, ...) is a real socket error.
 */
export function isIcmpDerivedUdpError(err: Error): boolean {
  return ICMP_DERIVED_UDP_ERRNOS.has((err as NodeJS.ErrnoException).code ?? '');
}

/**
 * One WS client ⇄ one UDP target.  The UDP socket is CONNECTED to the target
 * (source filtering: only datagrams from the target are delivered), bound to
 * an ephemeral port, and closed together with the WebSocket.
 */
class RelaySession {
  readonly stats: SessionStats;
  private socket = dgram.createSocket('udp4');
  private idleTimer: NodeJS.Timeout | null = null;
  private udpReady = false;
  /** WS datagrams that arrived before the UDP socket finished connecting. */
  private pending: Buffer[] = [];
  private closed = false;

  constructor(
    private readonly ws: WebSocket,
    private readonly target: TargetAddr,
    private readonly idleTimeoutMs: number,
    private readonly onEnd: (session: RelaySession) => void,
    private readonly log: (...args: unknown[]) => void,
    /** Address the UDP socket connects to (the RESOLVED IPv4 when a target policy is active). */
    connectHost: string = target.host,
  ) {
    this.stats = {
      id: nextSessionId++,
      target: `${target.host}:${target.port}`,
      localPort: 0,
      connectedAt: Date.now(),
      wsIn: 0,
      wsOut: 0,
      udpOut: 0,
      udpIn: 0,
    };

    this.socket.on('message', (msg: Buffer) => {
      this.touch();
      this.stats.udpIn++;
      if (this.ws.readyState === this.ws.OPEN) {
        this.ws.send(msg, { binary: true });
        this.stats.wsOut++;
      }
    });
    this.socket.on('error', (err: Error) => {
      // ICMP-derived path errors (e.g. the far edge REJECTs one datagram —
      // macOS delivers that as ECONNREFUSED on this CONNECTED socket) are
      // ordinary UDP loss: log and keep the session; the RakNet backstop
      // handles a truly dead peer.  Real socket errors still tear it down.
      if (isIcmpDerivedUdpError(err)) {
        this.log(`session #${this.stats.id}: udp error (non-fatal): ${err.message}`);
        return;
      }
      this.log(`session #${this.stats.id}: udp error: ${err.message}`);
      this.close('udp socket error', 1011);
    });
    // connect() binds an ephemeral port AND filters inbound by source address;
    // connect failures (e.g. unresolvable host) are delivered HERE, to the
    // callback (Node no longer emits them on 'error') — a real connect error
    // is fatal like any other socket error.  The typings declare the callback
    // parameterless, but at runtime it receives the Error.
    this.socket.connect(target.port, connectHost, (...cbArgs: unknown[]) => {
      const err = (cbArgs[0] ?? null) as Error | null; // success: called with NO arguments
      if (err !== null) {
        this.log(`session #${this.stats.id}: udp connect error: ${err.message}`);
        this.close('udp connect error', 1011);
        return;
      }
      if (this.closed) return;
      const addr = this.socket.address();
      if (addr !== null && typeof addr === 'object' && 'port' in addr) this.stats.localPort = addr.port;
      this.udpReady = true;
      for (const buf of this.pending) this.udpSend(buf);
      this.pending = [];
    });

    this.ws.on('message', (data, isBinary) => {
      this.touch();
      if (!isBinary) return; // the relay protocol is binary-only; text is noise
      const buf = toBuffer(data);
      this.stats.wsIn++;
      if (buf.length > MAX_DATAGRAM) return; // not a valid UDP payload; drop
      if (!this.udpReady) {
        // RakNet retries lost datagrams; bounding the queue is safe
        if (this.pending.length < 64) this.pending.push(buf);
        return;
      }
      this.udpSend(buf);
    });
    this.ws.on('close', () => this.close('client disconnected', 1000));
    this.ws.on('error', () => this.close('ws error', 1011));

    this.touch();
  }

  private udpSend(buf: Buffer): void {
    // fire and forget — UDP semantics; send errors surface as peer silence.
    // A pending ICMP unreachable is reported EITHER as a socket 'error' event
    // or (when the next send consumes it first — a kernel/libuv race) here, in
    // the send callback; log it the same way instead of swallowing it.
    this.socket.send(buf, (err) => {
      if (err !== null && err !== undefined && isIcmpDerivedUdpError(err)) {
        this.log(`session #${this.stats.id}: udp error (non-fatal): ${err.message}`);
      }
    });
    this.stats.udpOut++;
  }

  private touch(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.log(`session #${this.stats.id} (${this.stats.target}) idle for ${this.idleTimeoutMs} ms — closing`);
      this.close('idle timeout', 4408);
    }, this.idleTimeoutMs);
  }

  close(reason: string, code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.pending = [];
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

/** Everything the upgrade handler decided before the WebSocket existed. */
interface UpgradeContext {
  /** Client key (limits) — also used in logs. */
  remote: string;
  /** Present when a target policy is active and the target parsed. */
  verdict?: Awaited<ReturnType<typeof evaluateTarget>>;
}

function abortHandshake(socket: Duplex, status: number, text: string): void {
  if (socket.destroyed) return;
  try {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
  } catch {
    /* peer already gone */
  }
  socket.destroy();
}

/** Short, single-line, quote-safe rendering of a client-supplied string for logs. */
function logSafe(value: string | undefined, max = 80): string {
  if (value === undefined) return '(none)';
  return JSON.stringify(value.length > max ? `${value.slice(0, max)}...` : value);
}

/**
 * Start the bridge.  Resolves once the WebSocket listener is ready.
 * Pure library entry — tests embed it in-process; the CLI is below.
 */
export async function startBridge(opts: BridgeOptions = {}): Promise<BridgeHandle> {
  const port = opts.port ?? BRIDGE_DEFAULT_PORT;
  const host = opts.host ?? '127.0.0.1';
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const log = opts.log ?? (() => undefined);

  // ---- access-control configuration (throws AccessConfigError before binding) ----
  const publicMode = opts.publicMode ?? !isLoopbackHost(host);
  const allow: readonly TargetRule[] | null =
    opts.allowTargets === undefined
      ? null
      : typeof opts.allowTargets === 'string'
        ? parseAllowTargets(opts.allowTargets)
        : opts.allowTargets;
  const policy: TargetPolicy = { allow, blockInternal: opts.blockInternalTargets === true };
  const restrictTargets = policy.allow !== null || policy.blockInternal;
  const originPolicy: OriginPolicy | null =
    opts.allowedOrigins === undefined
      ? null
      : typeof opts.allowedOrigins === 'string'
        ? parseAllowedOrigins(opts.allowedOrigins, { publicMode, allowMissing: opts.allowMissingOrigin })
        : opts.allowedOrigins;
  if (opts.accessToken !== undefined && opts.accessToken === '') throw new AccessConfigError('accessToken must not be empty');
  const accessToken = opts.accessToken ?? null;
  const trustProxy = opts.trustProxy === true;
  const lookup = opts.lookup ?? createLookup();
  const limiter = new SessionLimiter({
    maxTotal: opts.limits?.maxSessions,
    maxPerIp: opts.limits?.maxSessionsPerIp,
    rateMax: opts.limits?.rateMax,
    rateWindowMs: opts.limits?.rateWindowMs,
  });

  const server: http.Server | https.Server = opts.tls
    ? https.createServer({ cert: opts.tls.cert, key: opts.tls.key })
    : http.createServer();
  server.on('request', (_req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain', Upgrade: 'websocket' });
    res.end('Upgrade Required');
  });

  const wss = new WebSocketServer({
    noServer: true,
    // permessage-deflate would add latency and fragment buffers — datagram
    // relay wants it off; message boundaries are preserved either way
    perMessageDeflate: false,
    maxPayload: MAX_DATAGRAM,
    // never echo a client-offered subprotocol that carries the access token
    handleProtocols: (protocols: Set<string>) => (protocols.has(BRIDGE_SUBPROTOCOL) ? BRIDGE_SUBPROTOCOL : false),
  });

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', (err: Error) => reject(err));
    server.listen(port, host);
  });

  const sessions = new Set<RelaySession>();
  const hub: SignalHub = createSignalHub({ idleTimeoutMs });
  const webrtcRelay: WebRtcRelay | null = opts.webrtc
    ? createWebRtcRelay({
        createPeerConnection: opts.webrtc.createPeerConnection,
        iceServers: opts.webrtc.iceServers,
        idleTimeoutMs,
        log,
      })
    : null;

  const contexts = new WeakMap<http.IncomingMessage, UpgradeContext>();

  /** Target check for a signal-room join frame (null when the gateway is unrestricted). */
  const joinGuard: JoinGuard | null = restrictTargets
    ? async (rawTarget) => {
        const target = parseTargetParam(rawTarget);
        if (target === null) return { ok: true, address: null };
        const verdict = await evaluateTarget(target, policy, lookup);
        if (verdict.ok) return { ok: true, address: verdict.address };
        log(`join target ${logSafe(rawTarget)} refused: ${verdict.reason}`);
        return verdict.kind === 'denied'
          ? { ok: false, code: 4403, message: 'target not allowed' }
          : { ok: false, code: 1011, message: 'target unresolvable' };
      }
    : null;

  async function onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const remote = clientAddress(req.socket.remoteAddress, req.headers['x-forwarded-for'], trustProxy);
    const key = limiterKey(remote);

    if (!limiter.checkRate(key)) {
      log(`upgrade from ${remote} refused: rate limit`);
      abortHandshake(socket, 429, 'Too Many Requests');
      return;
    }
    if (originPolicy !== null && !originAllowed(originPolicy, req.headers.origin)) {
      log(`upgrade from ${remote} refused: origin ${logSafe(req.headers.origin)} not allowed`);
      abortHandshake(socket, 403, 'Forbidden');
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://bridge.invalid');
    } catch {
      abortHandshake(socket, 400, 'Bad Request');
      return;
    }
    if (accessToken !== null && !tokenMatches(accessToken, extractTokenCandidates(url, req.headers['sec-websocket-protocol']))) {
      log(`upgrade from ${remote} refused: missing or wrong access token`);
      abortHandshake(socket, 401, 'Unauthorized');
      return;
    }
    const lease = limiter.acquire(key);
    if (!lease.ok) {
      log(`upgrade from ${remote} refused: ${lease.reason === 'per-ip' ? 'per-IP' : 'total'} session cap`);
      abortHandshake(socket, lease.reason === 'per-ip' ? 429 : 503, lease.reason === 'per-ip' ? 'Too Many Requests' : 'Service Unavailable');
      return;
    }
    // the slot lives exactly as long as the TCP connection (handshake included)
    socket.once('close', lease.release);

    const ctx: UpgradeContext = { remote };
    const targetParam = url.searchParams.get('target');
    if (targetParam !== null && restrictTargets) {
      const target = parseTargetParam(targetParam);
      if (target !== null) ctx.verdict = await evaluateTarget(target, policy, lookup);
    }
    if (socket.destroyed) return; // client left while the name resolved
    contexts.set(req, ctx);
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  }

  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => undefined);
    onUpgrade(req, socket, head).catch((err: Error) => {
      log(`upgrade failed: ${err.message}`);
      abortHandshake(socket, 500, 'Internal Server Error');
    });
  });

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const ctx = contexts.get(req);
    const url = new URL(req.url ?? '/', 'http://bridge.invalid');
    const targetParam = url.searchParams.get('target');
    const signalParam = url.searchParams.get('signal');

    if (targetParam !== null) {
      const target = parseTargetParam(targetParam);
      if (target === null) {
        rejectConnection(ws, 4400, `malformed target "${targetParam}" (expected host:port)`, log);
        return;
      }
      let connectHost = target.host;
      const verdict = ctx?.verdict;
      if (verdict !== undefined) {
        if (!verdict.ok) {
          log(`session from ${ctx?.remote} target ${logSafe(targetParam)} refused: ${verdict.reason}`);
          if (verdict.kind === 'denied') rejectConnection(ws, 4403, 'target not allowed', log);
          else rejectConnection(ws, 1011, 'target unresolvable', log);
          return;
        }
        connectHost = verdict.address;
      }
      const session = new RelaySession(
        ws,
        target,
        idleTimeoutMs,
        (s) => sessions.delete(s),
        log,
        connectHost,
      );
      sessions.add(session);
      log(`session #${session.stats.id} relay -> ${session.stats.target}`);
      return;
    }

    if (signalParam !== null) {
      routeSignalConnection(ws, signalParam, hub, webrtcRelay, log, joinGuard);
      return;
    }

    rejectConnection(ws, 4400, 'missing ?target=host:port (or ?signal=room)', log);
  });

  wss.on('error', (err: Error) => log(`bridge error: ${err.message}`));
  server.on('error', (err: Error) => log(`bridge error: ${err.message}`));

  const address = server.address();
  if (address === null || typeof address !== 'object') throw new Error('bridge has no address');
  const boundPort = address.port;
  const scheme = opts.tls ? 'wss' : 'ws';

  let shutDown = false;
  return {
    port: boundPort,
    host,
    tls: opts.tls !== undefined,
    activeConnections: () => limiter.counts().total,
    wsUrl: (target: string) => `${scheme}://${host === '0.0.0.0' ? '127.0.0.1' : host}:${boundPort}/?target=${target}`,
    sessions: () => Array.from(sessions, (s) => ({ ...s.stats })),
    signalRooms: () => hub.rooms(),
    webrtcSessions: () => webrtcRelay?.sessions() ?? [],
    close: () =>
      new Promise<void>((resolve) => {
        if (shutDown) {
          resolve();
          return;
        }
        shutDown = true;
        for (const s of sessions) s.close('bridge shutting down', 1001);
        sessions.clear();
        hub.closeAll(1001, 'bridge shutting down');
        webrtcRelay?.closeAll(1001, 'bridge shutting down');
        // stop accepting, then make sure nothing (half-open handshakes, peers
        // ignoring the close frame) keeps the listener alive
        const force = setTimeout(() => {
          for (const c of wss.clients) c.terminate();
          server.closeAllConnections();
        }, 1000);
        force.unref();
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        server.closeIdleConnections();
      }),
  };
}

// ---------------------------------------------------------------------------
// CLI entry (npm run bridge)
// ---------------------------------------------------------------------------

function logLine(...args: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...args);
}

/**
 * Load node-datachannel's W3C-shaped polyfill as the bridge-side WebRTC
 * implementation (Node has no built-in WebRTC; this is a prebuilt native
 * libdatachannel binding).  Returns null when unavailable — the bridge then
 * runs WS-relay-only, exactly as before.
 */
async function loadNodeDataChannelFactory(): Promise<RtcConnectionFactory | null> {
  try {
    const mod = (await import('node-datachannel/polyfill')) as unknown as {
      RTCPeerConnection: new (config: unknown) => unknown;
    };
    return ((config: unknown) => new mod.RTCPeerConnection(config)) as unknown as RtcConnectionFactory;
  } catch (err) {
    logLine(`node-datachannel unavailable — signal rooms stay WS-only (${(err as Error).message})`);
    return null;
  }
}

async function main(): Promise<void> {
  let config;
  try {
    config = buildGatewayConfig(process.env);
  } catch (err) {
    if (err instanceof AccessConfigError) {
      console.error(`bridge config error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
  const { host, port } = config;
  const rtcFactory = config.disableWebrtc ? null : await loadNodeDataChannelFactory();

  const bridge = await startBridge({
    port,
    host,
    ...config.options,
    webrtc: rtcFactory !== null ? { createPeerConnection: rtcFactory } : undefined,
    log: logLine,
  });
  const scheme = bridge.tls ? 'wss' : 'ws';
  logLine(`bridge listening on ${scheme}://${host}:${bridge.port}`);
  for (const line of config.summary) logLine(`policy: ${line}`);
  for (const warning of config.warnings) console.warn(`[${new Date().toISOString().slice(11, 23)}] WARNING: ${warning}`);
  logLine(`relay sessions: ${scheme}://HOST:PORT/?target=HOST:PORT   (binary frames, 1:1 datagrams)`);
  logLine(
    rtcFactory !== null
      ? `signal rooms:  ${scheme}://HOST:PORT/?signal=ROOM        (WebRTC: {"type":"join","target":HOST:PORT} pairs with a bridge endpoint)`
      : `signal rooms:  ${scheme}://HOST:PORT/?signal=ROOM        (WS-only mode: legacy peer pairing)`,
  );

  const shutdown = (signal: string) => {
    logLine(`${signal} — shutting down`);
    void bridge.close().then(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

// tsx executes this file directly for `npm run bridge`
const invoked = process.argv[1]?.replace(/\\/g, '/');
if (invoked !== undefined && invoked.endsWith('bridge/server.ts')) {
  main().catch((err) => {
    console.error('bridge failed to start:', err);
    process.exit(1);
  });
}
