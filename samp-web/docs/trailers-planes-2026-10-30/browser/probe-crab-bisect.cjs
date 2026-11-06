/** One-client high-speed crab bisect probe (2026-10-31): the take-off skim investigation's browser leg.
 *  /airfield 476, seat, full throttle 30 s, sample 2 Hz. BISECT_MODE is a comma-separated token string set on
 *  window.__PLANE_BISECT__ BEFORE the /airfield spawn (the grip105 mode is read at wheel creation):
 *    yawground   yawStab free-air moment gated on !wheelContact (the pitchStab twin)
 *    yawzero     yawStab = 0 always
 *    grip105     tail-wheel tyre friction 2 -> 10.5 (physics-world creation-time read)
 *    tailflip    tailY sign flip (negative y check)
 *    rollstabzero / liftzero / pitchzero / sideslipzero — single-term zeroings
 *  Run: cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env \
 *        ENGINE_PROOF_OUTPUT_DIR=/tmp/crab-<mode> BISECT_MODE=<mode> \
 *        node docs/trailers-planes-2026-10-30/browser/probe-crab-bisect.cjs */
const path = require('node:path');
const fs = require('node:fs');
const { start, yawOf } = require(path.join(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));

const mode = process.env.BISECT_MODE || 'none';
const h = start(`crabbisect-${mode}`, [
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-crab-bisect.cjs',
  'opensa-main/packages/game/src/vehicle/plane-flight-model.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
]);
const { result, save, oracleLine, command, hold, wait, screenshot } = h;
const speed = (a) => Math.hypot(a.velocity[0], a.velocity[1]);
const pitchOf = (q) => Math.asin(Math.max(-1, Math.min(1, 2 * (q[3] * q[0] + q[1] * q[2]))));
const rollOf = (q) => Math.asin(Math.max(-1, Math.min(1, 2 * (q[3] * q[1] - q[0] * q[2]))));

(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    result.ownerName = 'CrB' + Date.now().toString().slice(-6);
    result.bisectMode = mode;
    await h.boot(owner, result.ownerName);
    await owner.evaluate((mv) => {
      window.__PLANE_BISECT__ = mv;
      const tokens = String(mv).split(',');
      if (tokens.includes('nolift')) window.__PLANE_NOLIFT__ = true;
    }, mode);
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
    result.seated = await owner.evaluate(() => {
      const act = window.__opensaVehicles.snapshot().active;
      const [qx, qy, qz, qw] = act.quaternion;
      const yaw = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
      return { yaw: +yaw.toFixed(4), pos: act.position.map((v) => +v.toFixed(2)), dynamics: act.dynamics };
    });
    const T = result.steps.trace = { samples: [] };
    const rotatePulseMs = Number(process.env.ROTATE_PULSE_MS || 0);
    let rotateAt = Number(process.env.ROTATE_AT || 0);
    // ROTATE_AT < 0: hold ArrowUp (forward stick, the taildragger "hold it down" technique) from the roll
    // start — the plane settles on its mains-only attitude — then rotate (ArrowDown, held) at |ROTATE_AT|.
    const holdDown = rotateAt < 0;
    result.holdDown = holdDown;
    await owner.keyboard.down('KeyW');
    if (holdDown) { rotateAt = -rotateAt; await owner.keyboard.down('ArrowUp'); }
    let rotating = false; let rotateUntil = 0;
    for (let i = 0; i < 75; i += 1) {
      if (rotateAt > 0) {
        const s = await owner.evaluate(() => {
          const act = window.__opensaVehicles.snapshot().active;
          return act ? Math.hypot(act.velocity[0], act.velocity[1]) : 0;
        }).catch(() => 0);
        if (!rotating && s >= rotateAt) {
          if (holdDown) await owner.keyboard.up('ArrowUp');
          await owner.keyboard.down('ArrowDown'); rotating = true; rotateUntil = rotatePulseMs > 0 ? Date.now() + rotatePulseMs : Infinity; result.rotatedAt = s;
        }
        else if (rotating && Date.now() >= rotateUntil) { await owner.keyboard.up('ArrowDown'); rotating = false; rotateAt = 0; result.rotateReleasedAt = s; }
      }
      const a = await owner.evaluate(() => {
        const act = window.__opensaVehicles.snapshot().active;
        if (!act) return null;
        const dyn = act.dynamics ?? {};
        const [qx, qy, qz, qw] = act.quaternion;
        const yaw = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
        const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qx + qy * qz))));
        const roll = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qy - qx * qz))));
        return {
          t: +(performance.now() / 1000).toFixed(2),
          x: +act.position[0].toFixed(2), y: +act.position[1].toFixed(2), z: +act.position[2].toFixed(2),
          yaw: +yaw.toFixed(4), pitch: +pitch.toFixed(3), roll: +roll.toFixed(3),
          spd: +Math.hypot(act.velocity[0], act.velocity[1]).toFixed(2),
          vz: +act.velocity[2].toFixed(2),
          contacts: dyn.contacts ?? null, model: dyn.flightModel ?? null,
        };
      }).catch((e) => ({ error: String(e).slice(0, 120) }));
      T.samples.push(a);
      if (i % 10 === 0) save();
      await owner.waitForTimeout(400);
    }
    await owner.keyboard.up('KeyW');
    await owner.keyboard.up('ArrowDown').catch(() => {});
    save();
    screenshot(owner, 'T1-end');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
  } finally {
    clearTimeout(h.deadline);
    for (const page of [owner]) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    try { await h.browser?.close(); } catch {}
    result.finishedAt = new Date().toISOString(); save();
    try { if (JSON.parse(fs.readFileSync(h.lock, 'utf8')).pid === process.pid) fs.unlinkSync(h.lock); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
