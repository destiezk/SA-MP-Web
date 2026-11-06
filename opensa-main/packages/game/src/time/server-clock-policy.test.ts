import { describe, expect, it } from 'vitest';

import { SERVER_SECONDS_PER_GAME_MINUTE, serverClockRate, serverWeatherSeconds } from './server-clock-policy';

describe('server clock policy', () => {
  describe('negative cases', () => {
    it('keeps the offline rate when offline, whatever the server last sent', () => {
      expect(serverClockRate({ clockOn: false, online: false }, 1.5)).toBe(1.5);
      expect(serverClockRate({ clockOn: true, online: false }, 1.5)).toBe(1.5);
    });

    it('freezes the clock online until the server enables it', () => {
      expect(serverClockRate({ clockOn: false, online: true }, 1.5)).toBe(0);
    });

    it('keeps the offline weather ease when offline', () => {
      expect(serverWeatherSeconds({ clockOn: false, online: false }, 6)).toBe(6);
    });

    it('keeps the weather ease while the online clock runs', () => {
      expect(serverWeatherSeconds({ clockOn: true, online: true }, 6)).toBe(6);
    });
  });

  describe('positive cases', () => {
    it('runs one game minute per second once the server enables the clock', () => {
      expect(serverClockRate({ clockOn: true, online: true }, 1.5)).toBe(SERVER_SECONDS_PER_GAME_MINUTE);
      expect(SERVER_SECONDS_PER_GAME_MINUTE).toBe(1);
    });

    it('switches weather instantly while the online clock is frozen', () => {
      expect(serverWeatherSeconds({ clockOn: false, online: true }, 6)).toBe(0);
    });
  });
});
