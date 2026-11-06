/** Bounded local check: textdraw styles 0-3 render native fonts.txd atlas glyphs (img), web font otherwise. */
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
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'native-text', output }), { flag: 'wx' });
const engineTextdraws = ['native-font.ts', 'native-text-render.ts', 'font-metrics.ts', 'textdraw-overlay.tsx', 'textdraw-layer.tsx']
  .map((name) => `opensa-main/packages/game/src/textdraws/${name}`);
const sources = [...engineTextdraws,
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'samp-web/scripts/verify-native-text-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json'];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(),
  scope: 'Textdraw native-glyph path only: /td (font 2) and /td2 (font 1) render atlas bitmaps, /tdh removes them; GameText stays web-font (observation). No layout, fixture or chat claim.',
  commands: [], cases: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const log = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }); fs.writeFileSync(path.join(output, 'server-oracle.log'), log); return log; };
let browser, page, deadline;
const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
const command = async (text) => { const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(text); await input.press('Enter'); result.commands.push({ text, at: new Date().toISOString() }); save(); await page.waitForTimeout(300); };
const focus = async () => { await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur())); };
const glyphImgs = () => page.evaluate(() => [...document.querySelectorAll('img[draggable="false"]')]
  .filter((img) => typeof img.src === 'string' && img.src.startsWith('data:image/png'))
  .map((img) => ({ width: img.style.width, height: img.style.height, urlBytes: img.src.length })));
const screenshot = async (name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null; result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 180000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage();
    page.on('pageerror', (e) => { result.errors.push(e.message); save(); });
    await page.goto('http://localhost:5173'); await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.melee && !!window.__opensaCombat, null, 120000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    result.name = 'NativeText' + Date.now().toString().slice(-6); await page.locator('input[placeholder="nickname"]').fill(result.name);
    await click('Connect'); await click('SPAWN'); await wait(() => window.__opensaMp.session().session === 'spawned');
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
    await focus();
    assert.equal((await glyphImgs()).length, 0, 'No native glyph bitmaps before any textdraw');
    // /td: font 2 (MENU) corner textdraw -> native font2 atlas bitmap.
    await command('/td');
    await wait(() => document.querySelectorAll('img[draggable="false"]').length > 0, null, 15000);
    const corner = await glyphImgs();
    assert.equal(corner.length, 1, 'The font-2 draw renders exactly one native atlas bitmap');
    result.cases.push({ step: 'td-font2', imgs: corner }); await screenshot('01-td-font2-native');
    // /td2: font 1 (SUBTITLES) boxed multiline -> a second native bitmap (total 2).
    await command('/td2');
    await wait((n) => document.querySelectorAll('img[draggable="false"]').length >= n, corner.length + 1, 15000);
    const both = await glyphImgs();
    assert.equal(both.length, 2, 'The font-1 draw adds its own native atlas bitmap');
    result.cases.push({ step: 'td2-font1', imgs: both }); await screenshot('02-td2-font1-native');
    // GameText stays on the web-font slot path: /gt 3 adds no img (observation, not a gate).
    await command('/gt 3');
    result.gametextImgs = await glyphImgs();
    await screenshot('03-gt3-webfont-observation');
    // /tdh hides both: every native bitmap leaves the DOM.
    await command('/tdh');
    await wait(() => document.querySelectorAll('img[draggable="false"]').length === 0, null, 15000);
    result.cases.push({ step: 'tdh', imgs: await glyphImgs() }); await screenshot('04-tdh-hidden');
    const logs = oracle();
    assert.ok(logs.includes(`[td] ${result.name} showed corner textdraw 0 'DERBY PROOF'`), 'Server oracle: /td shown');
    assert.ok(logs.includes(`[td2] ${result.name} showed box textdraw 1`), 'Server oracle: /td2 shown');
    assert.ok(logs.includes(`[tdh] ${result.name} hid the proof textdraws`), 'Server oracle: /tdh hidden');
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
