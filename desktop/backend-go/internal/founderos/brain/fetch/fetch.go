// Package fetch reads one public web page for brain ingest (spec/modules/
// M07-brain.md §6.6): Go fetches the page and cleans it, then the brain
// ingests the text. One page, no crawl, no JavaScript.
//
// The guard is DNS-rebinding safe: every IP is checked at dial time, in the
// net.Dialer Control hook, against the address the socket is about to
// connect to (after resolution), so a name that resolved to a public address
// earlier can't be pointed at a private one for the real connection. Literal
// IPs in the URL, every redirect hop and its scheme are checked too.
// Environment proxies are never used (a proxy would move the dial elsewhere).
//
// Production uses Public. Tests inject a Policy that also allows the httptest
// loopback server; there is no loopback allowance in production code.
package fetch

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/go-shiori/go-readability"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

// UserAgent is sent on every request.
const UserAgent = "FounderOS-Ingest/1"

// MinTextChars is the least cleaned text a page must hold (fewer is 422
// no_readable_text).
const MinTextChars = 200

// Defaults (FOS_BRAIN_URL_FETCH_MAX_MB overrides MaxBytes in the caller).
const (
	DefaultMaxBytes     int64 = 5 << 20
	DefaultTimeout            = 10 * time.Second
	DefaultMaxRedirects       = 5
)

// Policy decides which resolved IPs may be dialled (nil error: allowed).
type Policy func(ip net.IP) error

// Options tune one Fetch. Zero values take the defaults.
type Options struct {
	MaxBytes     int64         // body cap, default 5 MB
	Timeout      time.Duration // whole fetch including redirects, default 10 s
	MaxRedirects int           // default 5
	Policy       Policy        // default Public
	Resolver     *net.Resolver // optional (tests); default the system resolver
}

// Page is a fetched, cleaned page.
type Page struct {
	URL         string // as given
	FinalURL    string // after redirects (the ingest source_id)
	Title       string // og:title, then <title>, then the host
	Text        string // the readable text
	ContentType string // the response media type
	Bytes       int    // body bytes read
}

// refusal is a URL or address the guard won't fetch. It survives the dialer's
// and the HTTP client's error wrapping (errors.As).
type refusal struct{ msg string }

func (r *refusal) Error() string { return r.msg }

func refuse(msg string) error { return &refusal{msg: msg} }

const publicOnly = "only public web pages can be added."

var (
	cgnat    = mustCIDR("100.64.0.0/10")
	thisNet  = mustCIDR("0.0.0.0/8")
	nat64    = mustCIDR("64:ff9b::/96")
	ipv4Bcst = net.IPv4bcast
)

func mustCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic(err)
	}
	return n
}

// Public refuses every address that isn't on the public internet: loopback,
// RFC 1918 private, link-local (including the 169.254.169.254 metadata
// service), CGNAT 100.64/10, unique-local fc00::/7, unspecified and
// multicast, in IPv4, IPv6 and IPv4-mapped IPv6 form.
func Public(ip net.IP) error {
	if ip == nil {
		return refuse("That address can't be read; " + publicOnly)
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4 // IPv4-mapped IPv6 (::ffff:a.b.c.d) is checked as IPv4
	} else if nat64.Contains(ip) {
		ip = net.IP(ip[12:16]).To4() // NAT64 embeds an IPv4 address
	}
	switch {
	case ip.IsLoopback():
		return refuse("That address points at this computer; " + publicOnly)
	case ip.IsUnspecified() || thisNet.Contains(ip):
		return refuse("That address is unspecified; " + publicOnly)
	case ip.IsLinkLocalUnicast():
		return refuse("That address is link-local (such as a cloud metadata service); " + publicOnly)
	case ip.IsMulticast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() || ip.Equal(ipv4Bcst):
		return refuse("That address is multicast or broadcast; " + publicOnly)
	case ip.IsPrivate():
		return refuse("That address is on a private network; " + publicOnly)
	case cgnat.Contains(ip):
		return refuse("That address is on a carrier-grade NAT network; " + publicOnly)
	}
	return nil
}

