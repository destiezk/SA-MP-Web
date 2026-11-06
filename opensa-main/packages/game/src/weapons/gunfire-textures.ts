import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType } from 'three';

const SIZE = 32;

/** Bright core with four thin spikes, zero at the edge (DOM-free stand-in for the model `gunflash` card). */
export function muzzleFlashTexture(): DataTexture {
  return build((x, y) => {
    const r2 = x * x + y * y;
    const core = Math.exp(-9 * r2);
    const spikes = 0.8 * Math.exp(-90 * Math.min(x * x, y * y)) * Math.max(0, 1 - Math.sqrt(r2));

    return Math.max(core, spikes) * (r2 < 1 ? 1 : 0);
  });
}

/** Small hard-edged disc for the brass when the authored `gunshell` sprite is not supplied. */
export function shellCasingTexture(): DataTexture {
  return build((x, y) => (x * x + y * y < 0.64 ? 1 : 0));
}

function build(alphaAt: (x: number, y: number) => number): DataTexture {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const x = ((col + 0.5) / SIZE) * 2 - 1;
      const y = ((row + 0.5) / SIZE) * 2 - 1;
      const value = Math.round(255 * Math.min(1, Math.max(0, alphaAt(x, y))));
      const at = (row * SIZE + col) * 4;
      data[at] = 255;
      data[at + 1] = 255;
      data[at + 2] = 255;
      data[at + 3] = value;
    }
  }
  const texture = new DataTexture(data, SIZE, SIZE, RGBAFormat, UnsignedByteType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;

  return texture;
}
