import { Vector3 } from 'three';

/** Reject point, line and plane inputs: Rapier can accept a zero-volume hull descriptor. */
export function hasConvexHullVolume(vertices: Float32Array): boolean {
  if (vertices.length < 12 || vertices.length % 3 !== 0 || !vertices.every(Number.isFinite)) return false;
  const origin = new Vector3().fromArray(vertices);
  const point = new Vector3();
  const axis = new Vector3();
  let lengthSq = 0;
  for (let i = 3; i < vertices.length; i += 3) {
    point.fromArray(vertices, i).sub(origin);
    if (point.lengthSq() > lengthSq) {
      lengthSq = point.lengthSq();
      axis.copy(point);
    }
  }
  if (lengthSq <= 1e-12) return false;
  const normal = new Vector3();
  const cross = new Vector3();
  let areaSq = 0;
  for (let i = 3; i < vertices.length; i += 3) {
    point.fromArray(vertices, i).sub(origin);
    cross.crossVectors(axis, point);
    if (cross.lengthSq() > areaSq) {
      areaSq = cross.lengthSq();
      normal.copy(cross);
    }
  }
  if (areaSq <= lengthSq * lengthSq * 1e-12) return false;
  normal.normalize();
  const tolerance = Math.sqrt(lengthSq) * 1e-6;
  for (let i = 3; i < vertices.length; i += 3) {
    point.fromArray(vertices, i).sub(origin);
    if (Math.abs(normal.dot(point)) > tolerance) return true;
  }

  return false;
}
