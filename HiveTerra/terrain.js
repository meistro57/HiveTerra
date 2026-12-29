/* Versioned terrain formats; v2 intentionally restricted to verified Lake Michigan datum. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraTerrain = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var MAX_CELLS = 250000;
  function nonempty(x) { return typeof x === 'string' && x.trim().length > 0; }
  function https(x) { return nonempty(x) && /^https:\/\/[^\s]+$/i.test(x); }
  function parse(raw, label, solver) {
    if (!raw || typeof raw !== 'object') throw new Error('Terrain JSON must be an object.');
    if (raw.format !== 'hiveterra-grid-v1' && raw.format !== 'hiveterra-grid-v2') throw new Error('Unsupported grid format.');
    if (raw.units !== 'm' || !nonempty(raw.verticalDatum)) throw new Error('Metres and vertical datum required.');
    if (!Number.isInteger(raw.cols) || !Number.isInteger(raw.rows) || raw.cols * raw.rows > MAX_CELLS) throw new Error('Invalid/oversized grid dimensions.');
    var v2 = raw.format === 'hiveterra-grid-v2';
    var data = {cols:raw.cols,rows:raw.rows,cellSize:raw.cellSize,elevation:raw.elevation};
    if (v2) {
      if (raw.kind !== 'measured' && raw.kind !== 'synthetic') throw new Error('Data kind required.');
      if (raw.horizontalCRS !== 'EPSG:6345' || raw.verticalDatum !== 'EPSG:5609' ||
          raw.waterbody !== 'Lake Michigan' || raw.baselineLevel !== 176 ||
          raw.baselineKind !== 'chart low-water datum (not observed water level)' ||
          !https(raw.baselineSource) || !Array.isArray(raw.origin) ||
          raw.origin.length !== 2 || !raw.origin.every(Number.isFinite)) throw new Error('Incompatible regional CRS, datum, origin or baseline.');
      var p = raw.provenance;
      if (!p || !nonempty(p.product) || !nonempty(p.attribution) || !https(p.metadataURL) ||
          !https(p.sourceURL) || !nonempty(p.surveyDate) || !nonempty(p.accessDate) ||
          !nonempty(p.sourceResolution) || !nonempty(p.sourceCRS) ||
          p.sourceVerticalDatum !== raw.verticalDatum || !nonempty(p.transform) ||
          !nonempty(p.reservoirSelection) || !/^[a-f0-9]{64}$/.test(p.subsetSha256 || '')) {
        throw new Error('Complete source provenance and consistent vertical datum required.');
      }
      if (raw.mask !== undefined || !Array.isArray(raw.cellType)) throw new Error('v2 requires cellType, not mask.');
      data.cellType = raw.cellType;
    } else {
      data.mask = raw.mask;
    }
    var checked = solver.validate(data);
    var lo = Infinity, hi = -Infinity, reservoirs = 0, missing = 0, interfaces = 0;
    for (var i=0;i<checked.cells.length;i++) {
      if (checked.cells[i] === 0) { missing++; continue; }
      if (checked.cells[i] === 2) {
        reservoirs++;
        if (v2 && checked.elevation[i] >= raw.baselineLevel) throw new Error('Reservoir bed must be below baseline.');
        if ((i%raw.cols>0 && checked.inside[i-1]) || (i%raw.cols<raw.cols-1 && checked.inside[i+1]) ||
            (i>=raw.cols && checked.inside[i-raw.cols]) || (i+raw.cols<checked.cells.length && checked.inside[i+raw.cols])) interfaces++;
      }
      lo = Math.min(lo,checked.elevation[i]); hi = Math.max(hi,checked.elevation[i]);
    }
    if (v2 && (!reservoirs || !interfaces)) throw new Error('A wet explicit reservoir touching the simulation is required.');
    return { name:raw.name || label || 'unnamed grid', format:raw.format, kind:v2?raw.kind:'legacy/unverified',
      verticalDatum:raw.verticalDatum, note:raw.note || '', baseline:v2?raw.baselineLevel:null,
      provenance:v2?raw.provenance:null, origin:v2?raw.origin:null, horizontalCRS:v2?raw.horizontalCRS:null,
      baselineSource:v2?raw.baselineSource:null, cols:checked.cols, rows:checked.rows, cellSize:checked.cellSize,
      elevation:checked.elevation, inside:checked.inside,cells:checked.cells,
      reservoirCount:reservoirs,missingCount:missing,min:lo,max:hi,
      solverInput:data };
  }
  return {parse:parse};
}));
