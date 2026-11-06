/**
 * samp-web's WebSocket transport (imported source-only via the `@samp-web`
 * alias) is typechecked by this repo's DOM lib, where TS 6's `BufferSource`
 * only accepts `ArrayBuffer`-backed views — samp-web itself typechecks against
 * Node's WebSocket types, whose `send` takes any Uint8Array. This widens the
 * DOM overload (additive merge) so the shared source compiles under both.
 */
declare global {
  interface WebSocket {
    send(data: Uint8Array): void;
  }
}

export {};
