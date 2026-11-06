/** Two-client browser gate: the LOCAL pilot's propeller follows the pilot's own throttle (docs/planes-2026-11-05). PREPARED, NOT RUN.
 *
 * Native evidence: CPlane::ProcessFlyingCarStuff exe 0x6CC1A6-0x6CC2FB - the powered propeller target is
 * 0.18 + accel * (0.34 - 0.18) for accel > 0 and 0.18 + accel * (0.18 - 0.05) for accel < 0, the speed closes 0.01 of the
 * gap per native frame (time constant 2 s). `accel` = [+0x994] = the pilot's accelerate - brake.
 *
 * REQUIRES (not in the tree yet, see canvas-host.patch.md):
 *   1. the canvas-host patch that adds `aircraft: localAircraft.snapshotOf(vehicle.body)` to `describeVehicle`
 *      (so `window.__opensaVehicles.snapshot().active.aircraft` = { propSpeed, retraction, rotorSpeed });
 *   2. the existing `/airfield <model>` fixture (derby.amx unchanged: no fixture edit is needed by this gate);
 *   3. services up (app 5173 / assets 3001 / bridge 8765 / omp-server), `--mute-audio` is set by the shared harness.
 *   A  owner seated as pilot of a Rustler: dynamics.kind 'plane', pilot true, `aircraft` read-out present.
 *   B  idle (no keys, 9 s): propSpeed within 0.18 +- 0.015 and dynamics.accelInput 0.
 *   C  W held 5 s on the strip: accelInput 1 sampled; propSpeed rises above 0.28 and never exceeds 0.345 (native max 0.34).
 *   D  W released, S held 4 s: accelInput < 0 sampled; the last propSpeed is below 0.14 and >= 0.08 under C's peak (native min 0.05).
 *   E  observer streams the plane (remote copy present, same model); zero page errors; no asset/driving warnings; source hashes unchanged.
 * Run (the parent only, exclusive lock, fresh output dir):
 *   cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-prop-gate \
 *     node docs/planes-2026-11-05/browser/verify-plane-prop-throttle.cjs
 */
