import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  DATUM,
  WATER_DISPLAY_OFFSET,
  QUALITY_TIERS,
  getQualityProfile,
  budget,
  relief,
  cutaway,
  makeWaterArrays,
  updateWater,
  makeWaterCurtainArrays,
  updateWaterCurtain,
  updateWaterFromSnapshot,
  updateWaterCurtainFromSnapshot,
  ledgerSnapshot
} from './model.mjs';
import {
  SNAPSHOT_FORMAT,
  LIVING_SCENARIOS,
  DEFAULT_SNAPSHOT_CADENCE_MS,
  LIVING_QUANTUM_SECONDS,
  adaptHydroSnapshot,
  createSnapshotGate,
  createLivingStepper
} from './living.mjs';
import { LIGHTING_PRESETS, computeAtmosphereState } from './atmosphere.mjs';
import { CameraDirector, constrainCamera } from './camera.mjs';
import { renderFallback2D } from './fallback2d.mjs';

import atmosphereGlsl from './atmosphere.glsl';
import skyVert from './sky.vert';
import skyFragRaw from './sky.frag';
import terrainVert from './terrain.vert';
import terrainFragRaw from './terrain.frag';
import cutawayVert from './cutaway.vert';
import cutawayFragRaw from './cutaway.frag';
import waterVert from './water.vert';
import waterFragRaw from './water.frag';
import curtainVert from './curtain.vert';
import curtainFragRaw from './curtain.frag';
import postVert from './post.vert';
import postFrag from './post.frag';

const stitch = src => src.replace('// __ATMOSPHERE_INCLUDE__', atmosphereGlsl);
const skyFrag = stitch(skyFragRaw);
const terrainFrag = stitch(terrainFragRaw);
const cutawayFrag = stitch(cutawayFragRaw);
const waterFrag = stitch(waterFragRaw);
const curtainFrag = stitch(curtainFragRaw);

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const handoffState = {
  from: params.get('from') || null,
  region: params.get('region') || 'lake',
  entry: params.get('entry') || null,
  returnLat: Number.isFinite(Number(params.get('returnLat'))) ? Number(params.get('returnLat')) : 42.4306103,
  returnLon: Number.isFinite(Number(params.get('returnLon'))) ? Number(params.get('returnLon')) : -87.8023617,
  returnZoom: Number.isFinite(Number(params.get('returnZoom'))) ? Math.max(1, Math.min(6, Number(params.get('returnZoom')))) : 4.2,
  returnUrl: '../globe.html?return=lake&from=landscape&lat=42.430610&lon=-87.802362&zoom=4.20'
};
handoffState.returnUrl = `../globe.html?return=${encodeURIComponent(handoffState.region)}&from=landscape&lat=${handoffState.returnLat.toFixed(6)}&lon=${handoffState.returnLon.toFixed(6)}&zoom=${handoffState.returnZoom.toFixed(2)}`;
const host = $('viewport');
const canvas = $('scene');
const fallbackCanvas = $('fallbackCanvas');
const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = reduceQuery.matches || params.get('reducedMotion') === '1';

let renderer = null;
let scene = null;
let camera = null;
let reflectionCamera = null;
let controls = null;
let director = null;
let skyMesh = null;
let group = null;
let land = null;
let water = null;
let waterCurtain = null;
let waterGeometry = null;
let curtainGeometry = null;
let wet = null;
let curtainWet = null;
let grid = null;
let sim = null;
let heightTex = null;
let wetMaskTex = null;
let livingArrows = null;
let livingArrowGeometry = null;
let livingArrowPositions = null;

// Mission 020 opt-in Living water snapshot state (stable solver remains untouched).
const living = {
  available: typeof window !== 'undefined' && Boolean(window.HiveTerraHydro && window.HiveTerraHydroTerrain),
  active: false,
  loading: false,
  ready: false,
  error: null,
  loadToken: 0,
  gate: createSnapshotGate(),
  token: -1,
  adapted: null,
  stepper: null,
  renderSnapshot: null,
  snapshotCount: 0,
  lastSnapshotElapsed: -Infinity,
  lastSnapshotWall: 0,
  lastReject: null,
  cadenceMs: DEFAULT_SNAPSHOT_CADENCE_MS,
  running: false,
  arrows: true,
  flowEffects: true,
  scenario: 'rise',
  boundaryMode: 'reservoir',
  target: 176.3,
  rate: 0.6,
  playback: 300
};

// Optional high-tier render targets (allocated on Ultra / Cinematic only).
let reflectionRT = null;
let postRT = null;
let postScene = null;
let postCamera = null;
let postMat = null;
let supportsHalfFloatRT = false;

let backend = 'starting'; // 'webgl2' | 'canvas2d-fallback' | 'error'
let raf = 0;
let running = false;
let disposed = false;
let viewWet = true;
let dirty = true;
let waterDirty = true;
let visualTime = 0;
let freezeTime = params.has('time');
let last = 0;
let lastDraw = 0;
let frameCount = 0;
let pixelRatio = 1;
let drawWidth = 1;
let drawHeight = 1;
let fallbackYaw = 0.65;
let fallbackDrag = null;

// Visual state (strictly rendering-only; never touches solver state).
let currentQuality = 'balanced';
let currentLighting = 'golden';
let currentSunElevation = LIGHTING_PRESETS.golden.elevation;
let currentSunAzimuth = LIGHTING_PRESETS.golden.azimuth;
let currentHaze = LIGHTING_PRESETS.golden.haze;
let currentClarity = 1.05;
let currentExaggeration = 5;
let currentDebugMode = 0; // 0=final, 1=masks, 2=depth, 3=normals, 4=no-data-edges
let noPostOverride = false;

// Frame timing telemetry (CPU frame time; never confused with GPU timing).
const frameTimesMs = [];
const MAX_TIMING_SAMPLES = 90;

const materials = [];
const geometries = [];
const textures = [];
const trackedUniformMaterials = [];

// Single shared atmosphere & lighting uniform bundle across every shader.
const sharedUniforms = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Vector3(1, 0.9, 0.8) },
  uMoonColor: { value: new THREE.Vector3(0.45, 0.6, 0.9) },
  uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
  uKeyColor: { value: new THREE.Vector3(1, 0.9, 0.8) },
  uKeyIntensity: { value: 2.0 },
  uHemiSky: { value: new THREE.Vector3(0.5, 0.7, 0.9) },
  uHemiGround: { value: new THREE.Vector3(0.2, 0.18, 0.14) },
  uHemiIntensity: { value: 0.9 },
  uZenithColor: { value: new THREE.Vector3(0.06, 0.18, 0.42) },
  uHorizonColor: { value: new THREE.Vector3(0.55, 0.42, 0.30) },
  uDayFactor: { value: 0.8 },
  uGoldenFactor: { value: 0.6 },
  uNightFactor: { value: 0.0 },
  uHazeDensity: { value: 0.00014 },
  uExposure: { value: 1.05 },
  uTime: { value: 0.0 },
  uClarity: { value: 1.05 },
  uWaterLevelRel: { value: 0.0 },
  uExaggeration: { value: 5.0 },
  uQualityLevel: { value: 1.0 },
  uDebugMode: { value: 0.0 },
  uApplyToneMap: { value: 1.0 },
  uReflectionClipY: { value: -99999.0 },
  uViewWet: { value: 1.0 },
  uHasReflection: { value: 0.0 },
  uReflectionMap: { value: null },
  uReflectionMatrix: { value: new THREE.Matrix4() },
  uHeightTex: { value: null },
  uWetMaskTex: { value: null },
  uGridSpan: { value: new THREE.Vector2(1200, 1000) },
  uHeightRange: { value: new THREE.Vector2(-6, 6) },
  uLivingMode: { value: 0.0 },
  uLivingFlow: { value: 1.0 }
};

const tmpMat = new THREE.Matrix4();
const tmpVec = new THREE.Vector3();

function status(t, kind = 'info') {
  const el = $('status');
  if (el) {
    el.textContent = t;
    el.dataset.kind = kind;
  }
}

function mat(m) {
  materials.push(m);
  return m;
}

function geo(g) {
  geometries.push(g);
  return g;
}

function disposeRenderTargets() {
  if (reflectionRT) {
    reflectionRT.dispose();
    reflectionRT = null;
  }
  if (postRT) {
    postRT.dispose();
    postRT = null;
  }
  sharedUniforms.uHasReflection.value = 0;
  sharedUniforms.uReflectionMap.value = null;
}

function disposeWebGL() {
  controls?.dispose();
  controls = null;
  disposeRenderTargets();
  for (const g of geometries) g.dispose();
  geometries.length = 0;
  for (const m of materials) m.dispose();
  materials.length = 0;
  for (const t of textures) t.dispose();
  textures.length = 0;
  trackedUniformMaterials.length = 0;
  wetMaskTex = null;
  livingArrows = null;
  livingArrowGeometry = null;
  livingArrowPositions = null;
  sharedUniforms.uWetMaskTex.value = null;
  renderer?.dispose();
  renderer = null;
  scene = null;
}

function dispose() {
  if (disposed) return;
  disposed = true;
  cancelAnimationFrame(raf);
  disposeWebGL();
}

function failHard(e) {
  if (disposed) return;
  backend = 'error';
  document.body.dataset.backend = 'error';
  status(e?.message || String(e), 'error');
  const errEl = $('error');
  if (errEl) {
    errEl.hidden = false;
    const msg = $('errorText');
    if (msg) msg.textContent = e?.message || 'Unable to load measured terrain.';
  }
  const loadingEl = $('loading');
  if (loadingEl) loadingEl.hidden = true;
  dispose();
}

