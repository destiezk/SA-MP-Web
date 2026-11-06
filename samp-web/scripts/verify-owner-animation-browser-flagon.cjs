/** Flag-ON copy of verify-owner-animation-browser.cjs (slice 3.1 browser gate, wiring README
 * checklist items 2, 4-record, 9, 10): the Phase D countercase INVERTS with
 * ANIMATION_LIBRARIES_ENABLED = true — /anim (DANCING:DAN_Down_A) must now be retained,
 * play clip "dancing:dan_down_a" from the lazily loaded dancing.ifp, suspend locomotion,
 * and clear with /animclear. Phases A-C (PED:handsup presentation, trusted-W suspension,
 * clear/restore) are the unchanged PED regression re-run under the flag. One actual player,
 * real chat commands and trusted WASD, native server oracle, advancing HAnim geometry,
 * inspected screenshots, ifp transfer evidence. No fixture/server edits, no synthetic
 * pose/packet writes. Loopback-only.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-owner-animation-browser-flagon.cjs');
  console.log('One actual client on the ordinary fixture: /pedanim (PED:handsup regression), trusted W hold,');
  console.log('/animclear restore, then /anim (DANCING:DAN_Down_A) which must now PLAY via the animation');
  console.log('library store (clip dancing:dan_down_a, advancing mixer, non-idle arm geometry, W suspended),');
  console.log('/animclear restore again. Real rendered rig through window.__opensaMp diagnostics; native [rpc]');
  console.log('oracle rows; screenshots per phase; ifp network evidence. No server/fixture edits, no synthetic');
  console.log('pose or packet writes, loopback-only. The old countercase stays in verify-owner-animation-browser.cjs.');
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
  files.push('samp-web/scripts/verify-owner-animation-browser-flagon.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Owner animation flag-on proof is loopback-only');
// The dance library's exact transfer target, from the same pinned manifest the proof hashes.
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json'), 'utf8'));
const dancingEntry = manifest.entries['dancing.ifp'];
assert.ok(dancingEntry && typeof dancingEntry.offset === 'number' && typeof dancingEntry.bytes === 'number' && dancingEntry.chunk,
  'dancing.ifp must exist in the pinned manifest with chunk/offset/bytes');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/owner-animation-flagon');
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(),
  scope: 'One actual player, flag ANIMATION_LIBRARIES_ENABLED=true: PED:handsup regression + trusted-W suspension + clear/restore, then DANCING:DAN_Down_A retained/played/cleared through the library store. No remote-observer, death/seat/skin, denied-library or unknown-clip coverage here.',
  sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [], native: [], ifpResponses: [] };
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-owner-anim-flagon-'));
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
  const timer = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close().catch(() => {}); }, 480000);
  const context = browser.contexts()[0]; assert.ok(context, 'Use actual existing default context');
  const page = context.pages()[0] || await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on('pageerror', (error) => { result.errors.push({ message: error.message, stack: error.stack }); save(); });
  page.on('response', (response) => {
    const request = response.request();
    const url = request.url();
    // Library bytes arrive as HTTP Range fetches on packed chunk zips (asset-fetch-loader), so
    // match ranged chunk transfers rather than any "*.ifp" URL (which never appears on the wire).
    const rangeHeader = request.headers()['range'] ?? null;
    if (rangeHeader === null && !/\.zip($|\?)/i.test(url)) return;
    const headers = response.headers();
    result.ifpResponses.push({ url: url.slice(0, 160), status: response.status(), method: request.method(),
      requestRange: rangeHeader, contentRange: headers['content-range'] ?? null, at: new Date().toISOString() });
    save();
  });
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
    libraries: window.__opensaMp.animationLibraries(),
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), ...(await read()) };
    result.samples.push(row); save();
    return row;
  };
  const command = async (text, delay = 250) => {
    // Chat placeholder changed in the 2026-10-23 chat rework ("T to chat — …", was "chat…").
    const chat = page.locator('input[placeholder^="T to chat"]');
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
  // Mean height of the four exposed arm bones: a full-body dance oscillates it far more than idle breathing.
  const armMeanY = (bones) => (bones.rForearm[1] + bones.lForearm[1] + bones.rUpperArm[1] + bones.lUpperArm[1]) / 4;
  try {
    await page.goto(url.href);
    await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.raycast, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    const nickname = 'AnimFlagOn' + String(Math.floor(1000 + Math.random() * 9000));
    result.nickname = nickname; save();
    await page.locator('input[placeholder="nickname"]').fill(nickname);
    await click('Connect');
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = (await read()).id; save();
    await focus();

    // Phase A — PED regression under flag ON: owner-directed RPC 86 PED:handsup loop (fixture /pedanim).
    await wait(() => window.__opensaMp.animation()?.clip === 'idle_stance' && window.__opensaMp.character().grounded, null, 30000);
    await page.waitForTimeout(300);
    const idle = await sample('a-idle-baseline');
    assert.equal(idle.animation?.clip, 'idle_stance', 'grounded idle baseline');
    assert.equal(idle.scripted.clip, null, 'no script before the request');
    assert.equal(idle.libraries.enabled, true, 'flag ON must expose the library store');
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

    // Phase D — flag-ON countercase: /anim (DANCING:DAN_Down_A, loop, no locks) must now be
    // RETAINED and played through the animation library store. First-use observation recorded
    // immediately after the command (the library may still be loading or already ready).
    await page.waitForTimeout(600);
    await wait(() => window.__opensaMp.animation()?.clip === 'idle_stance' && window.__opensaMp.character().grounded, null, 30000);
    const idleD = await sample('d-idle-baseline');
    const idleRangeWindow = [];
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(120);
      idleRangeWindow.push(armMeanY((await read()).bones));
    }
    const idleRange = Math.max(...idleRangeWindow) - Math.min(...idleRangeWindow);
    result.native.push({ tag: 'd-idle-arm-range', idleRange }); save();
    await command('/anim', 60);
    result.firstUse = await read();
    result.firstUseAt = new Date().toISOString(); save();
    await wait(() => window.__opensaMp.localScriptedAnimation()?.clip === 'dancing:dan_down_a', null, 30000);
    await page.waitForTimeout(600); // let the delta-4.1 blend settle into the dance
    const dance = await sample('d-dance-applied');
    assert.equal(dance.session.session, 'spawned');
    assert.equal(dance.enter.busy, false);
    assert.deepEqual(dance.scripted, { clip: 'dancing:dan_down_a', freeze: false, lockX: false, lockY: false, loop: true, phase: 'playing', startedAt: dance.scripted.startedAt, time: 0 });
    assert.ok(dance.scripted.startedAt > 0, 'library script startedAt recorded');
    assert.equal(dance.animation?.clip, 'dancing:dan_down_a', 'local rig plays the library clip');
    const dancingRow = dance.libraries.libraries.find((row) => row.lib.toLowerCase() === 'dancing');
    assert.ok(dancingRow, 'dancing library row must exist in animationLibraries()');
    assert.equal(dancingRow.status, 'ready', 'dancing library must be ready (status ' + dancingRow.status + ')');
    assert.ok(dancingRow.clips > 0, 'dancing library must expose loaded clips');
    assert.ok(dance.libraries.totalKeyframeBytes > 0, 'store must hold keyframe bytes');
    assert.deepEqual(dance.libraries.pending, [], 'no pending animation remains once ready');
    const expectedRange = 'bytes=' + dancingEntry.offset + '-' + (dancingEntry.offset + dancingEntry.bytes - 1);
    // Exact-range only: a bare 200 full-chunk fetch of the shared others zip proves nothing about
    // the dancing window (review 2026-10-26 finding 1), and our asset server must honor Range.
    const danceTransfer = result.ifpResponses.find((row) => row.url.includes(dancingEntry.chunk) && row.requestRange === expectedRange);
    assert.ok(danceTransfer, 'a ranged transfer of dancing.ifp\'s entry window (' + dancingEntry.chunk + ' ' + expectedRange + ') must be observed');
    assert.ok(danceTransfer.status === 200 || danceTransfer.status === 206, 'dancing chunk transfer status must be 200/206 (got ' + danceTransfer.status + ')');
    result.native.push({ tag: 'dancing-transfer', entry: dancingEntry, observed: danceTransfer }); save();
    const d1 = dance.animation.time; const danceDuration = dance.animation.duration;
    assert.ok(danceDuration > 0, 'library clip must expose a duration');
    let danceStepped = 0; let danceRead = dance;
    for (let attempt = 0; attempt < 12 && danceStepped < 0.15; attempt++) {
      await page.waitForTimeout(300);
      danceRead = await read();
      assert.equal(danceRead.animation.clip, 'dancing:dan_down_a');
      danceStepped = (danceRead.animation.time - d1 + danceDuration) % danceDuration;
    }
    assert.ok(danceStepped > 0.15, 'library clip must advance (stepped ' + danceStepped + 's in ~3.6s)');
    const danceRangeWindow = [armMeanY(dance.bones), armMeanY(danceRead.bones)];
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(120);
      danceRangeWindow.push(armMeanY((await read()).bones));
    }
    const danceRange = Math.max(...danceRangeWindow) - Math.min(...danceRangeWindow);
    result.native.push({ tag: 'd-dance-arm-range', idleRange, danceRange }); save();
    assert.ok(danceRange > Math.max(0.08, idleRange + 0.06), 'dance must animate the arms beyond idle (range ' + danceRange.toFixed(3) + 'm vs idle ' + idleRange.toFixed(3) + 'm)');
    await screenshot('d-dance-loop-1');
    await page.waitForTimeout(600);
    await screenshot('d-dance-loop-2');

    // Phase E — locomotion stays suspended during the library dance; RPC 87 clears it and walking returns.
    const beforeE = await read();
    // Bound the key witness to phase E's own events (review 2026-10-26 finding 2): the witness is
    // cumulative, so a plain slice(-6) could be satisfied by phase B/C keydowns if E's never landed.
    const keyBaseE = await page.evaluate(() => window.__ownerAnimWitness.keyEvents.length);
    await holdW(1200);
    const heldE = await sample('e-w-held-dance');
    const movedE = planar(beforeE.character.position, heldE.character.position);
    assert.ok(movedE < 0.15, 'dancing ped must not walk (moved ' + movedE.toFixed(3) + 'm)');
    assert.equal(heldE.scripted.clip, 'dancing:dan_down_a');
    assert.equal(heldE.animation.clip, 'dancing:dan_down_a');
    const keysE = await page.evaluate((base) => window.__ownerAnimWitness.keyEvents.slice(base), keyBaseE);
    assert.ok(keysE.some((event) => event.type === 'keydown' && event.trusted && event.focused && !event.hidden && event.available), 'trusted focused W down while dancing');
    await screenshot('e-w-held-dance-no-walk');
    result.native.push({ tag: 'w-held-dance', movedMeters: movedE, keyEvents: keysE }); save();
    await command('/animclear');
    await wait(() => window.__opensaMp.localScriptedAnimation()?.clip === null, null, 10000);
    await page.waitForTimeout(400);
    const clearedE = await sample('e-cleared');
    assert.equal(clearedE.scripted.clip, null);
    assert.notEqual(clearedE.animation?.clip, 'dancing:dan_down_a', 'rig left the library clip');
    const standingE = await read();
    await holdW(1300);
    const walkedE = await sample('e-walk-restore');
    const walkedMetersE = planar(standingE.character.position, walkedE.character.position);
    assert.ok(walkedMetersE > 0.8, 'cleared dancing ped must walk again (moved ' + walkedMetersE.toFixed(3) + 'm)');
    await screenshot('e-walk-restore');
    const finalLibraries = (await read()).libraries;
    result.native.push({ tag: 'library-store-after-clear', totalClips: finalLibraries.totalClips, totalKeyframeBytes: finalLibraries.totalKeyframeBytes,
      dancing: finalLibraries.libraries.find((row) => row.lib.toLowerCase() === 'dancing') }); save();
    const logs = oracle();
    const expected = [`[rpc] pedanim ${nickname} PED:handsup all`, `[rpc] animclear ${nickname}`, `[rpc] anim ${nickname} DANCING:DAN_Down_A`];
    for (const line of expected) {
      assert.ok(logs.includes(line), 'native oracle missing: ' + line);
    }
    result.native.push({ tag: 'oracle', lines: expected }); save();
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
  console.log('OWNER ANIMATION FLAG-ON GATE PASSED ->', output);
})().catch((error) => { result.failure = String(error?.stack ?? error); save(); console.error('FAILED:', result.failure); process.exitCode = 1; });
