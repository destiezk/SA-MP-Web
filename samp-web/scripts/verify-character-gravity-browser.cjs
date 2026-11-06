/** PREPARED ONLY: one real browser, ordinary native gravity/position commands and physical observations.
 * No direct game setters, synthetic physics, fixture edits, automatic services or browser run in preparation.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { assertOfflineJump, assertCeiling, assertGravityWitness, assertMomentumTransition, assertNative, assertScriptFrozen, assertSupported, assertTrajectory, nativeRows } = require('./verify-character-gravity-predicates.cjs');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-character-gravity-browser.cjs');
  console.log('PREPARED, NOT RUN. Requires integrated __opensaMp.gravity():{wire,accelerationZ}, ordinary local stack and compiled future /gproof <value> + /gproofcheck <tag>.');
  console.log('Reuses existing /fallproof 0|2|20|40 /fallproofclear /freeze /unfreeze /erint5 /erint0. No server start/restart/build or fixture edit.');
  console.log('One actual foreground browser; low/zero/inverted/default trajectories, midair RPC continuity, existing RPC15 freeze, real floor/ceiling and nondefault disconnect reset.');
  console.log('Explicit relative9.81 tuning, not native absolute20m/s²/world-vehicle parity. No hidden/process-suspension claim. Loopback only, bounded300s.');
  console.log('Overrides OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use --help');
const root = path.resolve(__dirname, '../..');
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Loopback HTTP(S) proof only');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/character-gravity-browser');
fs.mkdirSync(output, { recursive: true });
function sourceHashes() {
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  }
  for (const dir of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(dir);
  files.push(...['verify-character-gravity-browser.cjs', 'verify-character-gravity-predicates.cjs', 'verify-character-gravity-browser.test.cjs'].map((name) => 'samp-web/scripts/' + name),
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const result = { startedAt: new Date().toISOString(), nickname: 'grav' + Date.now().toString().slice(-7),
  scope: 'Character-only relative gravity tuning preserving default9.81; real native RPC146/getters/207, actual physics and unchanged RPC15 script-freeze ownership. No literal native20m/s²/world-vehicle/hidden/full-parity claim.',
  sourceHashesBefore: sourceHashes(), commands: [], samples: [], traces: [], transitions: [], native: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => {
  const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text;
};
/** Runs in-page; diagnostics only. Captures physical and wire values in one synchronous task. */
function readSnapshot() {
  const mp = window.__opensaMp;
  const character = mp.character();
  return { atMs: performance.now(), simulationSeconds: mp.waterClock().seconds, atUtc: Date.now(), character, wire: mp.localWire(), session: mp.session(),
    enter: mp.enterState(), twin: mp.twin(), destination: mp.destination(), gravity: mp.gravity(),
    receivedGravity: window.__gravityProof.latestGravity, events: window.__gravityProof.events,
    controlsEnabled: window.__opensaCombat.snapshot().controlsEnabled, vitals: mp.vitals(),
    interior: mp.mp.interior(), input: { available: mp.inputAvailable(), hidden: document.hidden, focused: document.hasFocus() },
    floor: mp.raycast(character.bodyPosition, [0, 0, -1], 100), ceiling: mp.raycast(character.bodyPosition, [0, 0, 1], 8) };
}
(async () => {
  let browser, page, deadline, connected = false;
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  const command = async (text, delay = 100) => {
    await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: Date.now() }); save(); if (delay) await page.waitForTimeout(delay);
  };
  const focus = async () => {
    await page.bringToFront(); await wait(() => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const sample = async (tag) => { const row = { tag, ...await page.evaluate(readSnapshot) }; result.samples.push(row); save(); return row; };
  const screenshot = async (tag) => { const name = tag + '.png'; await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  const trace = async (tag, milliseconds = 1000) => {
    const rows = [], started = Date.now();
    do { rows.push(await page.evaluate(readSnapshot)); await page.waitForTimeout(25); } while (Date.now() - started < milliseconds);
    rows.push(await page.evaluate(readSnapshot));
    result.traces.push({ tag, rows }); save(); return rows;
  };
  const gravity = async (value) => {
    await command('/gproof ' + value, 0);
    await wait((expected) => Math.abs((window.__gravityProof.latestGravity ?? Infinity) - expected) < 1e-7 &&
      Math.abs((window.__opensaMp.gravity()?.wire ?? Infinity) - expected) < 1e-7, value);
  };
  const position = async (height) => {
    const priorGeneration = await page.evaluate(() => window.__opensaMp.destination().generation);
    await command('/fallproof ' + height, 0);
    const target = 13.796982 + height;
    await wait(({ target, priorGeneration }) => {
      const c = window.__opensaMp.character(), placement = window.__opensaMp.destination();
      return placement.generation > priorGeneration && ['idle', 'ready'].includes(placement.state) && Math.abs(c.bodyPosition[0] - 2536) < .1 && Math.abs(c.bodyPosition[1] + 1692) < .1 && Math.abs(c.bodyPosition[2] - target) < 1;
    }, { target, priorGeneration });
    await focus();
  };
  const check = async (tag, wire, controllable = true, interior = 0) => {
    const before = await sample(tag + '-native-before'); await command('/gproofcheck ' + tag, 120);
    const after = await sample(tag + '-native-after');
    const row = nativeRows(oracle()).filter((row) => row.playerId === result.playerId && row.tag === tag).pop();
    assertNative(row, { playerId: result.playerId, wire, before, after, controllable, interior });
    result.native.push({ tag, before, after, row }); save(); return row;
  };
  try {
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close().catch(() => {}); }, 300000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage();
    page.on('pageerror', (error) => result.errors.push(error.stack || error.message));
    await page.goto(url.href); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot, null, 180000);
    await page.evaluate(() => {
      if (typeof window.__opensaMp.gravity !== 'function') throw new Error('Prepared gravity stage diagnostic not integrated');
      window.__gravityProof = { latestGravity: null, events: [] };
      window.__gravityProof.detach = window.__opensaMp.mp.onWorldState((event) => {
        if (event.kind !== 'gravity') return;
        window.__gravityProof.latestGravity = event.gravity;
        const c = window.__opensaMp.character();
        window.__gravityProof.events.push({ ...event, atMs: performance.now(), simulationSeconds: window.__opensaMp.waterClock().seconds, position: c.bodyPosition, velocity: c.bodyVelocity });
        if (window.__gravityProof.events.length > 64) window.__gravityProof.events.shift();
      });
      document.querySelector('button[aria-label="Dismiss"]')?.click();
    });
    await page.locator('input[placeholder="nickname"]').fill(result.nickname); await click('Connect'); connected = true; await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned' && window.__gravityProof.latestGravity !== null);
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await command('/camoff'); await command('/unfreeze');

    for (const [name, wire] of [['default', .008], ['low', .004], ['zero', 0], ['inverted', -.004]]) {
      await gravity(wire); await position(20);
      const rows = await trace(name + '-actual-airborne', 1000);
      const verdict = assertTrajectory(rows, { wire }); result.traces.at(-1).verdict = verdict;
      await check(name, wire); await screenshot(name + '-native-gravity');
    }
    // One continuous trace spans real RPC receipts. No placement/velocity setter occurs between changes.
    await gravity(.008); await position(40);
    const start = (await sample('midair-start')).atMs;
    const tracing = trace('continuous-midair-rpc', 2300);
    await page.waitForTimeout(700); await gravity(0);
    await page.waitForTimeout(700); await gravity(-.004);
    const moving = await tracing;
    assert.ok(moving.every((row) => row.destination.generation === moving[0].destination.generation && ['idle', 'ready'].includes(row.destination.state)),
      'Gravity-only midair changes cannot replace or suspend destination ownership');
    const receipts = moving.at(-1).events.filter((event) => event.atMs >= start && [0, -.004].some((g) => Math.abs(event.gravity - g) < 1e-7));
    assert.equal(receipts.length, 2, 'Two independently observed gravity RPC transitions');
    for (const event of receipts) {
      const before = moving.filter((row) => row.atMs < event.atMs).at(-1), after = moving.find((row) => row.atMs > event.atMs);
      assert.ok(before && after); assertMomentumTransition(before, event, after, event.gravity);
      result.transitions.push({ event, before, after });
    }
    for (const wire of [.008, 0, -.004]) {
      const rows = moving.filter((row) => row.receivedGravity !== null && Math.abs(row.receivedGravity - wire) < 1e-7);
      const verdict = assertTrajectory(rows, { wire, minimumMs: 500 }); result.transitions.push({ wire, verdict });
    }
    await check('midair-final', -.004);

    // RPC15 retains its existing full physical freeze; this is distinct from visibility/input availability.
    await gravity(.008); await position(20); await command('/freeze');
    await wait(() => !window.__opensaCombat.snapshot().controlsEnabled);
    await gravity(.004); await focus(); await page.keyboard.down('KeyW');
    const frozen = await trace('rpc15-existing-physical-owner', 650); assertScriptFrozen(frozen, .004);
    await check('rpc15-frozen', .004, false); await page.keyboard.up('KeyW');
    await command('/unfreeze'); await focus();
    const resumed = await trace('rpc15-resumed-current-gravity', 700); assertTrajectory(resumed, { wire: .004 });

    await gravity(.008); await position(2);
    await wait(() => window.__opensaMp.character().grounded);
    const supported = await sample('real-exterior-floor'); result.floor = assertSupported(supported);
    await check('floor-default', .008); await screenshot('real-floor-default');

    await command('/erint5'); await focus();
    await wait(() => {
      const mp = window.__opensaMp, c = mp.character();
      if (mp.mp.interior() !== 5 || !c.grounded || !['idle', 'ready'].includes(mp.destination().state) || Math.abs(c.bodyVelocity[2]) > .02) return false;
      const floor = mp.raycast(c.bodyPosition, [0, 0, -1], 100);
      if (!floor) return false;
      const gap = c.bodyPosition[2] - floor.point[2] - c.halfExtents[2];
      return gap >= -.005 && gap <= .06;
    }, null, 45000);
    const interior = await sample('native-interior-real-ceiling-before'); assertSupported(interior);
    assert.ok(interior.ceiling && interior.ceiling.toi > interior.character.halfExtents[2] + .2 && interior.ceiling.toi <= 5,
      'Existing native interior must expose a real bounded ceiling; retain diagnostic instead of inventing one');
    await gravity(-.004); await focus();
    const ceiling = await trace('inverted-real-interior-ceiling', 2200);
    for (const row of ceiling) assertGravityWitness(row, -.004);
    result.ceiling = assertCeiling(ceiling, interior.ceiling);
    await check('real-ceiling', -.004, true, 5); await screenshot('real-native-ceiling');
    await gravity(.008); await command('/erint0'); await position(0); await wait(() => window.__opensaMp.character().grounded);
    await check('restored-default', .008);

    // Disconnect from a real nondefault value, then use ordinary offline jumping to measure restored baseline.
    await gravity(0); await position(20); const disconnectedFrom = await sample('zero-before-disconnect'); assertGravityWitness(disconnectedFrom, 0);
    await click('Disconnect'); connected = false;
    await wait(() => window.__opensaMp.session().connection === 'closed' && window.__opensaMp.gravity().wire === null);
    await wait(() => window.__opensaMp.character().grounded, null, 20000); await focus();
    await page.keyboard.down('Space'); await page.waitForTimeout(80); await page.keyboard.up('Space');
    const offline = await trace('ordinary-offline-default-jump', 850);
    await wait(() => window.__opensaMp.character().grounded && Math.abs(window.__opensaMp.character().bodyVelocity[2]) <= .02);
    const landed = await sample('offline-default-landing-settled');
    result.offlineJump = assertOfflineJump(offline, landed); await screenshot('offline-default-restored');
    const logs = oracle(); assert.ok(logs.includes('[part] ' + result.nickname + ' has left the server'), 'Independent native disconnect marker required');
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.completed = false; result.failure = error.stack || String(error); process.exitCode = 1;
    if (page) { await sample('failure').catch(() => {}); await screenshot('failure').catch(() => {}); }
  } finally {
    if (page) {
      await page.keyboard.up('KeyW').catch(() => {}); await page.keyboard.up('Space').catch(() => {});
      if (connected) {
        for (const text of ['/unfreeze', '/gproof 0.008', '/erint0', '/fallproof 0', '/fallproofclear']) await command(text, 80).catch(() => {});
        await click('Disconnect').catch(() => {});
      }
      await page.evaluate(() => window.__gravityProof?.detach?.()).catch(() => {});
    }
    try { result.sourceHashesAfter = sourceHashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore); }
    catch (error) { result.completed = false; result.integrityFailure = String(error); process.exitCode = 1; }
    if (deadline) clearTimeout(deadline);
    if (browser) {
      try { await browser.close(); result.browserControlClosed = !browser.isConnected(); }
      catch (error) { result.completed = false; result.browserCleanupFailure = String(error); process.exitCode = 1; }
    }
    try { oracle(); } catch (error) { result.completed = false; result.oracleFailure = String(error); process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
  }
})().catch((error) => { result.completed = false; result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1; });
