precision highp float;

varying vec3 vWorldPos;
varying float vDepthM;
varying vec2 vCellUV;
varying vec4 vEdges;
varying float vSpeed;
varying vec2 vShoreDir;
varying vec2 vFlow;
varying float vReservoir;
varying vec4 vReflClip;

uniform float uTime;
uniform float uExposure;
uniform float uClarity;
uniform float uQualityLevel;
uniform float uDebugMode;
uniform float uHasReflection;
uniform sampler2D uReflectionMap;
uniform sampler2D uHeightTex;
uniform vec2 uGridSpan;
uniform vec2 uHeightRange;
uniform float uExaggeration;
uniform float uLivingMode;
uniform float uLivingFlow;

// __ATMOSPHERE_INCLUDE__

vec2 sampleMeasuredHeight(vec2 xz) {
  vec2 uv = (xz / uGridSpan) + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec2(-999.0, 0.0);
  vec4 tex = texture2D(uHeightTex, uv);
  float normH = (tex.r * 255.0 * 256.0 + tex.g * 255.0) / 65535.0;
  return vec2(mix(uHeightRange.x, uHeightRange.y, normH), tex.b);
}

// Bluff shadow cast onto the water surface on Ultra/Cinematic.
float computeWaterShadow(vec3 worldPos, vec3 lightDir) {
  if (uQualityLevel < 1.5 || lightDir.y <= 0.03) return 1.0;
  vec2 horiz = lightDir.xz;
  float hLen = max(length(horiz), 1e-4);
  vec2 stepDir = horiz / hLen;
  float slopeTan = lightDir.y / hLen;
  float shadow = 1.0;
  float dist = 16.0;
  for (int i = 0; i < 8; i++) {
    vec2 mh = sampleMeasuredHeight(worldPos.xz + stepDir * dist);
    if (mh.y > 0.5) {
      float terrainY = mh.x * uExaggeration;
      float rayY = worldPos.y + dist * slopeTan;
      float occ = (terrainY - rayY) / max(dist * 0.08, 3.0);
      shadow = min(shadow, 1.0 - clamp(occ, 0.0, 1.0));
    }
    dist += 22.0 + float(i) * 6.0;
  }
  return mix(0.42, 1.0, smoothstep(0.05, 0.95, shadow));
}

// Evaluate one derivative-filtered directional wave band (slope contribution + crest metric).
void addWaveBand(
  vec2 p,
  vec2 dir,
  float wavelength,
  float amp,
  float speedScale,
  float footprint,
  inout vec2 slope,
  inout float crest
) {
  float k = 6.2831853 / wavelength;
  float aa = 1.0 - smoothstep(0.45, 2.2, footprint * k);
  if (aa <= 0.001) return;
  float omega = sqrt(9.81 * k) * speedScale;
  float phase = k * dot(dir, p) - omega * uTime;
  float s = cos(phase) * k * amp * aa;
  slope += dir * s;
  crest += max(0.0, sin(phase)) * amp * aa;
}

