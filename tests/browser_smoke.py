"""Real browser smoke check: python3 tests/browser_smoke.py.
Optional dependency: playwright + Chromium, local HTTP only.
"""
import functools
import http.server
import json
import os
import shutil
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent / "HiveTerra"

def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as p:
                browser_path = os.environ.get("CHROMIUM_BIN") or shutil.which("chromium") or shutil.which("chromium-browser")
                options = {"headless": True}
                if browser_path:
                    options["executable_path"] = browser_path
                browser = p.chromium.launch(**options)
                page = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
                errors, dialogs = [], []
                page.on("pageerror", lambda error: errors.append(str(error)))
                def on_dialog(dialog):
                    dialogs.append(dialog.message)
                    dialog.dismiss()
                page.on("dialog", on_dialog)
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                page.wait_for_function("document.querySelector('#projectReadout').textContent.includes('Illinois Beach')")
                assert page.locator("#mode").is_disabled()
                assert page.locator("#targetLevel").input_value() == "176"
                assert "IGLD85" in page.locator("#provenanceReadout").inner_text()
                page.locator("#scenarioPreset").select_option("surge")
                assert page.locator("#targetLevel").input_value() == "176.5"
                page.locator("#scenarioPreset").select_option("ice-melt")
                assert page.locator("#targetLevel").input_value() == "176.8"
                assert "Great Lakes" in page.locator("#scenarioNote").inner_text()
                page.locator("#terrainPreset").select_option("synthetic")
                page.wait_for_function("document.querySelector('#projectReadout').textContent.includes('Synthetic saddle demo')")
                page.locator("#map").tap()
                assert page.locator("#cellReadout").inner_text().startswith("x ")
                assert page.locator("#volumeReadout").inner_text() != "0 m3", "initial water was not drawn/loaded"
                page.locator("#step").click()
                assert page.locator("#elapsed").inner_text() == "1 s"
                assert abs(float(page.locator("#residualReadout").inner_text().split()[0])) < 1e-5
                page.locator("#toggle").click()
                page.wait_for_function("document.querySelector('#elapsed').textContent !== '1 s'")
                page.locator("#toggle").click()
                page.locator("#reset").click()
                assert page.locator("#elapsed").inner_text() == "0 s"
                fixture = {"format": "hiveterra-grid-v1", "name": "Smoke lake", "units": "m",
                    "verticalDatum": "synthetic test datum", "cellSize": 10, "cols": 3, "rows": 3,
                    "elevation": [0,0,0,0,2,0,0,0,0], "mask": [0,1,1,1,1,1,1,1,1]}
                page.locator("#terrainFile").set_input_files({
                    "name":"lake.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()})
                page.wait_for_function("document.querySelector('#projectReadout').textContent.includes('Smoke lake')")
                page.locator("#mode").select_option("lake")
                # Source cell remains excluded in actual rendered canvas.
                color = page.locator("#map").evaluate("c => Array.from(c.getContext('2d').getImageData(8, 8, 1, 1).data)")
                assert color == [8,39,61,255], color
                page.locator("#view").select_option("speed")
                page.locator("#step").click()
                assert abs(float(page.locator("#residualReadout").inner_text().split()[0])) < 1e-5
                assert not errors and not dialogs, (errors, dialogs)
                browser.close()
        finally:
            server.shutdown()
            thread.join()
    print("Browser smoke passed: boot, mobile touch viewport, scenario presets, run/pause/step/reset, masked import, lake and speed view.")

if __name__ == "__main__":
    main()

