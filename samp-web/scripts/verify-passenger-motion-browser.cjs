/** Actual browser driver200/passenger211 motion, turn, brake and lifecycle proof.
 * Sequential under caffeinate. Diagnostics are read-only; no injected packets, health or transforms.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-passenger-motion-browser.cjs');
  console.log('Two actual browsers: native Sultan560 driven with normal keyboard input; passenger chassis/body/rider/camera follows ordinary200 without becoming driver. Exit/reseat, interior, destroy/reuse and reconnect controls. Requires existing local stack and /vc* /vo* /pm* derby fixtures. Sequential; bounded360s.');
  console.log('Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. No packet/state injection.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/passenger-motion-browser');
fs.mkdirSync(output, { recursive: true });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/apps/web/src/ui/mp/vehicle-twin-lifecycle.ts',
  'opensa-main/packages/game/src/plugins/mp/vehicle-occupant-death.ts',
  'opensa-main/packages/game/src/plugins/mp/vehicle-combat.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-health.ts',
  'opensa-main/packages/game/src/plugins/mp/local-player-sync.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-damage.system.ts',
  'opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/protocol.ts',
  'opensa-main/packages/game/src/vehicle/driver-input-policy.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-parameter-policy.ts',
  'opensa-main/packages/game/src/character/character-controller.system.ts',
  'opensa-main/packages/game/src/input/keyboard/keyboard.ts',
  'samp-web/scripts/verify-passenger-motion-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.filter((name) => fs.existsSync(path.join(root, name))).map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
const suffix = Date.now().toString().slice(-6);
const result = {
  startedAt: new Date().toISOString(), driverName: 'pmdrive' + suffix, passengerName: 'pmpass' + suffix,
  sourceHashesBefore: hashes(), commands: [], samples: [], serverChecks: [], screenshots: [], errors: [],
  scope: 'Two actual browser clients; native driver200 motion/turn/brake and passenger211 body/rider/camera alignment. Server-native pose, quaternion, velocity, seat/state and bounded update counts independently observe authority. Lifecycle exit/reseat/interior/destroy-reuse/reconnect. No injected packets or transforms; no full vehicle/network fidelity claim.',
};
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 360000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [driver, passenger] = await Promise.all(contexts.map((context) => context.newPage()));
  let environment = null;
  const who = (page) => page === driver ? 'driver' : 'passenger';
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const command = async (page, text, delay = 180) => {
    await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(delay);
  };
  const keys = async (page, names, duration) => {
    await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    for (const name of names) await page.keyboard.down(name);
    try { await page.waitForTimeout(duration); } finally { for (const name of names.toReversed()) await page.keyboard.up(name); }
  };
  const read = (page) => page.evaluate(() => {
    const mp = window.__opensaMp;
    const camera = window.__opensaMarkers.camera;
    const rider = window.__opensaPlayerAttachments.localRoot;
    const twin = mp.twin();
    const character = mp.character();
    const body = character.bodyPosition;
    const floor = mp.probeGround(body[0], body[1], body[2]);
    const wrapper = twin ? window.__opensaObjects.vehicleRootOf(twin.vehicleId) : null;
    return {
      vitals: mp.vitals(), character, floor, session: mp.session(),
      localId: mp.mp.localPlayerId(), seating: mp.localSeating(), enterState: mp.enterState(),
      vehicles: window.__opensaVehicles.snapshot(),
      renderedCars: window.__opensaImportedVehicles.snapshot().vehicles.map((vehicle) => ({ model: vehicle.model, position: vehicle.position, uuid: vehicle.uuid })),
      twin, wire: mp.localWire(),
      rider: { position: rider.position.toArray(), quaternion: rider.quaternion.toArray() },
      camera: { position: [camera.position.x, -camera.position.z, camera.position.y], quaternion: camera.quaternion.toArray() },
      remoteVehicle: wrapper ? { position: wrapper.position.toArray(), quaternion: wrapper.quaternion.toArray(), visible: wrapper.visible } : null,
      relays: window.__passengerMotionRelays ?? [],
      pool: [...mp.mp.vehiclesOf().values()], world: window.__opensaWorld.snapshot(),
    };
  });
  const sample = async (tag) => {
    const [driverState, passengerState] = await Promise.all([read(driver), read(passenger)]);
    const row = { tag, at: new Date().toISOString(), driver: driverState, passenger: passengerState };
    result.samples.push(row); save();
    console.log(JSON.stringify({ tag, driver: driverState.vehicles.active?.position, passenger: passengerState.vehicles.active?.position, rider: passengerState.rider.position, twin: passengerState.twin }));
    return row;
  };
  const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  const check = async (page, tag) => {
    await command(page, '/pmcheck ' + tag); await page.waitForTimeout(150);
    const logs = oracle();
    const matches = [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/g)];
    const match = matches.findLast((m) => +m[1] === (page === driver ? result.driverId : result.passengerId) && m[2] === tag);
    assert.ok(match, 'Independent native getter missing: ' + who(page) + ' ' + tag);
    const vector = (value) => value.split(',').map(Number);
    const row = { who: who(page), tag, playerId: +match[1], state: +match[3], vehicleId: +match[4], seat: +match[5], interior: +match[6], position: vector(match[7]), car: vector(match[8]), quaternion: vector(match[9]), velocity: vector(match[10]), keys: +match[11], upDown: +match[12], leftRight: +match[13], driverUpdates: +match[14], passengerUpdates: +match[15], footUpdates: +match[16] };
    result.serverChecks.push(row); save(); return row;
  };
  const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
  const speed = (player) => Math.hypot(...player.vehicles.active.velocity);
  const aligned = (row, tag) => {
    const d = row.driver.vehicles.active; const p = row.passenger.vehicles.active;
    assert.ok(d && p, tag + ': both real chassis must exist');
    assert.equal(row.passenger.twin?.passenger, true, tag + ': passenger authority');
    assert.ok(distance(d.position, p.position) < 1.3, tag + ': passenger body must follow actual driver200 chassis');
    assert.ok(row.passenger.renderedCars.some((car) => car.model === 'sultan' && distance(car.position, p.position) < .03), tag + ': actual rendered passenger chassis stays on its body');
    assert.ok(distance(row.passenger.rider.position, p.position) < 2.5, tag + ': actual rider stays on passenger chassis');
    assert.ok(distance(row.passenger.character.position, p.position) < 2.5, tag + ': character stays on passenger chassis');
    assert.ok(distance(row.passenger.camera.position, p.position) < 16, tag + ': actual follow camera stays near moving chassis');
    const q = Math.abs(d.quaternion.reduce((sum, value, index) => sum + value * p.quaternion[index], 0));
    assert.ok(q > .98, tag + ': passenger follows actual driver rotation');
    const passengerRelay = row.driver.relays.findLast((entry) => entry.type === 'passenger' && entry.playerId === row.passenger.localId);
    assert.ok(passengerRelay, tag + ': actual211 must relay back through the real server');
    assert.ok(distance([passengerRelay.data.Position.x, passengerRelay.data.Position.y, passengerRelay.data.Position.z], row.passenger.rider.position) < .2, tag + ': actual relayed211 must carry the seated rider position');
    const driverRelay = row.passenger.relays.findLast((entry) => entry.type === 'vehicle' && entry.playerId === row.driver.localId);
    assert.ok(driverRelay, tag + ': actual200 must relay back through the real server');
    assert.ok(distance([driverRelay.data.Position.x, driverRelay.data.Position.y, driverRelay.data.Position.z], p.position) < .3, tag + ': passenger body follows actual received200');
  };
  const groundedExit = (row, tag) => {
    const player = row.passenger;
    assert.equal(player.character.grounded, true, tag + ': actual on-foot capsule is grounded');
    assert.ok(Number.isFinite(player.floor), tag + ': actual authored support ray is present');
    const clearance = player.character.bodyPosition[2] - player.floor;
    const expected = player.character.halfExtents[2] + .02;
    assert.ok(Math.abs(clearance - expected) < .08, tag + ': actual capsule center clears native floor by its configured halfheight and contact margin');
    assert.ok(distance(player.character.bodyPosition, player.character.position) < .08, tag + ': character view follows actual physical capsule');
    assert.ok(distance(player.rider.position, player.character.bodyPosition) < .08, tag + ': rendered full-height rider follows actual physical capsule');
    return { body: player.character.bodyPosition, floor: player.floor, halfExtents: player.character.halfExtents, clearance, expected };
  };
  const driveTrace = async (tag, names, duration) => {
    const count = Math.ceil(duration / 160);
    await Promise.all([keys(driver, names, duration), (async () => { for (let i = 0; i < count; i++) { await passenger.waitForTimeout(160); await sample(tag + '-' + i); } })()]);
  };
  const boot = async (page, name) => {
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage;
      window.__passengerPublications = []; window.__passengerActiveModes = {}; window.__passengerAnnouncements = [];
      Worker.prototype.postMessage = function(message, ...args) {
        if (message?.type === 'enterVehicle' || message?.type === 'exitVehicle') window.__passengerAnnouncements.push({ at: performance.now(), ...structuredClone(message) });
        if (['vehicleState', 'unoccupiedState', 'trailerState', 'passengerState'].includes(message?.type)) {
          if (message.state !== null) window.__passengerActiveModes[message.type] = true;
          window.__passengerPublications.push({ at: performance.now(), type: message.type, state: structuredClone(message.state) });
          if (window.__passengerPublications.length > 3000) window.__passengerPublications.shift();
        }
        return original.call(this, message, ...args);
      };
    });
    page.on('pageerror', (error) => { result.errors.push({ who: who(page), message: error.message, stack: error.stack }); save(); });
    page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(message.text())) { result.errors.push({ who: who(page), message: message.text() }); save(); } });
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => {
      document.querySelector('button[aria-label="Dismiss"]')?.click();
      window.__passengerMotionRelays = [];
      window.__opensaMp.mp.onRemoteUpdate((event) => {
        if (event.type !== 'passenger' && event.type !== 'vehicle') return;
        window.__passengerMotionRelays.push({ at: performance.now(), ...event });
        if (window.__passengerMotionRelays.length > 20) window.__passengerMotionRelays.shift();
      });
    });
    await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await command(page, page === driver ? '/vcsetup' : '/vcpeer'); await command(page, '/voinit');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.vitals().health === 100 && window.__opensaMp.vitals().armour === 50);
  };
  const pageReconnect = async () => {
    await passenger.locator('input[placeholder="nickname"]').fill(result.passengerName + 'r');
    await click(passenger, 'Connect'); await click(passenger, 'SPAWN');
    await wait(passenger, () => window.__opensaMp.session().session === 'spawned');
    await command(passenger, '/vcpeer'); await command(passenger, '/voinit');
    result.passengerId = await passenger.evaluate(() => window.__opensaMp.mp.localPlayerId());
  };
  try {
    await Promise.all([boot(driver, result.driverName), boot(passenger, result.passengerName)]);
    await wait(driver, () => { const p = window.__opensaMp.character(); return p.grounded && Math.abs(p.position[0] - 2450) < .5 && Math.abs(p.position[1] + 1655) < .5; });
    await wait(passenger, () => { const p = window.__opensaMp.character(); return p.grounded && Math.abs(p.position[0] - 2447) < .5 && Math.abs(p.position[1] + 1647) < .5; });
    await wait(driver, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((vehicle) => vehicle.ModelID === 560));
    await wait(passenger, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((vehicle) => vehicle.ModelID === 560));
    let row = await sample('native-placed-baseline'); result.driverId = row.driver.localId; result.passengerId = row.passenger.localId;
    result.vehicleId = row.driver.pool.find((vehicle) => vehicle.ModelID === 560).VehicleID;
    environment = await driver.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(driver, '/weather 0'); await command(driver, '/wtime 12');
    await command(driver, '/vcdriver ' + result.driverId);
    await wait(driver, () => window.__opensaVehicles.snapshot().active?.model === 'sultan' && window.__opensaMp.enterState().seated);
    await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await driver.waitForTimeout(1000);
    row = await sample('native-driver-and-passenger-seated');
    assert.ok(row.driver.vehicles.active.authoredCollision, 'Actual native imported Sultan chassis required');
    assert.equal(row.driver.vitals.armour, 50); assert.equal(row.passenger.vitals.armour, 50);
    const driverBefore = await check(driver, 'seated'); const passengerBefore = await check(passenger, 'seated');
    assert.equal(driverBefore.state, 2); assert.equal(driverBefore.seat, 0); assert.equal(passengerBefore.state, 3); assert.equal(passengerBefore.seat, 1);
    assert.equal(driverBefore.vehicleId, result.vehicleId); assert.equal(passengerBefore.vehicleId, result.vehicleId);
    await screenshot(passenger, 'actual-native-passenger-seat');
    await command(driver, '/pmtrace'); await command(passenger, '/pmtrace');
    const initial = row;
    await driveTrace('accelerating', ['KeyW'], 900);
    await driveTrace('turning', ['KeyW', 'KeyA'], 600);
    const beforeBrake = await sample('before-brake');
    await driveTrace('braking', ['Space'], 1200);
    await driver.waitForTimeout(650);
    row = await sample('stopped-after-motion');
    await screenshot(driver, 'driver-after-motion'); await screenshot(passenger, 'passenger-after-motion');
    const motionDriver = await check(driver, 'stopped-after-motion'); const motionPassenger = await check(passenger, 'stopped-after-motion');
    result.motion = {
      driverTravel: distance(initial.driver.vehicles.active.position, row.driver.vehicles.active.position),
      passengerTravel: distance(initial.passenger.vehicles.active.position, row.passenger.vehicles.active.position),
      riderTravel: distance(initial.passenger.rider.position, row.passenger.rider.position),
      cameraTravel: distance(initial.passenger.camera.position, row.passenger.camera.position),
      finalBodyGap: distance(row.driver.vehicles.active.position, row.passenger.vehicles.active.position),
      initialSpeed: speed(initial.driver), beforeBrakeSpeed: speed(beforeBrake.driver), finalSpeed: speed(row.driver),
      turnRadians: 2 * Math.acos(Math.min(1, Math.abs(initial.driver.vehicles.active.quaternion.reduce((sum, value, index) => sum + value * row.driver.vehicles.active.quaternion[index], 0)))),
      maxDriverSpeed: Math.max(...result.samples.filter((entry) => entry.tag.startsWith('accelerating')).map((entry) => speed(entry.driver))),
    };
    const movingSamples = result.samples.filter((entry) => /^(accelerating|turning|braking)-/.test(entry.tag));
    result.motion.maxFollowingGap = Math.max(...movingSamples.map((entry) => distance(entry.driver.vehicles.active.position, entry.passenger.vehicles.active.position)));
    result.motion.maxRiderBodyGap = Math.max(...movingSamples.map((entry) => distance(entry.passenger.rider.position, entry.passenger.vehicles.active.position)));
    result.motion.maxCameraBodyGap = Math.max(...movingSamples.map((entry) => distance(entry.passenger.camera.position, entry.passenger.vehicles.active.position)));
    save();
    assert.ok(result.motion.maxFollowingGap < 2, 'Passenger body follows during acceleration/turn/brake within the bounded local interpolation delay');
    assert.ok(result.motion.maxRiderBodyGap < 2.5 && result.motion.maxCameraBodyGap < 16, 'Actual rider/camera remain with followed chassis throughout driving');
    assert.ok(result.motion.driverTravel > 5, 'Actual keyboard driving must move native chassis more than5m');
    assert.ok(motionDriver.driverUpdates > 15, 'Server must receive normal driver200');
    assert.ok(motionPassenger.passengerUpdates > 15, 'Server must receive normal passenger211');
    assert.equal(motionPassenger.driverUpdates, 0, 'Passenger must never become driver200 authority');
    assert.equal(motionPassenger.footUpdates, 0, 'Passenger must remain actual passenger throughout motion');
    assert.equal(motionPassenger.state, 3); assert.equal(motionPassenger.seat, 1);
    assert.ok(distance(motionDriver.car, motionPassenger.position) < 2.5, 'Native passenger occupancy resolves to the actual driver car');
    aligned(row, 'post-brake');
    assert.ok(result.motion.passengerTravel > 5 && result.motion.riderTravel > 5 && result.motion.cameraTravel > 5, 'Actual passenger body/rider/camera must travel');
    assert.ok(result.motion.beforeBrakeSpeed > 2, 'Actual car is moving before brake input');
    assert.ok(result.motion.turnRadians > .08, 'Actual keyboard turn must rotate the chassis');
    assert.ok(result.motion.finalSpeed < result.motion.beforeBrakeSpeed * .6, 'Actual brake must slow the driver');
    // Passenger controls cannot start a second driver simulation.
    await keys(passenger, ['KeyW', 'KeyA'], 900); row = await sample('passenger-controls-suppressed'); aligned(row, 'passenger controls');
    assert.ok(speed(row.passenger) < 1, 'Passenger controls do not accelerate the car');
    let movingExitStart;
    await Promise.all([keys(driver, ['KeyS'], 2800), (async () => {
      await passenger.waitForTimeout(1000); movingExitStart = await sample('moving-exit-start');
      await keys(passenger, ['Enter'], 180);
      await wait(passenger, () => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
      await sample('moving-exit-completed-while-driver-continues');
    })()]);
    assert.ok(speed(movingExitStart.driver) > 2, 'Actual driver moving when passenger requests exit');
    row = result.samples.findLast((entry) => entry.tag === 'moving-exit-completed-while-driver-continues');
    assert.ok(distance(movingExitStart.driver.vehicles.active.position, row.driver.vehicles.active.position) > 2, 'Driver continues moving through passenger exit');
    assert.ok(speed(row.driver) > 2, 'Passenger exit must not brake the actual driver');
    await keys(driver, ['Space'], 1200);
    await wait(passenger, () => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    row = await sample('ordinary-passenger-exit'); assert.equal((await check(passenger, 'exit')).state, 1);
    await screenshot(passenger, 'ordinary-passenger-exit');
    await command(passenger, '/pmtrace');
    await passenger.waitForTimeout(2200);
    const exitStable = await sample('exit-remains-onfoot-after-two-seconds');
    const completedExit = result.samples.findLast((entry) => entry.tag === 'moving-exit-completed-while-driver-continues');
    result.exitContinuity = {
      completedDoorway: completedExit.passenger.rider.position,
      stablePhysicalPosition: exitStable.passenger.character.position,
      horizontalDrift: distance(completedExit.passenger.rider.position.slice(0, 2), exitStable.passenger.character.position.slice(0, 2)),
    }; save();
    assert.ok(result.exitContinuity.horizontalDrift < .6, 'Completed moving passenger exit must land at current doorway without snapping to an obsolete seat');
    result.exitClearance = { stable: groundedExit(exitStable, 'stable exit') }; save();
    const stableExitOracle = await check(passenger, 'exit-stable');
    assert.equal(stableExitOracle.state, 1); assert.equal(stableExitOracle.passengerUpdates, 0); assert.equal(stableExitOracle.driverUpdates, 0); assert.ok(stableExitOracle.footUpdates > 10, 'Normal207 continues after passenger exit');
    await keys(passenger, ['KeyW'], 700); row = await sample('walking-after-passenger-exit');
    assert.ok(distance(exitStable.passenger.character.position, row.passenger.character.position) > .5, 'Actual walking resumes after completed exit');
    result.exitClearance.walking = groundedExit(row, 'walking after exit'); save();
    await screenshot(passenger, 'walking-after-passenger-exit');
    assert.equal((await check(passenger, 'exit-walking')).passengerUpdates, 0, 'Stale RPC70 fallback cannot revive211');
    await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await passenger.waitForTimeout(800); row = await sample('ordinary-reseat'); aligned(row, 'reseat');
    for (const seat of [2, 3, 1]) {
      await command(passenger, '/pmseat ' + result.driverId + ' ' + seat);
      await wait(passenger, (expected) => window.__opensaMp.localSeating()?.seat === expected && window.__opensaMp.enterState().seated, seat);
      await passenger.waitForTimeout(600); row = await sample('same-car-seat-' + seat); aligned(row, 'seat ' + seat);
      const seated = await check(passenger, 'same-car-seat-' + seat); assert.equal(seated.state, 3); assert.equal(seated.seat, seat);
    }
    // An actual interior transition must cancel the old presentation/twin.
    await command(passenger, '/int 5');
    await wait(passenger, () => window.__opensaWorld.snapshot().interior === 5 && window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await sample('interior-cancels-passenger');
    await command(passenger, '/vcpeer'); await command(passenger, '/voinit');
    await wait(passenger, () => window.__opensaWorld.snapshot().interior === 0 && window.__opensaMp.character().grounded);
    await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await passenger.waitForTimeout(600); row = await sample('interior-return-reseat'); aligned(row, 'interior return');
    const oldBody = row.passenger.vehicles.active.body;
    // Actual passenger capsule handoff after movement, using destroy ONLY (no server player transform).
    const beforeRetireDrive = row;
    await driveTrace('pre-destroy-passenger-motion', ['KeyS'], 1200);
    await keys(driver, ['Space'], 1200); await passenger.waitForTimeout(600);
    const beforeRetire = await sample('moving-passenger-before-authoritative-destroy');
    assert.ok(distance(beforeRetireDrive.passenger.rider.position, beforeRetire.passenger.rider.position) > 1, 'Passenger must actually move before source retirement');
    const passengerExitCount = (logs) => [...logs.matchAll(new RegExp('\\[exit\\] ' + result.passengerId + ' vehicle=', 'g'))].length;
    const beforeRetireExits = passengerExitCount(oracle());
    const explicitBeforeDestroy = await passenger.evaluate(() => window.__passengerAnnouncements.filter((row) => row.type === 'exitVehicle').length);
    await command(driver, '/dcdestroy');
    await Promise.all([wait(driver, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy), wait(passenger, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy)]);
    assert.equal(await passenger.evaluate(() => window.__passengerAnnouncements.filter((row) => row.type === 'exitVehicle').length), explicitBeforeDestroy, 'Passenger source destroy has no explicit Worker exit announcement');
    const retiredAt = await passenger.evaluate(() => performance.now());
    await command(passenger, '/pmtrace'); await passenger.waitForTimeout(2200);
    const afterRetire = await sample('moving-passenger-authoritative-destroy-physical-release');
    result.passengerRetirement = {
      beforeRider: beforeRetire.passenger.rider.position, afterBody: afterRetire.passenger.character.bodyPosition,
      horizontalDrift: distance(beforeRetire.passenger.rider.position.slice(0, 2), afterRetire.passenger.character.bodyPosition.slice(0, 2)),
      clearance: groundedExit(afterRetire, 'forced passenger source retirement'),
      publications: await passenger.evaluate((at) => ({ everActive: window.__passengerActiveModes, latest: Object.fromEntries(['vehicleState', 'unoccupiedState', 'trailerState', 'passengerState'].map((type) => [type, window.__passengerPublications.findLast((row) => row.type === type)])), after: window.__passengerPublications.filter((row) => row.at >= at) }), retiredAt),
    }; save();
    assert.ok(result.passengerRetirement.horizontalDrift < .6, 'Retired passenger physical capsule must continue from current moving rider, never stale entry capsule');
    const publications = result.passengerRetirement.publications;
    assert.ok(publications.everActive.passengerState && publications.latest.passengerState?.state === null, 'Actual outgoing passenger mode must clear');
    assert.ok(Object.values(publications.latest).filter(Boolean).every((row) => row.state === null) && publications.after.every((row) => row.state === null), 'All retired vehicle publications remain null');
    const retiredNative = await check(passenger, 'destroyed-moving-passenger');
    assert.equal(retiredNative.state, 1); assert.equal(retiredNative.driverUpdates, 0); assert.equal(retiredNative.passengerUpdates, 0); assert.ok(retiredNative.footUpdates > 10);
    assert.equal(passengerExitCount(oracle()), beforeRetireExits, 'Authoritative passenger destroy never announces manual154');
    await keys(passenger, ['KeyS'], 700); const retiredWalking = await sample('forced-retired-passenger-walking');
    result.passengerRetirement.walkDistance = distance(afterRetire.passenger.character.bodyPosition.slice(0, 2), retiredWalking.passenger.character.bodyPosition.slice(0, 2));
    assert.ok(result.passengerRetirement.walkDistance > .3, 'Retired passenger capsule must resume actual walking');
    groundedExit(retiredWalking, 'forced-retired passenger walking'); await screenshot(passenger, 'moving-passenger-destroy-release-walking');
    await command(driver, '/pmreuse');
    await wait(passenger, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await sample('destroyed-car-clears-passenger');
    await command(driver, '/vcdriver ' + result.driverId); await command(passenger, '/vopass ' + result.driverId);
    await Promise.all([wait(driver, () => window.__opensaMp.twin() !== null && window.__opensaMp.enterState().seated), wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated)]);
    await passenger.waitForTimeout(800); row = await sample('destroy-reuse-reseat'); aligned(row, 'reused car');
    result.reuse = { oldBody, newBody: row.passenger.vehicles.active.body, marker: oracle().match(/\[pmreuse\][^\n]+/)?.[0] ?? null }; assert.ok(result.reuse.marker);
    await click(passenger, 'Disconnect');
    await wait(passenger, () => window.__opensaMp.session().connection === 'closed' && window.__opensaMp.twin() === null && window.__opensaMp.mp.vehiclesOf().size === 0 && window.__opensaVehicles.snapshot().active === null);
    await sample('disconnect-clears-passenger');
    await pageReconnect();
    await command(passenger, '/vopass ' + result.driverId); await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await passenger.waitForTimeout(800); row = await sample('reconnect-reseat'); aligned(row, 'reconnected passenger');
    await screenshot(passenger, 'reconnect-seated-passenger');
    await command(driver, '/pmtrace'); await command(passenger, '/pmtrace');
    await driveTrace('reconnected-motion', ['KeyW'], 850); await keys(driver, ['Space'], 1300); await passenger.waitForTimeout(600);
    row = await sample('reconnected-final-motion'); aligned(row, 'reconnected motion');
    const reconnected = await check(passenger, 'reconnected-final'); assert.equal(reconnected.driverUpdates, 0); assert.ok(reconnected.passengerUpdates > 10); assert.equal(reconnected.state, 3);
    // Same-car authority transfer after the original driver vacates seat0.
    await command(driver, '/pmseat ' + result.driverId + ' -1');
    await wait(driver, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await command(passenger, '/pmseat ' + result.driverId + ' 0');
    await wait(passenger, () => window.__opensaMp.twin()?.passenger === false && window.__opensaMp.enterState().seated);
    await command(driver, '/pmseat ' + result.driverId + ' 1');
    await wait(driver, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await command(driver, '/pmtrace'); await command(passenger, '/pmtrace');
    const transferStart = await sample('same-car-authority-transferred');
    await keys(passenger, ['KeyS'], 1000); await keys(passenger, ['Space'], 1200); await driver.waitForTimeout(600);
    row = await sample('transferred-driver-motion');
    assert.ok(distance(transferStart.passenger.vehicles.active.position, row.passenger.vehicles.active.position) > 1, 'Former passenger must drive through ordinary controls');
    assert.ok(distance(row.driver.vehicles.active.position, row.passenger.vehicles.active.position) < 1.3, 'Former driver now follows as passenger');
    const formerPassenger = await check(passenger, 'transferred-driver'); const formerDriver = await check(driver, 'transferred-passenger');
    assert.equal(formerPassenger.state, 2); assert.equal(formerPassenger.seat, 0); assert.ok(formerPassenger.driverUpdates > 10); assert.equal(formerPassenger.passengerUpdates, 0);
    assert.equal(formerDriver.state, 3); assert.equal(formerDriver.seat, 1); assert.ok(formerDriver.passengerUpdates > 10); assert.equal(formerDriver.driverUpdates, 0);
    await screenshot(driver, 'former-driver-follows-as-passenger');
    assert.equal(result.errors.length, 0, 'No page/shader errors');
    result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Accepted runtime/fixture/verifier must remain frozen');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.log(result.failure);
    await sample('failure-state').catch(() => {}); await screenshot(driver, 'failure-driver').catch(() => {}); await screenshot(passenger, 'failure-passenger').catch(() => {});
  } finally {
    clearTimeout(bound);
    if (environment) { await command(driver, '/weather ' + environment.weather).catch(() => {}); await command(driver, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [passenger, driver]) {
      if (await page.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) {
        await command(page, '/voclear').catch(() => {}); await click(page, 'Disconnect').catch(() => {});
        await wait(page, () => window.__opensaMp.session().connection === 'closed').catch(() => {});
      }
    }
    await browser.close(); await new Promise((resolve) => setTimeout(resolve, 400));
    try { oracle(); } catch (error) { result.oracleError = error.message; }
    result.finishedAt = new Date().toISOString(); save();
  }
})();
