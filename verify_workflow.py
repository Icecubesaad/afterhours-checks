"""Install playwright, then run python verify_workflow.py. Add --live for the published preview."""
import os,sys,threading,http.server,json,tempfile
from functools import partial
from pathlib import Path as P
from playwright.sync_api import sync_playwright,expect
class Handler(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(P(__file__).resolve().parent)))
threading.Thread(target=server.serve_forever,daemon=True).start()
n='Afterhours'
with tempfile.TemporaryDirectory() as temp:
 url='http://127.0.0.1:'+str(server.server_port)+'/'
 if '--live' in sys.argv:
  url='https://icecubesaad.github.io/afterhours-checks/'
 with sync_playwright() as pl:
  b=pl.chromium.launch(channel=os.getenv('PW_CHANNEL') or None,headless=True)
  for w in [1440,390]:
   p=b.new_page(viewport={'width':w,'height':920},device_scale_factor=1)
   errors=[]
   p.on('pageerror',lambda ex:errors.append(str(ex)[:140]))
   p.on('response',lambda r: print('asset',r.status,r.url[:120]) if r.status>=400 and '/api/' not in r.url else None)
   p.set_default_timeout(20000)
   p.goto(url)
   def snap(l):
    p.wait_for_timeout(300)
    p.screenshot(path=str(P(os.getenv('PROOF_DIR',temp),f'{n}-{l}-{w}.png')),animations='disabled')
    assert p.evaluate('document.documentElement.scrollWidth')<=w+1
   try:
    p.click('#runQueue')
    expect(p.locator('#queueMeter')).to_have_js_property('value',1,timeout=13000)
    p.click('#runQueue')
    expect(p.locator('#runQueue')).to_have_text('Continue queue')
    storage="JSON.parse(localStorage['afterhours.notebook.v1']).records"
    first=p.evaluate(storage)["checkout-rounding"]["checkpointId"]
    p.reload()
    expect(p.locator('#runQueue')).to_have_text('Continue queue')
    p.click('#runQueue')
    expect(p.locator('#runQueue')).to_have_text('Export all reports',timeout=25000)
    rows=p.evaluate(storage)
    assert len(rows)==3 and rows["checkout-rounding"]["checkpointId"]==first
    assert all(len(r["runs"]["original"])==2 and r['runs']['corrected']['passed'] for r in rows.values())
    p.locator('#runQueue').scroll_into_view_if_needed()
    snap('proof')
    with p.expect_download() as dl:p.click('#runQueue')
    s=P(dl.value.path()).read_text(encoding='utf8')
    assert all(r['checkpointId'] in s for r in rows.values())

    expect(p.locator('#queueNote')).to_contain_text('2 reproduced twice')

    assert not errors,errors
    print(n,w,'verified',flush=True)
   except:
    print(errors,p.locator('body').inner_text()[:1300],flush=True)
    raise
   p.close()
  b.close()
 server.shutdown()
