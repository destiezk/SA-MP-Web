/** Bounded local synthetic-wire shooter for verify-client-combat-browser.cjs.
 * Usage: node --import tsx scripts/client-combat-peer.ts <victimID0..999> [seconds10..120]
 * Local bridge/server only. Stdin accepts exactly one each23,31,33,25 in that order, then done.
 * This proves relayed packet206 -> real browser victim health, not mouse aim or lag compensation.
 */
import { createInterface } from 'node:readline';

import { SampSession } from '../src/client/samp-session.js';
import { RakNetWire } from '../src/client/raknet-wire.js';
import { RakNetClient } from '../src/raknet/client.js';
import { WebSocketTransport } from '../src/raknet/websocket-transport.js';

const weapons = [23, 31, 33, 25] as const;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function main(): Promise<void> {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    console.log('Usage: node --import tsx scripts/client-combat-peer.ts <victimID0..999> [seconds10..120]');
    console.log('Local bridge127.0.0.1:8765/server127.0.0.1:7777 only. Stdin:23,31,33,25 then done, one line each.');
    console.log('READY and SHOT JSON records provide bounded wire evidence. SIGTERM/SIGINT clean up.');
    return;
  }
  const victimId = Number(process.argv[2]);
  const seconds = Number(process.argv[3] ?? 90);
  if (process.argv.length > 4 || !Number.isInteger(victimId) || victimId < 0 || victimId > 999 || !Number.isInteger(seconds) || seconds < 10 || seconds > 120) throw new Error('Expected numeric victim0..999 and lifetime10..120seconds; use --help');
  const name = 'ercmbpeer' + Date.now().toString().slice(-6);
  const transport = new WebSocketTransport('ws://127.0.0.1:8765/?target=127.0.0.1:7777', { connectTimeoutMs: 5000 });
  const raknet = new RakNetClient(transport);
  const input = createInterface({ input: process.stdin, terminal: false });
  const queued: string[] = [];
  input.on('line', (line) => queued.push(line.trim()));
  let session: SampSession | null = null;
  let stopped = false;
  let expired = false;
  let loop: ReturnType<typeof setInterval> | undefined;
  let heldWeapon = 0;
  const victimState: { position: { x: number; y: number; z: number } | null } = { position: null };
  const stop = (): void => { stopped = true; session?.stop(); raknet.close('combat peer stopped'); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const limit = setTimeout(() => { expired = true; stop(); }, seconds * 1000);
  const until = async (label: string, predicate: () => boolean): Promise<void> => {
    const deadline = Date.now() + 15000;
    while (!predicate() && !stopped) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + label);
      await sleep(25);
    }
    if (stopped) throw new Error('Peer stopped while waiting for ' + label);
  };
  try {
    await transport.opened;
    const connected = await raknet.connect('127.0.0.1', 7777, { timeoutMs: 8000 });
    if (stopped) return;
    session = new SampSession(new RakNetWire(raknet), { name, token: connected.token });
    const active = session;
    let placed = false;
    active.onWorldState((event) => { if (event.kind === 'position') placed = Math.hypot(event.position.x - 2536, event.position.y + 1692, event.position.z - 14.2) < 0.1; });
    active.onRemoteUpdate((event) => { if (event.type === 'foot' && event.playerId === victimId) victimState.position = { ...event.data.Position }; });
    active.start();
    await until('spawn', () => active.state === 'spawned');
    active.chat('/erterrain');
    await until('authoritative terrain teleport', () => placed);
    active.clearServerPlacement();
    const hold = (): void => {
      const target = victimState.position ?? { x: 2536, y: -1692, z: 13.82 };
      active.setLocalState({ position: { x: target.x + 3, y: target.y, z: target.z }, rotation: { x: 0, y: 0, z: 0, w: 1 }, velocity: { x: 0, y: 0, z: 0 }, health: 100, weapon: heldWeapon });
    };
    hold();
    loop = setInterval(hold, 33);
    await until('real victim foot sync/streaming', () => victimState.position !== null);
    console.log('READY', JSON.stringify({ name, id: active.init?.PlayerID, victimId, victimPosition: victimState.position, scope: 'synthetic packet206 through real server to real browser victim; no mouse-aim or lag-compensation claim' }));
    let sequence = 0;
    while (!stopped) {
      if (!raknet.connected) throw new Error('Combat peer lost local server connection');
      const command = queued.shift();
      if (command === undefined) { await sleep(25); continue; }
      if (command === 'done') {
        if (sequence !== weapons.length) throw new Error('done received before all four approved shots');
        console.log('COMPLETE', JSON.stringify({ name, shots: sequence }));
        break;
      }
      const weapon = Number(command);
      if (!/^\d+$/.test(command) || weapon !== weapons[sequence]) throw new Error('Unexpected shot command; expected ' + weapons[sequence]);
      heldWeapon = weapon;
      hold();
      await sleep(750);
      if (stopped) break;
      const target = victimState.position;
      if (target === null) throw new Error('Victim position disappeared');
      const shot = { hitId: victimId, hitType: 1, weapon, origin: { x: target.x + 3, y: target.y, z: target.z + 1 }, hitPos: { x: target.x, y: target.y, z: target.z + 0.4 }, offset: { x: 0, y: 0, z: 0.4 } };
      active.sendBulletSync(shot);
      sequence++;
      console.log('SHOT', JSON.stringify({ sequence, at: new Date().toISOString(), shot }));
    }
  } catch (error) {
    if (!stopped || expired) throw error;
  } finally {
    if (loop !== undefined) clearInterval(loop);
    clearTimeout(limit);
    input.close();
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    stop();
    await sleep(100);
    transport.close();
  }
  if (expired) throw new Error('Combat peer exceeded its bounded lifetime');
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
