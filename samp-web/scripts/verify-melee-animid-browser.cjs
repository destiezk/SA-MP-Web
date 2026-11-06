/** Melee AnimationID gate (OPEN 4): the attacker throws one real fist punch and
 * one knife swing; the OBSERVER's client must receive the relayed 207
 * AnimationIDs (fighta 1136-1138, knife 749-750-751) — the table ids of the
 * clips the attacker's own rig plays — and must see NONE while idle (the
 * presentation self-expires). Self-consistency proof, not native parity:
 * samp-web/docs/HISTORY.md#melee-animid-2026-10-29. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'melee-animid', output }), { flag: 'wx' });
const sources = [
  'samp-web/src/client/samp-session.ts',
  'opensa-main/packages/game/src/plugins/mp/animation-index.ts',
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-melee-animid-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Ani' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
let browser, victim, attacker, deadline;
const pages = () => [victim, attacker];
const who = (page) => page === victim ? 'observer' : 'attacker';
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const command = async (page, text) => {
  await page.locator('input[placeholder^="T to chat"]').fill(text, { timeout: 2000 });
  await page.locator('input[placeholder^="T to chat"]').press('Enter');
  result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300);
};
const screenshot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
const pointerEvent = (page, type, button, buttons) => page.evaluate(([type, button, buttons]) => {
  document.querySelector('canvas').dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons,
  }));
}, [type, button, buttons]);
const focusPage = async (page) => {
  await page.bringToFront();
  await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
  await page.evaluate(() => document.activeElement?.blur());
};
/** The accepted melee harness's pattern: AIM HELD ~400 ms, then the LMB fire tap. */
const punch = async (page) => {
  await pointerEvent(page, 'pointerdown', 2, 2); // aim (RMB), held
  await page.waitForTimeout(400);
  await pointerEvent(page, 'pointerdown', 0, 3); // fire (LMB)
  await page.waitForTimeout(150);
  await pointerEvent(page, 'pointerup', 0, 2);
  await pointerEvent(page, 'pointerup', 2, 0);
};
async function boot(page, name) {
  console.log('boot ' + name);
  page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
  page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ who: who(page), type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 128) result.console.shift(); save(); });
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicleCombat, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned');
  await wait(page, () => window.__opensaMp.character().grounded);
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null;
    result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    [victim, attacker] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(victim, 'AniV' + suffix); await boot(attacker, 'AniR' + suffix);
    result.attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
    // The OBSERVER's rig is the observable: the received 207 AnimationID drives
    // remote-player.applyFoot -> rig.setAnimationId, and __opensaRigs.snapshot()
    // reports the rig's clip decision (the accepted rig-diagnostics hook).
    const rigClip = (page) => page.evaluate((id) => {
      const row = window.__opensaRigs.snapshot().players.find((row) => row.id === id);
      return row ? row.clip : null;
    }, result.attackerId);
    // Arm fists via the real Q weapon cycle (spawn class equips a pistol).
    // The attacker must be FOREGROUND: its render loop is what pushes
    // localState (and the swing's animationId) into the session.
    await focusPage(attacker);
    let armed = null;
    for (let press = 0; press < 6; press += 1) {
      await attacker.keyboard.press('KeyQ');
      await attacker.waitForTimeout(200);
      armed = await attacker.evaluate(() => window.__opensaMp.melee?.().armed ?? null);
      if (armed && armed.combo === 'UNARMED_1') break;
    }
    result.fistArmed = armed; save();
    assert.ok(armed && armed.combo === 'UNARMED_1' && armed.weaponId === 0, 'Q cycle reaches fists');

    // One real punch; the observer's rig must PLAY the fighta clip (the relayed
    // AnimationID) within the swing window.
    await focusPage(attacker);
    await punch(attacker);
    await wait(victim, (id) => {
      const row = window.__opensaRigs.snapshot().players.find((row) => row.id === id);
      return row !== undefined && row.clip !== null && row.clip.startsWith('fighta');
    }, result.attackerId, 6000);
    const fistClip = await rigClip(victim);
    result.fistClip = fistClip; save();
    await screenshot(victim, '01-fist-observer'); await screenshot(attacker, '02-fist-attacker');

    // Idle window: after the swing presentation expires, the rig leaves the fight clip.
    await victim.waitForTimeout(2500);
    const idleClip = await rigClip(victim);
    result.idleClip = idleClip; save();
    assert.ok(idleClip === null || !idleClip.startsWith('fighta'), 'The fight clip self-expires on the observer');

    // Knife phase: the accepted arming path, then one swing -> knife ids.
    await command(attacker, '/erwep 4 1');
    await attacker.waitForTimeout(800);
    const knifeAt = Date.now();
    await focusPage(attacker);
    await punch(attacker);
    await wait(victim, (id) => {
      const row = window.__opensaRigs.snapshot().players.find((row) => row.id === id);
      return row !== undefined && row.clip !== null && row.clip.startsWith('knife');
    }, result.attackerId, 6000);
    const knifeClip = await rigClip(victim);
    result.knifeClip = knifeClip; save();
    await screenshot(victim, '03-knife-observer');
    assert.equal(result.errors.length, 0);
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of pages()) { if (page) { try { await screenshot(page, 'failure-' + who(page)); } catch {} } }
  } finally {
    clearTimeout(deadline);
    for (const page of pages()) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
