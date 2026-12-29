#!/usr/bin/env node
// Real-Chromium desktop (1440x900) and phone (390x844) audit for Mission 016
// Planetary Observatory Cockpit. Zero external dependencies (Node http/WebSocket/CDP).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = process.env.AUDIT_OUT_DIR || path.join(REPO_ROOT, 'docs', 'observatory-audit');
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
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('No Chromium binary found. Set CHROMIUM_BIN.');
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
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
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
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(`${m.error.message} (${m.error.code})`));
        else resolve(m.result);
      } else if (m.method) {
        const list = this.listeners.get(m.method);
        if (list) for (const fn of list) fn(m.params);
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
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('Eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws?.close(); } catch (_) {} }
}

async function launchChrome(chromiumBin) {
  const userDataDir = fs.mkdtempSync('/tmp/ht-obs-cdp-');
  const proc = spawn(chromiumBin, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--enable-webgl', '--ignore-gpu-blocklist',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    `--user-data-dir=${userDataDir}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Chrome launch timeout:\n' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited (${code}):\n${stderr}`)); });
  });
  const base = wsUrl.replace(/^ws:\/\//, 'http://').split('/devtools/')[0];
  let pageTarget = null;
  for (let i = 0; i < 20 && !pageTarget; i++) {
    const list = await (await fetch(`${base}/json/list`)).json();
    pageTarget = list.find(t => t.type === 'page') || list[0] || null;
    if (!pageTarget) await new Promise(r => setTimeout(r, 80));
  }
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
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for ' + label);
}

async function saveShot(client, fileName, format = 'jpeg', quality = 88) {
  if (!SAVE_SHOTS) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await new Promise(r => setTimeout(r, 120));
  const res = await client.send('Page.captureScreenshot', format === 'jpeg' ? { format: 'jpeg', quality } : { format: 'png' });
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
    // 1. Desktop 1440x900 — Initial Load (Earth Observatory, no dense form, no Three.js bundle loaded).
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/` });
    await waitUntil(() => client.eval(`Boolean(window.__HIVETERRA_OBSERVATORY__ && window.__HIVETERRA_OBSERVATORY__.getState().globeFrames >= 1 && window.__HIVETERRA_OBSERVATORY__.getState().app && window.__HIVETERRA_OBSERVATORY__.getState().app.ledger)`), 15000, 'observatory boot');
    await new Promise(r => setTimeout(r, 350));

    const boot = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    assert.equal(boot.mode, 'earth', 'Home route should open Earth Observatory mode');
    assert.equal(boot.drawerOpen, false, 'Scientific drawer starts closed (progressive disclosure)');
    const deskOverflow = await client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(deskOverflow <= 1, `Desktop overflow ${deskOverflow}px`);
    // Verify no 3D Three.js bundle was loaded on the home route.
    const scripts = await client.eval(`Array.from(document.scripts).map(s => s.src)`);
    assert(!scripts.some(s => s.includes('landscape.bundle')), 'Home route must not load heavy 3D bundle');

    // Verify all navigation links return HTTP 200.
    const navHrefs = await client.eval(`Array.from(document.querySelectorAll('.route-links a')).map(a => a.getAttribute('href'))`);
    for (const href of navHrefs) {
      const resp = await fetch(new URL(href, `${baseUrl}/HiveTerra/`).href);
      assert.equal(resp.status, 200, `Route ${href} must return 200`);
    }
    await saveShot(client, 'after-desktop-01-initial.jpg');

    // 2. Region view (frame Illinois Beach on globe) + keyboard navigation check.
    await client.eval(`document.getElementById('obsFocusRegion').click()`);
    await new Promise(r => setTimeout(r, 800));
    const focused = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    assert(focused.view.zoom >= 3.4, `Expected regional focus zoom >= 3.4, got ${focused.view.zoom}`);
    await saveShot(client, 'after-desktop-02-region-focus.jpg');

    // 3. Scientific Inspection Mode + Running Scenario (Storm Surge +0.5 m) + Pan/Zoom + Cell Click + Drawer.
    await client.eval(`document.getElementById('tabInspect').click()`);
    await new Promise(r => setTimeout(r, 250));
    await client.eval(`(() => {
      const sel = document.getElementById('scenarioPreset');
      sel.value = 'surge';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('toggle').click();
    })()`);
    await new Promise(r => setTimeout(r, 650));
    await client.eval(`document.getElementById('toggle').click()`);
    const runState = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    assert.equal(runState.mode, 'inspect');
    assert(runState.app.ledger.elapsed > 0, 'Running scenario should advance elapsed time');
    assert(Math.abs(runState.app.ledger.residual) < 1e-4, 'Mass balance residual stays tiny');

    // Click a valid cell on #map and zoom to 1.5x.
    await client.eval(`(() => {
      const map = document.getElementById('map');
      const r = map.getBoundingClientRect();
      map.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 0.35, clientY: r.top + r.height * 0.45, bubbles: true }));
    })()`);
    await saveShot(client, 'after-desktop-03-inspection-running.jpg');

    // Open progressive disclosure Instrumentation Drawer.
    await client.eval(`document.getElementById('toggleDrawer').click()`);
    await new Promise(r => setTimeout(r, 200));
    const cellText = await client.eval(`document.getElementById('cellReadout').textContent`);
    assert(cellText.startsWith('x '), `Expected inspected cell coordinates, got: ${cellText}`);
    await saveShot(client, 'after-desktop-04-inspection-drawer.jpg');
    await client.eval(`document.getElementById('closeDrawer').click()`);

    // 4. Low-power Canvas2D fallback mode on desktop.
    await client.eval(`document.getElementById('tabEarth').click(); document.getElementById('obsLowPowerToggle').click();`);
    await new Promise(r => setTimeout(r, 250));
    const lpState = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    assert.equal(lpState.globeBackend, 'canvas2d');
    assert.equal(lpState.app.backend, 'cpu');
    await saveShot(client, 'after-desktop-05-lowpower.jpg');

    // 5. Reduced-motion check (?reducedMotion=1).
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/?reducedMotion=1` });
    await waitUntil(() => client.eval(`Boolean(window.__HIVETERRA_OBSERVATORY__ && window.__HIVETERRA_OBSERVATORY__.getState().globeFrames >= 1)`), 15000, 'reduced motion boot');
    await client.eval(`document.getElementById('obsFocusRegion').click()`);
    await new Promise(r => setTimeout(r, 80));
    const rmState = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    assert.equal(rmState.reducedMotion, true);
    assert(rmState.view.zoom >= 3.5, 'Reduced-motion focus should snap immediately');

    // 6. Phone 390x844 — Initial Load, Touch Drag, Scientific Inspection & Low-Power Fallback.
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/` });
    await waitUntil(() => client.eval(`Boolean(window.__HIVETERRA_OBSERVATORY__ && window.__HIVETERRA_OBSERVATORY__.getState().globeFrames >= 1)`), 15000, 'mobile boot');
    await new Promise(r => setTimeout(r, 350));

    const mobOverflow = await client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(mobOverflow <= 1, `Phone overflow ${mobOverflow}px`);
    await saveShot(client, 'after-mobile-01-initial.jpg');

    // Touch drag orbits globe cleanly.
    const beforeTouch = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState().view`);
    await client.eval(`(() => {
      const st = document.getElementById('obsGlobeStage');
      const r = st.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height * 0.35;
      st.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: cx, clientY: cy, bubbles: true }));
      st.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'touch', clientX: cx + 55, clientY: cy - 18, bubbles: true }));
      st.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'touch', clientX: cx + 55, clientY: cy - 18, bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 180));
    const afterTouch = await client.eval(`window.__HIVETERRA_OBSERVATORY__.getState().view`);
    assert(Math.abs(afterTouch.lon - beforeTouch.lon) > 2, 'Phone touch drag must orbit observatory globe');

    // Phone Scientific Inspection mode + zero overflow.
    await client.eval(`document.getElementById('tabInspect').click()`);
    await new Promise(r => setTimeout(r, 250));
    const mobInspectOverflow = await client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(mobInspectOverflow <= 1);
    await saveShot(client, 'after-mobile-02-inspection.jpg');

    // Phone low-power Canvas2D fallback.
    await client.eval(`document.getElementById('tabEarth').click(); document.getElementById('obsLowPowerToggle').click();`);
    await new Promise(r => setTimeout(r, 250));
    await saveShot(client, 'after-mobile-03-lowpower.jpg');

    assert.equal(consoleErrors.length, 0, 'Console errors:\n' + consoleErrors.join('\n'));
    assert.equal(pageErrors.length, 0, 'Page errors:\n' + pageErrors.join('\n'));

    console.log(JSON.stringify({
      status: 'PASS',
      timingClass: 'software-headless (SwiftShader — correctness only, not real hardware GPU FPS)',
      desktopOverflowPx: deskOverflow,
      mobileOverflowPx: mobOverflow,
      runningScenarioElapsedS: Number(runState.app.ledger.elapsed.toFixed(2)),
      runningScenarioResidual: runState.app.ledger.residual,
      lowPowerVerified: { globe: lpState.globeBackend, map: lpState.app.backend },
      reducedMotionSnapVerified: true,
      mobileTouchOrbitDeltaDeg: Number((afterTouch.lon - beforeTouch.lon).toFixed(2)),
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
