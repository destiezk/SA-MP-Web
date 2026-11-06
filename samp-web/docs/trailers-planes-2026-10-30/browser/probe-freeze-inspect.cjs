/** PLANE FREEZE live-inspection probe (probe-freeze-bleed.cjs follow-up): reproduce the freeze, then at the frozen
 * state measure (a) the surface distance below the hull (`__opensaMp.raycast` — "mid-air" or a ground rest?),
 * (b) RAW full-precision velocity + flightModel/steer while W is held 5 s (static-friction trap signature: the
 * flight model writes setLinvel ~0.2 m/s every tick, yet the stored velocity stays < 1e-6 = the contact solver
 * zeroes it), (c) the wheel-connection raycasts from the snapshot's wheel specs (why contacts read 0),
 * (d) a KeyE rudder probe (steer must move — the enter-vehicle tick is alive) and the S brake. */
const { start, planar, axesOf, assert } = require('./gate-common.cjs');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-freeze-inspect', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 1500000);
const { result, save, oracleLine, command, screenshot, hold, wait, active } = h;
(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'FrzI' + suffix;
    await h.boot(owner, result.ownerName);
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
    const id = +m[1]; result.spawnZ = +m[2]; save();
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);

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
          const wk = await page.evaluate((vehicleId) => {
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
    result.approach = [];
    await approachAndSeat(owner, id, 60000, 'the plane', result.approach);
    await owner.waitForTimeout(1500);
    const seated = await active(owner);
    assert.equal(seated.kind, 'plane'); assert.equal(seated.passenger, false);
    assert.ok(seated.dynamics.contacts >= 3, `wheels at rest (${seated.dynamics.contacts})`);

    // Raw state reader (full precision, plus the flight-model step-alive flag and the wheel specs).
    const raw = () => owner.evaluate(() => {
      const row = window.__opensaVehicles.snapshot().active;
      if (!row) return null;
      const [vx, vy, vz] = row.velocity;
      const [qx, qy, qz, qw] = row.quaternion;
      return {
        pos: row.position.map((p) => +p.toFixed(4)),
        vel: [vx, vy, vz].map((v) => +v.toExponential(3)),
        vi: Math.hypot(vx, vy, vz),
        flightModel: row.dynamics?.flightModel ?? null,
        steer: row.dynamics?.steer ?? null,
        contacts: row.dynamics?.contacts ?? null,
        pilot: row.dynamics?.pilot ?? null,
        accel: row.dynamics?.accelInput ?? null,
        pitch: Math.asin(Math.max(-1, Math.min(1, 2 * (qy * qz + qw * qx)))),
        roll: Math.asin(Math.max(-1, Math.min(1, 2 * (qx * qz + qw * qy)))),
        wheels: (row.wheels ?? []).map((w) => ({ connection: w.connection, radius: w.radius })),
      };
    });
    const ray = (origin, reach = 4) => owner.evaluate(([o, r]) => {
      const hit = window.__opensaMp.raycast(o, [0, 0, -1], r);
      return hit ? { z: +hit.point[2].toFixed(3), toi: +hit.toi.toFixed(3) } : null;
    }, [origin, reach]);

    // TAKE-OFF + mush into the frozen state (the first probe's proven path).
    let vi0 = 0;
    const untilFast = Date.now() + 50000;
    while (Date.now() < untilFast && vi0 <= 40) {
      await hold(owner, ['KeyW'], 500);
      const a = await active(owner);
      vi0 = Math.hypot(a.velocity[0], a.velocity[1]);
    }
    assert.ok(vi0 > 40, `reached 40 m/s (${vi0.toFixed(1)})`);
    await hold(owner, ['ArrowDown'], 2000);
    // Climb governor until the state settles low (or 60 s): the mush lands the plane belly-first.
    const untilClimb = Date.now() + 60000;
    while (Date.now() < untilClimb) {
      const a = await active(owner);
      const vi = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
      if (a.dynamics.contacts === 0 && vi < 2) break; // the frozen family reached
      if (a.position[2] - result.spawnZ >= 60) break;
      if (a.dynamics.contacts > 0) { await hold(owner, ['KeyW', 'ArrowDown'], 400); continue; }
      await hold(owner, vi < 32 || a.velocity[2] > 8 ? ['KeyW'] : ['KeyW', 'ArrowDown'], 350);
    }

    // ===== THE FROZEN-STATE INSPECTION =====
    const frozen = await raw();
    result.frozenState = frozen; save();
    await screenshot(owner, 'F1-frozen');
    const [qx, qy, qz, qw] = await owner.evaluate(() => window.__opensaVehicles.snapshot().active?.quaternion ?? [0, 0, 0, 1]);
    const frozenQuaternion = () => [qx, qy, qz, qw];
    const p = frozen.pos;
    const heading = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
    const fx = -Math.sin(heading);
    const fy = Math.cos(heading); // forward (GTA) unit planar
    result.surfaceBelowOrigin = await ray([p[0], p[1], p[2] + 0.5], 4);
    result.surfaceBelowTail = await ray([p[0] - 2 * fx, p[1] - 2 * fy, p[2] + 0.5], 4);
    result.surfaceBelowNose = await ray([p[0] + 2 * fx, p[1] + 2 * fy, p[2] + 0.5], 4);
    // Wheel-connection world rays (rotate the local connection by the plane quaternion).
    result.wheelRays = [];
    for (const w of frozen.wheels ?? []) {
      const [cx, cy, cz] = w.connection;
      const [qx, qy, qz, qw] = frozenQuaternion();
      const rotated = await owner.evaluate(([qx, qy, qz, qw, cx, cy, cz]) => {
        // Standard rotation: v' = v + 2*w(u x v) + 2*(u x (u x v))
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const u = [qx, qy, qz];
        const v = [cx, cy, cz];
        const uxv = cross(u, v);
        const uxuxv = cross(u, uxv);
        return [
          v[0] + 2 * (qw * uxv[0] + uxuxv[0]),
          v[1] + 2 * (qw * uxv[1] + uxuxv[1]),
          v[2] + 2 * (qw * uxv[2] + uxuxv[2]),
        ];
      }, [qx, qy, qz, qw, cx, cy, cz]);
      const origin = [p[0] + rotated[0], p[1] + rotated[1], p[2] + rotated[2]];
      const hit = await ray(origin, 3);
      result.wheelRays.push({ connection: w.connection, world: origin.map((v) => +v.toFixed(2)), hit });
      save();
    }

    // THE THRUST EXPERIMENT: hold W 5 s, raw velocity every 200 ms. A working flight-model write (0.2 m/s per
    // tick) that the solver keeps zeroing = static-friction trap; a dead step = identical nulls elsewhere.
    result.wHold = [];
    const untilW = Date.now() + 5000;
    while (Date.now() < untilW) {
      await owner.keyboard.down('KeyW');
      const r = await raw();
      result.wHold.push({ t: Date.now() - untilW + 5000, vi: +r.vi.toExponential(3), vel: r.vel, flightModel: r.flightModel, steer: r.steer, contacts: r.contacts });
      await owner.waitForTimeout(200);
      await owner.keyboard.up('KeyW');
      await owner.waitForTimeout(80);
    }
    // The rudder-alive probe: dynamics.steer must move (enter-vehicle tick), while velocity stays dead.
    result.rudderProbe = null;
    await owner.keyboard.down('KeyE');
    await owner.waitForTimeout(800);
    result.rudderProbe = await raw();
    await owner.keyboard.up('KeyE');
    save();
    await screenshot(owner, 'F2-after-w-hold');
    const end = await raw();
    result.endState = { vi: end.vi, pos: end.pos, flightModel: end.flightModel };
    result.verdict = {
      surfaceBelowOrigin: result.surfaceBelowOrigin,
      hullRestHeight: result.surfaceBelowOrigin ? +(frozen.pos[2] - result.surfaceBelowOrigin.z).toFixed(2) : null,
      wHoldMaxVi: Math.max(...result.wHold.map((r) => r.vi)),
      flightModelDuringHold: [...new Set(result.wHold.map((r) => String(r.flightModel)))],
      steerDuringRudder: result.rudderProbe?.steer ?? null,
    };
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
