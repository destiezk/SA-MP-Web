'use strict';
/** Writes a DRAFT approval manifest (reviewedByRoot=false) for the steering gate. Read-only over the workspace; never starts
 * a browser/server/docker and never compiles. The coordinator reviews the hashes (and that the active fixture is the compiled
 * steering fixture) and flips reviewedByRoot + reviewedReason by hand, exactly like approval-reviewed-21.json.
 *
 *   node make-approval-manifest.cjs --out approval-draft-1.json --compile-log <path to fixture/compile.log>
 * Run it LAST, after every other agent has stopped touching opensa-main/samp-web/src (the manifest pins 800+ files).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { sha, sourceHashes } = require('./gate-common.cjs');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const root = path.resolve(process.env.OPENSA_WORKSPACE_ROOT || path.join(__dirname, '../../../..'));
const out = arg('--out'), logPath = arg('--compile-log');
assert.ok(out && logPath, 'usage: --out <draft.json> --compile-log <compile.log>');
const hashes = sourceHashes(root);
const dossier = path.join(__dirname, '..');
const compiled = JSON.parse(fs.readFileSync(path.join(dossier, 'fixture/compiled.json'), 'utf8'));
assert.equal(compiled.compilerExitCode, 0);
assert.equal(compiled.sourceSha256, hashes['omp-server/gamemodes/derby.pwn'], 'Active derby.pwn must equal the compiled steering source (install first)');
assert.equal(compiled.amxSha256, hashes['omp-server/gamemodes/derby.amx'], 'Active derby.amx must equal the compiled steering AMX (install first)');
assert.equal(sha(fs.readFileSync(logPath)), compiled.compileLogSha256, 'compile.log must be the one recorded by prepare-compile.py');
const draft = { reviewedByRoot: false, reviewedUtc: null, reviewedReason: null,
  fixture: { compilerExitCode: 0, sourceSha256: compiled.sourceSha256, amxSha256: compiled.amxSha256, compileLogPath: path.resolve(logPath), compileLogSha256: compiled.compileLogSha256 },
  sourceHashes: hashes, draftCreatedUtc: new Date().toISOString() };
fs.writeFileSync(out, JSON.stringify(draft, null, 2) + '\n');
console.log(JSON.stringify({ wrote: out, files: Object.keys(hashes).length, reviewedByRoot: false }, null, 2));