function buildHeightTexture(g) {
  const cols = g.cols;
  const rows = g.rows;
  const minRel = g.min - DATUM;
  const maxRel = g.max - DATUM;
  const span = Math.max(1e-4, maxRel - minRel);
  const data = new Uint8Array(cols * rows * 4);
  for (let i = 0; i < cols * rows; i++) {
    const valid = g.cells[i] !== 0;
    const rel = valid ? (g.elevation[i] - DATUM) : minRel;
    const norm = Math.max(0, Math.min(1, (rel - minRel) / span));
    const q = Math.round(norm * 65535);
    data[i * 4] = (q >> 8) & 255;
    data[i * 4 + 1] = q & 255;
    data[i * 4 + 2] = valid ? 255 : 0;
    data[i * 4 + 3] = g.cells[i] === 2 ? 255 : (valid ? 128 : 0);
  }
  const tex = new THREE.DataTexture(data, cols, rows, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  textures.push(tex);
  sharedUniforms.uHeightTex.value = tex;
  sharedUniforms.uGridSpan.value.set(cols * g.cellSize, rows * g.cellSize);
  sharedUniforms.uHeightRange.value.set(minRel, maxRel);
  return tex;
}

function makeSharedShaderMaterial(opts) {
  const uniforms = Object.assign({}, sharedUniforms, opts.uniforms || {});
  const material = mat(new THREE.ShaderMaterial({
    uniforms,
    vertexShader: opts.vertexShader,
    fragmentShader: opts.fragmentShader,
    side: opts.side ?? THREE.FrontSide,
    transparent: Boolean(opts.transparent),
    depthWrite: opts.depthWrite ?? true,
    depthTest: opts.depthTest ?? true
  }));
  trackedUniformMaterials.push(material);
  return material;
}

function syncAtmosphere() {
  const st = computeAtmosphereState(currentSunElevation, currentSunAzimuth, currentHaze);
  sharedUniforms.uSunDir.value.set(...st.sunDir);
  sharedUniforms.uMoonDir.value.set(...st.moonDir);
  sharedUniforms.uSunColor.value.set(...st.sunColor);
  sharedUniforms.uMoonColor.value.set(...st.moonColor);
  sharedUniforms.uKeyDir.value.set(...st.keyDir);
  sharedUniforms.uKeyColor.value.set(...st.keyColor);
  sharedUniforms.uKeyIntensity.value = st.keyIntensity;
  sharedUniforms.uHemiSky.value.set(...st.hemiSky);
  sharedUniforms.uHemiGround.value.set(...st.hemiGround);
  sharedUniforms.uHemiIntensity.value = st.hemiIntensity;
  sharedUniforms.uZenithColor.value.set(...st.zenith);
  sharedUniforms.uHorizonColor.value.set(...st.horizon);
  sharedUniforms.uDayFactor.value = st.dayFactor;
  sharedUniforms.uGoldenFactor.value = st.goldenFactor;
  sharedUniforms.uNightFactor.value = st.nightFactor;
  sharedUniforms.uHazeDensity.value = st.hazeDensity;
  sharedUniforms.uExposure.value = st.exposure;

  const phaseEl = $('lightPhase');
  if (phaseEl) phaseEl.textContent = st.phase;
  dirty = true;
}

function updateStatusBanner() {
  const profile = getQualityProfile(currentQuality);
  const motionTag = reducedMotion ? ' · reduced motion' : '';
  const livingTag = living.active ? ' · Living water snapshot' : '';
  if (backend === 'webgl2') {
    const modeTag = currentDebugMode > 0 ? ' · diagnostic' : (noPostOverride ? ' · no-post' : '');
    status(`WebGL2 · ${profile.label}${modeTag}${livingTag}${motionTag}`);
  } else if (backend === 'canvas2d-fallback') {
    status(`Canvas2D fallback · ${profile.label}${livingTag}${motionTag}`, 'warn');
  }
}

function createSceneGeometry() {
  buildHeightTexture(grid);
  {
    const cols = grid.cols, rows = grid.rows;
    const wetData = new Uint8Array(cols * rows * 4);
    wetMaskTex = new THREE.DataTexture(wetData, cols, rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    wetMaskTex.minFilter = THREE.NearestFilter;
    wetMaskTex.magFilter = THREE.NearestFilter;
    wetMaskTex.wrapS = THREE.ClampToEdgeWrapping;
    wetMaskTex.wrapT = THREE.ClampToEdgeWrapping;
    wetMaskTex.flipY = false;
    wetMaskTex.needsUpdate = true;
    textures.push(wetMaskTex);
    sharedUniforms.uWetMaskTex.value = wetMaskTex;
  }

  // Camera-tethered atmospheric sky dome (zero false parallax).
  const skyGeo = geo(new THREE.SphereGeometry(1, 36, 22));
  const skyMat = makeSharedShaderMaterial({
    vertexShader: skyVert,
    fragmentShader: skyFrag,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true
  });
  skyMat.depthFunc = THREE.LessEqualDepth;
  skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  scene.add(skyMesh);

  // Measured terrain relief mesh (no-data triangles strictly omitted).
  const r = relief(grid);
  const terrainGeo = geo(new THREE.BufferGeometry());
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
  terrainGeo.setAttribute('uv', new THREE.BufferAttribute(r.uv, 2));
  terrainGeo.setAttribute('relElev', new THREE.BufferAttribute(r.relElev, 1));
  terrainGeo.setAttribute('noDataEdge', new THREE.BufferAttribute(r.noDataEdge, 1));
  terrainGeo.setAttribute('curvature', new THREE.BufferAttribute(r.curvature, 1));
  terrainGeo.setAttribute('trueNormal', new THREE.BufferAttribute(r.trueNormals, 3));
  terrainGeo.setIndex(new THREE.BufferAttribute(r.indices, 1));
  terrainGeo.computeVertexNormals();

  const terrainMat = makeSharedShaderMaterial({
    vertexShader: terrainVert,
    fragmentShader: terrainFrag,
    side: THREE.DoubleSide
  });
  land = new THREE.Mesh(terrainGeo, terrainMat);
  group.add(land);

  // Watertight cutaway skirts (outer perimeter + internal valid/no-data voids + gap plates).
  const cut = cutaway(grid, r);

  if (cut.perimeter.positions.length > 0) {
    const pg = geo(new THREE.BufferGeometry());
    pg.setAttribute('position', new THREE.BufferAttribute(cut.perimeter.positions, 3));
    pg.setAttribute('uv', new THREE.BufferAttribute(cut.perimeter.uv, 2));
    pg.setAttribute('elevAttr', new THREE.BufferAttribute(cut.perimeter.elev, 1));
    pg.computeVertexNormals();
    const pm = makeSharedShaderMaterial({
      vertexShader: cutawayVert,
      fragmentShader: cutawayFrag,
      side: THREE.DoubleSide,
      uniforms: { uMode: { value: 0.0 } }
    });
    group.add(new THREE.Mesh(pg, pm));
  }

  if (cut.noDataWalls.positions.length > 0) {
    const vg = geo(new THREE.BufferGeometry());
    vg.setAttribute('position', new THREE.BufferAttribute(cut.noDataWalls.positions, 3));
    vg.setAttribute('uv', new THREE.BufferAttribute(cut.noDataWalls.uv, 2));
    vg.setAttribute('elevAttr', new THREE.BufferAttribute(cut.noDataWalls.elev, 1));
    vg.computeVertexNormals();
    const vm = makeSharedShaderMaterial({
      vertexShader: cutawayVert,
      fragmentShader: cutawayFrag,
      side: THREE.DoubleSide,
      uniforms: { uMode: { value: 1.0 } }
    });
    group.add(new THREE.Mesh(vg, vm));
  }

  if (cut.noDataPlates.positions.length > 0) {
    const dg = geo(new THREE.BufferGeometry());
    dg.setAttribute('position', new THREE.BufferAttribute(cut.noDataPlates.positions, 3));
    dg.setAttribute('uv', new THREE.BufferAttribute(cut.noDataPlates.uv, 2));
    const elevDummy = new Float32Array(cut.noDataPlates.positions.length / 3);
    dg.setAttribute('elevAttr', new THREE.BufferAttribute(elevDummy, 1));
    dg.computeVertexNormals();
    const dm = makeSharedShaderMaterial({
      vertexShader: cutawayVert,
      fragmentShader: cutawayFrag,
      side: THREE.DoubleSide,
      uniforms: { uMode: { value: 2.0 } }
    });
    group.add(new THREE.Mesh(dg, dm));
  }

  // Exhibition display plinth (distinct from survey terrain; shares single tone-map path).
  const plinthGeo = geo(new THREE.BoxGeometry(grid.cols * grid.cellSize + 24, 6.5, grid.rows * grid.cellSize + 24));
  const plinthElev = new Float32Array(plinthGeo.attributes.position.count);
  plinthGeo.setAttribute('elevAttr', new THREE.BufferAttribute(plinthElev, 1));
  const plinthMat = makeSharedShaderMaterial({
    vertexShader: cutawayVert,
    fragmentShader: cutawayFrag,
    uniforms: { uMode: { value: 3.0 } }
  });
  const plinth = new THREE.Mesh(plinthGeo, plinthMat);
  plinth.position.y = cut.bottom - 3.35;
  group.add(plinth);

  // Solver-driven wet water surface mesh.
  wet = makeWaterArrays(grid.cells.length);
  waterGeometry = geo(new THREE.BufferGeometry());
  for (const [key, name, item] of [
    ['position', 'position', 3],
    ['depth', 'cellDepth', 1],
    ['local', 'cellUV', 2],
    ['edges', 'shoreEdges', 4],
    ['speed', 'cellSpeed', 1],
    ['shoreDir', 'shoreDir', 2],
    ['flowVec', 'flowVec', 2],
    ['reservoir', 'cellReservoir', 1]
  ]) {
    const attr = new THREE.BufferAttribute(wet[key], item);
    attr.setUsage(THREE.DynamicDrawUsage);
    waterGeometry.setAttribute(name, attr);
  }
  waterGeometry.setDrawRange(0, 0);

  const waterMat = makeSharedShaderMaterial({
    vertexShader: waterVert,
    fragmentShader: waterFrag,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true
  });
  water = new THREE.Mesh(waterGeometry, waterMat);
  water.frustumCulled = false;
  water.renderOrder = 2;
  group.add(water);

  // Translucent vertical cutaway curtain along valid wet outer perimeter cells.
  curtainWet = makeWaterCurtainArrays(grid);
  curtainGeometry = geo(new THREE.BufferGeometry());
  for (const [key, name, item] of [
    ['position', 'position', 3],
    ['depth', 'cellDepth', 1],
    ['uv', 'uv', 2]
  ]) {
    const attr = new THREE.BufferAttribute(curtainWet[key], item);
    attr.setUsage(THREE.DynamicDrawUsage);
    curtainGeometry.setAttribute(name, attr);
  }
  curtainGeometry.setDrawRange(0, 0);
  const curtainMat = makeSharedShaderMaterial({
    vertexShader: curtainVert,
    fragmentShader: curtainFrag,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false
  });
  waterCurtain = new THREE.Mesh(curtainGeometry, curtainMat);
  waterCurtain.frustumCulled = false;
  waterCurtain.renderOrder = 3;
  group.add(waterCurtain);

  // Optional computed current arrows (Living water snapshot mode only).
  livingArrowPositions = new Float32Array(grid.cols * grid.rows * 6 * 3);
  livingArrowGeometry = geo(new THREE.BufferGeometry());
  const arrowPos = new THREE.BufferAttribute(livingArrowPositions, 3);
  arrowPos.setUsage(THREE.DynamicDrawUsage);
  livingArrowGeometry.setAttribute('position', arrowPos);
  livingArrowGeometry.setDrawRange(0, 0);
  const arrowMat = mat(new THREE.LineBasicMaterial({
    color: 0xb8efff,
    transparent: true,
    opacity: 0.92,
    depthWrite: false
  }));
  livingArrows = new THREE.LineSegments(livingArrowGeometry, arrowMat);
  livingArrows.frustumCulled = false;
  livingArrows.renderOrder = 4;
  livingArrows.visible = false;
  group.add(livingArrows);

  // Single-pass lightweight HDR post-processing quad (Cinematic tier only).
  postScene = new THREE.Scene();
  postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = geo(new THREE.PlaneGeometry(2, 2));
  postMat = mat(new THREE.ShaderMaterial({
    vertexShader: postVert,
    fragmentShader: postFrag,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uSceneTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
      uBloomStrength: { value: 0.34 },
      uVignette: { value: 0.22 }
    }
  }));
  postScene.add(new THREE.Mesh(quadGeo, postMat));
}

function ensureRenderTargets() {
  if (!renderer || backend !== 'webgl2') return;
  const profile = getQualityProfile(currentQuality);
  const backingW = Math.max(1, Math.round(drawWidth * pixelRatio));
  const backingH = Math.max(1, Math.round(drawHeight * pixelRatio));
  const rtType = supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;

  // Planar reflection RT on Ultra & Cinematic (uses exact same scene tree).
  const wantRefl = profile.planarReflection && viewWet && currentDebugMode === 0;
  if (wantRefl) {
    const rw = Math.max(128, Math.round(backingW * profile.reflectionScale));
    const rh = Math.max(128, Math.round(backingH * profile.reflectionScale));
    if (!reflectionRT || reflectionRT.width !== rw || reflectionRT.height !== rh) {
      if (reflectionRT) reflectionRT.dispose();
      reflectionRT = new THREE.WebGLRenderTarget(rw, rh, {
        type: rtType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false
      });
    }
  } else if (reflectionRT) {
    reflectionRT.dispose();
    reflectionRT = null;
    sharedUniforms.uHasReflection.value = 0;
    sharedUniforms.uReflectionMap.value = null;
  }

  // Optional HDR post-processing RT on Cinematic tier (bypassable via no-post or debug mode).
  const wantPost = profile.postProcessing && !noPostOverride && currentDebugMode === 0;
  if (wantPost) {
    if (!postRT || postRT.width !== backingW || postRT.height !== backingH) {
      if (postRT) postRT.dispose();
      postRT = new THREE.WebGLRenderTarget(backingW, backingH, {
        type: rtType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false
      });
    }
    postMat.uniforms.uTexelSize.value.set(1 / backingW, 1 / backingH);
  } else if (postRT) {
    postRT.dispose();
    postRT = null;
  }
}

function applyCameraFov(baseFov) {
  if (!camera) return;
  const aspect = Math.max(0.25, drawWidth / Math.max(1, drawHeight));
  const halfRad = THREE.MathUtils.degToRad(baseFov * 0.5);
  camera.aspect = aspect;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(halfRad) * Math.max(1, 1.18 / aspect)));
  camera.updateProjectionMatrix();
}

