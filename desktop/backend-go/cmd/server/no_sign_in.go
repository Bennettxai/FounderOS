package main

import fossecurity "github.com/rhl/businessos-backend/internal/founderos/security"

// noSignInWarning is the boot warning for a local install without sign-in
// (FOS_SIGN_IN unset). It returns "" when FOS_SIGN_IN=1, where accounts and
// sign-in apply everywhere. The default is on purpose (the Mac's user is the
// owner), but any process on the machine, as any user, can get the owner's
// session from POST /api/v1/auth/local, so it is said on every start
// (docs/security/THREAT-MODEL.md, no sign-in on a local install).
func noSignInWarning() string {
	if fossecurity.SignInOn() {
		return ""
	}
	return "no sign-in on a local install (FOS_SIGN_IN unset): any process on this machine, as any user, can get the owner's session from POST /api/v1/auth/local; set FOS_SIGN_IN=1 for a shared Mac or a hosted install"
}
