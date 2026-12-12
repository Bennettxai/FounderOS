package brain_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
)

// W06-50: with the embedder down, the brain says Keyword search everywhere it
// reports search (state, search, the brain view's meta), and with it up,
// nowhere.
func TestKeywordOnlyBadge(t *testing.T) {
	for _, down := range []bool{false, true} {
		e := newEnv(t)
		tn := e.tenant("keyword")
		e.seed(tn, 2, "inbox")
		if down {
			e.fake.SetMode(oe.ModeEmbedderDown)
		}
		s := e.state(tn)
		if s.State != brain.StateLive || s.KeywordOnly != down {
			t.Fatalf("embedder down %v: state %s keyword_only %v", down, s.State, s.KeywordOnly)
		}
		r, sb := e.search(tn, "growth", "")
		want(t, r, http.StatusOK)
		if sb.KeywordOnly != down {
			t.Fatalf("embedder down %v: search keyword_only %v", down, sb.KeywordOnly)
		}
		r = e.do(http.MethodGet, api+"/graph?view=brain", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var g struct {
			Meta struct {
				OE *struct {
					KeywordOnly bool `json:"keyword_only"`
				} `json:"oe"`
			} `json:"meta"`
		}
		if err := json.Unmarshal(r.body, &g); err != nil || g.Meta.OE == nil {
			t.Fatalf("view=brain meta: %v %s", err, r.body)
		}
		if g.Meta.OE.KeywordOnly != down {
			t.Fatalf("embedder down %v: view=brain meta.oe.keyword_only %v", down, g.Meta.OE.KeywordOnly)
		}
	}
}
