/** Public-server browser verification harness. Uses real browser input and records evidence.
 * Browser SA-MP connections use a WebSocket-to-UDP transport; --bridge selects it,
 * defaulting to the ordinary local service. No public-server policy gates are applied.
 * Use --dry-run to inspect the plan without launching or connecting.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const P = require('./verify-public-run-predicates.cjs');
const isCanonicalIpv4 = (host) => typeof host === 'string' && /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host) && host.split('.').every((octet) => Number(octet) <= 255);
const PG = require('./verify-public-run-page.cjs');

const SELF = 'samp-web/scripts/verify-public-run-browser.cjs';
const OWN_FILES = [SELF, 'samp-web/scripts/verify-public-run-predicates.cjs', 'samp-web/scripts/verify-public-run-page.cjs'];
const root = path.resolve(__dirname, '../..');
const DEFAULT_APP_URL = 'http://localhost:5173';
const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:8765';
const NICK_RE = /^[\w[\]$=().@]+$/;
const EXIT = { OK: 0, FAILED: 1, USAGE: 2, DRIFT: 3 };
const SCENARIOS = ['dialogs', 'scoreboard', 'weapons', 'skins', 'teles', 'sustain'];

const HELP = `Usage: node scripts/verify-public-run-browser.cjs --host <ipv4> --port <1-65535> [options]

Required
  --host <ipv4>            IPv4 literal (the client UI rejects hostnames)
  --port <n>               server UDP port
Options
  --bridge <ws-url>        WebSocket transport endpoint (default ws://127.0.0.1:8765); ws/wss with path and query supported
  --nick <name>            3-24 chars (default measure + 5 digits)
  --out <dir>              evidence dir, must be absent or empty (default /tmp/public-run/<host>_<port>_<UTC stamp>)
  --scenarios <list>       comma list of ${SCENARIOS.join(',')} (default all, in that order). Spawn observation always runs.
  --spawn-watch-s <n>      no-input observation after spawn, 10..300 (default 30)
  --camera-threshold-m <n> camera-to-player distance flag threshold (default 200)
  --camera-grace-s <n>     flag only when above the threshold for MORE than this many seconds (default 2)
  --camera-log-interval <n> seconds between camera status lines in run.log (default 5)
  --tab-hold-s <n>         scoreboard Tab hold length, 6..60 (default 14; the server caches the list ~2 s, rate-limits 3 s)
  --weapon-taps <n>        E taps then the same number of Q taps, 3..12 (default 5 + 5)
  --teles-path <a,b>       /teles rows to pick, one per dialog level: a text substring or #<row index> (default RevolutionX "Airports,Los Santos Airport", Stunt Earth "#2")
  --teles-command <cmd>    chat command that opens the teleport menu (default /teles)
  --skins-next-label <re>  regex for the /skins "next page" label (default ^\\s*(next|>>|>)\\s*$)
  --sustain-minutes <n>    sustained sampling, 1..60 (default 10; the acceptance run needs >= 10)
  --sustain-activity       optional (default OFF): light REAL input during sustain, a 150 ms W or S tap and a small mouse move every --sustain-activity-s, so a future run can tell an idle-account kick from a network cut
  --sustain-activity-s <n> seconds between activity actions, 5..300 (default 20)
  --sustain-nudge-s <n>    optional: a small REAL mouse move every n seconds during sustain (0 = off, default)
  --allow-registration     explicitly allow handling supported registration dialogs
  --max-dialogs <n>        answer at most n list/message dialogs with real clicks, 0..20 (default 4); --no-dialog = 0
  --dialog-pick <v>        pre-spawn list dialogs: row index (default 0) or row text substring
  --spawn-timeout <s>      give up if not spawned this long after Connect (default 90)
  --spawn-attempts <n>     max SPAWN clicks while in class selection (default 4)
  --textdraw-click <text>  during class selection, real-click ONCE the first selectable textdraw whose text contains <text> (1-64 chars, case-insensitive; the Valrise "SPAWN CHARACTER" flow, whose server ignores the SPAWN button). Env fallback: TEXTDRAW_CLICK
  --app-url <url>          app URL (http or https) (default ${DEFAULT_APP_URL}; env OPENSA_PROOF_URL)
  --password-file <path>   read the account password from a file instead of the environment
  --headed                 visible browser window (default headless=new)
  --no-net-observe         no Playwright WebSocket frame events
  --no-worker-probe        do not attach to the worker to read RakNetClient.receiveStats() (see README)
  --allow-drift            source hash drift is reported but the exit code is unchanged
  --dry-run                print the plan; no browser, network, or output files
  --preflight-only         check the specified transport endpoint (WS open+close, no datagram); no browser; exit 0/2
  --help                   this text
Env: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, PUBLIC_RUN_PASSWORD (account password, redacted in logs, NOT passed to the browser or caffeinate; it stays visible in this node process's own environment, so prefer --password-file).
Exit codes: 0 completed, 1 failed closed (evidence still written), 2 usage/refusal, 3 source drift.`;

/** Decode a PNG with the repo's own pngjs (opensa-main/node_modules); null when it is not installed or the file is unreadable. */
function readPng(file) {
  try {
    const { PNG } = require(path.join(root, 'opensa-main/node_modules/pngjs'));
    const png = PNG.sync.read(fs.readFileSync(file));
    return { width: png.width, height: png.height, data: png.data };
  } catch { return null; }
}

class UsageError extends Error {}
class RunError extends Error {
  constructor(outcome, message) { super(message); this.outcome = outcome; }
}

// ----------------------------------------------------------------------------- arguments

