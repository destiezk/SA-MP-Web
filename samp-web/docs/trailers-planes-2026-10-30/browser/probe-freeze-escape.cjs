/** PLANE WEDGE DETECTOR + ESCAPE probe (attempt15 root cause: the "mid-air freeze" is a ground wedge — nose into
 * a fence/bank, contacts possibly 0, vi 0.0 stable, thrust into the wall). Experiments:
 *  1. fly the mush into the wedge (probes 1/2 path), then CLASSIFY with the wedge detector (vi < 0.6 && |vz| < 0.15
 *     stable across 8 samples) and record contacts;
 *  2. contacts > 0 wedge -> hold S 4 s: the native grounded REVERSE thrust (flyPlane min(accel - fwd*7.76, 0)) must
 *     back the plane off (vi grows away from the wall);
 *  3. contacts == 0 hull wedge -> hold S 4 s + rudder: nothing may answer (grounded needs wheelContact; airborne S
 *     gives thrust (1 + (-1)) * 0.5 = 0; every control torque is ~ fwdSpeed = 0) — the documented unrecoverable state;
 *  4. /airfield 476 re-spawn (the gate's own reset machinery) -> re-seat -> take-off -> the guarded C climb to +70 m
 *     with the wedge detector wired into the governor — completes without wedging.
 * Run (exclusive lock, fresh output dir):
 *   cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-freeze-escape \
 *     node docs/trailers-planes-2026-10-30/browser/probe-freeze-escape.cjs */
