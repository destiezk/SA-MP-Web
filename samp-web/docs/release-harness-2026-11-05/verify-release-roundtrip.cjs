/**
 * Release-path menu round trip (RPC 76-78 + client replies 132/140) through the production preview. PREPARED, NOT RUN.
 *
 * Path: production preview (build:prod) in HEADED Brave on the persistent profile that already holds the game-folder
 * handle -> "Run San Andreas [local only]" -> restore / "Choose game folder" -> connection ONLY through the
 * multiplayer panel (Server address, Connection settings -> Bridge URL, Nickname, Connect, SPAWN) -> chat line
 * /menuproof, ArrowDown + Enter, Escape, /menuhide -> server log oracle.
 *
 * The connect API of window.__opensaMp is not used. window.__opensaMp is used the way the dev gate does: READ-ONLY
 * (session(), menuOf(), onMenu listener) plus a cleanup disconnect in the finally block (after trying the UI
 * Disconnect button). The assertion logic is copied from menu-roundtrip-2026-11-04/verify-menu-browser.cjs
 * (original untouched).
 *
 * Precondition: the ACTIVE server fixture is the menu fixture (derby.pwn 02c8a57b..., derby.amx c5996c7c...).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('./common.cjs');

const args = C.parseArgs();
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
const mode = args.mode ?? 'human';
const SELF = path.relative(C.ROOT, __filename);
const SCRIPT_FILES = [
  SELF,
  path.relative(C.ROOT, path.join(__dirname, 'common.cjs')),
  'omp-server/gamemodes/derby.pwn',
  'omp-server/gamemodes/derby.amx',
];
const BRIDGE = 'ws://127.0.0.1:8765';
const SERVER = '127.0.0.1:7777';
const DEV_ONLY_LABELS = ['Atmosphere', 'Camera', 'Graphics', 'ProcObj', 'Map'];
const PLAYER_LABELS = ['Player', 'Vehicles', 'Time', 'Weather', 'Position'];
const FIXTURE_DIR = 'samp-web/docs/menu-roundtrip-2026-11-04/fixture';

C.assert(['human', 'osascript'].includes(mode), 'use --mode=human or --mode=osascript (only used if the profile has no usable handle / needs a permission click)');
C.assertFreshOut(out);
C.assertNoLocks();
const gta = C.validateGtaDir(process.env.GTA_DIR, { required: mode === 'osascript' });
const profile = C.prepareProfile({ dir: args['profile-dir'], gtaDir: gta?.dir, requireExisting: true });
const loadTimeoutMs = C.intArg(args, 'load-timeout-s', 1800) * 1000;
const pickTimeoutMs = C.intArg(args, 'pick-timeout-s', mode === 'human' ? 900 : 240) * 1000;

const proof = {
  script: SELF,
  startedAt: new Date().toISOString(),
  headless: false,
  mode,
  path: 'production preview (build:prod), real folder handle, connection through the UI only',
  args: { ...args },
  profile: { dir: profile.dir, persistent: true, removedByScript: false },
  errors: [],
  ignored: [],
  screenshots: [],
  phases: [],
  websockets: [],
  completed: false,
};
let releaseLock = () => {};
let handle = null;
let page = null;
const save = () => fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(proof, null, 2));
const shot = async (name) => {
  await page.screenshot({ path: path.join(out, name) });
  proof.screenshots.push(name);
  save();
};
const phase = (name, data = {}) => {
  proof.phases.push({ name, at: new Date().toISOString(), ...data });
  save();
};
const command = async (text) => {
  const input = page.locator('input[placeholder^="T to chat"]');
  await input.fill(text);
  await input.press('Enter');
};
const getOracle = () => {
  const text = execFileSync('docker', ['logs', '--since', proof.startedAt, 'omp-server'], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fs.writeFileSync(path.join(out, 'server-oracle.log'), text);
  return text;
};

/** Menu fixture preflight: SHA of the ACTIVE files + compiled.json consistency. Explains install/rollback. */
function fixturePreflight() {
  const act = {
    pwn: C.digest(path.join(C.ROOT, 'omp-server/gamemodes/derby.pwn')),
    amx: C.digest(path.join(C.ROOT, 'omp-server/gamemodes/derby.amx')),
  };
  const how = `
Install the menu fixture (coordinator; changes the live server gamemode):
  cd "${C.ROOT}"
  cp ${FIXTURE_DIR}/derby-menu-proposed.pwn omp-server/gamemodes/derby.pwn
  cp ${FIXTURE_DIR}/derby-menu-proposed.amx omp-server/gamemodes/derby.amx
  shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx   # 02c8a57b... / c5996c7c...
  docker restart omp-server
Roll back afterwards (v6, byte-for-byte; expected ${C.MENU_FIXTURE.v6Pwn.slice(0, 8)}... / ${C.MENU_FIXTURE.v6Amx.slice(0, 8)}...):
  cp ${FIXTURE_DIR}/derby-v6-before.pwn omp-server/gamemodes/derby.pwn
  cp ${FIXTURE_DIR}/derby-v6-before.amx omp-server/gamemodes/derby.amx
  docker restart omp-server
(Same procedure and logs: samp-web/docs/menu-roundtrip-2026-11-04/install-logs/.)`;
  if (act.pwn !== C.MENU_FIXTURE.pwn || act.amx !== C.MENU_FIXTURE.amx) {
    const which = act.pwn === C.MENU_FIXTURE.v6Pwn && act.amx === C.MENU_FIXTURE.v6Amx ? 'the v6 fixture is active' : 'an unknown fixture is active';
    throw new Error(`active fixture is not the menu fixture (${which}: pwn ${act.pwn.slice(0, 8)}, amx ${act.amx.slice(0, 8)}).${how}`);
  }
  const compiled = JSON.parse(fs.readFileSync(path.join(C.ROOT, FIXTURE_DIR, 'compiled.json'), 'utf8'));
  C.assert(compiled.sourceSha256 === C.MENU_FIXTURE.pwn && compiled.amxSha256 === C.MENU_FIXTURE.amx && compiled.compilerExitCode === 0, 'fixture/compiled.json does not match the expected menu fixture');
  C.assert(C.digest(path.join(C.ROOT, FIXTURE_DIR, 'compile.log')) === compiled.compileLogSha256, 'compile.log hash differs from compiled.json');
  return { active: act, expected: { pwn: C.MENU_FIXTURE.pwn, amx: C.MENU_FIXTURE.amx }, compiledJsonOk: true };
}

