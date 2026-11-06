import { describe, expect, it, vi } from 'vitest';

import { ScriptEffects } from './script-effects';

describe('ScriptEffects', () => {
  describe('negative cases', () => {
    it('ignores events of other kinds', () => {
      const effects = new ScriptEffects();
      effects.applyWorldState({ kind: 'clock', shown: true });
      effects.applyWorldState({ kind: 'weather', weather: 3 });
      effects.applyPlayerEffect({ health: 50, kind: 'health' });
      effects.applyPlayerEffect({ kind: 'wantedLevel', level: 4 });
      expect(effects.snapshot()).toEqual({ drunkLevel: 0, widescreen: false });
    });

    it('does not clear while connecting or online', () => {
      const effects = new ScriptEffects();
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: 900 });
      effects.syncConnection('connecting');
      effects.syncConnection('online');
      expect(effects.snapshot()).toEqual({ drunkLevel: 900, widescreen: true });
    });

    it('keeps an effect that arrives during connecting through the next frames', () => {
      const effects = new ScriptEffects();
      effects.syncConnection('connecting');
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.syncConnection('connecting');
      effects.syncConnection('online');
      expect(effects.widescreen.enabled()).toBe(true);
    });

    it('a repeated closed frame does not notify again', () => {
      const effects = new ScriptEffects();
      const seen = vi.fn();
      effects.widescreen.onChange(seen);
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.syncConnection('closed');
      effects.syncConnection('closed');
      effects.syncConnection('closed');
      expect(seen.mock.calls).toEqual([[true], [false]]);
    });

    it('sanitises an unusable drunk level instead of storing it', () => {
      const effects = new ScriptEffects();
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: Number.NaN });
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: -40 });
      expect(effects.snapshot().drunkLevel).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('applies RPC 111 and RPC 35 events', () => {
      const effects = new ScriptEffects();
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: 2000 });
      expect(effects.snapshot()).toEqual({ drunkLevel: 2000, widescreen: true });
    });

    it('clears on a closed frame even when the frame loop never saw the connection online', () => {
      const effects = new ScriptEffects();
      effects.syncConnection('connecting');
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.syncConnection('closed');
      expect(effects.snapshot()).toEqual({ drunkLevel: 0, widescreen: false });
    });

    it('clears on the closed frame and notifies the HUD subscribers', () => {
      const effects = new ScriptEffects();
      const seen = vi.fn();
      effects.widescreen.onChange(seen);
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.syncConnection('closed');
      expect(seen).toHaveBeenLastCalledWith(false);
    });

    it('applies a session RPC 40 reset delivered as normal events (widescreen off, drunk 0)', () => {
      const effects = new ScriptEffects();
      effects.applyWorldState({ enabled: true, kind: 'widescreen' });
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: 2000 });
      effects.applyWorldState({ enabled: false, kind: 'widescreen' });
      effects.applyPlayerEffect({ kind: 'drunkLevel', level: 0 });
      expect(effects.snapshot()).toEqual({ drunkLevel: 0, widescreen: false });
    });
  });
});
