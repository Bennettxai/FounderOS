package notify_test

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
	"github.com/rhl/businessos-backend/internal/services"
)

func init() { gin.SetMode(gin.TestMode) }

// pushServer is a local stand-in for a browser push service (master rule 3:
// no real push service in tests). It decrypts each message (RFC 8291,
// aes128gcm) with the subscriber's keys, so a test reads what the phone
// would show.
type pushServer struct {
	srv  *httptest.Server
	mu   sync.Mutex
	got  []pushMsg
	subs map[string]*subscriber // endpoint path -> keys
}

type subscriber struct {
	priv *ecdh.PrivateKey
	auth []byte
}

type pushMsg struct {
	Path    string
	Headers http.Header
	Payload services.PushPayload
	Err     error
}

func newPushServer(t *testing.T) *pushServer {
	p := &pushServer{subs: map[string]*subscriber{}}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		m := pushMsg{Path: r.URL.Path, Headers: r.Header.Clone()}
		p.mu.Lock()
		sub := p.subs[r.URL.Path]
		p.mu.Unlock()
		if sub == nil {
			m.Err = fmt.Errorf("no subscriber at %s", r.URL.Path)
		} else if plain, err := decrypt(sub, body); err != nil {
			m.Err = err
		} else {
			m.Err = json.Unmarshal(plain, &m.Payload)
		}
		p.mu.Lock()
		p.got = append(p.got, m)
		p.mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(p.srv.Close)
	return p
}

// subscribe stores a push subscription for user, as upstream's subscribe
// route does, pointing at this server. The path is long because upstream
// logs endpoint[:50].
func (p *pushServer) subscribe(t *testing.T, pool *pgxpool.Pool, user string) string {
	t.Helper()
	priv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	path := "/push/v1/" + strings.ReplaceAll(uuid.NewString(), "-", "") + strings.ReplaceAll(uuid.NewString(), "-", "")
	p.mu.Lock()
	p.subs[path] = &subscriber{priv: priv, auth: auth}
	p.mu.Unlock()
	b64 := base64.RawURLEncoding.EncodeToString
	if _, err := pool.Exec(context.Background(), `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)`,
		user, p.srv.URL+path, b64(priv.PublicKey().Bytes()), b64(auth)); err != nil {
		t.Fatal(err)
	}
	return path
}

func (p *pushServer) all() []pushMsg {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]pushMsg(nil), p.got...)
}

func hmacSum(key []byte, parts ...[]byte) []byte {
	h := hmac.New(sha256.New, key)
	for _, x := range parts {
		h.Write(x)
	}
	return h.Sum(nil)
}

// decrypt opens an aes128gcm Web Push message (RFC 8188 and 8291).
func decrypt(sub *subscriber, body []byte) ([]byte, error) {
	if len(body) < 21 {
		return nil, fmt.Errorf("short body")
	}
	salt := body[:16]
	rs := binary.BigEndian.Uint32(body[16:20])
	idlen := int(body[20])
	if len(body) < 21+idlen {
		return nil, fmt.Errorf("short header")
	}
	asPub := body[21 : 21+idlen]
	record := body[21+idlen:]
	if uint32(len(record)) > rs {
		return nil, fmt.Errorf("record over rs")
	}
	pub, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		return nil, err
	}
	shared, err := sub.priv.ECDH(pub)
	if err != nil {
		return nil, err
	}
	prkKey := hmacSum(sub.auth, shared)
	info := append(append([]byte("WebPush: info\x00"), sub.priv.PublicKey().Bytes()...), asPub...)
	ikm := hmacSum(prkKey, info, []byte{1})
	prk := hmacSum(salt, ikm)
	cek := hmacSum(prk, []byte("Content-Encoding: aes128gcm\x00"), []byte{1})[:16]
	nonce := hmacSum(prk, []byte("Content-Encoding: nonce\x00"), []byte{1})[:12]
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain, err := gcm.Open(nil, nonce, record, nil)
	if err != nil {
		return nil, err
	}
	i := bytes.LastIndexByte(plain, 2)
	if i < 0 {
		return nil, fmt.Errorf("no padding delimiter")
	}
	return plain[:i], nil
}

type env struct {
	t       *testing.T
	pool    *pgxpool.Pool
	d       *platform.Deps
	n       *notify.Service
	engine  *gin.Engine
	push    *pushServer
	ws      uuid.UUID
	owner   fostest.User
	admin   fostest.User
	manager fostest.User
	member  fostest.User
}

// newEnv builds FounderOS with push keys generated now (never committed)
// when keys is true, and upstream's login for the notifier.
func newEnv(t *testing.T, keys bool) *env {
	t.Helper()
	if keys {
		pub, priv, err := notify.GenerateKeys()
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("VAPID_PUBLIC_KEY", pub)
		t.Setenv("VAPID_PRIVATE_KEY", priv)
		t.Setenv("VAPID_CONTACT", "mailto:push-test@example.invalid")
	} else {
		t.Setenv("VAPID_PUBLIC_KEY", "")
		t.Setenv("VAPID_PRIVATE_KEY", "")
	}
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "notify-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Upstream = fostest.UpstreamFor(t, pool)
	e := &env{t: t, pool: pool, d: d, n: notify.From(d), push: newPushServer(t)}
	if e.n == nil {
		t.Fatal("Build attached no notifier")
	}
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "ntf-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "notify "+t.Name())
	e.admin, e.manager, e.member = fostest.NewUser(t, pool, "ntf-admin"), fostest.NewUser(t, pool, "ntf-manager"), fostest.NewUser(t, pool, "ntf-member")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	fostest.AddMember(t, pool, e.ws, e.manager, "manager")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	t.Cleanup(e.n.Wait)
	return e
}

func (e *env) userCtx(u fostest.User, role platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: u.ID, Role: role})
}

func (e *env) agentCtx() context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorAgent, ActorID: uuid.NewString()})
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

// waitPushes waits for n push messages (the dispatch runs in the
// background), then a short settle so extra ones would show.
func (e *env) waitPushes(n int) []pushMsg {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for len(e.push.all()) < n && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	e.n.Wait()
	return e.push.all()
}

type resp struct {
	status int
	body   map[string]any
	raw    string
}

func (e *env) call(method, path string, u fostest.User, ws uuid.UUID) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, path, nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

// kind registers a test approval kind deciders at or above role may decide.
func (e *env) kind(role platform.Role) string {
	e.t.Helper()
	name := "w14.test_" + strings.ReplaceAll(uuid.NewString()[:8], "-", "")
	if err := e.d.Approvals.RegisterKind(platform.ApprovalKind{Name: name, Class: platform.ClassWrite, DecideRole: role}); err != nil {
		e.t.Fatal(err)
	}
	return name
}

// noticesFor lists (user, notification) for an approval.
func (e *env) noticesFor(ap uuid.UUID) map[string]uuid.UUID {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT user_id, notification_id FROM fos_approval_notices WHERE approval_id = $1`, ap)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]uuid.UUID{}
	for rows.Next() {
		var u string
		var n uuid.UUID
		if err := rows.Scan(&u, &n); err != nil {
			e.t.Fatal(err)
		}
		out[u] = n
	}
	return out
}
