"""OpenRoute Maps server: serves the web app and a keyless NDW live-traffic feed.

Standard library only, so Render needs no dependencies.
"""
import gzip
import json
import os
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://opendata.ndw.nu/"
SPEED_URLS = [
    BASE + "snelheden_en_intensiteiten_meetgegevens.xml.gz",
    BASE + "trafficspeed.xml.gz",
]
SITE_URLS = [
    BASE + "snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz",
    BASE + "measurement_current.xml.gz",
]
REFRESH_SECONDS = int(os.environ.get("TRAFFIC_REFRESH", "60"))
SITES_TTL = 6 * 3600
PUBLIC = Path(__file__).parent / "public"
UA = "OpenRouteMaps/1.0 (open-source school project)"


def local(tag):
    return tag.rsplit("}", 1)[-1]


def iter_records(stream, name):
    for _, el in ET.iterparse(stream, events=("end",)):
        if local(el.tag) == name:
            yield el
            el.clear()


def parse_sites(stream):
    sites = {}
    for rec in iter_records(stream, "measurementSiteRecord"):
        sid, lat, lon = rec.get("id"), None, None
        for e in rec.iter():
            n = local(e.tag)
            if n == "latitude" and lat is None and e.text:
                lat = float(e.text)
            elif n == "longitude" and lon is None and e.text:
                lon = float(e.text)
        if sid and lat is not None and lon is not None:
            sites[sid] = (lon, lat)
    return sites


def parse_speeds(stream):
    out = {}
    for rec in iter_records(stream, "siteMeasurements"):
        ref, speeds = None, []
        for e in rec.iter():
            n = local(e.tag)
            if n == "measurementSiteReference":
                ref = e.get("id")
            elif n == "averageVehicleSpeed":
                for s in e.iter():
                    if local(s.tag) == "speed" and s.text:
                        try:
                            v = float(s.text)
                        except ValueError:
                            continue
                        if 0 <= v <= 250:
                            speeds.append(v)
        if ref and speeds:
            out[ref] = sum(speeds) / len(speeds)
    return out


def open_gz(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
    resp = urllib.request.urlopen(req, timeout=90)
    return gzip.GzipFile(fileobj=resp)


def first_working(urls, parser):
    last = None
    for url in urls:
        try:
            with open_gz(url) as f:
                data = parser(f)
            if data:
                return data, url
        except Exception as exc:  # try the next source
            last = exc
    raise RuntimeError(f"no usable source: {last}")


class Traffic:
    def __init__(self):
        self.lock = threading.Lock()
        self.sites, self.sites_at = {}, 0.0
        self.raw = self.gz = b'{"points":[],"updated":null}'
        self.status = {"ok": False, "error": "starting", "points": 0, "updated": None}

    def refresh(self):
        if not self.sites or time.time() - self.sites_at > SITES_TTL:
            self.sites, _ = first_working(SITE_URLS, parse_sites)
            self.sites_at = time.time()
        speeds, src = first_working(SPEED_URLS, parse_speeds)
        pts = []
        for sid, v in speeds.items():
            loc = self.sites.get(sid)
            if loc:
                pts.append([round(loc[0], 5), round(loc[1], 5), round(v)])
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        raw = json.dumps({"updated": stamp, "source": src, "points": pts}, separators=(",", ":")).encode()
        with self.lock:
            self.raw, self.gz = raw, gzip.compress(raw, 6)
            self.status = {"ok": True, "error": None, "points": len(pts), "updated": stamp}

    def loop(self):
        while True:
            try:
                self.refresh()
            except Exception as exc:
                with self.lock:
                    self.status = {**self.status, "ok": False, "error": str(exc)[:200]}
            time.sleep(REFRESH_SECONDS)


TRAFFIC = Traffic()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(PUBLIC), **k)

    def log_message(self, fmt, *args):
        if "/healthz" not in self.path:
            super().log_message(fmt, *args)

    def send_json(self, body, gz=None, status=200, cache="public, max-age=30"):
        use_gz = gz is not None and "gzip" in self.headers.get("Accept-Encoding", "")
        payload = gz if use_gz else body
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", cache)
        if use_gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/healthz":
            return self.send_json(b'{"ok":true}', cache="no-store")
        if path == "/api/traffic":
            with TRAFFIC.lock:
                raw, gz = TRAFFIC.raw, TRAFFIC.gz
            return self.send_json(raw, gz)
        if path == "/api/status":
            with TRAFFIC.lock:
                body = json.dumps(TRAFFIC.status).encode()
            return self.send_json(body, cache="no-store")
        return super().do_GET()

    def end_headers(self):
        if self.path.split("?", 1)[0] in ("/", "/index.html", "/sw.js"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    threading.Thread(target=TRAFFIC.loop, daemon=True).start()
    port = int(os.environ.get("PORT", "10000"))
    print(f"Serving on 0.0.0.0:{port}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
