/** Two-client browser gate for DRIVER-INITIATED TRAILER HITCHING (docs/trailers-planes-2026-10-30). PREPARED, NOT RUN when written.
 *
 * REQUIRES the new fixture (derby.amx 4b68ce45... after the parent restarted omp-server) AND the canvas-host trailer wiring (README hunks).
 * Fixture commands: /airfield 0 (teleport to the Las Venturas runway, no vehicle), /trailerfree 403 (Linerunner + artict1 435, UNLINKED,
 * both heading north, cab 6 m east of the player, trailer 16 m south of the cab), /trailercheck <cab id> (server GetVehicleTrailer /
 * IsTrailerAttachedToVehicle: the independent oracle of the driver's 200 TrailerID), /dcdestroy.
 * Real keyboard only: W (walk), Enter (enter/exit), S (reverse the cab), W (drive), `UNHITCH_KEY` (default KeyU, the [JUDGEMENT] unhitch key).
 *   A  oracle: trailerfree prints cabTrailer=0 and `/trailercheck` attached=0; both clients stream model 403 and model 435 rows;
 *      the observer's trailer copy is at rest (planar travel < 0.3 m over 2 s); the owner is seated as driver of the 'linerun' twin.
 *   B  hitch: reversing in short bursts, the bar-to-hitch planar distance (measured from the DFF dummies misc_a (0,-2.882,-0.185) and
 *      hookup (0,6.139,-0.096), both GTA frames) falls below 0.4 m and `/trailercheck` reports attached=1 trailer=<the 435 id>
 *      WITHOUT any server script attach (cabTrailer was 0). If the minimum distance never gets below 0.6 m the run FAILS and the proof records
 *      `minHitchGap` (a physical cab-vs-trailer collider block is the leading suspect, see README risks).
 *   C  towing: W for 3 s -> the cab travels > 6 m, the owner's trailer travels with it (cab-origin to trailer-origin distance within 1.0 m of
 *      its value at link time, measured: rigid link), the OBSERVER's trailer copy travels > 5 m and ends within 4 m of the owner's trailer
 *      (ground plane = scene axes 0 and 2), and `/trailercheck` still reports attached=1.
 *   D  unhitch: stop (S), press the unhitch key -> `/trailercheck` attached=0 within 10 s, then W 3 s moves the cab > 5 m while the trailer
 *      moves < 1 m (owner view) and the observer's copy < 1 m.
 *   E  zero page errors, no /unavailable|failed to load|not implemented/ warnings (httpErrors recorded, favicon 404 ignored), source hashes unchanged.
 * Run (exclusive lock, fresh output dir; the parent only; app 5173 / assets 3001 / bridge 8765 / omp-server restarted on the new AMX; `--mute-audio` is set):
 *   cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/trailer-gate \
 *     node docs/trailers-planes-2026-10-30/browser/verify-trailer-browser.cjs */
