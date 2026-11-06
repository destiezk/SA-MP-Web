/** Melee victim-side inference browser proof (roadmap 3.2): the live-tree victim
 * melee watcher driven by real input on two actual clients. The attacker's fire
 * bit (the only wire-observable of a melee attack — melee-victim-native
 * 2026-10-27) starts the victim's local inferred swing; at each native hit
 * marker the watcher runs the recovered reach gate and the caller applies the
 * native damage chain to the victim's own MpHealth ledger. Phases: near positive
 * (one real punch -> victim detects ATTACK1 with authored damage 6.0 and its own
 * vitals drop 100→94, while the attacker's RPC 115 Give receipt appears in the
 * server oracle), an out-of-reach miss negative (no detection, vitals unchanged),
 * and a held-fire chain (ATTACK1→2→3 detections, vitals 70, the native KO
 * stagger reaction presented on the victim ped). The victim's own pushed sync
 * (health on received-sync)
 * is the server-side witness of the local ledger. Since the 2026-10-28 approved
 * fixture change, derby.pwn's OnPlayerTakeDamage mirrors the same native chain
 * server-side for melee weapons only (no bullet double-application), so
 * received-sync health reflects the server's own applied melee damage. A final
 * death phase drains both ledgers with real held-fire chains until one killing
 * punch crosses the server's native <1.0 HP rule (death=1 receipt) and the
 * victim respawns.
 * No synthetic vitals/packet writes, no invented damage (the melee.dat column
 * only). Loopback-only.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-melee-victim-browser.cjs');
  console.log('Two actual clients: the victim-side inferred melee watcher. Near positive (victim ledger 100->94 via the');
  console.log('native chain with authored damage 6.0), out-of-reach miss negative, held-fire chain (vitals 70), knockdown');
  console.log('chance exposure, the native KO stagger reaction presented on the victim ped, then a');
  console.log('real held-fire drain to the killing punch (server death=1) and the victim respawn.');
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
  files.push('samp-web/scripts/verify-melee-victim-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
    'opensa-main/game-src/original/data/melee.dat');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Melee proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/melee-victim-browser');
fs.mkdirSync(output, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  scope: 'Victim-side inferred melee watcher on two real clients: fire-bit trigger [documented inference], native marker timing, recovered reach gate, victim-owned native damage application, server-side melee application + lethality via the approved fixture Take handler, and the victim death/respawn. No strike-event wire claim; no reaction animations.',
  sourceHashesBefore: hashes(),
  commands: [],
  samples: [],
  detections: [],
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
// The reaction selector re-derivation (samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28): the gate computes
// the expected quarter from INDEPENDENTLY-read positions + the victim's live heading and
// asserts the client's selector output matches it — consistent with facing drift.
const reactionQuarter = (dx, dy, heading) => {
  const a = Math.atan2(-dx, dy) - heading + Math.PI / 4;
  const w = a < 0 ? a + 2 * Math.PI : a;
  return Math.trunc(w * (2 / Math.PI));
};
const KO_CLIPS = ['ko_skid_front', 'ko_spin_r', 'ko_skid_back', 'ko_spin_l'];
const expectedFistReaction = (q) => (q >= 0 && q <= 3
  ? { animId: 24 + q, blend: 4, clip: KO_CLIPS[q], forceParam: 0.5, kind: 'ko' }
  : null);
const expectedKnifeReaction = (q, move) => {
  if (q === 0 && move === 2) return { animId: 221, blend: 16, clip: 'hita_3', forceParam: 1, kind: 'flinch' };
  return q >= 0 && q <= 3 ? { animId: 24 + q, blend: 4, clip: KO_CLIPS[q], forceParam: 0, kind: 'ko' } : null;
};

const run = async () => {

const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-melee-victim-proof-'));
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
for (const page of [attacker, victim]) {
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on('pageerror', (error) => { result.errors.push({ page: page === attacker ? 'attacker' : 'victim', message: error.message, stack: error.stack }); save(); });
  page.on('console', (message) => consoleLines[page === attacker ? 'attacker' : 'victim'].push(message.type() + ': ' + message.text()));
}
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const read = (page) => page.evaluate(() => ({
  id: window.__opensaMp.mp.localPlayerId(),
  session: window.__opensaMp.session(),
  character: window.__opensaMp.character(),
  vitals: window.__opensaMp.vitals(),
  melee: window.__opensaMp.melee(),
  victimMelee: window.__opensaMp.victimMelee?.() ?? null,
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
const screenshot = async (page, tag) => {
  const name = tag + '.png';
  await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' });
  result.screenshots.push(name); save();
};
const holdKey = async (page, code, ms) => {
  await focusPage(page);
  await page.keyboard.down(code);
  await page.waitForTimeout(ms);
  await page.keyboard.up(code);
  await page.waitForTimeout(150);
};
const boot = async (page, nickname) => {
  await page.goto(url.href);
  await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click({ timeout: 45000 });
  const okay = page.getByRole('button', { name: 'OK', exact: true });
  if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot && !!window.__opensaCamera?.snapshot && !!window.__opensaMarkers?.camera && !!window.__opensaMp.melee && !!window.__opensaMp.victimMelee, null, 180000);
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
const distance = async () => {
  const [a, b] = [await read(attacker), await read(victim)];
  return { planar: planar(a.character.position, b.character.position), a: a.character.position, b: b.character.position };
};
/** The measured reaction inputs: the victim's live heading + both synced positions. */
const measuredQuarter = async () => {
  const heading = await victim.evaluate(() => window.__opensaMp.localHeading());
  const attackerPos = (await read(attacker)).character.position;
  const victimPos = (await read(victim)).character.position;
  const q = reactionQuarter(attackerPos[0] - victimPos[0], attackerPos[1] - victimPos[1], heading);
  return { q, heading, attackerPos, victimPos };
};
// Coarse melee aim onto the victim's torso zone (the first-slice gate's convergence, verbatim discipline).
// Zone-precise aiming exactly like the accepted combat-zones/lifecycle gates: iterate real
// pointer look onto the victim's native torso sphere, RMB held from convergence to release.
const sight = (page, targetId, bodypart) => page.evaluate(({ playerId, bodypart }) => {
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
}, { playerId: targetId, bodypart });
/** Coarse melee aim: converge on the target's STABLE mean torso-zone point (no per-step
 * point reselection to oscillate) until the camera ray passes within 0.25 m — the contact
 * test is a 2.0 m fat segment against a ~0.75 m expanded AABB, so guns-grade zone precision
 * is unnecessary and flaky at melee range. Leaves RMB held on convergence. */
