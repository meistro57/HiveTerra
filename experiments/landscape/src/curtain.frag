precision highp float;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vDepth;

uniform float uExposure;
uniform float uClarity;

// __ATMOSPHERE_INCLUDE__

void main() {
  // Depth along vertical slice: vUv.y = 1 at surface, 0 at submerged seabed.
  float depthFrac = clamp(1.0 - vUv.y, 0.0, 1.0);
  float localDepth = depthFrac * vDepth;
  vec3 sigma = vec3(0.46, 0.14, 0.09) / clamp(uClarity, 0.35, 2.2);
  vec3 trans = exp(-sigma * localDepth * 1.1);

  vec3 topTint = vec3(0.08, 0.27, 0.25) * (0.28 + 0.72 * uDayFactor);
  vec3 deepTint = vec3(0.006, 0.032, 0.062) * (0.22 + 0.78 * uDayFactor);
  vec3 col = mix(deepTint, topTint, clamp(dot(trans, vec3(0.3, 0.45, 0.25)), 0.0, 1.0));

  // Subtle meniscus highlight right along the water surface lip.
  float meniscus = smoothstep(0.92, 1.0, vUv.y);
  col += (uHorizonColor * 0.45 + uKeyColor * 0.22 * uDayFactor) * meniscus * 0.55;
  col = applyAerialPerspective(col, vWorldPos, cameraPosition);

  float alpha = mix(0.68, 0.90, depthFrac);
  gl_FragColor = vec4(finalizeColor(col, uExposure), alpha);
}
