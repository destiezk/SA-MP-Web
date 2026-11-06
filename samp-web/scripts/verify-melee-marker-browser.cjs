/** Native marker timing only. No victim melee HP acceptance. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'Fresh ENGINE_PROOF_OUTPUT_DIR required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'melee-native-marker', output }), { flag: 'wx' });
const sources = ['opensa-main/packages/game/src/weapons/melee-swing.ts', 'opensa-main/packages/game/src/weapons/melee-dat.ts',
  'opensa-main/packages/game/src/weapons/native-melee-timing.ts', 'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-melee-marker-browser.cjs', 'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json'];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), scope: 'Unit-rate fist/knife marker and pre-marker abort with real input; no victim HP or native combat parity claim', commands: [], cases: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const log = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }); fs.writeFileSync(path.join(output, 'server-oracle.log'), log); return log; };
let browser, page, deadline;
const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
const command = async (text) => { const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(text); await input.press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(220); };
const focus = async () => { await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur())); };
const read = () => page.evaluate(() => ({ melee: window.__opensaMp.melee(), bones: window.__opensaMp.localBones(),
  weaponAnimation: window.__opensaCombat.snapshot().weaponAnimation, vitals: window.__opensaMp.vitals(),
  character: window.__opensaMp.character(), floor: window.__opensaMp.probeGround(...window.__opensaMp.character().bodyPosition),
  session: window.__opensaMp.session(), witness: window.__markerWitness }));
const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
// Real Q hold (the accepted-gate discipline): a zero-delay tap can fall between input polls.
const qTap = async () => { await page.keyboard.down('KeyQ'); await page.waitForTimeout(80); await page.keyboard.up('KeyQ'); await page.waitForTimeout(250); };
// The witness rAF is registered before the game loop (renderer.setAnimationLoop), so a row
// sampled in frame N reflects game update N-1 and its wall-clock `at` cannot bracket the
// crossing. Each row's contact.lastUpdateMs is the game clock of the update the observed
// state came from, so the bracket below is measured on the actual processing clock; the
// strict previous<=marker<current semantics themselves are unit-tested in native-melee-timing.
async function strike(label, clip, markerMs) {
  await wait(() => window.__opensaMp.melee().phase === 'idle'); await focus();
  const idle = await read();
  await page.evaluate(() => { window.__markerWitness.rows = []; window.__markerWitness.record = true; });
  await page.keyboard.down('ControlLeft');
  try {
    await wait((clip) => window.__opensaMp.melee().clip === clip && window.__opensaMp.melee().contact?.done, clip, 5000);
    await screenshot(label);
    await page.waitForTimeout(1000); // holding across clip end must not restart a second episode
  } finally { await page.keyboard.up('ControlLeft'); }
  const after = await read();
  await page.evaluate(() => { window.__markerWitness.record = false; });
  const rows = after.witness.rows.filter((r) => r.melee.clip === clip);
  assert.ok(rows.length >= 4, 'Actual rendered swing frames');
  const done = rows.find((r) => r.melee.contact?.done); const before = rows.filter((r) => !r.melee.contact?.done).at(-1);
  assert.ok(done && before, 'Bracket the marker with actual sampled updates');
  assert.ok(Math.abs(done.melee.contact.markerMs - markerMs) < 1e-8);
  const doneClock = done.melee.contact.lastUpdateMs - done.melee.contact.startedAtMs;
  const beforeClock = before.melee.contact.lastUpdateMs - before.melee.contact.startedAtMs;
  let maxGap = 0;
  for (let i = 1; i < rows.length; i++) maxGap = Math.max(maxGap, rows[i].melee.contact.lastUpdateMs - rows[i - 1].melee.contact.lastUpdateMs);
  assert.ok(doneClock > markerMs, 'First crossing update is strictly past the marker on the game clock');
  assert.ok(doneClock - markerMs <= maxGap + 1, 'Crossing overshoot stays within one observed update interval');
  assert.ok(beforeClock <= markerMs, 'Every pre-marker update stays at or below the marker on the game clock');
  assert.ok(before.melee.contact.lastUpdateMs < done.melee.contact.lastUpdateMs, 'Bracket is ordered on the game clock');
  assert.equal(new Set(rows.map((r) => r.melee.contact.startedAtMs)).size, 1, 'Hold is one swing, not repeated attacks');
  const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const moved = Math.max(...rows.map((r) => distance(r.bones.rForearm, idle.bones.rForearm)));
  assert.ok(moved > 0.03, 'Real rendered HAnim forearm moves');
  assert.ok(rows.some((r) => r.animation.loaded && r.animation.clip === clip), 'Real pose channel loads the clip');
  assert.deepEqual(after.vitals, { health: 100, armour: 50 }); assert.equal(after.witness.bullets, 0);
  assert.equal(after.melee.phase, 'idle'); assert.equal(after.character.grounded, true); assert.ok(after.floor !== null);
  result.cases.push({ label, markerMs, doneClockMs: doneClock, priorClockMs: beforeClock, maxUpdateGapMs: maxGap,
    observationLagMs: done.at - done.melee.contact.lastUpdateMs, maxForearmTravel: moved, idle, after }); save();
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null; result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 180000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage();
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    await page.addInitScript(() => {
      const w = window.__markerWitness = { rows: [], keys: [], bullets: 0, reports: [], record: false };
      for (const type of ['keydown', 'keyup']) window.addEventListener(type, (e) => w.keys.push({ type, code: e.code, trusted: e.isTrusted, at: performance.now() }), true);
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(message, ...args) {
        if (message?.type === 'bulletSync') w.bullets++;
        if (message?.type === 'reportDamage') w.reports.push(structuredClone(message));
        return original.call(this, message, ...args);
      };
      const tick = () => {
        if (w.record && window.__opensaMp && window.__opensaCombat) {
          w.rows.push({ at: performance.now(), melee: window.__opensaMp.melee(), animation: window.__opensaCombat.snapshot().weaponAnimation, bones: window.__opensaMp.localBones() });
          if (w.rows.length > 256) w.rows.shift();
        }
        requestAnimationFrame(tick);
      }; requestAnimationFrame(tick);
    });
    await page.goto('http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.melee && !!window.__opensaCombat, null, 120000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    result.name = 'Marker' + Date.now().toString().slice(-6); await page.locator('input[placeholder="nickname"]').fill(result.name);
    await click('Connect'); await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    await command('/erterrain'); await command('/vitals 100 50'); await command('/erterrainview');
    await wait(() => window.__opensaMp.character().grounded); result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await focus();
    for (let press = 0; press < 6 && (await read()).melee.armed?.weaponId !== 0; press++) await qTap();
    await wait(() => window.__opensaMp.melee().armed?.weaponId === 0);
    await command('/pmtrace'); await screenshot('00-ready');
    await strike('01-fist-marker', 'fighta_1', 166.6666716337204);
    await command('/pmcheck fist-marker');
    // Abort with a real weapon-cycle key while still before the native marker. Fire is
    // RELEASED first: the swing survives a fire release (only an armed change aborts it),
    // while holding fire across the Q commit hands the newly selected pistol one held-fire
    // round (weapon-system.ts `gun && controlActive('fire')`) — real engine behavior, but
    // outside this timing-only empty-front proof. The fist marker is 166.67 ms after the
    // swing start; from fists (not a gun) the Q edge commits without deferring.
    await focus(); await page.evaluate(() => { window.__markerWitness.rows = []; window.__markerWitness.record = true; });
    await page.keyboard.down('ControlLeft'); await page.waitForTimeout(55); await page.keyboard.up('ControlLeft');
    await page.keyboard.down('KeyQ'); await page.waitForTimeout(80); await page.keyboard.up('KeyQ');
    await page.waitForTimeout(400); result.abort = await read(); await page.evaluate(() => { window.__markerWitness.record = false; });
    const aborted = result.abort.witness.rows.filter((r) => r.melee.clip === 'fighta_1');
    assert.ok(aborted.length > 0 && aborted.every((r) => !r.melee.contact.done), 'Actual early weapon switch aborts before contact');
    const lastLive = aborted[aborted.length - 1];
    assert.ok(lastLive.melee.contact.lastUpdateMs - lastLive.melee.contact.startedAtMs < 166.6666716337204, 'Abort lands before the fist marker on the game clock');
    assert.equal(result.abort.melee.phase, 'idle'); await screenshot('02-aborted-before-marker');
    // A grant only arms when fists are out (weapon-state grant selection), so cycle back first.
    for (let press = 0; press < 6 && (await read()).melee.armed?.weaponId !== 0; press++) await qTap();
    await wait(() => window.__opensaMp.melee().armed?.weaponId === 0);
    await command('/erwep 4 1');
    await wait(() => window.__opensaMp.animationLibraries().libraries.some((row) => row.lib === 'knife' && row.status === 'ready'));
    await wait(() => window.__opensaMp.melee().armed?.weaponId === 4);
    await strike('03-knife-marker', 'knife:knife_1', 266.6666805744171);
    await command('/pmcheck knife-marker'); result.final = await read();
    const logs = oracle();
    assert.ok(new RegExp('\\[pmcheck\\] player=' + result.playerId + ' tag=received-sync state=1 .*?keys=4 .*?health=100.00000 armour=50.00000').test(logs), 'Native207 getter sees actual fire4 and unchanged vitals');
    assert.ok(logs.includes('tag=fist-marker state=1') && logs.includes('tag=knife-marker state=1'));
    assert.ok(!logs.includes('[dmg]'), 'Empty-front clock proof has no Give/Take callbacks');
    assert.equal(result.final.witness.reports.length, 0); assert.equal(result.final.witness.bullets, 0);
    assert.ok(result.final.witness.keys.some((r) => r.code === 'ControlLeft' && r.type === 'keydown' && r.trusted));
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (page) { result.failureState = await read().catch(() => null); await screenshot('failure').catch(() => {}); }
  } finally {
    clearTimeout(deadline);
    if (page) { await page.keyboard.up('ControlLeft').catch(() => {}); await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); }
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
