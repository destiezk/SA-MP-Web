import type { RemoteFootSync } from '@samp-web/mp-sync/incoming-foot.js';
import type { AnimationData } from '@samp-web/netcode/index.js';

import { Group } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { RemotePedRig } from './remote-ped-rig';
import { RemotePlayerEntity } from './remote-player';

const LOOP: AnimationData = {
  delta: 4,
  freeze: false,
  lib: 'PED',
  lockX: false,
  lockY: false,
  loop: true,
  name: 'handsup',
  time: 0,
};
function entityWithLoop(): { attached: RemotePedRig; entity: RemotePlayerEntity } {
  const attached = rig(),
    entity = new RemotePlayerEntity('tester', null);
  entity.attach(new Group(), attached);
  entity.applyFoot(foot(), 1000);
  entity.applyScriptedAnimation(LOOP, 1000);
  entity.update(1000);
  expect(attached.decisionOf()?.source).toBe('scripted');

  return { attached, entity };
}
function foot(): RemoteFootSync {
  return {
    AnimationFlags: 0,
    AnimationID: 0,
    HealthArmour: { x: 100, y: 0 },
    Keys: 0,
    LeftRight: 0,
    PlayerID: 1,
    Position: { x: 0, y: 0, z: 13 },
    Rotation: { w: 1, x: 0, y: 0, z: 0 },
    SpecialAction: 0,
    SurfingData: { id: 0, offset: { x: 0, y: 0, z: 0 }, type: 0 },
    UpDown: 0,
    Velocity: { x: 0, y: 0, z: 0 },
    WeaponAdditionalKey: 0,
  };
}
function rig(): RemotePedRig {
  return new RemotePedRig({
    duration: () => 1,
    play: () => undefined,
    setSpeed: () => undefined,
    update: () => undefined,
  });
}
describe('remote scripted animation death ownership', () => {
  describe('negative cases', () => {
    it('cannot replay a previous-life loop when death and live sync coalesce before rendering', () => {
      const { attached, entity } = entityWithLoop();
      const clear = vi.spyOn(attached, 'clearScripted');
      entity.applyDeath(1100);
      expect(clear).toHaveBeenCalledExactlyOnceWith();
      entity.applyFoot(foot(), 1200);
      entity.update(1200);
      expect(attached.decisionOf()?.source).toBe('locomotion');
      entity.dispose();
    });
    it('cannot resurrect a death-cleared loop when a model is replaced after live sync', () => {
      const { entity } = entityWithLoop();
      entity.applyDeath(1100);
      entity.update(1100);
      entity.applyFoot(foot(), 1200);
      const replacement = rig();
      entity.attach(new Group(), replacement);
      entity.update(1200);
      expect(replacement.decisionOf()?.source).toBe('locomotion');
      entity.dispose();
    });
    it('forgets a deferred loop if death occurs before the first model finishes loading', () => {
      const entity = new RemotePlayerEntity('tester', null);
      entity.applyFoot(foot(), 1000);
      entity.applyScriptedAnimation(LOOP, 1000);
      entity.applyDeath(1100);
      entity.applyFoot(foot(), 1200);
      const attached = rig();
      entity.attach(new Group(), attached);
      entity.update(1200);
      expect(attached.decisionOf()?.source).toBe('locomotion');
      entity.dispose();
    });
    it('does not replay retained script state after repeated death notifications and model replacement', () => {
      const { entity } = entityWithLoop();
      entity.applyDeath(1100);
      entity.applyDeath(1110);
      entity.update(1120);
      entity.applyFoot(foot(), 1200);
      const replacement = rig();
      entity.attach(new Group(), replacement);
      entity.update(1200);
      expect(replacement.decisionOf()?.source).toBe('locomotion');
      entity.dispose();
    });
  });
  describe('positive cases', () => {
    it('preserves the current-life script request through a model replacement before death', () => {
      const replacement = rig(),
        { entity } = entityWithLoop();
      entity.attach(new Group(), replacement);
      entity.update(1100);
      expect(replacement.decisionOf()?.source).toBe('scripted');
      entity.dispose();
    });
    it('accepts a new scripted request after live sync resumes', () => {
      const { attached, entity } = entityWithLoop();
      entity.applyDeath(1100);
      entity.applyFoot(foot(), 1200);
      entity.applyScriptedAnimation(LOOP, 1200);
      entity.update(1200);
      expect(attached.decisionOf()?.source).toBe('scripted');
      entity.dispose();
    });
    it('preserves a later ordered script request when death and live sync coalesce before rendering', () => {
      const { attached, entity } = entityWithLoop();
      entity.applyDeath(1100);
      entity.applyScriptedAnimation({ ...LOOP, name: 'phone_talk' }, 1150);
      entity.applyFoot(foot(), 1200);
      entity.update(1200);
      expect(attached.decisionOf()).toMatchObject({ clip: 'phone_talk', source: 'scripted' });
      entity.dispose();
    });

    it('retains explicit ClearAnimations ownership across a later model replacement', () => {
      const { entity } = entityWithLoop();
      entity.clearScriptedAnimation();
      const replacement = rig();
      entity.attach(new Group(), replacement);
      entity.update(1100);
      expect(replacement.decisionOf()?.source).toBe('locomotion');
      entity.dispose();
    });
  });
});
