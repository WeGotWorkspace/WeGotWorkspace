"""Cookie-copy spike: which cookies does iOS copy into a Home Screen web app?"""
import http.server, ssl, sys, json, datetime, threading
from http.cookies import SimpleCookie

# name: (path, samesite, httponly, persistent, secure)
VARIANTS = {
    "b_root_lax_http":      ("/", "Lax", True, True, True),
    "c_root_strict_http":   ("/", "Strict", True, True, True),
    "d_auth_strict_http":   ("/api/v1/auth", "Strict", True, True, True),  # = wgw_refresh today
    "e_auth_lax_http":      ("/api/v1/auth", "Lax", True, True, True),
    "f_root_lax_session":   ("/", "Lax", True, False, True),
    "g_root_strict_nosec":  ("/", "Strict", True, True, False),
    "h_auth_strict_nosec":  ("/api/v1/auth", "Strict", True, True, False),  # = wgw_refresh on http
}
JS_VARIANTS = ["a_root_lax_js"]
ALL = JS_VARIANTS + list(VARIANTS)

PAGE = """<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CookieSpike</title><link rel="manifest" href="/manifest.webmanifest">
<style>body{font:15px -apple-system,system-ui;padding:50px 16px}button{font:inherit;padding:8px 12px;margin:4px 4px 4px 0}
td{padding:2px 6px;border-bottom:1px solid #ddd}.y{color:#080;font-weight:600}.n{color:#b00}</style></head><body>
<div id="mode"></div>
<button onclick="setAll()">1. Set cookies</button><button onclick="check()">2. Check</button>
<div id="launch"></div><table id="t"></table>
<script>
const ALL=%s;
document.getElementById('mode').textContent='standalone='+navigator.standalone+' scheme='+location.protocol+' ua iOS '+(navigator.userAgent.match(/OS ([0-9_]+)/)||[])[1];
const L=%s; document.getElementById('launch').textContent='cookies on page request: '+(L.length?L.join(', '):'(none)');
async function setAll(){document.cookie='a_root_lax_js=1; path=/; max-age=31536000; samesite=lax'+(location.protocol==='https:'?'; secure':'');
 await fetch('/set',{method:'POST',credentials:'same-origin'}); check();}
async function check(){const r1=await (await fetch('/check',{credentials:'same-origin'})).json();
 const r2=await (await fetch('/api/v1/auth/check',{credentials:'same-origin'})).json();
 const seen=new Set([...r1,...r2]);
 document.getElementById('t').innerHTML=ALL.map(n=>'<tr><td>'+n+'</td><td class="'+(seen.has(n)?'y">yes':'n">no')+'</td></tr>').join('');}
check();
</script></body></html>"""

MANIFEST = {"name": "CookieSpike", "short_name": "CookieSpike", "start_url": "/", "scope": "/", "id": "/", "display": "standalone"}

class H(http.server.BaseHTTPRequestHandler):
    def names(self):
        c = SimpleCookie(); c.load(self.headers.get("Cookie", ""))
        return sorted(k for k in c if k in ALL)
    def send(self, code, body, ctype, extra=()):
        b = body.encode(); self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store"); [self.send_header(k, v) for k, v in extra]
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        p = self.path.split("?")[0]
        print(datetime.datetime.now().strftime("%H:%M:%S"), self.server.server_port, "GET", self.path, "cookies:", self.names(), "UA-standalone?", flush=True)
        if p == "/": self.send(200, PAGE % (json.dumps(ALL), json.dumps(self.names())), "text/html; charset=utf-8")
        elif p == "/manifest.webmanifest": self.send(200, json.dumps(MANIFEST), "application/manifest+json")
        elif p in ("/check", "/api/v1/auth/check"): self.send(200, json.dumps(self.names()), "application/json")
        else: self.send(404, "nf", "text/plain")
    def do_POST(self):
        print(datetime.datetime.now().strftime("%H:%M:%S"), self.server.server_port, "POST", self.path, flush=True)
        hdrs = []
        for n, (path, ss, ho, persist, sec) in VARIANTS.items():
            v = f"{n}=1; Path={path}; SameSite={ss}"
            if ho: v += "; HttpOnly"
            if persist: v += "; Max-Age=31536000"
            if sec and self.server.https: v += "; Secure"
            hdrs.append(("Set-Cookie", v))
        self.send(204 if False else 200, "{}", "application/json", hdrs)
    def log_message(self, *a): pass

def serve(port, https):
    s = http.server.ThreadingHTTPServer(("127.0.0.1", port), H); s.https = https
    if https:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain("cert.pem", "key.pem")
        s.socket = ctx.wrap_socket(s.socket, server_side=True)
    s.serve_forever()

threading.Thread(target=serve, args=(5398, False), daemon=True).start()
serve(5397, True)
