import { Euler, type Quaternion } from 'three';

const scratchEuler = new Euler(0, 0, 0, 'ZXY');
const DEGREES_TO_RADIANS = Math.PI / 180;

/**
 * Object RPCs carry degrees. GTA CMatrix::SetRotate's column bases compose
 * Rz · Rx · Ry (Core/Matrix.cpp), so native Z-up objects use positive ZXY angles.
 */
export function gtaEulerToQuaternion(rotation: { x: number; y: number; z: number }, out: Quaternion): Quaternion {
  return out.setFromEuler(
    scratchEuler.set(
      rotation.x * DEGREES_TO_RADIANS,
      rotation.y * DEGREES_TO_RADIANS,
      rotation.z * DEGREES_TO_RADIANS,
      'ZXY',
    ),
  );
}
