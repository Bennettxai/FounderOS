# onebox-lint fixture: fails docs-env-real only (a file that doesn't exist).

Run `deploy/onebox/smoke.sh`, then `deploy/onebox/no-such-script.sh`. Box paths such as `/etc/founderos/onebox.env` aren't checked.
