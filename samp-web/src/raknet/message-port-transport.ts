import type { Transport } from './transport.js';

/** Browser MessagePort subset, also satisfied by Node worker_threads ports and test pairs. */
export interface DatagramPort {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void;
  start(): void;
  close(): void;
}

/** Transferable datagrams with bounded outstanding messages. Overflow drops like UDP. */
export class MessagePortTransport implements Transport {
  readonly mtu = 1500;
  private pending = 0;
  private closed = false;
  private receive: ((bytes: Uint8Array, addr: string) => void) | null = null;
  private closeListener: ((reason: string) => void) | null = null;

  constructor(private readonly port: DatagramPort, private readonly maxPending = 64) {
    port.onmessage = (event) => {
      if (this.closed || !event.data || typeof event.data !== 'object') return;
      const message = event.data as { type?: unknown; bytes?: unknown; reason?: unknown };
      if (message.type === 'ack') {
        this.pending = Math.max(0, this.pending - 1);
      } else if (message.type === 'datagram' && message.bytes instanceof ArrayBuffer) {
        this.port.postMessage({ type: 'ack' });
        if (message.bytes.byteLength <= this.mtu) this.receive?.(new Uint8Array(message.bytes), 'webrtc');
      } else if (message.type === 'close') {
        const reason = typeof message.reason === 'string' ? message.reason : 'WebRTC transport closed';
        this.close();
        this.closeListener?.(reason);
      }
    };
    port.start();
  }

  send(bytes: Uint8Array): void {
    if (this.closed || this.pending >= this.maxPending || bytes.byteLength > this.mtu) return;
    const buffer = new Uint8Array(bytes).buffer;
    this.pending++;
    try {
      this.port.postMessage({ type: 'datagram', bytes: buffer }, [buffer]);
    } catch {
      this.pending--;
      this.closeListener?.('WebRTC worker port failed');
      this.close();
    }
  }

  onReceive(callback: (bytes: Uint8Array, addr: string) => void): void {
    this.receive = callback;
  }

  onClose(callback: (reason: string) => void): void {
    this.closeListener = callback;
  }

  close(reason = 'WebRTC transport closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.receive = null;
    try { this.port.postMessage({ type: 'close', reason }); } catch { /* peer gone */ }
    this.port.onmessage = null;
    this.port.close();
  }
}
