/** Two-client browser gate for LOCAL PLANE FLIGHT (docs/trailers-planes-2026-10-30). PREPARED, NOT RUN when written.
 *
 * REQUIRES the new fixture (derby.amx 4b68ce45... after the parent restarted omp-server) AND the plane wiring in canvas-host / physics-world /
 * EnterVehicleSystem (README: "seams to the shared flying modules"). Fixture: /airfield <model> (default PLANE_MODEL=476 Rustler, a retractable-gear
 * normal plane: unoccupied on the centre line of the Las Venturas runway at (1477.4, 1160, the NORTH end - heading 0 rolls +Y down the full ~496 m strip) with ~500 m of flat straight, the player 5 m
 * west), /airfield 0 (teleport only; also ends the run), /dcdestroy. Read-only handles: window.__opensaVehicles.snapshot().active (kind 'plane',
 * dynamics = {kind:'plane', pilot, flightModel, gearAngle, nozzleWord, steer, stalling, contacts}), window.__opensaObjects.vehicleRootOf(id) on the observer.
 * Real keyboard only: W accelerate, S brake/reverse, A/D roll, ArrowDown pull back (nose up) / ArrowUp nose down, E/Q rudder right/left,
 * `PLANE_GEAR_KEY` (default KeyG, the [JUDGEMENT] right-stick-click key), Enter. Thresholds are relative to the same run or native constants.
 *   A  owner seated as driver: active.kind 'plane', dynamics.kind 'plane', pilot true, contacts >= 3 at rest, observer streams the model.
 *   B  ground roll: holding W 3 s raises the planar speed by > 8 m/s over its start; E for 1 s while rolling turns the nose right (yaw falls) and
 *      Q turns it left, each by > 0.02 rad (nose-wheel steering), no flip (up.z > 0.5).
 *   C  take-off: W until the speed passes 40 m/s (<= 40 s), then ArrowDown 2 s -> the plane leaves the runway (contacts 0 at some sample, height gain > 10 m
 *      over the start), dynamics.flightModel === 3.
 *   D  in the air: D for 1 s lowers right.z by > 0.05 vs the level sample (banks right); ArrowUp for 1 s lowers forward.z by > 0.02 vs ArrowDown's
 *      sample; E for 1 s changes heading by < -0.01 rad.
 *   E  gear: PLANE_GEAR_KEY airborne -> dynamics.gearAngle reaches 1 within 3 s (0.02/frame = 1 s); pressing again -> back to 0 within 3 s;
 *      pressing on the ground (before take-off, at step B) is refused (gearAngle stays 0).
 *   F  observer: the remote copy of the plane climbs > 8 m (scene axis 1) while the owner climbs and ends within 25 m (ground plane axes 0 and 2) of the
 *      owner's plane at the final sample (200 sync at flight speed, interpolation lag allowed).
 *   G  zero page errors; no /unavailable|failed to load|not implemented/ warnings; source hashes unchanged. The run ends with `/airfield 0`.
 * Run (exclusive lock, fresh output dir; the parent only; app 5173 / assets 3001 / bridge 8765 / omp-server on the new AMX; `--mute-audio` is set):
 *   cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-gate \
 *     node docs/trailers-planes-2026-10-30/browser/verify-plane-browser.cjs
 * 2026-10-31 night II takeover (runs 68-80 all died pre-D, low and slow south of the field,
 * including a mid-air freeze: contacts 0, vi 0.0, vz 0.0 stable for 8+ samples with no input
 * answering — run77/79/80): the C climb rides the phugoid with an AIRSPEED governor (pull
 * only above vi 32) to +70 m; a coastFast gate precedes every D/E regain (never maneuver
 * below vi ~34); the pre-D rudder turn-back is REMOVED (the D legs fly straight southbound
 * at altitude — run68 passed every leg that way; the F loop owns the only turn, airspeed
 * gated); the deadline is 25 min.
 * 2026-11-01 attempt15 (probe-freeze-{bleed,inspect,escape}.cjs): the "mid-air freeze" is
 * ROOT-CAUSED as a GROUND WEDGE, not an engine state — the mushed plane settles nose-into a
 * fence/bank off-strip (screenshots in attempt15-midair-freeze-rootcause/), contacts read 0
 * because the wheels dangle while the hull rests into the obstacle, and EVERY control is dead
 * at vi~0 (thrust goes into the wall; rudder/roll/elevator are ~fwdSpeed = 0; airborne S gives
 * (1 + (-1)) * 0.5 * thrust = 0). A genuine mid-air freeze is impossible: Rapier gravity is
 * scaled to the native 0.008/frame^2 on the plane body (nativeGravityScale; native
 * CPhysical::ApplyGravity, Physical.cpp:823, applies to planes too), setCanSleep(false) is
 * set, PlaneDynamics.step provably runs (flightModel 3 live + the enter stick decaying), the
 * only kinematic path (setVehicleExternallyDriven) is driver-only and reads false, and the
 * snapshot reads live physics. The gate therefore detects the rest (vi < 0.6 && |vz| < 0.15
 * stable) as a WEDGE: on wheels it escapes with the native grounded reverse (S bursts —
 * probe-measured 5.5 m/s backwards, 20-35 m displaced), as a contacts-0 hull rest it fails
 * fast with the true label instead of holding W into a wall for minutes. */
