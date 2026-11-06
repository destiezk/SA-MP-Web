/**
 * Release connect-UI gate (NOT yet run). Dev server started with OPENSA_DEBUGGER_HIDE=true (release hiding of the F2
 * authoring screens); the player connects ONLY through the visible panel: Server address, Nickname, Connection
 * settings (bridge URL), Connect, SPAWN, chat line. No window.__opensaMp.mp.connect / disconnect-by-API for the join;
 * window.__opensaMp is used read-only (session state) and for the final cleanup disconnect.
 */
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
const base = process.env.OPENSA_URL || 'http://localhost:5173';
const BRIDGE = 'ws://127.0.0.1:8765';
const SERVER = '127.0.0.1:7777';
const LOCKS = ['/tmp/samp-overnight.lock', '/tmp/verify-public-run.lock'];
const lock = LOCKS[0];
const DEV_ONLY_LABELS = ['Atmosphere', 'Camera', 'Graphics', 'ProcObj', 'Map'];
const PLAYER_LABELS = ['Player', 'Vehicles', 'Time', 'Weather', 'Position'];

assert.ok(out && !fs.existsSync(out), 'fresh ENGINE_PROOF_OUTPUT_DIR required');
for (const f of LOCKS) assert.ok(!fs.existsSync(f), `${f} exists`);
const digest = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const pwn = fs.readFileSync(path.join(root, 'omp-server/gamemodes/derby.pwn'), 'utf8');
assert.ok(pwn.includes('strcmp("/weather", cmdtext, true, 8)') && pwn.includes('[weather] %s set weather %d'), 'active fixture must provide /weather');
assert.ok(pwn.includes('printf("[cmd] %s", cmdtext)'), 'active fixture must log every command');

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'release-connect-ui', output: out }), { flag: 'wx' });

const hashes = () => {
  const files = [];
  const visit = (d) => {
    for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const n = path.join(d, e.name);
      if (e.isDirectory()) visit(n);
      else if (e.isFile()) files.push(n);
    }
  };
  for (const d of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(d);
  files.push(
    'omp-server/gamemodes/derby.pwn',
    'omp-server/gamemodes/derby.amx',
    'opensa-main/static/games/original-extend-0.2.0/manifest.json',
    'samp-web/docs/release-connect-ui-2026-11-05/verify-release-connect-ui.cjs',
  );
  return Object.fromEntries(files.sort().map((n) => [n, digest(path.join(root, n))]));
};

const proof = { startedAt: new Date().toISOString(), base, before: hashes(), errors: [], ignored: [], screenshots: [], phases: [], websockets: [], completed: false };
let browser, context, page;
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
const tcpOpen = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
    s.setTimeout(3000, () => (s.destroy(), resolve(false)));
  });
