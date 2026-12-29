// Geometry, cutaway, quality-tier and water-mesh adapters.
// Never mutates the measured raster or the conservative regional solver.

export const DATUM = 176;
export const WET_EPS = 1e-4;
export const WATER_DISPLAY_OFFSET = 0.025;

export const QUALITY_TIERS = Object.freeze({
  pocket: Object.freeze({
    id: 'pocket',
    label: 'Pocket',
    pixelCap: 600000,
    maxDpr: 0.85,
    targetFps: 30,
    shaderLevel: 0,
    waveBands: 3,
    shadows: false,
    shadowMapSize: 0,
    planarReflection: false,
    reflectionScale: 0,
    postProcessing: false,
    antialias: false
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: 'Balanced',
    pixelCap: 1250000,
    maxDpr: 1.35,
    targetFps: 60,
    shaderLevel: 1,
    waveBands: 5,
    shadows: false,
    shadowMapSize: 0,
    planarReflection: false,
    reflectionScale: 0,
    postProcessing: false,
    antialias: true
  }),
  ultra: Object.freeze({
    id: 'ultra',
    label: 'Ultra',
    pixelCap: 2000000,
    maxDpr: 1.75,
    targetFps: 60,
    shaderLevel: 2,
    waveBands: 6,
    shadows: true,
    shadowMapSize: 1024,
    planarReflection: true,
    reflectionScale: 0.5,
    postProcessing: false,
    antialias: true
  }),
  cinematic: Object.freeze({
    id: 'cinematic',
    label: 'Cinematic',
    pixelCap: 2800000,
    maxDpr: 2.0,
    targetFps: 60,
    shaderLevel: 3,
    waveBands: 6,
    shadows: true,
    shadowMapSize: 2048,
    planarReflection: true,
    reflectionScale: 0.65,
    postProcessing: true,
    antialias: true
  })
});

export function getQualityProfile(preset) {
  return QUALITY_TIERS[preset] || QUALITY_TIERS.balanced;
}

export function budget(w, h, dpr, preset) {
  const profile = getQualityProfile(preset);
  return Math.min(profile.maxDpr, dpr || 1, Math.sqrt(profile.pixelCap / Math.max(1, w * h)));
}

export function center(grid, i) {
  return [
    ((i % grid.cols) + 0.5 - grid.cols / 2) * grid.cellSize,
    (Math.floor(i / grid.cols) + 0.5 - grid.rows / 2) * grid.cellSize
  ];
}

