/** One-client walking probe of the /airfield strip: teleport, walk W (sprint Shift) up the centreline,
 *  sample the ped position at 4 Hz; where forward progress stops for >2 s = a wall. Also dumps the nearby
 *  server-object roots at the stop point. Evidence only — no assertions.
 * Run: cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/strip-probe \
 *        node docs/trailers-planes-2026-10-30/browser/probe-strip-walls.cjs */
const path = require('node:path');
const fs = require('node:fs');
const { start } = require(path.join(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));

const h = start('strip-probe', [
  'samp-web/docs/trailers-planes-2026-10-30/browser/probe-strip-walls.cjs',
]);
const { result, save, oracleLine, command, wait } = h;

(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    result.ownerName = 'PrbO' + Date.now().toString().slice(-6);
    await h.boot(owner, result.ownerName);
    await command(owner, '/airfield 0');
    await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=\\d+ model=0 `), '/airfield 0');
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);

    const P = result.steps.walk = { samples: [] };
    // Face +Y (north): yaw 0 in SA faces north; the ped spawn faces 270 (west) — press W and steer with the
    // camera default; simplest robust walk: hold W + Shift and SAMPLE regardless of small drift (x drift shows too).
    await owner.keyboard.down('KeyW');
    await owner.keyboard.down('ShiftLeft');
    for (let i = 0; i < 160; i += 1) {
      const s = await owner.evaluate(() => {
        const me = window.__opensaMp.character();
        const objs = (window.__opensaObjects?.snapshot?.() ?? null);
        return { p: me.position, grounded: me.grounded };
      }).catch((e) => ({ err: String(e).slice(0, 80) }));
      P.samples.push({ i, ...s });
      if (i % 20 === 0) save();
      await owner.waitForTimeout(250);
    }
    await owner.keyboard.up('KeyW');
    await owner.keyboard.up('ShiftLeft');
    // Where did progress stop? y monotonic rise then flat for >=8 samples = wall.
    const ys = P.samples.filter((s) => s.p).map((s) => s.p[1]);
    let stopAt = null;
    for (let i = 8; i < ys.length; i += 1) {
      if (Math.max(...ys.slice(i - 8, i)) - Math.min(...ys.slice(i - 8, i)) < 0.35) { stopAt = { index: i, y: ys[i - 1], x: P.samples[i - 1].p[0] }; break; }
    }
    P.stopAt = stopAt;
    if (stopAt) {
      // Walk back west a bit and try again past the suspected wall with a small x offset (±6 m): is it a thin gate?
      await owner.keyboard.down('KeyA'); await owner.waitForTimeout(1200); await owner.keyboard.up('KeyA');
      const P2 = result.steps.bypass = { samples: [] };
      await owner.keyboard.down('KeyW'); await owner.keyboard.down('ShiftLeft');
      for (let i = 0; i < 60; i += 1) {
        const s = await owner.evaluate(() => ({ p: window.__opensaMp.character().position })).catch(() => ({}));
        P2.samples.push({ i, ...s });
        await owner.waitForTimeout(250);
      }
      await owner.keyboard.up('KeyW'); await owner.keyboard.up('ShiftLeft');
      P2.ys = P2.samples.filter((s) => s.p).map((s) => s.p[1]);
    }
    save();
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
