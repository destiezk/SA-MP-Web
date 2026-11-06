/** SA-MP playability gate: ordinary sync and native parked/remote vehicle collision.
 * Only UI, keyboard/pointer input and normal server-native fixture commands mutate gameplay.
 * Hooks and rendered/authored geometry are read-only observations. Run sequentially.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-playability-browser.cjs');
  console.log('Requires existing app5173/assets3001/bridge8765/open.mp derby with /play* native fixtures. Two actual browser players; native getters establish normal207 keys/velocity and204 weapon-slot clearing; native560 blocks real on-foot/local411 driving and remote driver collision. No transform/packet injection. Sequential, bounded420s.');
  console.log('Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/playability-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const sources = ['opensa-main/apps/web/src/ui/canvas-host.tsx', 'opensa-main/packages/game/src/plugins/mp/local-player-sync.ts', 'opensa-main/packages/game/src/plugins/mp/remote-vehicle-collision.ts', 'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts', 'opensa-main/packages/game/src/physics/physics-world.ts', 'opensa-main/packages/game/src/character/setup-character.ts', 'opensa-main/packages/game/src/physics/character-platform-support.ts', 'opensa-main/packages/game/src/weapons/weapon-system.ts', 'opensa-main/packages/game/src/weapons/weapon-state.ts', 'opensa-main/packages/game/src/plugins/mp/class-weapons.ts', 'samp-web/src/client/weapon-slots.ts', 'samp-web/src/client/samp-session.ts', 'samp-web/scripts/verify-playability-browser.cjs', 'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json'];
const hashes = () => Object.fromEntries(sources.map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const result = { startedAt: new Date().toISOString(), localName: 'playuser' + suffix, peerName: 'playpeer' + suffix, scope: 'Normal SA-MP ammo slots, keys/velocity and native authored parked/received vehicle collision. No native damage/impulse/ownership/public-server parity claim.', sourceHashesBefore: hashes(), commands: [], samples: [], cases: [], errors: [] };
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const out = (row) => console.log(JSON.stringify(row));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(dir, 'server-oracle.log'), logs); return logs; };
const horizontal = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const parseChecks = (logs) => [...logs.matchAll(/\[playcheck\] player=(\d+) tag=(\S+) state=(\d+) weapon=(\d+) ammo=(\d+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) pos=([-\d.]+),([-\d.]+),([-\d.]+) velocity=([-\d.]+),([-\d.]+),([-\d.]+)/g)].map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], weapon: +m[4], ammo: +m[5], keys: +m[6], ud: +m[7], lr: +m[8], position: m.slice(9, 12).map(Number), velocity: m.slice(12, 15).map(Number) }));
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
  const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
  const [local, peer] = await Promise.all(contexts.map((context) => context.newPage()));
  const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000 });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const pointer = (page, type, button) => page.evaluate(([type, button]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, pointerType: 'mouse' })), [type, button]);
  const command = async (page, text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ who: page === local ? 'local' : 'peer', text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300); };
  const keys = async (page, codes, ms = 100) => { await page.evaluate(() => document.activeElement?.blur()); for (const code of codes) await page.keyboard.down(code); await page.waitForTimeout(ms); for (const code of codes.toReversed()) await page.keyboard.up(code); };
  // Ordinary pointer look keeps a known walking bearing; normal auto-follow may turn along a rounded collision edge.
  const pointWest = async (page) => {
    const yaw = await page.evaluate(() => { const c = window.__opensaMarkers.camera; const d = c.getWorldDirection(c.position.clone()); return Math.atan2(d.x, d.z); });
    const delta = Math.atan2(Math.sin(-Math.PI / 2 - yaw), Math.cos(-Math.PI / 2 - yaw));
    await page.evaluate((movementX) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX, movementY: 0 })), Math.abs(delta) < .003 ? .01 : Math.max(-150, Math.min(150, -delta / .004 * .7)));
    return Math.abs(delta);
  };
  const alignWest = async (page) => { await page.evaluate(() => document.activeElement?.blur()); for (let step = 0; step < 18; step++) { const error = await pointWest(page); await page.waitForTimeout(100); if (error < .006) return; } throw new Error('Actual ordinary pointer look did not align west'); };
  const walkWest = async (page, ms) => { await alignWest(page); await page.keyboard.down('KeyW'); const until = Date.now() + ms; while (Date.now() < until) { await pointWest(page); await page.waitForTimeout(110); } await page.keyboard.up('KeyW'); };
  const snapshot = (page) => page.evaluate(() => {
    const pool = [...window.__opensaMp.mp.vehiclesOf().values()].filter((vehicle) => [411, 560].includes(vehicle.ModelID));
    const geometry = pool.map((vehicle) => {
      const object = window.__opensaObjects.vehicleRootOf(vehicle.VehicleID);
      let vertices = 0, texturedMeshes = 0, fallback = false;
      object?.traverse((node) => { vertices += node.geometry?.attributes?.position?.count || 0; if ((Array.isArray(node.material) ? node.material : [node.material]).some((material) => material?.map)) texturedMeshes++; if (/fallback/i.test(node.name)) fallback = true; });
      return { vehicleId: vehicle.VehicleID, modelId: vehicle.ModelID, vertices, texturedMeshes, fallback, position: object?.position.toArray() ?? null, quaternion: object?.quaternion.toArray() ?? null };
    });
    return { nowMs: performance.now(), character: window.__opensaMp.character(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), combat: window.__opensaCombat.snapshot(), seating: window.__opensaMp.localSeating(), enterState: window.__opensaMp.enterState(), vehicles: window.__opensaVehicles.snapshot(), collision: window.__opensaVehicleCollisions?.snapshot() ?? null, wire: window.__opensaMp.localWire?.() ?? null, cameraDirection: window.__opensaMarkers.camera.getWorldDirection(window.__opensaMarkers.camera.position.clone()).toArray(), road: window.__opensaMp.raycast([2450,-1655,30],[0,0,-1],40), chassisRay: window.__opensaMp.raycast([2450,-1655,13.2],[-1,0,0],9), pool, geometry };
  });
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), local: await snapshot(local), peer: await snapshot(peer) }; result.samples.push(row); save(); out({ tag, character: row.local.character, active: row.local.vehicles.active, collisions: row.local.collision }); return row; };
  const screenshot = (page, name) => page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ nickname, message: error.message, stack: error.stack }); save(); });
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => Boolean(window.__opensaCombat && window.__opensaMp?.rigPose), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned'); await command(page, page === local ? '/playsetup' : '/playpeer');
    await wait(page, () => window.__opensaMp.character().grounded);
  };
  let environment = null;
  try {
    await Promise.all([boot(local, result.localName), boot(peer, result.peerName)]);
    let row = await sample('initial'); result.localId = row.local.localId; result.peerId = row.peer.localId;
    environment = await local.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(local, '/weather 0'); await command(local, '/wtime 12');
    await local.waitForTimeout(1500); await command(local, '/playslots initial');
    row = await sample('ordinary-class-inventory-without-offline-weapons'); assert.deepEqual(row.local.combat.slots.map((s) => s.name), ['PISTOL'], 'Only native class0 pistol may survive join'); assert.equal(row.local.combat.slots[0].clip + row.local.combat.slots[0].reserve, 100);
    // Verify slot selection and actual rounds fired only after normal one-second packet204 cadence.
    await command(local, '/wskill 0 0'); await command(local, '/resetw'); await command(local, '/erwep 22 100'); await command(local, '/armed 22');
    await wait(local, () => window.__opensaCombat.snapshot().weaponSkill?.weaponId === 22);
    await local.waitForTimeout(1500); await command(local, '/playslots selected22'); await command(local, '/playcheck selected22');
    row = await sample('weapon22-selected');
    const beforeShots = row.local.combat.shots.length;
    await command(local, '/playtrace firing22'); await local.evaluate(() => document.activeElement?.blur());
    await pointer(local, 'pointerdown', 2); await pointer(local, 'pointerdown', 0); await local.waitForTimeout(1350); await pointer(local, 'pointerup', 0); await pointer(local, 'pointerup', 2);
    await wait(local, (n) => window.__opensaCombat.snapshot().shots.length > n, beforeShots);
    await local.waitForTimeout(1500); await command(local, '/playslots fired22'); await command(local, '/playcheck fired22');
    row = await sample('actual-fire-and-server-ammo'); result.shotsFired = row.local.combat.shots.length - beforeShots;
    await command(local, '/erwep 24 45'); await command(local, '/armed 24'); await wait(local, () => window.__opensaCombat.snapshot().weaponSkill?.weaponId === 24); await local.waitForTimeout(1500); await command(local, '/playslots selected24'); await command(local, '/playcheck selected24');
    row = await sample('native-pistol-slot-replacement'); assert.ok(!row.local.combat.slots.some((slot) => slot.name === 'PISTOL'), 'Native same-slot grant must replace old pistol');
    await command(local, '/resetw'); await local.waitForTimeout(1500); await command(local, '/playslots cleared'); await command(local, '/playcheck cleared');
    await sample('weapon-slots-cleared');
    // Actual W/A/S/D, sprint, crouch, jump and aim/fire. Traces run in OnPlayerUpdate while chat is unfocused.
    await command(local, '/playtrace walking'); await local.evaluate(() => document.activeElement?.blur()); await local.keyboard.down('KeyW'); await local.waitForTimeout(450); const heldWalk = await sample('walking-held'); await local.waitForTimeout(450); await local.keyboard.up('KeyW'); await keys(local, ['KeyA'], 450); await keys(local, ['KeyS'], 450); await keys(local, ['KeyD'], 450); await command(local, '/playcheck walking-end');
    await command(local, '/playtrace sprinting'); await keys(local, ['KeyW', 'ShiftLeft'], 600); await command(local, '/playcheck sprinting-end');
    await command(local, '/playtrace crouching'); await keys(local, ['KeyC'], 550); await keys(local, ['KeyW'], 600); await keys(local, ['KeyC']); await command(local, '/playcheck crouching-end');
    await command(local, '/playtrace jumping'); await keys(local, ['Space'], 400); await command(local, '/playcheck jumping-end'); await local.waitForTimeout(600);
    await sample('normal-foot-keys-and-velocity');
    // A real native flat shutter isolates blocked body velocity from legitimate sliding along curved cars.
    await command(local, '/playwall'); await wait(local, () => { const r = window.__opensaMp.raycast([2450,-1655,13.2],[-1,0,0],9); return r && r.toi < 3.5; });
    await command(local, '/playtrace stationary-wall'); await local.evaluate(() => document.activeElement?.blur()); await local.keyboard.down('KeyW'); await local.waitForTimeout(2200); const wallA = await sample('wire-held-W-blocked-native-wall'); await local.waitForTimeout(650); const wallB = await sample('wire-held-W-stays-blocked-native-wall'); await local.keyboard.up('KeyW'); await command(local, '/playcheck stationary-wall-end');
    assert.ok(horizontal(wallA.local.character.position, wallB.local.character.position) < .08, 'Actual heldW must remain physically stopped by native flat shutter'); assert.ok(Math.hypot(...wallB.local.character.bodyVelocity.slice(0,2)) < .1, 'Actual blocked body must have near-zero horizontal velocity'); assert.equal(wallB.local.wire.upDown, 0xff80, 'Blocked movement intention still sends native W axis'); assert.ok(Math.hypot(wallB.local.wire.velocity.x, wallB.local.wire.velocity.y) < .002, 'Blocked207 must report actual body speed, not desired walking input'); await screenshot(local, 'native-wall-blocked-W-actual-zero-velocity');
    // Fixture rebuild leaves a single authoritative parked560, no local driving twin.
    await command(local, '/playsetup'); await wait(local, () => window.__opensaMp.character().grounded);
    await wait(local, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((v) => v.ModelID === 560));
    await wait(local, () => { const v = [...window.__opensaMp.mp.vehiclesOf().values()].find((v) => v.ModelID === 560); let n = 0; if (v) window.__opensaObjects.vehicleRootOf(v.VehicleID)?.traverse((node) => { n += node.geometry?.attributes?.position?.count || 0; }); return n > 100; });
    await local.waitForTimeout(800); await alignWest(local); const footStart = await sample('parked560-walk-start');
    assert.ok(footStart.local.cameraDirection[0] < -.98 && Math.abs(footStart.local.cameraDirection[2]) < .015, 'Actual pointer/camera bearing must face west before physical walking');
    result.blockId = footStart.local.pool.find((v) => v.ModelID === 560).VehicleID;
    assert.ok(footStart.local.chassisRay && footStart.local.chassisRay.toi < 7, 'Independent horizontal physics ray must hit actual native560 broadside before its center');
    assert.ok(footStart.local.collision, 'Readonly native vehicle collision ledger must exist'); const block = footStart.local.collision.find((v) => v.vehicleId === result.blockId); assert.ok(block?.authored && block.status === 'ready' && block.enabled && !block.claimed && block.twinBody === null, 'Parked native560 must have one enabled authored chassis and no local twin');
    await command(local, '/playtrace foot-block'); await walkWest(local, 4000); await local.waitForTimeout(250); const footBlocked = await sample('parked560-blocks-keyboard-walk');
    assert.ok(horizontal(footStart.local.character.position, footBlocked.local.character.position) > 1, 'Actual W must move to the parked car');
    assert.ok(footBlocked.local.character.position[0] > 2444.1, 'Native560 broadside must stop on-foot player before crossing chassis'); assert.ok(Math.abs(footBlocked.local.character.position[1] + 1655) < 1.5, 'Actual walking must remain aligned with broadside560'); assert.ok(Math.abs(footBlocked.local.character.position[2] - footStart.local.character.position[2]) < .3, 'Player must stay on native road rather than walk over the car');
    await command(local, '/playcheck foot-blocked'); await screenshot(local, 'parked560-blocks-onfoot');
    await command(local, '/playblockworld 1'); await wait(local, (id) => !window.__opensaMp.mp.vehiclesOf().has(id), result.blockId); const worldOut = await sample('parked560-world-streamout'); assert.ok(!worldOut.local.collision.some((v) => v.vehicleId === result.blockId), 'World stream-out must dispose authored chassis'); assert.equal(worldOut.local.chassisRay, null, 'Actual broadside ray must disappear on world stream-out');
    await command(local, '/playblockworld 0'); await wait(local, (id) => window.__opensaVehicleCollisions.snapshot().some((v) => v.vehicleId === id && v.enabled), result.blockId); assert.ok((await sample('parked560-world-streamin')).local.chassisRay, 'Actual native chassis ray must return on stream-in');
    await command(local, '/playblockinterior 1'); await wait(local, (id) => window.__opensaVehicleCollisions.snapshot().some((v) => v.vehicleId === id && !v.enabled && v.interior === 1), result.blockId); assert.equal((await sample('parked560-interior-hidden')).local.chassisRay, null, 'Hidden native chassis must leave the physical ray');
    await command(local, '/playblockinterior 0'); await wait(local, (id) => window.__opensaVehicleCollisions.snapshot().some((v) => v.vehicleId === id && v.enabled && v.interior === 0), result.blockId); assert.ok((await sample('parked560-interior-restored')).local.chassisRay, 'Interior return must restore actual chassis ray');
    await command(local, '/playmove'); await local.waitForTimeout(500); await walkWest(local, 2600); const footFreed = await sample('moved560-removes-old-collision'); assert.equal(footFreed.local.chassisRay, null, 'Real movement RPC must remove native chassis from old ray');
    assert.ok(footFreed.local.character.position[0] < 2442, 'Move RPC must remove the old body and allow ordinary passage');
    await screenshot(local, 'moved560-onfoot-passes-old-position');
    // Fresh same authored barrier now blocks real client-simulated411 driving, without a double body.
    await command(local, '/playsetup'); await command(local, '/playcar'); await wait(local, () => window.__opensaVehicles.snapshot().active?.model === 'infernus');
    await local.waitForTimeout(1500); const carStart = await sample('local411-drive-start');
    await command(local, '/playtrace car-block'); await keys(local, ['KeyW'], 4200); await keys(local, ['Space'], 300); const carBlocked = await sample('parked560-blocks-local411');
    assert.ok(carBlocked.local.vehicles.active.position[0] < carStart.local.vehicles.active.position[0] - 1, 'Actual W must drive411 toward barrier');
    assert.ok(carBlocked.local.vehicles.active.position[0] > 2445.8, 'Parked native560 must block physical411 before chassis interpenetration');
    const claimedCar = carBlocked.local.collision.find((v) => v.modelId === 411); assert.ok(claimedCar?.claimed && !claimedCar.enabled && claimedCar.twinBody !== null, 'Local driving twin must disable the duplicate authoritative411 body');
    assert.ok(carBlocked.local.vehicles.active.authoredCollision, 'Driving411 must use native authored collision');
    await command(local, '/playcheck car-blocked'); await screenshot(local, 'parked560-blocks-local411');
    await command(local, '/playblockclear'); await local.waitForTimeout(500); await keys(local, ['KeyW'], 2800); const carFreed = await sample('destroyed560-removes-collision');
    assert.ok(!carFreed.local.collision.some((v) => v.modelId === 560), 'Destroy RPC must dispose authoritative560 collider');
    assert.ok(carFreed.local.vehicles.active.position[0] < 2441, 'Destroy RPC must release ordinary driving past old barrier');
    await screenshot(local, 'destroyed560-local411-passes'); await keys(local, ['Space'], 2400);
    // A second actual browser owns560: received authoritative chassis still blocks on-foot walking.
    await command(local, '/playsetup'); await wait(local, () => window.__opensaMp.character().grounded && !window.__opensaMp.enterState().busy && !window.__opensaMp.enterState().seated && Math.abs(window.__opensaMp.character().position[0] - 2450) < .1); await command(local, '/face 90'); await command(local, '/camoff'); await command(peer, '/playremote'); await wait(peer, () => window.__opensaVehicles.snapshot().active?.model === 'sultan');
    await local.waitForTimeout(1800); const remoteStart = await sample('remote-owned560-start');
    await keys(peer, ['KeyW'], 200); await keys(peer, ['Space'], 700); await local.waitForTimeout(600); const remoteMoved = await sample('remote-owned560-received-movement');
    assert.ok(horizontal(remoteStart.peer.vehicles.active.position, remoteMoved.peer.vehicles.active.position) > .1, 'Second actual browser must move authoritative560');
    await walkWest(local, 4000); const remoteBlocked = await sample('remote-owned560-blocks-walk');
    assert.ok(remoteMoved.local.character.position[0] - remoteBlocked.local.character.position[0] > 3, 'Actual W must approach received560 from behind');
    assert.ok(Math.abs(remoteBlocked.local.character.position[1] - remoteBlocked.peer.vehicles.active.position[1]) < 1.5, 'On-foot player must remain aligned with received560 chassis');
    const remoteGap = remoteBlocked.local.character.position[0] - remoteBlocked.peer.vehicles.active.position[0]; assert.ok(remoteGap > 1.1 && remoteGap < 2.6, 'Received authoritative560 must block local on-foot player at its native chassis');
    await walkWest(local, 1200); const remoteHeld = await sample('remote-owned560-held-W-remains-blocked'); assert.ok(horizontal(remoteBlocked.local.character.position, remoteHeld.local.character.position) < .4, 'Continued ordinary W must remain physically blocked by remote560');
    await screenshot(local, 'remote-owned560-blocks-onfoot');
    await command(local, '/playcheck remote-blocked');
    await command(peer, '/playclear'); await command(local, '/playclear');
    // No ResetPlayerWeapons is used: ordinary death/newlife must discard the preceding life and restore only class0 grant.
    await command(local, '/erwep 31 77'); await command(local, '/armed 31'); await wait(local, () => window.__opensaCombat.snapshot().weaponSkill?.weaponId === 31); await sample('previous-life-has-native-M4'); await command(local, '/kill'); await wait(local, () => window.__opensaMp.vitals().health <= 0); await sample('actual-server-death'); await wait(local, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health > 0); await command(local, '/playsetup'); await local.waitForTimeout(1500); await command(local, '/playslots newlife'); const newlife = await sample('newlife-only-native-class-inventory'); assert.deepEqual(newlife.local.combat.slots.map((s) => s.name), ['PISTOL'], 'Previous-life M4 must not survive normal respawn'); assert.equal(newlife.local.combat.slots[0].clip + newlife.local.combat.slots[0].reserve, 100); await command(local, '/playclear');
    await command(local, '/weather ' + environment.weather); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
    await click(peer, 'Disconnect'); await wait(peer, () => window.__opensaMp.session().connection === 'closed'); await click(local, 'Disconnect'); await wait(local, () => window.__opensaMp.session().connection === 'closed');
    const disconnected = await sample('ordinary-ui-disconnect'); assert.equal(disconnected.local.collision.length, 0); assert.equal(disconnected.peer.collision.length, 0);
    const logs = oracle(); const checks = parseChecks(logs); result.serverChecks = checks;
    const own = checks.filter((c) => c.playerId === result.localId);
    for (const tag of ['selected22', 'fired22', 'selected24', 'cleared', 'walking', 'sprinting', 'crouching', 'jumping', 'foot-blocked', 'car-blocked', 'remote-blocked']) assert.ok(own.some((c) => c.tag === tag), 'Missing independent native server trace ' + tag);
    const selected22 = own.find((c) => c.tag === 'selected22'); const fired22 = own.find((c) => c.tag === 'fired22');
    assert.equal(selected22.weapon, 22); assert.equal(selected22.ammo, 100); assert.equal(fired22.weapon, 22); assert.equal(fired22.ammo, 100 - result.shotsFired);
    assert.equal(own.find((c) => c.tag === 'selected24').weapon, 24); assert.equal(own.find((c) => c.tag === 'selected24').ammo, 45); assert.equal(own.find((c) => c.tag === 'cleared').weapon, 0);
    const slots = [...logs.matchAll(/\[playslot\] player=(\d+) tag=(\S+) slot=(\d+) weapon=(\d+) ammo=(\d+)/g)].map((m) => ({ playerId:+m[1], tag:m[2], slot:+m[3], weapon:+m[4], ammo:+m[5] })); result.serverSlots = slots;
    for (const [tag, weapon, ammo] of [['selected22',22,100], ['fired22',22,100-result.shotsFired], ['selected24',24,45], ['cleared',0,0]]) { const slot = slots.find((s) => s.playerId === result.localId && s.tag === tag && s.slot === 2); assert.ok(slot, 'Missing packet204 slot2 ' + tag); assert.equal(slot.weapon, weapon); assert.equal(slot.ammo, ammo); }
    for (const slot of slots.filter((s) => s.playerId === result.localId && s.tag === 'cleared')) { assert.equal(slot.weapon, 0, 'Reset must clear every server slot'); assert.equal(slot.ammo, 0); }
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(heldWalk.local.wire.velocity[['x','y','z'][axis]] * 50 - heldWalk.local.character.bodyVelocity[axis]) < .001, 'Outgoing native velocity scale must match actual SI movement');
    for (const tag of ['initial','newlife']) { const nativeSlots = slots.filter((s) => s.playerId === result.localId && s.tag === tag); assert.equal(nativeSlots.length, 13); for (const slot of nativeSlots) { assert.equal(slot.weapon, slot.slot === 2 ? 22 : 0, tag + ' native class slots'); assert.equal(slot.ammo, slot.slot === 2 ? 100 : 0); } }
    assert.ok(own.some((c) => c.tag === 'stationary-wall' && c.ud === -128 && Math.hypot(c.velocity[0],c.velocity[1]) < .002 && c.position[0] < 2447.6), 'Native server must observe actual heldW at stationary native wall with near-zero207 horizontal velocity');
    const walking = own.filter((c) => c.tag === 'walking'); assert.ok(walking.some((c) => Math.hypot(c.velocity[0], c.velocity[1]) > .01), 'Native GetPlayerVelocity must receive actual nonzero207 movement');
    for (const [field, direction] of [['ud', -128], ['ud', 128], ['lr', -128], ['lr', 128]]) assert.ok(walking.some((c) => c[field] === direction), `Native GetPlayerKeys must observe ${field}=${direction}`);
    assert.ok(own.some((c) => c.tag === 'sprinting' && (c.keys & 8)), 'Native sprint bit8');
    assert.ok(own.some((c) => c.tag === 'crouching' && (c.keys & 2)), 'Native duck bit2');
    assert.ok(own.some((c) => c.tag === 'jumping' && (c.keys & 32)), 'Native jump bit32');
    assert.ok(own.some((c) => c.tag === 'firing22' && (c.keys & 4) && (c.keys & 128)), 'Native fire4 plus aim128');
    for (const marker of [`[join] ${result.localName}`, `[join] ${result.peerName}`, `[part] ${result.localName}`, `[part] ${result.peerName}`]) assert.ok(logs.includes(marker), 'Missing server lifecycle ' + marker);
    for (const model of [411, 560]) assert.ok(result.samples.some((s) => s.local.geometry.some((g) => g.modelId === model && g.vertices > 100 && g.texturedMeshes > 0 && !g.fallback)), 'Native textured geometry ' + model);
    assert.equal(result.errors.length, 0, 'No page errors'); result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Source must remain frozen during final gate'); result.completed = true; save(); out({ completed: true, samples: result.samples.length, shotsFired: result.shotsFired, nativeServerChecks: checks.length, errors: result.errors.length });
  } catch (error) { result.failure = error.stack || String(error); out({ failure: result.failure }); process.exitCode = 1; await sample('failure-state').catch(() => {}); await screenshot(local, 'failure-local').catch(() => {}); await screenshot(peer, 'failure-peer').catch(() => {}); }
  finally { clearTimeout(bound); for (const page of [local, peer]) { await page.keyboard.up('KeyW').catch(() => {}); await pointer(page, 'pointerup', 0).catch(() => {}); await pointer(page, 'pointerup', 2).catch(() => {}); if (await page.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) await command(page, '/playclear').catch(() => {}); } if (environment) { await command(local, '/weather ' + environment.weather).catch(() => {}); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); } await browser.close(); await new Promise((resolve) => setTimeout(resolve, 400)); try { oracle(); } catch (error) { result.oracleError = error.message; } result.finishedAt = new Date().toISOString(); save(); }
})();