export function relief(grid) {
  const n = grid.cols * grid.rows;
  const p = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const relElev = new Float32Array(n);
  const noDataEdge = new Float32Array(n);
  const curvature = new Float32Array(n);
  const ix = [];

  for (let i = 0; i < n; i++) {
    const [x, z] = center(grid, i);
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const valid = grid.cells[i] !== 0;
    const h = valid ? grid.elevation[i] - DATUM : 0;
    p.set([x, h, z], i * 3);
    uv.set([col / Math.max(1, grid.cols - 1), row / Math.max(1, grid.rows - 1)], i * 2);
    relElev[i] = h;

    if (valid) {
      let touchesNoData = 0;
      for (let dr = -1; dr <= 1 && !touchesNoData; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = row + dr;
          const nc = col + dc;
          if (nr >= 0 && nr < grid.rows && nc >= 0 && nc < grid.cols) {
            if (grid.cells[nr * grid.cols + nc] === 0) {
              touchesNoData = 1;
              break;
            }
          }
        }
      }
      noDataEdge[i] = touchesNoData;

      // Local ridge/swale curvature from valid 4-neighbors (true scale metres).
      let sum = 0;
      let cnt = 0;
      if (col > 0 && grid.cells[i - 1] !== 0) { sum += grid.elevation[i - 1] - DATUM; cnt++; }
      if (col < grid.cols - 1 && grid.cells[i + 1] !== 0) { sum += grid.elevation[i + 1] - DATUM; cnt++; }
      if (row > 0 && grid.cells[i - grid.cols] !== 0) { sum += grid.elevation[i - grid.cols] - DATUM; cnt++; }
      if (row < grid.rows - 1 && grid.cells[i + grid.cols] !== 0) { sum += grid.elevation[i + grid.cols] - DATUM; cnt++; }
      if (cnt > 0) {
        const lap = h - sum / cnt;
        curvature[i] = Math.max(-1, Math.min(1, lap * 1.6));
      }
    }
  }

  for (let r = 0; r < grid.rows - 1; r++) {
    for (let c = 0; c < grid.cols - 1; c++) {
      const i = r * grid.cols + c;
      const a = i;
      const b = i + 1;
      const d = i + grid.cols;
      const e = d + 1;
      if (grid.cells[a] && grid.cells[d] && grid.cells[b]) ix.push(a, d, b);
      if (grid.cells[b] && grid.cells[d] && grid.cells[e]) ix.push(b, d, e);
    }
  }

  const indices = new Uint32Array(ix);

  // True-scale unexaggerated vertex normals for slope-consistent terrain shading.
  const trueNormals = new Float32Array(n * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t];
    const ib = indices[t + 1];
    const ic = indices[t + 2];
    const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
    const bx = p[ib * 3], by = p[ib * 3 + 1], bz = p[ib * 3 + 2];
    const cx = p[ic * 3], cy = p[ic * 3 + 1], cz = p[ic * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    trueNormals[ia * 3] += nx; trueNormals[ia * 3 + 1] += ny; trueNormals[ia * 3 + 2] += nz;
    trueNormals[ib * 3] += nx; trueNormals[ib * 3 + 1] += ny; trueNormals[ib * 3 + 2] += nz;
    trueNormals[ic * 3] += nx; trueNormals[ic * 3 + 1] += ny; trueNormals[ic * 3 + 2] += nz;
  }
  for (let i = 0; i < n; i++) {
    const nx = trueNormals[i * 3];
    const ny = trueNormals[i * 3 + 1];
    const nz = trueNormals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      trueNormals[i * 3] = nx / len;
      trueNormals[i * 3 + 1] = ny / len;
      trueNormals[i * 3 + 2] = nz / len;
    } else {
      trueNormals[i * 3 + 1] = 1;
    }
  }

  return { positions: p, uv, indices, relElev, noDataEdge, curvature, trueNormals };
}

function isOuterBorderPair(grid, u, v) {
  const cu = u % grid.cols, ru = Math.floor(u / grid.cols);
  const cv = v % grid.cols, rv = Math.floor(v / grid.cols);
  if (ru === 0 && rv === 0) return true;
  if (ru === grid.rows - 1 && rv === grid.rows - 1) return true;
  if (cu === 0 && cv === 0) return true;
  if (cu === grid.cols - 1 && cv === grid.cols - 1) return true;
  return false;
}

/**
 * Build watertight cutaway walls along both outer survey boundaries and
 * internal valid/no-data void edges, plus recessed no-data coverage plates
 * so missing survey cells are clearly marked and never interpolated.
 */
