package llm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// ---- fixtures ----

func solid(w, h int, c color.Color) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, c)
		}
	}
	return img
}

func pngOf(t testing.TB, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, solid(w, h, color.RGBA{R: 220, A: 255})); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// testPDF is a small valid PDF: one Helvetica line per page, a real xref.
func testPDF(pages int, text string) []byte {
	var b bytes.Buffer
	var offs []int
	obj := func(s string) {
		offs = append(offs, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", len(offs), s)
	}
	b.WriteString("%PDF-1.4\n")
	kids := ""
	for i := 0; i < pages; i++ {
		kids += fmt.Sprintf("%d 0 R ", 4+2*i)
	}
	obj("<< /Type /Catalog /Pages 2 0 R >>")
	obj(fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", kids, pages))
	obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	for i := 0; i < pages; i++ {
		obj(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>", 5+2*i))
		s := fmt.Sprintf("BT /F1 24 Tf 72 700 Td (%s) Tj ET", text)
		obj(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(s), s))
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(offs)+1)
	for _, o := range offs {
		fmt.Fprintf(&b, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offs)+1, xref)
	return b.Bytes()
}

// webpVP8X is a WebP header with an extended (VP8X) chunk of size w x h.
func webpVP8X(w, h int) []byte {
	b := []byte("RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x00\x00\x00\x00")
	w, h = w-1, h-1
	b = append(b, byte(w), byte(w>>8), byte(w>>16), byte(h), byte(h>>8), byte(h>>16))
	return append(b, make([]byte, 16)...)
}

func wantCode(t *testing.T, err error, code, contains string) {
	t.Helper()
	if err == nil {
		t.Fatalf("want %s, got no error", code)
	}
	pe := platform.AsError(err)
	if pe.Code != code || !strings.Contains(pe.Message, contains) {
		t.Fatalf("want %s containing %q, got %s: %s", code, contains, pe.Code, pe.Message)
	}
}

// ---- checks ----

func TestCheckMediaSniffsSizesAndCaps(t *testing.T) {
	// The type comes from the bytes, not the label.
	b, err := CheckMedia(Image(pngOf(t, 30, 20), "image/jpeg", "shot.png"))
	if err != nil || b.MediaType != "image/png" || b.w != 30 || b.h != 20 {
		t.Fatalf("png: %+v %v", b.MediaType, err)
	}
	var jb, gb bytes.Buffer
	_ = jpeg.Encode(&jb, solid(64, 48, color.White), nil)
	_ = gif.Encode(&gb, solid(10, 12, color.Black), nil)
	for _, c := range []struct {
		data       []byte
		mt         string
		w, h, toks int
	}{
		{jb.Bytes(), "image/jpeg", 64, 48, 3 * 2},
		{gb.Bytes(), "image/gif", 10, 12, 1},
		{webpVP8X(1920, 1080), "image/webp", 1920, 1080, 69 * 39},
	} {
		b, err := CheckMedia(Image(c.data, "", ""))
		if err != nil || b.MediaType != c.mt || b.w != c.w || b.h != c.h {
			t.Fatalf("%s: %s %dx%d %v", c.mt, b.MediaType, b.w, b.h, err)
		}
		if got := mediaTokens(b); got != int64(c.toks) {
			t.Fatalf("%s tokens %d want %d", c.mt, got, c.toks)
		}
	}
	if got := mediaTokens(Block{Type: BlockImage, Data: webpVP8X(6000, 6000), MediaType: "image/webp"}); got != maxImageTokens {
		t.Fatalf("a big image's ceiling is %d, want %d", got, maxImageTokens)
	}

	_, err = CheckMedia(Image([]byte("not an image at all"), "image/png", "fake.png"))
	wantCode(t, err, "media_type_not_allowed", "fake.png isn't a JPEG, PNG, WebP or GIF image.")
	_, err = CheckMedia(Image(nil, "", ""))
	wantCode(t, err, "media_empty", "This image is empty.")
	// Over the byte cap: refused with a resize note.
	big := append(pngOf(t, 4, 4), make([]byte, MaxImageBytes)...)
	_, err = CheckMedia(Image(big, "", "huge.png"))
	wantCode(t, err, "image_too_large", "the model takes images up to 7.0 MB. Resize it to at most 2576 px on the long side")
	// Over the side cap.
	_, err = CheckMedia(Image(pngOf(t, 8001, 2), "", "wide.png"))
	wantCode(t, err, "image_too_large", "wide.png is 8001x2 px; the model takes images up to 8000 px a side. Resize it")

	// PDFs: pages estimated from page objects; locked and fake ones refused.
	d, err := CheckMedia(PDF(testPDF(3, "hello"), "deck.pdf"))
	if err != nil || d.pages != 3 || mediaTokens(d) != 3*pdfPageTokens {
		t.Fatalf("pdf: pages %d tokens %d %v", d.pages, mediaTokens(d), err)
	}
	locked := bytes.Replace(testPDF(1, "x"), []byte("/Root 1 0 R"), []byte("/Root 1 0 R /Encrypt 9 0 R"), 1)
	_, err = CheckMedia(PDF(locked, "locked.pdf"))
	wantCode(t, err, "document_locked", "locked.pdf is password-protected")
	_, err = CheckMedia(PDF(pngOf(t, 2, 2), "fake.pdf"))
	wantCode(t, err, "media_type_not_allowed", "fake.pdf isn't a PDF.")
}

// ---- Run: the stub, storage keys, the budget ----

func TestStubAcceptsMediaEchoesCountsAndMetersTheirTokens(t *testing.T) {
	e, s := stubEnv(t)
	img := pngOf(t, 56, 28) // 2 x 1 patches
	doc := testPDF(2, "hi")
	res, err := s.Run(e.ctx, Request{Messages: []Message{{Role: "user", Content: []Block{
		Image(img, "", "a.png"), PDF(doc, "b.pdf"), {Type: BlockText, Text: "what is this"},
	}}}, Source: Source{Module: "agents"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Text != "stub reply: what is this [media: 1 image, 1 document]" {
		t.Fatalf("reply %q", res.Text)
	}
	rows := e.usage(t)
	want := int64((len("what is this")+3)/4) + 2 + 2*pdfPageTokens
	if len(rows) != 1 || *rows[0].in != want || res.Usage.In != want {
		t.Fatalf("tokens in %d (result %d), want %d", *rows[0].in, res.Usage.In, want)
	}
}

// recording wraps the stub and keeps every turn it was sent.
type recording struct {
	mu    sync.Mutex
	turns []Turn
}

func (*recording) Name() string { return "stub" }
func (*recording) Live() bool   { return false }
func (r *recording) Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error) {
	r.mu.Lock()
	r.turns = append(r.turns, t)
	r.mu.Unlock()
	return Stub{}.Complete(ctx, t, onText)
}

func (r *recording) last(t *testing.T) Turn {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.turns) == 0 {
		t.Fatal("no turn was sent")
	}
	return r.turns[len(r.turns)-1]
}

func withStorage(t *testing.T, e *tenv) *storage.Store {
	t.Helper()
	l, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st := storage.NewStore(storage.Options{Backend: l})
	storage.Attach(e.d, st)
	return st
}

func put(t *testing.T, st *storage.Store, ws uuid.UUID, name string, data []byte) string {
	t.Helper()
	key, err := storage.Key(ws, "chat", uuid.NewString(), name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Put(context.Background(), key, bytes.NewReader(data), storage.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	return key
}

func TestRunReadsMediaKeysAndNotesWhatItCantSend(t *testing.T) {
	e, s := stubEnv(t)
	st := withStorage(t, e)
	rec := &recording{}
	s.UseProvider(rec)
	img := pngOf(t, 40, 40)
	good := put(t, st, e.ws, "good.png", img)
	doc := put(t, st, e.ws, "deck.pdf", testPDF(1, "x"))
	huge := put(t, st, e.ws, "huge.png", append(pngOf(t, 2, 2), make([]byte, MaxImageBytes)...))
	foreign := strings.Replace(good, e.ws.String(), uuid.NewString(), 1)
	gone := strings.Replace(good, "good.png", "gone.png", 1)
	msgs := []Message{{Role: "user", Content: []Block{
		ImageKey(good, "good.png"), PDFKey(doc, "deck.pdf"), ImageKey(huge, "huge.png"), ImageKey(foreign, "other.png"), ImageKey(gone, "gone.png"),
		{Type: BlockText, Text: "look"},
	}}}
	res, err := s.Run(e.ctx, Request{Messages: msgs})
	if err != nil {
		t.Fatal(err)
	}
	// The stub saw one image and one PDF; the rest reached it as notes.
	if !strings.HasPrefix(res.Text, "stub reply: [not sent") || !strings.HasSuffix(res.Text, "look [media: 1 image, 1 document]") {
		t.Fatalf("reply %q", res.Text)
	}
	got := rec.last(t).Messages[0].Content
	if got[0].Type != BlockImage || !bytes.Equal(got[0].Data, img) || got[0].MediaType != "image/png" || got[1].Type != BlockDocument || got[1].MediaType != "application/pdf" {
		t.Fatalf("loaded blocks %+v %+v", got[0].Type, got[1].Type)
	}
	for i, want := range []string{
		"[not sent to the model: huge.png is 7.0 MB; the model takes images up to 7.0 MB. Resize it to at most 2576 px on the long side",
		"[not sent to the model: other.png isn't one of this workspace's files.]",
		"[not sent to the model: gone.png is gone from storage.]",
	} {
		if b := got[2+i]; b.Type != BlockText || !strings.HasPrefix(b.Text, want) {
			t.Fatalf("block %d: %+v", 2+i, b)
		}
	}
	// The caller's message is untouched.
	if msgs[0].Content[0].Data != nil || msgs[0].Content[2].Type != BlockImage {
		t.Fatal("Run changed the caller's blocks")
	}
	// Media is the same check for a caller that wants it before Run.
	if _, err := s.Media(e.ctx, ImageKey(huge, "huge.png")); platform.AsError(err).Code != "image_too_large" {
		t.Fatalf("Media: %v", err)
	}
}

func TestMediaBudgetKeepsTheNewest(t *testing.T) {
	e, s := stubEnv(t)
	rec := &recording{}
	s.UseProvider(rec)
	img := pngOf(t, 8, 8)
	var msgs []Message
	for i := 0; i < MaxMediaBlocks+2; i++ {
		msgs = append(msgs, Message{Role: "user", Content: []Block{Image(img, "", fmt.Sprintf("p%02d.png", i)), {Type: BlockText, Text: "photo"}}},
			AssistantText("ok"))
	}
	msgs = append(msgs, UserText("which was first?"))
	if _, err := s.Run(e.ctx, Request{Messages: msgs}); err != nil {
		t.Fatal(err)
	}
	sent := 0
	var notes []string
	for _, m := range rec.last(t).Messages {
		for _, b := range m.Content {
			switch {
			case b.Type == BlockImage:
				sent++
			case strings.HasPrefix(b.Text, "[not sent"):
				notes = append(notes, b.Text)
			}
		}
	}
	if sent != MaxMediaBlocks || len(notes) != 2 || !strings.Contains(notes[0], "p00.png; this request already carries 20 images and PDFs.") {
		t.Fatalf("sent %d, notes %v", sent, notes)
	}
}

// ---- providers ----

func anthropicUsageStream(in int) string {
	return strings.Replace(anthropicTextStream, `"input_tokens":200`, `"input_tokens":`+strconv.Itoa(in), 1)
}

func TestAnthropicSendsImageAndDocumentBlocks(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, anthropicUsageStream(1789))
	}))
	defer srv.Close()
	e := newTenv(t, nil)
	e.d.Spend = platform.NewSpend(e.pool, e.d.Activity, nil, true, 5)
	s := New(e.d)
	s.UseProvider(NewAnthropic("test-key", srv.URL, nil, option.WithMaxRetries(0)))
	img, doc := pngOf(t, 30, 30), testPDF(1, "x")
	_, err := s.Run(e.ctx, Request{MaxTokens: 256, Messages: []Message{{Role: "user", Content: []Block{
		Image(img, "", "a.png"), PDF(doc, "deck.pdf"), {Type: BlockText, Text: "Describe both."},
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	msgs, _ := body["messages"].([]any)
	content, _ := msgs[0].(map[string]any)["content"].([]any)
	if len(content) != 3 {
		t.Fatalf("content %v", content)
	}
	im, _ := content[0].(map[string]any)
	src, _ := im["source"].(map[string]any)
	if im["type"] != "image" || src["type"] != "base64" || src["media_type"] != "image/png" || src["data"] != base64.StdEncoding.EncodeToString(img) {
		t.Fatalf("image block %v", im)
	}
	dc, _ := content[1].(map[string]any)
	dsrc, _ := dc["source"].(map[string]any)
	if dc["type"] != "document" || dc["title"] != "deck.pdf" || dsrc["media_type"] != "application/pdf" || dsrc["data"] != base64.StdEncoding.EncodeToString(doc) {
		t.Fatalf("document block %v", dc)
	}
	if tx, _ := content[2].(map[string]any); tx["type"] != "text" || tx["text"] != "Describe both." {
		t.Fatalf("text block %v", tx)
	}
	// Metering takes the input tokens Claude reports (images and pages included).
	rows := e.usage(t)
	if len(rows) != 1 || *rows[0].in != 1789 {
		t.Fatalf("usage %+v", rows)
	}
	want, _ := CostCents("claude-sonnet-5-5", Usage{In: 1789, Out: 6})
	if rows[0].cost == nil || *rows[0].cost != want {
		t.Fatalf("cost %v want %v", rows[0].cost, want)
	}
}

func TestOpenAICompatSendsImagesAsDataURLsAndSaysNoToPDFs(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, openAIStream)
	}))
	defer srv.Close()
	img := pngOf(t, 10, 10)
	b, err := CheckMedia(Image(img, "", "a.png"))
	if err != nil {
		t.Fatal(err)
	}
	p := NewOpenAICompat(srv.URL+"/v1", "gw-key", nil)
	if _, err := p.Complete(context.Background(), Turn{Model: "anthropic/claude-sonnet-5-5", MaxTokens: 50, Messages: []Message{
		{Role: "user", Content: []Block{b, PDF(testPDF(1, "x"), "deck.pdf"), {Type: BlockText, Text: "Describe."}}},
	}}, nil); err != nil {
		t.Fatal(err)
	}
	msgs, _ := got["messages"].([]any)
	parts, ok := msgs[0].(map[string]any)["content"].([]any)
	if !ok || len(parts) != 3 {
		t.Fatalf("content %v", msgs[0])
	}
	p0, _ := parts[0].(map[string]any)
	url, _ := p0["image_url"].(map[string]any)
	if p0["type"] != "image_url" || url["url"] != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(img) {
		t.Fatalf("image part %v", p0)
	}
	p1, _ := parts[1].(map[string]any)
	if p1["type"] != "text" || !strings.Contains(p1["text"].(string), "deck.pdf is a PDF, and the openai_compat model gateway can't take PDF documents") {
		t.Fatalf("pdf part %v", p1)
	}
	if p2, _ := parts[2].(map[string]any); p2["text"] != "Describe." {
		t.Fatalf("text part %v", p2)
	}
}

// ---- live ----

// TestLiveAnthropicImageAndPDF sends a real image and PDF to Claude through
// Run, behind the install guard. It runs only with ANTHROPIC_API_KEY,
// FOS_LIVE_SPEND_OK=1 and a FOS_LIVE_SPEND_CAP_USD above 0 (§6.12); it costs
// well under a cent on the cheap role.
func TestLiveAnthropicImageAndPDF(t *testing.T) {
	key := os.Getenv("ANTHROPIC_API_KEY")
	switch {
	case key == "":
		t.Skip("live check skipped: ANTHROPIC_API_KEY is not set")
	case os.Getenv("FOS_LIVE_SPEND_OK") != "1":
		t.Skip("live check skipped: FOS_LIVE_SPEND_OK is not 1, so no live spend is allowed")
	}
	cfg := platform.ConfigFrom(os.Getenv)
	if cfg.LiveSpendCapUSD <= 0 {
		t.Skip("live check skipped: FOS_LIVE_SPEND_CAP_USD is 0, so the install guard allows no live spend")
	}
	e := newTenv(t, map[string]string{"ANTHROPIC_API_KEY": key})
	e.d.Spend = platform.NewSpend(e.pool, e.d.Activity, nil, true, cfg.LiveSpendCapUSD)
	s := New(e.d)
	if s.Provider() != "anthropic" {
		t.Fatalf("provider %q", s.Provider())
	}
	res, err := s.Run(e.ctx, Request{Role: RoleCheap, MaxTokens: 2000, Confirmed: true, Source: Source{Module: "llm-live"},
		Messages: []Message{{Role: "user", Content: []Block{
			Image(pngOf(t, 64, 64), "", "square.png"), PDF(testPDF(1, "FOUNDEROS X36"), "word.pdf"),
			{Type: BlockText, Text: "In one line: what single colour fills the image, and what text is in the PDF?"},
		}}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("live reply (%d in, %d out, %v cents): %s", res.Usage.In, res.Usage.Out, res.CostCents, res.Text)
	low := strings.ToLower(res.Text)
	if !strings.Contains(low, "red") || !strings.Contains(strings.ToUpper(res.Text), "X36") {
		t.Fatalf("Claude didn't read both: %q", res.Text)
	}
	if res.Usage.In < 20 {
		t.Fatalf("input tokens %d don't count the media", res.Usage.In)
	}
}

// The spend gate's estimate counts each image and PDF at its token ceiling.
func TestEstimateCountsMedia(t *testing.T) {
	s := &Service{}
	text := Turn{Model: "claude-sonnet-5-5", Messages: []Message{UserText("hi")}}
	withMedia := Turn{Model: "claude-sonnet-5-5", Messages: []Message{{Role: "user", Content: []Block{
		Image(webpVP8X(4000, 3000), "image/webp", ""), PDF(testPDF(2, "x"), ""), {Type: BlockText, Text: "hi"},
	}}}}
	a, b := s.estimate(&pricedLive{}, text), s.estimate(&pricedLive{}, withMedia)
	want, _ := CostCents("claude-sonnet-5-5", Usage{In: maxImageTokens + 2*pdfPageTokens})
	if a == nil || b == nil || math.Abs(*b-*a-want) > 1e-9 {
		t.Fatalf("estimate %v -> %v, want +%v", a, b, want)
	}
}
