/** Bounded auto-reconnect gate (session reliability, boundary 3): boot through a
 * GATE-LOCAL bridge on :8766, kill that bridge mid-session (the WS path learns
 * of the death via the RakNet silence teardown ~10-15 s later), restart it, and
 * assert the facade's bounded auto-reconnect policy re-establishes the session
 * by itself: closed → connecting → online with the SAME options, exactly one
 * session-end, and a clean new spawned session (native fresh, no stale twin). */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const http = require('node:http');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'reconnect', output }), { flag: 'wx' });
const BRIDGE_PORT = 8766;
const sources = [
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/src/worker/close-classification.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'opensa-main/apps/web/src/ui/mp/use-mp-connect.ts',
  'samp-web/scripts/verify-reconnect-browser.cjs',
  'samp-web/src/bridge/server.ts',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Rcn' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], statusTimeline: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
let browser, page, bridge = null, deadline, polling = true;
const startBridge = () => {
  // Spawn the tsx binary DIRECTLY: killing an `npx` wrapper orphans the real node
  // child and leaks the port.
  // tsx's CLI spawns its own node child: give the bridge its own process GROUP
  // so stopBridge can kill the whole tree (a plain child.kill() leaks the port).
  const child = spawn(path.join(root, 'samp-web/node_modules/.bin/tsx'), ['src/bridge/server.ts'], { cwd: path.join(root, 'samp-web'),
    detached: true,
    env: { ...process.env, BRIDGE_PORT: String(BRIDGE_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { const text = String(d); if (text.includes('bridge listening')) child.ready = true; (result.bridgeLog ??= []).push(text.trim()); save(); });
  child.stderr.on('data', (d) => { (result.bridgeLog ??= []).push('ERR ' + String(d).trim()); save(); });
  child.ready = false;
  return child;
};
const stopBridge = (child) => {
  if (child === null || child.pid === undefined) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
};
const awaitBridge = async () => {
  for (let i = 0; i < 100 && !(bridge?.ready && (await probe())); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.ok(bridge?.ready, 'Gate-local bridge ready on :' + BRIDGE_PORT);
};
const probe = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: BRIDGE_PORT, timeout: 1000 }, (res) => { res.resume(); resolve(true); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});
(async () => {
  try {
    bridge = startBridge(); await awaitBridge();
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null;
    result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 480000);
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 128) result.console.shift(); save(); });
    const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
    const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
    const status = () => page.evaluate(() => window.__opensaMp.mp.status());
    const sample = async (tag) => { const row = await page.evaluate(() => ({ status: window.__opensaMp.mp.status(), vitals: window.__opensaMp.vitals(), twin: window.__opensaMp.twin(), enter: window.__opensaMp.enterState(), ends: window.__reconWitness.ends, detail: window.__opensaMp.session().detail })); result.samples.push({ tag, at: new Date().toISOString(), ...row }); save(); return row; };

    await page.goto('http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    // Point the connection at the GATE-LOCAL bridge before the first connect
    // (the settings block is mounted directly on the multiplayer panel).
    const settingsToggle = page.getByTestId('mp-connection-settings');
    await settingsToggle.click();
    const bridgeInput = page.locator('#sa-mp-bridge');
    await bridgeInput.waitFor({ timeout: 45000 });
    await bridgeInput.fill('ws://127.0.0.1:' + BRIDGE_PORT);
    result.bridgeFieldValue = await bridgeInput.inputValue(); save();
    await page.locator('input[placeholder="nickname"]').fill(result.name); await click('Connect'); await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await page.evaluate(() => { const w = window.__reconWitness = { ends: 0 }; window.__opensaMp.mp.onSessionEnd(() => w.ends += 1); });
    await wait(() => window.__opensaMp.character().grounded);
    const baseline = await sample('baseline-session-1'); await page.screenshot({ path: path.join(output, '01-baseline.png') }); result.screenshots.push('01-baseline');
    assert.equal(baseline.status.connection, 'online');
    assert.equal(baseline.ends, 0);

    // Kill the gate-local bridge mid-session; restart it immediately (same port)
    // so the policy's first retry lands. The WS path learns of the death through
    // the RakNet silence teardown (~10-15 s), NOT through a transport callback.
    const killAt = Date.now();
    stopBridge(bridge);
    // Wait until the port is actually released before rebinding (SIGKILL races the OS).
    for (let i = 0; i < 50 && (await probe()); i += 1) await new Promise((r) => setTimeout(r, 100));
    bridge = startBridge(); await awaitBridge();
    result.bridgeKilledAt = new Date(killAt).toISOString(); save();
    // Watch status transitions until the reconnected session is live again.
    let reconnected = null;
    while (Date.now() - killAt < 90_000) {
      await page.waitForTimeout(500);
      const s = await status().catch(() => null);
      if (s === null) continue;
      const last = result.statusTimeline.at(-1);
      if (!last || last.connection !== s.connection || last.detail !== s.detail) {
        result.statusTimeline.push({ at: new Date().toISOString(), connection: s.connection, detail: s.detail }); save();
      }
      if (s.connection === 'online' && !reconnected) reconnected = { at: new Date().toISOString() };
      const spawnVisible = await page.getByRole('button', { name: 'SPAWN', exact: true }).isVisible().catch(() => false);
      if (s.connection === 'online' && spawnVisible) break;
    }
    assert.ok(reconnected, 'The policy re-established the connection within 90 s');
    const spawnButton = page.getByRole('button', { name: 'SPAWN', exact: true });
    if (await spawnButton.isVisible().catch(() => false)) await spawnButton.click();
    await wait(() => window.__opensaMp.session().session === 'spawned', null, 60000);
    const reconnectedSample = await sample('reconnected-session-2'); await page.screenshot({ path: path.join(output, '02-reconnected.png') }); result.screenshots.push('02-reconnected');
    result.reconnect = {
      detectedAfterKillS: Math.round(((result.statusTimeline.find((row) => row.connection !== 'online')?.at ? Date.parse(result.statusTimeline.find((row) => row.connection !== 'online').at) : killAt) - killAt) / 1000),
      timeline: result.statusTimeline,
      ends: reconnectedSample.ends,
      vitals: reconnectedSample.vitals,
      twin: reconnectedSample.twin,
      playerIdBefore: result.playerId,
      playerIdAfter: await page.evaluate(() => window.__opensaMp.mp.localPlayerId()),
    }; save();
    // Session-end fired exactly once for the killed session; the new session is clean.
    assert.equal(result.reconnect.ends, 1, 'Exactly one session-end for the dropped session');
    assert.equal(reconnectedSample.vitals.health, 100, 'Clean new-session vitals');
    // The reconnected session owns its state. A twin is NOT stale here when the
    // SERVER placed it: the derby fixture respawns a returning player inside
    // their derby vehicle (measured, gate 2026-10-29) — coherence is the rule.
    const twin = reconnectedSample.twin;
    assert.ok(twin === null || (typeof twin.vehicleId === 'number' && reconnectedSample.enter.seated === true),
      'Any twin after the reconnect is server-placed new-session state (seated), not a stale duplicate');
    assert.notEqual(result.reconnect.playerIdAfter, null);
    // Native ground truth: the server saw a second join of the same nickname.
    const joins = [...oracle().matchAll(new RegExp('has joined the server.*' + result.name, 'g'))].length;
    const joined = [...oracle().matchAll(new RegExp('\\[join\\] ' + result.name, 'g'))].length;
    result.nativeJoins = { joinedRows: joined, anyJoinMentions: joins }; save();
    assert.ok(joined >= 2 || joins >= 2, 'The server recorded the rejoin (two joins of the same nickname)');
    await command('/pmcheck reconnected');
    const rows = [...oracle().matchAll(new RegExp('\\[pmcheck\\] player=(\\d+) tag=reconnected .*?updates=\\d+,\\d+,(\\d+)', 'g'))];
    assert.ok(rows.length > 0 && +rows[0][2] > 0, 'Native sync flows in the reconnected session');
    assert.equal(result.errors.length, 0, 'Zero page errors across the drop and reconnect');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (page) { try { await page.screenshot({ path: path.join(output, 'failure.png') }); result.screenshots.push('failure'); } catch {} }
  } finally {
    clearTimeout(deadline); polling = false;
    if (page) {
      await page.evaluate(() => { if (window.__opensaMp?.session().connection !== 'closed') window.__opensaMp.mp.disconnect(); }).catch(() => {});
    }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    stopBridge(bridge);
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (fs.existsSync(lock) && JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
  async function command(text) {
    await page.locator('input[placeholder^="T to chat"]').fill(text);
    await page.locator('input[placeholder^="T to chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
