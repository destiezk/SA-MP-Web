/** ER4/5/6 browser gate. Run from samp-web after server-world-proof.ts and the preserved addon build.
 * Requires local OpenSA :5173, assets :3001, bridge :8765, compiled derby :7777.
 * OPENSA_PROOF_URL / OPENSA_BROWSER_EXECUTABLE override the local app/browser.
 * ENGINE_PROOF_OUTPUT_DIR defaults /tmp/server-world-browser. Fresh context does not flush OS caches.
 * Screenshots hide only the pointer-lock prompt. Physics rays exclude the local character.
 * ENGINE_PROOF_TRACK=removal runs only the RemoveBuilding lifecycle slice (default all).
 * --help prints usage without opening a browser or writing artifacts.
 * Syntax gate: node --check scripts/verify-server-world-browser.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
if (process.argv[2] === '--help' || process.argv[2] === '-h') {
  console.log('Usage: npm run proof:serverworld:browser');
  console.log(
    'Requires rebuilt addon assets, OpenSA :5173, assets :3001, bridge :8765 and compiled derby :7777.',
  );
  console.log(
    'OPENSA_PROOF_URL overrides the app URL; OPENSA_BROWSER_EXECUTABLE selects a Chromium executable.',
  );
  console.log(
    'ENGINE_PROOF_OUTPUT_DIR selects evidence output (default /tmp/server-world-browser).',
  );
  console.log(
    'ENGINE_PROOF_TRACK=removal selects only RemoveBuilding verification; default all includes collision/addon gates.',
  );
  console.log(
    'Run sequentially with other proofs. Uses Playwright from the sibling opensa-main installation.',
  );
  process.exit(0);
}
if (process.argv.length > 2)
  throw new Error(
    'This browser proof takes environment settings only; use --help for usage',
  );
const track = process.env.ENGINE_PROOF_TRACK || 'all';
if (track !== 'all' && track !== 'removal')
  throw new Error('ENGINE_PROOF_TRACK must be all or removal');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
if (appUrl.protocol !== 'http:' && appUrl.protocol !== 'https:')
  throw new Error('OPENSA_PROOF_URL must use http: or https:');
if (
  process.env.OPENSA_BROWSER_EXECUTABLE &&
  !fs.existsSync(process.env.OPENSA_BROWSER_EXECUTABLE)
)
  throw new Error('OPENSA_BROWSER_EXECUTABLE does not exist');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(
  path.join(root, 'opensa-main/node_modules/playwright'),
);
const dir = process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/server-world-browser';
fs.mkdirSync(dir, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  commands: [],
  samples: [],
  errors: [],
  track,
};
const save = () =>
  fs.writeFileSync(
    path.join(dir, 'proof.json'),
    JSON.stringify(result, null, 2),
  );
const out = (value) => console.log(JSON.stringify(value));
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({
    executablePath:
      process.env.OPENSA_BROWSER_EXECUTABLE ||
      (fs.existsSync(brave) ? brave : undefined),
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => {
    result.errors.push(error.message);
    out({ pageerror: error.message, stack: error.stack });
  });
  const wait = (fn) => page.waitForFunction(fn, null, { timeout: 30000 });
  const click = (text) =>
    page.evaluate(
      (text) =>
        [...document.querySelectorAll('button')]
          .find(
            (b) => b.textContent.trim().toLowerCase() === text.toLowerCase(),
          )
          ?.click(),
      text,
    );
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    await page.waitForTimeout(250);
  };
  const ray = (origin, direction, reach) =>
    page.evaluate(
      ([origin, direction, reach]) =>
        window.__opensaMp.raycast(origin, direction, reach),
      [origin, direction, reach],
    );
  const fenceCount = (target) =>
    page.evaluate((target) => {
      const keys = new Set();
      window.__opensaWorld.root.traverse((node) => {
        for (const inst of node.userData.region?.instances || [])
          if (
            inst.id === 1410 &&
            Math.hypot(...inst.position.map((v, i) => v - target[i])) < 0.15
          )
            keys.add(inst.id + ':' + inst.position.join(','));
      });
      return keys.size;
    }, target);
  const sample = async (tag) => {
    const data = await page.evaluate(() => ({
      world: window.__opensaWorld.snapshot(),
      objects: window.__opensaObjects.snapshot(),
      session: window.__opensaMp.session(),
      radar: window.__opensaRadar.snapshot(),
      rigs: window.__opensaRigs.snapshot(),
      floor: (() => {
        const p = window.__opensaRadar.snapshot().origin;
        return window.__opensaMp.raycast([p.x, p.y, p.z], [0, 0, -1], 50);
      })(),
    }));
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row);
    out(row);
    save();
    return row;
  };
  const shot = async (name) => {
    await page.evaluate(() =>
      document.querySelector('button[aria-label="Dismiss"]')?.click(),
    );
    // Streaming fades new cells in; capture their settled appearance after the geometry/ray gate.
    await page.waitForTimeout(800);
    return page.screenshot({
      path: path.join(dir, `${name}.png`),
      style: '.sa-capture{visibility:hidden!important}',
    });
  };
  const walk = async (key, ms) => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
    await page.waitForTimeout(300);
  };
  const settled = async () =>
    wait(() => {
      const w = window.__opensaWorld.snapshot();
      return (
        w.revision === w.streaming.revision &&
        w.revision === w.collision.revision &&
        w.collision.loadingCells === 0 &&
        w.streaming.loadingCells === 0
      );
    });
  try {
    const start = Date.now();
    await page.goto(appUrl.href);
    await page.evaluate(() =>
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent.includes('Run Extended SA'))
        .click(),
    );
    await page.waitForTimeout(500);
    await click('OK');
    await page.waitForFunction(
      () =>
        !!window.__opensaObjects &&
        !!window.__opensaWorld &&
        !!window.__opensaMp,
      null,
      { timeout: 180000 },
    );
    result.startupMs = Date.now() - start;
    await page.evaluate(() =>
      document.querySelector('button[aria-label="Dismiss"]')?.click(),
    );
    await page.locator('input[placeholder="nickname"]').fill(
      'erphys' + Date.now().toString().slice(-6),
    );
    await page.waitForTimeout(100);
    await click('Connect');
    await wait(() =>
      [...document.querySelectorAll('button')].some(
        (b) => b.textContent.trim() === 'SPAWN',
      ),
    );
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    if (result.track !== 'removal') {
      // This gate tests loaded authored collision. Cold create-and-teleport
      // readiness is separate: on-demand models can arrive after the capsule.
      result.collisionStartup = 'server-freeze-until-authored-colliders-ready';
      await command('/freeze');
      await command('/ercol');
      await wait(() =>
        [1365, 19379, 19353].every((id) =>
          window.__opensaObjects
            .snapshot()
            .some((o) => o.modelId === id && o.collision.status === 'ready'),
        ),
      );
      await command('/unfreeze');
      await page.waitForTimeout(1500);
      const native = await sample('native-platform-standing');
      assert.ok(Math.abs(native.radar.origin.z - 37.073) < 0.35);
      assert.ok(Math.abs(native.floor.point[2] - 36.15286) < 0.05);
      const missing = native.objects.find((o) => o.modelId === 32766);
      assert.ok(
        missing &&
          missing.collision.bodies === 0 &&
          missing.collision.status !== 'ready',
      );
      assert.equal(
        await ray([2525, -1675, 37], [0, 0, -1], 4),
        null,
        'fallback primitive must not become a collider',
      );
      await walk('w', 350);
      const nativeWalk = await sample('native-platform-walking');
      assert.ok(
        Math.hypot(
          nativeWalk.radar.origin.x - native.radar.origin.x,
          nativeWalk.radar.origin.y - native.radar.origin.y,
        ) > 0.2,
        'native authored floor blocked walking',
      );
      assert.ok(nativeWalk.radar.origin.z > 36.8);
      await shot('native-platform');
      await command('/ercoladdon');
      await page.waitForTimeout(1200);
      const addon = await sample('addon-platform-standing');
      assert.ok(
        addon.floor &&
          addon.floor.point[2] > 34.9 &&
          addon.floor.point[2] < 35.3,
      );
      assert.ok(addon.radar.origin.z > 35.8 && addon.radar.origin.z < 36.5);
      await command('/eraddonped');
      await wait(() =>
        window.__opensaRigs
          .snapshot()
          .actors.some((a) => a.name === 'skin 300' && a.hasRig),
      );
      const actor = await sample('addon-skin-300');
      assert.ok(
        actor.rigs.actors.some((a) => a.hasRig && a.name === 'skin 300'),
      );
      assert.ok(
        await ray([2510, -1675, 36.3], [0, 1, 0], 4),
        'authored wall collider absent',
      );
      await walk('w', 1300);
      const blocked = await sample('wall-blocks-real-movement');
      assert.ok(
        blocked.radar.origin.y < -1673.1 && blocked.radar.origin.y > -1675.5,
      );
      await shot('addon-platform-wall');
      await command('/ercolwalloff');
      await wait(
        () =>
          !window.__opensaObjects.snapshot().some((o) => o.modelId === 19353),
      );
      assert.equal(
        await ray([2510, -1675, 36.3], [0, 1, 0], 4),
        null,
        'destroyed wall still collides',
      );
      await walk('w', 800);
      const through = await sample('walk-through-destroyed-wall');
      assert.ok(
        through.radar.origin.y > -1672.6,
        'player could not cross destroyed wall',
      );
      const moveStart = Date.now();
      await command('/ercolmove');
      await page.waitForTimeout(500);
      const moving = await sample('move-2-metres-per-second');
      const moveX = moving.objects.find((o) => o.modelId === 1365).position.x;
      result.observedMoveSpeed =
        (moveX - 2495) / ((Date.now() - moveStart) / 1000);
      assert.ok(
        result.observedMoveSpeed > 1.5 && result.observedMoveSpeed < 2.5,
        'Move speed must be 2 units/second',
      );
      const movingRay = await ray([moveX, -1675, 40], [0, 0, -1], 6);
      assert.ok(movingRay && Math.abs(movingRay.point[2] - 36.15286) < 0.05);
      await command('/ercolstop');
      const stopped = await sample('stop-object');
      const stoppedX = stopped.objects.find((o) => o.modelId === 1365).position
        .x;
      await page.waitForTimeout(700);
      const later = await sample('stop-object-held');
      assert.ok(
        Math.abs(
          later.objects.find((o) => o.modelId === 1365).position.x - stoppedX,
        ) < 0.15,
      );
      await command('/ercolset');
      await page.waitForTimeout(150);
      const posed = await sample('position-rotation-update');
      assert.equal(
        posed.objects.find((o) => o.modelId === 1365).position.x,
        2501,
      );
      assert.equal(await ray([2495, -1675, 40], [0, 0, -1], 6), null);
      assert.ok(await ray([2501, -1675, 40], [0, 0, -1], 6));
      assert.equal(
        await ray([2503.2, -1675, 40], [0, 0, -1], 6),
        null,
        '90 degree yaw did not narrow the X span',
      );
      assert.ok(
        await ray([2501, -1672.8, 40], [0, 0, -1], 6),
        '90 degree yaw did not extend the Y span',
      );
      const beforeDrop = through.radar.origin.z;
      await command('/ercolclear');
      await wait(
        () =>
          !window.__opensaObjects
            .snapshot()
            .some((o) => [1365, 19379, 19353, 32766].includes(o.modelId)),
      );
      await page.waitForTimeout(600);
      const fell = await sample('support-destroyed-player-falls');
      assert.ok(
        fell.radar.origin.z < beforeDrop - 1,
        'destroyed platform still supports player',
      );
    }
    const target = [2491.8984375, -1688.1015625, 13.28125],
      neighbor = [2487.3984375, -1688.1015625, 13.28125];
    await command('/errmstart');
    await settled();
    await page.waitForTimeout(700);
    assert.equal(await fenceCount(target), 1);
    assert.equal(await fenceCount(neighbor), 1);
    assert.ok(await ray([target[0], target[1] + 2, 13.5], [0, -1, 0], 3));
    await walk('w', 1100);
    const fenceBlocked = await sample('native-fence-blocks');
    assert.ok(
      fenceBlocked.radar.origin.y > target[1] + 0.1,
      'native fence did not block',
    );
    await shot('fence-before-removal');
    const revision = fenceBlocked.world.revision;
    await command('/errmfence');
    await settled();
    await wait(() => window.__opensaWorld.snapshot().revision > 0);
    const removed = await sample('fence-removed-render-and-physics');
    assert.ok(removed.world.revision > revision);
    assert.equal(removed.world.removals, 1);
    assert.equal(await fenceCount(target), 0);
    assert.equal(await fenceCount(neighbor), 1);
    assert.equal(
      await ray([target[0], target[1] + 2, 13.5], [0, -1, 0], 3),
      null,
    );
    assert.ok(await ray([neighbor[0], neighbor[1] + 2, 13.5], [0, -1, 0], 3));
    await shot('fence-after-removal');
    await walk('w', 800);
    const opening = await sample('walk-through-native-opening');
    assert.ok(
      opening.radar.origin.y < target[1] - 0.25,
      'removed native fence still blocks player',
    );
    await command('/erint5');
    await wait(() => window.__opensaWorld.snapshot().interior === 5);
    await settled();
    await command('/errmstart');
    await settled();
    assert.equal(await fenceCount(target), 0);
    assert.equal(await fenceCount(neighbor), 1);
    await sample('removal-persists-interior-revisit');
    await command('/errmwild');
    await settled();
    assert.equal(await fenceCount(neighbor), 0);
    assert.equal(
      await ray([neighbor[0], neighbor[1] + 2, 13.5], [0, -1, 0], 3),
      null,
    );
    const wildcard = await sample('wildcard-removal');
    assert.equal(wildcard.world.removals, 2);
    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed');
    await wait(
      () => window.__opensaWorld.snapshot().removals === 0 && window.__opensaObjects.snapshot().length === 0,
    );
    await settled();
    const offline = await sample('disconnect-restores-native-world');
    assert.equal(offline.world.removals, 0);
    assert.equal(offline.objects.length, 0);
    assert.equal(await fenceCount(target), 1);
    assert.equal(await fenceCount(neighbor), 1);
    assert.ok(await ray([target[0], target[1] + 2, 13.5], [0, -1, 0], 3));
    assert.equal(result.errors.length, 0);
    result.completed = true;
    save();
    out({ completed: true });
  } catch (error) {
    await sample('failure-state').catch(() => {});
    result.failure = error.stack || String(error);
    save();
    out({ failure: result.failure });
    await shot('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
