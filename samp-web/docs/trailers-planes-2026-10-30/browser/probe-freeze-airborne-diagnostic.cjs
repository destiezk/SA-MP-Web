/** Airborne plane freeze diagnostic: no physics-state writes. Prepared but not run.
 * Captures completed Rapier steps, body pose, linear/angular velocity, controls,
 * wheel contacts, externally-driven state and a downward surface ray. Refuses to
 * call the bleed phase airborne unless clearance is established. Use a fresh
 * ENGINE_PROOF_OUTPUT_DIR and caffeinate around the entire gate; inspect images.
 */
const { start, planar, yawOf, axesOf, assert } = require('./gate-common.cjs');
const fs = require('node:fs');
assert.ok(!fs.existsSync('/tmp/verify-public-run.lock'), 'public gate holds the environment');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-freeze-probe', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-freeze-airborne-diagnostic.cjs',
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

    // Accelerate before rotation. Every decision is recorded with the preceding snapshot.
    result.flightTrace = [];
    const traceHold = async (phase, state, keys, ms) => {
      result.flightTrace.push({ phase, state, keys, ms });
      save();
      await hold(owner, keys, ms);
    };
    let vi0 = 0;
    const untilFast = Date.now() + 50000;
    while (Date.now() < untilFast && vi0 <= 40) {
      const state = await sample();
      if (state.dynamics.contacts === 0 && state.pos[2] - result.spawnZ > 2) break;
      await traceHold('accelerate', state, ['KeyW'], 300);
      vi0 = speed(await sampled(owner));
    }
    assert.ok(vi0 > 25, `reached flying speed (${vi0.toFixed(1)})`);

    // Short rotations; release pull as soon as wheel contact is lost or pitch
    // reaches the target. A stall/energy guard prevents the old two-second zoom.
    let airborne = false;
    const untilAir = Date.now() + 15000;
    while (Date.now() < untilAir) {
      const state = await sample();
      assert.ok(state?.dynamics, 'plane snapshot available during rotation');
      const forwardZ = axesOf(state.quaternion).forward[2];
      if (state.dynamics.contacts === 0) { airborne = true; break; }
      const keys = ['KeyW'];
      if (state.vi >= 32 && !state.dynamics.stalling && forwardZ < 0.14) keys.push('ArrowDown');
      else if (forwardZ > 0.2) keys.push('ArrowUp');
      await traceHold('rotate', state, keys, 100);
    }
    assert.ok(airborne, `wheel-off not reached (${JSON.stringify(await sample())})`);
    await screenshot(owner, 'P1-rotated');

    // Climb with bounded 100 ms inputs. Correct excessive nose-up attitude,
    // stall or low speed first; otherwise use small pull pulses only with spare
    // energy. Roll correction follows the existing D/F gate's right.z convention.
    const untilClimb = Date.now() + 60000;
    while (Date.now() < untilClimb) {
      const state = await sample();
      assert.ok(state?.dynamics, 'plane snapshot available during climb');
      if (state.pos[2] - result.spawnZ >= 40 && state.dynamics.contacts === 0 && state.surface && state.surface.toi >= 20) break;
      assert.equal(state.dynamics.contacts, 0, 'plane touched down before reaching diagnostic clearance');
      const axes = axesOf(state.quaternion);
      const forwardZ = axes.forward[2];
      const rightZ = axes.right[2];
      const keys = ['KeyW'];
      if (state.dynamics.stalling || state.vi < 30 || forwardZ > 0.18) {
        if (forwardZ > -0.12) keys.push('ArrowUp');
      } else if (state.vi > 35 && forwardZ < 0.08 && state.vel[2] < 7) {
        keys.push('ArrowDown');
      }
      if (Math.abs(rightZ) > 0.15) keys.push(rightZ > 0 ? 'KeyD' : 'KeyA');
      await traceHold('climb', state, keys, 100);
    }
    const climbTop = await sample();
    result.climbTop = climbTop; save();
    assert.ok(climbTop && climbTop.dynamics?.contacts === 0 && climbTop.pos[2] - result.spawnZ >= 40 && climbTop.surface && climbTop.surface.toi >= 20, 'must establish genuine airborne clearance before bleed: ' + JSON.stringify(climbTop));
    await screenshot(owner, 'P2-climb-top');

    // CUT THROTTLE: release W, bleed with NO input. Sample every 200 ms until vi < 8 or 40 s.
    result.bleed = [];
    const bleedUntil = Date.now() + 40000;
    while (Date.now() < bleedUntil) {
      const s = await sample();
      result.bleed.push(s);
      if (s === null || s.vi < 8 || s.dynamics?.contacts > 0) break;
      await owner.waitForTimeout(200);
    }
    save();
    await screenshot(owner, 'P3-bleed-end');

    // The mush treatment: HOLD W (the C climb loop) — does thrust answer at low vi?
    result.mush = [];
    const mushUntil = Date.now() + 30000;
    while (Date.now() < mushUntil) {
      const s = await sample();
      result.mush.push(s);
      if (s === null) break;
      await hold(owner, ['KeyW'], 400);
    }
    save();
    await screenshot(owner, 'P4-mush-end');
    const last = result.mush[result.mush.length - 1] ?? null;
    result.verdict = {
      lastState: last,
      freezeCandidate: last !== null && last.vi < 0.5 && Math.abs(last.vel[2]) < 0.1 && last.dynamics?.contacts === 0 && last.surface !== null && last.surface.toi >= 20,
      note: 'Candidate only: inspect step counts and repeated clearance, not wheel count alone.',
    };
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
