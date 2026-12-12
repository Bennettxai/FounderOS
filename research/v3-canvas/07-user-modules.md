# User modules: letting people add their own windows, safely (R-P1)

Internal research, 2026-12-11. Written, not built. 2.2 builds nothing for this: the kind `user_module` stays `reserved` (P-apps §9, K8, D52). This file answers how 2.3 should open it.

**Inputs:** `spec/v3/workstreams/P-apps.md` §6.1, §9 and §10; `spec/v3/CONTRACTS.md` K8; `research/v3-canvas/01-miosa-canvas.md`; web sources linked inline; a throwaway headless spike (§2).

**Where things stand.** First-party modules mount in the same document, because they are trusted code from this repo (P-apps §6.1). That table already names the iframe as the home for `user_module`, "where isolation is the point". K8 gives the permission vocabulary this file uses: `read:<area>`, `write:<area>`, `net:<origin>`.

**How to read the claims.** A claim with a link is sourced. A claim marked *(measured)* comes from the spike on this machine. A claim marked *(unverified)* could not be confirmed. Design proposals are marked as proposals.

---

## 1. The sandbox

**The shape.** Every user module window is one iframe:

```html
<iframe sandbox="allow-scripts" src="https://<module origin>/<module id>/<version>/index.html"></iframe>
```

There is no `allow-same-origin`, no `allow-popups`, no `allow-forms`, no `allow-top-navigation`, no `allow-modals`. The module gets no network of its own. Everything it does outside its own box goes through the bridge in §2.

