/** Bounded local check: GameText styles render one native atlas bitmap at the vanilla anchor (or stay web-font). */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'Fresh ENGINE_PROOF_OUTPUT_DIR required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'native-gametext', output }), { flag: 'wx' });
const engineFiles = ['native-font.ts', 'native-text-render.ts'].map((name) => `opensa-main/packages/game/src/textdraws/${name}`);
const hudFiles = ['game-text-overlay.tsx', 'game-text-overlay.test.ts', 'game-text-layout.ts', 'hud.tsx'].map((name) => `opensa-main/apps/web/src/ui/hud/${name}`);
const sources = [...engineFiles, ...hudFiles,
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-native-gametext-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json'];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(),
  scope: 'GameText native-atlas branch: /gt 6 (top centre), /gt 1 (bottom-right), /gt 3 (middle) each render one bitmap at the vanilla anchor while active and vanish at expiry. Anchor math follows PrintStringFromBottom + SetScale/SetEdge (Hud.cpp, Font.cpp:721-727). No style-0 WASTED claim, no chat/HUD-font claim.',
  commands: [], cases: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const log = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }); fs.writeFileSync(path.join(output, 'server-oracle.log'), log); return log; };
let browser, page, deadline;
const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
const command = async (text) => { const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(text); await input.press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(250); };
const focus = async () => { await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur())); };
const glyphImgs = () => page.evaluate(() => [...document.querySelectorAll('img[draggable="false"]')]
  .filter((img) => typeof img.src === 'string' && img.src.startsWith('data:image/png'))
  .map((img) => ({ height: img.style.height, left: img.style.left, top: img.style.top, urlBytes: img.src.length, width: img.style.width })));
const imgCount = () => page.evaluate(() => document.querySelectorAll('img[draggable="false"]').length);
const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };

/** One GameText style: exactly one active bitmap (the atlas is already warm), screenshot inside the 3 s window. */
async function gameTextStep(label, style) {
  await focus();
  await command('/gt ' + style);
  await wait(() => document.querySelectorAll('img[draggable="false"]').length >= 1, null, 5000);
  const imgs = await glyphImgs();
  assert.equal(imgs.length, 1, 'Exactly one active GameText bitmap');
  result.cases.push({ imgs, style, step: label }); await screenshot(label);
  await page.waitForTimeout(3300); // the fixture shows GameText for 3000 ms
  await wait(() => document.querySelectorAll('img[draggable="false"]').length === 0, null, 5000);
  assert.equal(await imgCount(), 0, 'The bitmap leaves at expiry');
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null; result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 240000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage();
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    await page.goto('http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.melee && !!window.__opensaCombat, null, 120000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    result.name = 'GameText' + Date.now().toString().slice(-6); await page.locator('input[placeholder="nickname"]').fill(result.name);
    await click('Connect'); await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await focus();
    assert.equal(await imgCount(), 0, 'No bitmaps at spawn');
    // Warm the lazy atlas with a textdraw, then clear it so every later bitmap is a GameText one.
    await command('/td');
    await wait(() => document.querySelectorAll('img[draggable="false"]').length >= 1, null, 15000);
    await command('/tdh');
    await wait(() => document.querySelectorAll('img[draggable="false"]').length === 0, null, 15000);
    await gameTextStep('01-gt6-top-centre', 6);
    await gameTextStep('02-gt1-bottom-right', 1);
    await gameTextStep('03-gt3-middle', 3);
    const logs = oracle();
    for (const style of [6, 1, 3]) assert.ok(logs.includes(`[rpc] gt ${result.name} style=${style} time=3000`), `Server oracle: /gt ${style}`);
    assert.equal(result.errors.length, 0); result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    if (page) { await screenshot('failure').catch(() => {}); }
  } finally {
    clearTimeout(deadline);
    if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
