# Committed media pack manifests

`v<N>.json` is the manifest of the filming media pack built for world version N by `scripts/fos/demo/build-media.mjs` (W12-14): each item's id, kind, duration and sha256. The pack itself stays in `.fos-data/demo-media/<N>/` on the Mac that built it and is never committed; `media.Load` uses it only when every file hashes to the value here.
