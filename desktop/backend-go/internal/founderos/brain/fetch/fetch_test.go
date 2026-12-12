package fetch

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"golang.org/x/net/dns/dnsmessage"
)

// testPolicy allows the httptest server's loopback address and nothing else
// that Public refuses.
func testPolicy(ip net.IP) error {
	if ip != nil && ip.Equal(net.IPv4(127, 0, 0, 1)) {
		return nil
	}
	return Public(ip)
}

func wantAPI(t *testing.T, err error, status int, code string) *platform.Error {
	t.Helper()
	var pe *platform.Error
	if !errors.As(err, &pe) {
		t.Fatalf("got %v (%T), want a %d %s platform error", err, err, status, code)
	}
	if pe.Status != status || pe.Code != code {
		t.Fatalf("got %d %s (%q), want %d %s", pe.Status, pe.Code, pe.Message, status, code)
	}
	return pe
}

const article = `<!doctype html>
<html><head>
<title>Ignored tab title | Example</title>
<meta property="og:title" content="How the growth retainer works">
<script>var tracking = "SCRIPT_NOISE_SHOULD_NOT_APPEAR";</script>
<style>.nav { color: red }</style>
</head><body>
<nav class="nav"><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/about">NAV_NOISE_LINK</a></nav>
<article>
<h1>How the growth retainer works</h1>
<p>The growth retainer is a monthly engagement. Every client starts with a kickoff call where the team agrees the goals for the quarter, the channels that matter and the numbers that will be reported each week.</p>
<p>After the kickoff the team ships one campaign every two weeks, reviews the results with the client on a short call and moves the budget towards whatever is working. Nothing is locked in for longer than a month.</p>
<p>The retainer costs five thousand a month and includes the strategy, the creative and the reporting. Ad spend is billed separately at cost so the client always sees exactly where the money went.</p>
</article>
<footer>Copyright Example Ltd. FOOTER_NOISE</footer>
<script>console.log("SCRIPT_NOISE_TWO")</script>
</body></html>`

func TestURLRefusesPrivateRanges(t *testing.T) {
	cases := map[string]string{
		"loopback v4":            "127.0.0.1",
		"loopback v6":            "::1",
		"private 10/8":           "10.0.0.1",
		"private 172.16/12":      "172.16.0.1",
		"private 192.168/16":     "192.168.1.1",
		"metadata service":       "169.254.169.254",
		"link-local v6":          "fe80::1",
		"cgnat 100.64/10":        "100.64.0.1",
		"unique-local fc00::/7":  "fc00::1",
		"unspecified v4":         "0.0.0.0",
		"unspecified v6":         "::",
		"multicast v4":           "224.0.0.1",
		"multicast v6":           "ff02::1",
		"v4-mapped loopback":     "::ffff:127.0.0.1",
		"v4-mapped private":      "::ffff:10.1.2.3",
		"v4-mapped metadata":     "::ffff:169.254.169.254",
		"this network 0/8":       "0.1.2.3",
		"broadcast":              "255.255.255.255",
		"nat64 embedded private": "64:ff9b::a00:1",
	}
	for name, ip := range cases {
		t.Run(name, func(t *testing.T) {
			parsed := net.ParseIP(ip)
			if parsed == nil {
				t.Fatalf("bad test ip %s", ip)
			}
			if Public(parsed) == nil {
				t.Fatalf("Public allowed %s", ip)
			}
			host := ip
			if strings.Contains(ip, ":") {
				host = "[" + ip + "]"
			}
			for _, u := range []string{"http://" + host + "/", "https://" + host + ":8443/page"} {
				_, err := Fetch(context.Background(), u, Options{Timeout: time.Second})
				pe := wantAPI(t, err, 400, "url_refused")
				if !strings.Contains(pe.Message, "public web pages") {
					t.Fatalf("%s: refusal doesn't say why: %q", u, pe.Message)
				}
			}
		})
	}
	// The dial-time hook refuses the same ranges even when the URL names a
	// host, not a literal: Control sees the resolved address.
	t.Run("dial hook", func(t *testing.T) {
		dial := Options{}.withDefaults().transport().DialContext
		for _, addr := range []string{"127.0.0.1:80", "[::1]:80", "10.0.0.1:80", "169.254.169.254:80"} {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			conn, err := dial(ctx, "tcp", addr)
			cancel()
			if conn != nil {
				conn.Close()
			}
			var r *refusal
			if !errors.As(err, &r) {
				t.Fatalf("dial %s: got %v, want a refusal", addr, err)
			}
		}
	})
	for _, u := range []string{"ftp://example.com/file", "file:///etc/passwd", "gopher://example.com/", "javascript:alert(1)", "data:text/html,hi", "example.com/no-scheme", "http:///no-host", "http://user:pass@example.com/", "http://example.com:99999/"} {
		t.Run("scheme "+u, func(t *testing.T) {
			_, err := Fetch(context.Background(), u, Options{Timeout: time.Second})
			wantAPI(t, err, 400, "url_refused")
		})
	}
	for _, ip := range []string{"93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "8.8.8.8"} {
		if err := Public(net.ParseIP(ip)); err != nil {
			t.Errorf("Public refused the public address %s: %v", ip, err)
		}
	}
}

