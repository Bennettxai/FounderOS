#!/usr/bin/env python3
"""GLASS-SURFACE-FOUNDEROS-1218-R2: one sleek FounderOS glass surface for Cory.

Read-only. Serves one phone-first page at http://100.66.178.41:8891/ (Tailscale)
with four live panels and an embedded Hermes chat:

  PowerSports (TopRep Beta Client 1)  PS leads / quotes / sales / lane health. PS data only.
  Close CRM                            sold today + pipeline. PS and RV separate. Read only.
  Hermes                               embedded chat round trip + live jobs (card, lane, model, minutes).
  Ad Spend                             Meta spend today + month to date (read only) + OpenRouter spend today.

All data is read from the existing read-only stores and feeds; this process never
writes Close, never sends a customer message, never edits Meta or a budget, and
never prints a key. Any secret read here stays in memory.

Off switch: touch ~/nrc/glass-founderos-1218/OFF  -> every /api route answers 503.
Token gate: ~/nrc/glass-founderos-1218/token (0600). Requests need ?t=<token>
(or the gfs_token cookie the page sets). No token printed in any response or log.
Run: python3 surface_gateway.py [--port 8891]
"""
import json
import os
import re
import socketserver
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get("GLASS_ROOT") or os.path.dirname(HERE)
HOME = os.path.expanduser("~")
OFF = os.path.join(ROOT, "OFF")
TOKEN_FILE = os.path.join(ROOT, "token")
STATIC = os.path.join(HERE, "static")
CT = None  # filled below: America/Chicago fixed offset (CST, -06:00) like the other feeds

# ---- read-only sources (all on this box) ---------------------------------------------
PS_LEADS = os.path.join(HOME, "nrc/hermes-ps-leads-1214/run/out/index.json")
PS_LANES = os.path.join(HOME, "nrc/hermes-ps-lanes-1214/run/out/index.json")
JOBS = os.path.join(HOME, "nrc/founder-jobs-1218/run/out/jobs.json")
FUNNEL_DB = os.path.join(HOME, "nrc/private/one-surface/funnel.db")
SURFACE_DB = os.path.join(HOME, "nrc/private/one-surface/surface.db")
RUNNER_STATUS = os.path.join(HOME, "nrc/ccjobs/CC-RUNNER-STATUS.json")
HERMES_BRIDGE = "https://hermes-mcp.nrc-cortex-link.com/"
HERMES_ENV = os.path.join(HOME, ".config/nrc/hermes-remote-bridge.env")
OPENROUTER_ENV = os.path.join(HOME, ".config/nrc/openrouter.env")
OR_CREDITS = "https://openrouter.ai/api/v1/credits"
LOG = os.path.join(ROOT, "access.log")


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def ct_now():
    import datetime
    return datetime.datetime.utcnow() - datetime.timedelta(hours=6)


def _read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return default


def _age(path):
    try:
        return round(time.time() - os.path.getmtime(path), 1)
    except Exception:
        return None


def _kv(db, key, default=None):
    try:
        c = sqlite3.connect("file:%s?mode=ro" % db, uri=True, timeout=10)
        c.row_factory = sqlite3.Row
        try:
            r = c.execute("SELECT v FROM kv WHERE k=?", (key,)).fetchone()
            return json.loads(r["v"]) if r else default
        finally:
            c.close()
    except Exception:
        return default


def _num(v):
    try:
        return float(v)
    except Exception:
        return 0.0


# ---- panel builders (read-only) -------------------------------------------------------

