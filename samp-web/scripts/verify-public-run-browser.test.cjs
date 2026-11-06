'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { parseArgs, buildConfig, SCENARIOS } = require('./verify-public-run-browser.cjs');

const base = ['--host', '185.239.239.92', '--port', '7777', '--bridge', 'ws://127.0.0.1:8766'];
const config = (extra = []) => buildConfig(parseArgs([...base, ...extra]), {});

describe('public-run CLI negative cases', () => {
  it('rejects unknown options, positional arguments and missing values', () => {
    assert.throws(() => parseArgs(['--nope']), /Unknown option/);
    assert.throws(() => parseArgs(['stray']), /Unexpected argument/);
    assert.throws(() => parseArgs(['--host']), /needs a value/);
    assert.throws(() => parseArgs(['--headed=1']), /takes no value/);
  });
  it('requires host and port and rejects invalid IPv4 literals', () => {
    assert.throws(() => buildConfig(parseArgs(['--port', '7777']), {}), /--host is required/);
    assert.throws(() => buildConfig(parseArgs(['--host', '1.2.3.4']), {}), /--port is required/);
    assert.throws(() => config(['--host', 'example.org']).host, /IPv4/);
    assert.throws(() => buildConfig(parseArgs(['--host', '999.1.1.1', '--port', '7777']), {}), /IPv4/);
    assert.throws(() => buildConfig(parseArgs(['--host', '185.239.239.092', '--port', '7777']), {}), /canonical/);
  });
  it('accepts an ordinary configured endpoint and defaults to the existing local transport', () => {
    const c = buildConfig(parseArgs(['--host', '1.2.3.4', '--port', '7777']), {});
    assert.equal(c.bridge, 'ws://127.0.0.1:8765/');
    assert.equal(new URL(c.bridgeTargetUrl).searchParams.get('target'), '1.2.3.4:7777');
    const proxy = buildConfig(parseArgs(['--host', '1.2.3.4', '--port', '7777', '--bridge', 'wss://example.org/relay?keep=yes&signal=old']), {});
    const target = new URL(proxy.bridgeTargetUrl);
    assert.equal(target.pathname, '/relay');
    assert.equal(target.searchParams.get('keep'), 'yes');
    assert.equal(target.searchParams.get('target'), '1.2.3.4:7777');
    assert.equal(target.searchParams.has('signal'), false);
    for (const url of ['http://example.org/relay', 'ws://user:pass@example.org/', 'ws://example.org/#fragment']) assert.throws(() => config(['--bridge', url]), /--bridge/);
  });
  it('accepts remote app URLs while validating URL syntax and scheme', () => {
    assert.equal(config(['--app-url', 'https://example.org/app']).appUrl, 'https://example.org/app');
    for (const url of ['ws://example.org/', 'not a URL']) assert.throws(() => config(['--app-url', url]), /--app-url/);
  });
  it('validates numeric ranges, scenarios, regex and menu path', () => {
    assert.throws(() => config(['--sustain-minutes', '0']), /between 1 and 60/);
    assert.throws(() => config(['--tab-hold-s', '2']), /between 6 and 60/);
    assert.throws(() => config(['--weapon-taps', 'x']), /integer/);
    assert.throws(() => config(['--scenarios', 'dialogs,fly']), /unknown scenario "fly"/);
    assert.throws(() => config(['--skins-next-label', '(']), /valid regex/);
    assert.throws(() => config(['--teles-path', ' , ']), /menu path/);
    assert.throws(() => config(['--nick', 'a']), /3-24/);
  });
});

