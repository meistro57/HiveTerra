/* Regional tiled terrain manifest viewer: verifies checksums and seams, displays provenance/coverage. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var api = window.HiveTerraTerrainTiles;
  var manifestUrl = 'data/lake-michigan-region.json';

  function fmt(value, digits) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'n/a';
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits === undefined ? 2 : digits });
  }

  function text(id, value) {
    var el = $(id);
    if (el) el.textContent = value;
  }

  function addItem(listId, value) {
    var list = $(listId);
    if (!list) return;
    var li = document.createElement('li');
    li.textContent = value;
    list.appendChild(li);
  }

  function clearChildren(id) {
    var el = $(id);
    if (el) while (el.firstChild) el.removeChild(el.firstChild);
  }

  function showError(error) {
    var notice = $('regionNotice');
    if (notice) notice.textContent = 'Unable to load regional manifest: ' + (error && error.message ? error.message : String(error));
  }

  function renderManifest(manifest) {
    text('productReadout', manifest.provenance.product + ' (' + manifest.kind + ')');
    text('crsReadout', manifest.horizontalCRS + ' — ' + manifest.horizontalCRSName);
    text('datumReadout', manifest.verticalDatum + ' — ' + manifest.verticalDatumName);
    text('baselineReadout', manifest.baselineLevel + ' m (' + manifest.baselineKind + ')');
    text('boundsReadout', manifest.bounds.join(', ') + ' m, ' + manifest.origin[1] + ' m origin');
    text('gridReadout', manifest.cols + ' × ' + manifest.rows + ' cells at ' + manifest.cellSize + ' m (' + manifest.cellSize * manifest.cols + ' × ' + manifest.cellSize * manifest.rows + ' m)');
    text('tileGridReadout', manifest.tileSize.cols + ' × ' + manifest.tileSize.rows + ' cells per tile, ' + manifest.tileGrid.cols + ' × ' + manifest.tileGrid.rows + ' tile grid');
    text('coverageReadout', manifest.coverage.status);
    var rows = $('tileRows');
    if (rows) rows.innerHTML = '';
    for (var i = 0; i < manifest.tiles.length; i++) {
      var tile = manifest.tiles[i];
      var tr = document.createElement('tr');
      var cells = [
        tile.id + ' (' + tile.row + ',' + tile.col + ')',
        tile.bounds.join(', '),
        tile.sourceTiles.join(', '),
        String(tile.bytes),
        tile.sha256.slice(0, 16) + '…',
        'pending'
      ];
      for (var c = 0; c < cells.length; c++) {
        var td = document.createElement('td');
        td.textContent = cells[c];
        tr.appendChild(td);
      }
      if (rows) rows.appendChild(tr);
    }
    clearChildren('lodRows');
    for (var l = 0; l < manifest.levelsOfDetail.length; l++) {
      var lod = manifest.levelsOfDetail[l];
      addItem('lodRows', lod.id + ' — ' + lod.cellSize + ' m, factor ' + lod.downsampleFactor + ', ' + lod.role + (lod.simulationUsable ? ' (authoritative)' : ' (render preview only)'));
    }
    var prov = manifest.provenance;
    text('provenanceReadout', prov.product + '. ' + prov.attribution + '. Survey: ' + prov.surveyDates + '. Native resolution: ' + prov.nativeResolution + '. Access date: ' + prov.accessDate + '. Transform: ' + prov.transform + '. Source overlap check: ' + prov.sourceOverlapCheck.pixelsCompared + ' overlapping pixels, max difference ' + prov.sourceOverlapCheck.maxAbsDifferenceM + ' m (' + prov.sourceOverlapCheck.status + ').');
    clearChildren('sourceList');
    for (var s = 0; s < prov.sourceTiles.length; s++) {
      var src = prov.sourceTiles[s];
      addItem('sourceList', src.id + ': ' + src.file + ' — ' + src.horizontalCRS + ' / ' + src.verticalDatum + ', ' + src.nativeResolution + ', ' + src.surveyDate + ' — ' + src.url);
    }
    text('coverageDetails', manifest.coverage.sourceCoverage + ' ' + manifest.coverage.northwardBlocker);
    clearChildren('alternativeList');
    var alternatives = manifest.coverage.reviewedAlternatives || [];
    for (var a = 0; a < alternatives.length; a++) {
      var alt = alternatives[a];
      addItem('alternativeList', alt.product + ' — ' + alt.nativeResolution + '; ' + alt.horizontalCRS + ' / ' + alt.verticalDatum + ' — ' + alt.status);
    }
  }

  function markTiles(manifest, records) {
    var byId = {};
    for (var i = 0; i < records.length; i++) byId[records[i].entry.id] = records[i].tile;
    var rows = $('tileRows');
    if (!rows || !rows.children) return;
    for (var r = 0; r < rows.children.length; r++) {
      var id = manifest.tiles[r].id;
      var statusCell = rows.children[r].lastChild;
      if (!statusCell) continue;
      var tile = byId[id];
      if (!tile) {
        statusCell.textContent = 'missing';
        continue;
      }
      var noData = 0;
      var reservoir = 0;
      for (var k = 0; k < tile.cellType.length; k++) {
        if (tile.cellType[k] === 0) noData++;
        if (tile.cellType[k] === 2) reservoir++;
      }
      statusCell.textContent = 'ok · ' + tile.cols + '×' + tile.rows + ' cells · ' + noData + ' no-data · ' + reservoir + ' reservoir';
    }
  }

  function boot() {
    if (!api) {
      showError(new Error('terrain-tiles.js is unavailable'));
      return;
    }
    var subtle = (window.crypto && window.crypto.subtle) || null;
    fetch(manifestUrl).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (manifest) {
      api.validateManifest(manifest);
      renderManifest(manifest);
      var loader = api.createLoader(manifest, { basePath: 'data', fetch: window.fetch.bind(window), subtle: subtle });
      return loader.loadRegion().then(function (records) {
        markTiles(manifest, records);
        var seams = api.checkSeams(manifest, records);
        text('checksumReadout', subtle ? 'SHA-256 verified for all tiles (WebCrypto)' : 'Structural checks passed; SHA-256 checked by tests/insecure-origin fallback');
        text('seamReadout', 'ok · ' + seams.seams.length + ' seams, max adjacent step ' + fmt(seams.maxAbsStepM, 3) + ' m');
        text('coverageReadout', manifest.coverage.status + ' · ' + manifest.tiles.length + ' tiles verified');
        text('regionNotice', 'Verified ' + manifest.tiles.length + ' measured tiles against manifest checksums and seam bounds. Hypothetical water levels and illustrative shading are separate; not a validated flood forecast.');
        loader.dispose();
      });
    }).catch(showError);
  }

  boot();
}());
