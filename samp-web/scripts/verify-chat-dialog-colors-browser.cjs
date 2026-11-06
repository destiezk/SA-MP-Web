/** PREPARED ONLY. Native RPC93/61 -> real DOM -> ordinary keyboard/mouse -> native RPC62 callback.
 * No server start, fixture/source edits, client setters, synthetic dispatchEvent or direct response calls.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { ACCEPT, CANCEL, CHAT, PLAIN_CHAT, RAW_INPUT, assertCandidate, assertChats, assertDialog, assertFixture,
  assertInput, assertNativeResponse, assertReceipt, assertTrustedAction, dialogSpec, nativeResponses, nativeShows, responseSpec } = require('./verify-chat-dialog-colors-predicates.cjs');
const root = path.resolve(__dirname, '../..');
const candidateManifest = 'samp-web/docs/chat-dialog-colors-2026-10-21/candidate-manifest.json';
function hashes() {
  const files = [];
  function visit(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  }
  for (const entry of fs.readdirSync(path.join(root, 'opensa-main/packages'), { withFileTypes: true })) {
    const directory = 'opensa-main/packages/' + entry.name + '/src';
    if (entry.isDirectory() && fs.existsSync(path.join(root, directory))) visit(directory);
  }
  for (const directory of ['opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push('opensa-main/vite.config.ts', 'opensa-main/tsconfig.json', 'opensa-main/package.json',
    'opensa-main/packages/game/package.json', 'opensa-main/apps/web/package.json', candidateManifest, 'samp-web/scripts/verify-chat-dialog-colors-browser.cjs', 'samp-web/scripts/verify-chat-dialog-colors-predicates.cjs',
    'samp-web/scripts/verify-chat-dialog-colors-browser.test.cjs', 'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
    'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
function preflight() {
  const sourceHashes = hashes(), errors = [];
  try { assertCandidate(sourceHashes, JSON.parse(fs.readFileSync(path.join(root, candidateManifest), 'utf8'))); }
  catch (error) { errors.push(error.message); }
  try { assertFixture(fs.readFileSync(path.join(root, 'omp-server/gamemodes/derby.pwn'), 'utf8')); }
  catch (error) { errors.push(error.message); }
  return { ready: errors.length === 0, errors, sourceHashes };
}
/** Read-only actual DOM observation. The named zones follow the existing DialogPanel child layout. */
function readDom({ mode, style }) {
  const input = { inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus(), activeElement: document.activeElement?.tagName };
  function zone(element) {
    if (!element) return null;
    const bounds = element.getBoundingClientRect(), segments = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.textContent) continue;
      const color = getComputedStyle(node.parentElement).color;
      const last = segments.at(-1);
      if (last && last.color === color) last.text += node.textContent; else segments.push({ text: node.textContent, color });
    }
    let visible = true;
    for (let parent = element; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      if (css.display === 'none' || css.visibility !== 'visible' || +css.opacity === 0) visible = false;
    }
    return { text: element.textContent, segments, visible, inViewport: bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
      bounds: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }, whiteSpace: getComputedStyle(element).whiteSpace,
      backgroundColor: getComputedStyle(element).backgroundColor };
  }
  if (mode === 'chat') {
    const log = document.querySelector('.sa-mp-chat-log');
    const lines = [...(log?.children || [])];
    return { input, coloured: zone(lines.find((line) => line.textContent.startsWith('[cproof-chat]'))),
      plain: zone(lines.find((line) => line.textContent.startsWith('[cproof-plain]'))),
      unexpectedElements: log?.querySelectorAll('img,script,iframe,b').length ?? -1 };
  }
  const accept = [...document.querySelectorAll('button')].find((button) => button.textContent === 'cp-accept');
  const panel = accept?.parentElement?.parentElement;
  if (!panel) throw new Error('Actual native dialog panel absent');
  const [title, body, buttons] = panel.children;
  const rows = [...body.children].filter((element) => element.tagName === 'DIV');
  const field = body.querySelector('input');
  return { input, title: zone(title), body: zone(body), buttons: [...buttons.querySelectorAll('button')].map(zone),
    rows: (style === 5 ? rows.slice(1) : rows).map(zone), header: style === 5 ? zone(rows[0]) : null,
    inputField: field ? { type: field.type, value: field.value } : null,
    unexpectedElements: panel.querySelectorAll('img,script,iframe,b').length };
}
async function main(args) {
  assert.ok(args.length === 0 || args.length === 1 && args[0] === '--preflight', 'Use --help');
  const initial = preflight();
  if (args[0] === '--preflight') {
    console.log(JSON.stringify({ ready: initial.ready, errors: initial.errors, protectedFiles: Object.keys(initial.sourceHashes).length }, null, 2));
    if (!initial.ready) process.exitCode = 1;
    return;
  }
  assert.ok(initial.ready, 'Not ready; no browser launched:\n' + initial.errors.join('\n'));
  const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password, 'Loopback HTTP(S) only');
  const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/chat-dialog-colors-browser-' + Date.now());
  assert.ok(!fs.existsSync(output) || fs.readdirSync(output).length === 0, 'Use a fresh empty output directory; preserve prior evidence');
  fs.mkdirSync(output, { recursive: true });
  const result = { startedAt: new Date().toISOString(), scope: 'Two real native clients for RPC93 broadcast, owner-only styles0..5 with twelve real interactions/RPC62 native callbacks; six-digit RGB and literal countercases. DOM plus screenshots, no pixel-equivalence claim.',
    preparedOnly: false, completed: false, acceptance: 'pending', pixelReview: 'pending manual screenshot review', sourceHashesBefore: initial.sourceHashes,
    clients: [], disconnections: [], commands: [], chats: [], phases: [], screenshots: [], errors: [] };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
  const oracle = () => {
    const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
  };
  let browser, deadline;
  const connected = new Set(), clients = [];
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const focus = async (page) => {
    await page.bringToFront();
    await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    const witness = await page.evaluate(() => ({ inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() }));
    assertInput(witness); return witness;
  };
  const typeInto = async (page, locator, text) => {
    await locator.click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace'); await page.keyboard.type(text);
  };
  const command = async (client, text) => {
    const input = await focus(client.page);
    await typeInto(client.page, client.page.locator('input[placeholder^="chat"]'), text); await client.page.keyboard.press('Enter');
    result.commands.push({ nickname: client.nickname, text, input, atUtc: Date.now() }); save();
  };
  const screenshot = async (page, tag) => {
    const file = tag + '.png'; await page.screenshot({ path: path.join(output, file), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(file); save();
  };
  const pollNative = async (condition) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      assert.ok(!result.deadlineExpired, 'Active browser deadline expired');
      const logs = oracle(); if (condition(logs)) return logs;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Bounded native oracle wait expired');
  };
  try {
    const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close().catch(() => {}); }, 300000);
    for (const role of ['owner', 'peer']) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage(), nickname = 'cp' + (role === 'owner' ? 'a' : 'b') + Date.now().toString().slice(-7);
      const client = { page, context, nickname, role }; clients.push(client); result.clients.push({ nickname, role });
      page.on('pageerror', (error) => { result.errors.push({ role, message: error.message, stack: error.stack }); save(); });
      await page.goto(url.href); await page.getByRole('button', { name: 'Run Extended SA [local only]', exact: true }).click({ timeout: 45000 });
      const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
      await wait(page, () => !!window.__opensaMp?.mp && !!document.querySelector('input[placeholder="nickname"]'), null, 180000);
      await page.evaluate(() => {
        const proof = window.__chatDialogProof = { chats: [], dialogs: [], events: [], eventSequence: 0, receiptSequence: 0, detach: [] };
        const keep = (array, value, maximum) => { array.push(value); if (array.length > maximum) array.shift(); };
        proof.detach.push(window.__opensaMp.mp.onChat((value) => keep(proof.chats, { sequence: ++proof.receiptSequence, atUtc: Date.now(), value: { ...value } }, 128)));
        proof.detach.push(window.__opensaMp.mp.onDialog((value) => keep(proof.dialogs, { sequence: ++proof.receiptSequence, atUtc: Date.now(), value: value === null ? null : { ...value } }, 64)));
        const listener = (event) => {
          if ((event.type === 'keydown' || event.type === 'keyup') && !['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
          keep(proof.events, { sequence: ++proof.eventSequence, type: event.type, key: event.key, trusted: event.isTrusted,
            buttonText: event.target.closest?.('button')?.textContent ?? null, targetType: event.target.type ?? null, atUtc: Date.now(),
            inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() }, 512);
        };
        for (const type of ['keydown', 'keyup', 'click', 'input']) {
          window.addEventListener(type, listener, { capture: true, passive: true }); proof.detach.push(() => window.removeEventListener(type, listener, true));
        }
      });
      const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true }); if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
      await typeInto(page, page.locator('input[placeholder="nickname"]'), nickname);
      await page.getByRole('button', { name: 'Connect', exact: true }).click(); connected.add(client);
      await page.getByRole('button', { name: 'SPAWN', exact: true }).click({ timeout: 45000 });
      await wait(page, () => window.__opensaMp.session().session === 'spawned');
      client.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
      Object.assign(result.clients.find((row) => row.role === role), { playerId: client.playerId });
      await command(client, '/camoff');
    }
    const [owner, peer] = clients;
    assert.notEqual(owner.playerId, peer.playerId, 'Two distinct actual native clients required');
    await command(owner, '/cproof chat');
    for (const client of [owner, peer]) {
      await wait(client.page, () => window.__chatDialogProof.chats.some((row) => row.value.text === '[cproof-plain] next'));
      await focus(client.page);
      const receipts = await client.page.evaluate(() => window.__chatDialogProof.chats.filter((row) => row.value.text.startsWith('[cproof-')));
      assert.equal(receipts.length, 2, 'One actual native receipt for each broadcast, without duplicate delivery');
      assertReceipt(receipts[0], CHAT); assertReceipt(receipts[1], PLAIN_CHAT);
      const dom = await client.page.evaluate(readDom, { mode: 'chat' }); assertChats(dom);
      result.chats.push({ role: client.role, receipts, dom }); await screenshot(client.page, client.role + '-native-coloured-chat');
    }
    const broadcastLog = await pollNative((logs) => logs.includes('[cproof-chat] player=' + owner.playerId + ' count=2'));
    assert.equal(broadcastLog.split('\n').filter((line) => line.includes('[cproof-chat] player=' + owner.playerId + ' count=2')).length, 1);
    for (const style of [0, 1, 2, 3, 4, 5]) for (const response of [1, 0]) {
      const spec = dialogSpec(style), expected = { playerId: owner.playerId, ...responseSpec(style, response) };
      const beforeNative = nativeResponses(oracle()).filter((row) => row.playerId === owner.playerId).length;
      const beforeShow = nativeShows(oracle()).filter((row) => row.playerId === owner.playerId).length;
      const receiptSequence = await owner.page.evaluate(() => window.__chatDialogProof.receiptSequence);
      await command(owner, '/cproof ' + style);
      await wait(owner.page, ({ receiptSequence, id }) => window.__chatDialogProof.dialogs.some((row) => row.sequence > receiptSequence && row.value?.ID === id), { receiptSequence, id: spec.ID });
      await owner.page.getByRole('button', { name: ACCEPT, exact: true }).waitFor({ state: 'visible' }); await focus(owner.page);
      const receipts = await owner.page.evaluate((sequence) => window.__chatDialogProof.dialogs.filter((row) => row.sequence > sequence && row.value !== null), receiptSequence);
      assert.equal(receipts.length, 1); assertReceipt(receipts[0], spec);
      const eventSequence = await owner.page.evaluate(() => window.__chatDialogProof.eventSequence);
      if (style === 1 || style === 3) await typeInto(owner.page, owner.page.locator('div[tabindex="-1"] input[type="' + (style === 3 ? 'password' : 'text') + '"]'), RAW_INPUT);
      if (style === 2 || style >= 4) await owner.page.keyboard.press('ArrowDown');
      const dom = await owner.page.evaluate(readDom, { mode: 'dialog', style }); assertDialog(dom, style, style === 1 || style === 3 ? RAW_INPUT : '');
      const tag = 'style' + style + (response ? '-accept' : '-cancel'); await screenshot(owner.page, tag);
      const mouse = (style + response) % 2 === 0;
      if (mouse) await owner.page.getByRole('button', { name: response ? ACCEPT : CANCEL, exact: true }).click();
      else await owner.page.keyboard.press(response ? 'Enter' : 'Escape');
      await owner.page.getByRole('button', { name: ACCEPT, exact: true }).waitFor({ state: 'hidden' });
      const events = await owner.page.evaluate((sequence) => window.__chatDialogProof.events.filter((row) => row.sequence > sequence), eventSequence);
      assertTrustedAction(events, { style, response, mouse });
      const logs = await pollNative((text) => nativeResponses(text).filter((row) => row.playerId === owner.playerId).length > beforeNative);
      const native = nativeResponses(logs).filter((row) => row.playerId === owner.playerId).slice(beforeNative);
      assertNativeResponse(native, expected);
      const shows = nativeShows(logs).filter((row) => row.playerId === owner.playerId).slice(beforeShow);
      assert.deepEqual(shows, [{ playerId: owner.playerId, style, id: spec.ID }], 'One independent native show marker per dialog');
      result.phases.push({ tag, style, response, mouse, receipt: receipts[0], dom, events, native: native[0], show: shows[0] }); save();
    }
    const finalLogs = oracle();
    assert.equal(nativeResponses(finalLogs).filter((row) => row.playerId === owner.playerId).length, 12, 'No duplicate/late native response callbacks');
    assert.equal(nativeResponses(finalLogs).filter((row) => row.playerId === peer.playerId).length, 0, 'Peer never responds to owner-only dialogs');
    assert.equal(await peer.page.evaluate(() => window.__chatDialogProof.dialogs.filter((row) => row.value?.ID >= 9800 && row.value.ID <= 9805).length), 0);
    assert.equal(result.phases.length, 12); assert.equal(result.errors.length, 0);
    for (const client of [owner, peer]) {
      await focus(client.page); await client.page.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await wait(client.page, () => window.__opensaMp.session().connection === 'closed'); connected.delete(client); result.disconnections.push({ role: client.role, playerId: client.playerId, closedSession: true });
    }
    const parted = await pollNative((logs) => result.clients.every((client) => logs.includes('[part] ' + client.nickname + ' has left the server')));
    for (const client of result.clients) assert.equal(parted.split('\n').filter((line) => line.includes('[part] ' + client.nickname + ' has left the server')).length, 1);
    assert.equal(nativeResponses(parted).filter((row) => row.playerId === owner.playerId).length, 12, 'No late callback before final native disconnect');
    assert.equal(nativeResponses(parted).filter((row) => row.playerId === peer.playerId).length, 0);
    result.domAndNativePassed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1;
    for (const client of connected) await screenshot(client.page, client.role + '-failure').catch(() => {});
  } finally {
    const cleanup = result.cleanup = { disconnected: [], listenerDetach: [], browserClosed: false };
    for (const client of [...connected]) {
      try {
        await focus(client.page); await client.page.keyboard.press('Escape');
        await client.page.getByRole('button', { name: 'Disconnect', exact: true }).click({ timeout: 3000 });
        await wait(client.page, () => window.__opensaMp.session().connection === 'closed', null, 3000);
        cleanup.disconnected.push(client.role); connected.delete(client);
      } catch (error) { cleanup.errors ??= []; cleanup.errors.push(String(error)); }
    }
    // Every context is owned by this launched browser. Await close; no externally-owned process/profile is removed.
    if (browser) {
      for (const context of browser.contexts()) for (const page of context.pages()) {
        try { await page.evaluate(() => { for (const detach of window.__chatDialogProof?.detach || []) detach(); delete window.__chatDialogProof; }); cleanup.listenerDetach.push(true); }
        catch (error) { cleanup.listenerDetach.push(false); }
      }
      try { await browser.close(); cleanup.browserClosed = !browser.isConnected(); }
      catch (error) { cleanup.errors ??= []; cleanup.errors.push(String(error)); }
    }
    if (deadline) clearTimeout(deadline);
    try { result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore); result.sourceStable = true; }
    catch (error) { result.integrityFailure = String(error); }
    try { oracle(); } catch (error) { result.oracleFailure = String(error); }
    result.completed = result.domAndNativePassed === true && result.sourceStable === true && cleanup.browserClosed && cleanup.listenerDetach.length === clients.length && cleanup.listenerDetach.every(Boolean) && !cleanup.errors && !result.oracleFailure && !result.deadlineExpired && result.errors.length === 0;
    result.acceptance = result.completed ? 'DOM/native passed; manual screenshot review pending' : 'failed';
    if (!result.completed) process.exitCode = 1;
    result.finishedAt = new Date().toISOString(); save();
  }
}
module.exports = { hashes, main, preflight, readDom };
if (require.main === module) {
  if (process.argv.includes('--help')) {
    console.log('Usage: caffeinate -d -i -s node scripts/verify-chat-dialog-colors-browser.cjs [--preflight]');
    console.log('PREPARED, NOT ACCEPTED. Requires exact integrated frozen nine-file RGB candidate + future compiled /cproof chat|0..5 native fixture.');
    console.log('Two actual clients, twelve owner dialog interactions, real Playwright keyboard/mouse, passive native RPC receipts, DOM/computed colours and screenshots, exact native response/player/length oracles.');
    console.log('Loopback only; no runtime/Pawn edits, services/build/restart, direct game setters/response calls or synthetic DOM events. Bounded300s; await owned browser.close; no external profile removal.');
    console.log('--preflight performs read-only file/hash checks only, no browser, Docker or socket. Fail closed before launch if candidate/fixture missing.');
    console.log('OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR; screenshots require later manual visual review.');
  } else main(process.argv.slice(2)).catch((error) => { console.error(error.stack || String(error)); process.exitCode = 1; });
}
