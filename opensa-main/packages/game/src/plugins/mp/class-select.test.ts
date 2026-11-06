import { describe, expect, it } from 'vitest';

import { spawnClassIdOf } from './class-select';

describe('spawnClassIdOf (the deterministic panel-Enter class)', () => {
  it('the CONFIRMED reply wins (the displayed class is the spawned class)', () => {
    expect(spawnClassIdOf(2, 5)).toBe(2);
  });

  it('the optimistic cycle ref only bridges a missing reply', () => {
    expect(spawnClassIdOf(null, 5)).toBe(5);
    expect(spawnClassIdOf(0, 5)).toBe(0); // class 0 is a real id, not a nullish stand-in
  });
});
