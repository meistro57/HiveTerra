"""Optional actual browser test, with WebGL and forced Canvas fallback."""
import functools
import http.server
import os
from pathlib import Path
import shutil
import threading
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parent.parent/"HiveTerra"

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            with sync_playwright() as p:
                options={"headless":True}
                exe=os.environ.get("CHROMIUM_BIN") or shutil.which("chromium")
                if exe: options["executable_path"]=exe
                browser=p.chromium.launch(**options)
                for fallback in (False,True):
                    page=browser.new_page(viewport={"width":412,"height":915},is_mobile=True,has_touch=True)
                    errors=[]
                    page.on("pageerror",lambda exc:errors.append(str(exc)))
                    if fallback:
                        page.add_init_script("""const orig=HTMLCanvasElement.prototype.getContext;
                          HTMLCanvasElement.prototype.getContext=function(name,...args){
                            if(name==='webgl'||name==='webgl2')return null;
                            return orig.call(this,name,...args);
                          };""")
                    page.goto(f"http://127.0.0.1:{server.server_port}/globe.html")
                    page.wait_for_function("document.querySelector('#globeLoading').hidden")
                    if fallback: assert "Canvas2D fallback" in page.locator("#rendererStatus").inner_text()
                    page.locator("#focusRegion").click()
                    page.wait_for_function("document.querySelector('#selectionReadout').textContent.includes('Illinois Beach')")
                    assert "3.5" in page.locator("#zoomReadout").inner_text()
                    page.locator("#resetView").click()
                    page.locator("#selectCenter").click()
                    assert "No local simulation" in page.locator("#regionStatus").inner_text()
                    page.locator("#globeStage").focus();page.keyboard.press("ArrowRight")
                    page.locator("#openRegion").click()
                    page.wait_for_function("document.querySelector('#projectReadout').textContent.includes('Illinois Beach')")
                    assert page.locator("#mode").is_disabled()
                    assert not errors,errors
                    page.close()
                browser.close()
        finally:
            server.shutdown();thread.join()
    print("Globe browser smoke passed: mobile viewport, renderer, forced fallback, orbit/selection and actual regional handoff.")

if __name__=="__main__":main()
