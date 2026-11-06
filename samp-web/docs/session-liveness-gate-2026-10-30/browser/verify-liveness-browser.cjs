/** Session-liveness browser gates (session reliability, docs/session-liveness-gate-2026-10-30).
 *
 *  GATE 1 (ice): ICE `failed` vs the RakNet backstop. A gate-local bridge (:8766, target 127.0.0.1:7777 only) answers a
 *    real WebRTC session from an owned Brave. An init script wraps the page's RTCPeerConnection and timestamps
 *    iceconnectionstatechange / connectionstatechange / DataChannel open|closing|close|error / pc.close() (it is a
 *    READ-ONLY observer in the page; src/netcode and the app are untouched). The bridge PROCESS GROUP is then SIGSTOPped
 *    (UDP/DTLS goes silent, the signaling TCP socket stays up so signaling does not mask the result). Measured per run
 *    (3 runs, fresh context + fresh bridge each): t(ICE disconnected), t(ICE failed), t(DataChannel close), t(pc.close()
 *    called by the app) and t(client session `closed`) + its reason, all relative to the SIGSTOP. Decision rule: adopt the
 *    8-line `onconnectionstatechange -> failRTC('failed')` only if `failed` precedes the session end by > 3 s in EVERY run.
 *    HARNESS NOTE: the app closes the peer connection at the session end (which would silence any later ICE event), so the
 *    init script defers the real pc.close() ("swallowClose") until the end of the run; up to the session end the app
 *    behaves exactly as shipped, so the numbers are what a `failed` listener would have seen.
 *
 *  GATE 2 (freeze): CDP Page.setWebLifecycleState frozen -> active for 20 s, 70 s and 6 min on the WS path (shared :8765
 *    bridge, used read-only as a client). Per duration (fresh context, fresh nickname): status timeline, session-end count,
 *    auto-rejoin to `spawned`, page errors, server oracle (docker logs omp-server: join/part rows + a /pmcheck row).
 *
 *  Every step is its own verdict in proof.json: PASS / FAIL for hard invariants, INFO for measurements (numbers only).
 *  Exit code is non-zero only if a hard invariant FAILed or the run aborted.
 *
 *  Reuses: vite :5173, docker omp-server (:7777), the shared bridge :8765 (Gate 2 client only; never stopped or touched).
 *  Starts: ONE owned bridge on :8766 (its own process group, killed in teardown), ONE owned Brave (profile removed).
 *  Run (exclusive lock; fresh output dir; do NOT run beside another browser gate):
 *    cd "/Users/roman/Downloads/SA webasm" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/liveness-gate \
 *      node samp-web/scripts/verify-liveness-browser.cjs
 *  Knobs: GATES=ice,freeze (default both)  ICE_RUNS=3  ICE_OBSERVE_S=75  FREEZE_SECONDS=20,70,360
 *  Pure helpers are exported (require.main guard) and unit-tested:
 *    node --test samp-web/docs/session-liveness-gate-2026-10-30/browser/verify-liveness-browser.test.cjs */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested; no I/O)
// ---------------------------------------------------------------------------

const RAKNET_BACKSTOP_MS = 14_800; // measured, samp-web/docs/HISTORY.md#session-liveness-2026-10-30
const ADOPT_LEAD_MS = 3_000; // `failed` must beat the session end by MORE than this, in every run

const round = (n) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n));
const minDefined = (values) => { const v = values.filter((x) => typeof x === 'number'); return v.length === 0 ? null : Math.min(...v); };

/** Classify a client session-close reason (mirrors close-classification.ts for the cases this gate distinguishes). */
function closeKind(reason) {
  const text = String(reason ?? '');
  if (/^connection lost/i.test(text)) return 'raknet-backstop';
  if (/peer connection failed|ICE failed/i.test(text)) return 'ice-failed-listener';
  if (/datachannel/i.test(text)) return 'datachannel';
  if (/signaling/i.test(text)) return 'signaling';
  if (text === '') return 'none';
  return 'other';
}

/** One ICE run -> relative-to-SIGSTOP milliseconds. `events` are the page witness rows {t, kind, pc, state?}; `ends` the session-end rows {t, detail}. */
function summarizeIce({ events, ends, tStop, pcId }) {
  const mine = events.filter((e) => e.pc === pcId);
  const first = (kind, state) => { const e = mine.find((x) => x.kind === kind && (state === undefined || x.state === state)); return e ? e.t - tStop : null; };
  const iceDisconnected = first('ice', 'disconnected');
  const iceFailed = first('ice', 'failed');
  const connDisconnected = first('conn', 'disconnected');
  const connFailed = first('conn', 'failed');
  const end = ends.length > 0 ? ends[0] : null;
  const sessionEndMs = end ? end.t - tStop : null;
  const failedMs = minDefined([iceFailed, connFailed]);
  return {
    iceDisconnectedMs: round(iceDisconnected), iceFailedMs: round(iceFailed),
    connDisconnectedMs: round(connDisconnected), connFailedMs: round(connFailed),
    disconnectedMs: round(minDefined([iceDisconnected, connDisconnected])), failedMs: round(failedMs),
    dcClosingMs: round(first('dc-closing')), dcCloseMs: round(first('dc-close')), dcErrorMs: round(first('dc-error')),
    pcCloseCalledMs: round(first('pc-close-called')),
    sessionEndMs: round(sessionEndMs), sessionEnds: ends.length,
    closeReason: end ? end.detail : null, closeKind: end ? closeKind(end.detail) : 'none',
    leadMs: failedMs !== null && sessionEndMs !== null ? round(sessionEndMs - failedMs) : null,
    iceStatesSeen: mine.filter((e) => e.kind === 'ice' || e.kind === 'conn').map((e) => ({ kind: e.kind, state: e.state, relMs: round(e.t - tStop) })),
  };
}

