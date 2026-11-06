/** One-client roll-trace probe: /airfield 476, enter, full throttle, sample x/y/yaw/speed/contacts at 2 Hz for 30 s.
 *  Answers: does the plane yaw off the centreline (client defect vs native straight roll) and what does it hit.
 * Run: cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/roll-trace \
 *        node docs/trailers-planes-2026-10-30/browser/probe-roll-trace.cjs */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { start, yawOf, axesOf } = require(path.join(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));

const h = start('roll-trace', [
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-roll-trace.cjs',
]);
const { result, save, oracleLine, command, hold, wait, screenshot } = h;
const speed = (a) => Math.hypot(a.velocity[0], a.velocity[1]);

(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    result.ownerName = 'RllO' + Date.now().toString().slice(-6);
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
    const T = result.steps.trace = { samples: [] };
    await owner.keyboard.down('KeyW');
    for (let i = 0; i < 70; i += 1) {
      const a = await owner.evaluate(() => {
        const act = window.__opensaVehicles.snapshot().active;
        if (!act) return null;
        const dyn = act.dynamics ?? {};
        return {
          x: +act.position[0].toFixed(2), y: +act.position[1].toFixed(2), z: +act.position[2].toFixed(2),
          yaw: +yawOf(act.quaternion).toFixed(4), spd: +Math.hypot(act.velocity[0], act.velocity[1]).toFixed(2),
          vx: +act.velocity[0].toFixed(2), vy: +act.velocity[1].toFixed(2),
          contacts: dyn.contacts ?? null, steer: dyn.steer ?? null,
        };
      }).catch(() => null);
      T.samples.push(a);
      if (i % 10 === 0) save();
      if (a && (a.contacts === 0 || a.spd < 2)) { await owner.keyboard.up('KeyW'); await owner.waitForTimeout(400); await owner.keyboard.down('KeyW'); }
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
