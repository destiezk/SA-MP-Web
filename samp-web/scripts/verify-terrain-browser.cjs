/** Native terrain browser gate. Run sequentially against compiled local derby.
 * Requires OpenSA :5173, assets :3001, bridge :8765, Docker omp-server :7777.
 * Uses real server teleports and keyboard movement; never writes physics/world transforms.
 * Original (2536,-1681,13.4) is an authored house void, not a walkable-floor claim.
 * OPENSA_PROOF_URL / OPENSA_BROWSER_EXECUTABLE / ENGINE_PROOF_OUTPUT_DIR override defaults.
 * Retains actual rays, timed positions, world revisions, screenshots and independent Docker logs.
 * Exterior acceptance screenshots use a server camera and daylight, then restore the session environment.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-terrain-browser.cjs');
  console.log('Requires compiled /erterrain /erterraincheck /erterrainview and existing /erint0 /erint5 /erattach /erattachclear /camoff /wtime /weather commands.');
  console.log('Run sequentially with other server proofs; uses sibling OpenSA Playwright and installed Brave when available.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/terrain-browser).');
  console.log('Captures independent docker logs; requires Docker access. No assets are rebuilt.');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
if (!['http:', 'https:'].includes(appUrl.protocol)) throw new Error('OPENSA_PROOF_URL must use http: or https:');
if (process.env.OPENSA_BROWSER_EXECUTABLE && !fs.existsSync(process.env.OPENSA_BROWSER_EXECUTABLE)) {
  throw new Error('OPENSA_BROWSER_EXECUTABLE does not exist');
}
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/terrain-browser');
fs.mkdirSync(dir, { recursive: true });
// The fixture uses an actual authored native floor near the original house footprint.
const terrain = { command: '/erterrain', position: [2536, -1692, 14.2], interior: 0 };
const nearby = { command: '/erint0', position: [2495, -1675, 13.4], interior: 0 };
const pizza = { command: '/erint5', position: [372.35, -131.65, 1001.5], interior: 5 };
const result = {
  startedAt: new Date().toISOString(),
  nickname: 'erland' + Date.now().toString().slice(-7),
  original: { position: [2536, -1681, 13.4], role: 'authored-void-negative-control' },
  terrain,
  nearby,
  commands: [],
  samples: [],
  traces: [],
  screenshots: [],
  errors: [],
};
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  result.serverOracle = { executable: 'docker', args, path: 'server-oracle.log' };
  const log = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), log);
  return log;
};

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({
    executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined),
    headless: true,
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => { result.errors.push(error.message); out({ pageerror: error.message, stack: error.stack }); });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = (text) => page.evaluate((text) => [...document.querySelectorAll('button')]
    .find((button) => button.textContent.trim().toLowerCase() === text.toLowerCase())?.click(), text);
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
    save();
  };
  const settled = () => wait(() => {
    const world = window.__opensaWorld.snapshot();
    return world.revision === world.streaming.revision && world.revision === world.collision.revision &&
      world.streaming.loadingCells === 0 && world.collision.loadingCells === 0 && world.collision.bodies > 0;
  });
  const arrive = async (fixture) => {
    await command(fixture.command);
    await wait(({ position, interior }) => {
      const p = window.__opensaRadar.snapshot().origin;
      return window.__opensaWorld.snapshot().interior === interior && p &&
        Math.hypot(p.x - position[0], p.y - position[1]) < 1;
    }, fixture);
    await settled();
  };
  const sample = async (tag) => {
    const data = await page.evaluate(({ target }) => {
      const world = window.__opensaWorld.snapshot();
      const radar = window.__opensaRadar.snapshot();
      const p = radar.origin;
      const ray = (origin, reach) => window.__opensaMp.raycast(origin, [0, 0, -1], reach);
      const placements = new Map();
      window.__opensaWorld.root.traverse((node) => {
        for (const instance of node.userData.region?.instances || []) {
          const distance = Math.hypot(instance.position[0] - target[0], instance.position[1] - target[1]);
          if (distance <= 70) {
            const key = instance.id + ':' + instance.position.join(',');
            placements.set(key, { id: instance.id, position: instance.position, distance });
          }
        }
      });
      return {
        world, radar,
        session: window.__opensaMp.session(),
        spawnHold: window.__opensaMp.spawnHold(),
        character: window.__opensaMp.character?.() ?? null,
        collisionReadyAtTarget: window.__opensaWorld.collisionReadyAt(target),
        collisionReadyAtOriginal: window.__opensaWorld.collisionReadyAt([2536, -1681, 13.4]),
        objects: window.__opensaObjects.snapshot(),
        floor: p ? ray([p.x, p.y, p.z], 4) : null,
        originalLowRay: ray([2536, -1681, 14], 5),
        originalRoofRay: ray([2536, -1681, 20], 3),
        treeInteriorRay: ray([2536, -1690, 14.2], 4),
        targetRay: ray(target, 4),
        nearbyRay: ray([2495, -1675, 20], 15),
        placements: [...placements.values()].sort((a, b) => a.distance - b.distance),
      };
    }, { target: terrain.position });
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row);
    out(row);
    save();
    return row;
  };
  const shot = async (name) => {
    const terrainView = ['native-terrain-standing', 'native-terrain-walking', 'corrected-attachment-fixture'].includes(name);
    if (terrainView) await command('/erterrainview');
    try {
      await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
      result.screenshots.push({ name, at: new Date().toISOString(), camera: terrainView ? 'server-erterrainview' : 'follow' });
      save();
    } finally {
      if (terrainView) await command('/camoff');
    }
  };
  const trace = async (tag, durationMs) => {
    const rows = await page.evaluate(async (durationMs) => {
      const rows = [];
      const started = performance.now();
      do {
        const p = window.__opensaRadar.snapshot().origin;
        rows.push({
          elapsedMs: performance.now() - started,
          position: p ? { x: p.x, y: p.y, z: p.z } : null,
          floor: p ? window.__opensaMp.raycast([p.x, p.y, p.z], [0, 0, -1], 4) : null,
          character: window.__opensaMp.character?.() ?? null,
          collisionReadyAtPlayer: p ? window.__opensaWorld.collisionReadyAt([p.x, p.y, p.z]) : false,
          world: window.__opensaWorld.snapshot(),
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (performance.now() - started < durationMs);
      return rows;
    }, durationMs);
    result.traces.push({ tag, at: new Date().toISOString(), rows });
    save();
    return rows;
  };
  const supported = (row, tag) => {
    const p = row.position || row.radar?.origin;
    assert.ok(p && Number.isFinite(p.z), tag + ': missing actual player position');
    assert.ok(row.floor, tag + ': actual under-foot authored collision missing');
    const gap = p.z - row.floor.point[2];
    assert.ok(gap > 0.65 && gap < 1.3, tag + ': capsule is not standing over its floor, gap=' + gap);
  };
  const standing = async (tag, seconds = 3) => {
    const rows = await trace(tag, seconds * 1000);
    for (const row of rows) {
      supported(row, tag);
      assert.equal(row.collisionReadyAtPlayer, true, tag + ': player collision cell is not ready');
      assert.equal(row.character?.grounded, true, tag + ': physical character is not grounded');
    }
    const zs = rows.map((row) => row.position.z);
    assert.ok(Math.max(...zs) - Math.min(...zs) < 0.12, tag + ': standing vertical drift');
    const row = await sample(tag);
    supported(row, tag);
    return row;
  };
  const walk = async (tag, key = 'w', durationMs = 650) => {
    const before = await sample(tag + '-before');
    await page.evaluate(() => {
      document.activeElement?.blur();
      [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === 'click to play')?.click();
    });
    await page.keyboard.down(key);
    let rows;
    try { rows = await trace(tag, durationMs); } finally { await page.keyboard.up(key); }
    await page.waitForTimeout(300);
    const after = await sample(tag + '-after');
    supported(after, tag);
    for (const row of rows) supported(row, tag);
    const movement = Math.hypot(after.radar.origin.x - before.radar.origin.x, after.radar.origin.y - before.radar.origin.y);
    result[tag] = { movement, from: before.radar.origin, to: after.radar.origin };
    assert.ok(movement > 0.3, tag + ': real keyboard movement did not traverse the native floor');
    save();
    return after;
  };
  try {
    const loadStart = Date.now();
    await page.goto(appUrl.href);
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await click('OK');
    await page.waitForFunction(() => !!window.__opensaWorld && !!window.__opensaObjects && !!window.__opensaMp && !!window.__opensaRadar, null, { timeout: 180000 });
    result.startupMs = Date.now() - loadStart;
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
    result.environment = { before, restoreHour: Math.floor(before.worldTime / 60) % 24, during: { weather: 0, worldTime: 12 * 60 }, restored: false };
    await command('/wtime 12');
    await command('/weather 0');
    await arrive(terrain);
    await page.waitForTimeout(600);
    const initial = await standing('native-terrain-standing', 5);
    assert.equal(initial.world.interior, 0);
    assert.equal(initial.world.removals, 0);
    const baselineObjects = initial.objects.map((object) => object.id).sort((a, b) => a - b);
    assert.ok(initial.objects.every((object) => Math.hypot(object.position.x - terrain.position[0], object.position.y - terrain.position[1]) > 100), 'native terrain gate must not borrow a server-created support platform');
    assert.equal(initial.collisionReadyAtTarget, true, 'target collision cell is not ready');
    assert.equal(initial.collisionReadyAtOriginal, true, 'original negative-control collision cell is not ready');
    assert.equal(initial.originalLowRay, null, 'original authored house void unexpectedly has low collision');
    assert.ok(initial.originalRoofRay && Math.abs(initial.originalRoofRay.point[2] - 18.9375) < 0.02, 'original house roof COL negative-control changed');
    assert.ok(initial.treeInteriorRay && initial.treeInteriorRay.toi === 0, 'tree negative control must report an origin inside authored trunk collision');
    assert.ok(initial.targetRay && Math.abs(initial.targetRay.point[2] - initial.floor.point[2]) < 0.05);
    assert.ok(Math.abs(initial.floor.point[2] - 12.874263) < 0.05, 'safe coordinate native landhub04 floor changed');
    assert.ok(Math.abs(initial.radar.origin.z - 13.82) < 0.3, 'safe coordinate capsule center is not over the authored floor');
    await command('/erterraincheck');
    await shot('native-terrain-standing');
    await walk('native-terrain-walking', 's', 5000);
    await shot('native-terrain-walking');

    await arrive(nearby);
    await page.waitForTimeout(600);
    const adjacent = await standing('nearby-native-standing');
    assert.ok(Math.abs(adjacent.floor.point[2] - 12.34375) < 0.05, 'known nearby source floor changed');
    await walk('nearby-native-walking');
    await shot('nearby-native-floor');
    await arrive(terrain);
    await page.waitForTimeout(600);
    await standing('native-terrain-adjacent-cell-revisit');

    await arrive(pizza);
    await page.waitForTimeout(700);
    const inside = await standing('native-pizza-interior');
    assert.ok(inside.floor.point[2] > 999 && inside.floor.point[2] < 1003);
    await shot('native-pizza-interior');
    await arrive(terrain);
    await page.waitForTimeout(700);
    const restored = await standing('native-terrain-interior-revisit');
    assert.ok(restored.world.revision >= initial.world.revision + 2, 'interior lifecycle did not invalidate both worlds');

    await command('/erint5');
    await command('/erint0');
    await arrive(terrain);
    await page.waitForTimeout(600);
    await standing('native-terrain-rapid-teleport-revisit');
    await command('/erattach');
    await wait(() => window.__opensaObjects.snapshot().filter((object) => [1365, 1502, 18646].includes(object.modelId)).length >= 4);
    await command('/camoff');
    await settled();
    await page.waitForTimeout(600);
    const graph = await standing('corrected-attachment-fixture-native-support');
    assert.ok(Math.hypot(graph.radar.origin.x - terrain.position[0], graph.radar.origin.y - terrain.position[1]) < 1, 'graph fixture no longer uses the independently verified safe coordinate');
    await shot('corrected-attachment-fixture');
    await command('/erattachclear');
    await wait((baseline) => {
      const ids = window.__opensaObjects.snapshot().map((object) => object.id).sort((a, b) => a - b);
      return JSON.stringify(ids) === JSON.stringify(baseline);
    }, baselineObjects);
    await command('/erterraincheck');
    await restoreEnvironment();

    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed' && window.__opensaObjects.snapshot().length === 0 && window.__opensaWorld.snapshot().removals === 0 && window.__opensaWorld.snapshot().interior === 0);
    await settled();
    await standing('disconnect-native-floor-retained', 2);
    const oracle = captureOracle();
    for (const marker of ['[erterrain]', '[erterraincheck]']) {
      assert.ok(oracle.split('\n').some((line) => line.includes(marker) && line.includes(result.nickname)), 'independent server marker missing: ' + marker);
    }
    assert.equal(result.errors.length, 0, 'browser emitted page errors');
    result.completed = true;
    result.completedAt = new Date().toISOString();
    save();
    out({ completed: true, outputDir: dir, startupMs: result.startupMs, samples: result.samples.length, traces: result.traces.length });
  } catch (error) {
    result.failure = error.stack || String(error);
    await sample('failure-state').catch(() => {});
    await shot('failure').catch(() => {});
    try { await restoreEnvironment(); } catch (restoreError) { result.environmentRestoreFailure = String(restoreError); }
    try { captureOracle(); } catch (oracleError) { result.serverOracleFailure = String(oracleError); }
    save();
    out({ failure: result.failure });
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
