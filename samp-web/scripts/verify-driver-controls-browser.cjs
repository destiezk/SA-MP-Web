/** Native driver input and permission proof. Ordinary keyboard, RPC15 and real Escape UI. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-driver-controls-browser.cjs');
  console.log('Actual Sultan driver200 keys/axes, native RPC15 freeze/unfreeze, real Escape pause and held-input reenable controls. Existing /vc* /pm* /freeze /unfreeze and additive timed /dcfreezehold fixture. No injected gameplay state. Sequential; bounded240s.');
  console.log('Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
  process.exit(0);
}
assert.equal(process.argv.length, 2);
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/driver-controls-browser');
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
  'samp-web/scripts/verify-driver-controls-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.filter((file) => fs.existsSync(path.join(root, file))).map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const result = { startedAt: new Date().toISOString(), name: 'dcdrive' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], phases: [], screenshots: [], errors: [], scope: 'Native car driver200 intent keys/axes and input permission, actual RPC15 and Escape pause. Primary driver200 persists while intent is neutral; no held reenable surge. Local bounded Sultan560 only.' };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs; };
const nativeRows = (logs) => [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/g)].map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], vehicleId: +m[4], seat: +m[5], position: m[7].split(',').map(Number), car: m[8].split(',').map(Number), velocity: m[10].split(',').map(Number), keys: +m[11], upDown: +m[12], leftRight: +m[13], driverUpdates: +m[14], passengerUpdates: +m[15], footUpdates: +m[16] }));
const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 240000);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    window.__proofPublications = [];
    window.__proofActiveModes = {};
    window.__proofAnnouncements = [];
    Worker.prototype.postMessage = function(message, ...args) {
      if (message?.type === 'enterVehicle' || message?.type === 'exitVehicle') window.__proofAnnouncements.push({ at: performance.now(), ...structuredClone(message) });
      if (['vehicleState', 'unoccupiedState', 'trailerState', 'passengerState'].includes(message?.type)) {
        if (message.state !== null) window.__proofActiveModes[message.type] = true;
        window.__proofPublications.push({ at: performance.now(), type: message.type, state: structuredClone(message.state) });
        if (window.__proofPublications.length > 3000) window.__proofPublications.shift();
      }
      return original.call(this, message, ...args);
    };
  });
  const held = new Set(); let environment; let paused = false;
  const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const command = async (text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(180); };
  const blur = () => page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
  const down = async (keys) => { await blur(); for (const key of keys) { await page.keyboard.down(key); held.add(key); } };
  const up = async () => { await blur(); for (const key of [...held].reverse()) { await page.keyboard.up(key); held.delete(key); } await page.waitForTimeout(100); };
  const read = () => page.evaluate(() => ({ character: window.__opensaMp.character(), session: window.__opensaMp.session(), twin: window.__opensaMp.twin(), seating: window.__opensaMp.localSeating(), pool: [...window.__opensaMp.mp.vehiclesOf().values()], vehicles: window.__opensaVehicles.snapshot(), vitals: window.__opensaMp.vitals() }));
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), ...(await read()) }; result.samples.push(row); save(); console.log(JSON.stringify({ tag, position: row.vehicles.active?.position, velocity: row.vehicles.active?.velocity, twin: row.twin })); return row; };
  const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  const begin = async (tag) => { await command('/pmtrace'); await command('/pmcheck start-' + tag); };
  const finish = async (tag, expected) => {
    await command('/pmcheck end-' + tag);
    const rows = nativeRows(oracle()).filter((row) => row.playerId === result.playerId);
    const start = rows.findLastIndex((row) => row.tag === 'start-' + tag);
    const end = rows.findLastIndex((row) => row.tag === 'end-' + tag);
    assert.ok(start >= 0 && end > start, 'Actual native trace boundaries: ' + tag);
    const updates = rows.slice(start + 1, end).filter((row) => row.tag === 'received-sync');
    assert.ok(updates.length > 0, 'Actual received driver updates during ' + tag);
    const phase = { tag, expected, updates, end: rows[end] }; result.phases.push(phase); save(); return phase;
  };
  const control = async (tag, keys, mask, lr = 0) => { await begin(tag); await down(keys); await page.waitForTimeout(650); await sample(tag + '-held'); await up(); await finish(tag, { keys: mask, leftRight: lr, upDown: 0 }); };
  page.on('pageerror', (error) => { result.errors.push({ message: error.message, stack: error.stack }); save(); });
  page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(message.text())) { result.errors.push({ message: message.text() }); save(); } });
  try {
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.name); await click('Connect'); await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    await command('/vcsetup'); await command('/voinit');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/weather 0'); await command('/wtime 12'); await command('/vcdriver ' + result.playerId);
    await wait(() => window.__opensaMp.twin()?.passenger === false && window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active?.model === 'sultan');
    await page.waitForTimeout(800); await sample('native-driver-seated');
    await control('accelerate-W', ['KeyW'], 8);
    await control('steer-A', ['KeyA'], 0, -128);
    await control('brake-reverse-S', ['KeyS'], 32);
    await control('handbrake-Space', ['Space'], 128);
    await screenshot('native-driver-controls');
    // Freeze from rest: neutral permission must suppress throttle while preserving driver200.
    await down(['Space']); await page.waitForTimeout(900); await up();
    await command('/freeze'); await begin('script-frozen');
    const frozenStart = await sample('script-frozen-before-held-controls');
    await down(['KeyW', 'KeyA']); await page.waitForTimeout(1300); const frozenEnd = await sample('script-frozen-held-controls');
    await screenshot('script-frozen-held-controls'); await finish('script-frozen', { keys: 0, leftRight: 0, upDown: 0 });
    result.freezeTravel = distance(frozenStart.vehicles.active.position, frozenEnd.vehicles.active.position); save();
    await command('/unfreeze'); await begin('unfreeze-still-held'); await blur(); await page.waitForTimeout(700); const unfreezeHeld = await sample('unfreeze-still-held'); result.unfreezeHeldTravel = distance(frozenEnd.vehicles.active.position, unfreezeHeld.vehicles.active.position); save(); await finish('unfreeze-still-held', { keys: 0, leftRight: 0, upDown: 0 });
    await up(); await down(['Space']); await page.waitForTimeout(900); await up();
    // Actual Escape UI; preserve an ordinary native trace while the physics world is paused.
    await begin('paused-held'); await blur(); await page.keyboard.press('Escape'); paused = true;
    await page.getByRole('button', { name: 'Continue', exact: true }).waitFor();
    const pauseStart = await sample('actual-escape-pause-before-controls');
    await down(['KeyW', 'KeyA']); await page.waitForTimeout(900); const pausedHeld = await sample('paused-held'); result.pauseTravel = distance(pauseStart.vehicles.active.position, pausedHeld.vehicles.active.position); save(); await screenshot('actual-escape-pause-held');
    await page.keyboard.press('Escape'); paused = false; await page.getByRole('button', { name: 'Continue', exact: true }).waitFor({ state: 'hidden' });
    await finish('paused-held', { keys: 0, leftRight: 0, upDown: 0 });
    await begin('resume-still-held'); await blur(); await page.waitForTimeout(700); const resumeHeld = await sample('resume-still-held'); result.resumeHeldTravel = distance(pausedHeld.vehicles.active.position, resumeHeld.vehicles.active.position); save(); await finish('resume-still-held', { keys: 0, leftRight: 0, upDown: 0 });
    await up(); await control('fresh-input-after-permission', ['KeyW'], 8); await down(['Space']); await page.waitForTimeout(900); await up(); await sample('final-driver-preserved');
    // One deliberate key-up while chat retains focus: capture must clear an earlier held key.
    await down(['KeyW', 'KeyA']); await page.waitForTimeout(450); await sample('before-chat-focused-keyup');
    await command('/pmcheck chat-release-armed');
    result.chatReleaseFocusedElement = await page.evaluate(() => document.activeElement?.tagName);
    assert.equal(result.chatReleaseFocusedElement, 'INPUT', 'Intentional key-up must occur while chat actually owns focus');
    for (const key of [...held].reverse()) { await page.keyboard.up(key); held.delete(key); }
    await page.waitForTimeout(150); await begin('chat-released-neutral'); await blur();
    await page.waitForTimeout(700); await sample('chat-focused-keyup-clears-intent');
    await finish('chat-released-neutral', { keys: 0, leftRight: 0, upDown: 0 });
    await screenshot('chat-focused-release-clears-controls');
    await down(['Space']); await page.waitForTimeout(900); await up();
    // Restore a clear native road doorway: the preceding driving can finish beside an authored hedge.
    const exitsBeforeDestroy = [...oracle().matchAll(new RegExp('\\[exit\\] ' + result.playerId + ' vehicle=', 'g'))].length;
    const explicitBeforeDestroy = await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length);
    await command('/dcdestroy');
    await wait(() => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy && window.__opensaMp.mp.vehiclesOf().size === 0);
    const retired = await sample('authoritative-destroy-retires-blocked-doorway-twin');
    assert.equal(await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length), explicitBeforeDestroy, 'Source retirement has no explicit Worker exit announcement');
    const retiredAt = await page.evaluate(() => performance.now());
    await command('/pmtrace'); await page.waitForTimeout(700);
    result.retiredPublications = await page.evaluate((at) => ({ everActive: window.__proofActiveModes, latest: Object.fromEntries(['vehicleState', 'unoccupiedState', 'trailerState', 'passengerState'].map((type) => [type, window.__proofPublications.findLast((row) => row.type === type)])), after: window.__proofPublications.filter((row) => row.at >= at) }), retiredAt);
    assert.ok(result.retiredPublications.everActive.vehicleState && result.retiredPublications.latest.vehicleState?.state === null);
    assert.ok(Object.values(result.retiredPublications.latest).filter(Boolean).every((row) => row.state === null), 'All200/209/210/211 worker publications must be cleared on source invalidation');
    assert.ok(result.retiredPublications.after.every((row) => row.state === null), 'No retired vehicle state may be republished');
    assert.ok(distance(retired.character.position, retired.character.bodyPosition) < .15, 'Released capsule and rider must share actual position');
    await down(['KeyS']); await page.waitForTimeout(700); await up();
    const retiredWalking = await sample('destroyed-twin-capsule-walking-away-from-hedge');
    result.retiredWalkDistance = distance(retired.character.bodyPosition.slice(0, 2), retiredWalking.character.bodyPosition.slice(0, 2));
    assert.ok(result.retiredWalkDistance > .3, 'Released physical capsule must support actual walking');
    await command('/pmcheck destroyed-blocked-twin');
    const destroyed = nativeRows(oracle()).findLast((row) => row.playerId === result.playerId && row.tag === 'destroyed-blocked-twin');
    assert.equal(destroyed?.state, 1); assert.ok(destroyed.footUpdates > 5); assert.equal(destroyed.driverUpdates, 0); assert.equal(destroyed.passengerUpdates, 0);
    assert.equal([...oracle().matchAll(new RegExp('\\[exit\\] ' + result.playerId + ' vehicle=', 'g'))].length, exitsBeforeDestroy, 'Authoritative destroy must not announce manual154');
    await command('/vcsetup'); await command('/voinit'); await command('/vcdriver ' + result.playerId);
    await wait(() => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.passenger === false);
    await page.waitForTimeout(700); const clearRoad = await sample('clear-native-road-before-enter-permission');
    assert.ok(Math.abs(clearRoad.vehicles.active.position[0] - 2443) < .8 && Math.abs(clearRoad.vehicles.active.position[1] + 1655) < .8, 'Native road fixture must actually replace the old driving pose');
    // Same model/id is destroyed, recreated10m away and seated in ONE native callback.
    const oldVehicleId = clearRoad.twin.vehicleId;
    const oldGeneration = clearRoad.pool.find((vehicle) => vehicle.VehicleID === oldVehicleId)?.StreamGeneration;
    assert.ok(Number.isInteger(oldGeneration), 'Vehicle pool must retain explicit wire-created stream generation');
    const exitsBeforeReuse = [...oracle().matchAll(new RegExp('\\[exit\\] ' + result.playerId + ' vehicle=', 'g'))].length;
    const explicitBeforeReuse = await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length);
    await command('/dcreset');
    await wait(({ id, generation }) => {
      const vehicle = window.__opensaMp.mp.vehiclesOf().get(id);
      const active = window.__opensaVehicles.snapshot().active;
      return vehicle?.StreamGeneration > generation && window.__opensaMp.enterState().seated && active && Math.abs(active.position[0] - 2453) < .8 && Math.abs(active.position[1] + 1655) < .8;
    }, { id: oldVehicleId, generation: oldGeneration });
    await page.waitForTimeout(600); const resetCar = await sample('same-id-same-model-recreated-without-clear-interval');
    await command('/pmcheck same-id-recreated');
    assert.equal(await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length), explicitBeforeReuse, 'Same-ID retirement has no explicit Worker exit announcement');
    const resetLogs = oracle();
    const resetMarker = [...resetLogs.matchAll(/\[dcreset-create\] player=(\d+) old=(\d+) vehicle=(\d+) model=(\d+) pos=([^ ]+) seat=0/g)].findLast((match) => +match[1] === result.playerId);
    assert.ok(resetMarker, 'Independent native create marker');
    assert.ok(resetLogs.includes('[dcreset-destroy] player=' + result.playerId + ' vehicle=' + oldVehicleId + ' '), 'Independent native destroy marker');
    assert.equal([...resetLogs.matchAll(new RegExp('\\[exit\\] ' + result.playerId + ' vehicle=', 'g'))].length, exitsBeforeReuse, 'Retiring old same-ID source must not announce154 against new incarnation');
    assert.equal(+resetMarker[2], oldVehicleId); assert.equal(+resetMarker[3], oldVehicleId, 'Actual native id must be reused'); assert.equal(+resetMarker[4], 560);
    const newGeneration = resetCar.pool.find((vehicle) => vehicle.VehicleID === oldVehicleId).StreamGeneration;
    const publishedNewState = await page.evaluate(() => window.__proofPublications.findLast((row) => row.type === 'vehicleState')?.state);
    assert.equal(publishedNewState?.streamGeneration, newGeneration, 'Outgoing physical driver mode belongs to new wire stream generation');
    result.newGenerationPublication = publishedNewState;
    assert.ok(newGeneration > oldGeneration); assert.ok(distance(clearRoad.vehicles.active.position, resetCar.vehicles.active.position) > 8, 'New incarnation must replace the old physical pose');
    result.sameModelReuse = { vehicleId: oldVehicleId, oldGeneration, newGeneration, nativeMarker: resetMarker[0], oldPosition: clearRoad.vehicles.active.position, newPosition: resetCar.vehicles.active.position }; save();
    // A real native RPC15 timer reenables while Enter remains physically down.
    const exitCount = (logs) => [...logs.matchAll(new RegExp('\\[exit\\] ' + result.playerId + ' vehicle=', 'g'))].length;
    const beforeExits = exitCount(oracle());
    const explicitBeforeEnter = await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length);
    await begin('frozen-enter-held'); await command('/dcfreezehold');
    await down(['Enter']); await page.waitForTimeout(650); const frozenEnter = await sample('frozen-enter-held');
    assert.equal(frozenEnter.twin?.passenger, false); assert.equal(frozenEnter.seating?.seat, 0);
    await page.waitForTimeout(1700); const reenabledEnter = await sample('native-unfreeze-enter-still-held');
    const holdLogs = oracle();
    assert.ok(holdLogs.includes('[dcunfreezehold] player=' + result.playerId + ' '), 'Independent timer must actually send native RPC15 enable');
    assert.equal(await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length), explicitBeforeEnter, 'Frozen held Enter has no explicit Worker exit announcement');
    assert.equal(exitCount(holdLogs), beforeExits, 'Frozen/reenabled held Enter cannot announce154');
    assert.equal(reenabledEnter.twin?.passenger, false, 'Held Enter remains blocked after native unfreeze');
    await screenshot('native-unfreeze-held-enter-keeps-seat'); await up();
    await finish('frozen-enter-held', { keys: 0, leftRight: 0, upDown: 0 });
    await down(['Enter']); await page.waitForTimeout(180); await up();
    await wait(() => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await command('/pmcheck fresh-manual-exit');
    const manualLogs = oracle(); const exited = nativeRows(manualLogs).findLast((row) => row.playerId === result.playerId && row.tag === 'fresh-manual-exit');
    assert.equal(await page.evaluate(() => window.__proofAnnouncements.filter((row) => row.type === 'exitVehicle').length), explicitBeforeEnter + 1, 'Fresh accepted exit has exactly one explicit Worker announcement');
    result.workerAnnouncements = await page.evaluate(() => window.__proofAnnouncements);
    assert.equal(exitCount(manualLogs), beforeExits + 1, 'Release plus fresh Enter announces exactly one accepted154');
    assert.equal(exited?.state, 1); assert.equal(exited?.seat, -1);
    result.manualExit = { beforeExits, heldExits: exitCount(holdLogs), freshExits: exitCount(manualLogs), native: exited };
    await sample('fresh-manual-exit-completed'); await screenshot('fresh-manual-exit-completed');
    // Server RPC71 bypasses the local input permission without inventing manual exit154.
    await command('/vcdriver ' + result.playerId); await wait(() => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.passenger === false);
    await command('/freeze'); await command('/pmseat ' + result.playerId + ' -1');
    await wait(() => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await command('/pmcheck frozen-server-remove');
    const serverLogs = oracle(); const removed = nativeRows(serverLogs).findLast((row) => row.playerId === result.playerId && row.tag === 'frozen-server-remove');
    assert.equal(removed?.state, 1); assert.equal(exitCount(serverLogs), beforeExits + 1, 'Programmatic RPC71 is not a manual154');
    const frozenFoot = await sample('server-removed-still-script-frozen');
    await down(['KeyW']); await page.waitForTimeout(650); await up();
    const frozenFootAfter = await sample('server-removed-frozen-movement');
    result.frozenOnFootTravel = distance(frozenFoot.character.bodyPosition, frozenFootAfter.character.bodyPosition); save();
    assert.ok(result.frozenOnFootTravel < .1, 'Programmatic vehicle exit must preserve the actual on-foot script freeze');
    await down(['Enter']); await page.waitForTimeout(180); await up(); await page.waitForTimeout(700);
    assert.equal((await read()).twin, null, 'Frozen on-foot input cannot manually reenter a server car');
    await command('/unfreeze');
    const violations = [];
    for (const phase of result.phases) {
      const expected = phase.expected;
      const matches = (row) => row.keys === expected.keys && row.leftRight === expected.leftRight && row.upDown === expected.upDown;
      const gated = /frozen|still-held|paused-held|chat-released/.test(phase.tag);
      if (gated ? !phase.updates.every(matches) : !phase.updates.some(matches)) violations.push(phase.tag + ': native keys/axes mismatch ' + JSON.stringify(phase.updates.map((row) => [row.keys, row.upDown, row.leftRight])));
      if (phase.end.state !== 2 || phase.end.seat !== 0 || phase.end.driverUpdates < 5 || phase.end.passengerUpdates !== 0 || phase.end.footUpdates !== 0) violations.push(phase.tag + ': primary native driver200 authority was lost');
    }
    if (result.unfreezeHeldTravel > .8) violations.push('Still-held controls surge after unfreeze ' + result.unfreezeHeldTravel.toFixed(3) + 'm');
    if (result.pauseTravel > .03) violations.push('Actual Escape pause moved the physical chassis');
    if (result.resumeHeldTravel > .8) violations.push('Still-held controls surge after Escape resume ' + result.resumeHeldTravel.toFixed(3) + 'm');
    if (result.freezeTravel > .8) violations.push('RPC15 frozen controls accelerate a stationary native chassis ' + result.freezeTravel.toFixed(3) + 'm');
    result.violations = violations; save();
    assert.deepEqual(violations, [], 'Driver controls must match native keys and permission gates');
    assert.equal(result.errors.length, 0); result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Runtime and verifier must remain frozen');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.log(result.failure);
    result.workerAnnouncements = await page.evaluate(() => window.__proofAnnouncements).catch(() => result.workerAnnouncements); await sample('failure-state').catch(() => {}); await screenshot('failure-state').catch(() => {});
  } finally {
    clearTimeout(deadline); await up().catch(() => {});
    if (paused) await page.keyboard.press('Escape').catch(() => {});
    await command('/unfreeze').catch(() => {});
    if (environment) { await command('/weather ' + environment.weather).catch(() => {}); await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    await command('/voclear').catch(() => {}); await click('Disconnect').catch(() => {});
    await wait(() => window.__opensaMp.session().connection === 'closed' && window.__opensaMp.twin() === null && window.__opensaMp.mp.vehiclesOf().size === 0).catch(() => {});
    await browser.close(); try { oracle(); } catch (error) { result.oracleError = error.message; }
    result.finishedAt = new Date().toISOString(); save();
  }
})();