func TestURLRedirectToPrivateRefused(t *testing.T) {
	for name, target := range map[string]string{
		"private":  "http://10.0.0.1/admin",
		"metadata": "http://169.254.169.254/latest/meta-data/",
		"loopback": "http://127.0.0.2/",
		"v6":       "http://[fc00::1]/",
		"scheme":   "file:///etc/passwd",
	} {
		t.Run(name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, target, http.StatusFound)
			}))
			defer srv.Close()
			_, err := Fetch(context.Background(), srv.URL+"/start", Options{Policy: testPolicy, Timeout: 2 * time.Second})
			wantAPI(t, err, 400, "url_refused")
		})
	}
	t.Run("hop by hop", func(t *testing.T) {
		// Three good hops, then a private one: every hop is re-checked.
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/a":
				http.Redirect(w, r, srv.URL+"/b", http.StatusMovedPermanently)
			case "/b":
				http.Redirect(w, r, "/c", http.StatusTemporaryRedirect)
			case "/c":
				http.Redirect(w, r, "http://192.168.0.10/", http.StatusFound)
			}
		}))
		defer srv.Close()
		_, err := Fetch(context.Background(), srv.URL+"/a", Options{Policy: testPolicy, Timeout: 2 * time.Second})
		wantAPI(t, err, 400, "url_refused")
	})
	t.Run("more than five redirects", func(t *testing.T) {
		var hops atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hops.Add(1)
			http.Redirect(w, r, fmt.Sprintf("/hop%d", hops.Load()), http.StatusFound)
		}))
		defer srv.Close()
		_, err := Fetch(context.Background(), srv.URL, Options{Policy: testPolicy, Timeout: 2 * time.Second})
		pe := wantAPI(t, err, 400, "url_refused")
		if !strings.Contains(pe.Message, "more than 5") {
			t.Fatalf("message %q", pe.Message)
		}
		if n := hops.Load(); n != 6 {
			t.Fatalf("server saw %d requests, want 6 (the first plus 5 redirects)", n)
		}
	})
	t.Run("five redirects are fine", func(t *testing.T) {
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var n int
			fmt.Sscanf(r.URL.Path, "/r%d", &n)
			if n < 5 {
				http.Redirect(w, r, fmt.Sprintf("%s/r%d", srv.URL, n+1), http.StatusFound)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, article)
		}))
		defer srv.Close()
		p, err := Fetch(context.Background(), srv.URL+"/r0", Options{Policy: testPolicy, Timeout: 2 * time.Second})
		if err != nil {
			t.Fatal(err)
		}
		if p.FinalURL != srv.URL+"/r5" {
			t.Fatalf("FinalURL %s, want %s/r5", p.FinalURL, srv.URL)
		}
	})
}