// Fetch reads one page and returns its readable text.
func Fetch(ctx context.Context, rawURL string, o Options) (Page, error) {
	o = o.withDefaults()
	page := Page{URL: rawURL}
	u, err := checkURL(rawURL, o.Policy)
	if err != nil {
		return page, asAPI(err, o)
	}
	ctx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()

	client := o.client()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return page, asAPI(refuse("That isn't a web address."), o)
	}
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Accept", "text/html, application/xhtml+xml, text/plain;q=0.9")
	resp, err := client.Do(req)
	if err != nil {
		return page, asAPI(err, o)
	}
	defer resp.Body.Close()
	page.FinalURL = resp.Request.URL.String()

	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return page, platform.UpstreamFailed("The website", fmt.Errorf("it answered HTTP %d %s", resp.StatusCode, http.StatusText(resp.StatusCode)))
	}
	if resp.ContentLength > o.MaxBytes {
		return page, tooLarge(o.MaxBytes)
	}
	media, params := mediaType(resp.Header.Get("Content-Type"))
	if media != "" && !allowedMedia(media) {
		return page, unsupported()
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, o.MaxBytes+1))
	if err != nil {
		return page, asAPI(err, o)
	}
	if int64(len(body)) > o.MaxBytes {
		return page, tooLarge(o.MaxBytes)
	}
	page.Bytes = len(body)
	if media == "" {
		media, params = mediaType(http.DetectContentType(body))
		if !allowedMedia(media) {
			return page, unsupported()
		}
	}
	page.ContentType = media

	text, err := decode(body, media, params)
	if err != nil {
		return page, platform.UpstreamFailed("The website", fmt.Errorf("its text can't be decoded: %w", err))
	}
	final := resp.Request.URL
	if media == "text/plain" {
		page.Title = final.Hostname()
		page.Text = tidy(text)
	} else {
		page.Title, page.Text, err = clean(text, final)
		if err != nil {
			return page, platform.UpstreamFailed("The website", fmt.Errorf("its page can't be read: %w", err))
		}
	}
	if utf8.RuneCountInString(page.Text) < MinTextChars {
		return page, platform.ProviderRefused("no_readable_text",
			fmt.Sprintf("That page has no readable text (under %d characters after cleaning).", MinTextChars))
	}
	return page, nil
}

func (o Options) withDefaults() Options {
	if o.MaxBytes <= 0 {
		o.MaxBytes = DefaultMaxBytes
	}
	if o.Timeout <= 0 {
		o.Timeout = DefaultTimeout
	}
	if o.MaxRedirects <= 0 {
		o.MaxRedirects = DefaultMaxRedirects
	}
	if o.Policy == nil {
		o.Policy = Public
	}
	return o
}

// client dials only through the Control hook and never through a proxy.
func (o Options) client() *http.Client {
	policy := o.Policy
	tr := o.transport()
	maxRedir := o.MaxRedirects
	// The guard sits in front of the SSRF dialer: a demo scope is refused
	// before any dial (W12 §3.3); every other scope dials only through the
	// Control hook in transport.
	return platform.OutboundWrap("fetch", &http.Client{
		Transport: tr,
		Timeout:   o.Timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRedir {
				return refuse(fmt.Sprintf("The page redirected more than %d times.", maxRedir))
			}
			if _, err := checkURL(req.URL.String(), policy); err != nil {
				return err
			}
			req.Header.Set("User-Agent", UserAgent)
			return nil
		},
	})
}

// transport is the reader's own transport: no proxy, and every dial through
// the Control hook, which checks the address the socket connects to.
func (o Options) transport() *http.Transport {
	policy := o.Policy
	dialer := &net.Dialer{
		Timeout:  o.Timeout,
		Resolver: o.Resolver,
		// Control runs after resolution, on the exact address the socket
		// connects to: the dial-time recheck.
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return refuse("That address can't be read; " + publicOnly)
			}
			return policy(net.ParseIP(host))
		},
	}
	return &http.Transport{
		Proxy:                 nil,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   o.Timeout,
		ResponseHeaderTimeout: o.Timeout,
		MaxIdleConns:          1,
		IdleConnTimeout:       time.Second,
		DisableKeepAlives:     true,
	}
}

// Func is a page reader: Fetch, or Fake.
type Func func(ctx context.Context, rawURL string, o Options) (Page, error)

// Fake is the reader a demo workspace uses (W12 §3.2): it checks the URL the
// same way, reads nothing from the network, and returns a short page named
// after the link.
func Fake(_ context.Context, rawURL string, o Options) (Page, error) {
	o = o.withDefaults()
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return Page{URL: rawURL}, asAPI(refuse("Paste a link that starts with http or https."), o)
	}
	name := strings.Trim(u.Path, "/")
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	name = strings.TrimSpace(strings.NewReplacer("-", " ", "_", " ", ".html", "", ".htm", "").Replace(name))
	host := strings.TrimPrefix(u.Hostname(), "www.")
	title := host
	if name != "" {
		title = strings.ToUpper(name[:1]) + name[1:] + " | " + host
	}
	text := title + "\n\nSaved from " + host + ". The page covers how the team runs this part of the work: " +
		"who owns each step, what a good result looks like, and the checks before anything goes to a client."
	return Page{URL: rawURL, FinalURL: u.String(), Title: title, Text: text, ContentType: "text/html", Bytes: len(text)}, nil
}

