package studio

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"html"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The tracker sheets (§6.9).
var videoColumns = []TrackerColumn{
	{"thumbnail", "Thumbnail", false}, {"video", "Video", false}, {"pillar", "Pillar", true}, {"final", "Final", false}, {"review", "Review", false},
	{"status", "Status", false}, {"planned", "Planned", true}, {"length_s", "Length (s)", false}, {"notes", "Notes", true}, {"video_id", "Video ID", false},
	{"campaign", "Campaign", false}, {"type", "Type", false}, {"due", "Due", false}, {"platforms", "Platforms ticked", false}, {"posts", "Posts logged", false},
	{"total_views", "Total views", false}, {"first_posted", "First posted", false}, {"final_version", "Final version", false},
}

var postColumns = []TrackerColumn{
	{"post_id", "Post ID", false}, {"video", "Video", false}, {"platform", "Platform", true}, {"account", "Account", true}, {"post_type", "Post type", true},
	{"date_posted", "Date posted", true}, {"url", "URL", true}, {"cta", "CTA", true}, {"views", "Views", true}, {"stats_as_of", "Stats as of", false}, {"notes", "Notes", true},
}

// Tracker reads a sheet, sorted and filtered (filter is column:text).
func (s *Service) Tracker(ctx context.Context, sheet, sortBy, filter string) (TrackerView, error) {
	out := TrackerView{Rows: []map[string]any{}}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var q string
		if sheet == "posts" {
			out.Columns = postColumns
			q = `SELECT p.id::text AS row_id, p.id::text AS post_id, e.name AS video, p.platform, p.account, p.post_type, p.posted_on::text AS date_posted,
				p.url, p.cta, p.views, p.views_at AS stats_as_of, p.notes FROM fos_studio_posts p JOIN fos_studio_edits e ON e.id = p.edit_id ORDER BY p.posted_on DESC`
		} else {
			out.Columns = videoColumns
			q = `SELECT e.id::text AS row_id, (SELECT v.poster_key FROM fos_studio_versions v WHERE v.edit_id = e.id ORDER BY v.number DESC LIMIT 1) AS thumbnail,
				e.name AS video, e.pillar, (e.stage IN ('approved', 'posted')) AS final, (e.stage = 'review') AS review, e.stage AS status,
				(SELECT min(day)::text FROM fos_studio_entries en WHERE en.edit_id = e.id) AS planned,
				(SELECT v.duration_s::float8 FROM fos_studio_versions v WHERE v.edit_id = e.id ORDER BY v.number DESC LIMIT 1) AS length_s,
				i.notes, e.id::text AS video_id, i.title AS campaign, i.type, e.due_on::text AS due,
				(SELECT array_to_string(platforms, ', ') FROM fos_studio_entries en WHERE en.edit_id = e.id LIMIT 1) AS platforms,
				(SELECT count(*) FROM fos_studio_posts p WHERE p.edit_id = e.id) AS posts,
				(SELECT sum(views) FROM fos_studio_posts p WHERE p.edit_id = e.id) AS total_views,
				(SELECT min(posted_on)::text FROM fos_studio_posts p WHERE p.edit_id = e.id) AS first_posted, e.approved_version AS final_version
				FROM fos_studio_edits e LEFT JOIN fos_studio_ideas i ON i.edit_id = e.id WHERE e.kind = 'video' ORDER BY e.created_at DESC`
		}
		rows, err := all[map[string]any](ctx, tx, q)
		if err != nil {
			return err
		}
		for _, r := range rows {
			if k, ok := r["thumbnail"].(string); ok {
				r["thumbnail"] = s.sign(&k)
			}
		}
		out.Rows = rows
		return nil
	})
	if f, val, ok := strings.Cut(filter, ":"); ok && f != "" {
		kept := []map[string]any{}
		for _, r := range out.Rows {
			if strings.Contains(strings.ToLower(fmt.Sprint(r[f])), strings.ToLower(val)) {
				kept = append(kept, r)
			}
		}
		out.Rows = kept
	}
	if sortBy != "" {
		key, desc := strings.TrimPrefix(sortBy, "-"), strings.HasPrefix(sortBy, "-")
		sort.SliceStable(out.Rows, func(i, j int) bool {
			a, b := fmt.Sprint(out.Rows[i][key]), fmt.Sprint(out.Rows[j][key])
			if fa, ea := strconv.ParseFloat(a, 64); ea == nil {
				if fb, eb := strconv.ParseFloat(b, 64); eb == nil {
					return (fa < fb) != desc
				}
			}
			return (a < b) != desc
		})
	}
	return out, err
}

