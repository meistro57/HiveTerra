// Shared physically inspired Rayleigh/Mie sky radiance and aerial-perspective haze.
// Stitched into sky, terrain, cutaway and water shaders so lighting and haze stay coherent.

uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform vec3 uMoonColor;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform float uKeyIntensity;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform float uHemiIntensity;
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform float uDayFactor;
uniform float uGoldenFactor;
uniform float uNightFactor;
uniform float uHazeDensity;
uniform float uApplyToneMap;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * valueNoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

vec3 sampleSkyRadiance(vec3 dir, bool withDiscs) {
  vec3 d = normalize(dir);
  float elev = clamp(d.y, -0.5, 1.0);
  float up = max(d.y, 0.0);

  // Rayleigh vertical sky gradient from horizon to zenith.
  float rayleighCurve = pow(up, 0.44);
  vec3 sky = mix(uHorizonColor, uZenithColor, rayleighCurve);

  // Warm/rose twilight & horizon scattering belt concentrated near the horizon.
  float horizonBand = exp(-abs(d.y) * 11.0);
  vec3 beltTint = mix(uHorizonColor * 1.08, vec3(0.88, 0.36, 0.16), uGoldenFactor * 0.65);
  sky = mix(sky, beltTint, horizonBand * (0.22 + 0.36 * uGoldenFactor));

  // Anisotropic Mie forward scattering around the sun (above horizon).
  float sunCos = max(dot(d, uSunDir), 0.0);
  float mieBroad = pow(sunCos, 7.0) * (0.09 + 0.28 * uGoldenFactor);
  float mieAureole = pow(sunCos, 54.0) * (0.22 + 0.56 * uGoldenFactor);
  float sunAbove = smoothstep(-0.08, 0.14, uSunDir.y) * smoothstep(-0.12, 0.04, d.y);
  sky += uSunColor * (mieBroad + mieAureole) * sunAbove * (0.35 + 0.65 * uDayFactor);

  // Subtle cool lunar scattering halo at night.
  float moonCos = max(dot(d, uMoonDir), 0.0);
  float moonGlow = pow(moonCos, 18.0) * 0.16 + pow(moonCos, 140.0) * 0.48;
  sky += uMoonColor * moonGlow * uNightFactor * smoothstep(-0.05, 0.05, d.y);

  if (withDiscs) {
    // Crisp solar disc (visible above horizon).
    float sunVis = smoothstep(-0.015, 0.03, uSunDir.y) * smoothstep(-0.015, 0.015, d.y);
    float sunDisc = smoothstep(0.99945, 0.99985, sunCos);
    sky += uSunColor * sunDisc * 4.2 * sunVis;

    // Lunar disc & crisp pinpoint stars at night only.
    float moonDisc = smoothstep(0.9992, 0.9997, moonCos) * smoothstep(0.0, 0.04, d.y);
    sky += uMoonColor * moonDisc * 2.4 * uNightFactor;

    if (uNightFactor > 0.28 && d.y > 0.05) {
      vec3 starGrid = d * 210.0;
      vec3 cell = floor(starGrid);
      vec3 frac = fract(starGrid) - 0.5;
      float s = hash31(cell);
      float starCore = 1.0 - smoothstep(0.06, 0.22, length(frac));
      float starMask = smoothstep(0.991, 0.999, s) * starCore * smoothstep(0.05, 0.30, d.y);
      sky += vec3(0.76, 0.85, 1.0) * starMask * smoothstep(0.28, 0.85, uNightFactor) * 1.65;
    }
  }

  // Deep atmospheric ocean-slate backdrop below the horizon so the cutaway diorama pops cleanly.
  if (elev < 0.0) {
    float below = smoothstep(0.0, -0.26, elev);
    vec3 abyss = mix(vec3(0.012, 0.030, 0.044), vec3(0.022, 0.046, 0.058), uDayFactor * 0.65);
    sky = mix(sky, abyss, below);
  }

  return max(sky, vec3(0.0));
}

vec3 applyAerialPerspective(vec3 surfaceColor, vec3 worldPos, vec3 camPos) {
  vec3 toFrag = worldPos - camPos;
  float dist = length(toFrag);
  vec3 rayDir = toFrag / max(dist, 1e-4);
  // Subtle distance-gated aerial perspective: keeps orbit diorama crisp while lending depth to coastal sweeps.
  float effectiveDist = max(0.0, dist - 260.0);
  float heightAtten = mix(1.15, 0.45, clamp((worldPos.y + 40.0) / 280.0, 0.0, 1.0));
  float hazeAmount = (1.0 - exp(-effectiveDist * uHazeDensity * heightAtten));
  // Restrain maximum haze when looking steeply downward from orbit so diorama colors stay rich.
  float steepDown = smoothstep(-0.18, -0.52, rayDir.y);
  hazeAmount *= mix(0.62, 0.20, steepDown);
  vec3 inscatterDir = normalize(vec3(rayDir.x, max(rayDir.y, 0.05), rayDir.z));
  vec3 inscatter = sampleSkyRadiance(inscatterDir, false);
  return mix(surfaceColor, inscatter, clamp(hazeAmount, 0.0, 0.52));
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 finalizeColor(vec3 linearColor, float exposure) {
  vec3 exposed = linearColor * exposure;
  if (uApplyToneMap > 0.5) {
    vec3 mapped = acesToneMap(exposed);
    return pow(mapped, vec3(1.0 / 2.2));
  }
  return exposed;
}