const { start, planar, axesOf, BAD_CONSOLE, assert } = require('./gate-common.cjs');
const UNHITCH_KEY = process.env.UNHITCH_KEY || 'KeyU';
const BAR = [0, -2.882, -0.185]; // Linerunner misc_a (evidence/hitch-and-runway.txt)
const HOOK = [0, 6.139, -0.096]; // artict1 hookup
const at = (origin, axes, l) => [0, 1, 2].map((i) => origin[i] + l[0] * axes.right[i] + l[1] * axes.forward[i] + l[2] * axes.up[i]);
const h = start('trailer-gate', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/vehicle/trailer-hitch.ts',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
  'samp-web/docs/trailers-planes-2026-10-30/browser/verify-trailer-browser.cjs',
  'samp-web/docs/trailers-planes-2026-10-30/browser/gate-common.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
]);
const { result, save, oracleLine, command, screenshot, hold, wait, active, remote } = h;
(async () => {
  let owner, observer;
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-6);
    result.ownerName = 'TrlO' + suffix; result.observerName = 'TrlV' + suffix;
    await h.boot(owner, result.ownerName); await h.boot(observer, result.observerName);
    result.ownerId = await owner.evaluate(() => window.__opensaMp.mp.localPlayerId());
    const check = async (cab) => {
      await command(owner, '/trailercheck ' + cab);
      const m = await oracleLine(new RegExp(`\\[rpc\\] trailercheck ${result.ownerName} cab=${cab} trailer=(\\d+) attached=(\\d)`), '/trailercheck');
      return { trailer: +m[1], attached: +m[2] };
    };

    // A: fixture + baseline
    const A = result.steps.A = {};
    await command(observer, '/airfield 0'); await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.observerName} vehicle=\\d+ model=0 `), 'observer /airfield 0');
    await command(owner, '/airfield 0'); await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=\\d+ model=0 `), 'owner /airfield 0');
    await wait(owner, () => window.__opensaMp.character().grounded); await wait(observer, () => window.__opensaMp.character().grounded);
    await command(owner, '/trailerfree 403');
    const m = await oracleLine(new RegExp(`\\[rpc\\] trailerfree ${result.ownerName} cab=(\\d+) model=403 trailer=(\\d+) model=435 at \\S+ \\S+ \\S+ cabTrailer=(\\d+)`), '/trailerfree');
    const cab = A.cab = +m[1]; const trailer = A.trailer = +m[2]; save();
    assert.equal(+m[3], 0, 'server created the pair UNLINKED');
    for (const page of [owner, observer]) {
      await wait(page, ([c, t]) => window.__opensaMp.mp.vehiclesOf().get(c)?.ModelID === 403 && window.__opensaMp.mp.vehiclesOf().get(t)?.ModelID === 435
        && !!window.__opensaObjects.vehicleRootOf(c) && !!window.__opensaObjects.vehicleRootOf(t), [cab, trailer], 90000);
    }
    assert.deepEqual(await check(cab), { trailer: 0, attached: 0 }, 'server baseline: not attached'); 
    const t0 = (await remote(observer, trailer)).scene; await observer.waitForTimeout(2000);
    assert.ok(planar([t0[0], t0[2]], [(await remote(observer, trailer)).scene[0], (await remote(observer, trailer)).scene[2]]) < 0.3, 'loose trailer at rest');
    await screenshot(observer, 'A1-pair-observer');
    for (let i = 0; i < 12; i++) {
      const gap = planar((await remote(owner, cab)).gta, await owner.evaluate(() => window.__opensaMp.character().position));
      if (gap < 3) break;
      await hold(owner, ['KeyW'], 350);
    }
    await hold(owner, ['Enter'], 120);
    await wait(owner, () => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null, null, 45000);
    const seated = A.seated = await active(owner);
    assert.equal(seated.passenger, false, 'owner is the driver'); assert.equal(seated.kind, 'car'); assert.equal(seated.model, 'linerun');
    await screenshot(owner, 'A2-cab-seated');

    // B: reverse into the trailer in short bursts
    const B = result.steps.B = { gaps: [] };
    const measure = async () => {
      const a = await active(owner); const t = await remote(owner, trailer);
      const bar = at(a.position, axesOf(a.quaternion), BAR); const hook = at(t.gta, t, HOOK);
      return { gap: planar(bar, hook), dz: Math.abs(bar[2] - hook[2]) };
    };
    B.start = await measure(); let min = B.start.gap; let hitched = null;
    for (let i = 0; i < 60 && hitched === null; i++) {
      const { gap } = await measure(); B.gaps.push(+gap.toFixed(2)); min = Math.min(min, gap);
      if (gap < 0.6) { await owner.waitForTimeout(1200); const s = await check(cab); if (s.attached === 1) { hitched = s; break; } }
      await hold(owner, ['KeyS'], gap > 3 ? 500 : gap > 1.2 ? 220 : 90);
      await owner.waitForTimeout(350);
    }
    B.minHitchGap = min; save();
    assert.ok(min < 0.6, `the tow bar reached the hitch (min planar gap ${min.toFixed(2)} m; > 0.6 = physically blocked or mis-driven)`);
    if (hitched === null) hitched = await check(cab);
    assert.equal(hitched.attached, 1, 'server: trailer attached by the driver client (200 TrailerID)'); assert.equal(hitched.trailer, trailer);
    B.hitched = hitched; await screenshot(owner, 'B1-hitched-owner'); await screenshot(observer, 'B1-hitched-observer');

    // C: tow
    const C = result.steps.C = {};
    const a0 = await active(owner); const tr0 = (await remote(owner, trailer)).gta; const ob0 = (await remote(observer, trailer)).gta;
    const d0 = planar(a0.position, tr0); C.linkOriginDistance = d0;
    await hold(owner, ['KeyW'], 3000);
    const a1 = await active(owner); const tr1 = (await remote(owner, trailer)).gta; const ob1 = (await remote(observer, trailer)).gta;
    C.cabTravel = planar(a1.position, a0.position); C.trailerTravelOwner = planar(tr1, tr0); C.trailerTravelObserver = planar(ob1, ob0);
    C.originDistanceAfter = planar(a1.position, tr1); C.observerVsOwnerTrailer = planar(ob1, tr1);
    assert.ok(C.cabTravel > 6, `cab travelled ${C.cabTravel} m`);
    assert.ok(Math.abs(C.originDistanceAfter - d0) < 1.0, `rigid link: origin distance ${d0.toFixed(2)} -> ${C.originDistanceAfter.toFixed(2)}`);
    assert.ok(C.trailerTravelOwner > 5, `owner's trailer followed (${C.trailerTravelOwner} m)`);
    assert.ok(C.trailerTravelObserver > 5, `observer's trailer copy followed (${C.trailerTravelObserver} m)`);
    assert.ok(C.observerVsOwnerTrailer < 4, `observer's trailer within 4 m of the owner's (${C.observerVsOwnerTrailer})`);
    assert.equal((await check(cab)).attached, 1, 'still attached while towing');
    await screenshot(owner, 'C1-towing-owner'); await screenshot(observer, 'C1-towing-observer');

    // D: unhitch
    const D = result.steps.D = {};
    await hold(owner, ['KeyS'], 1500); await owner.waitForTimeout(800);
    await hold(owner, [UNHITCH_KEY], 150);
    let detached = false;
    for (let i = 0; i < 10 && !detached; i++) { await owner.waitForTimeout(1000); detached = (await check(cab)).attached === 0; }
    assert.ok(detached, 'server: trailer detached after the unhitch key');
    const b0 = await active(owner); const u0 = (await remote(owner, trailer)).gta; const uo0 = (await remote(observer, trailer)).gta;
    await hold(owner, ['KeyW'], 3000);
    const b1 = await active(owner); const u1 = (await remote(owner, trailer)).gta; const uo1 = (await remote(observer, trailer)).gta;
    D.cabTravel = planar(b1.position, b0.position); D.trailerTravelOwner = planar(u1, u0); D.trailerTravelObserver = planar(uo1, uo0);
    assert.ok(D.cabTravel > 5, `cab drove away (${D.cabTravel} m)`);
    assert.ok(D.trailerTravelOwner < 1 && D.trailerTravelObserver < 1, `trailer stayed (${D.trailerTravelOwner}, ${D.trailerTravelObserver})`);
    await screenshot(observer, 'D1-unhitched-observer');
    await hold(owner, ['Enter'], 120); await wait(owner, () => !window.__opensaMp.enterState().seated, null, 20000);
    await command(owner, '/dcdestroy');
    const bad = result.console.filter((c) => BAD_CONSOLE.test(c.text));
    assert.equal(bad.length, 0, `no asset/driving warnings (${JSON.stringify(bad)})`);
    assert.equal(result.errors.length, 0, 'no page error');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of [owner, observer]) { if (page) { try { await screenshot(page, 'failure-' + (page === owner ? 'owner' : 'observer')); } catch {} } }
  } finally { await h.finish([owner, observer]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
