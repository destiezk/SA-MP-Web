/** Owner-directed RPC 86/87 LOCAL animation lifecycle proof: death/respawn clear,
 * vehicle-seat drop and skin-change retention on the local ped. Two actual browser
 * players; the scripted victim dies through the real mouse-fired gun path (accepted
 * combat-zones pattern), then real keyboard input only. Native server oracle,
 * advancing HAnim geometry, inspected screenshots. No fixture/server edits, no
 * synthetic pose/packet/vitals writes. Loopback-only.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-owner-anim-lifecycle-browser.cjs');
  console.log('Two actual clients on the ordinary fixture. Phases: scripted baseline + locomotion');
  console.log('suspension; /vitals 5 + real mouse-fired fatal torso shot -> wasted clears the local');
  console.log('script; auto respawn replays nothing, control returns and a fresh /pedanim advances;');
  console.log('/heldskin 101 retains the playing script on the new rig; /vcsetup + real Enter drops');
  console.log('the script to the seat owner and it never resurrects after exit.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.');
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
  files.push('samp-web/scripts/verify-owner-anim-lifecycle-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Lifecycle proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/owner-anim-lifecycle-browser');
fs.mkdirSync(output, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  scope: 'Two actual clients: local owner-directed RPC86 lifecycle only — death/respawn clear (real mouse-fired fatal torso shot), vehicle-seat drop (real Enter), skin-change retention (/heldskin 101). No native interruption semantics, packet207, ClearAnimations vehicle-removal or RPC89 claims.',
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
const planar = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

(async () => {
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-owner-anim-life-'));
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
  for (const page of [attacker, victim]) {
    await page.setViewportSize({ width: 1280, height: 800 });
    page.on('pageerror', (error) => { result.errors.push({ page: page === attacker ? 'attacker' : 'victim', message: error.message, stack: error.stack }); save(); });
  }
  await victim.addInitScript(() => {
    window.__ownerAnimWitness = { keyEvents: [] };
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, (event) => {
      if (event.code !== 'KeyW') return;
      window.__ownerAnimWitness.keyEvents.push({ type, code: event.code, trusted: event.isTrusted,
        hidden: document.hidden, focused: document.hasFocus(), available: window.__opensaMp?.inputAvailable(), utc: Date.now() });
    }, true);
  });
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
  const read = (page) => page.evaluate(() => ({
    id: window.__opensaMp.mp.localPlayerId(),
    session: window.__opensaMp.session(),
    character: window.__opensaMp.character(),
    appearance: window.__opensaMp.appearance(),
    enter: window.__opensaMp.enterState(),
    vitals: window.__opensaMp.vitals(),
    scripted: window.__opensaMp.localScriptedAnimation(),
    animation: window.__opensaMp.animation(),
    bones: window.__opensaMp.localBones(),
    combat: window.__opensaCombat.snapshot(),
    vehicles: [...window.__opensaMp.mp.vehiclesOf().values()].map((vehicle) => ({ id: vehicle.VehicleID, model: vehicle.ModelID })),
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), victim: await read(victim) };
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
    await victim.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(name); save();
  };
  const holdKey = async (code, ms) => {
    await focusPage(victim);
    await victim.keyboard.down(code);
    await victim.waitForTimeout(ms);
    await victim.keyboard.up(code);
    await victim.waitForTimeout(250);
  };
  const boot = async (page, nickname) => {
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click({ timeout: 45000 });
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot && !!window.__opensaCamera?.snapshot && !!window.__opensaMarkers?.camera, null, 180000);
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
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.appearance().renderedSkin === 0, null, 60000);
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
  // Holds real RMB from convergence through fire() — releasing aim between the two lets
  // the camera drift and the real shot fly along a stale direction.
  const aim = async (bodypart, label, maxSteps = 24) => {
    await focusPage(attacker);
    await attacker.evaluate(() => document.activeElement?.blur());
    await aimDown(attacker);
    await attacker.waitForTimeout(100);
    const measurements = [];
    try {
      for (let step = 0; step < maxSteps; step++) {
        const view = await sight(bodypart);
        assert.ok(view, label + ': target has no actual native sphere for bodypart' + bodypart);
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
        measurements.push({ step, zone: view.zone, miss, along, weapon: view.weapon, controlsEnabled: view.weapon?.controlsEnabled });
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
    throw new Error(label + ': real pointer aiming did not converge on the native zone');
  };
  const fire = async (label) => {
    const before = await read(attacker);
    const receivedBefore = (await read(victim)).combat.received.length;
    // RMB aim stays held from aim(); the LMB press publishes the true 3-button chord.
    await fireDown(attacker);
    try { await attacker.waitForTimeout(60); } finally { await fireUp(attacker); }
    await wait(attacker, ([count, victimId]) => window.__opensaCombat.snapshot().shots.slice(count).some((shot) => shot.hitId === victimId), [before.combat.shots.length, result.victimId], 20000);
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, receivedBefore, 20000);
    const row = await sample(label);
    const outgoing = (await attacker.evaluate(() => window.__opensaCombat.snapshot().shots)).slice(before.combat.shots.length).find((shot) => shot.hitId === result.victimId);
    const incoming = row.victim.combat.received.slice(receivedBefore).find((shot) => shot.shooterId === result.attackerId);
    assert.ok(outgoing && incoming, label + ': missing actual outgoing/received shot diagnostics');
    assert.equal(outgoing.weapon, 22, label + ': expected actual class0 pistol');
    assert.ok([3, 4, 5, 6, 7, 8, 9].includes(outgoing.bodypart), label + ': shot has no classified native zone');
    assert.equal(incoming.accepted, true, label + ': victim rejected real shot: ' + incoming.reason);
    result.native.push({ tag: 'fatal-shot', bodypart: outgoing.bodypart, outgoing, incoming }); save();
    await aimUp(attacker);
    return row;
  };
  const armY = (bones) => Math.min(bones.rForearm[1], bones.lForearm[1]);
  try {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    result.attackerName = 'AnimLifeA' + suffix;
    result.victimName = 'AnimLifeV' + suffix; save();
    await boot(attacker, result.attackerName);
    await boot(victim, result.victimName);
    result.attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
    result.victimId = (await sample('s0-two-real-players')).victim.id;
    // Arena separation exactly like the accepted combat-zones gate: the attacker backs
    // away with real keyboard S while the (soon scripted) victim stays at the spawn.
    await command(attacker, '/wtime 12');
    await command(attacker, '/weather 0');
    await command(attacker, '/erterrainview');
    await focusPage(attacker);
    await attacker.keyboard.down('s');
    try { await attacker.waitForTimeout(2500); } finally { await attacker.keyboard.up('s'); }
    await command(attacker, '/camoff');
    await attacker.waitForTimeout(700);
    await wait(attacker, (id) => window.__opensaCombat.snapshot().targets.some((target) => target.playerId === id && target.zones.length === 12), result.victimId, 30000);
    const attackerPosition = await attacker.evaluate(() => window.__opensaMp.character().position);
    const separated = await sample('s0-arena-separation');
    const separation = planar(separated.victim.character.position, attackerPosition);
    result.separation = separation; save();
    assert.ok(separation > 3 && separation < 9, 'real keyboard separation did not produce a clear native arena (' + separation.toFixed(2) + 'm)');
    // The class pistol is granted but not auto-equipped by this build; arm it with the
    // real weapon-cycle key (fallback: the native SetPlayerArmedWeapon fixture command).
    await focusPage(attacker);
    await attacker.keyboard.down('KeyQ');
    await attacker.waitForTimeout(150);
    await attacker.keyboard.up('KeyQ');
    await attacker.waitForTimeout(550);
    if (!(await attacker.evaluate(() => window.__opensaCombat.snapshot().weapon?.name === 'PISTOL'))) {
      await command(attacker, '/armed 22');
      await attacker.waitForTimeout(500);
    }
    await wait(attacker, () => { const w = window.__opensaCombat.snapshot().weapon; return w?.name === 'PISTOL' && w.clip > 0 && !w.reloading; }, null, 10000);
    result.attackerArmed = await attacker.evaluate(() => window.__opensaCombat.snapshot().weapon); save();

    // Phase S1 — scripted baseline on the victim (grounded idle first, like the accepted gate).
    await wait(victim, () => window.__opensaMp.animation()?.clip === 'idle_stance' && window.__opensaMp.character().grounded, null, 30000);
    await victim.waitForTimeout(300);
    const idle = await sample('s1-idle-baseline');
    assert.equal(idle.victim.scripted.clip, null, 'no script before the request');
    assert.ok(idle.victim.bones.rForearm && idle.victim.bones.lForearm, 'local ped must carry an animated skeleton');
    await command(victim, '/pedanim');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup', null, 10000);
    await victim.waitForTimeout(500);
    const applied = await sample('s1-handsup-applied');
    assert.deepEqual(applied.victim.scripted, { clip: 'handsup', freeze: false, lockX: true, lockY: false, loop: true, phase: 'playing', startedAt: applied.victim.scripted.startedAt, time: 0 });
    assert.equal(applied.victim.animation?.clip, 'handsup', 'local rig plays the scripted clip');
    const idleArmY = armY(idle.victim.bones);
    let peak = armY(applied.victim.bones);
    for (let i = 0; i < 12; i++) { await victim.waitForTimeout(120); peak = Math.max(peak, armY((await read(victim)).bones)); }
    result.native.push({ tag: 's1-pose-witness', idleForearmY: idleArmY, handsupPeakY: peak }); save();
    assert.ok(peak > idleArmY + 0.12, 'handsup must raise both forearms (peak ' + peak.toFixed(2) + ' vs idle ' + idleArmY.toFixed(2) + ')');
    const before = await read(victim);
    await holdKey('KeyW', 1200);
    const held = await sample('s1-w-held');
    const moved = planar(before.character.position, held.victim.character.position);
    assert.ok(moved < 0.15, 'scripted ped must not walk (moved ' + moved.toFixed(3) + 'm)');
    assert.equal(held.victim.scripted.clip, 'handsup');
    const keys = await victim.evaluate(() => window.__ownerAnimWitness.keyEvents);
    assert.ok(keys.some((event) => event.type === 'keydown' && event.trusted && event.focused && !event.hidden && event.available), 'trusted focused W down while scripted');
    result.native.push({ tag: 's1-w-held', movedMeters: moved }); save();
    await screenshot('s1-handsup-scripted');
    // The shooter clears only its own script (RPC 87 is per-player): the victim stays scripted.
    await command(attacker, '/animclear');

    // Phase S2 — death through the real mouse-fired gun path clears the local script.
    await command(victim, '/vitals 5 0');
    await wait(victim, () => Math.abs(window.__opensaMp.vitals().health - 5) < 0.025, null, 10000);
    const scriptedAtFive = await read(victim);
    assert.equal(scriptedAtFive.scripted.clip, 'handsup', 'victim must still be scripted at 5 HP');
    await aim(3, 'fatal-real-torso-shot');
    await fire('fatal-real-torso-shot');
    await wait(victim, () => window.__opensaMp.session().session === 'wasted', null, 20000);
    const wasted = await sample('s2-wasted');
    assert.equal(wasted.victim.vitals.health, 0, 'fatal shot must zero health');
    assert.equal(wasted.victim.scripted.clip, null, 'death must clear the retained local script');
    assert.notEqual(wasted.victim.animation?.clip, 'handsup', 'dead rig must leave the scripted clip');
    result.native.push({ tag: 's2-death-clear', scripted: wasted.victim.scripted, animationClip: wasted.victim.animation?.clip ?? null }); save();
    await screenshot('s2-wasted-script-cleared');

    // Phase S3 — respawn replays nothing, restores control, and a fresh script still works.
    await wait(victim, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 45000);
    const respawned = await sample('s3-respawned');
    assert.equal(respawned.victim.scripted.clip, null, 'respawn must not replay the pre-death script');
    assert.notEqual(respawned.victim.animation?.clip, 'handsup', 'respawned rig must not replay handsup');
    assert.equal(respawned.victim.appearance.renderedSkin, 0, 'victim respawns as CJ');
    await command(victim, '/erterrain');
    await wait(victim, () => window.__opensaMp.character().grounded && window.__opensaMp.animation()?.clip === 'idle_stance', null, 60000);
    const standing = await read(victim);
    await holdKey('KeyW', 1300);
    const walked = await sample('s3-walk-restored');
    const walkedMeters = planar(standing.character.position, walked.victim.character.position);
    assert.ok(walkedMeters > 0.8, 'respawned ped must walk again (moved ' + walkedMeters.toFixed(3) + 'm)');
    result.native.push({ tag: 's3-walk-restore', movedMeters: walkedMeters }); save();
    await screenshot('s3-respawned-no-replay');
    await command(victim, '/pedanim');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup', null, 10000);
    const reapplied = await read(victim);
    assert.ok(reapplied.scripted.startedAt > 0 && reapplied.scripted.phase === 'playing', 'fresh post-respawn script must play');
    const t1 = reapplied.animation.time;
    const duration = reapplied.animation.duration;
    let stepped = 0;
    for (let attempt = 0; attempt < 12 && stepped < 0.15; attempt++) {
      await victim.waitForTimeout(300);
      const now = await read(victim);
      assert.equal(now.animation.clip, 'handsup');
      stepped = (now.animation.time - t1 + duration) % duration;
    }
    assert.ok(stepped > 0.15, 'post-respawn script must advance (stepped ' + stepped + 's)');
    await command(victim, '/animclear');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === null, null, 10000);
    result.native.push({ tag: 's3-fresh-script', startedAt: reapplied.scripted.startedAt, steppedSeconds: stepped }); save();

    // Phase S4 — skin change while scripted: the engine retains the playing script on the new rig.
    await command(victim, '/pedanim');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup', null, 10000);
    const preSkin = await sample('s4-handsup-before-skin');
    assert.equal(preSkin.victim.animation?.clip, 'handsup');
    const skinPeakBefore = armY(preSkin.victim.bones);
    await command(victim, '/heldskin 101');
    await wait(victim, () => window.__opensaMp.appearance().renderedSkin === 101, null, 60000);
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup' && window.__opensaMp.animation()?.clip === 'handsup', null, 30000);
    const skinned = await sample('s4-skin-101-retained');
    assert.equal(skinned.victim.scripted.clip, 'handsup', 'skin change must retain the playing script');
    assert.equal(skinned.victim.animation?.clip, 'handsup', 'new rig must keep presenting the scripted clip');
    const s1time = skinned.victim.animation.time;
    const skinDuration = skinned.victim.animation.duration;
    let skinStepped = 0;
    for (let attempt = 0; attempt < 12 && skinStepped < 0.15; attempt++) {
      await victim.waitForTimeout(300);
      const now = await read(victim);
      assert.equal(now.animation.clip, 'handsup');
      skinStepped = (now.animation.time - s1time + skinDuration) % skinDuration;
    }
    assert.ok(skinStepped > 0.15, 'retained script must advance on the new rig (stepped ' + skinStepped + 's)');
    let skinPeak = armY(skinned.victim.bones);
    for (let i = 0; i < 12; i++) { await victim.waitForTimeout(120); skinPeak = Math.max(skinPeak, armY((await read(victim)).bones)); }
    assert.ok(skinPeak > skinPeakBefore - 0.2, 'retained arms-up pose must survive the rig swap (peak ' + skinPeak.toFixed(2) + ' vs pre-swap ' + skinPeakBefore.toFixed(2) + ')');
    await command(victim, '/animclear');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === null, null, 10000);
    let settled = armY((await read(victim)).bones);
    for (let i = 0; i < 8; i++) { await victim.waitForTimeout(120); settled = Math.min(settled, armY((await read(victim)).bones)); }
    assert.ok(settled < skinPeak - 0.1, 'clear must lower the forearms after the skin change (settled ' + settled.toFixed(2) + ' vs peak ' + skinPeak.toFixed(2) + ')');
    result.native.push({ tag: 's4-skin-retention', renderedSkin: skinned.victim.appearance.renderedSkin, steppedSeconds: skinStepped, peak: skinPeak, settled }); save();
    await screenshot('s4-skin-101-handsup-retained');

    // Phase S5 — vehicle-seat drop: real Enter hands the channel to the seat owner; no resurrection.
    await command(victim, '/vcsetup');
    await wait(victim, () => window.__opensaMp.character().grounded, null, 60000);
    await wait(victim, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((vehicle) => vehicle.ModelID === 560), null, 30000);
    // Walk within the 5 m server enter range of the spawned Sultan (fixed at 2443,-1655)
    // with real W, flipping to S if the camera faces away from the car.
    const carDistance = () => victim.evaluate(() => {
      const p = window.__opensaMp.character().position;
      return Math.hypot(p[0] - 2443, p[1] + 1655);
    });
    let approachKey = 'KeyW';
    for (let attempt = 0; attempt < 10; attempt++) {
      const beforeDistance = await carDistance();
      if (beforeDistance < 4) break;
      await holdKey(approachKey, 600);
      const afterDistance = await carDistance();
      if (attempt === 0 && afterDistance > beforeDistance) approachKey = 'KeyS';
    }
    const finalDistance = await carDistance();
    assert.ok(finalDistance < 4, 'could not walk within enter range of the vcsetup car (' + finalDistance.toFixed(2) + 'm)');
    await command(victim, '/pedanim');
    await wait(victim, () => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup', null, 10000);
    const preEntry = await sample('s5-handsup-before-enter');
    assert.equal(preEntry.victim.enter.busy, false);
    assert.equal(preEntry.victim.animation?.clip, 'handsup');
    await focusPage(victim);
    await victim.keyboard.down('Enter');
    try {
      await wait(victim, () => window.__opensaMp.enterState().busy === true, null, 20000);
      const dropped = await sample('s5-enter-busy-script-dropped');
      assert.equal(dropped.victim.scripted.clip, null, 'seat owner taking the channel must drop the retained script');
      result.native.push({ tag: 's5-seat-drop', animationClip: dropped.victim.animation?.clip ?? null }); save();
    } finally { await victim.keyboard.up('Enter'); }
    await wait(victim, () => window.__opensaMp.enterState().seated === true, null, 30000);
    const seated = await sample('s5-seated');
    assert.equal(seated.victim.scripted.clip, null, 'script must stay dropped while seated');
    assert.notEqual(seated.victim.animation?.clip, 'handsup', 'seated rig must present the seat owner, not the script');
    await screenshot('s5-seated-script-dropped');
    await focusPage(victim);
    // A sub-millisecond key tap can fall between per-frame input polls; hold the edge.
    await victim.keyboard.down('Enter');
    await victim.waitForTimeout(150);
    await victim.keyboard.up('Enter');
    await wait(victim, () => !window.__opensaMp.enterState().busy && !window.__opensaMp.enterState().seated, null, 45000);
    const exited = await sample('s5-exited');
    assert.equal(exited.victim.scripted.clip, null, 'the dropped script must not resurrect after exit');
    assert.notEqual(exited.victim.animation?.clip, 'handsup', 'exited rig must not replay handsup');
    await wait(victim, () => window.__opensaMp.character().grounded, null, 30000);
    const exitStanding = await read(victim);
    await holdKey('KeyW', 1200);
    let exitWalk = await read(victim);
    let exitWalkMeters = planar(exitStanding.character.position, exitWalk.character.position);
    if (exitWalkMeters < 0.5) {
      // The car may block the first direction; back out the other way.
      await holdKey('KeyS', 1200);
      exitWalk = await read(victim);
      exitWalkMeters = planar(exitStanding.character.position, exitWalk.character.position);
    }
    assert.ok(exitWalkMeters > 0.5, 'exited ped must walk again (moved ' + exitWalkMeters.toFixed(3) + 'm)');
    result.native.push({ tag: 's5-exit-no-resurrection', walkMeters: exitWalkMeters }); save();
    await screenshot('s5-exited-no-resurrection');

    // Teardown — clear every player's script, disconnect both clients, verify the native oracle.
    await command(victim, '/pedanimc');
    await victim.waitForTimeout(400);
    const logs = oracle();
    const oracleLines = {
      pedanim: logs.split('\n').filter((line) => line.includes(`[rpc] pedanim ${result.victimName} PED:handsup all`)).length,
      animclear: logs.split('\n').filter((line) => line.includes(`[rpc] animclear ${result.victimName}`)).length,
      pedanimc: logs.split('\n').filter((line) => line.includes(`[rpc] pedanimc ${result.victimName} all`)).length,
      fatalGive: logs.split('\n').filter((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=22')).length,
      fatalTake: logs.split('\n').filter((line) => line.includes(`[dmg] take ${result.victimId} from ${result.attackerId}`) && line.includes('weapon=22')).length,
      heldskin: logs.split('\n').filter((line) => line.includes(`[heldskin] player=${result.victimId} requested=101 actual=101`)).length,
      vcsetup: logs.split('\n').filter((line) => line.includes(`[vcsetup] player=${result.victimId}`) && line.includes('model=560')).length,
    };
    result.native.push({ tag: 'oracle', lines: oracleLines }); save();
    assert.ok(oracleLines.pedanim >= 4, 'native pedanim receipts missing (' + oracleLines.pedanim + ')');
    assert.ok(oracleLines.animclear >= 2, 'native animclear receipts missing');
    assert.equal(oracleLines.pedanimc, 1, 'native pedanimc receipt missing');
    assert.equal(oracleLines.fatalGive, 1, 'independent fatal shooter report missing');
    assert.ok(oracleLines.fatalTake >= 1, 'independent fatal victim report missing');
    assert.equal(oracleLines.heldskin, 1, 'native heldskin report missing');
    assert.equal(oracleLines.vcsetup, 1, 'native vcsetup report missing');
    for (const page of [victim, attacker]) {
      const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true });
      if (await disconnect.isVisible().catch(() => false)) await disconnect.click({ timeout: 20000 });
      else await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === 'disconnect')?.click());
      await wait(page, () => window.__opensaMp.session().connection === 'closed', null, 20000);
    }
    assert.deepEqual(result.errors, [], 'no page errors');
    result.passed = true; save();
  } catch (error) {
    try {
      result.failureState = {
        attackerCombat: await attacker.evaluate(() => window.__opensaCombat?.snapshot()),
        attackerInput: await attacker.evaluate(() => ({ session: window.__opensaMp?.session(), input: { available: window.__opensaMp?.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden } })),
        victimState: await victim.evaluate(() => ({ session: window.__opensaMp?.session(), vitals: window.__opensaMp?.vitals(), scripted: window.__opensaMp?.localScriptedAnimation?.() })),
      };
    } catch (captureError) { result.failureStateCaptureError = String(captureError); }
    save();
    throw error;
  } finally {
    clearTimeout(timer);
    await victim.keyboard.up('KeyW').catch(() => {});
    await victim.keyboard.up('KeyS').catch(() => {});
    await victim.keyboard.up('Enter').catch(() => {});
    await aimUp(attacker).catch(() => {});
    await fireUp(attacker).catch(() => {});
    await browserControl.send('Browser.close').catch(() => {});
    const exited = () => owned.exitCode !== null || owned.signalCode !== null;
    if (!exited()) owned.kill('SIGTERM');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!exited()) owned.kill('SIGKILL');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(exited(), 'Owned proof browser must exit');
    result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode };
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.teardown.profileRemoved = !fs.existsSync(profile);
    result.sourceHashesAfter = hashes();
    save();
  }
  assert.ok(result.passed, 'gate must pass');
  console.log('OWNER ANIMATION LIFECYCLE GATE PASSED ->', output);
})().catch((error) => {
  result.failure = String(error?.stack ?? error); save();
  try { oracle(); } catch (oracleError) { result.oracleFailure = String(oracleError); save(); }
  console.error('FAILED:', result.failure);
  process.exitCode = 1;
});