// checkURL accepts http and https URLs with a host. A literal IP host is
// checked against the policy before anything is sent.
func checkURL(raw string, policy Policy) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u == nil {
		return nil, refuse("That isn't a web address.")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	default:
		return nil, refuse("Only http and https web pages can be added.")
	}
	if u.User != nil {
		return nil, refuse("Web addresses with a user name or password can't be added.")
	}
	host := u.Hostname()
	if host == "" {
		return nil, refuse("That web address has no host.")
	}
	if ip := net.ParseIP(host); ip != nil {
		if err := policy(ip); err != nil {
			return nil, err
		}
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return nil, refuse("That web address has a bad port.")
		}
	}
	return u, nil
}

// asAPI maps a fetch error to the API error the caller returns.
func asAPI(err error, o Options) error {
	var r *refusal
	if errors.As(err, &r) {
		return platform.BadRequest("url_refused", r.msg)
	}
	var pe *platform.Error
	if errors.As(err, &pe) {
		return pe
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return platform.UpstreamFailed("The website", fmt.Errorf("it didn't answer within %s", o.Timeout))
	}
	var ue *url.Error
	if errors.As(err, &ue) && ue.Timeout() {
		return platform.UpstreamFailed("The website", fmt.Errorf("it didn't answer within %s", o.Timeout))
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return platform.UpstreamFailed("The website", fmt.Errorf("its name can't be found (%s)", dnsErr.Name))
	}
	return platform.UpstreamFailed("The website", unwrapURL(err))
}

func unwrapURL(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) && ue.Err != nil {
		return ue.Err
	}
	return err
}

func tooLarge(max int64) error {
	return platform.Errf(http.StatusRequestEntityTooLarge, "too_large", "The page is over %s.", size(max))
}

func unsupported() error {
	return platform.Errf(http.StatusUnsupportedMediaType, "unsupported_media_type", "Only web pages can be added by URL; upload files instead.")
}

func size(n int64) string {
	switch {
	case n >= 1<<20 && n%(1<<20) == 0:
		return fmt.Sprintf("%d MB", n>>20)
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10 && n%(1<<10) == 0:
		return fmt.Sprintf("%d KB", n>>10)
	default:
		return fmt.Sprintf("%d bytes", n)
	}
}

func mediaType(v string) (string, map[string]string) {
	if strings.TrimSpace(v) == "" {
		return "", nil
	}
	m, params, err := mime.ParseMediaType(v)
	if err != nil {
		return strings.ToLower(strings.TrimSpace(strings.Split(v, ";")[0])), nil
	}
	return strings.ToLower(m), params
}

func allowedMedia(m string) bool {
	return m == "text/html" || m == "application/xhtml+xml" || m == "text/plain"
}

// decode turns the body into UTF-8 using the declared or sniffed charset.
func decode(body []byte, media string, params map[string]string) (string, error) {
	ct := media
	if cs := params["charset"]; cs != "" {
		ct += "; charset=" + cs
	}
	r, err := charset.NewReader(bytes.NewReader(body), ct)
	if err != nil {
		return "", err
	}
	b, err := io.ReadAll(r)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// clean picks the title (og:title, then <title>, then the host) and the
// article text (go-readability).
func clean(doc string, final *url.URL) (string, string, error) {
	root, err := html.Parse(strings.NewReader(doc))
	if err != nil {
		return "", "", err
	}
	og, titleTag := titles(root)
	title := firstNonEmpty(og, titleTag, final.Hostname())
	art, err := readability.FromDocument(root, final)
	if err != nil {
		return title, "", nil // nothing readable: the caller's 422
	}
	return title, tidy(art.TextContent), nil
}

func titles(n *html.Node) (og, title string) {
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "meta":
				var prop, content string
				for _, a := range n.Attr {
					switch strings.ToLower(a.Key) {
					case "property", "name":
						if strings.EqualFold(strings.TrimSpace(a.Val), "og:title") {
							prop = "og:title"
						}
					case "content":
						content = a.Val
					}
				}
				if prop == "og:title" && og == "" {
					og = collapse(content)
				}
			case "title":
				if title == "" && n.FirstChild != nil {
					title = collapse(textOf(n))
				}
			case "svg":
				return // an svg <title> is not the page title
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return og, title
}

func textOf(n *html.Node) string {
	var b strings.Builder
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.TextNode {
			b.WriteString(c.Data)
		}
	}
	return b.String()
}

func collapse(s string) string { return strings.Join(strings.Fields(s), " ") }

// tidy trims each line and keeps at most one blank line between paragraphs.
func tidy(s string) string {
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	blank := true
	for _, l := range lines {
		l = collapse(l)
		if l == "" {
			if !blank {
				out = append(out, "")
			}
			blank = true
			continue
		}
		out = append(out, l)
		blank = false
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}
