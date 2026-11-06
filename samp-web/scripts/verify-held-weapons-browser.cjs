/** Actual two-browser SA-MP held-weapon/IK proof. All gameplay changes use UI,
 * server natives and ordinary pointer/keyboard input; scene inspection is read-only.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-held-weapons-browser.cjs');
  console.log('Existing local app/assets/bridge/derby. Two actual browser players; held native weapons, pointer aim pitch, fire/reload/walk, appearance/stream/death/disconnect lifecycle. Run sequentially.');
  console.log('Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. HELD_PROOF_BASELINE=1 captures prior presentation only.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/held-weapons-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
const ranges = new Map(Object.entries(manifest.entries).map(([name, row]) => [`${row.chunk}:bytes=${row.offset}-${row.offset + row.bytes - 1}`, name]));
const result = { startedAt: new Date().toISOString(), localName: 'wskilluser' + suffix, peerName: 'wskillpeer' + suffix, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), scope: 'Bounded native held-weapon meshes and aim direction under real SA-MP state; local fire/reload, remote aim and appearance lifecycle. No remote reload event or full native task parity claim.', commands: [], samples: [], cases: [], requests: [], errors: [] };
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const out = (row) => console.log(JSON.stringify(row));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(dir, 'server-oracle.log'), logs); return logs; };
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [local, peer] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  // The client's mouse-button source reconciles `buttons` on every pointer event, so a held aim (RMB = 2) must be
  // carried by every later move/down/up (a bare event reads as "all buttons released"). The mask is tracked per page.
  const buttonMasks = new Map();
  const pointer = (page, type, button) => {
    const bit = button === 0 ? 1 : button === 2 ? 2 : 0; let mask = buttonMasks.get(page) ?? 0;
    if (type === 'pointerdown') mask |= bit; else mask &= ~bit; buttonMasks.set(page, mask);
    return page.evaluate(([type, button, buttons]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, buttons, pointerType: 'mouse', pointerId: 1, isPrimary: true })), [type, button, mask]);
  };
  const move = (page, movementX, movementY) => page.evaluate(([movementX, movementY, buttons]) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons, pointerType: 'mouse', pointerId: 1, isPrimary: true, movementX, movementY })), [movementX, movementY, buttonMasks.get(page) ?? 0]);
  // Input is frame-polled and suspended while the page is hidden/unfocused: foreground the acting page first.
  const focusPage = async (page) => { await page.bringToFront(); await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable()); };
  const command = async (page, text) => { await page.locator('input[placeholder*="chat"]').fill(text); await page.locator('input[placeholder*="chat"]').press('Enter'); result.commands.push({ who: page === local ? 'local' : 'peer', text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300); };
  const snapshot = (page) => page.evaluate(() => ({ combat: window.__opensaCombat.snapshot(), held: window.__opensaHeldWeapons?.snapshot() ?? null, rigs: window.__opensaRigs?.snapshot() ?? null, rig: window.__opensaMp.rigPose(), character: window.__opensaMp.character(), vitals: window.__opensaMp.vitals(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), camera: window.__opensaCamera.snapshot() }));
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), local: await snapshot(local), peer: await snapshot(peer) }; result.samples.push(row); save(); out({ tag, localWeapon: row.local.held?.local?.heldWeapon, remote: row.peer.held?.remote.map((item) => ({ playerId: item.playerId, status: item.heldWeapon.status, weaponId: item.heldWeapon.weaponId, aimIK: item.aimIK })) }); return row; };
  const screenshot = (page, name) => page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const setPitch = async (pitch) => {
    await focusPage(local); await local.evaluate(() => document.activeElement?.blur()); if (!((buttonMasks.get(local) ?? 0) & 2)) await pointer(local, 'pointerdown', 2);
    for (let step = 0; step < 8; step++) {
      const actual = await local.evaluate(() => { const camera = window.__opensaMarkers.camera; const direction = camera.getWorldDirection(camera.position.clone()); return Math.asin(Math.max(-1, Math.min(1, direction.y))); });
      if (Math.abs(actual - pitch) < .012) return actual;
      await move(local, 0, -(pitch - actual) / .004); await local.waitForTimeout(140);
    }
    throw new Error('Actual pointer camera pitch failed to converge: ' + pitch);
  };
  const geometry = (page, who, expectedDirection = null) => page.evaluate(({ who, expectedDirection, localName }) => {
    const scene = window.__opensaMarkers.entityRoot;
    const camera = window.__opensaMarkers.camera;
    const facade = window.__opensaHeldWeapons.snapshot();
    const presentation = who === 'local' ? facade.local : facade.remote.find((row) => row.playerId === who);
    if (!presentation) return { absent: true };
    const held = presentation.heldWeapon ?? presentation;
    const ped = scene.getObjectByProperty('uuid', presentation.pedUuid) ?? scene.children.find((child) => child.name === (who === 'local' ? 'Character' : 'RemotePlayer:' + localName));
    if (!ped) return { absent: true, held };
    scene.updateWorldMatrix(true, true);
    const M = scene.matrixWorld.constructor;
    const desired = expectedDirection ?? camera.getWorldDirection(camera.position.clone()).toArray();
    const rows = held.instances.map((instance) => {
      const object = scene.getObjectByProperty('uuid', instance.uuid);
      if (!object) return { missing: true, instance };
      let hand = null;
      ped.traverse((node) => { if (node.isBone && node.userData.hanimId === instance.boneTag) hand = node; });
      if (!hand) return { missingHand: true, instance };
      const bind = new M();
      if (instance.hand === 'left') bind.makeRotationX(Math.PI).multiply(new M().makeTranslation(.04, -.05, 0));
      const expected = hand.matrixWorld.clone().multiply(bind);
      const matrixError = Math.max(...object.matrixWorld.elements.map((value, i) => Math.abs(value - expected.elements[i])));
      const e = object.matrixWorld.elements;
      const axis = [e[0], e[1], e[2]]; const length = Math.hypot(...axis); const normalized = axis.map((value) => value / length);
      const axisErrorDegrees = Math.acos(Math.max(-1, Math.min(1, normalized.reduce((sum, value, i) => sum + value * desired[i], 0)))) * 180 / Math.PI;
      let meshCount = 0; let vertices = 0; let textures = 0; const points = [];
      object.traverse((node) => {
        if (!node.isMesh) return;
        meshCount++; const positions = node.geometry?.attributes.position; vertices += positions?.count ?? 0;
        const materials = Array.isArray(node.material) ? node.material : [node.material]; textures += materials.filter((material) => material?.map?.image).length;
        if (!positions) return;
        for (let i = 0; i < positions.count; i++) {
          const point = camera.position.clone().fromBufferAttribute(positions, i).applyMatrix4(node.matrixWorld).project(camera);
          if (point.z > -1 && point.z < 1) points.push([(point.x + 1) * 640, (1 - point.y) * 400]);
        }
      });
      return { hand: instance.hand, boneTag: instance.boneTag, uuid: object.uuid, visible: object.visible, matrixError, axis: normalized, desired, axisErrorDegrees, meshCount, vertices, textures, worldMatrix: object.matrixWorld.toArray(), actualHandMatrix: hand.matrixWorld.toArray(), projectedBounds: points.length ? { minX: Math.min(...points.map((point) => point[0])), maxX: Math.max(...points.map((point) => point[0])), minY: Math.min(...points.map((point) => point[1])), maxY: Math.max(...points.map((point) => point[1])) } : null };
    });
    return { held, aimIK: presentation.aimIK ?? null, rows, desired };
  }, { who, expectedDirection, localName: result.localName });
  const closeShot = async (page, name, measured) => {
    const boxes = measured.rows?.map((row) => row.projectedBounds).filter(Boolean) ?? [];
    if (!boxes.length) { await screenshot(page, name); return; }
    const centerX = (Math.min(...boxes.map((box) => box.minX)) + Math.max(...boxes.map((box) => box.maxX))) / 2;
    const centerY = (Math.min(...boxes.map((box) => box.minY)) + Math.max(...boxes.map((box) => box.maxY))) / 2;
    const width = 560; const height = 450;
    const clip = { x: Math.max(0, Math.min(1280 - width, centerX - width / 2)), y: Math.max(0, Math.min(800 - height, centerY - height / 2)), width, height };
    await page.screenshot({ path: path.join(dir, name + '.png'), clip, style: '.sa-capture{visibility:hidden!important}' });
  };
  const checkGeometry = (measured, count, aiming, label) => {
    assert.equal(measured.held?.status, 'ready', label + ': native asset must be ready');
    assert.equal(measured.rows?.length, count, label + ': actual held instance count');
    for (const item of measured.rows) {
      assert.ok(!item.missing && !item.missingHand, label + ': actual held object and HAnim hand must exist');
      assert.ok(item.visible && item.meshCount > 0 && item.vertices > 20 && item.textures > 0, label + ': actual textured native mesh required');
      assert.ok(item.matrixError < 1e-4, label + ': native hand binding matrix mismatch ' + item.matrixError);
      if (aiming) assert.ok(item.axisErrorDegrees < 3, label + ': actual native barrel must follow aim direction: ' + item.axisErrorDegrees);
    }
  };
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ nickname, message: error.message, stack: error.stack }); save(); });
    const requestRows = new Map();
    page.on('request', (request) => { if (!request.url().includes('/games/')) return; const range = request.headers().range; const file = new URL(request.url()).pathname.split('/').pop(); const row = { who: nickname, url: request.url(), range: range || null, entry: ranges.get(`${file}:${range}`) || null }; result.requests.push(row); requestRows.set(request, row); });
    page.on('response', (response) => { const row = requestRows.get(response.request()); if (row) row.status = response.status(); });
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
    await click(page, 'Run Extended SA [local only]'); const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaCombat && window.__opensaMp?.rigPose), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned'); await command(page, '/wskillsetup');
    await wait(page, () => window.__opensaMp.character().grounded && window.__opensaCombat.snapshot().weaponSkill?.weaponId === 22);
  };
  let environment = null;
  try {
    await Promise.all([boot(local, result.localName), boot(peer, result.peerName)]);
    let row = await sample('initial'); result.localId = row.local.localId; result.peerId = row.peer.localId;
    environment = await local.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(local, '/weather 0'); await command(local, '/wtime 12'); await command(peer, '/freeze'); await command(peer, '/heldview');
    await local.evaluate(() => document.activeElement?.blur()); await pointer(local, 'pointerdown', 2); await local.waitForTimeout(900);
    await screenshot(local, 'initial-local-aim'); await screenshot(peer, 'initial-peer-observer');
    if (process.env.HELD_PROOF_BASELINE === '1') { await sample('baseline-aim'); result.baselineOnly = true; result.complete = true; }
    else {
      assert.ok(row.local.held, 'Held-weapon diagnostic hook missing; integration must land before acceptance');
      const families = [
        { label: 'pistol-poor', weapon: 22, skill: 0, level: 0, count: 1 },
        { label: 'pistol-pro-dual', weapon: 22, skill: 0, level: 1000, count: 2 },
        { label: 'rifle-m4', weapon: 31, skill: 8, level: 1000, count: 1 },
        { label: 'pump-shotgun', weapon: 25, skill: 3, level: 1000, count: 1 },
      ];
      for (const family of families) {
        await pointer(local, 'pointerup', 2); await command(local, `/wskill ${family.skill} ${family.level}`);
        await command(local, '/resetw'); await command(local, `/erwep ${family.weapon} 200`); await command(local, `/armed ${family.weapon}`);
        await wait(local, (weapon) => { const row = window.__opensaHeldWeapons.snapshot().local; return row.heldWeapon.weaponId === weapon && row.heldWeapon.status === 'ready'; }, family.weapon);
        await wait(peer, ([id, weapon]) => window.__opensaHeldWeapons.snapshot().remote.some((row) => row.playerId === id && row.heldWeapon.weaponId === weapon && row.heldWeapon.status === 'ready'), [result.localId, family.weapon]);
        await command(local, '/heldcheck');
        const poses = [];
        for (const [label, pitch] of [['up', .4], ['down', -.4]]) {
          await setPitch(pitch); await local.waitForTimeout(500);
          const own = await geometry(local, 'local'); const observer = await geometry(peer, result.localId, own.desired);
          checkGeometry(own, family.count, true, family.label + '-' + label + '-local');
          checkGeometry(observer, family.count, true, family.label + '-' + label + '-remote');
          poses.push({ label, pitch, own, observer });
          await closeShot(local, family.label + '-' + label + '-local', own); await closeShot(peer, family.label + '-' + label + '-remote', observer);
          await sample(family.label + '-' + label);
        }
        await setPitch(.4); const before = await snapshot(local);
        await pointer(local, 'pointerdown', 0); await local.waitForTimeout(100); await pointer(local, 'pointerup', 0);
        await wait(local, (count) => window.__opensaCombat.snapshot().shots.length > count, before.combat.shots.length);
        const fired = await sample(family.label + '-fire');
        const firedGeometry = await geometry(local, 'local'); checkGeometry(firedGeometry, family.count, true, family.label + '-fire');
        let reload = null;
        if (family.weapon !== 25) {
          await local.waitForTimeout(1100); await local.evaluate(() => document.activeElement?.blur());
          await local.keyboard.down('KeyR'); await local.waitForTimeout(90); await local.keyboard.up('KeyR');
          await wait(local, () => window.__opensaCombat.snapshot().weapon.reloading);
          reload = await sample(family.label + '-reload');
          const measured = await geometry(local, 'local'); checkGeometry(measured, family.count, false, family.label + '-reload'); await closeShot(local, family.label + '-reload-local', measured);
          await wait(local, () => !window.__opensaCombat.snapshot().weapon.reloading);
        }
        result.cases.push({ family, poses, fired: fired.local.combat.weaponPresentation, firedGeometry, reload: reload?.local.combat.weaponPresentation ?? null }); save();
      }
      await setPitch(.2); const walkStart = await snapshot(local); await local.keyboard.down('KeyW'); await local.waitForTimeout(500);
      const walking = await snapshot(local); const walkingGeometry = await geometry(local, 'local'); await local.keyboard.up('KeyW');
      assert.ok(Math.hypot(walking.character.position[0] - walkStart.character.position[0], walking.character.position[1] - walkStart.character.position[1]) > .2, 'Actual keyboard walking must continue under aim');
      checkGeometry(walkingGeometry, 1, true, 'walking-aim'); await local.waitForTimeout(300);
      const remoteWalkingGeometry = await geometry(peer, result.localId, walkingGeometry.desired); checkGeometry(remoteWalkingGeometry, 1, true, 'remote-walking-aim');
      result.walking = { before: walkStart.character, after: walking.character, geometry: walkingGeometry, remoteGeometry: remoteWalkingGeometry }; save();
      await pointer(local, 'pointerup', 2); await command(local, '/armed 0');
      await wait(local, () => window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'hidden');
      await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((row) => row.playerId === id && row.heldWeapon.status === 'hidden'), result.localId);
      await sample('unarmed-hides-local-and-remote');
      await command(local, '/erwep 31 100'); await command(local, '/armed 31'); await setPitch(.25);
      await wait(local, () => window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'ready');
      const old = await geometry(local, 'local');
      for (const skin of [101, 300, 0]) {
        await pointer(local, 'pointerup', 2); await command(local, '/heldskin ' + skin); await setPitch(.25); await local.waitForTimeout(1000);
        const own = await geometry(local, 'local'); const observer = await geometry(peer, result.localId, own.desired);
        checkGeometry(own, 1, true, 'skin-' + skin + '-local'); checkGeometry(observer, 1, true, 'skin-' + skin + '-remote');
        await closeShot(peer, 'skin-' + skin + '-remote', observer); await sample('skin-' + skin + '-rebind');
      }
      result.skinInitial = old; await command(local, '/heldcheck');
      await command(local, '/vw 99'); await wait(peer, (id) => !window.__opensaHeldWeapons.snapshot().remote.some((row) => row.playerId === id), result.localId); await sample('remote-stream-out');
      await command(local, '/vw 0'); await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((row) => row.playerId === id && row.heldWeapon.status === 'ready'), result.localId);
      await local.waitForTimeout(600); const reentered = await geometry(peer, result.localId, (await geometry(local, 'local')).desired); checkGeometry(reentered, 1, true, 'remote-restream'); await sample('remote-stream-in');
      await pointer(local, 'pointerup', 2); await command(local, '/kill');
      await wait(local, () => window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'hidden'); await sample('death-clears-held');
      await wait(local, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health > 0); await command(local, '/wskillsetup');
      await wait(local, () => window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'ready'); await sample('respawn-restores-held');
      await command(peer, '/unfreeze'); await command(local, '/weather ' + environment.weather); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
      await click(local, 'Disconnect'); await wait(local, () => window.__opensaMp.session().connection === 'closed');
      await wait(peer, (id) => !window.__opensaHeldWeapons.snapshot().remote.some((row) => row.playerId === id), result.localId); await sample('disconnect-clears-remote');
      await click(peer, 'Disconnect'); await wait(peer, () => window.__opensaMp.session().connection === 'closed');
      const logs = oracle();
      for (const marker of ['[heldskin]', '[heldview]', '[heldcheck]', '[wskillsetup]', '[wskill]']) assert.ok(logs.includes(marker), 'Independent server oracle missing ' + marker);
      for (const weapon of [22, 25, 31]) assert.ok(new RegExp('\\[heldcheck\\] player=' + result.localId + ' skin=\\d+ weapon=' + weapon + ' ').test(logs), 'Server must observe actual synchronized equipped weapon ' + weapon);
      for (const name of [result.localName, result.peerName]) assert.ok(logs.includes('[part] ' + name), 'Normal disconnect missing ' + name);
      assert.equal(result.errors.length, 0); result.complete = true; out({ complete: true, families: result.cases.length, samples: result.samples.length, errors: result.errors });
    }
  } catch (error) { result.failure = error.stack || String(error); out({ failure: result.failure }); process.exitCode = 1; await sample('failure-state').catch(() => {}); await screenshot(local, 'failure').catch(() => {}); }
  finally {
    for (const page of [local, peer]) { await pointer(page, 'pointerup', 0).catch(() => {}); await pointer(page, 'pointerup', 2).catch(() => {}); }
    if (await peer.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) await command(peer, '/unfreeze').catch(() => {});
    if (environment) { await command(local, '/weather ' + environment.weather).catch(() => {}); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [local, peer]) { const button = page.getByRole('button', { name: 'Disconnect', exact: true }); if (await button.isVisible().catch(() => false)) await button.click().catch(() => {}); }
    await local.waitForTimeout(800).catch(() => {}); try { oracle(); } catch (error) { result.cleanupOracleFailure = error.stack || String(error); process.exitCode = 1; }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
