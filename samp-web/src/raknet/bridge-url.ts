/** Preserve a reverse proxy's path and unrelated query parameters for both bridge modes. */
export function bridgeTransportUrl(base: string, mode: 'websocket' | 'webrtc', value: string): string {
  const url = new URL(base);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('bridge URL must use ws:// or wss://');
  url.hash = '';
  url.searchParams.delete(mode === 'websocket' ? 'signal' : 'target');
  url.searchParams.set(mode === 'websocket' ? 'target' : 'signal', value);
  return url.toString();
}

/** getRandomValues is also available on LAN HTTP origins where randomUUID may be absent. */
export function createSignalRoom(random: {
  randomUUID?: () => string;
  getRandomValues?: (bytes: Uint8Array<ArrayBuffer>) => unknown;
} | undefined = globalThis.crypto): string {
  if (typeof random?.randomUUID === 'function') return `samp-${random.randomUUID()}`;
  if (typeof random?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    random.getRandomValues(bytes);
    return `samp-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  throw new Error('WebRTC requires secure random generation; use a supported browser or an HTTPS origin');
}
