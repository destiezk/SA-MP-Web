import { describe, expect, it } from 'vitest';
import { OfflineRespawn } from './offline-respawn';

describe('offline death lifecycle', () => {
  it('starts once, waits, and respawns once per offline death', () => {
    const lifecycle = new OfflineRespawn(3000);
    expect(lifecycle.update(100, true, true)).toBe('begin');
    expect(lifecycle.update(3099, true, true)).toBe('none');
    expect(lifecycle.update(3100, true, true)).toBe('respawn');
    expect(lifecycle.update(3200, true, true)).toBe('none');
    expect(lifecycle.update(3300, true, false)).toBe('none');
    expect(lifecycle.update(3400, true, true)).toBe('begin');
  });
  it('does not respawn a multiplayer life and cancels a pending offline death on connect or heal', () => {
    const lifecycle = new OfflineRespawn(3000);
    expect(lifecycle.update(0, false, true)).toBe('none');
    expect(lifecycle.update(4000, false, true)).toBe('none');
    expect(lifecycle.update(5000, true, true)).toBe('begin');
    expect(lifecycle.update(6000, false, true)).toBe('cancel');
    expect(lifecycle.update(10000, false, true)).toBe('none');
    expect(lifecycle.update(11000, true, true)).toBe('begin');
    expect(lifecycle.update(12000, true, false)).toBe('cancel');
    expect(lifecycle.update(15000, true, false)).toBe('none');
  });
});
