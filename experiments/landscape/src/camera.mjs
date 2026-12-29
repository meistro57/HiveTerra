// Authored camera presets, scale-derived framing, smooth orbit-to-coastal flyover,
// single-stage transitions, and reduced-motion snapping.

export function createCameraPresets(grid) {
  const spanX = grid.cols * grid.cellSize;
  const spanZ = grid.rows * grid.cellSize;
  const diag = Math.hypot(spanX, spanZ);

  return {
    overview: {
      id: 'overview',
      label: 'Orbit overview',
      position: [spanX * 0.82, diag * 0.40, spanZ * 1.05],
      target: [0, -14, 0],
      fov: 38
    },
    coastal: {
      id: 'coastal',
      label: 'Coastal sweep',
      position: [spanX * 0.24, 78, spanZ * 0.32],
      target: [-spanX * 0.13, 4, -spanZ * 0.18],
      fov: 42
    },
    bluff: {
      id: 'bluff',
      label: 'Bluff & gaps',
      position: [spanX * 0.13, 96, -spanZ * 0.04],
      target: [-spanX * 0.09, -4, -spanZ * 0.18],
      fov: 38
    },
    offshore: {
      id: 'offshore',
      label: 'Offshore look-in',
      position: [spanX * 0.60, 152, -spanZ * 0.38],
      target: [-spanX * 0.14, 4, spanZ * 0.06],
      fov: 40
    },
    topdown: {
      id: 'topdown',
      label: 'Plan survey',
      position: [0, diag * 1.08, spanZ * 0.14],
      target: [0, -8, 0],
      fov: 36
    }
  };
}

/**
 * Authored multi-stage orbit-to-coastal flyover keyframes.
 * Moves smoothly from elevated offshore orbit -> sweeping coastal descent ->
 * low shoreline approach overlooking Illinois Beach bluffs and water edge.
 */
