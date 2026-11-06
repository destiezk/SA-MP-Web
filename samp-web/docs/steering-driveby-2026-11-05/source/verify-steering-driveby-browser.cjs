/** PREPARED, NEVER EXECUTED steering + free-aim drive-by three-client gate (driver, passenger, external victim).
 * Written 2026-11-05 after the accepted moving-coast gate (attempts 29/30); same owned-browser, canvas-pointer, clock and
 * approval discipline, new questions:
 *   (a) a DRIVER shoots drive-by weapon 29 while holding real steering (packet 200 LeftRight != 0, a physical arc);
 *       the observer relay, the browser publication and an independent server oracle ([sdshot]) agree on origin/hit/aim;
 *   (b) a PASSENGER free-aims (camera-driven aim vector, not the authored fixed-side barrel) after the car has turned;
 *   (c) negative controls: no free aim without ADS, aim without fire, a weapon with no drive-by slot.
 * It needs (1) the additive fixture in ../fixture (/sdon + [sdshot]) installed and (2) the client capability described in
 * ../patch.md (occupantCombat diagnostic). Without (2) it stops at the capability preflight and lists the missing defects.
 * Gameplay uses real keyboard/canvas pointer input only; all page JavaScript is passive diagnostics.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const P = require('./steering-driveby-predicates.cjs');
const { sourceHashes, preflight } = require('./gate-common.cjs');
const base = require('../../moving-driveby-2026-11-03/source/moving-driveby-predicates.cjs');
const { calibrateClocks, carSettled } = base;
const { STEER } = P;

if (process.argv.includes('--help')) {
  console.log('PREPARED ONLY, never executed. caffeinate -dimsu env OPENSA_WORKSPACE_ROOT=... STEERING_DRIVEBY_APPROVAL=approval.json node verify-steering-driveby-browser.cjs [--capability-only]');
  console.log('--preflight: check the reviewed manifest, source hashes and compiled steering fixture without a browser/socket/docker.');
  console.log('--capability-only: boot three clients, assert the client occupantCombat capability (patch.md), clean up, no motion/shots.');
  process.exit(0);
}
const flags = process.argv.slice(2);
assert.ok(flags.every((f) => ['--preflight', '--capability-only'].includes(f)), 'unknown flag');
const root = path.resolve(process.env.OPENSA_WORKSPACE_ROOT || '/Users/roman/Downloads/SA webasm');
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Native fixture proof is loopback-only');
if (flags.includes('--preflight')) {
  try { console.log(JSON.stringify(preflight(root, process.env.STEERING_DRIVEBY_APPROVAL), null, 2)); }
  catch (error) { console.log(JSON.stringify({ ready: false, error: error.message }, null, 2)); process.exitCode = 1; }
  return;
}
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/steering-driveby-browser');
fs.mkdirSync(output, { recursive: true });
const approved = preflight(root, process.env.STEERING_DRIVEBY_APPROVAL);
const result = { startedAt: new Date().toISOString(), mode: flags.includes('--capability-only') ? 'capability-only' : 'full',
  scope: 'PREPARED steering + free-aim drive-by: driver steer+fire (weapon 29), passenger camera-free aim after a turn, three negative controls; local fixture only.',
  approved, sourceHashesBefore: sourceHashes(root), commands: [], samples: [], attempts: [], controls: [], phases: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const freeze = path.join(output, 'source-at-start'); fs.mkdirSync(freeze, { recursive: true });
for (const [name, expected] of Object.entries(result.sourceHashesBefore)) {
  const original = name.startsWith('_prepared/') ? path.join(__dirname, name.slice(10)) : name.startsWith('_dependency/') ? path.join(__dirname, '../../moving-driveby-2026-11-03/source', name.slice(12)) : path.join(root, name);
  const destination = path.join(freeze, name); fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.copyFileSync(original, destination);
  assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(destination)).digest('hex'), expected);
}
fs.writeFileSync(path.join(output, 'source-hashes-before.json'), JSON.stringify(result.sourceHashesBefore, null, 2));
execFileSync('/usr/bin/tar', ['-czf', path.join(output, 'source-at-start.tar.gz'), '-C', freeze, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
save();
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
};
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
// Placement recipes use only existing reviewed fixture commands (fixture v6 /vproad /vpheading /ocside; derby.pwn gains nothing but /sdon,/sdoff,[sdshot]).
// Phase A: car heads south on the clear road, victim EAST of it = the driver's (left) side. Phase B: car heads west, victim WEST/ahead = the passenger's (right) side.
const RECIPES = Object.freeze({
  A: [{ tag: 'road-south-east-victim', commands: ['/vproad', '/vpheading'], ocside: 1, steerKey: 'KeyA' }, { tag: 'road-west-east-victim', commands: ['/vproad'], ocside: 1, steerKey: 'KeyA' }, { tag: 'spawn-east-victim', commands: [], ocside: 1, steerKey: 'KeyA' }],
  B: [{ tag: 'road-west-west-victim', commands: ['/vproad'], ocside: 0, steerKey: 'KeyD' }, { tag: 'road-south-west-victim', commands: ['/vproad', '/vpheading'], ocside: 0, steerKey: 'KeyD' }, { tag: 'spawn-west-victim', commands: [], ocside: 0, steerKey: 'KeyD' }],
  N: { tag: 'rest-control', commands: ['/vproad', '/vpheading'], ocside: 1 },
});
let owned = null, profile = null;

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-steering-driveby-'));
  const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
  // --mute-audio: the operator hears gate browsers (project rule).
  const launchArgs = ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  const browserStderr = fs.openSync(path.join(output, 'browser-stderr.log'), 'w');
  owned = spawn(executable, launchArgs, { stdio: ['ignore', 'ignore', browserStderr] }); fs.closeSync(browserStderr);
  result.ownedBrowserPid = owned.pid; result.browserLifecycle = []; save();
  const browserEvent = (type, extra = {}) => { result.browserLifecycle.push({ type, at: Date.now(), ...extra }); save(); };
  owned.on('exit', (code, signal) => browserEvent('process-exit', { code, signal }));
  owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
  browser.on('disconnected', () => browserEvent('cdp-disconnected'));
  const browserControl = await browser.newBrowserCDPSession();
  result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim(); save();
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ viewport: { width: 1280, height: 800 } })));
  const [driver, passenger, victim] = await Promise.all(contexts.map((c) => c.newPage()));
  const pages = [driver, passenger, victim];
  const who = (page) => ['driver', 'passenger', 'victim'][pages.indexOf(page)];
  for (const [i, page] of pages.entries()) { page.on('close', () => browserEvent('page-close', { name: ['driver', 'passenger', 'victim'][i] })); page.on('crash', () => browserEvent('page-crash', { name: ['driver', 'passenger', 'victim'][i] })); }
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 1800000);
  let environment;
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  // Accepted canvas-pointer protocol with explicit cumulative masks (RMB aim 2/2, LMB while aiming 0/3, look = pointermove buttons 2).
  const pointer = (page, type, button, buttons, extra = {}) => page.evaluate(([type, button, buttons, extra]) => {
    document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons, ...extra }));
  }, [type, button, buttons, extra]);
  const aimDown = (page) => pointer(page, 'pointerdown', 2, 2), aimUp = (page) => pointer(page, 'pointerup', 2, 0);
  const fireDown = (page) => pointer(page, 'pointerdown', 0, 3), fireUp = (page) => pointer(page, 'pointerup', 0, 2);
  const look = (page, movementX, movementY) => pointer(page, 'pointermove', -1, 2, { movementX, movementY });
  // Negative-control inputs: look WITHOUT the aim button, and a bare LMB.
  const lookNoAim = (page, movementX, movementY) => pointer(page, 'pointermove', -1, 0, { movementX, movementY });
  const lmbOnlyDown = (page) => pointer(page, 'pointerdown', 0, 1), lmbOnlyUp = (page) => pointer(page, 'pointerup', 0, 0);
  const release = async () => {
    for (const page of pages) {
      await aimUp(page).catch(() => {}); await fireUp(page).catch(() => {}); await lmbOnlyUp(page).catch(() => {});
      for (const key of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'KeyR', 'KeyQ', 'Enter']) await page.keyboard.up(key).catch(() => {});
    }
  };
  const command = async (page, text, delay = 180) => {
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus() && !document.hidden, null, { timeout: 5000 });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('KeyT');
    const chat = page.locator('input[placeholder^="T to chat"]');
    await page.waitForFunction(() => document.activeElement?.matches('input[placeholder^="T to chat"]'), null, { timeout: 5000 });
    await chat.fill(text, { timeout: 10000 }); await chat.press('Enter', { timeout: 10000 });
    result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(delay);
  };
  const focus = async (page) => {
    await page.bringToFront(); await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const epochOf = (page) => page.evaluate(() => performance.timeOrigin + performance.now());
  const snapshot = (page) => page.evaluate(() => ({ epoch: performance.timeOrigin + performance.now(), id: window.__opensaMp.mp.localPlayerId(), vitals: window.__opensaMp.vitals(),
    enter: window.__opensaMp.enterState(), combat: window.__opensaCombat.snapshot(), active: window.__opensaVehicles.snapshot().active,
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden } }));
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), driver: await snapshot(driver), passenger: await snapshot(passenger), victim: await snapshot(victim) }; result.samples.push(row); save(); return row; };
  const screenshot = async (tag) => {
    for (const page of pages) { const name = tag + '-' + who(page) + '.png'; await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); }
    save();
  };
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ who: who(page), message: error.message, stack: error.stack }); save(); });
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage; window.__dbPublications = []; window.__dbPeer = []; window.__dbPeerCursor = 0;
      const stamp = () => { const perf = performance.now(); return { epoch: performance.timeOrigin + perf, perf, timeOrigin: performance.timeOrigin, wallMs: Date.now(), clockOffset: window.__mdClockOffset ?? 0 }; };
      const input = () => ({ available: window.__opensaMp?.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden });
      window.__mdKeys = []; window.__mdFrames = []; window.__mdShots = []; window.__mdActions = []; window.__mdTracing = false;
      for (const type of ['pointerdown', 'pointerup']) document.addEventListener(type, (event) => {
        window.__mdActions.push({ ...stamp(), type, button: event.button, buttons: event.buttons, pointerType: event.pointerType, trusted: event.isTrusted, input: input(), targetTag: event.target?.tagName });
        if (window.__mdActions.length > 120) window.__mdActions.shift();
      }, true);
      for (const type of ['keydown', 'keyup']) document.addEventListener(type, (event) => {
        if (['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(event.code)) window.__mdKeys.push({ ...stamp(), type, code: event.code, trusted: event.isTrusted, input: input() });
      }, true);
      const frame = () => {
        if (window.__mdTracing && window.__opensaVehicles && window.__opensaMp) {
          window.__mdFrames.push({ ...stamp(), input: input(), active: window.__opensaVehicles.snapshot().active, enter: window.__opensaMp.enterState() });
          if (window.__mdFrames.length > 2400) window.__mdFrames.shift();
        }
        requestAnimationFrame(frame);
      }; requestAnimationFrame(frame);
      Worker.prototype.postMessage = function (message, ...rest) {
        if (['vehicleState', 'passengerState', 'unoccupiedState', 'aimSync', 'bulletSync'].includes(message?.type)) {
          const publication = { ...stamp(), at: Date.now(), type: message.type, state: structuredClone('state' in message ? message.state : message), input: input() };
          window.__dbPublications.push(publication); if (window.__dbPublications.length > 8000) window.__dbPublications.shift();
          if (message.type === 'bulletSync' && window.__mdConfig && window.__mdTracing) {
            const capture = { ...stamp(), publication, shot: structuredClone(message.shot), input: input() };
            try {
              capture.fireInput = window.__mdActions.findLast((e) => e.type === 'pointerdown' && e.button === 0);
              capture.aimInput = window.__mdActions.findLast((e) => e.type === 'pointerdown' && e.button === 2);
              capture.combat = window.__opensaCombat.snapshot();
              capture.physicalVehicle = window.__opensaVehicles.snapshot().active;
              capture.lastVehicleState = window.__dbPublications.findLast((p) => p.type === 'vehicleState' && p.state && p !== publication);
              capture.lastPassengerState = window.__dbPublications.findLast((p) => p.type === 'passengerState' && p.state && p !== publication);
              capture.zones = capture.combat.targets.find((row) => row.playerId === window.__mdConfig.victimId)?.zones ?? [];
            } catch (error) { capture.error = String(error); }
            capture.finishedEpoch = performance.timeOrigin + performance.now(); window.__mdShots.push(structuredClone(capture));
          }
        }
        return original.call(this, message, ...rest); // exact original arguments, no packet/pose/input mutation
      };
    });
    await page.goto(url.href); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await page.evaluate(() => window.__opensaMp.mp.onRemoteUpdate((event) => {
      if (['foot', 'vehicle', 'passenger', 'aim', 'incomingBullet', 'remoteBullet'].includes(event.type)) {
        window.__dbPeer.push({ epoch: performance.timeOrigin + performance.now(), at: Date.now(), ...event, seq: ++window.__dbPeerCursor }); if (window.__dbPeer.length > 12000) window.__dbPeer.shift();
      }
    }));
  };
  const peerSince = (page, since, playerId, types) => page.evaluate(([since, playerId, types]) => window.__dbPeer.filter((e) => e.epoch >= since && e.playerId === playerId && types.includes(e.type)), [since, playerId, types]);
  const pubsSince = (page, since) => page.evaluate((since) => window.__dbPublications.filter((p) => p.epoch >= since), since);
  const shotsSince = (page, since) => page.evaluate((since) => window.__mdShots.filter((s) => s.epoch >= since), since);
  const framesSince = (page, since) => page.evaluate((since) => window.__mdFrames.filter((f) => f.epoch >= since), since);
  const keysAll = (page) => page.evaluate(() => window.__mdKeys.slice());
  const armTracing = (enabled) => Promise.all(pages.map((page) => page.evaluate((v) => { window.__mdTracing = v; }, enabled)));
  const occupant = (page) => page.evaluate((victimId) => { const c = window.__opensaCombat.snapshot();
    return { epoch: performance.timeOrigin + performance.now(), o: c.occupantCombat, aiming: c.weapon.aiming, weaponName: c.weapon.name, shots: c.shots.length, zones: c.targets.find((r) => r.playerId === victimId)?.zones ?? [], damage: c.weaponPresentation?.info?.damage }; }, result.victimId);
  const car = (page) => page.evaluate(() => { const perf = performance.now(); return { epoch: performance.timeOrigin + perf, active: window.__opensaVehicles.snapshot().active }; });
  const waitAiming = (page, value) => page.waitForFunction((v) => window.__opensaCombat.snapshot().weapon.aiming === v, value, { timeout: 4000 });
  const torso = (zones) => { const z = zones.find((r) => r.bodypart === 3) ?? zones[0]; return z ? z.center : null; };
  const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };

  // ---- setup of one car lifetime: driver in seat 0, passenger seat 1, victim on foot, both armed -----------------------------------
  const arm = async (page, weaponId, expectedName) => {
    await release(); await command(page, '/resetw'); await command(page, '/erwep ' + weaponId + ' 150');
    await focus(page); await page.keyboard.down('KeyQ');
    try { await page.waitForTimeout(150); } finally { await page.keyboard.up('KeyQ'); }
    await page.waitForTimeout(550);
    const named = async () => page.evaluate((n) => (n ? window.__opensaCombat.snapshot().weapon?.name === n : window.__opensaCombat.snapshot().weapon?.name !== 'MP5'), expectedName ?? null);
    if (!(await named())) { await command(page, '/armed ' + weaponId); await page.waitForTimeout(500); }
    if (expectedName) await wait(page, (n) => window.__opensaCombat.snapshot().weapon.name === n, expectedName);
    else await wait(page, () => window.__opensaCombat.snapshot().weapon.name !== 'MP5' && !!window.__opensaCombat.snapshot().weapon.name);
  };
  const setupCar = async (recipe) => {
    await release(); await armTracing(false);
    await command(driver, '/vcsetupopen');
    for (const c of recipe.commands) await command(driver, c);
    await command(driver, '/vcdriver ' + result.driverId); await command(passenger, '/vopass ' + result.driverId);
    await wait(driver, () => window.__opensaMp.enterState().seatedRole === 'driver');
    await wait(passenger, () => window.__opensaMp.enterState().seatedRole === 'passenger');
    result.vehicleId = await passenger.evaluate(() => window.__opensaMp.localSeating().vehicleId);
    await command(victim, '/ocside ' + recipe.ocside);
    await wait(victim, () => window.__opensaMp.character().grounded && !window.__opensaMp.enterState().busy);
    await command(victim, '/vitals 100 20'); await command(driver, '/vcblock 0'); await command(passenger, '/vcblock 0');
    await arm(driver, 29, 'MP5'); await arm(passenger, 29, 'MP5');
    for (const page of [driver, passenger]) await wait(page, () => window.__opensaCombat.snapshot().occupantCombat?.eligible === true, null, 45000);
    let previous = (await car(driver)).active, settled = null;
    for (let probe = 0; probe < 20 && !settled; probe++) { await driver.waitForTimeout(400); const next = (await car(driver)).active; if (carSettled(previous, next)) settled = next; else previous = next; }
    assert.ok(settled, 'Carrying car must settle before the phase');
    await Promise.all(pages.map((page) => page.evaluate((v) => { window.__mdConfig = v; }, { driverId: result.driverId, victimId: result.victimId, vehicleId: result.vehicleId })));
    return settled;
  };
  const calibrate = async (tag) => {
    const samples = await Promise.all(pages.map((page) => page.evaluate(() => Array.from({ length: 5 }, () => { const perf = performance.now(); return { epoch: performance.timeOrigin + perf, perf, timeOrigin: performance.timeOrigin, wallMs: Date.now() }; }))));
    const row = { tag, at: Date.now(), samples }; (result.clockCalibrations ??= []).push(row); save();
    row.reference = calibrateClocks(samples);
    await Promise.all(pages.map((page) => page.evaluate((o) => { window.__mdClockOffset = o; }, row.reference)));
  };

  // ---- closed-loop camera aim through look PointerEvents (gain measured, never assumed) -------------------------------------------
  const probeGain = async (page) => {
    const px = STEER.lookProbePixels;
    const v0 = await occupant(page); await look(page, px, 0); await page.waitForTimeout(100);
    const v1 = await occupant(page); await look(page, 0, px); await page.waitForTimeout(100);
    const v2 = await occupant(page);
    return { yaw: P.estimateDegPerPixel(v0.o.context.direction, v1.o.context.direction, px), pitch: P.estimatePitchDegPerPixel(v1.o.context.direction, v2.o.context.direction, px), px };
  };
  const aimStep = async (page, gain, desiredOf, trace) => {
    const v = await occupant(page); const ctx = v.o?.context;
    assert.ok(ctx && ctx.kind === 'driveby' && ctx.aimSource === 'camera-free', 'Occupant must be in camera-free drive-by aim');
    const desired = desiredOf(v); assert.ok(desired, 'Aim target required');
    const err = P.aimError(ctx.direction, desired); trace.push({ epoch: v.epoch, err });
    if (err.totalDeg > STEER.aimDoneDeg) { const d = P.lookDeltaFromError(err, gain.yaw, gain.pitch); await look(page, d.movementX, d.movementY); await page.waitForTimeout(60); }
    return err;
  };
  const aimUntil = async (page, gain, desiredOf, trace) => {
    for (let i = 0; i < STEER.maxAimIterations; i++) if ((await aimStep(page, gain, desiredOf, trace)).totalDeg <= STEER.aimDoneDeg) return true;
    return false;
  };
  const victimDesired = (v) => { const t = torso(v.zones); return t && v.o?.context?.origin ? unit(t.map((x, i) => x - v.o.context.origin[i])) : null; };
  const burst = async (page, gain, desiredOf, trace, { maxShots, maxMs = 900 }) => {
    const baseShots = (await occupant(page)).shots, t0 = Date.now();
    await fireDown(page);
    try { while (Date.now() - t0 < maxMs) { const v = await occupant(page); if (v.shots - baseShots >= maxShots) break; await aimStep(page, gain, desiredOf, trace); await page.waitForTimeout(40); } }
    finally { await fireUp(page); }
  };

  // ---- common per-shot server/observer verification --------------------------------------------------------------------------------
  const verifyObservers = async ({ shooterId, caps, rows, since, role, vehicleId, steerSign, logsBefore, logsAfter }) => {
    const relays = (await peerSince(victim, since, shooterId, ['remoteBullet'])).sort((a, b) => a.seq - b.seq);
    assert.equal(relays.length, caps.length, 'Every published bullet must reach the observer exactly once');
    const aims = await peerSince(victim, since, shooterId, ['aim']);
    const sdRows = P.sdDelta(P.parseSdShots(logsBefore), P.parseSdShots(logsAfter)).filter((r) => r.playerId === shooterId);
    assert.equal(sdRows.length, caps.length, 'Server oracle must log exactly one [sdshot] per bullet');
    assert.equal(P.vcShotRows(logsAfter, shooterId, 29).length - P.vcShotRows(logsBefore, shooterId, 29).length, caps.length, 'Native [vcshot] per bullet');
    const out = [];
    for (let i = 0; i < caps.length; i++) {
      P.assertRelayMatchesShot(relays[i], caps[i].shot, { shooterId });
      const aim = aims.filter((e) => e.epoch <= caps[i].epoch + 5).at(-1);
      const aimCheck = P.assertAimSyncMatchesShot(aim, caps[i].epoch, rows[i].direction);
      const sd = P.assertSdShot(sdRows[i], caps[i].shot, { shooterId, role, vehicleId, steerSign, freeAimDirection: rows[i].direction });
      out.push({ aimCheck, sd, relayEpoch: relays[i].epoch });
    }
    return out;
  };
  const hitDamage = async ({ shooterId, caps, before, after, logsBefore, logsAfter, authoredDamage }) => {
    const hits = caps.filter((c) => c.shot.hitType === 1 && c.shot.hitId === result.victimId).length;
    assert.ok(hits >= 1, 'At least one actual ped hit is required for the damage criterion (misses are recorded, not retried silently)');
    const rowsOf = (logs, taking) => P.damageRowsFor(logs, shooterId, result.victimId, taking, 29);
    const give = rowsOf(logsAfter, false).slice(rowsOf(logsBefore, false).length), take = rowsOf(logsAfter, true).slice(rowsOf(logsBefore, true).length);
    return { hits, ...P.assertDamageSequence({ before, after, weapon: 29, authoredDamage, rowsGive: give, rowsTake: take, hits }) };
  };

  // ---- negative controls, car at rest ------------------------------------------------------------------------------------------------
  const control = async (name, role, page, shooterId, fn) => {
    const since = await epochOf(page), logsBefore = oracle();
    const record = { name, role, since };
    try { await fn({ since, logsBefore, record }); record.passed = true; } catch (error) { record.passed = false; record.error = error.stack; throw error; } finally { result.controls.push(record); save(); }
  };
  const deltas = async (page, shooterId, since, logsBefore, before) => {
    const logsAfter = oracle(), after = await snapshot(page);
    return { logsAfter, publicationsDelta: await pubsSince(page, since), shotsDelta: after.combat.shots.length - before.combat.shots.length,
      sdDeltaRows: P.sdDelta(P.parseSdShots(logsBefore), P.parseSdShots(logsAfter)).filter((r) => r.playerId === shooterId),
      vcDelta: P.vcShotRows(logsAfter, shooterId, 29).length - P.vcShotRows(logsBefore, shooterId, 29).length, after,
      remoteBullets: await peerSince(victim, since, shooterId, ['remoteBullet']), aimRelays: await peerSince(victim, since, shooterId, ['aim']) };
  };
  const negativeControls = async () => {
    for (const [role, page, id] of [['driver', driver, result.driverId], ['passenger', passenger, result.passengerId]]) {
      await focus(page); await aimUp(page); await waitAiming(page, false);
      await control('no-ads-no-free-aim', role, page, id, async ({ since, logsBefore, record }) => {
        const before = await snapshot(page);
        await lookNoAim(page, 40, 10); await page.waitForTimeout(80); await lookNoAim(page, -80, -20); await lmbOnlyDown(page); await page.waitForTimeout(500); await lmbOnlyUp(page); await page.waitForTimeout(250);
        const d = await deltas(page, id, since, logsBefore, before);
        record.aimSourceAfter = d.after.combat.occupantCombat?.context?.aimSource;
        P.assertNoAdsNoFreeAim({ aimingBefore: before.combat.weapon.aiming, aimingAfter: d.after.combat.weapon.aiming, aimSourceAfter: record.aimSourceAfter, shotsDelta: d.shotsDelta,
          publicationsDelta: d.publicationsDelta, sdDeltaRows: d.sdDeltaRows, vcDelta: d.vcDelta, aimRelays: d.aimRelays });
      });
      await control('aim-without-fire', role, page, id, async ({ since, logsBefore, record }) => {
        const before = await snapshot(page);
        await aimDown(page); await waitAiming(page, true); await page.waitForTimeout(600); await aimUp(page); await waitAiming(page, false); await page.waitForTimeout(250);
        const d = await deltas(page, id, since, logsBefore, before);
        record.aimRelaysSeen = d.aimRelays.filter((e) => STEER.camModes.includes(e.data.CamMode)).length;
        assert.ok(record.aimRelaysSeen >= 1, 'Control must not be vacuous: ADS must have produced a weapon-aim 203 relay');
        P.assertAimWithoutFire({ shotsDelta: d.shotsDelta, publicationsDelta: d.publicationsDelta, sdDeltaRows: d.sdDeltaRows, vcDelta: d.vcDelta, remoteBullets: d.remoteBullets });
      });
      await arm(page, 24);
      await control('forbidden-weapon-deagle', role, page, id, async ({ since, logsBefore, record }) => {
        const before = await snapshot(page); record.weaponName = before.combat.weapon.name;
        await aimDown(page); await page.waitForTimeout(300); await fireDown(page); await page.waitForTimeout(700); await fireUp(page); await aimUp(page); await page.waitForTimeout(300);
        const d = await deltas(page, id, since, logsBefore, before);
        const pubs = d.publicationsDelta.filter((p) => ['vehicleState', 'passengerState'].includes(p.type) && p.state);
        record.publishedWeaponIds = [...new Set(pubs.map((p) => (p.state.weapon ?? 0) & 0x3f))];
        P.assertForbiddenWeaponBlocked({ weapon: 24, weaponName: record.weaponName, shotsDelta: d.shotsDelta, publicationsDelta: d.publicationsDelta, sdDeltaRows: d.sdDeltaRows, vcDelta: d.vcDelta,
          remoteBullets: d.remoteBullets, eligible: d.after.combat.occupantCombat?.eligible });
      });
      await arm(page, 29, 'MP5'); await wait(page, () => window.__opensaCombat.snapshot().occupantCombat?.eligible === true, null, 20000);
    }
  };

  // ---- phase A: driver shoots while steering -----------------------------------------------------------------------------------------
  const phaseA = async (attempt) => {
    const recipe = RECIPES.A[attempt]; const tag = 'sd-a-' + attempt;
    const rest = await setupCar(recipe);
    await calibrate(tag);
    const logsBefore = oracle();
    await command(driver, '/pmtrace'); await command(driver, '/pmcheck sd-start-' + tag);
    await armTracing(true); await focus(driver); await driver.waitForTimeout(50);
    const startEpoch = await epochOf(driver), victimBefore = (await snapshot(victim)).vitals;
    const gain = { value: null }; const trace = [];
    try {
      await driver.keyboard.down('KeyW');
      const t0 = Date.now();
      for (;;) { const c = await car(driver); const speed = c.active ? Math.hypot(c.active.velocity[0], c.active.velocity[1]) : 0;
        if (speed >= 6 || Date.now() - t0 > 1500) { assert.ok(speed >= STEER.minArcSpeed + 1, 'Real W must reach arc speed'); break; } await driver.waitForTimeout(20); }
      await driver.keyboard.up('KeyW');
      await driver.keyboard.down(recipe.steerKey);
      await driver.waitForFunction(() => (window.__dbPublications.findLast((p) => p.type === 'vehicleState' && p.state)?.state.leftRight ?? 0) !== 0, null, { timeout: 3000 });
      await driver.waitForTimeout(150);
      await aimDown(driver); await waitAiming(driver, true); gain.value = await probeGain(driver); result.gain = gain.value;
      const aimed = await aimUntil(driver, gain.value, victimDesired, trace);
      await burst(driver, gain.value, victimDesired, trace, { maxShots: 3 }); await driver.waitForTimeout(200);
      result.aimAttemptDone = aimed;
    } finally { await release(); }
    const endEpoch = await epochOf(driver); await armTracing(false);
    await command(driver, '/pmcheck sd-end-' + tag);
    const logsAfter = oracle();
    const caps = await shotsSince(driver, startEpoch); const frames = await framesSince(driver, startEpoch), pubs = await pubsSince(driver, startEpoch), keys = await keysAll(driver);
    const arc = P.assertSteerArc({ frames, publications: pubs, startEpoch, endEpoch, vehicleId: result.vehicleId });
    assert.ok(caps.length >= 1 && caps.length <= STEER.maxBurstShots, 'At least one real driver shot, bounded burst');
    const rows = caps.map((c) => P.assertDriverSteerShot(c, { vehicleId: result.vehicleId, weapon: 29, steerSign: arc.steerSign, steerKeyCode: recipe.steerKey, keys }));
    const observers = await verifyObservers({ shooterId: result.driverId, caps, rows, since: startEpoch, role: 'driver', vehicleId: result.vehicleId, steerSign: arc.steerSign, logsBefore, logsAfter });
    const nativeArc = P.assertNativeArc(P.pmSegment(logsAfter, result.driverId, 'sd-start-' + tag, 'sd-end-' + tag), { driverId: result.driverId, vehicleId: result.vehicleId, weapon: 29, steerSign: arc.steerSign });
    P.assertBurst({ shotRows: caps, publications: pubs.filter((p) => p.type === 'bulletSync') });
    await driver.waitForTimeout(500);
    const victimAfter = (await snapshot(victim)).vitals, authored = (await occupant(driver)).damage;
    const damage = await hitDamage({ shooterId: result.driverId, caps, before: victimBefore, after: victimAfter, logsBefore, logsAfter, authoredDamage: authored });
    return { tag, recipe, rest, arc, rows, observers, nativeArc, damage, gain: gain.value, aimTrace: trace, startEpoch, endEpoch, shots: caps.length };
  };

  // ---- phase B: passenger free aim after the car has turned ------------------------------------------------------------------------
  const phaseB = async (attempt) => {
    const recipe = RECIPES.B[attempt]; const tag = 'sd-b-' + attempt;
    const rest = await setupCar(recipe); await calibrate(tag);
    const logsBefore = oracle();
    await armTracing(true); await focus(driver); await driver.waitForTimeout(50);
    const startEpoch = await epochOf(driver), victimBefore = (await snapshot(victim)).vitals;
    const heading0 = P.headingDeg(rest.quaternion); const trace = [];
    let headingChange = 0;
    try {
      await driver.keyboard.down('KeyW'); const t0 = Date.now();
      for (;;) { const c = await car(driver); const speed = c.active ? Math.hypot(c.active.velocity[0], c.active.velocity[1]) : 0; if (speed >= 6 || Date.now() - t0 > 1500) break; await driver.waitForTimeout(20); }
      await driver.keyboard.up('KeyW'); await driver.keyboard.down(recipe.steerKey); const t1 = Date.now();
      for (;;) { const c = await car(driver); headingChange = P.wrapDeg(P.headingDeg(c.active.quaternion) - heading0); if (Math.abs(headingChange) >= 25 || Date.now() - t1 > 2500) break; await driver.waitForTimeout(25); }
    } finally { await driver.keyboard.up(recipe.steerKey).catch(() => {}); await driver.keyboard.up('KeyW').catch(() => {}); }
    assert.ok(Math.abs(headingChange) >= STEER.minTurnForFreeAimDeg, 'Real steering must turn the car before the free-aim shots');
    await focus(passenger); await passenger.waitForTimeout(120);
    let gain, burstOneEnd;
    try {
      await aimDown(passenger); await waitAiming(passenger, true); gain = await probeGain(passenger);
      assert.ok(await aimUntil(passenger, gain, victimDesired, trace), 'Free aim must converge on the victim torso');
      await burst(passenger, gain, victimDesired, trace, { maxShots: 3 }); burstOneEnd = await epochOf(passenger);
      // Second commanded aim target: rotate the current aim vector about Z (a world yaw offset), independent of any target.
      const v = await occupant(passenger); const a = 28 * Math.PI / 180, d = v.o.context.direction;
      const turned = unit([d[0] * Math.cos(a) - d[1] * Math.sin(a), d[0] * Math.sin(a) + d[1] * Math.cos(a), d[2]]);
      assert.ok(await aimUntil(passenger, gain, () => turned, trace), 'Free aim must follow a commanded yaw offset');
      await burst(passenger, gain, () => turned, trace, { maxShots: 2 });
    } finally { await release(); }
    const endEpoch = await epochOf(passenger); await armTracing(false); await passenger.waitForTimeout(400);
    const logsAfter = oracle();
    const caps = await shotsSince(passenger, startEpoch);
    assert.ok(caps.length >= 2 && caps.length <= STEER.maxBurstShots, 'Shots at two commanded aim targets, bounded');
    const rows = caps.map((c) => P.assertPassengerFreeAimShot(c, { vehicleId: result.vehicleId, weapon: 29, seat: 1 }));
    for (const r of rows) assert.ok(r.carSpeed >= base.MOTION.minSpeed, 'Car must still be moving at the passenger shot');
    const free = P.assertFreeAimShots(rows, { headingChangeDeg: headingChange });
    const first = caps.map((c, i) => ({ c, r: rows[i] })).filter((x) => x.c.epoch <= burstOneEnd);
    const converge = P.assertConvergesOnTarget(first.map((x) => ({ origin: x.r.origin, direction: x.r.direction })), torso(first[0].c.zones), { toleranceM: 1.2 });
    const observers = await verifyObservers({ shooterId: result.passengerId, caps, rows, since: startEpoch, role: 'passenger', vehicleId: result.vehicleId, logsBefore, logsAfter });
    P.assertBurst({ shotRows: caps, publications: (await pubsSince(passenger, startEpoch)).filter((p) => p.type === 'bulletSync') });
    const victimAfter = (await snapshot(victim)).vitals, authored = (await occupant(passenger)).damage;
    const damage = await hitDamage({ shooterId: result.passengerId, caps, before: victimBefore, after: victimAfter, logsBefore, logsAfter, authoredDamage: authored });
    return { tag, recipe, headingChange, free, converge, observers, damage, gain, aimTrace: trace, startEpoch, endEpoch, shots: caps.length, secondBurstShots: caps.length - first.length };
  };
  const bounded = async (name, phases, fn) => {
    let lastError = null;
    for (let attempt = 0; attempt < Math.min(phases.length, STEER.maxAttempts); attempt++) {
      try { const record = await fn(attempt); result.attempts.push({ name, attempt, passed: true }); result.phases.push({ name, attempt, ...record }); save(); await screenshot(name + '-' + attempt + '-accepted'); return record; }
      catch (error) { lastError = error; result.attempts.push({ name, attempt, passed: false, error: error.stack }); save(); await screenshot(name + '-' + attempt + '-failed').catch(() => {}); await release(); }
    }
    throw new Error('Bounded attempts exhausted for ' + name + '; last: ' + (lastError?.message ?? 'none'));
  };

  try {
    const suffix = Date.now().toString().slice(-6);
    await Promise.all(pages.map((page, i) => boot(page, ['sdD', 'sdP', 'sdV'][i] + suffix).then(() => browserEvent('boot-complete', { name: who(page) }), (error) => { browserEvent('boot-failure', { name: who(page), error: String(error) }); throw error; })));
    [result.driverId, result.passengerId, result.victimId] = await Promise.all(pages.map((page) => page.evaluate(() => window.__opensaMp.mp.localPlayerId())));
    assert.equal(new Set([result.driverId, result.passengerId, result.victimId]).size, 3);
    // Capability preflight BEFORE any motion: stops with the exact missing client features (patch.md).
    result.capability = { ok: false };
    for (const page of [driver, passenger]) P.assertClientCapability(await page.evaluate(() => window.__opensaCombat.snapshot()));
    result.capability = { ok: true };
    save();
    if (flags.includes('--capability-only')) { result.completed = true; return; }
    environment = await driver.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(driver, '/weather 0'); await command(driver, '/wtime 12'); await command(passenger, '/vcpeer'); await command(victim, '/vcpeer'); await command(victim, '/voinit');
    for (const page of [driver, passenger]) await command(page, '/sdon');
    await setupCar(RECIPES.N);
    await negativeControls(); result.negativeControlsPassed = true; save();
    await bounded('driver-steer-fire', RECIPES.A, phaseA);
    await bounded('passenger-free-aim', RECIPES.B, phaseB);
    assert.equal(result.phases.length, 2); assert.equal(result.controls.length, 6);
    result.completed = true;
  } catch (error) {
    result.failureAt = Date.now(); result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1;
    await sample('failure').catch(() => {}); await screenshot('failure').catch(() => {});
  } finally {
    await release(); await armTracing(false).catch(() => {});
    if (environment) { await command(driver, '/weather ' + environment.weather).catch(() => {}); await command(driver, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [victim, passenger, driver]) {
      await command(page, '/sdoff').catch(() => {}); await command(page, '/unfreeze').catch(() => {}); await command(page, '/playclear').catch(() => {}); await command(page, '/voclear').catch(() => {});
      await click(page, 'Disconnect').catch(() => {});
    }
    result.sourceHashesAfter = sourceHashes(root); fs.writeFileSync(path.join(output, 'source-hashes-after.json'), JSON.stringify(result.sourceHashesAfter, null, 2));
    try { assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'All source trees, fixture and prepared files frozen during the gate'); assert.equal(result.errors.length, 0); }
    catch (error) { result.completed = false; result.integrityFailure = error.stack; process.exitCode = 1; }
    clearTimeout(deadline); result.browserCloseRequestedAt = Date.now(); save();
    await browserControl.send('Browser.close').catch(() => {});
    const exited = () => owned.exitCode !== null || owned.signalCode !== null;
    if (!exited()) owned.kill('SIGTERM');
    for (let i = 0; i < 40 && !exited(); i++) await new Promise((r) => setTimeout(r, 50));
    if (!exited()) owned.kill('SIGKILL');
    for (let i = 0; i < 40 && !exited(); i++) await new Promise((r) => setTimeout(r, 50));
    result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode };
    try { assert.ok(exited(), 'Owned proof browser must exit'); } catch (error) { result.teardownFailure = error.message; process.exitCode = 1; }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.teardown.profileRemoved = !fs.existsSync(profile); result.finishedAt = new Date().toISOString(); save();
    try { oracle(); } catch (error) { result.oracleFailure = error.message; save(); }
  }
})().catch((error) => {
  result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1;
  if (owned && result.teardown === undefined) {
    owned.kill('SIGKILL');
    if (profile) { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (cleanupError) { result.launchPhaseCleanupError = String(cleanupError); } }
    result.launchPhaseCleanup = { killedPid: owned.pid, profileRemoved: profile ? !fs.existsSync(profile) : null }; save();
  }
});
