import type { TrainCaptureInput } from './train-capture';

/**
 * [JUDGEMENT] Passenger twins follow the received chassis pose; they do not own
 * a rail controller. Driver twins use the existing direction-based rail seed and,
 * when the stream supplied it, the capture data for the takeover speed seed
 * (train-capture.ts). Without capture data the driver starts at rest.
 */
export type TrainTwinMode =
  | { kind: 'driver'; clockwise: boolean; capture?: TrainCaptureInput }
  | { kind: 'passenger'; rotation: readonly [number, number, number, number] };

export function trainTwinMode(
  modelId: number,
  passenger: boolean,
  spawnAngle: number,
  receivedRotation: readonly [number, number, number, number],
  capture?: TrainCaptureInput | null,
): TrainTwinMode | undefined {
  if (modelId !== 537 && modelId !== 538 && modelId !== 449) return undefined;
  if (passenger) return { kind: 'passenger', rotation: receivedRotation };
  return capture
    ? { kind: 'driver', clockwise: spawnAngle > 180, capture }
    : { kind: 'driver', clockwise: spawnAngle > 180 };
}