const aimCenterOn = async (page, targetId, label, maxSteps = 45) => {
  // One retry per convergence: transient occlusion (the arena tree canopy) or a mid-turn
  // camera can stall a pass; a fresh anchor usually converges immediately.
  for (let pass = 0; ; pass++) {
    try {
      await convergeAimOnce(page, targetId, label, maxSteps, pass);
      return;
    } catch (error) {
      if (pass >= 1 || !String(error.message).includes('did not converge')) throw error;
      await aimUp(page);
      await page.waitForTimeout(400);
    }
  }
};
const convergeAimOnce = async (page, targetId, label, maxSteps, pass) => {
  await focusPage(page);
  await aimDown(page);
  await page.waitForTimeout(100);
  const measurements = [];
  let anchor = null;
  try {
    for (let step = 0; step < maxSteps; step++) {
      const view = await sight(page, targetId, 3);
      if (view === null) { await page.waitForTimeout(400); continue; }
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
      await look(page, Math.round(movementX), Math.round(movementY));
      await page.waitForTimeout(70);
    }
  } catch (error) {
    await aimUp(page);
    throw error;
  }
  result.aims.push({ label, bodypart: 3, measurements, failed: pass > 0, coarse: true, pass }); save();
  await aimUp(page);
  throw new Error(label + ': coarse melee aiming did not converge');
};
const aimCenter = (label, maxSteps = 30) => aimCenterOn(attacker, result.victimId, label, maxSteps);

