/** Reconnect boundaries with real native RPC delivery, real input and existing geometry. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'session-isolation', output }), { flag: 'wx' });
const sources = ['samp-web/src/worker/samp-client.ts', 'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts', 'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-session-isolation-browser.cjs', 'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json'];
const hashes = () => Object.fromEntries(sources.map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
for (const file of sources) { const dest = path.join(output, 'source', file); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, file), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024 }); fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs; };
let browser, owner, observer, deadline;
const click = (page, name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const command = async (page, text) => { const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(text); await input.press('Enter'); result.commands.push({ who: page === owner ? 'owner' : 'observer', text, at: new Date().toISOString() }); save(); await page.waitForTimeout(220); };
const read = (page) => page.evaluate(() => ({ session: window.__opensaMp.session(), playerId: window.__opensaMp.mp.localPlayerId(),
  character: window.__opensaMp.character(), vitals: window.__opensaMp.vitals(), twin: window.__opensaMp.twin(), enter: window.__opensaMp.enterState(),
  camera: window.__opensaCamera.snapshot(), vehicleCombat: window.__opensaVehicleCombat.snapshot(), targets: window.__opensaCombat.snapshot().targets,
  vehicles: window.__opensaVehicles.snapshot(), players: window.__opensaMp.players(), pending: window.__opensaMp.pendingStats(),
  witness: window.__sessionWitness && { frames: window.__sessionWitness.frames, workers: window.__sessionWitness.workers, held: window.__sessionWitness.held.map((row) => row.data), retired: window.__sessionWitness.retired, ends: window.__sessionWitness.ends },
}));
const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), owner: await read(owner), observer: await read(observer) }; result.samples.push(row); save(); console.log(tag); return row; };
const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png') }); result.screenshots.push(name); save(); };
const key = async (page, code, ms) => { await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur())); await page.keyboard.down(code); try { await page.waitForTimeout(ms); } finally { await page.keyboard.up(code); } };
async function boot(page, name, fixture) {
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned'); await command(page, fixture);
  await wait(page, () => window.__opensaMp.character().grounded);
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null; result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 300000);
    const a = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const b = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    owner = await a.newPage(); observer = await b.newPage();
    // Delay only actual native health/armour effects. Preserve the original MessageEvent,
    // receiver and callback. Releasing them models queued old-worker delivery, not new packets.
    await owner.addInitScript(() => {
      const witness = window.__sessionWitness = { frames: 0, workers: 0, retired: 0, hold: false, held: [], ends: [] };
      const frame = () => { witness.frames++; requestAnimationFrame(frame); }; requestAnimationFrame(frame);
      const Original = window.Worker;
      window.Worker = class extends Original {
        constructor(...args) { super(...args); witness.workers++; }
        terminate() { witness.retired++; return super.terminate(); }
        addEventListener(type, listener, ...args) {
          if (type !== 'message' || typeof listener !== 'function') return super.addEventListener(type, listener, ...args);
          const wrapped = (event) => {
            const message = event.data;
            if (witness.hold && message?.type === 'event' && message.name === 'playerEffect' && ['health', 'armour'].includes(message.payload?.kind)) {
              witness.held.push({ worker: this, event, listener, data: structuredClone(message) }); return;
            }
            return listener.call(this, event);
          };
          return super.addEventListener(type, wrapped, ...args);
        }
      };
    });
    const suffix = Date.now().toString().slice(-6); result.oldName = 'SessionA' + suffix; result.newName = 'SessionB' + suffix;
    await boot(owner, result.oldName, '/vcsetup'); await boot(observer, 'SessionO' + suffix, '/vcpeer');
    result.oldId = (await read(owner)).playerId;
    await command(owner, '/vcdriver ' + result.oldId); await wait(owner, () => window.__opensaMp.enterState().seated);
    await command(owner, '/pmtrace'); await key(owner, 'KeyW', 600); await key(owner, 'Space', 500);
    await command(owner, '/pmcheck before-reconnect');
    await command(owner, '/vitals 67 23'); await wait(owner, () => window.__opensaMp.vitals().health === 67 && window.__opensaMp.vitals().armour === 23);
    await command(owner, '/cam'); await wait(owner, () => window.__opensaCamera.snapshot().script);
    await sample('before-reconnect'); await screenshot(owner, '01-old-session-seated');
    await owner.evaluate(() => {
      const w = window.__sessionWitness;
      window.__opensaMp.mp.onSessionEnd(() => w.ends.push({ frames: w.frames, at: Date.now(), twin: window.__opensaMp.twin(), vitals: window.__opensaMp.vitals(), camera: window.__opensaCamera.snapshot().script }));
      w.hold = true;
    });
    await command(owner, '/vitals 42 77'); await wait(owner, () => window.__sessionWitness.held.length === 2);
    result.boundary = await owner.evaluate((name) => {
      const w = window.__sessionWitness; w.hold = false;
      const mp = window.__opensaMp.mp; const frames = w.frames;
      mp.disconnect();
      const cleared = { frames: w.frames, ends: w.ends.slice(), twin: window.__opensaMp.twin(), busy: window.__opensaMp.enterState().busy,
        vitals: window.__opensaMp.vitals(), camera: window.__opensaCamera.snapshot().script, targets: window.__opensaCombat.snapshot().targets,
        pending: window.__opensaMp.pendingStats(), playerPool: mp.playersOf().length, vehiclePool: mp.vehiclesOf().size };
      void mp.connect({ host: '127.0.0.1', port: 7777, name, classSelection: true });
      return { frames, cleared, afterConnect: mp.status(), framesAfterConnect: w.frames };
    }, result.newName); save();
    const boundary = result.boundary;
    assert.equal(boundary.frames, boundary.framesAfterConnect, 'Disconnect and reconnect share one task with no intervening render frame');
    assert.equal(boundary.cleared.ends.length, 1); assert.equal(boundary.cleared.twin, null); assert.equal(boundary.cleared.busy, false);
    assert.equal(boundary.cleared.vitals.health, 100); assert.equal(boundary.cleared.vitals.armour, 0); assert.equal(boundary.cleared.camera, false);
    assert.equal(boundary.cleared.targets.length, 0); assert.equal(boundary.cleared.pending.depth, 0); assert.equal(boundary.cleared.vehiclePool, 0);
    assert.equal(boundary.afterConnect.connection, 'connecting');
    await click(owner, 'SPAWN'); await wait(owner, () => window.__opensaMp.session().session === 'spawned');
    result.newId = (await read(owner)).playerId;
    await command(owner, '/vcsetup'); await wait(owner, () => window.__opensaMp.character().grounded);
    await command(owner, '/vitals 93 11'); await wait(owner, () => window.__opensaMp.vitals().health === 93 && window.__opensaMp.vitals().armour === 11);
    result.released = await owner.evaluate(() => {
      const w = window.__sessionWitness;
      const data = w.held.map((row) => row.data);
      for (const row of w.held.splice(0)) row.listener.call(row.worker, row.event);
      return { data, vitals: window.__opensaMp.vitals(), session: window.__opensaMp.session(), workers: w.workers, retired: w.retired };
    }); save();
    assert.deepEqual(result.released.data.map((m) => m.payload), [{ kind: 'health', health: 42 }, { kind: 'armour', armour: 77 }]);
    assert.equal(result.released.vitals.health, 93); assert.equal(result.released.vitals.armour, 11); assert.equal(result.released.workers, 2);
    await owner.waitForTimeout(700);
    await command(owner, '/vocheck after-old-delivery'); await sample('new-session-old-events-refused'); await screenshot(owner, '02-new-session'); await screenshot(observer, '03-observer-new-session');
    assert.ok(oracle().includes('tag=after-old-delivery state=1'), 'Native getter after stale delivery');
    const after = await read(owner); assert.equal(after.vitals.health, 93); assert.equal(after.vitals.armour, 11);
    assert.equal(after.camera.script, false); assert.equal(after.witness.ends.length, 1); assert.ok(after.witness.retired >= 1);
    await wait(observer, (id) => window.__opensaCombat.snapshot().targets.some((t) => t.playerId === id && t.zones.length > 0), result.newId);
    await command(owner, '/vcdriver ' + result.newId); await wait(owner, () => window.__opensaMp.enterState().seated && window.__opensaVehicleCombat.snapshot().local?.driver);
    await command(owner, '/pmtrace'); await command(owner, '/vccheck new-before-drive');
    const start = await read(owner);
    // Actual input and existing garage geometry validate the new session's physical authority.
    await owner.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    await owner.keyboard.down('KeyW');
    try { await wait(owner, () => window.__opensaVehicleCombat.snapshot().crashes.length > 0, null, 14000); }
    finally { await owner.keyboard.up('KeyW'); }
    await key(owner, 'Space', 600); await command(owner, '/pmcheck after-reconnect-driving'); await command(owner, '/vccheck new-after-drive');
    const driven = await sample('new-session-real-driving-collision'); await screenshot(owner, '04-reconnected-driving'); await screenshot(observer, '05-observer-reconnected-car');
    assert.ok(Math.hypot(...driven.owner.character.bodyPosition.map((v, i) => v - start.character.bodyPosition[i])) > 5);
    assert.ok(driven.owner.vehicleCombat.local.health < 1000 && driven.owner.vehicleCombat.local.health > 250);
    assert.equal(driven.owner.vitals.health, 93); assert.equal(driven.owner.vitals.armour, 11);
    const logs = oracle();
    assert.ok(logs.includes('[rpc] vitals ' + result.oldName + ' health=42.0 armour=77.0'), 'Delayed effects originate from real native commands');
    const hp = [...logs.matchAll(/\[vocheck\] player=(\d+) tag=after-old-delivery .*?health=([-\d.]+) armour=([-\d.]+)/g)].findLast((m) => +m[1] === result.newId);
    assert.ok(hp); assert.equal(+hp[2], 93); assert.equal(+hp[3], 11);
    assert.ok(new RegExp('\\[pmcheck\\] player=' + result.newId + ' tag=received-sync state=2 .*?keys=8 .*?updates=[1-9]').test(logs), 'Native driver receives new-session real W and200');
    const car = [...logs.matchAll(/\[vccheck\] player=(\d+) tag=new-after-drive .*?health=([-\d.]+)/g)].findLast((m) => +m[1] === result.newId);
    assert.ok(car && Math.abs(+car[2] - driven.owner.vehicleCombat.local.health) < 0.02, 'Native car getter confirms actual new-session collision health');
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner && observer) await sample('failure').catch(() => {});
    for (const [page, name] of [[owner, 'owner'], [observer, 'observer']]) if (page) await screenshot(page, 'failure-' + name).catch(() => {});
  } finally {
    clearTimeout(deadline);
    for (const page of [owner, observer]) if (page) {
      await page.keyboard.up('KeyW').catch(() => {}); await page.keyboard.up('Space').catch(() => {});
      await page.evaluate(() => { if (window.__opensaMp?.session().connection !== 'closed') window.__opensaMp.mp.disconnect(); }).catch(() => {});
    }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    try { oracle(); } catch (error) { result.oracleError = String(error); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
