/** Phase B3a plane gate: landing gear raise / lower on the Rustler fixture (`/airfield 476`), wave 3 visual fix (docs/planes-2026-11-05 section 8.1).
 * Two clients (gate-common harness): the owner flies, the observer stands on the strip. Fixture v6 unchanged. Muted headless Brave.
 * The take-off itself is NOT exercised: the fixture command `/plift` (existing, Rustler only, stopped piloted plane) moves the seated plane +100 m
 * with zero velocity, which gives an airborne state (wheel contacts 0) for the gear machine; this is an artificial initial state, not C-F.
 * Reads window.__opensaVehicles.snapshot().active: dynamics.gearAngle (physics machine, 0 down / + raising / - lowering) and
 * aircraft.retraction (the LOCAL visual's 0..1 fold state, the quantity the wave-3 fix changed), aircraftDamage (null until health < 250).
 * In-page rAF sampler (frame rate) + keydown marks; the key is KeyG (canvas-host PLANE_GEAR_KEY).
 * Damage smoke/fire: NOT measurable here (no fixture command sets the plane's health; /vhp targets the derby car only; the local damage paths
 * exclude aircraft kinds) -> recorded as NOT MEASURED.
 */
const path = require('node:path');
const { start, planar, assert } = require(path.resolve(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));
const MODEL = Number(process.env.PLANE_MODEL || 476);
const FIXED = process.env.PLANE_FIXED_GEAR === '1'; // non-retractable model (e.g. 511 Beagle, GearUpR 1.0): real take-off, then the gear key must do nothing in the air
const h = start('plane-gear-b3a', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/local-aircraft-visual.system.ts',
  'opensa-main/packages/game/src/vehicle/aircraft-visual.ts',
  'opensa-main/packages/game/src/vehicle/aircraft-visual-rules.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'samp-web/docs/planes-2026-11-05/browser/verify-plane-gear-b3a.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 900000);
