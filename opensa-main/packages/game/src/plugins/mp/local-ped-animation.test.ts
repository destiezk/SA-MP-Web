import { AnimationClip, Bone, Group, NumberKeyframeTrack } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { Config } from '../../interfaces/config.interface';

import { AnimationController } from '../../character/animation-controller';
import { CharacterAnimationSystem } from '../../character/character-animation.system';
import { Velocity } from '../../ecs/components';

const eid = 11;
function animated(name = 'Root'): { bone: Bone; controller: AnimationController; model: Group } {
  const model = new Group();
  const bone = new Bone();
  bone.name = name;
  model.add(bone);
  const clips = new Map(
    ['walk_civi', 'idle_stance', 'jump_launch', 'jump_glide', 'jump_land', 'car_sit'].map((name) => [
      name,
      new AnimationClip(name, 1, [new NumberKeyframeTrack('Root.position[x]', [0, 1], [0, 10])]),
    ]),
  );

  return { bone, controller: new AnimationController(model, clips, new Map([[name, bone]]), name), model };
}

describe('local ped animation rebinding', () => {
  describe('negative cases', () => {
    it('uncaches the retired mixer so it cannot keep moving the previous model', () => {
      const old = animated();
      old.controller.play('walk_civi', 0);
      old.controller.update(0.2);
      old.controller.dispose();
      old.bone.position.x = 8;
      old.controller.update(0.3);
      expect(old.bone.position.x).toBe(8);
    });
  });

  describe('positive cases', () => {
    it('copies clip phase and playback speed onto the new skeleton', () => {
      const old = animated();
      const replacement = animated('Normal');
      old.controller.play('walk_civi', 0);
      old.controller.setSpeed(2);
      old.controller.update(0.2);
      replacement.controller.copyStateFrom(old.controller);
      expect(replacement.bone.position.x).toBeCloseTo(4);
      replacement.controller.update(0.1);
      expect(replacement.bone.position.x).toBeCloseTo(6);
    });

    it('retains the held last frame of a completed non-looping clip', () => {
      const old = animated();
      const replacement = animated();
      old.controller.play('car_sit', 0, false);
      old.controller.update(1.2);
      replacement.controller.copyStateFrom(old.controller);
      replacement.controller.update(0.2);
      expect(replacement.bone.position.x).toBeCloseTo(10);
    });

    it('refreshes jump clip durations on the replacement rig', () => {
      const old = animated();
      const replacement = animated();
      const clips = new Map(
        ['jump_launch', 'jump_glide'].map((name) => [
          name,
          new AnimationClip(name, name === 'jump_launch' ? 0.05 : 1, []),
        ]),
      );
      replacement.controller = new AnimationController(
        replacement.model,
        clips,
        new Map([['Root', replacement.bone]]),
        'Root',
      );
      const root = new Group();
      root.add(old.model);
      const config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as Config;
      const system = new CharacterAnimationSystem(old.controller, eid, root, config);
      Velocity.x[eid] = 0;
      Velocity.y[eid] = 0;
      Velocity.z[eid] = 2;
      Velocity.grounded[eid] = 0;
      system.update(0.01);
      system.update(0.1);
      const play = vi.spyOn(replacement.controller, 'play');
      system.setModel(replacement.controller, replacement.model);
      system.update(0.01);
      expect(play).toHaveBeenLastCalledWith('jump_glide', 0.12, true);
    });

    it('keeps facing and scripted seat animation when replacing the visible local model', () => {
      const old = animated();
      const replacement = animated();
      const root = new Group();
      root.add(old.model);
      const config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as Config;
      const system = new CharacterAnimationSystem(old.controller, eid, root, config);
      system.faceTo(1.3);
      system.setScripted('car_sit', { facing: 0.8 });
      system.update(0.2);
      const dispose = vi.spyOn(old.controller, 'dispose');
      old.model.removeFromParent();
      root.add(replacement.model);
      replacement.model.position.z = 0.04;
      system.setModel(replacement.controller, replacement.model);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(system.getFacing()).toBe(1.3);
      expect(replacement.bone.position.x).toBeCloseTo(2);
      system.update(0.1);
      expect(root.rotation.z).toBeCloseTo(0.8);
      expect(replacement.bone.position.x).toBeCloseTo(3);
      expect(replacement.model.position.z).toBe(0.04);
    });

    it('keeps an in-progress jump rather than starting a fresh launch on skin replacement', () => {
      const old = animated();
      const replacement = animated();
      const root = new Group();
      root.add(old.model);
      const config = { gameState: 'play', movement: { runSpeed: 6, walkSpeed: 2 } } as Config;
      const system = new CharacterAnimationSystem(old.controller, eid, root, config);
      Velocity.x[eid] = 0;
      Velocity.y[eid] = 0;
      Velocity.z[eid] = -2;
      Velocity.grounded[eid] = 0;
      system.update(0.1);
      system.update(0.1);
      const play = vi.spyOn(replacement.controller, 'play');
      system.setModel(replacement.controller, replacement.model);
      system.update(0.1);
      expect(play).toHaveBeenLastCalledWith('jump_glide', 0.12, true);
    });
  });
});
