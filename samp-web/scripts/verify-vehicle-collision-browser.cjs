/** Exclusive two-browser car-vs-car proof: B rams A's driven Sultan; each client computes its own
 * driver-owned damage from the native self-only intensity rule and reports it via ordinary packet 200. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'vehicle-collision', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/physics/static-impact-capture.ts',
  'opensa-main/packages/game/src/vehicle/native-static-impact-policy.ts',
  'opensa-main/packages/game/src/adapters/gta-sa-vehicle-handling.ts',
  'samp-web/scripts/verify-vehicle-collision-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
let browser, victim, rammer, deadline;
const pages = () => [victim, rammer];
const held = new Map();
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const who = (page) => page === victim ? 'victim' : 'rammer';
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
const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), victim: await read(victim), rammer: await read(rammer) }; result.samples.push(row); save(); return row; };
const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
const nativeChecks = async (tag) => {
  for (const page of pages()) await command(page, '/vccheck ' + tag);
  const rows = [...oracle().matchAll(/\[vccheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) health=([-\d.]+) playerHealth=([-\d.]+)/g)];
  const out = {};
  for (const [key, page] of [['victim', victim], ['rammer', rammer]]) {
    const id = key === 'victim' ? result.victimId : result.rammerId;
    const m = rows.findLast((m) => +m[1] === id && m[2] === tag); assert.ok(m, `Native getter ${tag} for ${key}`);
    out[key] = { player: +m[1], state: +m[3], vehicle: +m[4], health: +m[5], playerHealth: +m[6] };
  }
  (result.nativeChecks ??= []).push({ tag, ...out }); save();

  return out;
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
  await page.evaluate(() => { window.__crashObservedRelays = []; window.__opensaMp.mp.onRemoteUpdate((event) => { if (event.type === 'vehicle') { window.__crashObservedRelays.push({ playerId: event.playerId, data: event.data, at: Date.now() }); if (window.__crashObservedRelays.length > 512) window.__crashObservedRelays.shift(); } }); });
  await command(page, '/vcsetup');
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
    [victim, rammer] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(victim, 'RamV' + suffix); await boot(rammer, 'RamR' + suffix);
    result.victimId = (await read(victim)).playerId; result.rammerId = (await read(rammer)).playerId;
    // The victim takes the /vproad spot (2443,-1660, heading 90) BEFORE seating, so the two
    // /vcsetup spawns (both created at 2443,-1655) end up 5 m apart, then self-seats.
    await command(victim, '/vproad'); await command(victim, '/vcdriver ' + result.victimId);
    await wait(victim, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    await victim.waitForTimeout(1500);
    await command(rammer, '/vcdriver ' + result.rammerId);
    await wait(rammer, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    await rammer.waitForTimeout(1500);
    const baseline = await sample('seated-baseline-5m-apart');
    assert.equal(baseline.victim.combat.local.health, 1000, 'Victim car starts at full health');
    assert.equal(baseline.rammer.combat.local.health, 1000, 'Rammer car starts at full health');
    assert.equal(baseline.victim.combat.crashes.length, 0, 'No crash records at rest (victim)');
    assert.equal(baseline.rammer.combat.crashes.length, 0, 'No crash records at rest (rammer)');
    await screenshot(victim, '01-victim-seated');
    await screenshot(rammer, '02-rammer-seated');
    await nativeChecks('rest-5m-apart');
    // Real-input ram: one 800 ms W pulse decides the driving sign (the spawned heading is 0,
    // which may face away from the victim spot), then ONE continuous hold closes the 5 m gap.
    const distanceOf = (row) => { const p = row.rammer.vehicles.active?.position; return p === undefined ? null : Math.hypot(p[0] - 2443, p[1] + 1660); };
    const start = distanceOf(await sample('ram-probe-start'));
    await down(rammer, 'KeyW'); await rammer.waitForTimeout(800); await up(rammer);
    const probed = distanceOf(await sample('ram-probe-w'));
    const key = probed !== null && start !== null && probed > start ? 'KeyS' : 'KeyW';
    result.ramKey = key;
    const ramBefore = baseline.rammer.combat.crashes.length;
    await down(rammer, key);
    for (let tick = 0; tick < 34; tick += 1) {
      await rammer.waitForTimeout(300);
      const row = await sample('ram-' + tick);
      if (row.rammer.combat.crashes.length > ramBefore) break;
      const d = distanceOf(row);
      if (d !== null && d < 1.6) break; // bumper-to-bumper: contact imminent, stop pushing
    }
    await up(rammer);
    const hit = await sample('after-ram');
    await screenshot(rammer, '03-rammer-after-ram'); await screenshot(victim, '04-victim-after-ram');
    const ramRecord = hit.rammer.combat.crashes.at(-1);
    assert.ok(ramRecord, 'The real-input ram records a crash on the rammer client');
    assert.equal(ramRecord.obstacleKind, 'vehicle', 'The recorded crash is a vehicle contact, not a wall');
    assert.equal(ramRecord.healthBefore, 1000);
    assert.ok(ramRecord.healthAfter < 1000 && ramRecord.healthAfter > 200, 'Moderate ram damage on the rammer car');
    assert.ok(ramRecord.intensity > 0);
    // Bounded-slice boundary, pinned as an observed negative: the streamed copy of the rammer is
    // POSE-driven (positions only, no impact inertia), so B's reported position stops at the copy
    // when B's twin bounces off. The victim's client therefore sees no contact and applies no
    // damage — the real client's velocity-carrying remote vehicles would shove the victim. This
    // slice admits and evaluates vehicle contacts; victim-side shove needs the copy-inertia seam.
    await victim.waitForTimeout(4000);
    const after = await sample('victim-unshoved-observation');
    const victimRecord = after.victim.combat.crashes.at(-1);
    result.victimShove = victimRecord ? { obstacleKind: victimRecord.obstacleKind, healthAfter: victimRecord.healthAfter } : null;
    if (victimRecord) {
      assert.equal(victimRecord.obstacleKind, 'vehicle', 'A victim-side record would have to be a vehicle contact');
      assert.ok(victimRecord.healthAfter < 1000, 'Victim car damaged by its own motion in the shove');
    }
    const native = await nativeChecks('rammed');
    assert.ok(native.rammer.health < 1000, 'Server getter sees the rammer car damaged');
    assert.ok(native.victim.health > 900, 'The unshoved victim car stays intact server-side (pose-driven copy boundary)');
    assert.ok(Math.abs(native.rammer.health - hit.rammer.combat.local.health) < 2, 'Rammer native 200 health agrees with the client collision result');
    // Cross-visibility: the victim driver receives the rammer car's reduced health through ordinary vehicle sync.
    await wait(victim, (id) => window.__crashObservedRelays.some((e) => e.data.VehicleID === id && e.data.Health < 1000), hit.rammer.combat.local.vehicleId, 10000);
    const relayed = await sample('relayed-health');
    result.relayedRammerCar = relayed.victim.relays.filter((e) => e.data.VehicleID === hit.rammer.combat.local.vehicleId && e.data.Health < 1000).length;
    assert.ok(result.relayedRammerCar > 0, 'The damaged rammer car is visible to the victim driver via ordinary sync');
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of pages()) { if (page) { try { await screenshot(page, 'failure-' + who(page)); } catch {} } }
  } finally {
    clearTimeout(deadline);
    for (const page of pages()) { if (page) { await page.keyboard.up('KeyW').catch(() => {}); await page.keyboard.up('KeyS').catch(() => {}); await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
