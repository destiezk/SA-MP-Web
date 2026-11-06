/**
 * ER1/2/3 wire oracle: interior/position transitions, sparse native materials,
 * exact Huffman text, material replacement, and object cleanup.
 *
 * Requirements: Node >=22, installed samp-web dependencies, a running WebSocket
 * bridge, Docker CLI access, and the derby server compiled with /erint5 /erint0
 * /objmatnative /objtext /objmath. Run sequentially with other server proofs.
 *
 * Usage from samp-web/:
 *   npm run proof:engine -- [bridgeUrl]
 *   node --import tsx scripts/engine-readiness-proof.ts [bridgeUrl]
 * Default: ws://127.0.0.1:8765/?target=127.0.0.1:7777
 * ENGINE_PROOF_CONTAINER overrides the Docker log container (default omp-server).
 * --help prints usage without opening a connection.
 *
 * Prints normalized RPC44/84 body hex, JSON evidence, and PROOF OK on success;
 * failures exit nonzero. Disconnects in finally. Rebuilt local assets and the
 * separate browser proof are needed to verify rendering/collision.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { RakNetWire } from '../src/client/raknet-wire.js';
import { SampSession, type WorldEvent, type WorldStateEvent } from '../src/client/samp-session.js';
import { ObjectMaterialType } from '../src/netcode/index.js';
import { RakNetClient } from '../src/raknet/client.js';
import { WebSocketTransport } from '../src/raknet/websocket-transport.js';

const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function until(label: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`);
    await sleep(50);
  }
}

async function main(): Promise<void> {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    console.log('Usage: npm run proof:engine -- [ws://bridge/path?target=host:port]');
    console.log('Default: ws://127.0.0.1:8765/?target=127.0.0.1:7777');
    console.log('Requires the derby proof commands and Docker logs; run sequentially with other server proofs.');
    console.log('ENGINE_PROOF_CONTAINER selects the log container (default omp-server).');
    return;
  }
  if (process.argv.length > 3) throw new Error('Expected one optional bridge URL; use --help for usage');
  const bridge = process.argv[2] ?? 'ws://127.0.0.1:8765/?target=127.0.0.1:7777';
  const bridgeUrl = new URL(bridge);
  if (bridgeUrl.protocol !== 'ws:' && bridgeUrl.protocol !== 'wss:') throw new Error('Bridge URL must use ws: or wss:');
  const target = bridgeUrl.searchParams.get('target')?.match(/^([^:]+):(\d+)$/);
  if (!target) throw new Error('Bridge URL requires ?target=host:port');
  const port = Number(target[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Target port must be between 1 and 65535');
  const container = process.env.ENGINE_PROOF_CONTAINER ?? 'omp-server';
  const name = `erproof${Date.now().toString().slice(-6)}`;
  const since = new Date().toISOString();
  const transport = new WebSocketTransport(bridge);
  const raknet = new RakNetClient(transport);
  let session: SampSession | null = null;
  try {
    await transport.opened;
    const connected = await raknet.connect(target[1], port);
    const wire = new RakNetWire(raknet);
    const registerRpc = wire.onRpc.bind(wire);
    wire.onRpc = callback => registerRpc((id, body) => {
      if (id === 44 || id === 84) console.log('[raw-object-rpc]', id, Buffer.from(body).toString('hex'));
      callback(id, body);
    });
    session = new SampSession(wire, { name, token: connected.token });
    const active = session;
    const states: WorldStateEvent[] = [];
    const events: WorldEvent[] = [];
    const objects = new Map<number, Extract<WorldEvent, { type: 'objectCreate' }>['data']>();
    active.onWorldState(event => states.push(event));
    active.onWorldEvent(event => {
      events.push(event);
      if (event.type === 'objectCreate') objects.set(event.data.ObjectID, event.data);
      if (event.type === 'objectDestroy') objects.delete(event.data.ObjectID);
    });
    active.start();
    await until('spawn', () => active.state === 'spawned');

    active.chat('/erint5');
    await until('real interior 5 position and state', () =>
      states.some(s => s.kind === 'interior' && s.interior === 5) &&
      states.some(s => s.kind === 'position' && Math.abs(s.position.x - 372.35) < 0.01 && Math.abs(s.position.z - 1001.5) < 0.01));
    active.chat('/erint0');
    await until('exterior restored', () =>
      states.some(s => s.kind === 'interior' && s.interior === 0) &&
      states.some(s => s.kind === 'position' && Math.abs(s.position.x - 2495) < 0.01 && Math.abs(s.position.z - 13.4) < 0.01));

    active.chat('/objmatnative');
    await until('three native door instances and sparse green initial material', () =>
      [...objects.values()].filter(o => o.ModelID === 1502).length === 3 &&
      [...objects.values()].some(o => o.ModelID === 1502 && o.Materials[1]?.materialColour.g === 255));
    const red = await (async () => {
      await until('red player object material RPC 84', () => events.some(e => e.type === 'objectMaterial' && e.data.MaterialID === 1 && e.data.MaterialData.materialColour.r === 255));
      return events.find(e => e.type === 'objectMaterial' && e.data.MaterialID === 1 && e.data.MaterialData.materialColour.r === 255);
    })();
    assert.ok(red?.type === 'objectMaterial');
    assert.equal(red.data.MaterialData.type, ObjectMaterialType.Default);
    assert.equal(red.data.MaterialData.materialColour.g, 0);
    assert.equal(red.data.MaterialData.materialColour.a, 255);
    assert.equal(red.data.MaterialData.fontOrTexture.toLowerCase(), 'cj_wooddoor5');
    const doorIds = [...objects.values()].filter(o => o.ModelID === 1502).map(o => o.ObjectID);

    active.chat('/objtext');
    await until('text replacement RPC 84', () => events.some(e => e.type === 'objectMaterial' && e.data.ObjectID === red.data.ObjectID && e.data.MaterialData.type === ObjectMaterialType.Text));
    const text = events.find(e => e.type === 'objectMaterial' && e.data.ObjectID === red.data.ObjectID && e.data.MaterialData.type === ObjectMaterialType.Text);
    assert.ok(text?.type === 'objectMaterial');
    assert.equal(text.data.MaterialID, 1);
    assert.equal(text.data.MaterialData.materialSize, 130);
    assert.equal(text.data.MaterialData.textOrTXD, 'SA-MP\nMATERIAL TEXT');
    assert.equal(text.data.MaterialData.alignment, 1);

    active.chat('/objmath');
    await until('proof objects and per-object material state removed', () =>
      doorIds.every(id => !objects.has(id)) &&
      doorIds.every(id => !active.objectMaterialsOf().has(`${id}:1`)));

    const { stdout } = await execFileAsync('docker', ['logs', '--since', since, container], { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 });
    for (const marker of ['[erint]', '[ermat]', '[ermattext]', '[ermath]']) {
      assert.ok(stdout.split('\n').some(line => line.includes(marker) && line.includes(name)), `Missing server oracle ${marker}`);
    }
    console.log(JSON.stringify({ name, doorIds, states, red: red.data, text: text.data }));
    console.log('PROOF OK: real interior RPC/position transitions, sparse initial material, live texture/text replacement and destroy cleanup; rendering/collision require the browser proof');
  } finally {
    session?.stop();
    raknet.close('proof complete');
    await sleep(100);
    transport.close();
  }
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