void main() {
  vec2 p = vWorldPos.xz;
  vec3 toEye = cameraPosition - vWorldPos;
  float dist = length(toEye);
  vec3 V = toEye / max(dist, 1e-4);

  // Screen-space footprint for alias-free derivative filtering of normal bands.
  float footprint = max(length(dFdx(p)), length(dFdy(p)));

  // Restrained depth damping so very shallow films stay calm, plus subtle speed-proxy modulation.
  float depthCalm = smoothstep(0.012, 0.42, vDepthM);
  float flowBoost = 1.0 + clamp(vSpeed * 0.45, 0.0, 0.42);
  float ampScale = depthCalm * flowBoost;

  // Domain warp prevents repetitive striping across the 1.2 km lake surface.
  float warp = (valueNoise(p * 0.012) - 0.5) * 6.5 + (valueNoise(p * 0.033) - 0.5) * 2.4;
  vec2 wp = p + vec2(warp, -warp * 0.72);

  vec2 flowMagVec = vFlow;
  float flowMag = length(flowMagVec);
  vec2 flowDir = flowMag > 1e-5 ? flowMagVec / flowMag : vec2(-0.92, 0.39);

  // Restrained multi-scale normal bands (3 on Pocket, 5 on Balanced, 6 + micro-turbulence on Ultra/Cinematic).
  vec2 slope = vec2(0.0);
  float crest = 0.0;

  if (uLivingMode > 0.5) {
    // Living-water mode: illustrative ripples follow the solver's actual computed
    // wet-cell velocity direction and magnitude (never fabricated currents). Reservoir
    // boundary cells stay calm and distinct; all values come from the validated snapshot.
    if (uLivingFlow > 0.5 && vReservoir < 0.5 && flowMag > 1e-4) {
      float flowAmp = clamp(flowMag / 0.35, 0.0, 1.0) * ampScale;
      addWaveBand(wp, flowDir, 15.0, 0.095 * flowAmp, 0.82, footprint, slope, crest);
      addWaveBand(wp, normalize(vec2(-flowDir.y, flowDir.x)), 8.5, 0.040 * flowAmp, 0.90, footprint, slope, crest);
      if (uQualityLevel >= 0.5) {
        addWaveBand(wp, flowDir, 4.8, 0.018 * flowAmp, 0.96, footprint, slope, crest);
      }
      if (uQualityLevel >= 1.5) {
        float microAA = 1.0 - smoothstep(0.25, 1.8, footprint);
        if (microAA > 0.001) {
          vec2 tUV = p * 0.34 + flowDir * (uTime * 0.22);
          float g0 = valueNoise(tUV);
          float gx = valueNoise(tUV + vec2(0.18, 0.0));
          float gz = valueNoise(tUV + vec2(0.0, 0.18));
          slope += vec2(g0 - gx, g0 - gz) * 0.045 * microAA * flowAmp;
        }
      }
    }
  } else {
    // Stable redistribution mode: retained illustrative onshore swell (rendering only).
    addWaveBand(wp, normalize(vec2(-0.92, 0.39)), 34.0, 0.26 * ampScale, 0.52, footprint, slope, crest);
    addWaveBand(wp, normalize(vec2(-0.74, -0.67)), 21.0, 0.16 * ampScale, 0.60, footprint, slope, crest);
    addWaveBand(wp, normalize(vec2(-0.97, -0.22)), 12.5, 0.095 * ampScale, 0.68, footprint, slope, crest);

    if (uQualityLevel >= 0.5) {
      addWaveBand(wp, normalize(vec2(-0.46, 0.89)), 7.2, 0.052 * ampScale, 0.76, footprint, slope, crest);
      addWaveBand(wp, normalize(vec2(-0.84, 0.54)), 4.1, 0.028 * ampScale, 0.84, footprint, slope, crest);
    }
    if (uQualityLevel >= 1.5) {
      addWaveBand(wp, normalize(vec2(-0.62, -0.78)), 2.3, 0.015 * ampScale, 0.92, footprint, slope, crest);
      // Wind-aligned micro-turbulence gradients, strictly derivative-filtered.
      float microAA = 1.0 - smoothstep(0.25, 1.8, footprint);
      if (microAA > 0.001) {
        vec2 tUV = p * 0.34 + vec2(-uTime * 0.42, uTime * 0.19);
        float g0 = valueNoise(tUV);
        float gx = valueNoise(tUV + vec2(0.18, 0.0));
        float gz = valueNoise(tUV + vec2(0.0, 0.18));
        slope += vec2(g0 - gx, g0 - gz) * 0.14 * microAA * ampScale;
      }
    }
  }

  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  float NdotV = clamp(dot(N, V), 0.001, 1.0);

  // Beer-Lambert spectral absorption driven by measured cell depth & clarity control.
  float opticalDepth = vDepthM / max(0.38, abs(V.y) * 0.55 + 0.45);
  vec3 sigma = vec3(0.56, 0.155, 0.092) / clamp(uClarity, 0.35, 2.2);
  vec3 transmittance = exp(-sigma * opticalDepth * 1.15);

  // Rich Great Lakes color gradient: luminous turquoise-jade shallows -> deep cobalt-indigo offshore.
  vec3 shallowScatter = vec3(0.055, 0.275, 0.240) * (0.28 + 0.72 * uDayFactor);
  vec3 deepBody = vec3(0.003, 0.028, 0.068) * (0.24 + 0.76 * uDayFactor);
  float bedReveal = clamp(dot(transmittance, vec3(0.30, 0.45, 0.25)), 0.0, 1.0);
  vec3 waterBody = mix(deepBody, shallowScatter, bedReveal);

  // Prescribed reservoir boundary cells remain visually distinct from evolving wet cells.
  if (uLivingMode > 0.5 && vReservoir > 0.5) {
    float hatch = step(0.5, fract((p.x + p.y) * 0.095));
    vec3 resBody = vec3(0.018, 0.085, 0.125) * (0.35 + 0.65 * uDayFactor);
    waterBody = mix(waterBody * 0.55, resBody, 0.38 + 0.20 * hatch);
  }

  // Subtle forward subsurface scattering through wave crests when backlit by the sun.
  float sss = pow(clamp(dot(V, -uSunDir), 0.0, 1.0), 4.0) * (0.25 + crest * 1.4) * uDayFactor;
  waterBody += vec3(0.025, 0.22, 0.19) * sss * (0.35 + 0.65 * bedReveal) * 0.45;

  // Schlick Fresnel reflection (air -> water, F0 = 0.0204), gently capped at grazing orbit angles so water depth stays legible.
  float F0 = 0.0204;
  float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 5.0);
  float reflWeight = clamp(fresnel * 0.82, 0.02, 0.78);

  // Analytic sky reflection sharing exact same atmosphere model as sky dome.
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.04);
  vec3 skyRefl = sampleSkyRadiance(R, false);

  // Optional planar reflection pass on Ultra / Cinematic (reflects real shoreline bluffs).
  if (uHasReflection > 0.5 && vReflClip.w > 0.001) {
    vec2 reflUV = (vReflClip.xy / vReflClip.w) * 0.5 + 0.5;
    reflUV += slope * vec2(0.14, 0.18) / (1.0 + dist * 0.0012);
    if (reflUV.x > 0.005 && reflUV.x < 0.995 && reflUV.y > 0.005 && reflUV.y < 0.995) {
      vec4 planar = texture2D(uReflectionMap, reflUV);
      // Planar buffer renders terrain with alpha = 1 over transparent background (alpha = 0).
      skyRefl = mix(skyRefl, planar.rgb, clamp(planar.a * 0.88, 0.0, 0.88));
    }
  }

  // Sun / moon directional specular glint (energy-controlled dual lobe: tight glitter + broad sheen).
  vec3 L = normalize(uKeyDir);
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float shadow = computeWaterShadow(vWorldPos, L);
  float glintTight = pow(NdotH, 480.0) * 4.4;
  float glintBroad = pow(NdotH, 72.0) * 0.28;
  float specScale = (uDayFactor > 0.15) ? (0.48 + 0.82 * uDayFactor) : (0.65 * uNightFactor);
  vec3 specular = uKeyColor * (glintTight + glintBroad) * specScale * shadow * (0.28 + 0.72 * fresnel);

  // Near-shore foam ONLY along true wet/dry shoreline edges (never at no-data or exterior borders).
  float edgeWest = vEdges.x * (1.0 - smoothstep(0.0, 0.38, vCellUV.x));
  float edgeEast = vEdges.y * smoothstep(0.62, 1.0, vCellUV.x);
  float edgeNorth = vEdges.z * (1.0 - smoothstep(0.0, 0.38, vCellUV.y));
  float edgeSouth = vEdges.w * smoothstep(0.62, 1.0, vCellUV.y);
  float shoreBorder = max(max(edgeWest, edgeEast), max(edgeNorth, edgeSouth));

  // Gentle rhythmic swash oscillation along the shoreline band.
  float swashWave = sin(uTime * 1.15 - dot(p, vShoreDir) * 0.22 + warp * 0.65) * 0.5 + 0.5;
  float foamNoise = fbm3(p * 0.26 + vec2(-uTime * 0.14, uTime * 0.09) - vShoreDir * uTime * 0.18);
  float fineFoam = valueNoise(p * 0.74 + vec2(foamNoise * 1.6));
  float shoreLace = smoothstep(0.30, 0.74, foamNoise * 0.65 + fineFoam * 0.35 + swashWave * 0.18);
  float shallowFoam = smoothstep(0.30, 0.03, vDepthM) * smoothstep(0.58, 0.88, foamNoise) * 0.42;
  float flowFoam;
  if (uLivingMode > 0.5) {
    flowFoam = 0.0;
    if (uLivingFlow > 0.5 && vReservoir < 0.5 && flowMag > 1e-4) {
      // Illustrative flow-aligned tracer/streak tint driven by computed velocity;
      // not a breaking-wave or measured-foam claim and restricted to valid wet cells.
      vec2 flowPerp = vec2(-flowDir.y, flowDir.x);
      float along = dot(p, flowDir);
      float across = dot(p, flowPerp);
      float streak = fbm3(vec2(along * 0.11 - uTime * (0.18 + flowMag * 1.5), across * 0.42));
      float fine = valueNoise(vec2(along * 0.38 - uTime * (0.40 + flowMag * 2.0), across * 1.15));
      float streakMask = smoothstep(0.60, 0.88, streak * 0.72 + fine * 0.28);
      flowFoam = streakMask * clamp(flowMag * 1.5, 0.0, 0.45) * 0.42;
    }
  } else {
    flowFoam = clamp(vSpeed * 0.28, 0.0, 0.35) * smoothstep(0.55, 0.85, fineFoam);
  }
  float foamMask = clamp(shoreBorder * shoreLace * 0.90 + shoreBorder * 0.20 + shallowFoam + flowFoam, 0.0, 0.92);
  if (uLivingMode > 0.5 && vReservoir > 0.5) foamMask *= 0.18;

  vec3 foamColor = mix(vec3(0.18, 0.24, 0.32), vec3(0.84, 0.90, 0.90), uDayFactor) * (0.45 + 0.55 * shadow);
  foamColor = mix(foamColor, uSunColor * 0.92, uGoldenFactor * 0.32);

  // Diagnostic modes for visual validation.
  if (uDebugMode > 0.5) {
    vec3 dbg;
    if (uDebugMode < 1.5) {
      // Mode 1: R=foam, G=Fresnel, B=shallow transmittance
      dbg = vec3(foamMask, fresnel, bedReveal);
    } else if (uDebugMode < 2.5) {
      // Mode 2: Depth & optical attenuation
      dbg = mix(vec3(0.12, 0.85, 0.78), vec3(0.02, 0.09, 0.26), 1.0 - bedReveal);
    } else if (uDebugMode < 3.5) {
      // Mode 3: Resolved wave normals
      dbg = N * 0.5 + 0.5;
    } else {
      // Mode 4: Shoreline dry-edge mask (proves no-data/exterior stay 0)
      dbg = vec3(shoreBorder, 0.12, 0.24);
    }
    gl_FragColor = vec4(pow(clamp(dbg, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    return;
  }

  // Combine transmitted water body, Fresnel sky/planar reflection, sun glint, and shoreline foam.
  vec3 waterCol = mix(waterBody * (0.58 + 0.42 * shadow), skyRefl, reflWeight) + specular;
  waterCol = mix(waterCol, foamColor, foamMask);
  waterCol = applyAerialPerspective(waterCol, vWorldPos, cameraPosition);

  // True depth-dependent opacity so clear shallow water reveals the measured submerged lakebed.
  float depthAlpha = 1.0 - exp(-vDepthM * (1.45 / clamp(uClarity, 0.45, 2.2)));
  float alpha = clamp(mix(0.46, 0.99, depthAlpha) + reflWeight * 0.36 + foamMask * 0.45, 0.48, 0.995);

  gl_FragColor = vec4(finalizeColor(waterCol, uExposure), alpha);
}
