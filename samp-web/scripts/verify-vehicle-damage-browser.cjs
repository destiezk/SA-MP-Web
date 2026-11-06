/** Two-client browser proof for remote vehicle damage-status rendering (RPC 106):
 * the rammer applies the frozen fixture's /vdmg (panels 0x11, doors 0x22, lights 3,
 * tyres 4 = rear-left burst per the decoded layout) and the OBSERVER's client must
 * show the decoded state AND the burst wheel's squashed spinner — cross-vehicle,
 * through ordinary sync. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'vehicle-damage', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts',
  'opensa-main/packages/game/src/plugins/mp/vehicle-damage-status.ts',
  'samp-web/scripts/verify-vehicle-damage-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Dmg' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
let browser, victim, rammer, deadline;
const pages = () => [victim, rammer];
const who = (page) => page === victim ? 'victim' : 'rammer';
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const command = async (page, text) => {
  await page.locator('input[placeholder^="T to chat"]').fill(text, { timeout: 2000 });
  await page.locator('input[placeholder^="T to chat"]').press('Enter');
  result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300);
};
const read = (page) => page.evaluate(() => ({ vehicles: window.__opensaVehicles.snapshot(), playerId: window.__opensaMp.mp.localPlayerId(), enter: window.__opensaMp.enterState() }));
const damageOf = (page, vehicleId) => page.evaluate((id) => window.__opensaMp.vehicleDamage(id), vehicleId);
const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
async function boot(page, name) {
  console.log('boot ' + name);
  page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
  page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ who: who(page), type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 128) result.console.shift(); save(); });
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned');
  // On-foot spawn at the derby arena. The fixture ALSO spawned this player a
  // derby car server-side (gPlayerVehicleID — what /vdmg addresses); it renders
  // on the OTHER client as an unoccupied remote copy.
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
    await boot(victim, 'DmgV' + suffix); await boot(rammer, 'DmgR' + suffix);
    result.victimId = (await read(victim)).playerId; result.rammerId = (await read(rammer)).playerId;
    await victim.waitForTimeout(1500);
    await screenshot(victim, '01-arena-baseline');
    // The rammer applies the frozen fixture's /vdmg to HIS OWN derby car
    // (gPlayerVehicleID) -> RPC 106 -> relay; the oracle names the vehicle id.
    await command(rammer, '/vdmg');
    const match = oracle().match(/\[rpc\] vdmg \S+ vehicle=(\d+)/);
    assert.ok(match, 'fixture /vdmg marker with the vehicle id');
    const rammerVehicleId = +match[1];
    result.rammerVehicleId = rammerVehicleId; save();
    // The victim streams that car (possibly already damaged: the stream-in seed
    // path) and must show the burst rear-left wheel through ordinary sync.
    await wait(victim, (id) => window.__opensaMp.vehicleDamage(id) !== null, rammerVehicleId, 30000);
    // Wait until the observer's copy shows the burst rear-left wheel.
    await wait(victim, (id) => {
      const damage = window.__opensaMp.vehicleDamage(id);
      return damage !== null && damage.decoded !== null && damage.decoded.burstTyres.rearLeft === true
        && damage.spinners.some((s) => s.name.startsWith('wheel_lb') && Math.abs(s.scaleZ - 0.55) < 0.05);
    }, rammerVehicleId, 20000);
    const after = await damageOf(victim, rammerVehicleId);
    result.after = after; save();
    await screenshot(victim, '02-burst-observer'); await screenshot(rammer, '03-burst-rammer');
    // The decoded layout: tyres 4 = bit2 rear-left; panels 0x11 = FL wing + windscreen; doors 0x22.
    assert.deepEqual(after.decoded.burstTyres, { frontLeft: false, frontRight: false, rearLeft: true, rearRight: false });
    assert.equal(after.decoded.doors.bonnet, 'damaged'); // doors 0x22: bonnet field = 2 (damaged)
    assert.equal(after.decoded.lightsBroken.frontLeft, true); // lights 3: FL field 0b11
    assert.equal(after.decoded.lightsBroken.frontRight, false);
    const rl = after.spinners.find((s) => s.name.startsWith('wheel_lb'));
    const others = after.spinners.filter((s) => s !== rl);
    assert.ok(rl && Math.abs(rl.scaleZ - 0.55) < 0.05, 'rear-left spinner squashed');
    for (const spinner of others) assert.ok(Math.abs(spinner.scaleZ - 1) < 0.01, 'other wheels round: ' + spinner.name);
    // The rammer's OWN twin is the local path (out of scope): assert nothing about it.
    // Server ground truth: the fixture logged the RPC application.
    const logs = oracle();
    assert.ok(logs.includes('[rpc] vdmg'), 'fixture /vdmg marker present');
    assert.equal(result.errors.length, 0);
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of pages()) { if (page) { try { await screenshot(page, 'failure-' + who(page)); } catch {} } }
  } finally {
    clearTimeout(deadline);
    for (const page of pages()) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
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
