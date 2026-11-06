/** Two actual clients: an on-foot pistol shooter and an exposed native424 occupant.
 * Diagnostic reads and ordinary UI/native fixture commands only; no injected shots,
 * health changes for accepted damage, collision bypasses or renderer transforms.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

/** Explicit bounded scope; selecting a model never silently drops torso assertions. */
function parseOccupantOptions(args) {
  const options = { requested: 'both', model: 424, zones: 'head-torso' };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index], value = args[index + 1];
    assert.ok(['--case', '--model', '--zones'].includes(key) && value !== undefined, 'Unknown/missing option; use --help');
    assert.ok(!seen.has(key), 'Duplicate option: ' + key); seen.add(key);
    if (key === '--case') { assert.ok(['driver', 'passenger', 'both'].includes(value)); options.requested = value; }
    else if (key === '--model') { assert.ok(['424', '480'].includes(value), 'Only native fixture models424/480 are supported'); options.model = +value; }
    else { assert.ok(['head', 'head-torso'].includes(value), 'Explicit head or head-torso scope required'); options.zones = value; }
  }
  return options;
}

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-occupant-shots-browser.cjs [--case driver|passenger|both] [--model 424|480] [--zones head|head-torso]');
  console.log('Requires local HMR-off stack, native /vcsetupopen model424 fixture, /vcdriver, /vopass, /vocheck, /vccheck, /pmtrace, /pmcheck, /playwall, /playclear and ordinary weapon/vitals commands.');
  console.log('Default424 head+torso remains strict. Explicit --model 480 --zones head accepts bounded HEAD-ONLY armour/overflow/lethal; torso/window/drive-by remain separate. Real HAnim/COL nearest rays, actual mouse shots, wall/chassis/veto and native200/211 remain required.');
  console.log('Not run during preparation. Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. Deadline420s per case.');
  process.exit(0);
}
const options = parseOccupantOptions(process.argv.slice(2));
const requested = options.requested, nativeModel = options.model, zoneScope = options.zones;
const modes = requested === 'both' ? ['driver', 'passenger'] : [requested];
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'This fixture verifier is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/occupant-shots-browser');
fs.mkdirSync(output, { recursive: true });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/weapons/weapon-system.ts',
  'opensa-main/packages/game/src/weapons/ray-hits.ts',
  'opensa-main/packages/game/src/plugins/mp/ped-hit-zones.ts',
  'opensa-main/packages/game/src/plugins/mp/victim-hit-history.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-health.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-ped-rig.ts',
  'opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/game.ts',
  'opensa-main/packages/game/src/input/availability-input.ts',
  'opensa-main/packages/game/src/input/mouse/mouse-buttons-source.ts',
  'opensa-main/packages/game/src/input/pointer/pointer-look-source.ts',
  'opensa-main/apps/web/src/ui/input-availability.ts',
  'samp-web/src/worker/samp-worker.ts', 'samp-web/src/worker/protocol.ts',
  'samp-web/src/worker/cached-input-neutralization.ts',
  'samp-web/src/client/samp-session.ts', 'samp-web/src/worker/samp-client.ts',
  'samp-web/scripts/verify-occupant-shots-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name,
  createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex'),
]));
const result = {
  startedAt: new Date().toISOString(), requested, nativeModel, zoneScope, sourceHashesBefore: hashes(),
  scope: `On-foot pistol22 against actually exposed native${nativeModel} driver/front passenger; explicit ${zoneScope} damage scope, ordinary primary200/211 vitals, authored occlusion, death/respawn. No seated fire/glass continuation${zoneScope === 'head' ? '/torso acceptance' : ''}.`,
  commands: [], cases: [], errors: [], screenshots: [],
};
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], {
    encoding: 'utf8', maxBuffer: 24 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs);
  return logs;
};
const close = (value, expected, label) => assert.ok(Math.abs(value - expected) < 0.035, `${label}: ${value} != ${expected}`);
const wrap = (value) => Math.atan2(Math.sin(value), Math.cos(value));

/** A partial exposed cap can legitimately be missed by ordinary spread. */
function headAttemptKind(shots, victimId) {
  assert.equal(shots.length, 1, 'Exactly one actual shot per bounded head attempt');
  const shot = shots[0]; assert.equal(shot.weapon, 22);
  if (shot.bodypart === 9 && shot.hitId === victimId) return 'head';
  if (shot.bodypart === null) return 'miss';
  throw new Error('Head attempt hit an unexpected ped zone/identity; retain diagnostic');
}

