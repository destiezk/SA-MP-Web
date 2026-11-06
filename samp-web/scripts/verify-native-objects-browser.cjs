/** Unplaced native objects: actual assets, authored support/wall, transforms and lifecycle.
 * Requires packed native3095/3055, compiled /ernative* derby, local OpenSA/assets/bridge/server.
 * Run sequentially: node scripts/verify-native-objects-browser.cjs
 * Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.
 * Server model32766 is an intentionally missing catalog control; it must remain non-solid.
 * Read-only diagnostics and real keyboard input only. Screenshots use the server camera RPC.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-native-objects-browser.cjs');
  console.log('Requires packed native3095/3055, compiled /ernative* commands including /ernativecamera, /erterrainview, /camoff, /wtime, /weather and the running local stack.');
  console.log('Run sequentially. Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/native-objects-browser).');
  console.log('Captures actual rays, geometry, screenshots and Docker logs. Wire state has a separate native-objects-proof.ts gate.');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
if (process.env.OPENSA_BROWSER_EXECUTABLE && !fs.existsSync(process.env.OPENSA_BROWSER_EXECUTABLE)) throw new Error('OPENSA_BROWSER_EXECUTABLE does not exist');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/native-objects-browser');
fs.mkdirSync(dir, { recursive: true });
const top = 35.5553655028;
const result = { startedAt: new Date().toISOString(), nickname: 'ernat' + Date.now().toString().slice(-7), scope: 'native3095/3055 loaded geometry and authored physics; missing32766 non-solidity; local slice only', commands: [], samples: [], traces: [], errors: [] };
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  result.serverOracle = { executable: 'docker', args, path: 'server-oracle.log' };
  return stdout;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => { result.errors.push(error.message); out({ pageerror: error.message }); });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = (text) => page.evaluate((text) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === text.toLowerCase())?.click(), text);
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    save();
    await page.waitForTimeout(250);
  };
  const restoreEnvironment = async () => {
    if (!result.environment || result.environment.restored) return;
    await command('/wtime ' + result.environment.restoreHour);
    await command('/weather ' + result.environment.before.weather);
    result.environment.restored = true;
  };
  const ray = (origin, direction, reach) => page.evaluate(([origin, direction, reach]) => window.__opensaMp.raycast(origin, direction, reach), [origin, direction, reach]);
  const sample = async (tag) => {
    const data = await page.evaluate(() => {
      const objects = window.__opensaObjects.snapshot();
      const p = window.__opensaRadar.snapshot().origin;
      const camera = window.__opensaMarkers.camera;
      const V = camera.position.constructor;
      const geometry = objects.filter((object) => [3095, 3055, 32766].includes(object.modelId)).map((object) => {
        const wrapper = window.__opensaObjects.root.children.find((node) => node.name === 'ServerObject:' + object.id);
        const row = { id: object.id, modelId: object.modelId, fallback: false, meshes: 0, vertices: 0, triangles: 0, texturedMeshes: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
        wrapper.updateWorldMatrix(true, true);
        const inverse = wrapper.matrixWorld.clone().invert();
        wrapper.traverse((node) => {
          if (node.name === 'ServerObjectFallback') row.fallback = true;
          const positions = node.geometry?.attributes?.position;
          if (!positions) return;
          row.meshes++;
          row.vertices += positions.count;
          row.triangles += (node.geometry.index?.count ?? positions.count) / 3;
          if ((Array.isArray(node.material) ? node.material : [node.material]).some((material) => material?.map)) row.texturedMeshes++;
          const transform = inverse.clone().multiply(node.matrixWorld);
          for (let i = 0; i < positions.count; i++) {
            const vertex = new V().fromBufferAttribute(positions, i).applyMatrix4(transform);
            [vertex.x, vertex.y, vertex.z].forEach((value, axis) => { row.min[axis] = Math.min(row.min[axis], value); row.max[axis] = Math.max(row.max[axis], value); });
          }
        });
        return row;
      });
      return {
        objects, geometry,
        world: window.__opensaWorld.snapshot(),
        radar: window.__opensaRadar.snapshot(),
        character: window.__opensaMp.character(),
        session: window.__opensaMp.session(),
        floor: p ? window.__opensaMp.raycast([p.x, p.y, p.z], [0, 0, -1], 5) : null,
        missingRay: window.__opensaMp.raycast([2620, -1675, 40], [0, 0, -1], 10),
      };
    });
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row);
    out(row);
    save();
    return row;
  };
  const shot = async (name) => {
    await command('/erterrainview');
    try {
      await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
    } finally { await command('/camoff'); }
  };
  const trace = async (tag, duration) => {
    const rows = await page.evaluate(async (duration) => {
      const rows = [];
      const start = performance.now();
      do {
        const p = window.__opensaRadar.snapshot().origin;
        rows.push({ elapsedMs: performance.now() - start, position: p ? { x: p.x, y: p.y, z: p.z } : null, character: window.__opensaMp.character(), floor: p ? window.__opensaMp.raycast([p.x, p.y, p.z], [0, 0, -1], 5) : null });
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (performance.now() - start < duration);
      return rows;
    }, duration);
    result.traces.push({ tag, rows });
    save();
    return rows;
  };
  const supported = (row, label) => {
    const p = row.position || row.radar.origin;
    assert.ok(row.floor && Math.abs(row.floor.point[2] - top) < 0.03, label + ': actual authored3095 top is missing');
    const gap = p.z - row.floor.point[2];
    assert.ok(gap > 0.65 && gap < 1.3, label + ': capsule/floor gap=' + gap);
    assert.equal(row.character.grounded, true, label + ': character is not grounded');
  };
  const stand = async (tag) => {
    await page.waitForTimeout(600);
    for (const row of await trace(tag, 2000)) supported(row, tag);
    const row = await sample(tag);
    supported(row, tag);
    return row;
  };
  const walk = async (key, ms, tag) => {
    await page.evaluate(() => { document.activeElement?.blur(); [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === 'click to play')?.click(); });
    await page.keyboard.down(key);
    let rows;
    try { rows = await trace(tag, ms); } finally { await page.keyboard.up(key); }
    await page.waitForTimeout(200);
    return { rows, after: await sample(tag) };
  };
  try {
    const start = Date.now();
    await page.goto(appUrl.href);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await click('OK');
    await page.waitForFunction(() => !!window.__opensaObjects && !!window.__opensaWorld && !!window.__opensaMp && !!window.__opensaRadar, null, { timeout: 180000 });
    result.startupMs = Date.now() - start;
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.evaluate((name) => {
      const input = document.querySelector('input[placeholder="nickname"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, result.nickname);
    await page.waitForTimeout(100);
    await click('Connect');
    await wait(() => [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'SPAWN'));
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    const before = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), worldTime: window.__opensaMp.mp.worldTime() }));
    result.environment = { before, restoreHour: Math.floor(before.worldTime / 60) % 24, restored: false };
    await command('/wtime 12');
    await command('/weather 0');
    await command('/ernative');
    await wait(() => [3095, 3055].every((id) => window.__opensaObjects.snapshot().some((object) => object.modelId === id && object.collision.status === 'ready')) && window.__opensaObjects.snapshot().some((object) => object.modelId === 32766));
    const initial = await stand('native3095-standing');
    for (const modelId of [3095, 3055]) {
      const model = initial.geometry.find((model) => model.modelId === modelId);
      assert.ok(model && !model.fallback && model.meshes > 0 && model.triangles > 0 && model.texturedMeshes > 0, 'native' + modelId + ' did not load actual textured geometry');
    }
    const missing = initial.objects.find((object) => object.modelId === 32766);
    assert.ok(missing && missing.collision.status !== 'ready' && missing.collision.bodies === 0, 'missing-catalog model must not gain collision');
    assert.ok(initial.geometry.find((model) => model.modelId === 32766)?.fallback, 'missing-model visual negative control did not remain a fallback');
    assert.equal(initial.missingRay, null, 'missing catalog placeholder became solid');
    await shot('native3095-standing');
    const walking = await walk('d', 500, 'native3095-keyboard-walking');
    for (const row of walking.rows) supported(row, 'native3095 walking');
    supported(walking.after, 'native3095 walking');
    result.keyboardMovement = Math.hypot(walking.after.radar.origin.x - initial.radar.origin.x, walking.after.radar.origin.y - initial.radar.origin.y);
    assert.ok(result.keyboardMovement > 0.3, 'no real keyboard movement on native3095');
    await command('/ernativefloor');
    await stand('native3095-before-wall');
    assert.ok(await ray([2600, -1675, 36.5], [0, 1, 0], 4), 'native3055 wall ray missing');
    await command('/ernativecamera');
    const blocked = await walk('w', 1300, 'native3055-blocks-player');
    supported(blocked.after, 'native3055 wall support');
    assert.ok(blocked.after.radar.origin.y < -1672.8 && blocked.after.radar.origin.y > -1675.5, 'native3055 failed to block real walking');
    await shot('native3055-wall-blocking');
    await command('/ernativewalloff');
    await wait(() => !window.__opensaObjects.snapshot().some((object) => object.modelId === 3055));
    assert.equal(await ray([2600, -1675, 36.5], [0, 1, 0], 4), null, 'destroyed native3055 wall collider survived');
    await command('/ernativecamera');
    const through = await walk('w', 400, 'native3055-destroyed-walk-through');
    supported(through.after, 'native3055 destroyed opening');
    assert.ok(through.after.radar.origin.y > -1672.2, 'destroyed native3055 still blocks movement');
    await command('/ernativefloor');
    await stand('native3095-before-move');
    const moveStart = Date.now();
    await command('/ernativemove');
    await page.waitForTimeout(500);
    const moving = await sample('native3095-moving');
    const movingObject = moving.objects.find((object) => object.modelId === 3095);
    result.observedMoveSpeed = (movingObject.position.x - 2600) / ((Date.now() - moveStart) / 1000);
    assert.ok(result.observedMoveSpeed > 1.5 && result.observedMoveSpeed < 2.5, 'native MoveObject does not advance at2m/s');
    const movingEdge = await ray([movingObject.position.x + 4.3, -1675, 40], [0, 0, -1], 6);
    assert.ok(movingEdge && Math.abs(movingEdge.point[2] - top) < 0.03, 'native3095 moving collider did not follow rendered pose');
    await command('/ernativestop');
    const stopped = await sample('native3095-stopped');
    await page.waitForTimeout(700);
    const held = await sample('native3095-stop-held');
    assert.ok(Math.abs(held.objects.find((object) => object.modelId === 3095).position.x - stopped.objects.find((object) => object.modelId === 3095).position.x) < 0.15, 'native3095 continued after StopObject');
    supported(held, 'native3095 moved support');
    await shot('native3095-moved');
    await command('/ernativepose');
    await page.waitForTimeout(200);
    await sample('native3095-position-rotation');
    const vertical = await ray([2602, -1675, 35], [1, 0, 0], 6);
    assert.ok(vertical && Math.abs(vertical.point[0] - 2604.0033655763) < 0.04, 'native3095 Y90 authored box did not rotate into a vertical panel');
    assert.equal(await ray([2602, -1675, 40], [0, 0, -1], 6), null, 'native3095 retained its former horizontal floor after rotation');
    result.rotatedRay = vertical;
    await command('/ernative');
    await wait(() => [3095, 3055].every((id) => window.__opensaObjects.snapshot().some((object) => object.modelId === id && object.collision.status === 'ready')));
    const beforeDestroy = await stand('native3095-recreated-support');
    await command('/ernativeclear');
    await wait(() => !window.__opensaObjects.snapshot().some((object) => [3095, 3055, 32766].includes(object.modelId)));
    await page.waitForTimeout(600);
    const falling = await sample('native3095-destroyed-support-falling');
    assert.ok(falling.radar.origin.z < beforeDestroy.radar.origin.z - 1, 'destroyed native3095 still supports the player');
    assert.equal(await ray([2600, -1675, 40], [0, 0, -1], 6), null, 'destroyed native3095 collider survived');
    await restoreEnvironment();
    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed' && window.__opensaObjects.snapshot().length === 0);
    await sample('disconnect-empty-objects');
    const oracle = captureOracle();
    assert.ok(oracle.split('\n').some((line) => line.includes('[ernative]') && line.includes(result.nickname)), 'independent native creation marker missing');
    for (const marker of ['ernativewalloff', 'ernativemove', 'ernativestop', 'ernativepose', 'ernativeclear']) assert.ok(oracle.includes('[' + marker + ']'), 'independent server marker missing: ' + marker);
    assert.equal(result.errors.length, 0);
    result.completed = true;
    result.completedAt = new Date().toISOString();
    save();
    out({ completed: true, outputDir: dir, samples: result.samples.length, keyboardMovement: result.keyboardMovement, observedMoveSpeed: result.observedMoveSpeed });
  } catch (error) {
    result.failure = error.stack || String(error);
    await sample('failure-state').catch(() => {});
    await page.screenshot({ path: path.join(dir, 'failure.png'), style: '.sa-capture{visibility:hidden!important}' }).catch(() => {});
    try { await restoreEnvironment(); } catch (restoreError) { result.environmentRestoreFailure = String(restoreError); }
    try { captureOracle(); } catch (oracleError) { result.serverOracleFailure = String(oracleError); }
    save();
    out({ failure: result.failure });
    process.exitCode = 1;
  } finally { await browser.close(); }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