// WriteCells is PATCH /tracker/cells: editable cells apply, others are
// rejected with the reason.
func (s *Service) WriteCells(ctx context.Context, in TrackerCells) (CellsResult, error) {
	if len(in.Cells) < 1 || len(in.Cells) > 500 {
		return CellsResult{}, platform.BadRequest("invalid_cells", "Send 1 to 500 cells.")
	}
	out := CellsResult{Rejected: []CellReject{}}
	cols := videoColumns
	if in.Sheet == "posts" {
		cols = postColumns
	}
	editable := map[string]bool{}
	for _, c := range cols {
		if c.Editable {
			editable[c.Key] = true
		}
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, cell := range in.Cells {
			id, err := uuid.Parse(cell.RowID)
			if err != nil {
				out.Rejected = append(out.Rejected, CellReject{cell.RowID, cell.Column, "That row doesn't exist."})
				continue
			}
			if !editable[cell.Column] {
				out.Rejected = append(out.Rejected, CellReject{cell.RowID, cell.Column, "This column is read only."})
				continue
			}
			v := fmt.Sprint(cell.Value)
			var n int64
			var e error
			if in.Sheet == "posts" {
				col := map[string]string{"platform": "platform", "account": "account", "post_type": "post_type", "date_posted": "posted_on", "url": "url", "cta": "cta", "views": "views", "notes": "notes"}[cell.Column]
				switch col {
				case "views":
					vi, perr := strconv.ParseInt(v, 10, 64)
					if perr != nil || vi < 0 {
						out.Rejected = append(out.Rejected, CellReject{cell.RowID, cell.Column, "Views is a whole number."})
						continue
					}
					n, e = exec(ctx, tx, `UPDATE fos_studio_posts SET views = $2, views_at = $3 WHERE id = $1`, id, vi, s.now())
				case "posted_on":
					n, e = exec(ctx, tx, `UPDATE fos_studio_posts SET posted_on = $2::date WHERE id = $1`, id, v)
				default:
					n, e = exec(ctx, tx, `UPDATE fos_studio_posts SET `+col+` = $2 WHERE id = $1`, id, v)
				}
			} else {
				switch cell.Column {
				case "pillar":
					n, e = exec(ctx, tx, `UPDATE fos_studio_edits SET pillar = nullif(left($2, 80), '') WHERE id = $1`, id, v)
				case "planned":
					n, e = exec(ctx, tx, `UPDATE fos_studio_edits SET due_on = nullif($2, '')::date WHERE id = $1`, id, v)
				case "notes":
					n, e = exec(ctx, tx, `UPDATE fos_studio_ideas SET notes = left($2, 4000) WHERE edit_id = $1`, id, v)
				}
			}
			if e != nil {
				out.Rejected = append(out.Rejected, CellReject{cell.RowID, cell.Column, platform.AsError(e).Message})
				continue
			}
			if n == 0 {
				out.Rejected = append(out.Rejected, CellReject{cell.RowID, cell.Column, "That row doesn't exist."})
				continue
			}
			out.Applied++
		}
		return nil
	})
	return out, err
}

// trackerTable flattens a sheet for export.
func trackerTable(v TrackerView) [][]string {
	head := []string{}
	for _, c := range v.Columns {
		head = append(head, c.Label)
	}
	rows := [][]string{head}
	for _, r := range v.Rows {
		line := []string{}
		for _, c := range v.Columns {
			x := r[c.Key]
			switch t := x.(type) {
			case nil:
				line = append(line, "")
			case *string:
				line = append(line, deref(t))
			case float64:
				line = append(line, strconv.FormatFloat(t, 'f', -1, 64))
			default:
				line = append(line, fmt.Sprint(t))
			}
		}
		rows = append(rows, line)
	}
	return rows
}

// CSV writes RFC 4180.
func trackerCSV(rows [][]string) []byte {
	var b bytes.Buffer
	w := csv.NewWriter(&b)
	w.UseCRLF = true
	_ = w.WriteAll(rows)
	return b.Bytes()
}

// trackerXLSX writes a minimal one-sheet workbook (inline strings).
func trackerXLSX(rows [][]string) ([]byte, error) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	file := func(name, body string) error {
		w, err := z.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(body))
		return err
	}
	var sheet strings.Builder
	sheet.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`)
	for i, r := range rows {
		fmt.Fprintf(&sheet, `<row r="%d">`, i+1)
		for j, cell := range r {
			fmt.Fprintf(&sheet, `<c r="%s%d" t="inlineStr"><is><t>%s</t></is></c>`, colName(j), i+1, html.EscapeString(cell))
		}
		sheet.WriteString(`</row>`)
	}
	sheet.WriteString(`</sheetData></worksheet>`)
	parts := []struct{ name, body string }{
		{"[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`},
		{"_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
		{"xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Tracker" sheetId="1" r:id="rId1"/></sheets></workbook>`},
		{"xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`},
		{"xl/worksheets/sheet1.xml", sheet.String()},
	}
	for _, p := range parts {
		if err := file(p.name, p.body); err != nil {
			return nil, err
		}
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func colName(i int) string {
	s := ""
	for i++; i > 0; i = (i - 1) / 26 {
		s = string(rune('A'+(i-1)%26)) + s
	}
	return s
}

func (s *Service) hTracker(c *gin.Context) {
	v, err := s.Tracker(ctxOf(c), c.Query("sheet"), c.Query("sort"), c.Query("filter"))
	out(c, 200, v, err)
}

func (s *Service) hTrackerCells(c *gin.Context) {
	in, ok := body[TrackerCells](c)
	if !ok {
		return
	}
	v, err := s.WriteCells(ctxOf(c), in)
	out(c, 200, v, err)
}

func (s *Service) hTrackerExport(c *gin.Context) {
	sheet := firstNonEmpty(c.Query("sheet"), "videos")
	v, err := s.Tracker(ctxOf(c), sheet, c.Query("sort"), c.Query("filter"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	rows := trackerTable(v)
	name := fmt.Sprintf("studio-%s-%s", sheet, time.Now().UTC().Format("2006-01-02"))
	if c.Query("format") == "xlsx" {
		b, err := trackerXLSX(rows)
		if err != nil {
			platform.Fail(c, platform.Internal(err))
			return
		}
		c.Header("Content-Disposition", `attachment; filename="`+name+`.xlsx"`)
		c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", b)
		return
	}
	c.Header("Content-Disposition", `attachment; filename="`+name+`.csv"`)
	c.Data(http.StatusOK, "text/csv; charset=utf-8", trackerCSV(rows))
}
