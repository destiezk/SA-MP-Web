/** Two real browser players: native shotgun pellet aggregation and receiver regeneration.
 * One coarse packet 206 per trigger; the shooter reports aggregated RPC 115 damage and the
 * victim independently regenerates pellets against its bounded historical pose.
 * Only ordinary UI keyboard/pointer input and existing server commands drive gameplay.
 * Requires /wskillsetup road fixture plus current __opensaCombat diagnostics (pellets fields) and the ordinary local
 * app/assets/bridge/derby stack. Run sequentially.
 * Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-shotgun-browser.cjs');
  console.log('Two real browser players, actual RMB/pointer aiming and LMB shotgun triggers.');
  console.log('Checks pump close-range pellet aggregation, receiver-side regeneration damage, range falloff, SPAS12 pattern and one-coarse-206 wire discipline.');
  console.log('Requires the existing derby /wskillsetup road fixture. Run sequentially. Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/shotgun-browser).');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/shotgun-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const result = {
  startedAt: new Date().toISOString(),
  attackerName: 'ershotA' + suffix,
  victimName: 'wskillpeerSG' + suffix,
  scope: 'two actual browser players; native shotgun pellet aggregation (shooter) and independent receiver regeneration (victim); one coarse packet 206 per trigger',
  commands: [],
  samples: [],
  aims: [],
  cases: [],
  errors: [],
};
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const closeTo = (actual, expected, label, tol = 0.06) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: expected ~${expected}, actual ${actual}`);
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf-8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  result.serverOracle = { executable: 'docker', args };
  return stdout;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 900000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [attacker, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = async (page, text) => {
    await wait(page, (text) => [...document.querySelectorAll('button')].some((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0), text);
    await page.evaluate((text) => {
      const button = [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0);
      if (!button) throw new Error('Rendered enabled button disappeared: ' + text);
      button.click();
    }, text);
  };
  const command = async (page, text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ who: page === attacker ? 'attacker' : 'victim', text, at: new Date().toISOString() });
    await page.waitForTimeout(300);
  };
  const pointer = (page, type, button) => page.evaluate(([type, button]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, pointerType: 'mouse' })), [type, button]);
  const snapshot = (page) => page.evaluate(() => ({ combat: window.__opensaCombat.snapshot(), vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), appearance: window.__opensaMp.appearance(), camera: window.__opensaCamera.snapshot() }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), attacker: await snapshot(attacker), victim: await snapshot(victim) };
    result.samples.push(row); out(row); save(); return row;
  };
  const shot = async (page, name) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  };
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ nickname, message: error.message }); });
    await page.goto(appUrl.href);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await click(page, 'OK');
    await page.waitForFunction(() => !!window.__opensaCombat?.snapshot && !!window.__opensaMp?.vitals && !!window.__opensaCamera?.snapshot && !!window.__opensaMarkers?.camera, null, { timeout: 120000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.evaluate((nickname) => {
      const input = document.querySelector('input[placeholder="nickname"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, nickname);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, nickname);
    await page.waitForTimeout(100);
    await click(page, 'Connect');
    await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    const atArena = () => {
      const p = window.__opensaMp.character().position;
      return Math.hypot(p[0] - 2536, p[1] + 1692) < 8;
    };
    await command(page, '/erterrain');
    // The chat fill can race page UI focus: verify the teleport actually landed before
    // waiting on grounded (arena collision streams only after the move) and reissue once.
    if (!(await page.waitForFunction(atArena, null, { timeout: 10000 }).then(() => true, () => false))) {
      await command(page, '/erterrain');
      await wait(page, atArena);
    }
    await page.waitForFunction(() => window.__opensaMp.character().grounded, null, { timeout: 60000 });
  };
  const setVitals = async (health, armour) => {
    await command(victim, `/vitals ${health} ${armour}`);
    await wait(victim, ([health, armour]) => Math.abs(window.__opensaMp.vitals().health - health) < 0.025 && Math.abs(window.__opensaMp.vitals().armour - armour) < 0.025, [health, armour]);
  };
  const sight = (bodypart) => attacker.evaluate(({ playerId, bodypart }) => {
    const state = window.__opensaCombat.snapshot();
    const target = state.targets.find((target) => target.playerId === playerId);
    const zones = target?.zones.filter((zone) => zone.bodypart === bodypart) ?? [];
    if (!zones.length) return null;
    const direction = window.__opensaMarkers.camera.getWorldDirection(window.__opensaMarkers.camera.position.clone());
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
    const offsets = [[0,0,0], [.6,0,0], [-.6,0,0], [0,.6,0], [0,-.6,0], [0,0,.6], [0,0,-.6], [.4,.4,0], [-.4,-.4,0], [.4,-.4,0], [-.4,.4,0]];
    let best = null;
    for (const zone of zones) for (const offset of offsets) {
      const point = zone.center.map((v, axis) => v + offset[axis] * zone.radius);
      const intersections = target.zones.map((other) => ({ zone: other, distance: entry(c.position, point, other) })).filter((hit) => hit.distance !== null).sort((a,b) => a.distance - b.distance);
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
  const aim = async (bodypart, label, maxSteps = 24) => {
    await attacker.evaluate(() => document.activeElement?.blur());
    await pointer(attacker, 'pointerdown', 2);
    await attacker.waitForTimeout(100);
    const measurements = [];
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
      measurements.push({ step, zone: view.zone, aimPoint: view.aimPoint, otherZoneClearance: view.otherZoneClearance, miss, along });
      if (along > 0 && miss < view.zone.radius * 0.2) {
        result.aims.push({ label, bodypart, measurements }); save(); return view;
      }
      const movementX = Math.max(-120, Math.min(120, -wrap(desiredYaw - currentYaw) / 0.004));
      const movementY = Math.max(-120, Math.min(120, -(desiredPolar - currentPolar) / 0.004));
      await attacker.evaluate(([movementX, movementY]) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX, movementY })), [movementX, movementY]);
      await attacker.waitForTimeout(70);
    }
    result.aims.push({ label, bodypart, measurements }); save(); throw new Error(label + ': real pointer aiming did not converge on the native zone');
  };
  const armShotgun = async (weapon, ammo) => {
    await command(attacker, `/erwep ${weapon} ${ammo}`);
    await wait(attacker, (name) => (window.__opensaCombat.snapshot().slots ?? []).some((slot) => slot.name === name), weapon === 25 ? 'SHOTGUN' : 'SPAS12');
    await command(attacker, `/armed ${weapon}`);
    await wait(attacker, (name) => window.__opensaCombat.snapshot().weapon.name === name, weapon === 25 ? 'SHOTGUN' : 'SPAS12');
  };
  /** One real trigger. Returns the outgoing shot row + incoming decision for this shot. */
  const fireShotgun = async (label, weapon, perPellet) => {
    const before = await snapshot(attacker);
    const receivedBefore = (await snapshot(victim)).combat.received.length;
    await pointer(attacker, 'pointerdown', 0);
    try { await attacker.waitForTimeout(70); } finally { await pointer(attacker, 'pointerup', 0); }
    await wait(attacker, ([count, victimId]) => window.__opensaCombat.snapshot().shots.slice(count).some((shot) => shot.hitId === victimId), [before.combat.shots.length, result.victimId]);
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, receivedBefore);
    const row = await sample(label);
    const outgoingAll = row.attacker.combat.shots.slice(before.combat.shots.length).filter((shot) => shot.hitId === result.victimId);
    const incomingAll = row.victim.combat.received.slice(receivedBefore).filter((shot) => shot.shooterId === result.attackerId);
    assert.equal(outgoingAll.length, 1, label + ': one trigger must emit exactly one coarse shot');
    assert.equal(incomingAll.length, 1, label + ': the victim must receive exactly one coarse relay');
    const outgoing = outgoingAll[0];
    const incoming = incomingAll[0];
    assert.equal(outgoing.weapon, weapon, label + ': wrong weapon id on the wire row');
    assert.ok(outgoing.pellets, label + ': shooter aggregated no pellets');
    assert.ok(outgoing.pellets.count >= 1, label + ': close shotgun pellets must collide');
    assert.ok([3, 4, 5, 6, 7, 8, 9].includes(outgoing.bodypart), label + ': aggregated shot has no classified zone');
    assert.equal(incoming.accepted, true, label + ': victim rejected the real coarse relay: ' + incoming.reason);
    assert.ok(incoming.pellets, label + ': victim regenerated no pellets');
    const expectedDamage = Math.round(perPellet * incoming.pellets.count * 100) / 100;
    closeTo(incoming.healthBefore - incoming.healthAfter, expectedDamage, label + ' victim pellet damage', 0.02);
    result.cases.push({ label, weapon, outgoing, incoming, expectedDamage }); save();
    await pointer(attacker, 'pointerup', 2);
    return { outgoing, incoming };
  };
  let environment = null;
  try {
    await Promise.all([boot(attacker, result.attackerName), boot(victim, result.victimName)]);
    const initial = await sample('two-real-shotgun-players');
    result.attackerId = initial.attacker.localId;
    result.victimId = initial.victim.localId;
    environment = await attacker.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), worldTime: window.__opensaMp.mp.worldTime() }));
    await command(attacker, '/wtime 12');
    await command(attacker, '/weather 0');
    await command(victim, '/freeze');
    await command(attacker, '/erterrainview');
    await attacker.evaluate(() => document.activeElement?.blur());
    await attacker.keyboard.down('s');
    try { await attacker.waitForTimeout(2500); } finally { await attacker.keyboard.up('s'); }
    await command(attacker, '/camoff');
    await attacker.waitForTimeout(700);
    await wait(attacker, (id) => window.__opensaCombat.snapshot().targets.some((target) => target.playerId === id && target.zones.length === 12), result.victimId);
    const arena = await sample('close-arena');
    const closeDistance = Math.hypot(...arena.attacker.character.position.map((value, axis) => value - arena.victim.character.position[axis]));
    result.closeArenaDistance = closeDistance;
    assert.ok(closeDistance > 2.5 && closeDistance < 9 && arena.attacker.character.grounded, 'real keyboard separation did not produce a close native arena');

    await armShotgun(25, 30);

    await setVitals(100, 0);
    await aim(3, 'close-torso-pump');
    const close = await fireShotgun('close-torso-pump', 25, 3.3);
    assert.ok(close.outgoing.pellets.count >= 8, 'close pump shot should collide most pellets, got ' + close.outgoing.pellets.count);
    closeTo(close.incoming.healthAfter, 100 - Math.round(3.3 * close.incoming.pellets.count * 100) / 100, 'close victim health', 0.03);
    await shot(attacker, 'real-pump-close-crosshair');
    result.closeCase = { outgoingCount: close.outgoing.pellets.count, incomingCount: close.incoming.pellets.count, damage: close.expectedDamage };

    // SPAS12: eight-pellet pattern through the same real path, at the same close arena
    // before anyone moves (post-shot attacker locomotion is not part of this proof).
    await armShotgun(27, 30);
    await setVitals(100, 0);
    await aim(3, 'close-torso-spas');
    const spas = await fireShotgun('close-torso-spas', 27, 15 * 0.33);
    assert.equal(spas.outgoing.pellets.total, 8, 'SPAS must use the executable eight-pellet pattern');
    assert.ok(spas.outgoing.pellets.count >= 4, 'close SPAS shot should collide most pellets, got ' + spas.outgoing.pellets.count);
    await shot(attacker, 'real-spas-close-crosshair');
    result.spasCase = { outgoingCount: spas.outgoing.pellets.count, incomingCount: spas.incoming.pellets.count, damage: spas.expectedDamage };

    // Move both players through the bounded server road fixture before the far case.
    // The original native driveway can hide the victim behind authored collision during walking.
    // /wskillsetup selects its peer position by the ordinary proof nickname.
    await command(attacker, '/wskillsetup'); await command(victim, '/wskillsetup');
    for (const page of [attacker, victim]) await wait(page, () => { const row = window.__opensaMp.character(); return row.grounded && Math.abs(row.position[1] + 1663) < 2; });

    // Range falloff: the (never-aimed, never-fired) victim walks away while unfrozen —
    // the shooter stays put, so post-shot camera/locomotion drift cannot affect geometry.
    // Walk in adaptive bursts; try a lateral route when real native collision blocks progress.
    const separation = async () => {
      const s = await snapshot(attacker);
      const v = await snapshot(victim);
      return Math.hypot(...s.character.position.map((value, axis) => value - v.character.position[axis]));
    };
    await command(victim, '/unfreeze');
    const walkKeys = ['w', 'a', 'd', 's'];
    let walkDirection = 0;
    let farDistance = await separation();
    for (let burst = 0; burst < 10 && farDistance <= closeDistance + 4; burst++) {
      const before = farDistance;
      const walkKey = walkKeys[walkDirection];
      await victim.evaluate(() => document.activeElement?.blur());
      await victim.keyboard.down(walkKey);
      try { await victim.waitForTimeout(1500); } finally { await victim.keyboard.up(walkKey); }
      farDistance = await separation();
      result.walkBursts ??= []; result.walkBursts.push({ burst, walkKey, before, after: farDistance }); save();
      if (farDistance - before < 0.15) walkDirection = (walkDirection + 1) % walkKeys.length;
    }
    await command(victim, '/freeze');
    await wait(victim, () => window.__opensaCombat.snapshot().controlsEnabled === false);
    const farArena = await sample('far-arena');
    result.farArenaDistance = farDistance;
    assert.ok(farDistance > closeDistance + 4, 'victim did not walk away (close ' + closeDistance + ' far ' + farDistance + ')');
    await armShotgun(25, 30); // the SPAS case re-armed slot 27; the falloff case is the pump again
    await setVitals(100, 0);
    await attacker.waitForFunction(() => !window.__opensaCombat.snapshot().weapon.reloading, null, { timeout: 5000 }).catch(() => {});
    await aim(3, 'far-torso-pump');
    const far = await fireShotgun('far-torso-pump', 25, 3.3);
    assert.ok(far.incoming.pellets.count < close.incoming.pellets.count, 'native range falloff expected: far pellets ' + far.incoming.pellets.count + ' vs close ' + close.incoming.pellets.count);
    await shot(attacker, 'real-pump-far-crosshair');
    result.farCase = { outgoingCount: far.outgoing.pellets.count, incomingCount: far.incoming.pellets.count, damage: far.expectedDamage };

    await command(attacker, '/wtime ' + Math.floor(environment.worldTime / 60) % 24);
    await command(attacker, '/weather ' + environment.weather);
    environment = null;
    await click(attacker, 'Disconnect');
    await click(victim, 'Disconnect');
    await wait(attacker, () => window.__opensaMp.session().connection === 'closed');
    await wait(victim, () => window.__opensaMp.session().connection === 'closed');
    await sample('two-browser-disconnect');
    const oracle = captureOracle();
    for (const weapon of [25, 27]) {
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=' + weapon)), 'independent shooter aggregate report missing for weapon ' + weapon);
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] take ${result.victimId} from ${result.attackerId}`) && line.includes('weapon=' + weapon)), 'independent victim pellet report missing for weapon ' + weapon);
    }
    assert.ok(oracle.includes('[rpc] erwep'), 'independent weapon grant markers missing');
    assert.equal(result.errors.length, 0);
    result.completed = true; result.completedAt = new Date().toISOString(); save();
    out({ completed: true, outputDir: dir, cases: result.cases.length, close: result.closeCase, far: result.farCase, spas: result.spasCase });
  } catch (error) {
    result.failure = error.stack || String(error);
    await sample('failure-state').catch(() => {});
    await shot(attacker, 'failure-attacker').catch(() => {});
    await shot(victim, 'failure-victim').catch(() => {});
    if (environment) {
      await command(attacker, '/wtime ' + Math.floor(environment.worldTime / 60) % 24).catch(() => {});
      await command(attacker, '/weather ' + environment.weather).catch(() => {});
    }
    try { captureOracle(); } catch (oracleError) { result.serverOracleFailure = String(oracleError); }
    save(); out({ failure: result.failure }); process.exitCode = 1;
  } finally {
    clearTimeout(bound);
    await attacker.keyboard.up('s').catch(() => {});
    await pointer(attacker, 'pointerup', 0).catch(() => {});
    await pointer(attacker, 'pointerup', 2).catch(() => {});
    await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
