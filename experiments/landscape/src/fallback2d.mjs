// Usable Canvas2D fallback renderer for devices without WebGL2 (or after context loss).
// Renders an elevated isometric/oblique shoreline diorama with honest elevation tint,
// depth-dependent water shading, atmospheric sky backdrop and explicit [85,85,85] no-data cells.

import { DATUM, WET_EPS, depthAt } from './model.mjs';
import { computeAtmosphereState } from './atmosphere.mjs';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function rgbStr(r, g, b, a = 1) {
  const rr = Math.round(clamp(r, 0, 1) * 255);
  const gg = Math.round(clamp(g, 0, 1) * 255);
  const bb = Math.round(clamp(b, 0, 1) * 255);
  return a < 1 ? `rgba(${rr},${gg},${bb},${a.toFixed(3)})` : `rgb(${rr},${gg},${bb})`;
}

export function renderFallback2D(ctx, width, height, grid, sim, opts = {}) {
  const viewWet = opts.viewWet !== false;
  const sunElevation = Number.isFinite(opts.sunElevation) ? opts.sunElevation : 0.22;
  const sunAzimuth = Number.isFinite(opts.sunAzimuth) ? opts.sunAzimuth : -2.15;
  const clarity = Number.isFinite(opts.clarity) ? opts.clarity : 1.0;
  const exaggeration = Number.isFinite(opts.exaggeration) ? opts.exaggeration : 5;
  const yaw = Number.isFinite(opts.yaw) ? opts.yaw : 0.65;
  const snapshot = opts.snapshot || null;
  const snapStates = snapshot ? snapshot.states : null;
  if (snapshot && (!snapStates || snapshot.grid.cols !== grid.cols || snapshot.grid.rows !== grid.rows)) {
    throw new Error('Canvas2D living fallback requires a validated snapshot matching the survey grid');
  }

  const atmo = computeAtmosphereState(sunElevation, sunAzimuth, 0.35);

  // Atmospheric gradient backdrop matching day/night lighting.
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  const toSrgb = c => Math.pow(clamp(c, 0, 1), 1 / 2.2);
  grad.addColorStop(0, rgbStr(toSrgb(atmo.zenith[0]), toSrgb(atmo.zenith[1]), toSrgb(atmo.zenith[2])));
  grad.addColorStop(0.62, rgbStr(toSrgb(atmo.horizon[0]), toSrgb(atmo.horizon[1]), toSrgb(atmo.horizon[2])));
  grad.addColorStop(1, '#0c1c22');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle sun/moon halo in sky.
  const sunX = width * (0.5 + Math.cos(sunAzimuth) * 0.28);
  const sunY = height * clamp(0.46 - Math.sin(sunElevation) * 0.42, 0.08, 0.62);
  const sunRad = Math.min(width, height) * 0.24;
  const sunGrad = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, sunRad);
  const discColor = atmo.dayFactor > 0.15 ? atmo.sunColor : atmo.moonColor;
  sunGrad.addColorStop(0, rgbStr(toSrgb(discColor[0]), toSrgb(discColor[1]), toSrgb(discColor[2]), 0.65));
  sunGrad.addColorStop(1, rgbStr(toSrgb(discColor[0]), toSrgb(discColor[1]), toSrgb(discColor[2]), 0));
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 0, width, height);

  // Isometric projection of the 60x50 measured grid (back-to-front painter's order).
  const cols = grid.cols;
  const rows = grid.rows;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const pitch = 0.56;
  const scale = Math.min(width / (cols * 1.48), height / (rows * 1.38));
  const cx = width * 0.5;
  const cy = height * 0.57;
  const zScale = scale * 0.075 * exaggeration;

  function project(c, r, elevM) {
    const gx = c - cols * 0.5;
    const gz = r - rows * 0.5;
    const rx = gx * cosY - gz * sinY;
    const rz = gx * sinY + gz * cosY;
    return [
      cx + rx * scale,
      cy + rz * scale * pitch - elevM * zScale
    ];
  }

  // Sort cells back-to-front based on rotated depth.
  const order = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const gx = c - cols * 0.5;
      const gz = r - rows * 0.5;
      const rz = gx * sinY + gz * cosY;
      order.push({ c, r, rz });
    }
  }
  order.sort((a, b) => a.rz - b.rz);

  const dayLight = 0.42 + 0.58 * atmo.dayFactor;
  const baseLevel = (grid.min - DATUM) - 2.2;

  let arrowCount = 0;
  const livingLevel = snapshot && Number.isFinite(snapshot.boundary.reservoirLevelIgld85)
    ? snapshot.boundary.reservoirLevelIgld85
    : DATUM;
  for (const item of order) {
    const { c, r } = item;
    const idx = r * cols + c;
    const cellType = grid.cells[idx];
    const rel = cellType !== 0 ? (grid.elevation[idx] - DATUM) : baseLevel;
    let depth;
    let isWet;
    let topY;
    if (snapStates) {
      const snapDepth = snapStates.depthMeters[idx];
      const activeWet = snapStates.activeMask[idx] === 1 && snapStates.wetMask[idx] === 1;
      const reservoirCell = snapStates.reservoirMask[idx] === 1;
      depth = viewWet && (activeWet || reservoirCell) && Number.isFinite(snapDepth) ? snapDepth : 0;
      isWet = depth > 0;
      topY = isWet ? (snapStates.surfaceElevationIgld85[idx] - DATUM) : rel;
    } else {
      depth = viewWet ? depthAt(grid, sim, idx) : 0;
      isWet = viewWet && depth > WET_EPS;
      topY = isWet ? (rel + depth) : rel;
    }

    const p00 = project(c, r, topY);
    const p10 = project(c + 1, r, topY);
    const p11 = project(c + 1, r + 1, topY);
    const p01 = project(c, r + 1, topY);

    let fill;
    if (cellType === 0) {
      // Explicit missing-data marker color [85, 85, 85] — never hide missing coverage.
      fill = 'rgb(85,85,85)';
    } else if (isWet) {
      if (snapStates && snapStates.reservoirMask[idx] === 1) {
        // Prescribed offshore reservoir boundary stays visually distinct in living mode.
        const att = 1 - Math.exp(-depth * clarity * 0.42);
        fill = rgbStr((0.045 * (1 - att) + 0.018 * att) * dayLight, (0.25 * (1 - att) + 0.10 * att) * dayLight, (0.34 * (1 - att) + 0.18 * att) * dayLight);
      } else if (cellType === 2 && depth < 0.05) {
        fill = 'rgb(8,39,61)';
      } else {
        const att = 1 - Math.exp(-depth * clarity * 0.42);
        const wr = (0.14 * (1 - att) + 0.04 * att) * dayLight;
        const wg = (0.54 * (1 - att) + 0.19 * att) * dayLight;
        const wb = (0.50 * (1 - att) + 0.30 * att) * dayLight;
        fill = rgbStr(wr, wg, wb);
      }
    } else {
      // Elevation & moisture-inspired illustrative terrain tint.
      const margin = grid.elevation[idx] - (snapStates ? livingLevel : sim.sea.level);
      let tr, tg, tb;
      if (margin < 0.35) {
        tr = 0.48; tg = 0.43; tb = 0.33; // wet shoreline sand
      } else if (rel < 1.8) {
        tr = 0.72; tg = 0.65; tb = 0.49; // dry beach sand
      } else {
        const u = clamp((rel - 1.8) / 3.8, 0, 1);
        tr = 0.62 * (1 - u) + 0.31 * u;
        tg = 0.58 * (1 - u) + 0.43 * u;
        tb = 0.42 * (1 - u) + 0.25 * u;
      }
      // Subtle hillshade from neighbors.
      const hL = c > 0 && grid.cells[idx - 1] !== 0 ? grid.elevation[idx - 1] : grid.elevation[idx];
      const hR = c < cols - 1 && grid.cells[idx + 1] !== 0 ? grid.elevation[idx + 1] : grid.elevation[idx];
      const shade = clamp(1 + (hL - hR) * 0.12, 0.72, 1.25) * dayLight;
      fill = rgbStr(tr * shade, tg * shade, tb * shade);
    }

    // Draw outer cutaway skirt on front-most edges.
    if (c === cols - 1 || r === rows - 1 || c === 0 || r === 0) {
      const b10 = project(c + 1, r, baseLevel);
      const b11 = project(c + 1, r + 1, baseLevel);
      const b01 = project(c, r + 1, baseLevel);
      ctx.fillStyle = isWet ? 'rgba(20,76,94,0.85)' : 'rgb(88,73,54)';
      ctx.beginPath();
      ctx.moveTo(p01[0], p01[1]);
      ctx.lineTo(p11[0], p11[1]);
      ctx.lineTo(b11[0], b11[1]);
      ctx.lineTo(b01[0], b01[1]);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(p10[0], p10[1]);
      ctx.lineTo(p11[0], p11[1]);
      ctx.lineTo(b11[0], b11[1]);
      ctx.lineTo(b10[0], b10[1]);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = fill;
    ctx.strokeStyle = fill;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(p00[0], p00[1]);
    ctx.lineTo(p10[0], p10[1]);
    ctx.lineTo(p11[0], p11[1]);
    ctx.lineTo(p01[0], p01[1]);
    ctx.closePath();
    ctx.fill();
    ctx.stroke?.();
  }

  if (snapStates && opts.showArrows !== false && typeof ctx.beginPath === 'function' && typeof ctx.lineTo === 'function' && typeof ctx.stroke === 'function') {
    const stride = Math.max(1, Math.floor(Math.max(cols, rows) / 22));
    let maxSpeed = 0;
    for (let i = 0; i < cols * rows; i++) {
      if (snapStates.activeMask[i] === 1 && snapStates.wetMask[i] === 1) {
        const sp = Math.hypot(snapStates.velocityEastU[i] || 0, snapStates.velocityNorthV[i] || 0);
        if (sp > maxSpeed) maxSpeed = sp;
      }
    }
    ctx.strokeStyle = 'rgba(205,246,255,0.9)';
    ctx.lineWidth = 1.25;
    for (let r = 0; r < rows; r += stride) {
      for (let c = 0; c < cols; c += stride) {
        const idx = r * cols + c;
        if (snapStates.activeMask[idx] !== 1 || snapStates.wetMask[idx] !== 1) continue;
        const u = snapStates.velocityEastU[idx] || 0;
        const v = snapStates.velocityNorthV[idx] || 0;
        const sp = Math.hypot(u, v);
        if (sp < 1e-6) continue;
        const yTop = snapStates.surfaceElevationIgld85[idx] - DATUM;
        const start = project(c + 0.5, r + 0.5, yTop);
        const lenCells = stride * 0.72 * (0.28 + 0.72 * clamp(sp / Math.max(1e-9, maxSpeed), 0, 1));
        const dc = (u / sp) * lenCells;
        const dr = -(v / sp) * lenCells;
        const tip = project(c + 0.5 + dc, r + 0.5 + dr, yTop);
        const dx = tip[0] - start[0], dy = tip[1] - start[1];
        const dlen = Math.hypot(dx, dy);
        if (dlen < 0.5) continue;
        const ux = dx / dlen, uy = dy / dlen;
        const head = Math.max(2, Math.min(7, dlen * 0.3));
        ctx.beginPath();
        ctx.moveTo(start[0], start[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.moveTo(tip[0], tip[1]);
        ctx.lineTo(tip[0] - ux * head + (-uy) * head * 0.6, tip[1] - uy * head + ux * head * 0.6);
        ctx.moveTo(tip[0], tip[1]);
        ctx.lineTo(tip[0] - ux * head - (-uy) * head * 0.6, tip[1] - uy * head - ux * head * 0.6);
        ctx.stroke();
        arrowCount++;
      }
    }
  }
  return { living: Boolean(snapStates), arrowCount };
}