/** The Gate-1 decision over the usable runs. Adopt only if `failed` beat the session end by > leadMs in EVERY run and the backstop closed it. */
function decideIce(summaries, { minRuns = 3, leadMs = ADOPT_LEAD_MS } = {}) {
  const usable = summaries.filter((s) => s && s.sessionEndMs !== null);
  const leads = usable.map((s) => s.leadMs);
  if (usable.length < minRuns) return { decision: 'INCONCLUSIVE', reason: `only ${usable.length}/${minRuns} runs produced a session end`, leads };
  const qualifies = (s) => s.failedMs !== null && s.closeKind === 'raknet-backstop' && s.leadMs !== null && s.leadMs > leadMs;
  const all = usable.every(qualifies);
  const none = usable.every((s) => !qualifies(s));
  if (all) return { decision: 'ADOPT_FAILED_LISTENER', reason: `ICE failed preceded the RakNet-backstop close by > ${leadMs} ms in all ${usable.length} runs`, leads };
  if (none) {
    const channel = usable.every((s) => s.closeKind === 'datachannel');
    return { decision: 'BACKSTOP_SUFFICIENT', reason: channel ? 'the DataChannel close already ends the session; no listener needed' : `ICE failed did not beat the session end by > ${leadMs} ms in any run (late or never observed)`, leads };
  }
  return { decision: 'MIXED_DO_NOT_ADOPT', reason: 'the lead is not consistent across runs', leads };
}

/** Status rows from a baseline instant on, prefixed with the row that was in effect at it (so a timeline starts at the baseline state). */
function statusFromBaseline(rows, baselineMs) {
  const before = rows.filter((r) => r.t < baselineMs).pop();
  return [...(before ? [{ ...before, t: baselineMs }] : []), ...rows.filter((r) => r.t >= baselineMs)];
}

/** Largest wall-clock gap (ms) between consecutive witness poll timestamps recorded as [{from,to}] gaps. */
function maxGapMs(gaps) { return gaps.reduce((m, g) => Math.max(m, g.to - g.from), 0); }

/** Collapse consecutive identical status rows and add times relative to an anchor. */
function compressTimeline(rows, anchorMs) {
  const out = [];
  for (const row of rows) {
    const key = `${row.connection}|${row.session}|${row.detail}`;
    if (out.length > 0 && out[out.length - 1].key === key) continue;
    out.push({ key, connection: row.connection, session: row.session, detail: row.detail, relS: round((row.t - anchorMs) / 100) / 10 });
  }
  return out.map(({ key, ...rest }) => rest);
}

const MEMBERSHIP = /^\[(\d{4}-\d\d-\d\dT[\d:]+)\+0000\] \[\w+\] \[(join|part)\] (\S+) has (?:joined|left) the server \((\d+):(\S+)\)/;
/** join/part rows of one nickname from `docker logs` text: [{kind, atMs, id, arg, reason?}]. */
function parseMembership(text, name) {
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(MEMBERSHIP);
    if (!m || m[3] !== name) continue;
    rows.push({ kind: m[2], atMs: Date.parse(m[1] + 'Z'), id: +m[4], arg: m[5], reason: m[2] === 'part' ? +m[5] : undefined });
  }
  return rows;
}
const PMCHECK = /^(?:\[(\d{4}-\d\d-\d\dT[\d:]+)\+0000\])?.*?\[pmcheck\] player=(\d+) tag=(\S+) .*?updates=(\d+),(\d+),(\d+)/;
/** /pmcheck rows: [{atMs|null, playerId, tag, driver/passenger/footUpdates, totalUpdates}]. The derby fixture may seat a returning player in a car, so the TOTAL is the liveness signal. */
function parsePmchecks(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(PMCHECK);
    if (!m) continue;
    rows.push({ atMs: m[1] ? Date.parse(m[1] + 'Z') : null, playerId: +m[2], tag: m[3], driverUpdates: +m[4], passengerUpdates: +m[5], footUpdates: +m[6], totalUpdates: +m[4] + +m[5] + +m[6] });
  }
  return rows;
}

