# FounderOS on your phone

FounderOS runs on your iPhone as an installable web app (master D10): the same app, laid out for one hand, with push notifications for approvals. Your phone can't reach a server on your Mac's `127.0.0.1`, and service workers and push need `https`, so until there's hosting (D14) the phone reaches the Mac through **Tailscale Serve**: private to your tailnet, never public.

What you need:
- `make fos-app` running on the Mac. The Go server serves the app and the API on one origin, `http://127.0.0.1:8801` (D9, W15-04).
- Tailscale installed and signed in on the Mac and on the iPhone, in the same tailnet.
- In the tailnet's admin console (DNS page): **MagicDNS** on and **HTTPS certificates** on. The `ts.net` certificate needs both.
- iOS 16.4 or later for push.

## Push keys

Push is off until the server has a VAPID key pair. Settings, then Notifications, shows **Not configured** with a Set up link to this section until then.

1. On the Mac, in the repo:
   ```
   make fos-push-keys CONTACT=mailto:you@example.com
   ```
   This writes `FOS_PWA_PUSH_VAPID_PUBLIC_KEY`, `FOS_PWA_PUSH_VAPID_PRIVATE_KEY` and `FOS_PWA_PUSH_CONTACT` into `.env.fos` (mode 600). It prints the public key only. Running it again keeps the keys; `ROTATE=1` replaces them, and then every phone has to turn push on again.
2. Restart the stack (`make fos-stop`, then `make fos-app`). `scripts/fos/dev.sh` copies the keys into `desktop/backend-go/.env` as `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_CONTACT`, the names the server reads. Its push routes then mount.
3. Check them: `make fos-phone-check KEYS=1`.

The contact is the address Apple's and Google's push services may write to about your sender. Use one you read.

## On the Mac

1. Check your Tailscale version, because the `serve` syntax changed in 1.52:
   ```
   tailscale version
   tailscale serve --help
   ```
   This was written against Tailscale 1.102.1, where the command below is current. (The older `tailscale serve https / <target>` form is gone.)
2. Serve the API port to your tailnet, in the background:
   ```
   tailscale serve --bg http://127.0.0.1:8801
   ```
   This serves `https://<mac-name>.<tailnet>.ts.net/` to members of your tailnet only.
3. Check it: `tailscale serve status` shows exactly one handler, `/` proxying to `http://127.0.0.1:8801`.
4. **Never run `tailscale funnel`.** Funnel puts the server on the public internet. `tailscale funnel status` must show nothing.
5. Run the check, with your FounderOS sign-in so it can test a signed-in request:
   ```
   FOS_PHONE_CHECK_EMAIL=you@example.com FOS_PHONE_CHECK_PASSWORD='...' make fos-phone-check
   ```
   It checks that:
   - the API listens on loopback only;
   - Serve has exactly one handler, to the API port;
   - Funnel is off;
   - `/manifest.webmanifest` and `/sw.js` answer over the `ts.net` name with their own types, and `sw.js` isn't cached;
   - a signed-in POST passes CSRF through Serve. It signs in and signs out with its own session and changes nothing else.

   It only reads Tailscale's state, and never prints a key or your password. `scripts/fos/phone-check --dry-run` lists what it would run.

   If the CSRF step fails with a 403, add the `ts.net` origin to `.env.fos`, restart the stack and run the check again:
   ```
   ALLOWED_ORIGINS=https://<mac-name>.<tailnet>.ts.net
   ```

## On the iPhone

1. Turn Tailscale on. Open `https://<mac-name>.<tailnet>.ts.net` in **Safari** and sign in.
2. Tap Share, then **Add to Home Screen**, then open FounderOS from the Home Screen. Push only works from the Home Screen app, not from a Safari tab.
3. In the app: Settings, then Notifications, then **Turn on for this phone**, and allow notifications. The switches below it choose which kinds push: Approvals, Chat replies, Ready for review and Usage alerts.
4. Try it: ask an agent on the Mac for something that needs approval. The push says "Approval needed" with the summary and the cost. Tap it, check the cost line, and approve or reject.

## Turning it off

```
tailscale serve reset
```

The app on the phone then can't load pages until Serve is back. To stop push too, turn it off in Settings, then Notifications, on the phone, or remove the keys from `.env.fos` and restart the stack.

## What it means

- The Mac must be awake and online for the phone to load anything.
- The phone needs Tailscale on to load pages. A push still arrives without it, because it comes through Apple's push service.
- TLS ends at Tailscale on the Mac; the last hop, to `127.0.0.1:8801`, never leaves the Mac. The session cookie isn't `Secure` in development, and that loopback hop is the only plaintext one.
- Serve's requests reach the server from `127.0.0.1`, so nothing in FounderOS treats a loopback address as proof that you're at the Mac. The phone never gets a terminal or Canopy (master CR4, W13).
- The phone keeps up to 24 hours of what it last read, so it can show it offline. Signing out clears it.
- A push already on the lock screen can't be taken back. If someone settles the approval first, tapping it shows who settled it and when, with nothing to press.
- Anyone other than you waits on hosting (W15, D14).