/** Concrete pool/driver/native evidence; never turn a missing health row into pristine HP. */
function carryingHealthEvidence(mode, vehicleId, before, after, nativeBefore, nativeAfter) {
  const poolHealth = (state, label) => {
    const car = state.pool.find((entry) => entry.VehicleID === vehicleId);
    assert.ok(car && typeof car.Health === 'number' && Number.isFinite(car.Health), label + ': concrete carrying-car pool health required');
    return car.Health;
  };
  const evidence = { poolBefore: poolHealth(before, 'before'), poolAfter: poolHealth(after, 'after'), nativeBefore, nativeAfter };
  for (const [label, native] of [['before', nativeBefore], ['after', nativeAfter]]) {
    assert.ok(native && native.vehicle === vehicleId && typeof native.health === 'number' && Number.isFinite(native.health), label + ': independent owner car HP getter required');
  }
  close(evidence.poolAfter, evidence.poolBefore, 'Direct ped hit must preserve carrying-car pool HP');
  close(nativeAfter.health, nativeBefore.health, 'Direct ped hit must preserve independent native carrying-car HP');
  close(evidence.poolBefore, nativeBefore.health, 'Before pool/native carrying-car HP');
  close(evidence.poolAfter, nativeAfter.health, 'After pool/native carrying-car HP');
  if (mode === 'driver') {
    const driverHealth = (state, label) => {
      const local = state.vehicleCombat.local;
      assert.ok(local && local.driver === true && local.vehicleId === vehicleId && typeof local.health === 'number' && Number.isFinite(local.health), label + ': concrete local driver health required');
      return local.health;
    };
    evidence.driverBefore = driverHealth(before, 'before');
    close(evidence.driverBefore, nativeBefore.health, 'Before local driver/native carrying-car HP');
    // Lethal ped death ends local driver authority. Absence is explicit, never a1000 fallback.
    if (after.vitals.health > 0 || after.vehicleCombat.local !== null) {
      evidence.driverAfter = driverHealth(after, 'after');
      close(evidence.driverAfter, nativeAfter.health, 'After local driver/native carrying-car HP');
    } else evidence.driverAfter = null;
  }
  return evidence;
}

/** Native RPC147 reset pins the cached pool and live driver to an honest shared baseline. */
function carryingHealthResetEvidence(mode, vehicleId, state, native) {
  const evidence = carryingHealthEvidence(mode, vehicleId, state, state, native, native);
  close(evidence.poolBefore, 1000, 'Native carrying-car reset must reach the actual pool');
  close(native.health, 1000, 'Native carrying-car reset must reach the independent getter');
  return evidence;
}

/** Browser-evaluated raw look delta while the real mouse holds RMB. Do not
 * synthesize a second pointerdown or silently publish the default buttons=0.
 */
function dispatchHeldAimMotion([movementX, movementY]) {
  document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true,
    button: -1, buttons: 2, movementX, movementY,
  }));
}
function assertOccupantInput(witness, requireAim = false) {
  assert.ok(witness.inputAvailable === true && witness.hidden === false && witness.hasFocus === true,
    'occupant input phase requires visible focused gameplay with input available');
  if (requireAim) {
    assert.equal(witness.controlsEnabled, true, 'actual shooter weapon controls must be enabled');
    assert.equal(witness.aiming, true, 'actual held RMB weapon aim required before a precise shot');
  }
}

/** Read-only geometric preflight in native Z-up. Mirrors only camera skip constants,
 * then queries actual physics without excluding the carrying car. Sphere entries
 * are calculated independently from published rendered native HAnim zones.
 */
function probe({ victimId, vehicleId, bodypart, kind, actualRay, suppliedZones }) {
  const state = window.__opensaCombat.snapshot();
  const zones = suppliedZones ?? state.targets.find((target) => target.playerId === victimId)?.zones ?? [];
  const camera = window.__opensaCamera.snapshot();
  const raw = window.__opensaMarkers.camera.getWorldDirection(window.__opensaMarkers.camera.position.clone());
  const viewDirection = [raw.x, -raw.z, raw.y];
  const player = window.__opensaMp.character().position;
  const car = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
  const collider = window.__opensaVehicleCollisions.snapshot().find((row) => row.vehicleId === vehicleId);
  const entry = (origin, direction, zone) => {
    const offset = origin.map((value, axis) => value - zone.center[axis]);
    const c = offset.reduce((sum, value) => sum + value * value, 0) - zone.radius ** 2;
    const projected = offset.reduce((sum, value, axis) => sum + value * direction[axis], 0);
    const discriminant = projected ** 2 - c;
    if (c > 0 && discriminant < 0) return null;
    const distance = c <= 0 ? 0 : -projected - Math.sqrt(Math.max(0, discriminant));
    return distance < 0 ? null : distance;
  };
  const inspect = (point, supplied) => {
    let origin = supplied?.origin ?? camera.position;
    const delta = point.map((value, axis) => value - origin[axis]);
    const length = Math.hypot(...delta);
    if (length < 0.001) return null;
    const direction = supplied?.direction ?? delta.map((value) => value / length);
    if (!supplied) {
      const along = direction.reduce((sum, value, axis) => sum + value * (player[axis] + (axis === 2 ? 1 : 0) - origin[axis]), 0);
      const skip = Math.max(0, along - 1);
      origin = origin.map((value, axis) => value + direction[axis] * skip);
    }
    const ped = zones.map((zone) => ({ zone, distance: entry(origin, direction, zone) }))
      .filter((hit) => hit.distance !== null).sort((a, b) => a.distance - b.distance)[0] ?? null;
    const world = window.__opensaMp.raycast(origin, direction, 100);
    const exposed = ped !== null && (!world || world.toi > ped.distance + 0.025);
    return { point, origin, direction, ped, world, exposed, clearance: ped ? (world?.toi ?? 100) - ped.distance : null };
  };
  if (actualRay) return { zones, camera, collider, ray: inspect(actualRay.hit, actualRay), viewDirection };
  if (!car) return { zones, camera, collider, candidates: [], selected: null, viewDirection };
  const points = kind === 'chassis' ? [[car.Position.x, car.Position.y, car.Position.z + 0.1]]
    : zones.filter((zone) => zone.bodypart === bodypart).flatMap((zone) =>
      [[0, 0, 0], [0, 0, 0.6], [0.5, 0, 0], [-0.5, 0, 0], [0, 0.5, 0], [0, -0.5, 0]]
        .map((offset) => zone.center.map((value, axis) => value + offset[axis] * zone.radius)));
  const candidates = points.map((point) => inspect(point)).filter(Boolean);
  const suitable = candidates.filter((ray) => kind === 'chassis'
    ? ray.world && collider && ray.world.body === collider.body && (!ray.ped || ray.world.toi + 0.025 < ray.ped.distance)
    : kind === 'wall'
      ? ray.world && ray.ped && ray.world.body !== collider?.body && ray.world.toi + 0.025 < ray.ped.distance
      : ray.exposed && ray.ped.zone.bodypart === bodypart);
  suitable.sort((a, b) => (b.clearance ?? 0) - (a.clearance ?? 0));
  return { zones, camera, collider, candidates, selected: suitable[0] ?? null, viewDirection };
}

