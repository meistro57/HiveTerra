precision highp float;

varying vec3 vWorldPos;
varying vec3 vDisplayNormal;
varying vec3 vTrueNormal;
varying vec2 vGridUv;
varying float vRelElev;
varying float vNoDataEdge;
varying float vCurvature;

uniform float uTime;
uniform float uExposure;
uniform float uWaterLevelRel;
uniform float uExaggeration;
uniform float uClarity;
uniform float uQualityLevel;
uniform float uDebugMode;
uniform sampler2D uHeightTex;
uniform vec2 uGridSpan;
uniform vec2 uHeightRange;
uniform float uViewWet;
uniform float uReflectionClipY;
uniform float uLivingMode;
uniform sampler2D uWetMaskTex;

// __ATMOSPHERE_INCLUDE__

// Decode measured elevation (relative to datum) from the packed 60x50 RGBA heightfield.
// Returns vec2(relElev, validFlag). Never interpolates across no-data cells.
vec2 sampleMeasuredHeight(vec2 xz) {
  vec2 uv = (xz / uGridSpan) + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec2(-999.0, 0.0);
  }
  vec4 tex = texture2D(uHeightTex, uv);
  float normH = (tex.r * 255.0 * 256.0 + tex.g * 255.0) / 65535.0;
  float h = mix(uHeightRange.x, uHeightRange.y, normH);
  return vec2(h, tex.b);
}

// Analytical terrain horizon shadow march along key light direction (sun or moon).
// Zero shadow-map acne, works identically on all GPUs and respects vertical exaggeration.
float computeReliefShadow(vec3 worldPos, vec3 lightDir) {
  if (uQualityLevel < 1.5 || lightDir.y <= 0.03) return 1.0;
  float steps = (uQualityLevel >= 2.5) ? 12.0 : 8.0;
  vec2 horiz = lightDir.xz;
  float hLen = max(length(horiz), 1e-4);
  vec2 stepDir = horiz / hLen;
  float slopeTan = lightDir.y / hLen;

  float shadow = 1.0;
  float dist = 14.0;
  for (int i = 0; i < 12; i++) {
    if (float(i) >= steps) break;
    vec2 sampleXZ = worldPos.xz + stepDir * dist;
    vec2 mh = sampleMeasuredHeight(sampleXZ);
    if (mh.y > 0.5) {
      float terrainY = mh.x * uExaggeration;
      float rayY = worldPos.y + dist * slopeTan;
      float occ = (terrainY - rayY) / max(dist * 0.065, 2.5);
      shadow = min(shadow, 1.0 - clamp(occ, 0.0, 1.0));
    }
    dist += 18.0 + float(i) * 5.0;
  }
  return mix(0.26, 1.0, smoothstep(0.05, 0.95, shadow));
}