export function cutaway(grid, reliefData) {
  const r = reliefData || relief(grid);
  const indices = r.indices;
  const positions = r.positions;
  const n = grid.cols * grid.rows;
  const bottom = (Number.isFinite(grid.min) ? grid.min : DATUM - 6) - DATUM - 2.4;

  // Map every directed half-edge to check whether its reverse exists.
  const halfEdges = new Set();
  const ordered = [];
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    const pairs = [[a, b], [b, c], [c, a]];
    for (const [u, v] of pairs) {
      halfEdges.add(u * n + v);
      ordered.push([u, v]);
    }
  }

  const perimPos = [];
  const perimUv = [];
  const perimElev = [];
  const voidPos = [];
  const voidUv = [];
  const voidElev = [];
  let perimeterEdgeCount = 0;
  let noDataEdgeCount = 0;

  function pushQuad(posArr, uvArr, elevArr, u, v) {
    const ux = positions[u * 3], uy = positions[u * 3 + 1], uz = positions[u * 3 + 2];
    const vx = positions[v * 3], vy = positions[v * 3 + 1], vz = positions[v * 3 + 2];
    const segLen = Math.hypot(vx - ux, vz - uz);
    const u0 = 0;
    const u1 = segLen / Math.max(1, grid.cellSize);
    // Winding: (uTop, vBottom, vTop) and (uTop, uBottom, vBottom) so outward normal faces exterior of valid triangles.
    posArr.push(
      ux, uy, uz,
      vx, bottom, vz,
      vx, vy, vz,
      ux, uy, uz,
      ux, bottom, uz,
      vx, bottom, vz
    );
    uvArr.push(
      u0, 1,
      u1, 0,
      u1, 1,
      u0, 1,
      u0, 0,
      u1, 0
    );
    elevArr.push(uy, bottom, vy, uy, bottom, bottom);
  }

  for (const [u, v] of ordered) {
    if (halfEdges.has(v * n + u)) continue;
    if (isOuterBorderPair(grid, u, v)) {
      pushQuad(perimPos, perimUv, perimElev, u, v);
      perimeterEdgeCount++;
    } else {
      pushQuad(voidPos, voidUv, voidElev, u, v);
      noDataEdgeCount++;
    }
  }

  // Recessed no-data survey-gap marker plates for every cell where cells[i] === 0.
  const platePos = [];
  const plateUv = [];
  const half = grid.cellSize * 0.5;
  const plateY = bottom + 0.14;
  let noDataCellCount = 0;
  for (let i = 0; i < n; i++) {
    if (grid.cells[i] !== 0) continue;
    noDataCellCount++;
    const [x, z] = center(grid, i);
    platePos.push(
      x - half, plateY, z - half,
      x - half, plateY, z + half,
      x + half, plateY, z - half,
      x + half, plateY, z - half,
      x - half, plateY, z + half,
      x + half, plateY, z + half
    );
    plateUv.push(0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1);
  }

  return {
    bottom,
    perimeterEdgeCount,
    noDataEdgeCount,
    noDataCellCount,
    perimeter: {
      positions: new Float32Array(perimPos),
      uv: new Float32Array(perimUv),
      elev: new Float32Array(perimElev)
    },
    noDataWalls: {
      positions: new Float32Array(voidPos),
      uv: new Float32Array(voidUv),
      elev: new Float32Array(voidElev)
    },
    noDataPlates: {
      positions: new Float32Array(platePos),
      uv: new Float32Array(plateUv)
    }
  };
}

export function depthAt(grid, sim, i) {
  if (grid.cells[i] === 0) return 0;
  if (grid.cells[i] === 2) return Math.max(0, sim.sea.level - grid.elevation[i]);
  return Math.max(0, sim.water[i]);
}

export function makeWaterArrays(n) {
  return {
    position: new Float32Array(n * 18),
    depth: new Float32Array(n * 6),
    local: new Float32Array(n * 12),
    edges: new Float32Array(n * 24),
    speed: new Float32Array(n * 6),
    shoreDir: new Float32Array(n * 12),
    flowVec: new Float32Array(n * 12),
    reservoir: new Float32Array(n * 6),
    cells: new Uint32Array(n),
    count: 0
  };
}

