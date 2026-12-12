package llm

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	_ "image/gif"  // DecodeConfig: gif
	_ "image/jpeg" // DecodeConfig: jpeg
	_ "image/png"  // DecodeConfig: png
	"io"
	"net/http"
	"regexp"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Image and PDF input (X36). A user turn may carry image blocks (jpeg, png,
// webp, gif) and PDF document blocks beside its text, built from bytes or
// from a storage key that Run reads (this workspace's keys only):
//
//	llm.Message{Role: "user", Content: []llm.Block{
//		llm.ImageKey(key, "shot.png"), llm.PDF(data, "deck.pdf"), {Type: llm.BlockText, Text: "What's in these?"},
//	}}
//
// Put media before the text that asks about it; Claude reads it best that way.
//
// Limits follow the Claude API (checked 2026-11-23): an image is at most 10 MB
// once base64-encoded, so MaxImageBytes is 7 MB of raw bytes, and at most
// 8000 px a side. Claude downscales an image past its native resolution
// (2,576 px on the long edge for Claude 4.7 and later, 1,568 px before), so a
// bigger image costs no more tokens but is slower to send: resize to that
// size first. A PDF is at most MaxDocumentBytes and has no password. One
// request carries at most MaxMediaBlocks images and PDFs (past 20 the API
// tightens the per-image size) and MaxMediaBytes in all; Run keeps the newest
// and turns the rest into a line saying they weren't sent.
//
// Providers: anthropic sends image and document blocks; openai_compat sends
// images as data URLs and can't take PDFs, so a PDF becomes a line saying so;
// the stub accepts both and echoes how many it got.

// Media limits.
const (
	MaxImageBytes    = 7 << 20
	MaxImageSide     = 8000
	MaxDocumentBytes = 32 << 20
	MaxMediaBlocks   = 20
	MaxMediaBytes    = 64 << 20

	// ImageLongEdge is the most Claude uses (4.7 and later); a resize note
	// points here.
	ImageLongEdge = 2576
)

// Token ceilings for the spend estimate (and the stub's usage): an image is
// ⌈w/28⌉×⌈h/28⌉ visual tokens, at most 4,784 after Claude's downscale; a PDF
// page is up to about 3,000 text tokens plus its page image. The spend gate
// calibrates these against what the provider reports.
const (
	maxImageTokens = 4784
	pdfPageTokens  = 4600
)

// ImageTypes are the image media types the model takes.
var ImageTypes = []string{"image/jpeg", "image/png", "image/webp", "image/gif"}

// Image is an image block from bytes. mediaType may be empty: the type is
// sniffed from the bytes when the block is checked.
func Image(data []byte, mediaType, name string) Block {
	return Block{Type: BlockImage, Data: data, MediaType: mediaType, Title: name}
}

// ImageKey is an image block Run reads from storage.
func ImageKey(key, name string) Block {
	return Block{Type: BlockImage, StorageKey: key, Title: name}
}

// PDF is a PDF document block from bytes.
func PDF(data []byte, name string) Block {
	return Block{Type: BlockDocument, Data: data, MediaType: "application/pdf", Title: name}
}

// PDFKey is a PDF document block Run reads from storage.
func PDFKey(key, name string) Block {
	return Block{Type: BlockDocument, StorageKey: key, MediaType: "application/pdf", Title: name}
}

// IsMedia reports whether b is an image or document block.
func (b Block) IsMedia() bool { return b.Type == BlockImage || b.Type == BlockDocument }

func (b Block) label() string {
	if b.Title != "" {
		return b.Title
	}
	if b.Type == BlockDocument {
		return "This PDF"
	}
	return "This image"
}

// notSent is the text line that stands in for a media block the model
// doesn't get.
func notSent(why string) Block {
	return Block{Type: BlockText, Text: "[not sent to the model: " + why + "]"}
}

func isImageType(t string) bool {
	for _, x := range ImageTypes {
		if x == t {
			return true
		}
	}
	return false
}

func megabytes(n int) string { return fmt.Sprintf("%.1f MB", float64(n)/(1<<20)) }

func resizeNote() string {
	return fmt.Sprintf("Resize it to at most %d px on the long side (all the model uses) and send it again.", ImageLongEdge)
}

// CheckMedia checks a media block's bytes: the type is sniffed (and replaces
// a wrong declared one), then the size caps. The error is a 400 with a plain
// sentence naming the file; over a cap it says how to resize.
func CheckMedia(b Block) (Block, error) {
	if !b.IsMedia() {
		return b, nil
	}
	name := b.label()
	if len(b.Data) == 0 {
		return b, platform.BadRequest("media_empty", name+" is empty.")
	}
	sniffed := http.DetectContentType(b.Data)
	switch b.Type {
	case BlockImage:
		if !isImageType(sniffed) {
			return b, platform.BadRequest("media_type_not_allowed", name+" isn't a JPEG, PNG, WebP or GIF image.")
		}
		b.MediaType = sniffed
		if len(b.Data) > MaxImageBytes {
			return b, platform.BadRequest("image_too_large", fmt.Sprintf("%s is %s; the model takes images up to %s. %s", name, megabytes(len(b.Data)), megabytes(MaxImageBytes), resizeNote()))
		}
		b.w, b.h = imageSize(b.Data, sniffed)
		if b.w > MaxImageSide || b.h > MaxImageSide {
			return b, platform.BadRequest("image_too_large", fmt.Sprintf("%s is %dx%d px; the model takes images up to %d px a side. %s", name, b.w, b.h, MaxImageSide, resizeNote()))
		}
	case BlockDocument:
		if sniffed != "application/pdf" {
			return b, platform.BadRequest("media_type_not_allowed", name+" isn't a PDF.")
		}
		b.MediaType = sniffed
		if len(b.Data) > MaxDocumentBytes {
			return b, platform.BadRequest("document_too_large", fmt.Sprintf("%s is %s; the model takes PDFs up to %s. Split it and send the parts.", name, megabytes(len(b.Data)), megabytes(MaxDocumentBytes)))
		}
		if bytes.Contains(b.Data, []byte("/Encrypt")) {
			return b, platform.BadRequest("document_locked", name+" is password-protected; the model reads only PDFs without a password.")
		}
		b.pages = pdfPages(b.Data)
	}
	return b, nil
}

// Media loads and checks one media block: from storage when it names a key
// and has no bytes yet (the key must be in this workspace), then CheckMedia.
// A caller that wants to know before Run, or to word the prompt around what
// the model will see, calls this; Run does the same for blocks it is handed.
func (s *Service) Media(ctx context.Context, b Block) (Block, error) {
	if !b.IsMedia() {
		return b, nil
	}
	if len(b.Data) == 0 && b.StorageKey != "" {
		data, err := s.readMedia(ctx, b)
		if err != nil {
			return b, err
		}
		b.Data = data
	}
	return CheckMedia(b)
}

func (s *Service) readMedia(ctx context.Context, b Block) ([]byte, error) {
	name := b.label()
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	p, err := storage.ParseKey(b.StorageKey)
	if err != nil || p.WorkspaceID != sc.WorkspaceID {
		return nil, platform.BadRequest("media_not_found", name+" isn't one of this workspace's files.")
	}
	var st *storage.Store
	if s.d != nil {
		st = storage.From(s.d)
	}
	if st == nil {
		return nil, platform.NotConfigured("Media storage", "")
	}
	limit := int64(MaxImageBytes)
	if b.Type == BlockDocument {
		limit = MaxDocumentBytes
	}
	obj, err := st.Stat(ctx, b.StorageKey)
	if err != nil {
		return nil, mediaStorageError(name, err)
	}
	if obj.Size > limit {
		if b.Type == BlockImage {
			return nil, platform.BadRequest("image_too_large", fmt.Sprintf("%s is %s; the model takes images up to %s. %s", name, megabytes(int(obj.Size)), megabytes(MaxImageBytes), resizeNote()))
		}
		return nil, platform.BadRequest("document_too_large", fmt.Sprintf("%s is %s; the model takes PDFs up to %s. Split it and send the parts.", name, megabytes(int(obj.Size)), megabytes(MaxDocumentBytes)))
	}
	rc, _, err := st.Get(ctx, b.StorageKey, nil)
	if err != nil {
		return nil, mediaStorageError(name, err)
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, platform.UpstreamFailed("Media storage", err)
	}
	return data, nil
}

func mediaStorageError(name string, err error) error {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		return platform.BadRequest("media_not_found", name+" is gone from storage.")
	case errors.Is(err, storage.ErrNotConfigured):
		return platform.NotConfigured("Media storage", "")
	}
	return platform.UpstreamFailed("Media storage", err)
}

