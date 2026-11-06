import { BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial } from 'three';

import type { BoatWakePoint, BoatWakeTrail } from './boat-wake';
import type { WaterHeightSampler } from './water-surface';

import { BOAT_WAKE_MAX_POINTS } from './boat-wake';

const MAX_TRAILS = 32;
const MAX_VERTICES = MAX_TRAILS * (BOAT_WAKE_MAX_POINTS - 1) * 6;

/** Owned, bounded foam geometry in native Z-up. It never participates in collision or buoyancy. */
export class BoatWakeMesh {
  readonly object: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly alpha = new Float32Array(MAX_VERTICES);
  private readonly geometry = new BufferGeometry();
  private readonly material = new ShaderMaterial({
    depthWrite: false,
    fragmentShader: `varying float vAlpha; varying vec2 vUv; varying vec3 vWorld;
      void main(){float edge=1.-smoothstep(.2,1.,abs(vUv.x));
      float foam=.55+.45*sin(vUv.y*3.1+sin(vUv.x*8.));
      float fade=1.-smoothstep(50.,80.,distance(cameraPosition.xz,vWorld.xz));
      gl_FragColor=vec4(.78,.9,.94,vAlpha*edge*foam*fade);}`,
    side: DoubleSide,
    transparent: true,
    vertexShader: `attribute float wakeAlpha; varying float vAlpha; varying vec2 vUv; varying vec3 vWorld;
      void main(){vAlpha=wakeAlpha;vUv=uv;vWorld=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  });
  private readonly positions = new Float32Array(MAX_VERTICES * 3);
  private readonly uv = new Float32Array(MAX_VERTICES * 2);

  constructor(private readonly sampleWater?: WaterHeightSampler) {
    this.geometry.setAttribute('position', new BufferAttribute(this.positions, 3).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('wakeAlpha', new BufferAttribute(this.alpha, 1).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('uv', new BufferAttribute(this.uv, 2).setUsage(DynamicDrawUsage));
    this.geometry.setDrawRange(0, 0);
    this.object = new Mesh(this.geometry, this.material);
    this.object.name = 'Boat wakes';
    this.object.frustumCulled = false;
    this.object.renderOrder = 2;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }

  update(trails: readonly BoatWakeTrail[]): void {
    let vertex = 0;
    const write = (point: BoatWakePoint, side: number, longitudinal: number): void => {
      const dx = point.direction[1] * point.width * side;
      const dy = -point.direction[0] * point.width * side;
      const x = point.position[0] + dx,
        y = point.position[1] + dy;
      const z = this.sampleWater?.(x, y) ?? point.position[2];
      this.positions.set([x, y, z + 0.025], vertex * 3);
      this.alpha[vertex] = point.opacity;
      this.uv.set([side, longitudinal], vertex * 2);
      vertex += 1;
    };
    for (const trail of trails.slice(0, MAX_TRAILS)) {
      const points = trail.points.slice(0, BOAT_WAKE_MAX_POINTS);
      for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1],
          b = points[i];
        if (Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]) > 13) continue;
        if (
          this.sampleWater &&
          [a, b].some((point) =>
            [-1, 1].some(
              (side) =>
                this.sampleWater!(
                  point.position[0] + point.direction[1] * point.width * side,
                  point.position[1] - point.direction[0] * point.width * side,
                ) === null,
            ),
          )
        )
          continue;
        write(a, -1, i - 1);
        write(a, 1, i - 1);
        write(b, -1, i);
        write(b, -1, i);
        write(a, 1, i - 1);
        write(b, 1, i);
      }
    }
    this.geometry.setDrawRange(0, vertex);
    this.geometry.getAttribute('position').needsUpdate = true;
    this.geometry.getAttribute('wakeAlpha').needsUpdate = true;
    this.geometry.getAttribute('uv').needsUpdate = true;
    this.object.visible = vertex > 0;
  }
}