const path = require('node:path');
const { start, planar, BAD_CONSOLE, assert } = require(path.resolve(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-prop-throttle', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/local-aircraft-visual.system.ts',
  'opensa-main/packages/game/src/vehicle/aircraft-visual.ts',
  'opensa-main/packages/game/src/vehicle/aircraft-visual-rules.ts',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'samp-web/docs/planes-2026-11-05/browser/verify-plane-prop-throttle.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 600000);
const { result, save, oracleLine, command, screenshot, hold, wait, active, remote } = h;
const sleep = (page, ms) => page.waitForTimeout(ms);
(async () => {
  let owner, observer;
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'PrpO' + suffix; result.observerName = 'PrpV' + suffix;
    await h.boot(owner, result.ownerName); await h.boot(observer, result.observerName);
    await command(observer, '/airfield 0'); await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.observerName} vehicle=\\d+ model=0 `), 'observer /airfield 0');
    await wait(observer, () => window.__opensaMp.character().grounded);

    const A = result.steps.A = {};
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
    const id = A.vehicleId = +m[1]; A.spawnZ = +m[2]; save();
    await wait(observer, ([v, mod]) => window.__opensaMp.mp.vehiclesOf().get(v)?.ModelID === mod && !!window.__opensaObjects.vehicleRootOf(v), [id, MODEL], 90000);
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);

    // Camera-bearing walk + Enter, copied from verify-plane-browser.cjs (the seating lessons of runs 46-85).
    const walkKeyToward = (page, vid) => page.evaluate((vehicleId) => {
      const v = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
      const snap = window.__opensaCamera?.snapshot?.();
      const me = window.__opensaMp.character().position;
      if (!v || !v.Position || !snap) return null;
      const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]);
      const bearing = Math.atan2(v.Position.y - me[1], v.Position.x - me[0]);
      const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view));
      return { key: Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD' };
    }, vid);
    const trace = A.approach = []; let flip = 0; let sideStep = null; let sideTaps = 0;
    const until = Date.now() + 60000;
    for (;;) {
      if (await owner.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) break;
      if (Date.now() > until) throw new Error(`never seated (${JSON.stringify(trace.slice(-8))})`);
      if (await owner.evaluate(() => window.__opensaMp.enterState().busy)) { await sleep(owner, 900); continue; }
      const gap = planar((await remote(owner, id)).gta, await owner.evaluate(() => window.__opensaMp.character().position));
      if (gap <= 4.6) { trace.push({ phase: 'enter', gap: +gap.toFixed(2) }); await hold(owner, ['Enter'], 120); await sleep(owner, 900); continue; }
      const before = await owner.evaluate(() => window.__opensaMp.character().position);
      const key = sideStep ?? (await walkKeyToward(owner, id))?.key ?? 'KeyW';
      await hold(owner, [key], 400);
      const after = await owner.evaluate(() => window.__opensaMp.character().position);
      const moved = Math.hypot(after[0] - before[0], after[1] - before[1]);
      trace.push({ gap: +gap.toFixed(2), key, moved: +moved.toFixed(2) });
      if (sideStep) { sideTaps += 1; if (moved < 0.1) { flip += 1; sideStep = flip % 2 === 0 ? 'KeyA' : 'KeyD'; sideTaps = 0; } else if (sideTaps >= 4) { sideStep = null; sideTaps = 0; } }
      else if (moved < 0.1) sideStep = flip % 2 === 0 ? 'KeyA' : 'KeyD';
      await sleep(owner, 120);
    }
    await sleep(owner, 1500);
    const seated = A.seated = await active(owner);
    assert.equal(seated.kind, 'plane'); assert.equal(seated.dynamics?.kind, 'plane'); assert.equal(seated.dynamics?.pilot, true);
    const read = async () => {
      const a = await owner.evaluate(() => { const v = window.__opensaVehicles.snapshot().active; return v && { aircraft: v.aircraft ?? null, accel: v.dynamics?.accelInput ?? null, contacts: v.dynamics?.contacts ?? null }; });
      assert.ok(a?.aircraft, 'active.aircraft read-out present (canvas-host.patch.md applied)');
      return { propSpeed: a.aircraft.propSpeed, accel: a.accel, contacts: a.contacts };
    };
    await screenshot(owner, 'A2-plane-seated');

    // B: idle - the pilot is seated, no keys: native idle target 0.18 (time constant 2 s -> 9 s is 4.5 tau).
    const B = result.steps.B = {};
    await sleep(owner, 9000);
    B.idle = await read(); save();
    assert.ok(Math.abs(B.idle.propSpeed - 0.18) <= 0.015, `idle prop speed ${B.idle.propSpeed} not 0.18 +- 0.015`);
    assert.ok(Math.abs(B.idle.accel) < 0.05, `idle accel ${B.idle.accel}`);

    // C: W held - the target rises to 0.34.
    const C = result.steps.C = { samples: [] };
    await owner.keyboard.down('KeyW');
    for (let i = 0; i < 10; i += 1) { await sleep(owner, 500); C.samples.push(await read()); }
    await owner.keyboard.up('KeyW'); save();
    C.peak = Math.max(...C.samples.map((s) => s.propSpeed));
    assert.ok(C.samples.some((s) => s.accel > 0.9), 'accelInput reached ~1 under W');
    assert.ok(C.peak > 0.28, `prop speed under W peaked at ${C.peak} (> 0.28 expected)`);
    assert.ok(C.peak <= 0.345, `prop speed ${C.peak} exceeds the native max 0.34`);
    await screenshot(owner, 'C1-throttle');

    // D: S held - the target falls to 0.05.
    const D = result.steps.D = { samples: [] };
    await owner.keyboard.down('KeyS');
    for (let i = 0; i < 8; i += 1) { await sleep(owner, 500); D.samples.push(await read()); }
    await owner.keyboard.up('KeyS'); save();
    D.last = D.samples.at(-1).propSpeed;
    assert.ok(D.samples.some((s) => s.accel < -0.9), 'accelInput reached ~-1 under S');
    assert.ok(D.last < 0.14, `prop speed under S ended at ${D.last} (< 0.14 expected)`);
    assert.ok(C.peak - D.last >= 0.08, `S lowered the prop only ${(C.peak - D.last).toFixed(3)} below the W peak`);

    // E: observer still streams the plane; clean console.
    const ob = result.steps.E = await remote(observer, id);
    assert.ok(ob.present && ob.model === MODEL, 'observer streams the plane');
    await screenshot(observer, 'E1-observer');
    await command(owner, '/airfield 0');
    const bad = result.console.filter((c) => BAD_CONSOLE.test(c.text));
    assert.equal(bad.length, 0, `no asset/driving warnings (${JSON.stringify(bad)})`);
    assert.equal(result.errors.length, 0, 'no page error');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of [owner, observer]) { if (page) { try { await screenshot(page, 'failure-' + (page === owner ? 'owner' : 'observer')); } catch {} } }
  } finally { await h.finish([owner, observer]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
