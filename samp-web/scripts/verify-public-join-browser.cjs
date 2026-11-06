/** Public-server browser join smoke / sustained-play MEASUREMENT (2026-10-23). Reusable, parameterised.
 *
 * Joins ONE public SA-MP/open.mp server (IPv4:port) from the real browser client through the existing
 * WebSocket bridge, answers only what a human would (real mouse clicks / typing / ~150 ms key holds),
 * then samples the browser once per second for `--duration` seconds after spawn: rAF frame deltas, long
 * tasks, JS heap, entity counts, worker->main message rates, WebSocket net-in. It is a MEASUREMENT and
 * smoke harness. It does NOT establish gameplay acceptance (see samp-web/docs/HISTORY.md#public-join-browser-2026-10-23).
 *
 * Observation only: existing read-only hooks (window.__opensaMp ...), passive Playwright network events
 * and a page-side meter (rAF loop, PerformanceObserver, Worker message counters) installed through
 * addInitScript. No debug setters, no state injection, no synthetic dispatchEvent input.
 * Not run by the slice that authored it; use --dry-run to validate arguments and print the plan.
 *
 * Usage (npm-less; package.json is frozen):
 *   caffeinate -d -i -s node scripts/verify-public-join-browser.cjs --host 91.134.166.76 --port 8085 \
 *     --nick measure123 --duration 120 --out /tmp/public-join-stunt-earth --bridge ws://127.0.0.1:8765
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const SELF = 'samp-web/scripts/verify-public-join-browser.cjs';
const root = path.resolve(__dirname, '../..');
const DEFAULT_APP_URL = 'http://localhost:5173';
const DEFAULT_BRIDGE = 'ws://127.0.0.1:8765';
const NICK_RE = /^[\w[\]$=().@]+$/; // mirrors apps/web connection-settings validateConnection
const EXIT = { OK: 0, FAILED: 1, USAGE: 2, DRIFT: 3 };

const HELP = `Usage: node scripts/verify-public-join-browser.cjs --host <ipv4> --port <1-65535> [options]

Joins one public SA-MP server from a fresh owned browser through the existing bridge and measures
sustained-play health for --duration seconds after spawn. Measurement only: no gameplay acceptance.

Required
  --host <ipv4>          IPv4 literal (the client UI rejects hostnames; resolve first)
  --port <n>             server UDP port
Options
  --nick <name>          3-24 chars [A-Za-z0-9_[]$=().@] (default measure + 5 digits)
  --duration <s>         measured seconds AFTER spawn, 10..7200 (default 120)
  --out <dir>            evidence dir, must not exist or be empty
                         (default /tmp/public-join-browser/<host>_<port>_<UTC stamp>)
  --bridge <ws-url>      bridge base URL typed into Connection settings (default ${DEFAULT_BRIDGE});
  --app-url <url>        app URL (default ${DEFAULT_APP_URL}; env OPENSA_PROOF_URL)
  --spawn-timeout <s>    give up if not spawned this long after Connect (default 90)
  --max-dialogs <n>      answer at most n list/message dialogs with real clicks (default 2; 0 = none)
  --dialog-pick <v>      list dialogs: row index (default 0) or case-insensitive row text substring
  --no-dialog            same as --max-dialogs 0 (observe and record dialogs only)
  --spawn-attempts <n>   max SPAWN clicks while in class selection (default 4, >= 4 s apart)
  --headed               visible browser window (default headless=new)
  --no-net-observe       do not subscribe to Playwright WebSocket frame events (less overhead, no net-in)
  --skip-bridge-preflight  skip the transport connectivity probe
  --allow-drift          source hash drift before/after is reported but exit code stays 0/1
  --dry-run              validate arguments and print the plan; no browser, no network, no files written
  --help                 this text
Env: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.
Exit codes: 0 measured full duration, 1 failed closed (evidence still written), 2 usage, 3 source drift.`;

class UsageError extends Error {}
class RunError extends Error {
  constructor(outcome, message) { super(message); this.outcome = outcome; }
}

// ----------------------------------------------------------------------------- argument parsing

function parseArgs(argv) {
  const flags = new Set(['help', 'dry-run', 'headed', 'no-net-observe', 'skip-bridge-preflight', 'allow-drift', 'no-dialog']);
  const valued = new Set(['host', 'port', 'nick', 'duration', 'out', 'bridge', 'app-url', 'spawn-timeout', 'max-dialogs', 'dialog-pick', 'spawn-attempts']);
  const raw = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h') { raw.help = true; continue; }
    if (!token.startsWith('--')) throw new UsageError('Unexpected argument "' + token + '"; use --help');
    const eq = token.indexOf('=');
    const key = token.slice(2, eq === -1 ? undefined : eq);
    if (flags.has(key)) {
      if (eq !== -1) throw new UsageError('--' + key + ' takes no value');
      raw[key] = true;
    } else if (valued.has(key)) {
      const value = eq !== -1 ? token.slice(eq + 1) : argv[++i];
      if (value === undefined || (eq === -1 && value.startsWith('--'))) throw new UsageError('--' + key + ' needs a value');
      raw[key] = value;
    } else throw new UsageError('Unknown option --' + key + '; use --help');
  }
  return raw;
}

function intIn(name, value, min, max, fallback) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(String(value))) throw new UsageError('--' + name + ' must be an integer');
  const n = Number(value);
  if (n < min || n > max) throw new UsageError('--' + name + ' must be between ' + min + ' and ' + max);
  return n;
}

function validIpv4(host) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && host.split('.').every((octet) => Number(octet) <= 255);
}

function stamp(date = new Date()) { return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); }

function buildConfig(raw, env = process.env) {
  if (raw.host === undefined) throw new UsageError('--host is required');
  if (raw.port === undefined) throw new UsageError('--port is required');
  if (!validIpv4(raw.host)) throw new UsageError('--host must be an IPv4 literal (the browser client rejects hostnames: "Resolve the hostname first")');
  const port = intIn('port', raw.port, 1, 65535);
  const nick = raw.nick ?? 'measure' + Date.now().toString().slice(-5);
  if (nick.length < 3 || nick.length > 24 || !NICK_RE.test(nick)) throw new UsageError('--nick must be 3-24 characters from letters, numbers or [ ] _ $ = ( ) . @');
  const duration = intIn('duration', raw.duration, 10, 7200, 120);
  const spawnTimeout = intIn('spawn-timeout', raw['spawn-timeout'], 15, 600, 90);
  const spawnAttempts = intIn('spawn-attempts', raw['spawn-attempts'], 1, 20, 4);
  const maxDialogs = raw['no-dialog'] ? 0 : intIn('max-dialogs', raw['max-dialogs'], 0, 20, 2);
  const bridge = raw.bridge ?? DEFAULT_BRIDGE;
  let bridgeUrl;
  try { bridgeUrl = new URL(bridge); } catch { throw new UsageError('--bridge must be a complete ws:// or wss:// URL'); }
  if (!['ws:', 'wss:'].includes(bridgeUrl.protocol) || bridgeUrl.username || bridgeUrl.password || bridgeUrl.hash) throw new UsageError('--bridge must be ws:// or wss:// without credentials or fragment');
  const bridgeTargetUrl = new URL(bridgeUrl.href);
  bridgeTargetUrl.searchParams.delete('signal');
  bridgeTargetUrl.searchParams.set('target', raw.host + ':' + port);
  let appUrl;
  try { appUrl = new URL(raw['app-url'] ?? env.OPENSA_PROOF_URL ?? DEFAULT_APP_URL); } catch { throw new UsageError('--app-url is not a valid URL'); }
  if (!['http:', 'https:'].includes(appUrl.protocol)) throw new UsageError('--app-url must be http: or https:');
  const dialogPick = raw['dialog-pick'] ?? '0';
  const out = path.resolve(raw.out ?? path.join('/tmp/public-join-browser', raw.host + '_' + port + '_' + stamp()));
  return {
    host: raw.host, port, nick, duration, spawnTimeout, spawnAttempts, maxDialogs, dialogPick,
    bridge: bridgeUrl.href, bridgeTargetUrl: bridgeTargetUrl.href,
    appUrl: appUrl.href, out, headed: Boolean(raw.headed), netObserve: !raw['no-net-observe'],
    bridgePreflight: !raw['skip-bridge-preflight'], allowDrift: Boolean(raw['allow-drift']),
    dryRun: Boolean(raw['dry-run']), executable: env.OPENSA_BROWSER_EXECUTABLE || null,
  };
}

function planLines(config) {
  return [
    'PLAN (nothing launched, no network touched)',
    '  target          ' + config.host + ':' + config.port + '  nickname ' + config.nick,
    '  app             ' + config.appUrl + '  (fresh owned ' + (config.headed ? 'headed' : 'headless=new') + ' Chromium/Brave, fresh context, caffeinate)',
    '  bridge          ' + config.bridge + '  -> WS ' + config.bridgeTargetUrl,
    '  transport preflight: ' + (config.bridgePreflight ? 'yes (WS open+close only, no datagram)' : 'skipped'),
    '  evidence dir    ' + config.out,
    '  1 boot          open app, Run Extended SA, wait for read-only hooks, dismiss tip',
    '  2 connect       type address + nickname (real keys)' + (config.bridge === new URL(DEFAULT_BRIDGE).href ? '' : ', type bridge URL in Connection settings') + ', click Connect',
    '  3 class select  screenshot 01-connect; answer up to ' + config.maxDialogs + ' list/message dialogs by real click (list pick "' + config.dialogPick + '"); click SPAWN (<= ' + config.spawnAttempts + ' tries, >= 4 s apart; Enter key hold fallback if the button is absent)',
    '  4 spawn         screenshot 02-spawn; measurement window starts; give up after ' + config.spawnTimeout + ' s without spawn',
    '  5 measure       ' + config.duration + ' s: 1 Hz samples; screenshot 03-plus30s (30 s after spawn' + (config.duration <= 30 ? '; duration <= 30 so taken at half time' : '') + '), 04-end',
    '  6 teardown      click Disconnect (real), close browser, kill owned pids, remove profile, stop caffeinate, hash sources',
    '  files           proof.json samples.jsonl run-meta.json source-hashes-before.json source-hashes-after.json run.log *.png',
    '  net-in          ' + (config.netObserve ? 'Playwright WebSocket frame events (bridge leg, WebSocket transport only)' : 'not observed (--no-net-observe)'),
    '  acceptance      NONE: measurement only',
  ];
}

// ----------------------------------------------------------------------------- pure helpers

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
function stats(values) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return { count: 0, min: null, p50: null, p95: null, max: null, mean: null };
  const sorted = finite.slice().sort((a, b) => a - b);
  return { count: sorted.length, min: sorted[0], p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: sorted[sorted.length - 1], mean: sorted.reduce((a, b) => a + b, 0) / sorted.length };
}
function slopePerMinute(points) {
  const rows = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (rows.length < 3) return null;
  const mx = rows.reduce((a, p) => a + p.x, 0) / rows.length, my = rows.reduce((a, p) => a + p.y, 0) / rows.length;
  let num = 0, den = 0;
  for (const p of rows) { num += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; }
  return den === 0 ? null : (num / den) * 60;
}
const round = (v, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** digits) / 10 ** digits : v);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sourceHashes() {
  const files = [];
  const visit = (directory) => {
    const absolute = path.join(root, directory);
    if (!fs.existsSync(absolute)) return;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push(SELF, 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.filter((name) => fs.existsSync(path.join(root, name))).sort()
    .map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}

// ----------------------------------------------------------------------------- page-side code (stringified by Playwright)

/** addInitScript: passive meter only (rAF deltas, longtask observer, Worker message counters). */
function installMeter() {
  if (window.__publicJoinMeter) return;
  const m = (window.__publicJoinMeter = {
    frames: [], lastFrame: 0, framesTotal: 0, longTasks: [], longTaskObserver: false,
    workers: 0, workerMsgsTotal: 0, workerMsgs: {}, workerItems: {}, workerPosts: {},
    objects: new Set(), textdraws: new Set(), worldTypes: {}, subscribed: false, unsub: [],
  });
  const tick = (now) => {
    if (m.lastFrame) { if (m.frames.length < 20000) m.frames.push(now - m.lastFrame); m.framesTotal++; }
    m.lastFrame = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) m.longTasks.push(entry.duration); }).observe({ type: 'longtask', buffered: true });
    m.longTaskObserver = true;
  } catch { /* longtask unsupported */ }
  const NativeWorker = window.Worker;
  if (NativeWorker) {
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        m.workers++;
        const post = this.postMessage.bind(this);
        this.postMessage = (message, ...rest) => { const key = (message && message.type) || '?'; m.workerPosts[key] = (m.workerPosts[key] || 0) + 1; return post(message, ...rest); };
        this.addEventListener('message', ({ data }) => {
          m.workerMsgsTotal++;
          const key = data && data.type === 'event' ? 'event:' + data.name : (data && data.type) || '?';
          m.workerMsgs[key] = (m.workerMsgs[key] || 0) + 1;
          const payload = data && data.payload;
          if (Array.isArray(payload)) m.workerItems[key] = (m.workerItems[key] || 0) + payload.length;
        });
      }
    };
  }
}

