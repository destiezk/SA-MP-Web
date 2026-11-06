import type { WorkerStatus } from './protocol.js';

/**
 * Why a session closed, classified from the worker's final status. The
 * worker→main close reasons are stringly today (only `denied` is structured);
 * this is the honest single place that knows the producers.
 */
export type CloseKind =
  /** RPC 130 denial — never auto-retried (protocol.ts: the name/version is parked server-side). */
  | 'denied'
  /** Our own disconnect() — never retried. */
  | 'local'
  /** The server closed deliberately (ID_DISCONNECTION_NOTIFICATION: kick, shutdown, queued full). */
  | 'server-graceful'
  /** RakNet gave up on the peer (silent peer / unacked reliable) — server crash or a dead path. */
  | 'connection-lost'
  /** The WebRTC DataChannel/signaling layer dropped (reason carries the sub-kind). */
  | 'webrtc'
  /** The bridge was unreachable at connect time. */
  | 'bridge'
  /** Anything unrecognized — never retried by default (honest default). */
  | 'unknown';

/**
 * Producer strings (samp-web/src/raknet/client.ts: 'server disconnected',
 * 'connection lost', 'connection lost (…diagnostic…)'; webrtc-transport.ts:
 * 'WebRTC datachannel closed' / 'WebRTC datachannel failed' / 'WebRTC …';
 * samp-worker.ts: 'bridge unreachable (…)'). The WS path cannot tell a dead
 * bridge from a dead server — both surface as RakNet silence
 * ('connection-lost'); only the RTC path distinguishes them today.
 */
export function classifyClose(status: Pick<WorkerStatus, 'detail' | 'denied'>): CloseKind {
  if (status.denied !== undefined && status.denied !== '') return 'denied';
  const detail = status.detail;
  if (detail === 'disconnected') return 'local';
  if (detail === 'server disconnected') return 'server-graceful';
  if (detail === 'connection lost' || detail.startsWith('connection lost (')) return 'connection-lost';
  if (detail.startsWith('WebRTC')) return 'webrtc';
  if (detail.startsWith('bridge unreachable')) return 'bridge';

  return 'unknown';
}

/** The kinds an auto-reconnect policy may retry (never denials, kicks, user disconnects, unknowns). */
export function isRetryableClose(kind: CloseKind): boolean {
  return kind === 'connection-lost' || kind === 'webrtc' || kind === 'bridge';
}