export function updateWater(grid, sim, out) {
  const s = grid.cellSize / 2;
  const n = grid.rows * grid.cols;
  let cell = 0;
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, -1], [-1, 1], [1, 1]];
  const speedArr = sim && sim.speed ? sim.speed : null;

  for (let i = 0; i < n; i++) {
    const depth = depthAt(grid, sim, i);
    if (!(depth > WET_EPS)) continue;
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const neighbors = [
      col > 0 ? i - 1 : -1,
      col < grid.cols - 1 ? i + 1 : -1,
      row > 0 ? i - grid.cols : -1,
      row < grid.rows - 1 ? i + grid.cols : -1
    ];
    // Dry land neighbors only (no-data and exterior edges never create artificial foam).
    const dry0 = neighbors[0] >= 0 && grid.cells[neighbors[0]] !== 0 && depthAt(grid, sim, neighbors[0]) <= WET_EPS ? 1 : 0;
    const dry1 = neighbors[1] >= 0 && grid.cells[neighbors[1]] !== 0 && depthAt(grid, sim, neighbors[1]) <= WET_EPS ? 1 : 0;
    const dry2 = neighbors[2] >= 0 && grid.cells[neighbors[2]] !== 0 && depthAt(grid, sim, neighbors[2]) <= WET_EPS ? 1 : 0;
    const dry3 = neighbors[3] >= 0 && grid.cells[neighbors[3]] !== 0 && depthAt(grid, sim, neighbors[3]) <= WET_EPS ? 1 : 0;

    let sdx = dry1 - dry0;
    let sdz = dry3 - dry2;
    const slen = Math.hypot(sdx, sdz);
    if (slen > 1e-5) {
      sdx /= slen;
      sdz /= slen;
    }

    const [x, z] = center(grid, i);
    // Only a sub-decimetre display offset to avoid coplanar z-fighting.
    const h = grid.elevation[i] + depth - DATUM + WATER_DISPLAY_OFFSET;
    const spd = speedArr ? Math.min(2.5, Math.max(0, speedArr[i] || 0)) : 0;

    for (let j = 0; j < 6; j++) {
      const k = cell * 6 + j;
      const [a, b] = corners[j];
      out.position.set([x + a * s, h, z + b * s], k * 3);
      out.depth[k] = depth;
      out.local.set([(a + 1) / 2, (b + 1) / 2], k * 2);
      out.edges[k * 4] = dry0;
      out.edges[k * 4 + 1] = dry1;
      out.edges[k * 4 + 2] = dry2;
      out.edges[k * 4 + 3] = dry3;
      if (out.speed) out.speed[k] = spd;
      if (out.shoreDir) {
        out.shoreDir[k * 2] = sdx;
        out.shoreDir[k * 2 + 1] = sdz;
      }
      if (out.flowVec) {
        out.flowVec[k * 2] = 0;
        out.flowVec[k * 2 + 1] = 0;
      }
      if (out.reservoir) out.reservoir[k] = grid.cells[i] === 2 ? 1 : 0;
    }
    out.cells[cell++] = i;
  }
  out.count = cell * 6;
  return out;
}

/**
 * Build the 3D wet water surface strictly from a validated mapped
 * hiveterra-hydro-snapshot-v1 (survey-order arrays). Active wet cells and
 * prescribed reservoir cells are rendered with their actual snapshot surface
 * elevation; no-data cells are never emitted. Snapshot depth, velocity and
 * masks are read-only: this function never edits them or reconstructs water.
 */
