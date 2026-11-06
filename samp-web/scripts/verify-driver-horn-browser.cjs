/** Prepared native driver horn-intent proof. No sound/siren claim, no automatic server/fixture changes. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { nativeRows } = require('./verify-passenger-driveby-predicates.cjs');
const { assertInput, nativeParams } = require('./verify-vehicle-lights-browser.cjs');
const { assertCallbackFixture, assertCallbackEdges, assertHiddenWitness, assertNativeIntent, assertNeutralCallbacks, callbacks, phaseLog, phaseRows } = require('./verify-driver-horn-predicates.cjs');
const root = path.resolve(__dirname, '../..');
function hashes() {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const name of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(name);
  files.push('samp-web/scripts/verify-driver-horn-browser.cjs', 'samp-web/scripts/verify-driver-horn-predicates.cjs',
    'samp-web/scripts/verify-passenger-driveby-predicates.cjs', 'samp-web/scripts/verify-vehicle-lights-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
async function main(args) {
  assert.ok(args.every((arg) => ['--packet-only', '--visibility'].includes(arg)), 'Use --help');
  const packetOnly = args.includes('--packet-only'), visibility = args.includes('--visibility');
  const fixture = fs.readFileSync(path.join(root, 'omp-server/gamemodes/derby.pwn'), 'utf8');
  assertCallbackFixture(fixture, packetOnly);
  const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Native horn fixture proof is loopback-only');
  const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/driver-horn-browser');
  fs.mkdirSync(output, { recursive: true });
  const result = { startedAt: new Date().toISOString(), packetOnly, visibilityRequested: visibility, sourceHashesBefore: hashes(),
    scope: 'One actual player, sequential native driver200/passenger211/foot207. Real H/CapsLock, exact masks, engine0, chat, RPC15 held-release; optional actual hidden tab. No sound/siren or vehicle-motion parity.',
    commands: [], samples: [], phases: [], screenshots: [], errors: [], callbackAcceptance: 'pending', keyReceptionPassed: false };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2)); save();
  const oracle = () => {
    const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
  };
  let browser, browserControl, owned, profile, timer, page;
  const held = new Set();
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
  const read = () => page.evaluate(() => ({ twin: window.__opensaMp.twin(), enter: window.__opensaMp.enterState(),
    character: window.__opensaMp.character(), session: window.__opensaMp.session(), seating: window.__opensaMp.localSeating(),
    pool: [...window.__opensaMp.mp.vehiclesOf().values()], vehicles: window.__opensaVehicles.snapshot(),
    inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, focused: document.hasFocus(),
    activeElement: document.activeElement?.tagName, ...window.__hornWitness }));
  const sample = async (tag) => { const row = { tag, utc: Date.now(), ...(await read()) }; result.samples.push(row); save(); return row; };
  const command = async (text) => {
    const chat = page.locator('input[placeholder^="chat"]'); await chat.fill(text); await chat.press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(180);
  };
  const focus = async () => {
    await page.bringToFront(); await wait(() => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur()); assertInput({ ...(await read()), hasFocus: await page.evaluate(() => document.hasFocus()) });
  };
  const down = async (keys, editable = false) => {
    if (!editable) await focus();
    for (const key of keys) { await page.keyboard.down(key); held.add(key); }
  };
  const release = async () => {
    // Deliberately preserve chat focus: capture-phase keyup must release an earlier game-owned hold.
    for (const key of [...held].reverse()) { await page.keyboard.up(key); held.delete(key); }
    await page.waitForTimeout(200);
  };
  const expected = (role, keys, leftRight = 0) => ({ playerId: result.playerId, vehicleId: result.vehicleId, role, keys, leftRight, upDown: 0 });
  const observe = async (tag, intent, action = async () => {}, options = {}) => {
    await command('/pmtrace'); await command('/pmcheck horn-arm-' + tag);
    await action(); await page.waitForTimeout(350); await command('/pmcheck horn-start-' + tag);
    await page.waitForTimeout(850); await sample(tag); await command('/pmcheck horn-end-' + tag);
    const observedLogs = oracle();
    const native = phaseRows(observedLogs, result.playerId, tag);
    assertNativeIntent([...native.rows, native.end], intent);
    const phase = { tag, intent, ...native };
    if (!packetOnly && !(intent.keys & 2)) phase.neutralCallbacks = assertNeutralCallbacks(
      phaseLog(observedLogs, result.playerId, tag, 'end'),
      { playerId: result.playerId, allowRelease: intent.role !== 'driver' },
    );
    result.phases.push(phase); save();
    if (options.release !== false) {
      const beforeRelease = await sample(tag + '-keyup-target');
      await release(); await command('/pmcheck horn-released-' + tag);
      const logs = oracle(), body = phaseLog(logs, result.playerId, tag);
      const released = nativeRows(logs).filter((row) => row.playerId === result.playerId && row.tag === 'horn-released-' + tag);
      assert.equal(released.length, 1); assertNativeIntent(released, { ...intent, keys: 0, leftRight: 0, upDown: 0 });
      phase.releaseTarget = beforeRelease.activeElement;
      phase.callbackEdges = callbacks(body).filter((row) => row.playerId === result.playerId && ((row.keys ^ row.oldKeys) & 2));
      if (!packetOnly) {
        if (options.callback) phase.callbackEdges = assertCallbackEdges(body, intent);
        else assertNeutralCallbacks(body, { playerId: result.playerId, allowRelease: intent.role !== 'driver' });
      }
      save();
    }
    return phase;
  };
  try {
    const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-driver-horn-'));
    const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
    // Existing window-focus verifier's source-proven noDefaults path; ordinary launch forces focus emulation.
    const launchArgs = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
      '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
    owned = spawn(executable, launchArgs, { stdio: 'ignore' });
    result.ownedBrowserPid = owned.pid; save();
    owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
    browserControl = await browser.newBrowserCDPSession();
    result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim();
    for (const flag of ['--mute-audio', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'])
      assert.ok(!result.launchCommand.includes(flag), 'Normal throttling required');
    const context = browser.contexts()[0]; assert.ok(context, 'Use actual existing default context');
    page = context.pages()[0] || await context.newPage(); await page.setViewportSize({ width: 1280, height: 800 });
    timer = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 300000);
    await page.addInitScript(() => {
      window.__hornWitness = { events: [], publications: [], keyEvents: [], frames: 0 };
      const record = (event) => window.__hornWitness.events.push({ type: event.type, trusted: event.isTrusted, utc: Date.now(),
        hidden: document.hidden, focused: document.hasFocus(), frames: window.__hornWitness.frames, target: event.target === window ? 'window' : event.target?.tagName });
      for (const type of ['focus', 'blur']) window.addEventListener(type, record);
      document.addEventListener('visibilitychange', record);
      for (const type of ['keydown', 'keyup']) window.addEventListener(type, (event) => {
        if (['KeyH', 'CapsLock'].includes(event.code)) window.__hornWitness.keyEvents.push({ type, code: event.code,
          repeat: event.repeat, trusted: event.isTrusted, target: event.target?.tagName, utc: Date.now() });
      }, true);
      const tick = () => { window.__hornWitness.frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(message, ...args) {
        if (['vehicleState', 'passengerState', 'localState', 'unoccupiedState', 'inputAvailability'].includes(message?.type)) {
          window.__hornWitness.publications.push({ utc: Date.now(), ...structuredClone(message) });
          if (window.__hornWitness.publications.length > 2500) window.__hornWitness.publications.shift();
        }
        return original.call(this, message, ...args);
      };
    });
    page.on('pageerror', (error) => { result.errors.push({ message: error.message, stack: error.stack }); save(); });
    page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram/i.test(message.text())) { result.errors.push({ message: message.text() }); save(); } });
    const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
    await page.goto(url.href); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.vitals && !!window.__opensaVehicles, null, 180000);
    const dismiss = page.locator('button[aria-label="Dismiss"]'); if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
    await page.locator('input[placeholder="nickname"]').fill('hornproof' + String(Date.now()).slice(-6)); await click('Connect'); await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await command('/vcsetup'); await command('/vcdriver ' + result.playerId);
    await wait(() => window.__opensaMp.twin()?.passenger === false && window.__opensaMp.enterState().seated);
    result.vehicleId = (await read()).twin.vehicleId; save();
    await observe('H', expected('driver', 2), () => down(['KeyH']), { callback: true });
    await observe('CapsLock', expected('driver', 2), () => down(['CapsLock']), { callback: true });
    await observe('W-A-Space-H', expected('driver', 138, -128), () => down(['KeyW', 'KeyA', 'Space', 'KeyH']), { callback: true });
    await observe('S-H', expected('driver', 34), () => down(['KeyS', 'KeyH']), { callback: true });
    await command('/vpengine 0'); await command('/vpcheck horn-engine-off');
    const engineOff = nativeParams(oracle(), result.playerId, 'horn-engine-off');
    assert.equal(engineOff.vehicleId, result.vehicleId); assert.equal(engineOff.engine, 0); result.engineOff = engineOff;
    await wait((id) => window.__opensaMp.mp.vehiclesOf().get(id)?.Params?.engine === 0, result.vehicleId);
    await observe('engine0-W-H', expected('driver', 10), () => down(['KeyW', 'KeyH']), { callback: true });
    // New horn keydowns consumed by editable chat must never activate gameplay, even after child blur.
    await observe('chat-new-H', expected('driver', 0), async () => {
      await page.locator('input[placeholder^="chat"]').focus(); await down(['KeyH'], true);
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT');
    }, { release: false });
    await observe('chat-held-return', expected('driver', 0), async () => { await focus(); await page.keyboard.down('KeyH'); });
    await observe('fresh-H-after-chat', expected('driver', 2), () => down(['KeyH']), { callback: true });
    await observe('frozen-H', expected('driver', 0), async () => { await command('/dcfreezehold'); await down(['KeyH']); }, { release: false });
    const freeze = [...oracle().matchAll(/\[dcfreezehold\] player=(\d+) generation=(\d+) delay=2000/g)].filter((m) => +m[1] === result.playerId).pop();
    assert.ok(freeze, 'Native timer freeze marker required');
    for (let attempt = 0; attempt < 40 && !oracle().includes(`[dcunfreezehold] player=${result.playerId} generation=${freeze[2]}`); attempt++) await page.waitForTimeout(100);
    assert.ok(oracle().includes(`[dcunfreezehold] player=${result.playerId} generation=${freeze[2]}`), 'Native RPC15 timer must reenable controls');
    await observe('unfreeze-still-held-H', expected('driver', 0), () => down(['KeyH']));
    await observe('fresh-H-after-freeze', expected('driver', 2), () => down(['KeyH']), { callback: true });
    if (visibility) {
      const gameTarget = (await (await context.newCDPSession(page)).send('Target.getTargetInfo')).targetInfo;
      const otherEvent = context.waitForEvent('page');
      const otherTarget = await browserControl.send('Target.createTarget', { url: 'about:blank', newWindow: false });
      const other = await otherEvent;
      const gameWindow = await browserControl.send('Browser.getWindowForTarget', { targetId: gameTarget.targetId });
      const otherWindow = await browserControl.send('Browser.getWindowForTarget', { targetId: otherTarget.targetId });
      assert.equal(gameWindow.windowId, otherWindow.windowId, 'Actual same-window tab required');
      await observe('before-hidden-H', expected('driver', 2), () => down(['KeyH']), { release: false });
      await other.bringToFront(); await wait(() => document.hidden && !document.hasFocus(), null, 10000);
      await page.waitForTimeout(500); const beforeCount = nativeRows(oracle()).filter((row) => row.playerId === result.playerId).length;
      await page.waitForTimeout(2500); const hidden = await sample('actual-hidden-H');
      const boundary = assertHiddenWitness(hidden);
      const actual = nativeRows(oracle()).filter((row) => row.playerId === result.playerId).slice(beforeCount).filter((row) => row.tag === 'received-sync');
      assertNativeIntent(actual, expected('driver', 0)); assert.ok(actual.length >= 2, 'Native driver sync must continue while actually hidden');
      assert.ok(hidden.frames - boundary.frames <= 15, 'Actual hidden renderer must throttle normally');
      result.hidden = { beforeCount, rows: actual, boundary, frames: hidden.frames - boundary.frames }; save();
      await focus(); await observe('hidden-return-held-repeat-H', expected('driver', 0), () => down(['KeyH']));
      await observe('fresh-H-after-hidden', expected('driver', 2), () => down(['KeyH']), { callback: true });
      await other.close();
    }
    await down(['KeyH']); // retain the physical hold across an actual authoritative driver→passenger transition
    await command('/pmseat ' + result.playerId + ' 1');
    await wait(() => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
    await observe('passenger-retains-H', expected('passenger', 0), async () => {}, { release: false });
    await command('/pmseat ' + result.playerId + ' -1'); await wait(() => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await observe('foot-retains-H', expected('foot', 0));
    await observe('foot-fresh-CapsLock', expected('foot', 0), () => down(['CapsLock']));
    const final = await sample('final-foot-neutral');
    assert.ok(final.keyEvents.some((row) => row.type === 'keyup' && row.code === 'KeyH' && row.target === 'INPUT' && row.trusted),
      'Actual trusted horn keyup must occur while chat owns focus');
    const name = 'final-foot-neutral.png'; await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name);
    assert.deepEqual(result.errors, []); result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore);
    result.keyReceptionPassed = true; result.callbackAcceptance = packetOnly ? 'not-claimed-packet-only' : 'observed-native-rise-and-fall'; save();
  } catch (error) {
    result.failure = { message: error.message, stack: error.stack }; save();
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    if (page && !page.isClosed()) {
      await page.bringToFront().catch(() => {}); await release().catch(() => {});
      await command('/unfreeze').catch(() => {}); await command('/voclear').catch(() => {});
      if (browserControl) await browserControl.send('Browser.close').catch(() => {});
    }
    // Browser.close may return before the owned process finishes profile writes.
    // Wait for this exact child, then remove its profile with bounded filesystem retries.
    if (owned) {
      const exited = () => owned.exitCode !== null || owned.signalCode !== null;
      if (!exited()) owned.kill('SIGTERM');
      for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
      if (!exited()) owned.kill('SIGKILL');
      for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(exited(), 'Owned proof browser must exit before profile removal');
      result.cleanup = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode, exited: true };
    }
    if (profile) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      result.cleanup.profileRemoved = !fs.existsSync(profile);
    }
    try {
      result.sourceHashesAfter = hashes();
      result.sourceStable = JSON.stringify(result.sourceHashesAfter) === JSON.stringify(result.sourceHashesBefore);
    } catch (error) { result.hashFailure = error.message; }
    result.finishedAt = new Date().toISOString(); save();
  }
}
module.exports = { main };
if (require.main === module) {
  if (process.argv.includes('--help')) {
    console.log('PREPARED ONLY. Usage: caffeinate -d -i -s node scripts/verify-driver-horn-browser.cjs [--packet-only] [--visibility]');
    console.log('Actual H/CapsLock driver200 key2; W8/S32/Space128/signed axes, engine0, native RPC15 held-release, chat keyup, passenger211/foot207 separation. Optional genuine hidden tab with ordinary throttling.');
    console.log('Default requires native OnPlayerKeyStateChange [hornkey] oracle and preflight refuses when it is absent. --packet-only explicitly limits the result to native key reception. No sound/siren claim.');
    console.log('Loopback-only; no server/build/fixture changes. Exclusive proof slot required. Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. Deadline300s.');
  } else main(process.argv.slice(2)).catch((error) => { console.error(error); process.exitCode = 1; });
}