describe('harness source regression guards', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'verify-public-run-browser.cjs'), 'utf8');
  it('declares no block-level const/let helpers between the first scenario call and the sampler (TDZ: scenarios run before them)', () => {
    const from = source.indexOf("await runScenario('dialogs'");
    const to = source.indexOf('// ----- sampler (1 Hz)');
    assert.ok(from > 0 && to > from);
    const consts = source.slice(from, to).split('\n').filter((l) => /^ {4}(const|let) /.test(l));
    assert.deepEqual(consts, []);
  });
  it('defines fingerprint as a hoisted function declaration', () => {
    assert.match(source, /function fingerprint\(geo\)/);
    assert.doesNotMatch(source, /const fingerprint/);
  });
});

describe('teles options negative cases', () => {
  it('rejects a teles command that is not a plain slash command', () => {
    for (const bad of ['teles', '/te les', '/te;les', '//teles', '/', '/' + 'a'.repeat(25)]) assert.throws(() => config(['--teles-command', bad]), /--teles-command/, bad);
  });
  it('does not use the RevolutionX airport path for Stunt Earth', () => {
    const c = buildConfig(parseArgs(['--host', '91.134.166.76', '--port', '8085', '--bridge', 'ws://127.0.0.1:8766']), {});
    assert.notDeepEqual(c.telesPath, ['Airports', 'Los Santos Airport']);
  });
});

describe('teles options positive cases', () => {
  it('defaults to /teles and the airport path on RevolutionX, and to row index #2 on Stunt Earth', () => {
    assert.equal(config().telesCommand, '/teles');
    assert.deepEqual(config().telesPath, ['Airports', 'Los Santos Airport']);
    const c = buildConfig(parseArgs(['--host', '91.134.166.76', '--port', '8085', '--bridge', 'ws://127.0.0.1:8766']), {});
    assert.deepEqual(c.telesPath, ['#2']);
    assert.deepEqual(config(['--teles-path', '#1,Foo', '--teles-command', '/tp']).telesPath, ['#1', 'Foo']);
    assert.equal(config(['--teles-command', '/tp']).telesCommand, '/tp');
  });
});

