precision highp float;
varying vec3 vWorldDir;
uniform float uTime;
uniform float uExposure;
uniform float uQualityLevel;

// __ATMOSPHERE_INCLUDE__

void main() {
  vec3 d = normalize(vWorldDir);
  vec3 col = sampleSkyRadiance(d, true);

  // Subtle high-altitude cirrus veil on Balanced/Ultra/Cinematic, fading near horizon.
  if (uQualityLevel >= 0.5 && d.y > 0.025) {
    vec2 cloudUV = d.xz / (d.y + 0.18) * 1.15 + vec2(uTime * 0.0022, -uTime * 0.0011);
    float warp = fbm3(cloudUV * 0.9);
    float wisps = fbm3(cloudUV * 2.1 + vec2(warp * 1.35, -warp * 0.85));
    float mask = smoothstep(0.53, 0.86, wisps) * smoothstep(0.025, 0.24, d.y) * (1.0 - smoothstep(0.65, 0.96, d.y));
    float sunLit = pow(max(dot(d, uSunDir), 0.0), 4.0);
    vec3 cloudTint = mix(uHorizonColor * 1.08, uSunColor * 1.18, clamp(sunLit * 0.75 + uGoldenFactor * 0.45, 0.0, 1.0));
    cloudTint = mix(cloudTint, uMoonColor * 0.32, uNightFactor * 0.82);
    col = mix(col, cloudTint, mask * (0.28 + 0.14 * uGoldenFactor));
  }

  gl_FragColor = vec4(finalizeColor(col, uExposure), 1.0);
}