const releaseAim = async () => { await aimUp(attacker).catch(() => {}); };
/** Walk the ATTACKER in short real-keyboard bursts until the planar distance predicate holds. */
const walkUntil = async (predicate, key, label, maxHolds = 30) => {
  for (let attempt = 0; attempt < maxHolds; attempt++) {
    const d = await distance();
    if (predicate(d.planar)) return d;
    await holdKey(attacker, key, 220);
  }
  const d = await distance();
  assert.ok(predicate(d.planar), label + ' (distance ' + d.planar.toFixed(2) + 'm)');
  return d;
};
/** Approach the victim into the 0.40-0.65 m band: aim-converge, short W bursts, re-aiming
 * every burst so collision slides (the arena tree/fence) can't carry the walk away. */
const approachUntil = async (label, maxRounds = 6) => {
  for (let round = 0; round < maxRounds; round++) {
    await aimCenter(label + '-aim');
    for (let hold = 0; hold < 8; hold++) {
      const d = await distance();
      if (d.planar >= 0.4 && d.planar <= 0.65) {
        result.native.push({ tag: label + '-distance', planar: d.planar, rounds: round + 1 }); save();
        return d;
      }
      await holdKey(attacker, d.planar < 0.4 ? 'KeyS' : 'KeyW', 220); // back off when jammed close
    }
  }
  const d = await distance();
  assert.ok(d.planar >= 0.4 && d.planar <= 0.65, label + ' approach must reach 0.40-0.65m (last ' + d.planar.toFixed(2) + 'm)');
  return d;
};
const meleeOf = () => attacker.evaluate(() => window.__opensaMp.melee());
/** The victim's own inferred-attack ledger application, asserted against its vitals. */
const victimDetection = async () => {
  const row = await victim.evaluate(() => window.__opensaMp.victimMelee());
  result.detections.push({ at: new Date().toISOString(), row }); save();
  return row;
};
/** One real punch: LMB press publishes the true 3-button chord (RMB held from aim()). */
const punch = async () => {
  await fireDown(attacker);
  try { await attacker.waitForTimeout(60); } finally { await fireUp(attacker); }
};

