/**
 * Vite alias target: samp-web's RakNet layer imports `node:dns` (hostname
 * lookup). The browser bundle stubs it — multiplayer connects by IP address
 * through the WebSocket bridge, so the stub only needs to fail loudly.
 */
export const promises = {
  lookup: (): Promise<never> =>
    Promise.reject(new Error('node:dns is not available in the browser — connect by IP address')),
};