function applyDirectorPose(pose) {
  if (!pose || !camera || !controls) return;
  camera.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
  controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
  applyCameraFov(pose.fov);
  controls.update();
  dirty = true;
}

function setPresetButtonActive(name) {
  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.preset === name));
  });
}

function setLightingButtonActive(name) {
  document.querySelectorAll('[data-lighting]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.lighting === name));
  });
}

function initWebGL() {
  const profile = getQualityProfile(currentQuality);
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: profile.antialias,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false
  });
  const gl = renderer.getContext();
  if (!gl || !(gl instanceof WebGL2RenderingContext)) {
    throw new Error('WebGL2 context unavailable.');
  }
  supportsHalfFloatRT = Boolean(
    gl.getExtension('EXT_color_buffer_float') ||
    gl.getExtension('EXT_color_buffer_half_float')
  );
  renderer.setClearColor(0x0c1b20, 1);
  // Single-owner ACES tone mapping & sRGB output lives in finalizeColor / post.frag.
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 2, 12000);
  reflectionCamera = new THREE.PerspectiveCamera(38, 1, 2, 12000);
  director = new CameraDirector(grid, reducedMotion);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !reducedMotion;
  controls.dampingFactor = 0.075;
  controls.minDistance = 120;
  controls.maxDistance = 3200;
  controls.maxPolarAngle = Math.PI * 0.488;
  controls.enablePan = true;
  controls.screenSpacePanning = false;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

  controls.addEventListener('start', () => {
    if (director?.isAnimating()) {
      director.cancel();
      const flyBtn = $('flyover');
      if (flyBtn) flyBtn.setAttribute('aria-pressed', 'false');
    }
  });
  controls.addEventListener('change', () => {
    const pos = [camera.position.x, camera.position.y, camera.position.z];
    const tgt = [controls.target.x, controls.target.y, controls.target.z];
    constrainCamera(pos, tgt, grid, currentExaggeration);
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(tgt[0], tgt[1], tgt[2]);
    dirty = true;
  });
  controls.listenToKeyEvents(canvas);

  group = new THREE.Group();
  scene.add(group);
  createSceneGeometry();

  // Apply initial camera preset (or deterministic orbital descent when arriving from Earth atlas).
  const initialPreset = params.get('preset') || 'overview';
  if (handoffState.from === 'globe' && handoffState.entry === 'orbit-flyin' && !params.has('preset') && !reducedMotion) {
    const startPose = director.goToPreset('topdown', [0, 0, 0], [0, 0, 0], 36, true);
    applyDirectorPose(startPose);
    director.goToPreset('overview', startPose.pos, startPose.target, startPose.fov, false);
  } else {
    const pose = director.goToPreset(initialPreset, [0, 0, 0], [0, 0, 0], 38, true);
    applyDirectorPose(pose);
  }
  controls.saveState();
  setPresetButtonActive(director.activePreset);

  backend = 'webgl2';
  document.body.dataset.backend = 'webgl2';
  canvas.hidden = false;
  if (fallbackCanvas) fallbackCanvas.hidden = true;
  const errEl = $('error');
  if (errEl) errEl.hidden = true;

  setScale(currentExaggeration);
  syncAtmosphere();
  resize();
  updateStatusBanner();
}

function startFallback2D(reason) {
  disposeWebGL();
  backend = 'canvas2d-fallback';
  document.body.dataset.backend = 'canvas2d-fallback';
  canvas.hidden = true;
  if (fallbackCanvas) {
    fallbackCanvas.hidden = false;
  }
  const errEl = $('error');
  if (errEl) {
    errEl.hidden = false;
    const msg = $('errorText');
    if (msg) {
      msg.textContent = reason
        ? `WebGL2 unavailable (${reason}). Showing interactive Canvas2D shoreline fallback.`
        : 'Showing interactive Canvas2D shoreline fallback.';
    }
  }
  resize();
  updateStatusBanner();
  dirty = true;
}

function updateWetMaskTextureFromSnapshot(snapshot) {
  if (!wetMaskTex || !wetMaskTex.image || !snapshot) return;
  const data = wetMaskTex.image.data;
  const st = snapshot.states;
  const n = grid.cols * grid.rows;
  for (let i = 0; i < n; i++) {
    let wet = 0;
    if (st.noDataMask[i] !== 1) {
      if (st.activeMask[i] === 1 && st.wetMask[i] === 1 && st.depthMeters[i] > 0) wet = 1;
      else if (st.reservoirMask[i] === 1 && st.depthMeters[i] > 0) wet = 1;
    }
    data[i * 4] = wet ? 255 : 0;
    data[i * 4 + 1] = wet ? 255 : 0;
    data[i * 4 + 2] = wet ? 255 : 0;
    data[i * 4 + 3] = 255;
  }
  wetMaskTex.needsUpdate = true;
}

