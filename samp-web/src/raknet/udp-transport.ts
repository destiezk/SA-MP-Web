/**
 * UDP transport (node:dgram) for the RakNet client.
 *
 * One socket, bound to an ephemeral local port, talking to a single remote
 * peer.  WebRTC will replace this module later; nothing else changes.
 */
import dgram from 'node:dgram';
import type { Transport } from './transport.js';

/** UDP header (8) + IPv4 header (20), matching RakNet's UDP_HEADER_SIZE. */
export const UDP_HEADER_SIZE = 28;

/** RakNet default MTU (MAXIMUM_MTU_SIZE / DEFAULT_MTU_SIZE in the fork). */
export const DEFAULT_MTU_SIZE = 1500;

export interface UdpTransportOptions {
  /** Local port to bind (default: ephemeral). */
  localPort?: number;
  /** Local address to bind (default: 0.0.0.0). */
  localAddress?: string;
  /** Overrides the reported MTU (default 1500, capped by IP payload limits). */
  mtu?: number;
}

export class UdpTransport implements Transport {
  private socket: dgram.Socket;
  private cb: ((bytes: Uint8Array, addr: string) => void) | null = null;
  private closed = false;
  readonly mtu: number;
  readonly host: string;
  readonly port: number;

  constructor(host: string, port: number, opts: UdpTransportOptions = {}) {
    this.host = host;
    this.port = port;
    this.mtu = opts.mtu ?? DEFAULT_MTU_SIZE;
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      if (this.cb) this.cb(new Uint8Array(msg), `${rinfo.address}:${rinfo.port}`);
    });
    this.socket.on('error', () => {
      /* socket errors surface as send failures / silence; RakNet treats that as loss */
    });
    this.socket.bind(opts.localPort ?? 0, opts.localAddress ?? '0.0.0.0');
  }

  /** Local port of the bound socket (0 until bound; use onBind for certainty). */
  get localPort(): Promise<number> {
    return new Promise((resolve) => {
      const addr = this.socket.address();
      if (addr !== null && typeof addr === 'object' && 'port' in addr && addr.port !== 0) {
        resolve(addr.port);
      } else {
        this.socket.once('listening', () => resolve(this.socket.address().port));
      }
    });
  }

  send(bytes: Uint8Array): void {
    if (this.closed) return;
    this.socket.send(bytes, this.port, this.host, () => {
      /* ignore send errors: UDP semantics */
    });
  }

  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void {
    this.cb = cb;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      /* already closed */
    }
  }
}
