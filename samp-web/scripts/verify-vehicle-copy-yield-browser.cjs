/** Two-browser two-phase proof for kinematic copy-yield (stage 1, samp-web/docs/HISTORY.md#vehicle-copy-yield-2026-10-29):
 * phase 1 rear-ends a stationary victim — the owned twin's press yields the copy on the rammer's
 * screen, so the victim is REALLY shoved (shift > 0.5, the previously-pinned blocked-twin boundary,
 * inverted) while the native self-only rule still holds (~0 victim damage); phase 2 mutual head-on
 * regression: both drivers still take their own vehicle damage. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'vehicle-copy-yield', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/plugins/mp/interpolation.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle-collision.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/physics/static-impact-capture.ts',
  'opensa-main/packages/game/src/vehicle/native-static-impact-policy.ts',
  'samp-web/scripts/verify-vehicle-copy-yield-browser.cjs',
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
  enter: window.__opensaMp.enterState(), session: window.__opensaMp.session(),
  playerId: window.__opensaMp.mp.localPlayerId(), relays: window.__crashObservedRelays ?? [],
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
    out[key] = { vehicle: +m[4], health: +m[5] };
  }
  (result.nativeChecks ??= []).push({ tag, ...out }); save();

  return out;
};
async function boot(page, name) {
  console.log('boot ' + name);
  page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
  page.on('console', (m) => {
    if (!['warning', 'error'].includes(m.type())) return;
    (result.console ??= []).push({ who: who(page), type: m.type(), text: m.text().slice(0, 400) });
    if (result.console.length > 256) result.console.shift();
    save();
  });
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
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    [victim, rammer] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(victim, 'YldV' + suffix); await boot(rammer, 'YldR' + suffix);
    result.victimId = (await read(victim)).playerId; result.rammerId = (await read(rammer)).playerId;
    // The victim takes the road spot south of the rammer, re-headed to 180 (south) by the fixture,
    // so phase 2 is a straight mutual reverse-in along the same line.
    await command(victim, '/vproad'); await command(victim, '/vpheading'); await command(victim, '/vcdriver ' + result.victimId);
    await wait(victim, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver, null, 60000);
    await victim.waitForTimeout(1500);
    await command(rammer, '/vcdriver ' + result.rammerId);
    await wait(rammer, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver, null, 60000);
    await rammer.waitForTimeout(1500);
    const baseline = await sample('baseline-5m-apart');
    assert.equal(baseline.victim.combat.local.health, 1000);
    assert.equal(baseline.rammer.combat.local.health, 1000);
    assert.equal(baseline.victim.combat.crashes.length, 0);
    assert.equal(baseline.rammer.combat.crashes.length, 0);
    await screenshot(victim, '01-baseline-victim');
    await screenshot(rammer, '02-baseline-rammer');

    // ---- Phase 1: rear-end a stationary victim. Copy-yield keeps the rammer's twin rolling, so
    // his reported velocity stays live, the victim's screen shoves his own twin through the carried
    // velocity, and the victim REPORTS the shoved pose: shift > 0.5 (the blocked-twin boundary,
    // inverted) with native ~0 victim self damage (self-only rule, stationary rear-end).
    const ramBefore = baseline.rammer.combat.crashes.length;
    await down(rammer, 'KeyS');
    for (let tick = 0; tick < 30; tick += 1) {
      await rammer.waitForTimeout(300);
      const row = await sample('rear-' + tick);
      if (row.rammer.combat.crashes.length > ramBefore) break;
    }
    await up(rammer);
    // Copy-yield keeps the twin rolling past the first contact (that is the point): settle until
    // the press ends, so the accumulated client health and the server getter describe one moment.
    await rammer.waitForTimeout(3000);
    const rear = await sample('after-rear-end');
    await screenshot(rammer, '03-rear-end-rammer'); await screenshot(victim, '04-rear-end-victim');
    const ramRecord = rear.rammer.combat.crashes.at(-1);
    assert.ok(ramRecord, 'The rear-end records the rammer crash');
    assert.equal(ramRecord.obstacleKind, 'vehicle', 'The rear-end crash is a vehicle contact');
    assert.ok(ramRecord.healthAfter < 1000 && ramRecord.healthAfter > 200, 'Rammer takes his own-speed damage');
    const victimShift = Math.hypot(
      rear.victim.vehicles.active.position[0] - baseline.victim.vehicles.active.position[0],
      rear.victim.vehicles.active.position[1] - baseline.victim.vehicles.active.position[1]);
    result.victimShiftM = victimShift;
    // Pinned copy-yield boundary: the shove is real on the victim's own client (his twin pose, which
    // his driver sync reports to the server) — beyond the blocked-twin 0.5 m cap, without teleporting.
    assert.ok(victimShift > 0.5, 'The stationary victim is REALLY shoved past the blocked-twin boundary');
    assert.ok(victimShift < 15, 'The shoved victim stays in shove territory (no teleport)');
    assert.ok(rear.victim.combat.local.health >= 900, 'The rear-ended victim takes native ~0 self damage');
    const rearNative = await nativeChecks('rear-ended');
    assert.ok(rearNative.rammer.health < 1000, 'Server getter: rammer car damaged');
    assert.ok(rearNative.victim.health > 900, 'Server getter: stationary victim car intact');
    // Compare against a FRESH client sample: the settled client health must equal the server getter.
    const rearNativeSample = await sample('after-rear-native');
    assert.ok(Math.abs(rearNative.rammer.health - rearNativeSample.rammer.combat.local.health) < 2, 'Rammer native 200 health agrees with the settled client result');
    assert.ok(Math.abs(rearNative.victim.health - rearNativeSample.victim.combat.local.health) < 2, 'Victim native 200 health agrees with the settled client result');

    // ---- Phase 2: mutual head-on at the original 5 m line (regression). The rammer re-setups
    // (fresh car, heading 0 north, full health), the victim keeps his 180 (south) road spot, and
    // both reverse into each other; each twin closes at its own speed and takes its own damage.
    await command(victim, '/vchealth 1000');
    await wait(victim, () => window.__opensaVehicleCombat.snapshot().local?.health === 1000);
    await command(rammer, '/vcsetup'); await command(rammer, '/vcdriver ' + result.rammerId);
    await wait(rammer, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    await wait(rammer, () => window.__opensaVehicleCombat.snapshot().local?.health === 1000);
    await rammer.waitForTimeout(1200);
    const headOnBaseline = await sample('headon-baseline');
    assert.equal(headOnBaseline.victim.combat.local.health, 1000);
    assert.equal(headOnBaseline.rammer.combat.local.health, 1000);
    const victimCrashBefore = headOnBaseline.victim.combat.crashes.length;
    const rammerCrashBefore = headOnBaseline.rammer.combat.crashes.length;
    await down(rammer, 'KeyS'); await down(victim, 'KeyS');
    let headOn = null;
    for (let tick = 0; tick < 30; tick += 1) {
      await Promise.all([victim, rammer].map((page) => page.waitForTimeout(250)));
      const row = await sample('headon-' + tick);
      const victimHit = row.victim.combat.crashes.length > victimCrashBefore;
      const rammerHit = row.rammer.combat.crashes.length > rammerCrashBefore;
      if (victimHit && rammerHit) { headOn = row; break; }
    }
    await up(rammer); await up(victim);
    assert.ok(headOn, 'Both drivers record crashes in the mutual head-on');
    // Same settle rule as phase 1: both twins keep pressing yielding copies — let them come to rest
    // before the accumulated-health snapshot and the native getter.
    await Promise.all([victim, rammer].map((page) => page.waitForTimeout(3000)));
    await screenshot(victim, '05-headon-victim'); await screenshot(rammer, '06-headon-rammer');
    const headOnAfter = await sample('after-head-on');
    // The mutual press produces a series of small contacts: assert the FIRST post-reset record
    // (healthBefore = the repaired 1000) and the ACCUMULATED client health, not the last row.
    const victimRecord = headOnAfter.victim.combat.crashes[victimCrashBefore];
    const rammerRecord = headOnAfter.rammer.combat.crashes[rammerCrashBefore];
    assert.ok(victimRecord && rammerRecord, 'Both head-on records exist');
    assert.equal(victimRecord.obstacleKind, 'vehicle', 'Victim head-on crash is a vehicle contact');
    assert.equal(rammerRecord.obstacleKind, 'vehicle', 'Rammer head-on crash is a vehicle contact');
    assert.equal(victimRecord.healthBefore, 1000, 'The first head-on record starts from the repaired health');
    assert.equal(rammerRecord.healthBefore, 1000, 'The first head-on record starts from the repaired health');
    assert.ok(victimRecord.healthAfter < 1000 && rammerRecord.healthAfter < 1000, 'Both cars damaged by their own closing speed');
    assert.ok(headOnAfter.victim.combat.local.health < 1000, 'The victim accumulates head-on damage');
    assert.ok(headOnAfter.rammer.combat.local.health < 1000, 'The rammer accumulates head-on damage');
    const headNative = await nativeChecks('head-on');
    assert.ok(headNative.victim.health < 1000, 'Server getter: victim car damaged');
    assert.ok(headNative.rammer.health < 1000, 'Server getter: rammer car damaged');
    assert.ok(Math.abs(headNative.victim.health - headOnAfter.victim.combat.local.health) < 2, 'Victim native 200 health agrees with the accumulated client result');
    assert.ok(Math.abs(headNative.rammer.health - headOnAfter.rammer.combat.local.health) < 2, 'Rammer native 200 health agrees with the accumulated client result');
    await wait(victim, (id) => window.__crashObservedRelays.some((e) => e.data.VehicleID === id && e.data.Health < 1000), rammerRecord.vehicleId, 10000);
    await wait(rammer, (id) => window.__crashObservedRelays.some((e) => e.data.VehicleID === id && e.data.Health < 1000), victimRecord.vehicleId, 10000);
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of pages()) { if (page) { try { await screenshot(page, 'failure-' + who(page)); result['failureState-' + who(page)] = await read(page); } catch {} } }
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
