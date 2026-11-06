/** Two real browser players: native bone-zone aiming, armour, movement timing and death/respawn.
 * Only ordinary UI keyboard/pointer input and existing server commands drive gameplay.
 * No synthetic shooter, setLocalState/sendBulletSync calls, injected vitals/transforms or weapon events.
 * Requires current __opensaCombat diagnostics and ordinary local app/assets/bridge/derby. Run sequentially.
 * Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-combat-zones-browser.cjs');
  console.log('Two real browser players, actual RMB/pointer aiming and LMB pistol shots. Requires client combat diagnostics and existing local derby commands.');
  console.log('Checks native CJ, head/torso/leg reports, armour absorption/overflow, expired main-thread queue delivery, a moving victim/history match, death/respawn and disconnect.');
  console.log('Run sequentially. Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/combat-zones-browser).');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/combat-zones-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const result = { startedAt: new Date().toISOString(), attackerName: 'erzoneA' + suffix, victimName: 'erzoneV' + suffix, scope: 'two actual browser players and real weapon-system mouse aiming/firing; native bone-zone reports and bounded local timing/armour/death slices', commands: [], samples: [], aims: [], cases: [], errors: [] };
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const closeTo = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.035, `${label}: expected${expected}, actual${actual}`);
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  result.serverOracle = { executable: 'docker', args };
  return stdout;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 180000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [attacker, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 20000 });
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
  const snapshot = (page) => page.evaluate(() => ({ combat: window.__opensaCombat.snapshot(), vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), appearance: window.__opensaMp.appearance(), nativeCj: window.__opensaPlayerAttachments.localRoot.children[0]?.userData.nativeCj === true, camera: window.__opensaCamera.snapshot() }));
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
    await page.waitForFunction(() => !!window.__opensaCombat?.snapshot && !!window.__opensaMp?.vitals && !!window.__opensaPlayerAttachments?.localRoot && !!window.__opensaCamera?.snapshot && !!window.__opensaMarkers?.camera, null, { timeout: 120000 });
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
    await command(page, '/erterrain');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.appearance().renderedSkin === 0);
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
  const fire = async (bodypart, label) => {
    const before = await snapshot(attacker);
    const receivedBefore = (await snapshot(victim)).combat.received.length;
    await pointer(attacker, 'pointerdown', 0);
    try { await attacker.waitForTimeout(60); } finally { await pointer(attacker, 'pointerup', 0); }
    await wait(attacker, ([count, victimId]) => window.__opensaCombat.snapshot().shots.slice(count).some((shot) => shot.hitId === victimId), [before.combat.shots.length, result.victimId]);
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, receivedBefore);
    const row = await sample(label);
    const outgoing = row.attacker.combat.shots.slice(before.combat.shots.length).find((shot) => shot.hitId === result.victimId);
    const incoming = row.victim.combat.received.slice(receivedBefore).find((shot) => shot.shooterId === result.attackerId);
    assert.ok(outgoing && incoming, label + ': missing actual outgoing/received shot diagnostics');
    assert.equal(outgoing.weapon, 22, label + ': expected actual class0 pistol');
    if (bodypart !== null) assert.equal(outgoing.bodypart, bodypart, label + ': shooter resolved the wrong native zone');
    else assert.ok([3,4,5,6,7,8,9].includes(outgoing.bodypart), label + ': moving shot has no classified zone');
    assert.equal(incoming.accepted, true, label + ': victim rejected real shot: ' + incoming.reason);
    assert.equal(incoming.bodypart, outgoing.bodypart, label + ': victim resolved a different native zone');
    result.cases.push({ label, intendedBodypart: bodypart, bodypart: outgoing.bodypart, outgoing, incoming }); save();
    await pointer(attacker, 'pointerup', 2);
    return row;
  };
  const rejectQueuedShot = async () => {
    const label = 'expired-worker-to-main-shot';
    await setVitals(100, 0);
    await aim(3, label);
    const before = await sample(label + '-before');
    // Let earlier accepted reports reach the independent server oracle first.
    await attacker.waitForTimeout(250);
    const damageReports = (log, taking) => log.split('\n').filter((line) => line.includes(taking
      ? `[dmg] take ${result.victimId} from ${result.attackerId}`
      : `[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=22')).length;
    const oracleBefore = captureOracle();
    const marker = 'combat-queue-block-' + suffix;
    let signalTimeout;
    let onConsole;
    const started = new Promise((resolve, reject) => {
      onConsole = (message) => { if (message.text() === marker) resolve(); };
      victim.on('console', onConsole);
      signalTimeout = setTimeout(() => reject(new Error(label + ': main-thread block did not start')), 2500);
    });
    // Deliberately delay only the victim's main thread. Its network worker keeps
    // receiving actual packets and preserves their original receipt timestamps.
    // No game state, shot event, clock or health value is injected here.
    const blocking = victim.evaluate((marker) => {
      const startedAt = Date.now();
      const start = performance.now();
      console.log(marker);
      while (performance.now() - start < 1050) { /* bounded scheduling stress */ }
      return { startedAt, endedAt: Date.now(), elapsedMs: performance.now() - start };
    }, marker).then((value) => ({ value }), (error) => ({ error }));
    let block;
    try {
      await started;
      await attacker.waitForTimeout(150);
      await pointer(attacker, 'pointerdown', 0);
      try { await attacker.waitForTimeout(60); } finally { await pointer(attacker, 'pointerup', 0); }
      const finished = await blocking;
      if (finished.error) throw finished.error;
      block = finished.value;
    } finally {
      clearTimeout(signalTimeout);
      victim.off('console', onConsole);
      await blocking;
    }
    await wait(attacker, ([count, victimId]) => window.__opensaCombat.snapshot().shots.slice(count).some((shot) => shot.hitId === victimId), [before.attacker.combat.shots.length, result.victimId]);
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, before.victim.combat.received.length);
    const row = await sample(label);
    const outgoing = row.attacker.combat.shots.slice(before.attacker.combat.shots.length).filter((shot) => shot.hitId === result.victimId);
    const incoming = row.victim.combat.received.slice(before.victim.combat.received.length).filter((shot) => shot.shooterId === result.attackerId);
    assert.equal(outgoing.length, 1, label + ': expected exactly one actual browser shot');
    assert.equal(outgoing[0].weapon, 22, label + ': expected actual class0 pistol');
    assert.equal(outgoing[0].bodypart, 3, label + ': shooter did not hit actual torso zone');
    assert.equal(incoming.length, 1, label + ': expected exactly one actual worker relay');
    const decision = incoming[0];
    assert.equal(decision.accepted, false, label + ': stale worker delivery damaged victim');
    assert.equal(decision.reason, 'expired', label + ': rejection did not use original worker receipt time');
    assert.ok(decision.receivedAtMs >= block.startedAt && decision.receivedAtMs < block.endedAt, label + ': worker did not receive the real shot during the main-thread block');
    assert.ok(decision.queueAgeMs > 500 && decision.queueAgeMs < 2000, label + ': receipt age did not exceed the bounded victim window');
    closeTo(row.victim.vitals.health, 100, label + ': rejected shot health');
    closeTo(row.victim.vitals.armour, 0, label + ': rejected shot armour');
    await pointer(attacker, 'pointerup', 2);
    await attacker.waitForTimeout(300);
    const oracleAfter = captureOracle();
    const reports = {
      givesBefore: damageReports(oracleBefore, false), givesAfter: damageReports(oracleAfter, false),
      takesBefore: damageReports(oracleBefore, true), takesAfter: damageReports(oracleAfter, true),
    };
    assert.equal(reports.givesAfter, reports.givesBefore + 1, label + ': independent real shooter report missing');
    assert.equal(reports.takesAfter, reports.takesBefore, label + ': rejected shot emitted a victim damage RPC');
    result.cases.push({ label, bodypart: 3, outgoing: outgoing[0], incoming: decision, block, reports });
    save();
  };
  let environment = null;
  try {
    await Promise.all([boot(attacker, result.attackerName), boot(victim, result.victimName)]);
    const initial = await sample('two-real-native-CJ-players');
    result.attackerId = initial.attacker.localId;
    result.victimId = initial.victim.localId;
    assert.ok(initial.attacker.nativeCj && initial.victim.nativeCj, 'both actual browser players must use native CJ');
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
    const separated = await sample('real-keyboard-arena-separation');
    const separation = Math.hypot(...separated.attacker.character.position.map((value, axis) => value - separated.victim.character.position[axis]));
    assert.ok(separation > 3 && separation < 9 && separated.attacker.character.grounded, 'real keyboard separation did not produce a clear native arena');

    await command(attacker, '/freeze');
    await attacker.evaluate(() => document.activeElement?.blur());
    const frozenBefore = await snapshot(attacker);
    await pointer(attacker, 'pointerdown', 2);
    await pointer(attacker, 'pointerdown', 0);
    await attacker.waitForTimeout(350);
    const frozenHeld = await snapshot(attacker);
    assert.equal(frozenHeld.combat.controlsEnabled, false);
    assert.equal(frozenHeld.combat.weapon.aiming, false);
    assert.equal(frozenHeld.combat.shots.length, frozenBefore.combat.shots.length, 'frozen attacker fired');
    assert.equal(frozenHeld.combat.weapon.clip, frozenBefore.combat.weapon.clip, 'frozen input spent ammo');
    await command(attacker, '/unfreeze');
    await attacker.waitForTimeout(300);
    const unfreezeHeld = await snapshot(attacker);
    assert.equal(unfreezeHeld.combat.controlsEnabled, true);
    assert.equal(unfreezeHeld.combat.shots.length, frozenBefore.combat.shots.length, 'held fire replayed on unfreeze');
    assert.equal(unfreezeHeld.combat.weapon.aiming, false, 'held aim replayed on unfreeze');
    await pointer(attacker, 'pointerup', 0);
    await pointer(attacker, 'pointerup', 2);
    await attacker.waitForTimeout(100);
    result.weaponControl = { frozenBefore: frozenBefore.combat.weapon, frozenHeld: frozenHeld.combat.weapon, unfreezeHeld: unfreezeHeld.combat.weapon, shotCount: unfreezeHeld.combat.shots.length };

    await command(attacker, '/ammo 22 19');
    await wait(attacker, () => { const w = window.__opensaCombat.snapshot().weapon; return w.clip === 17 && w.reserve === 2 && !w.reloading; });
    await attacker.evaluate(() => document.activeElement?.blur());
    await pointer(attacker, 'pointerdown', 2);
    await attacker.evaluate(() => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX: 0, movementY: -250 })));
    await attacker.waitForTimeout(150);
    const reloadBefore = await snapshot(attacker);
    await pointer(attacker, 'pointerdown', 0);
    try {
      await wait(attacker, () => { const w = window.__opensaCombat.snapshot().weapon; return w.clip === 0 && w.reloading; });
    } finally { await pointer(attacker, 'pointerup', 0); }
    const emptyReload = await snapshot(attacker);
    const lastRound = emptyReload.combat.shots.at(-1);
    assert.equal(emptyReload.combat.shots.length - reloadBefore.combat.shots.length, 17, 'reload must start on final round without another trigger');
    assert.equal(emptyReload.combat.weapon.reserve, 2);
    await wait(attacker, () => { const w = window.__opensaCombat.snapshot().weapon; return w.clip === 2 && w.reserve === 0 && !w.reloading; });
    const reloadCompletedAt = Date.now();
    const reloadAfter = await snapshot(attacker);
    result.pistolReload = { rounds: 17, lastRoundAt: lastRound.at, observedCompletedAt: reloadCompletedAt, elapsedFromLastRound: reloadCompletedAt - lastRound.at, empty: emptyReload.combat.weapon, complete: reloadAfter.combat.weapon };
    assert.ok(result.pistolReload.elapsedFromLastRound >= 970 && result.pistolReload.elapsedFromLastRound < 1400, 'pistol native base reload did not complete around1000ms');
    await pointer(attacker, 'pointerup', 2);
    await command(attacker, '/ammo 22 100');
    await wait(attacker, () => window.__opensaCombat.snapshot().weapon.clip === 17);
    await sample('weapon-controls-and-native-base-reload');
    save();

    await setVitals(100, 20);
    await aim(9, 'head-armour-absorption');
    const head = await fire(9, 'head-armour-absorption');
    closeTo(head.victim.vitals.health, 100, 'head health protected by armour');
    closeTo(head.victim.vitals.armour, 11.75, 'head native armour absorption');
    await shot(attacker, 'real-head-shot-crosshair');

    await setVitals(100, 3);
    await aim(3, 'torso-armour-overflow');
    const torso = await fire(3, 'torso-armour-overflow');
    closeTo(torso.victim.vitals.health, 94.75, 'torso overflow health');
    closeTo(torso.victim.vitals.armour, 0, 'torso depleted armour');

    await setVitals(100, 0);
    await aim(7, 'left-leg-native-zone');
    const limb = await fire(7, 'left-leg-native-zone');
    closeTo(limb.victim.vitals.health, 91.75, 'left leg ordinary gun damage');
    await shot(attacker, 'real-limb-shot-crosshair');

    await rejectQueuedShot();

    await setVitals(100, 0);
    await command(victim, '/unfreeze');
    const beforeMove = await snapshot(victim);
    await victim.evaluate(() => document.activeElement?.blur());
    await victim.keyboard.down('d');
    let moving;
    try {
      await victim.waitForTimeout(180);
      await aim(3, 'moving-victim-history-match', 16, true);
      moving = await fire(null, 'moving-victim-history-match');
    } finally { await victim.keyboard.up('d'); }
    const displacement = Math.hypot(...moving.victim.character.position.map((value, axis) => value - beforeMove.character.position[axis]));
    result.movingVictimDisplacement = displacement;
    assert.ok(displacement > 0.2, 'victim did not actually move during the real shot');
    const historyHit = result.cases.at(-1).incoming;
    assert.ok(historyHit.matchedAgeMs > 0 && historyHit.matchedAgeMs <= 500, 'moving shot did not exercise bounded historical victim matching');
    closeTo(moving.victim.vitals.health, 91.75, 'moving victim health');
    await command(victim, '/freeze');

    await setVitals(5, 0);
    await aim(3, 'fatal-real-torso-shot');
    const fatal = await fire(3, 'fatal-real-torso-shot');
    closeTo(fatal.victim.vitals.health, 0, 'fatal victim health');
    await wait(victim, () => window.__opensaMp.session().session === 'wasted');
    await shot(victim, 'real-shot-victim-wasted');
    await wait(victim, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100);
    await command(victim, '/unfreeze');
    await command(victim, '/erterrain');
    await wait(victim, () => window.__opensaMp.character().grounded && window.__opensaMp.appearance().renderedSkin === 0);
    await sample('real-shot-victim-respawned-CJ');
    await command(victim, '/erterrainview');
    await shot(victim, 'real-shot-victim-respawned-CJ');
    await command(victim, '/camoff');
    await command(attacker, '/wtime ' + Math.floor(environment.worldTime / 60) % 24);
    await command(attacker, '/weather ' + environment.weather);
    environment = null;
    await click(attacker, 'Disconnect');
    await click(victim, 'Disconnect');
    await wait(attacker, () => window.__opensaMp.session().connection === 'closed');
    await wait(victim, () => window.__opensaMp.session().connection === 'closed');
    await sample('two-browser-disconnect');
    const oracle = captureOracle();
    for (const bodypart of [9, 3, 7]) {
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=22') && line.includes('bodypart=' + bodypart)), 'independent shooter zone report missing for' + bodypart);
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] take ${result.victimId} from ${result.attackerId}`) && line.includes('weapon=22') && line.includes('bodypart=' + bodypart)), 'independent victim zone report missing for' + bodypart);
    }
    assert.ok(oracle.includes('[kill] ' + result.attackerName + ' killed ' + result.victimName), 'independent real-shot kill marker missing');
    assert.equal(result.errors.length, 0);
    result.completed = true; result.completedAt = new Date().toISOString(); save();
    out({ completed: true, outputDir: dir, cases: result.cases.length, movingVictimDisplacement: result.movingVictimDisplacement });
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
    await victim.keyboard.up('d').catch(() => {});
    await pointer(attacker, 'pointerup', 0).catch(() => {});
    await pointer(attacker, 'pointerup', 2).catch(() => {});
    await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