def panel_powersports():
    """PowerSports as TopRep Beta Client 1: PS leads, quotes, sales, lane health. PS data only."""
    leads = _read_json(PS_LEADS, {}) or {}
    lanes = _read_json(PS_LANES, {}) or {}
    today = leads.get("today") or {}
    rows = leads.get("leads") or []
    # quotes = leads whose stage is Quoted (or has a quote on file); sales = stage Paid
    quoted = sum(1 for l in rows if str(l.get("quote") or "").strip() and str(l.get("stage", "")).lower() in ("quoted", "paid", "quote"))
    paid = sum(1 for l in rows if str(l.get("stage", "")).lower() == "paid")
    waiting = sum(1 for l in rows if l.get("waiting"))
    colors = lanes.get("colors") or {}
    out = {
        "client": "TopRep Beta Client 1",
        "name": "PowerSports",
        "lane": "ps",
        "today": {
            "leads": int(today.get("leads") or 0),
            "replies_in": int(today.get("replies_in") or 0),
            "sent": int(today.get("sent") or 0),
            "paid": int(today.get("paid") or 0),
        },
        "quotes_on_file": quoted,
        "paid": paid,
        "waiting_on_us": waiting,
        "leads_tracked": len(rows),
        "lane_health": {
            "lanes_total": int(lanes.get("count") or 0),
            "green": int(colors.get("green") or 0),
            "red": int(colors.get("red") or 0),
            "turn_on_total": int(lanes.get("turn_on_total") or 0),
            "turn_on_green": int(lanes.get("turn_on_green") or 0),
            "open_requests": int(lanes.get("open_requests") or 0),
            "open_lifelines": int(lanes.get("open_lifelines") or 0),
        },
        "as_of": leads.get("built_ct") or "",
        "lanes_as_of": lanes.get("built_ct") or "",
        "age_s": _age(PS_LEADS),
        "data_only": "ps",
        "note": "PowerSports data only; RV never blended in.",
    }
    return out


def panel_close():
    """Close CRM: sold today and pipeline, read only, PS and RV shown separately."""
    f = _read_json_or_kv("funnel") or {}
    rows = f.get("rows") or []
    today_str = ct_now().strftime("%Y-%m-%d")
    lanes = {
        "ps": {"created_today": 0, "sold_today": 0, "pipeline_open": 0, "paid_total": 0},
        "rv": {"created_today": 0, "sold_today": 0, "pipeline_open": 0, "paid_total": 0},
    }
    for r in rows:
        ln = r.get("lane")
        if ln not in lanes:
            continue
        st = r.get("stages") or {}
        paid = (st.get("paid") or {}).get("s") == "yes"
        pipeline = (st.get("quote_sent") or {}).get("s") == "yes" or (st.get("first_touch") or {}).get("s") == "yes"
        created = str(r.get("created") or "")[:10]
        if created == today_str:
            lanes[ln]["created_today"] += 1
        if paid:
            lanes[ln]["paid_total"] += 1
            if created == today_str:
                lanes[ln]["sold_today"] += 1
        if pipeline and not paid:
            lanes[ln]["pipeline_open"] += 1
    # the funnel payload already carries totals; surface them when present
    tot = f.get("totals") or {}
    return {
        "source": "Close CRM (read only)",
        "as_of": f.get("as_of") or "",
        "close_total_results": f.get("close_total_results"),
        "window_days": f.get("window_days"),
        "ps": lanes["ps"],
        "rv": lanes["rv"],
        "totals": tot,
        "note": "Read only. PS and RV are separate. No writes to Close.",
    }


def _read_json_or_kv(name):
    """Panel payload stored under kv[name] in funnel.db (written by one-surface funnel.py)."""
    return _kv(FUNNEL_DB, name)


def panel_ads():
    """Ad Spend: Meta spend today + month to date (read only) + OpenRouter spend today."""
    f = _read_json_or_kv("ads") or {}
    days = f.get("days") or []
    today = None
    mtd = 0.0
    today_str = ct_now().strftime("%Y-%m-%d")
    ym = today_str[:7]
    for d in days:
        sp = _num(d.get("spend"))
        if str(d.get("day", ""))[:10] == today_str:
            today = sp
        if str(d.get("day", ""))[:7] == ym:
            mtd += sp
    meta = f.get("lanes") or {}
    or_day = openrouter_today()
    return {
        "meta": {
            "today": round(today, 2) if today is not None else None,
            "exact_today": today is not None,
            "month_to_date": round(mtd, 2),
            "as_of": f.get("as_of") or f.get("spend_as_of") or "",
            "lanes": meta,
            "active_ads": int(((meta.get("rv") or {}).get("active_ads") or 0) + ((meta.get("ps") or {}).get("active_ads") or 0)),
            "note": f.get("spend_err") and ("Meta read error: %s" % f.get("spend_err")) or "",
        },
        "openrouter": or_day,
        "read_only": True,
    }