describe('teles and teardown source guards', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'verify-public-run-browser.cjs'), 'utf8');
  it('proves a real row click (non-default decoy row, selection must move) and passes prove:true for /teles only', () => {
    assert.match(source, /prove && geo\.rows\.length > 1 && geo\.selectedIndex === wanted/);
    assert.match(source, /clickListRow\(geo, wanted, answer, \{ prove: true \}\)/);
    assert.equal((source.match(/clickListRow\(geo, wanted, answer\)/g) || []).length, 1, 'the pre-spawn dialog pick keeps the plain click');
  });
  it('records the pointer lock and the app click counters around every dialog button press', () => {
    const press = source.slice(source.indexOf('async function pressDialogButton'), source.indexOf('async function closeOpenDialogs'));
    for (const needle of ['pointerLockedBefore', 'PG.dialogClicksRead', 'P.diffDialogClicks', 'P.interpretDialogClicks', 'dialogClickDiagnostics']) assert.ok(press.includes(needle), needle);
  });
  it('teardown (finally) does not call block-scoped helpers directly: closeOpenDialogs is reached through closeDialogsFn', () => {
    const teardown = source.slice(source.indexOf('ctx.stop = true;\n    if (deadlineTimer)'));
    assert.doesNotMatch(teardown, /[^.\w]closeOpenDialogs\(/);
    assert.match(teardown, /closeDialogsFn\(\)/);
  });
  it('writes teardown telemetry through classifyDisconnect and no longer hard-codes the old boolean pair', () => {
    assert.match(source, /Object\.assign\(td, P\.classifyDisconnect\(/);
    assert.doesNotMatch(source, /td\.disconnectedCleanly = (true|false)/);
  });
});

describe('run-6 source guards', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'verify-public-run-browser.cjs'), 'utf8');
  it('releases the pointer lock before the teardown Disconnect click, through the plan (exit first, Escape only with nothing open) and records before/after', () => {
    const teardown = source.slice(source.indexOf('ctx.stop = true;\n    if (deadlineTimer)'));
    assert.match(teardown, /P\.planPointerRelease\(/);
    assert.match(teardown, /document\.exitPointerLock\(\)/);
    assert.ok(teardown.indexOf('planPointerRelease') < teardown.indexOf('button.click({ timeout: 5000 })'), 'release happens before the click');
    assert.match(teardown, /td\.pointerRelease\.after/);
  });
  it('restores the camera pitch after every scenario except sustain and before the final screenshot, and never inside a scripted camera', () => {
    assert.match(source, /if \(name !== 'sustain'\) await restoreCameraPitch\(name\)/);
    assert.ok(source.indexOf("restoreCameraPitch('end')") < source.indexOf("await shot('99-end')"));
    assert.match(source, /pitch unreadable \(scripted camera or no hook\)/);
  });
  it('judges item 1 by decoded screenshots (pngjs from the repo), excludes scripted-camera samples from the distance check, and keeps destination timing separate', () => {
    assert.match(source, /opensa-main\/node_modules\/pngjs/);
    assert.match(source, /r\.cameraScript \? null :/);
    assert.match(source, /P\.spawnPixelsVerdict\(pixelShots\)/);
    assert.match(source, /P\.destinationTiming\(/);
  });
  it('captures spawnPlacement/audio/textdraw-image hooks at spawn +10 s and at the end into report.json', () => {
    assert.match(source, /result\.hookSnapshots\.at10s/);
    assert.match(source, /result\.hookSnapshots\.atEnd/);
    assert.match(source, /hookSnapshots: result\.hookSnapshots/);
  });
  it('/teles continues past the explicit path into leaf rows, and /skins clicks sprite buttons by the label over their quad', () => {
    assert.match(source, /config\.telesPath\.length \+ 3/);
    assert.match(source, /P\.pickLeafRowChecked\(/);
    assert.match(source, /out\.leafWalkStopped/);
    assert.match(source, /P\.pickSpriteButton\(geo\.hits,/);
    assert.match(source, /target: 'sprite quad centre'/);
  });
});

describe('run-7 source guards', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'verify-public-run-browser.cjs'), 'utf8');
  it('marks the checklist through markTainted with the drift rows, and writes drift in report.json and drift.json', () => {
    assert.match(source, /P\.markTainted\(P\.buildChecklist\(evidence\), result\.driftDetails\)/);
    assert.match(source, /result\.driftDetails = P\.driftDetails\(before, after\)/);
    assert.match(source, /drift: \{ count:/);
    assert.match(source, /'drift\.json'/);
    assert.match(source, /\[TAINTED\]/);
  });
});

describe('sustain activity option', () => {
  it('is off by default and rejects out-of-range intervals', () => {
    assert.equal(config().sustainActivity, false);
    assert.equal(config().sustainActivityS, 20);
    assert.throws(() => config(['--sustain-activity-s', '4']), /between 5 and 300/);
    assert.throws(() => config(['--sustain-activity-s', '301']), /between 5 and 300/);
    assert.throws(() => config(['--sustain-activity=1']), /takes no value/);
  });
  it('turns on only with the explicit flag', () => {
    const c = config(['--sustain-activity', '--sustain-activity-s', '30']);
    assert.deepEqual([c.sustainActivity, c.sustainActivityS], [true, 30]);
  });
});

describe('teles scenario source guards', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'verify-public-run-browser.cjs'), 'utf8');
  const teles = source.slice(source.indexOf('async function scenarioTeles()'), source.indexOf('async function scenarioSustain()'));
  it('always closes dialogs it opened (finally), verifies movement, and judges a button click by the dialog-event counter, not the dialog id', () => {
    assert.match(teles, /finally \{[^}]*closeOpenDialogs\(\)/);
    assert.match(teles, /verifyCanMove\(\)/);
    assert.match(teles, /listDialogAfter\(total\)/);
    assert.doesNotMatch(source, /dialogGone\(s\.dialog\.id\)/);
  });
  it('declares sustainActions before the first scenario call (no TDZ)', () => {
    assert.ok(source.indexOf('const sustainActions = []') < source.indexOf("await runScenario('dialogs'"));
  });
});

