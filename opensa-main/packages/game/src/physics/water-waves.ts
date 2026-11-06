/** Shared CPU/shader spectrum. Amplitudes come from native water.dat; the spectrum is an adaptation. */
export const WATER_WAVE_COMPONENTS = [
  { amplitude: 0.8, channel: 'big', kx: 0.12, ky: 0.08, omega: 1.05, phase: 0 },
  { amplitude: 0.35, channel: 'big', kx: -0.08, ky: 0.17, omega: 1.4, phase: 1.3 },
  { amplitude: 0.5, channel: 'small', kx: 0.22, ky: -0.13, omega: 1.6, phase: 0.6 },
  { amplitude: 0.25, channel: 'small', kx: 0.28, ky: 0.18, omega: -1.8, phase: 2 },
] as const;

/** CWeather::Update 0x72B850 native 0x8D5E50 wind table, then Wavyness=min(WindClipped+.3,1). */
const WEATHER_WIND = [
  0, 0.25, 0, 0.2, 0.7, 0.25, 0, 0.7, 1, 0, 0.2, 0, 0.4, 0, 0.3, 0.7, 1, 0, 0.3, 1.5, 0, 0, 0,
] as const;

export interface WaterWaveSample {
  gradientX: number;
  gradientY: number;
  height: number;
  velocityZ: number;
}

export function evaluateWaterWaves(
  x: number,
  y: number,
  seconds: number,
  bigWaves: number,
  smallWaves: number,
  wavyness: number,
): WaterWaveSample {
  const sample = { gradientX: 0, gradientY: 0, height: 0, velocityZ: 0 };
  if (![x, y, seconds, bigWaves, smallWaves, wavyness].every(Number.isFinite)) return sample;
  const strength = Math.max(0, Math.min(1, wavyness));
  for (const wave of WATER_WAVE_COMPONENTS) {
    const amplitude = Math.max(0, wave.channel === 'big' ? bigWaves : smallWaves) * wave.amplitude * strength;
    const phase = wave.kx * x + wave.ky * y + wave.omega * seconds + wave.phase;
    const slope = amplitude * Math.cos(phase);
    sample.height += amplitude * Math.sin(phase);
    sample.gradientX += slope * wave.kx;
    sample.gradientY += slope * wave.ky;
    sample.velocityZ += slope * wave.omega;
  }

  return sample;
}

export function waterWeatherWavyness(weatherId: number, toWeatherId = weatherId, transition = 0): number {
  const wind = (id: number): number =>
    Number.isInteger(id) && id >= 0 && id < WEATHER_WIND.length ? WEATHER_WIND[id] : 0;
  const blend = Number.isFinite(transition) ? Math.max(0, Math.min(1, transition)) : 0;

  return Math.min(wind(weatherId) * (1 - blend) + wind(toWeatherId) * blend + 0.3, 1);
}
