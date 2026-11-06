/** Focused probe: what state is the owner's ped in after exiting the ROLLING plane and the /airfield
 * teleport — can it walk? (docs/trailers-planes-2026-10-30; run49's reset showed gap frozen at 5.0
 * with KeyW held). Sample character/falling/enterState/crouching + position deltas per W tap.
 * Run: cd samp-web && ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-probe-exit node docs/.../probe-exit-state.cjs */
const { start, planar, assert } = require('./gate-common.cjs');
const MODEL = Number(process.env.PLANE_MODEL || 476);
const h = start('plane-probe-exit', ['samp-web/docs/trailers-planes-2026-10-30/browser/probe-exit-state.cjs']);
const { save, oracleLine, command, screenshot, hold, wait, active, remote } = h;
(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    const name = 'PrbE' + Date.now().toString().slice(-6);
    await h.boot(owner, name);
    await command(owner, '/airfield ' + MODEL);
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${name} vehicle=(\\d+) model=${MODEL}`), 'spawn');
    const id = +m[1];
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 90000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1000);
    for (let i = 0; i < 14; i++) {
      const gap = planar((await remote(owner, id)).gta, await owner.evaluate(() => window.__opensaMp.character().position));
      if (gap < 3) break;
      await hold(owner, ['KeyW'], 350);
    }
    await hold(owner, ['Enter'], 120);
    await wait(owner, () => window.__opensaMp.enterState().seated, null, 60000);
    const before = await owner.evaluate(() => ({ pos: window.__opensaMp.character().position, state: window.__opensaMp.enterState() }));
    console.log('SEEDED at', JSON.stringify(before.pos));
    // Roll ~3 s (≈25 m/s), then exit mid-motion exactly like the gate.
    await hold(owner, ['KeyW'], 3000);
    const rolling = await active(owner);
    console.log('ROLLING', JSON.stringify([+rolling.position[1].toFixed(1), +Math.hypot(rolling.velocity[0], rolling.velocity[1]).toFixed(1)]));
    const exitSamples = [];
    await hold(owner, ['Enter'], 120);
    for (let i = 0; i < 10; i++) {
      await owner.waitForTimeout(1000);
      const s = await owner.evaluate(() => ({
        pos: window.__opensaMp.character().position.map((v) => +v.toFixed(1)),
        vel: window.__opensaMp.character().velocity.map((v) => +v.toFixed(1)),
        grounded: window.__opensaMp.character().grounded,
        enter: window.__opensaMp.enterState(),
        falling: window.__opensaMp.falling ? window.__opensaMp.falling() : null,
        crouch: window.__opensaMp.crouching ? window.__opensaMp.crouching() : null,
      }));
      exitSamples.push({ t: i, ...s });
    }
    h.result.exitTrace = exitSamples;
    console.log('EXIT TRACE', JSON.stringify(exitSamples, null, 1));
    // The teleport (the reset /airfield), then walkability sampling.
    await command(owner, '/airfield ' + MODEL);
    const m2 = await oracleLine(new RegExp(`\\[rpc\\] airfield ${name} vehicle=(\\d+) model=${MODEL} `), 'reset');
    const id2 = +m2[1];
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id2, 120000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    const walkSamples = [];
    for (let i = 0; i < 12; i++) {
      const before0 = await owner.evaluate(() => window.__opensaMp.character().position);
      await hold(owner, ['KeyW'], 400);
      const after = await owner.evaluate(() => ({
        pos: window.__opensaMp.character().position,
        vel: window.__opensaMp.character().velocity.map((v) => +v.toFixed(1)),
        grounded: window.__opensaMp.character().grounded,
        enter: window.__opensaMp.enterState(),
        falling: window.__opensaMp.falling ? window.__opensaMp.falling() : null,
      }));
      const cam = await owner.evaluate(() => {
        const s = window.__opensaCamera.snapshot();
        return { pos: s.position.map((v) => +v.toFixed(1)), target: s.target.map((v) => +v.toFixed(1)) };
      });
      const moved = Math.hypot(after.pos[0] - before0[0], after.pos[1] - before0[1]);
      walkSamples.push({ i, moved: +moved.toFixed(2), pos: after.pos.map((v) => +v.toFixed(1)), vel: after.vel, grounded: after.grounded, enter: after.enter, falling: after.falling, cam });
      console.log('WALK', JSON.stringify(walkSamples[walkSamples.length - 1]));
    }
    h.result.walkTrace = walkSamples;
    await screenshot(owner, 'probe-end');
    save();
    console.log('PROBE-DONE');
  } catch (error) {
    h.result.failure = error.stack || String(error); process.exitCode = 1; console.error(h.result.failure);
    if (owner) { try { await screenshot(owner, 'probe-failure'); } catch {} }
  } finally { await h.finish([owner]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
