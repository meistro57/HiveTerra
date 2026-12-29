precision highp float;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying float vElev;

uniform float uExposure;
uniform float uMode; // 0 = outer geological cutaway, 1 = no-data void wall, 2 = no-data base plate
uniform float uDebugMode;
uniform float uReflectionClipY;

// __ATMOSPHERE_INCLUDE__

void main() {
  if (vWorldPos.y < uReflectionClipY) discard;
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;

  vec3 albedo;
  if (uMode < 0.5) {
    // Outer geological cutaway: stratified sand, glacial till & clay bands.
    float n1 = fbm3(vec2(vUv.x * 0.45, vElev * 0.42));
    float band = sin(vElev * 1.95 + n1 * 2.2) * 0.5 + 0.5;
    vec3 sandLayer = vec3(0.32, 0.25, 0.16);
    vec3 tillLayer = vec3(0.18, 0.145, 0.105);
    vec3 deepClay = vec3(0.105, 0.095, 0.088);
    albedo = mix(tillLayer, sandLayer, band * smoothstep(0.15, 0.92, vUv.y));
    albedo = mix(deepClay, albedo, smoothstep(0.0, 0.55, vUv.y));
    // Crisp dark lip right beneath the top surface and contact shadow near plinth.
    float topBevel = mix(0.76, 1.0, smoothstep(0.92, 1.0, vUv.y));
    float botAO = mix(0.58, 1.0, smoothstep(0.0, 0.24, vUv.y));
    albedo *= topBevel * botAO;
  } else if (uMode < 1.5) {
    // Internal valid/no-data cutaway wall: unmistakable neutral slate (never mimics terrain).
    float shade = mix(0.55, 0.92, vUv.y);
    albedo = vec3(0.115, 0.122, 0.128) * shade;
  } else if (uMode < 2.5) {
    // Recessed no-data survey gap floor plate: neutral gray [85,85,85] (#555555) with diagonal hatch.
    float diag = fract((vUv.x + vUv.y) * 5.0);
    float hatch = smoothstep(0.42, 0.48, diag) * (1.0 - smoothstep(0.54, 0.60, diag));
    // Exact linear equivalent of sRGB ~85/255 (~0.091) with crisp subtle hatch.
    albedo = mix(vec3(0.088, 0.088, 0.088), vec3(0.165, 0.175, 0.182), hatch * 0.72);
  } else {
    // Exhibition display plinth, visually distinct from measured survey terrain.
    float bevel = smoothstep(0.85, 1.0, abs(N.y));
    albedo = mix(vec3(0.022, 0.044, 0.052), vec3(0.036, 0.068, 0.078), bevel);
  }

  if (uDebugMode > 3.5 && uMode >= 0.5 && uMode < 2.5) {
    // Mode 4 diagnostic: highlight missing survey coverage clearly (internal walls & gap plates only).
    gl_FragColor = vec4(0.95, 0.35, 0.20, 1.0);
    return;
  }

  vec3 L = normalize(uKeyDir);
  float ndl = max(dot(N, L), 0.0);
  vec3 hemi = mix(uHemiGround, uHemiSky, N.y * 0.5 + 0.5) * uHemiIntensity;
  vec3 col = albedo * (uKeyColor * uKeyIntensity * ndl * 0.62 + hemi * 0.68);
  col = applyAerialPerspective(col, vWorldPos, cameraPosition);

  gl_FragColor = vec4(finalizeColor(col, uExposure), 1.0);
}
