package main

import "testing"

func TestListenAddrDefaultsToLoopback(t *testing.T) {
	for _, c := range []struct{ host, port, want string }{
		{"", "8801", "127.0.0.1:8801"},
		{"  ", "8801", "127.0.0.1:8801"},
		{"127.0.0.1", "8801", "127.0.0.1:8801"},
		{"0.0.0.0", "8080", "0.0.0.0:8080"},
		{"::1", "8801", "[::1]:8801"},
	} {
		if got := listenAddr(c.host, c.port); got != c.want {
			t.Fatalf("listenAddr(%q, %q) = %q, want %q", c.host, c.port, got, c.want)
		}
	}
}
