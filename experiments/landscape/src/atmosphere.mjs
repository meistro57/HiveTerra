// Physically inspired shared atmosphere, sun/moon ephemeris and day/night lighting.
// Keeps sky dome, aerial perspective haze, water reflection and scene lights coherent.

export const LIGHTING_PRESETS = Object.freeze({
  golden: Object.freeze({ id: 'golden', label: 'Golden hour', elevation: 0.22, azimuth: -2.02, haze: 0.34 }),
  midday: Object.freeze({ id: 'midday', label: 'Clear midday', elevation: 0.88, azimuth: -1.55, haze: 0.22 }),
  twilight: Object.freeze({ id: 'twilight', label: 'Blue twilight', elevation: -0.05, azimuth: -2.28, haze: 0.42 }),
  night: Object.freeze({ id: 'night', label: 'Moonlit night', elevation: -0.22, azimuth: -2.45, haze: 0.28 })
});

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function mix3(a, b, t) {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

/**
 * Compute coherent sun/moon directions, atmospheric radiance palette,
 * haze density and direct/hemisphere lighting from solar elevation & azimuth.
 * Elevation range: [-0.28, 1.35] rad (negative = below horizon -> twilight/moonlit night).
 */
export function computeAtmosphereState(sunElevation, sunAzimuth = -2.15, hazeScale = 0.38) {
  const elev = clamp(Number.isFinite(sunElevation) ? sunElevation : 0.24, -0.28, 1.35);
  const az = Number.isFinite(sunAzimuth) ? sunAzimuth : -2.15;

  const sunDir = [
    Math.cos(az) * Math.cos(elev),
    Math.sin(elev),
    Math.sin(az) * Math.cos(elev)
  ];

  // Moon sits roughly opposite in azimuth at a gentle elevated arc during night.
  const moonElev = clamp(0.48 - elev * 0.45, 0.18, 0.72);
  const moonAz = az + Math.PI * 0.88;
  const moonDir = [
    Math.cos(moonAz) * Math.cos(moonElev),
    Math.sin(moonElev),
    Math.sin(moonAz) * Math.cos(moonElev)
  ];

  // Day/twilight/night blend weights.
  const dayFactor = smoothstep(-0.04, 0.24, elev);
  const highSun = smoothstep(0.18, 0.88, elev);
  const goldenFactor = smoothstep(-0.10, 0.10, elev) * (1 - smoothstep(0.16, 0.52, elev));
  const twilightFactor = smoothstep(-0.22, -0.05, elev) * (1 - smoothstep(-0.01, 0.16, elev));
  const nightFactor = 1 - smoothstep(-0.18, 0.04, elev);

  // Sky zenith, horizon and sunset-glow colors (linear RGB).
  const zenithNight = [0.005, 0.012, 0.032];
  const zenithTwilight = [0.018, 0.044, 0.135];
  const zenithGolden = [0.030, 0.105, 0.295];
  const zenithDay = [0.042, 0.175, 0.485];

  let zenith = mix3(zenithNight, zenithTwilight, smoothstep(-0.22, -0.04, elev));
  zenith = mix3(zenith, zenithGolden, smoothstep(-0.02, 0.22, elev));
  zenith = mix3(zenith, zenithDay, highSun);

  const horizonNight = [0.014, 0.030, 0.058];
  const horizonTwilight = [0.195, 0.105, 0.155];
  const horizonGolden = [0.460, 0.265, 0.155];
  const horizonDay = [0.245, 0.425, 0.610];

  let horizon = mix3(horizonNight, horizonTwilight, smoothstep(-0.22, -0.04, elev));
  horizon = mix3(horizon, horizonGolden, smoothstep(-0.02, 0.20, elev));
  horizon = mix3(horizon, horizonDay, highSun);

  // Sun optical air-mass transmittance (warm amber near horizon, crisp white-gold overhead).
  const sunTintLow = [1.0, 0.48, 0.17];
  const sunTintHigh = [1.0, 0.95, 0.87];
  const sunColor = mix3(sunTintLow, sunTintHigh, smoothstep(0.04, 0.68, elev));

  const moonColor = [0.48, 0.64, 0.94];

  // Key directional light switches cleanly between sun (day/golden) and moon (night).
  const sunStrength = smoothstep(-0.03, 0.18, elev);
  const keyDir = sunStrength > 0.12 ? sunDir : moonDir;
  const keyColor = sunStrength > 0.12 ? sunColor : moonColor;
  const keyIntensity = sunStrength > 0.12
    ? mix(1.45, 3.25, smoothstep(0.0, 0.72, elev))
    : mix(0.68, 0.95, nightFactor);

  // Hemisphere sky / ground bounce light (restrained so sun carves crisp relief).
  const hemiSky = mix3([0.08, 0.13, 0.24], mix3([0.36, 0.46, 0.62], [0.48, 0.68, 0.88], highSun), dayFactor);
  const hemiGround = mix3([0.025, 0.035, 0.045], mix3([0.16, 0.13, 0.095], [0.15, 0.15, 0.12], highSun), dayFactor);
  const hemiIntensity = mix(0.32, 0.76, dayFactor) + twilightFactor * 0.18;

  // Shared aerial perspective haze coefficient (world metres^-1) — crisp at orbit, atmospheric at coastal distance.
  const hazeDensity = clamp(hazeScale, 0.0, 1.0) * mix(0.00014, 0.00024, goldenFactor + twilightFactor * 0.7);

  // Exposure subtly adapts to night/twilight so moonlit shoreline stays legible without blowing out noon.
  const exposure = mix(1.18, 0.96, highSun) + twilightFactor * 0.08;

  // Phase label for HUD clarity.
  let phase = 'Midday';
  if (elev < -0.12) phase = 'Moonlit night';
  else if (elev < 0.04) phase = 'Twilight';
  else if (elev < 0.34) phase = 'Golden hour';

  return {
    sunElevation: elev,
    sunAzimuth: az,
    sunDir,
    moonDir,
    keyDir,
    sunColor,
    moonColor,
    keyColor,
    keyIntensity,
    hemiSky,
    hemiGround,
    hemiIntensity,
    zenith,
    horizon,
    dayFactor,
    goldenFactor,
    twilightFactor,
    nightFactor,
    hazeDensity,
    exposure,
    phase
  };
}
