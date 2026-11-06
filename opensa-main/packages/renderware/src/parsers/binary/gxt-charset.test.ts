import { describe, expect, it } from 'vitest';

import { decodeGxtText, detectGxtScript } from './gxt-charset';

const LETTERS_500 = 'A'.repeat(600);

describe('detectGxtScript', () => {
  describe('negative cases', () => {
    it('does not call a script from too few letters, even when all of them are capitals', () => {
      expect(detectGxtScript(['LOC CAHTOC', 'MOCT FAHT'])).toBe('latin');
    });

    it('calls a mixed-case table Latin', () => {
      expect(detectGxtScript(['Los Santos International'.repeat(30), LETTERS_500])).toBe('latin');
    });

    it('ignores the lowercase letters inside ~ tokens', () => {
      expect(detectGxtScript([`~z~${LETTERS_500}`, `~n~~w~${LETTERS_500}`, 'Ocean Flats'.repeat(100)])).toBe('latin');
    });
  });

  describe('positive cases', () => {
    it('calls an all-capital table (the Russian 1C layout) cyrillic-1c', () => {
      expect(detectGxtScript(['LOC CAHTOC NHTEPHEWNOHAL', `~z~${LETTERS_500}`, 'x'])).toBe('cyrillic-1c');
    });
  });
});

describe('decodeGxtText', () => {
  describe('negative cases', () => {
    it('keeps ~ tokens verbatim in both scripts', () => {
      expect(decodeGxtText('~k~~PED_FIREWEAPON~ A', 'latin')).toBe('~k~~PED_FIREWEAPON~ A');
      expect(decodeGxtText('~z~4EPHOE', 'cyrillic-1c')).toBe('~z~ЧЕРНОЕ');
      expect(decodeGxtText('~k~~PED_FIREWEAPON~', 'cyrillic-1c')).toBe('~k~~PED_FIREWEAPON~');
    });

    it('leaves a Latin table alone apart from its accents and non-breaking spaces', () => {
      expect(decodeGxtText('Ocean Flats', 'latin')).toBe('Ocean Flats');
      expect(decodeGxtText('Z4 3 6', 'latin')).toBe('Z4 3 6');
    });

    it('does not turn a number into a letter', () => {
      expect(decodeGxtText('24-7', 'cyrillic-1c')).toBe('24-7');
      expect(decodeGxtText('AK47', 'cyrillic-1c')).toBe('АК47');
      expect(decodeGxtText('YPOBEHJ 6', 'cyrillic-1c')).toBe('УРОВЕНЬ 6');
      expect(decodeGxtText('~z~KPACHOE - 16', 'cyrillic-1c')).toBe('~z~КРАСНОЕ - 16');
    });

    it('leaves the slots without a letter (I, punctuation, lowercase) as they are', () => {
      expect(decodeGxtText('FBI, a-b!', 'cyrillic-1c')).toBe('ГВI, a-b!');
    });

    it('does not turn the Spanish inverted question mark into an inverted exclamation mark', () => {
      expect(decodeGxtText('\xafC\xa6mo?', 'latin')).not.toContain('¡');
    });

    it('keeps an unmapped high byte of a Latin table as it is', () => {
      expect(decodeGxtText('\xb5', 'latin')).toBe('\xb5');
    });
  });

  describe('positive cases', () => {
    it('reads the Russian 1C layout as Cyrillic (real install strings)', () => {
      expect(decodeGxtText('LOC CAHTOC NHTEPHEWNOHAL', 'cyrillic-1c')).toBe('ЛОС САНТОС ИНТЕРНЕШИОНАЛ');
      expect(decodeGxtText('ZLRG CAHTA MAPNR', 'cyrillic-1c')).toBe('ПЛЯЖ САНТА МАРИЯ');
      expect(decodeGxtText('MOCT FAHT', 'cyrillic-1c')).toBe('МОСТ ГАНТ');
      expect(decodeGxtText('AKPS 4EPHNKN', 'cyrillic-1c')).toBe('АКРЫ ЧЕРНИКИ');
      expect(decodeGxtText('QEHTP KOHVEPEHQNN', 'cyrillic-1c')).toBe('ЦЕНТР КОНФЕРЕНЦИИ');
    });

    it('reads 3, 4 and 6 as letters inside and at the end of words', () => {
      expect(decodeGxtText('3ELEHSE', 'cyrillic-1c')).toBe('ЗЕЛЕНЫЕ');
      expect(decodeGxtText('6SK', 'cyrillic-1c')).toBe('БЫК');
      expect(decodeGxtText('N3 ZPO6', 'cyrillic-1c')).toBe('ИЗ ПРОБ');
      expect(decodeGxtText('X33EP', 'cyrillic-1c')).toBe('ХЗЗЕР');
    });

    it('reads _ as a non-breaking space', () => {
      expect(decodeGxtText('A_B', 'cyrillic-1c')).toBe('А В');
      expect(decodeGxtText('Niveau_6', 'latin')).toBe('Niveau 6');
    });

    it('reads the Spanish punctuation slots (real install strings): 0xAF is ¿, ^ is ¡', () => {
      expect(decodeGxtText('~r~\xafC\xa6mo? \xafQu\x9e?', 'latin')).toBe('~r~¿Cómo? ¿Qué?');
      expect(decodeGxtText('~r~^Al veh\xa2culo!', 'latin')).toBe('~r~¡Al vehículo!');
      expect(decodeGxtText('se\xaeor, SE\xadAL', 'latin')).toBe('señor, SEÑAL');
    });

    it('reads the western accent slots (real install strings)', () => {
      expect(decodeGxtText('Little M\x9exico', 'latin')).toBe('Little México');
      expect(decodeGxtText('Casino Cal\xa2gula', 'latin')).toBe('Casino Calígula');
      expect(decodeGxtText('K\xacstenwache', 'latin')).toBe('Küstenwache');
      expect(decodeGxtText('\x81rea restringida', 'latin')).toBe('Área restringida');
    });
  });
});
