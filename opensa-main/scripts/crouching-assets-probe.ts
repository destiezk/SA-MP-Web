/** Source/packed native duck clips and actual CJ skeleton posture; no server or asset rebuild. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { disposeDefaultCjModel, loadDefaultCjModel } from '../packages/game/src/adapters/gta-sa-cj-loader';
import { resolvePedBoneWorldMatrix } from '../packages/game/src/adapters/gta-sa-ped-bones';
import { buildNativePedClip } from '../packages/game/src/adapters/native-crouch-clips';
import { AnimationController } from '../packages/game/src/character/animation-controller';
import { parseIfp } from '../packages/renderware/src';
import { openPackedProbeFs } from './lib/packed-probe-fs';
import { openSampAssetSource } from './lib/samp-asset-source';

async function main(): Promise<void> {
  const source = openSampAssetSource('game-src/original-extend');
  const packed = openPackedProbeFs('static/games/original-extend-0.2.0');
  const native = source.get('anim/ped.ifp');
  const bytes = packed.get('anim/ped.ifp');
  assert.ok(native && bytes);
  assert.ok(Buffer.from(native).equals(Buffer.from(bytes)));
  const animations = parseIfp(bytes);
  const clips = new Map(animations.map((animation) => [animation.name.toLowerCase(), buildNativePedClip(animation)]));
  const model = await loadDefaultCjModel(packed);
  assert.ok(model.skeleton);
  const controller = new AnimationController(model.object, clips, model.bonesByName, model.skeleton.bones[0].name);
  const positions = [];
  for (const name of ['idle_stance', 'weapon_crouch', 'guncrouchfwd', 'guncrouchbwd', 'idle_stance']) {
    controller.play(name, 0);
    controller.update(0.2);
    model.object.updateMatrixWorld(true);
    const head = resolvePedBoneWorldMatrix(model.object, 2);
    assert.ok(head);
    positions.push({
      clip: name,
      head: [head.elements[12], head.elements[13], head.elements[14]],
      root: model.skeleton.bones[0].position.toArray(),
    });
  }
  assert.ok(
    positions[0].head[2] - positions[1].head[2] > 0.5,
    'Native CJ crouch must physically lower the animated head',
  );
  assert.ok(
    Math.abs(positions[0].head[2] - positions[4].head[2]) < 0.02,
    'Standing must restore the native skeleton root',
  );
  controller.dispose();
  disposeDefaultCjModel(model);
  const report = {
    actualCjSkeleton: positions,
    bytes: bytes.byteLength,
    clips: animations
      .filter((animation) => ['guncrouchbwd', 'guncrouchfwd', 'weapon_crouch'].includes(animation.name.toLowerCase()))
      .map((animation) => {
        const root = animation.bones.find((bone) => bone.boneId === 0)!;
        const first = root.frames[0],
          last = root.frames[root.frames.length - 1];

        return {
          boneId: root.boneId,
          duration: clips.get(animation.name.toLowerCase())!.duration,
          meanPlanarSpeed:
            Math.abs((last.translation?.[1] ?? 0) - (first.translation?.[1] ?? 0)) / ((last.time - first.time) / 60),
          name: animation.name,
          rootFirst: first.translation,
          rootLast: last.translation,
        };
      }),
    nativeSources: {
      animation: 'TaskSimpleDuck::SetMoveAnim 0x6939F0',
      entry: 'TaskSimpleDuck::CanPedDuck 0x692610',
      task: 'TaskSimpleDuck::ProcessPed 0x694390',
    },
    packedSourceIdentical: true,
    scope:
      'Native posture, root height and mean speed oracle only; no low-clearance capsule, roll or complete native task parity claim.',
    sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
    source: 'GTA San Andreas/anim/ped.ifp',
  };
  const index = process.argv.indexOf('--json');
  if (index >= 0) writeFileSync(process.argv[index + 1], JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
void main();
