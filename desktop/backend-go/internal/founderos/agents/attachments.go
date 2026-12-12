package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"path"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Chat attachments (§5.3, M05-B15): at most 5 files a message, 10 MB each,
// png, jpg, webp, gif, pdf, txt, md or csv. Files go to storage under
// <workspace>/chat/<id>/<name>; a message names them by storage_key. Text
// files reach the model as text blocks, images and PDFs as image and
// document blocks the llm layer reads from storage (X36). One it can't send
// (an image over its 7 MB cap, a locked PDF, a PDF on a gateway that takes
// none) reaches the model as a line saying why.

// Attachment limits.
const (
	MaxAttachments     = 5
	MaxAttachmentBytes = 10 << 20
	maxInlineText      = 100 << 10
)

// AttachmentTypes are the allowed extensions and their content types.
var AttachmentTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
	".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv",
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._ -]+`)

func cleanName(n string) string {
	n = path.Base(strings.ReplaceAll(n, "\\", "/"))
	n = strings.TrimLeft(unsafeName.ReplaceAllString(n, "_"), ". ")
	if n == "" || n == "/" {
		n = "file"
	}
	if len(n) > 120 {
		ext := path.Ext(n)
		n = n[:120-len(ext)] + ext
	}
	return n
}

// Upload is POST /threads/attachments.
func (s *Service) Upload(ctx context.Context, files []*multipart.FileHeader) ([]Attachment, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	st := storage.From(s.d)
	if st == nil {
		return nil, platform.NotConfigured("Media storage", "")
	}
	switch {
	case len(files) == 0:
		return nil, platform.BadRequest("no_files", "Attach at least one file.")
	case len(files) > MaxAttachments:
		return nil, platform.BadRequest("too_many_files", fmt.Sprintf("Attach at most %d files at a time.", MaxAttachments))
	}
	type checked struct {
		h    *multipart.FileHeader
		name string
		mime string
	}
	var list []checked
	for _, h := range files {
		name := cleanName(h.Filename)
		mt, ok := AttachmentTypes[strings.ToLower(path.Ext(name))]
		if !ok {
			return nil, platform.BadRequest("file_type_not_allowed", fmt.Sprintf("%s isn't a type chat takes (png, jpg, webp, gif, pdf, txt, md, csv).", name))
		}
		if h.Size > MaxAttachmentBytes {
			return nil, platform.BadRequest("file_too_large", fmt.Sprintf("%s is over 10 MB.", name))
		}
		list = append(list, checked{h: h, name: name, mime: mt})
	}
	out := make([]Attachment, 0, len(list))
	for _, c := range list {
		key, err := storage.Key(sc.WorkspaceID, "chat", uuid.NewString(), c.name)
		if err != nil {
			return nil, platform.BadRequest("bad_name", "That file name can't be stored.")
		}
		f, err := c.h.Open()
		if err != nil {
			return nil, platform.BadRequest("unreadable_file", "A file couldn't be read.")
		}
		obj, err := st.Put(ctx, key, io.LimitReader(f, MaxAttachmentBytes+1), storage.PutOptions{ContentType: c.mime})
		f.Close()
		if err != nil {
			return nil, err
		}
		if obj.Size > MaxAttachmentBytes {
			_ = st.Delete(context.WithoutCancel(ctx), key)
			return nil, platform.BadRequest("file_too_large", fmt.Sprintf("%s is over 10 MB.", c.name))
		}
		out = append(out, Attachment{StorageKey: key, Name: c.name, Mime: c.mime, Bytes: obj.Size})
	}
	return out, nil
}

// attachmentParts checks a message's storage keys (this workspace's chat
// files only) and returns their parts.
func (s *Service) attachmentParts(ctx context.Context, keys []string) ([]map[string]any, error) {
	if len(keys) == 0 {
		return nil, nil
	}
	if len(keys) > MaxAttachments {
		return nil, platform.BadRequest("too_many_files", fmt.Sprintf("Attach at most %d files to a message.", MaxAttachments))
	}
	sc, _ := platform.ScopeFrom(ctx)
	st := storage.From(s.d)
	if st == nil {
		return nil, platform.NotConfigured("Media storage", "")
	}
	seen := map[string]bool{}
	var out []map[string]any
	for _, k := range keys {
		p, err := storage.ParseKey(k)
		if err != nil || p.WorkspaceID != sc.WorkspaceID || p.Module != "chat" {
			return nil, platform.BadRequest("unknown_attachment", "An attachment isn't one of this workspace's chat files.")
		}
		if seen[k] {
			continue
		}
		seen[k] = true
		obj, err := st.Stat(ctx, k)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				return nil, platform.BadRequest("unknown_attachment", "An attachment is gone; attach it again.")
			}
			return nil, err
		}
		mt := AttachmentTypes[strings.ToLower(path.Ext(p.Name))]
		out = append(out, map[string]any{"type": "attachment", "storage_key": k, "name": p.Name, "mime": mt, "bytes": obj.Size})
	}
	return out, nil
}

// attachmentBlocks are a message's attachments as model content: text files
// as text, images and PDFs as llm blocks by storage key (llm.Run loads them).
func (s *Service) attachmentBlocks(ctx context.Context, m Message) []llm.Block {
	var parts []map[string]any
	if err := json.Unmarshal(m.Parts, &parts); err != nil {
		return nil
	}
	st := storage.From(s.d)
	var out []llm.Block
	for _, p := range parts {
		if p["type"] != "attachment" {
			continue
		}
		key, _ := p["storage_key"].(string)
		name, _ := p["name"].(string)
		mt, _ := p["mime"].(string)
		if strings.HasPrefix(mt, "text/") && st != nil {
			rc, _, err := st.Get(ctx, key, nil)
			if err == nil {
				b, _ := io.ReadAll(io.LimitReader(rc, maxInlineText+1))
				rc.Close()
				text := string(b)
				cut := ""
				if len(b) > maxInlineText {
					text, cut = string(b[:maxInlineText]), "\n[the rest of the file was cut]"
				}
				out = append(out, llm.Block{Type: llm.BlockText, Text: fmt.Sprintf("<attachment name=%q type=%q>\n%s%s\n</attachment>", name, mt, text, cut)})
				continue
			}
		}
		switch {
		case mt == "application/pdf":
			out = append(out, llm.PDFKey(key, name))
		case strings.HasPrefix(mt, "image/"):
			out = append(out, llm.ImageKey(key, name))
		default:
			out = append(out, llm.Block{Type: llm.BlockText, Text: fmt.Sprintf("[attachment %s (%s) couldn't be read]", name, mt)})
		}
	}
	return out
}
