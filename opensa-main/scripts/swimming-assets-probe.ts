/** Decode the packed, source-identical native swimming banks. No game/server changes. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { buildAnimationClip, parseIfp } from '../packages/renderware/src';
import { openPackedProbeFs } from './lib/packed-probe-fs';
import { openSampAssetSource } from './lib/samp-asset-source';

if (process.argv.includes('--help')) {
  console.log('node --import tsx scripts/swimming-assets-probe.ts [--json PATH]');
  process.exit(0);
}
const source = openSampAssetSource('game-src/original-extend');
const packed = openPackedProbeFs('static/games/original-extend-0.2.0');
const expected: Record<string, readonly string[]> = {
  'anim/ped.ifp': ['swim_tread'],
  'swim.ifp': ['swim_breast', 'swim_crawl', 'swim_dive_under', 'swim_under', 'swim_glide', 'swim_jumpout'],
};
const banks = Object.entries(expected).map(([file, names]) => {
  const raw = source.get(file);
  const bytes = packed.get(file);
  assert.ok(raw && bytes, 'Missing native animation bank ' + file);
  assert.ok(Buffer.from(bytes).equals(Buffer.from(raw)), 'Packed bank must equal original source ' + file);
  const animations = new Map(parseIfp(bytes).map((animation) => [animation.name.toLowerCase(), animation]));
  const clips = names.map((name) => {
    const animation = animations.get(name);
    assert.ok(animation, 'Missing native clip ' + name);
    const clip = buildAnimationClip(animation);
    assert.ok(Number.isFinite(clip.duration) && clip.duration > 0);
    assert.ok(clip.tracks.length > 0);
    const root = animation.bones.find((bone) => bone.frames.some((frame) => frame.translation));

    return {
      bones: animation.bones.length,
      duration: clip.duration,
      keyframes: animation.bones.reduce((sum, bone) => sum + bone.frames.length, 0),
      name,
      rootMotion: root
        ? {
            boneId: root.boneId,
            first: root.frames[0].translation,
            last: root.frames[root.frames.length - 1]?.translation,
          }
        : null,
      tracks: clip.tracks.length,
    };
  });

  return {
    bytes: bytes.byteLength,
    clips,
    file,
    sha256: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'),
    source: source.originOf(file),
  };
});
const report = {
  at: new Date().toISOString(),
  banks,
  browserVerified: false,
  nativeReference: {
    animations: 'gta-reversed-master/source/game_sa/Animation/AnimAssocAnimations.h:aStdAnimations/aSwimAnimations',
    breath: 'CPlayerPed::HandlePlayerBreath 0x60A8D0: depletion, 2x recovery, WEAPON_DROWNING',
    control: 'CTaskSimpleSwim::ProcessControlInput 0x688A90',
    immersion:
      'CTaskSimpleSwim::ProcessSwimmingResistance 0x68A1D0: tread .55m, breast .4m, crawl .2m; head/surface check .65m',
    state: 'CTaskSimpleSwim::ProcessSwimAnims 0x6899F0: tread/breast/crawl/dive/under/glide/jumpout',
  },
  scope:
    'Native animation bytes, clip names/durations and source correspondence only; the client planner uses measured mean root speeds plus explicit lung/response tuning and collision sweeps, without claiming full native task or per-frame animation-root-motion parity.',
};
const jsonIndex = process.argv.indexOf('--json');
if (jsonIndex >= 0) {
  const output = process.argv[jsonIndex + 1];
  assert.ok(output && !output.startsWith('--'), '--json requires a path');
  writeFileSync(output, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