describe('public-run CLI positive cases', () => {
  it('builds the default plan: all scenarios in order, 10 minute sustain, 200 m / 2 s camera flag', () => {
    const c = config();
    assert.deepEqual(c.scenarios, SCENARIOS);
    assert.equal(c.sustainMinutes, 10);
    assert.equal(c.cameraThresholdM, 200);
    assert.equal(c.cameraGraceS, 2);
    assert.deepEqual(c.telesPath, ['Airports', 'Los Santos Airport']);
    assert.equal(new URL(c.bridgeTargetUrl).searchParams.get('target'), '185.239.239.92:7777');
    assert.equal(c.workerProbe, true);
  });
  it('orders a custom scenario list canonically and honours opt-outs', () => {
    const c = config(['--scenarios', 'sustain,weapons', '--no-worker-probe', '--no-dialog', '--sustain-minutes', '12']);
    assert.deepEqual(c.scenarios, ['weapons', 'sustain']);
    assert.equal(c.workerProbe, false);
    assert.equal(c.maxDialogs, 0);
    assert.equal(c.sustainMinutes, 12);
  });
  it('accepts the loopback app URLs and a password file path without reading it', () => {
    assert.equal(config(['--app-url', 'http://127.0.0.1:5173']).appUrl, 'http://127.0.0.1:5173/');
    const c = config(['--password-file', '/tmp/does-not-matter']);
    assert.equal(c.hasPassword, true);
    assert.equal(c.passwordFile, '/tmp/does-not-matter');
  });
  it('never puts the password in the config, only whether one is set', () => {
    const c = buildConfig(parseArgs(base), { PUBLIC_RUN_PASSWORD: 'secret-value' });
    assert.equal(c.hasPassword, true);
    assert.equal(JSON.stringify(c).includes('secret-value'), false);
  });
});

describe('textdraw-click option negative cases', () => {
  it('rejects an empty and an over-long needle, from the flag and from the env fallback', () => {
    assert.throws(() => config(['--textdraw-click', '']), /1-64 characters/);
    assert.throws(() => config(['--textdraw-click', 'x'.repeat(65)]), /1-64 characters/);
    assert.throws(() => buildConfig(parseArgs(base), { TEXTDRAW_CLICK: '' }), /1-64 characters/);
  });
});

describe('textdraw-click option positive cases', () => {
  it('defaults to off (null)', () => {
    assert.equal(config().textdrawClick, null);
  });
  it('takes the flag value, falls back to the TEXTDRAW_CLICK env, and the flag wins over the env', () => {
    assert.equal(config(['--textdraw-click', 'SPAWN CHARACTER']).textdrawClick, 'SPAWN CHARACTER');
    assert.equal(buildConfig(parseArgs(base), { TEXTDRAW_CLICK: 'SPAWN' }).textdrawClick, 'SPAWN');
    assert.equal(buildConfig(parseArgs([...base, '--textdraw-click', 'SPAWN CHARACTER']), { TEXTDRAW_CLICK: 'SPAWN' }).textdrawClick, 'SPAWN CHARACTER');
  });
});


describe('unrestricted public-run dry-run', () => {
  it('accepts an unlisted address without a bridge argument and does not connect', () => {
    const { spawnSync } = require('node:child_process');
    const path = require('node:path');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'verify-public-run-browser.cjs'), '--host', '203.0.113.15', '--port', '7777', '--scenarios', 'skins', '--dry-run'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PLAN \(nothing launched, no network touched\)/);
    assert.match(result.stdout, /ws:\/\/127\.0\.0\.1:8765/);
    assert.doesNotMatch(result.stdout, /REFUSE|SAFETY GATES/);
  });
});