function updateLivingArrows(snapshot) {
  if (!livingArrows || !livingArrowGeometry || !livingArrowPositions) return;
  const visible = Boolean(living.active && living.arrows && viewWet && snapshot);
  if (!visible) {
    livingArrows.visible = false;
    livingArrowGeometry.setDrawRange(0, 0);
    return;
  }
  const st = snapshot.states;
  const nx = grid.cols, ny = grid.rows, n = nx * ny;
  let maxSpeed = 0;
  for (let i = 0; i < n; i++) {
    if (st.activeMask[i] === 1 && st.wetMask[i] === 1) {
      const sp = Math.hypot(st.velocityEastU[i], st.velocityNorthV[i]);
      if (sp > maxSpeed) maxSpeed = sp;
    }
  }
  if (!(maxSpeed > 1e-9)) {
    livingArrows.visible = false;
    livingArrowGeometry.setDrawRange(0, 0);
    return;
  }
  const stride = Math.max(1, Math.floor(Math.max(nx, ny) / 22));
  const pos = livingArrowPositions;
  let count = 0;
  const maxVerts = pos.length / 3;
  function pushVert(x, y, z) {
    if (count >= maxVerts) return;
    pos[count * 3] = x; pos[count * 3 + 1] = y; pos[count * 3 + 2] = z;
    count++;
  }
  const cell = grid.cellSize;
  for (let r = 0; r < ny; r += stride) {
    for (let c = 0; c < nx; c += stride) {
      const idx = r * nx + c;
      if (st.activeMask[idx] !== 1 || st.wetMask[idx] !== 1) continue;
      const u = st.velocityEastU[idx], v = st.velocityNorthV[idx];
      const sp = Math.hypot(u, v);
      if (sp < 1e-7) continue;
      const x = ((c + 0.5) - nx / 2) * cell;
      const z = ((r + 0.5) - ny / 2) * cell;
      const y = (st.surfaceElevationIgld85[idx] - DATUM) + WATER_DISPLAY_OFFSET + 0.05;
      const len = cell * stride * 0.75 * (0.25 + 0.75 * (sp / maxSpeed));
      const ux = u / sp, uz = -v / sp;
      const tipX = x + ux * len, tipZ = z + uz * len;
      const px = -uz, pz = ux;
      const head = Math.max(2, Math.min(cell * 0.55, len * 0.28));
      pushVert(x, y, z); pushVert(tipX, y, tipZ);
      pushVert(tipX, y, tipZ); pushVert(tipX - ux * head + px * head * 0.55, y, tipZ - uz * head + pz * head * 0.55);
      pushVert(tipX, y, tipZ); pushVert(tipX - ux * head - px * head * 0.55, y, tipZ - uz * head - pz * head * 0.55);
    }
  }
  livingArrowGeometry.setDrawRange(0, count);
  const attr = livingArrowGeometry.getAttribute('position');
  if (attr) attr.needsUpdate = true;
  livingArrows.visible = count > 0;
}

function livingControlValues() {
  const val = (id, fallback) => $(id) ? $(id).value : fallback;
  const num = (id, fallback) => { const v = Number(val(id, fallback)); return Number.isFinite(v) ? v : fallback; };
  return {
    scenario: val('livingScenario', living.scenario),
    boundaryMode: val('livingBoundary', living.boundaryMode),
    target: num('livingTarget', living.target),
    rate: num('livingRate', living.rate),
    playback: Math.max(1, Math.min(3600, num('livingPlayback', living.playback))),
    cadenceMs: Math.max(50, Math.min(1000, Math.round(num('livingCadence', living.cadenceMs)))),
    arrows: $('livingArrows') ? $('livingArrows').checked : living.arrows,
    flow: $('livingFlow') ? $('livingFlow').checked : living.flowEffects
  };
}

function syncLivingOutputs() {
  if ($('livingTargetValue')) $('livingTargetValue').textContent = Number($('livingTarget').value).toFixed(2) + ' m';
  if ($('livingRateValue')) $('livingRateValue').textContent = Number($('livingRate').value).toFixed(2) + ' m/h';
}

function updateLivingRunButton() {
  const btn = $('livingRun');
  if (!btn) return;
  btn.textContent = living.running ? 'Pause living' : 'Start living';
  btn.setAttribute('aria-pressed', String(living.running));
  btn.disabled = !living.ready || living.loading;
}

function updateLivingReadout() {
  const el = $('livingReadout');
  if (!el) return;
  if (living.loading) {
    el.textContent = 'Loading verified 20 m survey snapshot source (file/subset checksum + datum validation)…';
    return;
  }
  if (living.error) {
    el.textContent = 'Living water rejected/unavailable: ' + living.error + ' — stable redistribution mode remains available; no invented result displayed.';
    return;
  }
  if (!living.active || !living.renderSnapshot) {
    el.textContent = 'Opt-in snapshot mode inactive. Stable redistribution default remains unchanged. Living water renders validated hiveterra-hydro-snapshot-v1 state in fixed 1 s quanta; quality/preset/cadence never alter physics or ledger. Historical 2012 survey-derived hypothetical scenario only — not a forecast.';
    return;
  }
  const snap = living.renderSnapshot;
  const solverElapsed = living.stepper ? living.stepper.elapsed : snap.elapsedSimSeconds;
  const flags = snap.flags.length ? snap.flags.map(f => f.code).join(', ') : 'none';
  const boundaryLabel = snap.boundary.mode === 'closed'
    ? 'closed-domain reference (boundary exchange 0)'
    : `prescribed reservoir ${Number.isFinite(snap.boundary.reservoirLevelIgld85) ? snap.boundary.reservoirLevelIgld85.toFixed(3) + ' m IGLD85' : 'n/a'}`;
  el.textContent = `Living water snapshot · ${boundaryLabel} · target ${living.target.toFixed(2)} m IGLD85 · solver ${solverElapsed.toFixed(1)} s · rendered snapshot ${snap.elapsedSimSeconds.toFixed(1)} s · playback ${living.playback}× · cadence ${living.cadenceMs} ms · fixed ${LIVING_QUANTUM_SECONDS} s solver quanta · snapshots ${living.snapshotCount} · wet ${snap.counts.wetCells} active cells · boundary in ${snap.ledger.boundaryIn.toFixed(1)} / out ${snap.ledger.boundaryOut.toFixed(1)} m³ · residual ${snap.ledger.residual.toExponential(1)} m³ · flags: ${flags}. Historical 2012 survey-derived hypothetical scenario only — not current conditions, a forecast, flood-hazard, engineering or safety claim.`;
}

function applyLivingModeUI(active) {
  living.active = Boolean(active);
  const modeSel = $('waterMode');
  if (modeSel) modeSel.value = living.active ? 'living' : 'stable';
  document.body.dataset.waterMode = living.active ? 'living' : 'stable';
  for (const id of ['run', 'initialize', 'reset', 'target', 'rate', 'playback']) {
    const el = $(id);
    if (el) el.disabled = living.active;
  }
  sharedUniforms.uLivingMode.value = living.active ? 1.0 : 0.0;
  sharedUniforms.uLivingFlow.value = living.flowEffects ? 1.0 : 0.0;
  if (livingArrows) livingArrows.visible = living.active && living.arrows && viewWet && Boolean(living.renderSnapshot);
  updateLivingRunButton();
  updateLivingReadout();
}

function captureLivingSnapshot(force = false) {
  if (!living.stepper || !living.adapted || !grid) return false;
  if (!force && living.stepper.elapsed <= living.lastSnapshotElapsed + 1e-9) return false;
  let raw;
  try { raw = living.stepper.captureSnapshot(); }
  catch (err) {
    living.error = err.message || String(err);
    living.lastReject = { reason: 'capture', message: living.error };
    updateLivingReadout();
    status('Living snapshot capture failed: ' + living.error, 'error');
    return false;
  }
  const result = living.gate.accept(living.token, raw, grid);
  if (!result.accepted) {
    living.lastReject = result;
    if (result.reason === 'invalid') {
      living.error = result.error;
      updateLivingReadout();
      status('Living snapshot rejected: ' + result.error, 'error');
    }
    return false;
  }
  living.renderSnapshot = result.snapshot;
  living.lastSnapshotElapsed = result.snapshot.elapsedSimSeconds;
  living.snapshotCount++;
  living.lastReject = null;
  living.error = null;
  waterDirty = true;
  dirty = true;
  return true;
}

function rebuildLivingStepper() {
  if (!living.adapted) return { ok: false, error: 'No verified survey loaded' };
  const cfg = livingControlValues();
  if (!Number.isFinite(cfg.target) || cfg.target < 175.5 || cfg.target > 176.5) {
    living.error = 'Living target must be within 175.5–176.5 m IGLD85';
    updateLivingReadout();
    return { ok: false, error: living.error };
  }
  if (!Number.isFinite(cfg.rate) || cfg.rate < 0 || cfg.rate > 2) {
    living.error = 'Living rate must be within 0–2 m/sim h';
    updateLivingReadout();
    return { ok: false, error: living.error };
  }
  if (cfg.boundaryMode !== 'reservoir' && cfg.boundaryMode !== 'closed') {
    living.error = 'Living boundary mode must be reservoir or closed';
    updateLivingReadout();
    return { ok: false, error: living.error };
  }
  try {
    const stepper = createLivingStepper({
      Hydro: window.HiveTerraHydro,
      HydroTerrain: window.HiveTerraHydroTerrain,
      adapted: living.adapted,
      options: {
        referenceLevelIgld85: DATUM,
        targetLevelIgld85: cfg.target,
        riseRateMHour: cfg.rate,
        boundaryMode: cfg.boundaryMode
      }
    });
    living.stepper = stepper;
    living.scenario = cfg.scenario;
    living.boundaryMode = cfg.boundaryMode;
    living.target = cfg.target;
    living.rate = cfg.rate;
    living.playback = cfg.playback;
    living.cadenceMs = cfg.cadenceMs;
    living.arrows = cfg.arrows;
    living.flowEffects = cfg.flow;
    living.running = false;
    living.snapshotCount = 0;
    living.lastSnapshotElapsed = -Infinity;
    living.lastSnapshotWall = performance.now();
    living.lastReject = null;
    living.error = null;
    living.token = living.gate.begin();
    updateLivingRunButton();
    sharedUniforms.uLivingFlow.value = living.flowEffects ? 1.0 : 0.0;
    captureLivingSnapshot(true);
    syncLivingOutputs();
    updateLivingReadout();
    return { ok: true };
  } catch (err) {
    living.error = err.message || String(err);
    living.lastReject = { reason: 'controls', message: living.error };
    updateLivingReadout();
    status('Living water scenario rejected: ' + living.error, 'error');
    return { ok: false, error: living.error };
  }
}

