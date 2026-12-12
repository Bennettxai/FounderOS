package notify

import (
	"crypto/ecdh"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"github.com/rhl/businessos-backend/internal/services"
)

// GenerateKeys makes a VAPID pair with upstream's services.GenerateVAPIDKeys
// (webpush-go). That wrapper names its results (publicKey, privateKey) but
// passes webpush-go's (private, public) order straight through, so the pair
// is told apart by length here: the public key is a 65-byte uncompressed
// P-256 point, the private key a 32-byte scalar.
func GenerateKeys() (public, private string, err error) {
	a, b, err := services.GenerateVAPIDKeys()
	if err != nil {
		return "", "", err
	}
	if len(decodeKey(a)) == 65 {
		return a, b, CheckPair(a, b)
	}
	return b, a, CheckPair(b, a)
}

func decodeKey(k string) []byte {
	k = strings.TrimSpace(k)
	if b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k, "=")); err == nil {
		return b
	}
	b, _ := base64.StdEncoding.DecodeString(k)
	return b
}

// CheckPair reports whether public and private are one valid P-256 VAPID
// pair: the private scalar derives exactly the public point.
func CheckPair(public, private string) error {
	pub, priv := decodeKey(public), decodeKey(private)
	if len(pub) != 65 || pub[0] != 4 {
		return errors.New("the public key isn't a 65-byte uncompressed P-256 point (are the two keys swapped?)")
	}
	if len(priv) != 32 {
		return errors.New("the private key isn't a 32-byte P-256 scalar")
	}
	k, err := ecdh.P256().NewPrivateKey(priv)
	if err != nil {
		return fmt.Errorf("the private key isn't a P-256 key: %w", err)
	}
	if string(k.PublicKey().Bytes()) != string(pub) {
		return errors.New("the private key doesn't match the public key")
	}
	return nil
}