(async () => {
  try {
    // ---- preflight (read-only: files, TCP, docker ps)
    proof.fixture = fixturePreflight();
    proof.preview = await C.checkPreview({ allowStaleDist: !!args['allow-stale-dist'] });
    C.assert(await C.tcpOpen(8765), 'bridge must listen on 127.0.0.1:8765 (cd samp-web && npm run bridge)');
    const dockerStatus = execFileSync('docker', ['ps', '--filter', 'name=^omp-server$', '--format', '{{.Status}}'], { encoding: 'utf8' }).trim();
    C.assert(dockerStatus.startsWith('Up'), `omp-server container must be running (docker ps says: "${dockerStatus}")`);
    proof.docker = { status: dockerStatus };
    fs.mkdirSync(out, { recursive: true });
    releaseLock = C.acquireLock('release-roundtrip', out);
    proof.before = C.sourceHashes(SCRIPT_FILES);
    phase('preflight', { fixtureOk: true, bridgeListening: true, previewOk: true });

    // ---- browser (headed, persistent profile with the stored folder handle)
    handle = await C.launchBrave({ profileDir: profile.dir });
    proof.browser = { pid: handle.pid, version: handle.version, args: handle.args, headless: false };
    proof.powerAssertionsAtLaunch = execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' });
    page = await C.openPage(handle);
    page.on('pageerror', (e) => proof.errors.push({ pageerror: e.message }));
    page.on('requestfailed', (r) => proof.errors.push({ request: r.url(), error: r.failure()?.errorText }));
    page.on('websocket', (ws) => proof.websockets.push(ws.url()));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const u = m.location().url || '';
      if (u === new URL('/favicon.ico', C.PREVIEW_URL).href) {
        proof.ignored.push({ console: m.text(), url: u, reason: 'automatic browser favicon request' });
        return;
      }
      proof.errors.push({ console: m.text(), url: u });
    });

    // ---- 1. production menu -> folder -> playing
    await page.goto(C.PREVIEW_URL, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
    await shot('01-menu.png');
    const flow = await C.chooseFolderFlow(page, { mode, gtaDir: gta?.dir, out, shot, pickTimeoutMs });
    proof.pickerKind = flow.pickerKind;
    proof.folderFlow = flow;
    phase('folder-flow', { pickerKind: flow.pickerKind, restore: flow.restore });
    const playing = await C.pollState(page, ['playing'], { timeoutMs: loadTimeoutMs, intervalMs: 500, label: 'load-to-playing', tickMs: 15000 });
    C.assert(playing.ok, `did not reach playing: ${JSON.stringify(playing.state)}`);
    phase('playing', { loadWaitMs: playing.ms });
    await shot('02-playing.png');

    // ---- 2. connection panel (release UI)
    const address = page.getByLabel('Server address');
    const nickname = page.getByLabel('Nickname');
    await address.waitFor({ state: 'visible', timeout: 120000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await nickname.waitFor({ state: 'visible' });
    C.assert((await page.locator('input[placeholder^="T to chat"]').count()) === 0, 'chat line must only exist once online');
    await page.getByTestId('mp-connection-settings').click();
    const bridge = page.getByTestId('mp-bridge-url');
    await bridge.waitFor({ state: 'visible' });
    const nick = 'Rel' + String(Date.now()).slice(-6);
    await address.fill(SERVER);
    await bridge.fill(BRIDGE);
    await nickname.fill(nick);
    await shot('03-panel-filled.png');
    await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
    await page.getByRole('button', { name: 'SPAWN', exact: true }).click({ timeout: 60000 });
    await page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout: 60000 });
    C.assert(proof.websockets.some((u) => u.startsWith(BRIDGE)), `UI-entered bridge ${BRIDGE} must be the socket used; saw ${JSON.stringify(proof.websockets)}`);
    phase('connected-and-spawned-via-ui', { nick, websockets: [...proof.websockets] });
    await shot('04-spawned.png');

    // ---- 3. menu round trip (logic copied from verify-menu-browser.cjs)
    await page.evaluate(() => {
      window.__menuEvidence = [];
      window.__opensaMp.mp.onMenu((event) => window.__menuEvidence.push({ at: Date.now(), event }));
    });
    const menu = page.getByRole('menu', { name: 'Menu proof' });
    const rows = menu.getByRole('menuitem');
    await command('/menuproof');
    await menu.waitFor({ state: 'visible', timeout: 15000 });
    C.assert((await rows.count()) === 3, 'menu must have 3 rows');
    C.assert((await rows.nth(1).getAttribute('aria-disabled')) === 'true', 'row 1 must be disabled');
    const tracked = await page.evaluate(() => window.__opensaMp.mp.menuOf());
    C.assert(JSON.stringify(tracked.rows.map((r) => r.cells)) === JSON.stringify([['First', 'One'], ['Disabled', 'Two'], ['Third', 'Three']]), 'decoded cells differ');
    C.assert(JSON.stringify(tracked.rows.map((r) => r.enabled)) === JSON.stringify([true, false, true]), 'enabled flags differ');
    phase('init-and-show', { tracked });
    await shot('05-menu-init-show.png');

    await page.locator('input[placeholder^="T to chat"]').blur();
    await page.bringToFront();
    await page.keyboard.press('ArrowDown');
    C.assert((await rows.nth(2).getAttribute('aria-current')) === 'true', 'disabled row must be skipped');
    await shot('06-menu-selected-third.png');
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    await page.getByText('[menu-proof] selected row=2', { exact: false }).waitFor({ timeout: 15000 });
    phase('selection', { events: await page.evaluate(() => window.__menuEvidence) });
    await shot('07-selection-ack.png');

    await command('/menuproof');
    await menu.waitFor({ state: 'visible' });
    await page.locator('input[placeholder^="T to chat"]').blur();
    await page.bringToFront();
    await shot('08-menu-reshow-exit.png');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.getByText('[menu-proof] exited', { exact: false }).waitFor({ timeout: 15000 });
    phase('exit', { events: await page.evaluate(() => window.__menuEvidence) });
    await shot('09-exit-ack.png');

    await command('/menuproof');
    await menu.waitFor({ state: 'visible' });
    const beforeHide = await page.evaluate(() => window.__menuEvidence.length);
    await command('/menuhide');
    await menu.waitFor({ state: 'hidden' });
    await page.getByText('[menu-proof] server hide', { exact: false }).waitFor({ timeout: 15000 });
    const all = await page.evaluate(() => window.__menuEvidence);
    C.assert(all.slice(beforeHide).some((x) => x.event.type === 'hide'), 'server hide must emit a new hide event');
    phase('server-hide', { events: all });
    await shot('10-server-hide-ack.png');
    await page.waitForTimeout(1000);

    // ---- 4. release flag: F2 authoring screens hidden (as in the dev-server release-flag gate)
    await page.locator('input[placeholder^="T to chat"]').blur();
    await page.bringToFront();
    await page.keyboard.press('F2');
    await page.getByText('DEBUG', { exact: true }).waitFor({ timeout: 5000 });
    const names = (await page.locator('button', { hasText: '›' }).allInnerTexts()).map((t) => t.replace('›', '').trim());
    for (const l of PLAYER_LABELS) C.assert(names.includes(l), `F2 menu must keep ${l}; saw ${names}`);
    for (const l of DEV_ONLY_LABELS) C.assert(!names.includes(l), `F2 menu must hide ${l}; saw ${names}`);
    phase('f2-authoring-screens-hidden', { names });
    await shot('11-f2-release.png');
    await page.keyboard.press('F2');

    // ---- 5. server oracle
    const logs = getOracle();
    C.assert(/\[menu-proof\] selected player=\d+ row=2/.test(logs), 'oracle: selected row=2 missing');
    C.assert(/\[menu-proof\] exited player=\d+/.test(logs), 'oracle: exited missing');
    C.assert(/\[menu-proof\] hide player=\d+ menu=\d+ result=1/.test(logs), 'oracle: hide result=1 missing');
    C.assert((logs.match(/\[menu-proof\] selected player=/g) || []).length === 1, 'oracle: selected must occur exactly once');
    C.assert((logs.match(/\[menu-proof\] exited player=/g) || []).length === 1, 'oracle: exited must occur exactly once');
    C.assert(proof.errors.length === 0, JSON.stringify(proof.errors));
    proof.completed = true;
  } catch (e) {
    proof.failure = e.stack || String(e);
    console.error('FAILED:', proof.failure);
    process.exitCode = 1;
    if (page && fs.existsSync(out)) await shot('failure.png').catch(() => {});
  } finally {
    if (page && fs.existsSync(out)) {
      // cleanup only: try the UI first, then the API (same as the dev gate's cleanup)
      const dis = page.getByRole('button', { name: 'Disconnect', exact: true });
      if (await dis.isVisible().catch(() => false)) await dis.click().catch(() => {});
      await page.waitForTimeout(500).catch(() => {});
      await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {});
    }
    if (handle) proof.browserStop = await C.stopBrave(handle).catch((e) => ({ error: String(e) }));
    try {
      if (fs.existsSync(out)) {
        proof.after = C.sourceHashes(SCRIPT_FILES);
        proof.drift = C.diffHashes(proof.before ?? {}, proof.after);
        if (proof.drift.length) proof.completed = false;
      }
    } catch (e) {
      proof.hashError = String(e);
    }
    proof.finishedAt = new Date().toISOString();
    if (fs.existsSync(out)) save();
    releaseLock();
    if (!proof.completed) process.exitCode = 1;
  }
})();
