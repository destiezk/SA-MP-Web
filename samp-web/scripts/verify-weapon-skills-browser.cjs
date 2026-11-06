/** Two actual browser players: native skill RPCs, selected weapon rows and upper-body IFP playback.
 * Only normal UI, server native setters and pointer/keyboard input; telemetry is read-only.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-weapon-skills-browser.cjs');
  console.log('Existing app/assets/bridge/derby with /wskillsetup /wskill /wskillpeer /wskillcheck. Two browser players, explicit poor/std/pro pistol/deagle, native animations, real damage/cadence/reload and isolation.');
  console.log('Overrides OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR. Run sequentially. Bounded360s.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/weapon-skills-browser');
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
const ranges = new Map(Object.entries(manifest.entries).map(([name, row]) => [`${row.chunk}:bytes=${row.offset}-${row.offset + row.bytes - 1}`, name]));
const suffix = Date.now().toString().slice(-6);
fs.mkdirSync(dir, { recursive: true });
const result = { startedAt: new Date().toISOString(), attackerName: 'wskilluser' + suffix, victimName: 'wskillpeer' + suffix, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), scope: 'Explicit native RPC34 poor/std/pro weapon rows, real source IFP upper-body aiming/fire/reload, real two-browser damage/cadence/reload and per-player skill isolation. No native-client runtime comparison or full dual-weapon visual simulation claim.', commands: [], samples: [], cases: [], aims: [], requests: [], errors: [] };
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const out = (row) => console.log(JSON.stringify(row));
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const captureOracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(dir, 'server-oracle.log'), text); return text; };
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 360000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [attacker, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const pointer = (page, type, button) => page.evaluate(([type, button]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, pointerType: 'mouse' })), [type, button]);
  const command = async (page, text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ who: page === attacker ? 'attacker' : 'victim', text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300); };
  const snapshot = (page) => page.evaluate(() => ({ combat: window.__opensaCombat.snapshot(), animation: window.__opensaMp.animation(), rig: window.__opensaMp.rigPose(), vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), camera: window.__opensaCamera.snapshot() }));
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), attacker: await snapshot(attacker), victim: await snapshot(victim) }; result.samples.push(row); save(); out({ tag, attackerSkill: row.attacker.combat.weaponSkill, weaponAnimation: row.attacker.combat.weaponAnimation, victimHP: row.victim.vitals.health }); return row; };
  const screenshot = (page, name) => page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ nickname, message: error.message }); save(); });
    const requestRows = new Map();
    page.on('request', (request) => { if (!request.url().includes('/games/')) return; const range = request.headers().range; const file = new URL(request.url()).pathname.split('/').pop(); const row = { who: nickname, url: request.url(), range: range || null, entry: ranges.get(`${file}:${range}`) || null }; result.requests.push(row); requestRows.set(request, row); });
    page.on('response', (response) => { const row = requestRows.get(response.request()); if (row) row.status = response.status(); });
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
    await click(page, 'Run Extended SA [local only]'); const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaCombat && window.__opensaMp?.rigPose), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned'); await command(page, '/wskillsetup');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaCombat.snapshot().weaponSkill?.weaponId === 22);
  };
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
    // Aiming at a sphere's center can hit a nearer overlapping limb. Select a
    // visible point inside the requested actual sphere, then still use only
    // pointer motion to turn the real follow camera and weapon ray toward it.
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
  const aim = async (bodypart, label, maxSteps = 20, moving = false) => {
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
      measurements.push({ step, zone: view.zone, aimPoint: view.aimPoint, otherZoneClearance: view.otherZoneClearance, camera: view.camera, direction: view.direction, miss, along });
      if (along > 0 && miss < view.zone.radius * 0.2) {
        result.aims.push({ label, bodypart, measurements }); save(); return view;
      }
      const movementX = Math.max(-120, Math.min(120, -wrap(desiredYaw - currentYaw) / 0.004));
      const movementY = Math.max(-120, Math.min(120, -(desiredPolar - currentPolar) / 0.004));
      await attacker.evaluate(([movementX, movementY]) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX, movementY })), [movementX, movementY]);
      if (moving) await attacker.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
      else await attacker.waitForTimeout(70);
    }
    result.aims.push({ label, bodypart, measurements }); save(); throw new Error(label + ': real pointer aiming did not converge on the native zone');
  };
  const skillOn = (row, playerId, skillType) => row.combat.remoteSkills.find((skill) => skill.playerId === playerId && skill.skillType === skillType)?.level;
  const handDistance = (before, after) => Math.max(0, ...before.rig.bones.filter((bone) => /hand/i.test(bone.name)).map((bone) => { const next = after.rig.bones.find((other) => other.name === bone.name); return next ? Math.hypot(...bone.position.map((value, axis) => value - next.position[axis])) : 0; }));
  const expected = [
    { weapon: 22, type: 0, level: 0, tier: 'poor', group: 'colt45', clip: 17, bank: 'colt45.ifp', fire: 'colt45_fire', reload: 'colt45_reload', damage: 8.25 },
    { weapon: 22, type: 0, level: 1, tier: 'std', group: 'colt45', clip: 17, bank: 'colt45.ifp', fire: 'colt45_fire', reload: 'colt45_reload', damage: 8.25 },
    { weapon: 22, type: 0, level: 1000, tier: 'pro', group: 'colt45pro', clip: 34, bank: 'colt45.ifp', fire: 'colt45_fire', reload: 'colt45_reload', damage: 8.25 },
    { weapon: 24, type: 2, level: 0, tier: 'poor', group: 'pythonbad', clip: 7, bank: 'python.ifp', fire: 'python_fire_poor', reload: 'python_reload', damage: 23.1 },
    { weapon: 24, type: 2, level: 1, tier: 'std', group: 'python', clip: 7, bank: 'python.ifp', fire: 'python_fire', reload: 'python_reload', damage: 46.2 },
    { weapon: 24, type: 2, level: 1000, tier: 'pro', group: 'python', clip: 7, bank: 'python.ifp', fire: 'python_fire', reload: 'python_reload', damage: 46.2 },
  ];
  let environment = null;
  try {
    await Promise.all([boot(attacker, result.attackerName), boot(victim, result.victimName)]);
    let row = await sample('native-multiplayer-initial-default'); result.attackerId = row.attacker.localId; result.victimId = row.victim.localId;
    assert.equal(row.attacker.combat.weaponSkill.level, 999); assert.equal(row.attacker.combat.weaponSkill.tier, 'pro'); assert.equal(row.attacker.combat.weaponSkill.clipCapacity, 34); assert.equal(row.attacker.combat.weapon.clip, 34);
    assert.equal(row.victim.combat.weaponSkill.level, 999);
    assert.ok(!result.requests.some((request) => request.entry === 'python.ifp'), 'An unequipped deagle must not prefetch its animation bank');
    await wait(attacker, (id) => window.__opensaCombat.snapshot().targets.some((target) => target.playerId === id && target.zones.length === 12), result.victimId);
    environment = await attacker.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(attacker, '/weather 0'); await command(attacker, '/wtime 12'); await command(victim, '/freeze');
    await command(attacker, '/wskill 0 0'); await wait(attacker, () => window.__opensaCombat.snapshot().weaponSkill?.tier === 'poor');
    await command(attacker, '/wskillpeer 0 1'); await wait(victim, () => window.__opensaCombat.snapshot().weaponSkill?.tier === 'std');
    row = await sample('local-and-remote-skill-isolation');
    assert.equal(row.attacker.combat.weaponSkill.level, 0); assert.equal(row.victim.combat.weaponSkill.level, 1);
    assert.equal(skillOn(row.victim, result.attackerId, 0), 0); assert.equal(skillOn(row.attacker, result.victimId, 0), 1);
    for (const profile of expected) {
      const label = `${profile.weapon}-${profile.tier}`;
      await pointer(attacker, 'pointerup', 2); await pointer(attacker, 'pointerup', 0);
      await command(attacker, `/wskill ${profile.type} ${profile.level}`);
      await wait(victim, ([id, type, level]) => window.__opensaCombat.snapshot().remoteSkills.some((skill) => skill.playerId === id && skill.skillType === type && skill.level === level), [result.attackerId, profile.type, profile.level]);
      await command(attacker, '/resetw'); await command(attacker, `/erwep ${profile.weapon} ${profile.clip + 30}`); await command(attacker, `/armed ${profile.weapon}`);
      await wait(attacker, ([id, tier]) => { const skill = window.__opensaCombat.snapshot().weaponSkill; return skill?.weaponId === id && skill.tier === tier; }, [profile.weapon, profile.tier]);
      const idle = await snapshot(attacker);
      assert.equal(idle.combat.weaponSkill.animationGroup.toLowerCase(), profile.group);
      assert.equal(idle.combat.weaponSkill.clipCapacity, profile.clip); assert.equal(idle.combat.weapon.clip, profile.clip);
      await command(victim, '/vitals 500 0'); await aim(3, label);
      await wait(attacker, (name) => { const animation = window.__opensaCombat.snapshot().weaponAnimation; return animation.loaded && animation.mode === 'aim' && animation.clip === name; }, profile.fire);
      const aimed = await snapshot(attacker);
      const handMovement = handDistance(idle, aimed); result.poses ??= []; result.poses.push({ label, idle: idle.rig, aimed: aimed.rig, idleAnimation: idle.combat.weaponAnimation, aimAnimation: aimed.combat.weaponAnimation, handMovement }); save(); assert.ok(handMovement > 0.025, label + ': actual native hand bones must leave idle for aiming');
      await screenshot(attacker, label + '-horizontal-native-aim');
      const beforeVictim = await snapshot(victim); const beforeShots = aimed.combat.shots.length;
      await pointer(attacker, 'pointerdown', 0); await attacker.waitForTimeout(65); await pointer(attacker, 'pointerup', 0);
      await wait(attacker, (count) => window.__opensaCombat.snapshot().shots.length > count, beforeShots);
      await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, beforeVictim.combat.received.length);
      row = await sample(label + '-real-damage');
      const shot = row.attacker.combat.shots.slice(beforeShots).find((shot) => shot.hitId === result.victimId);
      const received = row.victim.combat.received.slice(beforeVictim.combat.received.length).find((shot) => shot.shooterId === result.attackerId);
      assert.ok(shot && received?.accepted, label + ': real shot must hit and be accepted'); assert.equal(shot.weapon, profile.weapon);
      assert.ok(Math.abs(beforeVictim.vitals.health - row.victim.vitals.health - profile.damage) < 0.035, label + ': victim must apply sender native skill damage');
      assert.equal(row.attacker.combat.weaponAnimation.bank, profile.bank); assert.equal(row.attacker.combat.weaponAnimation.loaded, true);
      // Actual pointer motion aims skyward for cadence so repeated rounds do not kill the observer.
      await attacker.evaluate(() => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX: 0, movementY: -400 })));
      await attacker.waitForTimeout(400);
      const cadenceBefore = await snapshot(attacker);
      await pointer(attacker, 'pointerdown', 0); await attacker.waitForTimeout(1800); await pointer(attacker, 'pointerup', 0);
      const cadenceAfter = await snapshot(attacker);
      const shots = cadenceAfter.combat.shots.slice(cadenceBefore.combat.shots.length);
      assert.ok(shots.length >= 2, label + ': held actual trigger must produce multiple accepted shots');
      const intervals = shots.slice(1).map((shot, i) => shot.at - shots[i].at);
      assert.ok(intervals.every((interval) => interval >= cadenceAfter.combat.weaponSkill.fireMs - 3), label + ': accepted cadence violates native timer');
      await attacker.waitForTimeout(cadenceAfter.combat.weaponSkill.fireMs + 80);
      await aim(3, label + '-reload-camera');
      await attacker.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
      await attacker.keyboard.down('KeyR'); await attacker.waitForTimeout(80); await attacker.keyboard.up('KeyR');
      await wait(attacker, (name) => { const row = window.__opensaCombat.snapshot(); return row.weapon.reloading && row.weaponAnimation.loaded && row.weaponAnimation.mode === 'reload' && row.weaponAnimation.clip === name; }, profile.reload);
      const reloadStart = await snapshot(attacker); const observedAt = Date.now();
      await attacker.waitForTimeout(130); const reloadMid = await snapshot(attacker);
      assert.ok(reloadMid.combat.weaponAnimation.time > reloadStart.combat.weaponAnimation.time, label + ': native reload animation must progress');
      await screenshot(attacker, label + '-native-reload');
      const expectedClip = Math.min(profile.clip, reloadStart.combat.weapon.reserve + reloadStart.combat.weapon.clip);
      // The wall-clock deadline can expire between rendered frames; require the actual ammo transfer too.
      await wait(attacker, (clip) => { const weapon = window.__opensaCombat.snapshot().weapon; return !weapon.reloading && weapon.clip === clip; }, expectedClip);
      const reloadEnd = await snapshot(attacker); const remainingObserved = Date.now() - observedAt;
      assert.ok(Math.abs(remainingObserved - reloadStart.combat.weaponPresentation.reloadRemainingMs) < 550, label + ': reload must use current native skill deadline');
      assert.equal(reloadEnd.combat.weapon.clip, Math.min(profile.clip, reloadStart.combat.weapon.reserve + reloadStart.combat.weapon.clip));
      result.cases.push({ label, profile, handMovement, shot, received, actualDamage: beforeVictim.vitals.health - row.victim.vitals.health, intervals, reloadStart: reloadStart.combat.weaponPresentation, reloadAnimationStart: reloadStart.combat.weaponAnimation, reloadAnimationMid: reloadMid.combat.weaponAnimation, remainingObserved, reloadEnd: reloadEnd.combat.weapon }); save();
      await screenshot(attacker, label + '-native-aim-reload'); await command(attacker, '/wskillcheck');
    }
    // Walking continues under the native upper-body aim layer; physics remains in control.
    await aim(3, 'walking-with-upper-body-aim'); const walkBefore = await snapshot(attacker);
    await attacker.keyboard.down('KeyW'); await attacker.waitForTimeout(500); const walking = await snapshot(attacker); await attacker.keyboard.up('KeyW');
    assert.ok(Math.hypot(walking.character.position[0] - walkBefore.character.position[0], walking.character.position[1] - walkBefore.character.position[1]) > 0.2);
    assert.ok(['walk_civi', 'run_civi'].includes(walking.animation.clip)); assert.equal(walking.combat.weaponAnimation.mode, 'aim'); assert.equal(walking.combat.weaponAnimation.loaded, true);
    result.walkingAim = walking; await screenshot(attacker, 'native-upper-body-aim-while-walking');
    await pointer(attacker, 'pointerup', 2); await command(attacker, '/resetw'); await wait(attacker, () => window.__opensaCombat.snapshot().weapon.name === null);
    await command(attacker, '/erwep 22 50'); await command(attacker, '/armed 22');
    await wait(attacker, () => window.__opensaCombat.snapshot().weaponSkill?.tier === 'pro');
    row = await sample('reset-weapons-preserves-server-skills'); assert.equal(row.attacker.combat.weaponSkill.level, 1000);
    for (const bank of ['colt45.ifp', 'python.ifp']) assert.ok(result.requests.some((request) => request.who === result.attackerName && request.entry === bank && request.range && request.status === 206), 'Native animation bank demand transfer missing ' + bank);
    await command(victim, '/unfreeze'); await command(attacker, '/weather ' + environment.weather); await command(attacker, '/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
    for (const page of [attacker, victim]) { await click(page, 'Disconnect'); await wait(page, () => window.__opensaMp.session().connection === 'closed'); }
    await wait(attacker, () => window.__opensaCombat.snapshot().remoteSkills.length === 0);
    row = await sample('disconnect-clears-server-skills'); assert.equal(row.attacker.combat.remoteSkills.length, 0); assert.equal(row.attacker.combat.weaponSkill?.level ?? null, null);
    await attacker.waitForTimeout(800); const logs = captureOracle();
    for (const name of [result.attackerName, result.victimName]) assert.ok(logs.includes('[part] ' + name), 'Normal disconnect missing ' + name);
    for (const marker of ['[wskillsetup]', '[wskill]', '[wskillcheck]', `[dmg] take ${result.victimId} from ${result.attackerId}`, `[dmg] give ${result.attackerId} to ${result.victimId}`]) assert.ok(logs.includes(marker), 'Existing server oracle missing ' + marker);
    assert.equal(result.cases.length, 6); assert.equal(result.errors.length, 0); result.complete = true; out({ complete: true, cases: result.cases.length, samples: result.samples.length, errors: result.errors });
  } catch (error) { result.failure = error.stack || String(error); out({ failure: result.failure }); process.exitCode = 1; await sample('failure-state').catch(() => {}); await screenshot(attacker, 'failure').catch(() => {}); }
  finally {
    for (const page of [attacker, victim]) { await pointer(page, 'pointerup', 0).catch(() => {}); await pointer(page, 'pointerup', 2).catch(() => {}); }
    if (await victim.evaluate(() => window.__opensaMp.session().connection === 'online').catch(() => false)) await command(victim, '/unfreeze').catch(() => {});
    if (environment) { await command(attacker, '/weather ' + environment.weather).catch(() => {}); await command(attacker, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [attacker, victim]) { const button = page.getByRole('button', { name: 'Disconnect', exact: true }); if (await button.isVisible().catch(() => false)) await button.click().catch(() => {}); }
    await attacker.waitForTimeout(800).catch(() => {}); try { captureOracle(); } catch (error) { result.cleanupOracleFailure = String(error); process.exitCode = 1; }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
