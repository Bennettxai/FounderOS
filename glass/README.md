# Glass surface (NRC)

One phone-first page that shows the four live panels Cory asked for (card
GLASS-SURFACE-FOUNDEROS-1218-R2 / rc75-nofall-1218):

- PowerSports as TopRep Beta Client 1: PS leads, quotes, sales, lane health (PS data only, never blended with RV)
- Close CRM: sold today and pipeline, read only, PS and RV shown separately
- Hermes: embedded chat with a working round trip, plus the live jobs list (card, lane, model, minutes running)
- Ad Spend: Meta spend today and month to date (read only), plus OpenRouter spend today. Never shows a key.

## Run

```
GLASS_ROOT=~/nrc/glass-founderos-1218 python3 glass/surface_gateway.py --port 8891
```

It reads only: the PS leads and lanes feeds, `~/nrc/private/one-surface/funnel.db`
(Close CRM and Meta spend read-only snapshots), the live jobs feed, the OpenRouter
credits API, and the Hermes remote bridge (`ask_hermes`). It never writes Close,
never messages a customer, never edits Meta or a budget.

On Cortex it runs as the user unit `nrc-glass-founderos.service` and listens on
`0.0.0.0:8891`, reachable over Tailscale at `http://100.66.178.41:8891/`.

Off switch: `touch ~/nrc/glass-founderos-1218/OFF` (every /api route answers 503).
Token: `~/nrc/glass-founderos-1218/token` (0600). First load with `?t=<token>` sets
the `gfs_token` cookie; no token is printed in any response or log.

## Tests

```
python3 glass/tests/test_glass_surface.py     # 13 tests: each panel live + chat round trip
```