// prepareMedia loads the user turns' media blocks, newest first, within the
// request's budget (MaxMediaBlocks, MaxMediaBytes). A block past the budget,
// or one that can't be read or fails CheckMedia, becomes a line saying why,
// so the model can tell the person instead of guessing. The caller's slices
// are never changed.
func (s *Service) prepareMedia(ctx context.Context, msgs []Message) []Message {
	out := msgs
	copied := false
	count, total := 0, 0
	for i := len(msgs) - 1; i >= 0; i-- {
		m := msgs[i]
		if m.Role != "user" || !hasMedia(m) {
			continue
		}
		content := append([]Block(nil), m.Content...)
		for j, b := range content {
			if !b.IsMedia() {
				continue
			}
			if count >= MaxMediaBlocks {
				content[j] = notSent(fmt.Sprintf("%s; this request already carries %d images and PDFs.", b.label(), MaxMediaBlocks))
				continue
			}
			lb, err := s.Media(ctx, b)
			switch {
			case err != nil:
				content[j] = notSent(platform.AsError(err).Message)
			case total+len(lb.Data) > MaxMediaBytes:
				content[j] = notSent(fmt.Sprintf("%s; this request already carries %s of images and PDFs.", b.label(), megabytes(total)))
			default:
				content[j] = lb
				count++
				total += len(lb.Data)
			}
		}
		if !copied {
			out = append([]Message(nil), msgs...)
			copied = true
		}
		out[i].Content = content
	}
	return out
}

