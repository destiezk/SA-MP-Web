/**
 * M6 native WebRTC browser proof against the running local stack.
 * Finish headless proofs sequentially first (shared server), from samp-web/:
 *   npm run proof:scoreboard
 *   npm run proof:vehicles2
 *   npm run connect:webrtc
 * Then start the walker FIRST in a separate terminal:
 *   node --import tsx scripts/verify-walker.ts m6walker 300
 * Run this verifier while the walker remains connected:
 *   node scripts/verify-m6-browser.cjs | tee /tmp/m6-browser-proof.log
 *
 * Requires sibling opensa-main Playwright, this repo's ws installation, and
 * local services on ports 5173, 3001, 8765, and 7777. It also starts a temporary
 * loopback WebSocket listener to verify cancellation during RTC negotiation.
 * OPENSA_BROWSER_EXECUTABLE optionally selects a browser; otherwise use
 * installed macOS Brave or Playwright's default. Set M6_WALKER_NAME for a
 * different walker nickname (default: m6walker).
 *
 * Writes /tmp/m6-browser-proof.json, /tmp/m6-browser-webrtc.png, and
 * /tmp/m6-browser-mobile.png, and /tmp/m6-browser-settings.png; failures also
 * capture /tmp/m6-browser-failure.png.
 * Server logs remain the independent RPC and graceful-disconnect oracle.
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const { WebSocketServer } = require(path.join(root, 'samp-web/node_modules/ws'));
const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const walkerName = process.env.M6_WALKER_NAME || 'm6walker';
const result = { startedAt: new Date().toISOString(), samples: [], commands: [], errors: [], vehicleWarnings: [] };
const write = () => fs.writeFileSync('/tmp/m6-browser-proof.json', JSON.stringify(result, null, 2));
const out = value => console.log(JSON.stringify(value));

(async () => {
  const blackhole = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => blackhole.once('listening', resolve));
  const stalledSockets = [];
  blackhole.on('connection', socket => stalledSockets.push(socket));
  const browser = await chromium.launch({
    executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined),
    headless: true, args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    window.__m6 = { peers: [], channels: [], sockets: [], workers: [] };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        const record = { url: String(args[0]), posts: {}, states: [], remoteUpdates: 0 };
        window.__m6.workers.push(record);
        const post = this.postMessage.bind(this);
        this.postMessage = (message, ...rest) => { record.posts[message.type] = (record.posts[message.type] || 0) + 1; return post(message, ...rest); };
        this.addEventListener('message', ({ data }) => {
          if (data?.type === 'state') record.states.push(data.state);
          if (data?.type === 'event' && data.name === 'remoteUpdate') record.remoteUpdates++;
        });
      }
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(...args) {
        super(...args);
        const record = { socket: this, url: String(args[0]), binarySent: 0, textTypes: [] };
        window.__m6.sockets.push(record);
        const send = this.send.bind(this);
        this.send = data => {
          if (typeof data === 'string') { try { record.textTypes.push(JSON.parse(data).type); } catch { /* non-JSON frames are not signaling messages */ } }
          else record.binarySent++;
          return send(data);
        };
      }
    };
    const NativePeer = window.RTCPeerConnection;
    if (NativePeer) window.RTCPeerConnection = class extends NativePeer {
      constructor(...args) { super(...args); window.__m6.peers.push(this); }
      createDataChannel(...args) {
        const channel = super.createDataChannel(...args);
        const record = { channel, sent: 0, received: 0 };
        window.__m6.channels.push(record);
        const send = channel.send.bind(channel);
        channel.send = data => { record.sent++; return send(data); };
        channel.addEventListener('message', () => record.received++);
        return channel;
      }
    };
  });
  const page = await context.newPage();
  page.on('console', message => { if (message.type() === 'warning' && /vehicle|mesa/i.test(message.text())) result.vehicleWarnings.push({ text: message.text(), at: new Date().toISOString() }); });
  page.on('pageerror', error => { result.errors.push(error.message); out({ pageerror: error.message }); });
  const wait = fn => page.waitForFunction(fn, null, { timeout: 30000 });
  const clickText = text => page.evaluate(text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text)?.click(), text);
  const input = async (selector, value) => {
    await page.evaluate(({ selector, value }) => {
      const element = document.querySelector(selector);
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    }, { selector, value });
    await page.waitForTimeout(60);
  };
  const settings = async () => {
    if (!await page.locator('[data-testid="mp-transport"]').isVisible()) {
      await page.locator('[data-testid="mp-connection-settings"]').click();
    }
  };
  const sample = async tag => {
    const value = await page.evaluate(() => {
      const rect = selector => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; };
      return {
        status: window.__opensaMp.session(), mainSessionNull: window.__opensaMp.mp.session === null,
        radar: window.__opensaRadar.snapshot(), rigs: window.__opensaRigs.snapshot(), players: window.__opensaMp.players(),
        transport: document.querySelector('[data-testid="mp-transport"]')?.value,
        bridge: document.querySelector('[data-testid="mp-bridge-url"]')?.value,
        vitals: { ...document.querySelector('[data-testid="hud-vitals"]')?.dataset },
        rects: { connection: rect('[data-testid="mp-connection-panel"]'), chat: rect('[data-testid="mp-chat-panel"]'), radar: rect('[data-testid="radar"]'), wanted: rect('[data-testid="wanted-stars"]'), vitals: rect('[data-testid="hud-vitals"]'), weapon: rect('[data-testid="weapon-icon"]') },
        peers: window.__m6.peers.map(p => ({ state: p.connectionState, ice: p.iceConnectionState })),
        channels: window.__m6.channels.map(({ channel, sent, received }) => ({ label: channel.label, state: channel.readyState, ordered: channel.ordered, maxRetransmits: channel.maxRetransmits, sent, received })),
        sockets: window.__m6.sockets.map(({ socket, ...rest }) => ({ ...rest, readyState: socket.readyState })),
        workers: window.__m6.workers,
      };
    });
    const row = { tag, at: new Date().toISOString(), ...value };
    result.samples.push(row); out(row); write(); return row;
  };
  const command = async text => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    await page.waitForTimeout(450);
  };
  const launchGame = async () => {
    await page.goto('http://localhost:5173');
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await clickText('OK');
    await page.waitForFunction(() => !!window.__opensaMp && !!window.__opensaRadar, null, { timeout: 90000 });
  };
  const spawn = async () => {
    await wait(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'SPAWN'));
    await clickText('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
  };
  const disconnect = async () => {
    await clickText('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed');
    await page.waitForTimeout(250);
  };
  try {
    await launchGame();
    await input('input[placeholder="nickname"]', 'm6rtc' + Date.now().toString().slice(-6));
    await input('input[placeholder="server address"]', '127.0.0.1');
    await clickText('Connect'); await page.waitForTimeout(350);
    assert.ok(await page.locator('[data-testid="mp-connection-error"]').textContent());
    assert.equal((await sample('invalid-address')).status.connection, 'closed');
    await input('input[placeholder="server address"]', '127.0.0.1:7777');
    await settings();
    await input('[data-testid="mp-transport"]', 'webrtc');
    await input('[data-testid="mp-bridge-url"]', 'ws://127.0.0.1:8765/relay?keep=1');
    await clickText('Connect'); await spawn();
    await page.waitForFunction(name => window.__opensaRadar.snapshot().blips.some(b => b.name === name), walkerName, { timeout: 20000 });
    const first = await sample('webrtc-spawned');
    assert.equal(first.mainSessionNull, true);
    assert.ok(first.workers.some(w => w.states.some(s => s.connection === 'online')));
    assert.equal(first.channels.length, 1);
    assert.equal(first.channels[0].state, 'open'); assert.equal(first.channels[0].ordered, false); assert.equal(first.channels[0].maxRetransmits, 0);
    assert.ok(first.channels[0].sent > 0 && first.channels[0].received > 0);
    const signal = first.sockets.find(s => new URL(s.url).searchParams.has('signal'));
    assert.ok(signal); assert.equal(new URL(signal.url).pathname, '/relay'); assert.equal(new URL(signal.url).searchParams.get('keep'), '1');
    assert.equal(signal.binarySent, 0); assert.ok(signal.textTypes.includes('join') && signal.textTypes.includes('offer'));
    await page.waitForTimeout(1600);
    const second = await sample('webrtc-sync');
    assert.ok(second.channels[0].sent > first.channels[0].sent + 20);
    const a = first.radar.blips.find(b => b.name === walkerName), b = second.radar.blips.find(b => b.name === walkerName);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 0.001);
    await command('/mypos'); await command('/pool'); await command('/icon'); await command('/vitals 61 39'); await command('/wanted 2');
    await wait(() => document.querySelector('[data-testid="hud-vitals"]').dataset.health === '61');
    const live = await sample('webrtc-rpc'); assert.ok(live.radar.blips.some(b => b.kind === 'icon'));
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.waitForTimeout(100);
    await page.screenshot({ path: '/tmp/m6-browser-webrtc.png' });
    await page.setViewportSize({ width: 390, height: 700 }); await page.waitForTimeout(500);
    const mobile = await sample('webrtc-mobile');
    assert.ok(mobile.rects.chat.y + mobile.rects.chat.height <= mobile.rects.radar.y);
    assert.ok(mobile.rects.wanted.y + mobile.rects.wanted.height <= mobile.rects.chat.y);
    assert.ok(mobile.rects.connection.x + mobile.rects.connection.width <= mobile.rects.weapon.x);
    await page.screenshot({ path: '/tmp/m6-browser-mobile.png' });
    await page.setViewportSize({ width: 640, height: 360 }); await page.waitForTimeout(500);
    const landscape = await sample('webrtc-landscape');
    assert.ok(landscape.rects.chat.y + landscape.rects.chat.height <= landscape.rects.radar.y);
    await page.setViewportSize({ width: 1280, height: 800 });
    await disconnect();
    const closed = await sample('webrtc-disconnected');
    assert.ok(closed.peers.every(p => p.state === 'closed')); assert.ok(closed.sockets.filter(s => new URL(s.url).port !== '5173').every(s => s.readyState === 3));
    assert.equal(closed.radar.visible, false); assert.equal(closed.radar.blips.length, 0);
    await settings(); await input('[data-testid="mp-transport"]', 'websocket');
    await input('input[placeholder="nickname"]', 'm6ws' + Date.now().toString().slice(-6));
    await clickText('Connect'); await spawn();
    await command('/mypos'); await command('/dbseat'); await page.waitForTimeout(1600); await command('/state'); const ws = await sample('websocket-reconnect');
    assert.equal(ws.mainSessionNull, true); assert.equal(ws.channels.length, 1); assert.equal(ws.peers[0].state, 'closed');
    assert.ok(ws.workers.filter(w => w.states.some(s => s.connection === 'online')).length >= 2);
    await disconnect();
    await settings(); await input('[data-testid="mp-transport"]', 'webrtc');
    await input('[data-testid="mp-bridge-url"]', `ws://127.0.0.1:${blackhole.address().port}/stalled`);
    await input('input[placeholder="nickname"]', 'm6cancel' + Date.now().toString().slice(-5));
    await clickText('Connect'); await wait(() => window.__opensaMp.session().connection === 'connecting');
    await page.waitForTimeout(250); await clickText('Cancel');
    await wait(() => window.__opensaMp.session().connection === 'closed'); await page.waitForTimeout(350);
    const cancelled = await sample('pending-cancelled');
    assert.ok(cancelled.peers.every(p => p.state === 'closed')); assert.ok(cancelled.sockets.filter(s => new URL(s.url).port !== '5173').every(s => s.readyState === 3));
    assert.ok(stalledSockets.length > 0 && stalledSockets.every(s => s.readyState === 3));
    await settings(); await input('[data-testid="mp-bridge-url"]', 'ws://127.0.0.1:8765/relay?keep=1');
    await input('input[placeholder="server address"]', '192.0.2.1:7777');
    await input('input[placeholder="nickname"]', 'm6deny' + Date.now().toString().slice(-6));
    await clickText('Connect'); await wait(() => { const s = window.__opensaMp.session(); return s.connection === 'closed' && s.detail !== ''; }); await page.waitForTimeout(350);
    const denied = await sample('allowlist-denied'); assert.match(denied.status.detail, /allow|4403|not permitted|not allowed/i);
    assert.ok(denied.peers.every(p => p.state === 'closed')); assert.ok(denied.sockets.filter(s => new URL(s.url).port !== '5173').every(s => s.readyState === 3));
    await settings(); await input('input[placeholder="server address"]', '127.0.0.1:7777');
    await page.reload(); await launchGame(); await settings();
    const persisted = await sample('persisted-settings'); assert.equal(persisted.transport, 'webrtc'); assert.equal(persisted.bridge, 'ws://127.0.0.1:8765/relay?keep=1');
    await page.screenshot({ path: '/tmp/m6-browser-settings.png' });
    assert.equal(result.errors.length, 0);
    result.completed = true; write(); out({ completed: true });
  } catch (error) {
    result.failure = error.stack || String(error); write(); out({ failure: result.failure });
    await page.screenshot({ path: '/tmp/m6-browser-failure.png' }).catch(() => {}); process.exitCode = 1;
  } finally {
    await browser.close(); for (const s of stalledSockets) s.terminate(); await new Promise(resolve => blackhole.close(resolve));
  }
})().catch(error => { out({ fatal: error.stack }); process.exitCode = 1; });
