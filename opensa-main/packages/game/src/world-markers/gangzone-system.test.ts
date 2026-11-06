import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { ServerGangZone } from './types';

import { ZONE_HEIGHT_ABOVE_PLAYER } from './gangzone-style';
import { GangZoneSystem } from './gangzone-system';

function harness(): { advance: (ms: number) => void; root: Group; system: GangZoneSystem } {
  const root = new Group();
  let nowMs = 0;
  const system = new GangZoneSystem({ entityRoot: root, now: (): number => nowMs, playerPosition: () => [20, 20, 5] });

  return {
    advance(ms: number): void {
      nowMs += ms;
    },
    root,
    system,
  };
}

function zone(overrides: Partial<ServerGangZone> = {}): ServerGangZone {
  return {
    Col: { a: 0x80, b: 0, g: 255, r: 0 },
    FlashColor: null,
    ID: 1,
    Max: { x: 40, y: 40 },
    Min: { x: 0, y: 0 },
    ...overrides,
  };
}

describe('GangZoneSystem', () => {
  describe('negative cases', () => {
    it('hide of an unknown id is a no-op', () => {
      const { root, system } = harness();
      system.hide(999);
      expect(root.children[0].children.length).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('show places the quad at the box centre riding the player z; hide removes it', () => {
      const { root, system } = harness();
      system.show(zone());
      system.update();
      const mesh = root.children[0].children[0];
      expect(mesh?.position).toMatchObject({ x: 20, y: 20, z: 5 + ZONE_HEIGHT_ABOVE_PLAYER });
      expect(mesh?.visible).toBe(true); // the player (20,20) is inside

      system.hide(1);
      expect(root.children[0].children.length).toBe(0);
    });

    it('flashing recolours at the cadence; stopFlash holds the base colour', () => {
      const { advance, root, system } = harness();
      system.show(zone());
      system.updateZone(zone({ FlashColor: { a: 0x80, b: 255, g: 0, r: 0 } }));
      advance(600); // second half-cycle -> flash colour
      system.update();
      const material = (root.children[0].children[0] as unknown as { material: { color: { getHex(): number } } })
        .material;
      expect(material.color.getHex()).toBe(0x0000ff);

      system.updateZone(zone());
      advance(600);
      system.update();
      expect(
        (
          root.children[0].children[0] as unknown as { material: { color: { getHex(): number } } }
        ).material.color.getHex(),
      ).toBe(0x00ff00);
    });

    it('culls the quad when the player is far from the box', () => {
      const root = new Group();
      const system = new GangZoneSystem({ entityRoot: root, playerPosition: () => [500, 500, 0] });
      system.show(zone());
      system.update();
      expect(root.children[0].children[0]?.visible).toBe(false);
    });
  });
});
