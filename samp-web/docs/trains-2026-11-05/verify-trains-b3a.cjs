/**
 * Phase B3a train gate (wave 3 camera / plates / wheels / exit), 2026-11-05. Fixture v6 as is (/trainsetup, /trainwatch), muted headless Brave,
 * services and lock owned by the coordinator. Based on verify-trains-browser.cjs (unchanged).
 *   TRAINS_PHASE=visual (default)  driver on the station: entry + moving frames, camera outside the hull, brake, exit at rest
 *   TRAINS_PHASE=pitch             entry, mouse-look to the highest and lowest camera pitch (camera must stay outside the hull), exit
 *   TRAINS_PHASE=derail            driver holds W until the native derail rule fires, then exits (camera/ped checks)
 *   TRAINS_PHASE=car               regression: ordinary derby car, short drive and exit
 *   TRAIN_MODEL=537|538|449 (visual/derail)
 * ENGINE_PROOF_OUTPUT_DIR must be a NONEXISTENT directory.
 */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..'); const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const model = Number(process.env.TRAIN_MODEL || 537); assert.ok([537, 538, 449].includes(model), 'unsupported locomotive');
const phase = process.env.TRAINS_PHASE || 'visual'; assert.ok(['visual', 'pitch', 'derail', 'car'].includes(phase), 'TRAINS_PHASE');
const out = process.env.ENGINE_PROOF_OUTPUT_DIR; assert.ok(out && !fs.existsSync(out), 'fresh output required');
for (const f of ['/tmp/samp-overnight.lock', '/tmp/verify-public-run.lock']) assert.ok(!fs.existsSync(f), `${f} exists`);
fs.mkdirSync(out, { recursive: true }); const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'trains-b3a-' + phase, output: out }), { flag: 'wx' });
const hashes = () => { const a = []; const visit = (d) => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { const n = path.join(d, e.name); if (e.isDirectory()) visit(n); else if (e.isFile()) a.push(n); } }; for (const d of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(d); a.push('omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json'); return Object.fromEntries(a.sort().map((n) => [n, createHash('sha256').update(fs.readFileSync(path.join(root, n))).digest('hex')])); };
// COL half length (m) per model: trainFollowClearance = max|y| + 2 (train-camera.ts) -> 537 11.2, 538 10.3, tram 6.4.
const HALF_Y = { 537: 9.2, 538: 8.3, 449: 4.4 }[model]; const HALF_X = 1.7;
const proof = { startedAt: new Date().toISOString(), phase, model, halfY: HALF_Y, before: hashes(), errors: [], screenshots: [], phases: [], completed: false };
const save = () => fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(proof, null, 2));
let browser, contexts = [], pages = [];
const shot = async (page, name) => { await page.screenshot({ path: path.join(out, name + '.png') }); proof.screenshots.push(name); save(); };
const sleep = (page, ms) => page.waitForTimeout(ms);
const axesOf = (q) => { const [x, y, z, w] = q; return { right: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)], forward: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], up: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)] }; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const localOf = (p, pose) => { const r = sub(p, pose.position); return { x: dot(r, pose.axes.right), y: dot(r, pose.axes.forward), z: dot(r, pose.axes.up) }; };
const insideHull = (l) => Math.abs(l.x) < HALF_X && Math.abs(l.y) < HALF_Y && l.z > -2.5 && l.z < 2.3;
const boot = async (page, nick) => {
  page.on('pageerror', (e) => proof.errors.push({ nick, message: e.message }));
  page.on('response', (r) => { if (r.status() >= 400) (proof.responses ??= []).push({ nick, url: r.url(), status: r.status() }); });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) (proof.console ??= []).push({ nick, type: m.type(), text: m.text().slice(0, 200) }); });
  await page.goto('http://localhost:5173'); await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click();
  const ok = page.getByRole('button', { name: 'OK', exact: true }); if (await ok.isVisible().catch(() => false)) await ok.click();
  await page.waitForFunction(() => !!window.__opensaMp?.trainPlacement && !!window.__opensaCamera, null, { timeout: 180000 });
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(nick);
  await page.getByRole('button', { name: 'Connect', exact: true }).first().click(); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'SPAWN', exact: true }).click();
  await page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout: 60000 });
  // The derby spawn seats the player (PutPlayerInVehicle) only when the client streams the car in time; run 1 never got seated (harness race).
  // The train phases do not need the car (/trainsetup removes the player from it); the car phase asserts it itself.
  await page.waitForFunction(() => window.__opensaMp.enterState().seated, null, { timeout: 30000 }).then(() => { (proof.bootSeated ??= {})[nick] = true; }, () => { (proof.bootSeated ??= {})[nick] = false; });
  save();
};
const command = async (page, value) => { await page.bringToFront(); const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(value); await input.press('Enter'); };
const hold = async (page, key, ms) => { await page.bringToFront(); await page.keyboard.down(key); await sleep(page, ms); await page.keyboard.up(key); await sleep(page, 150); };
const cam = (page) => page.evaluate(() => { const s = window.__opensaCamera.snapshot(); return { position: s.position, target: s.target, requestedDistance: s.requestedDistance, lastQuery: s.lastQuery ? { hit: s.lastQuery.hit, maxDistance: s.lastQuery.maxDistance } : null, script: s.script }; });
const me = (page) => page.evaluate(() => ({ position: window.__opensaMp.character().position, enter: window.__opensaMp.enterState() }));
const twinPose = (page) => page.evaluate(() => { const a = window.__opensaVehicles.snapshot().active; return a && { position: a.position, quaternion: a.quaternion, model: a.model }; }).then((a) => a && { position: a.position, axes: axesOf(a.quaternion), model: a.model });
const copyPose = (page, id) => page.evaluate((vehicleId) => { const w = window.__opensaObjects.vehicleRootOf(vehicleId); if (!w) return null; w.updateWorldMatrix(true, true); const e = w.matrixWorld.elements; return { position: [e[12], -e[14], e[13]], right: [e[0], -e[2], e[1]], forward: [e[4], -e[6], e[5]], up: [e[8], -e[10], e[9]] }; }, id).then((p) => p && { position: p.position, axes: { right: p.right, forward: p.forward, up: p.up } });
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=TabFreezing'] });
    proof.powerAssertionsAtLaunch = execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }); save();
    const nPages = phase === 'car' ? 1 : 2;
    contexts = await Promise.all(Array.from({ length: nPages }, () => browser.newContext({ viewport: { width: 1280, height: 800 } }))); pages = await Promise.all(contexts.map((c) => c.newPage()));
    const [driver, observer] = pages; const suffix = String(Date.now()).slice(-5);

    if (phase === 'car') {
      // Regression: ordinary car. The derby spawn seat (PutPlayerInVehicle) leaves enterState.busy stuck true and refuses Enter (run 1/2, harness),
      // so use the Ganton fixture car (/vcsetup: Elegy 560 at 2443,-1655) entered on foot like a player would: walk to it, Enter, drive, stop, exit.
      await boot(driver, 'CarA' + suffix); await sleep(driver, 1500);
      await command(driver, '/vcsetup'); await sleep(driver, 2500);
      await driver.mouse.click(900, 500);
      const carId = await driver.evaluate(() => { for (const [id, v] of window.__opensaMp.mp.vehiclesOf()) if (v.ModelID === 560) return id; return null; }); proof.carVehicleId = carId; assert.ok(carId !== null, 'fixture car streamed');
      await driver.waitForFunction((id) => !!window.__opensaObjects.vehicleRootOf(id), carId, { timeout: 60000 });
      const gap = () => driver.evaluate((id) => { const v = window.__opensaMp.mp.vehiclesOf().get(id); const me = window.__opensaMp.character().position; const snap = window.__opensaCamera.snapshot(); const view = Math.atan2(snap.target[1] - snap.position[1], snap.target[0] - snap.position[0]); const bearing = Math.atan2(v.Position.y - me[1], v.Position.x - me[0]); const rel = Math.atan2(Math.sin(bearing - view), Math.cos(bearing - view)); return { gap: Math.hypot(v.Position.x - me[0], v.Position.y - me[1]), key: Math.abs(rel) <= Math.PI / 4 ? 'KeyW' : Math.abs(rel) >= 3 * Math.PI / 4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD' }; }, carId);
      const approach = proof.carApproach = []; const until = Date.now() + 70000;
      for (;;) {
        const st = await me(driver); if (st.enter.seated) break; // enterState.busy stays true while seated (also in run 3), so seated alone ends the approach
        assert.ok(Date.now() < until, `never seated in the fixture car (${JSON.stringify(approach.slice(-6))})`);
        if (st.enter.busy) { await sleep(driver, 700); continue; }
        const g = await gap();
        if (g.gap <= 3.4) { approach.push({ gap: +g.gap.toFixed(2), enter: true }); await hold(driver, 'Enter', 150); await sleep(driver, 2500); continue; }
        await hold(driver, g.key, 400); approach.push({ gap: +g.gap.toFixed(2), key: g.key });
      }
      await sleep(driver, 1500); await shot(driver, 'car-seated');
      const C = proof.car = {}; C.seatedCam = await cam(driver); C.seatedPose = await twinPose(driver);
      await driver.mouse.click(900, 500);
      // The derby spawn plateau is small (run 1: 2.5 s of W + 2.5 s of S rolled the car off a ramp at 12.6 m/s), so: a short burst, then brake + handbrake until at rest.
      await driver.keyboard.down('KeyW'); await sleep(driver, 1800); C.drivingCam = await cam(driver); C.drivingPose = await twinPose(driver); await shot(driver, 'car-driving'); await driver.keyboard.up('KeyW');
      await driver.keyboard.down('KeyS'); await driver.keyboard.down('Space'); C.stopSamples = [];
      for (let i = 0; i < 60; i += 1) { await sleep(driver, 250); const v = await driver.evaluate(() => { const a = window.__opensaVehicles.snapshot().active; return a ? Math.hypot(...a.velocity) : null; }); C.stopSamples.push(v); if (v !== null && v < 0.4) break; }
      await driver.keyboard.up('Space'); await driver.keyboard.up('KeyS'); await sleep(driver, 1200);
      C.speedAtStop = await driver.evaluate(() => { const a = window.__opensaVehicles.snapshot().active; return a ? Math.hypot(...a.velocity) : null; });
      assert.ok(C.speedAtStop !== null && C.speedAtStop < 0.6, `car: at rest before exit (${C.speedAtStop})`);
      C.beforeExitPose = await twinPose(driver);
      await driver.keyboard.press('Enter', { delay: 200 });
      for (let i = 0; i < 30; i += 1) { await sleep(driver, 500); const s = await me(driver); if (!s.enter.seated && !s.enter.busy) break; }
      await sleep(driver, 1200); C.afterExit = await me(driver); C.exitCam = await cam(driver); await shot(driver, 'car-exited');
      const vid = C.vehicleId = await driver.evaluate(() => window.__opensaMp.twin()?.vehicleId ?? null);
      const dCam = Math.hypot(...sub(C.exitCam.position, C.afterExit.position)); const dTarget = Math.hypot(...sub(C.exitCam.target, C.afterExit.position));
      C.cameraToPed = dCam; C.targetToPed = dTarget; save();
      assert.equal(C.afterExit.enter.seated, false, 'car: exit completed');
      assert.ok(Math.hypot(...sub(C.drivingPose.position, C.seatedPose.position)) > 0.3, 'car: it moved under W');
      assert.ok(Math.abs(C.drivingCam.requestedDistance - C.seatedCam.requestedDistance) < 1e-6, 'car: requested camera distance unchanged by driving');
      assert.ok(dTarget < 2.5, `car: camera target on the ped (${dTarget.toFixed(2)} m)`);
      assert.ok(dCam > 2 && dCam < 10, `car: camera at an orbit distance from the ped (${dCam.toFixed(2)} m)`);
      const carLocal = localOf(C.afterExit.position, C.beforeExitPose); C.pedInCarFrame = carLocal;
      assert.ok(Math.hypot(carLocal.x, carLocal.y) > 0.8 && Math.hypot(carLocal.x, carLocal.y) < 4, `car: ped next to the car (${Math.hypot(carLocal.x, carLocal.y).toFixed(2)} m)`);
      assert.ok(!proof.errors.length, 'no page errors'); proof.completed = true; return;
    }

    await boot(driver, 'TrainA' + suffix); await boot(observer, 'TrainB' + suffix); await command(observer, '/trainwatch'); await sleep(observer, 1500);
    await observer.evaluate(() => { window.__trainIncoming = []; window.__opensaMp.mp.onRemoteUpdate((update) => { if (update.type === 'vehicle') window.__trainIncoming.push({ at: Date.now(), data: update.data }); }); });
    await command(driver, `/trainsetup ${model}`);
    for (const page of pages) await page.waitForFunction((m) => window.__opensaMp.trainPlacement().some((t) => t.modelId === m && t.applied === true), model, { timeout: 60000 });
    await sleep(driver, 1000);
    // Observer view: /trainwatch put it ~19 m from the train; turn its follow camera at the train with synthetic canvas look deltas
    // (PointerLookSource reads pointermove.movementX/Y), then walk a few metres toward it.
    const look = (page, dx, dy) => page.evaluate(([x, y]) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, movementX: x, movementY: y })), [dx, dy]);
    const planarAz = (c) => Math.atan2(c.target[1] - c.position[1], c.target[0] - c.position[0]);
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const aimAt = async (page, xy, label) => {
      await page.bringToFront(); const trace = [];
      const a0 = planarAz(await cam(page)); await look(page, 100, 0); await sleep(page, 400); const a1 = planarAz(await cam(page)); const pxPerRad = 100 / wrap(a1 - a0);
      trace.push({ probeDeltaRad: wrap(a1 - a0) });
      for (let i = 0; i < 8; i += 1) {
        const c = await cam(page); const err = wrap(Math.atan2(xy[1] - c.position[1], xy[0] - c.position[0]) - planarAz(c)); trace.push({ errDeg: err * 180 / Math.PI });
        if (Math.abs(err) < 0.1) break; await look(page, Math.round(err * pxPerRad), 0); await sleep(page, 500);
      }
      (proof.aim ??= {})[label] = trace; save();
    };
    await observer.mouse.click(900, 500); await aimAt(observer, [1718, -1953.75], 'observer-1');
    await hold(observer, 'KeyW', 3000); await aimAt(observer, [1718, -1953.75], 'observer-2');
    proof.observerPos = (await me(observer)).position; await shot(driver, 'spawn-driver'); await shot(observer, 'spawn-observer');
    // Walk to the locomotive with real keys (calibration copied from verify-trains-browser.cjs).
    await driver.bringToFront(); await driver.mouse.click(900, 500);
    const pos = async () => (await me(driver)).position; const directions = []; const target = [1718, -1953.75]; const startPosition = await pos();
    if (Math.hypot(startPosition[0] - target[0], startPosition[1] - target[1]) >= 3.7) for (const key of ['w', 's', 'a', 'd']) { const a = await pos(); await hold(driver, key, 350); const b = await pos(); directions.push({ key, delta: [b[0] - a[0], b[1] - a[1]] }); }
    proof.calibration = directions;
    for (let i = 0; i < 30 && directions.length; i += 1) { const p = await pos(), dx = target[0] - p[0], dy = target[1] - p[1]; if (Math.hypot(dx, dy) < 3.7) break; const best = directions.slice().sort((a, b) => (b.delta[0] * dx + b.delta[1] * dy) - (a.delta[0] * dx + a.delta[1] * dy))[0]; if (best.delta[0] * dx + best.delta[1] * dy <= 0) break; await hold(driver, best.key, 300); }
    await shot(driver, 'approach');
    await driver.keyboard.press('Enter', { delay: 200 }); await sleep(driver, 3500);
    assert.ok((await me(driver)).enter.seated, 'driver did not enter the train');
    const trainId = proof.trainId = await driver.evaluate(() => window.__opensaMp.twin().vehicleId);
    const sampleCam = async (label) => {
      const c = await cam(driver); const pose = await twinPose(driver); const local = localOf(c.position, pose); const dist = Math.hypot(...sub(c.position, pose.position));
      const row = { label, cam: c, trainPos: pose.position, local, dist, insideHull: insideHull(local) }; (proof.camSamples ??= []).push(row); save(); return row;
    };
    const clearance = { 537: 11.2, 538: 10.3, 449: 6.4 }[model];
    const checkOutside = (row) => { assert.equal(row.insideHull, false, `${row.label}: camera inside the hull box (${JSON.stringify(row.local)})`); };

    if (phase === 'visual' || phase === 'pitch') {
      const E = await sampleCam('entry'); await shot(driver, 'entry-driver'); await shot(observer, 'entry-observer');
      checkOutside(E);
      { // the train must actually be in the observer's picture (position of the server copy vs the observer camera's look direction)
        const oc = await cam(observer); const copy = await copyPose(observer, trainId); assert.ok(copy, 'observer streams the train');
        const look = norm(sub(oc.target, oc.position)); const toTrain = norm(sub(copy.position, oc.position));
        const angle = Math.acos(Math.min(1, Math.max(-1, dot(look, toTrain)))) * 180 / Math.PI;
        proof.observerView = { camera: oc.position, trainPos: copy.position, distance: Math.hypot(...sub(copy.position, oc.position)), angleToLookDeg: angle };
        assert.ok(angle < 40, `observer camera looks at the train (${angle.toFixed(1)} deg off)`);
      }
      if (model !== 449) assert.ok(E.dist >= clearance - 1.5, `entry: camera ${E.dist.toFixed(2)} m from the model origin (clearance ${clearance})`);
      proof.entryExpected = { clearance };
      if (phase === 'visual') {
        // Accelerate.
        await driver.mouse.click(900, 500); await driver.keyboard.down('KeyW');
        const speeds = [];
        for (let i = 1; i <= 9; i += 1) {
          await sleep(driver, 1000); const rail = await driver.evaluate(() => window.__opensaMp.trainRail()[0] || null); speeds.push(rail ? rail.speed : null);
          const row = await sampleCam('moving-' + i); checkOutside(row);
          if (i === 3) { await shot(driver, 'moving-driver-1'); await shot(observer, 'moving-observer-1'); }
          if (i === 7) { await shot(driver, 'moving-driver-2'); }
        }
        await driver.keyboard.up('KeyW'); proof.speeds = speeds; save();
        assert.ok(Math.max(...speeds.filter((s) => s !== null).map(Math.abs)) > 0.3, 'train accelerated');
        // Brake to rest.
        await driver.keyboard.down('KeyS'); let railNow = null;
        for (let i = 0; i < 40; i += 1) { await sleep(driver, 500); railNow = await driver.evaluate(() => window.__opensaMp.trainRail()[0] || null); if (railNow && Math.abs(railNow.speed) < 0.05) break; }
        await driver.keyboard.up('KeyS'); await sleep(driver, 800); proof.restRail = railNow; await shot(driver, 'braked-driver'); await shot(observer, 'braked-observer');
        const B = await sampleCam('braked'); checkOutside(B);
      }
      if (phase === 'pitch') {
        // Look input (synthetic canvas pointermove deltas): +dy raised the camera in run 2. Extremes: first +dy (camera high), then far -dy (camera low).
        proof.pitch = {};
        await driver.mouse.click(900, 500);
        const rec = async (label, shotName) => { const row = await sampleCam(label); if (shotName) await shot(driver, shotName); proof.pitch[label] = { local: row.local, dist: row.dist, inside: row.insideHull, polarProxy: Math.atan2(Math.hypot(row.local.x, row.local.y), row.local.z) }; return row; };
        await look(driver, 0, 1500); await sleep(driver, 900); const hi = await rec('pitch-high', 'pitch-high-driver'); checkOutside(hi);
        await look(driver, 0, -3500); await sleep(driver, 1500); const lo = await rec('pitch-low', 'pitch-low-driver'); checkOutside(lo);
        await sleep(driver, 800); const lo2 = await rec('pitch-low-settled', 'pitch-low-settled-driver'); checkOutside(lo2);
        assert.ok(hi.local.z > lo.local.z + 1.0, `pitch extremes differ (high z ${hi.local.z.toFixed(2)}, low z ${lo.local.z.toFixed(2)})`);
        proof.pitch.verdict = 'look input moved the camera between extremes; hull never entered';
        save();
      }
      // Exit at rest.
      await driver.keyboard.press('Enter', { delay: 200 });
      for (let i = 0; i < 30; i += 1) { await sleep(driver, 500); const s = await me(driver); if (!s.enter.seated && !s.enter.busy) break; }
      await sleep(driver, 800); await shot(driver, 'exit-driver-0'); await sleep(driver, 1500); await shot(driver, 'exit-driver-1'); await shot(observer, 'exit-observer');
      const X = proof.exit = { me: await me(driver), cam: await cam(driver) }; X.copy = await copyPose(driver, trainId);
      assert.equal(X.me.enter.seated, false, 'exit completed');
      X.cameraToPed = Math.hypot(...sub(X.cam.position, X.me.position)); X.targetToPed = Math.hypot(...sub(X.cam.target, X.me.position));
      if (X.copy) { X.pedLocal = localOf(X.me.position, X.copy); X.camLocal = localOf(X.cam.position, X.copy); }
      save();
      assert.ok(X.targetToPed < 2.5, `exit: camera target on the ped (${X.targetToPed.toFixed(2)} m)`);
      assert.ok(X.cameraToPed > 2.0, `exit: camera not collapsed into the ped (${X.cameraToPed.toFixed(2)} m)`);
      assert.ok(X.copy, 'exit: the train copy is present');
      assert.equal(insideHull(X.pedLocal), false, `exit: ped outside the hull (${JSON.stringify(X.pedLocal)})`);
      assert.ok(Math.abs(X.pedLocal.x) < 8 && Math.abs(X.pedLocal.y) < HALF_Y + 4, `exit: ped beside the train (${JSON.stringify(X.pedLocal)})`);
    } else {
      // derail: copied flow of verify-trains-browser.cjs (native rule) + exit checks.
      const decodeUnion = (word) => { const v = new DataView(new ArrayBuffer(4)); v.setUint32(0, word, true); return v.getFloat32(0, true); };
      proof.seed = await driver.evaluate(() => window.__opensaMp.trainSeed()); save();
      assert.ok(proof.seed.length >= 1 && proof.seed.at(-1).source === 'rest' && proof.seed.at(-1).speed === 0, 'entry at rest must seed rest/0');
      const E = await sampleCam('entry'); checkOutside(E); await shot(driver, 'entry-driver');
      await driver.bringToFront(); await driver.mouse.click(900, 500);
      proof.railSamples = []; const t0 = Date.now(); let derail = null; await driver.keyboard.down('w');
      while (Date.now() - t0 < 150000) {
        await sleep(driver, 250); const rail = await driver.evaluate(() => window.__opensaMp.trainRail()[0] || null); proof.railSamples.push({ t: Date.now() - t0, rail });
        if (proof.railSamples.length % 40 === 0) { await shot(driver, `run-${proof.railSamples.length}-driver`); const row = await sampleCam('run-' + proof.railSamples.length); checkOutside(row); }
        if (rail && rail.derailed) { derail = rail; break; }
      }
      await driver.keyboard.up('w'); save(); assert.ok(derail, 'no derailment within 150 s');
      proof.derail = await driver.evaluate(() => window.__opensaMp.trainDerail()); await shot(driver, 'derailed-driver');
      const d = proof.derail.at(-1); assert.ok(Math.abs(d.speed) > 1.0 && d.turnDot < 0.996 && d.anyCarriageInTunnel === false, 'derail rule');
      await sleep(driver, 2500); const a = (await me(driver)).position; await sleep(driver, 2000); const b = (await me(driver)).position; proof.postDerailDriverDrift = Math.hypot(a[0] - b[0], a[1] - b[1]); assert.ok(proof.postDerailDriverDrift < 1.0, 'driver kept moving after derail');
      await driver.keyboard.press('Enter', { delay: 200 });
      for (let i = 0; i < 30; i += 1) { await sleep(driver, 500); const s = await me(driver); if (!s.enter.seated && !s.enter.busy) break; }
      await sleep(driver, 800); await shot(driver, 'exit-after-derail-0'); await sleep(driver, 1500); await shot(driver, 'exit-after-derail-1');
      const X = proof.exit = { me: await me(driver), cam: await cam(driver) }; X.copy = await copyPose(driver, trainId);
      assert.equal(X.me.enter.seated, false, 'exit after derail completed');
      X.cameraToPed = Math.hypot(...sub(X.cam.position, X.me.position)); X.targetToPed = Math.hypot(...sub(X.cam.target, X.me.position));
      if (X.copy) { X.pedLocal = localOf(X.me.position, X.copy); X.camLocal = localOf(X.cam.position, X.copy); } save();
      assert.ok(X.targetToPed < 2.5, `derail exit: camera target on the ped (${X.targetToPed.toFixed(2)} m)`);
      assert.ok(X.cameraToPed > 2.0, `derail exit: camera not collapsed into the ped (${X.cameraToPed.toFixed(2)} m)`);
      await driver.keyboard.press('Enter', { delay: 200 }); await sleep(driver, 3500); proof.afterReboard = await me(driver); await shot(driver, 'reboard-attempt');
      assert.equal(proof.afterReboard.enter.seated, false, 'derailed train was boarded again');
    }
    assert.ok(!proof.errors.length, 'no page errors'); proof.completed = true;
  } catch (e) {
    proof.failure = e.stack || String(e);
    proof.failureState = await Promise.all(pages.map((p) => p.evaluate(() => ({ session: window.__opensaMp?.session?.(), character: window.__opensaMp?.character?.(), enter: window.__opensaMp?.enterState?.(), camera: window.__opensaCamera?.snapshot?.() })).catch((err) => ({ error: String(err) }))));
    for (let i = 0; i < pages.length; i += 1) await shot(pages[i], `failure-${i}`).catch(() => {});
    process.exitCode = 1;
  } finally {
    for (const p of pages) await p.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {});
    for (const c of contexts) await c.close().catch(() => {}); if (browser) await browser.close().catch(() => {});
    proof.after = hashes(); proof.drift = Object.keys(proof.before).filter((k) => proof.before[k] !== proof.after[k]);
    if (proof.drift.length || Object.keys(proof.before).length !== Object.keys(proof.after).length) { proof.completed = false; process.exitCode = 1; }
    if (!proof.completed) process.exitCode = 1;
    proof.finishedAt = new Date().toISOString(); save();
    try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock); } catch {}
  }
})();
