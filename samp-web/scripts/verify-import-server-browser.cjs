/** Imported native vehicle and addon asset loading through ordinary SA-MP server RPCs.
 * No injected assets, state, transforms or session calls. Run sequentially after the offline proof.
 * Requires existing derby /erterrain /ervehattach /ervehmove /erattachclear /camoff commands.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/verify-import-server-browser.cjs');
  console.log('Ordinary browser UI connect/spawn plus existing server commands; verifies Mesa500 and PoliceLight1 addon18646 demand transfers, textured geometry and attachment lifecycle.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR. Run sequentially.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/import-server-browser');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use HTTP(S)');
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
assert.ok(manifest.entries, 'Run npm run import:gta -- --audit-only first');
const rangeIndex = new Map(Object.entries(manifest.entries).map(([name, entry]) => [
  `${entry.chunk}:bytes=${entry.offset}-${entry.offset + entry.bytes - 1}`, name,
]));
const selected = ['mesa.dff', 'mesa.txd', 'samp/policelight1.dff', 'samp/matcolours.txd'];
selected.forEach((name) => assert.ok(manifest.entries[name], 'Selected source entry missing: ' + name));
fs.mkdirSync(dir, { recursive: true });
const result = {
  startedAt: new Date().toISOString(), nickname: 'erimport' + Date.now().toString().slice(-6),
  manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
  scope: 'Native Mesa500 and addon PoliceLight1/18646 delivered by existing server RPCs; exact compressed Range requests, textured geometry, transformed attachment and cleanup. No broad vehicle physics parity claim.',
  commands: [], samples: [], requests: [], errors: [],
};
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const out = (value) => console.log(JSON.stringify(value));
const oracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  return stdout;
};

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const requestRows = new Map();
  let connected = false;
  let environment = null;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 240000);
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  page.on('request', (request) => {
    if (!request.url().includes('/games/')) return;
    const range = request.headers().range || null;
    const file = new URL(request.url()).pathname.split('/').pop();
    const row = { url: request.url(), range, entry: rangeIndex.get(`${file}:${range}`) || null, at: Date.now() };
    result.requests.push(row); requestRows.set(request, row);
  });
  page.on('response', async (response) => {
    const row = requestRows.get(response.request());
    if (!row) return;
    row.status = response.status();
    row.contentRange = response.headers()['content-range'] || null;
    row.contentLength = response.headers()['content-length'] || null;
  });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 35000 });
  const click = async (text) => {
    const button = page.getByRole('button', { name: text, exact: true });
    await button.waitFor({ timeout: 35000 }); await button.click();
  };
  const command = async (text) => {
    await page.locator('input[placeholder*="chat"]').fill(text);
    await page.locator('input[placeholder*="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(350);
  };
  const sample = async (tag) => {
    const snapshot = await page.evaluate(() => {
      const measure = (object) => {
        if (!object) return null;
        object.updateWorldMatrix(true, true);
        const row = { name: object.name, meshes: 0, vertices: 0, triangles: 0, texturedMeshes: 0, textureNames: [], position: object.position.toArray(), worldMatrix: object.matrixWorld.toArray(), fallback: false };
        object.traverse((node) => {
          if (/fallback/i.test(node.name)) row.fallback = true;
          const positions = node.geometry?.attributes?.position;
          if (!positions) return;
          row.meshes++; row.vertices += positions.count;
          row.triangles += (node.geometry.index?.count ?? positions.count) / 3;
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          if (materials.some((material) => material?.map)) row.texturedMeshes++;
          materials.forEach((material) => { if (material?.map) row.textureNames.push(material.map.name); });
        });
        return row;
      };
      const pool = [...window.__opensaMp.mp.vehiclesOf().values()];
      const vehicle = pool.find((row) => row.ModelID === 500);
      const objects = window.__opensaObjects.snapshot();
      const object = objects.find((row) => row.modelId === 18646);
      const vehicleRoot = vehicle ? window.__opensaObjects.vehicleRootOf(vehicle.VehicleID) : null;
      const objectRoot = object ? window.__opensaObjects.root.children.find((node) => node.name === 'ServerObject:' + object.id) : null;
      const vehicleGeometry = measure(vehicleRoot);
      const objectGeometry = measure(objectRoot);
      let attachmentError = null;
      if (vehicleRoot && objectRoot && object?.attachment.status === 'resolved') {
        const M = vehicleRoot.matrixWorld.constructor;
        const expected = vehicleRoot.matrixWorld.clone().multiply(new M().makeTranslation(0, 1, 1.5));
        attachmentError = Math.max(...expected.elements.map((value, index) => Math.abs(value - objectRoot.matrixWorld.elements[index])));
      }
      return { assets: window.__opensaAssets.snapshot(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), vehicle, object, vehicleGeometry, objectGeometry, attachmentError };
    });
    const row = { tag, at: new Date().toISOString(), ...snapshot };
    result.samples.push(row); save();
    out({ tag, assets: row.assets, vehicleId: row.vehicle?.VehicleID, vehicleGeometry: row.vehicleGeometry, objectGeometry: row.objectGeometry, attachmentError: row.attachmentError });
    return row;
  };
  const screenshot = async (name) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  };
  const assertGeometry = (row, label, minimum) => {
    assert.ok(row && row.vertices > minimum && row.texturedMeshes > 0, label + ': authored textured geometry is missing');
    assert.equal(row.fallback, false, label + ': unexpected placeholder geometry');
  };
  try {
    await page.goto(appUrl.href);
    await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaAssets && window.__opensaMp && window.__opensaObjects), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.nickname);
    await click('Connect'); connected = true;
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    await command('/erterrain');
    await wait(() => window.__opensaMp.character().grounded);
    const before = await sample('connected-before-server-request');
    assert.ok(!before.vehicle && !before.object, 'Proof models must not exist before server command');
    assert.equal(before.assets.indexed, true);
    assert.equal(before.assets.transfer.fallbackChunks, 0);
    assert.ok(!result.requests.some((row) => selected.includes(row.entry)), 'Server proof assets must remain unfetched before command');
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/wtime 12'); await command('/weather 0');
    await command('/ervehattach');
    await wait(() => {
      const object = window.__opensaObjects.snapshot().find((row) => row.modelId === 18646 && row.attachment.status === 'resolved');
      const vehicle = [...window.__opensaMp.mp.vehiclesOf().values()].find((row) => row.ModelID === 500);
      const vehicleRoot = vehicle && window.__opensaObjects.vehicleRootOf(vehicle.VehicleID);
      const objectRoot = object && window.__opensaObjects.root.children.find((node) => node.name === 'ServerObject:' + object.id);
      let vehicleVertices = 0, objectVertices = 0;
      vehicleRoot?.traverse((node) => { vehicleVertices += node.geometry?.attributes?.position?.count || 0; });
      objectRoot?.traverse((node) => { objectVertices += node.geometry?.attributes?.position?.count || 0; });
      return vehicleVertices > 100 && objectVertices > 3;
    });
    await page.waitForTimeout(500);
    const loaded = await sample('server-created-native-car-and-addon-attachment');
    assertGeometry(loaded.vehicleGeometry, 'Mesa500', 100);
    assertGeometry(loaded.objectGeometry, 'PoliceLight1/18646', 3);
    assert.ok(loaded.attachmentError < 1e-4, 'Attachment must match the actual loaded native vehicle transform');
    for (const name of selected) {
      const request = result.requests.find((row) => row.entry === name);
      assert.ok(request, 'Server request must fetch previously absent ' + name);
      assert.equal(request.status, 206, 'Exact compressed entry must use HTTP206: ' + name);
      const entry = manifest.entries[name];
      assert.equal(request.contentRange, `bytes ${entry.offset}-${entry.offset + entry.bytes - 1}/${manifest.chunks.models.concat(manifest.chunks.textures).find((row) => row.file === entry.chunk).bytes}`);
    }
    assert.equal(loaded.assets.transfer.fallbackChunks, 0);
    await screenshot('server-native-mesa-addon');
    await command('/ervehmove'); await page.waitForTimeout(500);
    const moved = await sample('server-transformed-native-vehicle');
    assert.equal(moved.vehicle.VehicleID, loaded.vehicle.VehicleID);
    assert.ok(moved.vehicleGeometry.position[0] > loaded.vehicleGeometry.position[0] + 3.9, 'Server vehicle position RPC must move the authored root');
    assert.ok(moved.attachmentError < 1e-4, 'Attachment must follow server transform using the actual vehicle root');
    await screenshot('server-mesa-moved-attachment');
    await command('/erattachclear'); await command('/camoff');
    await wait(() => !window.__opensaObjects.snapshot().some((row) => row.modelId === 18646) && ![...window.__opensaMp.mp.vehiclesOf().values()].some((row) => row.ModelID === 500));
    const cleared = await sample('server-destroy-removes-car-and-addon');
    assert.ok(!cleared.vehicleGeometry && !cleared.objectGeometry);
    await command('/wtime ' + Math.floor(environment.time / 60) % 24); await command('/weather ' + environment.weather); environment = null;
    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed'); connected = false;
    await sample('ordinary-ui-disconnect');
    await page.waitForTimeout(600);
    const logs = oracle();
    for (const marker of [`[join] ${result.nickname}`, '[ervehattach] ', '[ervehmove] ', '[erattachclear] ', `[part] ${result.nickname}`])
      assert.ok(logs.includes(marker), 'Server oracle missing ' + marker);
    assert.equal(result.errors.length, 0, 'Browser must not report uncaught exceptions');
    result.complete = true;
    const evidence = { schemaVersion: 1, manifestSha256: result.manifestSha256, assets: [
      { category: 'vehicle', id: 500, rendered: true, runtimeConnected: true, evidence: path.join(dir, 'proof.json') },
      { category: 'addon-object', id: 18646, rendered: true, runtimeConnected: true, evidence: path.join(dir, 'proof.json') },
    ] };
    fs.writeFileSync(path.join(dir, 'browser-evidence.json'), JSON.stringify(evidence, null, 2));
    out({ complete: true, rangeModels: selected, errors: result.errors });
  } catch (error) {
    result.failure = error.stack || String(error); out({ failure: result.failure });
    await sample('failure-state').catch(() => {}); await screenshot('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    if (connected) {
      await command('/erattachclear').catch(() => {}); await command('/camoff').catch(() => {});
      if (environment) {
        await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {});
        await command('/weather ' + environment.weather).catch(() => {});
      }
      await click('Disconnect').catch(() => {});
      await wait(() => window.__opensaMp.session().connection === 'closed').catch(() => {});
      await page.waitForTimeout(600);
      try { oracle(); } catch (error) { result.cleanupOracleFailure = String(error); process.exitCode = 1; }
    }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})();
