/** Natural climb diagnostic with damped pitch: no physics-state writes. Prepared but not run.
 * Captures completed Rapier steps, body pose, linear/angular velocity, controls,
 * wheel contacts, externally-driven state and a downward surface ray. Refuses to
 * call the bleed phase airborne unless clearance is established. Use a fresh
 * ENGINE_PROOF_OUTPUT_DIR and caffeinate around the entire gate; inspect images.
 */
const { start, planar, yawOf, axesOf, assert } = require('./gate-common.cjs');
const fs = require('node:fs');
assert.ok(!fs.existsSync('/tmp/verify-public-run.lock'), 'public gate holds the environment');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-cf-literal', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/verify-plane-cf-literal.cjs',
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
  let owner, observer;
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'FrzP' + suffix;
    await h.boot(owner, result.ownerName);
    result.observerName = 'FrzV' + suffix; await h.boot(observer, result.observerName);
    result.ownerId = await owner.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await command(observer, '/airfield 0'); await wait(observer, () => window.__opensaMp.character().grounded);
    await command(observer, '/planeview');
    result.steps = { C: {}, D: {}, E: {}, F: {} };
    // Wait for the airfield to be clear-ish: this run shares the fixture with nothing else (lock held).
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=${MODEL} at 1477.4 1650.0 (\\S+) heading=180`), '/airfield model');
    const id = +m[1]; result.spawnZ = +m[2]; save();
    await wait(observer, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);

    // Seat: the gate's proven camera-bearing approach (walkKeyToward + pin sidesteps + Enter at <= 4.6).
    const approachAndSeat = async (page, vid, budgetMs, label, trace) => {
      const gapOf = async () => planar((await h.remote(page, vid)).gta, await page.evaluate(() => window.__opensaMp.character().position));
      let stall = 0; let sideStep = null; let sideTaps = 0; let flips = 0; let nearEntryAttempts = 0;
      const until = Date.now() + budgetMs;
      for (;;) {
        if (await page.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) return;
        if (Date.now() > until) throw new Error(`${label} never seated (${budgetMs / 1000} s, ${JSON.stringify(trace.slice(-6))})`);
        if (await page.evaluate(() => window.__opensaMp.enterState().busy)) { await page.waitForTimeout(900); continue; }
        const g = await gapOf();
        if (g <= 4.6 || (g <= 5.6 && nearEntryAttempts < 2)) {
          nearEntryAttempts++;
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
    result.steps.E.groundBefore = await active(owner);
    await hold(owner, ['KeyG'], 150); await owner.waitForTimeout(500);
    result.steps.E.groundAfter = await active(owner); save();
    assert.equal(result.steps.E.groundAfter.dynamics.gearAngle, 0, 'E: gear refused on ground');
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
        passenger: row.passenger, groundedWheels: row.groundedWheels, bodyContacts: row.bodyContacts,
        rayOrigin: origin, surface: hit ? { point: hit.point, toi: hit.toi } : null,
      };
    });

    // [JUDGEMENT] Anticipatory held-key controller informed by attempt 21.
    // Begin at first wheel-free observation, not after climbing 3 m. The smoothed
    // stick receives bounded holds, and the measured angular rate projects pitch.
    result.controller = {
      kind: 'experimental-anticipatory-pitch-v1', predictedHorizonS: 0.8,
      lowerForwardZ: 0.19, upperForwardZ: 0.24, sampleIntervalMs: 60,
      successAltitudeM: 70, successRayToiM: 20,
      limitations: 'Body contacts are a snapshot of the last solver step; contacts between samples can be missed. This controller is not native evidence.',
    };
    result.flightTrace = [];
    result.literalC = { targetSpeed: 40, maxBeforeWheelFree: 0, reachedFortyBeforeWheelFree: false, firstWheelFree: null }; 
    result.outcome = 'running';
    await owner.bringToFront();
    await owner.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    let throttleHeld = false, pressedElevator = null;
    try {
      await owner.keyboard.down('KeyW'); throttleHeld = true;
      const until = Date.now() + 45000;
      let tookOff = false, reached = false;
      while (Date.now() < until) {
        const state = await sample();
        if (!state?.dynamics || !state.pos || !state.vel || !state.quaternion || !state.angvel) {
          result.outcome = 'missing-snapshot'; break;
        }
        const axes = axesOf(state.quaternion);
        const forwardZ = axes.forward[2], rightZ = axes.right[2];
        const clearance = state.surface ? state.surface.toi + 5 : null;
        // d(forward.z)/dt = (angular velocity × forward).z.
        const pitchRate = state.angvel[0] * axes.forward[1] - state.angvel[1] * axes.forward[0];
        const predictedForwardZ = forwardZ + 0.8 * pitchRate;
        const height = state.pos[2] - result.spawnZ;
        const roll = Math.abs(rightZ);
        const speed = Math.hypot(...state.vel);
        if (!tookOff) {
          result.literalC.maxBeforeWheelFree = Math.max(result.literalC.maxBeforeWheelFree, speed);
          if (speed >= 40 && state.dynamics.contacts > 0 && !result.literalC.reachedFortyBeforeWheelFree) {
            result.literalC.reachedFortyBeforeWheelFree = true; result.literalC.rotationStart = state; save();
            await owner.keyboard.down('ArrowDown'); await owner.waitForTimeout(2000); await owner.keyboard.up('ArrowDown');
            result.literalC.rotationEnd = await sample(); save();
          }
          if (state.dynamics.contacts === 0 && speed >= 28) { tookOff = true; result.literalC.firstWheelFree = state; }
        }
        let decision = 'coast';
        if (!state.dynamics.pilot || state.passenger || state.externallyDriven) decision = 'abort-authority';
        else if (tookOff && state.bodyContacts?.length) decision = 'abort-body-contact';
        else if (tookOff && (state.dynamics.contacts > 0 || state.groundedWheels > 0)) decision = 'abort-wheel-contact';
        else if (tookOff && state.surface && state.surface.toi >= 20 && height >= 70) { decision = 'target-reached'; reached = true; }
        else if (tookOff && (roll > 0.65 || (clearance !== null && clearance < 2))) decision = 'abort-attitude-or-clearance';
        else if (tookOff) {
          if (state.dynamics.stalling || predictedForwardZ > 0.24) decision = 'pitch-down';
          else if (speed >= 28 && predictedForwardZ < 0.19) decision = 'pitch-up';
        }
        if (height > 10 && !result.steps.F.sample) {
          const remote = await h.remote(observer, id);
          if (remote.present) {
            result.steps.F.sample = { remote, owner: state }; save();
            await screenshot(observer, 'F-aircraft-observer');
            await owner.bringToFront(); await owner.keyboard.up('KeyW'); await owner.keyboard.down('KeyW');
          }
        }
        result.flightTrace.push({ state, forwardZ, rightZ, pitchRate, predictedForwardZ, height, clearance, speed, tookOff, decision, throttle: true });
        // Preserve trace incrementally if the process fails during flight.
        save();
        if (decision.startsWith('abort-') || decision === 'target-reached') { result.outcome = decision; break; }
        const desired = decision === 'pitch-up' ? 'ArrowDown' : decision === 'pitch-down' ? 'ArrowUp' : null;
        if (pressedElevator !== desired) {
          if (pressedElevator) await owner.keyboard.up(pressedElevator);
          pressedElevator = desired;
          if (pressedElevator) await owner.keyboard.down(pressedElevator);
        }
        await owner.waitForTimeout(60);
      }
      if (result.outcome === 'running') result.outcome = 'time-limit';
      result.reachedMeasuredClearance = reached;
      result.note = 'Experimental measurement only; no native flight, freeze, chassis-contact absence or C-F pass claimed.';
      save();
      assert.ok(reached, 'C: natural climb did not reach requested clearance');
      result.steps.C.air = await sample(); save();
      await screenshot(owner, 'C-airborne');
      const f = result.steps.F.sample;
      assert.ok(f, 'F: observer did not stream the aircraft during climb');
      result.steps.F.heightGain = f.remote.gta[2] - result.spawnZ;
      result.steps.F.distance = Math.hypot(f.remote.gta[0] - f.owner.pos[0], f.remote.gta[1] - f.owner.pos[1]);
      save();
      assert.ok(result.steps.F.heightGain > 8 && result.steps.F.distance < 25, 'F: observer climb and position');
      if (pressedElevator) { await owner.keyboard.up(pressedElevator); pressedElevator = null; }
      const safeSample = async (label) => {
        const state = await sample();
        (result.safetySamples ??= []).push({ label, state }); save();
        assert.ok(state && state.dynamics.pilot && !state.externallyDriven && state.dynamics.contacts === 0 && !state.bodyContacts.length && state.surface && state.surface.toi > 5, `${label}: unsafe or unverified airborne state`);
        return state;
      };
      // [JUDGEMENT] Regain a repeatable maneuver entry without touching physics.
      // Trace attempt25 began D with substantial nose-down rate and residual
      // elevator, then Q while E input still read +0.83; do not compare those states.
      const regain = async (label) => {
        const end = Date.now() + 16000;
        let heldPitch = null, heldRoll = null, stableSince = 0;
        const change = async (prev, next) => {
          if (prev === next) return next;
          if (prev) await owner.keyboard.up(prev);
          if (next) await owner.keyboard.down(next);
          return next;
        };
        try {
          while (Date.now() < end) {
            const a = await safeSample(label);
            const axes = axesOf(a.quaternion);
            const f = axes.forward[2], r = axes.right[2];
            const pitchRate = a.angvel[0] * axes.forward[1] - a.angvel[1] * axes.forward[0];
            const projected = f + 0.8 * pitchRate;
            const pitch = (a.vi < 30 || projected > 0.21) ? 'ArrowUp' : projected < 0.12 ? 'ArrowDown' : null;
            // [JUDGEMENT] brake roll based on predicted right.z as well as angle.
            const rollRate = a.angvel[0] * axes.right[1] - a.angvel[1] * axes.right[0];
            const projectedRoll = r + 0.40 * rollRate;
            const roll = projectedRoll > 0.10 ? 'KeyD' : projectedRoll < -0.10 ? 'KeyA' : null;
            heldPitch = await change(heldPitch, pitch);
            heldRoll = await change(heldRoll, roll);
            const d = a.dynamics;
            const valid = a.vi >= 32 && f > 0.06 && f < 0.26 && Math.abs(r) < 0.15 && Math.abs(pitchRate) < 0.10 && Math.abs(rollRate) < 0.15 && Math.abs(d.pitchInput) < 0.05 && Math.abs(d.rollInput) < 0.05 && Math.abs(d.rudderInput) < 0.05 && pitch === null && roll === null;
            if (valid) { if (!stableSince) stableSince = Date.now(); if (Date.now() - stableSince >= 200) return a; }
            else stableSince = 0;
            await owner.waitForTimeout(60);
          }
          throw new Error(label + ': failed to regain measured stable flight');
        } finally {
          if (heldPitch) await owner.keyboard.up(heldPitch);
          if (heldRoll) await owner.keyboard.up(heldRoll);
        }
      };
      const jab = async (key, ms) => { await owner.keyboard.down(key); await owner.waitForTimeout(ms); await owner.keyboard.up(key); };
      const D = result.steps.D;
      D.bankBefore = await regain('D bank regain'); await jab('KeyD', 1000); D.bankAfter = await safeSample('D bank after');
      D.rightDelta = axesOf(D.bankAfter.quaternion).right[2] - axesOf(D.bankBefore.quaternion).right[2]; save();
      assert.ok(D.rightDelta < -0.05, `D: right bank response ${D.rightDelta}`);
      D.pitchBefore = await regain('D pitch regain'); await jab('ArrowDown', 1000); D.pitchBack = await safeSample('D pitch back');
      await jab('ArrowUp', 1000); D.pitchForward = await safeSample('D pitch forward');
      const attack = (state) => Math.asin(Math.max(-1, Math.min(1, axesOf(state.quaternion).forward[2]))) - Math.asin(Math.max(-1, Math.min(1, state.vel[2] / Math.max(1e-6, state.vi))));
      D.attack = [attack(D.pitchBefore), attack(D.pitchBack), attack(D.pitchForward)];
      D.forwardZ = [D.pitchBefore, D.pitchBack, D.pitchForward].map(a => axesOf(a.quaternion).forward[2]); save();
      assert.ok(D.forwardZ[2] < D.forwardZ[1] - 0.02, `D: literal forward.z response ${D.forwardZ}`);
      assert.ok(D.attack[1] > D.attack[0] + 0.02 && D.attack[2] < D.attack[1] - 0.02, `D: pitch response ${D.attack}`);
      D.yawBefore = await regain('D rudder E regain'); await jab('KeyE', 1000); D.yawAfter = await safeSample('D rudder E after');
      D.yawDeltaE = Math.atan2(Math.sin(yawOf(D.yawAfter.quaternion)-yawOf(D.yawBefore.quaternion)), Math.cos(yawOf(D.yawAfter.quaternion)-yawOf(D.yawBefore.quaternion)));
      D.yawQBefore = await regain('D rudder Q regain'); await jab('KeyQ', 1000); D.yawQAfter = await safeSample('D rudder Q after');
      D.yawDeltaQ = Math.atan2(Math.sin(yawOf(D.yawQAfter.quaternion)-yawOf(D.yawQBefore.quaternion)), Math.cos(yawOf(D.yawQAfter.quaternion)-yawOf(D.yawQBefore.quaternion)));
      D.symmetricYaw = D.yawDeltaE - D.yawDeltaQ; save();
      assert.ok(D.symmetricYaw < -0.02, `D: symmetric rudder response ${D.symmetricYaw}`);
      await screenshot(owner, 'D-controls');
      const E = result.steps.E; E.before = await regain('E gear regain');
      await jab('KeyG', 150); await wait(owner, () => (window.__opensaVehicles.snapshot().active?.dynamics?.gearAngle ?? 0) >= 0.99, null, 4000);
      E.up = await safeSample('E gear up'); await jab('KeyG', 150);
      await wait(owner, () => (window.__opensaVehicles.snapshot().active?.dynamics?.gearAngle ?? 1) === 0, null, 4000);
      E.down = await safeSample('E gear down'); save(); await screenshot(owner, 'E-gear');
      // Move the observer (never the plane) to the owner's current server location after E.
      await command(observer, '/planeobserve ' + result.ownerId);
      await oracleLine(/\[planeobserve\]/, 'final observer placement');
      await wait(observer, (vehicleId) => !!window.__opensaObjects.vehicleRootOf(vehicleId), id, 20000);
      await owner.bringToFront();
      const finalOwn = await safeSample('F final owner');
      const finalRemote = await h.remote(observer, id);
      result.steps.F.final = { owner: finalOwn, remote: finalRemote,
        heightGain: finalRemote.gta?.[2] - result.spawnZ,
        distance: finalRemote.gta ? Math.hypot(finalRemote.gta[0] - finalOwn.pos[0], finalRemote.gta[1] - finalOwn.pos[1]) : null };
      save(); await screenshot(observer, 'F-final-observer');
      assert.ok(finalRemote.present && result.steps.F.final.heightGain > 8 && result.steps.F.final.distance < 25, 'F: final observer height and distance');
      // Preserve a result even when the literal prerequisite is missed.
      result.literalC.passed = result.literalC.reachedFortyBeforeWheelFree;
      result.literalC.note = result.literalC.passed ? '40 m/s reached while wheels were on ground before wheel-free observation' : 'wheels left ground before measured 40 m/s, without elevator input'; save();
      assert.equal(result.errors.length, 0, 'no browser page errors');
      result.completed = true; result.literalGatePassed = result.literalC.passed;
    } finally {
      if (pressedElevator) await owner.keyboard.up(pressedElevator).catch(() => {});
      if (throttleHeld) await owner.keyboard.up('KeyW').catch(() => {});
    }
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (owner) { try { await screenshot(owner, 'failure-owner'); } catch {} }
    if (observer) { try { await screenshot(observer, 'failure-observer'); } catch {} }
  } finally { await h.finish([owner, observer]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