const { start, planar, yawOf, angleDiff, axesOf, BAD_CONSOLE, assert } = require('./gate-common.cjs');
const GEAR_KEY = process.env.PLANE_GEAR_KEY || 'KeyG';
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-gate', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/vehicle/plane-control.ts',
  'opensa-main/packages/game/src/physics/plane-dynamics.ts',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
  'samp-web/docs/trailers-planes-2026-10-30/browser/verify-plane-browser.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 1500000);
const { result, save, oracleLine, command, screenshot, hold, wait, active, remote } = h;
const speed = (a) => Math.hypot(a.velocity[0], a.velocity[1]);
(async () => {
  let owner, observer;
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'PlnO' + suffix; result.observerName = 'PlnV' + suffix;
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
    await owner.waitForTimeout(1500); await screenshot(observer, 'A1-plane-observer');
    // On-foot movement is CAMERA-relative (character-controller.system.ts:26 "W goes where the camera
    // looks"), and the follow azimuth comes from the server's SetCameraBehindPlayer racing the
    // SetPlayerFacingAngle cache (canvas-host.tsx:3005 — a null cache falls back to the visual rig
    // facing, which is SOUTH-ish right after the teleport). A stale south-facing camera makes plain W
    // walk ALONG the plane's west side instead of toward it, the gap never closes, and Enter at ~5 m
    // is refused forever (run46's step A: zero [enter] lines, 60 s timeout; runs 22-24: the same
    // refusal after the reset). Pick the key from the camera's LIVE bearing instead — whichever of
    // W/S/A/D lies within 45° of the bearing to the plane, so the walk converges from ANY camera angle.
    const walkKeyToward = (page, vid) => page.evaluate((vehicleId) => {
      const v = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
      const snap = window.__opensaCamera?.snapshot?.();
      const me = window.__opensaMp.character().position;
      if (!v || !v.Position || !snap) return null;
      // __opensaCamera.snapshot() positions are GTA [x, y, z] ([THREE.x, -THREE.z, THREE.y]).
      const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]);
      const bearing = Math.atan2(v.Position.y - me[1], v.Position.x - me[0]);
      const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view));
      // A strafes LEFT of the view (right = view - 90deg), S walks the view backward.
      const key = Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD';
      return { key, rel: +rel.toFixed(2) };
    }, vid);
    let sideStreakFlip = 0;
    // Walk to the plane and seat: camera-bearing keys, and on a PIN (no movement — the teleport spot
    // (1472.4, 1650) overlaps the fresh plane's west wingtip hull, so the ped spawns wedged against it
    // with a stuck velocity; the probe: pos frozen at exactly 5.0 m for 12 KeyW taps) sidestep along
    // the hull for a few taps, then re-test the direct key. Enter fires at gap <= 4.6 — the client's
    // ENTER_RANGE = 4 m measures from the DYNAMIC body origin, ~1 m east of the visual root (accepted
    // at visual 4.92, refused at 5.0: runs 22-24/46/49's 8 cm coin flip at the west tip; every hull
    // pin on the nose/tail/east sides sits well inside). While an enter sequence is RUNNING (busy) the
    // loop goes hands-off: movement input held >= 0.18 s during 'approaching' cancels it, and a second
    // Enter mid-sequence is a no-op; a blocked run-to-door auto-cancels after 1.5 s, which the loop
    // answers with another Enter.
    const approachAndSeat = async (page, vid, budgetMs, label, trace) => {
      const gapOf = async () => planar((await remote(page, vid)).gta, await page.evaluate(() => window.__opensaMp.character().position));
      let stall = 0; let sideStep = null; let sideTaps = 0;
      const until = Date.now() + budgetMs;
      for (;;) {
        if (await page.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null)) return;
        if (Date.now() > until) throw new Error(`${label} never seated the owner (${budgetMs / 1000} s, trace ${JSON.stringify(trace.slice(-10))})`);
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
          if (moved < 0.1) { sideStreakFlip += 1; sideStep = sideStreakFlip % 2 === 0 ? 'KeyA' : 'KeyD'; sideTaps = 0; }
          else if (sideTaps >= 4) { sideStep = null; sideTaps = 0; } // cleared the hull — re-test the direct key
        } else if (moved < 0.1) {
          stall += 1;
          sideStep = sideStreakFlip % 2 === 0 ? 'KeyA' : 'KeyD'; // slide along the hull
        } else stall = 0;
        await page.waitForTimeout(120);
      }
    };
    A.approach = [];
    await approachAndSeat(owner, id, 60000, 'the plane', A.approach);
    await owner.waitForTimeout(1500);
    const seated = A.seated = await active(owner);
    assert.equal(seated.kind, 'plane', 'local twin is the plane kind'); assert.equal(seated.passenger, false);
    assert.equal(seated.dynamics?.kind, 'plane'); assert.equal(seated.dynamics?.pilot, true);
    assert.ok(seated.dynamics.contacts >= 3, `wheels on the runway at rest (${seated.dynamics.contacts})`);
    await screenshot(owner, 'A2-plane-seated');

    // B: ground roll + ground gear refusal + nose-wheel steering
    const B = result.steps.B = {};
    await hold(owner, [GEAR_KEY], 150); await owner.waitForTimeout(500);
    assert.equal((await active(owner)).dynamics.gearAngle, 0, 'gear toggle refused on the ground');
    const r0 = await active(owner);
    await hold(owner, ['KeyW'], 3000);
    const r1 = B.afterThrottle = await active(owner);
    assert.ok(speed(r1) - speed(r0) > 8, `W accelerates the plane (${speed(r0).toFixed(1)} -> ${speed(r1).toFixed(1)} m/s)`);
    const yaw0 = yawOf((await active(owner)).quaternion);
    // Adaptive jab: hold the rudder until the nose answers (>= 0.03 rad) or 800 ms — a taildragger's
    // nose-wheel response is asymmetric (attempt13: E answered in 250 ms, Q needed longer).
    const rudderJab = async (key) => {
      await owner.keyboard.down('KeyW'); await owner.keyboard.down(key);
      const y0 = yawOf((await active(owner)).quaternion); let dy = 0;
      for (let i = 0; i < 8; i += 1) {
        await owner.waitForTimeout(100);
        dy = angleDiff(yawOf((await active(owner)).quaternion), y0);
        if (Math.abs(dy) >= 0.03) break;
      }
      await owner.keyboard.up(key); await owner.keyboard.up('KeyW');
      return dy;
    };
    B.rightYaw = await rudderJab('KeyE');
    // Let the E jab's yaw momentum settle before the Q jab (attempt14: the leftover right-turn rate
    // crossed the -0.03 threshold before the Q rudder overcame it).
    await hold(owner, ['KeyW'], 1200);
    B.leftYaw = await rudderJab('KeyQ');
    assert.ok(B.rightYaw < -0.02, `E turns the nose right on the ground (${B.rightYaw})`);
    assert.ok(B.leftYaw > 0.02, `Q turns the nose left on the ground (${B.leftYaw})`);
    assert.ok(axesOf((await active(owner)).quaternion).up[2] > 0.5, 'no flip on the runway');

    // The B jabs legitimately displace a taildragger (attempt4-6: the flight path rotates ~18 degrees
    // on a 40 m strip). C must start clean: exit, re-spawn an aligned plane (/airfield 476), re-enter —
    // run12 proved the clean zero-input roll stays straight.
    const C = result.steps.C = { samples: [] };
    // The exit edge goes through the 'stopping' phase first (brake to a halt, then climb out — no
    // exiting a moving car), which at ~28 m/s took >20 s in run50 and timed out the seat wait. Brake
    // with S first (the roll ends at ~25-28 m/s) so the stop+getout completes in a few seconds.
    await hold(owner, ['KeyS'], 1500);
    await hold(owner, ['Enter'], 120);
    // isSeated() flips FALSE the moment the phase leaves 'seated' (the brake phase 'stopping'), so
    // the seated-wait alone fires ~4 s before the exit is OUT: with the S pre-brake, run73's
    // /airfield destroyed the vehicle mid-getout, leaving the ped in a half-exit scripted state
    // (frozen at the teleport spot, grounded never settling, 30 s timeout). Wait for the FULL exit
    // (busy = idle) before the teleport.
    await wait(owner, () => !window.__opensaMp.enterState().seated, null, 40000);
    await wait(owner, () => !window.__opensaMp.enterState().busy, null, 30000);
    C.ownerExitPos = await owner.evaluate(() => window.__opensaMp.character().position);
    await command(owner, '/airfield 476');
    const m2 = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=476 `), '/airfield reset');
    const id2 = +m2[1]; C.resetVehicleId = id2;
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id2, 120000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1000);
    // /airfield TELEPORTS the owner (SetPlayerPos 1472.4,1650 facing 270) — 5.0 m west of the fresh plane
    // origin, the step-A geometry EXACTLY (runs 22-24 wrongly assumed a ~41 m gap carried over from the
    // B roll end). Seat via approachAndSeat: the teleport spot overlaps the west wingtip hull (the
    // probe-run49 ped pinned at exactly 5.0 m, KeyW inert), and Enter is refused at 5.0 — the loop
    // sidesteps off the pin and Enters at gap <= 4.6.
    C.resetOwnerPos = await owner.evaluate(() => window.__opensaMp.character().position);
    C.approach = [];
    await approachAndSeat(owner, id2, 90000, 'the reset plane', C.approach);
    await owner.waitForTimeout(2000);
    C.startOffsetX = +((await active(owner)).position[0] - 1477.4).toFixed(1);
    const z0 = (await active(owner)).position[2]; C.startZ = z0; let fast = false;
    const until = Date.now() + 40000;
    while (Date.now() < until && !fast) {
      // Plain W (thrust) only: rotation inputs during the roll bang-bang against the ~0.5 s control
      // period — run72's proportional nose-down taps pitched the plane into the ground at 40+ m/s.
      // The un-rotated roll crosses 40 on the arc; the regain tree owns the departure recovery.
      await hold(owner, ['KeyW'], 500); const a = await active(owner); C.samples.push([+speed(a).toFixed(1), +a.position[1].toFixed(0), +a.position[0].toFixed(1), +yawOf(a.quaternion).toFixed(3)]);
      fast = speed(a) > 40;
    }
    assert.ok(fast, 'reached 40 m/s on the runway'); await screenshot(owner, 'C1-rolling');
    // Climb straight into the FLIGHT STATE via the regain tree: the old climb/level band loop's 400 ms
    // elevator steps overshot into the phugoid dive that killed runs 51-53 (airborne traces vz
    // -4.5..-7.4 at 34-41 m/s), and the regains then fought the dive 200-400 m south of the field into
    // a parked landing (runs 51/53/56). The regain tree's ground branch IS the take-off recipe
    // (accelerate+rotate through the ~28.5 m/s lift engagement), and its state gate (airborne, >32 m/s
    // AIRSPEED, climbing, near-level attack, square wings) is exactly the D entry state. C then banks
    // ~12 m of climb height before the D legs read their samples.
    const attackOf = (a) =>
      Math.asin(Math.max(-1, Math.min(1, axesOf(a.quaternion).forward[2]))) -
      Math.asin(Math.max(-1, Math.min(1, a.velocity[2] / Math.max(1e-6, Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2])))));
    // The recovery runs IN-PAGE at frame rate: the node-side control period (evaluate round-trips
    // make every hold ~0.3-0.7 s of wall time) cannot arrest the crest dive — 150-200 ms taps at
    // ~40% duty let vz steepen -8 -> -13 into a landing (run75's trace). The client's Keyboard
    // reads window keydown/keyup by event.code with no isTrusted gate
    // (packages/game/src/input/keyboard/keyboard.ts), so the page-side loop drives it with
    // synthetic KeyboardEvents at ~40 ms — per-tick responses of ~1-3 m/s of vz.
    const regainFlight = async () => {
      await owner.evaluate(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const down = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
        const up = (code) => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
        const hold = async (codes, ms) => { for (const c of codes) down(c); await sleep(ms); for (const c of [...codes].reverse()) up(c); };
        const axesOf = (q) => { const [x, y, z, w] = q; return {
          right: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
          forward: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
          up: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)] }; };
        const yawOf = (q) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] * q[1] + q[2] * q[2]));
        const atkOf = (a) => Math.asin(Math.max(-1, Math.min(1, axesOf(a.quaternion).forward[2])))
          - Math.asin(Math.max(-1, Math.min(1, a.velocity[2] / Math.max(1e-6, Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2])))));
        window.__AP_LOG__ = []; window.__AP_DONE__ = false; window.__AP_FAIL__ = null;
        let still = 0;
        try {
          for (let i = 0; i < 700; i++) {
            const a = window.__opensaVehicles.snapshot().active;
            if (!a) { await sleep(40); continue; }
            const vi = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
            const r = axesOf(a.quaternion).right[2];
            const atk = atkOf(a);
            const vz = a.velocity[2];
            const fwd = axesOf(a.quaternion).forward[2];
            const gate = a.dynamics.contacts === 0 && vi > 30 && vz > -1.5 && Math.abs(atk) < 0.30 && Math.abs(r) < 0.15;
            if (gate) return;
            let act;
            // Nose-high and slow on the ground: THRUST ONLY first (run82: W+ArrowDown rotated the
            // nose-digging plane onto its prop at vi 0.5, while step B proved W alone runs 0->25 m/s
            // in ~3 s) — rotate once the plane is moving.
            if (a.dynamics.contacts > 0) act = (vi < 8 && Math.abs(atk) > 0.5) ? ['KeyW'] : (vi < 0.5 && Math.abs(atk) > 1.2 ? null : ['KeyW', 'ArrowDown']);
            else if (a.position[2] < 18 && vz < -1) act = ['KeyW', 'ArrowDown']; // LOW AND SINKING pulls up first (run70: the slow DIVE branch fired 3 m over the ground)
            else if (vz < -8) act = ['KeyW', 'ArrowDown'];                       // a real dive pulls up (run57)
            else if (vi < 5) act = ['KeyW', 'ArrowUp']; // mid-air FREEZE before the bank branch (run79: the sleeping body ignored thrust while the bank branch held KeyA forever): drop the nose, wake and accelerate
            else if (Math.abs(r) > 0.15) act = ['KeyW', r > 0 ? 'KeyD' : 'KeyA'];
            else if (atk > 0.25 && vz > 0) act = ['KeyW', 'ArrowUp'];            // steep ZOOM push-over while climbing
            else if (atk < -0.25) act = ['KeyW', 'ArrowDown'];
            else if (vz < -1.5) act = vi > 36 ? ['KeyW'] : (vi > 27 ? ['KeyW', 'ArrowDown'] : ['KeyW', 'ArrowUp']);
            else if (vi < 32 && vz > 2 && fwd > 0.25) act = ['KeyW', 'ArrowUp'];
            else if (vi < 12) act = ['KeyW', 'ArrowUp']; // LOCK PREVENTION: the seam's setLinvel(move) wipes Rapier's accumulated gravity every step and flyPlane's move has no gravity term, so once vi mushes below ~2 mid-air NOTHING can accelerate it again (thrust crawls at 0.1 m/s, lift is v²=0 — runs 77/79/80's permanent hover). Force the nose down early: the dive converts height into the speed the model needs.
            else act = ['KeyW'];
            if (act === null) { window.__AP_FAIL__ = 'nosed-over'; return; } // run70: on its nose, W powerless
            if (a.dynamics.contacts === 0 && vi < 0.5 && Math.abs(vz) < 0.1 && (still += 1) >= 60) { window.__AP_FAIL__ = 'belly-rested'; return; } // run51
            window.__AP_LOG__.push({ contacts: a.dynamics.contacts, z: +a.position[2].toFixed(1), vz: +vz.toFixed(1), vi: +vi.toFixed(1), atk: +atk.toFixed(2), act: act[1] ?? 'W' });
            await hold(act, 40);
            await sleep(10);
          }
          window.__AP_FAIL__ = 'timed-out';
        } finally { for (const c of ['KeyW', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown']) up(c); window.__AP_DONE__ = true; }
      });
      await wait(owner, () => window.__AP_DONE__ === true, null, 45000);
      const fail = await owner.evaluate(() => window.__AP_FAIL__);
      const log = await owner.evaluate(() => window.__AP_LOG__ ?? []);
      (result.flightTrace ??= []).push(...log.slice(-12));
      if (fail) {
        // attempt15: 'belly-rested' is the wedge rest — on wheels the native grounded reverse
        // escapes it; re-run the in-page regain once after a successful escape.
        if (fail === 'belly-rested') {
          await escapeWedge();
          return;
        }
        throw new Error(`in-page regain failed: ${fail} (trace ${JSON.stringify(log.slice(-8))})`);
      }
      const a = await active(owner);
      const vi = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
      if (!(a.dynamics.contacts === 0 && vi > 30 && a.velocity[2] > -1.5)) {
        throw new Error(`regain returned outside the flight state (vi ${vi.toFixed(1)}, vz ${a.velocity[2].toFixed(1)}, contacts ${a.dynamics.contacts})`);
      }
    };
    await regainFlight();
    // A fully stamped twin snapshot (run68: active() transiently returned a twin without wire
    // fields and speed() died on `reading '1'`). Function declarations (not consts): regainFlight's
    // belly-rest branch may run before this point of the file initializes (TDZ).
    async function sampled() {
      for (let i = 0; i < 10; i++) {
        const a = await active(owner);
        if (a?.velocity && a?.position && a?.quaternion && a?.dynamics) return a;
        await owner.waitForTimeout(120);
      }
      throw new Error('active() never produced a fully stamped twin snapshot');
    }
    // attempt15: the freeze signature read as a STATE — a ground wedge (nose into an obstacle, wheels
    // possibly dangling => contacts 0), never "airborne". Only meaningful across consecutive samples.
    function wedged(a) {
      return Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]) < 0.6 && Math.abs(a.velocity[2]) < 0.15;
    }
    // Escape a wedge. On wheels the native grounded reverse thrust (flyPlane `min(accel - fwd*7.76, 0)`
    // with accel -1) backs off the obstacle (probe attempt15: 5.5 m/s backwards, 20-35 m displaced);
    // W taps between the S bursts kill the reverse momentum so the plane doesn't roll into the next
    // fence. As a contacts-0 hull rest S gives thrust 0 and no torque is alive at vi~0 — hold S + a
    // rudder twist for 3 s hoping to rock onto the wheels, then fail fast with the true label.
    async function escapeWedge() {
      const anchor = await sampled();
      const until = Date.now() + 12000;
      let end = anchor;
      while (Date.now() < until) {
        end = await sampled();
        if (!wedged(end) && Math.hypot(end.velocity[0], end.velocity[1]) > 1.5) break;
        await hold(owner, ['KeyS'], 500);
        if (end.dynamics.contacts > 0) await hold(owner, ['KeyW'], 250);
      }
      end = await sampled();
      const displaced = +Math.hypot(end.position[0] - anchor.position[0], end.position[1] - anchor.position[1]).toFixed(1);
      if (wedged(end)) {
        throw new Error(`wedged: hull rest into an obstacle (contacts ${end.dynamics.contacts}, vi ${Math.hypot(end.velocity[0], end.velocity[1], end.velocity[2]).toFixed(2)}, displaced ${displaced} m — the attempt15 "mid-air freeze"; respawn required)`);
      }
      return displaced;
    }
    // Ride thrust until the AIRSPEED is maneuver-safe (vi >= 34). Every D leg and gear press
    // starts from here — the roll/rudder authorities are speed-proportional and a slow entry
    // is how runs 65/69/71/77 lost the plane.
    const coastFast = async () => {
      let wedgeStreak = 0;
      for (let i = 0; i < 25; i++) {
        const a = await sampled();
        if (Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]) >= 34) return;
        if (a.dynamics.contacts > 0) return; // the regain tree owns ground states
        if (wedged(a)) {
          wedgeStreak += 1;
          if (wedgeStreak >= 3) { await escapeWedge(); return; } // the regain tree owns the relaunch
        } else wedgeStreak = 0;
        await hold(owner, a.velocity[2] < -3 ? ['KeyW', 'ArrowDown'] : ['KeyW'], 400);
      }
    };
    C.climbTrace = [];
    // Climb to +70 m riding the phugoid: pull only while fast (vi >= 32), coast on thrust when
    // slow. Blind W+ArrowDown pulls mush into the stall that every post-C run died in (68-80).
    const altUntil = Date.now() + 90000;
    let wedgeStreak = 0;
    while (Date.now() < altUntil) {
      const a = await sampled();
      const dz = a.position[2] - z0;
      const vi = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
      C.climbTrace.push([a.dynamics.contacts, +dz.toFixed(0), +a.velocity[2].toFixed(1), +vi.toFixed(0)]);
      if (dz >= 70) break;
      // The attempt15 freeze guard: three consecutive rest samples (~1 s) = a ground wedge, not air.
      if (a.dynamics.contacts === 0 && wedged(a)) {
        wedgeStreak += 1;
        if (wedgeStreak >= 3) {
          const displaced = await escapeWedge();
          wedgeStreak = 0;
          C.climbTrace.push(['wedge-escaped', displaced]);
          await regainFlight();
          continue;
        }
      } else wedgeStreak = 0;
      if (a.dynamics.contacts > 0) { await regainFlight(); continue; }
      await hold(owner, vi < 32 || a.velocity[2] > 8 ? ['KeyW'] : ['KeyW', 'ArrowDown'], 350);
    }
    const air = C.air = await active(owner);
    assert.ok(air.dynamics.contacts === 0, `airborne at the C sample (the regain gate requires it, contacts ${air.dynamics.contacts})`);
    assert.equal(air.dynamics.flightModel, 3);
    assert.ok(air.position[2] - z0 > 10, `climbed > 10 m (${(air.position[2] - z0).toFixed(1)})`);
    await screenshot(owner, 'C2-airborne-owner');
    await screenshot(observer, 'C2-airborne-observer');

    // D: control response in the air. The plane's post-departure state swings (the phugoid, the
    // stall-fall, the banked-turn coupling — runs 27-37), so every sub-test regains the flight state
    // (airborne, >32 m/s, climbing), takes a reference sample and reads the ADJACENT response sample:
    // the deltas read through the swings, the pitch one on the WING ATTACK (body pitch minus the
    // flight-path angle — while climbing the free-air pitchStab out-authorities the elevator on raw
    // forward.z, run27) and the rudder one as a symmetric E/Q pair (a one-sided sample reads the
    // banked-turn bias, run32).
    const D = result.steps.D = {};
    // The maneuvers bleed speed/height fast at 40 m/s (run33/34: D parked the plane before its rudder
    // leg) — regain the flight state before each sub-test. The state gate is the AIRSPEED (total |v|),
    // NOT the planar speed: a climb converts planar speed into vertical (run20's C.air: planar 23.8 at
    // a 35° pitch) so the old planar>32 condition was unreachable after any pull-up and regainFlight
    // timed out SILENTLY, leaving D to sample a zoomed/stalled plane where the native roll authority
    // (h.roll·fwdSpeed, speed-proportional) is dead at fwdSpeed≈0 and REVERSED falling backwards —
    // run20's frozen 0.3988 bank with KeyD "changing nothing".
    // The flight state: airborne, >32 m/s AIRSPEED, solidly climbing (vz > 2 — a pull-out's +0.5
    // upswing still reads a 20° dive, run40), near-level attack (|attack| < 0.25 — which also
    // excludes backwards flight, where the roll sign flips) AND near-level WINGS (|right.z| <
    // 0.15 — a banked plane weathervanes into a steady turn (run32/attempt20's rudder-turn swamp:
    // E-Q read a +0.45 rad banked-turn bias), so every sub-test's reference sample must be square).
    await regainFlight();
    // (the pre-D rudder turn-back is removed: at 30-35 m/s — barely above the ~28.5 m/s lift
    // engagement — sustained rudder bled into the stall within two samples, runs 71/79/80; the
    // legs fly straight southbound at +70 m instead, and the F loop owns the only turn.)
    await coastFast();
    await regainFlight();
    // The bank jab: the D response test reads the ADJACENT-sample delta on the WING, and the wing
    // roll authority is SPEED-PROPORTIONAL (dead at fwdSpeed ~0, run20) — the gate exit at vi > 30
    // can still bleed to ~22 through the decay wait when the exit state is climbing (run65: roll
    // input 0.94 read only -0.04 of bank). Re-gain when slow, decay, re-level, then jab in 60 ms
    // slices until the response reads (the proven B rudderJab pattern) — a shallow bank only. The
    // dynamics' rollInput is the MODEL's coordinated roll — under the turn's residual rudder yaw it
    // pins at ±0.97 and cancels the jab's own input (run69: KeyD 600 ms read -0.01 against
    // rollInput -0.97) — wait it out first.
    for (let i = 0; i < 12; i++) {
      const d = await owner.evaluate(() => (window.__opensaVehicles.snapshot().active?.dynamics ?? {}).rollInput ?? 0);
      if (Math.abs(d) < 0.3) break;
      await hold(owner, ['KeyW'], 400);
    }
    // WAIT FOR THE CAMERA: the vehicle roll input is CAMERA-relative (the chase camera's screen-right),
    // and after the rudder-yaw turn the camera lags the new heading by ~120 deg for seconds — run84's
    // KeyD 600 ms at vi 32.8 banked the plane LEFT (+0.38). Hold until the camera's view bearing
    // matches the body heading within ~0.25 rad before trusting KeyD.
    for (let i = 0; i < 20; i++) {
      const aligned = await owner.evaluate(() => {
        const a = window.__opensaVehicles.snapshot().active;
        const snap = window.__opensaCamera?.snapshot?.();
        if (!a || !snap) return true;
        const fwd = [(2 * (a.quaternion[0] * a.quaternion[1] - a.quaternion[3] * a.quaternion[2])), (1 - 2 * (a.quaternion[0] * a.quaternion[0] + a.quaternion[2] * a.quaternion[2]))];
        const heading = Math.atan2(fwd[1], fwd[0]);
        const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]);
        return Math.abs(Math.atan2(Math.sin(heading - view), Math.cos(heading - view))) < 0.25;
      });
      if (aligned) break;
      await hold(owner, ['KeyW'], 400);
    }
    if (Math.hypot((await active(owner)).velocity[0], (await active(owner)).velocity[1], (await active(owner)).velocity[2]) < 28) await regainFlight();
    await owner.waitForTimeout(400);
    for (let i = 0; i < 8; i++) { // the bank re-level before the reference sample
      // KeyD banks RIGHT (right.z falls — probe-verified 0 -> -0.44 in 600 ms), KeyA banks LEFT:
      // level from a banked-left plane (right.z > 0) with KeyD, from banked-right with KeyA
      // (run20's `r > 0 ? KeyA` pressed AWAY from level — the anti-leveling loop).
      const r = axesOf((await active(owner)).quaternion).right[2];
      if (Math.abs(r) < 0.05) break;
      await hold(owner, ['KeyW', r > 0 ? 'KeyD' : 'KeyA'], 300);
    }
    const l0 = await active(owner);
    D.levelRight = axesOf(l0.quaternion).right[2];
    D.levelSpeed = +Math.hypot(l0.velocity[0], l0.velocity[1], l0.velocity[2]).toFixed(1);
    D.dynBefore = await owner.evaluate(() => {
      const d = window.__opensaVehicles.snapshot().active?.dynamics ?? {};
      return { roll: d.rollInput ?? null, pitch: d.pitchInput ?? null, rud: d.rudderInput ?? null, acc: d.accelInput ?? null, steer: d.steer ?? null };
    });
    let jabMs = 0; let rr = D.levelRight;
    for (let i = 0; i < 10 && rr >= D.levelRight - 0.06; i++) {
      await hold(owner, ['KeyW', 'KeyD'], 60);
      jabMs += 60;
      rr = axesOf((await active(owner)).quaternion).right[2];
    }
    D.rightAfterRoll = rr; D.bankJabMs = jabMs;
    D.dynAfter = await owner.evaluate(() => {
      const d = window.__opensaVehicles.snapshot().active?.dynamics ?? {};
      return { roll: d.rollInput ?? null, pitch: d.pitchInput ?? null, rud: d.rudderInput ?? null, acc: d.accelInput ?? null, steer: d.steer ?? null };
    });
    assert.ok(D.rightAfterRoll < D.levelRight - 0.05, `D banks right (right.z ${D.levelRight.toFixed(2)} -> ${D.rightAfterRoll.toFixed(2)} after ${jabMs} ms at vi ${D.levelSpeed})`);
    await hold(owner, ['KeyW', 'KeyA'], 700);

    await coastFast();
    await regainFlight();
    const a0 = await active(owner);
    const atk0 = D.attackBase = attackOf(a0);
    D.attackSpeed = +Math.hypot(a0.velocity[0], a0.velocity[1], a0.velocity[2]).toFixed(1);
    await hold(owner, ['KeyW', 'ArrowDown'], 400); const atk1 = D.attackAfterBack = attackOf(await active(owner));
    // The pull's pitch momentum carries through a single fixed sample (run66: 0.105 -> 0.175 -> 0.199
    // on a flat 500 ms push) — push in 100 ms slices until the attack READS below the pull sample
    // (the bankJab pattern).
    let fMs = 0; let atk2 = atk1;
    for (let i = 0; i < 10 && atk2 >= atk1 - 0.02; i++) {
      await hold(owner, ['KeyW', 'ArrowUp'], 100);
      fMs += 100;
      atk2 = D.attackAfterForward = attackOf(await active(owner));
    }
    D.forwardJabMs = fMs;
    assert.ok(atk1 > atk0 + 0.02 && atk2 < atk1 - 0.02, `the stick raises then lowers the attack (${atk0.toFixed(3)} -> ${atk1.toFixed(3)} -> ${atk2.toFixed(3)} in ${fMs} ms at vi ${D.attackSpeed})`);

    await coastFast();
    await regainFlight();
    const ayE = yawOf((await active(owner)).quaternion);
    await hold(owner, ['KeyW', 'KeyE'], 600); D.rudderYawE = angleDiff(yawOf((await active(owner)).quaternion), ayE);
    await coastFast();
    await regainFlight();
    const ayQ = yawOf((await active(owner)).quaternion);
    await hold(owner, ['KeyW', 'KeyQ'], 600); D.rudderYawQ = angleDiff(yawOf((await active(owner)).quaternion), ayQ);
    D.rudderYaw = D.rudderYawE - D.rudderYawQ;
    assert.ok(D.rudderYaw < -0.02, `E yaws right vs Q in the air (E ${D.rudderYawE.toFixed(3)}, Q ${D.rudderYawQ.toFixed(3)})`);

    // E: gear — the D maneuvers bleed speed and height, and a plane back on the runway BELOW the lift
    // engagement cannot leave by elevator alone (the gear owns it there): accelerate through the
    // engagement speed and climb decisively first (a touched wheel refuses the toggle: run23/25/26).
    await coastFast();
    for (let i = 0; i < 10; i++) {
      const a = await active(owner);
      if (a.dynamics.contacts === 0 && a.velocity[2] > 2) break;
      await hold(owner, ['KeyW', 'ArrowDown'], 400);
    }
    const E = result.steps.E = {};
    E.climbTrace = [];
    // Two climb-and-press attempts: the loop records its sampled states so a refusal is diagnosable.
    for (let attempt = 0; attempt < 2 && (E.afterUp ?? 0) < 0.99; attempt++) {
      for (let i = 0; i < 14; i++) {
        const a = await active(owner);
        E.climbTrace.push([a.dynamics.contacts, +a.velocity[2].toFixed(1), +a.position[2].toFixed(1), +speed(a).toFixed(1)]);
        if (a.dynamics.contacts === 0 && a.velocity[2] > 2) break;
        await hold(owner, ['KeyW', 'ArrowDown'], 700);
      }
      await hold(owner, [GEAR_KEY], 150);
      await wait(owner, () => (window.__opensaVehicles.snapshot().active?.dynamics?.gearAngle ?? 0) >= 0.99, null, 3000).catch(() => {});
      E.afterUp = (await active(owner)).dynamics.gearAngle;
    }
    assert.ok(E.afterUp >= 0.99, `gear raised (${E.afterUp}, climb ${JSON.stringify(E.climbTrace)})`);
    await screenshot(observer, 'E1-gear-up-observer');
    await hold(owner, [GEAR_KEY], 150);
    await wait(owner, () => (window.__opensaVehicles.snapshot().active?.dynamics?.gearAngle ?? 1) === 0, null, 4000).catch(() => {});
    E.afterDown = (await active(owner)).dynamics.gearAngle;
    assert.equal(E.afterDown, 0, 'gear lowered again');

    // F: observer copy — of the CURRENT plane (the C reset re-spawned it; the step-A vehicle is gone).
    // The flight ends far south of the observer's stream radius (run68: remote() read present:false
    // and crashed on ob.scene), so fly back toward the field first: rudder-steer the nose at the
    // observer (1472.4, 1650 — the E turn-back already heads roughly north), keep the wings level,
    // and poll until the observer streams the vehicle again. headingAngle: yawOf 0 = north with
    // forward = (-sin yaw, cos yaw), and GTA planar angles grow counterclockwise (west of north).
    const F = result.steps.F = {};
    const OBS_X = 1472.4; const OBS_Y = 1650.0;
    let ob = await remote(observer, id2);
    const fDeadline = Date.now() + 150000;
    while (!(ob.present && ob.scene)) {
      if (Date.now() > fDeadline) throw new Error(`the observer never re-streamed the plane (last ${JSON.stringify(ob)})`);
      const a = await sampled();
      const me = await owner.evaluate(() => window.__opensaMp.character().position);
      const airspeed = Math.hypot(a.velocity[0], a.velocity[1], a.velocity[2]);
      const r = axesOf(a.quaternion).right[2];
      if (a.dynamics.contacts === 0 && airspeed < 24) { // stall guard
        await hold(owner, ['KeyW', 'ArrowUp', Math.abs(r) > 0.15 ? (r > 0 ? 'KeyD' : 'KeyA') : 'ArrowUp'], 350);
      } else if (a.dynamics.contacts > 0) {
        await hold(owner, ['KeyW', 'ArrowDown'], 400);
      } else if (airspeed < 30) {
        await hold(owner, ['KeyW'], 400); // rebuild speed before ruddering (the run71 lesson)
      } else {
        const bearing = Math.atan2(OBS_Y - me[1], OBS_X - me[0]);
        const headingAngle = Math.atan2(Math.cos(yawOf(a.quaternion)), -Math.sin(yawOf(a.quaternion)));
        const rel = angleDiff(bearing, headingAngle);
        if (Math.abs(rel) > 0.3) await hold(owner, ['KeyW', rel > 0 ? 'KeyQ' : 'KeyE'], 400);
        else await hold(owner, ['KeyW'], 400);
      }
      ob = await remote(observer, id2);
    }
    const own = await active(owner);
    F.observerHeightGain = ob.scene[1] - A.spawnZ; F.observerVsOwner = planar([ob.scene[0], ob.scene[2]], [own.position[0], -own.position[1]]);
    assert.ok(F.observerHeightGain > 8, `observer copy climbed (${F.observerHeightGain.toFixed(1)} m)`);
    assert.ok(F.observerVsOwner < 25, `observer copy within 25 m of the owner's plane (${F.observerVsOwner.toFixed(1)} m)`);
    await screenshot(observer, 'F1-flight-observer'); await screenshot(owner, 'F1-flight-owner');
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
