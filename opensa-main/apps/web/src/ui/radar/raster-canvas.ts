import type { RadarRaster } from '@opensa/game/radar/types';

/** Browser-only raster conversion. The adapter's cached bytes remain immutable. */
export function rasterCanvas(raster: RadarRaster): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = raster.width;
  canvas.height = raster.height;
  const context = canvas.getContext('2d');
  if (context !== null) {
    const data = context.createImageData(raster.width, raster.height);
    data.data.set(raster.pixels);
    context.putImageData(data, 0, 0);
  }

  return canvas;
}
