'use strict';
/** Shared hashing/approval helpers for the steering drive-by gate (verifier and manifest script use the SAME function,
 * so a draft manifest can never disagree with preflight by construction). Read-only: no browser, socket or docker. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const TREES = ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src'];
const FILES = ['omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json'];
/** Prepared files of this dossier plus the UNMODIFIED helpers it requires from the accepted moving-coast gate. */
const PREPARED = ['verify-steering-driveby-browser.cjs', 'steering-driveby-predicates.cjs', 'steering-driveby-predicates.test.cjs', 'gate-common.cjs'];
const DEPENDENCIES = ['../../moving-driveby-2026-11-03/source/moving-driveby-predicates.cjs', '../../moving-driveby-2026-11-03/source/verify-passenger-driveby-predicates.cjs'];

function sourceHashes(root, preparedDir = __dirname) {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of TREES) visit(directory);
  files.push(...FILES);
  const map = Object.fromEntries(files.sort().map((name) => [name, sha(fs.readFileSync(path.join(root, name)))]));
  for (const name of PREPARED) map['_prepared/' + name] = sha(fs.readFileSync(path.join(preparedDir, name)));
  for (const name of DEPENDENCIES) map['_dependency/' + path.basename(name)] = sha(fs.readFileSync(path.join(preparedDir, name)));
  return map;
}
/** Fail-closed: reviewed manifest must pin every source byte and the compiled fixture pair. */
function preflight(root, approvalPath, preparedDir = __dirname) {
  assert.ok(approvalPath, 'Explicit root-reviewed exact source/compile manifest required before live scheduling');
  const approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8'));
  assert.equal(approval.reviewedByRoot, true, 'Draft manifest: the coordinator must review and set reviewedByRoot');
  assert.ok(approval.reviewedUtc && approval.reviewedReason);
  assert.deepEqual(sourceHashes(root, preparedDir), approval.sourceHashes, 'Every exact original/prepared source hash must match reviewed approval');
  const fixture = approval.fixture;
  assert.equal(fixture?.compilerExitCode, 0);
  assert.equal(fixture.sourceSha256, approval.sourceHashes['omp-server/gamemodes/derby.pwn']);
  assert.equal(fixture.amxSha256, approval.sourceHashes['omp-server/gamemodes/derby.amx']);
  assert.equal(sha(fs.readFileSync(fixture.compileLogPath)), fixture.compileLogSha256);
  // The active fixture must contain the additive steering oracle, not the plain v6.
  assert.match(fs.readFileSync(path.join(root, 'omp-server/gamemodes/derby.pwn'), 'utf8'), /\[sdshot\]/, 'Active derby.pwn must be the steering fixture');
  assert.match(fs.readFileSync(path.join(root, 'opensa-main/vite.config.ts'), 'utf8'), /hmr:\s*false/);
  return { ready: true, approvalPath, files: Object.keys(approval.sourceHashes).length };
}
module.exports = { sha, sourceHashes, preflight, TREES, FILES, PREPARED, DEPENDENCIES };
