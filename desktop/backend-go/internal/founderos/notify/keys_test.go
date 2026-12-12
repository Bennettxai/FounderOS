package notify_test

import (
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/notify"
)

// TestGenerateKeysPair: the pair comes back in (public, private) order and
// validates; swapped keys are refused with a reason.
func TestGenerateKeysPair(t *testing.T) {
	pub, priv, err := notify.GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	if err := notify.CheckPair(pub, priv); err != nil {
		t.Fatal(err)
	}
	if err := notify.CheckPair(priv, pub); err == nil {
		t.Fatal("swapped keys passed")
	}
	pub2, _, _ := notify.GenerateKeys()
	if err := notify.CheckPair(pub2, priv); err == nil {
		t.Fatal("a mismatched pair passed")
	}
}
