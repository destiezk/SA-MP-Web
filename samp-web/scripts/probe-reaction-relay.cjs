/** One-off diagnostic: punch until the victim's watcher detects, then witness BOTH halves of the
 * reaction relay — the victim's outgoing localWire().animationId (send seam) and the attacker's
 * rig rows (receive side). Not a gate; prints to stdout. */
const path = require('node:path');
const root = path.resolve('/Users/roman/Downloads/SA webasm');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const pointerEvent = (page, type, button, buttons) => page.evaluate(([type, button, buttons]) => {
  document.querySelector('canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons }));
}, [type, button, buttons]);
const focusPage = async (page) => {
  await page.bringToFront();
  await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
  await page.evaluate(() => document.activeElement?.blur());
};
const punch = async (page) => {
  await pointerEvent(page, 'pointerdown', 2, 2);
  await page.waitForTimeout(400);
  await pointerEvent(page, 'pointerdown', 0, 3);
  await page.waitForTimeout(150);
  await pointerEvent(page, 'pointerup', 0, 2);
  await pointerEvent(page, 'pointerup', 2, 0);
};
async function boot(page, name) {
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned');
  await wait(page, () => window.__opensaMp.character().grounded);
}
(async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
    args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  try {
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    const [victim, attacker] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(victim, 'ProV' + suffix); await boot(attacker, 'ProA' + suffix);
    const victimId = await victim.evaluate(() => window.__opensaMp.mp.localPlayerId());
    const attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
    console.log('ids victim=' + victimId + ' attacker=' + attackerId);
    await focusPage(attacker);
    for (let press = 0; press < 6; press += 1) {
      await attacker.keyboard.press('KeyQ');
      await attacker.waitForTimeout(200);
      const armed = await attacker.evaluate(() => window.__opensaMp.melee?.().armed ?? null);
      if (armed && armed.combo === 'UNARMED_1') break;
    }
    let detection = null;
    for (let attempt = 1; attempt <= 5 && detection === null; attempt += 1) {
      await focusPage(attacker);
      await punch(attacker);
      await focusPage(victim);
      for (let poll = 0; poll < 10; poll += 1) {
        await victim.waitForTimeout(200);
        detection = await victim.evaluate(() => {
          const record = window.__opensaMp.victimMelee();
          return record && record.detected && record.reactionPresented ? { presented: record.reactionPresented, atMs: record.atMs } : null;
        });
        if (detection) break;
      }
      console.log('attempt ' + attempt + ' detection=' + JSON.stringify(detection));
    }
    if (detection === null) { console.log('NO DETECTION'); return; }
    const t0 = Date.now();
    for (let step = 0; step < 26; step += 1) {
      const wire = await victim.evaluate(() => {
        const state = window.__opensaMp.localWire();
        return { animationId: state.animationId ?? null, animationFlags: state.animationFlags ?? null };
      }).catch((e) => ({ err: String(e).slice(0, 60) }));
      const rows = await attacker.evaluate((pid) => window.__opensaRigs.snapshot().players
        .filter((r) => r.id === pid)
        .map((r) => ({ clip: r.clip, source: r.source, hasRig: r.hasRig })), victimId)
        .catch((e) => ({ err: String(e).slice(0, 60) }));
      console.log(JSON.stringify({ t: Date.now() - t0, wire, attackerRowsForVictim: rows }));
      await Promise.all([victim, attacker].map((p) => p.waitForTimeout(120)));
    }
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
