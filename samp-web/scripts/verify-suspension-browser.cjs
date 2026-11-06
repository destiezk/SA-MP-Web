/** Long-suspension evidence gate (session reliability, boundary 1):
 * boot on the local fixture, really hide the tab for >5 min of wall clock under
 * ordinary Chrome throttling (no throttling-disabling flags), then record what
 * actually breaks — native received-sync coverage comes from the server oracle,
 * client liveness from syncLoopState()/status — and prove the recovery side:
 * clean survival with rearmed input, or a clean reconnect after a teardown. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const os = require('node:os');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'suspension', output }), { flag: 'wx' });
const HIDE_MS = 370_000; // >5 min: Chrome's intensive timer throttling threshold
const sources = [
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/src/worker/protocol.ts',
  'samp-web/src/worker/actor-coalescer.ts',
  'samp-web/src/worker/cached-input-neutralization.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/client/port-rate-loop.ts',
  'samp-web/src/raknet/client.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'opensa-main/apps/web/src/ui/input-availability.ts',
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-suspension-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Susp' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
const rowsWithTime = (logs) => logs.split('\n').flatMap((line) => {
  const m = line.match(/^\[([^\]]+)\].*\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=(\S+) car=(\S+) quat=(\S+) velocity=(\S+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/);
  if (!m) return [];
  return [{ utc: Date.parse(m[1]), playerId: +m[2], tag: m[3], state: +m[4], position: m[7].split(',').map(Number), keys: +m[12], upDown: +m[13], leftRight: +m[14], footUpdates: +m[17] }];
});
let ownedBrowser, browserControl, page, other, deadline, profile;
(async () => {
  try {
    // Owned browser attached over CDP with REAL throttling (the window-focus precedent):
    // Playwright's ordinary launch path forces synthetic focus, defeating the boundary.
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-suspension-'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    ownedBrowser = spawn(brave, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(portFile), 'Owned fresh browser must expose a local debugging endpoint');
    const port = +fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true, isLocal: true });
    browserControl = await browser.newBrowserCDPSession();
    const launch = execFileSync('ps', ['-p', String(ownedBrowser.pid), '-o', 'command='], { encoding: 'utf8' });
    result.launchCommand = launch.trim();
    for (const flag of ['--mute-audio', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']) {
      assert.ok(!launch.includes(flag), 'Normal throttling required: ' + flag);
    }
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 1_500_000);
    const context = browser.contexts()[0];
    page = context.pages()[0] || await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ type: m.type(), text: m.text().slice(0, 400) }); if (result.console.length > 128) result.console.shift(); save(); });
    await page.addInitScript(() => {
      const witness = window.__suspWitness = { frames: 0, events: [] };
      const frame = () => { witness.frames++; requestAnimationFrame(frame); }; requestAnimationFrame(frame);
      const record = (type) => witness.events.push({ type, hidden: document.hidden, focused: document.hasFocus(), frames: witness.frames, utc: Date.now() });
      for (const event of ['blur', 'focus']) window.addEventListener(event, () => record(event));
      document.addEventListener('visibilitychange', () => record('visibilitychange'));
    });
    const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
    const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
    const command = async (text) => { await page.locator('input[placeholder^="T to chat"]').fill(text); await page.locator('input[placeholder^="T to chat"]').press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(200); };
    const sample = async (tag) => {
      const row = await page.evaluate(async () => ({
        hidden: document.hidden, focused: document.hasFocus(), frames: window.__suspWitness.frames,
        syncLoop: await window.__opensaMp.mp.syncLoopState(), session: window.__opensaMp.session(),
        vitals: window.__opensaMp.vitals(), twin: window.__opensaMp.twin(), inputAvailable: window.__opensaMp.inputAvailable(),
      }));
      result.samples.push({ tag, at: new Date().toISOString(), ...row }); save(); return row;
    };
    const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png') }); result.screenshots.push(name); save(); };

    await page.goto('http://localhost:5173'); await page.bringToFront(); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.name); await click('Connect'); await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await page.evaluate(() => { const w = window.__suspWitness; window.__opensaMp.mp.onSessionEnd(() => w.ends = (w.ends ?? 0) + 1); });
    await wait(() => window.__opensaMp.character().grounded);
    await command('/pmtrace'); await command('/pmcheck pre-hide');
    const baseline = await sample('baseline-visible'); await screenshot('01-baseline');
    assert.equal(baseline.session.session, 'spawned');
    assert.equal(baseline.syncLoop.running, true, 'Sync loop alive before the hide');

    // Real hide via a second about:blank tab sharing the window.
    const otherEvent = context.waitForEvent('page');
    await browserControl.send('Target.createTarget', { url: 'about:blank', newWindow: false });
    other = await otherEvent;
    const hiddenStart = Date.now();
    await other.bringToFront();
    await wait(() => document.hidden && !document.hasFocus(), null, 10000);
    result.hideStart = new Date(hiddenStart).toISOString(); save();
    // Two mid-hide samples only: CDP evaluates must not keep the page artificially awake.
    await page.waitForTimeout(180_000); const mid = await sample('mid-hide-3min');
    await page.waitForTimeout(150_000); const late = await sample('late-hide-5.5min');
    await page.waitForTimeout(HIDE_MS - 330_000);
    const hiddenEnd = Date.now();
    await page.bringToFront();
    await wait(() => !document.hidden && document.hasFocus());
    const returned = await sample('focus-return'); await screenshot('02-focus-return');
    await command('/pmcheck post-hide'); await page.waitForTimeout(1200);
    await command('/pmcheck post-hide-settled');
    const logs = oracle();
    const rows = rowsWithTime(logs).filter((row) => row.playerId === result.playerId);
    const inWindow = rows.filter((row) => row.tag === 'received-sync' && row.utc >= hiddenStart + 1000 && row.utc <= hiddenEnd - 500);
    const marker = (tag) => rows.findLast((row) => row.tag === tag);
    const preHide = marker('pre-hide'); const postHide = marker('post-hide'); const rearmRow = marker('rearm');
    // The per-sync received-sync trace is CAPPED (~25 rows) and the updates counters SATURATE at
    // 250: both are lower-bound oracles only. Cap-free facts: marker rows always print, and
    // server-visible position movement.
    const footDelta = preHide && postHide ? postHide.footUpdates - preHide.footUpdates : null;
    const buckets = [];
    for (let t = hiddenStart; t < hiddenEnd; t += 60_000) {
      buckets.push({ from: new Date(t).toISOString(), count: inWindow.filter((row) => row.utc >= t && row.utc < t + 60_000).length });
    }
    const lastSync = inWindow.at(-1)?.utc ?? null;
    const partLine = logs.split('\n').findLast((line) => line.includes('[part] ' + result.name));
    result.suspension = {
      hideSeconds: Math.round((hiddenEnd - hiddenStart) / 1000),
      survived: returned.session.session === 'spawned' && returned.session.connection !== 'closed',
      statusAfterReturn: returned.session,
      syncLoopAtReturn: returned.syncLoop,
      tracedInWindowRows: inWindow.length,
      tracedMinuteBuckets: buckets,
      traceCapped: inWindow.length >= 20,
      footUpdates: { pre: preHide?.footUpdates ?? null, post: postHide?.footUpdates ?? null, deltaDuringHide: footDelta, saturatedAt250: postHide?.footUpdates === 250 },
      idleCadenceLowerBoundHz: footDelta === null ? null : Math.round((footDelta / ((hiddenEnd - hiddenStart) / 1000)) * 1000) / 1000,
      lastTracedSyncIntoHideS: lastSync === null ? null : Math.round((lastSync - hiddenStart) / 1000),
      serverPartLine: partLine ?? null,
      midHide: { hidden: mid.hidden, loopRunning: mid.syncLoop.running, ticks: mid.syncLoop.ticks, inputAvailable: mid.inputAvailable, frames: mid.frames },
      lateHide: { hidden: late.hidden, loopRunning: late.syncLoop.running, ticks: late.syncLoop.ticks, inputAvailable: late.inputAvailable, frames: late.frames },
      framesFrozenWhileHidden: late.frames === mid.frames,
      sessionEnds: await page.evaluate(() => window.__suspWitness.ends ?? 0),
      errorsSoFar: result.errors.length,
    }; save();

    // Invariants that must hold in EITHER outcome.
    assert.ok(result.suspension.hideSeconds >= 360, 'The tab really hid past the 5-minute throttling threshold');
    assert.equal(mid.hidden, true); assert.equal(late.hidden, true);
    assert.equal(mid.inputAvailable, false, 'Worker input boundary held at 3 min hidden');
    assert.equal(late.inputAvailable, false, 'Worker input boundary held at 5.5 min hidden');
    assert.ok(returned.inputAvailable, 'Input re-arms on focus return');
    result.framesFrozenWhileHidden = late.frames === mid.frames; save();

    if (result.suspension.survived) {
      assert.ok(rows.some((row) => row.tag === 'post-hide'), 'Native post-hide marker received');
      const windowRows = inWindow.filter((row) => row.utc <= hiddenEnd - 30_000);
      assert.ok(windowRows.every((row) => row.keys === 0 && row.upDown === 0 && row.leftRight === 0), 'Hidden-intent neutrality holds across a long suspension');
      assert.ok(footDelta !== null && footDelta > 0, 'The server kept receiving foot sync during the hide (cap-free counter)');
      // Real input rearms after the long return, server-visibly: the rearm MARKER row carries the
      // forward intent (ud=-128) and the authoritative position actually moved (the traced
      // received-sync rows are capped, so the marker row is the oracle here).
      await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
      const before = postHide.position;
      await page.keyboard.down('KeyW'); await page.waitForTimeout(900); await page.keyboard.up('KeyW');
      await command('/pmcheck rearm');
      const rearmRow = rowsWithTime(oracle()).findLast((row) => row.playerId === result.playerId && row.tag === 'rearm');
      assert.ok(rearmRow, 'Native rearm marker received');
      const moved = Math.hypot(...rearmRow.position.map((v, i) => v - before[i]));
      result.rearmDistanceM = moved; save();
      assert.ok(rearmRow.upDown === -128 || moved > 0.5, 'Native controls rearm after the long return (forward intent or real movement server-side)');
    } else {
      // The suspension killed the session: prove the recorded failure mode and a clean reconnect.
      assert.ok(partLine, 'The server recorded the teardown (part line)');
      assert.ok(returned.session.connection === 'closed', 'The client reports the dead session honestly');
      const reconnectName = result.name + 'b';
      await page.evaluate((name) => { void window.__opensaMp.mp.connect({ host: '127.0.0.1', port: 7777, name, classSelection: true }); }, reconnectName);
      await click('SPAWN');
      await wait(() => window.__opensaMp.session().session === 'spawned', null, 60000);
      const reconnected = await sample('reconnected');
      assert.equal(reconnected.vitals.health, 100, 'Clean new-session vitals');
      assert.equal(reconnected.twin, null, 'No stale twin across the death reconnect');
      assert.equal(await page.evaluate(() => window.__suspWitness.ends ?? 0), 1, 'Exactly one session-end callback for the death');
      await command('/pmtrace');
      await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
      await page.keyboard.down('KeyW'); await page.waitForTimeout(700); await page.keyboard.up('KeyW');
      const reconnectedRows = rowsWithTime(oracle()).filter((row) => row.tag === 'received-sync' && row.utc >= hiddenEnd);
      assert.ok(reconnectedRows.length > 0, 'Native sync flows again in the reconnected session');
      await screenshot('03-reconnected');
    }
    assert.equal(result.errors.length, 0, 'Zero page errors across the whole suspension cycle');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (page) { try { await page.bringToFront(); await page.screenshot({ path: path.join(output, 'failure.png') }); result.screenshots.push('failure'); } catch {} }
  } finally {
    clearTimeout(deadline);
    if (page) {
      await page.keyboard.up('KeyW').catch(() => {});
      await page.evaluate(() => { if (window.__opensaMp?.session().connection !== 'closed') window.__opensaMp.mp.disconnect(); }).catch(() => {});
    }
    await browserControl?.send('Browser.close').catch(() => {});
    ownedBrowser?.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    result.profileRemoved = profile ? !fs.existsSync(profile) : null;
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
