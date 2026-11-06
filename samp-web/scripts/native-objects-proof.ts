/** Native object wire/server oracle. Rendered assets and authored physics require the browser gate.
 * Run sequentially: node --import tsx scripts/native-objects-proof.ts [bridgeURL]
 * Requires compiled /ernative* derby commands and local bridge/server. No asset dependency for wire state.
 * ENGINE_PROOF_OUTPUT_DIR defaults /tmp/native-objects-wire; ENGINE_PROOF_CONTAINER defaults omp-server.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { RakNetWire } from '../src/client/raknet-wire.js';
import { SampSession, type WorldEvent } from '../src/client/samp-session.js';
import { RakNetClient } from '../src/raknet/client.js';
import { WebSocketTransport } from '../src/raknet/websocket-transport.js';

type CreatedObject = Extract<WorldEvent, { type: 'objectCreate' }>['data'];
const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(label: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await sleep(25);
  }
}
async function main(): Promise<void> {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    console.log('Usage: node --import tsx scripts/native-objects-proof.ts [ws://bridge/?target=host:port]');
    console.log('Default local bridge/server; requires compiled /ernative* commands and Docker access. Run proofs sequentially.');
    console.log('ENGINE_PROOF_OUTPUT_DIR defaults /tmp/native-objects-wire; ENGINE_PROOF_CONTAINER defaults omp-server.');
    console.log('Wire acceptance only. Asset rendering, physical support and missing-model non-solidity require verify-native-objects-browser.cjs.');
    return;
  }
  if (process.argv.length > 3) throw new Error('Expected one optional bridge URL; use --help');
  const bridge = process.argv[2] ?? 'ws://127.0.0.1:8765/?target=127.0.0.1:7777';
  const url = new URL(bridge);
  assert.ok(['ws:', 'wss:'].includes(url.protocol), 'Bridge URL must use ws: or wss:');
  const target = url.searchParams.get('target')?.match(/^([^:]+):(\d+)$/);
  assert.ok(target, 'Bridge URL requires ?target=host:port');
  const port = Number(target[2]);
  assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535, 'Invalid target port');
  const dir = resolve(process.env.ENGINE_PROOF_OUTPUT_DIR ?? '/tmp/native-objects-wire');
  mkdirSync(dir, { recursive: true });
  const name = `ernative${Date.now().toString().slice(-6)}`;
  const since = new Date().toISOString();
  const commands: { text: string; at: string }[] = [];
  const events: WorldEvent[] = [];
  const raw: { id: number; bytes: number; hex: string }[] = [];
  const objects = new Map<number, CreatedObject>();
  const evidence: Record<string, unknown> = { name, since, scope: 'wire/server only; asset loading and physics require the separate browser proof', commands, raw };
  const save = (): void => writeFileSync(join(dir, 'proof.json'), JSON.stringify(evidence, null, 2));
  const transport = new WebSocketTransport(bridge);
  const raknet = new RakNetClient(transport);
  let session: SampSession | null = null;
  try {
    await transport.opened;
    const connection = await raknet.connect(target[1], port);
    const wire = new RakNetWire(raknet);
    const register = wire.onRpc.bind(wire);
    wire.onRpc = (callback) => register((id, body) => {
      if ([44, 45, 46, 47, 99, 122].includes(id)) raw.push({ id, bytes: body.length, hex: Buffer.from(body).toString('hex') });
      callback(id, body);
    });
    session = new SampSession(wire, { name, token: connection.token });
    const active = session;
    active.onWorldEvent((event) => {
      events.push(event);
      if (event.type === 'objectCreate') objects.set(event.data.ObjectID, event.data);
      if (event.type === 'objectDestroy') objects.delete(event.data.ObjectID);
    });
    const command = (text: string): void => { active.chat(text); commands.push({ text, at: new Date().toISOString() }); };
    active.start();
    await until('spawn', () => active.state === 'spawned');
    command('/ernative');
    await until('native floor/wall and missing-catalog control RPC44', () => [3095, 3055, 32766].every((id) => [...objects.values()].some((object) => object.ModelID === id)));
    const floor = [...objects.values()].find((object) => object.ModelID === 3095)!;
    const wall = [...objects.values()].find((object) => object.ModelID === 3055)!;
    const missing = [...objects.values()].find((object) => object.ModelID === 32766)!;
    assert.deepEqual(floor.Position, { x: 2600, y: -1675, z: 35 });
    assert.deepEqual(wall.Position, { x: 2600, y: -1672.5, z: 37.5 });
    assert.deepEqual(missing.Position, { x: 2620, y: -1675, z: 35 });
    command('/ernativewalloff');
    await until('native wall destroy', () => !objects.has(wall.ObjectID));
    command('/ernativemove');
    await until('native floor MoveObject RPC99', () => events.some((event) => event.type === 'objectMove' && event.data.ObjectID === floor.ObjectID));
    const move = events.find((event) => event.type === 'objectMove' && event.data.ObjectID === floor.ObjectID);
    assert.ok(move?.type === 'objectMove');
    assert.equal(move.data.Speed, 2);
    assert.deepEqual(move.data.TargetPos, { x: 2604, y: -1675, z: 35 });
    command('/ernativestop');
    await until('native floor StopObject RPC122', () => events.some((event) => event.type === 'objectStop' && event.data.ObjectID === floor.ObjectID));
    command('/ernativepose');
    await until('native floor position+rotation RPC45/46', () => events.some((event) => event.type === 'objectSetPosition' && event.data.ObjectID === floor.ObjectID && event.data.Position.x === 2604) && events.some((event) => event.type === 'objectSetRotation' && event.data.ObjectID === floor.ObjectID && event.data.Rotation.y === 90));
    command('/ernativeclear');
    await until('all native proof objects destroyed', () => [floor.ObjectID, wall.ObjectID, missing.ObjectID].every((id) => !objects.has(id)));
    const args = ['logs', '--since', since, process.env.ENGINE_PROOF_CONTAINER ?? 'omp-server'];
    const { stdout } = await execFileAsync('docker', args, { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
    writeFileSync(join(dir, 'server-oracle.log'), stdout);
    assert.ok(stdout.split('\n').some((line) => line.includes('[ernative]') && line.includes(name)), 'Missing nickname-scoped independent creation marker');
    for (const marker of ['ernativewalloff', 'ernativemove', 'ernativestop', 'ernativepose', 'ernativeclear']) assert.ok(stdout.includes(`[${marker}]`), `Missing independent marker ${marker}`);
    Object.assign(evidence, { floor, wall, missing, move: move.data, events, serverOracle: { executable: 'docker', args }, completed: true });
    save();
    console.log(JSON.stringify(evidence));
    console.log('PROOF OK: server delivered native3095/native3055/missing32766 and native Move/Stop/pose/destroy; loaded assets and physical support require the browser proof');
  } catch (error) {
    evidence.failure = error instanceof Error ? error.stack : String(error);
    evidence.events = events;
    save();
    throw error;
  } finally {
    session?.stop();
    raknet.close('proof complete');
    await sleep(100);
    transport.close();
  }
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
