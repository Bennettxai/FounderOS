package settings_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/services"
)

func TestProfileValidation(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("prof")
	// A fresh workspace: its name, and nothing else is made up.
	r := e.do("GET", base+"/profile", &a.member, a.ws, nil)
	want(t, r, 200)
	var p map[string]any
	r.json(t, &p)
	if p["name"] != "prof" || p["timezone"] != nil || p["tagline"] != nil || p["business_profile"] != nil || p["logo_url"] != nil {
		t.Fatalf("fresh profile: %s", r.body)
	}
	for _, c := range []struct {
		body map[string]any
		code string
	}{
		{map[string]any{"name": ""}, "invalid_name"},
		{map[string]any{"tagline": strings.Repeat("x", 121)}, "invalid_tagline"},
		{map[string]any{"description": strings.Repeat("x", 2001)}, "invalid_description"},
		{map[string]any{"website": "http://example.com"}, "invalid_website"},
		{map[string]any{"website": "https://" + strings.Repeat("a", 200) + ".com"}, "invalid_website"},
		{map[string]any{"website": "javascript:alert(1)"}, "invalid_website"},
		{map[string]any{"timezone": "Mars/Olympus"}, "invalid_timezone"},
		{map[string]any{"timezone": "Local"}, "invalid_timezone"},
		{map[string]any{"business_profile": map[string]any{"summary": "x", "confidence": "certain"}}, "invalid_business_profile"},
		{map[string]any{"business_profile": map[string]any{"summary": "x", "confidence": "low", "suggested_departments": []string{"1", "2", "3", "4", "5", "6", "7", "8", "9"}}}, "invalid_business_profile"},
	} {
		wantErr(t, e.do("PUT", base+"/profile", &a.admin, a.ws, c.body), 400, c.code)
	}
	// Members can read but not write.
	wantErr(t, e.do("PUT", base+"/profile", &a.member, a.ws, map[string]any{"tagline": "x"}), 403, "role_required")

	r = e.do("PUT", base+"/profile", &a.admin, a.ws, map[string]any{
		"name": "  Acme  ", "tagline": "We make things", "website": "https://acme.example", "timezone": "Europe/London",
		"business_profile": map[string]any{"summary": "Acme makes things.", "industry": "Making", "offers": []string{"Things", "things"},
			"audience": "Everyone", "tools_detected": []string{}, "suggested_departments": []string{"Sales"}, "confidence": "medium", "extra": "dropped"},
	})
	want(t, r, 200)
	r.json(t, &p)
	bp := p["business_profile"].(map[string]any)
	if p["name"] != "Acme" || p["timezone"] != "Europe/London" || p["profile_source"] != "manual" || p["profile_confirmed_at"] == nil {
		t.Fatalf("saved profile: %s", r.body)
	}
	if _, ok := bp["extra"]; ok || len(bp["offers"].([]any)) != 1 {
		t.Fatalf("unknown keys kept or duplicates not dropped: %v", bp)
	}
	// Omitted fields stay; null clears.
	r = e.do("PUT", base+"/profile", &a.admin, a.ws, []byte(`{"tagline": null}`))
	want(t, r, 200)
	r.json(t, &p)
	if p["tagline"] != nil || p["website"] != "https://acme.example" || p["business_profile"] == nil {
		t.Fatalf("partial update: %s", r.body)
	}
}

func pngBytes(t *testing.T) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	img.Set(1, 1, color.RGBA{1, 2, 3, 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func (e *env) upload(u *fostest.User, ws uuid.UUID, name string, data []byte) resp {
	e.t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	fw, _ := mw.CreateFormFile("file", name)
	_, _ = fw.Write(data)
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, base+"/profile/logo", &b)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

// TestLogoSniffedType: the type is sniffed from the bytes, never the name.
func TestLogoSniffedType(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("logo")
	// An SVG (script-capable) renamed .png is refused.
	wantErr(t, e.upload(&a.admin, a.ws, "logo.png", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)), 400, "unsupported_type")
	// A real PNG named .gif is stored as a PNG.
	r := e.upload(&a.admin, a.ws, "logo.gif", pngBytes(t))
	want(t, r, 200)
	var out struct {
		LogoURL string `json:"logo_url"`
	}
	r.json(t, &out)
	if !strings.HasPrefix(out.LogoURL, "/api/v1/fos/media/") {
		t.Fatalf("logo_url %q", out.LogoURL)
	}
	var key string
	if err := e.pool.QueryRow(context.Background(), `SELECT logo_key FROM fos_workspace_profile WHERE workspace_id = $1`, a.ws).Scan(&key); err != nil {
		t.Fatal(err)
	}
	if key != a.ws.String()+"/settings/logo/logo.png" {
		t.Fatalf("logo key %q", key)
	}
	// Over 2 MB is a 413.
	big := append(pngBytes(t), make([]byte, 2<<20)...)
	wantErr(t, e.upload(&a.admin, a.ws, "big.png", big), 413, "file_too_large")
	// Members can't upload.
	wantErr(t, e.upload(&a.member, a.ws, "logo.png", pngBytes(t)), 403, "role_required")
	// The profile now carries a fresh signed link.
	var p map[string]any
	e.do("GET", base+"/profile", &a.member, a.ws, nil).json(t, &p)
	if u, _ := p["logo_url"].(string); !strings.HasPrefix(u, "/api/v1/fos/media/") {
		t.Fatalf("profile logo_url %v", p["logo_url"])
	}
}

// TestWorkspaceNameParity: Settings writes the same upstream column the
// upstream handler does, and each sees the other's write.
func TestWorkspaceNameParity(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("parity")
	up := services.NewWorkspaceService(e.pool)
	want(t, e.do("PUT", base+"/profile", &a.owner, a.ws, map[string]any{"name": "Renamed by Settings"}), 200)
	w, err := up.GetWorkspace(context.Background(), a.ws)
	if err != nil || w.Name != "Renamed by Settings" {
		t.Fatalf("upstream sees %+v, %v", w, err)
	}
	n := "Renamed upstream"
	if _, err := up.UpdateWorkspace(context.Background(), a.ws, services.UpdateWorkspaceRequest{Name: &n}); err != nil {
		t.Fatal(err)
	}
	var p map[string]any
	e.do("GET", base+"/profile", &a.member, a.ws, nil).json(t, &p)
	if p["name"] != n {
		t.Fatalf("Settings sees %v", p["name"])
	}
	// The SECURITY DEFINER rename only touches the scoped workspace.
	b := e.tenant("parity-other")
	want(t, e.do("PUT", base+"/profile", &a.owner, a.ws, map[string]any{"name": "Only A"}), 200)
	if e.count(`SELECT count(*) FROM workspaces WHERE id = $1 AND name = 'parity-other'`, b.ws) != 1 {
		t.Fatal("another workspace was renamed")
	}
}
