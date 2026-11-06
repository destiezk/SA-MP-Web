/** Owner-directed RPC 86/87 local animation proof: one actual player, real chat commands and
 * trusted WASD, native server oracle, advancing HAnim geometry, inspected screenshots.
 * No fixture/server edits, no synthetic pose/packet writes. Loopback-only.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-owner-animation-browser.cjs');
  console.log('One actual client on the ordinary fixture: /pedanim (PED:handsup loop, lockX), trusted W hold while');
  console.log('scripted (locomotion must stay suspended), /animclear (RPC 87) restore, /anim (DANCING) unsupported');
  console.log('countercase. Real rendered rig through window.__opensaMp diagnostics; native [rpc] oracle rows;');
  console.log('screenshots per phase. No server/fixture edits, no synthetic pose or packet writes, loopback-only.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use --help');
const root = path.resolve(__dirname, '../..');
function hashes() {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push('samp-web/scripts/verify-owner-animation-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Owner animation proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/owner-animation-browser');
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(),
  scope: 'One actual player: owner-directed RPC86 PED:handsup loop presentation, trusted-W locomotion suspension, RPC87 clear/restore, DANCING unsupported countercase. No seat/death/skin coverage.',
  sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], native: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
save();
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs);
  return logs;
};
const planar = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

(async () => {
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-owner-anim-'));
  const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
  const launchArgs = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  const owned = spawn(executable, launchArgs, { stdio: 'ignore' });
  result.ownedBrowserPid = owned.pid; save();
  owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
  const browserControl = await browser.newBrowserCDPSession();
  result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  const timer = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close().catch(() => {}); }, 420000);
  const context = browser.contexts()[0]; assert.ok(context, 'Use actual existing default context');
  const page = context.pages()[0] || await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on('pageerror', (error) => { result.errors.push({ message: error.message, stack: error.stack }); save(); });
  await page.addInitScript(() => {
    window.__ownerAnimWitness = { keyEvents: [] };
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, (event) => {
      if (event.code !== 'KeyW') return;
      window.__ownerAnimWitness.keyEvents.push({ type, code: event.code, trusted: event.isTrusted,
        hidden: document.hidden, focused: document.hasFocus(), available: window.__opensaMp?.inputAvailable(), utc: Date.now() });
    }, true);
  });
  const consoleLines = [];
  page.on('console', (entry) => consoleLines.push({ type: entry.type(), text: entry.text().slice(0, 200) }));
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
  const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  const read = () => page.evaluate(() => ({
    id: window.__opensaMp.mp.localPlayerId(),
    session: window.__opensaMp.session(),
    character: window.__opensaMp.character(),
    enter: window.__opensaMp.enterState(),
    scripted: window.__opensaMp.localScriptedAnimation(),
    animation: window.__opensaMp.animation(),
    bones: window.__opensaMp.localBones(),
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), ...(await read()) };
    result.samples.push(row); save();
    return row;
  };
  const command = async (text, delay = 250) => {
    const chat = page.locator('input[placeholder^="chat"]');
    await chat.fill(text); await chat.press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(delay);
  };
  const focus = async () => {
    await page.bringToFront();
    await wait(() => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const screenshot = async (tag) => {
    const name = tag + '.png';
    await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(name); save();
  };
  const holdW = async (ms) => {
    await focus();
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(ms);
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(250);
  };
  try {
    await page.goto(url.href);
    await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.raycast, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    const nickname = 'OwnerAnim' + String(Math.floor(1000 + Math.random() * 9000));
    result.nickname = nickname; save();
    await page.locator('input[placeholder="nickname"]').fill(nickname);
    await click('Connect');
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = (await read()).id; save();
    await focus();

    // Phase A — owner-directed RPC 86 (fixture: PED handsup, delta 4.1, loop, lockX, time 0).
    // Wait out the spawn drop first: the pose baseline must be a grounded idle, not jump_launch.
    await wait(() => window.__opensaMp.animation()?.clip === 'idle_stance' && window.__opensaMp.character().grounded, null, 30000);
    await page.waitForTimeout(300);
    const idle = await sample('a-idle-baseline');
    assert.equal(idle.animation?.clip, 'idle_stance', 'grounded idle baseline');
    assert.equal(idle.scripted.clip, null, 'no script before the request');
    assert.ok(idle.bones.rForearm && idle.bones.lForearm && idle.bones.rUpperArm && idle.bones.lUpperArm, 'local ped must carry an animated skeleton');
    await command('/pedanim');
    await wait(() => window.__opensaMp.localScriptedAnimation()?.clip === 'handsup', null, 10000);
    await page.waitForTimeout(500); // let the delta-4.1 blend finish raising the arms
    const applied = await sample('a-applied');
    assert.equal(applied.session.session, 'spawned');
    assert.equal(applied.enter.busy, false);
    assert.deepEqual(applied.scripted, { clip: 'handsup', freeze: false, lockX: true, lockY: false, loop: true, phase: 'playing', startedAt: applied.scripted.startedAt, time: 0 });
    assert.ok(applied.scripted.startedAt > 0, 'startedAt recorded');
    assert.equal(applied.animation?.clip, 'handsup', 'local rig plays the scripted clip');
    // Arms-up geometry (scene Y is up): a handsup ped raises both forearms above a grounded
    // idle. The 0.6s loop dips and rises, so the witness is the loop's PEAK over a window.
    const armY = (bones) => Math.min(bones.rForearm[1], bones.lForearm[1]);
    const idleArmY = armY(idle.bones);
    let peak = armY(applied.bones);
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(120);
      peak = Math.max(peak, armY((await read()).bones));
    }
    result.native.push({ tag: 'pose-witness', idleForearmY: idleArmY, handsupPeakY: peak }); save();
    assert.ok(peak > idleArmY + 0.12, 'handsup must raise both forearms (peak ' + peak.toFixed(2) + ' vs idle ' + idleArmY.toFixed(2) + ')');
    const t1 = applied.animation.time; const duration = applied.animation.duration;
    let advancing = null; let stepped = 0;
    for (let attempt = 0; attempt < 12 && stepped < 0.15; attempt++) {
      await page.waitForTimeout(300);
      advancing = await read();
      assert.equal(advancing.animation.clip, 'handsup');
      stepped = (advancing.animation.time - t1 + duration) % duration;
    }
    assert.ok(stepped > 0.15, 'scripted loop must advance (stepped ' + stepped + 's in ~3.6s)');
    await screenshot('a-handsup-loop-1');
    await page.waitForTimeout(500);
    await screenshot('a-handsup-loop-2');
    result.native.push({ tag: 'pedanim', applied: applied.scripted }); save();

    // Phase B — trusted W while scripted: locomotion stays suspended.
    const before = await read();
    await holdW(1200);
    const held = await sample('b-w-held');
    const moved = planar(before.character.position, held.character.position);
    assert.ok(moved < 0.15, 'scripted ped must not walk (moved ' + moved.toFixed(3) + 'm)');
    assert.equal(held.scripted.clip, 'handsup');
    assert.equal(held.animation.clip, 'handsup');
    const keys = await page.evaluate(() => window.__ownerAnimWitness.keyEvents);
    assert.ok(keys.some((event) => event.type === 'keydown' && event.trusted && event.focused && !event.hidden && event.available), 'trusted focused W down while scripted');
    assert.ok(keys.some((event) => event.type === 'keyup' && event.trusted), 'W released');
    await screenshot('b-w-held-no-walk');
    result.native.push({ tag: 'w-held', movedMeters: moved, keyEvents: keys.slice(-6) }); save();

    // Phase C — RPC 87 clear restores locomotion.
    await command('/animclear');
    await wait(() => window.__opensaMp.localScriptedAnimation()?.clip === null, null, 10000);
    await page.waitForTimeout(400);
    const cleared = await sample('c-cleared');
    assert.equal(cleared.scripted.clip, null);
    assert.notEqual(cleared.animation?.clip, 'handsup', 'rig left the scripted clip');
    let settled = armY(cleared.bones);
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(120);
      settled = Math.min(settled, armY((await read()).bones));
    }
    result.native.push({ tag: 'clear-witness', settledForearmY: settled }); save();
    assert.ok(settled < peak - 0.1, 'clear must lower the forearms back (settled ' + settled.toFixed(2) + ' vs handsup peak ' + peak.toFixed(2) + ')');
    await screenshot('c-cleared-idle');
    const standing = await read();
    await holdW(1300);
    const walked = await sample('c-walk-restore');
    const walkedMeters = planar(standing.character.position, walked.character.position);
    assert.ok(walkedMeters > 0.8, 'cleared ped must walk again (moved ' + walkedMeters.toFixed(3) + 'm)');
    await screenshot('c-walk-restore');
    result.native.push({ tag: 'walk-restore', movedMeters: walkedMeters }); save();

    // Phase D — unsupported library countercase: DANCING must not script the local ped.
    await page.waitForTimeout(600);
    await command('/anim', 900);
    const unsupported = await sample('d-unsupported');
    assert.equal(unsupported.scripted.clip, null, 'DANCING must not be retained');
    assert.ok(!String(unsupported.animation?.clip ?? '').includes('dan'), 'rig must not play a dancing clip');
    await screenshot('d-unsupported-idle');
    const logs = oracle();
    for (const line of [`[rpc] pedanim ${nickname} PED:handsup all`, `[rpc] animclear ${nickname}`, `[rpc] anim ${nickname} DANCING:DAN_Down_A`]) {
      assert.ok(logs.includes(line), 'native oracle missing: ' + line);
    }
    result.native.push({ tag: 'oracle', lines: [`[rpc] pedanim ${nickname} PED:handsup all`, `[rpc] animclear ${nickname}`, `[rpc] anim ${nickname} DANCING:DAN_Down_A`] });
    result.consoleCapture = consoleLines;
    save();

    assert.deepEqual(result.errors, [], 'no page errors');
    result.passed = true; save();
  } finally {
    clearTimeout(timer);
    await page.keyboard.up('KeyW').catch(() => {});
    await browserControl.send('Browser.close').catch(() => {});
    // Browser.close may return before the owned process finishes profile writes.
    const exited = () => owned.exitCode !== null || owned.signalCode !== null;
    if (!exited()) owned.kill('SIGTERM');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!exited()) owned.kill('SIGKILL');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(exited(), 'Owned proof browser must exit');
    result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode };
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.teardown.profileRemoved = !fs.existsSync(profile);
    result.sourceHashesAfter = hashes();
    save();
  }
  assert.ok(result.passed, 'gate must pass');
  console.log('OWNER ANIMATION GATE PASSED ->', output);
})().catch((error) => { result.failure = String(error?.stack ?? error); save(); console.error('FAILED:', result.failure); process.exitCode = 1; });
