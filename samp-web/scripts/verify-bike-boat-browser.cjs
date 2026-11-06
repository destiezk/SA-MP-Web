/** Native motorcycle/motorboat proof through ordinary UI, server RPCs and keyboard controls.
 * Run sequentially under caffeinate -d -i -s. No asset, transform or session injection.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-bike-boat-browser.cjs');
  console.log('Requires app5173/assets3001/bridge8765/existing derby server with /vproof commands. UI connect/spawn, PCJ600461 and Dinghy473, HTTP206, native settings/geometry, actual controls, server packet200 callbacks and cleanup.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR. One browser, bounded300s.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/bike-boat-browser');
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
assert.ok(manifest.entries, 'Demand index missing; run import:gta -- --audit-only');
const ranges = new Map(Object.entries(manifest.entries).map(([name, row]) => [`${row.chunk}:bytes=${row.offset}-${row.offset + row.bytes - 1}`, name]));
const selected = ['pcj600.dff', 'pcj600.txd', 'dinghy.dff', 'dinghy.txd'];
selected.forEach((name) => assert.ok(manifest.entries[name], 'Missing packed source ' + name));
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(), nickname: 'vproof' + Date.now().toString().slice(-7), manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), scope: 'One native motorcycle and one motorboat; original assets and settings, client physics, ordinary server RPCs plus driver packet200 callbacks. No native exact handling parity claim.', commands: [], samples: [], requests: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const log = (row) => console.log(JSON.stringify(row));
const oracle = () => {
  const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text;
};
const distance = (a, b) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);
const speed = (row) => Math.hypot(...row.velocity.slice(0, 2));
const yaw = (q) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] ** 2 + q[2] ** 2));
const yawChange = (a, b) => Math.abs(Math.atan2(Math.sin(yaw(a.quaternion) - yaw(b.quaternion)), Math.cos(yaw(a.quaternion) - yaw(b.quaternion))));
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let connected = false;
  let environment = null;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 300000);
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  const requests = new Map();
  page.on('request', (request) => {
    if (!request.url().includes('/games/')) return;
    const range = request.headers().range || null;
    const file = new URL(request.url()).pathname.split('/').pop();
    const row = { at: Date.now(), url: request.url(), range, entry: ranges.get(`${file}:${range}`) || null };
    result.requests.push(row); requests.set(request, row);
  });
  page.on('response', (response) => {
    const row = requests.get(response.request());
    if (row) Object.assign(row, { status: response.status(), contentRange: response.headers()['content-range'] || null });
  });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 45000 });
  const click = async (name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(400);
  };
  const keys = async (names, duration) => {
    // Keep actual application key events; chat text inputs must not retain focus.
    await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    for (const name of names) await page.keyboard.down(name);
    await page.waitForTimeout(duration);
    for (const name of names.toReversed()) await page.keyboard.up(name);
  };
  const screenshot = (name) => page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const sample = async (tag) => {
    const snapshot = await page.evaluate(() => {
      const physics = window.__opensaVehicles.snapshot();
      const pool = [...window.__opensaMp.mp.vehiclesOf().values()].filter((row) => [461, 473].includes(row.ModelID));
      const geometry = pool.map((vehicle) => {
        const object = window.__opensaObjects.vehicleRootOf(vehicle.VehicleID);
        const row = { vehicleId: vehicle.VehicleID, modelId: vehicle.ModelID, vertices: 0, texturedMeshes: 0, fallback: false };
        object?.traverse((node) => {
          row.vertices += node.geometry?.attributes?.position?.count || 0;
          if ((Array.isArray(node.material) ? node.material : [node.material]).some((material) => material?.map)) row.texturedMeshes++;
          if (/fallback/i.test(node.name)) row.fallback = true;
        });
        return row;
      });
      return { physics, pool, geometry, assets: window.__opensaAssets.snapshot(), localId: window.__opensaMp.mp.localPlayerId(), seating: window.__opensaMp.localSeating(), twin: window.__opensaMp.twin(), enterState: window.__opensaMp.enterState(), character: window.__opensaMp.character(), session: window.__opensaMp.session() };
    });
    const row = { tag, at: new Date().toISOString(), ...snapshot }; result.samples.push(row); save();
    log({ tag, physics: row.physics, seating: row.seating, geometry: row.geometry }); return row;
  };
  const active = (row, model, kind) => {
    assert.equal(row.physics.active?.model, model, 'Expected active imported model');
    assert.equal(row.physics.active.kind, kind);
    return row.physics.active;
  };
  const createAndSeat = async (kind, modelId, model) => {
    await command('/vproof' + kind);
    await wait((id) => [...window.__opensaMp.mp.vehiclesOf().values()].some((row) => row.ModelID === id), modelId);
    await wait((id) => { const v = [...window.__opensaMp.mp.vehiclesOf().values()].find((row) => row.ModelID === id); let n = 0; if (v) window.__opensaObjects.vehicleRootOf(v.VehicleID)?.traverse((node) => { n += node.geometry?.attributes?.position?.count || 0; }); return n > 100; }, modelId);
    await command('/vproofseat');
    await wait((model) => window.__opensaVehicles.snapshot().active?.model === model, model);
    await page.waitForTimeout(2500);
    return sample(kind + '-settled');
  };
  const clear = async () => {
    await command('/vproofclear');
    await wait(() => ![...window.__opensaMp.mp.vehiclesOf().values()].some((row) => [461, 473].includes(row.ModelID)) && window.__opensaVehicles.snapshot().active === null);
    return sample('destroy-cleanup');
  };
  try {
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
    await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaMp && window.__opensaAssets && window.__opensaVehicles), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.nickname);
    await click('Connect'); connected = true; await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    await command('/erterrain'); await command('/camoff');
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/weather 0'); await command('/wtime 12');
    const before = await sample('before-specialized-request');
    assert.ok(!result.requests.some((row) => selected.includes(row.entry)), 'Unrequested selected models should remain absent');
    assert.equal(before.assets.transfer.fallbackChunks, 0);
    let row = await createAndSeat('bike', 461, 'pcj600');
    const bike = active(row, 'pcj600', 'bike');
    assert.equal(bike.wheelCount, 2, 'Motorcycle uses two authored wheels');
    assert.ok(bike.authoredCollision && bike.handling.mass > 0 && bike.bikeHandling, 'Native collision, handling.cfg and bike settings required');
    assert.ok(bike.ridingClip.startsWith('bikes_') && bike.riderPoseDuration > 0, 'Native motorcycle rider animation must be loaded');
    assert.ok(bike.groundedWheels > 0, 'Motorcycle suspension must contact real road');
    const upZ = 1 - 2 * (bike.quaternion[0] ** 2 + bike.quaternion[1] ** 2);
    assert.ok(upZ > 0.8, 'Motorcycle must balance upright');
    await keys(['KeyW'], 1200); row = await sample('bike-throttle'); const accelerated = active(row, 'pcj600', 'bike');
    assert.ok(distance(bike, accelerated) > 1.5 && speed(accelerated) > 1, 'Actual W must accelerate motorcycle');
    await keys(['KeyW', 'KeyA'], 350); row = await sample('bike-steer'); const steered = active(row, 'pcj600', 'bike');
    assert.ok(yawChange(accelerated, steered) > 0.04, 'Motorcycle steering must change physical heading');
    assert.ok(steered.groundedWheels > 0 && speed(steered) > 1, 'Steering and brake fixture must remain on the road and moving');
    assert.ok(1 - 2 * (steered.quaternion[0] ** 2 + steered.quaternion[1] ** 2) > 0.7, 'Steering motorcycle must remain balanced');
    await keys(['Space'], 1200); row = await sample('bike-brake'); const braked = active(row, 'pcj600', 'bike');
    assert.ok(speed(braked) < speed(steered), 'Actual brake must reduce motorcycle speed');
    await command('/vproofcheck'); await screenshot('bike-driven-native-road');
    await keys(['Enter'], 120); await wait(() => !window.__opensaMp.enterState().seated); await sample('bike-keyboard-exit');
    await clear();
    row = await createAndSeat('boat', 473, 'dinghy'); const boat = active(row, 'dinghy', 'boat');
    assert.ok(boat.ridingClip === 'drive_boat' && boat.riderPoseDuration > 0, 'Native boat driver pose must be loaded');
    assert.equal(boat.wheelCount, 0, 'Motorboat must not fabricate car wheels');
    assert.ok(boat.authoredCollision && boat.handling.mass > 0 && boat.boatHandling, 'Native collision and handling settings required');
    assert.ok(Number.isFinite(boat.waterHeight) && boat.waterSurface && Math.abs(boat.waterSurface.baseHeight) < 0.01, 'Buoyancy must use waves above native authored water height0');
    assert.ok(Math.abs(boat.position[2] - boat.waterHeight) < 3 && Math.abs(boat.velocity[2]) < 1, 'Motorboat must float stably at native water');
    await page.waitForTimeout(2000); row = await sample('boat-idle-stable'); const idle = active(row, 'dinghy', 'boat');
    assert.ok(Math.abs(idle.position[2] - boat.position[2]) < 0.75, 'Idle buoyancy must settle without sinking');
    await keys(['KeyW'], 3500); row = await sample('boat-throttle'); const underway = active(row, 'dinghy', 'boat');
    assert.ok(distance(idle, underway) > 1.5 && speed(underway) > 0.5, 'Actual W must propel boat through water');
    await keys(['KeyW', 'KeyA'], 2500); row = await sample('boat-rudder'); const turned = active(row, 'dinghy', 'boat');
    assert.ok(yawChange(underway, turned) > 0.04, 'Waterborne rudder must turn physical hull');
    await keys(['KeyS'], 7000); row = await sample('boat-reverse'); const reversed = active(row, 'dinghy', 'boat');
    const forward = [2 * (reversed.quaternion[0] * reversed.quaternion[1] - reversed.quaternion[3] * reversed.quaternion[2]), 1 - 2 * (reversed.quaternion[0] ** 2 + reversed.quaternion[2] ** 2)];
    result.boatReverseForwardSpeed = reversed.velocity[0] * forward[0] + reversed.velocity[1] * forward[1];
    assert.ok(result.boatReverseForwardSpeed < -0.1, 'Held S must reverse propulsion after braking');
    await command('/vproofcheck'); await screenshot('boat-native-water-driven');
    await keys(['Enter'], 120); await wait(() => !window.__opensaMp.enterState().seated); await sample('boat-keyboard-exit');
    await clear();
    for (const name of selected) {
      const request = result.requests.find((row) => row.entry === name); assert.ok(request, 'Demand transfer missing ' + name); assert.equal(request.status, 206, 'Selected assets must use sparse HTTP206 ' + name);
    }
    for (const id of [461, 473]) {
      const geometry = result.samples.flatMap((sample) => sample.geometry).find((row) => row.modelId === id && row.vertices > 100 && row.texturedMeshes > 0);
      assert.ok(geometry && !geometry.fallback, 'Authored textured geometry missing for ' + id);
    }
    await command('/weather ' + environment.weather); await command('/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
    await click('Disconnect'); await wait(() => window.__opensaMp.session().connection === 'closed'); connected = false;
    await page.waitForTimeout(1000); await sample('ordinary-ui-disconnect');
    const logs = oracle();
    for (const marker of [`[join] ${result.nickname}`, 'model=461', 'model=473', '[vproofsync]', '[vproofcheck]', '[vproofclear]', `[part] ${result.nickname}`]) assert.ok(logs.includes(marker), 'Missing server oracle ' + marker);
    for (const id of [461, 473]) assert.ok(new RegExp('\\[vproofsync\\].*model=' + id + ' count=').test(logs), 'No ordinary driver packet200 callback for ' + id);
    result.serverChecks = [...logs.matchAll(/\[vproofcheck\] (\d+) vehicle=(\d+) model=(\d+) state=(\d+) syncs=(\d+) pos=([-\d.]+),([-\d.]+),([-\d.]+) velocity=([-\d.]+),([-\d.]+),([-\d.]+)/g)].map((match) => ({ playerId: +match[1], vehicleId: +match[2], modelId: +match[3], state: +match[4], syncs: +match[5], position: match.slice(6, 9).map(Number), velocity: match.slice(9, 12).map(Number) }));
    for (const id of [461, 473]) {
      const check = result.serverChecks.find((row) => row.modelId === id);
      assert.ok(check && check.state === 2 && check.syncs > 5, 'Server must accept normal DRIVER packet200 state for ' + id);
      const origin = id === 461 ? [2450, -1663] : [2700, -2300];
      assert.ok(Math.hypot(check.position[0] - origin[0], check.position[1] - origin[1]) > 1.5, 'Existing server must observe client-simulated movement for ' + id);
    }
    assert.equal(result.errors.length, 0, 'No uncaught browser exceptions'); result.complete = true;
    fs.writeFileSync(path.join(output, 'browser-evidence.json'), JSON.stringify({ schemaVersion: 1, manifestSha256: result.manifestSha256, assets: [461, 473].map((id) => ({ category: 'vehicle', id, rendered: true, runtimeConnected: true, evidence: path.join(output, 'proof.json') })) }, null, 2));
    log({ complete: true, samples: result.samples.length, requests: result.requests.length, errors: result.errors });
  } catch (error) {
    result.failure = error.stack || String(error); log({ failure: result.failure }); process.exitCode = 1;
    await sample('failure-state').catch(() => {}); await screenshot('failure').catch(() => {});
  } finally {
    if (connected) {
      await command('/vproofclear').catch(() => {});
      if (environment) { await command('/weather ' + environment.weather).catch(() => {}); await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
      await click('Disconnect').catch(() => {}); await wait(() => window.__opensaMp.session().connection === 'closed').catch(() => {}); await page.waitForTimeout(1000);
    }
    try { oracle(); } catch (error) { result.cleanupOracleFailure = String(error); process.exitCode = 1; }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