/** Verdicts for ONE freeze duration. `kind`: PASS/FAIL = hard invariant, INFO = measurement. Pure so every rule is unit-tested. */
function evaluateFreeze(o) {
  const id = (s) => `freeze-${o.durS}s-${s}`;
  const v = [];
  const hard = (step, ok, detail, data) => v.push({ id: id(step), kind: ok ? 'PASS' : 'FAIL', detail, data });
  const info = (step, detail, data) => v.push({ id: id(step), kind: 'INFO', detail, data });
  const ends = o.ends.length;
  const first = o.timeline[0];
  const last = o.timeline[o.timeline.length - 1];
  // 1. the freeze genuinely froze the page (events + a timer gap of about the hold)
  hard('took-effect', o.lifecycle.freeze && o.lifecycle.resume && o.maxGapMs >= o.durS * 1000 * 0.8,
    `freeze event ${o.lifecycle.freeze}, resume event ${o.lifecycle.resume}, largest page-timer gap ${round(o.maxGapMs / 100) / 10} s for a ${o.durS} s hold`, { maxGapMs: round(o.maxGapMs) });
  // 2. status timeline
  const passedThroughNonOnline = o.timeline.some((r, i) => i > 0 && r.connection !== 'online');
  hard('status-timeline', first && first.connection === 'online' && last && last.connection === 'online' && (ends === 0 || passedThroughNonOnline),
    `starts ${first ? first.connection + '/' + first.session : 'none'}, ends ${last ? last.connection + '/' + last.session : 'none'}, ${ends === 0 ? 'no session end (survived)' : passedThroughNonOnline ? 'passed through a non-online state after the end' : 'END WITHOUT A non-online STATE'}`, { timeline: o.timeline });
  // 3. exactly-one session end (expected on every duration >= the RakNet window); consistency is the hard rule
  info('session-end-count', `${ends} session end(s) (expected 1 for every hold longer than the 14.8 s RakNet window)`, { ends: o.ends });
  const parted = o.membership.some((r) => r.kind === 'part' && r.atMs >= o.tFreezeMs - 1500 && r.atMs <= o.tResumeMs + 1500);
  hard('session-end-consistency', ends <= 1 && (!parted || ends === 1),
    `ends=${ends}; server part during the hold: ${parted}${ends === 0 && !parted ? ' (session survived, server never dropped it)' : ''}`);
  // 4. rejoin
  hard('rejoin-spawned', o.final.connection === 'online' && o.final.session === 'spawned',
    `final status ${o.final.connection}/${o.final.session}${o.rejoinClickedSpawn ? ' (class selection -> SPAWN clicked by the harness, as in the reconnect gate)' : ''}`);
  // 5. server oracle
  const joins = o.membership.filter((r) => r.kind === 'join').length;
  const lastRow = o.membership[o.membership.length - 1];
  const pm = o.pmcheck.find((r) => r.tag === o.pmTag && r.playerId === o.playerIdAfter);
  hard('server-view', joins === 1 + ends && !!lastRow && lastRow.kind === 'join' && !!pm && pm.totalUpdates > 0,
    `server join rows ${joins} (expected ${1 + ends}); last membership row ${lastRow ? lastRow.kind : 'none'}; /pmcheck ${o.pmTag} for player ${o.playerIdAfter}: ${pm ? 'server sync updates ' + pm.totalUpdates + ' (driver/passenger/foot ' + pm.driverUpdates + '/' + pm.passengerUpdates + '/' + pm.footUpdates + ')' : 'MISSING'}`,
    { membership: o.membership.map((r) => ({ kind: r.kind, at: new Date(r.atMs).toISOString(), id: r.id, reason: r.reason })) });
  // 6. errors
  hard('page-errors', o.pageErrors === 0, `${o.pageErrors} page error(s)`);
  // 7. latencies
  const firstEnd = o.ends[0];
  const part = o.membership.find((r) => r.kind === 'part' && r.atMs >= o.tFreezeMs - 1500);
  info('latencies', `session end ${firstEnd ? round((firstEnd.t - o.tResumeMs) / 100) / 10 + ' s after resume (' + firstEnd.detail + ')' : 'none'}; online again ${o.onlineAgainAtMs ? round((o.onlineAgainAtMs - o.tResumeMs) / 100) / 10 + ' s' : 'n/a'}; spawned ${o.spawnedAtMs ? round((o.spawnedAtMs - o.tResumeMs) / 100) / 10 + ' s' : 'n/a'} after resume; server part ${part ? round((part.atMs - o.tFreezeMs) / 1000) + ' s after the freeze (reason ' + part.reason + ')' : 'none'}`);
  return v;
}


// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** The workspace root: the directory that holds samp-web/ and opensa-main/ (works from scripts/ and from the doc-folder copy). */
function findRoot() {
  let dir = __dirname;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'samp-web', 'package.json')) && fs.existsSync(path.join(dir, 'opensa-main'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('workspace root not found above ' + __dirname);
}

/** Init script (runs in the page before the app): a read-only observer around RTCPeerConnection. */
function rtcInit(cfg) {
  const L = window.__liveness = { ev: [], pcs: [], swallowed: [], cfg };
  const rec = (kind, pc, extra) => L.ev.push({ t: Date.now(), kind, pc, ...extra });
  const Native = window.RTCPeerConnection;
  if (typeof Native !== 'function') { L.missing = true; return; }
  class LivenessPeerConnection extends Native {
    constructor(...args) {
      super(...args);
      this.__lid = L.pcs.length; L.pcs.push(this);
      const lid = this.__lid;
      rec('pc-new', lid, { iceServers: JSON.stringify(args[0] && args[0].iceServers ? args[0].iceServers : null).slice(0, 160) });
      this.addEventListener('iceconnectionstatechange', () => rec('ice', lid, { state: this.iceConnectionState }));
      this.addEventListener('connectionstatechange', () => rec('conn', lid, { state: this.connectionState }));
    }
    createDataChannel(...args) {
      const channel = super.createDataChannel(...args);
      const lid = this.__lid;
      for (const type of ['open', 'closing', 'close', 'error']) channel.addEventListener(type, () => rec('dc-' + type, lid, { readyState: channel.readyState }));
      return channel;
    }
    close() {
      rec('pc-close-called', this.__lid, { iceState: this.iceConnectionState, connState: this.connectionState });
      if (L.cfg.swallowClose) { L.swallowed.push(this); return; }
      super.close();
    }
  }
  Object.defineProperty(LivenessPeerConnection, 'name', { value: 'RTCPeerConnection' });
  window.RTCPeerConnection = LivenessPeerConnection;
  L.releaseAll = () => { for (const pc of L.swallowed.splice(0)) { try { Native.prototype.close.call(pc); } catch { /* already closed */ } } };
  L.selectedPair = async () => {
    const pc = L.pcs[0]; if (!pc) return null;
    const stats = await pc.getStats(); const byId = {}; stats.forEach((s) => { byId[s.id] = s; });
    let out = null;
    stats.forEach((s) => {
      if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) {
        const pick = (c) => (c ? { type: c.candidateType, protocol: c.protocol, address: c.address || c.ip || null } : null);
        out = { local: pick(byId[s.localCandidateId]), remote: pick(byId[s.remoteCandidateId]), currentRoundTripTime: s.currentRoundTripTime ?? null };
      }
    });
    return out;
  };
}

