/** Isolated synthetic initial-state probe, NOT a takeoff or plane gate C-F.
 * A real player seats in a stationary local Rustler; the fixture /plift sends
 * SetVehiclePos (+100 m) and zero linear velocity. No client physics-state setters.
 * Record actual body state: this artificial teleport preserves rotation and angular
 * velocity; empty wheel contacts do not prove no chassis contact. Never infer a
 * midair freeze from this probe without repeated clearance and advancing steps.
 * Prerequisite: server restarted on the compiled /plift fixture. Fresh output dir;
 * caffeinate wraps this script; inspect screenshots and retain all failed attempts.
 */
const { start, planar, yawOf, axesOf, assert } = require('./gate-common.cjs');
const fs = require('node:fs');
assert.ok(!fs.existsSync('/tmp/verify-public-run.lock'), 'public gate holds the environment');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-fixture-air-lift', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-fixture-air-lift.cjs',
  'omp-server/gamemodes/derby.pwn',
  'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 1500000);
const { result, save, oracleLine, command, screenshot, hold, wait, active } = h;
const speed = (a) => Math.hypot(a.velocity[0], a.velocity[1]);
/** active() with the gate's sampled() retry (run68: transiently a twin without wire fields). */
const sampled = async (page) => {
  for (let i = 0; i < 10; i++) {
    const a = await active(page);
    if (a?.velocity && a?.position && a?.quaternion && a?.dynamics) return a;
    await page.waitForTimeout(120);
  }
  throw new Error('active() never produced a fully stamped twin snapshot');
};
(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'FrzP' + suffix;
    await h.boot(owner, result.ownerName);
    // Wait for the airfield to be clear-ish: this run shares the fixture with nothing else (lock held).
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
    const id = +m[1]; result.spawnZ = +m[2]; save();
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);

    // Seat: the gate's proven camera-bearing approach (walkKeyToward + pin sidesteps + Enter at <= 4.6).
    const approachAndSeat = async (page, vid, budgetMs, label, trace) => {
      const gapOf = async () => planar((await h.remote(page, vid)).gta, await page.evaluate(() => window.__opensaMp.character().position));
      let stall = 0; let sideStep = null; let sideTaps = 0; let flips = 0;
      const until = Date.now() + budgetMs;
      for (;;) {
        if (await page.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) return;
        if (Date.now() > until) throw new Error(`${label} never seated (${budgetMs / 1000} s, ${JSON.stringify(trace.slice(-6))})`);
        if (await page.evaluate(() => window.__opensaMp.enterState().busy)) { await page.waitForTimeout(900); continue; }
        const g = await gapOf();
        if (g <= 4.6) {
          trace.push({ phase: 'enter', gap: +g.toFixed(2) });
          await hold(page, ['Enter'], 120);
          await page.waitForTimeout(900);
          continue;
        }
        const before = await page.evaluate(() => window.__opensaMp.character().position);
        let phase; let key;
        if (sideStep) { phase = 'side'; key = sideStep; }
        else {
          const wk = await walkKeyToward(page, vid);
          phase = 'walk'; key = wk?.key ?? 'KeyW';
        }
        await hold(page, [key], 400);
        const after = await page.evaluate(() => window.__opensaMp.character().position);
        const moved = +Math.hypot(after[0] - before[0], after[1] - before[1]).toFixed(2);
        trace.push({ phase, gap: +g.toFixed(2), key, moved });
        if (phase === 'side') {
          sideTaps += 1;
          if (moved < 0.1) { flips += 1; sideStep = flips % 2 === 0 ? 'KeyA' : 'KeyD'; sideTaps = 0; }
          else if (sideTaps >= 4) { sideStep = null; sideTaps = 0; }
        } else if (moved < 0.1) {
          stall += 1;
          sideStep = flips % 2 === 0 ? 'KeyA' : 'KeyD';
        } else stall = 0;
        await page.waitForTimeout(120);
      }
    };
    const walkKeyToward = async (page, vid) => page.evaluate((vehicleId) => {
      const v = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
      const snap = window.__opensaCamera?.snapshot?.();
      const me = window.__opensaMp.character().position;
      if (!v || !v.Position || !snap) return null;
      const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]);
      const bearing = Math.atan2(v.Position.y - me[1], v.Position.x - me[0]);
      const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view));
      const key = Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD';
      return { key, rel: +rel.toFixed(2) };
    }, vid);
    result.approach = [];
    await approachAndSeat(owner, id, 60000, 'the plane', result.approach);
    await owner.waitForTimeout(1500);
    const seated = await active(owner);
    assert.equal(seated.kind, 'plane'); assert.equal(seated.passenger, false);
    assert.equal(seated.dynamics?.kind, 'plane'); assert.equal(seated.dynamics?.pilot, true);
    assert.ok(seated.dynamics.contacts >= 3, `wheels on the runway at rest (${seated.dynamics.contacts})`);
    result.seatedExternallyDriven = await owner.evaluate(() => window.__opensaVehicles.snapshot().active?.externallyDriven);
    save();

    // Snapshot is read-only: no injected velocity, gravity or pose changes.
    const sample = () => owner.evaluate(() => {
      const row = window.__opensaVehicles.snapshot().active;
      if (!row) return null;
      // A ray beginning five metres below the origin reduces self-intersections; it is
      // a surface estimate, not a chassis-contact query. Null means no hit within 200 m.
      const origin = [row.position[0], row.position[1], row.position[2] - 5];
      const hit = window.__opensaMp.raycast(origin, [0, 0, -1], 200);
      return {
        t: Date.now(), physicsSteps: row.physicsSteps, body: row.body,
        pos: row.position, quaternion: row.quaternion, vel: row.velocity,
        angvel: row.angularVelocity, vi: Math.hypot(...row.velocity),
        dynamics: row.dynamics, externallyDriven: row.externallyDriven,
        passenger: row.passenger, groundedWheels: row.groundedWheels,
        rayOrigin: origin, surface: hit ? { point: hit.point, toi: hit.toi } : null,
      };
    });

    result.initialConditions = 'artificial server RPC 159 lift by 100m + RPC 91 zero linear velocity; NOT takeoff or C-F';
    result.beforeLift = await sample(); save();
    assert.equal(result.beforeLift.externallyDriven, false, 'body is not externally driven');
    assert.equal(result.beforeLift.dynamics?.pilot, true, 'pilot remains active');
    assert.ok(result.beforeLift.groundedWheels >= 3, 'stationary plane rests on runway');
    assert.ok(result.beforeLift.vi < 0.5, 'plane initially close to rest');
    await screenshot(owner, 'A-resting-plane');
    // Start read-only sampling before /plift; command() waits 500ms after sending.
    await owner.evaluate(() => {
      window.__fixtureAirRows = [];
      window.__fixtureAirTimer = setInterval(() => {
        const a = window.__opensaVehicles.snapshot().active;
        if (!a) return;
        const origin = [a.position[0], a.position[1], a.position[2] - 5];
        const hit = window.__opensaMp.raycast(origin, [0, 0, -1], 200);
        window.__fixtureAirRows.push({ t: Date.now(), physicsSteps: a.physicsSteps, body: a.body,
          pos: a.position, quaternion: a.quaternion, vel: a.velocity, angvel: a.angularVelocity,
          dynamics: a.dynamics, externallyDriven: a.externallyDriven, passenger: a.passenger,
          groundedWheels: a.groundedWheels, surface: hit ? { point: hit.point, toi: hit.toi } : null });
      }, 100);
    });
    await command(owner, '/plift');
    const mLift = await oracleLine(new RegExp(`\\[plift\\] ${result.ownerName} vehicle=(\\d+) before=`), '/plift accepted');
    assert.equal(Number(mLift[1]), id, 'server moved the seated plane');
    await owner.waitForTimeout(4500);
    result.air = await owner.evaluate(() => { clearInterval(window.__fixtureAirTimer); return window.__fixtureAirRows; });
    save();
    await screenshot(owner, 'B-synthetic-air');
    const lifted = result.air.filter((r) => r.pos[2] > result.beforeLift.pos[2] + 50);
    assert.ok(lifted.length >= 5, 'RPC moved plane into observable air');
    assert.ok(lifted.every((r) => r.externallyDriven === false && r.dynamics?.pilot === true), 'pilot and dynamic body remain active');
    assert.ok(lifted.at(-1).physicsSteps > lifted[0].physicsSteps, 'physics steps advance');
    result.observation = { synthetic: true, sampleCount: lifted.length,
      first: lifted[0], last: lifted.at(-1), minVz: Math.min(...lifted.map((r) => r.vel[2])),
      note: 'Diagnostic observations only. Wheel contacts and ray are not chassis contact proof; inspect screenshots and trace. C-F not exercised.' };
    assert.equal(result.errors.length, 0, 'no page errors');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