// fakeDNS answers every A question with the next address in answers (the
// last one repeats) and every other question with no records.
type fakeDNS struct {
	pc      net.PacketConn
	answers []net.IP
	asked   atomic.Int32
}

func newFakeDNS(t *testing.T, answers ...net.IP) *fakeDNS {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeDNS{pc: pc, answers: answers}
	t.Cleanup(func() { pc.Close() })
	go f.serve()
	return f
}

func (f *fakeDNS) serve() {
	buf := make([]byte, 1500)
	for {
		n, addr, err := f.pc.ReadFrom(buf)
		if err != nil {
			return
		}
		var p dnsmessage.Parser
		h, err := p.Start(buf[:n])
		if err != nil {
			continue
		}
		q, err := p.Question()
		if err != nil {
			continue
		}
		b := dnsmessage.NewBuilder(nil, dnsmessage.Header{ID: h.ID, Response: true, Authoritative: true, RCode: dnsmessage.RCodeSuccess})
		b.EnableCompression()
		_ = b.StartQuestions()
		_ = b.Question(q)
		_ = b.StartAnswers()
		if q.Type == dnsmessage.TypeA {
			i := int(f.asked.Add(1)) - 1
			if i >= len(f.answers) {
				i = len(f.answers) - 1
			}
			var a [4]byte
			copy(a[:], f.answers[i].To4())
			_ = b.AResource(dnsmessage.ResourceHeader{Name: q.Name, Class: dnsmessage.ClassINET, TTL: 0}, dnsmessage.AResource{A: a})
		}
		msg, err := b.Finish()
		if err != nil {
			continue
		}
		_, _ = f.pc.WriteTo(msg, addr)
	}
}

func (f *fakeDNS) resolver() *net.Resolver {
	return &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "udp", f.pc.LocalAddr().String())
	}}
}

func TestURLDialTimeRecheck(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, article)
	}))
	defer srv.Close()
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))

	t.Run("rebinding", func(t *testing.T) {
		// The name looks public on the first lookup, then rebinds to
		// loopback for the real connection. Public (production) must refuse
		// the dial even though nothing in the URL is a literal address.
		dns := newFakeDNS(t, net.IPv4(93, 184, 216, 34), net.IPv4(127, 0, 0, 1))
		res := dns.resolver()
		ips, err := res.LookupIP(context.Background(), "ip4", "rebind.example.")
		if err != nil || len(ips) != 1 || !ips[0].Equal(net.IPv4(93, 184, 216, 34)) || Public(ips[0]) != nil {
			t.Fatalf("first lookup %v %v, want the public address", ips, err)
		}
		_, err = Fetch(context.Background(), "http://rebind.example.:"+port+"/", Options{Resolver: res, Timeout: 2 * time.Second})
		pe := wantAPI(t, err, 400, "url_refused")
		if !strings.Contains(pe.Message, "this computer") {
			t.Fatalf("message %q", pe.Message)
		}
		if dns.asked.Load() < 2 {
			t.Fatalf("the dial didn't resolve again (%d A lookups)", dns.asked.Load())
		}
	})
	t.Run("resolves to metadata", func(t *testing.T) {
		dns := newFakeDNS(t, net.IPv4(169, 254, 169, 254))
		_, err := Fetch(context.Background(), "http://metadata.example.:"+port+"/", Options{Resolver: dns.resolver(), Policy: testPolicy, Timeout: 2 * time.Second})
		wantAPI(t, err, 400, "url_refused")
	})
	t.Run("resolved address reaches the hook", func(t *testing.T) {
		// The same name resolving to the address the policy allows is
		// fetched: the hook sees the resolved IP, not the name.
		dns := newFakeDNS(t, net.IPv4(127, 0, 0, 1))
		var seen []string
		policy := func(ip net.IP) error {
			seen = append(seen, ip.String())
			return testPolicy(ip)
		}
		p, err := Fetch(context.Background(), "http://allowed.example.:"+port+"/", Options{Resolver: dns.resolver(), Policy: policy, Timeout: 2 * time.Second})
		if err != nil {
			t.Fatal(err)
		}
		if len(seen) == 0 || seen[len(seen)-1] != "127.0.0.1" {
			t.Fatalf("policy saw %v, want the resolved 127.0.0.1", seen)
		}
		if p.Title != "How the growth retainer works" {
			t.Fatalf("title %q", p.Title)
		}
	})
}

