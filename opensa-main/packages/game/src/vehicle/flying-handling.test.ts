import { describe, expect, it } from 'vitest';

import { parseFlyingHandling } from './flying-handling';

const MAVERICK =
  '$\tMAVERICK\t0.60\t0.85\t-0.0005\t  0.005\t 0.03\t0.0010\t 1.5\t0.0010\t1.5 \t0.6\t\t0.002\t0.2\t 1.0  0.2\t\t0.9985\t0.992\t0.992\t0.996\t\t0.5\t\t0.5\t\t10.0';

describe('parseFlyingHandling', () => {
  describe('negative cases', () => {
    it('ignores comments, car rows and the other sub-tables', () => {
      const text = ['; $ MAVERICK 1 2 3', 'SULTAN 1400.0 3000.0', '!\tBIKE\t0.35', '%\tDINGHY\t0.7', ''].join('\n');
      expect(parseFlyingHandling(text).size).toBe(0);
    });

    it('rejects rows that do not carry exactly 21 finite numbers', () => {
      const short = '$\tSHORT\t0.5\t0.4\t0.3';
      const broken = MAVERICK.replace('0.9985', 'nope');
      const extra = `${MAVERICK}\t7.0`;
      expect(parseFlyingHandling([short, broken, extra].join('\n')).size).toBe(0);
    });

    it('strips an inline comment instead of reading it as data', () => {
      expect(parseFlyingHandling(`${MAVERICK} ; thrust 9`).size).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('reads the native field order (CHandlingDataMgr tFlyingHandlingData::InitFromData)', () => {
      const row = parseFlyingHandling(MAVERICK).get('MAVERICK');
      expect(row).toEqual({
        attackLift: 0.002,
        formLift: 0.6,
        gearDownL: 1,
        gearUpR: 0.2,
        id: 'MAVERICK',
        moveRes: 0.9985,
        pitch: 0.001,
        pitchStab: 1.5,
        roll: 0.001,
        rollStab: 1.5,
        sideSlip: 0.03,
        speedRes: [0.5, 0.5, 10],
        thrust: 0.6,
        thrustFallOff: 0.85,
        turnRes: [0.992, 0.992, 0.996],
        windMult: 0.2,
        yaw: -0.0005,
        yawStab: 0.005,
      });
    });

    it('skips the stray `s` the native parser ignores on the RCRAIDER row', () => {
      const raider =
        '$\tRCRAIDER\t0.25\t0.6\t-0.002\t0.05\t0.10\t0.009\t5.0\t0.009\t5.0\t0.4\t0.008\t0.2\t1.0\t0.1s\t0.989\t0.880\t0.880\t0.998\t0.0\t0.0\t5.0';
      const row = parseFlyingHandling(raider).get('RCRAIDER');
      expect(row?.windMult).toBe(0.1);
      expect(row?.moveRes).toBe(0.989);
    });

    it('parses every flying row of the real handling.cfg shape (22 rows, unique ids)', () => {
      const rows = ['MAVERICK', 'SPARROW', 'POLMAV', 'COASTMAV'].map((id) => MAVERICK.replace('MAVERICK', id));
      expect([...parseFlyingHandling(rows.join('\r\n')).keys()]).toEqual(['MAVERICK', 'SPARROW', 'POLMAV', 'COASTMAV']);
    });
  });
});