**What `allow-scripts` without `allow-same-origin` does.**
- The HTML spec says the sandboxed origin flag "forces content into an opaque origin, thus preventing it from accessing other content from the same origin" ([HTML, sandboxing](https://html.spec.whatwg.org/multipage/browsers.html)). An opaque origin has no serialization it can be recreated from; it can only be compared for equality (same source).
- MDN puts it as "a special origin that always fails the same-origin policy (potentially preventing access to data storage/cookies and some JavaScript APIs)" ([MDN iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)).
- MDN also says combining `allow-scripts` and `allow-same-origin` on a same-origin document "lets the embedded document remove the sandbox attribute", which is no safer than no sandbox at all ([MDN iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)). That is why `allow-same-origin` is never added, for any module, for any reason.

**What the spike saw inside such a frame** *(measured, Chromium 159, 2026-12-11)*:
- `self.origin` is the string `"null"`.
- `parent.document` throws `SecurityError`. The module cannot read or change the FounderOS page.
- `document.cookie` throws `SecurityError`. The parent page had set a `session` cookie; the module cannot see it.
- `localStorage` throws `SecurityError`. The module has no storage of its own. State it wants to keep goes through the bridge.
- `fetch` to the FounderOS server fails with `TypeError` under `connect-src 'none'`. A control frame with no CSP fetched the same URL fine, so the block is the CSP, not CORS.
- `window.open` returns `null`. `new Image()` to the server sends nothing under `default-src 'none'`.

**Where the module is served from.** Two options. Both give the opaque origin above.

1. **A separate origin** (proposal: the default). The module's files are served from an origin that is not FounderOS's, with the policy in an HTTP header:
   ```
   Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';
     img-src 'self' data: blob:; font-src 'self'; connect-src 'none';
     frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none';
     frame-ancestors <FounderOS origin>; sandbox allow-scripts
   ```
   A header can carry `frame-ancestors` and `sandbox`. A `<meta>` tag cannot: CSP3 §3.3 says "Neither are the report-uri, frame-ancestors, and sandbox directives" supported in `<meta>` ([CSP3](https://www.w3.org/TR/CSP3/)). The `sandbox` directive keeps the files sandboxed even if someone opens them as a top-level page. Locally, a second loopback port, or `localhost` against `127.0.0.1`, is a different site; the spike used exactly that pair. Hosted, it should be a separate registrable domain (proposal).
2. **`srcdoc`.** The parent writes the module's HTML into the frame, with a `<meta>` CSP as the first element. CSP3 §3.3 says "policies in meta elements are not applied to content which precedes them" ([CSP3](https://www.w3.org/TR/CSP3/)), so FounderOS must write the wrapper itself and put the meta tag first.

**Limits, stated plainly.**
- **A srcdoc frame inherits the parent's CSP.** The CSP Embedded Enforcement draft notes that "local scheme responses already inherit their policy from the embedder" ([CSPEE draft](https://w3c.github.io/webappsec-cspee/)), and a web-platform test covers srcdoc inheritance ([WPT test](https://searchfox.org/firefox-main/source/testing/web-platform/tests/content-security-policy/inheritance/iframe-srcdoc-history-inheritance.html)). I did not confirm the exact normative sentence in the HTML or CSP spec *(unverified)*. The consequence *(inference)*: both policies apply, so a strict FounderOS `script-src` would also bind the module's scripts, and the module can never loosen the parent's policy. Firefox has an open bug where host expressions do not match in srcdoc frames ([Mozilla bug 1803475](https://bugzilla.mozilla.org/show_bug.cgi?id=1803475)). This is one reason to prefer a separate origin.
- **The `csp` attribute on the iframe has partial support.** It is CSP Embedded Enforcement. MDN marks `HTMLIFrameElement.csp` "Experimental" and "not Baseline because it does not work in some of the most widely-used browsers" ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/HTMLIFrameElement/csp)). caniuse lists it in Chrome and Edge from version 61 and not supported in Firefox or Safari ([caniuse](https://caniuse.com/mdn-html_elements_iframe_csp)). The spec is still an editor's draft ([CSPEE draft](https://w3c.github.io/webappsec-cspee/)). For a cross-origin frame, the child must opt in with `Allow-CSP-From` or a header CSP that subsumes the required one, or the load is blocked (same source). In the spike, `csp="connect-src 'none'"` alone did block `fetch` from a srcdoc frame in Chromium *(measured)*. Use it as an extra layer in Chromium only. Never rely on it.
- **`connect-src 'none'` does not stop self-navigation.** The spike's module set `location.href` to a URL on the server with `?secret=1` in it, and the server received the request *(measured)*. When the FounderOS page sent `frame-src 'none'`, the same navigation never reached the server, and the srcdoc frame still loaded *(measured)*. So the FounderOS page's own CSP must list in `frame-src` only the module origin and the few other origins it embeds. With a separate module origin, a module can then only navigate to the module origin, which FounderOS controls.
- **WebRTC is not covered by `connect-src`.** CSP3 defines a `webrtc` directive, but browsers have open bugs to implement it ([Mozilla bug 1783489](https://bugzilla.mozilla.org/show_bug.cgi?id=1783489), [WebKit bug 255651](https://bugs.webkit.org/show_bug.cgi?id=255651)). Chromium 159 logged "Unrecognized Content-Security-Policy directive 'webrtc'", and `RTCPeerConnection` still built an offer and gathered host ICE candidates inside a `default-src 'none'` page *(measured)*. Whether a module could push data out through a STUN server from inside the sandbox was not tested *(unverified)*. Mitigation, in one probe: a bootstrap script that runs first and locks `RTCPeerConnection`, `webkitRTCPeerConnection` and `RTCDataChannel` to `undefined` held; a nested `about:blank` frame could not hand them back (access threw `SecurityError`), and a `data:` worker was refused *(measured, one probe, not a guarantee)*. Review (§4) covers the rest.
- **Process isolation depends on the browser.** Chrome turned on Site Isolation for all sites on desktop in Chrome 67 ([Chromium](https://www.chromium.org/Home/chromium-security/site-isolation/)). In the spike, the default Playwright headless shell kept the module frame in the parent's process; with `--site-per-process`, both the cross-site frame and the sandboxed srcdoc frame ran out of process *(measured)*. Chromium has a feature for isolating sandboxed frames, tracked in crbug 510122 ([Chromium test](https://chromium.googlesource.com/chromium/src.git/+/lkgr/chrome/browser/site_isolation/isolated_sandboxed_iframe_browsertest.cc)); whether it is on by default in desktop Chrome today is *(unverified)*. The design must not depend on a separate process. The opaque origin is the boundary.
- **Cost on the canvas.** Each user module window is a live iframe, so it counts against C's live-iframe cap (6 proposed, P-apps §6.1). A separate origin also opens its own connections; P-apps §6.1 already notes the 6-per-host HTTP/1.1 limit. Modules have no events stream of their own, because all live data arrives over the bridge from the parent's one stream (proposal).

---

## 2. The capability bridge

**The idea.** The module can talk to one thing: a `MessagePort` the parent hands it. Every call names a method and an area. The bridge checks it against the grants the user accepted at install, then the server checks it again. Nothing else is reachable.

**Handshake.**
1. The parent creates the iframe and waits for its `load` event.
2. It creates a `MessageChannel`, keeps `port1`, and transfers `port2` with `iframe.contentWindow.postMessage({type: "fos.init", v: 1, module, grants}, "*", [port2])`.
3. From then on, all traffic uses the port. Only this frame holds the other end, and the module's CSP blocks nested frames and workers, so there is no one to pass it to.

The `"*"` target is forced: the frame's origin is opaque. MDN says to message an opaque `data:` origin "you must use `*`" and warns that a missing origin check "enables cross-site scripting attacks" ([MDN postMessage](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)). So the parent never trusts `event.origin` (it is `"null"` for every sandboxed frame). It checks `event.source === iframe.contentWindow` on the window channel, sends nothing sensitive before the port exists, and validates the syntax of every message, as MDN advises (same source).

**Message shapes (proposal, typed with one schema shared by both sides).**

```
request   { v: 1, id: number, method: string, params: object }
response  { v: 1, id: number, ok: true,  result: any }
          { v: 1, id: number, ok: false, error: ErrorCode }
ErrorCode "bad_request" | "unknown_method" | "not_granted" | "revoked" | "rate_limited" | "too_large" | "failed"
event     { v: 1, event: string, data: any }          // parent to module, e.g. data changed, theme, size
```

**Methods and the permission each needs (proposal).**

| Method | Needs | What it does (proposal, unverified) |
|---|---|---|
| `data.read(area, query)` | `read:<area>` | Rows from one area, through the same API the first-party pages use. Source: proposal, unverified against the API |
| `data.subscribe(area, query)` | `read:<area>` | Change events for that area, forwarded from the parent's one events stream. Source: proposal, unverified |
| `data.write(area, op)` | `write:<area>` | One create, update or delete. Goes through the same server validation as a person's edit. Source: proposal, unverified |
| `net.fetch(url, init)` | `net:<origin>` | The server fetches on the module's behalf, no cookies, no FounderOS headers. Source: proposal, unverified |
| `ui.setTitle`, `ui.resize`, `ui.toast`, `ui.theme` | nothing | Window chrome only. Never shows text that looks like a FounderOS prompt. Source: proposal, unverified |
| `store.get`, `store.set` | nothing | A small per-module key value store, since the frame has no storage. Source: proposal, unverified |

**The checks, in order, for every call (proposal).**
1. Size limit (for example 256 KB per message), then schema validation. A bad message is answered `bad_request` and counted.
2. The method exists in this bridge version.
3. The area is a known area and not on the never list (§5). The pair `method:area` (or `net:<origin>` of the URL) is in the granted set.
4. The module is not revoked (§4).
5. The parent forwards the call to one server route, for example `POST /api/v1/fos/modules/<id>/bridge`. **The server repeats checks 2 to 4 against the grants it stored at install.** The parent check is a fast fail; the server check is the one that counts, because the parent's own requests carry the person's full session.
6. Per-module rate limit and an audit row (module, method, area, ok or error).

**`net:<origin>` without giving the module a network (proposal).** The module still has `connect-src 'none'`. `net.fetch` goes to the server, which checks the URL's origin against the grants, refuses loopback, private and link-local addresses and the FounderOS origin itself (FounderOS listens on loopback, so an open proxy would reach it), strips cookies and auth headers it did not get from the module, and caps size and time.

**Measured round trip.** A throwaway spike, never merged, lives at `/private/tmp/claude-501/s/918909591548/scratchpad/p-apps/spike/` (`spike.js`, plus `leak.js`, `rtc.js`, `rtc2.js` for the probes in §1). It is not in the repo.

- **Setup:** a parent page served from `127.0.0.1` and a module frame with `sandbox="allow-scripts"` only and a `connect-src 'none'` CSP. The module sends N = 1000 requests one after another over a `MessageChannel` (after 50 warm-up calls that are thrown away). Each request is `{v, id, method: "read", params: {area: "tasks", query}}`. The parent validates the shape, checks `read:tasks` against a grant set, builds a 10-row result and replies. A call for `read:secrets` came back `not_granted`.
- **Clock:** the module's own `performance.now()` is coarsened to 0.1 ms, because the sandboxed frame is not cross-origin isolated. So the parent page was served with COOP and COEP (5 µs timer), and the round trip was timed as the gap between two requests arriving at the parent. That gap is one full trip: reply to module, module handles it, next request back.
- **Machine:** Apple M4 Pro, `uname -m` = arm64, macOS 27.0.1, Node 24.14.0, Playwright 1.65.1, Chromium 159.0.8154.6 headless shell. Date: 2026-12-11.

Results, per round trip, in milliseconds *(measured)*:

- **Module in its own process** (`--site-per-process`, which is how desktop Chrome isolates sites): p50 0.030 to 0.035, p95 0.045 to 0.065, p99 0.065 to 0.090, max 0.27 to 0.34. Mean 0.034 to 0.039. Seven runs: three with a srcdoc frame, four with a frame from `localhost` (another site).
- **Module in the parent's process** (headless default): p50 0.010, p95 0.015, p99 0.015 to 0.030, max 0.34 to 0.46, one run 1.07. Mean 0.009 to 0.010. Eleven runs.

So the bridge costs about 0.035 ms a call, and under 0.1 ms at p95. It will never be the slow part; the server round trip behind `data.read` will. These numbers cover the message hop and a trivial check only, not real data, not Firefox or Safari, and not a loaded page.

---

## 3. The install-time permission prompt

**When it shows.** On install, before any module code runs. Again on any update that adds a permission. Chrome's rule is the model: when an update adds a permission, "the extension will be disabled until the user accepts the new permission" ([Chrome permission warnings](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings)). An update that only removes permissions installs quietly (proposal).

**Proposed wording.** One line per permission kind, plain words, area names in the person's language (the area's display name, not its table name).

> **Install Lead Scorer?**
> By Acme Tools. Signed by Acme Tools. Reviewed by FounderOS on 2027-01-14.
>
> **It will be able to:**
> - **See your {area}.** For example: See your tasks.
> - **Add, change and delete your {area}.** For example: Add, change and delete your contacts.
> - **Send and receive data from {origin}.** For example: Send and receive data from api.acme.com.
>
> **It can see your tasks and send them to api.acme.com.**
>
> It can never see your other windows, your keys, your Connections, Settings, terminals or guests, and it can never spend money without asking you.
>
> [Cancel] [Install]

Rules for the wording (proposal):
- `read:<area>` is "See your {area}." `write:<area>` is "Add, change and delete your {area}." `net:<origin>` is "Send and receive data from {origin}." Nothing else, so the same permission always reads the same way.
- When a module has any `read:` grant and any `net:` grant, one extra bold line says what that pair means: "It can see your {areas} and send them to {origins}." That pair is the real risk, and the list alone hides it.
- `write:` implies `read:` for the same area and is shown as one line.
- A `net:` grant must name an exact origin. A wildcard is refused at review (§4), so the prompt never says "any website".
- An unreviewed module (developer mode, §4) shows one more line at the top: "Not reviewed by FounderOS. Only install it if you wrote it or trust who did."
- No emojis, no icons that look like system warnings, no module-supplied text inside the prompt except its name and publisher.

---

## 4. Review and signing

**The publisher key (proposal).** A publisher makes an Ed25519 key pair and registers the public key once with the FounderOS registry. Ed25519 sign and verify are in Web Crypto in current Chrome, Edge, Firefox and Safari; Chrome's guide gives Baseline as 2025-05-29 ([Chrome, sign and verify with WebCrypto](https://developer.chrome.com/docs/modern-web-guidance/guides/security/digital-signatures)). Node verifies the same signatures, so the server and the page can share one check.

**The manifest hash (proposal).**
1. The package is the K8 manifest plus its files. The manifest gains a `files` map of path to SHA-256, and a `bridge` version.
2. The manifest is made canonical (JSON Canonicalization Scheme, [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)) and hashed. That hash is the module version's identity.
3. The publisher signs the hash. After review, FounderOS countersigns the same hash with its review key.
4. At install, the server checks both signatures, checks every file against its hash, and pins the hash to the install. At every load, the module origin serves only files whose hashes match the pinned manifest. A changed file is not served.

**Review (proposal).** A person at FounderOS reviews the first version and every version that adds a permission or a `net:` origin. Figma reviews only the first version: "Once Figma approves your plugin, you don't need to submit your plugin for further review" ([Figma plugins](https://developers.figma.com/docs/plugins/)). That leaves a gap this design should not copy. Review checks: the manifest asks only for what the code uses (the same idea as K8's static check for first-party modules), no `net:` wildcards, no attempt to restore WebRTC or other banned APIs, no text that imitates FounderOS prompts. All code is in the package. Chrome's MV3 rule is the precedent: "all of your extension's logic must be part of the extension package" ([Chrome MV3 security](https://developer.chrome.com/docs/extensions/develop/migrate/improve-security)).

**Developer mode (proposal).** An operator can install an unreviewed module from a local folder for themselves. It gets the extra prompt line from §3, cannot be shared with guests, and its installs are never synced to other people.

**Revocation, and turning off running installs (proposal).**
1. FounderOS publishes a signed revocation list: entries of `{module id, version hash or "all", reason, date}`, signed by the review key.
2. The server fetches it on start and on a short interval (for example 15 minutes), verifies the signature, and keeps the last good copy if offline.
3. On a match, the server marks the install `revoked`. From that moment the bridge route answers every call with `revoked`, so the module loses all data and network access at once, whatever the page is doing. The server check in §2 step 5 makes this the real kill switch.
4. The server sends one event on the existing events stream. Every open client removes the module's iframe, closes its port, and draws the window as "This module was turned off by FounderOS." with the reason and an Uninstall button. The module origin stops serving that version's files.
5. A revoked module never loads again until a new, unrevoked version is installed.

Precedents: VS Code puts verified malicious extensions on a block list, and "if the extension has been installed, it's automatically uninstalled by VS Code" ([VS Code runtime security](https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security)). Chrome says "extensions marked as malware are automatically disabled", while extensions removed for other policy reasons are only flagged for the person to review ([Chrome Safety check](https://developer.chrome.com/blog/extension-safety-hub)).

---

## 5. What can never be granted

These areas are not in the permission vocabulary at all. The manifest validator rejects a manifest that names them, the bridge has no method for them, and the server route refuses them even if the parent were tricked (proposal). The person cannot grant them, even on purpose.

- **Other windows' content.** Another window holds data the person granted to a different module, or first-party data they never granted to this one. Reading across windows would let one granted module launder data from all of them. Shared windows (P-apps §6.1 `shareable`) also make another window's content something other people see.
- **Secrets.** Keys are read only through the credentials module on the server. A leaked key works anywhere, for as long as it is valid. Uninstalling the module does not take it back, so no prompt could make the trade fair.
- **Connections and their tokens.** A Connection's token acts as the person in another service, often with broad scopes the person never read. A module that needs another service gets `net:<origin>` and the person's own key for that service, entered into the module, which is narrower and visible.
- **Settings.** Settings hold what keeps everything else safe: the password, the bind address, the revocation interval, other modules' grants. A module that could write Settings could grant itself anything on this list.
- **Terminals.** A terminal is a shell on the machine. Reading one shows everything the person types, including secrets. Writing to one is running code as the person, which is every permission at once.
- **Guest sessions.** Guests are other people in a shared workspace. They consented to the owner, not to the owner's modules. A module must not see their cursors, identities or actions, or speak to them. It renders the same way for a guest only if the owner shares that window, and even then gets only the owner's grants.
- **Spend without the 2.1 spend gate.** Money cannot be taken back. A module may ask to spend through a bridge method that opens the 2.1 spend gate for that one amount, and the person approves it there. There is never a standing grant to spend.

---

## 6. How other platforms do it

Every row has a source link or says unverified. MIOSA's facts come from our own capture (`research/v3-canvas/01-miosa-canvas.md`, row "Custom widget (built by Optimal)").

| Platform | Where third-party code runs | How it reaches the host | Network | Permissions and prompt | Review, signing, revocation | Source (link, or unverified) |
|---|---|---|---|---|---|---|
| MIOSA custom widgets | Not documented. "Ask Optimal for a custom widget" builds a tile; agent widgets are disposable until Save | Not documented | Not documented | Not documented | Not documented. Whether saved widgets are personal or team-wide is unknown | Runtime, data access and sharing are unverified; only the labels are captured in `01-miosa-canvas.md` |
| Figma plugins | Plugin logic in a sandbox on the main thread that "does not expose browser APIs"; no `fetch`, `XMLHttpRequest`, `setTimeout` or DOM. UI in an iframe that has browser APIs but not the document. Since 2019 the sandbox is QuickJS compiled to WebAssembly, after flaws in the Realms shim | Message passing between the sandbox and the UI iframe | `networkAccess.allowedDomains` in the manifest; `["none"]` blocks all; undeclared domains are blocked with a CSP error; `reasoning` is required for `*` | Restricted APIs declared in `permissions` (`currentuser`, `activeusers`, `payments`, `teamlibrary`, `fileusers`); allowed domains shown on the Community page. The UI iframe's origin is not stated (unverified) | Approved once at first publish; later versions are not re-reviewed | https://developers.figma.com/docs/plugins/how-plugins-run/ , https://developers.figma.com/docs/plugins/manifest/ , https://developers.figma.com/docs/plugins/ , https://www.figma.com/blog/an-update-on-plugin-security/ |
| VS Code extensions and webviews | The extension host "has the same permissions as VS Code itself" (files, network, processes). Webviews are iframe-like, isolated, scripts off unless `enableScripts`, no VS Code API inside | Webview to extension through `acquireVsCodeApi().postMessage`; extension to webview through `webview.postMessage` | Extension: unrestricted. Webview: the docs recommend a meta CSP starting from `default-src 'none'`; `localResourceRoots` limits local files | No per-permission prompt. A trust dialog for a new publisher on first install | The Marketplace signs every extension at publish and VS Code verifies on install; verified publishers prove a domain; malicious extensions go on a block list and are uninstalled automatically | https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security , https://code.visualstudio.com/api/extension-guides/webview |
| Chrome extensions (MV3) | Extension pages and a service worker in the extension's own origin. All logic must ship in the package; remote code, `eval` and `new Function` are banned outside sandboxed pages | Chrome extension APIs, gated by the manifest | Cross-origin requests need `host_permissions` match patterns | Warnings shown at install; an update that adds a permission disables the extension until accepted; optional permissions can be asked at runtime | Chrome Web Store review. Malware is disabled automatically on installs; policy takedowns are only flagged in Safety check | https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings , https://developer.chrome.com/docs/extensions/develop/migrate/improve-security , https://developer.chrome.com/docs/extensions/develop/concepts/network-requests , https://developer.chrome.com/blog/extension-safety-hub |
| Shopify checkout UI extensions | A Web Worker with no DOM; "the exact origin they run on may change without notice" | Shopify's extension APIs; Shopify handles auth for API calls | `network_access` capability; must be requested before publishing, approved automatically; servers must answer CORS with `*`. Storefront calls use `api_access` | Capabilities declared in `shopify.extension.toml`; what a merchant is shown for `network_access` is not documented (unverified) | Publishing flow per app; extension signing and revocation not covered in the page read (unverified) | https://shopify.dev/docs/apps/build/checkout/capabilities |

What to take from them:
- **Figma** shows the two-part split (logic with no browser, UI with no data) and a declared network list. Its move from a JavaScript-level shim to a separate VM, after the shim was bypassed, is a warning against trusting in-page tricks as the boundary ([Figma](https://www.figma.com/blog/an-update-on-plugin-security/)). Our boundary is the browser's opaque origin, not a shim.
- **VS Code** shows signing at publish, a publisher trust step and a kill list that uninstalls, but it gives extensions full access, which is what this design refuses.
- **Chrome MV3** shows the install prompt, the disable-until-accepted rule for new permissions, and the no-remote-code rule.
- **Shopify** shows a worker sandbox with no DOM and network as a declared capability. A worker has no `RTCPeerConnection` *(inference; the spike only showed a `data:` worker refused under CSP)*, which is one reason a worker-plus-host-rendered-UI model is the stronger option if review cannot hold the WebRTC gap (§7).

---

## 7. Recommendation

Open `user_module` in 2.3 as an iframe with `sandbox="allow-scripts"` only, served from a separate module origin with a header CSP, talking to FounderOS only through a typed bridge on a `MessagePort`, with every call checked in the page and again on the server. Install needs a reviewed, signed, hash-pinned package and a plain permission prompt. Revocation works through the server's bridge route, so it takes effect on running windows within one check interval. The never list in §5 is enforced in the vocabulary, the validator, the bridge and the server.

Why a separate origin over `srcdoc`: a header CSP can carry `sandbox` and `frame-ancestors`, which `<meta>` cannot; the module does not inherit FounderOS's own CSP; and it works the same in every browser without the `csp` attribute. Keep `srcdoc` as the developer-mode path only.

Why not more: the bridge costs about 0.035 ms a call at p50 and under 0.1 ms at p95 *(measured)*, so there is no performance reason to give modules direct network or same-document access.

The known gap: WebRTC. `connect-src` does not cover it and no browser enforces the `webrtc` directive. 2.3 ships the bootstrap lock and the review rule, and states the residual risk in the security notes. If that is not enough for hosted, multi-tenant use, the next step is Shopify's shape: module logic in a worker, UI drawn by FounderOS from a description.

**The 2.3 work this implies:**
1. **Module origin and host.** Serve module files from a second origin (a second loopback port locally, a separate domain hosted) with the header CSP in §1, serving only files that match the pinned hashes. Replace the `user_module` "Not available yet" renderer with the sandboxed iframe.
2. **FounderOS page CSP.** Set `frame-src` to the module origin plus the few origins FounderOS itself embeds, which closes the self-navigation leak the spike found.
3. **Bridge v1.** One shared schema for request, response and event; the methods in §2; the server route that repeats every check; per-module rate limits; audit rows.
4. **K8 v1.2 contract proposal.** Add `files` hashes, `bridge` version, publisher key id and signatures; the validator rejects never-list areas and `net:` wildcards; user modules move from `reserved` to `yes` or `needs_setup`.
5. **Install and update prompt.** The wording in §3, including the read plus net line; updates that add permissions are disabled until accepted.
6. **Signing, review and revocation.** A sign command for publishers, a FounderOS review key and countersign step, the signed revocation list, the kill path through the events stream, and developer mode.
7. **`net.fetch` proxy.** Exact-origin grants, no cookies, refuse loopback, private and link-local addresses and the FounderOS origin, size and time caps.
8. **Bootstrap hardening.** Lock WebRTC constructors before module code runs; add a review check for attempts to restore them; track the CSP `webrtc` directive in browsers.
9. **Conformance tests.** Turn the spike's probes into tests: origin is `"null"`; no cookie, storage or parent DOM; `fetch` blocked; self-navigation blocked; an ungranted call answers `not_granted`; a revoked module answers `revoked` and its window closes; bridge p95 stays under 1 ms on CI.
10. **Canvas budget.** Count each user module window against C's live-iframe cap, and route its live data through the parent's one events stream.
