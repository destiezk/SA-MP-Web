/** Melee victim-reaction RELAY gate (extends OPEN 4, samp-web/docs/HISTORY.md#melee-animid-2026-10-29): the attacker
 * lands one real fist punch; the VICTIM's watcher presents the recovered reaction (hita / ko)
 * on his own ped AND — the new seam — the outgoing 207 carries the reaction's table id; the
 * ATTACKER page is the remote observer: his rig for the victim must PLAY that reaction clip
 * (receive-side admission for 1170-1211 in remote-ped-rig.ts), matching the victim's presented
 * clip, and must leave it when the presentation self-expires. Self-consistency proof, same basis
 * as OPEN 4. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'melee-reaction-relay', output }), { flag: 'wx' });
const sources = [
  'samp-web/src/client/samp-session.ts',
  'opensa-main/packages/game/src/plugins/mp/animation-index.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-ped-rig.ts',
  'opensa-main/packages/game/src/plugins/mp/victim-melee-watcher.ts',
  'opensa-main/packages/game/src/weapons/melee-swing.ts',
  'opensa-main/packages/game/src/weapons/victim-melee.ts',
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-melee-reaction-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), name: 'Rea' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], console: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
let browser, victim, attacker, deadline;
const pages = () => [victim, attacker];
const who = (page) => page === victim ? 'victim' : 'attacker';
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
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
const rigClipOf = (page, id) => page.evaluate((pid) => {
  const row = window.__opensaRigs.snapshot().players.find((row) => row.id === pid);
  return row ? row.clip : null;
}, id);
const REACTION = /^(hita|ko)/;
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
    await boot(victim, 'ReaV' + suffix); await boot(attacker, 'ReaA' + suffix);
    result.victimId = await victim.evaluate(() => window.__opensaMp.mp.localPlayerId());
    result.attackerId = await attacker.evaluate(() => window.__opensaMp.mp.localPlayerId());
    assert.notEqual(result.victimId, result.attackerId);

    // Arm fists via the real Q weapon cycle (spawn class equips a pistol; the class's weapon count
    // varies the cycle length). The attacker must be FOREGROUND: its render loop is what pushes
    // the swing state into the session.
    await focusPage(attacker);
    let armed = null;
    for (let press = 0; press < 14 && (armed === null || armed.combo !== 'UNARMED_1'); press += 1) {
      await attacker.keyboard.press('KeyQ');
      await attacker.waitForTimeout(250);
      if (press === 6) await focusPage(attacker); // a dropped key event would stall the cycle
      armed = await attacker.evaluate(() => window.__opensaMp.melee?.().armed ?? null);
    }
    result.fistArmed = armed; save();
    assert.ok(armed && armed.combo === 'UNARMED_1' && armed.weaponId === 0, 'Q cycle reaches fists');

    // Land a real punch: both players share the derby spawn, so the victim is inside melee reach.
    // After each attempt the VICTIM comes to the foreground (his render loop runs the watcher and
    // pushes the reaction's AnimationID while the presentation is live). Only records NEWER than
    // the pre-punch baseline count — the watcher's last record persists after the reaction ends.
    const baselineMs = await victim.evaluate(() => window.__opensaMp.victimMelee()?.atMs ?? 0);
    let detection = null;
    for (let attempt = 1; attempt <= 4 && detection === null; attempt += 1) {
      await focusPage(attacker);
      await punch(attacker);
      await focusPage(victim);
      for (let poll = 0; poll < 12; poll += 1) {
        await victim.waitForTimeout(250);
        detection = await victim.evaluate((before) => {
          const record = window.__opensaMp.victimMelee();
          return record && record.detected && record.reactionPresented && record.atMs > before ? { ...record } : null;
        }, baselineMs);
        if (detection) break;
      }
      if (!detection) result.missedPunches = (result.missedPunches ?? 0) + 1;
    }
    result.detection = detection; save();
    assert.ok(detection, 'The victim watcher detects the punch and presents a reaction');
    assert.match(detection.reactionPresented, REACTION, `The presented clip is a recovered reaction (${detection.reactionPresented})`);

    // SEND witness: while the reaction presentation is live the victim's outgoing local state
    // carries the reaction's table id (the verified reaction-id set of animation-index-data.ts);
    // the ATTACKER page is the remote observer: his rig for the victim must PLAY that reaction
    // clip, matching the victim's presented clip (self-consistency, the OPEN 4 basis).
    let relayClip = null;
    let wireId = null;
    for (let poll = 0; poll < 26 && (relayClip === null || wireId === null); poll += 1) {
      await Promise.all([victim, attacker].map((page) => page.waitForTimeout(150)));
      if (wireId === null) {
        wireId = await victim.evaluate(() => window.__opensaMp.localWire().animationId ?? null).catch(() => null);
      }
      if (relayClip === null) {
        relayClip = await rigClipOf(attacker, result.victimId);
        if (relayClip !== null && !REACTION.test(relayClip)) relayClip = null; // pre-reaction locomotion frame
      }
    }
    result.wireAnimationId = wireId; result.relayClip = relayClip; save();
    assert.ok(wireId !== null && [1170, 1171, 1172, 1208, 1209, 1210, 1211].includes(wireId), `The victim's outgoing 207 carries the reaction table id while live (saw ${wireId})`);
    assert.ok(relayClip !== null && REACTION.test(relayClip), `The observer's rig plays a relayed reaction clip (${relayClip})`);
    assert.equal(relayClip, detection.reactionPresented, 'The observer plays exactly the clip the victim presented');
    await screenshot(attacker, '01-attacker-rig-reaction');
    await screenshot(victim, '02-victim-reaction');

    // The reaction presentation self-expires; the relayed 0 clears the observer's rig clip.
    await victim.waitForTimeout(4000);
    const afterClip = await rigClipOf(attacker, result.victimId);
    result.afterClip = afterClip; save();
    assert.ok(afterClip === null || !REACTION.test(afterClip), 'The reaction clip self-expires on the observer');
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
