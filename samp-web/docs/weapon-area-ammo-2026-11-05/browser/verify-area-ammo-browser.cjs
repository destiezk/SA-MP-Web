/** Local AREA_EFFECT ammunition + firearm muzzle-smoke gate (PREPARED, NOT RUN when authored: no browsers were allowed).
 * One client, existing services (vite :5173, assets, bridge, omp-server fixture). Serial, under caffeinate -dimsu.
 * ENGINE_PROOF_OUTPUT_DIR must name a NONEXISTENT directory. Fresh Brave context, --mute-audio.
 * PointerEvents are synthetic canvas input (the weapon-FX gates' pattern), not trusted hardware events.
 * Assertions: window.__opensaCombat.snapshot() (slots/weapon/weaponPresentation/shots), __opensaWeaponFireFx, __opensaGunshotFx.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'fresh ENGINE_PROOF_OUTPUT_DIR required');
for (const lock of ['/tmp/samp-overnight.lock', '/tmp/verify-public-run.lock']) assert.ok(!fs.existsSync(lock), `${lock} already exists`);
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'area-ammo-gate', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/packages/game/src/weapons/weapon-system.ts',
  'opensa-main/packages/game/src/weapons/weapon-state.ts',
  'opensa-main/packages/game/src/weapons/gunshot-fx.ts',
  'omp-server/gamemodes/derby.pwn',
  'omp-server/gamemodes/derby.amx',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
const proof = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), steps: {}, errors: [], screenshots: [], completed: false };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(proof, null, 2));
let browser, context, page;
const screenshot = async (name) => { await page.screenshot({ path: path.join(output, `${name}.png`), style: '.sa-capture{visibility:hidden!important}' }); proof.screenshots.push(name); save(); };
const pointer = (type, button, buttons) => page.evaluate(([type, button, buttons]) => document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons })), [type, button, buttons]);
const combat = () => page.evaluate(() => {
  const s = window.__opensaCombat.snapshot();
  return { slots: s.slots, hud: s.weapon, presentation: s.weaponPresentation, shots: s.shots.length };
});
const wire = () => page.evaluate(() => window.__opensaMp.localWire().weapon);
const fx = () => page.evaluate(() => ({ attached: window.__opensaWeaponFireFx.attached(), instances: window.__opensaWeaponFireFx.instances(), gun: window.__opensaGunshotFx.counts(), gunStats: window.__opensaGunshotFx.stats() }));
const total = (c, name) => { const slot = c.slots.find((s) => s.name === name); return slot ? slot.clip + slot.reserve : -1; };
const select = async (id) => {
  for (let i = 0; i < 8; i++) {
    if ((await wire()) === id) return;
    await page.keyboard.down('KeyQ'); await page.waitForTimeout(150); await page.keyboard.up('KeyQ'); await page.waitForTimeout(700);
  }
  assert.equal(await wire(), id, `select ${id}`);
};
const give = async (id, ammo) => {
  const chat = page.locator('input[placeholder^="T to chat"]');
  // /erwep grants + arms (RPC 22 tops up), /ammo then sets the exact total (SetPlayerAmmo, RPC 145) so every step starts known.
  await chat.fill(`/erwep ${id} 1`); await chat.press('Enter'); await page.waitForTimeout(500); await select(id);
  await chat.fill(`/ammo ${id} ${ammo}`); await chat.press('Enter'); await page.waitForTimeout(500);
};
const hold = async (ms, aim) => {
  if (aim) { await pointer('pointerdown', 2, 2); await page.waitForTimeout(150); }
  await pointer('pointerdown', 0, aim ? 3 : 1); await page.waitForTimeout(ms);
};
const release = async (aim) => { await pointer('pointerup', 0, aim ? 2 : 0); if (aim) await pointer('pointerup', 2, 0); await page.waitForTimeout(300); };
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage();
    page.on('pageerror', (e) => { proof.errors.push(e.message); save(); });
    await page.goto('http://localhost:5173'); await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click();
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => !!window.__opensaMp?.vitals && !!window.__opensaWeaponFireFx && !!window.__opensaGunshotFx && !!window.__opensaCombat, null, { timeout: 180000, polling: 200 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill('AreaAmmo'); await page.getByRole('button', { name: 'Connect' }).first().click(); await page.getByRole('button', { name: 'SPAWN' }).click();
    await page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout: 60000, polling: 200 });
    const chat = page.locator('input[placeholder^="T to chat"]');
    await chat.fill('/vpnear'); await chat.press('Enter'); await page.waitForTimeout(2000); // on foot (the buggy start fails the on-foot gate)

    // 1-3. Spray / flamethrower / extinguisher: ammunition spent locally, no 206 shot, stops on release.
    for (const [id, weapon, label] of [[41, 'SPRAYCAN', 'spray'], [37, 'FTHROWER', 'flamethrower'], [42, 'EXTINGUISHER', 'extinguisher']]) {
      await give(id, 400); const before = await combat(); const fxBefore = await fx();
      await hold(1200, true); const firing = await combat(); const fxFiring = await fx(); await screenshot(`${label}-firing`);
      await release(true); const released = await combat(); await page.waitForTimeout(600); const idle = await combat(); await screenshot(`${label}-released`);
      proof.steps[label] = { before, firing, released, idle, fxBefore, fxFiring };
      save();
      const spent = total(before, weapon) - total(firing, weapon);
      const rounds = firing.presentation.areaShotSequence - before.presentation.areaShotSequence;
      assert.ok(rounds >= 10, `${label}: at least 10 local rounds in 1.2 s (got ${rounds})`);
      assert.equal(spent, rounds, `${label}: exactly one round per accepted shot (spent ${spent}, rounds ${rounds})`);
      assert.ok(total(firing, weapon) >= 0, `${label}: total never negative`);
      assert.equal(firing.presentation.acceptedShotSequence, before.presentation.acceptedShotSequence, `${label}: no accepted hitscan shot`);
      assert.equal(firing.shots, before.shots, `${label}: no 206 shot row (weaponShot never emitted)`);
      assert.equal(firing.presentation.areaFiring, true, `${label}: stream follows accepted rounds`);
      assert.ok(fxFiring.instances.includes('local:fire'), `${label}: attached stream present while firing`);
      assert.equal(idle.presentation.areaFiring, false, `${label}: stream stops after release`);
      assert.equal(total(idle, weapon), total(released, weapon), `${label}: no spend after release`);
    }

    // 4. Empty magazine: 3 rounds -> 0, never negative, no further shots, no reload without reserve.
    await give(41, 3); { const before = await combat(); await hold(900, true); const after = await combat(); await screenshot('spray-empty'); await release(true);
      proof.steps.empty = { before, after }; save();
      assert.equal(total(after, 'SPRAYCAN'), 0, 'empty: total reaches exactly 0');
      assert.equal(after.presentation.areaShotSequence - before.presentation.areaShotSequence, 3, 'empty: exactly 3 rounds, none after');
      assert.equal(after.hud.reloading, false, 'empty: no reload without reserve');
      assert.equal(after.presentation.areaFiring, false, 'empty: no stream'); }

    // 5. Reload: 501 rounds (clip 500 + reserve 1) spent at the 30 Hz cadence (about 17 s), reload observed, last round fired.
    await give(41, 501); { const before = await combat(); await hold(100, true); let sawReloading = false;
      for (let i = 0; i < 260 && !sawReloading; i++) { await page.waitForTimeout(100); const c = await combat(); sawReloading = c.hud.reloading; }
      await screenshot('spray-reload'); const during = await combat(); await page.waitForTimeout(1500); const after = await combat(); await release(true);
      proof.steps.reload = { before, during, after, sawReloading }; save();
      assert.ok(sawReloading, 'reload: hud.reloading observed after the 500th round');
      assert.equal(during.presentation.areaFiring, false, 'reload: stream stops during reload');
      assert.equal(total(after, 'SPRAYCAN'), 0, 'reload: the reserved round was fired after the reload'); }

    // 6. Camera: no ammunition spent without MODE_CAMERA (native TakePhotograph returns false), no 206.
    await give(43, 20); { const before = await combat(); await hold(600, false); const after = await combat(); await screenshot('camera'); await release(false);
      proof.steps.camera = { before, after }; save();
      assert.equal(total(after, 'CAMERA'), total(before, 'CAMERA'), 'camera: ammunition untouched');
      assert.equal(after.shots, before.shots, 'camera: no 206'); }

    // 7. Firearm muzzle smoke: Colt, one smoke per accepted shot while the model's gunflash frame is loaded; none for spray.
    await give(22, 60); { const before = await fx(); const c0 = await combat(); await hold(1500, true); const after = await fx(); const c1 = await combat(); await screenshot('colt-gunsmoke'); await release(true);
      proof.steps.gunsmoke = { before, after, c0, c1 }; save();
      assert.ok(c1.presentation.acceptedShotSequence > c0.presentation.acceptedShotSequence, 'colt: accepted shots');
      assert.ok(after.gun.local > before.gun.local, 'colt: local gunsmoke spawned from the authored muzzle');
      assert.ok(after.gun.local - before.gun.local <= c1.presentation.acceptedShotSequence - c0.presentation.acceptedShotSequence, 'colt: at most one smoke per shot'); }
    await give(41, 50); { const before = await fx(); await hold(800, true); const after = await fx(); await release(true);
      proof.steps.noSmokeForSpray = { before, after }; save();
      assert.equal(after.gun.local, before.gun.local, 'spray: no gunsmoke'); }

    assert.deepEqual(proof.errors, [], 'no page errors'); proof.completed = true;
  } catch (error) {
    proof.failure = error?.stack ?? String(error);
    if (page) await screenshot('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    if (page) await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {});
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    proof.finishedAt = new Date().toISOString(); proof.sourceHashesAfter = hashes();
    proof.sourceDrift = sources.filter((s) => proof.sourceHashesBefore[s] !== proof.sourceHashesAfter[s]);
    if (proof.sourceDrift.length) { proof.completed = false; process.exitCode = 1; }
    save();
    try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock); } catch {}
  }
})();
