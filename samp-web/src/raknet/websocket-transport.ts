/**
 * WebSocket transport for the RakNet client (browser + Node >= 22, no deps).
 *
 * Implements the existing Transport interface over the GLOBAL WebSocket API
 * in binary arraybuffer mode.  Paired with the bridge (src/bridge/server.ts)
 * this gives the browser the same datagram pipe the UDP transport gives Node:
 *
 *   - one send() = exactly one binary WS message; the bridge maps messages
 *     1:1 to UDP datagrams, so boundaries and order are preserved end to end
 *     (TCP underneath the WS leg guarantees ordering; loopback/local UDP and
 *     the bridge add no reordering or coalescing of their own).
 *   - receive: every binary message is one datagram handed to onReceive with
 *     the peer address parsed from the URL (the real server address for a
 *     bridged connection — the thing RakNet obfuscates against).
 *
 * MTU: reports the same 1500 as the UDP transport.  RakNetClient subtracts
 * RakNet's UDP_HEADER_SIZE (28) to get the 1472-byte wire budget the SA-MP
 * server enforces (open.mp drops client datagrams above its MTU / splits);
 * WebSocket messages could be larger, but the SERVER is the constraint, so
 * the budget must not change between transports.
 *
 * Datagrams sent before the WebSocket finishes opening are queued (bounded)
 * and flushed in order once open — the RakNet handshake retries would cover
 * a drop anyway, but preserving them makes the first-attempt timing identical
 * to UDP.
 */
import type { Transport } from './transport.js';
import { DEFAULT_MTU_SIZE } from './udp-transport.js';

export interface WebSocketTransportOptions {
  /** Reported MTU (default 1500, matching the UDP transport / server budget). */
  mtu?: number;
  /** Close the underlying socket if the WS handshake never completes (default 15 s). */
  connectTimeoutMs?: number;
  /** Upper bound on datagrams queued while CONNECTING (default 512). */
  maxQueued?: number;
}

/** Queued datagrams are copied — callers may reuse their buffers. */
function copy(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
}

export class WebSocketTransport implements Transport {
  readonly mtu: number;
  /** Peer address (host:port from the URL) reported to onReceive. */
  readonly addr: string;

  /** Resolves once the WebSocket is open; rejects if it closes/fails first. */
  readonly opened: Promise<void>;

  private ws: WebSocket;
  private cb: ((bytes: Uint8Array, addr: string) => void) | null = null;
  private queue: Uint8Array[] = [];
  private closed = false;
  private openSettled = false;
  /** Whether any binary frame arrived — gates the bridge-error-frame rule. */
  private receivedBinary = false;
  private readonly maxQueued: number;

  constructor(url: string, opts: WebSocketTransportOptions = {}) {
    this.mtu = opts.mtu ?? DEFAULT_MTU_SIZE;
    this.maxQueued = opts.maxQueued ?? 512;
    const parsed = new URL(url);
    const wsPort = parsed.port || (parsed.protocol === 'wss:' ? '443' : '80');
    this.addr = `${parsed.hostname}:${wsPort}`;

    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';

    /**
     * How long after the WS opens we hold the verdict for a bridge error
     * frame.  The bridge announces rejections (4400 malformed target, 4403
     * target not in the allowlist) as a {"bridge":"error",...} text frame
     * back-to-back with the open on the same stream — the WS open itself
     * succeeds either way, so without the hold a rejection looks like a
     * silently dead socket and only surfaces as a RakNet handshake timeout.
     * A healthy session settles earlier, on its first relayed datagram.
     */
    const BRIDGE_VERDICT_WINDOW_MS = 500;

    /** Reachable from the message handler (bridge error frames) too. */
    let settleOpen: () => void = () => undefined;
    let settleReject: (err: Error) => void = () => undefined;

    this.opened = new Promise<void>((resolve, reject) => {
      let verdictTimer: ReturnType<typeof setTimeout> | null = null;
      settleOpen = () => {
        if (this.openSettled) return;
        this.openSettled = true;
        clearTimeout(connectTimer);
        if (verdictTimer !== null) clearTimeout(verdictTimer);
        resolve();
      };
      settleReject = (err: Error) => {
        if (this.openSettled) return;
        this.openSettled = true;
        clearTimeout(connectTimer);
        if (verdictTimer !== null) clearTimeout(verdictTimer);
        this.queue = [];
        reject(err);
      };
      const connectTimer = setTimeout(() => {
        // still CONNECTING after connectTimeoutMs: pull the plug; the RakNet
        // layer above sees silence and fails its own deadline
        try {
          this.ws.close();
        } catch {
          /* ignore */
        }
        settleReject(new Error(`websocket ${url} did not open within ${opts.connectTimeoutMs ?? 15_000} ms`));
      }, opts.connectTimeoutMs ?? 15_000);

      this.ws.onopen = () => {
        if (this.openSettled) return;
        const queued = this.queue;
        this.queue = [];
        for (const bytes of queued) this.sendRaw(bytes);
        verdictTimer = setTimeout(settleOpen, BRIDGE_VERDICT_WINDOW_MS);
      };
      this.ws.onclose = (ev: CloseEvent) => {
        this.queue = [];
        // The close code/reason is the only surface a mid-open close reaches
        // the player through — a bare "closed" hides it behind a plain
        // connection failure.
        settleReject(new Error(`websocket ${url} closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`));
      };
      // errors surface as onclose; silence here (UDP-like loss semantics)
      this.ws.onerror = () => undefined;
    });
    // a caller that never awaits `opened` must not get an unhandled rejection
    void this.opened.catch(() => undefined);

    this.ws.onmessage = (ev: MessageEvent) => {
      const data: unknown = ev.data;
      if (typeof data === 'string') {
        if (!this.receivedBinary) {
          try {
            const parsed = JSON.parse(data) as { bridge?: unknown; code?: unknown; message?: unknown };
            if (parsed !== null && typeof parsed === 'object' && parsed.bridge === 'error') {
              settleReject(
                new Error(
                  `bridge rejected the connection: ${String(parsed.message ?? 'no detail')} (code ${String(parsed.code ?? '?')})`,
                ),
              );
            }
          } catch {
            /* not JSON: protocol noise */
          }
        }
        return;
      }
      let bytes: Uint8Array | null = null;
      if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (bytes !== null) {
        this.receivedBinary = true;
        settleOpen(); // a relayed datagram is the bridge's "session accepted"
        if (this.cb !== null) this.cb(bytes, this.addr);
      }
    };
  }

  get open(): boolean {
    return this.ws.readyState === this.ws.OPEN && !this.closed;
  }

  get url(): string {
    return this.ws.url;
  }

  /** Bytes queued in the WebSocket but not yet on the wire (diagnostics: back-pressure on the bridge leg). */
  get bufferedAmount(): number {
    return this.ws.bufferedAmount ?? 0;
  }

  send(bytes: Uint8Array): void {
    if (this.closed) return;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      if (this.queue.length < this.maxQueued) this.queue.push(copy(bytes));
      return; // beyond the cap: drop — datagram loss, RakNet retransmits
    }
    if (this.ws.readyState !== this.ws.OPEN) return;
    this.sendRaw(bytes);
  }

  private sendRaw(bytes: Uint8Array): void {
    // send the view only when it covers its whole buffer; otherwise copy so
    // every implementation ships exactly `bytes`
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      this.ws.send(bytes);
    } else {
      this.ws.send(copy(bytes));
    }
  }

  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void {
    this.cb = cb;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    try {
      this.ws.close(1000, 'transport closed');
    } catch {
      /* already closing */
    }
  }
}
