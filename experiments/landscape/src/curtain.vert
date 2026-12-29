attribute float cellDepth;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vDepth;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vUv = uv;
  vDepth = cellDepth;
  gl_Position = projectionMatrix * viewMatrix * world;
}