export function createFlyoverKeyframes(grid) {
  const spanX = grid.cols * grid.cellSize;
  const spanZ = grid.rows * grid.cellSize;
  const diag = Math.hypot(spanX, spanZ);

  return [
    { t: 0.00, pos: [spanX * 0.86, diag * 0.44, spanZ * 1.12], target: [0, -18, 0], fov: 38 },
    { t: 0.34, pos: [spanX * 0.72, diag * 0.25, spanZ * 0.36], target: [-spanX * 0.06, -4, -spanZ * 0.06], fov: 40 },
    { t: 0.68, pos: [spanX * 0.38, 126, -spanZ * 0.26], target: [-spanX * 0.14, 2, -spanZ * 0.10], fov: 41 },
    { t: 1.00, pos: [spanX * 0.24, 78, spanZ * 0.32], target: [-spanX * 0.13, 4, -spanZ * 0.18], fov: 42 }
  ];
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

function samplePath(keyframes, u) {
  const clamped = Math.max(0, Math.min(1, u));
  const last = keyframes.length - 1;
  let seg = 0;
  for (let i = 0; i < last; i++) {
    if (clamped >= keyframes[i].t && clamped <= keyframes[i + 1].t) {
      seg = i;
      break;
    }
  }
  const k0 = keyframes[Math.max(0, seg - 1)];
  const k1 = keyframes[seg];
  const k2 = keyframes[Math.min(last, seg + 1)];
  const k3 = keyframes[Math.min(last, seg + 2)];
  const span = Math.max(1e-5, k2.t - k1.t);
  const localT = Math.max(0, Math.min(1, (clamped - k1.t) / span));

  const pos = [0, 1, 2].map(i => catmullRom(k0.pos[i], k1.pos[i], k2.pos[i], k3.pos[i], localT));
  const target = [0, 1, 2].map(i => catmullRom(k0.target[i], k1.target[i], k2.target[i], k3.target[i], localT));
  const fov = lerp(k1.fov, k2.fov, localT);
  return { pos, target, fov };
}

/**
 * Single-stage camera director: handles explicit preset transitions and the
 * orbit-to-coastal flyover tour without stacking follow smoothers.
 * Immediately cancels on user input and snaps instantly under reduced motion.
 */
export class CameraDirector {
  constructor(grid, reducedMotion = false) {
    this.presets = createCameraPresets(grid);
    this.flyoverKeys = createFlyoverKeyframes(grid);
    this.reducedMotion = Boolean(reducedMotion);
    this.activePreset = 'overview';
    this.mode = 'orbit'; // 'orbit' | 'transition' | 'flyover'
    this.elapsed = 0;
    this.duration = 1.25;
    this.startPos = [0, 0, 0];
    this.startTarget = [0, 0, 0];
    this.startFov = 38;
    this.endPos = [0, 0, 0];
    this.endTarget = [0, 0, 0];
    this.endFov = 38;
    this.baseFov = 38;
  }

  setReducedMotion(reduced) {
    this.reducedMotion = Boolean(reduced);
  }

  getPreset(name) {
    return this.presets[name] || this.presets.overview;
  }

  cancel() {
    this.mode = 'orbit';
  }

  isAnimating() {
    return this.mode === 'transition' || this.mode === 'flyover';
  }

  goToPreset(name, currentPos, currentTarget, currentFov, immediate = false) {
    const preset = this.getPreset(name);
    this.activePreset = preset.id;
    this.baseFov = preset.fov;

    if (immediate || this.reducedMotion) {
      this.mode = 'orbit';
      return {
        pos: preset.position.slice(),
        target: preset.target.slice(),
        fov: preset.fov,
        done: true
      };
    }

    this.mode = 'transition';
    this.elapsed = 0;
    this.duration = 1.15;
    this.startPos = currentPos.slice();
    this.startTarget = currentTarget.slice();
    this.startFov = currentFov;
    this.endPos = preset.position.slice();
    this.endTarget = preset.target.slice();
    this.endFov = preset.fov;
    return null;
  }

  startFlyover(currentPos, currentTarget, currentFov) {
    this.activePreset = 'coastal';
    if (this.reducedMotion) {
      const end = this.flyoverKeys[this.flyoverKeys.length - 1];
      this.mode = 'orbit';
      this.baseFov = end.fov;
      return { pos: end.pos.slice(), target: end.target.slice(), fov: end.fov, done: true };
    }

    // Start smoothly from the current camera pose into the authored coastal path.
    this.activeFlyoverKeys = [
      { t: 0.0, pos: currentPos.slice(), target: currentTarget.slice(), fov: currentFov },
      ...this.flyoverKeys.slice(1)
    ];
    this.mode = 'flyover';
    this.elapsed = 0;
    this.duration = 7.2;
    return null;
  }

  step(dt) {
    if (!this.isAnimating()) return null;
    this.elapsed += Math.min(0.05, Math.max(0, dt));
    const rawT = Math.min(1, this.elapsed / Math.max(0.001, this.duration));
    const eased = easeInOutCubic(rawT);

    if (this.mode === 'transition') {
      const pos = [0, 1, 2].map(i => lerp(this.startPos[i], this.endPos[i], eased));
      const target = [0, 1, 2].map(i => lerp(this.startTarget[i], this.endTarget[i], eased));
      const fov = lerp(this.startFov, this.endFov, eased);
      if (rawT >= 1) this.mode = 'orbit';
      return { pos, target, fov, done: rawT >= 1 };
    }

    if (this.mode === 'flyover') {
      const sample = samplePath(this.activeFlyoverKeys || this.flyoverKeys, eased);
      this.baseFov = sample.fov;
      if (rawT >= 1) this.mode = 'orbit';
      return { pos: sample.pos, target: sample.target, fov: sample.fov, done: rawT >= 1 };
    }

    return null;
  }
}

/**
 * Clamp interactive camera position so users on touch or desktop never clip
 * beneath the seabed cutaway or lose the diorama into deep space.
 */
export function constrainCamera(pos, target, grid, exaggeration) {
  const halfX = grid.cols * grid.cellSize * 0.55;
  const halfZ = grid.rows * grid.cellSize * 0.55;
  target[0] = Math.max(-halfX, Math.min(halfX, target[0]));
  target[2] = Math.max(-halfZ, Math.min(halfZ, target[2]));
  const minTargetY = (grid.min - 176 - 2) * exaggeration;
  const maxTargetY = (grid.max - 176 + 10) * exaggeration;
  target[1] = Math.max(minTargetY, Math.min(maxTargetY, target[1]));

  const minCamY = (grid.min - 176 + 1.5) * exaggeration + 10;
  if (pos[1] < minCamY) pos[1] = minCamY;
}