/** Init script: in-page status/end/lifecycle witness (installed by evaluate once the app is booted). */
function installWitness(cancelRetryOnEnd) {
  const W = window.__liveW = { status: [], ends: [], gaps: [], lifecycle: [], cancelled: false, cancelError: null };
  const mp = window.__opensaMp.mp;
  let prev = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - prev > 1000) W.gaps.push({ from: prev, to: now });
    prev = now;
    const s = mp.status();
    const last = W.status[W.status.length - 1];
    if (!last || last.connection !== s.connection || last.session !== s.session || last.detail !== s.detail) {
      W.status.push({ t: now, connection: s.connection, session: s.session, detail: s.detail, players: s.players });
    }
  }, 50);
  mp.onSessionEnd(() => {
    const s = mp.status();
    let denied = null; try { denied = mp.deniedReasonOf ? mp.deniedReasonOf() : null; } catch { /* none */ }
    W.ends.push({ t: Date.now(), connection: s.connection, detail: s.detail, denied });
    if (cancelRetryOnEnd) {
      // Runs after the facade scheduled its auto-reconnect: disconnect() clears that timer (observation-only; no retry storm at the stopped bridge).
      setTimeout(() => { try { mp.disconnect(); W.cancelled = true; } catch (error) { W.cancelError = String(error); } }, 200);
    }
  });
  for (const type of ['freeze', 'resume']) document.addEventListener(type, () => W.lifecycle.push({ type, t: Date.now() }));
  document.addEventListener('visibilitychange', () => W.lifecycle.push({ type: 'visibility:' + document.visibilityState, t: Date.now() }));
}

module.exports = { statusFromBaseline, closeKind, summarizeIce, decideIce, maxGapMs, compressTimeline, parseMembership, parsePmchecks, evaluateFreeze, rtcInit, RAKNET_BACKSTOP_MS, ADOPT_LEAD_MS };