const { result, save, oracleLine, command, screenshot, hold, wait, active, remote } = h;
const sleep = (page, ms) => page.waitForTimeout(ms);
(async () => {
  let owner, observer;
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'GrO' + suffix; result.observerName = 'GrV' + suffix;
    await h.boot(owner, result.ownerName); await h.boot(observer, result.observerName);
    await command(observer, '/airfield 0'); await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.observerName} vehicle=\\d+ model=0 `), 'observer /airfield 0');
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
    const id = result.vehicleId = +m[1]; save();
    await wait(observer, ([v, mod]) => window.__opensaMp.mp.vehiclesOf().get(v)?.ModelID === mod && !!window.__opensaObjects.vehicleRootOf(v), [id, MODEL], 90000);
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await sleep(owner, 1500);

    // Seat (camera-bearing walk + Enter within 4.6 m, the proven approach of the plane gates).
    const walkKeyToward = (page, vid) => page.evaluate((vehicleId) => {
      const v = window.__opensaMp.mp.vehiclesOf().get(vehicleId); const snap = window.__opensaCamera?.snapshot?.(); const me = window.__opensaMp.character().position;
      if (!v || !v.Position || !snap) return null;
      const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]); const bearing = Math.atan2(v.Position.y - me[1], v.Position.x - me[0]);
      const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view));
      return { key: Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD' };
    }, id);
    const trace = result.approach = []; let flip = 0; let sideStep = null; let sideTaps = 0; const until = Date.now() + 60000;
    for (;;) {
      if (await owner.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) break;
      if (Date.now() > until) throw new Error(`never seated (${JSON.stringify(trace.slice(-8))})`);
      if (await owner.evaluate(() => window.__opensaMp.enterState().busy)) { await sleep(owner, 900); continue; }
      const gap = planar((await remote(owner, id)).gta, await owner.evaluate(() => window.__opensaMp.character().position));
      if (gap <= 4.6) { trace.push({ phase: 'enter', gap: +gap.toFixed(2) }); await hold(owner, ['Enter'], 120); await sleep(owner, 900); continue; }
      const before = await owner.evaluate(() => window.__opensaMp.character().position);
      const key = sideStep ?? (await walkKeyToward(owner, id))?.key ?? 'KeyW';
      await hold(owner, [key], 400);
      const after = await owner.evaluate(() => window.__opensaMp.character().position); const moved = Math.hypot(after[0] - before[0], after[1] - before[1]);
      trace.push({ gap: +gap.toFixed(2), key, moved: +moved.toFixed(2) });
      if (sideStep) { sideTaps += 1; if (moved < 0.1) { flip += 1; sideStep = flip % 2 === 0 ? 'KeyA' : 'KeyD'; sideTaps = 0; } else if (sideTaps >= 4) { sideStep = null; sideTaps = 0; } }
      else if (moved < 0.1) sideStep = flip % 2 === 0 ? 'KeyA' : 'KeyD';
      await sleep(owner, 120);
    }
    await sleep(owner, 1500);
    const read = () => owner.evaluate(() => { const v = window.__opensaVehicles.snapshot().active; return v && { kind: v.kind, pilot: v.dynamics?.pilot, contacts: v.dynamics?.contacts, gearAngle: v.dynamics?.gearAngle, aircraft: v.aircraft ?? null, aircraftDamage: v.aircraftDamage ?? null, z: v.position[2], vel: v.velocity }; });
    const A = result.steps.A = await read(); save();
    assert.equal(A.kind, 'plane'); assert.equal(A.pilot, true); if (!FIXED) assert.ok(A.contacts >= 3, `wheels on the runway (${A.contacts})`); // a fixed-gear model reports contacts 0 (run fixed511-1): airborne = height above rest there
    assert.ok(A.aircraft, 'aircraft read-out present'); assert.equal(A.aircraft.retraction, 0, 'gear down at rest');
    assert.equal(A.aircraftDamage, null, 'pristine plane: no damage effect allocated');
    await screenshot(owner, 'A-seated-gear-down');

    // B: toggle refused on the ground.
    await owner.evaluate(() => { window.__gearMarks = []; window.addEventListener('keydown', (e) => { if (e.code === 'KeyG' && !e.repeat) window.__gearMarks.push({ t: performance.now() }); }, true); });
    await hold(owner, ['KeyG'], 150); await sleep(owner, 800);
    const B = result.steps.B = await read(); save();
    assert.equal(B.gearAngle, 0, 'gear press refused on the ground (machine)'); assert.equal(B.aircraft.retraction, 0, 'gear press refused on the ground (visual)');
    result.groundMarks = await owner.evaluate(() => window.__gearMarks.splice(0));

    if (FIXED) {
      // C (fixed gear): real take-off with W then ArrowDown (nose up), press KeyG as soon as the wheels leave the strip.
      await owner.evaluate(() => {
        window.__gearRows = []; window.__gearOn = true;
        const loop = () => { if (!window.__gearOn) return; const a = window.__opensaVehicles.snapshot().active; if (a) window.__gearRows.push({ t: performance.now(), z: a.position[2], ga: a.dynamics?.gearAngle ?? null, ret: a.aircraft?.retraction ?? null, contacts: a.dynamics?.contacts ?? null, vi: Math.hypot(...a.velocity) }); requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
      });
      const F = result.steps.C = { rollSamples: [] };
      await owner.keyboard.down('KeyW'); const rollUntil = Date.now() + 60000; let airborne = false;
      while (Date.now() < rollUntil && !airborne) {
        await sleep(owner, 250); const a = await read(); const vi = Math.hypot(a.vel[0], a.vel[1], a.vel[2]); F.rollSamples.push({ vi: +vi.toFixed(1), contacts: a.contacts, z: +a.z.toFixed(1) });
        if (vi > 30) { await owner.keyboard.down('ArrowDown'); }
        if (a.z > A.z + 2) airborne = true; // fixed-gear models do not report wheel contacts reliably: height above the rest z instead
        if (F.rollSamples.length > 3 && vi < 0.5) throw new Error('plane stopped on the strip');
      }
      assert.ok(airborne, `left the strip (${JSON.stringify(F.rollSamples.slice(-6))})`);
      await owner.keyboard.down('KeyG'); await sleep(owner, 150); await owner.keyboard.up('KeyG');
      await sleep(owner, 1200); await screenshot(owner, 'F1-fixed-gear-airborne');
      await owner.keyboard.up('ArrowDown'); await owner.keyboard.up('KeyW');
      const rows = await owner.evaluate(() => { window.__gearOn = false; return window.__gearRows; });
      const marks = await owner.evaluate(() => window.__gearMarks);
      result.rowCount = rows.length; result.rows = rows.filter((_, i) => i % 3 === 0); result.marks = marks; save();
      assert.equal(marks.length, 1, 'one airborne gear press');
      const after = rows.filter((r) => r.t >= marks[0].t);
      F.samplesAfterPress = after.length; F.airborneAfterPress = after.filter((r) => r.z > A.z + 1).length;
      F.zAtPress = after[0]?.z; F.restZ = A.z; assert.ok(after.length > 20 && after[0].z > A.z + 2, `airborne at the press (z ${after[0]?.z} vs rest ${A.z})`);
      assert.ok(after.filter((r) => r.t - marks[0].t < 1000 && r.z > A.z + 1).length >= 15, 'stayed above the strip for at least ~15 frames after the press');
      F.maxGearAngle = Math.max(...after.map((r) => Math.abs(r.ga))); F.maxRetraction = Math.max(...after.map((r) => r.ret));
      assert.equal(F.maxGearAngle, 0, 'machine: the fixed gear never moves'); assert.equal(F.maxRetraction, 0, 'visual: the fixed gear never folds');
      assert.equal(result.errors.length, 0, 'no page error'); result.completed = true;
      return;
    }

    // C: airborne gear raise / lower sampled at frame rate.
    await owner.evaluate(() => {
      window.__gearRows = []; window.__gearOn = true;
      const loop = () => { if (!window.__gearOn) return; const a = window.__opensaVehicles.snapshot().active; if (a) window.__gearRows.push({ t: performance.now(), z: a.position[2], ga: a.dynamics?.gearAngle ?? null, ret: a.aircraft?.retraction ?? null, contacts: a.dynamics?.contacts ?? null, vi: Math.hypot(...a.velocity) }); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    const z0 = A.z;
    await command(owner, '/plift');
    await oracleLine(new RegExp(`\\[plift\\] ${result.ownerName} vehicle=(\\d+) before=`), '/plift accepted');
    await wait(owner, (z) => (window.__opensaVehicles.snapshot().active?.position[2] ?? 0) > z + 40, z0, 20000);
    await owner.keyboard.down('KeyW'); // forward thrust, keeps the glide long enough for two toggles
    await hold(owner, ['KeyG'], 150);          // raise
    await wait(owner, () => { const r = window.__gearRows; return r.length > 0 && r.at(-1).ret >= 0.99; }, null, 4000).catch(() => {});
    await sleep(owner, 250);
    await screenshot(owner, 'C1-gear-up');
    await hold(owner, ['KeyG'], 150);          // lower
    await sleep(owner, 450); await screenshot(owner, 'C2-gear-lowering');
    await wait(owner, () => { const r = window.__gearRows; return r.at(-1).ret <= 0.01 || r.at(-1).contacts > 0; }, null, 4000).catch(() => {});
    await owner.keyboard.up('KeyW');
    await sleep(owner, 300); await screenshot(owner, 'C3-gear-down-again');
    const rows = await owner.evaluate(() => { window.__gearOn = false; return window.__gearRows; });
    const marks = await owner.evaluate(() => window.__gearMarks);
    result.rowCount = rows.length; result.rows = rows.filter((_, i) => i % 3 === 0); result.marks = marks; save();
    assert.equal(marks.length, 2, 'two airborne gear presses');
    const afterRaise = rows.filter((r) => r.t >= marks[0].t && r.t < marks[1].t); const afterLower = rows.filter((r) => r.t >= marks[1].t);
    const C = result.steps.C = {};
    const tUp = afterRaise.find((r) => r.ret >= 0.99); assert.ok(tUp, 'gear folded (retraction reached 1)');
    C.raiseSeconds = (tUp.t - marks[0].t) / 1000; C.airborneAtPress = rows.find((r) => r.t >= marks[0].t).contacts;
    assert.equal(C.airborneAtPress, 0, 'airborne (no wheel contact) at the raise press');
    assert.ok(C.raiseSeconds > 0.4 && C.raiseSeconds < 2.5, `fold time ${C.raiseSeconds.toFixed(2)} s (about 1 s expected)`);
    for (let i = 1; i < afterRaise.length; i += 1) if (afterRaise[i].t <= tUp.t) assert.ok(afterRaise[i].ret >= afterRaise[i - 1].ret - 1e-6, 'fold is monotone');
    const retAtPress = afterRaise.at(-1).ret; C.retAtLowerPress = retAtPress; assert.ok(retAtPress >= 0.99, `gear fully folded at the lower press (${retAtPress})`);
    const firstDrop = afterLower.find((r) => r.ret < retAtPress - 0.01); assert.ok(firstDrop, 'lowering started (retraction fell)');
    C.lowerStartDelay = (firstDrop.t - marks[1].t) / 1000; assert.ok(C.lowerStartDelay < 0.25, `lowering begins within 250 ms of the press (${C.lowerStartDelay.toFixed(3)} s)`);
    let maxRise = 0; for (let i = 1; i < afterLower.length; i += 1) maxRise = Math.max(maxRise, afterLower[i].ret - afterLower[i - 1].ret);
    C.maxRiseDuringLowering = maxRise; assert.ok(maxRise <= 1e-6, `no re-fold during lowering (max step up ${maxRise})`);
    const tDown = afterLower.find((r) => r.ret <= 0.01); assert.ok(tDown, 'gear lowered (retraction back to 0)');
    C.lowerSeconds = (tDown.t - marks[1].t) / 1000; assert.ok(C.lowerSeconds > 0.4 && C.lowerSeconds < 2.5, `lower time ${C.lowerSeconds.toFixed(2)} s`);
    C.gearAngleRange = { raising: Math.max(...afterRaise.map((r) => r.ga)), lowering: Math.min(...afterLower.map((r) => r.ga)) };
    assert.ok(C.gearAngleRange.raising > 0 && C.gearAngleRange.lowering < 0, `machine angle positive while raising, negative while lowering (${JSON.stringify(C.gearAngleRange)})`);
    C.minZ = Math.min(...rows.map((r) => r.z)); C.z0 = z0;
    result.steps.damage = 'NOT MEASURED, unit-tested only: no existing client/fixture path sets the plane health (see header)';
    assert.equal(result.errors.length, 0, 'no page error');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of [owner, observer]) { if (page) { try { await screenshot(page, 'failure-' + (page === owner ? 'owner' : 'observer')); } catch {} } }
  } finally { await h.finish([owner, observer]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
