import type { AnimationData } from '@samp-web/netcode/index.js';

import { describe, expect, it, vi } from 'vitest';

import { LocalScriptedAnimation } from './local-scripted-animation';
import { RemotePedRig, resetReportedAnimations } from './remote-ped-rig';

/**
 * Companion of the PED golden matrix: the matrix resets the process state per row, so it cannot see the
 * dedupe KEY of the legacy report (a constant key would silence a second, different unknown clip). These
 * pairs run several inputs through one process state. They only use API that existed before the
 * animation-library work and pass against the pre-change sources too.
 */
function anim(lib: string, name: string): AnimationData {
  return { delta: 4.1, freeze: false, lib, lockX: false, lockY: false, loop: true, name, time: 0 };
}

const library = { duration: (name: string): number => (name === 'handsup' ? 2 : 0) };

function rigWith(warn: (message: string) => void): RemotePedRig {
  return new RemotePedRig(
    { ...library, play: () => undefined, setSpeed: () => undefined, update: () => undefined },
    { warn },
  );
}

describe('legacy unsupported-animation dedupe keys', () => {
  describe('negative cases', () => {
    it('two DIFFERENT unknown PED clips both warn, the same one (any case) warns once (remote rig)', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();
      const rig = rigWith(warn);

      rig.applyScripted(anim('PED', 'bogus_one'), 0);
      rig.applyScripted(anim('PED', 'BOGUS_ONE'), 1);
      rig.applyScripted(anim('ped', 'bogus_two'), 2);

      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        'ApplyAnimation: unknown ped.ifp clip "bogus_one"',
        'ApplyAnimation: unknown ped.ifp clip "bogus_two"',
      ]);
    });

    it('two different unknown PED clips both warn (local owner), sharing the dedupe with the rigs', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();
      const owner = new LocalScriptedAnimation({ library, warn });

      owner.apply(anim('PED', 'bogus_one'), 0);
      owner.apply(anim('PED', 'bogus_two'), 1);
      rigWith(warn).applyScripted(anim('PED', 'bogus_one'), 2); // already reported process-wide

      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('two different unsupported libraries both warn, one library warns once whatever the clip or case', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();
      const rig = rigWith(warn);

      rig.applyScripted(anim('DANCING', 'a'), 0);
      rig.applyScripted(anim('dancing', 'b'), 1);
      rig.applyScripted(anim('WOP', 'a'), 2);

      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        'ApplyAnimation: library "DANCING" is not available (only PED is packed)',
        'ApplyAnimation: library "WOP" is not available (only PED is packed)',
      ]);
    });
  });

  describe('positive cases', () => {
    it('a known PED clip never warns', () => {
      resetReportedAnimations();
      const warn = vi.fn<(message: string) => void>();

      expect(rigWith(warn).applyScripted(anim('PED', 'handsup'), 0)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
