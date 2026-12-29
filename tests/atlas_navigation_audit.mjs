#!/usr/bin/env node
// Real-Chromium desktop, touch/mobile, progressive streaming, Canvas2D fallback
// and live globe <-> Illinois Beach 3D shoreline round-trip audit (Mission 009).
// Zero external dependencies (Node built-in http, WebSocket, CDP).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = process.env.AUDIT_OUT_DIR || path.join(REPO_ROOT, 'docs', 'atlas-audit');
const SAVE_SHOTS = process.env.AUDIT_SAVE_SHOTS === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.i16': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg'
};

function findChromium() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/home/mark/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/home/mark/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
    '/home/mark/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chromium executable found. Set CHROMIUM_BIN.');
}

function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(REPO_ROOT, urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!filePath.startsWith(REPO_ROOT) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error('Page eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch (_) {}
  }
}

async function launchChrome(chromiumBin) {
  const userDataDir = fs.mkdtempSync('/tmp/hiveterra-atlas-cdp-');
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];
  const proc = spawn(chromiumBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome:\n' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });
  const base = wsUrl.replace(/^ws:\/\//, 'http://').split('/devtools/')[0];
  let pageTarget = null;
  for (let i = 0; i < 20 && !pageTarget; i++) {
    const targets = await (await fetch(`${base}/json/list`)).json();
    pageTarget = targets.find(t => t.type === 'page') || targets[0] || null;
    if (!pageTarget) await new Promise(r => setTimeout(r, 80));
  }
  if (!pageTarget) throw new Error('No DevTools page target found');
  const client = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Log.enable');
  return {
    client,
    cleanup() {
      client.close();
      try { proc.kill('SIGKILL'); } catch (_) {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

async function waitUntil(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function saveShot(client, fileName) {
  if (!SAVE_SHOTS) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await new Promise(r => setTimeout(r, 120));
  const res = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, fileName), Buffer.from(res.data, 'base64'));
}

async function main() {
  const chromiumBin = findChromium();
  const { server, baseUrl } = await startStaticServer();
  const { client, cleanup } = await launchChrome(chromiumBin);

  const consoleErrors = [];
  const pageErrors = [];
  client.on('Runtime.consoleAPICalled', ev => {
    if (ev.type === 'error') consoleErrors.push(ev.args.map(a => a.value || a.description || '').join(' '));
  });
  client.on('Runtime.exceptionThrown', ev => {
    pageErrors.push(ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || 'exception');
  });
  client.on('Log.entryAdded', ev => {
    if (ev.entry?.level === 'error') consoleErrors.push(ev.entry.text);
  });

  try {
    // 1. Desktop Earth Atlas boot + progressive streaming check (1440x900).
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/globe.html` });
    await waitUntil(
      () => client.eval(`Boolean(window.__HIVETERRA_GLOBE__ && window.__HIVETERRA_GLOBE__.getState().frames >= 1 && window.__HIVETERRA_GLOBE__.getState().streaming.loadedChunks >= 1)`),
      15000,
      'initial globe render'
    );
    await new Promise(r => setTimeout(r, 250));

    const bootState = await client.eval(`window.__HIVETERRA_GLOBE__.getState()`);
    assert(bootState.streaming.loadedChunks >= 1 && bootState.streaming.cachedBytes <= bootState.streaming.maxCacheBytes);
    await saveShot(client, '01-atlas-overview.png');

    // Verify explicit no-coverage state in the Pacific Ocean.
    await client.eval(`window.__HIVETERRA_GLOBE__.selectLatLon(0, -140)`);
    await new Promise(r => setTimeout(r, 150));
    const pacificStatus = await client.eval(`({
      badge: document.getElementById('coverageBadge').dataset.state,
      regionStatus: document.getElementById('regionStatus').textContent,
      utm: document.getElementById('utmReadout').textContent
    })`);
    assert.equal(pacificStatus.badge, 'none');
    assert.match(pacificStatus.regionStatus, /No local simulation/);
    assert.match(pacificStatus.utm, /UTM/);

    // Focus Illinois Beach registered survey & verify coverage boundary + datum separation.
    await client.eval(`document.getElementById('focusRegion').click()`);
    await new Promise(r => setTimeout(r, 250));
    const lakeStatus = await client.eval(`({
      badge: document.getElementById('coverageBadge').dataset.state,
      selection: document.getElementById('selectionReadout').textContent,
      utm: document.getElementById('utmReadout').textContent,
      zoom: document.getElementById('zoomReadout').textContent,
      state: window.__HIVETERRA_GLOBE__.getState()
    })`);
    assert.equal(lakeStatus.badge, 'available');
    assert.match(lakeStatus.selection, /Illinois Beach/);
    assert.match(lakeStatus.utm, /EPSG:6345/);
    assert.match(lakeStatus.zoom, /3\.5/);
    await saveShot(client, '02-atlas-illinois-beach-boundary.png');

    // Verify low-power Canvas2D path switching works cleanly without errors.
    await client.eval(`window.__HIVETERRA_GLOBE__.setRenderMode('cpu')`);
    await new Promise(r => setTimeout(r, 200));
    const cpuState = await client.eval(`window.__HIVETERRA_GLOBE__.getState()`);
    assert.equal(cpuState.backend, 'canvas2d');
    await saveShot(client, '03-atlas-canvas2d-lowpower.png');
    await client.eval(`window.__HIVETERRA_GLOBE__.setRenderMode('auto')`);
    await new Promise(r => setTimeout(r, 200));

    // 2. LIVE ROUND-TRIP: Globe -> Illinois Beach 3D Shoreline -> Globe!
    await client.eval(`document.getElementById('enterSurvey3D').click()`);
    await waitUntil(
      () => client.eval(`location.pathname.includes('/HiveTerra/landscape/') && Boolean(window.__HIVETERRA_LANDSCAPE__) && Number(document.body.dataset.frames || 0) >= 2`),
      20000,
      '3D shoreline arrival from globe'
    );
    const arrivalState = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
    assert.equal(arrivalState.handoff.from, 'globe');
    assert.equal(arrivalState.handoff.region, 'lake');
    assert.equal(arrivalState.handoff.entry, 'orbit-flyin');
    assert.match(arrivalState.handoff.returnUrl, /^\.\.\/globe\.html\?return=lake&from=landscape/);
    await new Promise(r => setTimeout(r, 1200));
    await saveShot(client, '04-roundtrip-shoreline-3d.png');

    // Return to Earth atlas via #returnGlobe link!
    await client.eval(`document.getElementById('returnGlobe').click()`);
    await waitUntil(
      () => client.eval(`location.pathname.endsWith('/HiveTerra/globe.html') && Boolean(window.__HIVETERRA_GLOBE__) && window.__HIVETERRA_GLOBE__.getState().frames >= 2`),
      15000,
      'return arrival on Earth atlas'
    );
    await new Promise(r => setTimeout(r, 850));
    const returnedState = await client.eval(`window.__HIVETERRA_GLOBE__.getState()`);
    assert.equal(returnedState.roundTripFrom, 'landscape');
    assert.equal(returnedState.selected?.region, true);
    assert(Math.abs(returnedState.view.lat - 42.4306) < 0.05);
    assert(Math.abs(returnedState.view.lon - (-87.8024)) < 0.05);
    await saveShot(client, '05-roundtrip-returned-to-globe.png');

    // 3. Touch / Phone viewport smoke test (390x844) + touch pointer drag.
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/globe.html` });
    await waitUntil(
      () => client.eval(`Boolean(window.__HIVETERRA_GLOBE__ && window.__HIVETERRA_GLOBE__.getState().frames >= 1)`),
      15000,
      'mobile globe render'
    );
    await new Promise(r => setTimeout(r, 250));
    const beforeDrag = await client.eval(`window.__HIVETERRA_GLOBE__.getState().view`);
    await client.eval(`(() => {
      const stage = document.getElementById('globeStage');
      const r = stage.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      stage.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: cx, clientY: cy, bubbles: true }));
      stage.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'touch', clientX: cx + 65, clientY: cy - 25, bubbles: true }));
      stage.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'touch', clientX: cx + 65, clientY: cy - 25, bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 200));
    const afterDrag = await client.eval(`window.__HIVETERRA_GLOBE__.getState().view`);
    assert(Math.abs(afterDrag.lon - beforeDrag.lon) > 2 || Math.abs(afterDrag.lat - beforeDrag.lat) > 1, 'touch drag must orbit globe');
    const mobileOverflow = await client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(mobileOverflow <= 1, `mobile atlas must have no horizontal overflow (got ${mobileOverflow}px)`);
    await saveShot(client, '06-atlas-mobile-touch.png');

    assert.equal(consoleErrors.length, 0, 'Console errors:\n' + consoleErrors.join('\n'));
    assert.equal(pageErrors.length, 0, 'Page errors:\n' + pageErrors.join('\n'));

    console.log(JSON.stringify({
      status: 'PASS',
      desktopBackend: bootState.backend,
      streaming: bootState.streaming,
      cpuFallbackVerified: cpuState.backend === 'canvas2d',
      roundTripVerified: {
        arrivedFrom: arrivalState.handoff.from,
        returnedFrom: returnedState.roundTripFrom,
        returnedLat: Number(returnedState.view.lat.toFixed(4)),
        returnedLon: Number(returnedState.view.lon.toFixed(4))
      },
      mobileTouchOrbitDeltaDeg: Number((afterDrag.lon - beforeDrag.lon).toFixed(2)),
      mobileOverflowPx: mobileOverflow,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length
    }, null, 2));
  } finally {
    cleanup();
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
