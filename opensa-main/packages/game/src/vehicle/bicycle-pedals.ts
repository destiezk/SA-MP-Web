import type { Object3D } from 'three';

import { Quaternion, Vector3 } from 'three';

const AXLE = new Vector3(1, 0, 0);

/** Restore native chainset/pedal frames that the static vehicle builder flattens into model space. */
export class BicyclePedals {
  private angle = 0;
  private readonly base = new Quaternion();
  private cadence = 0;
  private readonly chainset: Object3D | undefined;
  private readonly pedals: { object: Object3D; rotation: Quaternion }[] = [];
  private readonly rotation = new Quaternion();

  constructor(root: Object3D) {
    const chainset = root.getObjectByName('chainset');
    const left = root.getObjectByName('pedal_l'),
      right = root.getObjectByName('pedal_r');
    if (!chainset || !left || !right) return;
    this.chainset = chainset;
    this.base.copy(chainset.quaternion);
    root.updateWorldMatrix(true, true);
    for (const pedal of [left, right]) {
      if (pedal.parent !== chainset) chainset.attach(pedal);
      this.pedals.push({ object: pedal, rotation: pedal.quaternion.clone() });
    }
  }

  setCadence(cyclesPerSecond: number): void {
    this.cadence = Number.isFinite(cyclesPerSecond) ? Math.max(-4, Math.min(4, cyclesPerSecond)) : 0;
  }

  snapshot(): { angle: number; available: boolean; cyclesPerSecond: number } {
    return { angle: this.angle, available: this.chainset !== undefined, cyclesPerSecond: this.cadence };
  }

  update(delta: number): void {
    if (!this.chainset || !Number.isFinite(delta) || delta <= 0) return;
    this.angle = (this.angle - this.cadence * delta * Math.PI * 2) % (Math.PI * 2);
    this.rotation.setFromAxisAngle(AXLE, this.angle);
    this.chainset.quaternion.copy(this.base).multiply(this.rotation);
    this.rotation.invert();
    // The platform on each pedal stays level while its authored offset orbits the crank axle.
    for (const pedal of this.pedals) pedal.object.quaternion.copy(this.rotation).multiply(pedal.rotation);
  }
}
