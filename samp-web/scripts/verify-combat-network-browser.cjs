/** Two real browser players through a bounded loopback WAN link: jittered datagrams and victim history.
 * Only ordinary UI keyboard/pointer input and existing server commands drive gameplay.
 * No synthetic shooter, setLocalState/sendBulletSync calls, injected vitals/transforms or weapon events.
 * Requires current __opensaCombat diagnostics and ordinary local app/assets/bridge/derby. Run sequentially.
 * Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createCombatLatencyRelay } = require('./combat-latency-relay.cjs');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-combat-network-browser.cjs');
  console.log('Two real browser players, actual RMB/pointer aiming and LMB pistol shots. Requires client combat diagnostics and existing local derby commands.');
  console.log('Delays every victim-link RakNet datagram, including ACKs, by FIFO deterministic100–180ms jitter in each direction. Real mouse shots verify armour, native zones, moving historical matching, death/respawn and disconnect; no synthetic events or blocked main thread.');
  console.log('Run sequentially. Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/combat-network-browser).');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/combat-network-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const result = { startedAt: new Date().toISOString(), attackerName: 'ernetA' + suffix, victimName: 'ernetV' + suffix, scope: 'two actual browser players with real mouse aiming/firing and unmodified datagrams through loopback relay; victim server link has FIFO100–180ms delay/jitter, attacker link is direct; bounded network-latency history, armour/zones/death only', commands: [], samples: [], aims: [], cases: [], errors: [] };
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
let activeRelay = null;
let activeBrowser = null;
(async () => {
  const relay = await createCombatLatencyRelay();
  activeRelay = relay;
  result.network = relay.snapshot();
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  activeBrowser = browser;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); void relay.close(); }, 240000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [attacker, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 25000 });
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
    await page.waitForTimeout(450);
  };
  const pointer = (page, type, button) => page.evaluate(([type, button]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, pointerType: 'mouse' })), [type, button]);
  const snapshot = (page) => page.evaluate(() => ({ combat: window.__opensaCombat.snapshot(), vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), appearance: window.__opensaMp.appearance(), nativeCj: window.__opensaPlayerAttachments.localRoot.children[0]?.userData.nativeCj === true, camera: window.__opensaCamera.snapshot() }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), attacker: await snapshot(attacker), victim: await snapshot(victim) };
    result.network = relay.snapshot();
    result.samples.push(row); out(row); save(); return row;
  };
  const shot = async (page, name) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  };
  const boot = async (page, nickname, profile) => {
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
    await click(page, 'Connection settings ▾');
    await page.getByTestId('mp-bridge-url').fill(relay.url(profile));
    await page.getByTestId('mp-transport').selectOption('websocket');
    await page.waitForTimeout(100);
    await click(page, 'Connect');
    await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    // Allow the normal periodic weapon-slot report to reach the server before
    // its interior transition restores the authoritative inventory/armed slot.
    await page.waitForTimeout(1600);
    await command(page, '/erterrain');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.appearance().renderedSkin === 0);
    await page.evaluate(() => document.activeElement?.blur());
    for (let attempt = 0; attempt < 15; attempt++) {
      if (await page.evaluate(() => window.__opensaCombat.snapshot().weapon.name === 'PISTOL')) break;
      await page.keyboard.down('q');
      try { await page.waitForTimeout(90); } finally { await page.keyboard.up('q'); }
      await page.waitForTimeout(90);
    }
    await wait(page, () => window.__opensaCombat.snapshot().weapon.name === 'PISTOL');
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
    await wait(attacker, (count) => window.__opensaCombat.snapshot().shots.length > count, before.combat.shots.length);
    const emitted = (await snapshot(attacker)).combat.shots.slice(before.combat.shots.length);
    assert.equal(emitted.length, 1, label + ': expected exactly one real mouse shot');
    assert.equal(emitted[0].hitId, result.victimId, label + ': actual weapon ray did not hit the victim');
    await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, receivedBefore);
    const row = await sample(label);
    const outgoing = row.attacker.combat.shots.slice(before.combat.shots.length).find((shot) => shot.hitId === result.victimId);
    const incoming = row.victim.combat.received.slice(receivedBefore).find((shot) => shot.shooterId === result.attackerId);
    assert.ok(outgoing && incoming, label + ': missing actual outgoing/received shot diagnostics');
    assert.equal(outgoing.weapon, 22, label + ': expected actual class0 pistol');
    if (bodypart !== null) assert.equal(outgoing.bodypart, bodypart, label + ': shooter resolved the wrong native zone');
    else assert.ok([3, 4, 5, 6, 7, 8, 9].includes(outgoing.bodypart), label + ': moving shot has no native classified zone');
    assert.equal(incoming.accepted, true, label + ': victim rejected real shot: ' + incoming.reason);
    assert.equal(incoming.bodypart, outgoing.bodypart, label + ': victim zone disagrees with actual shooter zone');
    result.cases.push({ label, intendedBodypart: bodypart, bodypart: outgoing.bodypart, outgoing, incoming }); save();
    if (bodypart !== null) await shot(attacker, label + '-aimed');
    await pointer(attacker, 'pointerup', 2);
    return row;
  };
  let environment = null;
  try {
    await Promise.all([boot(attacker, result.attackerName, 'direct'), boot(victim, result.victimName, 'wan')]);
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

    await setVitals(100, 0);
    await command(victim, '/unfreeze');
    const beforeMove = await snapshot(victim);
    await victim.evaluate(() => document.activeElement?.blur());
    await victim.keyboard.down('d');
    let moving;
    try {
      await victim.waitForTimeout(180);
      await aim(3, 'network-delayed-moving-victim-history-match', 16, true);
      // A swinging arm may be nearer than the torso aim point. Require the
      // victim to agree with the actual outgoing native zone, not an intended aim.
      moving = await fire(null, 'network-delayed-moving-victim-history-match');
    } finally { await victim.keyboard.up('d'); }
    const displacement = Math.hypot(...moving.victim.character.position.map((value, axis) => value - beforeMove.character.position[axis]));
    result.movingVictimDisplacement = displacement;
    assert.ok(displacement > 0.2, 'victim did not actually move during the real shot');
    const historyHit = result.cases.at(-1).incoming;
    assert.ok(historyHit.matchedAgeMs >= 150 && historyHit.matchedAgeMs <= 500, 'network shot did not exercise a materially older bounded victim pose');
    assert.ok(historyHit.queueAgeMs >= 0 && historyHit.queueAgeMs < 150, 'main-thread queue age must be separate from actual network delay');
    assert.ok(moving.victim.session.session === 'spawned' && moving.attacker.session.session === 'spawned', 'delayed transport lost the actual live session');
    closeTo(moving.victim.vitals.health, 91.75, 'moving victim health');
    await command(victim, '/freeze');
    // Restore the clear authored arena line after lateral motion; a real shot
    // behind the nearby tree/wall must not be made to ignore world collision.
    await command(victim, '/erterrain');
    await command(victim, '/unfreeze');
    await wait(victim, () => Math.hypot(window.__opensaMp.character().position[0] - 2536, window.__opensaMp.character().position[1] + 1692) < 0.3 && window.__opensaMp.character().grounded);
    await command(victim, '/freeze');
    await attacker.waitForTimeout(700);
    await sample('network-victim-restored-clear-arena');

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
    // Let delayed native disconnect datagrams drain before closing the relay.
    await attacker.waitForTimeout(700);
    await sample('two-browser-disconnect');
    const oracle = captureOracle();
    for (const bodypart of [9, 3, 7]) {
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=22') && line.includes('bodypart=' + bodypart)), 'independent shooter zone report missing for' + bodypart);
      assert.ok(oracle.split('\n').some((line) => line.includes(`[dmg] take ${result.victimId} from ${result.attackerId}`) && line.includes('weapon=22') && line.includes('bodypart=' + bodypart)), 'independent victim zone report missing for' + bodypart);
    }
    assert.ok(oracle.includes('[kill] ' + result.attackerName + ' killed ' + result.victimName), 'independent real-shot kill marker missing');
    for (const nickname of [result.attackerName, result.victimName]) assert.ok(oracle.includes('[part] ' + nickname + ' has left the server'), 'graceful delayed disconnect missing for ' + nickname);
    result.network = relay.snapshot();
    const wan = result.network.connections.filter((connection) => connection.profile === 'wan');
    const direct = result.network.connections.filter((connection) => connection.profile === 'direct');
    assert.equal(wan.length, 1, 'expected exactly one actual WAN victim connection');
    assert.equal(direct.length, 1, 'expected exactly one actual direct attacker connection');
    for (const direction of ['clientToBridge', 'bridgeToClient']) {
      const stats = wan[0][direction];
      assert.ok(stats.forwarded > 100 && stats.bytesForwarded > 1000, direction + ': insufficient actual delayed network traffic');
      assert.ok(stats.delay.minMs >= 99 && stats.delay.p50Ms >= 120 && stats.delay.p50Ms < 250, direction + ': missing real100–180ms scheduled network latency');
      assert.ok(stats.requestedDelays.every((delay) => delay >= 100 && delay <= 180) && new Set(stats.requestedDelays).size === 5, direction + ': deterministic jitter profile not exercised');
      assert.equal(stats.orderViolations, 0, direction + ': FIFO relay reordered datagrams');
      assert.equal(stats.modifiedMessages, 0, direction + ': relay modified wire payload');
    }
    assert.equal(result.network.errors.length, 0, 'bounded relay encountered a transport error');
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
    await relay.close();
    result.network = relay.snapshot();
    save();
  }
})().catch(async (error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; await activeBrowser?.close().catch(() => {}); await activeRelay?.close().catch(() => {}); });