def _secret_env(path, key):
    """One value from a 0600 env file, never printed or logged."""
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line.startswith(key + "="):
                    return line.split("=", 1)[1].strip().strip("'\"")
    except Exception:
        pass
    return ""


def openrouter_today():
    key = _secret_env(OPENROUTER_ENV, "OPENROUTER_API_KEY")
    if not key:
        return {"today": None, "error": "no openrouter key on this box", "source": "openrouter credits API"}
    try:
        req = urllib.request.Request(OR_CREDITS, headers={"Authorization": "Bearer " + key, "User-Agent": "nrc-glass/1.0"})
        with urllib.request.urlopen(req, timeout=12) as r:
            d = json.loads(r.read().decode())
        total = (d.get("data") or {}).get("total_credits")
        used = (d.get("data") or {}).get("total_usage")
        today_spend = openrouter_spend_today()
        out = {"today": today_spend, "usage_total": used, "credits_total": total,
               "today_source": "balance log delta (deepseek-balance-1212/openrouter.jsonl)",
               "source": "openrouter credits API", "note": "today = credit used since 00:00 CT from the 30-min balance log; credits API itself has no per-day split"}
        if today_spend is None:
            out["note"] = "credits API has no per-day split; no balance log on this box"
        return out
    except Exception as e:
        return {"today": None, "error": type(e).__name__, "source": "openrouter credits API"}


BALANCE_LOG = os.path.join(HOME, "nrc/deepseek-balance-1212/openrouter.jsonl")


def openrouter_spend_today():
    """OpenRouter credit used since 00:00 America/Chicago, from the balance log deltas.

    The log is {ts, usd} samples every 30 min (usd = credit remaining).
    Spend in the day is the sum of drops between consecutive samples inside the day, plus
    the pro-rated drop from the last sample before midnight to the first sample after it.

    A top-up (usd jumps up, e.g. 0.84 -> 150.39) is NOT spend: the whole interval it lands
    in is split into the pre-top-up part and the post-top-up part by the sample before and
    after it; only the drop from the top-up sample itself to the next sample counts.
    A run of two identical samples inside the day (usd unchanged) contributes zero.
    Returns None when there is no log or fewer than two samples in the day.
    """
    rows = []
    try:
        with open(BALANCE_LOG) as f:
            for line in f:
                try:
                    r = json.loads(line)
                    if r.get("ts") is not None and r.get("usd") is not None:
                        rows.append((float(r["ts"]), float(r["usd"])))
                except Exception:
                    pass
    except OSError:
        return None
    if len(rows) < 2:
        return None
    rows.sort()
    import calendar
    t0 = calendar.timegm((ct_now().date().timetuple())) + 6 * 3600  # CT midnight = 06:00 UTC (CST)
    t1 = t0 + 86400
    spend = 0.0
    for (ta, ua), (tb, ub) in zip(rows, rows[1:]):
        if tb <= t0 or ta >= t1 or tb == ta:
            continue
        # how much of this interval lies inside today
        lo = max(ta, t0)
        hi = min(tb, t1)
        frac = max(0.0, hi - lo) / (tb - ta)
        if ub >= ua:
            # credit went up (top-up) or stayed flat: the credit added here is not spend.
            # sample after the top-up is at the higher level; spend resumes after it.
            continue
        spend += (ua - ub) * frac
    return round(spend, 2)