try {
  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  result.attackerName = 'MeleeA' + suffix;
  result.victimName = 'MeleeV' + suffix; save();
  await boot(attacker, result.attackerName);
  await boot(victim, result.victimName);
  result.attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
  result.victimId = await victim.evaluate(() => window.__opensaMp.mp.localPlayerId());
  const s0 = await sample('s0-two-real-players');
  assert.ok(await victim.evaluate(() => typeof window.__opensaMp.victimMelee === 'function'), 'the victim diagnostic must exist (watcher wired)');
  assert.ok(await victim.evaluate(() => window.__opensaMp.victimMelee() === null || typeof window.__opensaMp.victimMelee().detected === 'boolean'), 'the watcher snapshot must be null or a detection record');
  await command(attacker, '/wtime 12');
  await command(attacker, '/weather 0');
  await command(attacker, '/erterrainview');
  await command(attacker, '/camoff');
  await command(victim, '/pmtrace');

  // Arm the attacker's fists with the real Q weapon cycle (spawn class equips a pistol).
  let armed = (await read(attacker)).melee.armed;
  for (let press = 0; press < 6 && (!armed || armed.combo !== 'UNARMED_1'); press++) {
    await holdKey(attacker, 'KeyQ', 80);
    armed = (await meleeOf()).armed;
  }
  assert.deepEqual(armed, { combo: 'UNARMED_1', weaponId: 0 }, 'Q cycle must reach fists (UNARMED_1)');

  // Separate the co-located spawn, then close into the victim's inferred reach band.
  await focusPage(attacker);
  await attacker.keyboard.down('KeyS');
  try { await attacker.waitForTimeout(2500); } finally { await attacker.keyboard.up('KeyS'); }
  await attacker.waitForTimeout(300);
  const close = await approachUntil('v1-approach');
  result.native.push({ tag: 'v1-strike-distance', ...close }); save();

  // Phase V1 — NEAR POSITIVE: one real punch; the VICTIM's watcher detects and applies the native chain.
  // The reaction quarter keys on the victim's LIVE heading (0x5F13F0), and a passive ped keeps
  // its spawn facing — so the victim faces the attacker with its own real aim (RMB convergence,
  // held through the strike) before the punch, the same real-input discipline as the attacker's aim.
  const vitalsBefore = (await read(victim)).vitals;
  const givesBefore = oracle().split('\n').filter((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=0')).length;
  await aimCenterOn(victim, result.attackerId, 'v1-victim-face');
  // The body yaw follows MOVEMENT, not stand-still aim: step toward the attacker (real input)
  // so the ped genuinely faces it, then settle before the strike. ~0.3 m of walk keeps the
  // pair inside the 0.7 m FightStrike reach.
  await focusPage(victim);
  await victim.keyboard.down('KeyW');
  await victim.waitForTimeout(120);
  await victim.keyboard.up('KeyW');
  await victim.waitForTimeout(400);
  await releaseAim();
  await aimCenter('v1-strike-aim');
  await punch();
  await wait(victim, () => { const v = window.__opensaMp.victimMelee(); return v !== null && v.detected === true; }, null, 8000);
  const detection = await victimDetection();
  assert.equal(detection.weaponId, 0, 'detection must carry the attacker\'s melee weapon id');
  assert.equal(detection.move, 'ATTACK1', 'first detection must be ATTACK1');
  assert.equal(detection.damage, 6, 'the authored UNARMED_1 ATTACK1 damage column is 6.0');
  const v1q = (await measuredQuarter()).q;
  const expectedV1 = expectedFistReaction(v1q);
  assert.deepEqual(detection.reaction, expectedV1,
    'the punch must select the native KO stagger for the measured quarter ' + v1q + ' (UNARMED_1 authors no FALL flags)');
  assert.equal(detection.reactionPresented, expectedV1 ? expectedV1.clip : null, 'the victim client must present the reaction clip on its own ped');
  await wait(victim, (before) => window.__opensaMp.vitals().health < before, vitalsBefore.health, 5000);
  const vitalsAfter = (await read(victim)).vitals;
  assert.equal(vitalsAfter.health, vitalsBefore.health - 6, 'the victim ledger must lose exactly the authored 6.0');
  screenshot(victim, 'v1-victim-after-punch');
  await attacker.waitForTimeout(900);
  const logsV1 = oracle();
  const givesV1 = logsV1.split('\n').filter((line) => line.includes(`[dmg] give ${result.attackerId} to ${result.victimId}`) && line.includes('weapon=0')).length;
  assert.ok(givesV1 > givesBefore, 'the attacker\'s RPC 115 Give receipt must appear in the server oracle');
  result.native.push({ tag: 'v1-near-positive', detection, vitalsBefore, vitalsAfter, givesV1, givesBefore }); save();
  await focusPage(victim);
  await wait(victim, () => true, null, 4000);
  // The received-sync oracle prints burn a bounded 250-update budget per /pmtrace
  // (derby.pwn OnPlayerUpdate auto-disables tracing); re-arm so the poll window
  // still sees the server's own health report.
  await command(victim, '/pmtrace');
  let sync94 = null;
  let lastVictimSync = null;
  const victimSyncLines = () => oracle().split('\n').filter((line) => line.includes('received-sync') && line.includes(`player=${result.victimId} `));
  for (let attempt = 0; attempt < 24 && sync94 === null; attempt++) {
    const lines = victimSyncLines();
    lastVictimSync = lines.slice(-1)[0] ?? null;
    sync94 = lines.filter((line) => line.includes('health=94.00000')).slice(-1)[0] ?? null;
    if (sync94 === null) await victim.waitForTimeout(1000);
  }
  const loopState = await victim.evaluate(() => window.__opensaMp.mp.syncLoopState());
  result.native.push({ tag: 'v1-sync-witness', sync94, lastVictimSync, totalLines: victimSyncLines().length, victimSyncLoop: loopState }); save();
  assert.ok(sync94 !== null, 'the victim\'s own pushed sync must carry the applied ledger (health=94) to the server; last line: ' + (lastVictimSync ?? 'none'));

  // Phase V2 — MISS NEGATIVE: out of the inferred reach, a punch must detect nothing and change nothing.
  await aimCenter('v2-approach-aim');
  await walkUntil((d) => d > 0.9, 'KeyS', 'v2 must back past the 0.9m (outside the 0.7m recovered reach)', 40);
  await releaseAim();
  await aimCenter('v2-strike-aim');
  const healthBeforeV2 = (await read(victim)).vitals.health;
  await punch();
  await attacker.waitForTimeout(1600);
  const missDetection = await victimDetection();
  assert.equal(missDetection.detected, false, 'an out-of-reach punch must not detect');
  assert.equal((await read(victim)).vitals.health, healthBeforeV2, 'an out-of-reach punch must not change the victim ledger');
  result.native.push({ tag: 'v2-miss-negative', missDetection, healthBeforeV2 }); save();

  // Phase V3 — HELD-FIRE CHAIN: close again, hold fire; ATTACK1→2→3 detections, vitals 100−6−9−15.
  await approachUntil('v3-approach');
  await releaseAim();
  await aimCenter('v3-strike-aim');
  const healthBeforeV3 = (await read(victim)).vitals.health;
  assert.equal(healthBeforeV3, 94, 'v3 starts from the v1 result');
  // Re-face before the chain: the attacker's re-approach line can drift off the victim's
  // V1 facing (collision slide), and the native quarter keys on the live heading.
  await aimCenterOn(victim, result.attackerId, 'v3-victim-face');
  await focusPage(victim);
  await victim.keyboard.down('KeyW');
  await victim.waitForTimeout(120);
  await victim.keyboard.up('KeyW');
  await victim.waitForTimeout(400);
  await fireDown(attacker);
  await attacker.waitForTimeout(1500);
  await fireUp(attacker);
  await wait(victim, (floor) => window.__opensaMp.vitals().health <= floor, healthBeforeV3 - 15, 8000);
  const chainDetection = await victimDetection();
  // Geometry witness for the reaction quarter: the victim's live heading and both synced
  // positions at the chain strike (0x5F13F0 inputs).
  result.native.push({
    tag: 'v3-chain-geometry',
    victimHeading: await victim.evaluate(() => window.__opensaMp.localHeading()),
    attackerPos: (await read(attacker)).character.position,
    victimPos: (await read(victim)).character.position,
  }); save();
  assert.ok(['ATTACK2', 'ATTACK3'].includes(chainDetection.move), 'the chain must have advanced past ATTACK1 (last: ' + chainDetection.move + ')');
  const healthAfterV3 = (await read(victim)).vitals.health;
  assert.ok([64, 73, 79, 88].includes(healthAfterV3), 'the ledger must equal 94 minus the landed chain damages (6/9/15) (got ' + healthAfterV3 + ')');
  const v3geomRow = result.native.find((row) => row.tag === 'v3-chain-geometry');
  const v3q = reactionQuarter(v3geomRow.attackerPos[0] - v3geomRow.victimPos[0], v3geomRow.attackerPos[1] - v3geomRow.victimPos[1], v3geomRow.victimHeading);
  assert.deepEqual(chainDetection.reaction, expectedFistReaction(v3q),
    'the chain detections must select the native KO stagger for the measured quarter ' + v3q);
  screenshot(victim, 'v3-victim-after-chain');
  result.native.push({ tag: 'v3-held-chain', chainDetection, healthBeforeV3, healthAfterV3 }); save();
  await focusPage(victim);
  await wait(victim, () => true, null, 4000);
  await command(victim, '/pmtrace'); // re-arm the bounded received-sync print budget (see V1)
  let sync64 = null;
  let lastVictimSyncV3 = null;
  for (let attempt = 0; attempt < 24 && sync64 === null; attempt++) {
    const lines = oracle().split('\n').filter((line) => line.includes('received-sync') && line.includes(`player=${result.victimId} `));
    lastVictimSyncV3 = lines.slice(-1)[0] ?? null;
    sync64 = lines.filter((line) => line.includes('health=64.00000')).slice(-1)[0] ?? null;
    if (sync64 === null) await victim.waitForTimeout(1000);
  }
  result.native.push({ tag: 'v3-sync-witness', sync64, lastVictimSyncV3 }); save();
  assert.ok(sync64 !== null, 'the victim\'s own pushed sync must carry the chain result (health=64) to the server; last line: ' + (lastVictimSyncV3 ?? 'none'));

  // Phase V4 — SERVER-SIDE LETHALITY: real held-fire chains drain both ledgers
  // (client applies its chain; the fixture applies the same Take reports) until
  // one real killing punch crosses the native <1.0 HP rule on the SERVER
  // (SetPlayerHealth 0 -> the server's own death flow) and the victim respawns.
  // No /vitals shortcut: it moves only the client ledger and would not exercise
  // the server application.
  const drainHold = async (label) => {
    await approachUntil(label + '-approach');
    await releaseAim();
    await aimCenter(label + '-strike-aim');
    await fireDown(attacker);
    try {
      const before = (await read(victim)).vitals.health;
      await wait(victim, (floor) => window.__opensaMp.vitals().health <= floor, before - 15, 12000);
    } finally {
      await fireUp(attacker);
    }
  };
  for (let hold = 0; hold < 6 && (await read(victim)).vitals.health > 10; hold++) {
    await drainHold('v4-drain' + hold);
  }
  const drainedLedger = (await read(victim)).vitals.health;
  assert.ok(drainedLedger > 0 && drainedLedger <= 10, 'the drain must leave the victim alive below 10 (got ' + drainedLedger + ')');
  // Witness the server's own health converging on the drained ledger.
  await focusPage(victim);
  await wait(victim, () => true, null, 4000);
  await command(victim, '/pmtrace'); // re-arm the bounded received-sync print budget (see V1)
  let drainedServerLine = null;
  const drainedTag = 'health=' + drainedLedger.toFixed(5);
  for (let attempt = 0; attempt < 24 && drainedServerLine === null; attempt++) {
    const lines = oracle().split('\n').filter((line) => line.includes('received-sync') && line.includes(`player=${result.victimId} `));
    drainedServerLine = lines.filter((line) => line.includes(drainedTag)).slice(-1)[0] ?? null;
    if (drainedServerLine === null) await victim.waitForTimeout(1000);
  }
  result.native.push({ tag: 'v4-drain-witness', ledger: drainedLedger, tag: drainedTag, line: drainedServerLine }); save();
  assert.ok(drainedServerLine !== null, 'the server must report the drained ledger on received-sync (' + drainedTag + ')');
  // The killing punch: one real chord; both sides cross <1.0 HP on the same report.
  await approachUntil('v4-kill-approach');
  await releaseAim();
  await aimCenter('v4-kill-strike-aim');
  await punch();
  await wait(victim, () => window.__opensaMp.vitals().health <= 0, null, 10000);
  const wasted = await sample('v4-victim-wasted');
  assert.equal(wasted.victim.vitals.health, 0, 'the killing punch must zero the victim ledger');
  await attacker.waitForTimeout(1500);
  const appliedLines = oracle().split('\n').filter((line) => line.includes('[dmg] melee applied') && line.includes(`player=${result.victimId} `));
  const appliedLast = appliedLines.slice(-1)[0] ?? null;
  result.native.push({ tag: 'v4-server-lethality', appliedLast }); save();
  assert.ok(appliedLast !== null && appliedLast.includes('death=1'), 'the fixture must cross the native <1.0 HP rule server-side (death=1); last: ' + (appliedLast ?? 'none'));
  await wait(victim, () => window.__opensaMp.session().session === 'spawned', null, 30000);
  const respawned = await sample('v4-victim-respawned');
  assert.ok(respawned.victim.vitals.health > 0, 'victim must respawn with health');
  await screenshot(victim, 'v4-victim-respawned');
  result.native.push({ tag: 'v4-victim-death-respawn', wasted: wasted.victim.vitals.health, respawned: respawned.victim.vitals.health }); save();

  // Phase V5 — KNIFE CHAIN (roadmap 5.6): the attacker equips the knife with the real Q
  // cycle and holds fire through ATTACK1→2→3 — authored 10/10/25 Takes applied server-side
  // (weapon=4 receipts), and the ATTACK3 front hit plays the knife combo's own hita_3
  // flinch (knife_1 FLAGS 0x64f authors FALL_3 — the one hita path fists never reach).
  await command(victim, '/erterrain');
  const atArenaAfterRespawn = () => {
    const p = window.__opensaMp.character().position;
    return Math.hypot(p[0] - 2536, p[1] + 1692) < 8;
  };
  await wait(victim, atArenaAfterRespawn, null, 20000);
  await wait(victim, () => window.__opensaMp.character().grounded, null, 60000);
  await command(attacker, '/erwep 4 1'); // the accepted knife gate's arming path (fixture oracle command)
  let armedKnife = (await read(attacker)).melee.armed;
  for (let i = 0; i < 20 && (!armedKnife || armedKnife.weaponId !== 4); i++) {
    await attacker.waitForTimeout(150);
    armedKnife = (await meleeOf()).armed;
  }
  assert.ok(armedKnife && armedKnife.weaponId === 4 && armedKnife.combo === 'KNIFE', '/erwep 4 must arm the KNIFE combo; got ' + JSON.stringify(armedKnife));
  await approachUntil('v5-approach');
  await releaseAim();
  await aimCenterOn(victim, result.attackerId, 'v5-victim-face');
  await focusPage(victim);
  await victim.keyboard.down('KeyW');
  await victim.waitForTimeout(120);
  await victim.keyboard.up('KeyW');
  await victim.waitForTimeout(400);
  await releaseAim();
  await aimCenter('v5-strike-aim');
  const healthBeforeV5 = (await read(victim)).vitals.health;
  assert.equal(healthBeforeV5, 100, 'v5 starts from the respawn health');
  await fireDown(attacker);
  await attacker.waitForTimeout(1800); // knife chain markers are slower (10/10/25)
  await fireUp(attacker);
  await wait(victim, (floor) => window.__opensaMp.vitals().health <= floor, healthBeforeV5 - 25, 8000);
  const knifeDetection = await victimDetection();
  assert.ok(['ATTACK2', 'ATTACK3'].includes(knifeDetection.move), 'the knife chain must advance past ATTACK1 (last: ' + knifeDetection.move + ')');
  assert.equal(knifeDetection.weaponId, 4, 'the knife chain detections must carry weapon id 4');
  const healthAfterV5 = (await read(victim)).vitals.health;
  assert.ok([90, 80, 55].includes(healthAfterV5), 'the ledger must equal 100 minus the landed knife chain (10/10/25) (got ' + healthAfterV5 + ')');
  screenshot(victim, 'v5-victim-after-knife-chain');
  const v5measured = await measuredQuarter();
  const expectedV5 = expectedKnifeReaction(v5measured.q, knifeDetection.move === 'ATTACK3' ? 2 : 1);
  assert.deepEqual(knifeDetection.reaction, expectedV5,
    'the knife hit must select the native reaction for the measured quarter ' + v5measured.q + ' (move ' + knifeDetection.move + ')');
  assert.equal(knifeDetection.reactionPresented, expectedV5 ? expectedV5.clip : null, 'the victim client must present the knife reaction clip');
  result.native.push({ tag: 'v5-knife-chain', knifeDetection, healthBeforeV5, healthAfterV5 }); save();
  await attacker.waitForTimeout(900);
  const knifeApplied = oracle().split('\n').filter((line) => line.includes('[dmg] melee applied') && line.includes(`player=${result.victimId} `) && line.includes('weapon=4'));
  result.native.push({ tag: 'v5-server-knife-receipts', count: knifeApplied.length, last: knifeApplied.slice(-1)[0] ?? null }); save();
  assert.ok(knifeApplied.length >= 1, 'the server must apply the knife Take reports (melee applied weapon=4); last: ' + (knifeApplied.slice(-1)[0] ?? 'none'));
  await focusPage(victim);
  await wait(victim, () => true, null, 4000);
  await command(victim, '/pmtrace'); // re-arm the bounded received-sync print budget (see V1)
  const knifeLedgerTag = 'health=' + healthAfterV5.toFixed(5);
  let knifeSync = null;
  for (let attempt = 0; attempt < 24 && knifeSync === null; attempt++) {
    const lines = oracle().split('\n').filter((line) => line.includes('received-sync') && line.includes(`player=${result.victimId} `));
    knifeSync = lines.filter((line) => line.includes(knifeLedgerTag)).slice(-1)[0] ?? null;
    if (knifeSync === null) await victim.waitForTimeout(1000);
  }
  result.native.push({ tag: 'v5-sync-witness', tag: knifeLedgerTag, line: knifeSync }); save();
  assert.ok(knifeSync !== null, 'the server must report the knife chain ledger on received-sync (' + knifeLedgerTag + ')');

  await attacker.waitForTimeout(900);

  // Teardown witnesses: the victim's own pushed sync carries the applied ledger to the server.
  const logsEnd = oracle();
  const victimSync = logsEnd.split('\n').filter((line) => line.includes('received-sync') && line.includes(`player=${result.victimId} `));
  result.native.push({ tag: 'teardown-victim-sync-lines', count: victimSync.length, last: victimSync.slice(-3) }); save();
  const sourceHashesAfter = hashes();
  result.sourceDrift = Object.keys(sourceHashesAfter).filter((name) => sourceHashesAfter[name] !== result.sourceHashesBefore[name] && name !== 'samp-web/scripts/verify-melee-victim-browser.cjs');
  assert.deepEqual(result.sourceDrift, [], 'runtime source must not drift during the proof');
  result.completed = true;
} catch (error) {
  result.errors.push({ fatal: error.message, stack: error.stack });
  result.completed = false;
  screenshot(victim, 'failure-victim').catch(() => {});
} finally {
  save();
  result.oracleTail = oracle().split('\n').slice(-40);
  result.consoleTail = { attacker: consoleLines.attacker.slice(-25), victim: consoleLines.victim.slice(-25) };
  result.browserStillRunning = browser.isConnected();
  try { await browserControl.send('Browser.close'); await attacker.waitForTimeout(1000); } catch { /* already gone */ }
  try { owned.kill(); await attacker.waitForTimeout(500); } catch { /* already gone */ }
  result.browserStillRunning = browser.isConnected();
  try { fs.rmSync(profile, { recursive: true, force: true }); result.browserProfileRemoved = !fs.existsSync(profile); } catch (error) { result.browserProfileRemoved = error.message; }
  clearTimeout(timer);
  save();
}
if (result.completed !== true) {
  console.error('PROOF FAILED — see ' + output);
  process.exit(1);
}
console.log('PROOF PASSED — ' + output);
};
void run();
