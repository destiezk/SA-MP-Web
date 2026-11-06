/** One-client roll bisect probe (2026-10-31): the divergent-yaw investigation's browser leg.
 *  /airfield 476, seat, set window.__PLANE_BISECT__ = BISECT_MODE, full throttle, sample 2 Hz x 25 s.
 *  Run: cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env \
 *        ENGINE_PROOF_OUTPUT_DIR=/tmp/roll-bisect-<mode> BISECT_MODE=<mode> \
 *        node docs/trailers-planes-2026-10-30/browser/probe-roll-bisect.cjs */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { start, yawOf } = require(path.join(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));

const mode = process.env.BISECT_MODE || 'none';
const h = start(`rollbisect-${mode}`, [
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-roll-bisect.cjs',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
]);
const { result, save, oracleLine, command, hold, wait, screenshot } = h;
const speed = (a) => Math.hypot(a.velocity[0], a.velocity[1]);

(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    result.ownerName = 'RlB' + Date.now().toString().slice(-6);
    result.bisectMode = mode;
    await h.boot(owner, result.ownerName);
    await command(owner, '/airfield 476');
    const m = await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=(\\d+) model=476 at (\\S+) (\\S+) (\\S+) heading=0`), '/airfield');
    const id = +m[1];
    await wait(owner, (v) => !!window.__opensaObjects.vehicleRootOf(v), id, 120000);
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);
    for (let i = 0; i < 14; i++) {
      const gap = await owner.evaluate((vid) => {
        const me = window.__opensaMp.character().position; const v = window.__opensaMp.mp.vehiclesOf().get(vid);
        return v && v.Position ? Math.hypot(v.Position.x - me[0], v.Position.y - me[1]) : 999; }, id);
      if (gap < 3) break;
      await hold(owner, ['KeyW'], 350);
    }
    await hold(owner, ['Enter'], 120);
    const seatDeadline = Date.now() + 60000;
    while (!(await owner.evaluate(() => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null))) {
      if (Date.now() > seatDeadline) throw new Error('never seated');
      await hold(owner, ['KeyW'], 350);
      await hold(owner, ['Enter'], 120);
      await owner.waitForTimeout(800);
    }
    await owner.waitForTimeout(2000);
    await owner.evaluate((mv) => { window.__PLANE_BISECT__ = mv; }, mode);
    // Reproduce the gate's step-B rudder jabs (the lateral state they leave behind).
    if (process.env.PROBE_JABS === '1') {
      await hold(owner, ['KeyW'], 3000);
      await hold(owner, ['KeyW', 'KeyE'], 1000);
      await hold(owner, ['KeyW', 'KeyQ'], 1000);
      result.afterJabs = await owner.evaluate(() => {
        const act = window.__opensaVehicles.snapshot().active;
        const [qx, qy, qz, qw] = act.quaternion;
        const yaw = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
        return { yaw: +yaw.toFixed(4), v: act.velocity.map((v) => +v.toFixed(2)) };
      });
    }
    result.seated = await owner.evaluate(() => {
      const act = window.__opensaVehicles.snapshot().active;
      const [qx, qy, qz, qw] = act.quaternion;
      const yaw = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
      return { yaw: +yaw.toFixed(4), pos: act.position.map((v) => +v.toFixed(2)), dynamics: act.dynamics };
    });
    const T = result.steps.trace = { samples: [] };
    await owner.keyboard.down('KeyW');
    for (let i = 0; i < 50; i += 1) {
      const a = await owner.evaluate(() => {
        const act = window.__opensaVehicles.snapshot().active;
        if (!act) return null;
        const dyn = act.dynamics ?? {};
        const [qx, qy, qz, qw] = act.quaternion;
        const yaw = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
        const pitch = Math.asin(2 * (qw * qx + qy * qz));
        const roll = Math.asin(2 * (qw * qy - qx * qz));
        const wheels = window.__opensaObjects ? (() => {
          try {
            const c = window.__opensaMp.mp.vehiclesOf().size ? null : null;
            return c;
          } catch { return null; }
        })() : null;
        return {
          t: (performance.now() / 1000).toFixed(2),
          x: +act.position[0].toFixed(2), y: +act.position[1].toFixed(2), z: +act.position[2].toFixed(2),
          yaw: +yaw.toFixed(4), pitch: +pitch.toFixed(3), roll: +roll.toFixed(3),
          spd: +Math.hypot(act.velocity[0], act.velocity[1]).toFixed(2),
          vz: +act.velocity[2].toFixed(2),
          contacts: dyn.contacts ?? null, steer: dyn.steer ?? null, model: dyn.flightModel ?? null,
        };
      }).catch((e) => ({ error: String(e).slice(0, 120) }));
      T.samples.push(a);
      if (i % 10 === 0) save();
      await owner.waitForTimeout(400);
    }
    await owner.keyboard.up('KeyW');
    save();
    screenshot(owner, 'T1-end');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
  } finally {
    clearTimeout(h.deadline);
    for (const page of [owner]) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await h.browser?.close();
    result.finishedAt = new Date().toISOString(); save();
    try { if (JSON.parse(fs.readFileSync(h.lock, 'utf8')).pid === process.pid) fs.unlinkSync(h.lock); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