function enableLivingWater() {
  if (!living.available) {
    living.error = 'Hydrodynamic snapshot modules failed to load';
    updateLivingReadout();
    return Promise.resolve({ ok: false, error: living.error });
  }
  const token = ++living.loadToken;
  living.loading = true;
  living.error = null;
  living.lastReject = null;
  updateLivingReadout();
  updateLivingRunButton();
  status('Loading verified 20 m survey snapshot source…', 'warn');
  return Promise.all([
    fetch('../data/coastal-tiles/manifest.json').then(r => { if (!r.ok) throw new Error('Verified terrain manifest unavailable: ' + r.status); return r.text(); }),
    fetch('../data/lake-michigan-illinois-beach.json').then(r => { if (!r.ok) throw new Error('Measured survey file unavailable: ' + r.status); return r.text(); })
  ]).then(([manifestText, rawText]) => {
    if (token !== living.loadToken) return { ok: false, stale: true };
    const manifest = JSON.parse(manifestText);
    const adapted = window.HiveTerraHydroTerrain.adaptTerrainTile(rawText, manifest, 'il-beach-0-0');
    if (token !== living.loadToken) return { ok: false, stale: true };
    living.adapted = adapted;
    living.ready = true;
    living.loading = false;
    const rebuilt = rebuildLivingStepper();
    if (!rebuilt.ok) {
      living.ready = false;
      living.active = false;
      applyLivingModeUI(false);
      updateStatusBanner();
      renderNow();
      return { ok: false, error: living.error };
    }
    applyLivingModeUI(true);
    updateStatusBanner();
    refreshWater();
    renderNow();
    return { ok: true, mode: 'living' };
  }).catch(err => {
    if (token !== living.loadToken) return { ok: false, stale: true };
    living.loading = false;
    living.ready = false;
    living.error = err.message || String(err);
    applyLivingModeUI(false);
    updateStatusBanner();
    status('Living water unavailable: ' + living.error, 'error');
    updateLivingReadout();
    renderNow();
    return { ok: false, error: living.error };
  });
}

async function setWaterMode(mode) {
  if (mode !== 'stable' && mode !== 'living') return { ok: false, error: 'Unknown water mode' };
  if (mode === 'stable') {
    living.loadToken++;
    living.loading = false;
    living.running = false;
    living.active = false;
    applyLivingModeUI(false);
    updateStatusBanner();
    waterDirty = true;
    refreshWater();
    renderNow();
    return { ok: true, mode: 'stable' };
  }
  if (!living.available) {
    living.error = 'Hydrodynamic snapshot modules unavailable';
    updateLivingReadout();
    return { ok: false, error: living.error };
  }
  if (!living.ready) return enableLivingWater();
  living.running = false;
  applyLivingModeUI(true);
  updateStatusBanner();
  if (living.stepper && living.stepper.elapsed > living.lastSnapshotElapsed + 1e-9) captureLivingSnapshot(true);
  refreshWater();
  renderNow();
  return { ok: true, mode: 'living' };
}

function refreshLivingWater() {
  const snap = living.renderSnapshot;
  if (!snap) return;
  if (backend === 'webgl2' && wet && waterGeometry && grid) {
    updateWaterFromSnapshot(snap, grid, wet);
    waterGeometry.setDrawRange(0, wet.count);
    for (const attr of Object.values(waterGeometry.attributes)) attr.needsUpdate = true;
    updateWaterCurtainFromSnapshot(snap, grid, curtainWet);
    curtainGeometry.setDrawRange(0, curtainWet.count);
    for (const attr of Object.values(curtainGeometry.attributes)) attr.needsUpdate = true;
  }
  updateWetMaskTextureFromSnapshot(snap);
  updateLivingArrows(snap);
  sharedUniforms.uWaterLevelRel.value = snap.nominalSurfaceRel;
  const level = Number.isFinite(snap.boundary.reservoirLevelIgld85)
    ? snap.boundary.reservoirLevelIgld85
    : (Number.isFinite(snap.boundary.referenceLevelIgld85) ? snap.boundary.referenceLevelIgld85 : DATUM);
  if ($('wet')) $('wet').textContent = snap.counts.wetCells.toLocaleString();
  if ($('boundary')) $('boundary').textContent = level.toFixed(2) + ' m' + (snap.boundary.mode === 'closed' ? ' closed' : '');
  if ($('delta')) $('delta').textContent = (level - DATUM >= 0 ? '+' : '') + (level - DATUM).toFixed(2) + ' m';
  if ($('elapsed')) $('elapsed').textContent = snap.elapsedSimSeconds.toFixed(1) + ' s';
  if ($('volume')) $('volume').textContent = Math.round(snap.ledger.currentVolume).toLocaleString() + ' m³';
  if ($('residual')) $('residual').textContent = snap.ledger.residual.toExponential(1) + ' m³';
  updateLivingReadout();
  waterDirty = false;
  dirty = true;
}

function refreshWater() {
  if (living.active && living.renderSnapshot) {
    refreshLivingWater();
    return;
  }
  const snap = ledgerSnapshot(grid, sim);
  if (backend === 'webgl2' && wet && waterGeometry) {
    updateWater(grid, sim, wet);
    waterGeometry.setDrawRange(0, wet.count);
    for (const attr of Object.values(waterGeometry.attributes)) attr.needsUpdate = true;

    updateWaterCurtain(grid, sim, curtainWet);
    curtainGeometry.setDrawRange(0, curtainWet.count);
    for (const attr of Object.values(curtainGeometry.attributes)) attr.needsUpdate = true;
  }

  sharedUniforms.uWaterLevelRel.value = sim.sea.level - DATUM;

  $('wet').textContent = snap.wetCells.toLocaleString();
  $('boundary').textContent = snap.level.toFixed(2) + ' m';
  $('delta').textContent = (snap.level - DATUM >= 0 ? '+' : '') + (snap.level - DATUM).toFixed(2) + ' m';
  $('elapsed').textContent = (snap.elapsed / 3600).toFixed(3) + ' h';
  $('volume').textContent = Math.round(snap.totalVolume).toLocaleString() + ' m³';
  $('residual').textContent = snap.residual.toExponential(1) + ' m³';
  sharedUniforms.uLivingMode.value = 0.0;
  if (livingArrows) livingArrows.visible = false;
  waterDirty = false;
  dirty = true;
}

function setScale(val) {
  currentExaggeration = Number(val) || 5;
  sharedUniforms.uExaggeration.value = currentExaggeration;
  if (group) group.scale.y = currentExaggeration;
  const out = $('scaleValue');
  if (out) out.textContent = currentExaggeration + '×';
  dirty = true;
}

function setClarity(val) {
  currentClarity = Number(val) || 1.0;
  sharedUniforms.uClarity.value = currentClarity;
  const out = $('clarityValue');
  if (out) {
    out.textContent = currentClarity < 0.75 ? 'Turbid' : currentClarity > 1.35 ? 'Crystal' : 'Clear';
  }
  dirty = true;
}

function setQuality(tier) {
  const profile = getQualityProfile(tier);
  currentQuality = profile.id;
  sharedUniforms.uQualityLevel.value = profile.shaderLevel;
  const sel = $('quality');
  if (sel && sel.value !== currentQuality) sel.value = currentQuality;
  document.body.dataset.quality = currentQuality;
  resize();
  updateStatusBanner();
  dirty = true;
}

function setLightingPreset(name) {
  const preset = LIGHTING_PRESETS[name] || LIGHTING_PRESETS.golden;
  currentLighting = preset.id;
  currentSunElevation = preset.elevation;
  currentSunAzimuth = preset.azimuth;
  currentHaze = preset.haze;
  const sunSlider = $('sun');
  if (sunSlider) sunSlider.value = String(preset.elevation);
  const sunOut = $('sunValue');
  if (sunOut) sunOut.textContent = Math.round(THREE.MathUtils.radToDeg(preset.elevation)) + '°';
  setLightingButtonActive(preset.id);
  syncAtmosphere();
}

function setDebugMode(modeName) {
  const map = {
    final: 0,
    'no-post': 0,
    masks: 1,
    depth: 2,
    normals: 3,
    nodata: 4
  };
  noPostOverride = modeName === 'no-post';
  currentDebugMode = map[modeName] ?? 0;
  sharedUniforms.uDebugMode.value = currentDebugMode;
  const sel = $('debugView');
  if (sel && sel.value !== modeName) sel.value = modeName;
  ensureRenderTargets();
  updateStatusBanner();
  dirty = true;
}

function resize() {
  const r = host.getBoundingClientRect();
  drawWidth = Math.max(1, r.width);
  drawHeight = Math.max(1, r.height);
  pixelRatio = budget(drawWidth, drawHeight, devicePixelRatio, currentQuality);

  if (backend === 'webgl2' && renderer) {
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(drawWidth, drawHeight, false);
    applyCameraFov(director ? director.baseFov : 38);
    ensureRenderTargets();
  } else if (backend === 'canvas2d-fallback' && fallbackCanvas) {
    fallbackCanvas.width = Math.max(1, Math.round(drawWidth * Math.min(1.5, pixelRatio)));
    fallbackCanvas.height = Math.max(1, Math.round(drawHeight * Math.min(1.5, pixelRatio)));
  }
  dirty = true;
}