const { start, planar, assert } = require('./gate-common.cjs');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-freeze-escape', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 1500000);
const { result, save, oracleLine, command, screenshot, hold, wait, active } = h;
const viOf = (a) => Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
(async () => {
  let owner;
  /** The wedge/rest detector: the run77/79/80 signature read as a STATE, not as "airborne". */
  const classify = async () => {
    let stable = 0; let last = null;
    for (let i = 0; i < 12; i++) {
      const a = await active(owner);
      const vi = viOf(a);
      const still = vi < 0.6 && Math.abs(a.velocity[2]) < 0.15;
      last = { vi: +vi.toFixed(3), vz: +a.velocity[2].toFixed(3), contacts: a.dynamics.contacts, z: +a.position[2].toFixed(1), pos: a.position.map((p) => +p.toFixed(1)) };
      stable = still ? stable + 1 : 0;
      if (stable >= 8) return { wedged: true, contacts: a.dynamics.contacts, last };
      await owner.waitForTimeout(250);
    }
    return { wedged: false, last };
  };
  try {
    ({ owner } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'FrzE' + suffix;
    await h.boot(owner, result.ownerName);
    const seatPlane = async () => {
      await command(owner, '/airfield ' + MODEL);
      const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
      const vid = +m[1];
      await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), vid, 90000);
      await wait(owner, () => window.__opensaMp.character().grounded);
      await owner.waitForTimeout(1500);
      // Gap to the RENDERED root (the gate's remote(): server coords sit ~1 m off the visual/body origin).
      const gapOf = () => owner.evaluate((vehicleId) => {
        const wrapper = window.__opensaObjects.vehicleRootOf(vehicleId);
        const me = window.__opensaMp.character().position;
        if (!wrapper) return null;
        wrapper.updateWorldMatrix(true, true);
        const e = wrapper.matrixWorld.elements;
        return Math.hypot(e[12] - me[0], -e[14] - me[1]);
      }, vid);
      let stall = 0; let sideStep = null; let flips = 0; let sideTaps = 0;
      const until = Date.now() + 120000;
      for (;;) {
        if (await owner.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) return vid;
        if (Date.now() > until) throw new Error('never seated');
        if (await owner.evaluate(() => window.__opensaMp.enterState().busy)) { await owner.waitForTimeout(900); continue; }
        const g = await gapOf();
        if (g !== null && g <= 4.6) { await hold(owner, ['Enter'], 120); await owner.waitForTimeout(900); continue; }
        let key = 'KeyW';
        if (!sideStep) {
          const wk = await owner.evaluate((vehicleId) => {
            const v = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
            const snap = window.__opensaCamera?.snapshot?.();
            const mine = window.__opensaMp.character().position;
            if (!v?.Position || !snap) return null;
            const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]);
            const bearing = Math.atan2(v.Position.y - mine[1], v.Position.x - mine[0]);
            const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view));
            return Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD';
          }, vid);
          key = wk ?? 'KeyW';
        } else key = sideStep;
        const before = await owner.evaluate(() => window.__opensaMp.character().position);
        await hold(owner, [key], 400);
        const after = await owner.evaluate(() => window.__opensaMp.character().position);
        const moved = Math.hypot(after[0] - before[0], after[1] - before[1]);
        if (key === sideStep) {
          sideTaps += 1;
          if (moved < 0.1) { flips += 1; sideStep = flips % 2 === 0 ? 'KeyA' : 'KeyD'; sideTaps = 0; }
          else if (sideTaps >= 4) { sideStep = null; sideTaps = 0; } // cleared the hull — re-test the direct key
        } else if (moved < 0.1) { stall += 1; sideStep = flips % 2 === 0 ? 'KeyA' : 'KeyD'; }
        else stall = 0;
        await owner.waitForTimeout(120);
      }
    };
    const takeOff = async () => {
      let vi = 0;
      const untilFast = Date.now() + 50000;
      while (Date.now() < untilFast && vi <= 40) {
        await hold(owner, ['KeyW'], 500);
        const a = await active(owner);
        vi = Math.hypot(a.velocity[0], a.velocity[1]);
      }
      assert.ok(vi > 40, `take-off roll to 40 (${vi.toFixed(1)})`);
      await hold(owner, ['ArrowDown'], 2000);
    };

    /** Exit the current plane (the gate's run73 form: Enter, then wait for the FULL exit before a teleport). */
    const exitVehicle = async () => {
      if (!(await owner.evaluate(() => window.__opensaMp.enterState().seated || window.__opensaMp.enterState().busy))) return;
      await hold(owner, ['Enter'], 120);
      await wait(owner, () => !window.__opensaMp.enterState().seated, null, 40000);
      await wait(owner, () => !window.__opensaMp.enterState().busy, null, 30000);
      await wait(owner, () => window.__opensaMp.character().grounded, null, 20000).catch(() => {});
    };

    const vid1 = await seatPlane();
    result.spawnZ = (await active(owner)).position[2];
    await takeOff();
    await screenshot(owner, 'E1-airborne');

    // Fly the mush on purpose: hold W into the descent (the un-guarded profile that wedged runs 1/2).
    result.descent = [];
    const untilMush = Date.now() + 90000;
    let wedged = null;
    while (Date.now() < untilMush) {
      const a = await active(owner);
      const vi = viOf(a);
      result.descent.push([a.dynamics.contacts, +vi.toFixed(1), +a.velocity[2].toFixed(1), +a.position[2].toFixed(0), +a.position[1].toFixed(0)]);
      if (result.descent.length > 400) result.descent.shift();
      if (vi < 0.6 && Math.abs(a.velocity[2]) < 0.15) { wedged = await classify(); break; }
      await hold(owner, ['KeyW'], 400);
    }
    result.wedge1 = wedged ?? (await classify()); save();
    await screenshot(owner, 'E2-wedged');
    assert.ok(result.wedge1.wedged, `the wedge state reached (${JSON.stringify(result.wedge1)})`);
    result.wedge1Contacts = result.wedge1.contacts ?? (await active(owner)).dynamics.contacts;

    // ESCAPE EXPERIMENT: S (native grounded reverse) + rudder twist, measured.
    result.escape = { samples: [] };
    const posBefore = (await active(owner)).position;
    const untilS = Date.now() + 6000;
    while (Date.now() < untilS) {
      await owner.keyboard.down('KeyS');
      await owner.waitForTimeout(400);
      const a = await active(owner);
      result.escape.samples.push({ contacts: a.dynamics.contacts, vi: +viOf(a).toFixed(2), vz: +a.velocity[2].toFixed(2), z: +a.position[2].toFixed(1) });
      await owner.keyboard.up('KeyS');
      await owner.waitForTimeout(100);
    }
    await owner.keyboard.down('KeyE');
    await owner.waitForTimeout(600);
    await owner.keyboard.up('KeyE');
    const posAfter = (await active(owner)).position;
    result.escape.displacement = +Math.hypot(posAfter[0] - posBefore[0], posAfter[1] - posBefore[1], posAfter[2] - posBefore[2]).toFixed(2);
    result.escape.final = await classify();
    save();
    await screenshot(owner, 'E3-after-escape');
    save();

    // The gate's recovery: /airfield re-spawn + re-seat + guarded climb to +70 m (the wedge detector in the governor).
    await exitVehicle();
    const vid2 = await seatPlane();
    result.respawnVehicleId = vid2;
    await takeOff();
    const z0 = (await active(owner)).position[2];
    result.guardedClimb = [];
    let top = 0;
    const untilClimb = Date.now() + 120000;
    while (Date.now() < untilClimb && top < 70) {
      const a = await active(owner);
      const vi = viOf(a);
      const dz = a.position[2] - z0;
      top = Math.max(top, dz);
      result.guardedClimb.push([a.dynamics.contacts, +dz.toFixed(0), +a.velocity[2].toFixed(1), +vi.toFixed(0)]);
      if (result.guardedClimb.length > 400) result.guardedClimb.shift();
      // WEDGE GUARD: the freeze signature is a REST, not air — detect and label fast.
      if (a.dynamics.contacts === 0 && vi < 0.6 && Math.abs(a.velocity[2]) < 0.15) {
        result.climbWedge = await classify();
        break;
      }
      if (a.dynamics.contacts > 0) { await hold(owner, ['KeyW', 'ArrowDown'], 400); continue; }
      await hold(owner, vi < 32 || a.velocity[2] > 8 ? ['KeyW'] : ['KeyW', 'ArrowDown'], 350);
    }
    result.climbTop = top;
    save();
    await screenshot(owner, 'E4-climb-end');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
