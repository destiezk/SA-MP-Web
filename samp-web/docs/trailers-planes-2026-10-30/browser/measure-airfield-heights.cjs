/** Airfield height measurement probe (2026-10-30): pin the true COL ground references for the fixture spawn-height
 *  amendment. Measures, at the LV airfield: the settled player origin z, the /trailerfree spawn z (the kinematic
 *  trailer copy never moves), the settled cab twin origin z (after entering and waiting), and the plane twin's rest z.
 *  Measurement only — records numbers, asserts almost nothing. One browser client.
 * Run: cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/heights-probe \
 *        node docs/trailers-planes-2026-10-30/browser/measure-airfield-heights.cjs */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { start } = require(path.join(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));

const h = start('heights-probe', [
  'samp-web/docs/trailers-planes-2026-10-30/browser/measure-airfield-heights.cjs',
  'omp-server/gamemodes/derby.pwn',
]);
const { result, save, oracleLine, command, hold, wait } = h;
const z = (page) => page.evaluate(() => window.__opensaMp.character().position[2]);
const remotePose = (page, id) => page.evaluate((vid) => {
  const v = window.__opensaMp.mp.vehiclesOf().get(vid);
  return v ? { z: v.Position?.z ?? null, x: v.Position?.x ?? null, y: v.Position?.y ?? null, model: v.ModelID } : null;
}, id);

(async () => {
  let owner;
  try {
    ({ owner } = await h.launch());
    result.ownerName = 'HgtO' + Date.now().toString().slice(-6);
    await h.boot(owner, result.ownerName);
    const M = result.steps.M = {};

    // The airfield teleport: sample the player z until it stops changing (the settle).
    await command(owner, '/airfield 0');
    await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=\\d+ model=0 `), '/airfield 0');
    await wait(owner, () => window.__opensaMp.character().grounded);
    await owner.waitForTimeout(1500);
    M.playerSamples = [];
    for (let i = 0; i < 6; i += 1) { M.playerSamples.push(await z(owner)); await owner.waitForTimeout(500); }
    M.playerRestZ = M.playerSamples[M.playerSamples.length - 1];
    save();

    // The trailer pair: the spawn z from the oracle line, the kinematic copy's live z, the settled cab twin z.
    await command(owner, '/trailerfree 403');
    const m = await oracleLine(new RegExp(`\\[rpc\\] trailerfree ${result.ownerName} cab=(\\d+) model=403 trailer=(\\d+) model=435 at (\\S+) (\\S+) (\\S+) cabTrailer=\\d`), '/trailerfree');
    const cab = +m[1];
    M.trailerSpawnZ = +m[5];
    M.playerZAtTrailerSpawn = await z(owner);
    M.trailerCopy = await remotePose(owner, +m[2]);
    await owner.waitForTimeout(500);
    for (let i = 0; i < 10; i += 1) { const gap = await owner.evaluate((vid) => {
      const me = window.__opensaMp.character().position; const v = window.__opensaMp.mp.vehiclesOf().get(vid);
      return v && v.Position ? Math.hypot(v.Position.x - me[0], v.Position.y - me[1]) : 999; }, cab);
      if (gap < 3.2) break; await hold(owner, ['KeyW'], 350);
    }
    await hold(owner, ['Enter'], 120);
    await wait(owner, () => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null, null, 45000);
    await owner.waitForTimeout(3000);
    M.cabRestSamples = await owner.evaluate(() => window.__opensaVehicles.snapshot().active?.position ?? null);
    M.cabRestZ = M.cabRestSamples ? M.cabRestSamples[2] : null;
    M.cabGroundedWheels = await owner.evaluate(() => window.__opensaVehicles.snapshot().active?.groundedWheels ?? null);
    save();

    // The plane: spawn by the fixture formula, drop, settle, read the twin's rest z.
    await hold(owner, ['Enter'], 120);
    await wait(owner, () => !window.__opensaMp.enterState().seated, null, 20000);
    await command(owner, '/airfield 476');
    await oracleLine(new RegExp(`\\[rpc\\] airfield ${result.ownerName} vehicle=\\d+ model=476 `), '/airfield 476');
    const planeId = await owner.evaluate(() => [...window.__opensaMp.mp.vehiclesOf().entries()].find(([, v]) => v.ModelID === 476)?.[0] ?? null);
    await owner.waitForTimeout(500);
    for (let i = 0; i < 10; i += 1) { const gap = await owner.evaluate((vid) => {
      const me = window.__opensaMp.character().position; const v = window.__opensaMp.mp.vehiclesOf().get(vid);
      return v && v.Position ? Math.hypot(v.Position.x - me[0], v.Position.y - me[1]) : 999; }, planeId);
      if (gap < 4) break; await hold(owner, ['KeyW'], 350);
    }
    await hold(owner, ['Enter'], 120);
    await wait(owner, () => window.__opensaMp.enterState().seated && window.__opensaVehicles.snapshot().active !== null, null, 45000);
    await owner.waitForTimeout(3000);
    const plane = await owner.evaluate(() => {
      const a = window.__opensaVehicles.snapshot().active;
      return a ? { position: a.position, groundedWheels: a.groundedWheels, kind: a.kind } : null;
    });
    M.plane = plane;
    save();
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
  } finally {
    clearTimeout(h.deadline);
    for (const page of [owner]) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await h.browser?.close();
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.finishedAt = new Date().toISOString(); save();
    try { if (JSON.parse(fs.readFileSync(h.lock, 'utf8')).pid === process.pid) fs.unlinkSync(h.lock); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
