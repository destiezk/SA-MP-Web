/** Real two-browser SA-MP native gun task / crouch / received reload acceptance.
 * Gameplay uses normal UI, server natives and pointer/keyboard input. Scene reads are diagnostics only.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-native-gun-tasks-browser.cjs');
  console.log('Two actual browser players. Existing local app/assets/bridge/derby with /guntaskcheck. Native standing/crouch/fire/reload, actual head-height/root/movement, explicit remote reload without aim, repeated-packet deadline continuity and lifecycle cleanup. Run sequentially.');
  console.log('Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. Bounded420s.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/native-gun-tasks-browser');
fs.mkdirSync(dir, { recursive: true });
const suffix = Date.now().toString().slice(-6);
const manifestBytes = fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'));
const manifest = JSON.parse(manifestBytes);
const ranges = new Map(Object.entries(manifest.entries).map(([name, row]) => [`${row.chunk}:bytes=${row.offset}-${row.offset + row.bytes - 1}`, name]));
const sources = [
  'opensa-main/packages/game/src/weapons/weapon-animation.ts',
  'opensa-main/packages/game/src/weapons/weapon-aim-ik.ts',
  'opensa-main/packages/game/src/character/crouching.ts',
  'opensa-main/packages/game/src/character/character-controller.system.ts',
  'opensa-main/packages/game/src/character/character-animation.system.ts',
  'opensa-main/packages/game/src/plugins/mp/ped-weapon-visual.ts',
  'opensa-main/packages/game/src/plugins/mp/local-weapon-task-sync.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-weapon-task-state.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-player.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-ped-rig.ts',
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-native-gun-tasks-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const result = { startedAt: new Date().toISOString(), localName: 'wskilluser' + suffix, peerName: 'wskillpeer' + suffix, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), scope: 'Bounded native gun-task presentation and actual crouching over ordinary SA-MP wire state. Explicit received reloads without aim, no guessed remote ammo/fire timing. No complete native task/CCD/capsule-clearance claim.', sourceHashesBefore: hashes(), commands: [], samples: [], cases: [], requests: [], errors: [] };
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
  const pointer = (page, type, button) => page.evaluate(([type, button]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, button, pointerType: 'mouse' })), [type, button]);
  const command = async (page, text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ who: page === local ? 'local' : 'peer', text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300); };
  const key = async (page, code, ms = 90) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.down(code); await page.waitForTimeout(ms); await page.keyboard.up(code); };
  const snapshot = (page) => page.evaluate(() => {
    const held = window.__opensaHeldWeapons?.snapshot() ?? null;
    const scene = window.__opensaMarkers.entityRoot;
    scene.updateWorldMatrix(true, true);
    const poses = [held?.local, ...(held?.remote ?? [])].filter(Boolean).map((presentation) => {
      const ped = scene.getObjectByProperty('uuid', presentation.pedUuid);
      if (!ped) return { playerId: presentation.playerId ?? null, missing: true };
      const point = (node) => node.getWorldPosition(window.__opensaMarkers.camera.position.clone()).toArray();
      const bones = [];
      ped.traverse((node) => { if (node.isBone && [1, 3, 5, 22, 24, 32, 34, 41, 51].includes(node.userData.hanimId)) bones.push({ nativeId: node.userData.hanimId, name: node.name, position: point(node), localPosition: node.position.toArray(), quaternion: node.quaternion.toArray() }); });
      const origin = point(ped);
      const head = bones.find((bone) => bone.nativeId === 5);
      return { playerId: presentation.playerId ?? null, pedUuid: ped.uuid, origin, headHeight: head ? head.position[1] - origin[1] : null, bones };
    });
    return { nowMs: performance.now(), combat: window.__opensaCombat.snapshot(), held, poses, rigs: window.__opensaRigs?.snapshot() ?? null, animation: window.__opensaMp.animation(), crouching: window.__opensaMp.crouching?.() ?? null, character: window.__opensaMp.character(), vitals: window.__opensaMp.vitals(), session: window.__opensaMp.session(), localId: window.__opensaMp.mp.localPlayerId(), camera: window.__opensaCamera.snapshot() };
  });
  const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), local: await snapshot(local), peer: await snapshot(peer) }; result.samples.push(row); save(); out({ tag, crouching: row.local.crouching, localAnimation: row.local.combat.weaponAnimation, remote: row.peer.held?.remote.map((item) => ({ playerId: item.playerId, task: item.task, weaponAnimation: item.weaponAnimation })) }); return row; };
  const screenshot = (page, name) => page.screenshot({ path: path.join(dir, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
  const remoteOf = (row) => row.held?.remote.find((item) => item.playerId === result.localId);
  const poseOf = (row, remote = false) => row.poses.find((pose) => pose.playerId === (remote ? result.localId : null));
  const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const handMotion = (poses) => {
    const first = poses[0];
    if (!first) return 0;
    return Math.max(0, ...poses.flatMap((pose) => [24, 34].map((id) => {
      const a = first.bones.find((bone) => bone.nativeId === id);
      const b = pose.bones.find((bone) => bone.nativeId === id);
      return a && b ? distance(a.position, b.position) : 0;
    })));
  };
  const setPitch = async (pitch) => {
    await local.evaluate(() => document.activeElement?.blur()); await pointer(local, 'pointerdown', 2);
    for (let step = 0; step < 8; step++) {
      const actual = await local.evaluate(() => { const camera = window.__opensaMarkers.camera; const direction = camera.getWorldDirection(camera.position.clone()); return Math.asin(Math.max(-1, Math.min(1, direction.y))); });
      if (Math.abs(actual - pitch) < .012) return;
      await local.evaluate((movementY) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX: 0, movementY })), -(pitch - actual) / .004);
      await local.waitForTimeout(140);
    }
    throw new Error('Actual pointer pitch failed to converge');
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
    assert.ok(row.local.crouching, 'Read-only crouching diagnostics must be integrated');
    environment = await local.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(local, '/weather 0'); await command(local, '/wtime 12'); await command(peer, '/freeze'); await command(peer, '/heldview');
    // Distinguish ammunition states through real server ammo RPCs and actual camera aim.
    await command(local, '/wskill 0 0'); await command(local, '/resetw'); await command(local, '/erwep 22 10'); await command(local, '/armed 22');
    await setPitch(.25);
    for (const [ammo, expected] of [[0, 0], [1, 1], [8, 2]]) {
      await command(local, '/ammo 22 ' + ammo);
      await wait(peer, ([id, expected]) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.task?.weaponState === expected), [result.localId, expected]);
      row = await sample('native-ammo-state-' + expected);
      assert.equal((row.local.combat.weaponSync.zoomWeaponState >>> 6) & 3, expected);
      assert.equal(row.local.combat.weaponSync.camMode, 53);
      await command(local, '/guntaskcheck ammo-' + expected);
    }
    await pointer(local, 'pointerup', 2);
    const profiles = [
      { label: 'pistol-poor', weapon: 22, skill: 0, level: 0, fire: 'colt45_fire', duckFire: 'colt45_crouchfire', duckReload: 'colt45_crouchreload', twins: false },
      { label: 'pistol-pro-dual', weapon: 22, skill: 0, level: 1000, fire: 'colt45_fire', duckFire: '2guns_crouchfire', duckReload: 'colt45_crouchreload', twins: true },
      { label: 'mp5-standard', weapon: 29, skill: 7, level: 1, fire: 'uzi_fire', duckFire: 'uzi_crouchfire', duckReload: 'uzi_crouchreload', twins: false },
      { label: 'm4-standard', weapon: 31, skill: 9, level: 1, fire: 'rifle_fire', duckFire: 'rifle_crouchfire', duckReload: 'rifle_crouchload', twins: false },
    ];
    for (const profile of profiles) {
      await command(local, `/wskill ${profile.skill} ${profile.level}`); await command(local, '/resetw'); await command(local, `/erwep ${profile.weapon} 200`); await command(local, `/armed ${profile.weapon}`);
      await wait(local, (weapon) => window.__opensaCombat.snapshot().weaponSkill?.weaponId === weapon && window.__opensaHeldWeapons.snapshot().local?.heldWeapon.status === 'ready', profile.weapon);
      await wait(local, ([type, level]) => { const skill = window.__opensaCombat.snapshot().weaponSkill; return skill?.skillType === type && skill.level === level; }, [profile.skill, profile.level]);
      await setPitch(.25);
      await wait(local, (clip) => window.__opensaCombat.snapshot().weaponAnimation.loaded && window.__opensaCombat.snapshot().weaponAnimation.clip === clip, profile.fire);
      await wait(peer, ([id, clip]) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.weaponAnimation.loaded && item.weaponAnimation.clip === clip), [result.localId, profile.fire]);
      const standing = await sample(profile.label + '-standing-native-aim');
      assert.equal(standing.local.combat.weaponSkill.tier, profile.label.includes('poor') ? 'poor' : profile.twins ? 'pro' : 'std');
      await screenshot(peer, profile.label + '-standing-remote');
      await key(local, 'KeyC');
      await wait(local, (clip) => window.__opensaMp.crouching().active && window.__opensaCombat.snapshot().weaponAnimation.crouching && window.__opensaCombat.snapshot().weaponAnimation.clip === clip && window.__opensaMp.animation().clip === 'weapon_crouch', profile.duckFire);
      await wait(peer, ([id, clip]) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.task.crouching && item.weaponAnimation.crouching && item.weaponAnimation.clip === clip), [result.localId, profile.duckFire]);
      await local.waitForTimeout(350);
      const crouched = await sample(profile.label + '-crouched-native-aim');
      const localDrop = poseOf(standing.local).headHeight - poseOf(crouched.local).headHeight;
      const remoteDrop = poseOf(standing.peer, true).headHeight - poseOf(crouched.peer, true).headHeight;
      assert.ok(localDrop > .35, profile.label + ': actual local native head must lower: ' + localDrop);
      assert.ok(remoteDrop > .35, profile.label + ': actual remote native head must lower: ' + remoteDrop);
      assert.ok(Math.abs(crouched.local.character.position[2] - standing.local.character.position[2]) < .08, profile.label + ': crouching must not teleport the physical root');
      assert.equal(crouched.local.combat.aimIK.branch, 'torso');
      assert.equal(remoteOf(crouched.peer).aimIK.branch, 'torso');
      await screenshot(local, profile.label + '-crouched-local'); await screenshot(peer, profile.label + '-crouched-remote');
      await command(local, '/guntaskcheck ' + profile.label + '-duck');
      await local.evaluate(() => document.activeElement?.blur());
      const beforeShots = (await snapshot(local)).combat.shots.length;
      const remoteSequence = remoteOf(await snapshot(peer)).weaponAnimation.shotSequence;
      await pointer(local, 'pointerdown', 0); await local.waitForTimeout(65); await pointer(local, 'pointerup', 0);
      await wait(local, (count) => window.__opensaCombat.snapshot().shots.length > count, beforeShots);
      await wait(peer, ([id, sequence]) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.weaponAnimation.shotSequence > sequence), [result.localId, remoteSequence]);
      const fired = await sample(profile.label + '-crouched-fire');
      assert.equal(fired.local.combat.weaponAnimation.clip, profile.duckFire);
      await local.waitForTimeout(800);
      await pointer(local, 'pointerup', 2);
      await key(local, 'KeyR');
      await wait(local, (clip) => { const state = window.__opensaCombat.snapshot(); return state.weapon.reloading && state.weaponAnimation.mode === 'reload' && state.weaponAnimation.clip === clip; }, profile.duckReload);
      await wait(peer, ([id, clip]) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.task.reloading && item.weaponAnimation.loaded && item.weaponAnimation.mode === 'reload' && item.weaponAnimation.clip === clip), [result.localId, profile.duckReload]);
      const trace = [];
      result.pendingCase = { profile, trace }; save();
      const oraclePending = command(local, '/guntaskcheck ' + profile.label + '-reload');
      for (let step = 0; step < 42; step++) {
        const own = await snapshot(local); const observer = await snapshot(peer);
        trace.push({ local: own, peer: observer });
        save();
        if (!own.combat.weapon.reloading && !remoteOf(observer)?.task.reloading && remoteOf(observer)?.task.weaponState !== 3) break;
        await local.waitForTimeout(65);
      }
      await oraclePending;
      const active = trace.filter((point) => remoteOf(point.peer)?.task.reloading);
      assert.ok(active.length >= 4, profile.label + ': multiple received reload samples required');
      assert.ok(active.every((point) => point.local.combat.weaponSync.camMode === 4 && ((point.local.combat.weaponSync.zoomWeaponState >>> 6) & 3) === 3), profile.label + ': reload continues through FOLLOWPED after aim release');
      const deadlines = active.map((point) => point.peer.nowMs + remoteOf(point.peer).task.reloadRemainingMs);
      const deadlineSpread = Math.max(...deadlines) - Math.min(...deadlines);
      assert.ok(deadlineSpread < 35, profile.label + ': repeated state3 packets must not restart received reload deadline: ' + deadlineSpread);
      const sentAt = active.map((point) => point.local.combat.weaponSync.at);
      assert.ok(Math.max(...sentAt) - Math.min(...sentAt) > 200, profile.label + ': proof must include repeated ordinary reload sync packets');
      const ownMotion = handMotion(active.map((point) => poseOf(point.local)));
      const peerMotion = handMotion(active.map((point) => poseOf(point.peer, true)));
      assert.ok(ownMotion > .025 && peerMotion > .025, profile.label + ': actual native reload hand bones must move locally and remotely');
      const resets = (rows) => rows.slice(1).filter((point, index) => point.combat.weaponAnimation.time < rows[index].combat.weaponAnimation.time - .2).length;
      const ownResets = resets(trace.filter((point) => point.local.combat.weaponAnimation.mode === 'reload').map((point) => point.local));
      const remoteTimes = active.map((point) => remoteOf(point.peer).weaponAnimation.time);
      const remoteResets = remoteTimes.slice(1).filter((time, index) => time < remoteTimes[index] - .2).length;
      if (profile.twins) { assert.equal(ownResets, 1, 'Twin local reload must repeat native association'); assert.equal(remoteResets, 1, 'Twin remote reload must repeat native association'); }
      const completed = await sample(profile.label + '-reload-completed-without-aim');
      assert.equal(completed.local.combat.weapon.reloading, false); assert.equal(remoteOf(completed.peer).task.reloading, false); assert.equal(remoteOf(completed.peer).task.weaponState, 2); assert.equal(remoteOf(completed.peer).weaponAnimation.mode, 'idle');
      await command(local, '/guntaskcheck ' + profile.label + '-complete');
      await local.evaluate(() => document.activeElement?.blur());
      await setPitch(.25);
      const walkBefore = await snapshot(local);
      await local.keyboard.down('KeyW'); await local.waitForTimeout(600); const walking = await sample(profile.label + '-crouch-forward'); await local.keyboard.up('KeyW');
      assert.equal(walking.local.animation.clip, 'guncrouchfwd');
      assert.equal(walking.peer.rigs.players.find((item) => item.id === result.localId)?.clip, 'guncrouchfwd');
      assert.ok(distance(walkBefore.character.position, walking.local.character.position) > .35, 'Real crouch forward input must move physical root');
      await local.waitForTimeout(250);
      await local.keyboard.down('KeyS');
      await wait(local, () => window.__opensaMp.animation().clip === 'guncrouchbwd');
      await wait(peer, (id) => window.__opensaRigs.snapshot().players.some((item) => item.id === id && item.clip === 'guncrouchbwd'), result.localId);
      const backwards = await sample(profile.label + '-crouch-backward'); await local.keyboard.up('KeyS');
      assert.equal(backwards.local.animation.clip, 'guncrouchbwd');
      assert.equal(backwards.peer.rigs.players.find((item) => item.id === result.localId)?.clip, 'guncrouchbwd');
      await local.waitForTimeout(300); await key(local, 'KeyC');
      await wait(local, () => !window.__opensaMp.crouching().active);
      await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && !item.task.crouching), result.localId);
      await local.waitForTimeout(250);
      const stood = await sample(profile.label + '-stand-up');
      assert.ok(poseOf(stood.local).headHeight - poseOf(crouched.local).headHeight > .35, 'Standing must restore actual native head height');
      // A second real shot/reload proves standing native associations too. Timing traces above remain screenshot-free.
      await local.evaluate(() => document.activeElement?.blur());
      const standingShotCount = stood.local.combat.shots.length;
      await pointer(local, 'pointerdown', 0); await local.waitForTimeout(65); await pointer(local, 'pointerup', 0);
      await wait(local, (count) => window.__opensaCombat.snapshot().shots.length > count, standingShotCount);
      await local.waitForTimeout(800); await pointer(local, 'pointerup', 2); await key(local, 'KeyR');
      await wait(local, () => window.__opensaCombat.snapshot().weaponAnimation.mode === 'reload');
      await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.weaponAnimation.mode === 'reload' && !item.weaponAnimation.crouching), result.localId);
      const standingReload = await sample(profile.label + '-standing-reload-without-aim');
      assert.equal(standingReload.local.combat.weaponAnimation.crouching, false);
      assert.equal(remoteOf(standingReload.peer).weaponAnimation.crouching, false);
      await screenshot(peer, profile.label + '-standing-reload-remote'); await screenshot(local, profile.label + '-standing-reload-local');
      await wait(local, () => !window.__opensaCombat.snapshot().weapon.reloading);
      await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && !item.task.reloading && item.task.weaponState === 2), result.localId);
      result.cases.push({ profile, localHeadDrop: localDrop, remoteHeadDrop: remoteDrop, rootZDelta: crouched.local.character.position[2] - standing.local.character.position[2], ownReloadHandMotion: ownMotion, remoteReloadHandMotion: peerMotion, reloadDeadlineSpreadMs: deadlineSpread, ownReloadCycleResets: ownResets, remoteReloadCycleResets: remoteResets, trace }); delete result.pendingCase; save();
      await command(peer, '/heldview');
    }
    // Lifecycle checks use the same real player and current firearm.
    await key(local, 'KeyC'); await wait(local, () => window.__opensaMp.crouching().active);
    const oldHeldInstance = (await snapshot(local)).held.local.heldWeapon.instances[0].uuid;
    const oldRemoteHeldInstance = remoteOf(await snapshot(peer)).heldWeapon.instances[0].uuid;
    await command(local, '/heldskin 101'); await local.waitForTimeout(800);
    row = await sample('skin-rebind-while-crouched');
    assert.notEqual(row.local.held.local.heldWeapon.instances[0].uuid, oldHeldInstance); assert.notEqual(remoteOf(row.peer).heldWeapon.instances[0].uuid, oldRemoteHeldInstance); assert.equal(row.local.crouching.active, true); assert.equal(remoteOf(row.peer).task.crouching, true); assert.equal(remoteOf(row.peer).heldWeapon.status, 'ready');
    await screenshot(peer, 'skin101-crouched-remote');
    await command(local, '/vw 99'); await wait(peer, (id) => !window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id), result.localId); await sample('stream-out-removes-task');
    await command(local, '/vw 0'); await wait(peer, (id) => window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id && item.task.crouching && item.heldWeapon.status === 'ready'), result.localId); row = await sample('stream-in-restores-current-crouch'); assert.equal(remoteOf(row.peer).task.reloading, false);
    await command(local, '/freeze'); await wait(local, () => !window.__opensaMp.crouching().active); row = await sample('freeze-cancels-crouch'); assert.equal(row.local.combat.controlsEnabled, false);
    await command(local, '/unfreeze'); await key(local, 'KeyC'); await wait(local, () => window.__opensaMp.crouching().active);
    await command(local, '/kill'); await wait(local, () => !window.__opensaMp.crouching().active && window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'hidden'); row = await sample('death-clears-crouch-and-reload'); assert.equal(remoteOf(row.peer)?.task.reloading ?? false, false);
    await wait(local, () => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health > 0); await command(local, '/wskillsetup'); await wait(local, () => window.__opensaHeldWeapons.snapshot().local.heldWeapon.status === 'ready'); row = await sample('respawn-has-no-stale-crouch-or-reload'); assert.equal(row.local.crouching.active, false); assert.equal(row.local.combat.weapon.reloading, false);
    await command(peer, '/unfreeze'); await command(local, '/weather ' + environment.weather); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24); environment = null;
    await click(local, 'Disconnect'); await wait(local, () => window.__opensaMp.session().connection === 'closed'); await wait(peer, (id) => !window.__opensaHeldWeapons.snapshot().remote.some((item) => item.playerId === id), result.localId); await sample('disconnect-clears-remote-tasks');
    await click(peer, 'Disconnect'); await wait(peer, () => window.__opensaMp.session().connection === 'closed');
    const logs = oracle();
    for (const expected of [0, 1, 2]) assert.ok(new RegExp('tag=ammo-' + expected + ' weapon=22 weaponState=' + expected + ' special=0 camera=53').test(logs), 'Server must independently observe actual native ammo state' + expected);
    for (const profile of profiles) {
      assert.ok(logs.includes('tag=' + profile.label + '-duck weapon=' + profile.weapon + ' weaponState=2 special=1 camera=53'), profile.label + ': server crouch native oracle');
      assert.ok(logs.includes('tag=' + profile.label + '-reload weapon=' + profile.weapon + ' weaponState=3 special=1 camera=4'), profile.label + ': server reload without aim oracle');
      assert.ok(logs.includes('tag=' + profile.label + '-complete weapon=' + profile.weapon + ' weaponState=2 special=1 camera=4'), profile.label + ': server ready completion oracle');
    }
    for (const name of [result.localName, result.peerName]) assert.ok(logs.includes('[part] ' + name), 'Normal disconnect missing ' + name);
    assert.equal(result.errors.length, 0); assert.equal(result.cases.length, 4); result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Runtime/fixture/proof source must remain frozen during acceptance'); result.complete = true;
    out({ complete: true, profiles: result.cases.length, samples: result.samples.length, errors: result.errors });
  } catch (error) { result.failure = error.stack || String(error); out({ failure: result.failure }); process.exitCode = 1; await sample('failure-state').catch(() => {}); await screenshot(local, 'failure').catch(() => {}); }
  finally {
    for (const page of [local, peer]) { await pointer(page, 'pointerup', 0).catch(() => {}); await pointer(page, 'pointerup', 2).catch(() => {}); for (const code of ['KeyW', 'KeyS', 'KeyC', 'KeyR']) await page.keyboard.up(code).catch(() => {}); }
    if (await peer.evaluate(() => window.__opensaMp?.session().connection === 'online').catch(() => false)) await command(peer, '/unfreeze').catch(() => {});
    if (environment) { await command(local, '/weather ' + environment.weather).catch(() => {}); await command(local, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [local, peer]) { const button = page.getByRole('button', { name: 'Disconnect', exact: true }); if (await button.isVisible().catch(() => false)) await button.click().catch(() => {}); }
    await local.waitForTimeout(800).catch(() => {}); try { oracle(); } catch (error) { result.cleanupOracleFailure = String(error); process.exitCode = 1; }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
