import { Group, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { RemoteVehicleBody, SeatPose } from './remote-vehicle';

import { RemoteVehicleEntity } from './remote-vehicle';

function bodyOf(model: string | undefined): RemoteVehicleBody {
  return {
    despawn: () => undefined,
    hold: () => undefined,
    ...(model === undefined ? {} : { model }),
    object: new Group(),
    rearSeatLocal: [0, -0.667, 0.391],
    seatLocal: [0, -0.353, 0.393],
  };
}

function seatOf(model: string | undefined, seat: number): Vector3 {
  const entity = new RemoteVehicleEntity(4);
  entity.attach(bodyOf(model));
  const out: SeatPose = { position: new Vector3(), quaternion: new Quaternion() };
  entity.seatPose(out, seat);

  return out.position.clone();
}

describe('remote vehicle tandem passenger seat', () => {
  describe('negative cases', () => {
    it('keeps the side-by-side front passenger seat for a non-quad model', () => {
      const position = seatOf('bf400', 1);
      expect(position.x).toBeGreaterThanOrEqual(0.3);
      expect(position.y).toBeCloseTo(-0.353);
    });
  });

  describe('positive cases', () => {
    it('seats the quad passenger behind the rider, centred, for any passenger seat id', () => {
      for (const seat of [1, 2, 3]) {
        const position = seatOf('quad', seat);
        expect(position.x).toBeCloseTo(0);
        expect(position.y).toBeCloseTo(-0.667);
        expect(position.z).toBeCloseTo(0.391);
      }
    });

    it('leaves the quad driver on the driver anchor', () => {
      expect(seatOf('quad', 0).y).toBeCloseTo(-0.353);
    });
  });
});