func TestURLCleansHTML(t *testing.T) {
	var ua atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ua.Store(r.Header.Get("User-Agent"))
		switch r.URL.Path {
		case "/go":
			http.Redirect(w, r, "/article", http.StatusFound)
		case "/article":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, article)
		case "/title-only":
			w.Header().Set("Content-Type", "application/xhtml+xml")
			fmt.Fprint(w, strings.Replace(article, `<meta property="og:title" content="How the growth retainer works">`, "", 1))
		case "/no-title":
			w.Header().Set("Content-Type", "text/html")
			s := strings.Replace(article, `<meta property="og:title" content="How the growth retainer works">`, "", 1)
			fmt.Fprint(w, strings.Replace(s, "<title>Ignored tab title | Example</title>", "", 1))
		case "/plain":
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			fmt.Fprint(w, strings.Repeat("A plain text note about the retainer. ", 10))
		case "/latin1":
			w.Header().Set("Content-Type", "text/html; charset=iso-8859-1")
			body := strings.Replace(article, "monthly engagement", "monthly engagement for caf\xe9 owners", 1)
			fmt.Fprint(w, body)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	o := Options{Policy: testPolicy, Timeout: 2 * time.Second}

	p, err := Fetch(ctx, srv.URL+"/go", o)
	if err != nil {
		t.Fatal(err)
	}
	if got := ua.Load(); got != UserAgent {
		t.Fatalf("User-Agent %v, want %s", got, UserAgent)
	}
	if p.URL != srv.URL+"/go" || p.FinalURL != srv.URL+"/article" {
		t.Fatalf("URL %s FinalURL %s", p.URL, p.FinalURL)
	}
	if p.Title != "How the growth retainer works" {
		t.Fatalf("title %q, want the og:title", p.Title)
	}
	if p.ContentType != "text/html" || p.Bytes != len(article) {
		t.Fatalf("content type %q bytes %d", p.ContentType, p.Bytes)
	}
	for _, want := range []string{"monthly engagement", "kickoff call", "five thousand a month"} {
		if !strings.Contains(p.Text, want) {
			t.Errorf("text lacks %q:\n%s", want, p.Text)
		}
	}
	for _, noise := range []string{"SCRIPT_NOISE", "NAV_NOISE_LINK", "color: red", "<p>"} {
		if strings.Contains(p.Text, noise) {
			t.Errorf("text keeps %q:\n%s", noise, p.Text)
		}
	}

	if p, err = Fetch(ctx, srv.URL+"/title-only", o); err != nil || p.Title != "Ignored tab title | Example" {
		t.Fatalf("<title> fallback: %q %v", p.Title, err)
	}
	u, _ := url.Parse(srv.URL)
	if p, err = Fetch(ctx, srv.URL+"/no-title", o); err != nil || p.Title != u.Hostname() {
		t.Fatalf("host fallback: %q %v", p.Title, err)
	}
	if p, err = Fetch(ctx, srv.URL+"/plain", o); err != nil || p.ContentType != "text/plain" || !strings.HasPrefix(p.Text, "A plain text note") || p.Title != u.Hostname() {
		t.Fatalf("plain text: %+v %v", p, err)
	}
	if p, err = Fetch(ctx, srv.URL+"/latin1", o); err != nil || !strings.Contains(p.Text, "café owners") {
		t.Fatalf("charset: %v %q", err, p.Text)
	}
}

