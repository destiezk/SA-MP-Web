import {
  AnimationClip,
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  Points,
  Texture,
  VectorKeyframeTrack,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import { registerProcObjMesh, updateProcObjMeshes } from '../map/procobj-runtime';
import { registerAnimatedObject, updateAnimatedObjects } from './animated-objects';
import { getBreakableByKey, registerBreakable } from './breakable';
import { buildEscalatorSteps, updateEscalators } from './build-escalator';
import { buildParticleEmitters, setFxLibrary, updateParticleEffects } from './build-particles';
import { coronaMaterial } from './corona';
import { disposeWorldCell, onWorldObjectDispose } from './world-resource-lifecycle';

describe('permanently retired native cell resources', () => {
  describe('negative cases', () => {
    it('retains borrowed textures and shared corona material while disposing owned resources once', () => {
      const texture = new Texture();
      const textureDispose = vi.spyOn(texture, 'dispose');
      const material = new MeshBasicMaterial({ map: texture });
      const geometry = new BoxGeometry();
      const mesh = new InstancedMesh(geometry, material, 2);
      const geometryDispose = vi.spyOn(geometry, 'dispose');
      const materialDispose = vi.spyOn(material, 'dispose');
      const instancesDispose = vi.spyOn(mesh, 'dispose');
      const coronaDispose = vi.spyOn(coronaMaterial, 'dispose');
      const glowGeometry = new BoxGeometry();
      const glowDispose = vi.spyOn(glowGeometry, 'dispose');
      const root = new Group().add(mesh, new Mesh(geometry, material), new Points(glowGeometry, coronaMaterial));
      const cleanup = vi.fn();
      onWorldObjectDispose(mesh, cleanup);
      disposeWorldCell([root]);
      disposeWorldCell([root, mesh]);
      expect(geometryDispose).toHaveBeenCalledTimes(1);
      expect(materialDispose).toHaveBeenCalledTimes(1);
      expect(instancesDispose).toHaveBeenCalledTimes(1);
      expect(glowDispose).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(textureDispose).not.toHaveBeenCalled();
      expect(coronaDispose).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('unregisters animated, procedural, breakable and escalator entries rather than retaining evicted roots', () => {
      const animated = new Object3D();
      registerAnimatedObject(
        animated,
        new AnimationClip('slide', 1, [new VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 10, 0, 0])]),
      );
      const clutter = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 1);
      registerProcObjMesh(clutter, 'grass', new Float32Array([0]));
      registerBreakable({
        breakable: {
          colours: new Uint8Array(),
          materials: [],
          positions: new Float32Array(),
          triangleMaterials: new Uint16Array(),
          triangles: new Uint16Array(),
          uvs: new Float32Array(),
        },
        key: 'retired-test',
        meshes: [clutter],
        modelName: 'grass',
        position: [0, 0, 0],
        slot: 0,
        transform: new Matrix4(),
      });
      const steps = buildEscalatorSteps(
        [{ geometry: new BoxGeometry(1, 1, 1), material: new MeshBasicMaterial() }],
        [
          {
            direction: 1,
            points: [
              [0, 0, 0],
              [0, 2, 0],
              [0, 5, 3],
              [0, 7, 3],
            ],
          },
        ],
      );
      const step = steps[0] as InstancedMesh;
      const stepWrites = vi.spyOn(step, 'setMatrixAt');
      setFxLibrary(
        new Map([
          [
            'test-retired',
            {
              boundingSphere: [0, 0, 0, 1],
              cullDist: 100,
              emitters: [
                {
                  alphaOn: true,
                  dstBlendId: 5,
                  name: 'layer',
                  srcBlendId: 4,
                  texture: 'sprite',
                  tracks: new Map([['emrate.rate', [{ time: 0, value: 1 }]]]),
                },
              ],
              name: 'test-retired',
            },
          ],
        ]),
        new Map([['sprite', new Texture()]]),
      );
      const particles = buildParticleEmitters([{ effectName: 'test-retired', position: [0, 0, 0] }]);
      expect(particles).toHaveLength(1);
      const root = new Group().add(animated, clutter, ...steps, ...particles);
      disposeWorldCell([root]);
      // Children remain attached to the retired root, making retained registry entries observable.
      const position = animated.position.clone();
      updateAnimatedObjects(0.25);
      expect(animated.position).toEqual(position);
      expect(getBreakableByKey('retired-test')).toBeUndefined();
      clutter.visible = true;
      updateProcObjMeshes([0, 0, 0], { grass: { density: 0, drawDistance: 100, enabled: false } } as Parameters<
        typeof updateProcObjMeshes
      >[1]);
      expect(clutter.visible).toBe(true);
      updateEscalators(1);
      expect(stepWrites).not.toHaveBeenCalled();
      particles[0].visible = true;
      updateParticleEffects([0, 0, 0], { drawDistance: 100, enabled: false });
      expect(particles[0].visible).toBe(true);
    });
  });
});
