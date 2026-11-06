/** Worker→main backpressure gate (session reliability, boundary 2): boot on
 * the local fixture, sample a delivery-lag baseline, block the MAIN thread for
 * 2 s with a real busy loop (the renderer cannot drain the port queue — real
 * backpressure), then assert the spike is measured and the queue DRAINS after
 * release with zero errors and owned teardown. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'backpressure', output }), { flag: 'wx' });
const sources = [
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/src/worker/protocol.ts',
  'samp-web/src/worker/delivery-lag.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'samp-web/scripts/verify-backpressure-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Bp' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
let browser, page, deadline;
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null;
    result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 128) result.console.shift(); save(); });
    const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
    const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
    const lag = () => page.evaluate(() => window.__opensaMp.mp.deliveryLag());

    await page.goto('http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.name); await click('Connect'); await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    // Let a few heartbeats arrive before the baseline.
    await page.waitForTimeout(2000);
    const baseline = await lag();
    result.baseline = baseline; save();
    assert.ok(baseline.samples >= 2, 'Heartbeat probes reach the client');
    assert.ok(baseline.lastMs !== null && baseline.lastMs < 250, 'Baseline delivery lag is heartbeat-fresh (< 1 cadence)');

    // Real backpressure: block the main thread for 2 s. Probes queue behind the
    // block; the worker keeps stamping. The window must record the spike.
    result.block = await page.evaluate(() => {
      const before = window.__opensaMp.mp.deliveryLag();
      const start = Date.now();
      while (Date.now() - start < 2000) { /* main-thread starvation */ }
      return { blockedMs: Date.now() - start, windowDuring: window.__opensaMp.mp.deliveryLag(), windowBefore: before };
    }); save();
    // Drain: probes queued behind the block arrive with big ages first, then fresh.
    await page.waitForTimeout(2500);
    const after = await lag();
    result.after = after; save();
    assert.ok(result.block.blockedMs >= 1950, 'The main thread was really blocked ~2 s');
    assert.ok(after.maxMs !== null && after.maxMs > 1500, 'The blocked window is VISIBLE in the delivery lag');
    assert.ok(after.lastMs < 250, 'The queue DRAINS: the newest probe is heartbeat-fresh again');
    assert.ok(after.samples >= baseline.samples, 'No samples lost from the retained window');

    const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png') }); result.screenshots.push(name); save(); };
    await screenshot('01-after-recovery');
    // The game is still healthy: sync state online, no errors.
    assert.equal(await page.evaluate(() => window.__opensaMp.session().connection), 'online');
    assert.equal(result.errors.length, 0);
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (page) { try { await page.screenshot({ path: path.join(output, 'failure.png') }); result.screenshots.push('failure'); } catch {} }
  } finally {
    clearTimeout(deadline);
    if (page) {
      await page.evaluate(() => { if (window.__opensaMp?.session().connection !== 'closed') window.__opensaMp.mp.disconnect(); }).catch(() => {});
    }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
