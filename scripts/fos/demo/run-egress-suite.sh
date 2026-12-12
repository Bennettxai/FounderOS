#!/bin/sh
# W12-26: the SEC-10 egress suite. See run-egress-suite.mjs; --control runs it
# on a real workspace, which must record at least one attempt.
exec node "$(dirname "$0")/run-egress-suite.mjs" "$@"
