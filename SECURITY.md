# Security

FounderOS 2.1. Written for W01-SEC-13 (spec/v2/workstreams/W01-security.md), 2026-11-25. This replaces upstream BusinessOS's policy, which described a Cloud Run deployment FounderOS doesn't have and said session tokens were stored hashed when they weren't.

The detail lives in `docs/security/`:

| Document | What it holds |
|---|---|
| [THREAT-MODEL.md](docs/security/THREAT-MODEL.md) | Assets, actors, boundaries, every attack surface and the control that answers it, with the test that proves it |
| [KEYS.md](docs/security/KEYS.md) | Every key: where it lives, who can read it, how to rotate it |
| [DATA-MAP.md](docs/security/DATA-MAP.md) | What data sits in which store, per workspace, and how export and delete reach each one |
| [INCIDENT-RUNBOOK.md](docs/security/INCIDENT-RUNBOOK.md) | Severity, first-hour containment per scenario, notice timelines, the review template |
| [PENTEST-SCOPE.md](docs/security/PENTEST-SCOPE.md) | What an outside penetration test covers before any customer use |

## Supported versions

Only the current `main` of FounderOS 2.1 gets security fixes. There are no released versions yet: the packaged macOS app isn't signed or notarised (BLOCKERS.md, X32), so nobody but the owner runs it.

## Reporting a vulnerability

Don't open a public issue.

FounderOS has no published security address yet: it will be `security@` on the domain the hosted install uses, once that is chosen (master D33, BLOCKERS.md). Until then, report privately to the repository's owner. A report gets an acknowledgement, an assessment and, for anything critical or high, a fix before details are shared.

## What is in place

Each line names the test that proves it. The threat model has the full list.

**Network exposure**
- The API binds to `127.0.0.1` by default and refuses a non-loopback bind unless it runs in production with an `https` `BASE_URL` and a trusted-proxy list (`TestNonLoopbackBindRefused`).
- A route firewall runs before anything else: of upstream BusinessOS's ~1,200 routes, only the ones the contract declares answer; everything else is the same 404 as an unknown path (`TestMountedRoutesMatchAllowList`, `TestRemovedUpstreamPathsAre404`).
- One trusted-proxy setting decides the client address; raw `X-Forwarded-For` is never read (`TestTrustedProxyConfig`, `TestNoRawForwardedForReads`).
- No network client gets a host shell or host files: the terminal and file routes exist only in local operator mode (loopback, the install operator, a per-launch secret only Electron's main process holds), and the hosted build compiles none of it (`TestHostShellOperatorModeOnly`, `TestHostedBuildExcludesHostPTY`).

**Accounts and sessions**
- Passwords are bcrypt. Session tokens and password-reset tokens are stored as `sha256` hashes; the raw token exists only in the cookie or the link (`TestSessionTokenStoredHashed`).
- Sign-up is invite-only after the install's first account, and it never says whether an email has an account (`TestSignUpGate`, `TestSignUpDoesNotRevealAccounts`).
- Sign-in, two-step codes and re-auth are limited per address, per account and install-wide, in Redis when `REDIS_URL` is set. A wait grows and always ends: nobody can lock someone else out (`TestAuthLimiterSharedAcrossInstances`, `TestNoHardLockoutByEmail`).
- Two-step sign-in (TOTP and ten one-time recovery codes) is required for workspace owners and admins and offered to everyone (`TestMFARequiredForAdmins`, `TestSignInChallenge`).
- Owner transfer, workspace delete, role changes, connection keys, exports and turning two-step sign-in off need a sign-in in the last ten minutes, with a code when two-step sign-in is on (`TestSensitiveRoutesNeedFreshAuth`).
- Reset links are built only from `APP_URL` (`TestResetRefusesWithoutAppURL`). The desktop app signs in with `state` and PKCE; no session ever travels in a URL (`TestDesktopAuthExchange`).

**Tenancy**
- Every FounderOS table has row-level security, forced, on the workspace in the transaction. FounderOS logs in as `fos_app`, a role that can't bypass RLS or switch to one that can; upstream logs in as `bos_app`, which can't read FounderOS tables (`TestEveryFosTableHasForcedRLSAndPolicy`, `TestResetRoleCannotEscape`, `TestRoleCatalog`).
- A tenancy suite calls every route as a member of one workspace with another's ids, and a fuzzer does the same over a one-connection pool (`TestTenancyCoversRouteTable`, `TestTenancyFuzzerSmallPool`, `TestUpstreamTenancyCoversAllowList`).

**Agents**
- Every tool has an action class; send and destroy always need a person, spend goes through the spend gate, and spend and send need a manager to decide, destroy an admin (`TestApprovalRoleFloors`).
- Once a run has read outside text (scraped posts, ingested pages, collaborators' notes, machine output), every tool call that sends arguments out needs approval, even on an auto-approve grant; `compute_exec` always asks; secret-looking values are removed from a call's arguments before anything runs. A red-team suite plants instructions for every such tool in untrusted content and checks that each one is held and none runs (`TestTaintedRunNeedsApprovalForEgress`, `TestEgressToolsDeclareArguments`, `TestComputeExecNeverAutoApproved`, `TestPromptInjectionRedTeam`).

**Secrets and logs**
- Workspace service keys are sealed with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`), bound to their workspace, slug and name; media links are signed with their own key (`TestSealedValueBoundToWorkspace`, `TestMediaLinkKeyRotation`).
- No keystroke, header, cookie, token or media link reaches a log (`TestTerminalInputNeverLogged`, `TestNoRequestHeaderLogging`, `TestMediaTokenNotLogged`).
- Security events (sign-ins, failures, two-step changes, re-auth, resets, role changes, keys, approval decisions, exports, refused demo egress) go to an append-only log no role can change (`TestEachSecurityEventWritesOneRow`, `TestSecurityEventsAppendOnly`).

**The desktop app**
- Sandboxed renderers with no `window.electron`, no webviews, a strict CSP, permissions denied by default, every IPC handler checking its sender, `openExternal` limited to `https:` and `mailto:`, and Electron fuses set (`desktop/tests/electron/*`).

**The demo workspace** can't reach anything outside the machine: an immutable flag, fakes for every service, and an egress guard that refuses and records any outside call (THREAT-MODEL.md, "The demo workspace can't touch the real world").

**Every gate** runs gitleaks, govulncheck, `npm audit` in `web`, `desktop` and `services/content-lab`, `mix hex.audit`, a ZAP baseline, electronegativity and semgrep (`scripts/fos/security-scan`).

## Honest limits

- **Not penetration tested yet.** The scope is written (PENTEST-SCOPE.md); the test happens before any customer use (master D27).
- **Not signed.** The macOS app has no Developer ID signature or notarisation until Apple credentials exist (BLOCKERS.md, X32).
- **One server, no key management service.** `TOKEN_ENCRYPTION_KEY` and `SECRET_KEY` are environment values; there is no KMS envelope, no off-box security log and no point-in-time restore yet. Those are Gate B (W01 §5.6), built before FounderOS scales past one server.
- **No QR code for two-step set-up.** The set-up page shows the key and an `otpauth://` link; scanning needs a QR component the kit doesn't have yet.
- **Upstream code.** FounderOS carries BusinessOS's code; the routes it doesn't use are unreachable behind the firewall rather than removed.