export function updateWaterFromSnapshot(snapshot, grid, out) {
  if (!snapshot || !snapshot.states) throw new Error('Mapped snapshot required');
  const st = snapshot.states;
  const n = grid.cols * grid.rows;
  const s = grid.cellSize / 2;
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, -1], [-1, 1], [1, 1]];
  let cell = 0;
  for (let i = 0; i < n; i++) {
    if (st.noDataMask[i]) continue;
    const isWetActive = st.activeMask[i] === 1 && st.wetMask[i] === 1;
    const isReservoir = st.reservoirMask[i] === 1;
    if (!isWetActive && !isReservoir) continue;
    const depth = st.depthMeters[i];
    if (!(depth > 0)) continue;
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const neighbors = [
      col > 0 ? i - 1 : -1,
      col < grid.cols - 1 ? i + 1 : -1,
      row > 0 ? i - grid.cols : -1,
      row < grid.rows - 1 ? i + grid.cols : -1
    ];
    // Only valid active dry neighbors create shoreline foam edges; no-data,
    // prescribed reservoir cells and the exterior never create fake foam.
    const dry0 = isWetActive && neighbors[0] >= 0 && st.activeMask[neighbors[0]] === 1 && st.wetMask[neighbors[0]] !== 1 ? 1 : 0;
    const dry1 = isWetActive && neighbors[1] >= 0 && st.activeMask[neighbors[1]] === 1 && st.wetMask[neighbors[1]] !== 1 ? 1 : 0;
    const dry2 = isWetActive && neighbors[2] >= 0 && st.activeMask[neighbors[2]] === 1 && st.wetMask[neighbors[2]] !== 1 ? 1 : 0;
    const dry3 = isWetActive && neighbors[3] >= 0 && st.activeMask[neighbors[3]] === 1 && st.wetMask[neighbors[3]] !== 1 ? 1 : 0;
    let sdx = dry1 - dry0;
    let sdz = dry3 - dry2;
    const slen = Math.hypot(sdx, sdz);
    if (slen > 1e-5) { sdx /= slen; sdz /= slen; }
    const [x, z] = center(grid, i);
    const surfaceRel = st.surfaceElevationIgld85[i] - DATUM;
    const h = surfaceRel + WATER_DISPLAY_OFFSET;
    const uEast = isReservoir ? 0 : st.velocityEastU[i];
    const vNorth = isReservoir ? 0 : st.velocityNorthV[i];
    const speed = Math.hypot(uEast, vNorth);
    for (let j = 0; j < 6; j++) {
      const k = cell * 6 + j;
      const [a, b] = corners[j];
      out.position.set([x + a * s, h, z + b * s], k * 3);
      out.depth[k] = depth;
      out.local.set([(a + 1) / 2, (b + 1) / 2], k * 2);
      out.edges[k * 4] = dry0;
      out.edges[k * 4 + 1] = dry1;
      out.edges[k * 4 + 2] = dry2;
      out.edges[k * 4 + 3] = dry3;
      out.speed[k] = speed;
      out.shoreDir[k * 2] = sdx;
      out.shoreDir[k * 2 + 1] = sdz;
      // Model +x is east; model +z increases south, so +north is -z.
      out.flowVec[k * 2] = uEast;
      out.flowVec[k * 2 + 1] = -vNorth;
      out.reservoir[k] = isReservoir ? 1 : 0;
    }
    out.cells[cell++] = i;
  }
  out.count = cell * 6;
  return out;
}

export function makeWaterCurtainArrays(grid) {
  const maxSides = (grid.cols + grid.rows) * 2 + 8;
  return {
    position: new Float32Array(maxSides * 18),
    depth: new Float32Array(maxSides * 6),
    uv: new Float32Array(maxSides * 12),
    count: 0
  };
}

/**
 * Translucent vertical cutaway water curtain along outer valid wet perimeter cells.
 * Never rendered over no-data cells or interior dry borders.
 */
