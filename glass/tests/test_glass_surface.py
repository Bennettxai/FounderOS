#!/usr/bin/env python3
"""GLASS-SURFACE-FOUNDEROS-1218-R2 tests: each panel returns live data, and the Hermes chat round trip works.

Live tests hit the running gateway at GLASS_URL (default http://127.0.0.1:8891) with the token in
~/nrc/glass-founderos-1218/token. No key or token is printed.

Run: python3 -m pytest ~/nrc/glass-founderos-1218/tests/test_glass_surface.py -q
  or: python3 ~/nrc/glass-founderos-1218/tests/test_glass_surface.py
"""
import json
import os
import sys
import time
import urllib.request

ROOT = os.path.expanduser("~/nrc/glass-founderos-1218")
GATEWAY = os.path.join(ROOT, "gateway")
sys.path.insert(0, GATEWAY)

BASE = os.environ.get("GLASS_URL", "http://127.0.0.1:8891").rstrip("/")


def _token():
    with open(os.path.join(ROOT, "token")) as f:
        return f.read().strip()


def api(path, method="GET", body=None, timeout=150):
    url = BASE + path + ("?t=" + _token() if "?" not in path else "&t=" + _token())
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, json.loads(r.read().decode())


# ---- unit: pure panel builders against the read-only sources on this box -----------------

def test_powersports_panel_is_ps_only_live():
    import surface_gateway as g
    d = g.panel_powersports()
    assert d["lane"] == "ps"
    assert d["data_only"] == "ps"
    assert d["client"] == "TopRep Beta Client 1"
    assert "RV" not in json.dumps(d.get("note", "")) or "never blended" in d.get("note", "")
    assert d["leads_tracked"] >= 1, "no PS leads read"
    assert d["lane_health"]["lanes_total"] >= 1, "no PS lane health read"
    assert d["age_s"] is not None and d["age_s"] < 3600, "PS feed is stale"


def test_close_panel_ps_rv_separate_read_only():
    import surface_gateway as g
    d = g.panel_close()
    assert d["source"].startswith("Close CRM")
    assert "read only" in d["note"].lower()
    assert set(d["ps"].keys()) == {"created_today", "sold_today", "pipeline_open", "paid_total"}
    assert set(d["rv"].keys()) == {"created_today", "sold_today", "pipeline_open", "paid_total"}
    assert d["close_total_results"] and d["close_total_results"] > 0
    # PS and RV are separate objects; PS is not blended into RV
    assert d["ps"] is not d["rv"]


def test_ads_panel_meta_and_openrouter():
    import surface_gateway as g
    d = g.panel_ads()
    m = d["meta"]
    assert m["today"] is not None and m["month_to_date"] is not None
    assert m["month_to_date"] >= m["today"] >= 0
    assert d["read_only"] is True
    assert "ps" in m["lanes"] and "rv" in m["lanes"], "meta lanes missing"
    o = d["openrouter"]
    assert "usage_total" in o or "error" in o
    # never a key value
    blob = json.dumps(d)
    assert "sk-or-" not in blob and "Bearer" not in blob


def test_openrouter_today_spend_is_positive_number():
    import surface_gateway as g
    v = g.openrouter_spend_today()
    assert isinstance(v, (int, float)), "openrouter today spend is not a number: %r" % (v,)
    assert 0 <= v < 1000


def test_hermes_jobs_panel_shape_live():
    import surface_gateway as g
    d = g.panel_hermes_jobs()
    assert isinstance(d["running"], list)
    assert d["running_count"] >= 0
    assert d["age_s"] is not None and d["age_s"] < 3600
    for r in d["running"][:5]:
        for k in ("card", "lane", "model", "minutes"):
            assert k in r, "job row missing %s" % k


# ---- live HTTP: the gateway serves every panel with HTTP 200 and live data --------------

def test_live_http_root_and_health():
    req = urllib.request.Request(BASE + "/")
    with urllib.request.urlopen(req, timeout=20) as r:
        assert r.status == 200
        html = r.read().decode()
    for word in ("FounderOS", "PowerSports", "Close CRM", "Hermes", "Ad Spend"):
        assert word in html, "index.html missing panel: " + word
    st, h = api("/api/health")
    assert st == 200 and h["ok"] is True
    assert set(h["panels"]) == {"powersports", "close", "hermes_jobs", "ads"}


def test_live_http_powersports():
    st, d = api("/api/powersports")
    assert st == 200
    assert d["client"] == "TopRep Beta Client 1" and d["lane"] == "ps"
    assert d["leads_tracked"] >= 1 and d["lane_health"]["lanes_total"] >= 1
    assert d["age_s"] < 3600


def test_live_http_close():
    st, d = api("/api/close")
    assert st == 200
    assert d["source"].startswith("Close CRM") and d["close_total_results"] > 0
    assert "ps" in d and "rv" in d and d["ps"] is not d["rv"]


def test_live_http_ads():
    st, d = api("/api/ads")
    assert st == 200
    assert d["meta"]["today"] is not None and d["meta"]["month_to_date"] >= d["meta"]["today"]
    assert d["openrouter"].get("usage_total") is not None
    assert d["openrouter"].get("today") is not None, "openrouter today spend missing"


def test_live_http_hermes_jobs():
    st, d = api("/api/hermes/jobs")
    assert st == 200
    assert d["running_count"] >= 0 and isinstance(d["running"], list)
    if d["running"]:
        assert set(("card", "lane", "model", "minutes")).issubset(d["running"][0].keys())


def test_live_http_all_panels_one_call():
    st, d = api("/api/all")
    assert st == 200
    for k in ("powersports", "close", "ads", "hermes_jobs"):
        assert k in d


def test_live_http_hermes_chat_roundtrip():
    """The real chat round trip through the embedded Hermes bridge. A canned error reply fails."""
    stamp = "glass-rt-%d" % int(time.time())
    st, d = api("/api/hermes/chat", method="POST",
                body={"message": "Reply with exactly: %s" % stamp})
    assert st == 200, d
    assert d.get("ok") is True, d
    reply = d.get("reply") or ""
    assert reply.strip() == stamp, "Hermes did not answer the exact round trip: %r" % reply[:200]
    assert d.get("seconds", 999) < 120


def test_live_http_unauthorized_401():
    try:
        urllib.request.urlopen(BASE + "/api/close", timeout=15)
        raise AssertionError("unauthorized /api/close answered 200")
    except urllib.error.HTTPError as e:
        assert e.code == 401


if __name__ == "__main__":
    import traceback
    names = [n for n in sorted(globals()) if n.startswith("test_")]
    failed = 0
    for n in names:
        t0 = time.time()
        try:
            globals()[n]()
            print("PASS %-55s %.1fs" % (n, time.time() - t0))
        except Exception:
            failed += 1
            print("FAIL %s" % n)
            traceback.print_exc()
    print("\n%d passed, %d failed, %d total" % (len(names) - failed, failed, len(names)))
    sys.exit(1 if failed else 0)