/** Passive public subscriptions (the same ones the UI uses) for live object/textdraw sets. */
function subscribeLive() {
  const m = window.__publicJoinMeter;
  const mp = window.__opensaMp && window.__opensaMp.mp;
  if (!m || !mp || m.subscribed) return { subscribed: m ? m.subscribed : false };
  m.unsub.push(mp.onWorldEvent((event) => {
    m.worldTypes[event.type] = (m.worldTypes[event.type] || 0) + 1;
    if (event.type === 'objectCreate') m.objects.add(event.data.ObjectID);
    else if (event.type === 'objectDestroy') m.objects.delete(event.data.ObjectID);
  }));
  m.unsub.push(mp.onTextdraw((event) => {
    const key = (event.data.PlayerTextDraw ? 'p' : 'g') + ':' + event.data.TextDrawID;
    if (event.type === 'show') m.textdraws.add(key); else if (event.type === 'hide') m.textdraws.delete(key);
  }));
  m.subscribed = true;
  return { subscribed: true };
}

/** Light state read used by the progression loop (no meter drain). */
function readState() {
  const out = { hooks: false, errors: [] };
  const safe = (name, fn, fallback = null) => { try { return fn(); } catch (error) { out.errors.push(name + ': ' + String((error && error.message) || error)); return fallback; } };
  const api = window.__opensaMp;
  out.hooks = Boolean(api && api.mp && api.session);
  out.hidden = document.hidden;
  out.focused = document.hasFocus();
  if (!out.hooks) return out;
  const status = safe('session', () => api.session(), {});
  out.connection = status.connection; out.session = status.session; out.detail = status.detail; out.players = status.players;
  out.classInfo = safe('classInfo', () => { const c = api.classInfo(); return c ? { classId: c.classId, model: c.ModelID, team: c.TeamID, selectable: c.Selectable } : null; });
  out.selectingClass = safe('isSelectingClass', () => api.isSelectingClass());
  out.dialog = safe('dialog', () => {
    const d = api.mp.currentDialog();
    return d ? { id: d.ID, style: d.Style, title: String(d.Title).slice(0, 200), first: String(d.FirstButton).slice(0, 60), second: String(d.SecondButton).slice(0, 60), body: String(d.Body).slice(0, 800) } : null;
  });
  const err = document.querySelector('[data-testid="mp-connection-error"]');
  out.uiError = err ? err.textContent.slice(0, 300) : null;
  return out;
}

