/**
 * Vite alias target: samp-web ships a UDP transport built on `node:dgram`.
 * The browser bundle stubs it — the injected WebSocket transport is used
 * instead, so the stub only needs to fail loudly if reached.
 */
const dgram = {
  createSocket: (): never => {
    throw new Error('node:dgram is not available in the browser — use the WebSocket bridge transport');
  },
};

// eslint-disable-next-line @import-lite/no-default-export -- the stub must mirror `node:dgram`'s module shape (samp-web imports its default)
export default dgram;
