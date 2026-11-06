/**
 * Engine readiness browser proof against the running local stack.
 * From samp-web/, finish shared-server headless proofs sequentially first:
 *   npm run proof:engine
 * Then run this verifier with the rebuilt original-extend assets, OpenSA web
 * (:5173), asset server (:3001), WebSocket bridge (:8765), and derby (:7777):
 *   node scripts/verify-engine-browser.cjs | tee /tmp/engine-browser-proof.log
 * Derby must include /erint5 /erint0 /objmatnative /objtext /objmath /ermatcam
 * and /camoff. Requires the sibling opensa-main Playwright installation.
 *
 * Checks actual visible red/green material and text/background pixels, sparse
 * initial materials, native interior streaming/collider revisions, feet-floor
 * contact, real keyboard movement, repeated transitions, and disconnect cleanup.
 * The floor probe deliberately uses player z minus 6: the diagnostic hook adds
 * a 6m ceiling margin, which must be cancelled when probing an interior floor.
 * Startup uses a fresh browser context; it does not flush OS or network caches.
 *
 * OPENSA_PROOF_URL overrides http://localhost:5173. OPENSA_BROWSER_EXECUTABLE
 * selects a browser; otherwise use installed macOS Brave or Playwright default.
 * ENGINE_PROOF_OUTPUT_DIR overrides /tmp/engine-readiness-browser (created).
 * Outputs er-browser-proof.json, er-materials.png, er-material-text.png,
 * er-interior.png, er-{red,green,baseline,text}-door.png; failures also capture
 * er-browser-failure.png. Stdout contains JSON diagnostics; failures exit nonzero.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const outputDir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/engine-readiness-browser');
fs.mkdirSync(outputDir, { recursive: true });
const proofUrl = process.env.OPENSA_PROOF_URL || 'http://localhost:5173';
const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
// Hide only the pointer-lock prompt while capturing; leave gameplay/UI intact.
const screenshotStyle = '.sa-capture { visibility: hidden !important; }';
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const result = { startedAt: new Date().toISOString(), samples: [], commands: [], errors: [], crops: {} };
const output = value => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(outputDir, 'er-browser-proof.json'), JSON.stringify(result, null, 2));
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  page.on('pageerror', error => { result.errors.push(error.message); output({ pageerror: error.message }); });
  const wait = fn => page.waitForFunction(fn, null, { timeout: 30000 });
  const click = text => page.evaluate(text => [...document.querySelectorAll('button')].find(b => b.textContent.trim().toLowerCase() === text.toLowerCase())?.click(), text);
  const command = async text => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    await page.waitForTimeout(500);
  };
  const dismiss = async () => { await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click()); await page.waitForTimeout(100); };
  const snapshot = async tag => {
    // probeGround adds a 6m anti-burial margin; subtract it to cast from the feet, below indoor ceilings.
    const data = await page.evaluate(() => ({ world: window.__opensaWorld.snapshot(), objects: window.__opensaObjects.snapshot(), radar: window.__opensaRadar.snapshot(), session: window.__opensaMp.session(), rigs: window.__opensaRigs?.snapshot?.() ?? null, floor: (() => { const p = window.__opensaRadar.snapshot().origin; return p ? window.__opensaMp.probeGround(p.x, p.y, p.z - 6) : null; })() }));
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row); output(row); save(); return row;
  };
  const objectBounds = async id => page.evaluate(id => {
    const object = window.__opensaObjects.root.children.find(o => o.name === `ServerObject:${id}`);
    const camera = window.__opensaMarkers.camera;
    const V = camera.position.constructor;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    object.updateWorldMatrix(true, true); camera.updateMatrixWorld();
    object.traverse(node => {
      if (!node.isMesh || !node.geometry) return;
      node.geometry.computeBoundingBox(); const b = node.geometry.boundingBox;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        const p = new V(x, y, z).applyMatrix4(node.matrixWorld).project(camera);
        if (p.z < -1 || p.z > 1) continue;
        const sx = (p.x + 1) * innerWidth / 2, sy = (1 - p.y) * innerHeight / 2;
        left = Math.min(left, sx); right = Math.max(right, sx); top = Math.min(top, sy); bottom = Math.max(bottom, sy);
      }
    });
    left = Math.max(0, Math.floor(left)); top = Math.max(0, Math.floor(top)); right = Math.min(innerWidth, Math.ceil(right)); bottom = Math.min(innerHeight, Math.ceil(bottom));
    return { x: left, y: top, width: right - left, height: bottom - top };
  }, id);
  const crop = async (id, name) => {
    const clip = await objectBounds(id); assert.ok(clip.width > 5 && clip.height > 5, `object ${id} outside camera`);
    const bytes = await page.screenshot({ style: screenshotStyle, path: path.join(outputDir, `er-${name}.png`), clip });
    const colors = await page.evaluate(async base64 => {
      const img = new Image(); img.src = 'data:image/png;base64,' + base64; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0); const data = ctx.getImageData(0, 0, img.width, img.height).data;
      let red = 0, green = 0, white = 0, navy = 0;
      for (let i = 0; i < data.length; i += 4) { const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r > 20 && g < r * .15 && b < r * .15) red++;
        if (g > 20 && r < g * .15 && b < g * .15) green++;
        if (r > 200 && g > 200 && b > 200) white++;
        if (b > r * 1.7 && b > g * 1.2 && b > 25) navy++;
      }
      return { red, green, white, navy };
    }, bytes.toString('base64'));
    result.crops[name] = { clip, colors }; output({ crop: name, clip, colors }); save(); return colors;
  };
  try {
    const loadStart = Date.now();
    await page.goto(proofUrl);
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500); await click('OK');
    await page.waitForFunction(() => !!window.__opensaWorld && !!window.__opensaObjects && !!window.__opensaMp, null, { timeout: 180000 });
    result.coldStartupMs = Date.now() - loadStart;
    result.heapAfterLoad = await cdp.send('Runtime.getHeapUsage');
    await dismiss();
    await page.locator('input[placeholder="nickname"]').fill('erweb' + Date.now().toString().slice(-6));
    await page.waitForTimeout(100); await click('Connect');
    await wait(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'SPAWN'));
    await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    await page.waitForTimeout(1500); await command('/erint0');
    await wait(() => { const s = window.__opensaWorld.snapshot(), p = window.__opensaRadar.snapshot().origin; return s.interior === 0 && s.streaming.loadedCells > 0 && s.collision.bodies > 0 && p && Math.abs(p.x - 2495) < 2; });
    await page.waitForTimeout(1500); await snapshot('exterior');
    await page.getByRole('button', { name: /click to play/i }).click();
    await command('/objmatnative'); await command('/ermatcam');
    await wait(() => { const o = window.__opensaObjects.snapshot().filter(o => o.modelId === 1502); return o.length === 3 && o.some(o => o.materials.some(m => m.slot === 1 && m.targets > 0 && m.color === 0xff0000 && m.texture)) && o.some(o => o.materials.some(m => m.slot === 1 && m.targets > 0 && m.color === 0x00ff00 && m.texture)); });
    const materials = await snapshot('native-materials');
    const red = materials.objects.find(o => o.materials.some(m => m.color === 0xff0000));
    const green = materials.objects.find(o => o.materials.some(m => m.color === 0x00ff00));
    const baseline = materials.objects.find(o => o.modelId === 1502 && o.materials.length === 0);
    assert.ok(red && green && baseline); assert.notEqual(red.id, green.id);
    await dismiss(); await page.screenshot({ style: screenshotStyle, path: path.join(outputDir, 'er-materials.png') });
    assert.ok((await crop(red.id, 'red-door')).red > 20, 'red material has no rendered red pixels');
    assert.ok((await crop(green.id, 'green-door')).green > 20, 'green initial material has no rendered green pixels');
    await crop(baseline.id, 'baseline-door');
    await command('/objtext');
    await wait(() => window.__opensaObjects.snapshot().some(o => o.materials.some(m => m.text === 'SA-MP\nMATERIAL TEXT' && m.targets > 0)));
    const text = await snapshot('material-text');
    assert.ok(text.objects.find(o => o.id === green.id).materials.some(m => m.color === 0x00ff00));
    assert.equal(text.objects.find(o => o.id === baseline.id).materials.length, 0);
    const textPixels = await crop(red.id, 'text-door'); assert.ok(textPixels.white > 20 && textPixels.navy > 20, 'text glyph/background pixels missing');
    await page.screenshot({ style: screenshotStyle, path: path.join(outputDir, 'er-material-text.png') });
    await command('/objmath'); await wait(() => !window.__opensaObjects.snapshot().some(o => o.modelId === 1502));
    await command('/camoff'); await command('/erint5');
    await wait(() => { const s = window.__opensaWorld.snapshot(), p = window.__opensaRadar.snapshot().origin; return s.interior === 5 && s.streaming.revision === s.revision && s.collision.revision === s.revision && s.streaming.objects > 0 && s.collision.bodies > 0 && p && Math.abs(p.x - 372.35) < 2 && p.z > 999; });
    await page.waitForTimeout(2000);
    const inside = await snapshot('pizza-interior'); assert.ok(inside.floor && inside.floor > 999 && inside.floor < 1003);
    assert.ok(Math.abs(inside.radar.origin.z - inside.floor) < 3, 'player fell through interior floor');
    await dismiss(); await page.screenshot({ style: screenshotStyle, path: path.join(outputDir, 'er-interior.png') });
    await page.evaluate(() => { document.activeElement?.blur(); [...document.querySelectorAll('button')].find(b => b.textContent.trim().toLowerCase() === 'click to play')?.click(); });
    await page.keyboard.down('w'); await page.waitForTimeout(400); await page.keyboard.up('w'); await page.waitForTimeout(400);
    const moved = await snapshot('interior-movement');
    result.interiorMovement = Math.hypot(moved.radar.origin.x - inside.radar.origin.x, moved.radar.origin.y - inside.radar.origin.y);
    assert.ok(result.interiorMovement > .05, 'no real movement inside interior');
    assert.ok(moved.radar.origin.z > 999 && moved.floor > 999);
    await command('/erint0'); await command('/erint5'); await command('/erint0');
    await wait(() => { const s = window.__opensaWorld.snapshot(), p = window.__opensaRadar.snapshot().origin; return s.interior === 0 && s.streaming.revision === s.revision && s.collision.revision === s.revision && p && Math.abs(p.x - 2495) < 2 && p.z < 100; });
    await page.waitForTimeout(1000); const restored = await snapshot('exterior-restored'); assert.ok(restored.world.revision >= inside.world.revision + 3);
    await command('/erint5'); await wait(() => window.__opensaWorld.snapshot().interior === 5);
    await click('Disconnect'); await wait(() => { const s = window.__opensaWorld.snapshot(); return window.__opensaMp.session().connection === 'closed' && s.interior === 0 && s.streaming.revision === s.revision && s.collision.revision === s.revision; });
    const offline = await snapshot('disconnect-reset'); assert.equal(offline.objects.length, 0); assert.ok(offline.floor === null || offline.floor < 999, 'interior floor collision survived disconnect');
    result.heapAfterProof = await cdp.send('Runtime.getHeapUsage');
    const ping = Date.now(); assert.equal(await page.evaluate(() => 1 + 1), 2); result.evaluateLatencyMs = Date.now() - ping;
    assert.equal(result.errors.length, 0);
    result.completed = true; save(); output({ completed: true, coldStartupMs: result.coldStartupMs, evaluateLatencyMs: result.evaluateLatencyMs });
  } catch (error) {
    await snapshot('failure-state').catch(() => {}); result.failure = error.stack || String(error); save(); output({ failure: result.failure }); await page.screenshot({ style: screenshotStyle, path: path.join(outputDir, 'er-browser-failure.png') }).catch(() => {}); process.exitCode = 1;
  } finally { await browser.close(); }
})().catch(error => { output({ fatal: error.stack }); process.exitCode = 1; });
