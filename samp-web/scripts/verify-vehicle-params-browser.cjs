/** Native RPC24 engine/door policy proof, actual manual keyboard and native getters. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-vehicle-params-browser.cjs');
  console.log('Native RPC24 engine/doors, delayed cold model manual entry, locked force-seat bypass, real physical coast/braking. No gameplay injection.');
  console.log('Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
  process.exit(0);
}
assert.equal(process.argv.length, 2);
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/vehicle-params-browser');
fs.mkdirSync(output, { recursive: true });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-controls.ts',
  'opensa-main/packages/game/src/vehicle/driver-input-policy.ts',
  'opensa-main/packages/game/src/plugins/mp/local-player-sync.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/input/keyboard/keyboard.ts',
  'opensa-main/packages/game/src/character/character-controller.system.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/protocol.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts',
  'opensa-main/apps/web/src/ui/mp/vehicle-twin-lifecycle.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-parameter-policy.ts',
  'samp-web/scripts/verify-vehicle-params-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.filter((file) => fs.existsSync(path.join(root, file))).map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const result = { startedAt: new Date().toISOString(), name: 'vparams' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], phases: [], screenshots: [], errors: [], scope: 'Native RPC24 engine and door parameters; cold/loaded manual entry, forced seating, physical engine cut/coast/braking with preserved driver intent. Native -1 setter/raw getter recorded distinctly from delivered pool policy.' };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs; };
const nativeRows = (logs) => [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/g)].map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], vehicleId: +m[4], seat: +m[5], position: m[7].split(',').map(Number), car: m[8].split(',').map(Number), velocity: m[10].split(',').map(Number), keys: +m[11], upDown: +m[12], leftRight: +m[13], driverUpdates: +m[14], passengerUpdates: +m[15], footUpdates: +m[16] }));
const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 240000);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let releaseModel; const modelGate = new Promise((resolve) => { releaseModel = resolve; });
  const entry = JSON.parse(fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'))).entries['sultan.dff'];
  await page.route('**/' + entry.chunk, async (route) => {
    if (route.request().headers().range === `bytes=${entry.offset}-${entry.offset + entry.bytes - 1}`) {
      result.coldModelRequestedAt = new Date().toISOString(); save();
      await modelGate; result.coldModelReleasedAt = new Date().toISOString(); save();
    }
    await route.continue();
  });
  const held = new Set(); let environment;
  const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const command = async (text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(180); };
  const blur = () => page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
  const down = async (keys) => { await blur(); for (const key of keys) { await page.keyboard.down(key); held.add(key); } };
  const up = async () => { await blur(); for (const key of [...held].reverse()) { await page.keyboard.up(key); held.delete(key); } await page.waitForTimeout(100); };
  const read = () => page.evaluate(() => {
    const pool = [...window.__opensaMp.mp.vehiclesOf().values()];
    const root = pool[0] && window.__opensaObjects.vehicleRootOf(pool[0].VehicleID);
    let meshVertices = 0; root?.traverse((node) => { meshVertices += node.geometry?.attributes?.position?.count || 0; });
    return { character: window.__opensaMp.character(), twin: window.__opensaMp.twin(), seating: window.__opensaMp.localSeating(), enter: window.__opensaMp.enterState(), pool, meshVertices, vehicles: window.__opensaVehicles.snapshot() };
  });
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), ...(await read()) }; result.samples.push(row); save(); console.log(JSON.stringify({ tag, position: row.vehicles.active?.position, velocity: row.vehicles.active?.velocity, params: row.pool[0]?.Params, twin: row.twin, meshVertices: row.meshVertices })); return row; };
  const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  const speed = (row) => Math.hypot(...row.vehicles.active.velocity.slice(0, 2));
  const native = async (tag) => { await command('/pmcheck ' + tag); await command('/vpcheck ' + tag); const logs = oracle(); const row = nativeRows(logs).findLast((row) => row.playerId === result.playerId && row.tag === tag); assert.ok(row); return row; };
  const driverIntent = async (tag, keys, mask, duration = 650, lr = 0) => {
    await command('/pmtrace'); await command('/pmcheck start-' + tag); const before = await sample(tag + '-before');
    await down(keys); await page.waitForTimeout(duration); const after = await sample(tag + '-held'); await up(); const row = await native(tag);
    const rows = nativeRows(oracle()); const start = rows.findLastIndex((row) => row.tag === 'start-' + tag && row.playerId === result.playerId);
    const updates = rows.slice(start + 1).filter((row) => row.playerId === result.playerId && row.tag === 'received-sync');
    assert.ok(updates.some((row) => row.state === 2 && row.keys === mask && row.upDown === 0 && row.leftRight === lr), 'Native actual held intent ' + tag);
    assert.equal(row.state, 2); assert.equal(row.seat, 0); assert.ok(row.driverUpdates > 5); assert.equal(row.passengerUpdates, 0);
    const phase = { tag, before, after, native: row, updates, travel: distance(before.vehicles.active.position, after.vehicles.active.position), beforeSpeed: speed(before), afterSpeed: speed(after) };
    result.phases.push(phase); save(); return phase;
  };
  page.on('pageerror', (error) => { result.errors.push(error.stack || error.message); save(); });
  try {
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.name); await click('Connect'); await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/weather 0'); await command('/wtime 12'); await command('/vcsetup'); await command('/vpdoors 1'); await command('/vpnear');
    await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.doors === 1);
    for (let attempt = 0; attempt < 100 && !result.coldModelRequestedAt; attempt++) await page.waitForTimeout(100);
    assert.ok(result.coldModelRequestedAt && !result.coldModelReleasedAt, 'Cold Sultan DFF response must actually be held');
    await down(['Enter']); await page.waitForTimeout(180); await up(); await page.waitForTimeout(550);
    const coldLocked = await sample('cold-model-locked-manual-entry-rejected'); assert.equal(coldLocked.twin, null); assert.equal(coldLocked.meshVertices, 0);
    const coldNative = await native('cold-locked'); assert.equal(coldNative.state, 1); await screenshot('cold-locked-door');
    await command('/vpdoors 0');
    await down(['Enter']); await page.waitForTimeout(180); await up();
    await sample('unlocked-entry-pending-cold-model');
    assert.ok(!result.coldModelReleasedAt, 'Model must remain pending during ordinary entry request');
    await command('/vpdoors 1');
    releaseModel();
    await wait(() => { const v = [...window.__opensaMp.mp.vehiclesOf().values()][0]; let count = 0; window.__opensaObjects.vehicleRootOf(v.VehicleID)?.traverse((node) => count += node.geometry?.attributes?.position?.count || 0); return count > 100; });
    await wait(() => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await sample('door-relocked-before-async-model-commit');
    await down(['Enter']); await page.waitForTimeout(180); await up(); await page.waitForTimeout(650);
    const loadedLocked = await sample('loaded-model-locked-manual-entry-rejected'); assert.equal(loadedLocked.twin, null); assert.ok(loadedLocked.meshVertices > 100); assert.equal((await native('loaded-locked')).state, 1); await screenshot('loaded-locked-door');
    await command('/vpdoors 0'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.doors === 0);
    await down(['Enter']); await page.waitForTimeout(180); await up();
    await wait(() => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.passenger === false);
    await sample('unlocked-ordinary-manual-entry-seated'); assert.equal((await native('unlocked-manual')).state, 2); await screenshot('unlocked-manual-entry');
    await command('/pmseat ' + result.playerId + ' -1'); await wait(() => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await command('/vpdoors 1'); await command('/vcdriver ' + result.playerId);
    await wait(() => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.passenger === false);
    const forced = await sample('locked-native-rpc70-forced-seat'); assert.equal(forced.pool[0].Params.doors, 1); assert.equal((await native('locked-forced')).state, 2);
    await screenshot('locked-native-forced-seat');
    // Native longitudinal road reset; verify actual body convergence before controls.
    await command('/dcdestroy'); await wait(() => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await command('/vcsetup'); await command('/vproad'); await command('/vcdriver ' + result.playerId);
    await wait(() => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.passenger === false);
    await wait(() => { const a = window.__opensaVehicles.snapshot().active; return a && Math.abs(a.position[0] - 2443) < .8 && Math.abs(a.position[1] + 1660) < .8 && Math.abs(a.quaternion[2]) > .65 && Math.abs(a.quaternion[3]) > .65; });
    await page.waitForTimeout(700); const automatic = await sample('raw-unset-default-automatic-engine'); await native('raw-default');
    result.unsetDefault = { pool: automatic.pool[0].Params, nativeMarker: oracle().split('\n').findLast((line) => line.includes('tag=raw-default')) };
    const ordinary = await driverIntent('unset-automatic-W', ['KeyW'], 8, 800); assert.ok(ordinary.travel > .6 && ordinary.afterSpeed > ordinary.beforeSpeed + 1, 'Unset default must permit ordinary propulsion');
    await down(['Space']);
    await wait(() => { const a = window.__opensaVehicles.snapshot().active; return a && Math.hypot(...a.velocity.slice(0, 2)) < .1; }, null, 8000);
    await page.waitForTimeout(200); await up();
    await command('/vpengine 0'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.engine === 0);
    const restOff = await driverIntent('engine-off-rest-W', ['KeyW'], 8, 1100); assert.ok(restOff.beforeSpeed < .15, 'Engine-off rest test must actually begin at rest'); assert.ok(restOff.travel < .6 && restOff.afterSpeed < .35, 'Engine off at rest must suppress propulsion while preserving native W8'); await screenshot('engine-off-held-W');
    await command('/vpengine 1'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.engine === 1);
    const engineOn = await driverIntent('engine-on-W', ['KeyW'], 8, 1100); assert.ok(engineOn.travel > .6 && engineOn.afterSpeed > engineOn.beforeSpeed + 1 && engineOn.afterSpeed > restOff.afterSpeed + 1, 'Explicit engine-on must positively restore acceleration compared with actual engine-off control');
    await command('/vpengine 0'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.engine === 0);
    const coast = await driverIntent('moving-engine-cut-W-and-steer-A', ['KeyW', 'KeyA'], 8, 650, -128);
    assert.ok(coast.beforeSpeed > .5 && coast.travel > .3, 'Engine cut must preserve actual physical coast while steering');
    assert.ok(coast.afterSpeed <= coast.beforeSpeed + .25, 'Held W cannot propel with engine off');
    const yaw = (row) => 2 * Math.atan2(row.vehicles.active.quaternion[2], row.vehicles.active.quaternion[3]);
    const yawDelta = yaw(coast.after) - yaw(coast.before);
    result.engineOffSteeringRadians = Math.abs(Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta))); save();
    assert.ok(result.engineOffSteeringRadians > .015, 'Actual moving engine-off car must respond to steering');
    const primeMovingCut = async () => {
      // Independent native road fixture prevents the earlier real turn from steering later controls into a curb.
      await command('/dcdestroy'); await wait(() => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
      await command('/vcsetup'); await command('/vproad'); await command('/vcdriver ' + result.playerId);
      await wait(() => { const a = window.__opensaVehicles.snapshot().active; return window.__opensaMp.enterState().seated && a && Math.abs(a.position[0] - 2443) < .8 && Math.abs(a.position[1] + 1660) < .8 && Math.abs(a.quaternion[2]) > .65 && Math.abs(a.quaternion[3]) > .65 && a.groundedWheels >= 2; });
      await command('/vpengine 1'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.engine === 1);
      await down(['KeyW']);
      await wait(() => { const a = window.__opensaVehicles.snapshot().active; return a && Math.hypot(...a.velocity.slice(0, 2)) > 3; }, null, 8000);
      await sample('independent-native-road-seed-actually-moving'); await up();
      await command('/vpengine 0'); await wait(() => [...window.__opensaMp.mp.vehiclesOf().values()][0]?.Params?.engine === 0);
    };
    await primeMovingCut();
    const brake = await driverIntent('engine-off-service-brake-S', ['KeyS'], 32, 650);
    assert.ok(brake.beforeSpeed > .5 && brake.afterSpeed < brake.beforeSpeed - .2, 'Service brake must slow an actually moving engine-off car');
    await primeMovingCut();
    const handbrake = await driverIntent('engine-off-handbrake-Space', ['Space'], 128, 2400);
    assert.ok(handbrake.beforeSpeed > .5 && handbrake.afterSpeed < .35, 'Handbrake must stop an actually moving engine-off car'); await screenshot('engine-cut-coast-and-braking');
    await command('/vpengine -1'); await page.waitForTimeout(500); const rawUnset = await sample('native-unset-setter-raw-and-delivered-policy'); await native('unset-after-off');
    result.unsetAfterOff = { requested: -1, pool: rawUnset.pool[0].Params, nativeMarker: oracle().split('\n').findLast((line) => line.includes('tag=unset-after-off')), interpretation: 'Native setter -1 may preserve previous native field. Only delivered Params determines automatic policy; this is not a native unset-after-off oracle.' };
    if (rawUnset.pool[0].Params?.engine === -1) {
      const deliveredAutomatic = await driverIntent('delivered-unset-automatic-W', ['KeyW'], 8, 850);
      assert.ok(deliveredAutomatic.travel > .6 && deliveredAutomatic.afterSpeed > 1, 'Delivered raw-1 must use ordinary local automatic propulsion');
      result.unsetAfterOff.deliveredAutomaticObserved = true;
      await down(['Space']); await page.waitForTimeout(1100); await up();
    } else result.unsetAfterOff.deliveredAutomaticObserved = false;
    // Explicit off remains compatible with a real natural manual exit.
    await command('/vpengine 0'); await down(['Enter']); await page.waitForTimeout(180); await up();
    await wait(() => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await sample('engine-off-manual-exit'); assert.equal((await native('engine-off-exit')).state, 1); await screenshot('engine-off-manual-exit');
    const markers = [...oracle().matchAll(/\[vpcheck\] player=(\d+) tag=(\S+) vehicle=(\d+) model=(\d+) engine=(-?\d+) lights=(-?\d+) alarm=(-?\d+) doors=(-?\d+)/g)].filter((m) => +m[1] === result.playerId).map((m) => ({ tag:m[2], vehicleId:+m[3], model:+m[4], engine:+m[5], lights:+m[6], alarm:+m[7], doors:+m[8] }));
    result.nativeParameters = markers; assert.ok(markers.some((m) => m.engine === 0)); assert.ok(markers.some((m) => m.engine === 1)); assert.ok(markers.some((m) => m.doors === 0)); assert.ok(markers.some((m) => m.doors === 1));
    assert.equal(result.errors.length, 0); result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore); result.completed = true;
  } catch(error) { result.failure = error.stack || String(error); process.exitCode = 1; console.log(result.failure); await sample('failure-state').catch(() => {}); await screenshot('failure-state').catch(() => {}); }
  finally {
    releaseModel(); clearTimeout(deadline); await up().catch(() => {});
    if(environment) { await command('/weather ' + environment.weather).catch(() => {}); await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    await command('/voclear').catch(() => {}); await click('Disconnect').catch(() => {}); await browser.close(); try { oracle(); } catch(error) { result.oracleError = error.message; } result.finishedAt = new Date().toISOString(); save();
  }
})();
