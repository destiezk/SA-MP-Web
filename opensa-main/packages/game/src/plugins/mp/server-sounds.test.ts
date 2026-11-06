import { describe, expect, it } from 'vitest';

import { SFX_BANK } from '../../audio/sound-ids';
import { SERVER_SOUNDS, serverSoundLayers, serverSoundRef } from './server-sounds';

describe('serverSoundRef', () => {
  describe('negative cases', () => {
    it('is silent (null) for unmapped ids', () => {
      expect(serverSoundRef(0)).toBeNull();
      expect(serverSoundRef(1)).toBeNull();
      expect(serverSoundRef(1059)).toBeNull(); // GOGO_PLAYER_FIRE — a mission-bank sound
      expect(serverSoundRef(99999)).toBeNull();
    });

    it('is silent for the SCRIPT-pak slot sounds the project does not ship', () => {
      expect(serverSoundRef(4203)).toBeNull(); // AE_SCRIPT_SLOT__INSERT_COIN
      expect(serverSoundRef(17802)).toBeNull(); // AE_SCRIPT_SLOT__GYM_BOXING_BELL
    });

    it('never picks outside a sample range even for a random() of 1', () => {
      expect(serverSoundRef(1140, () => 1)!.sound).toBe(28);
    });

    it('stays silent for ids whose vanilla handler needs banks the build does not ship', () => {
      // ambience tracks (streams), SCRIPT-pak wavs, per-mission bank slots, physical-guarded weapon events
      for (const id of [2, 999, 1062, 1068, 1132, 1157, 1007, 1041, 1170, 2000, 5201, 6003, 17802]) {
        expect(serverSoundLayers(id)).toStrictEqual([]);
      }
    });

    it('stays silent for resident events that need a mid-sample start or a dynamically loaded slot', () => {
      for (const id of [1027, 1095, 1100, 1101, 1145, 1147, 1163]) {
        expect(serverSoundLayers(id)).toStrictEqual([]);
      }
    });

    it('stays silent for ids whose handler is a bare return in the native switch', () => {
      for (const id of [1002, 1003, 1099, 1146]) {
        expect(serverSoundLayers(id)).toStrictEqual([]);
      }
    });
  });

  describe('positive cases', () => {
    it('maps the race countdown and the part-mission ding onto FRONTEND_GAME', () => {
      expect(serverSoundRef(1056)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 6 });
      expect(serverSoundRef(1057)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 12 });
      expect(serverSoundRef(1058)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 18 });
    });

    it('maps the shop sounds: purchase as recorded, denied pitched down', () => {
      expect(serverSoundRef(1052)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 27 });
      expect(serverSoundRef(1054)).toStrictEqual(serverSoundRef(1052));
      expect(serverSoundRef(1053)).toStrictEqual({
        bank: SFX_BANK.GENRL_FRONTEND_GAME,
        playbackRate: 0.841,
        sound: 27,
      });
      expect(serverSoundRef(1055)).toStrictEqual(serverSoundRef(1053));
    });

    it('maps the roulette cash sounds onto the FRONTEND_MENU select/back/error', () => {
      expect(serverSoundRef(1083)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_MENU, playbackRate: 1, sound: 6 });
      expect(serverSoundRef(1084)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_MENU, playbackRate: 1, sound: 0 });
      expect(serverSoundRef(1085)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_MENU, playbackRate: 1, sound: 2 });
    });

    it('maps the checkpoint beeps onto the ding at three pitches', () => {
      expect(serverSoundRef(1137)!.playbackRate).toBe(1.12);
      expect(serverSoundRef(1138)!.playbackRate).toBe(1);
      expect(serverSoundRef(1139)!.playbackRate).toBe(1.26);
      expect(new Set([1137, 1138, 1139].map((id) => serverSoundRef(id)!.sound))).toStrictEqual(new Set([18]));
    });

    it('picks a random crash sample for the car smash', () => {
      expect(serverSoundRef(1140, () => 0)).toStrictEqual({
        bank: SFX_BANK.GENRL_COLLISIONS,
        playbackRate: 1,
        sound: 20,
      });
      expect(serverSoundRef(1140, () => 0.5)!.sound).toBe(24);
      expect(serverSoundRef(1140, () => 0.999)!.sound).toBe(28);
    });

    it('maps the melee hit sounds onto the GENRL WEAPONS bank, layered and with the native volume offsets', () => {
      expect(serverSoundLayers(1130)).toStrictEqual([
        { bank: SFX_BANK.GENRL_WEAPONS, gain: 1, playbackRate: 1, sound: 58 }, // KNUCKLE
        { bank: SFX_BANK.GENRL_WEAPONS, gain: 1, playbackRate: 1, sound: 40 }, // BOX_FACE1
      ]);
      expect(serverSoundLayers(1135)[0].sound).toBe(34); // BASEBALL_BAT
      expect(serverSoundLayers(1135)[0].gain).toBeCloseTo(10 ** (5 / 20), 9); // +5 dB
      expect(serverSoundLayers(1136)[0].sound).toBe(82); // STOMP1
      expect(serverSoundLayers(1136)[0].gain).toBeCloseTo(10 ** (-3 / 20), 9); // -3 dB
    });

    it('maps the car-crash family onto one random COLLISIONS sample 20..28', () => {
      for (const id of [1009, 1140, 1148]) {
        expect(serverSoundLayers(id, () => 0)).toStrictEqual([
          { bank: SFX_BANK.GENRL_COLLISIONS, gain: 1, playbackRate: 1, sound: 20 },
        ]);
        expect(serverSoundLayers(id, () => 0.999)[0].sound).toBe(28);
      }
    });

    it('layers the gate smash: a random crash plus the SOLID_METAL clang', () => {
      expect(serverSoundLayers(1141, () => 0).map((layer) => layer.sound)).toStrictEqual([20, 65]);
      expect(serverSoundLayers(1141, () => 0.5).map((layer) => layer.bank)).toStrictEqual([
        SFX_BANK.GENRL_COLLISIONS,
        SFX_BANK.GENRL_COLLISIONS,
      ]);
    });

    it('maps the ammunation gun collision, car mod, respray, property and pickup sounds', () => {
      expect(serverSoundRef(1131)).toStrictEqual({ bank: SFX_BANK.GENRL_COLLISIONS, playbackRate: 1, sound: 33 });
      expect(serverSoundRef(1133)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 9 });
      expect(serverSoundRef(1134)).toStrictEqual({ bank: SFX_BANK.GENRL_WEAPONS, playbackRate: 1, sound: 28 });
      expect(serverSoundRef(1149)).toStrictEqual(serverSoundRef(1138));
      expect(serverSoundRef(1150)).toStrictEqual({ bank: SFX_BANK.GENRL_FRONTEND_GAME, playbackRate: 1, sound: 16 });
    });

    it('keeps the single-sample resolver equal to the first layer', () => {
      for (const id of [1052, 1130, 1141, 1150]) {
        const first = serverSoundLayers(id, () => 0.3)[0];
        expect(serverSoundRef(id, () => 0.3)).toStrictEqual({
          bank: first.bank,
          playbackRate: first.playbackRate,
          sound: first.sound,
        });
      }
    });

    it('returns unit gain for every frontend sound', () => {
      for (const id of [1052, 1053, 1056, 1057, 1058, 1083, 1137, 1139]) {
        expect(serverSoundLayers(id)[0].gain).toBe(1);
      }
    });

    it('covers exactly the documented id set', () => {
      expect(
        Object.keys(SERVER_SOUNDS)
          .map(Number)
          .sort((a, b) => a - b),
      ).toStrictEqual([
        1009, 1052, 1053, 1054, 1055, 1056, 1057, 1058, 1083, 1084, 1085, 1130, 1131, 1133, 1134, 1135, 1136, 1137,
        1138, 1139, 1140, 1141, 1148, 1149, 1150,
      ]);
    });
  });
});
