/** Native rider fall-off, pedalling, waves/wakes and swimming proof through ordinary UI, server RPCs and keyboard controls.
 * Run sequentially under caffeinate -d -i -s. No asset, transform or session injection.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-rider-water-browser.cjs');
  console.log('Requires app5173/assets3001/bridge8765/existing derby server with /vproof commands. UI connect/spawn, BMX481/PCJ600461/Dinghy473 and native water, ordinary controls plus server packet200/207/death callbacks and cleanup.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR. One browser, bounded360s.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/rider-water-browser');
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
assert.ok(manifest.entries, 'Demand index missing; run import:gta -- --audit-only');
const ranges = new Map(Object.entries(manifest.entries).map(([name, row]) => [`${row.chunk}:bytes=${row.offset}-${row.offset + row.bytes - 1}`, name]));
const selected = ['bmx.dff', 'bmx.txd', 'pcj600.dff', 'pcj600.txd', 'dinghy.dff', 'dinghy.txd'];
selected.forEach((name) => assert.ok(manifest.entries[name], 'Missing packed source ' + name));
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(), nickname: 'vproof' + Date.now().toString().slice(-7), manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), scope: 'Native bicycle pedal/sprint/coast, actual PCJ600-to-authored3055 wall collision and physical rider release, shared animated native water, motorboat wakes, surface/dive/ascent/breath/shore swimming and normal drowning death. Original assets, read-only telemetry and ordinary UI/server commands; no pose/physics/session injection.', commands: [], samples: [], requests: [], errors: [] };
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
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 360000);
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  page.on('console', (msg) => { if (msg.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(msg.text())) { result.errors.push(msg.text()); save(); } });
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
  const blur = () => page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
  const drive = async (names, duration, tag) => { await blur(); for (const name of names) await page.keyboard.down(name); try { await page.waitForTimeout(duration); return await sample(tag); } finally { for (const name of names.toReversed()) await page.keyboard.up(name); } };
  const screenshot = (name) => page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const sample = async (tag) => {
    const snapshot = await page.evaluate(() => {
      const physics = window.__opensaVehicles.snapshot();
      const pool = [...window.__opensaMp.mp.vehiclesOf().values()].filter((row) => [461, 473, 481].includes(row.ModelID));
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
      return { animation: window.__opensaMp.animation(), swimmingAssets: window.__opensaMp.swimmingAssets(), waterRenderer: window.__opensaMp.waterRenderer(), physics, pool, geometry, swimming: window.__opensaMp.swimming(), water: window.__opensaMp.water(2700, -2300), waterClock: window.__opensaMp.waterClock(), wakes: window.__opensaMp.wakes(), vitals: window.__opensaMp.vitals(), assets: window.__opensaAssets.snapshot(), localId: window.__opensaMp.mp.localPlayerId(), seating: window.__opensaMp.localSeating(), twin: window.__opensaMp.twin(), enterState: window.__opensaMp.enterState(), character: window.__opensaMp.character(), session: window.__opensaMp.session() };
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
    result.settling ??= [];
    for (let i = 0; i < 25; i++) {
      result.settling.push({ kind, at: Date.now(), ...await page.evaluate(() => ({ active: window.__opensaVehicles.snapshot().active, enterState: window.__opensaMp.enterState() })) });
      await page.waitForTimeout(100);
    }
    return sample(kind + '-settled');
  };
  const clear = async () => {
    await command('/vproofclear');
    await wait(() => ![...window.__opensaMp.mp.vehiclesOf().values()].some((row) => [461, 473, 481].includes(row.ModelID)) && window.__opensaVehicles.snapshot().active === null && window.__opensaMp.twin() === null);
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
    const before = await sample('before-rider-water');
    assert.equal(before.assets.transfer.fallbackChunks, 0);
    let row = await createAndSeat('bicycle', 481, 'bmx');
    assert.equal(active(row, 'bmx', 'bicycle').wheelCount, 2);
    assert.equal(active(row, 'bmx', 'bicycle').ridingClip, 'bmx_ride');
    row = await drive(['KeyW'], 1700, 'bicycle-native-pedal');
    assert.equal(row.enterState.rider.clip, 'bmx_pedal');
    assert.equal(row.animation.clip, 'bmx_pedal'); assert.ok(row.animation.time > 0 && row.animation.duration > 0.1);
    assert.ok(row.physics.active.pedals?.available && row.physics.active.pedals.cyclesPerSecond > 0 && Math.abs(row.physics.active.pedals.angle) > 0.01, 'Authored native chainset and pedal frames must rotate with the rider');
    assert.ok(row.enterState.rider.cadence >= 0.6 && row.enterState.rider.cadence <= 2.2);
    const pedalPosition = active(row, 'bmx', 'bicycle').position;
    row = await drive(['KeyW', 'ShiftLeft'], 1200, 'bicycle-native-sprint');
    assert.equal(row.enterState.rider.clip, 'bmx_sprint'); assert.equal(row.animation.clip, 'bmx_sprint');
    assert.ok(Math.hypot(row.physics.active.position[0] - pedalPosition[0], row.physics.active.position[1] - pedalPosition[1]) > 1);
    await page.waitForTimeout(200);
    row = await sample('bicycle-coast'); assert.equal(row.enterState.rider.clip, 'bmx_ride'); assert.equal(row.physics.active.pedals.cyclesPerSecond, 0);
    await command('/vproofcheck');
    row = await sample('bicycle-late-coast-upright');
    assert.ok(1 - 2 * (row.physics.active.quaternion[0] ** 2 + row.physics.active.quaternion[1] ** 2) > 0.95, 'Light bicycle must stay upright after off-throttle braking, including the photo moment');
    const beforeBrake = Math.hypot(...row.physics.active.velocity.slice(0, 2));
    row = await drive(['Space'], 1500, 'bicycle-rear-handbrake');
    assert.ok(1 - 2 * (row.physics.active.quaternion[0] ** 2 + row.physics.active.quaternion[1] ** 2) > 0.95);
    assert.ok(Math.hypot(...row.physics.active.velocity.slice(0, 2)) < beforeBrake * 0.7, 'Rear handbrake must slow the bicycle without a false nose-over');
    await page.locator('canvas').first().evaluate((canvas) => canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, movementX: -100, movementY: 0 })));
    await page.waitForTimeout(200);
    await screenshot('native-bicycle-pedalling');
    await clear();

    row = await createAndSeat('fall', 461, 'pcj600');
    assert.ok(row.physics.active.groundedWheels > 0);
    await wait(() => window.__opensaObjects.snapshot().some((row) => row.modelId === 3055 && row.collision.status === 'ready' && row.collision.bodies > 0));
    const wall = await page.evaluate(() => window.__opensaObjects.snapshot());
    result.fallObjects = wall;
    assert.ok(wall.some((row) => row.modelId === 3055 && row.collision.boxes > 0 && row.collision.bodies > 0), 'Fall fixture uses actual authored garage shutter COL');
    await blur(); await page.keyboard.down('KeyW');
    try {
      await wait(() => window.__opensaMp.enterState().rider.lastFall?.reason === 'impact');
      row = await sample('bike-real-wall-fall-off');
    } finally { await page.keyboard.up('KeyW'); }
    assert.equal(row.enterState.seated, false);
    assert.ok(Math.hypot(...row.enterState.rider.lastFall.velocity.slice(0, 2)) >= 8, 'Release inherits actual pre-impact momentum');
    assert.ok(row.enterState.rider.recoveryRemaining > 0);
    await screenshot('bike-wall-impact-release');
    await wait(() => window.__opensaMp.enterState().rider.recoveryRemaining === 0);
    const recovered = await sample('bike-on-foot-recovered');
    assert.equal(recovered.enterState.seated, false);
    await command('/vproofwatercheck');
    const fallCheck = [...oracle().matchAll(/\[vwatercheck\].*state=(\d+).*pos=([-\d.]+),([-\d.]+),([-\d.]+)/g)].at(-1);
    assert.ok(fallCheck && +fallCheck[1] === 1, 'Released rider must return to server OnFoot state even while bike simulation continues');
    result.fallServerCheck = { state: +fallCheck[1], position: fallCheck.slice(2, 5).map(Number) };
    await clear();

    row = await createAndSeat('boat', 473, 'dinghy');
    const waterA = row.water;
    assert.ok(waterA && Number.isFinite(waterA.height));
    await page.waitForTimeout(1300);
    row = await sample('animated-native-water');
    assert.equal(row.waterRenderer.seconds, row.waterClock.seconds); assert.equal(row.waterRenderer.wavyness, row.waterClock.wavyness); assert.ok(row.waterRenderer.vertices > 1000);
    assert.ok(row.waterClock.seconds > result.samples.find((sample) => sample.tag === 'boat-settled').waterClock.seconds);
    assert.ok(Math.abs(row.water.height - waterA.height) > 0.00001, 'Shared water clock changes sampled native wave height');
    assert.ok(Math.abs(Math.hypot(...row.water.normal) - 1) < 0.001);
    assert.ok(Math.hypot(row.water.normal[0], row.water.normal[1]) > 0.000001, 'Waves expose a non-flat normal');
    row = await drive(['KeyW'], 6500, 'boat-physical-wake');
    assert.ok(row.wakes.trails.some((trail) => trail.points.length >= 2), 'Moving physical hull emits bounded wake points');
    assert.ok(row.wakes.vertices > 0, 'Wake renderer emits real foam geometry');
    for (const trail of row.wakes.trails) assert.ok(trail.points.length <= 32);
    await screenshot('native-waves-and-wake'); await command('/vproofcheck');
    await drive(['Space'], 2500, 'boat-braking');
    await keys(['Enter'], 120);
    await wait(() => !window.__opensaMp.enterState().seated);
    await wait(() => window.__opensaMp.swimming().active);
    row = await sample('boat-exit-to-swim'); assert.ok(row.swimming.active);
    await command('/vproofwatercheck');

    await command('/vproofswim');
    await wait(() => window.__opensaMp.swimming().active);
    await page.waitForTimeout(1500);
    await wait(() => window.__opensaMp.swimmingAssets().loaded);
    row = await sample('native-water-tread'); assert.equal(row.swimming.state, 'tread'); assert.equal(row.animation.clip, 'swim_tread');
    assert.equal(row.wakes.trails.length, 0, 'Destroyed boat releases its wake');
    const swimStart = row.character.position;
    row = await drive(['KeyW'], 1800, 'surface-breaststroke');
    assert.equal(row.swimming.clip, 'swim_breast'); assert.equal(row.animation.clip, 'swim_breast');
    assert.ok(Math.hypot(row.character.position[0] - swimStart[0], row.character.position[1] - swimStart[1]) > 1.5);
    row = await drive(['KeyW', 'ShiftLeft'], 1500, 'surface-crawl'); assert.equal(row.swimming.clip, 'swim_crawl');
    row = await drive(['KeyX'], 2200, 'native-dive-underwater');
    assert.ok(row.swimming.submerged && row.swimming.breathFraction < 1);
    assert.ok(row.character.position[2] < row.water.height - 0.65);
    assert.ok(await page.locator('progress.sa-breath-bar').isVisible(), 'Submerged player can see remaining breath');
    const breathUnder = row.swimming.breathSeconds;
    await screenshot('native-underwater-swim');
    row = await drive(['Space'], 2400, 'swim-ascent');
    await page.waitForTimeout(2000); row = await sample('surface-breath-recovery');
    assert.ok(row.swimming.breathSeconds > breathUnder);
    await command('/vproofwatercheck');

    await command('/vproofshore'); await command('/camoff');
    await wait(() => window.__opensaMp.swimming().active);
    await blur(); await page.keyboard.down('KeyW');
    try {
      await page.waitForFunction(() => !window.__opensaMp.swimming().active && window.__opensaMp.character().grounded && window.__opensaMp.character().position[1] > -1912, null, { timeout: 25000 });
      row = await sample('actual-native-shore-walk-out');
    } finally { await page.keyboard.up('KeyW'); }
    assert.equal(row.swimming.active, false); assert.ok(row.character.grounded);
    await screenshot('native-beach-walk-out'); await command('/vproofwatercheck');

    await command('/vproofdrown'); await wait(() => window.__opensaMp.swimming().active);
    await blur(); await page.keyboard.down('KeyX');
    try {
      await page.waitForFunction(() => window.__opensaMp.vitals().health <= 0 || window.__opensaMp.session().session !== 'spawned', null, { timeout: 35000 });
      row = await sample('native-drowning-death');
    } finally { await page.keyboard.up('KeyX'); }
    assert.ok(row.vitals.health <= 0 || row.session.session !== 'spawned');
    await page.waitForTimeout(1000);
    const drownLogs = oracle();
    assert.ok(/\[vwaterdeath\].*reason=53/.test(drownLogs), 'Normal server death must carry drowning cause53');
    await command('/vproofclear');
    await command('/weather ' + environment.weather); await command('/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
    await click('Disconnect'); await wait(() => window.__opensaMp.session().connection === 'closed'); connected = false;
    await page.waitForTimeout(1000); await sample('ordinary-ui-disconnect');
    const logs = oracle();
    for (const marker of [`[join] ${result.nickname}`, 'model=481', 'model=461', 'model=473', '[vproofsync]', '[vproofcheck]', '[vwatercreate]', '[vwatersync]', '[vwatercheck]', '[vwaterdeath]', `[part] ${result.nickname}`]) assert.ok(logs.includes(marker), 'Missing server oracle ' + marker);
    for (const id of [481, 461, 473]) assert.ok(new RegExp('\\[vproofsync\\].*model=' + id + ' count=').test(logs), 'No ordinary driver packet200 callback for ' + id);
    assert.ok(/\[vwatercheck\].*state=1.*updates=[1-9]/.test(logs), 'Existing server must observe ordinary on-foot packet207 during swimming/fall-off');
    assert.ok(/\[vwaterdeath\].*reason=53/.test(logs), 'Drowning death uses cause53 through normal session lifecycle');
    for (const id of [481, 461, 473]) assert.ok(result.samples.some((row) => row.geometry.some((geometry) => geometry.modelId === id && geometry.vertices > 100 && geometry.texturedMeshes > 0 && !geometry.fallback)), 'Original textured geometry required for ' + id);
    assert.equal(result.errors.length, 0, 'No uncaught browser exceptions'); result.complete = true;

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