async function main() {
  const root = findRoot();
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
  assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
  const GATES = (process.env.GATES || 'ice,freeze').split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(GATES.every((g) => ['ice', 'freeze'].includes(g)), 'GATES must be a subset of ice,freeze');
  const ICE_RUNS = Number(process.env.ICE_RUNS || 3);
  const ICE_OBSERVE_MS = Number(process.env.ICE_OBSERVE_S || 75) * 1000;
  const FREEZE_SECONDS = (process.env.FREEZE_SECONDS || '20,70,360').split(',').map(Number);
  assert.ok(ICE_RUNS >= 1 && FREEZE_SECONDS.every((n) => n > 0), 'bad knobs');
  const BRIDGE_PORT = 8766; // gate-local, hard-coded: the shared :8765 bridge is never touched
  const SHARED_BRIDGE_PORT = 8765;
  const APP_URL = 'http://localhost:5173';
  const lock = '/tmp/samp-overnight.lock';
  fs.mkdirSync(output, { recursive: true });
  try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'liveness', output }), { flag: 'wx' }); }
  catch (error) { fs.rmSync(output, { recursive: true, force: true }); throw new Error('Cannot take ' + lock + ' (another proof owns it): ' + error.message); }

  const sources = [
    'samp-web/src/worker/samp-client.ts', 'samp-web/src/worker/samp-worker.ts', 'samp-web/src/worker/close-classification.ts',
    'samp-web/src/raknet/webrtc-transport.ts', 'samp-web/src/raknet/client.ts', 'samp-web/src/raknet/bridge-url.ts',
    'samp-web/src/bridge/server.ts', 'samp-web/src/bridge/webrtc-relay.ts', 'samp-web/src/bridge/signal.ts',
    'opensa-main/packages/game/src/plugins/mp/mp-connection.ts', 'opensa-main/apps/web/src/ui/canvas-host.tsx',
    'opensa-main/apps/web/src/ui/mp/use-mp-connect.ts', 'opensa-main/apps/web/src/ui/mp/connection-settings.ts',
    'samp-web/scripts/verify-liveness-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
  ];
  const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
  for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
  const result = {
    startedAt: new Date().toISOString(), gates: GATES, knobs: { ICE_RUNS, ICE_OBSERVE_S: ICE_OBSERVE_MS / 1000, FREEZE_SECONDS },
    sourceHashesBefore: hashes(), verdicts: [], ice: { runs: [] }, freeze: { durations: [] }, errors: [], console: [], screenshots: [],
  };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
  const verdict = (id, kind, detail, data) => { const row = { id, kind, detail, ...(data === undefined ? {} : { data }) }; result.verdicts.push(row); console.log(`[${kind}] ${id}: ${detail}`); save(); return row; };
  const hardCheck = (id, ok, detail, data) => verdict(id, ok ? 'PASS' : 'FAIL', detail, data);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sleepUntil = (epochMs) => sleep(Math.max(0, epochMs - Date.now()));
  const withTimeout = (promise, ms, label) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout: ' + label)), ms))]);
  const probe = (port) => new Promise((resolve) => {
    const req = http.get({ host: 'localhost', port, timeout: 1000 }, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
  const oracleText = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };

  let ownedBrowser = null, browserControl = null, browser = null, profile = null, bridge = null, deadline = null, abort = false;
  const killGroup = (child, signal) => { if (!child || child.pid === undefined) return; try { process.kill(-child.pid, signal); } catch { /* gone */ } };
  const stopBridge = (child) => { killGroup(child, 'SIGCONT'); killGroup(child, 'SIGKILL'); };
  // A SIGSTOPped bridge must never outlive this process (it would hold :8766): synchronous last-resort cleanup.
  const emergency = () => { stopBridge(bridge); try { if (ownedBrowser && ownedBrowser.pid) process.kill(ownedBrowser.pid, 'SIGKILL'); } catch { /* gone */ } };
  process.on('exit', emergency);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { emergency(); process.exit(130); });

  const startBridge = () => {
    // Spawn the tsx binary DIRECTLY and DETACHED: tsx spawns its own node child; the whole tree shares this process group (kill/stop target -pid).
    const child = spawn(path.join(root, 'samp-web/node_modules/.bin/tsx'), ['src/bridge/server.ts'], {
      cwd: path.join(root, 'samp-web'), detached: true,
      env: { ...process.env, BRIDGE_PORT: String(BRIDGE_PORT), BRIDGE_ALLOW: '127.0.0.1:7777' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.ready = false; child.rtcEnabled = null; child.log = [];
    const onData = (prefix) => (d) => {
      const text = String(d); child.log.push(prefix + text.trim());
      if (text.includes('bridge listening')) child.ready = true;
      if (text.includes('signal rooms:')) child.rtcEnabled = text.includes('(WebRTC:');
    };
    child.stdout.on('data', onData('')); child.stderr.on('data', onData('ERR '));
    return child;
  };
  const awaitBridge = async (child) => {
    for (let i = 0; i < 200 && !(child.ready && child.rtcEnabled !== null && (await probe(BRIDGE_PORT))); i += 1) await sleep(100);
    assert.ok(child.ready, 'Gate-local bridge ready on :' + BRIDGE_PORT + ' — ' + child.log.join(' | '));
    assert.equal(child.rtcEnabled, true, 'Gate-local bridge has WebRTC enabled (node-datachannel loaded) — ' + child.log.join(' | '));
  };

  const launchBrowser = async () => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-liveness-'));
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    const args = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--window-size=1280,900',
      // Local-bridge ICE: plain host candidates (no mDNS names the node bridge cannot resolve) and loopback allowed. Failure DETECTION timing is not affected.
      '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection',
      '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--user-data-dir=' + profile, 'about:blank'];
    ownedBrowser = spawn(brave, args, { stdio: 'ignore' });
    result.browserPid = ownedBrowser.pid; result.browserArgs = args.slice(0, -1).filter((a) => !a.startsWith('--user-data-dir')); result.browserProfile = profile;
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 300 && !fs.existsSync(portFile); i += 1) await sleep(50);
    assert.ok(fs.existsSync(portFile), 'Owned fresh browser exposes a local debugging endpoint');
    const port = +fs.readFileSync(portFile, 'utf8').split('\n')[0];
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true, isLocal: true });
    browserControl = await browser.newBrowserCDPSession();
  };

  let serial = 0;
  const nickname = (tag) => `Lv${tag}${Date.now().toString().slice(-6)}${(serial += 1)}`;
  const pageErrors = [];
  const newContext = () => browser.newContext({ viewport: { width: 1280, height: 800 } });
  async function bootPage(context, label) {
    const page = await context.newPage();
    page.on('pageerror', (e) => { pageErrors.push({ label, message: e.message }); result.errors.push({ label, message: e.message }); save(); });
    page.on('console', (m) => { if (!['warning', 'error'].includes(m.type())) return; result.console.push({ label, type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 160) result.console.shift(); });
    await page.goto(APP_URL);
    await page.getByRole('button', { name: 'Run Extended SA [local only]', exact: true }).click({ timeout: 45000 });
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await page.waitForFunction(() => !!window.__opensaMp?.vitals && !!window.__opensaMp?.mp, null, { timeout: 180000, polling: 100 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    return page;
  }
  const clickButton = (page, name, timeout = 45000) => page.getByRole('button', { name, exact: true }).click({ timeout });
  const waitSpawned = (page, timeout = 60000) => page.waitForFunction(() => window.__opensaMp.session().session === 'spawned', null, { timeout, polling: 100 });
  const snapshot = (page) => withTimeout(page.evaluate(() => {
    const s = window.__opensaMp.mp.status(); const W = window.__liveW;
    return { status: { connection: s.connection, session: s.session, detail: s.detail }, ends: W ? W.ends.length : 0, now: Date.now() };
  }), 15000, 'snapshot');
  const chat = async (page, text) => { const input = page.locator('input[placeholder^="T to chat"]'); await input.fill(text); await input.press('Enter'); await sleep(400); };
  const screenshot = async (page, name) => { try { await page.screenshot({ path: path.join(output, name + '.png') }); result.screenshots.push(name); save(); } catch (error) { result.screenshotError = String(error); } };

  // -------------------------------------------------------------------------
  // GATE 1: ICE failed vs RakNet backstop
  // -------------------------------------------------------------------------
  async function iceRun(runNo) {
    const run = { run: runNo, name: nickname('I'), valid: false };
    result.ice.runs.push(run); save();
    const tag = `ice-run${runNo}`;
    let context = null;
    try {
      bridge = startBridge(); await awaitBridge(bridge);
      run.bridgePid = bridge.pid;
      context = await newContext();
      await context.addInitScript(rtcInit, { swallowClose: true });
      const page = await bootPage(context, tag);
      await page.evaluate(installWitness, true);
      // Select the WebRTC transport and the GATE-LOCAL bridge before connecting (settings block sits behind the toggle).
      await page.getByTestId('mp-connection-settings').click();
      await page.locator('#sa-mp-bridge').waitFor({ timeout: 45000 });
      await page.getByTestId('mp-transport').selectOption('webrtc');
      await page.locator('#sa-mp-bridge').fill('ws://127.0.0.1:' + BRIDGE_PORT);
      run.settings = { transport: await page.getByTestId('mp-transport').inputValue(), bridge: await page.locator('#sa-mp-bridge').inputValue() };
      assert.equal(run.settings.transport, 'webrtc'); assert.equal(run.settings.bridge, 'ws://127.0.0.1:' + BRIDGE_PORT);
      await page.locator('input[placeholder="nickname"]').fill(run.name);
      await clickButton(page, 'Connect', 60000); await clickButton(page, 'SPAWN', 90000);
      await waitSpawned(page, 90000);
      const base = await page.evaluate(() => ({
        pcs: window.__liveness.pcs.length, ice: window.__liveness.pcs[0]?.iceConnectionState, conn: window.__liveness.pcs[0]?.connectionState,
        dcOpen: window.__liveness.ev.some((e) => e.kind === 'dc-open'), iceServers: window.__liveness.ev.find((e) => e.kind === 'pc-new')?.iceServers ?? null, missing: !!window.__liveness.missing,
      }));
      run.baseline = base;
      hardCheck(`ice-run${runNo}-baseline-rtc-spawned`, !base.missing && base.pcs >= 1 && base.dcOpen && ['connected', 'completed'].includes(base.ice),
        `RTC session spawned: ${base.pcs} peer connection(s), ICE ${base.ice}, connection ${base.conn}, DataChannel open ${base.dcOpen}`, base);
      if (!(base.dcOpen && base.pcs >= 1)) throw new Error('baseline RTC session not established');
      run.selectedPair = await page.evaluate(() => window.__liveness.selectedPair()).catch((e) => String(e));
      verdict(`ice-run${runNo}-selected-pair`, 'INFO', 'nominated candidate pair at baseline (the path whose death is measured)', run.selectedPair);
      await sleep(4000); // steady traffic before the stop
      if (runNo === 1) await screenshot(page, '01-ice-baseline-rtc');

      // SIGSTOP the whole bridge process group: UDP/DTLS goes silent, signaling TCP stays up.
      const pcId = await page.evaluate(() => window.__liveness.ev.find((e) => e.kind === 'dc-open')?.pc ?? 0);
      process.kill(-bridge.pid, 'SIGSTOP');
      const tStop = Date.now();
      run.tStop = new Date(tStop).toISOString(); save();
      let events = [], ends = [], observedBy = 'deadline';
      while (Date.now() - tStop < ICE_OBSERVE_MS) {
        await sleep(400);
        const snap = await withTimeout(page.evaluate(() => ({ ev: window.__liveness.ev, ends: window.__liveW.ends })), 15000, 'ice poll').catch(() => null);
        if (!snap) continue;
        events = snap.ev; ends = snap.ends;
        const failed = events.some((e) => e.pc === pcId && (e.kind === 'ice' || e.kind === 'conn') && e.state === 'failed');
        if (ends.length > 0 && failed) { observedBy = 'session-end-and-ice-failed-both-seen'; break; }
      }
      run.observedBy = observedBy; run.observedForS = round((Date.now() - tStop) / 100) / 10;
      run.summary = summarizeIce({ events, ends, tStop, pcId });
      run.rawEvents = events.map((e) => ({ ...e, relMs: round(e.t - tStop) }));
      run.cancel = await page.evaluate(() => ({ cancelled: window.__liveW.cancelled, error: window.__liveW.cancelError })).catch(() => null);
      run.valid = true;
      // Server view of the stop (the bridge's UDP socket is frozen, so the server times the player out on its own).
      try { const part = parseMembership(oracleText(), run.name).find((r) => r.kind === 'part'); run.serverPart = part ? { afterStopS: round((part.atMs - tStop) / 1000), reason: part.reason } : null; } catch (error) { run.serverPart = { error: String(error) }; }
      const s = run.summary;
      hardCheck(`ice-run${runNo}-session-closes`, s.sessionEnds === 1 && s.sessionEndMs !== null && s.sessionEndMs <= 30_000,
        `session ended ${s.sessionEnds} time(s), first end ${s.sessionEndMs === null ? 'NEVER within ' + run.observedForS + ' s' : round(s.sessionEndMs / 100) / 10 + ' s'} after the SIGSTOP (bound 30 s; RakNet backstop measured ${RAKNET_BACKSTOP_MS / 1000} s)`, { reason: s.closeReason, kind: s.closeKind });
      verdict(`ice-run${runNo}-timeline`, 'INFO',
        `rel. to SIGSTOP: ICE disconnected ${fmt(s.disconnectedMs)}, ICE failed ${fmt(s.failedMs)}, DataChannel close ${fmt(s.dcCloseMs)}, app pc.close() ${fmt(s.pcCloseCalledMs)}, session closed ${fmt(s.sessionEndMs)} (${s.closeKind}: ${s.closeReason}); failed-vs-closed lead ${s.leadMs === null ? 'n/a' : round(s.leadMs / 100) / 10 + ' s'}; server part ${run.serverPart && run.serverPart.afterStopS !== undefined ? run.serverPart.afterStopS + ' s (reason ' + run.serverPart.reason + ')' : 'n/a'}`, s);
      if (runNo === 1) await screenshot(page, '02-ice-after-close');
    } catch (error) {
      run.failure = error.stack || String(error);
      hardCheck(`ice-run${runNo}-completed`, false, 'run aborted: ' + String(error.message).slice(0, 300));
      try { const pages = context ? context.pages() : []; if (pages[0]) await screenshot(pages[0], `ice-run${runNo}-failure`); } catch { /* best effort */ }
    } finally {
      // Owned teardown for this run: release the swallowed PCs, close the context, kill the WHOLE bridge group, confirm :8766 is free.
      try { if (context) { for (const p of context.pages()) await withTimeout(p.evaluate(() => window.__liveness?.releaseAll?.()), 5000, 'releaseAll').catch(() => {}); await context.close().catch(() => {}); } } catch { /* ignore */ }
      stopBridge(bridge);
      let freed = false; for (let i = 0; i < 50 && !freed; i += 1) { freed = !(await probe(BRIDGE_PORT)); if (!freed) await sleep(100); }
      run.bridgeStopped = freed; bridge = null; save();
      if (!freed) { abort = true; hardCheck(`ice-run${runNo}-bridge-teardown`, false, ':' + BRIDGE_PORT + ' still listening after killing the owned process group'); }
    }
  }
  const fmt = (ms) => (ms === null || ms === undefined ? 'never' : (round(ms / 100) / 10) + ' s');

  // -------------------------------------------------------------------------
  // GATE 2: freeze / resume on the WS path
  // -------------------------------------------------------------------------
  async function freezeRun(durS) {
    const name = nickname('F' + durS + 'x');
    const rec = { durS, name };
    result.freeze.durations.push(rec); save();
    const context = await newContext();
    const errorsBefore = pageErrors.length;
    try {
      const page = await bootPage(context, `freeze-${durS}`);
      await page.evaluate(installWitness, false);
      await page.locator('input[placeholder="nickname"]').fill(name);
      await clickButton(page, 'Connect', 60000); await clickButton(page, 'SPAWN', 60000);
      await waitSpawned(page);
      rec.playerIdBefore = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
      rec.baselineAt = Date.now();
      await chat(page, '/pmcheck pre-freeze-' + durS);
      if (durS === FREEZE_SECONDS[0]) await screenshot(page, '03-freeze-baseline');
      const cdp = await context.newCDPSession(page);
      await cdp.send('Page.enable').catch(() => {});
      rec.tFreezeMs = Date.now();
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      verdict(`freeze-${durS}s-frozen-ack`, 'INFO', `CDP frozen ack ${Date.now() - rec.tFreezeMs} ms after the call began; holding ${durS} s without touching the page`);
      await sleepUntil(rec.tFreezeMs + durS * 1000);
      rec.tResumeMs = Date.now();
      await cdp.send('Page.setWebLifecycleState', { state: 'active' });
      // Wait for the page to answer again, then watch the facade converge (reconnect or survival).
      let snap = null;
      for (let i = 0; i < 12 && !snap; i += 1) { snap = await snapshot(page).catch(() => null); if (!snap) await sleep(250); }
      assert.ok(snap, 'page answers again within 15 s of the resume');
      let settledBy = null;
      while (Date.now() - rec.tResumeMs < 150_000) {
        snap = await snapshot(page).catch(() => snap);
        if (snap.ends >= 1 && snap.status.connection === 'online') { settledBy = 'rejoined'; break; }
        if (snap.ends === 0 && snap.status.connection === 'online' && Date.now() - rec.tResumeMs > 25_000) { settledBy = 'survived'; break; }
        await sleep(300);
      }
      rec.settledBy = settledBy;
      const online = await page.evaluate(() => { const W = window.__liveW; const end = W.ends[0]; if (!end) return null; const row = W.status.find((r) => r.t > end.t && r.connection === 'online'); return row ? row.t : null; });
      rec.onlineAgainAtMs = online;
      // Class selection after a rejoin: SPAWN as the reconnect gate does.
      rec.rejoinClickedSpawn = false;
      if (snap.status.session !== 'spawned') {
        const spawn = page.getByRole('button', { name: 'SPAWN', exact: true });
        if (await spawn.isVisible().catch(() => false) || await spawn.waitFor({ timeout: 45000 }).then(() => true).catch(() => false)) { await spawn.click(); rec.rejoinClickedSpawn = true; }
      }
      await waitSpawned(page, 60000).catch(() => {});
      rec.spawnedAtMs = Date.now();
      await sleep(1500);
      rec.playerIdAfter = await page.evaluate(() => window.__opensaMp.mp.localPlayerId());
      rec.pmTag = 'post-freeze-' + durS;
      await chat(page, '/pmcheck ' + rec.pmTag); await sleep(1500);
      const final = await snapshot(page);
      const w = await page.evaluate(() => ({ status: window.__liveW.status, ends: window.__liveW.ends, gaps: window.__liveW.gaps, lifecycle: window.__liveW.lifecycle }));
      await screenshot(page, `04-freeze-${durS}s-rejoined`);
      const text = oracleText();
      const evaluation = evaluateFreeze({
        durS, tFreezeMs: rec.tFreezeMs, tResumeMs: rec.tResumeMs,
        lifecycle: { freeze: w.lifecycle.some((e) => e.type === 'freeze'), resume: w.lifecycle.some((e) => e.type === 'resume') },
        maxGapMs: maxGapMs(w.gaps), timeline: compressTimeline(statusFromBaseline(w.status, rec.baselineAt), rec.tFreezeMs), ends: w.ends,
        final: final.status, rejoinClickedSpawn: rec.rejoinClickedSpawn,
        membership: parseMembership(text, name), pmcheck: parsePmchecks(text), pmTag: rec.pmTag, playerIdAfter: rec.playerIdAfter,
        pageErrors: pageErrors.length - errorsBefore, onlineAgainAtMs: rec.onlineAgainAtMs, spawnedAtMs: rec.spawnedAtMs,
      });
      rec.lifecycleEvents = w.lifecycle; rec.settledBy = settledBy; rec.evaluation = evaluation.map((e) => e.id);
      for (const row of evaluation) verdict(row.id, row.kind, row.detail, row.data);
      await page.evaluate(() => { try { window.__opensaMp.mp.disconnect(); } catch { /* ignore */ } }).catch(() => {});
      await sleep(1200);
    } catch (error) {
      rec.failure = error.stack || String(error);
      hardCheck(`freeze-${durS}s-completed`, false, 'run aborted: ' + String(error.message).slice(0, 300));
      try { const pages = context.pages(); if (pages[0]) await screenshot(pages[0], `freeze-${durS}s-failure`); } catch { /* best effort */ }
    } finally {
      await context.close().catch(() => {});
      save();
    }
  }

  try {
    // Preflight: hard prerequisites, each recorded.
    const sharedBefore = await probe(SHARED_BRIDGE_PORT);
    const localBusy = await probe(BRIDGE_PORT);
    hardCheck('preflight-gate-port-free', !localBusy, ':' + BRIDGE_PORT + (localBusy ? ' is already listening (not ours: refusing to touch it)' : ' is free'));
    assert.ok(!localBusy, ':' + BRIDGE_PORT + ' busy');
    const server = execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', 'omp-server'], { encoding: 'utf8' }).trim();
    hardCheck('preflight-omp-server', server === 'true', 'docker omp-server running: ' + server);
    assert.equal(server, 'true');
    if (GATES.includes('freeze')) { hardCheck('preflight-shared-bridge', sharedBefore, 'shared WS bridge :' + SHARED_BRIDGE_PORT + ' listening (Gate 2 client only)'); assert.ok(sharedBefore); }
    hardCheck('preflight-vite', await probe(5173), 'vite :5173 listening');
    await launchBrowser();
    deadline = setTimeout(() => { result.deadlineExpired = true; abort = true; save(); void browserControl?.send('Browser.close').catch(() => {}); }, 55 * 60 * 1000);

    if (GATES.includes('ice')) {
      for (let r = 1; r <= ICE_RUNS && !abort; r += 1) await iceRun(r);
      const summaries = result.ice.runs.filter((x) => x.valid).map((x) => x.summary);
      const decision = decideIce(summaries, { minRuns: ICE_RUNS });
      result.ice.decision = decision;
      verdict('ice-decision', 'INFO', `${decision.decision}: ${decision.reason}; per-run lead of ICE failed over the session end (ms): ${JSON.stringify(decision.leads)}; adopt rule: failed beats the close by > ${ADOPT_LEAD_MS} ms in every run`, {
        decision, rakNetBackstopMs: RAKNET_BACKSTOP_MS,
        table: result.ice.runs.map((x) => (x.summary ? { run: x.run, disconnectedMs: x.summary.disconnectedMs, failedMs: x.summary.failedMs, dcCloseMs: x.summary.dcCloseMs, pcCloseCalledMs: x.summary.pcCloseCalledMs, sessionEndMs: x.summary.sessionEndMs, closeKind: x.summary.closeKind, leadMs: x.summary.leadMs } : { run: x.run, failure: x.failure ? 'aborted' : 'no summary' })),
      });
    }
    if (GATES.includes('freeze')) {
      for (const durS of FREEZE_SECONDS) { if (abort) break; await freezeRun(durS); }
    }
    const sharedAfter = await probe(SHARED_BRIDGE_PORT);
    hardCheck('shared-bridge-untouched', sharedAfter === sharedBefore, `shared :${SHARED_BRIDGE_PORT} listening before=${sharedBefore} after=${sharedAfter}`);
    hardCheck('page-errors-total', pageErrors.length === 0, `${pageErrors.length} page error(s) across the whole run`);
    result.completed = !abort;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
  } finally {
    clearTimeout(deadline);
    stopBridge(bridge);
    try { await browserControl?.send('Browser.close'); } catch { /* ignore */ }
    for (let i = 0; i < 40 && ownedBrowser && ownedBrowser.exitCode === null; i += 1) await sleep(100);
    if (ownedBrowser && ownedBrowser.exitCode === null) { try { ownedBrowser.kill('SIGKILL'); } catch { /* gone */ } await sleep(300); }
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    result.browserStillRunning = ownedBrowser ? (() => { try { process.kill(ownedBrowser.pid, 0); return true; } catch { return false; } })() : null;
    result.browserProfileRemoved = profile ? !fs.existsSync(profile) : null;
    result.gateBridgeFreed = !(await probe(BRIDGE_PORT));
    try { oracleText(); } catch (error) { result.oracleError = String(error); }
    result.sourceHashesAfter = hashes();
    result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length > 0) { result.completed = false; hardCheck('source-drift', false, 'sources changed during the run: ' + result.sourceDrift.join(', ')); }
    else verdict('source-drift', 'PASS', 'no source/fixture drift during the run');
    hardCheck('owned-teardown', result.browserStillRunning === false && result.browserProfileRemoved === true && result.gateBridgeFreed === true,
      `browser gone ${result.browserStillRunning === false}, profile removed ${result.browserProfileRemoved}, :${BRIDGE_PORT} freed ${result.gateBridgeFreed}`);
    const failed = result.verdicts.filter((v) => v.kind === 'FAIL');
    result.summary = { pass: result.verdicts.filter((v) => v.kind === 'PASS').length, info: result.verdicts.filter((v) => v.kind === 'INFO').length, fail: failed.length, failedIds: failed.map((v) => v.id), iceDecision: result.ice.decision ? result.ice.decision.decision : null };
    if (failed.length > 0 || result.failure) process.exitCode = 1;
    result.finishedAt = new Date().toISOString(); save();
    console.log('SUMMARY ' + JSON.stringify(result.summary));
    try { if (fs.existsSync(lock) && JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock); } catch { /* ignore */ }
    process.removeListener('exit', emergency);
  }
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
