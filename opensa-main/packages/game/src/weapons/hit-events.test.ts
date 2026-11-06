import { describe, expect, it } from 'vitest';

import { createWeaponEventBus } from './hit-events';

describe('createWeaponEventBus', () => {
  describe('negative cases', () => {
    it('stops delivering after unsubscribe', () => {
      const bus = createWeaponEventBus();
      const seen: string[] = [];
      const off = bus.on('weaponHit', (event) => seen.push(event.weapon));
      off();
      bus.emit('weaponHit', {
        dir: [0, 1, 0],
        hit: { point: [0, 0, 0], type: 'world' },
        origin: [0, 0, 0],
        weapon: 'PISTOL',
      });

      expect(seen).toEqual([]);
    });

    it('does not cross-deliver between events', () => {
      const bus = createWeaponEventBus();
      const hits: string[] = [];
      bus.on('weaponHit', (): void => { hits.push('hit'); });
      bus.emit('weaponShot', { dir: [0, 1, 0], origin: [0, 0, 0], weapon: 'PISTOL' });

      expect(hits).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('delivers weaponShot and weaponHit to their subscribers', () => {
      const bus = createWeaponEventBus();
      const shots: string[] = [];
      const hitTypes: string[] = [];
      bus.on('weaponShot', (event) => shots.push(event.weapon));
      bus.on('weaponHit', (event) => hitTypes.push(event.hit.type));

      bus.emit('weaponShot', { dir: [0, 1, 0], origin: [1, 2, 3], weapon: 'PISTOL' });
      bus.emit('weaponHit', {
        dir: [0, 1, 0],
        hit: { point: [1, 2, 3], type: 'world' },
        origin: [1, 2, 3],
        weapon: 'PISTOL',
      });

      expect(shots).toEqual(['PISTOL']);
      expect(hitTypes).toEqual(['world']);
    });

    it('supports several subscribers on one event (netcode + effects later)', () => {
      const bus = createWeaponEventBus();
      let first = 0;
      let second = 0;
      bus.on('weaponShot', (): void => {
        first += 1;
      });
      bus.on('weaponShot', (): void => {
        second += 1;
      });
      bus.emit('weaponShot', { dir: [0, 1, 0], origin: [0, 0, 0], weapon: 'MP5' });

      expect(first).toBe(1);
      expect(second).toBe(1);
    });
  });
});