export function updateWaterCurtain(grid, sim, out) {
  const s = grid.cellSize * 0.5;
  let quad = 0;
  const maxQuads = out.depth.length / 6;

  function emitSide(x0, z0, x1, z1, yBot, yTop, depth) {
    if (quad >= maxQuads) return;
    const base = quad * 6;
    out.position.set([
      x0, yTop, z0,
      x0, yBot, z0,
      x1, yTop, z1,
      x1, yTop, z1,
      x0, yBot, z0,
      x1, yBot, z1
    ], base * 3);
    out.depth[base] = depth;
    out.depth[base + 1] = depth;
    out.depth[base + 2] = depth;
    out.depth[base + 3] = depth;
    out.depth[base + 4] = depth;
    out.depth[base + 5] = depth;
    out.uv.set([0, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 0], base * 2);
    quad++;
  }

  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      if (row !== 0 && row !== grid.rows - 1 && col !== 0 && col !== grid.cols - 1) continue;
      const i = row * grid.cols + col;
      if (grid.cells[i] === 0) continue;
      const depth = depthAt(grid, sim, i);
      if (!(depth > WET_EPS)) continue;
      const [x, z] = center(grid, i);
      const yBot = grid.elevation[i] - DATUM;
      const yTop = yBot + depth + WATER_DISPLAY_OFFSET;
      if (row === 0) emitSide(x - s, z - s, x + s, z - s, yBot, yTop, depth);
      if (row === grid.rows - 1) emitSide(x + s, z + s, x - s, z + s, yBot, yTop, depth);
      if (col === 0) emitSide(x - s, z + s, x - s, z - s, yBot, yTop, depth);
      if (col === grid.cols - 1) emitSide(x + s, z - s, x + s, z + s, yBot, yTop, depth);
    }
  }
  out.count = quad * 6;
  return out;
}

/**
 * Translucent outer cutaway water curtain from the actual snapshot surface.
 * Includes active wet cells and prescribed reservoir cells; never no-data.
 */
export function updateWaterCurtainFromSnapshot(snapshot, grid, out) {
  if (!snapshot || !snapshot.states) throw new Error('Mapped snapshot required');
  const st = snapshot.states;
  const s = grid.cellSize * 0.5;
  let quad = 0;
  const maxQuads = out.depth.length / 6;
  function emitSide(x0, z0, x1, z1, yBot, yTop, depth) {
    if (quad >= maxQuads) return;
    const base = quad * 6;
    out.position.set([
      x0, yTop, z0, x0, yBot, z0, x1, yTop, z1,
      x1, yTop, z1, x0, yBot, z0, x1, yBot, z1
    ], base * 3);
    out.depth.fill(depth, base, base + 6);
    out.uv.set([0, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 0], base * 2);
    quad++;
  }
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      if (row !== 0 && row !== grid.rows - 1 && col !== 0 && col !== grid.cols - 1) continue;
      const i = row * grid.cols + col;
      if (st.noDataMask[i]) continue;
      const included = (st.activeMask[i] === 1 && st.wetMask[i] === 1) || st.reservoirMask[i] === 1;
      if (!included) continue;
      const depth = st.depthMeters[i];
      if (!(depth > 0)) continue;
      const [x, z] = center(grid, i);
      const yBot = grid.elevation[i] - DATUM;
      const yTop = st.surfaceElevationIgld85[i] - DATUM + WATER_DISPLAY_OFFSET;
      if (row === 0) emitSide(x - s, z - s, x + s, z - s, yBot, yTop, depth);
      if (row === grid.rows - 1) emitSide(x + s, z + s, x - s, z + s, yBot, yTop, depth);
      if (col === 0) emitSide(x - s, z + s, x - s, z - s, yBot, yTop, depth);
      if (col === grid.cols - 1) emitSide(x + s, z - s, x + s, z + s, yBot, yTop, depth);
    }
  }
  out.count = quad * 6;
  return out;
}

export function ledgerSnapshot(grid, sim) {
  let wetCells = 0;
  const n = grid.cols * grid.rows;
  for (let i = 0; i < n; i++) {
    if (depthAt(grid, sim, i) > WET_EPS) wetCells++;
  }
  return {
    level: sim.sea.level,
    targetLevel: sim.sea.targetLevel,
    elapsed: sim.stats.elapsed,
    steps: sim.stats.steps,
    wetCells,
    totalVolume: sim.totalVolume(),
    initialVolume: sim.stats.initialVolume,
    sourceAdded: sim.stats.sourceAdded,
    sourceRemoved: sim.stats.sourceRemoved,
    boundaryOut: sim.stats.boundaryOut,
    residual: sim.massBalance()
  };
}
