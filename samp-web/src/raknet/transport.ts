/**
 * Minimal transport abstraction for the RakNet client.
 *
 * The RakNet client only needs an unreliable, datagram-oriented pipe to a
 * single peer (the SA-MP server).  The production implementation is plain UDP
 * (udp-transport.ts); a WebRTC unordered/unreliable data channel can replace
 * it later without touching the protocol or client code.
 */
export interface Transport {
  /** Best-effort delivery of one datagram to the connected peer. */
  send(bytes: Uint8Array): void;
  /** Register the (single) receive callback. Called once per received datagram. */
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void;
  /** Close the transport permanently. */
  close(): void;
  /** Maximum datagram size (payload budget) this transport can carry. */
  readonly mtu: number;
}