/** Full 1 Hz sample: drains the page meter, reads every available read-only hook. */
function pageSample() {
  const m = window.__publicJoinMeter;
  const out = { hookErrors: [] };
  const safe = (name, fn, fallback = null) => { try { return fn(); } catch (error) { out.hookErrors.push(name + ': ' + String((error && error.message) || error)); return fallback; } };
  out.now = performance.now();
  out.hidden = document.hidden;
  out.focused = document.hasFocus();
  if (m) {
    const frames = m.frames; m.frames = [];
    const longTasks = m.longTasks; m.longTasks = [];
    out.frames = frames.map((v) => Math.round(v * 10) / 10);
    out.framesTotal = m.framesTotal;
    out.longTaskDurations = longTasks.map((v) => Math.round(v));
    out.longTaskObserver = m.longTaskObserver;
    out.workerCum = { total: m.workerMsgsTotal, byKey: { ...m.workerMsgs }, items: { ...m.workerItems }, posts: { ...m.workerPosts }, workers: m.workers };
    out.liveObjects = m.objects.size;
    out.liveTextdraws = m.textdraws.size;
    out.liveGlobalTextdraws = [...m.textdraws].filter((k) => k[0] === 'g').length;
    out.worldTypes = { ...m.worldTypes };
  }
  out.heap = safe('heap', () => (performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit } : null));
  const api = window.__opensaMp;
  const mp = api && api.mp;
  if (!mp) return out;
  const status = safe('session', () => api.session(), {});
  out.connection = status.connection; out.session = status.session; out.detail = status.detail; out.statusPlayers = status.players;
  out.entities = {
    players: safe('playersOf', () => mp.playersOf().length),
    vehicles: safe('vehiclesOf', () => mp.vehiclesOf().size),
    actors: safe('actorsOf', () => mp.actorsOf().size),
    textLabels: safe('textLabelsOf', () => mp.textLabelsOf().size),
    gangZones: safe('gangZonesOf', () => mp.gangZonesOf().size),
    mapIcons: safe('mapIconsOf', () => mp.mapIconsOf().size),
    objects: out.liveObjects ?? null,
    textdraws: out.liveTextdraws ?? null,
  };
  out.streamed = safe('counters', () => ({ streamIn: api.counters.streamIn, streamOut: api.counters.streamOut, net: api.counters.streamIn - api.counters.streamOut }));
  out.local = safe('local', () => {
    const c = api.character();
    return { position: c.position.map((v) => Math.round(v * 100) / 100), grounded: c.grounded, health: api.vitals().health, armour: api.vitals().armour, id: mp.localPlayerId(), inputAvailable: api.inputAvailable() };
  });
  out.dialog = safe('dialog', () => { const d = mp.currentDialog(); return d ? { id: d.ID, style: d.Style, title: String(d.Title).slice(0, 80) } : null; });
  // 5.3 phase 1 WAN measurement (samp-web/docs/HISTORY.md#wan-gunplay-2026-10-28): per-remote sync cadence and
  // rendered-pose catch-up; additive, absent safely on trees without the recorder.
  out.wan = safe('wan', () => (typeof api.wan === 'function' ? api.wan() : null));
  // Rider (roadmap 5.4): the 9-byte pong fix means the server's ping lands in our own
  // scoreboard row (selfScores from RPC 155) — read it from either known place.
  out.ping = safe('ping', () => {
    const fromStatus = status && typeof status.ping === 'number' ? status.ping : null;
    if (fromStatus !== null) return fromStatus;
    const id = mp.localPlayerId();
    const self = (mp.playersOf().find((p) => p.id === id || p.playerId === id)) ?? null;

    return self && typeof self.ping === 'number' ? self.ping : null;
  });
  return out;
}

/** Heavy one-shot (checkpoints only): rendered object entity count; slow with hundreds of objects. */
function pageHeavy() {
  const started = performance.now();
  const out = { renderedObjects: null, renderedObjectsMs: null, gpu: null, hardwareConcurrency: navigator.hardwareConcurrency, devicePixelRatio: window.devicePixelRatio };
  try { out.renderedObjects = window.__opensaObjects.snapshot().length; out.renderedObjectsMs = Math.round(performance.now() - started); } catch (error) { out.renderedObjects = 'error: ' + String(error && error.message || error); }
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    out.gpu = gl ? { vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) } : null;
  } catch { /* no WebGL info */ }
  return out;
}

/** Dialog DOM geometry for real mouse clicks (DialogPanel inline styles: maxHeight 70%, minWidth 340px). */
function dialogGeometry() {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const panel = [...document.querySelectorAll('div')].find((d) => d.style.maxHeight === '70%' && d.style.minWidth === '340px');
  if (!panel) return null;
  const body = panel.children[1];
  const rows = [...(body ? body.children : [])].filter((el) => el.style.cursor === 'pointer')
    .map((el, index) => ({ index, text: el.textContent, rect: rect(el), selected: /0\.22/.test(getComputedStyle(el).backgroundColor) }));
  const buttons = [...panel.querySelectorAll('button')].map((el) => ({ text: el.textContent, rect: rect(el), disabled: el.disabled }));
  return { panel: rect(panel), body: body ? rect(body) : null, rows, buttons };
}

// ----------------------------------------------------------------------------- run

