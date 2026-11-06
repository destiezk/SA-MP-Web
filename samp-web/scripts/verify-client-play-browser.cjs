/** Client gameplay slice: native default CJ, local class/RPC skins, animated bone props and follow camera.
 * Requires current packed assets, normal local stack and existing derby commands. Run sequentially.
 * OPENSA_PROOF_URL / OPENSA_BROWSER_EXECUTABLE / ENGINE_PROOF_OUTPUT_DIR override defaults.
 * Uses actual UI class selection, server commands, keyboard/pointer input and read-only diagnostics.
 * No transform, skin, collider or camera-policy injection is permitted by this proof.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-client-play-browser.cjs');
  console.log('Requires native CJ assets/client integration, local skin switching, follow-camera collision and compiled ordinary derby commands.');
  console.log('Run sequentially. Browser nickname starts erbonepeer so existing /erpeerskin selects this local client.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/client-play-browser).');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/client-play-browser');
fs.mkdirSync(dir, { recursive: true });
const result = { startedAt: new Date().toISOString(), nickname: 'erbonepeer' + Date.now().toString().slice(-6), commands: [], samples: [], cameraOrbits: [], errors: [] };
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  result.serverOracle = { executable: 'docker', args };
  return stdout;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => { result.errors.push(error.message); out({ pageerror: error.message }); });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = async (text) => {
    await wait((text) => [...document.querySelectorAll('button')].some((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0), text);
    await page.evaluate((text) => {
      const button = [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0);
      if (!button) throw new Error('Rendered enabled button disappeared: ' + text);
      button.click();
    }, text);
  };
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    save();
    await page.waitForTimeout(300);
  };
  const restoreEnvironment = async () => {
    if (!result.environment || result.environment.restored) return;
    await command('/wtime ' + Math.floor(result.environment.before.worldTime / 60) % 24);
    await command('/weather ' + result.environment.before.weather);
    result.environment.restored = true;
  };
  const sample = async (tag) => {
    const data = await page.evaluate(() => {
      const player = window.__opensaPlayerAttachments.localRoot;
      player.updateWorldMatrix(true, true);
      const model = player.children[0];
      const V = window.__opensaMarkers.camera.position.constructor;
      const inverse = player.matrixWorld.clone().invert();
      const skeletons = new Set();
      const tags = new Set();
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      const pose = [];
      let meshes = 0, texturedMeshes = 0, vertices = 0;
      model.traverse((node) => {
        if (node.isBone) {
          if (typeof node.userData.hanimId === 'number') tags.add(node.userData.hanimId);
          pose.push({ tag: node.userData.hanimId ?? null, name: node.name, quaternion: node.quaternion.toArray() });
        }
        if (!node.isSkinnedMesh) return;
        skeletons.add(node.skeleton);
        meshes++;
        if ((Array.isArray(node.material) ? node.material : [node.material]).some((material) => material.map)) texturedMeshes++;
        const positions = node.geometry.attributes.position;
        vertices += positions.count;
        const transform = inverse.clone().multiply(node.matrixWorld);
        for (let index = 0; index < positions.count; index++) {
          const point = node.getVertexPosition(index, new V()).applyMatrix4(transform);
          [point.x, point.y, point.z].forEach((value, axis) => { min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value); });
        }
      });
      const p = window.__opensaRadar.snapshot().origin;
      return {
        appearance: window.__opensaMp.appearance(),
        model: { uuid: model.uuid, name: model.name, nativeCj: model.userData.nativeCj === true, parts: model.children.map((child) => child.name), meshes, texturedMeshes, vertices, skeletons: skeletons.size, bones: [...skeletons].map((skeleton) => skeleton.bones.length), tags: [...tags].sort((a, b) => a - b), min, max, pose },
        camera: window.__opensaCamera.snapshot(),
        character: window.__opensaMp.character(),
        world: window.__opensaWorld.snapshot(),
        session: window.__opensaMp.session(),
        classInfo: window.__opensaMp.classInfo(),
        localId: window.__opensaMp.mp.localPlayerId(),
        bones: window.__opensaPlayerAttachments.snapshot(),
        radar: window.__opensaRadar.snapshot(),
        floor: p ? window.__opensaMp.raycast([p.x, p.y, p.z], [0, 0, -1], 4) : null,
      };
    });
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row);
    out(row);
    save();
    return row;
  };
  const shot = async (name) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  };
  const portrait = async (name) => {
    await command('/erterrainview');
    try { await shot(name); } finally { await command('/camoff'); }
  };
  const readySkin = async (skin) => wait((skin) => {
    const state = window.__opensaMp.appearance();
    return state.status === 'ready' && state.renderedSkin === skin;
  }, skin);
  const verifyBones = async (tag) => {
    await wait(() => window.__opensaPlayerAttachments.snapshot().filter((slot) => slot.playerId === window.__opensaMp.mp.localPlayerId() && slot.status === 'ready' && slot.visible).length === 2);
    await page.waitForTimeout(200);
    const errors = await page.evaluate(() => {
      const player = window.__opensaPlayerAttachments.localRoot;
      const root = window.__opensaPlayerAttachments.root;
      root.updateWorldMatrix(true, true);
      const camera = window.__opensaMarkers.camera;
      const M = camera.projectionMatrix.constructor, V = camera.position.constructor, Q = camera.quaternion.constructor;
      const errors = [];
      for (const slot of window.__opensaPlayerAttachments.snapshot().filter((slot) => slot.playerId === window.__opensaMp.mp.localPlayerId())) {
        const tag = slot.index === 8 ? 5 : 24;
        let bone = null;
        player.traverse((node) => { if (node.isBone && node.userData.hanimId === tag) bone = node; });
        if (!bone) throw new Error('Actual local HAnim bone missing: ' + tag);
        const scale = slot.index === 8 ? 1 : 1.2;
        const local = new M().compose(new V(slot.index === 8 ? 0.07 : 0, 0, 0), new Q(), new V(scale, scale, scale));
        const expected = new M().copy(root.matrixWorld).invert().multiply(bone.matrixWorld).multiply(local);
        errors.push({ index: slot.index, error: Math.max(...expected.elements.map((value, index) => Math.abs(value - slot.matrix[index]))) });
      }
      return errors;
    });
    assert.equal(errors.length, 2, tag + ': missing local bone props');
    assert.ok(errors.every((row) => row.error < 1e-4), tag + ': props retained a previous skin skeleton or wrong transform');
    result[tag] = errors;
    save();
  };
  const orbit = async (tag) => {
    await page.evaluate(() => document.activeElement?.blur());
    const rows = [];
    for (let step = 0; step < 24; step++) {
      await page.evaluate(() => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, movementX: 70, movementY: 0 })));
      await page.waitForTimeout(120);
      rows.push(await page.evaluate(() => window.__opensaCamera.snapshot()));
    }
    result.cameraOrbits.push({ tag, rows });
    save();
    const clipped = rows.filter((row) => row.lastQuery?.hit !== null && Number.isFinite(row.lastQuery?.hit) && row.lastQuery.hit < row.lastQuery.maxDistance - 0.1);
    assert.ok(clipped.length > 0, tag + ': no actual authored camera obstruction was exercised');
    for (const row of clipped) {
      assert.equal(row.near, 0.1, tag + ': follow near plane was not reduced');
      const actualDistance = Math.hypot(...row.position.map((value, axis) => value - row.lastQuery.origin[axis]));
      assert.ok(actualDistance <= Math.max(0, row.lastQuery.hit - 0.03) + 0.08, tag + ': camera remained beyond authored obstruction');
    }
    return clipped;
  };
  try {
    const start = Date.now();
    await page.goto(appUrl.href);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await click('OK');
    await page.waitForFunction(() => !!window.__opensaMp?.appearance && !!window.__opensaPlayerAttachments?.localRoot && !!window.__opensaCamera?.snapshot && !!window.__opensaRadar?.snapshot && !!window.__opensaWorld?.snapshot && !!window.__opensaMarkers?.camera, null, { timeout: 180000 });
    await page.waitForTimeout(250);
    await wait(() => window.__opensaMp.character().grounded);
    result.startupMs = Date.now() - start;
    const initial = await sample('offline-native-CJ');
    await shot('offline-native-CJ');
    assert.equal(initial.model.nativeCj, true, 'default player is still a fallback');
    assert.equal(initial.model.meshes, 5);
    assert.equal(initial.model.skeletons, 1);
    assert.deepEqual(initial.model.bones, [32]);
    assert.ok(initial.model.texturedMeshes === 5 && initial.model.max[2] - initial.model.min[2] > 1.5, 'native CJ outfit did not render upright textured geometry');
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.evaluate((name) => {
      const input = document.querySelector('input[placeholder="nickname"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, result.nickname);
    await page.waitForTimeout(100);
    await click('Connect');
    await wait(() => window.__opensaMp.classInfo()?.classId === 0);
    await readySkin(0);
    const class0 = await sample('class0-retained-CJ');
    assert.equal(class0.model.uuid, initial.model.uuid, 'class0 unnecessarily rebuilt retained CJ');
    for (let classId = 1; classId <= 5; classId++) {
      await click('▶');
      await wait((classId) => window.__opensaMp.classInfo()?.classId === classId, classId);
    }
    await readySkin(287);
    const class5 = await sample('class5-local-native287');
    assert.equal(class5.classInfo.ModelID, 287);
    assert.equal(class5.model.nativeCj, false);
    assert.ok(class5.model.meshes > 0 && class5.model.texturedMeshes > 0 && class5.model.uuid !== initial.model.uuid);
    await shot('class5-local-native287');
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    const before = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), worldTime: window.__opensaMp.mp.worldTime() }));
    result.environment = { before, restored: false };
    await command('/wtime 12');
    await command('/weather 0');
    await command('/erterrain');
    await page.waitForTimeout(1000);
    await command('/erbones');
    await verifyBones('native287-bone-props');
    await portrait('local-native287-bone-props');
    await command('/erpeerskin');
    await readySkin(300);
    await verifyBones('addon300-bone-props');
    const addon = await sample('own-RPC153-local-addon300');
    assert.ok(addon.model.meshes > 0 && addon.model.texturedMeshes > 0 && !addon.model.nativeCj);
    await portrait('local-addon300-bone-props');
    await orbit('native-world-follow-camera');
    await shot('native-follow-camera');
    await command('/erint5');
    await wait(() => window.__opensaWorld.snapshot().interior === 5 && window.__opensaWorld.snapshot().collision.loadingCells === 0);
    await page.waitForTimeout(1200);
    const inside = await sample('pizza-interior-local300');
    assert.ok(inside.floor && inside.floor.point[2] > 999 && inside.character.grounded);
    await orbit('interior-follow-camera');
    await shot('interior-follow-camera');
    await command('/erterrainview');
    await page.waitForTimeout(300);
    const scripted = await sample('script-camera-bypass');
    assert.equal(scripted.camera.script, true);
    const expectedScriptPosition = scripted.character.position.map((value, axis) => value + [4, -7, 2.5][axis]);
    assert.ok(Math.hypot(...scripted.camera.position.map((value, axis) => value - expectedScriptPosition[axis])) < 0.08, 'script camera did not honor exact server position');
    await page.waitForTimeout(600);
    const scriptLater = await sample('script-camera-bypass-held');
    assert.equal(scriptLater.camera.queryCount, scripted.camera.queryCount, 'scripted camera still ran follow collision sweeps');
    assert.ok(Math.hypot(...scriptLater.camera.position.map((value, axis) => value - scripted.camera.position[axis])) < 0.01);
    await command('/camoff');
    await wait((count) => window.__opensaCamera.snapshot().queryCount > count, scriptLater.camera.queryCount);
    await command('/erterrain');
    await command('/erboneoff');
    await restoreEnvironment();
    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed' && window.__opensaMp.appearance().status === 'default' && window.__opensaPlayerAttachments.snapshot().length === 0);
    const offline = await sample('disconnect-retained-CJ-restored');
    assert.equal(offline.model.uuid, initial.model.uuid);
    assert.equal(offline.model.nativeCj, true);
    assert.equal(offline.appearance.renderedSkin, 0);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.down('a');
    try { await page.waitForTimeout(400); } finally { await page.keyboard.up('a'); }
    await page.waitForTimeout(300);
    const walkedCj = await sample('offline-native-CJ-keyboard-walking');
    result.offlineCjMovement = Math.hypot(walkedCj.radar.origin.x - offline.radar.origin.x, walkedCj.radar.origin.y - offline.radar.origin.y);
    assert.ok(result.offlineCjMovement > 0.2, 'restored native CJ did not respond to real keyboard movement');
    assert.equal(walkedCj.model.uuid, initial.model.uuid, 'CJ walking replaced the retained model');
    assert.equal(walkedCj.character.grounded, true, 'restored CJ lost physical grounding while walking');
    assert.ok(walkedCj.floor && walkedCj.radar.origin.z - walkedCj.floor.point[2] > 0.65 && walkedCj.radar.origin.z - walkedCj.floor.point[2] < 1.3, 'restored CJ did not remain over actual native support');
    await shot('offline-native-CJ-restored-walking');
    const oracle = captureOracle();
    assert.ok(oracle.includes(result.nickname), 'independent server nickname missing');
    assert.ok(oracle.includes('/erpeerskin') && oracle.includes('[erpeerchange]'), 'independent own-skin command marker missing');
    assert.ok(oracle.includes('[erbones]') && oracle.includes('[erboneoff]'), 'independent bone command markers missing');
    assert.equal(result.errors.length, 0);
    result.completed = true;
    result.completedAt = new Date().toISOString();
    save();
    out({ completed: true, outputDir: dir, samples: result.samples.length });
  } catch (error) {
    result.failure = error.stack || String(error);
    await sample('failure-state').catch(() => {});
    await shot('failure').catch(() => {});
    try { await restoreEnvironment(); } catch (restoreError) { result.environmentRestoreFailure = String(restoreError); }
    try { captureOracle(); } catch (oracleError) { result.serverOracleFailure = String(oracleError); }
    save();
    out({ failure: result.failure });
    process.exitCode = 1;
  } finally { await browser.close(); }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
