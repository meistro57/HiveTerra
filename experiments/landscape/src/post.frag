precision highp float;
varying vec2 vUv;

uniform sampler2D uSceneTex;
uniform vec2 uTexelSize;
uniform float uBloomStrength;
uniform float uVignette;

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// Selective HDR highlight extraction so only sun disc & water glints bloom gently.
vec3 extractHighlight(vec3 c) {
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = smoothstep(1.05, 2.4, lum);
  return c * knee;
}

// Interleaved gradient noise dither (prevents 8-bit sky banding).
float ign(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec3 base = texture2D(uSceneTex, vUv).rgb;

  // Lightweight 9-tap HDR highlight glow around sun & specular water glints.
  vec3 bloom = vec3(0.0);
  if (uBloomStrength > 0.001) {
    vec2 r1 = uTexelSize * 2.2;
    vec2 r2 = uTexelSize * 5.0;
    bloom += extractHighlight(base) * 0.20;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(r1.x, 0.0)).rgb) * 0.11;
    bloom += extractHighlight(texture2D(uSceneTex, vUv - vec2(r1.x, 0.0)).rgb) * 0.11;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(0.0, r1.y)).rgb) * 0.11;
    bloom += extractHighlight(texture2D(uSceneTex, vUv - vec2(0.0, r1.y)).rgb) * 0.11;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(r2.x, r2.y)).rgb) * 0.09;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(-r2.x, r2.y)).rgb) * 0.09;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(r2.x, -r2.y)).rgb) * 0.09;
    bloom += extractHighlight(texture2D(uSceneTex, vUv + vec2(-r2.x, -r2.y)).rgb) * 0.09;
  }

  vec3 hdr = base + bloom * uBloomStrength;

  // Subtle edge vignette keeping focus on the shoreline diorama.
  vec2 centered = vUv - 0.5;
  float vig = 1.0 - dot(centered, centered) * uVignette;
  hdr *= clamp(vig, 0.82, 1.0);

  // Single-owner ACES filmic tone map + sRGB output + subtle dithering.
  vec3 mapped = acesToneMap(max(hdr, vec3(0.0)));
  vec3 srgb = pow(mapped, vec3(1.0 / 2.2));
  srgb += (ign(gl_FragCoord.xy) - 0.5) / 255.0;

  gl_FragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
}