async function run(config) {
  const outDir = config.out;
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) throw new UsageError('--out ' + outDir + ' exists and is not empty (fail closed: refusing to mix evidence)');
  fs.mkdirSync(outDir, { recursive: true });
  const logStream = fs.createWriteStream(path.join(outDir, 'run.log'), { flags: 'a' });
  const log = (...parts) => { const line = '[' + new Date().toISOString() + '] ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '); console.log(line); logStream.write(line + '\n'); };

  const startedAt = new Date().toISOString();
  const result = {
    kind: 'public-join-browser-measurement', startedAt, scope: 'Single browser client joins one public server through the bridge; read-only sustained-play measurements. NO gameplay acceptance is claimed or assessable here.',
    acceptance: 'NOT ASSESSED (measurement only)', config: { ...config, out: outDir }, outcome: 'running', failure: null,
    timeline: [], transitions: [], dialogs: [], dialogAnswers: [], spawnAttempts: [], checkpoints: {}, screenshots: [],
    console: { counts: {}, entries: [] }, pageErrors: [], requestFailures: [], webSockets: [], notes: [], unobservable: [],
    sourceHashesBefore: null, sourceHashesAfter: null, hashDrift: null, teardown: null, summary: null,
  };
  result.unobservable.push('worker-thread JS heap and CPU (performance.memory is main thread only)', 'per-handler main-thread cost (only message counts, rAF deltas and long tasks)', 'server-side oracle (public server: no logs available)', 'native-client comparison');
  if (!config.netObserve) result.unobservable.push('net-in (disabled by --no-net-observe)');
  const save = (withSamples = false) => {
    const body = withSamples ? { ...result, samples } : result;
    fs.writeFileSync(path.join(outDir, 'proof.json'), JSON.stringify(body, null, 2));
  };
  const samples = [];
  const frameDeltas = []; // measured window raw deltas (memory only)
  const ctx = { phase: 'boot', stop: false, markNext: [], connectAt: null, spawnAt: null, measureEndAt: null, slipped: 0, prevWorker: null, prevNet: null, prevSampleAt: null, netBytes: 0, netFrames: 0, netOutBytes: 0, netOutFrames: 0 };
  const mark = (name) => ctx.markNext.push(name);
  const event = (type, extra = {}) => { const row = { t: Date.now(), at: new Date().toISOString(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, type, ...extra }; result.timeline.push(row); log('event', row); return row; };

  fs.writeFileSync(path.join(outDir, 'source-hashes-before.json'), JSON.stringify(result.sourceHashesBefore = sourceHashes(), null, 2));
  fs.writeFileSync(path.join(outDir, 'run-meta.json'), JSON.stringify({
    startedAt, node: process.version, platform: process.platform + ' ' + os.release() + ' ' + process.arch, cpus: os.cpus().length, cpuModel: os.cpus()[0] && os.cpus()[0].model,
    totalMemMB: Math.round(os.totalmem() / 1048576), loadavg: os.loadavg(), argv: process.argv.slice(2), config: { ...config, out: outDir }, script: SELF,
    scriptSha256: createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
  }, null, 2));
  save();

  // Hold the machine awake for the run (spawn-arming convention); always stopped in teardown.
  const caffeinate = spawn('caffeinate', ['-d', '-i', '-s'], { stdio: 'ignore' });
  caffeinate.on('error', (error) => result.notes.push('caffeinate unavailable: ' + error.message));
  result.caffeinatePid = caffeinate.pid ?? null;

  let owned = null, profile = null, browser = null, browserControl = null, page = null, deadlineTimer = null, sampler = null;
  let aborted = null;
  const onSignal = (signal) => { aborted = signal; ctx.stop = true; log('signal', signal, '-> graceful teardown'); };
  process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
  const hardKill = () => { try { if (owned && owned.exitCode === null && owned.signalCode === null) owned.kill('SIGKILL'); } catch { /* gone */ } try { if (caffeinate.exitCode === null) caffeinate.kill('SIGKILL'); } catch { /* gone */ } };
  process.on('exit', hardKill);
  const assertLive = () => { if (aborted) throw new RunError('aborted', 'aborted by ' + aborted); };

  try {
    // ---- transport preflight (WS open/close only; sends no datagram)
    if (config.bridgePreflight) await bridgePreflight(config, result, log);

    // ---- owned browser
    const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-public-join-'));
    const executable = config.executable || (fs.existsSync(brave) ? brave : chromium.executablePath());
    const launchArgs = [...(config.headed ? [] : ['--headless=new']), '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
      '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
    owned = spawn(executable, launchArgs, { stdio: 'ignore' });
    result.ownedBrowserPid = owned.pid; result.profile = profile; save();
    owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await sleep(50);
    if (!fs.existsSync(portFile)) throw new RunError('browser-launch', 'Owned browser did not expose a local CDP port (executable ' + executable + ')');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
    browserControl = await browser.newBrowserCDPSession();
    result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim();
    result.browserVersion = browser.version();
    const bootBudgetMs = 240000;
    const totalBudgetMs = bootBudgetMs + (config.spawnTimeout + config.duration + 240) * 1000;
    deadlineTimer = setTimeout(() => { result.deadlineExpired = true; aborted = aborted || 'deadline'; ctx.stop = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, totalBudgetMs);

    await browser.newContext(); // fresh context, like the other owned-browser verifiers
    const contexts = browser.contexts();
    const context = contexts[contexts.length - 1];
    await context.addInitScript(installMeter);
    page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });

    // ---- passive observers: console, errors, failed requests, websockets
    const bump = (key) => { result.console.counts[key] = (result.console.counts[key] || 0) + 1; };
    page.on('console', (message) => {
      const type = message.type();
      if (!['error', 'warning', 'assert'].includes(type)) return;
      bump(type);
      if (result.console.entries.length < 400) { const loc = message.location(); result.console.entries.push({ t: Date.now(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, type, text: message.text().slice(0, 600), url: loc && loc.url, line: loc && loc.lineNumber }); }
    });
    page.on('pageerror', (error) => { result.pageErrors.push({ t: Date.now(), message: error.message, stack: (error.stack || '').slice(0, 1500) }); log('pageerror', error.message); });
    page.on('requestfailed', (request) => { if (result.requestFailures.length < 100) result.requestFailures.push({ url: request.url().slice(0, 300), failure: request.failure() && request.failure().errorText }); });
    page.on('crash', () => { result.pageCrashed = true; event('page-crash'); });
    page.on('close', () => { if (!ctx.stop) result.pageClosedEarly = true; });
    if (config.netObserve) {
      page.on('websocket', (ws) => {
        const row = { url: ws.url(), openedAt: Date.now(), inFrames: 0, inBytes: 0, outFrames: 0, outBytes: 0, closedAt: null, error: null, relay: /[?&]target=/.test(ws.url()) };
        result.webSockets.push(row);
        const sizeOf = (payload) => (typeof payload === 'string' ? Buffer.byteLength(payload) : payload.length);
        ws.on('framereceived', ({ payload }) => { const n = sizeOf(payload); row.inFrames++; row.inBytes += n; if (row.relay) { ctx.netFrames++; ctx.netBytes += n; } });
        ws.on('framesent', ({ payload }) => { const n = sizeOf(payload); row.outFrames++; row.outBytes += n; if (row.relay) { ctx.netOutFrames++; ctx.netOutBytes += n; } });
        ws.on('close', () => { row.closedAt = Date.now(); event('websocket-close', { url: row.url }); });
        ws.on('socketerror', (error) => { row.error = String(error); event('websocket-error', { error: String(error) }); });
      });
    }

    // ---- real-input helpers (Playwright mouse/keyboard events only)
    const click = async (locator, what, timeout = 15000) => { await locator.click({ timeout }); log('click', what); };
    const typeInto = async (locator, text, what) => {
      await locator.click({ timeout: 15000 });
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type(text, { delay: 25 });
      const value = await locator.inputValue();
      if (value !== text) throw new RunError('input', what + ' value mismatch after typing: "' + value + '" != "' + text + '"');
      log('typed', what, text);
    };
    const holdKey = async (code, ms = 150) => { await page.evaluate(() => { if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur(); }); await page.keyboard.down(code); await sleep(ms); await page.keyboard.up(code); };
    const shot = async (name) => {
      mark('screenshot:' + name);
      const file = name + '.png';
      await page.screenshot({ path: path.join(outDir, file), style: '.sa-capture{visibility:hidden!important}' });
      result.screenshots.push({ file, at: new Date().toISOString(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? Date.now() - ctx.spawnAt : null });
      save();
    };
    const state = () => page.evaluate(readState);

    // ---- boot
    event('boot-start', { appUrl: config.appUrl });
    await page.goto(config.appUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await click(page.getByRole('button', { name: 'Run Extended SA [local only]' }), 'Run Extended SA', 60000);
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    await okay.waitFor({ timeout: 4000 }).then(() => click(okay, 'OK')).catch(() => {});
    await page.waitForFunction(() => Boolean(window.__opensaMp && window.__opensaMp.mp && window.__opensaMp.session && window.__opensaMarkers && window.__opensaMarkers.camera), null, { timeout: bootBudgetMs, polling: 250 }).catch((error) => { throw new RunError('boot-timeout', 'App hooks not ready within ' + bootBudgetMs / 1000 + ' s (is app :5173 / assets :3001 up, and has the game been imported?): ' + error.message); });
    const dismiss = page.locator('button[aria-label="Dismiss"]');
    if (await dismiss.isVisible().catch(() => false)) await click(dismiss, 'Dismiss tip');
    result.subscription = await page.evaluate(subscribeLive);
    result.pageFacts = await page.evaluate(pageHeavy).then((h) => ({ gpu: h.gpu, hardwareConcurrency: h.hardwareConcurrency, devicePixelRatio: h.devicePixelRatio })).catch(() => null);
    result.userAgent = await page.evaluate(() => navigator.userAgent);
    event('boot-ready');
    assertLive();

    // ---- connect form (real typing)
    const addressInput = page.getByLabel('Server address', { exact: true });
    await typeInto(addressInput, config.host + ':' + config.port, 'Server address');
    await typeInto(page.getByLabel('Nickname', { exact: true }), config.nick, 'Nickname');
    if (config.bridge !== new URL(DEFAULT_BRIDGE).href) {
      const toggle = page.locator('[data-testid="mp-connection-settings"]');
      await click(toggle, 'Connection settings');
      await typeInto(page.locator('[data-testid="mp-bridge-url"]'), config.bridge, 'Bridge URL');
    }
    result.formValues = await page.evaluate(() => ({ address: document.querySelector('input[aria-label="Server address"]')?.value, nickname: document.querySelector('input[aria-label="Nickname"]')?.value, bridge: document.querySelector('[data-testid="mp-bridge-url"]')?.value ?? null, transport: document.querySelector('[data-testid="mp-transport"]')?.value ?? 'websocket (default, settings closed)' }));
    if (result.formValues.transport === 'webrtc') throw new RunError('config', 'Transport is WebRTC; this script measures the WebSocket path');
    save();

    // ---- start sampling and connect
    ctx.connectAt = Date.now();
    ctx.phase = 'connect';
    sampler = startSampler();
    await click(page.getByRole('button', { name: 'Connect', exact: true }), 'Connect');
    event('connect-clicked', { target: config.host + ':' + config.port });

    // ---- progression: connecting -> class select -> spawned (observed only; answers by real input)
    let last = '', connectShot = false, dialogsAnswered = 0, lastSpawnAt = 0, classSeenAt = 0, closedSince = null, dialogKey = null;
    const noteState = (s, phase) => {
      const key = [s.connection, s.session, s.detail].join('|');
      if (key !== last) { last = key; result.transitions.push({ t: Date.now(), tConnectMs: Date.now() - ctx.connectAt, connection: s.connection, session: s.session, detail: s.detail, players: s.players }); event('state', { connection: s.connection, session: s.session, detail: s.detail }); }
      // A dialog is "new" when it appears after none was visible, or its id/title changes (re-sent identical dialogs count once per visible period).
      const k = s.dialog ? s.dialog.id + '|' + s.dialog.title : null;
      const isNew = k !== null && k !== dialogKey;
      dialogKey = k;
      if (isNew) { result.dialogs.push({ ...s.dialog, tConnectMs: Date.now() - ctx.connectAt, phase }); event('dialog-shown', { id: s.dialog.id, style: s.dialog.style, title: s.dialog.title }); }
      return isNew;
    };
    const spawnDeadline = ctx.connectAt + config.spawnTimeout * 1000;
    for (;;) {
      assertLive();
      const s = await state();
      const newDialog = noteState(s, ctx.phase);
      if (s.session === 'spawned') break;
      if (s.connection === 'closed') { closedSince = closedSince || Date.now(); if (Date.now() - closedSince > 12000) throw new RunError('connection-closed', 'Connection closed before spawn: ' + (s.detail || 'no detail') + (s.uiError ? ' | UI: ' + s.uiError : '')); } else closedSince = null;
      if (s.session === 'denied') throw new RunError('denied', 'Server denied the session: ' + s.detail);
      if (Date.now() > spawnDeadline) throw new RunError('spawn-timeout', 'No spawn within ' + config.spawnTimeout + ' s after Connect (last session=' + s.session + ', dialog=' + (s.dialog ? '"' + s.dialog.title + '" style ' + s.dialog.style : 'none') + ', spawn attempts=' + result.spawnAttempts.length + ', dialogs answered=' + dialogsAnswered + ')');
      if (s.connection === 'online' && s.dialog) {
        if (newDialog && dialogsAnswered < config.maxDialogs && await answerDialog(s.dialog, 'pre-spawn')) dialogsAnswered++;
      } else if (s.connection === 'online' && s.session === 'classSelection' && s.classInfo) {
        ctx.phase = 'class-select';
        if (!classSeenAt) classSeenAt = Date.now();
        if (!connectShot && Date.now() - classSeenAt > 1200) { connectShot = true; await shot('01-connect'); }
        const due = Date.now() - classSeenAt > 1500 && Date.now() - lastSpawnAt >= 4000;
        if (due && result.spawnAttempts.length < config.spawnAttempts) await spawnClick(s);
      }
      await sleep(250);
    }
    // ---- spawned: measurement window
    ctx.spawnAt = Date.now();
    ctx.phase = 'measure'; mark('phase-boundary');
    ctx.measureEndAt = ctx.spawnAt + config.duration * 1000;
    event('spawned', { spawnLatencyMs: ctx.spawnAt - ctx.connectAt, measureForS: config.duration });
    if (!connectShot) { /* spawn happened without a visible class screen (server forced) */ result.notes.push('01-connect screenshot not taken: class selection was never visible (server-forced spawn or very fast spawn)'); }
    await sleep(1500);
    await checkpoint('02-spawn');
    const plusAt = ctx.spawnAt + (config.duration > 30 ? 30000 : Math.floor(config.duration / 2) * 1000);
    let plusDone = false, offline = 0;
    while (Date.now() < ctx.measureEndAt) {
      if (aborted) break;
      const s = await state();
      const newDialog = noteState(s, 'measure');
      if (s.dialog && newDialog && dialogsAnswered < config.maxDialogs) { if (await answerDialog(s.dialog, 'measure')) dialogsAnswered++; }
      if (s.connection !== 'online') { offline++; if (offline >= 4) { result.endedEarly = { reason: 'connection left online', connection: s.connection, session: s.session, detail: s.detail, afterMs: Date.now() - ctx.spawnAt }; event('measurement-ended-early', result.endedEarly); break; } } else offline = 0;
      if (!plusDone && Date.now() >= plusAt) { plusDone = true; await checkpoint('03-plus30s'); }
      await sleep(250);
    }
    ctx.phase = 'after'; mark('phase-boundary');
    if (!result.endedEarly && !aborted) await checkpoint('04-end');
    else if (!aborted) { await shot('04-end').catch(() => {}); }
    if (aborted) throw new RunError('aborted', 'aborted by ' + aborted);
    result.outcome = result.endedEarly ? 'disconnected-during-measurement' : 'measured';

    // ----- helpers below are function declarations (hoisted within this try block)
    async function checkpoint(name) {
      mark('checkpoint:' + name);
      const heavy = await page.evaluate(pageHeavy).catch((error) => ({ error: String(error) }));
      const s = await state().catch(() => null);
      await shot(name);
      result.checkpoints[name] = { at: new Date().toISOString(), tSpawnMs: Date.now() - ctx.spawnAt, state: s, ...heavy };
      save();
    }
    async function spawnClick(s) {
      lastSpawnAt = Date.now();
      const attempt = { n: result.spawnAttempts.length + 1, at: new Date().toISOString(), tConnectMs: Date.now() - ctx.connectAt, classId: s.classInfo && s.classInfo.classId, selectable: s.classInfo && s.classInfo.selectable, method: null, error: null };
      result.spawnAttempts.push(attempt);
      const button = page.getByRole('button', { name: 'SPAWN', exact: true });
      try {
        if (await button.isVisible() && await button.isEnabled()) { await button.click({ timeout: 5000 }); attempt.method = 'mouse click SPAWN'; }
        else { await holdKey('Enter', 150); attempt.method = 'Enter key hold 150 ms (SPAWN button not clickable)'; }
      } catch (error) { attempt.error = String(error && error.message || error).slice(0, 300); }
      event('spawn-attempt', attempt); save();
    }
    async function answerDialog(dialog, phase) {
      const answer = { at: new Date().toISOString(), tConnectMs: Date.now() - ctx.connectAt, phase, id: dialog.id, style: dialog.style, title: dialog.title, action: null, row: null, result: null };
      result.dialogAnswers.push(answer);
      try {
        const isList = [2, 4, 5].includes(dialog.style);
        const isMsg = dialog.style === 0;
        if (!isList && !isMsg) { answer.action = 'left unanswered (input/password dialog: never typed automatically)'; answer.result = 'skipped'; return false; }
        mark('dialog-answer');
        await shot('dialog-' + (result.dialogAnswers.length));
        let geo = await page.evaluate(dialogGeometry);
        if (!geo) { answer.result = 'dialog DOM not found'; return false; }
        if (isList) {
          const pick = config.dialogPick;
          const wanted = /^\d+$/.test(pick) ? Number(pick) : geo.rows.findIndex((r) => r.text.toLowerCase().includes(pick.toLowerCase()));
          if (wanted < 0 || wanted >= geo.rows.length) { answer.result = 'row "' + pick + '" not found among ' + geo.rows.length + ' rows'; throw new RunError('dialog', answer.result); }
          for (let step = 0; step < 40; step++) { // real wheel scroll until the row is inside the body box
            const row = geo.rows[wanted], body = geo.body;
            if (row.rect.y >= body.y && row.rect.y + row.rect.height <= body.y + body.height) break;
            await page.mouse.move(body.cx, body.cy); await page.mouse.wheel(0, row.rect.y < body.y ? -120 : 120); await sleep(80);
            geo = await page.evaluate(dialogGeometry); if (!geo) throw new RunError('dialog', 'dialog vanished while scrolling');
          }
          const row = geo.rows[wanted];
          await page.mouse.click(Math.min(row.rect.cx, geo.body.x + geo.body.width / 2), row.rect.cy);
          await sleep(150);
          geo = await page.evaluate(dialogGeometry);
          answer.row = { index: wanted, text: row.text.slice(0, 120), selectedAfterClick: Boolean(geo && geo.rows[wanted] && geo.rows[wanted].selected) };
          if (!answer.row.selectedAfterClick) throw new RunError('dialog', 'row click did not select row ' + wanted);
          answer.action = 'real click list row ' + wanted + ' then first button';
        } else answer.action = 'real click first button of message dialog';
        const first = geo.buttons[0];
        if (!first || first.disabled) throw new RunError('dialog', 'dialog first button missing/disabled');
        await page.mouse.click(first.rect.cx, first.rect.cy);
        answer.button = first.text.slice(0, 60);
        const closedBy = Date.now() + 5000; let after = null;
        while (Date.now() < closedBy) { after = await state(); if (!after.dialog || after.dialog.id !== dialog.id) break; await sleep(150); }
        answer.result = after && (!after.dialog || after.dialog.id !== dialog.id) ? 'dialog closed/replaced' : 'dialog still open after 5 s';
        event('dialog-answered', answer); save();
        return true;
      } catch (error) { answer.error = String(error && error.message || error); log('dialog error', answer.error); throw error; }
    }

    function startSampler() {
      return (async () => {
        let next = Date.now() + 1000;
        while (!ctx.stop) {
          const delay = next - Date.now();
          if (delay > 0) await sleep(delay);
          if (ctx.stop) break;
          try { await sampleOnce(); } catch (error) { result.samplerError = String(error && error.message || error); log('sampler stopped', result.samplerError); break; }
          next += 1000;
          if (next < Date.now()) { ctx.slipped++; next = Date.now() + 1000; }
        }
      })();
    }
    async function sampleOnce() {
      const t = Date.now();
      const raw = await page.evaluate(pageSample);
      const dtS = ctx.prevSampleAt ? (t - ctx.prevSampleAt) / 1000 : null;
      const rate = (now, prev) => (dtS && prev !== null && prev !== undefined ? round((now - prev) / dtS, 1) : null);
      const wc = raw.workerCum;
      const prevW = ctx.prevWorker;
      const row = {
        t, at: new Date(t).toISOString(), tConnectMs: ctx.connectAt ? t - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? t - ctx.spawnAt : null, phase: ctx.phase, marks: ctx.markNext.splice(0), dtS: round(dtS, 3),
        connection: raw.connection, session: raw.session, detail: raw.detail, hidden: raw.hidden, focused: raw.focused,
        frames: raw.frames ? { count: raw.frames.length, fps: dtS ? round(raw.frames.length / dtS, 1) : null, ...(() => { const s = stats(raw.frames); return { p50: s.p50, p95: s.p95, p99: s.p99, max: s.max, over33: raw.frames.filter((v) => v > 33.4).length, over50: raw.frames.filter((v) => v > 50).length, over100: raw.frames.filter((v) => v > 100).length }; })() } : null,
        longTasks: raw.longTaskDurations ? { count: raw.longTaskDurations.length, totalMs: raw.longTaskDurations.reduce((a, b) => a + b, 0), maxMs: raw.longTaskDurations.reduce((a, b) => Math.max(a, b), 0) } : null,
        heapMB: raw.heap ? { used: round(raw.heap.used / 1048576, 1), total: round(raw.heap.total / 1048576, 1) } : null,
        entities: raw.entities, streamed: raw.streamed, local: raw.local, dialog: raw.dialog, hookErrors: raw.hookErrors.length ? raw.hookErrors : undefined,
        wan: raw.wan ?? undefined, ping: raw.ping ?? undefined,
        workerMsgsPerS: wc && prevW ? rate(wc.total, prevW.total) : null,
        workerMsgsByKeyPerS: wc && prevW && dtS ? Object.fromEntries(Object.entries(wc.byKey).map(([k, v]) => [k, round((v - (prevW.byKey[k] || 0)) / dtS, 1)]).filter(([, v]) => v > 0)) : null,
        workerItemsPerS: wc && prevW && dtS ? Object.fromEntries(Object.entries(wc.items).map(([k, v]) => [k, round((v - (prevW.items[k] || 0)) / dtS, 1)]).filter(([, v]) => v > 0)) : null,
        netIn: config.netObserve ? { frames: ctx.netFrames, bytes: ctx.netBytes, framesPerS: ctx.prevNet ? rate(ctx.netFrames, ctx.prevNet.frames) : null, bytesPerS: ctx.prevNet ? rate(ctx.netBytes, ctx.prevNet.bytes) : null, outBytesPerS: ctx.prevNet ? rate(ctx.netOutBytes, ctx.prevNet.outBytes) : null } : null,
      };
      ctx.prevWorker = wc; ctx.prevSampleAt = t; ctx.prevNet = { frames: ctx.netFrames, bytes: ctx.netBytes, outBytes: ctx.netOutBytes };
      if (ctx.phase === 'measure' && raw.frames && !row.marks.length) for (const v of raw.frames) frameDeltas.push(v);
      row.workerCumulative = wc ? { total: wc.total, workers: wc.workers } : null;
      samples.push(row);
      fs.appendFileSync(path.join(outDir, 'samples.jsonl'), JSON.stringify(row) + '\n');
      return row;
    }
  } catch (error) {
    // Everything above this line can throw; evidence is captured before teardown (fail closed, still tear down).
    result.outcome = error instanceof RunError ? error.outcome : 'error';
    result.failure = String(error && error.stack || error);
    log('FAILED', result.outcome, error && error.message);
    try { if (page && !page.isClosed()) { result.failureState = await page.evaluate(readState).catch(() => null); await page.screenshot({ path: path.join(outDir, 'failure.png') }).then(() => result.screenshots.push({ file: 'failure.png', at: new Date().toISOString() })).catch(() => {}); } } catch { /* page already gone */ }
  } finally {
    ctx.stop = true;
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (sampler) await sampler.catch(() => {});
    const td = { startedAt: new Date().toISOString(), disconnectClicked: false, disconnectedCleanly: null };
    try {
      if (page && !page.isClosed()) {
        for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'Enter', 'Space']) await page.keyboard.up(code).catch(() => {});
        const s = await page.evaluate(readState).catch(() => null);
        if (s && s.connection && s.connection !== 'closed') {
          const button = page.getByRole('button', { name: /^(Disconnect|Cancel( retry)?)$/ });
          if (await button.isVisible().catch(() => false)) { await button.click({ timeout: 5000 }).then(() => { td.disconnectClicked = true; }).catch(() => {}); }
          for (let i = 0; i < 40; i++) { const after = await page.evaluate(readState).catch(() => null); if (after && after.connection === 'closed') { td.disconnectedCleanly = true; break; } await sleep(250); }
          if (td.disconnectedCleanly === null) td.disconnectedCleanly = false;
        }
      }
    } catch (error) { td.error = String(error && error.message || error); }
    try { if (browserControl) await browserControl.send('Browser.close').catch(() => {}); } catch { /* closing */ }
    if (browser) await browser.close().catch(() => {});
    if (owned) {
      const exited = () => owned.exitCode !== null || owned.signalCode !== null;
      for (let i = 0; i < 40 && !exited(); i++) await sleep(50);
      if (!exited()) owned.kill('SIGTERM');
      for (let i = 0; i < 40 && !exited(); i++) await sleep(50);
      if (!exited()) owned.kill('SIGKILL');
      for (let i = 0; i < 40 && !exited(); i++) await sleep(50);
      td.ownedPid = owned.pid; td.ownedExited = exited(); td.exitCode = owned.exitCode; td.signalCode = owned.signalCode;
    }
    if (profile) { // helper processes that outlived the main browser, matched ONLY by our unique profile path
      try { const pids = execFileSync('pgrep', ['-f', profile], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((pid) => pid !== process.pid); td.leftoverPids = pids; for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } } catch { td.leftoverPids = []; }
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      td.profileRemoved = !fs.existsSync(profile);
    }
    if (caffeinate.exitCode === null && caffeinate.signalCode === null) caffeinate.kill('SIGTERM');
    await sleep(100);
    td.caffeinateStopped = caffeinate.exitCode !== null || caffeinate.signalCode !== null || caffeinate.killed;
    td.finishedAt = new Date().toISOString();
    result.teardown = td;
    process.removeListener('exit', hardKill); process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
    result.finishedAt = new Date().toISOString();
    result.sourceHashesAfter = sourceHashes();
    fs.writeFileSync(path.join(outDir, 'source-hashes-after.json'), JSON.stringify(result.sourceHashesAfter, null, 2));
    result.hashDrift = Object.keys({ ...result.sourceHashesBefore, ...result.sourceHashesAfter }).filter((name) => result.sourceHashesBefore[name] !== result.sourceHashesAfter[name]);
    result.samplesFile = 'samples.jsonl';
    result.summary = summarize(samples, frameDeltas, result, ctx);
    save(true);
    logStream.end();
  }

  const drift = result.hashDrift.length > 0;
  const teardownOk = !result.teardown || (result.teardown.ownedExited !== false && result.teardown.profileRemoved !== false);
  console.log('RESULT ' + JSON.stringify({ outcome: result.outcome, measuredSeconds: result.summary && result.summary.measure ? result.summary.measure.samples : 0, sourceDrift: result.hashDrift.length, teardownOk, outDir }));
  if (!teardownOk) return EXIT.FAILED;
  if (result.outcome !== 'measured') return EXIT.FAILED;
  if (drift && !config.allowDrift) { console.error('Source drift during the run (' + result.hashDrift.length + ' files, first: ' + result.hashDrift.slice(0, 3).join(', ') + '); measurements apply to unknown bytes. Re-run, or pass --allow-drift to accept.'); return EXIT.DRIFT; }
  return EXIT.OK;
}

function summarize(samples, frameDeltas, result, ctx) {
  const measure = samples.filter((s) => s.phase === 'measure' && !s.marks.length);
  const measureAll = samples.filter((s) => s.phase === 'measure');
  const pick = (rows, fn) => rows.map(fn).filter((v) => typeof v === 'number');
  const heapPoints = measureAll.filter((s) => s.heapMB).map((s) => ({ x: s.tSpawnMs / 1000, y: s.heapMB.used }));
  const entityMax = {};
  for (const s of measureAll) if (s.entities) for (const [k, v] of Object.entries(s.entities)) if (typeof v === 'number') entityMax[k] = Math.max(entityMax[k] ?? 0, v);
  const lastWith = [...measureAll].reverse().find((s) => s.entities);
  const sorted = frameDeltas.slice().sort((a, b) => a - b);
  const keyTotals = {};
  for (const s of measure) if (s.workerMsgsByKeyPerS) for (const [k, v] of Object.entries(s.workerMsgsByKeyPerS)) (keyTotals[k] = keyTotals[k] || []).push(v);
  const connectionsOnline = measureAll.filter((s) => s.connection === 'online').length;
  return {
    note: 'Measurement window = samples with phase "measure". "unmarked" excludes seconds containing screenshots/dialog answers/checkpoints and the phase-boundary second; frame percentiles are over raw rAF deltas of unmarked seconds.',
    connectToSpawnMs: ctx.spawnAt && ctx.connectAt ? ctx.spawnAt - ctx.connectAt : null,
    measure: { samples: measureAll.length, unmarkedSamples: measure.length, onlineSamples: connectionsOnline, slippedTicks: ctx.slipped, requestedSeconds: result.config.duration, hiddenSamples: measureAll.filter((s) => s.hidden).length, unfocusedSamples: measureAll.filter((s) => s.focused === false).length },
    frameMs: { count: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: sorted.length ? sorted[sorted.length - 1] : null, over33ms: sorted.filter((v) => v > 33.4).length, over50ms: sorted.filter((v) => v > 50).length, over100ms: sorted.filter((v) => v > 100).length, perSecondP95: stats(pick(measure, (s) => s.frames && s.frames.p95)), perSecondFps: stats(pick(measure, (s) => s.frames && s.frames.fps)), worstSecondMaxMs: Math.max(0, ...pick(measure, (s) => s.frames && s.frames.max)) },
    longTasks: { count: pick(measureAll, (s) => s.longTasks && s.longTasks.count).reduce((a, b) => a + b, 0), totalMs: pick(measureAll, (s) => s.longTasks && s.longTasks.totalMs).reduce((a, b) => a + b, 0), maxMs: Math.max(0, ...pick(measureAll, (s) => s.longTasks && s.longTasks.maxMs)) },
    heapMB: { first: heapPoints[0] ? heapPoints[0].y : null, last: heapPoints.length ? heapPoints[heapPoints.length - 1].y : null, min: heapPoints.length ? Math.min(...heapPoints.map((p) => p.y)) : null, max: heapPoints.length ? Math.max(...heapPoints.map((p) => p.y)) : null, slopeMBPerMin: round(slopePerMinute(heapPoints), 2), caveat: 'main-thread usedJSHeapSize only; GC sawtooth makes first/last and slope noisy' },
    entitiesMax: entityMax, entitiesLast: lastWith ? lastWith.entities : null,
    workerMsgsPerS: stats(pick(measure, (s) => s.workerMsgsPerS)),
    workerMsgsByKeyPerS: Object.fromEntries(Object.entries(keyTotals).map(([k, v]) => [k, { mean: round(v.reduce((a, b) => a + b, 0) / Math.max(1, measure.length), 1), max: Math.max(...v) }]).sort((a, b) => b[1].mean - a[1].mean).slice(0, 12)),
    netIn: { observed: result.config.netObserve, framesPerS: stats(pick(measure, (s) => s.netIn && s.netIn.framesPerS)), bytesPerS: stats(pick(measure, (s) => s.netIn && s.netIn.bytesPerS)), outBytesPerS: stats(pick(measure, (s) => s.netIn && s.netIn.outBytesPerS)), totalInBytes: ctx.netBytes, totalInFrames: ctx.netFrames, caveat: 'bridge-leg WebSocket binary frames (= UDP datagram payloads), WebSocket transport only; Playwright CDP network events add a little overhead' },
    sessionStatesSeenDuringMeasure: [...new Set(measureAll.map((s) => s.session))],
    consoleCounts: result.console.counts, pageErrors: result.pageErrors.length, requestFailures: result.requestFailures.length,
  };
}

async function bridgePreflight(config, result, log) {
  const WebSocket = require(path.join(root, 'samp-web/node_modules/ws'));
  const row = { url: config.bridgeTargetUrl, outcome: null, code: null, message: null };
  result.bridgePreflight = row;
  await new Promise((resolve) => {
    const ws = new WebSocket(config.bridgeTargetUrl);
    let done = false;
    const finish = (outcome, extra = {}) => { if (done) return; done = true; Object.assign(row, { outcome }, extra); try { ws.close(1000); } catch { /* closed */ } resolve(); };
    const timer = setTimeout(() => finish('allowed-or-silent', { message: 'no rejection within 1500 ms (bridge accepted the target; no datagram was sent)' }), 1500);
    ws.on('message', (data, isBinary) => { if (!isBinary) { try { const m = JSON.parse(String(data)); if (m.bridge === 'error') { clearTimeout(timer); finish('rejected', { code: m.code, message: m.message }); } } catch { /* ignore */ } } });
    ws.on('close', (code) => { clearTimeout(timer); finish(code === 1000 ? 'closed' : 'rejected', { code }); });
    ws.on('error', (error) => { clearTimeout(timer); finish('unreachable', { message: String(error && error.message || error) }); });
  });
  log('bridge preflight', row);
  if (row.outcome === 'unreachable') throw new RunError('bridge-unreachable', 'Bridge ' + config.bridge + ' unreachable: ' + row.message + ' (check or start the configured transport)');
  if (row.outcome === 'rejected') throw new RunError('bridge-rejected', 'Bridge rejected target ' + config.host + ':' + config.port + ' (close ' + row.code + (row.message ? ': ' + row.message : '') + '). Check the configured transport');
}

// ----------------------------------------------------------------------------- entry

async function main() {
  let raw;
  try { raw = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); return EXIT.USAGE; }
  if (raw.help) { console.log(HELP); return EXIT.OK; }
  let config;
  try { config = buildConfig(raw); } catch (error) { if (error instanceof UsageError) { console.error('Argument error: ' + error.message + '\n(use --help)'); return EXIT.USAGE; } throw error; }
  if (config.dryRun) { console.log(planLines(config).join('\n')); return EXIT.OK; }
  try { return await run(config); } catch (error) {
    if (error instanceof UsageError) { console.error('Refused: ' + error.message); return EXIT.USAGE; }
    console.error('FAILED:', error && error.stack || error); return EXIT.FAILED;
  }
}

module.exports = { parseArgs, buildConfig, percentile, stats, slopePerMinute, planLines, summarize };
if (require.main === module) main().then((code) => { process.exitCode = code; });