function renderWebGLFrame() {
  const profile = getQualityProfile(currentQuality);

  // Tether sky dome to camera so infinite sky has zero parallax.
  skyMesh.position.copy(camera.position);

  const nominalSurfaceRel = living.active && living.renderSnapshot ? living.renderSnapshot.nominalSurfaceRel : (sim.sea.level - DATUM);
  const waterPlaneY = (nominalSurfaceRel + WATER_DISPLAY_OFFSET) * currentExaggeration;
  const useReflection = Boolean(reflectionRT && viewWet && currentDebugMode === 0 && camera.position.y > waterPlaneY + 2);
  const usePost = Boolean(postRT && profile.postProcessing && !noPostOverride && currentDebugMode === 0);

  // 1. Optional planar reflection pass on Ultra/Cinematic (same scene tree, zero duplication).
  if (useReflection) {
    reflectionCamera.fov = camera.fov;
    reflectionCamera.aspect = camera.aspect;
    reflectionCamera.near = camera.near;
    reflectionCamera.far = camera.far;
    reflectionCamera.updateProjectionMatrix();

    reflectionCamera.position.set(
      camera.position.x,
      2 * waterPlaneY - camera.position.y,
      camera.position.z
    );
    tmpVec.set(
      controls.target.x,
      2 * waterPlaneY - controls.target.y,
      controls.target.z
    );
    reflectionCamera.up.set(0, 1, 0);
    reflectionCamera.lookAt(tmpVec);
    reflectionCamera.updateMatrixWorld(true);

    tmpMat.multiplyMatrices(reflectionCamera.projectionMatrix, reflectionCamera.matrixWorldInverse);
    sharedUniforms.uReflectionMatrix.value.copy(tmpMat);
    sharedUniforms.uReflectionClipY.value = waterPlaneY - 0.35;
    sharedUniforms.uApplyToneMap.value = 0.0;

    const prevWaterVis = water.visible;
    const prevCurtainVis = waterCurtain.visible;
    const prevArrowsVis = livingArrows ? livingArrows.visible : false;
    skyMesh.visible = false;
    water.visible = false;
    waterCurtain.visible = false;
    if (livingArrows) livingArrows.visible = false;

    renderer.setRenderTarget(reflectionRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, reflectionCamera);

    skyMesh.visible = true;
    water.visible = prevWaterVis;
    waterCurtain.visible = prevCurtainVis;
    if (livingArrows) livingArrows.visible = prevArrowsVis;
    sharedUniforms.uReflectionClipY.value = -99999.0;
    sharedUniforms.uReflectionMap.value = reflectionRT.texture;
    sharedUniforms.uHasReflection.value = 1.0;
  } else {
    sharedUniforms.uHasReflection.value = 0.0;
    sharedUniforms.uReflectionMap.value = null;
  }

  // 2. Main scene pass (either directly to screen or into HDR post target on Cinematic).
  if (usePost) {
    sharedUniforms.uApplyToneMap.value = 0.0;
    renderer.setRenderTarget(postRT);
    renderer.setClearColor(0x0c1b20, 1);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);

    // 3. Single-pass lightweight HDR highlight bloom, vignette & single-owner ACES tone map.
    postMat.uniforms.uSceneTex.value = postRT.texture;
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCamera);
  } else {
    sharedUniforms.uApplyToneMap.value = 1.0;
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x0c1b20, 1);
    renderer.render(scene, camera);
  }
}

function renderFallbackFrame() {
  if (!fallbackCanvas) return;
  const ctx = fallbackCanvas.getContext('2d');
  if (!ctx) return;
  renderFallback2D(ctx, fallbackCanvas.width, fallbackCanvas.height, grid, sim, {
    viewWet,
    sunElevation: currentSunElevation,
    sunAzimuth: currentSunAzimuth,
    clarity: currentClarity,
    exaggeration: currentExaggeration,
    yaw: fallbackYaw,
    snapshot: living.active ? living.renderSnapshot : null,
    showArrows: living.arrows
  });
}

function renderNow() {
  const t0 = performance.now();
  if (waterDirty) refreshWater();
  if (backend === 'webgl2') {
    renderWebGLFrame();
  } else if (backend === 'canvas2d-fallback') {
    renderFallbackFrame();
  }
  const elapsedMs = performance.now() - t0;
  frameTimesMs.push(elapsedMs);
  if (frameTimesMs.length > MAX_TIMING_SAMPLES) frameTimesMs.shift();
  dirty = false;
  document.body.dataset.frames = String(++frameCount);
}

function frame(now) {
  if (disposed) return;
  raf = requestAnimationFrame(frame);
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  if (document.hidden) return;

  if (!living.active && running && sim) {
    sim.setTarget(Number($('target').value), 'lake');
    if (sim.step(Math.min(dt * Number($('playback').value), 30), Number($('rate').value)) > 0) {
      waterDirty = true;
    }
  }

  // Opt-in Living water mode: deterministic fixed 1 s solver quanta run independently
  // of adaptive CFL substeps, quality tier and bounded snapshot render cadence.
  if (living.active && living.stepper) {
    if (living.running) {
      const deltaSim = Math.max(0, dt) * living.playback;
      if (deltaSim > 0) {
        try {
          const res = living.stepper.advance(deltaSim);
          if (res.quanta > 0) updateLivingReadout();
        } catch (err) {
          living.running = false;
          living.error = err.message || String(err);
          updateLivingRunButton();
          updateLivingReadout();
          status('Living water stopping condition: ' + living.error, 'error');
        }
      }
    }
    if (living.stepper && living.stepper.elapsed > living.lastSnapshotElapsed + 1e-9 &&
        (now - living.lastSnapshotWall >= living.cadenceMs || living.lastSnapshotElapsed < 0)) {
      captureLivingSnapshot();
      living.lastSnapshotWall = now;
    }
  }

  // Camera director runs a single interpolation stage without stacking OrbitControls smoothing.
  if (backend === 'webgl2' && director && director.isAnimating()) {
    const pose = director.step(dt);
    if (pose) {
      applyDirectorPose(pose);
      if (pose.done) {
        const flyBtn = $('flyover');
        if (flyBtn) flyBtn.setAttribute('aria-pressed', 'false');
      }
    }
  } else if (backend === 'webgl2' && controls) {
    controls.update();
  }

  if (!reducedMotion && !freezeTime && viewWet) {
    visualTime += dt;
    sharedUniforms.uTime.value = visualTime;
    dirty = true;
  }

  const profile = getQualityProfile(currentQuality);
  const minInterval = 1000 / profile.targetFps;
  if (now - lastDraw < minInterval - 1 || (!dirty && !waterDirty)) return;

  try {
    renderNow();
    lastDraw = now;
  } catch (e) {
    if (backend === 'webgl2') {
      startFallback2D(e?.message || 'render error');
      renderNow();
    } else {
      failHard(e);
    }
  }
}

function toggleRun(on) {
  running = Boolean(on);
  $('run').textContent = running ? 'Pause' : 'Run';
  $('run').setAttribute('aria-pressed', String(running));
}

function setTargetLabel() {
  $('targetValue').textContent = Number($('target').value).toFixed(1) + ' m';
}

function resetDatum() {
  toggleRun(false);
  $('target').value = String(DATUM);
  setTargetLabel();
  sim.reset(DATUM, 'lake');
  waterDirty = true;
  dirty = true;
}

function capturePng() {
  if (!grid || !sim) return null;
  renderNow();
  const srcCanvas = backend === 'webgl2' ? canvas : fallbackCanvas;
  if (!srcCanvas) return null;
  const dataUrl = srcCanvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.download = `hiveterra-shoreline-${director?.activePreset || 'view'}-${currentQuality}.png`;
  link.href = dataUrl;
  link.click();
  return dataUrl;
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      if (host.requestFullscreen) await host.requestFullscreen();
    } else if (document.exitFullscreen) {
      await document.exitFullscreen();
    }
  } catch (_) {
    // Fullscreen can be declined by browser policy; fail silently without crashing scene.
  }
}

function syncFullscreenButton() {
  const btn = $('fullscreen');
  if (!btn) return;
  const active = document.fullscreenElement === host;
  btn.textContent = active ? 'Exit fullscreen' : 'Fullscreen';
  btn.setAttribute('aria-pressed', String(active));
  resize();
}

function getCameraSnapshot() {
  if (!camera || !controls) return null;
  return {
    pos: [camera.position.x, camera.position.y, camera.position.z],
    target: [controls.target.x, controls.target.y, controls.target.z],
    fov: director ? director.baseFov : camera.fov
  };
}

function triggerPreset(name, immediate = false) {
  if (backend === 'canvas2d-fallback') {
    const yawMap = { overview: 0.65, coastal: 0.28, bluff: 1.05, offshore: -0.42, topdown: 0.0 };
    fallbackYaw = yawMap[name] ?? 0.65;
    setPresetButtonActive(name);
    dirty = true;
    return;
  }
  if (!director || !camera || !controls) return;
  const snap = getCameraSnapshot();
  const pose = director.goToPreset(name, snap.pos, snap.target, snap.fov, immediate);
  setPresetButtonActive(director.activePreset);
  const flyBtn = $('flyover');
  if (flyBtn) flyBtn.setAttribute('aria-pressed', 'false');
  if (pose) applyDirectorPose(pose);
  dirty = true;
}

function triggerFlyover() {
  if (backend === 'canvas2d-fallback') {
    fallbackYaw = 0.30;
    dirty = true;
    return;
  }
  if (!director || !camera || !controls) return;
  const snap = getCameraSnapshot();
  const pose = director.startFlyover(snap.pos, snap.target, snap.fov);
  const flyBtn = $('flyover');
  if (flyBtn) flyBtn.setAttribute('aria-pressed', String(!pose));
  setPresetButtonActive('coastal');
  if (pose) applyDirectorPose(pose);
  dirty = true;
}

function hasLivingVelocity(snapshot) {
  if (!snapshot) return false;
  const st = snapshot.states;
  for (let i = 0; i < st.activeMask.length; i++) {
    if (st.activeMask[i] === 1 && st.wetMask[i] === 1 && Math.hypot(st.velocityEastU[i], st.velocityNorthV[i]) > 1e-7) return true;
  }
  return false;
}

function livingSnapshotSummary() {
  const snap = living.renderSnapshot;
  return snap ? {
    format: snap.format,
    elapsedSimSeconds: snap.elapsedSimSeconds,
    boundary: snap.boundary,
    ledger: snap.ledger,
    diagnostics: snap.diagnostics,
    flags: snap.flags,
    counts: snap.counts,
    source: snap.source,
    vertical: snap.vertical,
    nominalSurfaceRel: snap.nominalSurfaceRel
  } : null;
}

function withLivingControls(mutator) {
  const prev = livingControlValues();
  mutator(prev);
  syncLivingOutputs();
  if (!living.ready || !living.active) return { ok: true, backgroundOnly: true };
  const rebuilt = rebuildLivingStepper();
  if (!rebuilt.ok) {
    if ($('livingScenario')) $('livingScenario').value = prev.scenario;
    if ($('livingBoundary')) $('livingBoundary').value = prev.boundaryMode;
    if ($('livingTarget')) $('livingTarget').value = String(prev.target);
    if ($('livingRate')) $('livingRate').value = String(prev.rate);
    syncLivingOutputs();
    return rebuilt;
  }
  living.running = false;
  updateLivingRunButton();
  refreshWater();
  renderNow();
  return { ok: true };
}

function setLivingScenarioControl(name) {
  if (LIVING_SCENARIOS[name] === undefined) return { ok: false, error: 'Unknown living scenario' };
  return withLivingControls(() => {
    if ($('livingScenario')) $('livingScenario').value = name;
    const preset = LIVING_SCENARIOS[name];
    if (preset) {
      if ($('livingTarget')) $('livingTarget').value = String(preset.target);
      if ($('livingRate')) $('livingRate').value = String(preset.rate);
    }
  });
}

