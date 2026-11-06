/** Exclusive two-browser crash proof. Trusted driving input; native fixture setup and read-only observations. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'vehicle-impact', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/physics/static-impact-capture.ts',
  'opensa-main/packages/game/src/vehicle/native-static-impact-policy.ts',
  'opensa-main/packages/game/src/adapters/gta-sa-world.adapter.ts',
  'opensa-main/packages/game/src/adapters/gta-sa-vehicle-handling.ts',
  'samp-web/scripts/verify-vehicle-impact-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
let browser, driver, passenger, deadline;
const held = new Map();
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const who = (page) => page === driver ? 'driver' : 'passenger';
const command = async (page, text) => {
  await page.locator('input[placeholder^="T to chat"]').fill(text, { timeout: 2000 });
  await page.locator('input[placeholder^="T to chat"]').press('Enter');
  result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(220);
};
const down = async (page, key) => { await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur())); await page.keyboard.down(key); held.set(page, key); };
const up = async (page) => { const key = held.get(page); if (key) { await page.keyboard.up(key); held.delete(page); } };
const read = (page) => page.evaluate(() => ({
  combat: window.__opensaVehicleCombat.snapshot(), vehicles: window.__opensaVehicles.snapshot(),
  character: window.__opensaMp.character(), twin: window.__opensaMp.twin(), enter: window.__opensaMp.enterState(),
  session: window.__opensaMp.session(), playerId: window.__opensaMp.mp.localPlayerId(),
  relays: window.__crashObservedRelays ?? [], vitals: window.__opensaMp.vitals(),
}));
const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), driver: await read(driver), passenger: await read(passenger) }; result.samples.push(row); save(); console.log(JSON.stringify({ tag, car: row.driver.vehicles.active?.position, speed: row.driver.vehicles.active?.velocity, health: row.driver.combat.local?.health, crashes: row.driver.combat.crashes.length })); return row; };
const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
const nativeHealth = async (tag) => {
  await command(driver, '/vccheck ' + tag);
  const rows = [...oracle().matchAll(/\[vccheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) health=([-\d.]+) playerHealth=([-\d.]+)/g)];
  const m = rows.findLast((m) => +m[1] === result.driverId && m[2] === tag); assert.ok(m, 'Native getter ' + tag);
  const row = { tag, player: +m[1], state: +m[3], vehicle: +m[4], health: +m[5], playerHealth: +m[6] }; (result.nativeChecks ??= []).push(row); save(); return row;
};
async function boot(page, name) {
  console.log('boot ' + name);
  page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned');
  await command(page, page === driver ? '/vcsetup' : '/vcpeer'); await command(page, '/voinit');
  await wait(page, () => window.__opensaMp.character().grounded);
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null;
    result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 360000);
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    [driver, passenger] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(driver, 'CrashD' + suffix); await boot(passenger, 'CrashP' + suffix);
    result.driverId = (await read(driver)).playerId; result.passengerId = (await read(passenger)).playerId;
    await passenger.evaluate(() => { window.__crashObservedRelays = []; window.__opensaMp.mp.onRemoteUpdate((event) => { if (event.type === 'vehicle') { window.__crashObservedRelays.push({ playerId: event.playerId, data: event.data, at: Date.now() }); if (window.__crashObservedRelays.length > 512) window.__crashObservedRelays.shift(); } }); });
    result.environment = await driver.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(driver, '/weather 0'); await command(driver, '/wtime 12');
    await command(driver, '/vcdriver ' + result.driverId); await command(passenger, '/vopass ' + result.driverId);
    await wait(driver, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    await wait(passenger, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver === false);
    await driver.waitForTimeout(1500);
    const initial = await sample('seated-baseline'); result.vehicleId = initial.driver.combat.local.vehicleId;
    await command(driver, '/pmtrace'); await command(passenger, '/pmtrace');
    const before = await nativeHealth('before'); assert.equal(before.health, 1000);
    await screenshot(driver, '01-before-driving');
    // Inspect genuine forward collision geometry from outside the authored chassis.
    result.forwardProbe = await driver.evaluate(() => { const a = window.__opensaVehicles.snapshot().active; const p = a.position; return window.__opensaMp.raycast([p[0], p[1] + 3, p[2] + 0.1], [0, 1, 0], 100); }); save();
    await driver.waitForTimeout(1500); assert.equal((await read(driver)).combat.local.health, 1000, 'Rest does not drain HP');
    const crashBefore = (await read(driver)).combat.crashes.length;
    await down(driver, 'KeyW');
    for (let tick = 0; tick < 40; tick += 1) { await driver.waitForTimeout(200); const row = await sample('approach-' + tick); if (row.driver.combat.crashes.length > crashBefore) break; }
    await up(driver); await down(driver, 'Space'); await driver.waitForTimeout(900); await up(driver);
    const hit = await sample('after-wall-impact'); await screenshot(driver, '02-after-impact'); await screenshot(passenger, '03-passenger-after-impact');
    assert.ok(hit.driver.combat.crashes.length > crashBefore, 'Real W must produce an eligible actual wall crash');
    assert.ok(hit.driver.combat.local.health < 1000 && hit.driver.combat.local.health > 250, 'Moderate crash reduces health');
    await driver.waitForTimeout(500); const native = await nativeHealth('crashed'); assert.ok(Math.abs(native.health - hit.driver.combat.local.health) < 0.02, 'Native 200 health agrees with collision result');
    await wait(passenger, (id) => window.__crashObservedRelays.some((e) => e.data.VehicleID === id && e.data.Health < 1000), result.vehicleId);
    assert.equal((await read(passenger)).combat.crashes.length, 0, 'External passenger applies no crash health');
    // Actual exit/re-entry must retain damage in the same streamed vehicle lifetime.
    await down(driver, 'Enter'); await driver.waitForTimeout(180); await up(driver);
    await wait(driver, () => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null);
    await screenshot(driver, '04-damaged-car-exit'); await nativeHealth('exited-damaged');
    await down(driver, 'Enter'); await driver.waitForTimeout(180); await up(driver);
    await wait(driver, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    const reentry = await sample('damaged-car-reentry');
    assert.ok(Math.abs(reentry.driver.combat.local.health - hit.driver.combat.local.health) < 0.02, 'Re-entry must not repair collision damage');
    assert.ok(Math.abs((await nativeHealth('reentered-damaged')).health - hit.driver.combat.local.health) < 0.02);
    await command(driver, '/vchealth 1000'); await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.health === 1000);
    await driver.waitForTimeout(1200); assert.equal((await nativeHealth('repaired-rest')).health, 1000);
    await screenshot(driver, '05-repaired');
    const reverseAndCrash = async (tag) => {
      const start = await read(driver);
      await down(driver, 'KeyS'); await driver.waitForTimeout(1500); await up(driver);
      await down(driver, 'Space'); await driver.waitForTimeout(650); await up(driver);
      const backed = await sample(tag + '-backed-away');
      assert.ok(Math.hypot(...backed.driver.vehicles.active.position.slice(0, 2).map((v, i) => v - start.vehicles.active.position[i])) > 2, 'Real reverse must separate the chassis before the next impact');
      const count = backed.driver.combat.crashes.length;
      await down(driver, 'KeyW');
      try {
        for (let tick = 0; tick < 35; tick += 1) { await driver.waitForTimeout(150); const row = await read(driver); if (row.combat.crashes.length > count) break; }
      } finally { await up(driver); }
      await down(driver, 'Space'); await driver.waitForTimeout(650); await up(driver);
      const row = await sample(tag + '-impact'); await screenshot(driver, tag + '-impact');
      assert.ok(row.driver.combat.crashes.length > count, 'A separate real approach must damage again');
      return row;
    };
    const second = await reverseAndCrash('06-second-crash');
    assert.ok(second.driver.combat.local.health < 1000);
    assert.ok(Math.abs((await nativeHealth('second-crash')).health - second.driver.combat.local.health) < 0.02);
    // Existing burn logic must start from collision-created sub250 HP, not a direct zero setter.
    await command(driver, '/vchealth 300'); await wait(driver, () => window.__opensaVehicleCombat.snapshot().local?.health === 300);
    const burning = await reverseAndCrash('07-collision-starts-burn');
    assert.ok(burning.driver.combat.local.health > 0 && burning.driver.combat.local.health < 250, 'Actual crash crosses burn threshold');
    const nativeBurning = await nativeHealth('collision-burning');
    assert.ok(Math.abs(nativeBurning.health - burning.driver.combat.local.health) < 0.02, 'Native server sees collision-created burn health');
    await wait(driver, (id) => window.__opensaVehicleCombat.snapshot().burns.some((b) => b.vehicleId === id && b.burningMs > 5000), result.vehicleId, 15000);
    await screenshot(driver, '08-burnout-driver'); await screenshot(passenger, '09-burnout-passenger');
    await wait(driver, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 20000);
    await wait(passenger, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 20000);
    const final = await sample('after-burn-respawn');
    assert.equal(final.driver.combat.occupants.filter((o) => o.vehicleId === result.vehicleId && o.source === 'local-burn').length, 1);
    assert.equal(final.passenger.combat.crashes.length, 0);
    assert.equal(final.passenger.combat.occupants.filter((o) => o.vehicleId === result.vehicleId && o.source === 'passenger-burn' && o.cause === 51).length, 1);
    await screenshot(driver, '10-respawned');
    const logs = oracle();
    assert.ok(logs.includes('[vdeath] vehicle=' + result.vehicleId + ' '), 'Native vehicle death callback follows crash burnout');
    assert.ok(logs.includes('[vodeath] player=' + result.driverId + ' '), 'Native driver death callback');
    result.nativeMotion = [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=received-sync state=(\d+) vehicle=(\d+) seat=(-?\d+).*?keys=(\d+).*?updates=(\d+),(\d+),(\d+)/g)].map((m) => ({ player: +m[1], state: +m[2], vehicle: +m[3], seat: +m[4], keys: +m[5], driverUpdates: +m[6], passengerUpdates: +m[7], footUpdates: +m[8] }));
    assert.ok(result.nativeMotion.some((r) => r.player === result.driverId && r.state === 2 && r.vehicle === result.vehicleId && r.seat === 0 && r.keys === 8 && r.driverUpdates > 0), 'Native driver receives real W and ordinary 200');
    assert.ok(result.nativeMotion.some((r) => r.player === result.passengerId && r.state === 3 && r.vehicle === result.vehicleId && r.seat === 1 && r.passengerUpdates > 0 && r.driverUpdates === 0), 'Passenger stays on ordinary 211 without driver authority');
    assert.equal(result.errors.length, 0);
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (driver && passenger) await sample('failure').catch(() => {});
    for (const p of [driver, passenger]) if (p) await screenshot(p, 'failure-' + who(p)).catch(() => {});
  } finally {
    clearTimeout(deadline);
    for (const p of [driver, passenger]) if (p) await up(p).catch(() => {});
    if (driver && result.environment) { await command(driver, '/weather ' + result.environment.weather).catch(() => {}); await command(driver, '/wtime ' + Math.floor(result.environment.time / 60) % 24).catch(() => {}); }
    for (const p of [passenger, driver]) if (p) {
      await command(p, '/pmtrace').catch(() => {}); await command(p, '/voclear').catch(() => {}); await command(p, '/vcclear').catch(() => {});
      if (await p.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) await click(p, 'Disconnect').catch(() => {});
    }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes();
    result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((name) => result.sourceHashesBefore[name] !== result.sourceHashesAfter[name]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