func TestURLNoReadableText422(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/plain" {
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "Too short.")
			return
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<html><head><title>Empty</title><script>`+strings.Repeat("x", 500)+`</script></head><body><div id="app"></div><p>Loading.</p></body></html>`)
	}))
	defer srv.Close()
	for _, path := range []string{"/", "/plain"} {
		_, err := Fetch(context.Background(), srv.URL+path, Options{Policy: testPolicy, Timeout: 2 * time.Second})
		wantAPI(t, err, 422, "no_readable_text")
	}
}

func TestURLNonHTML415(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/pdf":
			w.Header().Set("Content-Type", "application/pdf")
			fmt.Fprint(w, "%PDF-1.7 ...")
		case "/png":
			w.Header().Set("Content-Type", "image/png")
			fmt.Fprint(w, "\x89PNG\r\n\x1a\n")
		case "/json":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"a":1}`)
		case "/sniffed":
			w.Header()["Content-Type"] = nil // no header: sniffed as a PDF
			fmt.Fprint(w, "%PDF-1.7 binary")
		}
	}))
	defer srv.Close()
	for _, path := range []string{"/pdf", "/png", "/json", "/sniffed"} {
		_, err := Fetch(context.Background(), srv.URL+path, Options{Policy: testPolicy, Timeout: 2 * time.Second})
		pe := wantAPI(t, err, 415, "unsupported_media_type")
		if pe.Message != "Only web pages can be added by URL; upload files instead." {
			t.Fatalf("%s: message %q", path, pe.Message)
		}
	}
}

func TestURLTooLarge413(t *testing.T) {
	big := strings.Repeat("<p>The growth retainer is a monthly engagement.</p>\n", 100) // about 5 KB
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		if r.URL.Path == "/chunked" {
			// No Content-Length: the cap applies while reading.
			for i := 0; i < 100; i++ {
				fmt.Fprint(w, "<p>The growth retainer is a monthly engagement.</p>\n")
				w.(http.Flusher).Flush()
			}
			return
		}
		fmt.Fprint(w, big)
	}))
	defer srv.Close()
	for _, path := range []string{"/", "/chunked"} {
		_, err := Fetch(context.Background(), srv.URL+path, Options{Policy: testPolicy, MaxBytes: 2 << 10, Timeout: 2 * time.Second})
		pe := wantAPI(t, err, 413, "too_large")
		if pe.Message != "The page is over 2 KB." {
			t.Fatalf("message %q", pe.Message)
		}
	}
	if got := tooLarge(5 << 20).(*platform.Error).Message; got != "The page is over 5 MB." {
		t.Fatalf("default cap message %q", got)
	}
}

func TestURLUpstreamFailures502(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			time.Sleep(400 * time.Millisecond)
		}
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer srv.Close()
	_, err := Fetch(context.Background(), srv.URL+"/", Options{Policy: testPolicy, Timeout: 2 * time.Second})
	pe := wantAPI(t, err, 502, "upstream_failed")
	if !strings.Contains(pe.Message, "HTTP 500") {
		t.Fatalf("message %q lacks the real status", pe.Message)
	}
	_, err = Fetch(context.Background(), srv.URL+"/slow", Options{Policy: testPolicy, Timeout: 100 * time.Millisecond})
	pe = wantAPI(t, err, 502, "upstream_failed")
	if !strings.Contains(pe.Message, "didn't answer") {
		t.Fatalf("timeout message %q", pe.Message)
	}
	// A closed port is a real network failure, reported as such.
	addr := srv.Listener.Addr().String()
	srv.Close()
	_, err = Fetch(context.Background(), "http://"+addr+"/", Options{Policy: testPolicy, Timeout: time.Second})
	wantAPI(t, err, 502, "upstream_failed")
}