function setLivingTargetControl(level) {
  const v = Number(level);
  if (!Number.isFinite(v) || v < 175.5 || v > 176.5) return { ok: false, error: 'Living target must be within [175.5, 176.5] m IGLD85' };
  return withLivingControls(() => {
    if ($('livingTarget')) $('livingTarget').value = String(v);
    if ($('livingScenario')) $('livingScenario').value = 'custom';
  });
}

function setLivingRateControl(rate) {
  const v = Number(rate);
  if (!Number.isFinite(v) || v < 0 || v > 2) return { ok: false, error: 'Living rate must be within [0, 2] m/sim h' };
  return withLivingControls(() => {
    if ($('livingRate')) $('livingRate').value = String(v);
    if ($('livingScenario')) $('livingScenario').value = 'custom';
  });
}

function setLivingBoundaryControl(mode) {
  if (mode !== 'reservoir' && mode !== 'closed') return { ok: false, error: 'Living boundary mode must be reservoir or closed' };
  return withLivingControls(() => {
    if ($('livingBoundary')) $('livingBoundary').value = mode;
  });
}

function setLivingPlaybackControl(value) {
  const v = Number(value);
  if (!Number.isFinite(v) || v < 1 || v > 3600) return { ok: false, error: 'Living playback must be within [1, 3600]' };
  living.playback = v;
  const sel = $('livingPlayback');
  if (sel && Array.from(sel.options).some(o => Number(o.value) === v)) sel.value = String(v);
  updateLivingReadout();
  return { ok: true, playback: v };
}

function setLivingCadenceControl(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 50 || v > 1000) return { ok: false, error: 'Living snapshot cadence must be within [50, 1000] ms' };
  living.cadenceMs = Math.round(v);
  const sel = $('livingCadence');
  if (sel && Array.from(sel.options).some(o => Number(o.value) === living.cadenceMs)) sel.value = String(living.cadenceMs);
  updateLivingReadout();
  return { ok: true, cadenceMs: living.cadenceMs };
}

function setLivingRunControl(on) {
  if (!living.active || !living.ready || !living.stepper) return false;
  living.running = Boolean(on);
  living.lastSnapshotWall = performance.now() - living.cadenceMs;
  updateLivingRunButton();
  updateLivingReadout();
  return living.running;
}

function stepLivingControl(seconds) {
  if (!living.active || !living.ready || !living.stepper) return { ok: false, error: 'Living water mode is not active' };
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec < 0) return { ok: false, error: 'Living step seconds must be finite and nonnegative' };
  living.running = false;
  updateLivingRunButton();
  try {
    const res = Number.isInteger(sec) ? living.stepper.stepExact(sec) : living.stepper.advance(sec);
    captureLivingSnapshot(true);
    refreshWater();
    renderNow();
    updateLivingRunButton();
    return { ok: true, result: res, state: livingSnapshotSummary() };
  } catch (err) {
    living.error = err.message || String(err);
    updateLivingReadout();
    status('Living step rejected: ' + living.error, 'error');
    renderNow();
    return { ok: false, error: living.error };
  }
}

function resetLivingControl() {
  if (!living.active || !living.ready || !living.stepper) return { ok: false, error: 'Living water mode is not active' };
  living.running = false;
  living.stepper.reset();
  living.token = living.gate.begin();
  living.snapshotCount = 0;
  living.lastSnapshotElapsed = -Infinity;
  living.lastReject = null;
  living.error = null;
  living.lastSnapshotWall = performance.now();
  captureLivingSnapshot(true);
  refreshWater();
  renderNow();
  updateLivingRunButton();
  return { ok: true, state: livingSnapshotSummary() };
}

function setLivingArrowsControl(on) {
  living.arrows = Boolean(on);
  if ($('livingArrows')) $('livingArrows').checked = living.arrows;
  updateLivingArrows(living.renderSnapshot);
  updateLivingReadout();
  dirty = true;
  renderNow();
  return { ok: true, arrows: living.arrows };
}

function setLivingFlowControl(on) {
  living.flowEffects = Boolean(on);
  if ($('livingFlow')) $('livingFlow').checked = living.flowEffects;
  sharedUniforms.uLivingFlow.value = living.flowEffects ? 1.0 : 0.0;
  updateLivingReadout();
  dirty = true;
  renderNow();
  return { ok: true, flowEffects: living.flowEffects };
}

function exposeDiagnosticsApi() {
  window.__HIVETERRA_LANDSCAPE__ = {
    getState() {
      const info = renderer ? renderer.info : null;
      const avgCpuMs = frameTimesMs.length
        ? frameTimesMs.reduce((a, b) => a + b, 0) / frameTimesMs.length
        : 0;
      const sorted = frameTimesMs.slice().sort((a, b) => a - b);
      const p95CpuMs = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
      return {
        backend,
        quality: currentQuality,
        profile: getQualityProfile(currentQuality),
        lighting: currentLighting,
        sunElevation: currentSunElevation,
        clarity: currentClarity,
        exaggeration: currentExaggeration,
        viewWet,
        reducedMotion,
        debugMode: currentDebugMode,
        noPostOverride,
        preset: director?.activePreset || 'overview',
        pixelRatio,
        viewport: { width: Math.round(drawWidth), height: Math.round(drawHeight) },
        backing: {
          width: backend === 'webgl2' ? canvas.width : (fallbackCanvas?.width || 0),
          height: backend === 'webgl2' ? canvas.height : (fallbackCanvas?.height || 0)
        },
        renderTargets: {
          reflection: reflectionRT ? { width: reflectionRT.width, height: reflectionRT.height } : null,
          post: postRT ? { width: postRT.width, height: postRT.height } : null
        },
        renderInfo: info ? {
          calls: info.render.calls,
          triangles: info.render.triangles,
          geometries: info.memory.geometries,
          textures: info.memory.textures
        } : null,
        timing: {
          samples: frameTimesMs.length,
          avgCpuMs: Number(avgCpuMs.toFixed(2)),
          p95CpuMs: Number(p95CpuMs.toFixed(2))
        },
        ledger: grid && sim ? ledgerSnapshot(grid, sim) : null,
        living: {
          available: living.available,
          active: living.active,
          loading: living.loading,
          ready: living.ready,
          error: living.error,
          mode: living.active ? 'living' : 'stable',
          scenario: living.scenario,
          boundaryMode: living.boundaryMode,
          targetLevelIgld85: living.target,
          riseRateMHour: living.rate,
          playback: living.playback,
          cadenceMs: living.cadenceMs,
          quantumSeconds: LIVING_QUANTUM_SECONDS,
          running: living.running,
          arrows: living.arrows,
          flowEffects: living.flowEffects,
          solverElapsed: living.stepper ? living.stepper.elapsed : 0,
          quantaExecuted: living.stepper ? living.stepper.quantaExecuted : 0,
          snapshotElapsed: living.renderSnapshot ? living.renderSnapshot.elapsedSimSeconds : null,
          snapshotCount: living.snapshotCount,
          lastReject: living.lastReject,
          wetCells: living.renderSnapshot ? living.renderSnapshot.counts.wetCells : null,
          snapshot: livingSnapshotSummary(),
          waterGeometryVertices: wet ? wet.count : 0,
          wetMaskTexture: Boolean(wetMaskTex),
          arrowsVisible: Boolean(
            living.active && living.arrows && viewWet && living.renderSnapshot &&
            ((backend === 'webgl2' && livingArrows && livingArrows.visible) ||
             (backend === 'canvas2d-fallback' && hasLivingVelocity(living.renderSnapshot)))
          ),
          waterModeLabel: living.active ? 'Living water — validated snapshot hydrodynamic mode' : 'Stable conservative redistribution (default)'
        },
        handoff: handoffState,
        frames: frameCount
      };
    },
    setQuality(tier) { setQuality(tier); renderNow(); },
    setLighting(name) { setLightingPreset(name); renderNow(); },
    setPreset(name, immediate = true) { triggerPreset(name, immediate); renderNow(); },
    startFlyover() { triggerFlyover(); },
    setDebug(mode) { setDebugMode(mode); renderNow(); },
    setClarity(val) { setClarity(val); renderNow(); },
    setWaterLevel(level) {
      toggleRun(false);
      $('target').value = String(level);
      setTargetLabel();
      sim.reset(Number(level), 'lake');
      waterDirty = true;
      renderNow();
    },
    setViewWet(on) {
      viewWet = Boolean(on);
      sharedUniforms.uViewWet.value = viewWet ? 1 : 0;
      if (water) water.visible = viewWet;
      if (waterCurtain) waterCurtain.visible = viewWet;
      updateLivingArrows(living.renderSnapshot);
      ensureRenderTargets();
      renderNow();
    },
    setVisualTime(t) {
      freezeTime = true;
      visualTime = Number(t) || 0;
      sharedUniforms.uTime.value = visualTime;
      renderNow();
    },
    setWaterMode(mode) { return setWaterMode(mode); },
    setLivingScenario(name) { return setLivingScenarioControl(name); },
    setLivingTarget(level) { return setLivingTargetControl(level); },
    setLivingRate(rate) { return setLivingRateControl(rate); },
    setLivingBoundary(mode) { return setLivingBoundaryControl(mode); },
    setLivingPlayback(value) { return setLivingPlaybackControl(value); },
    setLivingCadence(ms) { return setLivingCadenceControl(ms); },
    setLivingRun(on) { return setLivingRunControl(on); },
    stepLiving(seconds) { return stepLivingControl(seconds); },
    resetLiving() { return resetLivingControl(); },
    setLivingArrows(on) { return setLivingArrowsControl(on); },
    setLivingFlow(on) { return setLivingFlowControl(on); },
    getLivingSnapshot() { return living.renderSnapshot; },
    forceFallback(reason = 'requested') {
      startFallback2D(reason);
      renderNow();
    },
    renderFrame() { renderNow(); }
  };
}