void main() {
  if (vWorldPos.y < uReflectionClipY) discard;
  vec2 xz = vWorldPos.xz;
  vec3 geomN = normalize(vDisplayNormal);
  if (!gl_FrontFacing) geomN = -geomN;
  vec3 trueN = normalize(vTrueNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);

  // True unexaggerated physical causes (elevation vs current waterline, true slope, curvature).
  float waterMargin = vRelElev - uWaterLevelRel;
  float trueSlope = clamp(1.0 - abs(trueN.y), 0.0, 1.0);

  // Derivative footprint for anti-aliased micro-detail filtering.
  vec2 dpx = dFdx(xz);
  vec2 dpy = dFdy(xz);
  float footprint = max(length(dpx), length(dpy));
  float microFade = 1.0 - smoothstep(1.8, 16.0, footprint);
  float midFade = 1.0 - smoothstep(6.0, 38.0, footprint);

  // Coherent multi-scale procedural fields (illustrative, not measured land cover).
  float macroField = fbm3(xz * 0.0085 + vec2(3.1, 7.4));
  float mesoField = fbm3(xz * 0.036 + vec2(macroField * 1.4, -macroField * 1.1));
  float fineNoise = valueNoise(xz * 0.24 + vec2(mesoField * 2.0));

  // Wetness / swash zone tracks the live boundary water level; in Living water mode
  // the solver snapshot's validated wet/reservoir mask is the sole authority.
  float liveWet = 0.0;
  if (uLivingMode > 0.5) {
    vec2 maskUV = clamp((xz / uGridSpan) + 0.5, 0.0, 1.0);
    liveWet = texture2D(uWetMaskTex, maskUV).r;
  }
  float wetSwash = (uViewWet > 0.5)
    ? ((uLivingMode > 0.5) ? liveWet : (1.0 - smoothstep(-0.18, 0.55 + macroField * 0.28, waterMargin)))
    : (1.0 - smoothstep(-0.35, 0.25, vRelElev));
  float submerged = (uViewWet > 0.5)
    ? ((uLivingMode > 0.5) ? liveWet : (1.0 - smoothstep(-0.08, 0.06, waterMargin)))
    : (1.0 - smoothstep(-0.05, 0.05, vRelElev));

  // Material identity weights from elevation, slope and curvature.
  float sandMask = 1.0 - smoothstep(0.75 + macroField * 0.45, 1.95 + macroField * 0.55, vRelElev);
  float uplandMask = smoothstep(0.85 + macroField * 0.40, 2.05 + macroField * 0.50, vRelElev);
  float bluffScarp = smoothstep(0.0038, 0.019, trueSlope) * smoothstep(0.25, 1.5, vRelElev);
  float grassMask = uplandMask * (1.0 - bluffScarp * 0.78) * (1.0 - wetSwash);

  // Distinct authored coastal material identities (linear RGB).
  // 1. Deep submerged glacial silt & sandbars.
  float barPattern = sin(xz.x * 0.14 + xz.y * 0.04 + macroField * 4.5) * 0.5 + 0.5;
  vec3 deepBedCol = mix(vec3(0.036, 0.062, 0.060), vec3(0.095, 0.115, 0.082), barPattern * 0.65 + mesoField * 0.35);
  vec3 shallowBedCol = mix(vec3(0.24, 0.20, 0.12), vec3(0.42, 0.34, 0.20), mesoField * 0.6 + barPattern * 0.4);
  float depthBelowRef = clamp(-waterMargin / 4.2, 0.0, 1.0);
  vec3 lakebedCol = mix(shallowBedCol, deepBedCol, smoothstep(0.0, 0.85, depthBelowRef));

  // 2. Dry Great Lakes quartz beach sand & pebble ripples.
  float windRipple = sin(dot(xz, vec2(0.34, 0.12)) + mesoField * 3.2) * 0.5 + 0.5;
  vec3 drySandCol = mix(vec3(0.40, 0.32, 0.19), vec3(0.56, 0.46, 0.29), mesoField * 0.58 + windRipple * 0.20 + fineNoise * 0.22);
  drySandCol *= mix(0.90, 1.10, clamp(vCurvature * 0.5 + 0.5, 0.0, 1.0));

  // 3. Coastal dune grass, marram heath & swale moss (illustrative vegetation tint).
  vec3 dryGrassCol = vec3(0.105, 0.165, 0.065);
  vec3 lushSwaleCol = vec3(0.048, 0.112, 0.048);
  vec3 heathCol = vec3(0.195, 0.175, 0.085);
  vec3 vegCol = mix(lushSwaleCol, dryGrassCol, smoothstep(-0.35, 0.45, vCurvature + (macroField - 0.5) * 0.5));
  vegCol = mix(vegCol, heathCol, smoothstep(0.54, 0.90, mesoField) * 0.52);
  vegCol *= 0.84 + 0.32 * fineNoise * microFade;

  // 4. Stratified glacial clay/sand bluff faces on steeper scarps.
  float strata = sin(vRelElev * 5.2 + macroField * 2.4) * 0.5 + 0.5;
  vec3 bluffCol = mix(vec3(0.22, 0.155, 0.095), vec3(0.40, 0.29, 0.17), strata * 0.65 + mesoField * 0.35);

  // Compose base albedo cleanly from shared masks.
  vec3 albedo = mix(drySandCol, vegCol, grassMask);
  albedo = mix(albedo, bluffCol, bluffScarp * 0.85);
  albedo = mix(albedo, lakebedCol, submerged);

  // Live wet shoreline darkening (wet sand is darker and more saturated).
  float shoreWetBand = wetSwash * (1.0 - submerged * 0.65);
  albedo *= mix(1.0, 0.44, shoreWetBand * 0.90);

  // Subtle submerged shallow caustic dappling when viewing lakebed through clear water.
  if (uQualityLevel >= 1.0 && submerged > 0.2 && waterMargin > -2.4 && uViewWet > 0.5) {
    float c1 = valueNoise(xz * 0.22 + vec2(uTime * 0.38, -uTime * 0.24));
    float c2 = valueNoise(xz * 0.31 + vec2(-uTime * 0.29, uTime * 0.33));
    float caust = pow(clamp(1.0 - abs(c1 - c2) * 2.4, 0.0, 1.0), 4.0);
    float cFade = smoothstep(-2.4, -0.15, waterMargin) * clamp(uClarity * 0.8, 0.0, 1.2);
    albedo += uSunColor * caust * cFade * uDayFactor * 0.14;
  }

  // Crisp neutral mineral rim at valid/no-data boundary edges so gaps are honest and never hidden.
  float edgeRim = smoothstep(0.55, 0.98, vNoDataEdge);
  albedo = mix(albedo, vec3(0.28, 0.30, 0.31), edgeRim * 0.42);

  // Roughness driven by exact same material & wetness masks.
  float roughness = mix(0.84, 0.93, grassMask);
  roughness = mix(roughness, 0.95, bluffScarp * 0.7);
  roughness = mix(roughness, 0.22, shoreWetBand * 0.88);
  roughness = mix(roughness, 0.68, submerged * 0.5);

  // Derivative-filtered procedural micro-normal perturbation.
  vec3 N = geomN;
  if (uQualityLevel >= 0.5 && midFade > 0.01) {
    float eps = 1.6;
    float h0 = fbm3(xz * 0.055);
    float hx = fbm3((xz + vec2(eps, 0.0)) * 0.055);
    float hz = fbm3((xz + vec2(0.0, eps)) * 0.055);
    float bumpAmp = mix(0.16, 0.28, bluffScarp) * mix(1.0, 0.35, shoreWetBand) * midFade;
    vec3 microPerturb = vec3((h0 - hx) * bumpAmp, 0.0, (h0 - hz) * bumpAmp);
    N = normalize(geomN + microPerturb);
  }

  // Specular anti-aliasing from normal derivatives (Toksvig-style variance clamp).
  vec3 dndu = dFdx(N);
  vec3 dndv = dFdy(N);
  float variance = max(dot(dndu, dndu), dot(dndv, dndv));
  float aaRoughness = clamp(sqrt(roughness * roughness + variance * 1.4), 0.16, 0.98);

  // Diagnostic modes (prove controlling fields without guessing).
  if (uDebugMode > 0.5) {
    vec3 dbg = albedo;
    if (uDebugMode < 1.5) {
      // Mode 1: Material masks (R=bluff, G=grass, B=wetness)
      dbg = vec3(bluffScarp, grassMask, wetSwash);
    } else if (uDebugMode < 2.5) {
      // Mode 2: Elevation & water depth proxy
      float eNorm = clamp((vRelElev + 6.0) / 12.0, 0.0, 1.0);
      dbg = mix(vec3(0.06, 0.18, 0.32), vec3(0.82, 0.72, 0.44), eNorm);
    } else if (uDebugMode < 3.5) {
      // Mode 3: Resolved world normals
      dbg = N * 0.5 + 0.5;
    } else {
      // Mode 4: Valid/no-data edge highlight
      dbg = mix(vec3(0.14, 0.22, 0.20), vec3(0.95, 0.28, 0.18), edgeRim);
    }
    gl_FragColor = vec4(pow(clamp(dbg, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    return;
  }

  // Physically inspired GGX direct + hemisphere sky irradiance lighting.
  vec3 L = normalize(uKeyDir);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  float shadow = computeReliefShadow(vWorldPos, L);

  // Schlick Fresnel for dielectric soil/sand/wet shore.
  float f0Val = mix(0.035, 0.055, shoreWetBand);
  vec3 F0 = vec3(f0Val);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);

  // GGX distribution + Smith geometry visibility.
  float a = aaRoughness * aaRoughness;
  float a2 = a * a;
  float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-5);
  float k = (aaRoughness + 1.0);
  k = (k * k) * 0.125;
  float gv = NdotV / (NdotV * (1.0 - k) + k);
  float gl = NdotL / (NdotL * (1.0 - k) + k);
  vec3 spec = (D * gv * gl * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 kD = (1.0 - F);

  vec3 direct = (kD * albedo / 3.14159265 + spec) * uKeyColor * uKeyIntensity * NdotL * shadow;

  // Hemisphere sky / ground bounce irradiance + curvature ambient occlusion.
  float ao = clamp(0.84 + vCurvature * 0.14 - bluffScarp * 0.08, 0.62, 1.05);
  vec3 hemi = mix(uHemiGround, uHemiSky, N.y * 0.5 + 0.5) * uHemiIntensity;
  vec3 ambientCol = albedo * hemi * ao * 0.72;

  // Subtle wet-shore sky Fresnel reflection glint.
  vec3 R = reflect(-V, N);
  float fresnelView = f0Val + (1.0 - f0Val) * pow(1.0 - NdotV, 5.0);
  vec3 envSpec = sampleSkyRadiance(R, false) * fresnelView * (1.0 - aaRoughness) * (0.55 * shoreWetBand + 0.08);

  vec3 col = direct + ambientCol + envSpec;
  col = applyAerialPerspective(col, vWorldPos, cameraPosition);

  gl_FragColor = vec4(finalizeColor(col, uExposure), 1.0);
}