def panel_hermes_jobs():
    """Hermes live jobs: card, lane, model, minutes running."""
    j = _read_json(JOBS, {}) or {}
    running = []
    for r in (j.get("running") or [])[:40]:
        running.append({
            "card": r.get("card") or r.get("job") or "",
            "job": r.get("job") or "",
            "lane": r.get("lane") or "normal",
            "model": r.get("model") or "",
            "minutes": r.get("minutes"),
            "state": r.get("state") or "running",
        })
    return {
        "running": running,
        "running_count": int(j.get("running_count") or len(running)),
        "queue_len": int(j.get("queue_len") or 0),
        "cap": j.get("cap"),
        "as_of": j.get("as_of_ct") or j.get("built_ct") or "",
        "age_s": _age(JOBS),
        "source": "Hermes live jobs (founder-jobs-1218 snapshot)",
    }


def _hermes_token():
    return _secret_env(HERMES_ENV, "HERMES_REMOTE_TOKEN")


def hermes_ticket(ticket, timeout=90):
    tok = _hermes_token()
    if not tok:
        return {"ok": False, "error": "hermes bridge token missing"}

    def rpc(method, params=None, rid=1):
        body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}).encode()
        req = urllib.request.Request(HERMES_BRIDGE, data=body, headers={
            "Authorization": "Bearer " + tok, "content-type": "application/json",
            "accept": "application/json, text/event-stream", "User-Agent": "nrc-glass/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            b = r.read().decode()
        if b.startswith("event:") or "data:" in b[:20]:
            b = [l[5:].strip() for l in b.splitlines() if l.startswith("data:")][-1]
        return json.loads(b)

    try:
        rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                           "clientInfo": {"name": "nrc-glass-surface", "version": "1"}})
        j = rpc("tools/call", {"name": "ask_hermes", "arguments": {"message": "status", "ticket": ticket}}, 2)
        res = (j.get("result") or {})
        text = ""
        for c in (res.get("content") or []):
            if c.get("type") == "text":
                text += c.get("text") or ""
        if not text:
            text = json.dumps(j)[:500]
        return {"ok": True, "reply": text, "ticket": ticket, "raw_type": "mcp"}
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "error": type(e).__name__}


def hermes_rpc(message, timeout=90):
    """One ask_hermes round trip through the live bridge (same path ask_live.py uses)."""
    tok = _hermes_token()
    if not tok:
        return {"ok": False, "error": "hermes bridge token missing"}

    def rpc(method, params=None, rid=1):
        body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}).encode()
        req = urllib.request.Request(HERMES_BRIDGE, data=body, headers={
            "Authorization": "Bearer " + tok, "content-type": "application/json",
            "accept": "application/json, text/event-stream", "User-Agent": "nrc-glass/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            b = r.read().decode()
        if b.startswith("event:") or "data:" in b[:20]:
            b = [l[5:].strip() for l in b.splitlines() if l.startswith("data:")][-1]
        return json.loads(b)

    try:
        rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                           "clientInfo": {"name": "nrc-glass-surface", "version": "1"}})
        j = rpc("tools/call", {"name": "ask_hermes", "arguments": {"message": message}}, 2)
        # MCP tool result: {"result":{"content":[{"text":"..."}]}}
        res = (j.get("result") or {})
        text = ""
        for c in (res.get("content") or []):
            if c.get("type") == "text":
                text += c.get("text") or ""
        if not text:
            text = json.dumps(j)[:500]
        return {"ok": True, "reply": text, "raw_type": "mcp"}
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "error": type(e).__name__}


# ---- HTTP ---------------------------------------------------------------------------

def _token():
    try:
        return open(TOKEN_FILE).read().strip()
    except Exception:
        return ""


