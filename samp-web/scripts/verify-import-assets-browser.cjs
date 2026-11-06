/** Original asset demand loading through the normal browser menu. No state/asset injection.
 * Requires npm run import:gta -- --audit-only plus app :5173 / assets :3001.
 * Run: node scripts/verify-import-assets-browser.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/import-assets-browser');
const manifestPath = path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
const manifestBytes = fs.readFileSync(manifestPath);
const manifest = JSON.parse(manifestBytes);
assert.ok(manifest.entries, 'Run the import command to generate the demand index first');
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(), manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), errors: [], samples: [], requests: [], checks: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const log = (value) => console.log(JSON.stringify(value));

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  page.on('request', (request) => {
    if (!request.url().includes('/games/')) return;
    const range = request.headers().range;
    const file = new URL(request.url()).pathname.split('/').pop();
    const entry = range && Object.entries(manifest.entries).find(([, row]) => row.chunk === file && range === `bytes=${row.offset}-${row.offset + row.bytes - 1}`)?.[0];
    result.requests.push({ url: request.url(), range: range || null, entry: entry || null });
  });
  const snapshot = async (tag) => {
    const row = await page.evaluate(() => {
      const vehicles = window.__opensaImportedVehicles.snapshot();
      const world = window.__opensaWorld.root;
      const geometry = world.children.filter((node) => node.userData.importedVehicle).map((object) => {
        let vertices = 0, texturedMeshes = 0;
        object.traverse((node) => {
          vertices += node.geometry?.attributes?.position?.count || 0;
          if ((Array.isArray(node.material) ? node.material : [node.material]).some((material) => material?.map)) texturedMeshes++;
        });
        return { uuid: object.uuid, model: object.userData.importedVehicle.model, vertices, texturedMeshes };
      });
      return { assets: window.__opensaAssets.snapshot(), ...vehicles, geometry, character: window.__opensaMp.character(), collision: window.__opensaWorld.snapshot().collision, camera: window.__opensaCamera.snapshot() };
    });
    const sample = { tag, ...row };
    result.samples.push(sample); save(); log({ tag, assets: row.assets, vehicles: row.vehicles.map((v) => v.model), active: row.active });
    return sample;
  };
  const boot = async () => {
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
    await page.getByRole('button', { name: 'Run Extended SA [local only]', exact: true }).click();
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaImportedVehicles && window.__opensaMp), null, { timeout: 180000 });
    await page.waitForTimeout(3000);
  };
  const openCars = async () => {
    await page.keyboard.press('F2');
    await page.getByRole('button', { name: /^Vehicles/ }).click();
  };
  const spawn = async (name) => {
    await page.getByRole('textbox', { name: 'Find imported vehicle' }).fill(name);
    await page.getByRole('button', { name: `${name[0].toUpperCase()}${name.slice(1)} Spawn`, exact: true }).click();
    await page.waitForFunction((name) => window.__opensaImportedVehicles.snapshot().vehicles.some((row) => row.model === name), name, { timeout: 30000 });
    await page.waitForTimeout(1000);
  };
  try {
    await boot();
    const cold = await snapshot('cold-boot');
    assert.equal(cold.assets.indexed, true);
    assert.ok(cold.character.grounded && cold.character.position[2] > 0, 'Initial authored collision must be installed before character movement');
    assert.equal(cold.assets.transfer.fallbackChunks, 0);
    assert.ok(cold.assets.transfer.rangeRequests > 0);
    assert.ok(cold.assets.transfer.downloadedBytes < cold.assets.totalPackedBytes / 2, 'Cold boot must avoid most of the pack');
    assert.ok(cold.assets.residency.residentFiles < cold.assets.residency.catalogFiles);
    assert.ok(cold.catalog.includes('sultan') && cold.catalog.includes('banshee') && cold.catalog.length > 100);
    assert.ok(!result.requests.some((row) => ['sultan.dff', 'sultan.txd', 'banshee.dff', 'banshee.txd'].includes(row.entry)), 'Unselected cars must remain unfetched');
    // Walk away from the two parked demo cars so Enter selects the imported test car.
    await page.getByRole('button', { name: 'Click to play', exact: true }).click();
    await page.keyboard.down('KeyW'); await page.waitForTimeout(2500); await page.keyboard.up('KeyW');
    await snapshot('walked-clear');
    await page.keyboard.press('F2');
    await page.getByRole('button', { name: /^Time/ }).click();
    await page.getByRole('button', { name: '12:00', exact: true }).click();
    await page.getByRole('button', { name: '‹ back', exact: true }).click();
    await page.getByRole('button', { name: /^Vehicles/ }).click();
    const beforeBrowse = result.requests.length;
    await page.getByRole('textbox', { name: 'Find imported vehicle' }).fill('sultan');
    await page.waitForTimeout(500);
    assert.ok(!result.requests.slice(beforeBrowse).some((row) => row.entry?.startsWith('sultan.')), 'Browsing is metadata-only');
    const entry = manifest.entries['sultan.dff'];
    let failed = false;
    await page.route('**/' + entry.chunk, async (route) => {
      if (!failed && route.request().headers().range === `bytes=${entry.offset}-${entry.offset + entry.bytes - 1}`) {
        failed = true;
        await route.fulfill({ status: 503, body: 'Intentional proof outage', headers: { 'Access-Control-Allow-Origin': '*' } });
      } else await route.continue();
    });
    await page.getByRole('button', { name: 'Sultan Spawn', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Could not load sultan' }).waitFor({ timeout: 30000 });
    assert.equal(failed, true);
    assert.equal((await snapshot('failed-spawn')).vehicles.some((row) => row.model === 'sultan'), false);
    await page.unroute('**/' + entry.chunk);
    await spawn('sultan');
    const sultan = await snapshot('sultan-retry');
    assert.ok(sultan.geometry.some((row) => row.model === 'sultan' && row.vertices > 100 && row.texturedMeshes > 0));
    assert.ok(sultan.vehicles.some((row) => row.model === 'sultan' && row.authoredCollision && row.wheels === 4 && row.handling.mass > 0));
    assert.ok(result.requests.some((row) => row.entry === 'sultan.dff'));
    assert.ok(result.requests.some((row) => row.entry === 'sultan.txd'));
    await page.keyboard.press('F2');
    await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    await page.keyboard.down('KeyW'); await page.waitForTimeout(1000); await page.keyboard.up('KeyW');
    await snapshot('approached-sultan');
    await page.keyboard.down('Enter'); await page.waitForTimeout(100); await page.keyboard.up('Enter');
    await page.waitForTimeout(1500); await snapshot('after-enter');
    await page.waitForFunction(() => window.__opensaImportedVehicles.snapshot().active === 'sultan', null, { timeout: 30000 });
    const seated = await snapshot('sultan-seated');
    // Reverse into the street; forward at this authored location is blocked by the house fence.
    await page.keyboard.down('KeyS'); await page.waitForTimeout(3000); await page.keyboard.up('KeyS');
    const driven = await snapshot('sultan-driven');
    const original = seated.vehicles.find((row) => row.model === 'sultan');
    const moved = driven.vehicles.find((row) => row.uuid === original.uuid);
    const distance = Math.hypot(moved.position[0] - original.position[0], moved.position[1] - original.position[1]);
    assert.ok(distance > 1.5, `Selected imported car must drive (${distance}m)`);
    result.drivingDistance = distance;
    const cameraDistance = Math.hypot(...driven.camera.position.map((value, axis) => value - moved.position[axis]));
    assert.ok(cameraDistance > 2, 'Follow camera must clear the occupied imported chassis');
    result.drivingCameraDistance = cameraDistance;
    await page.screenshot({ path: path.join(output, 'sultan-driving.png'), style: '.sa-capture{visibility:hidden!important}' });
    await page.keyboard.down('Enter'); await page.waitForTimeout(100); await page.keyboard.up('Enter');
    await page.waitForFunction(() => window.__opensaImportedVehicles.snapshot().active === null);
    await openCars(); await spawn('banshee');
    const banshee = await snapshot('banshee-spawn');
    assert.ok(banshee.geometry.some((row) => row.model === 'banshee' && row.vertices > 100 && row.texturedMeshes > 0));
    assert.ok(!result.requests.some((row) => row.entry === 'dodo.dff'), 'Unselected aircraft must stay unfetched');
    await page.keyboard.press('F2');
    await page.screenshot({ path: path.join(output, 'imported-cars.png'), style: '.sa-capture{visibility:hidden!important}' });
    const warmStart = result.requests.length;
    await page.reload();
    await page.getByRole('button', { name: 'Run Extended SA [local only]', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__opensaImportedVehicles && window.__opensaMp), null, { timeout: 180000 });
    await page.waitForTimeout(3000);
    const warm = await snapshot('warm-boot');
    assert.ok(warm.assets.transfer.cacheHits > 0);
    await openCars();
    const typingBefore = await page.evaluate(() => window.__opensaMp.character().position);
    await page.getByRole('textbox', { name: 'Find imported vehicle' }).pressSequentially('sultan', { delay: 80 });
    const typingAfter = await page.evaluate(() => window.__opensaMp.character().position);
    assert.ok(Math.hypot(...typingAfter.map((value, axis) => value - typingBefore[axis])) < 0.05, 'Typing a car name must not move the character');
    await spawn('sultan');
    const warmCar = await snapshot('warm-sultan');
    assert.ok(warmCar.geometry.some((row) => row.model === 'sultan' && row.texturedMeshes > 0));
    assert.ok(!result.requests.slice(warmStart).some((row) => ['sultan.dff', 'sultan.txd'].includes(row.entry)), 'Warm car assets must come from persistent cache');
    assert.equal(result.errors.length, 0);
    result.checks = ['sparse cold boot', 'catalog browsing without model transfers', 'failed transfer leaves no fake car', 'retry loads authored model/textures/COL/handling', 'keyboard enter and drive with clear follow camera', 'search typing isolates gameplay keys', 'second imported car', 'unselected aircraft remains unfetched', 'warm persistent cache'];
    if (process.env.OPENSA_RESTORE_VEHICLE_PROOF_ENV === '1') {
      await page.keyboard.press('F2');
      await page.locator('input[placeholder="nickname"]').fill('vrestore' + Date.now().toString().slice(-6));
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.getByRole('button', { name: 'SPAWN', exact: true }).click();
      await page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout: 30000 });
      for (const command of ['/weather 18', '/wtime 20']) {
        const chat = page.locator('input[placeholder^="chat"]');
        await chat.fill(command); await chat.press('Enter'); await page.waitForTimeout(400);
      }
      result.restoredServerEnvironment = await page.evaluate(() => ({
        weather: window.__opensaMp.mp.weather(), minutes: window.__opensaMp.mp.worldTime(),
      }));
      assert.equal(result.restoredServerEnvironment.weather, 18);
      assert.ok(Math.abs(result.restoredServerEnvironment.minutes - 1200) < 2);
      await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await page.waitForFunction(() => window.__opensaMp.session().connection === 'closed');
      await page.waitForTimeout(1000);
    }
    result.complete = true;
    const evidence = { schemaVersion: 1, manifestSha256: result.manifestSha256, assets: [560, 429].map((id) => ({ category: 'vehicle', id, rendered: true, runtimeConnected: true, evidence: path.join(output, 'proof.json') })) };
    fs.writeFileSync(path.join(output, 'browser-evidence.json'), JSON.stringify(evidence, null, 2));
    log({ complete: true, checks: result.checks, errors: result.errors });
  } catch (error) {
    await snapshot('failure-state').catch(() => {});
    result.failure = String(error.stack || error); log({ failure: result.failure });
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    process.exitCode = 1;
  } finally {
    result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})();