function parseArgs(argv) {
  const flags = new Set(['help', 'dry-run', 'preflight-only', 'headed', 'no-net-observe', 'no-worker-probe', 'allow-drift', 'no-dialog', 'sustain-activity', 'allow-registration']);
  const valued = new Set(['host', 'port', 'nick', 'out', 'bridge', 'app-url', 'password-file', 'scenarios', 'spawn-watch-s', 'camera-threshold-m', 'camera-grace-s', 'camera-log-interval', 'tab-hold-s', 'weapon-taps', 'teles-path', 'teles-command', 'skins-next-label', 'sustain-minutes', 'sustain-nudge-s', 'sustain-activity-s', 'max-dialogs', 'dialog-pick', 'spawn-timeout', 'spawn-attempts', 'textdraw-click']);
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
const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function buildConfig(raw, env = process.env) {
  if (raw.host === undefined) throw new UsageError('--host is required');
  if (raw.port === undefined) throw new UsageError('--port is required');
  if (!isCanonicalIpv4(raw.host)) throw new UsageError('--host must be a canonical dotted IPv4 literal without leading zeros (the browser client rejects hostnames)');
  const port = intIn('port', raw.port, 1, 65535);
  const nick = raw.nick ?? 'measure' + Date.now().toString().slice(-5);
  if (nick.length < 3 || nick.length > 24 || !NICK_RE.test(nick)) throw new UsageError('--nick must be 3-24 characters from letters, numbers or [ ] _ $ = ( ) . @');
  const scenarios = (raw.scenarios ?? SCENARIOS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  for (const s of scenarios) if (!SCENARIOS.includes(s)) throw new UsageError('--scenarios: unknown scenario "' + s + '" (known: ' + SCENARIOS.join(', ') + ')');
  const ordered = SCENARIOS.filter((s) => scenarios.includes(s));
  let nextLabel;
  try { nextLabel = new RegExp(raw['skins-next-label'] ?? '^\\s*(next|>>|>)\\s*$', 'i'); } catch { throw new UsageError('--skins-next-label is not a valid regex'); }
  let telesPath;
  // RevolutionX default: a safe airport. Stunt Earth (style-5 TABLIST) has other rows: pick the third row by index ('#2'); '#n' always means row index n.
  const defaultTeles = raw.host === '91.134.166.76' ? '#2' : 'Airports,Los Santos Airport';
  try { telesPath = P.parseMenuPath(raw['teles-path'] ?? defaultTeles); } catch (error) { throw new UsageError('--teles-path: ' + error.message); }
  const telesCommand = raw['teles-command'] ?? '/teles';
  // UIF Freeroam's teleport menu is the single-letter /t (their welcome dialog) - allow 1..12 letters.
  if (!/^\/[a-z]{1,12}$/.test(telesCommand)) throw new UsageError('--teles-command must match ^/[a-z]{1,12}$ (a slash and 1 to 12 lowercase letters, no spaces or digits)');
  const textdrawClick = raw['textdraw-click'] ?? env.TEXTDRAW_CLICK ?? null;
  if (textdrawClick !== null && (typeof textdrawClick !== 'string' || textdrawClick.length < 1 || textdrawClick.length > 64)) throw new UsageError('--textdraw-click must be 1-64 characters');
  let bridgeUrl;
  try { bridgeUrl = new URL(raw.bridge ?? DEFAULT_BRIDGE_URL); } catch { throw new UsageError('--bridge must be a ws:// or wss:// URL'); }
  if (!['ws:', 'wss:'].includes(bridgeUrl.protocol) || bridgeUrl.username || bridgeUrl.password || bridgeUrl.hash) throw new UsageError('--bridge must be a ws:// or wss:// URL without credentials or a fragment');
  const bridgeTargetUrl = new URL(bridgeUrl.href);
  bridgeTargetUrl.searchParams.delete('signal');
  bridgeTargetUrl.searchParams.set('target', raw.host + ':' + port);
  let appUrl;
  try { appUrl = new URL(raw['app-url'] ?? env.OPENSA_PROOF_URL ?? DEFAULT_APP_URL); } catch { throw new UsageError('--app-url must be an http:// or https:// URL'); }
  if (!['http:', 'https:'].includes(appUrl.protocol) || appUrl.username || appUrl.password || appUrl.hash) throw new UsageError('--app-url must be an http:// or https:// URL without credentials or a fragment');
  const out = path.resolve(raw.out ?? path.join('/tmp/public-run', raw.host + '_' + port + '_' + stamp()));
  return {
    host: raw.host, port, nick, scenarios: ordered,
    spawnWatchS: intIn('spawn-watch-s', raw['spawn-watch-s'], 10, 300, 30),
    cameraThresholdM: intIn('camera-threshold-m', raw['camera-threshold-m'], 10, 100000, 200),
    cameraGraceS: intIn('camera-grace-s', raw['camera-grace-s'], 0, 120, 2),
    cameraLogIntervalS: intIn('camera-log-interval', raw['camera-log-interval'], 1, 120, 5),
    tabHoldS: intIn('tab-hold-s', raw['tab-hold-s'], 6, 60, 14),
    weaponTaps: intIn('weapon-taps', raw['weapon-taps'], 3, 12, 5),
    telesPath, telesCommand: telesCommand, skinsNextLabel: nextLabel.source,
    sustainMinutes: intIn('sustain-minutes', raw['sustain-minutes'], 1, 60, 10),
    sustainNudgeS: intIn('sustain-nudge-s', raw['sustain-nudge-s'], 0, 600, 0),
    sustainActivity: Boolean(raw['sustain-activity']), sustainActivityS: intIn('sustain-activity-s', raw['sustain-activity-s'], 5, 300, 20),
    maxDialogs: raw['no-dialog'] ? 0 : intIn('max-dialogs', raw['max-dialogs'], 0, 20, 4),
    dialogPick: raw['dialog-pick'] ?? '0',
    allowRegistration: Boolean(raw['allow-registration']),
    spawnTimeout: intIn('spawn-timeout', raw['spawn-timeout'], 15, 600, 90),
    spawnAttempts: intIn('spawn-attempts', raw['spawn-attempts'], 1, 20, 4),
    textdrawClick,
    bridge: bridgeUrl.href, bridgeTargetUrl: bridgeTargetUrl.href,
    appUrl: appUrl.href, out, headed: Boolean(raw.headed), netObserve: !raw['no-net-observe'], workerProbe: !raw['no-worker-probe'],
    allowDrift: Boolean(raw['allow-drift']), dryRun: Boolean(raw['dry-run']), preflightOnly: Boolean(raw['preflight-only']),
    executable: env.OPENSA_BROWSER_EXECUTABLE || null, hasPassword: Boolean(env.PUBLIC_RUN_PASSWORD || raw['password-file']), passwordFile: raw['password-file'] ? path.resolve(raw['password-file']) : null,
  };
}

function planLines(config) {
  return [
    'PLAN (nothing launched, no network touched)',
    '  target          ' + config.host + ':' + config.port + '  nickname ' + config.nick + (config.hasPassword ? '  (password supplied, used only for a password dialog)' : ''),
    '  app             ' + config.appUrl + '  fresh owned ' + (config.headed ? 'headed' : 'headless=new') + ' browser, fresh context, caffeinate',
    '  bridge          ' + config.bridge + ' -> ' + config.bridgeTargetUrl,
    '  evidence dir    ' + config.out,
    '  1 boot/connect  type address, nickname, bridge URL (real keys), click Connect',
    '  2 class/spawn   up to ' + config.maxDialogs + ' dialogs answered by real click (each dumped + classified + screenshotted); SPAWN click' + (config.textdrawClick ? '; textdraw-click "' + config.textdrawClick + '" once' : ''),
    '  3 spawn watch   ' + config.spawnWatchS + ' s with NO input: camera type+data log, distance flag > ' + config.cameraThresholdM + ' m for > ' + config.cameraGraceS + ' s, screenshots +1.5 s / +10 s / end',
    '  4 scenarios     ' + (config.scenarios.length ? config.scenarios.map((s) => ({
      dialogs: 'dialogs (post-spawn dialog text dump)', scoreboard: 'scoreboard (hold Tab ' + config.tabHoldS + ' s, own ping DOM + hook)', weapons: 'weapons (E x' + config.weaponTaps + ', Q x' + config.weaponTaps + ', 150 ms taps)',
      skins: '/skins (hit rects vs labels, real clicks)', teles: '/teles (' + config.telesPath.join(' > ') + ')', sustain: 'sustain (' + config.sustainMinutes + ' min sampling)',
    }[s])).join('; ') : 'none'),
    '  worker probe    ' + (config.workerProbe ? 'attach to the dedicated worker, wrap RakNetClient send path to capture the instance, read receiveStats() 1 Hz (no source edit)' : 'off (--no-worker-probe)'),
    '  teardown        click Disconnect (real), close browser, kill owned pids, remove profile, stop caffeinate, hash sources',
    '  files           proof.json report.json samples.jsonl run-meta.json source-hashes-*.json run.log *.png',
    '  acceptance      NONE automatic: screenshots must be opened and inspected',
  ];
}

// ----------------------------------------------------------------------------- misc helpers

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = P.round;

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
  files.push(...OWN_FILES, 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.filter((n) => fs.existsSync(path.join(root, n))).sort().map((n) => [n, createHash('sha256').update(fs.readFileSync(path.join(root, n))).digest('hex')]));
}

async function bridgePreflight(config, log) {
  const WebSocket = require(path.join(root, 'samp-web/node_modules/ws'));
  const row = { url: config.bridgeTargetUrl, outcome: null, code: null, message: null };
  await new Promise((resolve) => {
    const ws = new WebSocket(config.bridgeTargetUrl);
    let done = false;
    const finish = (outcome, extra = {}) => { if (done) return; done = true; Object.assign(row, { outcome }, extra); try { ws.close(1000); } catch { /* closed */ } resolve(); };
    const timer = setTimeout(() => finish('allowed-or-silent', { message: 'no rejection within 1500 ms (target accepted; no datagram sent)' }), 1500);
    ws.on('message', (data, isBinary) => { if (!isBinary) { try { const m = JSON.parse(String(data)); if (m.bridge === 'error') { clearTimeout(timer); finish('rejected', { code: m.code, message: m.message }); } } catch { /* ignore */ } } });
    ws.on('close', (code) => { clearTimeout(timer); finish(code === 1000 ? 'closed' : 'rejected', { code }); });
    ws.on('error', (error) => { clearTimeout(timer); finish('unreachable', { message: String((error && error.message) || error) }); });
  });
  log('bridge preflight', row);
  if (row.outcome === 'unreachable') throw new RunError('bridge-unreachable', 'Bridge ' + config.bridge + ' unreachable: ' + row.message);
  if (row.outcome === 'rejected') throw new RunError('bridge-rejected', 'Bridge rejected ' + config.host + ':' + config.port + ' (close ' + row.code + (row.message ? ': ' + row.message : '') + ')');
  return row;
}

// ----------------------------------------------------------------------------- run

async function run(config) {
  const outDir = config.out;
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) throw new UsageError('--out ' + outDir + ' exists and is not empty (fail closed: refusing to mix evidence)');
  fs.mkdirSync(outDir, { recursive: true });
  const logStream = fs.createWriteStream(path.join(outDir, 'run.log'), { flags: 'a' });
  let password = process.env.PUBLIC_RUN_PASSWORD || '';
  if (config.passwordFile) {
    const st = fs.statSync(config.passwordFile);
    if (!st.isFile()) throw new UsageError('--password-file must be a regular file');
    password = fs.readFileSync(config.passwordFile, 'utf8').replace(/[\r\n]+$/, '');
  }
  // children (browser, caffeinate) never inherit the password
  const childEnv = { ...process.env }; delete childEnv.PUBLIC_RUN_PASSWORD;
  const log = (...parts) => { const line = '[' + new Date().toISOString() + '] ' + P.redact(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '), password); console.log(line); logStream.write(line + '\n'); };
  const startedAt = new Date().toISOString();
  const publicConfig = { ...config, out: outDir };
  const result = {
    kind: 'public-run-browser-verification', startedAt, scope: 'One browser client, one public server, real input. Automatic verdicts are pre-checks; every visual item needs its screenshot inspected. NO gameplay acceptance is claimed.',
    config: publicConfig, outcome: 'running', failure: null, timeline: [], transitions: [], dialogs: [], dialogAnswers: [], spawnAttempts: [], textdrawClicks: [], screenshots: [], scenarios: {},
    cameraEvents: [], spawnEffects: [], closeDetails: [], console: { counts: {}, entries: [] }, pageErrors: [], requestFailures: [], webSockets: [], notes: [], workerProbe: { requested: config.workerProbe, workers: [], status: config.workerProbe ? 'pending' : 'disabled' },
    soundRanking: [], soundEvents: [],
    cameraFlags: [], weaponGrantEvents: [], dialogClickDiagnostics: [], cameraPitchResets: [], hookSnapshots: {}, joins: { connectAttempts: 0, relayOpens: 0 }, teardown: null, summary: null, checklist: null, hashDrift: null,
  };
  const samples = [];
  const sustainRows = [];
  const sustainActions = [];
  const dialogDumps = [];
  const pingObservations = [];
  const receiveSeries = [];
  const ctx = {
    phase: 'boot', stop: false, markNext: [], connectAt: null, spawnAt: null, sustainAt: null, prevWorker: null, prevNet: null, prevSampleAt: null,
    netBytes: 0, netFrames: 0, netOutBytes: 0, slipped: 0, lastCamLogAt: 0, farSince: null, farFlagged: false, flagShots: 0, mouse: [640, 400], lastDialogKey: null, answeredKeys: new Set(), inputTypings: 0, requestedModuleUrls: [],
  };
  const mark = (name) => ctx.markNext.push(name);
  const save = () => fs.writeFileSync(path.join(outDir, 'proof.json'), JSON.stringify({ ...result, sampleCount: samples.length }, null, 2));
  const event = (type, extra = {}) => { const row = { t: Date.now(), at: new Date().toISOString(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, type, ...extra }; result.timeline.push(row); log('event', row); return row; };

  fs.writeFileSync(path.join(outDir, 'source-hashes-before.json'), JSON.stringify(sourceHashes(), null, 2));
  fs.writeFileSync(path.join(outDir, 'run-meta.json'), JSON.stringify({
    startedAt, node: process.version, platform: process.platform + ' ' + os.release() + ' ' + process.arch, cpus: os.cpus().length, cpuModel: os.cpus()[0] && os.cpus()[0].model,
    totalMemMB: Math.round(os.totalmem() / 1048576), loadavg: os.loadavg(), argv: process.argv.slice(2), config: publicConfig,
    scriptSha256: Object.fromEntries(OWN_FILES.map((f) => [f, createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')])),
  }, null, 2));
  save();

  const caffeinate = spawn('caffeinate', ['-d', '-i', '-s', '-w', String(process.pid)], { stdio: 'ignore', env: childEnv });
  caffeinate.on('error', (error) => result.notes.push('caffeinate unavailable: ' + error.message));
  result.caffeinatePid = caffeinate.pid ?? null;

  let closeDialogsFn = null; // set inside the try block (the helper is block-scoped) so teardown in `finally` can use it
  let owned = null, profile = null, browser = null, browserControl = null, page = null, context = null, sampler = null, deadlineTimer = null;
  let aborted = null;
  const probeWorkers = [];
  const hardKill = () => {
    try { if (owned && owned.exitCode === null && owned.signalCode === null) owned.kill('SIGKILL'); } catch { /* gone */ }
    try { if (caffeinate.exitCode === null) caffeinate.kill('SIGKILL'); } catch { /* gone */ }
  };
  let signalCount = 0;
  const onSignal = (signal) => {
    aborted = aborted || signal; ctx.stop = true; signalCount++; log('signal', signal, signalCount > 1 ? '-> second signal, hard kill of owned processes' : '-> graceful teardown');
    if (signalCount > 1) { hardKill(); process.exit(130); }
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, onSignal);
  process.on('exit', hardKill);
  const assertLive = () => { if (aborted) throw new RunError('aborted', 'aborted by ' + aborted); };

  try {
    // ---- owned browser (spawned directly, own pid tracked, unique temp profile)
    const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-public-run-'));
    const executable = config.executable || (fs.existsSync(brave) ? brave : chromium.executablePath());
    const launchArgs = [...(config.headed ? [] : ['--headless=new']), '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
      '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
    owned = spawn(executable, launchArgs, { stdio: 'ignore', env: childEnv });
    result.ownedBrowserPid = owned.pid; result.profile = profile; save();
    owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await sleep(50);
    if (!fs.existsSync(portFile)) throw new RunError('browser-launch', 'Owned browser did not expose a local CDP port (executable ' + executable + ')');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
    browserControl = await browser.newBrowserCDPSession();
    result.browserVersion = browser.version();
    const totalBudgetMs = (240 + config.spawnTimeout + config.spawnWatchS + 900 + config.sustainMinutes * 60 + 300) * 1000;
    deadlineTimer = setTimeout(() => { result.deadlineExpired = true; aborted = aborted || 'deadline'; ctx.stop = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, totalBudgetMs);

    await browser.newContext(); // fresh context: the harness never reuses a context
    const contexts = browser.contexts();
    context = contexts[contexts.length - 1];
    result.freshContext = { contextsSeen: contexts.length, pagesAtStart: context.pages().length };
    await context.addInitScript(PG.installMeter);
    page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });

    // ---- passive observers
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
    context.on('request', (request) => { const url = request.url(); if (/\/raknet\/client\.(ts|js)(\?|$)/.test(url) && !ctx.requestedModuleUrls.includes(url)) ctx.requestedModuleUrls.push(url); });
    {
      // Record matching transport sockets independently of frame counting.
      page.on('websocket', (ws) => {
        let isRelay = false;
        try { const u = new URL(ws.url()), base = new URL(config.bridge); isRelay = u.origin === base.origin && u.pathname === base.pathname && u.searchParams.get('target') === config.host + ':' + config.port; } catch { /* unrelated socket */ }
        const row = { url: ws.url(), openedAt: Date.now(), inFrames: 0, inBytes: 0, outFrames: 0, outBytes: 0, closedAt: null, error: null, relay: isRelay };
        result.webSockets.push(row);
        if (row.relay) {
          result.joins.relayOpens++;
        }
        if (!config.netObserve) return;
        const sizeOf = (payload) => (typeof payload === 'string' ? Buffer.byteLength(payload) : payload.length);
        ws.on('framereceived', ({ payload }) => { const n = sizeOf(payload); row.inFrames++; row.inBytes += n; if (row.relay) { ctx.netFrames++; ctx.netBytes += n; if (process.env.UIF_RAW_CAPTURE === '1') fs.appendFileSync(path.join(outDir, 'relay-in.jsonl'), JSON.stringify({ t: Date.now(), binary: typeof payload !== 'string', base64: Buffer.from(payload).toString('base64') }) + '\n'); } });
        ws.on('framesent', ({ payload }) => { const n = sizeOf(payload); row.outFrames++; row.outBytes += n; if (row.relay) ctx.netOutBytes += n; });
        ws.on('close', () => { row.closedAt = Date.now(); event('websocket-close', { url: row.url }); });
        ws.on('socketerror', (error) => { row.error = String(error); event('websocket-error', { error: String(error) }); });
      });
    }
    if (config.workerProbe) page.on('worker', (worker) => { void installWorkerProbe(worker); });

    // Worker probe: no source edit. Imports the already-loaded RakNetClient module inside the worker (same URL =
    // same instance), wraps its send path ONLY to remember `this`, then reads receiveStats()/rtt each second.
    async function installWorkerProbe(worker) {
      const row = { url: worker.url(), ok: false, reason: null };
      result.workerProbe.workers.push(row);
      try {
        const info = await worker.evaluate(async (candidates) => {
          const deadline = Date.now() + 8000;
          let url = null;
          while (Date.now() < deadline) {
            const seen = (typeof performance !== 'undefined' && performance.getEntriesByType ? performance.getEntriesByType('resource') : []).map((e) => e.name);
            url = [...seen, ...candidates].find((n) => /\/raknet\/client\.(ts|js)(\?|$)/.test(n)) || null;
            if (url) break;
            await new Promise((r) => setTimeout(r, 100));
          }
          if (!url) return { ok: false, reason: 'RakNetClient module URL not found (resource timing / request log); a bundled build has no separate module' };
          const mod = await import(url);
          const Client = mod.RakNetClient;
          if (!Client || !Client.prototype) return { ok: false, reason: 'module has no RakNetClient export', url };
          if (!Client.prototype.__verifyRkPatched) {
            for (const name of ['enqueueUserBytes', 'sendUserMessage']) {
              const original = Client.prototype[name];
              if (typeof original !== 'function') continue;
              Client.prototype[name] = function (...args) { globalThis.__verifyRk = this; return original.apply(this, args); };
            }
            Client.prototype.__verifyRkPatched = true;
          }
          return { ok: true, url };
        }, ctx.requestedModuleUrls.slice());
        Object.assign(row, info);
        if (info.ok) probeWorkers.push(worker);
      } catch (error) { row.reason = String((error && error.message) || error).slice(0, 300); }
      if (probeWorkers.length > 0) result.workerProbe.status = 'attached';
      log('worker probe', row);
    }
    async function readWorkerStats() {
      for (const worker of probeWorkers.slice()) {
        try {
          const raw = await worker.evaluate(() => { const r = globalThis.__verifyRk; if (!r) return null; try { return { ...r.receiveStats(), rtt: r.rtt, connected: r.connected }; } catch (error) { return { error: String(error) }; } });
          if (raw) return raw;
        } catch { const i = probeWorkers.indexOf(worker); if (i >= 0) probeWorkers.splice(i, 1); }
      }
      return null;
    }

    // ---- real-input helpers (Playwright mouse/keyboard only)
    const click = async (locator, what, timeout = 15000) => { await locator.click({ timeout }); log('click', what); };
    const typeInto = async (locator, text, what, secret = false) => {
      await locator.click({ timeout: 15000 });
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type(text, { delay: 25 });
      const value = await locator.inputValue();
      if (value !== text) throw new RunError('input', what + ' value mismatch after typing');
      log('typed', what, secret ? '<redacted>' : text);
    };
    const mouseTo = async (x, y, steps = 3) => { await page.mouse.move(x, y, { steps }); ctx.mouse = [x, y]; };
    const realClick = async (x, y) => { await mouseTo(x, y, 3); await page.mouse.down(); await sleep(70); await page.mouse.up(); };
    const holdKey = async (code, ms = 150) => { await page.keyboard.down(code); await sleep(ms); await page.keyboard.up(code); log('key', code, ms + ' ms'); };
    const shot = async (name) => {
      mark('screenshot:' + name);
      const file = name + '.png';
      await page.screenshot({ path: path.join(outDir, file), style: '.sa-capture{visibility:hidden!important}' });
      result.screenshots.push({ file, at: new Date().toISOString(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? Date.now() - ctx.spawnAt : null, phase: ctx.phase });
      save();
      return file;
    };
    const state = () => page.evaluate(PG.readState);
    const chat = (n = 10) => page.evaluate(PG.chatState, n);
    closeDialogsFn = () => closeOpenDialogs();
    const waitFor = async (fn, timeoutMs, everyMs = 200) => { const end = Date.now() + timeoutMs; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(everyMs); } };

    /** Give the game the keyboard: leave a focused chat input (Escape is swallowed by the chat input, never pauses), click "Click to play". */
    const ensurePlaying = async () => {
      let s = await chat();
      if (s.chatFocused) { await page.keyboard.press('Escape'); await sleep(200); s = await chat(); }
      if (s.captureButtonVisible) { const button = page.locator('button.sa-capture'); if (await button.isVisible().catch(() => false)) { await button.click({ timeout: 5000 }).catch(() => {}); await sleep(300); log('click', 'Click to play (pointer capture)'); } }
      return chat();
    };
    /** Chat command by real input: the app's T key (150 ms hold) focuses the chat input; fall back to clicking the input. */
    const sendChat = async (text) => {
      await ensurePlaying();
      await holdKey('KeyT', 150);
      let s = await chat();
      let how = 'T key';
      if (!s.chatFocused) { await page.locator('[data-testid="mp-chat-panel"] input').click({ timeout: 8000 }); how = 'clicked chat input'; s = await chat(); }
      if (!s.chatFocused) throw new RunError('chat', 'chat input could not be focused');
      await page.keyboard.type(text, { delay: 30 });
      await sleep(100);
      await page.keyboard.press('Enter'); // submit happens on keyup
      await sleep(400);
      event('chat-command', { text, how });
      s = await chat();
      if (s.chatFocused) { await page.keyboard.press('Escape'); await sleep(150); }
    };

    // ---- boot
    event('boot-start', { appUrl: config.appUrl });
    await page.goto(config.appUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    result.freshContext.storage = await page.evaluate(() => ({ localStorage: localStorage.length, sessionStorage: sessionStorage.length, cookie: document.cookie.length }));
    if (result.freshContext.storage.localStorage > 0 || result.freshContext.storage.sessionStorage > 0) throw new RunError('context-not-fresh', 'Browser storage is not empty at start: ' + JSON.stringify(result.freshContext.storage));
    await click(page.getByRole('button', { name: 'Run Extended SA [local only]' }), 'Run Extended SA', 60000);
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    await okay.waitFor({ timeout: 4000 }).then(() => click(okay, 'OK')).catch(() => {});
    await page.waitForFunction(() => Boolean(window.__opensaMp && window.__opensaMp.mp && window.__opensaMp.session && window.__opensaMarkers && window.__opensaMarkers.camera && window.__opensaCamera), null, { timeout: 240000, polling: 250 })
      .catch((error) => { throw new RunError('hooks-missing', 'Read-only hooks never appeared: ' + String((error && error.message) || error).slice(0, 200)); });
    const dismiss = page.locator('button[aria-label="Dismiss"]');
    if (await dismiss.isVisible().catch(() => false)) await click(dismiss, 'Dismiss tip');
    result.subscription = await page.evaluate(PG.subscribeLive);
    result.pageFacts = await page.evaluate(PG.pageHeavy).then((h) => ({ gpu: h.gpu, hardwareConcurrency: h.hardwareConcurrency, devicePixelRatio: h.devicePixelRatio })).catch(() => null);
    result.userAgent = await page.evaluate(() => navigator.userAgent);
    event('boot-ready');
    assertLive();

    // ---- connect form (real typing)
    await typeInto(page.getByLabel('Server address', { exact: true }), config.host + ':' + config.port, 'Server address');
    await typeInto(page.getByLabel('Nickname', { exact: true }), config.nick, 'Nickname');
    await click(page.locator('[data-testid="mp-connection-settings"]'), 'Connection settings');
    await typeInto(page.locator('[data-testid="mp-bridge-url"]'), config.bridge, 'Bridge URL');
    result.formValues = await page.evaluate(() => ({ address: document.querySelector('input[aria-label="Server address"]')?.value, nickname: document.querySelector('input[aria-label="Nickname"]')?.value, bridge: document.querySelector('[data-testid="mp-bridge-url"]')?.value, transport: document.querySelector('[data-testid="mp-transport"]')?.value ?? 'websocket (default)' }));
    if (result.formValues.transport === 'webrtc') throw new RunError('config', 'Transport is WebRTC; this harness measures the WebSocket path');
    save();

    // Sampling starts with the user's requested connection.
    ctx.connectAt = Date.now();
    ctx.phase = 'connect';
    sampler = startSampler();
    assertLive();
    await click(page.getByRole('button', { name: 'Connect', exact: true }), 'Connect');
    event('connect-clicked', { target: config.host + ':' + config.port });

    // ---- progression to spawn (class select, dialogs by real click, SPAWN by real click)
    let last = '', connectShot = false, dialogsAnswered = 0, lastSpawnAt = 0, classSeenAt = 0, closedSince = null, textdrawClicked = false;
    const spawnDeadline = ctx.connectAt + config.spawnTimeout * 1000;
    for (;;) {
      assertLive();
      const s = await state();
      const newDialog = noteState(s, ctx.phase);
      if (s.session === 'spawned') break;
      if (s.connection === 'closed' && P.closedAfterConnect(result.transitions.map((t) => t.connection))) await cancelRetryAndAbort(s);
      if (s.connection === 'closed') { closedSince = closedSince || Date.now(); if (Date.now() - closedSince > 12000) throw new RunError('connection-closed', 'Connection closed before spawn: ' + (s.detail || 'no detail') + (s.uiError ? ' | UI: ' + s.uiError : '')); } else closedSince = null;
      if (s.session === 'denied') throw new RunError('denied', 'Server denied the session: ' + s.detail);
      if (Date.now() > spawnDeadline) throw new RunError('spawn-timeout', 'No spawn within ' + config.spawnTimeout + ' s after Connect (session=' + s.session + ', dialog=' + (s.dialog ? '"' + s.dialog.title + '" style ' + s.dialog.style : 'none') + ')');
      if (s.connection === 'online' && s.dialog) {
        if (newDialog) { const dump = await dumpDialog('pre-spawn'); if (dialogsAnswered < config.maxDialogs && await answerDialog(s.dialog, 'pre-spawn', dump)) dialogsAnswered++; }
      } else if (s.connection === 'online' && s.session === 'classSelection' && s.classInfo) {
        ctx.phase = 'class-select';
        if (!classSeenAt) classSeenAt = Date.now();
        if (!connectShot && Date.now() - classSeenAt > 1200) { connectShot = true; await shot('01-class-select'); }
        if (config.textdrawClick && !textdrawClicked && s.selectingTextdraw && Date.now() - classSeenAt > 1500) await textdrawClickOnce(s);
        const due = Date.now() - classSeenAt > 1500 && Date.now() - lastSpawnAt >= 4000;
        if (due && result.spawnAttempts.length < config.spawnAttempts) await spawnClick(s);
      }
      await sleep(250);
    }
    ctx.spawnAt = Date.now();
    ctx.phase = 'spawn-watch'; mark('phase-boundary');
    event('spawned', { spawnLatencyMs: ctx.spawnAt - ctx.connectAt });

    // ---- (1) spawn watch: NO scenario input; dialogs the server shows are dumped and answered like a human would
    const watchEnd = ctx.spawnAt + config.spawnWatchS * 1000;
    const schedule = [{ at: 1500, name: '02-spawn+1.5s', done: false }, { at: 10000, name: '03-spawn+10s', done: false }, { at: config.spawnWatchS * 1000 - 500, name: '04-spawn+end', done: false }];
    while (Date.now() < watchEnd) {
      assertLive();
      const s = await state();
      const fresh = noteState(s, 'spawn-watch');
      if (s.connection !== 'online') { result.notes.push('connection left online during spawn watch: ' + s.connection + ' ' + (s.detail || '')); break; }
      if (s.dialog && fresh) { const dump = await dumpDialog('spawn-watch'); if (dialogsAnswered < config.maxDialogs && await answerDialog(s.dialog, 'spawn-watch', dump)) dialogsAnswered++; }
      for (const item of schedule) if (!item.done && Date.now() - ctx.spawnAt >= item.at) { item.done = true; await shot(item.name); if (item.name === '03-spawn+10s') { result.hookSnapshots.at10s = await page.evaluate(PG.hookSnapshots).catch((error) => ({ error: String((error && error.message) || error) })); result.hookSnapshots.chatAt10s = await page.evaluate(PG.chatState, 80).catch((error) => ({ error: String((error && error.message) || error) })); } }
      await sleep(250);
    }
    for (const item of schedule) if (!item.done) { item.done = true; await shot(item.name).catch(() => {}); }
    { // follow-camera pitch of the settled spawn view: the reference the later scenarios restore to (default 32 degrees when unreadable)
      const pitches = samples.filter((r) => r.tSpawnMs >= 5000 && typeof r.cameraPitchDeg === 'number' && r.cameraDistToPlayer < 60).map((r) => r.cameraPitchDeg).sort((a, b) => a - b);
      ctx.basePitch = pitches.length >= 3 ? pitches[Math.floor(pitches.length / 2)] : 32;
      result.basePitch = { degrees: ctx.basePitch, samples: pitches.length, fallback: pitches.length < 3 };
    }
    await dumpTextdraws('spawn').catch((error) => log('textdraw dump (spawn) failed', String((error && error.message) || error)));
    result.scenarios.spawn = { ran: true, note: 'verdict computed from samples at the end (firstSpawnWorldVerdict)' };

    // ---- scenarios
    const runScenario = async (name, fn) => {
      if (!config.scenarios.includes(name)) return;
      ctx.phase = name; mark('phase-boundary');
      event('scenario-start', { name });
      try {
        assertLive(); const s = await state();
        if (s.connection !== 'online') { result.scenarios[name] = { ran: false, skipped: 'connection is ' + s.connection + ' (' + (s.detail || 'no detail') + ') before this scenario; not a failure of the scenario' }; log('scenario skipped', name, result.scenarios[name].skipped); event('scenario-end', { name, skipped: true }); save(); return; }
        result.scenarios[name] = { ran: true, ...(await fn()) };
        if (name !== 'sustain') await restoreCameraPitch(name).catch((error) => log('pitch reset failed', String((error && error.message) || error)));
      }
      catch (error) { result.scenarios[name] = { ran: true, error: String((error && error.message) || error) }; log('scenario error', name, result.scenarios[name].error); if (aborted) throw error; }
      event('scenario-end', { name });
      save();
    };
    await runScenario('dialogs', scenarioDialogs);
    await runScenario('scoreboard', scenarioScoreboard);
    await runScenario('weapons', scenarioWeapons);
    await runScenario('skins', scenarioSkins);
    await runScenario('teles', scenarioTeles);
    await runScenario('sustain', scenarioSustain);
    ctx.phase = 'after'; mark('phase-boundary');
    result.hookSnapshots.atEnd = await page.evaluate(PG.hookSnapshots).catch((error) => ({ error: String((error && error.message) || error) }));
    result.hookSnapshots.chatAtEnd = await page.evaluate(PG.chatState, 80).catch((error) => ({ error: String((error && error.message) || error) }));
    await restoreCameraPitch('end').catch(() => {});
    await shot('99-end').catch(() => {});
    result.outcome = aborted ? 'aborted' : 'completed';

    // ----- helpers (function declarations hoist within this try block)
    function noteState(s, phase) {
      const key = [s.connection, s.session, s.detail].join('|');
      if (key !== last) {
        last = key; result.transitions.push({ t: Date.now(), tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, connection: s.connection, session: s.session, detail: s.detail, players: s.players });
        event('state', { connection: s.connection, session: s.session, detail: s.detail });
        if (s.connection === 'closed' && s.detail) result.closeDetails.push(s.detail);
        result.joins.connectAttempts = P.countConnectAttempts(result.transitions.map((t) => t.connection));
      }
      // registration chains re-use one dialog id/title with a different body (password -> confirm), so the body is part of the key there
      const k = s.dialog ? s.dialog.id + '|' + s.dialog.title + (config.allowRegistration ? '|' + s.dialog.body : '') : null;
      const isNew = k !== null && k !== ctx.lastDialogKey;
      ctx.lastDialogKey = k;
      if (isNew) { result.dialogs.push({ ...s.dialog, tConnectMs: ctx.connectAt ? Date.now() - ctx.connectAt : null, phase }); event('dialog-shown', { id: s.dialog.id, style: s.dialog.style, title: s.dialog.title }); }
      return isNew;
    }
    /** Cancel a pending retry and record the pre-spawn connection failure. */
    async function cancelRetryAndAbort(s) {
      const cancel = page.getByRole('button', { name: 'Cancel retry', exact: true }); // exact: the same button reads "Connect" when no retry is pending
      let clicked = false;
      for (let i = 0; i < 25 && !clicked; i++) {
        if (await cancel.isVisible().catch(() => false)) { await cancel.click({ timeout: 2000 }).then(() => { clicked = true; }).catch(() => {}); }
        if (!clicked) await sleep(150);
      }
      result.joins.retryCancelled = clicked;
      event('auto-retry-cancelled', { clicked, detail: s.detail });
      throw new RunError('connection-refused', 'the connection closed before spawn ("' + (s.detail || 'no detail') + '"); ' + (clicked ? 'clicked "Cancel retry" so the app does not join again' : 'no "Cancel retry" control appeared (no retry pending)') + '; aborting after one join');
    }
    async function spawnClick(s) {
      lastSpawnAt = Date.now();
      const attempt = { n: result.spawnAttempts.length + 1, at: new Date().toISOString(), tConnectMs: Date.now() - ctx.connectAt, classId: s.classInfo && s.classInfo.classId, method: null, error: null };
      result.spawnAttempts.push(attempt);
      const button = page.getByRole('button', { name: 'SPAWN', exact: true });
      try {
        if (await button.isVisible() && await button.isEnabled()) { await button.click({ timeout: 5000 }); attempt.method = 'mouse click SPAWN'; } else { await holdKey('Enter', 150); attempt.method = 'Enter key hold 150 ms (SPAWN button not clickable)'; }
      } catch (error) { attempt.error = String((error && error.message) || error).slice(0, 300); }
      event('spawn-attempt', attempt); save();
    }

    /** --textdraw-click: real-click the first selectable textdraw whose text contains the configured substring, ONCE.
     *  The Valrise spawn flow: the server shows its own "SPAWN CHARACTER" textdraw and ignores the class-select SPAWN
     *  button, so the spawn needs a real click on the textdraw's hit rect (the client then sends RPC 83 to the server). */
    async function textdrawClickOnce(s) {
      textdrawClicked = true;
      const rec = { at: new Date().toISOString(), tConnectMs: Date.now() - ctx.connectAt, target: config.textdrawClick, selecting: Boolean(s && s.selectingTextdraw), matched: null, key: null, clicked: false, error: null };
      result.textdrawClicks.push(rec);
      try {
        const geo = await page.evaluate(PG.textdrawGeometry);
        const hit = P.pickTextdrawHit(geo.hits, config.textdrawClick);
        if (hit === null) {
          const raw = await page.evaluate(PG.textdrawRawRead).catch(() => ({ draws: [] }));
          rec.shownTexts = (raw.draws || []).map((d) => String((d && d.text) || '')).filter((t) => t !== '').slice(0, 40);
          rec.note = 'no selectable hit rect matched; every shown textdraw text recorded';
        } else {
          rec.matched = String(hit.info.text).slice(0, 80);
          rec.key = hit.key;
          rec.reaches = hit.centreReaches || null;
          const x = hit.rect.x + hit.rect.width / 2, y = hit.rect.y + hit.rect.height / 2;
          rec.x = round(x, 1); rec.y = round(y, 1);
          await shot('01b-textdraw-click').catch(() => {});
          await realClick(x, y);
          rec.clicked = true;
          await sleep(1200);
          await shot('01c-textdraw-after-click').catch(() => {});
        }
      } catch (error) { rec.error = String((error && error.message) || error).slice(0, 300); }
      log('textdraw-click', { target: rec.target, matched: rec.matched, clicked: rec.clicked, error: rec.error });
      event('textdraw-click', rec); save();
    }

    /** (5) Dump the visible dialog: hook text, DOM text, classification and a screenshot. */
    async function dumpDialog(phase) {
      const s = await state();
      const geo = await page.evaluate(PG.dialogGeometry).catch(() => null);
      const hookText = s.dialog ? [s.dialog.title, s.dialog.body, s.dialog.first, s.dialog.second].join('\n') : '';
      const domText = geo ? geo.domText : '';
      const verdict = P.dialogTextVerdict(hookText, domText);
      const index = dialogDumps.length + 1;
      const file = await shot('dialog-' + String(index).padStart(2, '0') + '-' + phase).catch(() => null);
      const serverClass = s.dialog ? P.serverTextClass(s.dialog.title, s.dialog.body) : P.serverTextClass('', '');
      const dump = { index, phase, serverClass, headers: geo ? geo.headers : null, selectedIndex: geo ? geo.selectedIndex : null, at: new Date().toISOString(), id: s.dialog && s.dialog.id, style: s.dialog && s.dialog.style, title: s.dialog && s.dialog.title, hookText, domText, verdict, screenshot: file, rows: geo ? geo.rows.map((r) => r.text) : [] };
      dialogDumps.push(dump);
      fs.writeFileSync(path.join(outDir, 'dialog-' + String(index).padStart(2, '0') + '.txt'), 'phase: ' + phase + '\nid: ' + dump.id + ' style: ' + dump.style + '\ntitle: ' + dump.title + '\n--- hook text ---\n' + hookText + '\n--- DOM text ---\n' + domText + '\n--- verdict ---\n' + JSON.stringify(verdict, null, 2) + '\n');
      log('dialog dump', { index, phase, id: dump.id, style: dump.style, title: dump.title, verdict: verdict.status, reason: verdict.reason, cyrillic: verdict.domClass.cyrillic, latin: verdict.domClass.latin });
      return dump;
    }
    async function answerDialog(dialog, phase, dump) {
      const answer = { at: new Date().toISOString(), tConnectMs: Date.now() - ctx.connectAt, phase, id: dialog.id, style: dialog.style, title: dialog.title, action: null, row: null, result: null };
      result.dialogAnswers.push(answer);
      try {
        const isList = [2, 4, 5].includes(dialog.style);
        const isMsg = dialog.style === 0;
        const isSecret = [1, 3].includes(dialog.style);
        let geo = await page.evaluate(PG.dialogGeometry);
        if (!geo) { answer.result = 'dialog DOM not found'; return false; }
        if (config.allowRegistration) {
          const key = dialog.id + '|' + dialog.title + '|' + dialog.body;
          if (isSecret && ctx.answeredKeys.has(key)) { answer.action = 'registration STOP: the server showed the same dialog again after our answer'; answer.result = 'stopped'; throw new RunError('registration-stop', 'dialog "' + dialog.title + '" came back unchanged after our answer (input rejected?); not retrying'); }
          if (isSecret) ctx.answeredKeys.add(key);
          if (!isSecret) { const cls = P.classifyRegistrationDialog({ style: dialog.style, title: dialog.title, body: dialog.body }); if (cls.kind === 'external') { answer.action = 'registration STOP (external): ' + cls.reason; answer.result = 'stopped'; throw new RunError('registration-stop', 'dialog "' + dialog.title + '": ' + cls.reason); } }
        }
        if (isSecret) {
          // Registration of a NEW throwaway account is allowed only when explicitly requested with --allow-registration.
          const regAllowed = config.allowRegistration;
          if (regAllowed) {
            // registration chain (explicitly requested): password / confirm / fake age are typed for real; anything external or unrecognised STOPS the run
            const cls = P.classifyRegistrationDialog({ style: dialog.style, title: dialog.title, body: dialog.body });
            answer.registration = { kind: cls.kind, reason: cls.reason };
            if (cls.kind !== 'password' && cls.kind !== 'age') { answer.action = 'registration STOP (' + cls.kind + '): ' + cls.reason; answer.result = 'stopped'; throw new RunError('registration-stop', 'dialog "' + dialog.title + '" (style ' + dialog.style + '): ' + cls.reason); }
            if (cls.kind === 'password' && !password) { answer.action = 'registration STOP: no --password-file'; answer.result = 'stopped'; throw new RunError('registration-stop', 'a password dialog needs --password-file'); }
            if (geo.inputs.length === 0) { answer.action = 'registration STOP: no input field found'; answer.result = 'stopped'; throw new RunError('registration-stop', 'dialog "' + dialog.title + '" has no input field'); }
            const value = cls.kind === 'password' ? password : cls.text;
            if (++ctx.inputTypings > 4) { answer.action = 'registration STOP: more than 4 typed inputs in one run'; answer.result = 'stopped'; throw new RunError('registration-stop', 'more than 4 typed inputs in one run (a chain longer than password + confirm + a few fields is not followed blindly)'); }
            await realClick(geo.inputs[0].rect.cx, geo.inputs[0].rect.cy);
            const focusIn = await page.evaluate(PG.inputFieldState);
            if (!focusIn.focusedIsInput) { answer.action = 'registration STOP: the input was not focused after the click (focus on ' + focusIn.activeTag + '); nothing typed'; answer.result = 'stopped'; throw new RunError('registration-stop', 'input field not focused; nothing typed'); }
            await page.keyboard.type(value, { delay: 40 });
            const typedIn = await page.evaluate(PG.inputFieldState);
            if (!typedIn.focusedIsInput || typedIn.length !== value.length) {
              if (typedIn.focusedIsInput) { await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace'); }
              throw new RunError('dialog', 'input length ' + typedIn.length + ' does not match the typed value; cleared, not submitted');
            }
            answer.action = 'real typing of the ' + cls.kind + ' (' + (cls.kind === 'password' ? 'throwaway password, not logged' : 'fake value') + ') into input style ' + dialog.style + ', then first button';
          } else {
          if (dialog.style !== 3 || !password || geo.inputs.length === 0) { answer.action = 'left unanswered (password or input missing)'; answer.result = 'skipped'; return false; }
          await realClick(geo.inputs[0].rect.cx, geo.inputs[0].rect.cy);
          const focus = await page.evaluate(PG.passwordFieldState);
          if (!focus.focusedIsPassword) { answer.action = 'left unanswered: the password field was not focused after the click (focus on ' + focus.activeTag + '); nothing typed'; answer.result = 'skipped'; return false; }
          await page.keyboard.type(password, { delay: 40 });
          const typed = await page.evaluate(PG.passwordFieldState);
          if (!typed.focusedIsPassword || typed.length !== password.length) {
            if (typed.focusedIsPassword) { await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace'); }
            throw new RunError('dialog', 'password field length ' + typed.length + ' does not match the typed password; cleared, not submitted');
          }
          answer.action = 'real typing into the password dialog (throwaway account), then first button';
          }
        } else if (!isList && !isMsg) { answer.action = 'left unanswered (unknown dialog style)'; answer.result = 'skipped'; return false; }
        if (isList) {
          const pick = config.dialogPick;
          const wanted = /^\d+$/.test(pick) ? Number(pick) : geo.rows.findIndex((r) => r.text.toLowerCase().includes(pick.toLowerCase()));
          if (wanted < 0 || wanted >= geo.rows.length) throw new RunError('dialog', 'row "' + pick + '" not found among ' + geo.rows.length + ' rows');
          geo = await clickListRow(geo, wanted, answer);
          answer.action = 'real click list row ' + wanted + ' then first button';
        } else if (isMsg) answer.action = 'real click first button of message dialog';
        const first = geo.buttons[0];
        if (!first || first.disabled) throw new RunError('dialog', 'dialog first button missing/disabled');
        await page.mouse.click(first.rect.cx, first.rect.cy);
        answer.button = first.text.slice(0, 60);
        answer.result = await dialogGone(dialog);
        if (dump) dump.answered = answer.result;
        event('dialog-answered', answer); save();
        return true;
      } catch (error) { answer.error = String((error && error.message) || error); log('dialog error', answer.error); throw error; }
    }
    async function dialogGone(dialog) {
      const same = (d) => d && d.id === dialog.id && (!config.allowRegistration || d.body === dialog.body);
      const end = Date.now() + 5000; let after = null;
      while (Date.now() < end) { after = await state(); if (!same(after.dialog)) break; await sleep(150); }
      return after && !same(after.dialog) ? 'dialog closed/replaced' : 'dialog still open after 5 s';
    }
    /** Real wheel-scroll the row into view, real click it, verify the selected highlight; returns fresh geometry. */
    async function clickListRow(geo, wanted, answer, { prove = false } = {}) {
      const scrollInto = async (index) => {
        for (let step = 0; step < 40; step++) {
          const row = geo.rows[index], body = geo.body;
          if (row.rect.y >= body.y && row.rect.y + row.rect.height <= body.y + body.height) break;
          await page.mouse.move(body.cx, body.cy); await page.mouse.wheel(0, row.rect.y < body.y ? -120 : 120); await sleep(80);
          geo = await page.evaluate(PG.dialogGeometry); if (!geo) throw new RunError('dialog', 'dialog vanished while scrolling');
        }
      };
      const clickRow = async (index) => {
        await scrollInto(index);
        const row = geo.rows[index];
        const lockedBefore = (await page.evaluate(PG.pointerState)).lockedTag;
        await realClick(Math.min(row.rect.cx, geo.body.x + geo.body.width / 2), row.rect.cy);
        await sleep(200);
        geo = await page.evaluate(PG.dialogGeometry);
        return { index, text: row.text.slice(0, 120), lockedBefore, selectedAfterClick: Boolean(geo && geo.rows[index] && geo.rows[index].selected) };
      };
      answer.selectionBefore = geo.selectedIndex;
      answer.decoys = [];
      // The list's default selection is row 0. A click on the default row proves nothing (it is selected anyway), so when the wanted
      // row is the current selection, first click a NON-default row (index 2 when it exists): the highlight must really move there.
      if (prove && geo.rows.length > 1 && geo.selectedIndex === wanted) {
        const decoy = wanted === 2 || geo.rows.length < 3 ? (wanted === 1 ? 0 : 1) : 2;
        const d = await clickRow(decoy);
        answer.decoys.push(d);
        if (!d.selectedAfterClick) throw new RunError('dialog', 'real click on non-default row ' + decoy + ' did not move the selection' + (d.lockedBefore ? ' (pointer locked: ' + d.lockedBefore + ')' : ''));
      }
      const clicked = await clickRow(wanted);
      answer.row = { index: wanted, text: clicked.text, selectedAfterClick: clicked.selectedAfterClick, selectionBefore: answer.selectionBefore, lockedBefore: clicked.lockedBefore, provedRealClick: clicked.selectedAfterClick && (answer.decoys.length > 0 || answer.selectionBefore !== wanted) };
      if (!answer.row.selectedAfterClick) throw new RunError('dialog', 'row click did not select row ' + wanted);
      if (prove && geo.rows.length > 1 && !answer.row.provedRealClick) throw new RunError('dialog', 'row ' + wanted + ' was already selected: the click proves nothing');
      return geo;
    }

    // ----- scenarios
    async function scenarioDialogs() {
      const out = { waitedFor: null };
      if (dialogDumps.filter((d) => d.phase !== 'pre-spawn').length === 0) {
        const s = await waitFor(async () => { const st = await state(); return st.dialog ? st : null; }, 12000, 300);
        out.waitedFor = s ? 'dialog appeared' : 'no post-spawn dialog within 12 s';
        if (s) { noteState(s, 'dialogs'); const dump = await dumpDialog('post-spawn'); if (dialogsAnswered < config.maxDialogs && await answerDialog(s.dialog, 'post-spawn', dump).catch(() => false)) dialogsAnswered++; }
      }
      out.hud = await page.evaluate(PG.hudText).catch(() => null);
      out.hudClass = out.hud ? P.classifyText(out.hud) : null;
      await ensurePlaying();
      await shot('05-after-dialogs');
      out.dumpsSoFar = dialogDumps.length;
      return out;
    }

    async function scenarioScoreboard() {
      await ensurePlaying();
      await page.mouse.move(640, 650); // keep the pointer clear of the panel
      const obs = [];
      const tabStart = Date.now();
      await page.keyboard.down('Tab');
      try {
        for (let i = 0; i < config.tabHoldS; i++) {
          await sleep(1000);
          const localId = await page.evaluate(() => { try { return window.__opensaMp.mp.localPlayerId(); } catch { return null; } });
          const board = await page.evaluate(PG.scoreboardRead, localId);
          const hook = await page.evaluate(() => { try { const id = window.__opensaMp.mp.localPlayerId(); const row = window.__opensaMp.mp.playersOf().find((p) => p.id === id); return row ? (row.ping === undefined ? null : row.ping) : null; } catch { return null; } });
          obs.push({ tMs: Date.now() - tabStart, hook, dom: board && board.own ? board.own.ping : null, ownBy: board ? board.ownBy : null, rows: board ? board.rows : 0, ownName: board && board.own ? board.own.name : null, boardVisible: Boolean(board) });
          if (i === 4 || i === config.tabHoldS - 1) await shot('06-scoreboard-' + (i + 1) + 's');
        }
      } finally { await page.keyboard.up('Tab'); }
      for (const o of obs) pingObservations.push({ tMs: o.tMs, hook: o.hook, dom: o.dom, ownBy: o.ownBy, ownName: o.ownName });
      const verdict = P.pingVerdict(obs.map((o) => ({ tMs: o.tMs, hook: o.hook, dom: o.dom, ownBy: o.ownBy, ownName: o.ownName })), { nick: config.nick });
      log('scoreboard ping', verdict);
      return { observations: obs, verdict };
    }

    async function scenarioWeapons() {
      await ensurePlaying();
      const start = (await page.evaluate(PG.weaponRead));
      const taps = [];
      const sequence = [...Array(config.weaponTaps).fill('KeyE'), ...Array(config.weaponTaps).fill('KeyQ')];
      await shot('07-weapon-start');
      let fistShot = false;
      for (const code of sequence) {
        await holdKey(code, 150);
        await sleep(450);
        await page.evaluate(PG.weaponRead); // first read after a press can be one sample behind; discard
        await sleep(450);
        const read = await page.evaluate(PG.weaponRead);
        taps.push({ code, weapon: read.wire, hud: read.hud, at: new Date().toISOString() });
        log('weapon tap', taps[taps.length - 1]);
        if (read.wire === 0 && !fistShot) { fistShot = true; await shot('08-weapon-fists'); }
      }
      const everNonZero = (typeof start.wire === 'number' && start.wire > 0) || taps.some((t) => typeof t.weapon === 'number' && t.weapon > 0) || samples.some((r) => typeof r.weapon === 'number' && r.weapon > 0);
      const weaponOpts = { everNonZero, hudNames: [start.hud, ...taps.map((t) => t.hud)], grantEventSeen: result.weaponGrantEvents.length > 0 };
      const verdict = P.weaponCycleVerdict(taps.filter((t) => t.code === 'KeyE'), start.wire, weaponOpts);
      const reverse = P.weaponCycleVerdict(taps.filter((t) => t.code === 'KeyQ'), taps.filter((t) => t.code === 'KeyE').slice(-1)[0] ? taps.filter((t) => t.code === 'KeyE').slice(-1)[0].weapon : start.wire, weaponOpts);
      await shot('09-weapon-end');
      return { start, taps, verdict, reverse, reverseVerdict: reverse, hudNames: [...new Set(taps.map((t) => t.hud).filter(Boolean))] };
    }

    /**
     * Press a dialog button (0 = first, 1 = second) by a real click and verify the APP answered by the dialog-event counter
     * (a show or close event after the click), not by dialog id: the server may reuse an id. If the click produced no event,
     * try the documented key route (Enter = first button, Escape = second) once and record both, so a dead button is an app finding.
     */
    async function pressDialogButton(which) {
      const rec = { via: 'button click', responded: false };
      const total0 = (await state()).dialogEventsTotal;
      const geo = await page.evaluate(PG.dialogGeometry);
      const button = geo && geo.buttons[which];
      if (!button) { rec.error = 'dialog button ' + which + ' not found'; return rec; }
      rec.button = button.text.slice(0, 40);
      rec.target = { x: round(button.rect.cx, 1), y: round(button.rect.cy, 1) };
      rec.reaches = await page.evaluate(PG.probePoint, { x: button.rect.cx, y: button.rect.cy });
      rec.pointerLockedBefore = (await page.evaluate(PG.pointerState)).lockedTag; // null = not locked, else the tag of the locked element
      const clicksBefore = await page.evaluate(PG.dialogClicksRead);
      await realClick(button.rect.cx, button.rect.cy);
      rec.responded = Boolean(await waitFor(async () => (await state()).dialogEventsTotal > total0, 4000, 150));
      rec.clickCounters = P.diffDialogClicks(clicksBefore, await page.evaluate(PG.dialogClicksRead));
      rec.clickCause = P.interpretDialogClicks(rec.clickCounters, { lockedBefore: rec.pointerLockedBefore });
      result.dialogClickDiagnostics.push({ at: new Date().toISOString(), button: rec.button, pointerLockedBefore: rec.pointerLockedBefore, responded: rec.responded, counters: rec.clickCounters, cause: rec.clickCause, rawAfter: await page.evaluate(PG.dialogClicksRead) });
      if (!rec.responded) {
        const key = which === 0 ? 'Enter' : 'Escape';
        rec.fallback = { via: key + ' key (the dialog host owns the keyboard)', activeTag: (await chat()).activeTag };
        await holdKey(key, 150);
        rec.fallback.responded = Boolean(await waitFor(async () => (await state()).dialogEventsTotal > total0, 3000, 150));
      }
      rec.answered = rec.responded || Boolean(rec.fallback && rec.fallback.responded);
      return rec;
    }

    /** Always close any dialog this harness opened: Cancel (second button, else the only one) by real click, verify it is gone. */
    async function closeOpenDialogs() {
      const closed = [];
      for (let i = 0; i < 3; i++) {
        const st = await state();
        if (!st.dialog) return { closed, openAfter: false };
        const geo = await page.evaluate(PG.dialogGeometry);
        const which = geo && geo.buttons.length >= 2 ? 1 : 0;
        const press = await pressDialogButton(which);
        closed.push({ id: st.dialog.id, title: String(st.dialog.title).slice(0, 60), press });
        await sleep(400);
      }
      const still = await state();
      return { closed, openAfter: Boolean(still.dialog) };
    }

    /** After closing UI: no dialog, no selection mode, input available, and a 150 ms W tap really moves the player. */
    async function verifyCanMove() {
      const st = await state();
      const out = { dialogOpen: Boolean(st.dialog), selecting: Boolean(st.selectingTextdraw), inputAvailable: st.inputAvailable };
      if (out.dialogOpen || out.selecting) return { ...out, movedMetres: null, note: 'UI still open: no movement test' };
      await ensurePlaying();
      const before = await page.evaluate(PG.localPosition);
      await holdKey('KeyW', 150); await sleep(500);
      const after = await page.evaluate(PG.localPosition);
      out.movedMetres = before && after ? round(P.distance3(before.position, after.position), 2) : null;
      out.canMove = out.inputAvailable === true && out.movedMetres !== null && out.movedMetres > 0.05;
      return out;
    }

    /** Raw RPC 134 fields of EVERY shown textdraw (selectable or not) plus the overlay DOM, merged into textdraws-raw.json under `label`. */
    async function dumpTextdraws(label, { elementsFile = null } = {}) {
      const raw = await page.evaluate(PG.textdrawRawRead);
      if (process.env.UIF_RAW_CAPTURE === '1') fs.writeFileSync(path.join(outDir, 'textdraw-history.json'), JSON.stringify(await page.evaluate(() => window.__publicRunMeter?.tdHistory || []), null, 2));
      if (process.env.UIF_RAW_CAPTURE === '1') fs.writeFileSync(path.join(outDir, 'world-text-history.json'), JSON.stringify(await page.evaluate(() => ({ world: window.__publicRunMeter?.worldHistory || [], labels: window.__publicRunMeter?.labelHistory || [], materials: Array.from(window.__opensaMp?.mp?.objectMaterialsOf?.()?.entries() || []), currentLabels: Array.from(window.__opensaMp?.mp?.textLabelsOf?.()?.entries() || []) })), null, 2));
      const layer = await page.evaluate(PG.textdrawLayerDump);
      const draws = raw.draws.map((row) => P.normalizeRawTextdraw(row));
      const file = path.join(outDir, 'textdraws-raw.json');
      let all = {};
      try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first dump */ }
      const boxes = layer.found ? layer.children.filter((c) => c.kind === 'box').map((c) => ({ index: c.index, rect: c.rect, background: c.computedBackground })) : [];
      all[label] = { at: new Date().toISOString(), viewport: raw.viewport, count: draws.length, missingFieldsSeen: [...new Set(draws.flatMap((d) => d.missing))], draws, overlayRoot: layer.found ? { rect: layer.layerRect, style: layer.layerStyle, childCount: layer.childCount } : null, boxes };
      fs.writeFileSync(file, JSON.stringify(all, null, 2));
      if (elementsFile) fs.writeFileSync(path.join(outDir, elementsFile), JSON.stringify({ label, at: new Date().toISOString(), note: 'overlay DOM at the moment of the screenshot taken right after this dump', ...layer }, null, 2));
      log('textdraw dump', { label, draws: draws.length, boxes: boxes.length, overlayFound: layer.found, missing: all[label].missingFieldsSeen });
      return all[label];
    }

    async function nearestHitCentre(geo, label) {
      const align = P.alignTextdraws(geo.hits.map((h) => ({ key: h.key, rect: h.rect })), [{ text: label.text, rect: label.rect }]);
      const key = align.labels[0].nearest && align.labels[0].nearest.key;
      const hit = geo.hits.find((h) => h.key === key);
      return hit ? { key, x: hit.rect.x + hit.rect.width / 2, y: hit.rect.y + hit.rect.height / 2 } : null;
    }
    // function declaration (hoisted): scenarios run before this point in the block, a const here is a TDZ error
    function fingerprint(geo) { return geo.labels.map((l) => l.text).join('|') + '#' + geo.frames.map((f) => f.text).join('|') + '#' + geo.hits.map((h) => (h.info ? h.info.model : '')).join(','); }

    /**
     * Bring the follow-camera pitch back to the settled spawn pitch with REAL mouse-move deltas (pointer moves over a locked canvas tilt the view,
     * typically from about 32 degrees toward top-down). Feedback from the camera snapshot; skipped with a reason when a dialog/selection is open,
     * the camera is scripted, or the pitch does not respond (pointer not locked).
     */
    async function restoreCameraPitch(label) {
      const rec = { label, target: ctx.basePitch ?? 32, moves: [] };
      result.cameraPitchResets.push(rec);
      const st = await state();
      if (st.dialog || st.selectingTextdraw) { rec.skipped = 'dialog or selection open'; return rec; }
      await ensurePlaying();
      const read = async () => {
        const snap = await page.evaluate(() => { try { const c = window.__opensaCamera.snapshot(); return { position: c.position, target: c.target, script: c.script }; } catch { return null; } });
        return snap && !snap.script ? P.cameraPitchDeg(snap.position, snap.target) : null;
      };
      let pitch = await read();
      rec.before = pitch === null ? null : round(pitch, 1);
      if (pitch === null) { rec.skipped = 'pitch unreadable (scripted camera or no hook)'; return rec; }
      let last = null, stuck = 0;
      for (let i = 0; i < 8; i++) {
        const plan = P.nextPitchMove({ pitch, target: rec.target, last });
        if (plan.done) break;
        const y0 = ctx.mouse[1], y1 = Math.max(20, Math.min(780, y0 + plan.dy));
        if (y1 === y0) { rec.skipped = 'cursor at the viewport edge'; break; }
        await mouseTo(ctx.mouse[0], y1, 4); await sleep(200);
        const now = await read();
        rec.moves.push({ dy: y1 - y0, pitchBefore: round(pitch, 1), pitchAfter: now === null ? null : round(now, 1) });
        if (now === null) break;
        stuck = Math.abs(now - pitch) < 0.5 ? stuck + 1 : 0;
        if (stuck >= 2) { rec.skipped = 'the pitch does not respond to mouse moves (pointer not locked?)'; break; }
        last = { dy: y1 - y0, errorBefore: Math.abs(pitch - rec.target) };
        pitch = now;
      }
      rec.after = round(pitch, 1);
      return rec;
    }

    /** Leave textdraw selection mode: click the Close textdraw's hit box, and only if that fails the app's own cancel key (Escape). */
    async function leaveSelectionMode() {
      const attempts = [];
      let g = await page.evaluate(PG.textdrawGeometry);
      for (let i = 0; i < 2 && g.selecting; i++) {
        const close = g.hits.find((h) => h.info && /^\s*close\s*$/i.test(h.info.text));
        if (!close) break;
        await realClick(close.rect.x + close.rect.width / 2, close.rect.y + close.rect.height / 2);
        attempts.push({ via: 'Close hit box', key: close.key }); await sleep(1200);
        g = await page.evaluate(PG.textdrawGeometry);
      }
      if (g.selecting) { await ensurePlaying(); await page.keyboard.press('Escape'); attempts.push({ via: 'Escape key (app cancel key; may also pause the game)' }); await sleep(1200); }
      const left = !(await state()).selectingTextdraw;
      event('selection-mode-left', { left, attempts });
      return { left, attempts };
    }

    /** Always leaves selection mode afterwards (an earlier run left it open and the server then refused /teles: "close the menu first"). */
    async function scenarioSkins() {
      const out = { clicks: [] };
      try { await skinsBody(out); } catch (error) { out.error = String((error && error.message) || error); log('skins scenario error', out.error); if (aborted) throw error; }
      finally { out.leave = await leaveSelectionMode().catch((error) => ({ left: false, error: String((error && error.message) || error) })); out.leftSelectionMode = out.leave.left; out.closeDialogs = await closeOpenDialogs().catch((error) => ({ error: String((error && error.message) || error), openAfter: true })); }
      return out;
    }

    async function skinsBody(out) {
      const skinBefore = await page.evaluate(PG.localSkin);
      await sendChat('/skins');
      const began = await waitFor(async () => (await state()).selectingTextdraw, 10000, 250);
      out.selectionBegan = Boolean(began);
      if (!began) {
        await shot('10-skins-no-selection');
        out.chatTail = (await chat(8)).lines;
        // The server never opened textdraw selection within the window: record what it served instead
        // (a gating dialog left open? zero selectable textdraws? a chat refusal to the command?) so the
        // checklist grades this as a recorded server-side refusal instead of a client failure.
        const st = await state();
        const dump = await dumpTextdraws('skins-no-selection').catch((error) => ({ dumpError: String((error && error.message) || error) }));
        out.serverState = {
          waitedMs: 10000,
          dialog: st.dialog ? { id: st.dialog.id, style: st.dialog.style, title: st.dialog.title } : null,
          textdrawsShown: Array.isArray(dump.draws) ? dump.draws.length : null,
          selectableTextdraws: Array.isArray(dump.draws) ? dump.draws.filter((d) => d.selectable).length : null,
          textdrawTexts: Array.isArray(dump.draws) ? dump.draws.map((d) => d.text && d.text.view).filter((t) => t !== undefined && t !== '').slice(0, 40) : null,
          textdrawDumpError: dump.dumpError || null,
        };
        log('skins selection refused', { dialog: out.serverState.dialog, textdrawsShown: out.serverState.textdrawsShown, selectable: out.serverState.selectableTextdraws, chatTail: (out.chatTail || []).slice(-2) });
        return out;
      }
      await sleep(1000);
      const geo = await page.evaluate(PG.textdrawGeometry);
      out.geometry = { viewport: geo.viewport, layer: geo.layer, hits: geo.hits, labels: geo.labels, boxes: geo.boxes, frames: geo.frames };
      // only the labels that belong to a selectable textdraw's own text are compared (chat lines, watermarks, titles are ignored)
      out.alignment = P.alignOwnLabels(geo.hits.map((h) => ({ key: h.key, rect: h.rect, info: h.info })), geo.labels.map((l) => ({ text: l.text, rect: l.rect })));
      out.tilesCoveredByOtherUi = geo.hits.filter((h) => h.centreReaches.hitKey !== h.key).map((h) => ({ key: h.key, reaches: h.centreReaches }));
      out.rawDump = await dumpTextdraws('skins', { elementsFile: 'overlay-screenshot-elements.json' }).then((d) => ({ draws: d.count, boxes: d.boxes.length, missingFieldsSeen: d.missingFieldsSeen })).catch((error) => ({ error: String((error && error.message) || error) }));
      await shot('10-skins-grid');
      fs.writeFileSync(path.join(outDir, 'skins-geometry.json'), JSON.stringify(out.geometry, null, 2));
      log('skins alignment', { status: out.alignment.status, offsetLabels: out.alignment.offsetLabels, pairs: out.alignment.pairs, ignoredLabels: out.alignment.ignoredLabels, unlabelledHits: out.alignment.unlabelledHits.length, covered: out.tilesCoveredByOtherUi.length });

      const re = new RegExp(config.skinsNextLabel, 'i');
      const raw = await page.evaluate(PG.textdrawRawRead).catch(() => ({ draws: [] }));
      const spritePick = P.pickSpriteButton(geo.hits, raw.draws.map((row) => P.normalizeRawTextdraw(row)).filter(Boolean), re);
      const nextTarget = P.selectNextTextdraw(geo.labels, spritePick, re);
      const next = nextTarget?.kind === 'label' ? nextTarget.label : null;
      if (next) {
        const before = fingerprint(geo);
        const cx = next.rect.x + next.rect.width / 2, cy = next.rect.y + next.rect.height / 2;
        const reach = await page.evaluate(PG.probePoint, { x: cx, y: cy });
        await realClick(cx, cy); await sleep(1500);
        const after1 = await page.evaluate(PG.textdrawGeometry);
        const labelStep = { target: 'label centre', label: next.text, x: round(cx, 1), y: round(cy, 1), reaches: reach, pageChanged: fingerprint(after1) !== before, stillSelecting: after1.selecting };
        out.clicks.push(labelStep);
        await shot('11-skins-after-label-click');
        if (!labelStep.pageChanged && after1.selecting) {
          const near = await nearestHitCentre(after1, after1.labels.find((l) => l.text === next.text) || next);
          if (near) {
            const reach2 = await page.evaluate(PG.probePoint, { x: near.x, y: near.y });
            const beforeBox = fingerprint(after1);
            await realClick(near.x, near.y); await sleep(1500);
            const after2 = await page.evaluate(PG.textdrawGeometry);
            out.clicks.push({ target: 'nearest hit box centre', key: near.key, x: round(near.x, 1), y: round(near.y, 1), reaches: reach2, pageChanged: fingerprint(after2) !== beforeBox, stillSelecting: after2.selecting });
            await shot('12-skins-after-box-click');
          }
        }
      } else {
        // A sprite button is a
        // selectable txd:texture QUAD with a separate non-selectable label textdraw on top of it (Stunt Earth:
        // 'Next' over `ld_plan:tvbase`; the bare rightmost sprite there is a scrollbar knob, which the old
        // rightmost-first pick clicked with no effect). Pick the sprite by the label over it in the raw
        // textdraw dump, fall back to the rightmost selectable sprite, and click the sprite quad's own centre —
        // never the label geometry (label textdraws have no hit box or a huge degenerate one).
        const pick = nextTarget?.kind === 'sprite' ? nextTarget.pick : null;
        if (pick) {
          const target = pick.hit;
          const cx = target.rect.x + target.rect.width / 2, cy = target.rect.y + target.rect.height / 2;
          const before = fingerprint(geo);
          const reach = await page.evaluate(PG.probePoint, { x: cx, y: cy });
          await realClick(cx, cy); await sleep(1500);
          const after = await page.evaluate(PG.textdrawGeometry);
          out.clicks.push({ target: 'sprite quad centre', via: pick.via, label: pick.label, key: target.key, texture: target.info && target.info.text, x: round(cx, 1), y: round(cy, 1), reaches: reach, pageChanged: fingerprint(after) !== before, stillSelecting: after.selecting });
          await shot('11-skins-after-sprite-click');
        } else out.clicks.push({ target: 'next label', note: 'no label matching /' + config.skinsNextLabel + '/ and no sprite buttons among ' + geo.labels.map((l) => JSON.stringify(l.text)).join(',') });
      }

      const current = await page.evaluate(PG.textdrawGeometry);
      if (current.selecting) {
        const inside = (outer, c) => c.x >= outer.x && c.x <= outer.x + outer.width && c.y >= outer.y && c.y <= outer.y + outer.height;
        const centreOf = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
        const byOrder = (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x;
        // a skin tile is a model-preview (style 5) hit, else a hit whose centre lies in a drawn sprite/model frame
        const modelHits = current.hits.filter((h) => h.info && h.info.style === 5).sort(byOrder);
        const frameHits = current.hits.filter((h) => current.frames.some((f) => inside(f.rect, centreOf(h.rect)))).sort(byOrder);
        const tiles = modelHits.length ? modelHits : frameHits;
        const tile = tiles.find((h) => h.centreReaches.hitKey === h.key) || tiles[0];
        if (tile) {
          const x = tile.rect.x + tile.rect.width / 2, y = tile.rect.y + tile.rect.height / 2;
          const reach = await page.evaluate(PG.probePoint, { x, y });
          await realClick(x, y);
          const ended = await waitFor(async () => !(await state()).selectingTextdraw, 4000, 250);
          await sleep(800);
          const skinAfter = await page.evaluate(PG.localSkin);
          const tail = (await chat(8)).lines;
          out.clicks.push({ target: 'tile', key: tile.key, info: tile.info, x: round(x, 1), y: round(y, 1), reaches: reach, selectionEnded: Boolean(ended), skinBefore, skinAfter, skinChanged: skinBefore !== null && skinAfter !== null && skinBefore !== skinAfter, chatTail: tail });
          await shot('13-skins-after-tile-click');
        } else out.clicks.push({ target: 'tile', note: 'no model-preview (style 5) or frame-backed hit rect found' });
      }
      return out;
    }

    async function scenarioTeles() {
      const out = { levels: [], appFindings: [] };
      const before = await page.evaluate(PG.localPosition);
      if ((await state()).selectingTextdraw) out.leaveBefore = await leaveSelectionMode();
      if ((await state()).dialog) out.closeBefore = await closeOpenDialogs();
      let total = (await state()).dialogEventsTotal;
      // a NEW list dialog event after `since` (the server may reuse the dialog id, so ids prove nothing)
      const listDialogAfter = (since, timeoutMs = 10000) => waitFor(async () => { const st = await state(); return st.dialog && [2, 4, 5].includes(st.dialog.style) && st.dialogEventsTotal > since ? st : null; }, timeoutMs, 250);
      try {
        await sendChat(config.telesCommand);
        let previousRows = null;
        // the explicit --teles-path rows first; if the last answer opened another menu (Stunt Earth: a submenu), keep going and pick a LEAF row
        // (first non-navigation row, at most 3 more levels) so a real teleport happens and the position change can be judged
        for (let level = 0; level < config.telesPath.length + 3; level++) {
          const explicit = level < config.telesPath.length;
          const pick = explicit ? config.telesPath[level] : '#leaf';
          let s = await listDialogAfter(total, explicit ? 10000 : 4000);
          if (!s && !explicit) { out.leafMenuEnded = true; break; } // no further menu after the last answer: the teleport (if any) happened
          if (!s && level === 0 && /close the menu|menu first/i.test(((await chat(6)).lines || []).join(' '))) { // server refuses while another menu is open: close it and ask once more
            out.retriedAfterMenuRefusal = true; out.leaveBefore = await leaveSelectionMode(); total = (await state()).dialogEventsTotal; await sendChat(config.telesCommand); s = await listDialogAfter(total);
          }
          const entry = { level: level + 1, pick, shown: Boolean(s) };
          out.levels.push(entry);
          if (!s) { entry.error = 'no new list dialog within 10 s'; entry.chatTail = (await chat(6)).lines; break; }
          noteState(s, 'teles');
          const dump = await dumpDialog('teles-' + (level + 1));
          entry.title = s.dialog.title; entry.id = s.dialog.id; entry.style = s.dialog.style; entry.headers = dump.headers; entry.rows = dump.rows; entry.textVerdict = dump.verdict.status;
          entry.rowsSameAsPreviousLevel = previousRows !== null && JSON.stringify(previousRows) === JSON.stringify(dump.rows);
          previousRows = dump.rows;
          let geo = await page.evaluate(PG.dialogGeometry);
          const byIndex = /^#(\d+)$/.exec(pick);
          const leafPick = pick === '#leaf' ? P.pickLeafRowChecked(geo.rows.map((r) => r.text)) : null;
          const leaf = leafPick ? leafPick.index : null;
          if (pick === '#leaf') {
            entry.leaf = true; out.leafLevels = (out.leafLevels || 0) + 1; entry.leafSkipped = leafPick.skipped;
            if (leaf === null) { // every candidate is navigation or risky: stop the walk here and report instead of clicking something odd
              out.leafWalkStopped = { level: level + 1, reason: leafPick.allRisky ? 'every non-navigation row is destructive, privileged or priced' : 'no non-navigation row', skipped: leafPick.skipped, rows: dump.rows };
              out.appFindings.push({ kind: 'teles leaf walk stopped', ...out.leafWalkStopped });
              out.levels.pop(); // a deliberate stop is a report, not a failed level
              break;
            }
          }
          const wanted = pick === '#leaf' ? (leaf === null ? -1 : leaf) : byIndex ? (Number(byIndex[1]) < geo.rows.length ? Number(byIndex[1]) : -1) : geo.rows.findIndex((r) => r.text.toLowerCase().includes(pick.toLowerCase()));
          if (wanted < 0) { entry.error = 'row "' + pick + '" not among ' + geo.rows.length + ' rows' + (entry.rowsSameAsPreviousLevel ? ' (the list is identical to the previous level: the previous answer did not advance the menu)' : ''); break; }
          const answer = { at: new Date().toISOString(), phase: 'teles', id: s.dialog.id, style: s.dialog.style, title: s.dialog.title, row: null };
          result.dialogAnswers.push(answer);
          geo = await clickListRow(geo, wanted, answer, { prove: true });
          entry.rowClicked = answer.row; entry.decoys = answer.decoys;
          total = (await state()).dialogEventsTotal;
          entry.press = await pressDialogButton(0);
          answer.press = entry.press;
          entry.usedEnterFallback = Boolean(entry.press.answered && !entry.press.responded);
          entry.ok = Boolean(answer.row && answer.row.selectedAfterClick && answer.row.provedRealClick !== false && entry.press.responded);
          if (!entry.press.responded) out.appFindings.push({ kind: 'dialog button click produced no dialog event' + (entry.usedEnterFallback ? ' (Enter fallback answered)' : ''), level: level + 1, pointerLockedBefore: entry.press.pointerLockedBefore, cause: entry.press.clickCause, press: entry.press });
          if (entry.usedEnterFallback) entry.error = 'the real button click did not answer the dialog; only the Enter fallback did';
          if (!entry.press.answered) { entry.error = 'the dialog did not respond to the button click or the Enter key'; break; }
          await sleep(600);
        }
        await sleep(2500);
      } finally {
        out.closeDialogs = await closeOpenDialogs().catch((error) => ({ error: String((error && error.message) || error), openAfter: true }));
      }
      const after = await page.evaluate(PG.localPosition);
      out.positionBefore = before && before.position; out.positionAfter = after && after.position;
      out.healthAfter = after ? after.health : null;
      out.moved = Boolean(before && after && P.distance3(before.position, after.position) > 50);
      out.movedMetres = before && after ? round(P.distance3(before.position, after.position), 1) : null;
      out.ui = await verifyCanMove().catch((error) => ({ error: String((error && error.message) || error) }));
      await ensurePlaying();
      await shot('14-after-teles');
      if (process.env.UIF_JUMP_DRIVE === '1' && config.host === '94.23.145.137' && out.moved) {
        const probe = out.jumpDrive = { approach: [], samples: [] };
        const sample = () => page.evaluate(() => ({
          at: Date.now(), character: window.__opensaMp?.character?.(),
          enter: window.__opensaMp?.enterState?.(),
          vehicle: window.__opensaVehicles?.snapshot?.().active ?? null,
          session: window.__opensaMp?.session?.(),
        }));
        try {
          await ensurePlaying();
          for (let i = 0; i < 18; i++) {
            const info = await page.evaluate(() => {
              const mp = window.__opensaMp; const me = mp.character().position; const camera = window.__opensaCamera?.snapshot?.();
              const cars = Array.from(mp.mp.vehiclesOf().values()).filter((v) => v.Position).map((v) => ({ id: v.VehicleID, model: v.ModelID, pos: v.Position, gap: Math.hypot(v.Position.x-me[0], v.Position.y-me[1], v.Position.z-me[2]) })).sort((a,b) => a.gap-b.gap);
              const car = cars[0]; const view = camera ? Math.atan2(camera.target[1]-camera.position[1], camera.target[0]-camera.position[0]) : null;
              const bearing = car ? Math.atan2(car.pos.y-me[1], car.pos.x-me[0]) : null;
              const rel = view === null || bearing === null ? null : Math.atan2(Math.sin(bearing-view), Math.cos(bearing-view));
              return { me, car, rel, enter: mp.enterState(), active: window.__opensaVehicles?.snapshot?.().active ?? null };
            });
            probe.approach.push(info); save();
            if (info.enter?.seated && info.active) { probe.seated = true; break; }
            if (!info.car || info.car.gap > 25 || (await state()).connection !== 'online') break;
            if (info.enter?.busy) { await sleep(800); continue; }
            if (info.car.gap <= 4.0) { await holdKey('Enter', 150); await sleep(1000); continue; }
            const rel = info.rel ?? 0;
            const key = Math.abs(rel) <= Math.PI/4 ? 'KeyW' : Math.abs(rel) >= 3*Math.PI/4 ? 'KeyS' : rel > 0 ? 'KeyA' : 'KeyD';
            await holdKey(key, 400); await sleep(150);
          }
          await shot('20-jump-approach');
          if (probe.seated) {
            probe.samples.push(await sample());
            probe.textdrawAtSeat = await dumpTextdraws('uif-driving').catch((error) => ({ error: String(error) }));
            save();
            await page.keyboard.down('KeyW');
            try {
              for (let i = 0; i < 48; i++) {
                await sleep(500); probe.samples.push(await sample()); save();
                if ([3,7,15,23,31,39,47].includes(i)) await shot('21-jump-drive-' + (i+1));
                const last = probe.samples.at(-1);
                if (last?.session?.connection === 'closed' || !last?.enter?.seated) break;
              }
            } finally { await page.keyboard.up('KeyW'); }
            await sleep(1000); probe.samples.push(await sample()); await shot('22-jump-end');
            await dumpTextdraws('uif-driving-end');
          } else probe.note = 'could not establish a seated vehicle; no driving claimed';
        } catch (error) { probe.error = String(error?.stack || error); await page.keyboard.up('KeyW').catch(() => {}); await shot('20-jump-error').catch(() => {}); }
        save();
      }
      return out;
    }

    async function scenarioSustain() {
      // a dialog or selection left open would turn the whole sustain into a menu-screen measurement: close it first, and say so
      const startUi = { selectingBefore: Boolean((await state()).selectingTextdraw), dialogBefore: Boolean((await state()).dialog) };
      if (startUi.selectingBefore) startUi.leave = await leaveSelectionMode().catch((error) => ({ error: String((error && error.message) || error) }));
      if (startUi.dialogBefore) startUi.closeDialogs = await closeOpenDialogs().catch((error) => ({ error: String((error && error.message) || error) }));
      startUi.after = await verifyCanMove().catch((error) => ({ error: String((error && error.message) || error) }));
      await ensurePlaying();
      ctx.sustainAt = Date.now();
      ctx.phase = 'sustain'; mark('phase-boundary');
      const end = ctx.sustainAt + config.sustainMinutes * 60 * 1000;
      let nextActivity = ctx.sustainAt + config.sustainActivityS * 1000, nextShot = ctx.sustainAt + 120000, nextNudge = config.sustainNudgeS > 0 ? ctx.sustainAt + config.sustainNudgeS * 1000 : Infinity, offline = 0;
      await shot('15-sustain-start');
      while (Date.now() < end) {
        assertLive();
        const s = await state();
        if (s.connection !== 'online') { offline++; if (offline >= 4) { result.endedEarly = { reason: 'connection left online', connection: s.connection, session: s.session, detail: s.detail, afterMs: Date.now() - ctx.sustainAt }; event('sustain-ended-early', result.endedEarly); if (s.detail) result.closeDetails.push(s.detail); break; } } else offline = 0;
        if (Date.now() >= nextShot) { nextShot += 120000; await shot('16-sustain-' + Math.round((Date.now() - ctx.sustainAt) / 60000) + 'min'); }
        if (config.sustainActivity && Date.now() >= nextActivity) { nextActivity += config.sustainActivityS * 1000; await sustainActivityStep(s); }
        if (Date.now() >= nextNudge) { nextNudge += config.sustainNudgeS * 1000; await mouseTo(ctx.mouse[0] + 4, ctx.mouse[1], 2); mark('nudge'); }
        await sleep(500);
      }
      await shot('17-sustain-end').catch(() => {});
      const onlineSeconds = sustainRows.filter((r) => r.connection === 'online').length;
      const dialogOpenSeconds = sustainRows.filter((r) => r.dialogOpen).length, selectingSeconds = sustainRows.filter((r) => r.selecting).length;
      return { requestedMinutes: config.sustainMinutes, endedEarly: result.endedEarly || null, startUi, dialogOpenSeconds, selectingSeconds, activity: { enabled: config.sustainActivity, intervalS: config.sustainActivityS, actions: sustainActions }, onlineSeconds, observedSeconds: sustainRows.length, closeDetail: result.endedEarly ? result.endedEarly.detail : null };
    }

    /** One light REAL input action (150 ms W/S tap alternating, plus a small mouse move), skipped while a dialog or selection is open. */
    async function sustainActivityStep(s) {
      const n = sustainActions.length;
      const row = { at: new Date().toISOString(), n };
      if (s.dialog || s.selectingTextdraw) { row.skipped = s.dialog ? 'dialog open' : 'selection mode'; sustainActions.push(row); return; }
      mark('activity');
      const code = n % 2 === 0 ? 'KeyW' : 'KeyS';
      await holdKey(code, 150);
      await mouseTo(ctx.mouse[0] + (n % 4 < 2 ? 12 : -12), ctx.mouse[1], 3);
      row.key = code; sustainActions.push(row);
    }

    // ----- sampler (1 Hz)
    function startSampler() {
      return (async () => {
        let next = Date.now() + 1000;
        while (!ctx.stop) {
          const delay = next - Date.now();
          if (delay > 0) await sleep(delay);
          if (ctx.stop) break;
          try { await sampleOnce(); } catch (error) { result.samplerError = String((error && error.message) || error); log('sampler stopped', result.samplerError); break; }
          next += 1000;
          if (next < Date.now()) { ctx.slipped++; next = Date.now() + 1000; }
        }
      })();
    }
    async function sampleOnce() {
      const t = Date.now();
      const raw = await page.evaluate(PG.pageSample);
      const probeStats = config.workerProbe ? await readWorkerStats() : null;
      const dtS = ctx.prevSampleAt ? (t - ctx.prevSampleAt) / 1000 : null;
      const rate = (now, prev) => (dtS && prev !== null && prev !== undefined ? round((now - prev) / dtS, 1) : null);
      const wc = raw.workerCum, prevW = ctx.prevWorker;
      for (const e of raw.events || []) {
        const row = { ...e, tConnectMs: ctx.connectAt ? e.t - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? e.t - ctx.spawnAt : null };
        if (e.kind === 'camera' || e.kind === 'spectate') { result.cameraEvents.push(row); log('camera/spectate-event', P.describeCameraEvent(row), 'tSpawnMs=' + row.tSpawnMs); }
        else if (e.kind === 'playerEffect') { if (['weapon', 'ammo', 'armedWeapon'].includes(e.type) && e.data && typeof e.data.weapon === 'number' && e.data.weapon > 0 && result.weaponGrantEvents.length < 50) result.weaponGrantEvents.push({ type: e.type, weapon: e.data.weapon, ammo: e.data.ammo ?? null, tConnectMs: row.tConnectMs }); if (e.type === 'spawn') result.spawnEffects.push({ t: e.t, tConnectMs: row.tConnectMs }); log('player-effect', e.type, 'tConnectMs=' + row.tConnectMs); }
        else log('event', e.kind, e.type, 'tConnectMs=' + row.tConnectMs);
      }
      for (const s of raw.soundEvents || []) {
        const row = { ...s, tConnectMs: ctx.connectAt ? s.t - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? s.t - ctx.spawnAt : null };
        if (result.soundEvents.length < 1000) result.soundEvents.push(row);
        log('sound-event', 'id=' + s.soundId, 'pos=' + JSON.stringify(s.pos), 'tConnectMs=' + row.tConnectMs);
      }
      if (raw.soundEventsDropped) result.soundEventsDropped = raw.soundEventsDropped;
      for (const t of raw.soundTotals || []) {
        const prev = result.soundRanking.find((r) => r.soundId === t.soundId);
        if (prev) prev.count = Math.max(prev.count, t.count);
        else { result.soundRanking.push({ soundId: t.soundId, count: t.count, firstSeenAt: new Date(t.firstSeenAt).toISOString(), tConnectMs: ctx.connectAt ? t.firstSeenAt - ctx.connectAt : null }); log('sound-first-seen', 'id=' + t.soundId); }
      }
      if (raw.soundTotals && raw.soundTotals.length) result.soundRanking.sort((a, b) => b.count - a.count || a.soundId - b.soundId);
      for (const d of raw.dialogEvents || []) if (!d.closed) log('dialog-event', JSON.stringify({ id: d.id, style: d.style, title: d.title.slice(0, 80), cls: P.classifyText(d.title + ' ' + d.body) }));
      const stats = probeStats && !probeStats.error ? P.parseReceiveStats(probeStats) : null;
      if (stats) receiveSeries.push({ tMs: t, source: 'worker-probe', ...stats });
      for (const msg of raw.netStatsMsgs || []) { const parsed = P.parseReceiveStats(msg.payload); if (parsed) receiveSeries.push({ tMs: msg.t, source: 'worker-event', ...parsed }); }
      const cameraRef = raw.cameraSnap ? P.cameraReference(raw.cameraSnap.position, raw.cameraSnap.target, raw.destination) : { placeholder: false, dist: null, source: null };
      const row = {
        t, at: new Date(t).toISOString(), tConnectMs: ctx.connectAt ? t - ctx.connectAt : null, tSpawnMs: ctx.spawnAt ? t - ctx.spawnAt : null, tSustainMs: ctx.sustainAt ? t - ctx.sustainAt : null, phase: ctx.phase, marks: ctx.markNext.splice(0), dtS: round(dtS, 3),
        connection: raw.connection, session: raw.session, detail: raw.detail, hidden: raw.hidden, focused: raw.focused,
        frames: raw.frames ? { count: raw.frames.length, fps: dtS ? round(raw.frames.length / dtS, 1) : null, ...(() => { const s = P.stats(raw.frames); return { p50: s.p50, p95: s.p95, p99: s.p99, max: s.max, over33: raw.frames.filter((v) => v > 33.4).length, over50: raw.frames.filter((v) => v > 50).length, over100: raw.frames.filter((v) => v > 100).length }; })() } : null,
        longTasks: raw.longTaskDurations ? { count: raw.longTaskDurations.length, totalMs: raw.longTaskDurations.reduce((a, b) => a + b, 0), maxMs: raw.longTaskDurations.reduce((a, b) => Math.max(a, b), 0) } : null,
        heapMB: raw.heap ? round(raw.heap.used / 1048576, 1) : null, entities: raw.entities, streamed: raw.streamed, local: raw.local, weapon: raw.weapon, selfPing: raw.selfPing, selecting: raw.selecting, dialog: raw.dialog,
        cameraSnap: raw.cameraSnap, cameraDistToPlayer: raw.cameraDist, cameraPitchDeg: raw.cameraSnap && !raw.cameraSnap.script ? (() => { const v = P.cameraPitchDeg(raw.cameraSnap.position, raw.cameraSnap.target); return v === null ? null : Math.round(v * 10) / 10; })() : null, cameraDistEffective: cameraRef.dist === null ? null : Math.round(cameraRef.dist * 10) / 10, cameraRefSource: cameraRef.source, positionPlaceholder: cameraRef.placeholder, destination: raw.destination, pointerLocked: raw.pointerLocked, cameraScript: raw.cameraSnap && raw.cameraSnap.script, cameraTracked: raw.cameraTracked,
        raknet: stats || (probeStats && probeStats.error ? { error: probeStats.error } : null),
        workerMsgsPerS: wc && prevW ? rate(wc.total, prevW.total) : null,
        workerMsgsByKeyPerS: wc && prevW && dtS ? Object.fromEntries(Object.entries(wc.byKey).map(([k, v]) => [k, round((v - (prevW.byKey[k] || 0)) / dtS, 1)]).filter(([, v]) => v > 0)) : null,
        workerItemsPerS: wc && prevW && dtS ? Object.fromEntries(Object.entries(wc.items).map(([k, v]) => [k, round((v - (prevW.items[k] || 0)) / dtS, 1)]).filter(([, v]) => v > 0)) : null,
        netIn: config.netObserve ? { framesPerS: ctx.prevNet ? rate(ctx.netFrames, ctx.prevNet.frames) : null, bytesPerS: ctx.prevNet ? rate(ctx.netBytes, ctx.prevNet.bytes) : null, outBytesPerS: ctx.prevNet ? rate(ctx.netOutBytes, ctx.prevNet.outBytes) : null, totalInBytes: ctx.netBytes } : null,
        hookErrors: raw.hookErrors.length ? raw.hookErrors : undefined,
      };
      ctx.prevWorker = wc; ctx.prevSampleAt = t; ctx.prevNet = { frames: ctx.netFrames, bytes: ctx.netBytes, outBytes: ctx.netOutBytes };
      samples.push(row);
      fs.appendFileSync(path.join(outDir, 'samples.jsonl'), JSON.stringify(row) + '\n');
      if (ctx.sustainAt) sustainRows.push({ tSustainMs: row.tSustainMs, connection: row.connection, dialogOpen: Boolean(row.dialog), selecting: Boolean(row.selecting), heapMB: row.heapMB, workerMsgsPerS: row.workerMsgsPerS, netFramesPerS: row.netIn ? row.netIn.framesPerS : null, frameDeltas: raw.frames || [], marked: row.marks.length > 0 });
      cameraWatch(row);
    }
    /** Camera status line every N s and a live flag: distance above the threshold for MORE than the grace period. */
    function cameraWatch(row) {
      const dist = row.cameraDistEffective ?? row.cameraDistToPlayer; // measured to the destination target while the local position is a placeholder
      if (ctx.spawnAt && row.t - ctx.lastCamLogAt >= config.cameraLogIntervalS * 1000) {
        ctx.lastCamLogAt = row.t;
        const tracked = row.cameraTracked && row.cameraTracked.position ? JSON.stringify(row.cameraTracked.position) : 'none';
        log('camera', 'dist=' + dist + ' m script=' + row.cameraScript + ' tracked=' + tracked + ' tSpawn=' + row.tSpawnMs + ' ms', dist > config.cameraThresholdM ? 'FAR' : 'ok');
      }
      if (!ctx.spawnAt) return;
      if (typeof dist === 'number' && dist > config.cameraThresholdM) {
        if (ctx.farSince === null) ctx.farSince = row.t;
        if (!ctx.farFlagged && row.t - ctx.farSince > config.cameraGraceS * 1000) {
          ctx.farFlagged = true;
          const flag = { at: new Date(row.t).toISOString(), tSpawnMs: row.tSpawnMs, distM: dist, script: row.cameraScript, phase: row.phase };
          result.cameraFlags.push(flag); event('CAMERA-FAR-FLAG', flag);
          if (ctx.flagShots < 3) { ctx.flagShots++; void page.screenshot({ path: path.join(outDir, 'flag-camera-far-' + ctx.flagShots + '.png') }).then(() => result.screenshots.push({ file: 'flag-camera-far-' + ctx.flagShots + '.png', at: new Date().toISOString(), phase: row.phase })).catch(() => {}); }
        }
      } else { ctx.farSince = null; ctx.farFlagged = false; }
    }
  } catch (error) {
    result.outcome = error instanceof RunError ? error.outcome : 'error';
    result.failure = String((error && error.stack) || error);
    log('FAILED', result.outcome, error && error.message);
    try { if (page && !page.isClosed()) { result.failureState = await page.evaluate(PG.readState).catch(() => null); await page.screenshot({ path: path.join(outDir, 'failure.png') }).then(() => result.screenshots.push({ file: 'failure.png', at: new Date().toISOString() })).catch(() => {}); } } catch { /* page gone */ }
  } finally {
    ctx.stop = true;
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (sampler) await sampler.catch(() => {});
    const td = { startedAt: new Date().toISOString(), disconnectClicked: false, disconnectedCleanly: null, closedBy: 'teardown did not reach the disconnect step (page closed or already gone)' };
    try {
      if (page && !page.isClosed()) {
        // never Enter or KeyT: chat/dialog submit on keyup, and a focused password or chat field must not receive one
        for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'Space', 'Tab']) await page.keyboard.up(code).catch(() => {});
        const s = await page.evaluate(PG.readState).catch(() => null);
        const lock = await page.evaluate(PG.pointerState).catch(() => null);
        const pre = { connection: s && s.connection, session: s && s.session, detail: s && s.detail, dialogOpen: Boolean(s && s.dialog), selecting: Boolean(s && s.selectingTextdraw), pointerLockedTag: lock && lock.lockedTag };
        const click = { attempted: false, clicked: false };
        let after = null;
        if (s && s.connection && s.connection !== 'closed') {
          // a dialog (modal backdrop) or a held pointer lock stops the real click from reaching the button: clear what the harness can clear first
          if (pre.dialogOpen && closeDialogsFn) td.closeDialogsBeforeDisconnect = await closeDialogsFn().catch((error) => ({ error: String((error && error.message) || error) }));
          // the canvas holds the pointer lock: a real click would be retargeted to it. Release it first (exitPointerLock, then Escape once only if no dialog/chat is open)
          td.pointerRelease = { before: pre.pointerLockedTag, steps: [] };
          let triedExit = false;
          for (let i = 0; i < 3; i++) {
            const lockNow = await page.evaluate(PG.pointerState).catch(() => ({ lockedTag: null }));
            const rs = await page.evaluate(PG.readState).catch(() => ({}));
            const ch = await page.evaluate(PG.chatState, 1).catch(() => ({}));
            const ov = await page.evaluate(PG.uiOverlayState).catch(() => ({ open: false }));
            const plan = P.planPointerRelease({ lockedTag: lockNow.lockedTag, dialogOpen: Boolean(rs.dialog), chatFocused: Boolean(ch.chatFocused), selecting: Boolean(rs.selectingTextdraw), menuOpen: Boolean(ov.open), triedExit });
            td.pointerRelease.steps.push(plan.action + ': ' + plan.reason);
            if (plan.action === 'exit') { await page.evaluate(() => { try { document.exitPointerLock(); } catch { /* none */ } }).catch(() => {}); triedExit = true; await sleep(300); } else if (plan.action === 'escape') { await page.keyboard.press('Escape').catch(() => {}); triedExit = true; await sleep(500); } else break;
          }
          td.pointerRelease.after = (await page.evaluate(PG.pointerState).catch(() => ({ lockedTag: 'unknown' }))).lockedTag;
          const button = page.getByRole('button', { name: /^(Disconnect|Cancel( retry)?)$/ });
          click.buttonVisible = await button.isVisible().catch(() => false);
          if (click.buttonVisible) {
            click.attempted = true;
            click.buttonName = await button.first().innerText().catch(() => null);
            await button.click({ timeout: 5000 }).then(() => { click.clicked = true; }).catch((error) => { click.error = String((error && error.message) || error).split('\n')[0].slice(0, 200); });
          } else click.reason = 'button not visible';
          for (let i = 0; i < 40; i++) { after = await page.evaluate(PG.readState).catch(() => null); if (after && after.connection === 'closed') break; await sleep(250); }
        }
        const afterLock = await page.evaluate(PG.pointerState).catch(() => null);
        const afterView = after ? { connection: after.connection, session: after.session, detail: after.detail, dialogOpen: Boolean(after.dialog), pointerLockedTag: afterLock && afterLock.lockedTag } : (pre.connection === 'closed' ? null : { connection: 'unknown' });
        td.pre = pre; td.click = click; td.after = afterView;
        Object.assign(td, P.classifyDisconnect({ pre, click, after: afterView }));
      }
    } catch (error) { td.error = String((error && error.message) || error); }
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
    if (profile) {
      try { const pids = execFileSync('pgrep', ['-f', profile], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((pid) => pid !== process.pid); td.leftoverPids = pids; for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } } catch { td.leftoverPids = []; }
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      td.profileRemoved = !fs.existsSync(profile);
    }
    if (caffeinate.exitCode === null && caffeinate.signalCode === null) caffeinate.kill('SIGTERM');
    await sleep(100);
    td.caffeinateStopped = caffeinate.exitCode !== null || caffeinate.signalCode !== null || caffeinate.killed;
    td.bridgeNote = 'the configured transport service is not owned by this harness';
    td.finishedAt = new Date().toISOString();
    result.teardown = td;
    process.removeListener('exit', hardKill); for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(sig, onSignal);
    result.finishedAt = new Date().toISOString();
    const after = sourceHashes();
    fs.writeFileSync(path.join(outDir, 'source-hashes-after.json'), JSON.stringify(after, null, 2));
    const before = JSON.parse(fs.readFileSync(path.join(outDir, 'source-hashes-before.json'), 'utf8'));
    result.hashDrift = Object.keys({ ...before, ...after }).filter((name) => before[name] !== after[name]);
    result.driftDetails = P.driftDetails(before, after);
    finalize();
    save();
    logStream.end();
  }

  function finalize() {
    const spawnAt = ctx.spawnAt;
    // the camera distance only counts while the camera is NOT scripted: a server-scripted camera is legitimately far from the player
    const camSamples = samples.map((r) => ({ tMs: r.t, dist: r.cameraScript ? null : (r.cameraDistEffective ?? r.cameraDistToPlayer), script: r.cameraScript }));
    const pixelShots = ['02-spawn+1.5s', '03-spawn+10s', '04-spawn+end'].map((name) => { const img = readPng(path.join(outDir, name + '.png')); const c = img ? P.classifyImage(img) : null; return c ? { name, ...c } : { name, classification: null }; });
    const pixels = { available: pixelShots.some((x) => x.classification), shots: pixelShots, verdict: P.spawnPixelsVerdict(pixelShots) };
    fs.writeFileSync(path.join(outDir, 'pixel-analysis.json'), JSON.stringify(pixels, null, 2));
    const placeholder = { ...P.placeholderSummary(samples.map((r) => ({ tMs: r.t, placeholder: r.positionPlaceholder, destSource: r.destination && r.destination.source })), { spawnAtMs: spawnAt }), destination: P.destinationTiming(samples.map((r) => ({ tMs: r.t, state: r.destination && r.destination.state })), { spawnAtMs: spawnAt }) };
    const firstSpawn = P.firstSpawnWorldVerdict(camSamples, { spawnAtMs: spawnAt, watchS: config.spawnWatchS, thresholdM: config.cameraThresholdM, minDurationS: config.cameraGraceS });
    const respawns = result.spawnEffects.filter((e) => spawnAt && e.t > spawnAt + 5000).map((e) => ({ tConnectMs: e.tConnectMs, verdict: P.firstSpawnWorldVerdict(camSamples, { spawnAtMs: e.t, watchS: 15, thresholdM: config.cameraThresholdM, minDurationS: config.cameraGraceS }) }));
    const farEpisodes = P.cameraFarEpisodes(camSamples, { thresholdM: config.cameraThresholdM, minDurationS: config.cameraGraceS, fromMs: spawnAt ?? Infinity });
    const receive = P.summarizeReceiveStats(receiveSeries);
    if (config.workerProbe && result.workerProbe.status !== 'attached') result.workerProbe.status = result.workerProbe.workers.length ? 'failed' : 'no-worker-seen';
    const minutes = P.minuteBuckets(sustainRows);
    const sustainVerdict = sustainRows.length ? P.sustainedVerdict(sustainRows, { minSeconds: config.sustainMinutes * 60 - 5, closeDetails: result.closeDetails }) : null;
    const pingResult = result.scenarios.scoreboard && result.scenarios.scoreboard.verdict ? result.scenarios.scoreboard.verdict : null;
    const evidence = {
      placeholder,
      spawn: { verdict: firstSpawn, pixels, respawns, farEpisodes, spawnAtMs: spawnAt, cameraEventCount: result.cameraEvents.length, cameraFlags: result.cameraFlags },
      ping: { ran: Boolean(result.scenarios.scoreboard && result.scenarios.scoreboard.ran), error: result.scenarios.scoreboard && result.scenarios.scoreboard.error, verdict: pingResult },
      skins: result.scenarios.skins || null, teles: result.scenarios.teles || null,
      weapons: { ran: Boolean(result.scenarios.weapons && result.scenarios.weapons.ran), error: result.scenarios.weapons && result.scenarios.weapons.error, verdict: result.scenarios.weapons && result.scenarios.weapons.verdict, reverse: result.scenarios.weapons && result.scenarios.weapons.reverse },
      dialogs: dialogDumps.map((d) => ({ index: d.index, phase: d.phase, title: d.title, status: d.verdict.status, reason: d.verdict.reason, cyrillic: d.serverClass.cyrillic, latin: d.serverClass.latin, screenshot: d.screenshot })),
      sustained: { ran: Boolean(result.scenarios.sustain && result.scenarios.sustain.ran), requestedMinutes: config.sustainMinutes, endedEarly: result.endedEarly || null, onlineSeconds: result.scenarios.sustain && result.scenarios.sustain.onlineSeconds, observedSeconds: result.scenarios.sustain && result.scenarios.sustain.observedSeconds, dialogOpenSeconds: result.scenarios.sustain && result.scenarios.sustain.dialogOpenSeconds, selectingSeconds: result.scenarios.sustain && result.scenarios.sustain.selectingSeconds, activity: result.scenarios.sustain && result.scenarios.sustain.activity, error: result.scenarios.sustain && result.scenarios.sustain.error, verdict: sustainVerdict, receive, workerProbe: result.workerProbe.status },
    };
    result.checklist = P.markTainted(P.buildChecklist(evidence), result.driftDetails);
    result.appFindings = P.collectAppFindings(evidence);
    for (const d of result.dialogClickDiagnostics) if (d.cause && ['retargeted-by-lock', 'lost-on-button', 'clicked-elsewhere'].includes(d.cause.cause) && !d.responded) result.appFindings.push({ kind: 'dialog click diagnostic: ' + d.cause.cause, detail: d.cause.detail, button: d.button, pointerLockedBefore: d.pointerLockedBefore });
    result.summary = {
      note: 'Automatic verdicts are pre-checks; open every screenshot listed per item.',
      connectToSpawnMs: spawnAt && ctx.connectAt ? spawnAt - ctx.connectAt : null,
      placeholder, camera: { firstSpawn, respawns, farEpisodes, flags: result.cameraFlags, events: result.cameraEvents.length, spawnEffects: result.spawnEffects.length },
      sustained: { verdict: sustainVerdict, minutes, receive, endedEarly: result.endedEarly || null, closeReason: result.closeDetails.length ? result.closeDetails[result.closeDetails.length - 1] : null, closeDetails: result.closeDetails, finalSamples: P.finalWindow(samples, 60),
        frameMs: P.stats(sustainRows.filter((r) => !r.marked).flatMap((r) => r.frameDeltas)), heapMB: P.stats(sustainRows.map((r) => r.heapMB)), workerMsgsPerS: P.stats(sustainRows.map((r) => r.workerMsgsPerS)) },
      dialogDumps: dialogDumps.length, consoleCounts: result.console.counts, pageErrors: result.pageErrors.length, requestFailures: result.requestFailures.length, scenarios: Object.fromEntries(Object.entries(result.scenarios).map(([k, v]) => [k, v.error ? 'error: ' + v.error : 'ran'])),
    };
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ outcome: result.outcome, checklist: result.checklist, appFindings: result.appFindings, drift: { count: (result.driftDetails || []).length, tainted: (result.driftDetails || []).length > 0, files: result.driftDetails || [] }, dialogClickDiagnostics: result.dialogClickDiagnostics, hookSnapshots: result.hookSnapshots, cameraPitchResets: result.cameraPitchResets, basePitch: result.basePitch, pixels, teardown: result.teardown, placeholder, summary: result.summary, screenshots: result.screenshots.map((s) => s.file), dialogDumps: dialogDumps.map((d) => ({ index: d.index, phase: d.phase, title: d.title, verdict: d.verdict, screenshot: d.screenshot })) }, null, 2));
    fs.writeFileSync(path.join(outDir, 'dialogs.json'), JSON.stringify(dialogDumps, null, 2));
    fs.writeFileSync(path.join(outDir, 'sound-ranking.json'), JSON.stringify({
      note: 'every PlayerPlaySound (RPC 16) SoundID the session received (mp.onSound, same stream playServerSound consumes), ranked by count; which ids the client plays vs stays silent on is decided by opensa-main/packages/game/src/plugins/mp/server-sounds.ts (25 evidenced ids) and analysed in the run README',
      totalIds: result.soundRanking.length, totalSounds: result.soundRanking.reduce((a, r) => a + r.count, 0),
      ranked: result.soundRanking, rawEvents: result.soundEvents, rawEventsDropped: result.soundEventsDropped || 0,
    }, null, 2));
    fs.writeFileSync(path.join(outDir, 'ping-observations.json'), JSON.stringify(pingObservations, null, 2));
    fs.writeFileSync(path.join(outDir, 'receive-stats.jsonl'), receiveSeries.map((r) => JSON.stringify(r)).join('\n') + (receiveSeries.length ? '\n' : ''));
    fs.writeFileSync(path.join(outDir, 'sustain-minutes.json'), JSON.stringify(minutes, null, 2));
    fs.writeFileSync(path.join(outDir, 'drift.json'), JSON.stringify({ count: (result.driftDetails || []).length, files: result.driftDetails || [] }, null, 2));
    fs.writeFileSync(path.join(outDir, 'final-60s.json'), JSON.stringify({ closeReason: result.closeDetails.length ? result.closeDetails[result.closeDetails.length - 1] : null, endedEarly: result.endedEarly || null, samples: P.finalWindow(samples, 60) }, null, 2));
    console.log('\nCHECKLIST (automatic pre-checks; inspect every screenshot)');
    for (const item of result.checklist) console.log('  [' + item.auto.toUpperCase().padEnd(8) + ']' + (item.tainted ? '[TAINTED]' : '') + ' ' + item.id + ' ' + item.title + ': ' + item.detail);
    if (result.endedEarly || result.closeDetails.length) console.log('  CONNECTION CLOSE: ' + (result.closeDetails[result.closeDetails.length - 1] || (result.endedEarly && result.endedEarly.detail) || '?') + (result.endedEarly ? ' after ' + Math.round(result.endedEarly.afterMs / 1000) + ' s of sustain; last 60 s in final-60s.json' : ''));
  }

  const teardownOk = !result.teardown || (result.teardown.ownedExited !== false && result.teardown.profileRemoved !== false);
  console.log('RESULT ' + JSON.stringify({ outcome: result.outcome, sourceDrift: result.hashDrift.length, teardownOk, outDir }));
  if (!teardownOk) return EXIT.FAILED;
  if (result.outcome !== 'completed') return EXIT.FAILED;
  if (result.hashDrift.length > 0 && !config.allowDrift) { console.error('Source drift during the run (' + result.hashDrift.length + ' files, first: ' + result.hashDrift.slice(0, 3).join(', ') + '); the evidence applies to unknown bytes. Re-run, or pass --allow-drift to accept.'); return EXIT.DRIFT; }
  return EXIT.OK;
}

// ----------------------------------------------------------------------------- entry

async function main() {
  let raw;
  try { raw = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); return EXIT.USAGE; }
  if (raw.help) { console.log(HELP); return EXIT.OK; }
  let config;
  try { config = buildConfig(raw); } catch (error) { if (error instanceof UsageError) { console.error('Argument error: ' + error.message + '\n(use --help)'); return EXIT.USAGE; } throw error; }
  if (config.dryRun) { console.log(planLines(config).join('\n')); return EXIT.OK; }
  if (config.preflightOnly) {
    try { const row = await bridgePreflight(config, (...p) => console.log(...p.map((x) => typeof x === 'string' ? x : JSON.stringify(x)))); console.log('PREFLIGHT OK ' + JSON.stringify(row)); return EXIT.OK; }
    catch (error) { console.error('PREFLIGHT FAILED: ' + error.message); return EXIT.USAGE; }
  }
  try { return await run(config); } catch (error) {
    if (error instanceof UsageError) { console.error('Refused: ' + error.message); return EXIT.USAGE; }
    console.error('FAILED:', (error && error.stack) || error); return EXIT.FAILED;
  }
}

module.exports = { parseArgs, buildConfig, planLines, SCENARIOS };
if (require.main === module) main().then((code) => { process.exitCode = code; });
