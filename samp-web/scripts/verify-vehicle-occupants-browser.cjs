/** Actual browser driver/passenger, server seating/repair and native simulation burnout.
 * Sequential under caffeinate. Diagnostics are read-only; no injected packets, health or transforms.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-vehicle-occupants-browser.cjs');
  console.log('Two actual browser occupants of native Sultan560. Server RPC seating/health, ordinary passenger exit, repair before burnout, simulation burnout, cause51 death/armour and normal respawn. Requires existing local stack and additive /vc* /vo* derby fixture. Sequential; bounded360s.');
  console.log('Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. No packet/state injection.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/vehicle-occupants-browser');
fs.mkdirSync(output, { recursive: true });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/plugins/mp/vehicle-occupant-death.ts',
  'opensa-main/packages/game/src/plugins/mp/vehicle-combat.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-health.ts',
  'opensa-main/packages/game/src/plugins/mp/local-player-sync.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts',
  'opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/scripts/verify-vehicle-occupants-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.filter((name) => fs.existsSync(path.join(root, name))).map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
const suffix = Date.now().toString().slice(-6);
const result = {
  startedAt: new Date().toISOString(), driverName: 'vodrive' + suffix, passengerName: 'vopass' + suffix,
  sourceHashesBefore: hashes(), commands: [], samples: [], serverChecks: [], screenshots: [], errors: [],
  scope: 'Native car burn destruction kills actual driver and passenger once through normal death reporting. Armour remains50; cause51 without killer. Ordinary passenger exit and repair before destruction are negative controls. No blast radius, effects, direct147zero or drive-by claim.',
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
  const read = (page) => page.evaluate(() => ({
    vehicleCombat: window.__opensaVehicleCombat?.snapshot() ?? null,
    vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(), session: window.__opensaMp.session(),
    localId: window.__opensaMp.mp.localPlayerId(), seating: window.__opensaMp.localSeating(), enterState: window.__opensaMp.enterState(),
    vehicles: window.__opensaVehicles.snapshot(), twin: window.__opensaMp.twin(),
    pool: [...window.__opensaMp.mp.vehiclesOf().values()],
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), driver: await read(driver), passenger: await read(passenger) };
    result.samples.push(row); save(); console.log(JSON.stringify({ tag, driver: { session: row.driver.session, vitals: row.driver.vitals, seating: row.driver.seating, combat: row.driver.vehicleCombat }, passenger: { session: row.passenger.session, vitals: row.passenger.vitals, seating: row.passenger.seating } })); return row;
  };
  const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  const check = async (page, tag) => {
    await command(page, '/vocheck ' + tag); await page.waitForTimeout(150);
    const logs = oracle();
    const matches = [...logs.matchAll(/\[vocheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) vehicleHealth=([-\d.]+) health=([-\d.]+) armour=([-\d.]+) deaths=(\d+) cause=(\d+) killer=(\d+)/g)];
    const match = matches.findLast((m) => +m[1] === (page === driver ? result.driverId : result.passengerId) && m[2] === tag);
    assert.ok(match, 'Independent native getter missing: ' + who(page) + ' ' + tag);
    const row = { who: who(page), tag, playerId: +match[1], state: +match[3], vehicleId: +match[4], seat: +match[5], vehicleHealth: +match[6], health: +match[7], armour: +match[8], deaths: +match[9], cause: +match[10], killer: +match[11] };
    result.serverChecks.push(row); save(); return row;
  };
  const alive = (row, tag) => { assert.equal(row.health, 100, tag + ' HP'); assert.equal(row.armour, 50, tag + ' armour'); assert.equal(row.deaths, 0, tag + ' deaths'); };
  const boot = async (page, name) => {
    page.on('pageerror', (error) => { result.errors.push({ who: who(page), message: error.message, stack: error.stack }); save(); });
    page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(message.text())) { result.errors.push({ who: who(page), message: message.text() }); save(); } });
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await command(page, page === driver ? '/vcsetup' : '/vcpeer'); await command(page, '/voinit');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.vitals().health === 100 && window.__opensaMp.vitals().armour === 50);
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
    alive(driverBefore, 'driver baseline'); alive(passengerBefore, 'passenger baseline');
    assert.equal(driverBefore.state, 2); assert.equal(driverBefore.seat, 0); assert.equal(passengerBefore.state, 3); assert.equal(passengerBefore.seat, 1);
    assert.equal(driverBefore.vehicleId, result.vehicleId); assert.equal(passengerBefore.vehicleId, result.vehicleId);
    await screenshot(passenger, 'actual-native-passenger-seat');
    // Leaving before destruction must sever occupant authority. Repair cancels the timer.
    await command(driver, '/vchealth 225');
    await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.burningMs > 500);
    await sample('first-burn-before-passenger-exit');
    await keys(passenger, ['Enter'], 180);
    await wait(passenger, () => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await command(driver, '/vchealth 1000');
    await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.health === 1000 && window.__opensaVehicleCombat.snapshot().local?.burningMs === 0);
    row = await sample('ordinary-passenger-exit-and-repair');
    assert.equal(row.passenger.vitals.health, 100); assert.equal(row.passenger.vitals.armour, 50);
    const exited = await check(passenger, 'ordinary-exit'); alive(exited, 'exited passenger'); assert.equal(exited.state, 1);
    await driver.waitForTimeout(5700);
    row = await sample('repaired-beyond-original-burn-deadline');
    assert.equal(row.driver.vehicleCombat.local.health, 1000); assert.equal(row.driver.vehicleCombat.local.burningMs, 0);
    const repairedDriver = await check(driver, 'repaired'); const repairedPassenger = await check(passenger, 'repaired');
    alive(repairedDriver, 'repaired driver'); alive(repairedPassenger, 'repair exited passenger'); assert.equal(repairedDriver.vehicleHealth, 1000);
    await screenshot(driver, 'repaired-driver-survives-original-deadline');
    // A script replacement at0 starts the native timer; it is not immediate destruction.
    await command(driver, '/vchealth 0');
    await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.health === 0 && window.__opensaVehicleCombat.snapshot().local?.burningMs > 500);
    row = await sample('script-zero-is-not-immediate-destruction');
    assert.equal(row.driver.vitals.health, 100); assert.equal(row.driver.vitals.armour, 50); assert.equal(row.driver.enterState.seated, true);
    const scriptZero = await check(driver, 'script-zero-before-deadline'); alive(scriptZero, 'script zero before timer'); assert.equal(scriptZero.state, 2); assert.equal(scriptZero.vehicleHealth, 0);
    await command(driver, '/vchealth 1000');
    await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.health === 1000 && window.__opensaVehicleCombat.snapshot().local?.burningMs === 0);
    await sample('script-zero-repaired-before-destruction');
    // A fresh actual driver timer must kill both current occupants, bypassing armour.
    await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    const reseated = await check(passenger, 'reseated'); alive(reseated, 'reseated passenger'); assert.equal(reseated.state, 3); assert.equal(reseated.seat, 1);
    await command(driver, '/vchealth 225');
    await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.burningMs > 500);
    await sample('fresh-burn-both-current-occupants');
    await Promise.all([wait(driver, () => window.__opensaMp.session().session === 'wasted'), wait(passenger, () => window.__opensaMp.session().session === 'wasted')]);
    row = await sample('native-burn-both-occupants-wasted');
    for (const [label, player] of [['driver', row.driver], ['passenger', row.passenger]]) {
      assert.equal(player.vitals.health, 0, label + ' explosion death'); assert.equal(player.vitals.armour, 50, label + ' armour is bypassed'); assert.equal(player.session.session, 'wasted');
    }
    assert.ok(row.driver.vehicleCombat.burns.some((burn) => burn.vehicleId === result.vehicleId && burn.burningMs > 5000), 'Actual native integer simulation timer must exceed5000ms');
    for (const [label, player, source] of [['driver', row.driver, 'local-burn'], ['passenger', row.passenger, 'passenger-burn']]) {
      const deaths = player.vehicleCombat.occupants.filter((event) => event.vehicleId === result.vehicleId);
      assert.equal(deaths.length, 1, label + ' one local occupant transition');
      const event = deaths[0]; assert.equal(event.source, source); assert.equal(event.cause, 51);
      assert.equal(event.healthBefore, 100); assert.equal(event.healthAfter, 0);
      assert.equal(event.armourBefore, 50); assert.equal(event.armourAfter, 50);
    }
    await screenshot(passenger, 'native-burn-passenger-wasted');
    await screenshot(driver, 'native-burn-driver-wasted');
    const deadDriver = await check(driver, 'wasted'); const deadPassenger = await check(passenger, 'wasted');
    assert.equal(deadDriver.vehicleHealth, 0, 'Driver200 must publish native car health0 before death');
    for (const player of [deadDriver, deadPassenger]) { assert.equal(player.deaths, 1); assert.equal(player.cause, 51); assert.equal(player.killer, 65535); }
    await Promise.all([wait(driver, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 45000), wait(passenger, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 45000)]);
    await sample('ordinary-both-occupants-respawn');
    const respawnDriver = await check(driver, 'respawned'); const respawnPassenger = await check(passenger, 'respawned');
    for (const player of [respawnDriver, respawnPassenger]) { assert.equal(player.deaths, 1); assert.equal(player.cause, 51); assert.equal(player.killer, 65535); assert.equal(player.health, 100); }
    // Clear derby respawn seats by normal server placement, then exercise ordinary walking.
    await command(driver, '/vcpeer'); await command(passenger, '/vcpeer');
    await command(driver, '/erterrain'); await command(driver, '/camoff');
    await command(passenger, '/erterrain'); await command(passenger, '/camoff');
    await Promise.all([wait(driver, () => { const c = window.__opensaMp.character(); return c.grounded && !window.__opensaMp.enterState().seated && Math.abs(c.position[0] - 2536) < .5 && Math.abs(c.position[1] + 1692) < .5; }), wait(passenger, () => { const c = window.__opensaMp.character(); return c.grounded && !window.__opensaMp.enterState().seated && Math.abs(c.position[0] - 2536) < .5 && Math.abs(c.position[1] + 1692) < .5; })]);
    const beforeWalk = await sample('respawn-placement-before-controls');
    await keys(driver, ['KeyW'], 800); await keys(passenger, ['KeyW'], 800);
    row = await sample('ordinary-controls-after-respawn');
    for (const name of ['driver', 'passenger']) assert.ok(Math.hypot(row[name].character.position[0] - beforeWalk[name].character.position[0], row[name].character.position[1] - beforeWalk[name].character.position[1]) > .5, name + ' must walk after normal respawn');
    const finalDriver = await check(driver, 'stable-after-respawn'); const finalPassenger = await check(passenger, 'stable-after-respawn');
    for (const player of [finalDriver, finalPassenger]) { assert.equal(player.deaths, 1); assert.equal(player.health, 100); assert.equal(player.state, 1); }
    const logs = oracle();
    result.deaths = [...logs.matchAll(/\[vodeath\] player=(\d+) killer=(\d+) reason=(\d+) deaths=(\d+) health=([-\d.]+) armour=([-\d.]+)/g)].map((m) => ({ playerId: +m[1], killer: +m[2], reason: +m[3], deaths: +m[4], health: +m[5], armour: +m[6] }));
    assert.equal(result.deaths.length, 2, 'One independent native death callback per actual occupant');
    for (const death of result.deaths) { assert.equal(death.killer, 65535); assert.equal(death.reason, 51); assert.equal(death.deaths, 1); assert.equal(death.armour, 50); }
    assert.ok(logs.includes('[vdeath] vehicle=' + result.vehicleId + ' '), 'Native vehicle death callback must follow occupant release');
    for (const id of [result.driverId, result.passengerId]) assert.ok(logs.includes('[vospawn] player=' + id + ' deaths=1 cause=51 killer=65535'), 'Normal spawn callback must retain environmental51 attribution');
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