def _log(line):
    try:
        with open(LOG, "a") as f:
            f.write("%s %s\n" % (now_iso(), line))
    except Exception:
        pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
            ctype = "application/json"
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _authorized(self, q):
        tok = _token()
        if not tok:
            return False
        supplied = (q.get("t") or [""])[0]
        if not supplied:
            ck = self.headers.get("Cookie") or ""
            m = re.search(r"(?:^|;\s*)gfs_token=([^;]+)", ck)
            supplied = m.group(1) if m else ""
        import hmac
        return bool(supplied) and hmac.compare_digest(supplied, tok)

    def _off(self):
        return os.path.exists(OFF)

    def do_GET(self):
        u = urlparse(self.path)
        p = u.path
        q = parse_qs(u.query)
        if p.startswith("/api/"):
            return self._api(p, q)
        # static: a bare "/" without a token still loads the shell (it asks for the token or reads the cookie)
        return self._static(p)

    def do_HEAD(self):
        return self.do_GET()

    def _static(self, p):
        name = {"": "index.html", "/": "index.html", "/index.html": "index.html",
                "/app.js": "app.js", "/app.css": "app.css"}.get(p)
        if not name:
            return self._send(404, {"error": "not found"})
        f = os.path.join(STATIC, name)
        try:
            body = open(f, "rb").read()
        except OSError:
            return self._send(404, {"error": "not found"})
        ct = {"index.html": "text/html; charset=utf-8", "app.js": "application/javascript",
              "app.css": "text/css"}[name]
        return self._send(200, body, ct)

    def _api(self, p, q):
        if self._off():
            return self._send(503, {"off": True, "message": "glass surface switched off"})
        if not self._authorized(q):
            return self._send(401, {"error": "token required"})
        try:
            if p == "/api/health":
                return self._send(200, {"ok": True, "at": now_iso(), "panels": ["powersports", "close", "hermes_jobs", "ads"]})
            if p == "/api/powersports":
                return self._send(200, panel_powersports())
            if p == "/api/close":
                return self._send(200, panel_close())
            if p == "/api/ads":
                return self._send(200, panel_ads())
            if p == "/api/hermes/jobs":
                return self._send(200, panel_hermes_jobs())
            if p == "/api/all":
                return self._send(200, {
                    "at": now_iso(),
                    "powersports": panel_powersports(),
                    "close": panel_close(),
                    "ads": panel_ads(),
                    "hermes_jobs": panel_hermes_jobs(),
                })
            return self._send(404, {"error": "not found"})
        except Exception as e:
            _log("api error %s %s" % (p, type(e).__name__))
            return self._send(500, {"error": type(e).__name__})

    def do_POST(self):
        u = urlparse(self.path)
        p = u.path
        q = parse_qs(u.query)
        if p != "/api/hermes/chat":
            return self._send(405, {"error": "GET and this one POST only"})
        if self._off():
            return self._send(503, {"off": True})
        if not self._authorized(q):
            return self._send(401, {"error": "token required"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(n, 8192)).decode() or "{}")
        except Exception:
            return self._send(400, {"error": "bad json"})
        msg = str(body.get("message") or "").strip()[:2000]
        if not msg:
            return self._send(400, {"error": "message required"})
        t0 = time.time()
        if body.get("ticket"):
            r = hermes_ticket(str(body.get("ticket"))[:80])
        else:
            r = hermes_rpc(msg)
        r["seconds"] = round(time.time() - t0, 1)
        r["asked"] = msg[:200]
        if r.get("ok"):
            m = re.search(r'ticket "([A-Za-z0-9_]+)"', r.get("reply") or "")
            if m:
                r["ticket"] = m.group(1)
                r["pending"] = True
        _log("hermes_chat roundtrip ok=%s seconds=%s" % (r.get("ok"), r.get("seconds")))
        return self._send(200 if r.get("ok") else 502, r)

    def do_PUT(self):
        return self._send(405, {"error": "read only"})

    do_DELETE = do_PUT
    do_PATCH = do_PUT


def main():
    port = 8891
    for i, a in enumerate(sys.argv):
        if a == "--port" and i + 1 < len(sys.argv):
            port = int(sys.argv[i + 1])
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    _log("gateway start port=%s" % port)
    srv.serve_forever()


if __name__ == "__main__":
    main()