func hasMedia(m Message) bool {
	for _, b := range m.Content {
		if b.IsMedia() {
			return true
		}
	}
	return false
}

// mediaTokens is a ceiling on one block's input tokens (0 for non-media).
func mediaTokens(b Block) int64 {
	switch b.Type {
	case BlockImage:
		w, h := b.w, b.h
		if w == 0 || h == 0 {
			w, h = imageSize(b.Data, b.MediaType)
		}
		if w <= 0 || h <= 0 {
			return maxImageTokens
		}
		t := int64((w+27)/28) * int64((h+27)/28)
		if t > maxImageTokens {
			t = maxImageTokens
		}
		return t
	case BlockDocument:
		p := b.pages
		if p <= 0 {
			p = pdfPages(b.Data)
		}
		return int64(p) * pdfPageTokens
	}
	return 0
}

// mediaCounts counts a message's image and document blocks.
func mediaCounts(m Message) (images, docs int) {
	for _, b := range m.Content {
		switch b.Type {
		case BlockImage:
			images++
		case BlockDocument:
			docs++
		}
	}
	return images, docs
}

// imageSize reads an image's size from its header (0, 0 when unknown).
func imageSize(data []byte, mediaType string) (int, int) {
	if mediaType == "image/webp" || bytes.HasPrefix(data, []byte("RIFF")) {
		return webpSize(data)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

// webpSize reads a WebP's canvas size from its first chunk (VP8, VP8L or
// VP8X); the standard library has no WebP decoder.
func webpSize(b []byte) (int, int) {
	if len(b) < 30 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return 0, 0
	}
	switch string(b[12:16]) {
	case "VP8 ":
		return int(binary.LittleEndian.Uint16(b[26:28]) & 0x3fff), int(binary.LittleEndian.Uint16(b[28:30]) & 0x3fff)
	case "VP8L":
		if b[20] != 0x2f {
			return 0, 0
		}
		v := binary.LittleEndian.Uint32(b[21:25])
		return int(v&0x3fff) + 1, int((v>>14)&0x3fff) + 1
	case "VP8X":
		return (int(b[24]) | int(b[25])<<8 | int(b[26])<<16) + 1, (int(b[27]) | int(b[28])<<8 | int(b[29])<<16) + 1
	}
	return 0, 0
}

var pdfPageRe = regexp.MustCompile(`/Type\s*/Page([^s]|$)`)

// pdfPages estimates a PDF's page count from its page objects; a PDF whose
// objects are compressed counts one page per 100 KB.
func pdfPages(b []byte) int {
	if n := len(pdfPageRe.FindAllIndex(b, -1)); n > 0 {
		return n
	}
	return len(b)/(100<<10) + 1
}
