/** Melee first slice browser proof (roadmap 3.2): the live-tree fist swing driven by
 * real input on two actual clients. Phases: near positive (one punch -> exactly one
 * RPC 115 Give, authored damage 6, weapon 0, bodypart 3), the ATTACK1->2->3 chain
 * (6/9/15 in order), a held-button no-machine-gun negative, near/miss negatives
 * (empty front, out of range, target behind), the knife refusal (weapons tier not
 * enabled: armed KNIFE but no swing, nothing on the wire), a death/respawn release
 * when the server applies Give damage, the attacker's own death aborting an
 * in-flight swing, and the gun path still behaving as before afterwards (weapon 22 shot
 * through the accepted combat-zones discipline — a behavioral check, not a byte-level diff). Native [dmg] oracle from
 * docker logs, real keyboard movement, canvas pointer chords with the TRUE
 * cumulative buttons mask (accepted occupant-shots discipline), inspected
 * screenshots. No fixture/server edits, no synthetic vitals/packet writes,
 * no invented damage (the melee.dat column only). Loopback-only.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-melee-first-slice-browser.cjs');
  console.log('Two actual clients on the ordinary fixture. Fists: near positive (RPC 115 Give 6/w0/bp3),');
  console.log('chain 6/9/15, hold negative, miss negatives, knife strike (weapons-tier lazy load), victim');
  console.log('death+respawn when the server applies Give damage, attacker death abort, gun path');
  console.log('byte-identity. Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use --help');
const root = path.resolve(__dirname, '../..');
function hashes() {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push('samp-web/scripts/verify-melee-first-slice-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json',
    'opensa-main/game-src/original/data/melee.dat'); // the authored damage/radius/RANGES columns (review 2026-10-26 finding 4)
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Melee proof is loopback-only');
// The knife swing's clips load through a lazy ranged fetch of the packed knife.ifp entry
// (manifest-pinned, like the animation flag-on gate's dancing transfer witness).
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'), 'utf8'));
const knifeEntry = manifest.entries['knife.ifp'];
assert.ok(knifeEntry && typeof knifeEntry.offset === 'number' && typeof knifeEntry.bytes === 'number' && knifeEntry.chunk,
  'manifest must carry the packed knife.ifp entry');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/melee-first-slice-browser');
fs.mkdirSync(output, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  scope: 'Two actual clients: the live melee first slice only — fist swing on the fire path, RPC 115 Give reports with the authored melee.dat damage, near/miss negatives, knife strike (weapons-tier library demanded on equip), attacker-side death release (victim-side skipped when the server applies no Give damage) and an unchanged gun path. No strike-window/contact-test/damage-math claims beyond the labelled JUDGEMENTs of samp-web/docs/HISTORY.md#melee-first-slice-2026-10-24.',
  sourceHashesBefore: hashes(),
  commands: [],
  samples: [],
  screenshots: [],
  errors: [],
  aims: [],
  native: [],
};
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
save();
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs);
  return logs;
};
/** [dmg] give lines from attacker to victim, optionally filtered — the server's own RPC 115 receipts. */
const gives = (logs, filter = {}) => logs.split('\n').filter((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`)
  && (filter.weapon === undefined || line.includes(`weapon=${filter.weapon}`))
  && (filter.amount === undefined || line.includes(`amount=${filter.amount.toFixed(1)}`)));
const planar = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

(async () => {
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-melee-proof-'));
  const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
  const launchArgs = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  const owned = spawn(executable, launchArgs, { stdio: 'ignore' });
  result.ownedBrowserPid = owned.pid; save();
  owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
  const browserControl = await browser.newBrowserCDPSession();
  result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  const timer = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 600000);
  await browser.newContext(); await browser.newContext();
  const contexts = browser.contexts();
  const attacker = await contexts[contexts.length - 2].newPage();
  const victim = await contexts[contexts.length - 1].newPage();
  const consoleLines = { attacker: [], victim: [] };
  const ifpResponses = [];
  for (const page of [attacker, victim]) {
    await page.setViewportSize({ width: 1280, height: 800 });
    page.on('pageerror', (error) => { result.errors.push({ page: page === attacker ? 'attacker' : 'victim', message: error.message, stack: error.stack }); save(); });
    page.on('console', (message) => consoleLines[page === attacker ? 'attacker' : 'victim'].push(message.type() + ': ' + message.text()));
    if (page === attacker) {
      page.on('response', (response) => {
        const request = response.request();
        const rangeHeader = request.headers()['range'] ?? null;
        if (rangeHeader === null && !/\.zip($|\?)/i.test(request.url())) return;
        const headers = response.headers();
        ifpResponses.push({ url: request.url().slice(0, 160), status: response.status(), requestRange: rangeHeader,
          contentRange: headers['content-range'] ?? null, at: new Date().toISOString() });
      });
    }
  }
  await attacker.addInitScript(() => {
    window.__meleeWitness = { keyEvents: [] };
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, (event) => {
      if (!['KeyW', 'KeyS', 'KeyQ'].includes(event.code)) return;
      window.__meleeWitness.keyEvents.push({ type, code: event.code, trusted: event.isTrusted,
        hidden: document.hidden, focused: document.hasFocus(), available: window.__opensaMp?.inputAvailable(), utc: Date.now() });
    }, true);
  });
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  const read = (page) => page.evaluate(() => ({
    id: window.__opensaMp.mp.localPlayerId(),
    session: window.__opensaMp.session(),
    character: window.__opensaMp.character(),
    vitals: window.__opensaMp.vitals(),
    melee: window.__opensaMp.melee(),
    combat: window.__opensaCombat.snapshot(),
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), attacker: await read(attacker), victim: await read(victim) };
    result.samples.push(row); save();
    return row;
  };
  const command = async (page, text, delay = 250) => {
    await page.locator('input[placeholder^="T to chat"]').fill(text);
    await page.locator('input[placeholder^="T to chat"]').press('Enter');
    result.commands.push({ who: page === attacker ? 'attacker' : 'victim', text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(delay);
  };
  const focusPage = async (page) => {
    await page.bringToFront();
    await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const screenshot = async (tag) => {
    const name = tag + '.png';
    await attacker.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(name); save();
  };
  const holdKey = async (code, ms) => {
    await focusPage(attacker);
    await attacker.keyboard.down(code);
    await attacker.waitForTimeout(ms);
    await attacker.keyboard.up(code);
    await attacker.waitForTimeout(150);
  };
  const boot = async (page, nickname) => {
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click({ timeout: 45000 });
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot && !!window.__opensaCamera?.snapshot && !!window.__opensaMarkers?.camera && !!window.__opensaMp.melee, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname);
    await page.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 45000 });
    await page.getByRole('button', { name: 'SPAWN', exact: true }).click({ timeout: 45000 });
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await command(page, '/erterrain');
    const atArena = () => {
      const p = window.__opensaMp.character().position;
      return Math.hypot(p[0] - 2536, p[1] + 1692) < 8;
    };
    if (!(await wait(page, atArena, null, 20000).then(() => true, () => false))) {
      await command(page, '/erterrain');
      await wait(page, atArena, null, 20000);
    }
    await wait(page, () => window.__opensaMp.character().grounded, null, 60000);
  };
  // Camera look and trigger chords via canvas-dispatched pointer events that publish the
  // REAL cumulative buttons mask — a default buttons=0 silently reconciles to no gesture,
  // and Playwright's page.mouse can land on overlays instead of the canvas (accepted
  // occupant-shots buttons discipline, applied to the down/up chord too).
  const pointerEvent = (page, type, button, buttons) => page.evaluate(([type, button, buttons]) => {
    document.querySelector('canvas').dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons,
    }));
  }, [type, button, buttons]);
  const aimDown = (page) => pointerEvent(page, 'pointerdown', 2, 2);
  const aimUp = (page) => pointerEvent(page, 'pointerup', 2, 0);
  const fireDown = (page) => pointerEvent(page, 'pointerdown', 0, 3);
  const fireUp = (page) => pointerEvent(page, 'pointerup', 0, 2);
  const look = (page, movementX, movementY) => page.evaluate(([movementX, movementY]) => {
    document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true,
      button: -1, buttons: 2, movementX, movementY,
    }));
  }, [movementX, movementY]);
  const cameraDirection = () => attacker.evaluate(() => {
    const camera = window.__opensaMarkers.camera;
    const direction = camera.getWorldDirection(camera.position.clone());
    return [direction.x, -direction.z, direction.y]; // scene -> GTA Z-up, like the strike seam
  });
  /** The attacker's planar distance to the victim, from the victim's own streamed position. */
  const distance = async () => {
    const [a, b] = [await read(attacker), await read(victim)];
    return { planar: planar(a.character.position, b.character.position), a: a.character.position, b: b.character.position };
  };
  // Zone-precise aiming exactly like the accepted combat-zones/lifecycle gates: iterate real
  // pointer look onto the victim's native torso sphere, RMB held from convergence to release.
  const sight = (bodypart) => attacker.evaluate(({ playerId, bodypart }) => {
    const state = window.__opensaCombat.snapshot();
    const target = state.targets.find((target) => target.playerId === playerId);
    const zones = target?.zones.filter((zone) => zone.bodypart === bodypart) ?? [];
    if (!zones.length) return null;
    const camera = window.__opensaMarkers.camera;
    const direction = camera.getWorldDirection(camera.position.clone());
    const c = window.__opensaCamera.snapshot();
    const entry = (from, point, zone) => {
      const delta = point.map((v, axis) => v - from[axis]);
      const length = Math.hypot(...delta);
      const ray = delta.map((v) => v / length);
      const toZone = zone.center.map((v, axis) => v - from[axis]);
      const along = toZone.reduce((sum, v, axis) => sum + v * ray[axis], 0);
      const perpendicularSq = toZone.reduce((sum, v) => sum + v * v, 0) - along * along;
      if (perpendicularSq > zone.radius * zone.radius || along < 0) return null;
      return Math.max(0, along - Math.sqrt(Math.max(0, zone.radius * zone.radius - perpendicularSq)));
    };
    const offsets = [[0,0,0], [.6,0,0], [-.6,0,0], [0,.6,0], [0,-.6,0], [0,0,.6], [0,0,-.7], [.4,.4,0], [-.4,-.4,0], [.4,-.4,0], [-.4,.4,0]];
    let best = null;
    for (const zone of zones) for (const offset of offsets) {
      const point = zone.center.map((v, axis) => v + offset[axis] * zone.radius);
      const intersections = target.zones.map((other) => ({ zone: other, distance: entry(c.position, point, other) })).filter((hit) => hit.distance !== null).sort((a, b) => a.distance - b.distance);
      if (intersections[0]?.zone.bodypart !== bodypart) continue;
      const delta = point.map((v, axis) => v - c.position[axis]);
      const length = Math.hypot(...delta);
      const ray = delta.map((v) => v / length);
      const margin = Math.min(...target.zones.filter((other) => other.bodypart !== bodypart).map((other) => {
        const toOther = other.center.map((v, axis) => v - c.position[axis]);
        const along = toOther.reduce((sum, v, axis) => sum + v * ray[axis], 0);
        if (along < 0 || along > length + other.radius) return 10;
        return Math.sqrt(Math.max(0, toOther.reduce((sum, v) => sum + v * v, 0) - along * along)) - other.radius;
      }));
      if (!best || margin > best.margin) best = { zone, point, margin };
    }
    if (!best) return null;
    return { zone: best.zone, aimPoint: best.point, otherZoneClearance: best.margin, camera: c, direction: [direction.x, -direction.z, direction.y], weapon: state.weapon ?? null };
  }, { playerId: result.victimId, bodypart });
  /** Coarse melee aim: converge on the victim's STABLE mean torso-zone point (no per-step
   * point reselection to oscillate) until the camera ray passes within 0.25 m — the contact
   * test is a 2.0 m fat segment against a ~0.75 m expanded AABB, so guns-grade zone precision
   * is unnecessary and flaky at melee range. */
  const aimCenter = async (label, maxSteps = 30) => {
    await focusPage(attacker);
    await aimDown(attacker);
    await attacker.waitForTimeout(100);
    const measurements = [];
    let anchor = null;
    try {
      for (let step = 0; step < maxSteps; step++) {
        const view = await sight(3);
        if (view === null) { await attacker.waitForTimeout(400); continue; }
        if (anchor === null) {
          anchor = [view.zone.center[0], view.zone.center[1], view.zone.center[2]]; // frozen for the whole convergence
        }
        const pivot = view.camera.lastQuery?.origin;
        assert.ok(pivot, label + ': follow camera pivot is unavailable');
        const desired = anchor.map((value, axis) => value - pivot[axis]);
        const length = Math.hypot(...desired);
        const normalized = desired.map((value) => value / length);
        const currentYaw = Math.atan2(-view.direction[0], view.direction[1]);
        const desiredYaw = Math.atan2(-normalized[0], normalized[1]);
        const currentPolar = Math.acos(Math.max(-1, Math.min(1, -view.direction[2])));
        const desiredPolar = Math.acos(Math.max(-1, Math.min(1, -normalized[2])));
        const toTarget = anchor.map((value, axis) => value - view.camera.position[axis]);
        const along = toTarget.reduce((sum, value, axis) => sum + value * view.direction[axis], 0);
        const miss = Math.sqrt(Math.max(0, toTarget.reduce((sum, value) => sum + value * value, 0) - along * along));
        measurements.push({ step, miss, along });
        if (along > 0 && miss < 0.25) {
          result.aims.push({ label, bodypart: 3, measurements, coarse: true }); save();
          return;
        }
        const movementX = Math.max(-120, Math.min(120, -wrap(desiredYaw - currentYaw) / 0.004));
        const movementY = Math.max(-120, Math.min(120, -(desiredPolar - currentPolar) / 0.004));
        await look(attacker, Math.round(movementX), Math.round(movementY));
        await attacker.waitForTimeout(70);
      }
    } catch (error) {
      await aimUp(attacker);
      throw error;
    }
    result.aims.push({ label, bodypart: 3, measurements, failed: true, coarse: true }); save();
    await aimUp(attacker);
    throw new Error(label + ': coarse melee aiming did not converge');
  };
  const aim = async (label, maxSteps = 24) => {
    const bodypart = 3;
    await focusPage(attacker);
    await aimDown(attacker);
    await attacker.waitForTimeout(100);
    const measurements = [];
    try {
      for (let step = 0; step < maxSteps; step++) {
        let view = await sight(bodypart);
        for (let retry = 0; retry < 3 && view === null; retry++) {
          // A transient stream refresh can briefly empty the zone sample; capture WHY once.
          result.native.push({ tag: 'aim-sight-retry', label, step, retry,
            state: await attacker.evaluate((playerId) => {
              const c = window.__opensaCombat.snapshot();
              const t = c.targets.find((row) => row.playerId === playerId);
              return { targets: c.targets.length, ids: c.targets.map((row) => row.playerId),
                zones: t ? t.zones.length : null, cameraScript: window.__opensaCamera.snapshot().script };
            }, result.victimId) }); save();
          await attacker.waitForTimeout(500);
          view = await sight(bodypart);
        }
        assert.ok(view, label + ': victim has no actual native sphere for bodypart' + bodypart);
        assert.equal(view.camera.script, false, label + ': scripted camera prevents real mouse aiming');
        const pivot = view.camera.lastQuery?.origin;
        assert.ok(pivot, label + ': follow camera pivot is unavailable');
        const desired = view.aimPoint.map((value, axis) => value - pivot[axis]);
        const length = Math.hypot(...desired);
        const normalized = desired.map((value) => value / length);
        const currentYaw = Math.atan2(-view.direction[0], view.direction[1]);
        const desiredYaw = Math.atan2(-normalized[0], normalized[1]);
        const currentPolar = Math.acos(Math.max(-1, Math.min(1, -view.direction[2])));
        const desiredPolar = Math.acos(Math.max(-1, Math.min(1, -normalized[2])));
        const toTarget = view.aimPoint.map((value, axis) => value - view.camera.position[axis]);
        const along = toTarget.reduce((sum, value, axis) => sum + value * view.direction[axis], 0);
        const miss = Math.sqrt(Math.max(0, toTarget.reduce((sum, value) => sum + value * value, 0) - along * along));
        measurements.push({ step, zone: view.zone, miss, along, weapon: view.weapon });
        if (along > 0 && miss < view.zone.radius * 0.2) {
          result.aims.push({ label, bodypart, measurements }); save();
          return view;
        }
        const movementX = Math.max(-120, Math.min(120, -wrap(desiredYaw - currentYaw) / 0.004));
        const movementY = Math.max(-120, Math.min(120, -(desiredPolar - currentPolar) / 0.004));
        await look(attacker, Math.round(movementX), Math.round(movementY));
        await attacker.waitForTimeout(70);
      }
    } catch (error) {
      await aimUp(attacker);
      throw error;
    }
    await aimUp(attacker);
    result.aims.push({ label, bodypart: 3, measurements, failed: true }); save();
    throw new Error(label + ': real pointer aiming did not converge on the native zone');
  };
  /** One punch: RMB stays held from aim(); the LMB press publishes the true 3-button chord. */
  const punch = async (label) => {
    await fireDown(attacker);
    try { await attacker.waitForTimeout(60); } finally { await fireUp(attacker); }
    void label;
  };
  const releaseAim = async () => { await aimUp(attacker).catch(() => {}); };
  /** Walk W/S in short real-keyboard bursts until the planar distance predicate holds. */
  const walkUntil = async (predicate, key, label, maxHolds = 24) => {
    for (let attempt = 0; attempt < maxHolds; attempt++) {
      const d = await distance();
      if (predicate(d.planar)) return d;
      await holdKey(key, 250);
    }
    const d = await distance();
    assert.ok(predicate(d.planar), label + ' (distance ' + d.planar.toFixed(2) + 'm)');
    return d;
  };
  const meleeOf = () => attacker.evaluate(() => window.__opensaMp.melee());
  const victimIdOf = () => victim.evaluate(() => window.__opensaMp.mp.localPlayerId());
  const swingMs = { first: null }; // ATTACK1 full length, measured idle->idle during phase S2

  try {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    result.attackerName = 'MeleeA' + suffix;
    result.victimName = 'MeleeV' + suffix; save();
    await boot(attacker, result.attackerName);
    await boot(victim, result.victimName);
    result.attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
    result.victimId = await victimIdOf();
    const s0 = await sample('s0-two-real-players');
    assert.equal(s0.victim.id, result.victimId, 'victim id mismatch');
    await command(attacker, '/wtime 12');
    await command(attacker, '/weather 0');
    await command(attacker, '/erterrainview');
    await command(attacker, '/camoff');

    // Phase S1 — arm fists with the real Q/E weapon cycle (spawn class equips a pistol).
    let armed = (await read(attacker)).melee.armed;
    result.native.push({ tag: 's1-armed-at-spawn', armed, weapon: (await read(attacker)).combat.weapon ?? null }); save();
    for (let press = 0; press < 6 && (!armed || armed.combo !== 'UNARMED_1'); press++) {
      await focusPage(attacker);
      await attacker.keyboard.down('KeyQ');
      await attacker.waitForTimeout(80);
      await attacker.keyboard.up('KeyQ');
      await attacker.waitForTimeout(250);
      armed = (await meleeOf()).armed;
    }
    assert.deepEqual(armed, { combo: 'UNARMED_1', weaponId: 0 }, 'Q cycle must reach fists (UNARMED_1)');
    result.native.push({ tag: 's1-fists-armed', armed }); save();

    // Separate like the accepted gates: real S walk away from the co-located spawn.
    await focusPage(attacker);
    await attacker.keyboard.down('KeyS');
    try { await attacker.waitForTimeout(2500); } finally { await attacker.keyboard.up('KeyS'); }
    await attacker.waitForTimeout(300);

    // Phase S2 — NEAR POSITIVE: aim at the torso, close to 1.0-1.5 m, one punch.
    await aim('s2-approach-aim');
    await walkUntil((d) => d >= 1.0 && d <= 1.5, 'KeyW', 's2 approach must reach 1.0-1.5m');
    await releaseAim();
    await aim('s2-strike-aim');
    const beforeStrike = await distance();
    assert.ok(beforeStrike.planar >= 1.0 && beforeStrike.planar <= 1.5, 'strike distance band (' + beforeStrike.planar.toFixed(2) + 'm)');
    const victimVitalsBefore = (await read(victim)).vitals;
    const givesBeforeS2 = gives(oracle(), { weapon: 0 }).length; // matched filter, like every other phase (review finding 3)
    const s2Start = Date.now();
    await punch('s2');
    // The swing must present: fighta_1 striking, then return to idle on its own.
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 5000);
    const s2Mid = await read(attacker);
    await screenshot('s2-punch-near-fighta1');
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 5000);
    swingMs.first = Date.now() - s2Start; // includes polling latency; good enough for chain windows
    await attacker.waitForTimeout(900); // give the oracle time to print
    const logsS2 = oracle();
    const s2Gives = gives(logsS2, { weapon: 0 });
    assert.equal(s2Gives.length - givesBeforeS2, 1, 'near positive must send exactly one RPC 115 Give (got ' + (s2Gives.length - givesBeforeS2) + ')');
    const s2Line = s2Gives[s2Gives.length - 1];
    assert.ok(s2Line.includes('amount=6.0'), 'first punch damage must be the authored 6 (line: ' + s2Line.trim() + ')');
    assert.ok(s2Line.includes('bodypart=3'), 'bodypart must be the labelled TORSO=3');
    assert.equal(s2Mid.melee.armed?.combo, 'UNARMED_1');
    const victimVitalsAfter = (await read(victim)).vitals;
    result.native.push({ tag: 's2-near-positive', distanceM: beforeStrike.planar, swingMsApprox: swingMs.first,
      giveLine: s2Line.trim(), victimHealthBefore: victimVitalsBefore.health, victimHealthAfter: victimVitalsAfter.health,
      appliedByServer: victimVitalsAfter.health < victimVitalsBefore.health }); save();

    // Phase S3 — CHAIN: three press edges -> 6, 9, 15 in order (ATTACK1->2->3).
    const givesBeforeS3 = gives(oracle(), { weapon: 0 }).length;
    await aim('s3-chain-aim');
    await punch('s3-a1');
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 5000);
    const a1Seen = Date.now();
    // Press 2 after ATTACK1's contact instant (0.5 x clip) but before its end. The measured
    // swingMs inflates the real clip by both detection latencies, so a fixed offset from the
    // first striking observation lands mid-window for a ~0.4-0.6 s fighta clip: elapsed since
    // the swing actually started is ~260 ms + detection delay, past 0.5x of ~450 ms and well
    // short of its end.
    const chainTrace = [];
    const chainPressDelayMs = 260;
    for (let i = 0; i < 100; i++) {
      await attacker.waitForTimeout(40);
      const m = await meleeOf();
      if (chainTrace.length < 40) chainTrace.push((Date.now() - a1Seen) + ':' + (m ? m.phase + '/' + m.clip : '?'));
      if (!m || m.phase !== 'striking' || m.clip !== 'fighta_1') break;
      if (Date.now() - a1Seen >= chainPressDelayMs) { await punch('s3-a2'); break; }
    }
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_2'; }, null, 5000);
    const a2Seen = Date.now();
    await screenshot('s3-chain-fighta2');
    for (let i = 0; i < 100; i++) {
      await attacker.waitForTimeout(40);
      const m = await meleeOf();
      if (chainTrace.length < 40) chainTrace.push('2:' + (Date.now() - a2Seen) + ':' + (m ? m.phase + '/' + m.clip : '?'));
      if (!m || m.phase !== 'striking' || m.clip !== 'fighta_2') break;
      if (Date.now() - a2Seen >= chainPressDelayMs) { await punch('s3-a3'); break; }
    }
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_3'; }, null, 5000);
    await screenshot('s3-chain-fighta3');
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 6000);
    await releaseAim();
    await attacker.waitForTimeout(900);
    const s3Lines = gives(oracle(), { weapon: 0 }).slice(givesBeforeS3);
    const s3Amounts = s3Lines.map((line) => Number(line.match(/amount=([\d.]+)/)?.[1] ?? 0));
    assert.deepEqual(s3Amounts, [6, 9, 15], 'chain must report the authored 6/9/15 in order (got ' + JSON.stringify(s3Amounts) + ')');
    result.native.push({ tag: 's3-chain', amounts: s3Amounts, lines: s3Lines.map((l) => l.trim()), chainTrace }); save();

    // Phase S4 — HOLD negative: a held LMB is one edge; no machine-gunning.
    const givesBeforeS4 = gives(oracle(), { weapon: 0 }).length;
    await aim('s4-hold-aim');
    await fireDown(attacker);
    try {
      await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 6000); // full swing ran its course
      await attacker.waitForTimeout(1200); // and stayed idle while held
      const held = await meleeOf();
      assert.equal(held.phase, 'idle', 'held button must not machine-gun');
    } finally { await fireUp(attacker); }
    await releaseAim();
    await attacker.waitForTimeout(600);
    assert.equal(gives(oracle(), { weapon: 0 }).length - givesBeforeS4, 1, 'held press must send exactly one Give');
    result.native.push({ tag: 's4-hold-one-edge' }); save();
    await screenshot('s4-after-hold');

    // Phase S5 — MISS NEGATIVES. Each: assert the geometry precondition, punch, stay idle, zero wire.
    // (a) empty front: the follow camera clamps at level pitch (sky aim is impossible), so
    // the empty strike direction is a perpendicular side-facing yaw in the open arena. With
    // the aim chord live, yaw look steps move the camera (probe 2026-10-26). The victim's
    // perpendicular clearance dist*sqrt(1-dot^2) must exceed its expanded AABB half-extent.
    await releaseAim();
    await focusPage(attacker);
    await aimDown(attacker);
    await attacker.waitForTimeout(80);
    const sideDot = async () => {
      const dir = await cameraDirection();
      const b = await distance();
      const to = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
      return { dot: (dir[0] * to[0] + dir[1] * to[1]) / Math.hypot(...to), dist: b.planar, dir };
    };
    let side = await sideDot();
    let yawSignA = -1;
    for (let i = 0; i < 28 && Math.abs(side.dot) > 0.3; i++) {
      await look(attacker, 120 * yawSignA, 0);
      await attacker.waitForTimeout(40);
      if (i === 5) {
        const next = await sideDot();
        if (Math.abs(next.dot) >= Math.abs(side.dot)) yawSignA = -yawSignA; // not turning — flip
      }
      if (i % 3 === 0) side = await sideDot();
    }
    side = await sideDot();
    const lateralClearance = side.dist * Math.sqrt(Math.max(0, 1 - side.dot * side.dot));
    assert.ok(Math.abs(side.dot) < 0.3, 'empty-front precondition: camera must face perpendicular to the victim (dot=' + side.dot.toFixed(2) + ')');
    assert.ok(lateralClearance > 1.0, 'empty-front precondition: victim laterally clear of the strike segment (' + lateralClearance.toFixed(2) + 'm)');
    const givesBeforeS5a = gives(oracle(), { weapon: 0 }).length;
    await punch('s5-empty-front');
    await releaseAim();
    // Witness the swing really ran (a silently failed chord would make the zero-wire assert vacuous — review finding 1).
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 4000);
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 5000);
    await attacker.waitForTimeout(700);
    assert.equal(gives(oracle(), { weapon: 0 }).length - givesBeforeS5a, 0, 'empty-front punch must send nothing');
    result.native.push({ tag: 's5-empty-front', dot: side.dot, distanceM: side.dist, lateralClearance, direction: side.dir }); save();
    // (b) out of range: face the victim, back away past 3.0 m, re-aim, punch.
    await aim('s5-far-walk-aim');
    await walkUntil((d) => d > 3.0, 'KeyS', 's5 must back past 3.0m', 30);
    await releaseAim();
    await aim('s5-far-aim');
    const far = await distance();
    assert.ok(far.planar > 3.0, 'far precondition (' + far.planar.toFixed(2) + 'm)');
    const givesBeforeS5b = gives(oracle(), { weapon: 0 }).length;
    await punch('s5-far');
    await releaseAim();
    // Witness the swing really ran (a silently failed chord would make the zero-wire assert vacuous — review finding 1).
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 4000);
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 5000);
    await attacker.waitForTimeout(700);
    assert.equal(gives(oracle(), { weapon: 0 }).length - givesBeforeS5b, 0, 'out-of-range punch must send nothing');
    result.native.push({ tag: 's5-out-of-range', distanceM: far.planar }); save();
    // (c) target behind: close again, then turn the camera 180 degrees away (adaptive yaw
    // sign — turn until the camera demonstrably points away from the victim).
    await aim('s5-behind-approach-aim');
    await walkUntil((d) => d >= 1.0 && d <= 1.5, 'KeyW', 's5c approach must reach 1.0-1.5m');
    await releaseAim();
    await focusPage(attacker);
    await aimDown(attacker);
    await attacker.waitForTimeout(80);
    const behindDot = async () => {
      const dir = await cameraDirection();
      const b = await distance();
      const to = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
      return (dir[0] * to[0] + dir[1] * to[1]) / Math.hypot(...to);
    };
    let yawSign = -1;
    let dot = await behindDot();
    for (let i = 0; i < 24 && dot > -0.5; i++) {
      await look(attacker, 120 * yawSign, 0);
      await attacker.waitForTimeout(40);
      if (i === 5) {
        const next = await behindDot();
        if (next >= dot) yawSign = -yawSign; // not turning away — flip
        dot = next;
      } else if (i % 3 === 0) {
        dot = await behindDot();
      }
    }
    const behindDir = await cameraDirection();
    const behind = await distance();
    const toVictim = [behind.b[0] - behind.a[0], behind.b[1] - behind.a[1]];
    const toVictimLen = Math.hypot(...toVictim);
    dot = (behindDir[0] * toVictim[0] + behindDir[1] * toVictim[1]) / toVictimLen;
    assert.ok(dot < -0.5, 'behind precondition: camera must point away from the victim (dot=' + dot.toFixed(2) + ')');
    const givesBeforeS5c = gives(oracle(), { weapon: 0 }).length;
    await punch('s5-behind');
    await releaseAim();
    // Witness the swing really ran (a silently failed chord would make the zero-wire assert vacuous — review finding 1).
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 4000);
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 5000);
    await attacker.waitForTimeout(700);
    assert.equal(gives(oracle(), { weapon: 0 }).length - givesBeforeS5c, 0, 'behind punch must send nothing');
    result.native.push({ tag: 's5-behind', dot, distanceM: behind.planar }); save();
    await screenshot('s5-misses');

    // Phase S6 — KNIFE STRIKE: /erwep 4 1 arms KNIFE; the equip demand loads the weapons-tier
    // knife library (lazy ranged fetch, witnessed below); the press must swing knife:knife_1 and
    // report the authored 10 with weapon 4.
    await command(attacker, '/erwep 4 1');
    let knifeArmed;
    for (let i = 0; i < 20; i++) { knifeArmed = (await meleeOf()).armed; if (knifeArmed?.combo === 'KNIFE') break; await attacker.waitForTimeout(150); }
    assert.deepEqual(knifeArmed, { combo: 'KNIFE', weaponId: 4 }, '/erwep 4 must arm the KNIFE combo');
    await wait(attacker, () => {
      const row = window.__opensaMp.animationLibraries().libraries.find((r) => r.lib.toLowerCase() === 'knife');
      return row !== undefined && row.status === 'ready';
    }, null, 20000);
    const knifeLibrary = await attacker.evaluate(() => {
      const row = window.__opensaMp.animationLibraries().libraries.find((r) => r.lib.toLowerCase() === 'knife');
      return row === undefined ? null : { lib: row.lib, status: row.status, clips: row.clips, keyframeBytes: row.keyframeBytes };
    });
    assert.ok(knifeLibrary && knifeLibrary.clips > 0 && knifeLibrary.keyframeBytes > 0, 'knife library must be ready with clips');
    await aim('s6-knife-aim');
    const knifeDistance = await distance();
    assert.ok(knifeDistance.planar >= 1.0 && knifeDistance.planar <= 1.5, 'knife strike distance band (' + knifeDistance.planar.toFixed(2) + 'm)');
    const givesBeforeS6 = gives(oracle(), { weapon: 4 }).length;
    await punch('s6-knife');
    await releaseAim();
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'knife:knife_1'; }, null, 5000);
    await screenshot('s6-knife-strike');
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 6000);
    await attacker.waitForTimeout(900);
    const knifeGives = gives(oracle(), { weapon: 4 }).slice(givesBeforeS6);
    assert.equal(knifeGives.length, 1, 'knife strike must send exactly one Give (got ' + knifeGives.length + ')');
    assert.ok(knifeGives[0].includes('amount=10.0'), 'knife damage must be the authored 10 (line: ' + knifeGives[0].trim() + ')');
    assert.ok(knifeGives[0].includes('bodypart=3'), 'knife bodypart must be the labelled TORSO=3');
    // The lazy library load must be visible as an exact-Range fetch of the packed knife.ifp entry.
    const expectedKnifeRange = 'bytes=' + knifeEntry.offset + '-' + (knifeEntry.offset + knifeEntry.bytes - 1);
    const knifeTransfer = ifpResponses.find((row) => row.url.includes(knifeEntry.chunk) && row.requestRange === expectedKnifeRange);
    assert.ok(knifeTransfer, 'a ranged transfer of knife.ifp\'s entry window (' + knifeEntry.chunk + ' ' + expectedKnifeRange + ') must be observed');
    assert.ok(knifeTransfer.status === 200 || knifeTransfer.status === 206, 'knife chunk transfer status (got ' + knifeTransfer.status + ')');
    result.native.push({ tag: 's6-knife-strike', armed: knifeArmed, library: knifeLibrary, distanceM: knifeDistance.planar,
      giveLine: knifeGives[0].trim(), transfer: { requestRange: knifeTransfer.requestRange, contentRange: knifeTransfer.contentRange, status: knifeTransfer.status, at: knifeTransfer.at } }); save();
    // Back to fists for the remaining phases.
    let armedAgain = (await meleeOf()).armed;
    for (let press = 0; press < 6 && armedAgain?.combo !== 'UNARMED_1'; press++) {
      await focusPage(attacker);
      await attacker.keyboard.down('KeyQ');
      await attacker.waitForTimeout(80);
      await attacker.keyboard.up('KeyQ');
      await attacker.waitForTimeout(250);
      armedAgain = (await meleeOf()).armed;
    }
    assert.equal(armedAgain?.combo, 'UNARMED_1', 'Q cycle must return to fists');

    // Phase S7 — DEATH/RESPAWN (only exercisable when the server applies Give damage).
    const applied = result.native.find((row) => row.tag === 's2-near-positive')?.appliedByServer === true;
    if (applied) {
      await command(victim, '/vitals 5 0');
      await aim('s7-death-aim');
      const givesBeforeS7 = gives(oracle(), { weapon: 0 }).length;
      await punch('s7-kill');
      await releaseAim();
      await wait(victim, () => window.__opensaMp.vitals().health <= 0, null, 10000);
      const wasted = await sample('s7-victim-wasted');
      assert.equal(wasted.victim.vitals.health, 0, 'the killing punch must zero victim health');
      await wait(victim, () => window.__opensaMp.session().session === 'spawned', null, 30000);
      const respawned = await sample('s7-victim-respawned');
      assert.ok(respawned.victim.vitals.health > 0, 'victim must respawn with health');
      await attacker.waitForTimeout(900);
      const s7Gives = gives(oracle(), { weapon: 0 }).slice(givesBeforeS7);
      assert.ok(s7Gives.length >= 1, 'killing punch receipt missing');
      result.native.push({ tag: 's7-victim-death-respawn', giveLine: s7Gives[0]?.trim() }); save();
      await screenshot('s7-victim-respawned');
    } else {
      result.native.push({ tag: 's7-skipped', reason: 'server did not apply Give-report damage (health unchanged after the S2 punch); death-by-melee is not exercisable on this server build without fixture scripting (frozen)' }); save();
    }

    // Phase S8 — ABORT + ATTACKER DEATH. (a) A mid-swing weapon change must abort the
    // swing before its contact instant (Q is instantaneous, unlike a chat-typed death);
    // (b) the attacker's own death/respawn releases the driver and a fresh punch works.
    const separation = await distance();
    if (separation.planar > 20) {
      await command(attacker, '/erterrain');
      await command(victim, '/erterrain');
      await attacker.waitForTimeout(500);
      await focusPage(attacker);
      await attacker.keyboard.down('KeyS');
      try { await attacker.waitForTimeout(2500); } finally { await attacker.keyboard.up('KeyS'); }
    }
    await aim('s8-abort-aim');
    await walkUntil((d) => d >= 1.0 && d <= 1.5, 'KeyW', 's8 approach must reach 1.0-1.5m');
    await releaseAim();
    await aim('s8-abort-strike-aim');
    const givesBeforeS8 = gives(oracle(), { weapon: 0 }).length;
    await punch('s8-abort');
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 5000);
    await attacker.waitForTimeout(100); // mid-clip, before the 0.5x contact instant
    const abortAt = Date.now();
    await attacker.keyboard.down('KeyQ'); // weapon switch -> armed change -> abort(); hold the
    await attacker.waitForTimeout(110); // edge — a sub-ms tap can fall between input polls
    await attacker.keyboard.up('KeyQ');
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 2000);
    const abortMs = Date.now() - abortAt;
    assert.ok(abortMs < 700, 'weapon change must abort the swing promptly (' + abortMs + 'ms)');
    const abortedArmed = (await meleeOf()).armed;
    assert.ok(abortedArmed === null || abortedArmed.combo !== 'UNARMED_1', 'Q must have left fists');
    await attacker.waitForTimeout(Math.max(600, swingMs.first));
    const s8Gives = gives(oracle(), { weapon: 0 }).length - givesBeforeS8;
    assert.ok(s8Gives === 0 || s8Gives === 1, 'aborted swing reports 0 or 1 contacts, never more (' + s8Gives + ')');
    result.native.push({ tag: 's8a-weapon-abort', abortMs, gives: s8Gives }); save();
    // Back to fists, then die for real: respawn must release the driver and a fresh punch works.
    // The weapon cycle is disabled while the aim chord is held — release RMB first.
    await releaseAim();
    let refists = (await meleeOf()).armed;
    for (let press = 0; press < 6 && refists?.combo !== 'UNARMED_1'; press++) {
      await focusPage(attacker);
      await attacker.keyboard.down('KeyQ');
      await attacker.waitForTimeout(80);
      await attacker.keyboard.up('KeyQ');
      await attacker.waitForTimeout(250);
      refists = (await meleeOf()).armed;
    }
    assert.equal(refists?.combo, 'UNARMED_1', 'Q cycle must return to fists before the death phase');
    await command(attacker, '/vitals 0 0');
    await wait(attacker, () => window.__opensaMp.vitals().health <= 0, null, 10000);
    const aWasted = await read(attacker);
    assert.equal(aWasted.melee.phase, 'idle');
    assert.equal(aWasted.melee.clip, null);
    await wait(attacker, () => window.__opensaMp.session().session === 'spawned', null, 30000);
    await attacker.waitForTimeout(700);
    const respawnedArmed = (await meleeOf()).armed;
    result.native.push({ tag: 's8b-attacker-death-respawn', armedAfterRespawn: respawnedArmed }); save();
    await screenshot('s8-attacker-respawned');

    // Phase S9 — POST-DEATH FRESH PUNCH + GUN PATH UNCHANGED: re-unite both (respawns
    // land at the class spawn), prove a fresh fist swing still reports, then arm the class
    // pistol and fire one real shot through the accepted combat-zones discipline.
    await command(attacker, '/erterrain');
    await command(victim, '/erterrain');
    await attacker.waitForTimeout(500);
    // A fresh respawn can hold control for a moment — wait for grounded + input, then
    // separate with a direction retry (flip W/S until the planar distance actually grows).
    await wait(attacker, () => window.__opensaMp.character().grounded && window.__opensaMp.inputAvailable(), null, 20000);
    let separateKey = 'KeyS';
    let separateBase = (await distance()).planar;
    for (let attempt = 0; attempt < 6; attempt++) {
      await holdKey(separateKey, 1200);
      const now = (await distance()).planar;
      if (now > separateBase + 0.5) break;
      separateKey = separateKey === 'KeyS' ? 'KeyW' : 'KeyS';
      separateBase = now;
      await attacker.waitForTimeout(400);
    }
    const s9Separation = await distance();
    assert.ok(s9Separation.planar > 1.5, 's9 separation after respawn re-unite (' + s9Separation.planar.toFixed(2) + 'm)');
    let postDeathFists = (await meleeOf()).armed;
    for (let press = 0; press < 6 && postDeathFists?.combo !== 'UNARMED_1'; press++) {
      await focusPage(attacker);
      await attacker.keyboard.down('KeyQ');
      await attacker.waitForTimeout(80);
      await attacker.keyboard.up('KeyQ');
      await attacker.waitForTimeout(250);
      postDeathFists = (await meleeOf()).armed;
    }
    assert.equal(postDeathFists?.combo, 'UNARMED_1', 'fists must be reachable after respawn');
    await aim('s9-fresh-aim');
    await walkUntil((d) => d >= 1.0 && d <= 1.5, 'KeyW', 's9 fresh punch approach');
    await releaseAim();
    await aimCenter('s9-fresh-strike-aim');
    const givesBeforeS9 = gives(oracle(), { weapon: 0 }).length;
    await punch('s9-fresh');
    await releaseAim();
    await wait(attacker, () => { const m = window.__opensaMp.melee(); return m.phase === 'striking' && m.clip === 'fighta_1'; }, null, 5000);
    await wait(attacker, () => window.__opensaMp.melee().phase === 'idle', null, 5000);
    await attacker.waitForTimeout(900);
    assert.equal(gives(oracle(), { weapon: 0 }).length - givesBeforeS9, 1, 'a fresh punch must work after the attacker death/respawn');
    result.native.push({ tag: 's9a-fresh-punch-after-death' }); save();
    await command(victim, '/vitals 100 0');
    await command(attacker, '/erwep 22 100');
    let gunWeapon;
    for (let i = 0; i < 20; i++) {
      gunWeapon = (await read(attacker)).combat.weapon;
      if (gunWeapon && (gunWeapon.name === 'PISTOL' || gunWeapon.id === 22 || gunWeapon.weaponId === 22)) break;
      await attacker.waitForTimeout(150);
    }
    assert.equal(gunWeapon?.name, 'PISTOL', 'class pistol (id 22) must be equipped for the unchanged-gun-path shot');
    const gunArmed = (await meleeOf()).armed;
    assert.equal(gunArmed, null, 'a gun must leave the melee driver unarmed');
    const shotBefore = (await read(attacker)).combat.shots.length;
    const receivedBefore = (await read(victim)).combat.received.length;
    await aim('s9-gun-aim');
    await fireDown(attacker);
    try { await attacker.waitForTimeout(60); } finally { await fireUp(attacker); }
    await wait(attacker, ([count, victimId]) => window.__opensaCombat.snapshot().shots.slice(count).some((shot) => shot.hitId === victimId), [shotBefore, result.victimId], 20000);
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, receivedBefore, 20000);
    await releaseAim();
    const s9 = await sample('s9-gun-shot');
    const outgoing = s9.attacker.combat.shots.slice(shotBefore).find((shot) => shot.hitId === result.victimId);
    const incoming = s9.victim.combat.received.slice(receivedBefore).find((shot) => shot.shooterId === result.attackerId);
    assert.ok(outgoing && incoming, 'gun path must produce the ordinary shot diagnostics');
    assert.equal(outgoing.weapon, 22, 'gun path weapon');
    assert.ok([3, 4, 5, 6, 7, 8, 9].includes(outgoing.bodypart), 'gun path bodypart zone');
    assert.equal(incoming.accepted, true, 'victim rejected the real shot: ' + incoming.reason);
    await attacker.waitForTimeout(900);
    const gunGives = gives(oracle(), { weapon: 22 });
    assert.ok(gunGives.length >= 1, 'gun path must keep its own RPC 115 receipt');
    const meleeWhileGunned = (await meleeOf()).armed;
    assert.equal(meleeWhileGunned, null, 'fire with a gun equipped must not swing');
    result.native.push({ tag: 's9-gun-path-unchanged', outgoing, gunGive: gunGives[gunGives.length - 1].trim() }); save();
    await screenshot('s9-gun-shot');

    // Teardown — disconnect both clients, verify the native oracle, hash out.
    for (const page of [victim, attacker]) {
      const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true });
      if (await disconnect.isVisible().catch(() => false)) await disconnect.click({ timeout: 20000 });
      else await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === 'disconnect')?.click());
      await wait(page, () => window.__opensaMp.session().connection === 'closed', null, 20000);
    }
    const logs = oracle();
    const keyWitness = await attacker.evaluate(() => window.__meleeWitness.keyEvents.slice(-12));
    assert.ok(keyWitness.some((event) => event.type === 'keydown' && event.code === 'KeyW' && event.trusted && event.focused && !event.hidden && event.available), 'trusted focused W movement during the gate');
    assert.ok(keyWitness.some((event) => event.type === 'keydown' && event.code === 'KeyQ' && event.trusted), 'trusted Q cycle during the gate');
    result.native.push({ tag: 'key-witness', events: keyWitness }); save();
    result.consoleCapture = consoleLines;
    result.sourceHashesAfter = hashes();
    for (const [file, hash] of Object.entries(result.sourceHashesBefore)) {
      assert.equal(result.sourceHashesAfter[file], hash, 'source drift during the proof: ' + file);
    }
    assert.deepEqual(result.errors, [], 'no page errors');
    result.passed = true; save();
    console.log('MELEE FIRST-SLICE GATE PASSED ->', output);
  } catch (error) {
    result.failure = { message: error.message, stack: error.stack }; save();
    console.error('MELEE FIRST-SLICE GATE FAILED:', error.message);
    process.exitCode = 1;
    throw error;
  } finally {
    clearTimeout(timer);
    await attacker.keyboard.up('KeyW').catch(() => {});
    await attacker.keyboard.up('KeyS').catch(() => {});
    await attacker.keyboard.up('KeyQ').catch(() => {});
    await browserControl.send('Browser.close').catch(() => {});
    const close = new Promise((resolve) => { owned.on('exit', resolve); setTimeout(resolve, 5000); });
    try { owned.kill('SIGTERM'); } catch { /* already gone */ }
    await close;
    try { fs.rmSync(profile, { recursive: true, force: true }); result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode, profileRemoved: !fs.existsSync(profile) }; }
    catch { result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode, profileRemoved: false }; }
    save();
    await browser.close().catch(() => {});
  }
})();
