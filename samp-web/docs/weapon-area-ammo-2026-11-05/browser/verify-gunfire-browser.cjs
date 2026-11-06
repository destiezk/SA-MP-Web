/** Wave 3 gunfire gate (muzzle flash + light stand-in + brass + gunsmoke, local and remote 206). Phase B3a, 2026-11-05.
 * Two clients (owner = shooter, observer = remote viewer) on the existing fixture v6 (no fixture change), muted headless Brave,
 * the shared two-client harness gate-common.cjs. ENGINE_PROOF_OUTPUT_DIR must name a NONEXISTENT directory.
 * Reads window.__opensaGunshotFx.gunfire() = { shots:{drawn,refused}, flashes/lights/casings:{active,evicted,spawned} } and .counts() (gunsmoke).
 * Synthetic canvas PointerEvents (as the area-ammo gate). Screenshots: full frames + 600x400 centre crops (the shooter stands near the middle).
 */
const path = require('node:path');
const fs = require('node:fs');
const { start, planar, assert } = require(path.resolve(__dirname, '../../trailers-planes-2026-10-30/browser/gate-common.cjs'));
const h = start('gunfire-b3a', [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/weapons/gunfire-fx.ts',
  'opensa-main/packages/game/src/weapons/gunfire-plan.ts',
  'opensa-main/packages/game/src/weapons/muzzle-flash-fx.ts',
  'opensa-main/packages/game/src/weapons/shell-casing-fx.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-bullet-fx.ts',
  'samp-web/docs/weapon-area-ammo-2026-11-05/browser/verify-gunfire-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
], 900000);
const { result, save, command, screenshot, wait } = h;
const sleep = (page, ms) => page.waitForTimeout(ms);
let owner, observer;
const ptr = (page, type, button, buttons) => page.evaluate(([t, b, bs]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(t, { bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: b, buttons: bs })), [type, button, buttons]);
const combat = (page) => page.evaluate(() => { const s = window.__opensaCombat.snapshot(); return { slots: s.slots, hud: s.weapon, accepted: s.weaponPresentation.acceptedShotSequence, shots: s.shots.length }; });
const gf = (page) => page.evaluate(() => ({ ...window.__opensaGunshotFx.gunfire(), smoke: window.__opensaGunshotFx.counts() }));
const wire = (page) => page.evaluate(() => window.__opensaMp.localWire().weapon);
const _unusedCrop = async (page, name) => { await page.bringToFront(); await page.screenshot({ path: path.join(h.output, name + '.png'), clip: { x: 340, y: 200, width: 600, height: 400 }, style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
const shot = async (page, name) => { await page.bringToFront(); await page.screenshot({ path: path.join(h.output, name + '.jpg'), type: 'jpeg', quality: 92, style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); };
const delta = (a, b) => ({
  drawn: b.shots.drawn - a.shots.drawn, refused: b.shots.refused - a.shots.refused,
  flashes: b.flashes.spawned - a.flashes.spawned, lights: b.lights.spawned - a.lights.spawned, casings: b.casings.spawned - a.casings.spawned,
  smokeLocal: b.smoke.local - a.smoke.local, smokeRemote: b.smoke.remote - a.smoke.remote,
});
const select = async (page, id) => {
  for (let i = 0; i < 10; i += 1) {
    if ((await wire(page)) === id) return;
    await page.keyboard.down('KeyQ'); await sleep(page, 150); await page.keyboard.up('KeyQ'); await sleep(page, 700);
  }
  assert.equal(await wire(page), id, `select ${id}`);
};
const give = async (page, id, ammo) => {
  await command(page, `/erwep ${id} 1`); await sleep(page, 500); await select(page, id);
  await command(page, `/ammo ${id} ${ammo}`); await sleep(page, 500);
};
const press = async (page, aim) => { if (aim) { await ptr(page, 'pointerdown', 2, 2); await sleep(page, 150); } await ptr(page, 'pointerdown', 0, aim ? 3 : 1); };
const release = async (page, aim) => { await ptr(page, 'pointerup', 0, aim ? 2 : 0); if (aim) await ptr(page, 'pointerup', 2, 0); await sleep(page, 400); };
const ownerPos = () => owner.evaluate(() => window.__opensaMp.character().position);
const obsPos = () => observer.evaluate(() => window.__opensaMp.character().position);
const obsCam = () => observer.evaluate(() => window.__opensaCamera.snapshot().position);
const walkTo = async (minDist, maxDist, key = 'KeyW') => {
  const until = Date.now() + 60000;
  for (;;) {
    const d = planar(await ownerPos(), await obsPos());
    if (d >= minDist) { assert.ok(d <= maxDist, `overshot: ${d.toFixed(1)} m (max ${maxDist})`); return d; }
    assert.ok(Date.now() < until, `owner could not walk to ${minDist} m (stuck at ${d.toFixed(1)})`);
    await h.hold(owner, [key], 300); await sleep(owner, 100);
  }
};
/** One firing scenario on the owner; observer deltas are measured at the same time. */
async function fireScenario(name, { id, ammo, holdMs = 1200, aim = true, shots = null, shotsPerShot = 1, captures = 3 }) {
  const S = result.steps[name] = { id };
  await give(owner, id, ammo);
  const dist = planar(await ownerPos(), await obsPos()); S.distance = +dist.toFixed(2);
  const oc = await obsCam(); const op = await ownerPos(); S.observerCameraToOwner = +Math.hypot(oc[0] - op[0], oc[1] - op[1], oc[2] - (op[2] + 0.5)).toFixed(2);
  const c0 = await combat(owner); const a0 = await gf(owner); const b0 = await gf(observer);
  S.maxActive = { flashes: 0, casings: 0, lights: 0 }; S.activeAtCapture = [];
  await press(owner, aim);
  const t0 = Date.now(); let cap = 0;
  const poll = async () => { const g = await gf(owner); S.maxActive.flashes = Math.max(S.maxActive.flashes, g.flashes.active); S.maxActive.casings = Math.max(S.maxActive.casings, g.casings.active); S.maxActive.lights = Math.max(S.maxActive.lights, g.lights.active); return g; };
  const catchFlash = async (page, tag, n) => {
    // wait for the next spawn on `page`, then take a frame at once (flash life 0.12 s); record how many flashes were live right after.
    const base = (await gf(page)).flashes.spawned; const until = Date.now() + 700;
    while (Date.now() < until && (await gf(page)).flashes.spawned === base) await sleep(page, 10);
    const fileName = `${name}-${tag}-${n}`; const t = Date.now(); await shot(page, fileName);
    const g = await gf(page); S.activeAtCapture.push({ file: fileName, activeAfterFrame: g.flashes.active, casingsActive: g.casings.active, shotMs: Date.now() - t });
  };
  if (shots === 1) {
    // single pull: capture straight after the press (flash life 0.12 s), then release
    await catchFlash(owner, 'owner', 0); await sleep(owner, 100); await release(owner, aim);
  } else {
    while (Date.now() - t0 < holdMs) {
      await poll();
      if (cap < captures && Date.now() - t0 > 300) { await catchFlash(cap % 2 === 0 ? owner : observer, cap % 2 === 0 ? 'owner' : 'observer', Math.floor(cap / 2)); cap += 1; }
      await sleep(owner, 40);
    }
    await release(owner, aim);
  }
  await sleep(owner, 700);
  const c1 = await combat(owner); const a1 = await gf(owner); const b1 = await gf(observer);
  S.accepted = c1.accepted - c0.accepted; S.owner = delta(a0, a1); S.observer = delta(b0, b1); S.ownerFinal = a1; S.observerFinal = b1;
  save();
  return S;
}

(async () => {
  try {
    ({ owner, observer } = await h.launch());
    const suffix = Date.now().toString().slice(-5);
    result.ownerName = 'GunO' + suffix; result.observerName = 'GunV' + suffix;
    // Sequential boot + /vpnear per client: booting the second client while the first is still entering its derby car left the
    // first one seated (attempt 1, harness defect, run-b3a-1). Both end up on foot at the same fixture spot (Ganton).
    for (const [page, name] of [[owner, result.ownerName], [observer, result.observerName]]) {
      await h.boot(page, name);
      await wait(page, () => window.__opensaGunshotFx && window.__opensaCombat && window.__opensaCamera, null, 120000);
      await command(page, '/vpnear'); await sleep(page, 2500);
      await wait(page, () => !window.__opensaMp.enterState().seated && Math.abs(window.__opensaMp.character().position[0] - 2441.2) < 3, null, 15000);
    }
    await owner.bringToFront(); await owner.mouse.click(900, 500); await observer.bringToFront(); await observer.mouse.click(900, 500);
    // Near stage: step SIDEWAYS ~2.5 m (the observer's camera is 7 m behind the observer, so the owner stays inside the 10 m brass gate;
    // the owner shoots forward along the street, parallel to the observer, never at it).
    const gap0 = await walkTo(2.2, 3.4, 'KeyA');
    result.stepsGap = { gap0 }; save();

    await screenshot(owner, 'setup-owner'); await screenshot(observer, 'setup-observer');
    const initial = result.initial = { owner: await gf(owner), observer: await gf(observer) };
    assert.equal(initial.owner.shots.drawn + initial.owner.shots.refused, 0, 'gunfire stats start at zero (no stray shots)');

    // 1. Deagle (near): flash == light == casing == shots.drawn == accepted shots; one smoke per drawn shot; remote counterpart on the observer.
    const D = await fireScenario('deagle', { id: 24, ammo: 60, holdMs: 2200, captures: 5 });
    assert.ok(D.accepted >= 3, `deagle fired ${D.accepted} accepted shots`);
    assert.equal(D.owner.drawn, D.accepted, 'deagle: shots.drawn == accepted shots');
    assert.equal(D.owner.flashes, D.owner.drawn, 'deagle: flashes spawned == drawn');
    assert.equal(D.owner.lights, D.owner.drawn, 'deagle: lights spawned == drawn');
    assert.equal(D.owner.casings, D.owner.drawn, 'deagle: casings spawned == drawn');
    assert.equal(D.owner.refused, 0, 'deagle: nothing refused');
    assert.ok(D.owner.smokeLocal >= 1 && D.owner.smokeLocal <= D.owner.drawn, 'deagle: local gunsmoke at most one per drawn shot');
    assert.ok(D.maxActive.flashes <= 8 && D.maxActive.casings <= 24 && D.maxActive.lights <= 6, 'deagle: pools bounded');
    assert.ok(D.observer.drawn >= 1 && D.observer.drawn <= D.owner.drawn, `deagle remote: observer drew ${D.observer.drawn} of ${D.owner.drawn}`);
    assert.equal(D.observer.flashes, D.observer.drawn, 'deagle remote: flashes == drawn');
    assert.equal(D.observer.lights, D.observer.drawn, 'deagle remote: lights == drawn');
    assert.ok(D.observer.smokeRemote >= 1, 'deagle remote: remote gunsmoke spawned');
    assert.ok(D.observerCameraToOwner <= 9.5, `deagle remote: observer camera within the 10 m brass gate (${D.observerCameraToOwner} m)`);
    assert.equal(D.observer.casings, D.observer.drawn, 'deagle remote: brass for every remote shot within 10 m');

    // 2. Shotgun: ONE flash per pull.
    const SG = await fireScenario('shotgun', { id: 25, ammo: 40, shots: 1 });
    assert.equal(SG.accepted, 1, 'shotgun: exactly one accepted pull');
    assert.equal(SG.owner.drawn, 1, 'shotgun: one drawn');
    assert.equal(SG.owner.flashes, 1, 'shotgun: one flash per pull');
    assert.equal(SG.owner.lights, 1, 'shotgun: one light');
    assert.equal(SG.owner.casings, 1, 'shotgun: one brass');
    // held shotgun fire for frames (several pulls)
    const SGH = await fireScenario('shotgun-held', { id: 25, ammo: 40, holdMs: 3000, captures: 3 });
    assert.ok(SGH.accepted >= 2, 'shotgun held: several pulls');
    assert.equal(SGH.owner.flashes, SGH.accepted, 'shotgun held: one flash per pull');
    assert.equal(SGH.owner.drawn, SGH.accepted, 'shotgun held: drawn == pulls');

    // 3. M4 held: every shot flashes; brass on every shot or every other (cadence); pools bounded.
    const M4 = await fireScenario('m4', { id: 31, ammo: 300, holdMs: 3000, captures: 4 });
    assert.ok(M4.accepted >= 10, `m4 accepted ${M4.accepted}`);
    assert.equal(M4.owner.drawn, M4.accepted, 'm4: drawn == accepted');
    assert.equal(M4.owner.flashes, M4.owner.drawn, 'm4: flash per shot');
    assert.equal(M4.owner.lights, M4.owner.drawn, 'm4: light per shot');
    assert.ok(M4.owner.casings >= Math.floor(M4.owner.drawn / 2) - 1 && M4.owner.casings <= M4.owner.drawn, `m4: casings ${M4.owner.casings} of ${M4.owner.drawn} (every shot or every other)`);
    assert.ok(M4.maxActive.flashes <= 8 && M4.maxActive.casings <= 24 && M4.maxActive.lights <= 6, 'm4: pools bounded');
    assert.ok(M4.observer.drawn >= 3, 'm4 remote: observer draws the stream');

    // 4. Minigun: brass on every other shot (native throttle), pools bounded.
    const MG = await fireScenario('minigun', { id: 38, ammo: 400, holdMs: 2500, captures: 2 });
    assert.ok(MG.accepted >= 10, `minigun accepted ${MG.accepted}`);
    assert.equal(MG.owner.drawn + MG.owner.refused, MG.accepted, 'minigun: every accepted shot reached the planner (drawn + window-refused)');
    assert.ok(MG.owner.refused <= MG.accepted * 0.5, 'minigun: the 25 ms repeat window drops at most half of the shots');
    assert.equal(MG.owner.flashes, MG.owner.drawn, 'minigun: flash per drawn shot');
    assert.ok(MG.owner.casings >= 1 && MG.owner.casings <= Math.ceil(MG.owner.drawn / 2) + 1, `minigun: casings ${MG.owner.casings} of ${MG.owner.drawn} (every other)`);
    assert.ok(MG.maxActive.flashes <= 8 && MG.maxActive.casings <= 24 && MG.maxActive.lights <= 6, 'minigun: pools bounded');

    // 5. Negatives: spray 41, knife 4, country rifle 33 - no effect of any kind; refused grows for a rifle that reaches the planner.
    const SP = await fireScenario('neg-spray', { id: 41, ammo: 200, holdMs: 1200, captures: 1 });
    assert.deepEqual([SP.owner.drawn, SP.owner.flashes, SP.owner.lights, SP.owner.casings, SP.owner.smokeLocal], [0, 0, 0, 0, 0], 'spray: nothing drawn');
    const KN = await fireScenario('neg-knife', { id: 4, ammo: 1, holdMs: 1200, aim: false, captures: 1 });
    assert.deepEqual([KN.owner.drawn, KN.owner.flashes, KN.owner.lights, KN.owner.casings, KN.owner.smokeLocal], [0, 0, 0, 0, 0], 'knife: nothing drawn');
    const CR = await fireScenario('neg-country', { id: 33, ammo: 30, holdMs: 2500, captures: 1 });
    assert.ok(CR.accepted >= 1, 'country rifle fired');
    assert.deepEqual([CR.owner.drawn, CR.owner.flashes, CR.owner.lights, CR.owner.casings, CR.owner.smokeLocal], [0, 0, 0, 0, 0], 'country rifle: nothing drawn');
    assert.ok(CR.owner.refused >= 1, 'country rifle: shots.refused grew');
    assert.deepEqual([CR.observer.drawn, CR.observer.flashes, CR.observer.casings, CR.observer.smokeRemote], [0, 0, 0, 0], 'country rifle remote: nothing drawn');

    // 6. Distance (observer view of the shooter): 12-25 m = flash and smoke, no brass; > 25 m nothing.
    await give(owner, 24, 200);
    const gapMid = await walkTo(13, 19); result.stepsGap.mid = gapMid;
    const MID = await fireScenario('far-mid', { id: 24, ammo: 60, holdMs: 1800, captures: 2 });
    assert.ok(MID.observerCameraToOwner > 10.5 && MID.observerCameraToOwner < 24.5, `mid: camera ${MID.observerCameraToOwner} m`);
    assert.ok(MID.observer.drawn >= 1, 'mid: observer draws flash/smoke within 25 m');
    assert.equal(MID.observer.casings, 0, 'mid: no brass beyond 10 m');
    assert.ok(MID.observer.smokeRemote >= 1, 'mid: remote gunsmoke');
    const gapFar = await walkTo(32, 45); result.stepsGap.far = gapFar;
    const FAR = await fireScenario('far-out', { id: 24, ammo: 60, holdMs: 1500, captures: 1 });
    assert.ok(FAR.observerCameraToOwner > 26, `far: camera ${FAR.observerCameraToOwner} m`);
    assert.deepEqual([FAR.observer.drawn, FAR.observer.flashes, FAR.observer.casings, FAR.observer.smokeRemote], [0, 0, 0, 0], 'far: nothing beyond 25 m');
    assert.ok(FAR.observer.refused >= 1, 'far: shots.refused grew on the observer (206 arrived, gate refused)');
    assert.equal(h.result.errors.length, 0, 'no page errors');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of [owner, observer]) { if (page) { try { await screenshot(page, 'failure-' + (page === owner ? 'owner' : 'observer')); } catch {} } }
  } finally { await h.finish([owner, observer]); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
