package handlers

// FounderOS 2.1 W01-MOB-01 (research 06 F-07): mobile chat history and send
// check conversations.user_id first. Another user's conversation answers
// 404, like one that doesn't exist, and nothing is read or written.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func TestMobileChatOwnerOnly(t *testing.T) {
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	up := fostest.UpstreamFor(t, owner)
	ctx := context.Background()
	alice := fostest.NewUser(t, owner, "mob-alice")
	mallory := fostest.NewUser(t, owner, "mob-mallory")

	var conv uuid.UUID
	if err := owner.QueryRow(ctx, `INSERT INTO conversations (user_id, title) VALUES ($1, 'alice private') RETURNING id`, alice.ID).Scan(&conv); err != nil {
		t.Fatal(err)
	}
	const secret = "alice-private-marker-7f3a"
	if _, err := owner.Exec(ctx, `INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'ASSISTANT', $2)`, conv, secret); err != nil {
		t.Fatal(err)
	}
	count := func() int {
		var n int
		if err := owner.QueryRow(ctx, `SELECT count(*) FROM messages WHERE conversation_id = $1`, conv).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	h := NewMobileHandler(up, nil)
	r := gin.New()
	g := r.Group("/api/v1/mobile/v1", middleware.AuthMiddleware(up), middleware.RequireAuth())
	g.GET("/chat/history/:id", h.GetChatHistory)
	g.POST("/chat/message", h.SendChatMessage)
	call := func(u fostest.User, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(u.Cookie())
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	history := "/api/v1/mobile/v1/chat/history/" + conv.String()
	send := `{"conversation_id":"` + conv.String() + `","content":"planted by mallory"}`

	// Refused: another user reads Alice's history.
	w := call(mallory, http.MethodGet, history, "")
	if w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), secret) {
		t.Errorf("another user reads the history: %d %s", w.Code, w.Body.String())
	}
	// Refused: another user writes into Alice's conversation.
	w = call(mallory, http.MethodPost, "/api/v1/mobile/v1/chat/message", send)
	if w.Code != http.StatusNotFound {
		t.Errorf("another user sends into the conversation: %d %s", w.Code, w.Body.String())
	}
	if n := count(); n != 1 {
		t.Errorf("a refused send wrote a message: %d rows, want 1", n)
	}
	// Refused: an id that doesn't exist answers the same 404.
	missing := call(mallory, http.MethodGet, "/api/v1/mobile/v1/chat/history/"+uuid.NewString(), "")
	if missing.Code != http.StatusNotFound {
		t.Errorf("a missing conversation: %d %s", missing.Code, missing.Body.String())
	}
	other := call(mallory, http.MethodGet, history, "")
	if other.Body.String() != missing.Body.String() {
		t.Errorf("another user's conversation and a missing one answer differently: %q vs %q", other.Body.String(), missing.Body.String())
	}

	// The owner still reads and writes.
	w = call(alice, http.MethodGet, history, "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), secret) {
		t.Errorf("the owner reads the history: %d %s", w.Code, w.Body.String())
	}
	w = call(alice, http.MethodPost, "/api/v1/mobile/v1/chat/message", strings.Replace(send, "planted by mallory", "from alice", 1))
	if w.Code != http.StatusOK {
		t.Errorf("the owner sends: %d %s", w.Code, w.Body.String())
	}
	if n := count(); n != 2 {
		t.Errorf("the owner's send: %d rows, want 2", n)
	}
}
