// Mounts like the real web app does, so the smoke test can tell a served page
// from one whose assets failed to load.
const root = document.getElementById("root");
root.dataset.mounted = "fixture";
root.textContent = `FounderOS fixture at ${location.pathname}`;
