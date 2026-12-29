attribute float elevAttr;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying float vElev;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  vElev = elevAttr;
  gl_Position = projectionMatrix * viewMatrix * world;
}