const oracle = () => {
  const text = execFileSync('docker', ['logs', '--since', proof.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(out, 'server-oracle.log'), text);
  return text;
};

(async () => {
  try {
    // Preflight: services are the coordinator's; the gate only checks they answer.
    const env = await (await fetch(`${base}/@vite/env`)).text();
    assert.match(env, /"__DEBUGGER_HIDE__":\s*true/, 'dev server must be started with OPENSA_DEBUGGER_HIDE=true');
    assert.ok(await tcpOpen(8765), 'bridge must listen on 127.0.0.1:8765 (cd samp-web && npm run bridge)');
    assert.ok(execFileSync('docker', ['ps', '--filter', 'name=^omp-server$', '--format', '{{.Status}}'], { encoding: 'utf8' }).startsWith('Up'), 'omp-server container must be running');
    phase('preflight', { releaseFlagInViteEnv: true, bridgeListening: true });

    const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
    browser = await chromium.launch({
      executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
    });
    proof.powerAssertionsAtLaunch = execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); // fresh context: empty localStorage
    page = await context.newPage();
    page.on('pageerror', (e) => proof.errors.push({ pageerror: e.message }));
    page.on('requestfailed', (r) => proof.errors.push({ request: r.url(), error: r.failure()?.errorText }));
    page.on('websocket', (ws) => proof.websockets.push(ws.url()));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const u = m.location().url || '';
      if (u === new URL('/favicon.ico', base).href) {
        proof.ignored.push({ console: m.text(), url: u, reason: 'automatic browser favicon request (dev server 404)' });
        return;
      }
      proof.errors.push({ console: m.text(), url: u });
    });

    await page.goto(base);
    assert.equal(await page.evaluate(() => globalThis.__DEBUGGER_HIDE__), true, 'page must see __DEBUGGER_HIDE__ === true');
    await shot('01-start-menu.png');
    await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click();
    const ok = page.getByRole('button', { name: 'OK', exact: true });
    if (await ok.isVisible().catch(() => false)) await ok.click();

    // 1. The connect UI is visible with the release flag on (the thing this slice fixes).
    const address = page.getByLabel('Server address');
    const nickname = page.getByLabel('Nickname');
    await address.waitFor({ state: 'visible', timeout: 180000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await nickname.waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Connect', exact: true }).first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('input[placeholder^="T to chat"]').count(), 0, 'chat line only exists once online');
    phase('connect-ui-visible-in-release');
    await shot('02-connect-ui-visible.png');

    // 2. Connection settings: the user can enter the gateway address and sees the wss:// hint.
    await page.getByTestId('mp-connection-settings').click();
    const bridge = page.getByTestId('mp-bridge-url');
    await bridge.waitFor({ state: 'visible' });
    assert.match(await page.getByTestId('mp-bridge-hint').innerText(), /wss:\/\//);
    assert.equal(await page.getByTestId('mp-transport').isVisible(), true);
    await shot('03-connection-settings.png');

    // 3. Negative: a malformed address is refused by the UI and nothing reaches the bridge.
    await address.fill('localhost:nope');
    await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
    await page.getByRole('alert').waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.getByRole('alert').innerText(), /IPv4/);
    // The Vite dev server's own client socket (attempt 1 recorded ws://localhost:5173/?token=…) is not a bridge socket.
    const nonDevSockets = proof.websockets.filter((u) => new URL(u).host !== new URL(base).host);
    assert.deepEqual(nonDevSockets, [], 'invalid input must not open any socket other than the dev server own client socket');
    phase('invalid-address-rejected', { alert: await page.getByRole('alert').innerText() });
    await shot('04-invalid-address-rejected.png');

    // 4. Positive: enter server + gateway + nickname through the UI only, then Connect.
    const nick = 'Rel' + String(Date.now()).slice(-6);
    await address.fill(SERVER);
    await bridge.fill(BRIDGE);
    await nickname.fill(nick);
    await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
    await page.getByRole('button', { name: 'SPAWN', exact: true }).click({ timeout: 60000 });
    await page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout: 60000 });
    assert.ok(proof.websockets.some((u) => u.startsWith(BRIDGE)), `UI-entered bridge ${BRIDGE} must be the socket used; saw ${JSON.stringify(proof.websockets)}`);
    phase('connected-and-spawned-via-ui', { nick, websockets: [...proof.websockets] });
    await shot('05-spawned.png');

    // 5. Chat line (T-to-chat input) sends a safe server command; the server must see and answer it.
    const chat = page.locator('input[placeholder^="T to chat"]');
    await chat.waitFor({ state: 'visible' });
    await chat.fill('/weather 0');
    await chat.press('Enter');
    await page.getByText('Server weather set (RPC 152)', { exact: false }).waitFor({ timeout: 15000 });
    phase('chat-command-acknowledged');
    await shot('06-chat-command-ack.png');
    await page.waitForTimeout(1000);
    const logs = oracle();
    assert.ok(logs.includes('[cmd] /weather 0'), 'server log must show the command sent from the chat line');
    assert.ok(logs.includes(`[weather] ${nick} set weather 0`), `server log must attribute /weather 0 to ${nick}`);

    // 6. Release (owner decision 2026-11-05): the F2 debug overlay is disabled entirely and no F2 tip toast is shown.
    await chat.blur();
    await page.bringToFront();
    await page.keyboard.press('F2');
    await page.waitForTimeout(1500);
    assert.equal(await page.getByText('DEBUG', { exact: true }).count(), 0, 'F2 must not open the debug overlay in release');
    assert.equal(await page.getByText('Press F2 to open the debug menu').count(), 0, 'the F2 tip toast must not be shown in release');
    assert.equal(await page.locator('button', { hasText: '›' }).count(), 0, 'no F2 menu entries in release');
    phase('f2-disabled-in-release', {});
    await shot('07-f2-disabled-release.png');

    assert.equal(proof.errors.length, 0, JSON.stringify(proof.errors));
    proof.completed = true;
  } catch (e) {
    proof.failure = e.stack || String(e);
    process.exitCode = 1;
    if (page) await shot('failure.png').catch(() => {});
  } finally {
    if (page) await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {});
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    proof.after = hashes();
    proof.drift = Object.keys(proof.before).filter((k) => proof.before[k] !== proof.after[k]);
    if (proof.drift.length || Object.keys(proof.before).length !== Object.keys(proof.after).length) {
      proof.completed = false;
      process.exitCode = 1;
    }
    proof.finishedAt = new Date().toISOString();
    save();
    try {
      if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
    } catch {}
  }
})();