async function runCase(browser, mode) {
  const row = { mode, samples: [], inputPhases: [], aims: [], shots: [], native: [], startedAt: new Date().toISOString() };
  const oracleStart = oracle().length;
  result.cases.push(row); save();
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [shooter, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const who = (page) => page === shooter ? 'shooter' : 'victim';
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const command = async (page, text, delay = 200) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ mode, who: who(page), text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(delay);
  };
  const read = (page) => page.evaluate(() => ({
    input: { inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() },
    pointers: window.__occupantProofPointers,
    id: window.__opensaMp.mp.localPlayerId(), combat: window.__opensaCombat.snapshot(),
    vitals: window.__opensaMp.vitals(), character: window.__opensaMp.character(),
    session: window.__opensaMp.session(), twin: window.__opensaMp.twin(), seating: window.__opensaMp.localSeating(),
    enter: window.__opensaMp.enterState(), vehicles: window.__opensaVehicles.snapshot(),
    vehicleCombat: window.__opensaVehicleCombat.snapshot(), collision: window.__opensaVehicleCollisions.snapshot(),
    bullets: window.__occupantProofBullets, localWire: window.__opensaMp.localWire(),
    pool: [...window.__opensaMp.mp.vehiclesOf().values()],
  }));
  const inputPhase = async (page, phase, label, requireAim = false) => {
    const witness = await page.evaluate(() => {
      const combat = window.__opensaCombat.snapshot();
      return { inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus(),
        controlsEnabled: combat.controlsEnabled, aiming: combat.weapon.aiming, at: Date.now() };
    });
    row.inputPhases.push({ who: who(page), phase, label, ...witness }); save();
    assertOccupantInput(witness, requireAim); return witness;
  };
  const sample = async (tag) => {
    const sample = { tag, at: new Date().toISOString(), shooter: await read(shooter), victim: await read(victim) };
    row.samples.push(sample); save();
    console.log(JSON.stringify({ mode, tag, vitals: sample.victim.vitals, twin: sample.victim.twin }));
    return sample;
  };
  const screenshot = async (page, name) => {
    const filename = mode + '-' + name + '.png';
    await page.screenshot({ path: path.join(output, filename), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(filename); save();
  };
  const release = async () => {
    await shooter.mouse.up({ button: 'left' }).catch(() => {});
    await shooter.mouse.up({ button: 'right' }).catch(() => {});
  };
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ mode, who: who(page), message: error.message, stack: error.stack }); save(); });
    await page.goto(url.href); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaCombat?.snapshot && !!window.__opensaMp?.raycast && !!window.__opensaVehicleCollisions && !!window.__opensaMarkers?.camera, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname);
    await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await page.evaluate(() => {
      window.__occupantProofBullets = [];
      window.__occupantProofPointers = [];
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) window.addEventListener(type, (event) => {
        if (event.pointerType !== 'mouse') return;
        const rows = window.__occupantProofPointers;
        rows.push({ type: event.type, button: event.button, buttons: event.buttons, pointerId: event.pointerId,
          isTrusted: event.isTrusted, onCanvas: event.target === document.querySelector('canvas'), at: Date.now() });
        if (rows.length > 256) rows.shift();
      }, true);
      window.__opensaMp.mp.onRemoteUpdate((event) => {
        if (event.type === 'incomingBullet' || event.type === 'incomingVehicleBullet' || event.type === 'remoteBullet') {
          window.__occupantProofBullets.push({ at: Date.now(), ...event });
        }
      });
    });
  };
  const nativeCheck = async (tag, seated = true) => {
    await command(victim, '/vocheck ' + tag);
    const logs = oracle();
    const matches = [...logs.matchAll(/\[vocheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) vehicleHealth=([-\d.]+) health=([-\d.]+) armour=([-\d.]+) deaths=(\d+) cause=(\d+) killer=(\d+)/g)];
    const m = matches.filter((m) => +m[1] === row.victimId && m[2] === tag).pop();
    assert.ok(m, 'Missing independent /vocheck marker ' + tag);
    const check = { tag, state: +m[3], vehicle: +m[4], seat: +m[5], vehicleHealth: +m[6], health: +m[7], armour: +m[8], deaths: +m[9], cause: +m[10], killer: +m[11] };
    row.native.push(check); save();
    if (seated) {
      assert.equal(check.state, mode === 'driver' ? 2 : 3, 'Accepted damage must retain primary seated mode');
      assert.equal(check.seat, mode === 'driver' ? 0 : 1);
      assert.equal(check.vehicle, row.vehicleId);
      const state = await read(victim);
      // Client->server200/211 carry raw truncated bytes; relayed nibble compression is separate.
      close(check.health, Math.trunc(state.vitals.health), 'Native primary health byte');
      close(check.armour, Math.trunc(state.vitals.armour), 'Native primary armour byte');
      await command(victim, '/pmcheck ' + tag);
      const trace = [...oracle().matchAll(/\[pmcheck\] player=(\d+) tag=(\S+).*?updates=(\d+),(\d+),(\d+)/g)]
        .filter((m) => +m[1] === row.victimId && m[2] === tag).pop();
      assert.ok(trace, 'Missing native primary-sync counters');
      const updates = trace.slice(3, 6).map(Number); check.updates = updates;
      assert.ok(updates[mode === 'driver' ? 0 : 1] > 0, 'Normal seated primary must continue');
      assert.equal(updates[mode === 'driver' ? 1 : 0], 0, 'Wrong vehicle primary authority');
      assert.equal(updates[2], 0, 'No primary207 while seated'); save();
    }
    return check;
  };
  const vitals = async (health, armour) => {
    await release(); await command(victim, `/vitals ${health} ${armour}`);
    await wait(victim, ([health, armour]) => Math.abs(window.__opensaMp.vitals().health - health) < 0.025 && Math.abs(window.__opensaMp.vitals().armour - armour) < 0.025, [health, armour]);
  };
  const carryingCarBefore = new Map();
  row.carryingCarNative = [];
  const nativeCarCheck = async (label, phase) => {
    const tag = 'oc-' + mode + '-' + label + '-' + phase;
    // Shooter owns gVcVehicle even after victim death; victim GetPlayerVehicleID may be0.
    await command(shooter, '/vccheck ' + tag);
    let match;
    for (let attempt = 0; attempt < 40 && !match; attempt++) {
      const matches = [...oracle().matchAll(/\[vccheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) health=([-\d.]+) playerHealth=([-\d.]+) pos=([^ ]+)/g)]
        .filter((entry) => +entry[1] === row.shooterId && entry[2] === tag);
      assert.ok(matches.length <= 1, 'Independent car HP command must run once');
      match = matches[0];
      if (!match) await shooter.waitForTimeout(100);
    }
    assert.ok(match, 'Missing independent shooter-owner car HP getter ' + tag);
    const check = { tag, phase, playerId: +match[1], state: +match[3], vehicle: +match[4], health: +match[5], playerHealth: +match[6] };
    assert.equal(check.vehicle, row.vehicleId, 'Owner getter must identify the actual carrying car');
    assert.ok(Number.isFinite(check.health)); row.carryingCarNative.push(check); save(); return check;
  };
  const aim = async (bodypart, label, kind = 'exposed') => {
    await release();
    // Read native HP before aiming: chat focus must not interrupt a held RMB aim.
    if (kind === 'exposed') carryingCarBefore.set(label, await nativeCarCheck(label, 'before'));
    await shooter.bringToFront();
    await wait(shooter, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await shooter.evaluate(() => document.activeElement?.blur());
    await inputPhase(shooter, 'before-aim-keydown', label);
    // Center(640,400) can land on the ordinary CLICK TO PLAY overlay.
    // The real press must reach canvas; retain the actual hit-test witness.
    await shooter.mouse.move(640, 500);
    const pointerTarget = await shooter.evaluate(() => {
      const target = document.elementFromPoint(640, 500);
      return { at: Date.now(), x: 640, y: 500, onCanvas: target === document.querySelector('canvas'),
        tag: target?.tagName, text: target?.textContent?.slice(0, 100) };
    });
    row.pointerTargets ??= []; row.pointerTargets.push({ label, ...pointerTarget }); save();
    assert.equal(pointerTarget.onCanvas, true, 'Actual RMB target must be gameplay canvas');
    await shooter.mouse.down({ button: 'right' });
    await wait(shooter, () => window.__opensaCombat.snapshot().weapon.aiming);
    await shooter.waitForTimeout(150);
    await inputPhase(shooter, 'after-aim-keydown', label, true);
    const measurements = [];
    for (let step = 0; step < 30; step += 1) {
      const view = await shooter.evaluate(probe, { victimId: row.victimId, vehicleId: row.vehicleId, bodypart, kind });
      measurements.push(view);
      if (!view.selected) {
        row.aims.push({ label, bodypart, kind, measurements }); save();
        await screenshot(shooter, label + '-blocked-geometry');
        throw new Error(`${mode}/${label}: no honest ${kind} ray through the requested rendered HAnim zone/native COL. Do not ignore chassis/windows; inspect retained candidates.`);
      }
      assert.equal(view.camera.script, false, 'Ordinary follow camera required');
      assert.ok(view.collider?.enabled && view.collider.authored, 'Shooter must retain actual carrying-car COL');
      const pivot = view.camera.lastQuery?.origin;
      assert.ok(pivot, 'Camera pivot required for ordinary pointer aim');
      const to = view.selected.point.map((value, axis) => value - pivot[axis]);
      const n = to.map((value) => value / Math.hypot(...to));
      const yaw = wrap(Math.atan2(-n[0], n[1]) - Math.atan2(-view.viewDirection[0], view.viewDirection[1]));
      const polar = Math.acos(Math.max(-1, Math.min(1, -n[2]))) - Math.acos(Math.max(-1, Math.min(1, -view.viewDirection[2])));
      const target = view.selected.point.map((value, axis) => value - view.camera.position[axis]);
      const along = target.reduce((sum, value, axis) => sum + value * view.viewDirection[axis], 0);
      const miss = Math.sqrt(Math.max(0, target.reduce((sum, value) => sum + value * value, 0) - along ** 2));
      if (along > 0 && miss < (kind === 'chassis' ? 0.025 : view.selected.ped.zone.radius * 0.15)) {
        row.aims.push({ label, bodypart, kind, measurements }); save(); return view;
      }
      // Native PointerEvent movement fields are integers: fractional values truncate
      // toward0 and can stall forever just below one pixel. Use nearest real pixels.
      view.lookCorrection = [Math.round(Math.max(-120, Math.min(120, -yaw / 0.004))),
        Math.round(Math.max(-120, Math.min(120, -polar / 0.004)))];
      await shooter.evaluate(dispatchHeldAimMotion, view.lookCorrection);
      await shooter.waitForTimeout(80);
    }
    row.aims.push({ label, bodypart, kind, measurements }); save(); throw new Error(label + ': pointer aim did not converge');
  };
  const fire = async (label, expectation, bodypart) => {
    const before = await sample(label + '-before');
    const beforeLogs = oracle();
    const damageCount = (logs, taking) => logs.split('\n').filter((line) => line.includes(taking
      ? `[dmg] take ${row.victimId} from ${row.shooterId} `
      : `[dmg] give ${row.shooterId} to ${row.victimId} `) && line.includes('weapon=22')).length;
    await inputPhase(shooter, 'before-fire-keydown', label, true);
    // Playwright emits the actual LMB/RMB chord masks; no synthetic second pointerdown.
    await shooter.mouse.down({ button: 'left' });
    try { await shooter.waitForTimeout(60); await inputPhase(shooter, 'fire-held-before-keyup', label, true); }
    finally { await shooter.mouse.up({ button: 'left' }); }
    await inputPhase(shooter, 'after-fire-keyup', label, true);
    await wait(shooter, (count) => window.__opensaCombat.snapshot().shots.length > count, before.shooter.combat.shots.length);
    const proposed = (await read(shooter)).combat.shots.slice(before.shooter.combat.shots.length);
    const spreadMiss = expectation === 'ped' && zoneScope === 'head' && headAttemptKind(proposed, row.victimId) === 'miss';
    if (expectation === 'ped' && !spreadMiss) await wait(victim, (count) => window.__opensaCombat.snapshot().received.length > count, before.victim.combat.received.length);
    await shooter.waitForTimeout(expectation === 'veto' ? 850 : 350);
    await release();
    const after = await sample(label + '-after');
    const outgoing = after.shooter.combat.shots.slice(before.shooter.combat.shots.length);
    const received = after.victim.combat.received.slice(before.victim.combat.received.length);
    const bullets = after.victim.bullets.slice(before.victim.bullets.length);
    assert.equal(outgoing.length, 1, 'One actual mouse-fired pistol round');
    assert.equal(outgoing[0].weapon, 22);
    const detail = { label, expectation, bodypart, spreadMiss, requestedHeadAccepted: expectation === 'ped' && !spreadMiss && zoneScope === 'head', outgoing, received, bullets, before: before.victim.vitals, after: after.victim.vitals };
    row.shots.push(detail); save();
    const nativeShots = (logs) => logs.split('\n').filter((line) => line.includes(`[vcshot] player=${row.shooterId} weapon=22 `));
    detail.nativeShotDelta = nativeShots(oracle()).slice(nativeShots(beforeLogs).length);
    assert.equal(detail.nativeShotDelta.length, 1, 'Exactly one independent native shot callback per mouse-fired round');
    if (expectation === 'ped' && !spreadMiss) {
      assert.equal(outgoing[0].hitId, row.victimId);
      assert.equal(outgoing[0].bodypart, bodypart);
      assert.equal(received.length, 1);
      assert.equal(received[0].accepted, true, 'Victim must independently accept actual seated geometry/history');
      assert.equal(received[0].bodypart, bodypart);
      const actual = bullets.find((event) => event.type === 'incomingBullet' && event.playerId === row.shooterId);
      assert.ok(actual, 'Actual native206 relay required');
      assert.equal(actual.data.HitType, 1); assert.equal(actual.data.HitID, row.victimId);
      detail.carryingCarHealth = carryingHealthEvidence(mode, row.vehicleId, before.victim, after.victim,
        carryingCarBefore.get(label), await nativeCarCheck(label, 'after'));
      const logs = oracle();
      assert.ok(logs.includes(`[vcshot] player=${row.shooterId} weapon=22 type=1 hit=${row.victimId} `), 'Native shot callback must identify the ped');
      assert.ok(logs.split('\n').some((line) => line.includes(`[dmg] take ${row.victimId} from ${row.shooterId} `) && line.includes(`weapon=22 bodypart=${bodypart}`)), 'Native victim take-damage callback required');
      assert.equal(damageCount(logs, true), damageCount(beforeLogs, true) + 1, 'Exactly one native victim take-damage callback');
      assert.equal(damageCount(logs, false), damageCount(beforeLogs, false) + 1, 'Exactly one native shooter give-damage callback');
    } else {
      close(after.victim.vitals.health, before.victim.vitals.health, label + ' blocked HP');
      close(after.victim.vitals.armour, before.victim.vitals.armour, label + ' blocked armour');
      assert.equal(received.filter((event) => event.accepted).length, 0, 'Occlusion/veto must not damage ped');
      assert.equal(damageCount(oracle(), true), damageCount(beforeLogs, true), 'Blocked shot must not emit native victim damage');
      if (spreadMiss) {
        assert.equal(damageCount(oracle(), false), damageCount(beforeLogs, false), 'A real spread miss emits no player give-damage');
        detail.missCarNativeBefore = carryingCarBefore.get(label);
        detail.missCarNativeAfter = await nativeCarCheck(label, 'after-miss');
      }
      if (expectation === 'veto') assert.equal(bullets.length, 0, 'Native veto must prevent relay');
      if (expectation === 'chassis') assert.ok(oracle().includes(`[vcshot] player=${row.shooterId} weapon=22 type=2 hit=${row.vehicleId} `), 'Actual chassis hit callback required');
    }
    if (expectation !== 'veto') {
      const actual = bullets.find((event) => event.type === 'remoteBullet' && event.playerId === row.shooterId);
      assert.ok(actual, 'Accepted native206 visual relay required for actual geometric ray');
      const origin = [actual.data.Origin.x, actual.data.Origin.y, actual.data.Origin.z];
      const hit = [actual.data.HitPos.x, actual.data.HitPos.y, actual.data.HitPos.z];
      const delta = hit.map((value, axis) => value - origin[axis]);
      const direction = delta.map((value) => value / Math.hypot(...delta));
      const suppliedZones = before.shooter.combat.targets.find((target) => target.playerId === row.victimId)?.zones;
      detail.actualGeometry = await shooter.evaluate(probe, { victimId: row.victimId, vehicleId: row.vehicleId, actualRay: { origin, hit, direction }, suppliedZones });
      const ray = detail.actualGeometry.ray;
      if (expectation === 'ped' && !spreadMiss) {
        assert.equal(ray.exposed, true, 'Actual fired ray must hit the pre-shot rendered ped before authored solids');
        assert.equal(ray.ped.zone.bodypart, bodypart);
      } else if (expectation === 'chassis' || (spreadMiss && actual.data.HitType === 2)) {
        assert.equal(actual.data.HitType, 2); assert.equal(actual.data.HitID, row.vehicleId);
        assert.equal(ray.world?.body, detail.actualGeometry.collider?.body);
        assert.ok(!ray.ped || ray.world.toi + 0.025 < ray.ped.distance);
      } else if (expectation === 'wall') {
        assert.equal(actual.data.HitType, 0);
        assert.ok(ray.world && ray.ped && ray.world.toi + 0.025 < ray.ped.distance);
        assert.notEqual(ray.world.body, detail.actualGeometry.collider?.body);
      } else if (spreadMiss) {
        assert.equal(actual.data.HitType, 0, 'A spread miss must resolve to actual world/miss or carrying chassis');
        assert.ok(!ray.ped || (ray.world && ray.world.toi + .025 < ray.ped.distance), 'Real spread miss cannot hide an earlier rendered ped hit');
      }
    }
    await screenshot(shooter, label + '-shooter'); await screenshot(victim, label + '-victim'); save();
    return after;
  };
  const fireBoundedHead = async (label, health, armour) => {
    row.headAttempts ??= [];
    for (let attempt = 1; attempt <= 8; attempt++) {
      const attemptLabel = label + '-attempt' + attempt;
      await release();
      // Ordinary spread can hit the carrying car. Its live driver's health is
      // authoritative; the driver's own pool remains an earlier RPC147 seed.
      // Reset through the rightful native owner, never through diagnostic state.
      const nativeBeforeReset = await nativeCarCheck(attemptLabel, 'before-reset');
      await command(shooter, '/vchealth 1000');
      await wait(victim, ({ mode, id }) => {
        const mp = window.__opensaMp;
        const car = mp.mp.vehiclesOf().get(id);
        const local = window.__opensaVehicleCombat.snapshot().local;
        return car && Math.abs(car.Health - 1000) < .025
          && (mode !== 'driver' || (local?.driver === true && local.vehicleId === id && Math.abs(local.health - 1000) < .025));
      }, { mode, id: row.vehicleId });
      const nativeAfterReset = await nativeCarCheck(attemptLabel, 'after-reset');
      const resetState = await read(victim);
      row.carryingCarResets ??= [];
      row.carryingCarResets.push({ label: attemptLabel, nativeBeforeReset, nativeAfterReset,
        evidence: carryingHealthResetEvidence(mode, row.vehicleId, resetState, nativeAfterReset) }); save();
      await vitals(health, armour);
      await aim(9, attemptLabel); const after = await fire(attemptLabel, 'ped', 9);
      const detail = row.shots.at(-1); row.headAttempts.push({ label, attempt, actualLabel:attemptLabel, accepted:detail.requestedHeadAccepted, spreadMiss:detail.spreadMiss }); save();
      if (detail.requestedHeadAccepted) return after;
    }
    throw new Error(label + ': bounded8 ordinary spread attempts did not produce the required actual accepted head hit');
  };
  let environment = null;
  try {
    const suffix = Date.now().toString().slice(-6);
    await Promise.all([boot(shooter, 'ocS' + suffix), boot(victim, 'ocV' + suffix)]);
    row.shooterId = (await read(shooter)).id; row.victimId = (await read(victim)).id;
    environment = await shooter.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(shooter, '/weather 0'); await command(shooter, '/wtime 12');
    await command(shooter, nativeModel === 424 ? '/vcsetupopen' : '/vcsetupopen480'); await command(victim, '/vcpeer'); await command(victim, '/voinit');
    await wait(shooter, (id) => [...window.__opensaMp.mp.vehiclesOf().values()].some((car) => car.ModelID === id), nativeModel);
    row.vehicleId = await shooter.evaluate((id) => [...window.__opensaMp.mp.vehiclesOf().values()].find((car) => car.ModelID === id).VehicleID, nativeModel);
    assert.ok(oracle().includes(`vehicle=${row.vehicleId} model=${nativeModel}`), 'Required exact native model setup marker absent');
    await command(victim, (mode === 'driver' ? '/vcdriver ' : '/vopass ') + row.shooterId);
    await wait(victim, ({ mode, id }) => window.__opensaMp.enterState().seated && window.__opensaMp.twin()?.vehicleId === id && window.__opensaMp.twin()?.passenger === (mode === 'passenger'), { mode, id: row.vehicleId });
    await wait(shooter, (id) => window.__opensaCombat.snapshot().targets.some((target) => target.playerId === id && target.zones.length === 12), row.victimId);
    await command(victim, '/pmtrace'); await shooter.waitForTimeout(700);
    await command(shooter, '/resetw'); await command(shooter, '/erwep 22 100'); await command(shooter, '/armed 22');
    await sample('actual-open-top-occupant-baseline'); await nativeCheck('oc-' + mode + '-baseline');
    await screenshot(victim, 'actual' + nativeModel + '-seat');

    // Authored chassis still wins where it lies in front of the seated ped.
    await aim(null, 'solid-chassis-control', 'chassis');
    await fire('solid-chassis-control', 'chassis', null);
    await command(shooter, '/vchealth 1000');

    // Exact native world object, no manufactured collider or ignored chassis.
    await command(shooter, '/playwall'); await shooter.waitForTimeout(600);
    await aim(9, 'solid-world-wall-control', 'wall');
    await fire('solid-world-wall-control', 'wall', null);
    await command(shooter, '/playclear');

    // The original east shooter sees the driver through the far passenger-side COL.
    // Use an ordinary native road placement on the target's near side for ped shots.
    await command(shooter, '/ocside ' + (mode === 'driver' ? 0 : 1));
    await wait(shooter, (x) => {
      const c = window.__opensaMp.character();
      return c.grounded && Math.abs(c.bodyPosition[0] - x) < .15 && Math.abs(c.bodyPosition[1] + 1655) < .15;
    }, mode === 'driver' ? 2436 : 2450);
    row.shooterNearSide = await read(shooter); save();
    const sideMarker = `[ocside] player=${row.shooterId} side=${mode === 'driver' ? 0 : 1} `;
    assert.ok(oracle().includes(sideMarker), 'Independent native near-side placement marker required');

    await vitals(100, 20); await command(shooter, '/vcblock 1');
    await aim(9, 'native-shot-veto'); await fire('native-shot-veto', 'veto', 9);
    await command(shooter, '/vcblock 0');
    let after;
    if (zoneScope === 'head') after = await fireBoundedHead('exposed-head-armour', 100, 20);
    else { await aim(9, 'exposed-head-armour'); after = await fire('exposed-head-armour', 'ped', 9); }
    close(after.victim.vitals.health, 100, 'Armour absorbs head shot'); close(after.victim.vitals.armour, 11.75, 'Head armour loss');
    await nativeCheck('oc-' + mode + '-head');
    const overflowBodypart = zoneScope === 'head' ? 9 : 3;
    const overflowLabel = zoneScope === 'head' ? 'exposed-head-overflow' : 'exposed-torso-overflow';
    if (zoneScope === 'head') after = await fireBoundedHead(overflowLabel, 100, 3);
    else { await vitals(100, 3); await aim(overflowBodypart, overflowLabel); after = await fire(overflowLabel, 'ped', overflowBodypart); }
    close(after.victim.vitals.health, 94.75, 'Selected-zone armour overflow'); close(after.victim.vitals.armour, 0, 'Selected-zone exhausts armour');
    await nativeCheck('oc-' + mode + '-' + (zoneScope === 'head' ? 'head-overflow' : 'torso'));

    if (zoneScope === 'head') await fireBoundedHead('exposed-lethal-head', 4, 0);
    else { await vitals(4, 0); await aim(9, 'exposed-lethal-head'); await fire('exposed-lethal-head', 'ped', 9); }
    await wait(victim, () => window.__opensaMp.session().session === 'wasted');
    await sample('ordinary-occupant-death');
    await wait(victim, (id) => !window.__opensaMp.enterState().busy && window.__opensaMp.twin()?.vehicleId !== id, row.vehicleId);
    const death = await nativeCheck('oc-' + mode + '-death', false);
    assert.equal(death.deaths, 1); assert.equal(death.cause, 22); assert.equal(death.killer, row.shooterId);
    await wait(victim, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 45000);
    await screenshot(victim, 'ordinary-respawn');
    await command(victim, '/vcpeer');
    // vcpeer's observation point borders a wooden fence. Reuse the existing
    // authored road fixture so ordinary post-respawn input has actual clearance.
    await command(victim, '/ocside 1');
    await wait(victim, () => {
      const mp = window.__opensaMp, c = mp.character();
      return !mp.enterState().busy && mp.twin() === null && c.grounded
        && Math.abs(c.bodyPosition[0] - 2450) < .15 && Math.abs(c.bodyPosition[1] + 1655) < .15;
    });
    const beforeWalk = await read(victim);
    row.respawnWalkBefore = beforeWalk; save();
    await victim.bringToFront();
    await wait(victim, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await victim.evaluate(() => document.activeElement?.blur());
    await inputPhase(victim, 'before-respawn-walk', 'respawn-on-foot-controls'); await victim.keyboard.down('KeyW');
    try { await victim.waitForTimeout(800); } finally { await victim.keyboard.up('KeyW'); }
    await inputPhase(victim, 'after-respawn-walk', 'respawn-on-foot-controls');
    const final = await sample('respawn-on-foot-controls');
    assert.ok(Math.hypot(final.victim.character.position[0] - beforeWalk.character.position[0], final.victim.character.position[1] - beforeWalk.character.position[1]) > 0.5, 'Normal on-foot controls after occupant death');
    const respawned = await nativeCheck('oc-' + mode + '-respawned', false);
    assert.equal(respawned.state, 1); assert.equal(respawned.deaths, 1); assert.equal(respawned.cause, 22); assert.equal(respawned.killer, row.shooterId);
    const deaths = [...oracle().slice(oracleStart).matchAll(/\[vodeath\] player=(\d+) killer=(\d+) reason=(\d+) deaths=(\d+)/g)]
      .filter((m) => +m[1] === row.victimId && +m[2] === row.shooterId);
    row.deathCallbacks = deaths.map((m) => m[0]); assert.equal(deaths.length, 1, 'One native death callback in this case');
    row.completed = true; save();
  } catch (error) {
    row.failure = error.stack || String(error); save();
    await sample('failure-state').catch(() => {});
    await screenshot(shooter, 'failure-shooter').catch(() => {}); await screenshot(victim, 'failure-victim').catch(() => {});
    throw error;
  } finally {
    await release();
    if (environment) {
      await command(shooter, '/weather ' + environment.weather).catch(() => {});
      await command(shooter, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {});
    }
    for (const page of [victim, shooter]) {
      await command(page, '/playclear').catch(() => {}); await command(page, '/voclear').catch(() => {});
      if (await page.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) {
        await click(page, 'Disconnect').catch(() => {});
        await wait(page, () => window.__opensaMp.session().connection === 'closed').catch(() => {});
      }
    }
    for (const context of contexts) await context.close();
    row.finishedAt = new Date().toISOString(); save();
    try { oracle(); } catch (error) { row.oracleFailure = error.message; save(); }
  }
}

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({
    executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined),
    headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, modes.length * 420000);
  try {
    for (const mode of modes) await runCase(browser, mode);
    assert.equal(result.errors.length, 0, 'No page errors');
    result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Sources/fixture/assets must remain frozen');
    result.completed = true;
  } catch (error) { result.failure = error.stack || String(error); console.error(result.failure); process.exitCode = 1; }
  finally { clearTimeout(deadline); await browser.close(); result.finishedAt = new Date().toISOString(); save(); }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1; });