async function load() {
  // Choose initial quality tier (URL override -> mobile pocket -> desktop balanced).
  const requestedQuality = params.get('quality');
  currentQuality = (requestedQuality && QUALITY_TIERS[requestedQuality])
    ? requestedQuality
    : (matchMedia('(max-width: 720px)').matches ? 'pocket' : 'balanced');
  sharedUniforms.uQualityLevel.value = getQualityProfile(currentQuality).shaderLevel;
  if ($('quality')) $('quality').value = currentQuality;
  document.body.dataset.quality = currentQuality;

  if (params.has('time')) {
    visualTime = Number(params.get('time')) || 0;
    sharedUniforms.uTime.value = visualTime;
  }

  // Opt-in Living water query controls (stable mode remains default).
  {
    const qScenario = params.get('livingScenario');
    if (qScenario && LIVING_SCENARIOS[qScenario] !== undefined) {
      if ($('livingScenario')) $('livingScenario').value = qScenario;
      const preset = LIVING_SCENARIOS[qScenario];
      if (preset) {
        if ($('livingTarget')) $('livingTarget').value = String(preset.target);
        if ($('livingRate')) $('livingRate').value = String(preset.rate);
      }
    }
    const qTarget = params.get('livingTarget');
    if (qTarget !== null && Number.isFinite(Number(qTarget)) && Number(qTarget) >= 175.5 && Number(qTarget) <= 176.5) {
      if ($('livingTarget')) $('livingTarget').value = String(Number(qTarget));
      if ($('livingScenario') && !qScenario) $('livingScenario').value = 'custom';
    }
    const qRate = params.get('livingRate');
    if (qRate !== null && Number.isFinite(Number(qRate)) && Number(qRate) >= 0 && Number(qRate) <= 2) {
      if ($('livingRate')) $('livingRate').value = String(Number(qRate));
      if ($('livingScenario') && !qScenario) $('livingScenario').value = 'custom';
    }
    const qBoundary = params.get('livingBoundary');
    if ((qBoundary === 'reservoir' || qBoundary === 'closed') && $('livingBoundary')) $('livingBoundary').value = qBoundary;
    const qPlayback = params.get('livingPlayback');
    if (qPlayback && $('livingPlayback') && Array.from($('livingPlayback').options).some(o => o.value === qPlayback)) $('livingPlayback').value = qPlayback;
    const qCadence = params.get('livingCadence');
    if (qCadence && $('livingCadence') && Array.from($('livingCadence').options).some(o => o.value === qCadence)) $('livingCadence').value = qCadence;
    if (params.get('livingArrows') === '0' && $('livingArrows')) $('livingArrows').checked = false;
    if (params.get('livingFlow') === '0' && $('livingFlow')) $('livingFlow').checked = false;
    syncLivingOutputs();
  }

  const r = await fetch('../data/lake-michigan-illinois-beach.json');
  if (!r.ok) throw new Error('Measured terrain file unavailable: ' + r.status);
  grid = HiveTerraTerrain.parse(await r.json(), 'Illinois Beach', HiveTerraSolver);
  sim = HiveTerraSolver.createSimulation(grid.solverInput, {
    cellSize: grid.cellSize,
    mode: 'lake',
    targetLevel: DATUM,
    minDepth: 1e-4,
    maxDepth: 400,
    maxDt: 10,
    maxSubsteps: 20,
    exchange: 0.05,
    buildup: 0.05
  });
  sim.reset(DATUM, 'lake');

  const requestedLighting = params.get('lighting');
  if (requestedLighting && LIGHTING_PRESETS[requestedLighting]) {
    setLightingPreset(requestedLighting);
  } else {
    setLightingPreset('golden');
  }

  if (params.get('fallback') === '2d') {
    startFallback2D('preview mode');
  } else {
    try {
      initWebGL();
    } catch (err) {
      startFallback2D(err?.message || 'WebGL2 unavailable');
    }
  }

  const requestedDebug = params.get('debug');
  if (requestedDebug) setDebugMode(requestedDebug);

  refreshWater();
  const loadingEl = $('loading');
  if (loadingEl) loadingEl.hidden = true;
  if ($('source')) $('source').href = grid.provenance.metadataURL;
  if ($('returnGlobe')) $('returnGlobe').href = handoffState.returnUrl;
  if ($('navAtlas') && handoffState.from === 'globe') $('navAtlas').href = handoffState.returnUrl;

  exposeDiagnosticsApi();
  applyLivingModeUI(false);
  renderNow();
  raf = requestAnimationFrame(frame);

  if (params.get('living') === '1' || params.get('waterMode') === 'living') {
    await setWaterMode('living');
  }
}

// Wire controls cleanly.
$('run').onclick = () => { if (sim) toggleRun(!running); };
$('reset').onclick = () => { if (sim) resetDatum(); };
$('initialize').onclick = () => {
  if (!sim) return;
  toggleRun(false);
  sim.reset(Number($('target').value), 'lake');
  waterDirty = true;
  dirty = true;
};
$('target').oninput = setTargetLabel;
$('rate').oninput = () => { $('rateValue').textContent = Number($('rate').value).toFixed(1); };
$('playback').oninput = () => { $('playbackValue').textContent = Number($('playback').value).toLocaleString() + '×'; };
$('exaggeration').onchange = () => setScale($('exaggeration').value);
$('clarity').oninput = () => setClarity($('clarity').value);
$('sun').oninput = () => {
  currentSunElevation = Number($('sun').value);
  const sunOut = $('sunValue');
  if (sunOut) sunOut.textContent = Math.round(THREE.MathUtils.radToDeg(currentSunElevation)) + '°';
  setLightingButtonActive('');
  syncAtmosphere();
};
$('quality').onchange = () => setQuality($('quality').value);
if ($('debugView')) {
  $('debugView').onchange = () => setDebugMode($('debugView').value);
}
if ($('waterMode')) {
  $('waterMode').onchange = () => { setWaterMode($('waterMode').value); };
}
if ($('livingScenario')) {
  $('livingScenario').onchange = () => { setLivingScenarioControl($('livingScenario').value); };
}
if ($('livingTarget')) {
  $('livingTarget').oninput = () => { syncLivingOutputs(); if ($('livingScenario')) $('livingScenario').value = 'custom'; };
  $('livingTarget').onchange = () => { setLivingTargetControl($('livingTarget').value); };
}
if ($('livingRate')) {
  $('livingRate').oninput = () => { syncLivingOutputs(); if ($('livingScenario')) $('livingScenario').value = 'custom'; };
  $('livingRate').onchange = () => { setLivingRateControl($('livingRate').value); };
}
if ($('livingBoundary')) $('livingBoundary').onchange = () => { setLivingBoundaryControl($('livingBoundary').value); };
if ($('livingPlayback')) $('livingPlayback').onchange = () => {
  living.playback = Math.max(1, Math.min(3600, Number($('livingPlayback').value) || 300));
  updateLivingReadout();
};
if ($('livingCadence')) $('livingCadence').onchange = () => {
  const v = Number($('livingCadence').value);
  if (Number.isFinite(v) && v >= 50 && v <= 1000) { living.cadenceMs = v; updateLivingReadout(); }
};
if ($('livingRun')) $('livingRun').onclick = () => { setLivingRunControl(!living.running); };
if ($('livingStep')) $('livingStep').onclick = () => { stepLivingControl(60); };
if ($('livingReset')) $('livingReset').onclick = () => { resetLivingControl(); };
if ($('livingArrows')) $('livingArrows').onchange = () => { setLivingArrowsControl($('livingArrows').checked); };
if ($('livingFlow')) $('livingFlow').onchange = () => { setLivingFlowControl($('livingFlow').checked); };

document.querySelectorAll('[data-preset]').forEach(btn => {
  btn.addEventListener('click', () => triggerPreset(btn.dataset.preset, false));
});
document.querySelectorAll('[data-lighting]').forEach(btn => {
  btn.addEventListener('click', () => setLightingPreset(btn.dataset.lighting));
});

$('flyover').onclick = triggerFlyover;
$('bathymetry').onclick = () => {
  viewWet = !viewWet;
  sharedUniforms.uViewWet.value = viewWet ? 1 : 0;
  if (water) water.visible = viewWet;
  if (waterCurtain) waterCurtain.visible = viewWet;
  updateLivingArrows(living.renderSnapshot);
  $('bathymetry').textContent = viewWet ? 'Reveal lakebed' : 'Restore water';
  $('bathymetry').setAttribute('aria-pressed', String(!viewWet));
  ensureRenderTargets();
  dirty = true;
};
$('fullscreen').onclick = toggleFullscreen;
$('capture').onclick = capturePng;

// Fallback canvas drag-to-orbit support (mouse & touch).
if (fallbackCanvas) {
  fallbackCanvas.addEventListener('pointerdown', e => {
    fallbackDrag = { x: e.clientX, yaw: fallbackYaw };
    fallbackCanvas.setPointerCapture?.(e.pointerId);
  });
  fallbackCanvas.addEventListener('pointermove', e => {
    if (!fallbackDrag) return;
    fallbackYaw = fallbackDrag.yaw + (e.clientX - fallbackDrag.x) * 0.008;
    dirty = true;
  });
  const endDrag = () => { fallbackDrag = null; };
  fallbackCanvas.addEventListener('pointerup', endDrag);
  fallbackCanvas.addEventListener('pointercancel', endDrag);
}

// Keyboard shortcuts (F = fullscreen, 1-5 = camera presets) when not focused inside inputs.
window.addEventListener('keydown', e => {
  if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.key === 'f' || e.key === 'F') {
    toggleFullscreen();
  } else if (e.key === '1') triggerPreset('overview');
  else if (e.key === '2') triggerPreset('coastal');
  else if (e.key === '3') triggerPreset('bluff');
  else if (e.key === '4') triggerPreset('offshore');
  else if (e.key === '5') triggerPreset('topdown');
});

reduceQuery.addEventListener?.('change', e => {
  reducedMotion = e.matches;
  if (director) director.setReducedMotion(reducedMotion);
  if (controls) controls.enableDamping = !reducedMotion;
  updateStatusBanner();
});

document.addEventListener('fullscreenchange', syncFullscreenButton);
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  startFallback2D('graphics context lost');
});
new ResizeObserver(() => resize()).observe(host);
window.addEventListener('pagehide', dispose, { once: true });

load().catch(failHard);
