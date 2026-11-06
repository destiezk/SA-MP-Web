/** ER4/5/6 wire oracle; real rendering and physics need verify-server-world-browser.cjs.
 * Requires rebuilt addon assets, the bridge/server and compiled derby proof commands.
 * Run sequentially from samp-web: node --import tsx scripts/server-world-proof.ts [bridgeURL]
 * ENGINE_PROOF_CONTAINER optionally overrides the Docker log oracle (default omp-server).
 * --help prints usage without connecting. Scripts are excluded from the normal project
 * typecheck; check this file explicitly with the strict command documented below.
 * npx tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext
 *   --strict --esModuleInterop --skipLibCheck --types node scripts/server-world-proof.ts
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { RakNetWire } from '../src/client/raknet-wire.js';
import { SampSession, type WorldEvent } from '../src/client/samp-session.js';
import { RakNetClient } from '../src/raknet/client.js';
import { WebSocketTransport } from '../src/raknet/websocket-transport.js';

const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
async function until(label: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await sleep(25);
  }
}
async function main(): Promise<void> {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    console.log(
      'Usage: npm run proof:serverworld -- [ws://bridge/path?target=host:port]',
    );
    console.log('Default: ws://127.0.0.1:8765/?target=127.0.0.1:7777');
    console.log(
      'Requires compiled derby commands, the bridge and Docker logs; run sequentially with other proofs.',
    );
    console.log(
      'ENGINE_PROOF_CONTAINER selects the log container (default omp-server).',
    );
    console.log(
      'Run npm run proof:serverworld:browser separately for rendered and physical acceptance.',
    );
    return;
  }
  if (process.argv.length > 3)
    throw new Error('Expected one optional bridge URL; use --help for usage');
  const bridge =
    process.argv[2] ?? 'ws://127.0.0.1:8765/?target=127.0.0.1:7777';
  const bridgeUrl = new URL(bridge);
  if (bridgeUrl.protocol !== 'ws:' && bridgeUrl.protocol !== 'wss:')
    throw new Error('Bridge URL must use ws: or wss:');
  const target = bridgeUrl.searchParams.get('target')?.match(/^([^:]+):(\d+)$/);
  if (!target) throw new Error('Bridge URL requires ?target=host:port');
  const port = Number(target[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Target port must be between 1 and 65535');
  const name = `erworld${Date.now().toString().slice(-6)}`;
  const since = new Date().toISOString();
  const transport = new WebSocketTransport(bridge);
  const raknet = new RakNetClient(transport);
  let session: SampSession | null = null;
  try {
    await transport.opened;
    const connected = await raknet.connect(target[1], port);
    session = new SampSession(new RakNetWire(raknet), {
      name,
      token: connected.token,
    });
    const active = session;
    const events: WorldEvent[] = [];
    const objects = new Map<
      number,
      Extract<WorldEvent, { type: 'objectCreate' }>['data']
    >();
    active.onWorldEvent((event) => {
      events.push(event);
      if (event.type === 'objectCreate')
        objects.set(event.data.ObjectID, event.data);
      if (event.type === 'objectDestroy') objects.delete(event.data.ObjectID);
    });
    active.start();
    await until('spawn', () => active.state === 'spawned');
    active.chat('/ercol');
    await until('native, addon platform/wall and missing-model control', () =>
      [1365, 19379, 19353, 32766].every((id) =>
        [...objects.values()].some((o) => o.ModelID === id),
      ),
    );
    const native = [...objects.values()].find((o) => o.ModelID === 1365)!;
    const addon = [...objects.values()].find((o) => o.ModelID === 19379)!;
    const wall = [...objects.values()].find((o) => o.ModelID === 19353)!;
    assert.equal(addon.Rotation.y, 90, 'Wire angles are degrees');
    assert.equal(wall.Rotation.z, 90);
    active.chat('/ercolmove');
    await until('MoveObject RPC99', () =>
      events.some(
        (e) => e.type === 'objectMove' && e.data.ObjectID === native.ObjectID,
      ),
    );
    const move = events.find(
      (e) => e.type === 'objectMove' && e.data.ObjectID === native.ObjectID,
    );
    assert.ok(move?.type === 'objectMove');
    assert.equal(move.data.Speed, 2, 'Wire speed is units per second');
    assert.equal(move.data.TargetPos.x, 2499);
    active.chat('/ercolstop');
    await until('StopObject RPC122', () =>
      events.some(
        (e) => e.type === 'objectStop' && e.data.ObjectID === native.ObjectID,
      ),
    );
    active.chat('/ercolset');
    await until(
      'position and rotation RPCs',
      () =>
        events.some(
          (e) =>
            e.type === 'objectSetPosition' &&
            e.data.ObjectID === native.ObjectID &&
            e.data.Position.x === 2501,
        ) &&
        events.some(
          (e) =>
            e.type === 'objectSetRotation' &&
            e.data.ObjectID === native.ObjectID &&
            e.data.Rotation.z === 90,
        ),
    );
    active.chat('/ercoladdon');
    active.chat('/eraddonped');
    await until('addon skin actor stream', () =>
      [...active.actorsOf().values()].some((a) => a.SkinID === 300),
    );
    active.chat('/ercolwalloff');
    await until('wall destroyed', () => !objects.has(wall.ObjectID));
    active.chat('/errmstart');
    active.chat('/errmfence');
    await until('exact native fence removal', () =>
      active.removedBuildingsOf().some((r) => r.ModelID === 1410),
    );
    active.chat('/errmwild');
    await until('unsigned wildcard removal', () =>
      active.removedBuildingsOf().some((r) => r.ModelID === 0xffffffff),
    );
    const removals = active.removedBuildingsOf();
    assert.ok(
      Math.abs(removals.find((r) => r.ModelID === 1410)!.Radius - 0.1) < 1e-6,
    );
    active.chat('/ercolclear');
    await until(
      'all proof objects removed',
      () =>
        [native.ObjectID, addon.ObjectID].every((id) => !objects.has(id)) &&
        ![...objects.values()].some((o) => o.ModelID === 32766),
    );
    const { stdout } = await execFileAsync(
      'docker',
      [
        'logs',
        '--since',
        since,
        process.env.ENGINE_PROOF_CONTAINER ?? 'omp-server',
      ],
      { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
    );
    assert.ok(stdout.includes(`[ercol] ${name}`));
    for (const marker of [
      'ercolmove',
      'ercolstop',
      'ercolset',
      'eraddonped',
      'errmfence',
      'errmwild',
      'ercolclear',
    ])
      assert.ok(
        stdout.includes(`[${marker}]`),
        `Missing independent server oracle ${marker}`,
      );
    console.log(
      JSON.stringify({
        name,
        native,
        addon,
        wall,
        move: move.data,
        removals,
        actors: [...active.actorsOf().values()],
      }),
    );
    console.log(
      'PROOF OK: server object degrees/2 units-per-second Move/Stop/pose, addon actor, exact/wildcard building removal and cleanup; physics/pixels require the browser gate',
    );
  } finally {
    session?.stop();
    raknet.close('proof complete');
    await sleep(100);
    transport.close();
  }
}
main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
