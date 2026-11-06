import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import {
  CHECKPOINT_COLOR,
  CHECKPOINT_HEIGHT,
  checkpointCylinderOf,
  RACE_CHECKPOINT_COLOR,
  raceCheckpointColor,
  raceCheckpointCylinderOf,
} from './checkpoint-style';
import { CheckpointSystem } from './checkpoint-system';

describe('checkpoint style', () => {
  it('the cylinder centres ON the wire position with the RPC size as RADIUS', () => {
    expect(checkpointCylinderOf({ position: { x: 10, y: 20, z: 30 }, size: 5 })).toEqual({
      centerX: 10,
      centerY: 20,
      centerZ: 30 + CHECKPOINT_HEIGHT / 2,
      radius: 5,
    });
  });

  it('race checkpoints use the same cylinder shape', () => {
    expect(
      raceCheckpointCylinderOf({
        nextPosition: { x: 0, y: 0, z: 0 },
        position: { x: 1, y: 2, z: 3 },
        size: 6,
        type: 0,
      }),
    ).toMatchObject({ radius: 6 });
  });

  it('normal is red, race is yellow (v1 ignores the per-type arrows)', () => {
    expect(CHECKPOINT_COLOR).toBe(0xe03428);
    expect(raceCheckpointColor(0)).toBe(RACE_CHECKPOINT_COLOR);
    expect(raceCheckpointColor(1)).toBe(RACE_CHECKPOINT_COLOR);
  });
});

describe('CheckpointSystem', () => {
  function harness(): { root: Group; system: CheckpointSystem } {
    const root = new Group();
    const system = new CheckpointSystem({ entityRoot: root });

    return { root, system };
  }

  it('set places one mesh; disable removes it (both kinds independently)', () => {
    const { root, system } = harness();
    system.setCheckpoint({ position: { x: 1, y: 2, z: 3 }, size: 5 });
    expect(root.children[0].children.length).toBe(1);
    const mesh = root.children[0].children[0] as unknown as {
      material: { color: { getHex(): number } };
      position: { x: number; y: number; z: number };
    };
    expect(mesh.material.color.getHex()).toBe(CHECKPOINT_COLOR);
    expect(mesh.position).toMatchObject({ x: 1, y: 2, z: 3 + CHECKPOINT_HEIGHT / 2 });

    system.setRaceCheckpoint({ nextPosition: { x: 0, y: 0, z: 0 }, position: { x: 4, y: 5, z: 6 }, size: 6, type: 0 });
    expect(root.children[0].children.length).toBe(2);
    const race = root.children[0].children[1] as unknown as { material: { color: { getHex(): number } } };
    expect(race.material.color.getHex()).toBe(RACE_CHECKPOINT_COLOR);

    system.disableCheckpoint();
    expect(root.children[0].children.length).toBe(1);
    system.setCheckpoint({ position: { x: 0, y: 0, z: 0 }, size: 1 }); // replaces, not stacks
    expect(root.children[0].children.length).toBe(2);

    system.dispose();
    expect(root.children.length).toBe(0); // the whole marker root detaches
  });
});
