/** PLANE MID-AIR FREEZE probe (docs/trailers-planes-2026-10-30; the run77/79/80 signature: contacts 0, vi 0.0,
 * vz 0.0 stable 8+ samples, no input answers). Single client: spawn /airfield 476 on the fixture strip, seat the
 * owner, take off (the gate's proven W-to-40 + ArrowDown-2s C), climb to ~60 m, CUT THROTTLE, let the plane bleed
 * to zero airspeed mid-air, then HOLD W (the C climb loop's mush treatment) and keep sampling — full dynamics state
 * every 200 ms. Discriminates the freeze families by the dump:
 *   kinematic flip:  externallyDriven true, pilot false, position AND velocity frozen exactly;
 *   wedged geometry: externallyDriven false, pilot true, velocity ~0 but not exact, position pinned, contacts 0
 *                    (hull rest on a ditch/bank), thrust answerless because W pushes into the surface;
 *   live mush:       velocity creeping (idle thrust +0.1 m/s per tick) or falling (gravity -0.4 m/s per tick) —
 *                    NOT a freeze at all.
 * Run (exclusive lock, fresh output dir; app 5173 / assets 3001 / bridge 8765 / omp-server up):
 *   cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-freeze-probe \
 *     node docs/trailers-planes-2026-10-30/browser/probe-freeze-bleed.cjs */
const { start, planar, yawOf, axesOf, assert } = require('./gate-common.cjs');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-freeze-probe', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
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

    // Full-state sampler: everything needed to classify the freeze family.
    const sample = () => owner.evaluate(() => {
      const row = window.__opensaVehicles.snapshot().active;
      if (!row) return null;
      const [vx, vy, vz] = row.velocity;
      return {
        t: Date.now(),
        pos: [+row.position[0].toFixed(1), +row.position[1].toFixed(1), +row.position[2].toFixed(2)],
        vel: [+vx.toFixed(2), +vy.toFixed(2), +vz.toFixed(2)],
        vi: +Math.hypot(vx, vy, vz).toFixed(2),
        contacts: row.dynamics?.contacts ?? null,
        pilot: row.dynamics?.pilot ?? null,
        gearAngle: +((row.dynamics?.gearAngle ?? 0)).toFixed(2),
        stalling: row.dynamics?.stalling ?? null,
        inputs: [row.dynamics?.accelInput, row.dynamics?.pitchInput, row.dynamics?.rollInput, row.dynamics?.rudderInput],
        externallyDriven: row.externallyDriven ?? null,
        passenger: row.passenger ?? null,
        groundedWheels: row.groundedWheels,
        me: window.__opensaMp.character().position.map((p) => +p.toFixed(1)),
      };
    });

    // TAKE-OFF (the gate's proven C: W in 500 ms cycles to 40 m/s, then ArrowDown 2 s).
    let vi0 = 0;
    const untilFast = Date.now() + 50000;
    while (Date.now() < untilFast && vi0 <= 40) {
      await hold(owner, ['KeyW'], 500);
      vi0 = speed(await sampled(owner));
    }
    assert.ok(vi0 > 40, `reached 40 m/s (${vi0.toFixed(1)})`);
    await hold(owner, ['ArrowDown'], 2000);
    await screenshot(owner, 'P1-rotated');
    let airborne = false;
    const untilAir = Date.now() + 20000;
    while (Date.now() < untilAir && !airborne) {
      const a = await sampled(owner);
      airborne = a.dynamics.contacts === 0 && a.position[2] - result.spawnZ > 8;
      if (!airborne) await hold(owner, ['KeyW', 'ArrowDown'], 400);
    }
    assert.ok(airborne, `airborne (${JSON.stringify(await sample())})`);

    // CLIMB to ~60 m: pull only while fast (vi >= 32), coast on W when slow (the gate governor).
    const z0 = (await sampled(owner)).position[2];
    const untilClimb = Date.now() + 60000;
    while (Date.now() < untilClimb) {
      const a = await sampled(owner);
      if (a.dynamics.contacts > 0) { await hold(owner, ['KeyW', 'ArrowDown'], 400); continue; }
      if (a.position[2] - z0 >= 60) break;
      const vi = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
      await hold(owner, vi < 32 || a.velocity[2] > 8 ? ['KeyW'] : ['KeyW', 'ArrowDown'], 350);
    }
    const climbTop = await sample();
    result.climbTop = climbTop; save();
    await screenshot(owner, 'P2-climb-top');

    // CUT THROTTLE: release W, bleed with NO input. Sample every 200 ms until vi < 8 or 40 s.
    result.bleed = [];
    const bleedUntil = Date.now() + 40000;
    while (Date.now() < bleedUntil) {
      const s = await sample();
      result.bleed.push(s);
      if (s === null || s.vi < 8 || s.contacts > 0) break;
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
      freezeCandidate: last !== null && last.vi < 0.5 && Math.abs(last.vel[2]) < 0.1,
    };
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
