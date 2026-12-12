# Incident runbook

FounderOS 2.1, W01-SEC-13 (research 06 §4.10). For whoever runs a FounderOS server: today Brody, on one box. Notice timelines are general guidance, not legal advice (GDPR's 72 hours is the usual outer bound for a personal-data breach); check them with counsel before the first customer.

## Severity

| Level | Means | First response |
|---|---|---|
| Critical | data of one workspace readable or writable by another; a host shell or host files reachable by anyone but the operator; a leaked install key (`SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, a database login); money moving without a person | within the hour, whatever the time |
| High | one account taken over; a leaked provider key; a send or spend that ran without its approval; a compromised worker Mac | same day |
| Medium | a control off (a scan failing, a limiter off), no data shown to anyone else | within the week |
| Low | hardening, documentation | next phase |

## The first hour

1. **Write it down.** A timeline from the first sign: what was seen, by whom, when (UTC).
2. **Keep the evidence.** Copy the server log and the proxy log off the box before restarting anything. Read `fos_security_events` (append-only: nothing in it can have been changed by an app role) for the accounts and workspaces involved.
3. **Contain** with the switches below.
4. **Tell** the people affected once the scope is known (timelines below).

## Kill switches

| Switch | Exists | How |
|---|---|---|
| Sign one account out everywhere | yes | Settings, Security, Sign out everywhere (as them), or delete their `session` rows |
| Sign everyone out | yes | change `SECRET_KEY` and restart (every cookie's signature stops matching) |
| Stop new accounts | yes | `FOS_SIGNUP=closed`, restart |
| Turn a module off for a workspace | yes | Settings, Modules (an admin) |
| Stop a workspace's spending | yes | a hard-stop budget at 0 (Usage, Budgets) |
| Revoke a worker Mac | yes | Compute, the machine, Remove (its token stops at once) |
| Revoke an OptimalEngine key | yes | rotate the bootstrap key (KEYS.md) or let the links job mint a new workspace key |
| Close the host shell | yes | quit the Electron app (operator mode needs its per-launch secret), or run the hosted build |
| Revoke every session of one workspace's members | no | planned (W01 §5.6 follow-up); today per account |
| Rotate every provider key of a workspace | no | planned; today key by key in Connections |
| Freeze every send and spend install-wide | no | planned: one flag the approval executor and the spend gate both read |

## Scenarios

**A leaked install key.** `SECRET_KEY`: rotate it (everyone signs in again). `FOS_MEDIA_KEY`: move it to `_PREVIOUS` for 15 minutes, then drop it. `TOKEN_ENCRYPTION_KEY`: treat every sealed provider key as exposed; rotate each at its provider, then the install key (re-entering keys and MFA set-up follow, KEYS.md). A database login: `scripts/fos/db-roles`, restart.

**One workspace's data seen by another.** Turn the route or module off (Settings, Modules, or the firewall allow-list and a restart). Find the request in the server log by its `ref`, the rows by `workspace_id`. Add the failing case to the tenancy suite before the fix lands, so it can't come back.

**A taken-over account.** Sign them out everywhere, reset the password, turn their two-step sign-in off and on again with them present, review `fos_security_events` for their `actor_user_id` (sign-ins, re-auth, key changes, approvals, exports) and undo what they did.

**A compromised worker Mac.** Remove it in Compute (its token dies), rotate `CLAUDE_CODE_OAUTH_TOKEN`, re-image the Mac before registering it again.

**A malicious dependency.** Pin to the last good version, rebuild, rotate any key the process could read (every env key on that server), and check the logs for outbound calls from the window it was live.

**A prompt-injected send or spend.** Reject every pending approval from the run (Approvals), turn the agent's tool grants off, read the run's steps (the approval payload holds the exact arguments, redacted of anything secret-looking) and the security events for approvals decided in that window.

**The demo workspace reached outside.** It shouldn't be able to (THREAT-MODEL.md). Every refusal is a `demo_egress_refused` event; a call that got through is critical: turn demo mode off and run `scripts/fos/demo/run-egress-suite.sh` to find the path.

## Telling people

| Who | When | What |
|---|---|---|
| Workspace owners affected | as soon as the scope is known, within 72 hours of learning of a personal-data breach | what happened, what data, what was done, what they should do (sign in again, rotate a key) |
| A provider | when its key or account was involved | through its security contact |
| A reporter | within one working day, then at each step | acknowledgement, assessment, the fix |

## Afterwards

A short review within a week, kept with the incident:

- **What happened**, as a timeline.
- **Why it could**: the missing control or the control that failed.
- **What changes**: the code fix, the test that now catches it, the THREAT-MODEL.md row, any new kill switch.
- **What we told whom, and when.**
