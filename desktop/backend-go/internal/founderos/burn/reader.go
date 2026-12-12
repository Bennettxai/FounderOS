package burn

import (
	"bytes"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
)

// ChunkSize is how much of a transcript one read takes (W04 §3.1): a single
// session has reached 598 MB, so a file is never read whole.
const ChunkSize = 32 << 20

// SourceDir is one folder the reader reads.
type SourceDir struct {
	Plan string
	Dir  string
}

type rowKey struct {
	day, model, lane string
}

// fileState is what the reader keeps per file between passes, in memory
// only: the offset, the per-day totals so far, and (Claude) the hashes of
// the API calls already counted. The path is the map key and is never
// stored, logged or returned.
type fileState struct {
	plan     string
	size     int64
	offset   int64
	totals   map[rowKey]parse.Tokens
	seen     map[uint64]struct{}
	codex    parse.CodexSession
	windows  map[string]parse.Window
	windowAt time.Time
	unknown  int64
	// understood is the newest timestamp of a line that parsed.
	understood time.Time
}

// Pass is one read of every source folder.
type Pass struct {
	ReadAt      time.Time
	Sources     SourceFlags
	Found       map[string]bool // plan -> its folder exists
	Files       map[string]int  // plan -> files read
	Rows        []DayRow
	Windows     map[string][]parse.Window // plan -> live official windows
	Unknown     int64
	Understood  *time.Time
	CoveredFrom Day
	Backfill    bool
}

// Reader reads transcripts from the last offset on each pass. It is safe
// for one pass at a time; Pass serialises callers.
type Reader struct {
	Sources []SourceDir
	// Chunk is the read size (ChunkSize; tests shrink it).
	Chunk int
	Now   func() time.Time

	mu    sync.Mutex
	files map[string]*fileState
	loc   *time.Location
	buf   []byte
	done  bool // the first pass (the backfill) has run
}

// NewReader reads the given folders.
func NewReader(srcs []SourceDir) *Reader {
	return &Reader{Sources: srcs, Chunk: ChunkSize, Now: time.Now, files: map[string]*fileState{}}
}

// Backfilled reports whether the first full pass has run in this process.
func (r *Reader) Backfilled() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.done
}

func (r *Reader) chunk() int {
	if r.Chunk > 0 {
		return r.Chunk
	}
	return ChunkSize
}

// Pass reads every source folder: new bytes only, and a file that got
// shorter from the start. Days are calendar days in loc; when loc changes,
// every file is read again so the days follow it.
func (r *Reader) Pass(loc *time.Location) Pass {
	r.mu.Lock()
	defer r.mu.Unlock()
	if loc == nil {
		loc = time.UTC
	}
	if r.files == nil {
		r.files = map[string]*fileState{}
	}
	if r.loc != nil && r.loc.String() != loc.String() {
		r.files = map[string]*fileState{}
	}
	r.loc = loc
	p := Pass{ReadAt: r.Now().UTC(), Found: map[string]bool{}, Files: map[string]int{}, Windows: map[string][]parse.Window{}, Backfill: !r.done}
	present := map[string]bool{}
	for _, src := range r.Sources {
		if src.Dir == "" {
			continue
		}
		st, err := os.Stat(src.Dir)
		if err != nil || !st.IsDir() {
			continue // not found, never 0
		}
		p.Found[src.Plan] = true
		for _, f := range listJSONL(src.Dir, depthFor(src.Plan)) {
			present[f.path] = true
			fs := r.files[f.path]
			if fs == nil || fs.plan != src.Plan {
				fs = newFileState(src.Plan)
				r.files[f.path] = fs
			}
			r.tail(f.path, f.size, fs, loc)
			p.Files[src.Plan]++
		}
	}
	for k := range r.files {
		if !present[k] {
			delete(r.files, k)
		}
	}
	p.Sources = SourceFlags{Claude: p.Found[PlanClaude], Codex: p.Found[PlanCodex]}
	// Every file's totals, summed per plan, day, model and lane.
	type key struct{ plan, day, model, lane string }
	agg := map[key]parse.Tokens{}
	var newestWin = map[string]time.Time{}
	for _, fs := range r.files {
		for k, t := range fs.totals {
			kk := key{fs.plan, k.day, k.model, k.lane}
			agg[kk] = agg[kk].Add(t)
		}
		p.Unknown += fs.unknown
		if !fs.understood.IsZero() && (p.Understood == nil || fs.understood.After(*p.Understood)) {
			u := fs.understood
			p.Understood = &u
		}
		if len(fs.windows) > 0 && fs.windowAt.After(newestWin[fs.plan]) {
			newestWin[fs.plan] = fs.windowAt
			ws := make([]parse.Window, 0, len(fs.windows))
			for _, w := range fs.windows {
				if w.ResetsAt == nil || w.ResetsAt.After(p.ReadAt) {
					ws = append(ws, w)
				}
			}
			sort.Slice(ws, func(i, j int) bool { return ws[i].Window < ws[j].Window })
			p.Windows[fs.plan] = ws
		}
	}
	for k, t := range agg {
		if t.Burn() == 0 && t.CacheRead == 0 {
			continue
		}
		p.Rows = append(p.Rows, Detailed(k.plan, k.day, k.model, k.lane, t))
		if p.CoveredFrom == "" || k.day < p.CoveredFrom {
			p.CoveredFrom = k.day
		}
	}
	sort.Slice(p.Rows, func(i, j int) bool {
		a, b := p.Rows[i], p.Rows[j]
		if a.Day != b.Day {
			return a.Day < b.Day
		}
		if a.Plan != b.Plan {
			return a.Plan < b.Plan
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		return a.Lane < b.Lane
	})
	r.done = true
	return p
}

func newFileState(plan string) *fileState {
	return &fileState{plan: plan, totals: map[rowKey]parse.Tokens{}, seen: map[uint64]struct{}{}, windows: map[string]parse.Window{}}
}

func depthFor(plan string) int {
	if plan == PlanCodex {
		return 5 // sessions/YYYY/MM/DD/rollout-*.jsonl
	}
	return 4 // projects/<project>/<session>.jsonl, and subagent folders under it
}

type listed struct {
	path string
	size int64
}

// listJSONL lists *.jsonl files under dir, at most depth levels down.
func listJSONL(dir string, depth int) []listed {
	var out []listed
	base := strings.Count(filepath.Clean(dir), string(filepath.Separator))
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			if strings.Count(filepath.Clean(p), string(filepath.Separator))-base >= depth {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(d.Name(), ".jsonl") || d.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		info, err := d.Info()
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		out = append(out, listed{path: p, size: info.Size()})
		return nil
	})
	sort.Slice(out, func(i, j int) bool { return out[i].path < out[j].path })
	return out
}

// tail reads fs's file from its offset in chunks. Only complete lines
// advance the offset: a partial last line waits for the next pass. A line
// longer than a whole chunk is skipped (and counted unknown) without ever
// being held whole, so memory stays at one chunk.
func (r *Reader) tail(path string, size int64, st *fileState, loc *time.Location) {
	if size < st.offset {
		// Rewritten shorter: start over.
		*st = *newFileState(st.plan)
	}
	if size == st.offset {
		st.size = size
		return
	}
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	if _, err := f.Seek(st.offset, io.SeekStart); err != nil {
		return
	}
	n := r.chunk()
	if cap(r.buf) < n {
		r.buf = make([]byte, n)
	}
	buf := r.buf[:n]
	held := 0          // bytes at buf[:held] carried from the last read (a partial line)
	pos := st.offset   // file offset of buf[0]
	skipping := false  // inside a line longer than a chunk
	var skipFrom int64 // where the long line started
	for {
		m, err := io.ReadFull(f, buf[held:])
		end := held + m
		data := buf[:end]
		start := 0
		if skipping {
			i := bytes.IndexByte(data, '\n')
			if i < 0 {
				pos += int64(end)
				held = 0
				if err != nil {
					// The long line isn't finished: retry it next pass.
					st.offset = skipFrom
					break
				}
				continue
			}
			skipping = false
			st.unknown++
			start = i + 1
			st.offset = pos + int64(start)
		}
		for {
			i := bytes.IndexByte(data[start:], '\n')
			if i < 0 {
				break
			}
			line := data[start : start+i]
			r.line(st, line, loc)
			start += i + 1
			st.offset = pos + int64(start)
		}
		rest := end - start
		if err != nil {
			// EOF: whatever is left is a partial line; it waits.
			break
		}
		if rest == len(buf) {
			// A whole chunk with no newline: skip this line.
			skipping, skipFrom = true, pos
			pos += int64(end)
			held = 0
			continue
		}
		copy(buf, data[start:end])
		pos += int64(start)
		held = rest
	}
	st.size = size
}

// line folds one complete line into the file's totals.
func (r *Reader) line(st *fileState, line []byte, loc *time.Location) {
	line = bytes.TrimRight(line, "\r")
	if len(line) == 0 {
		return
	}
	var rd parse.Reading
	var status parse.Status
	if st.plan == PlanCodex {
		rd, status = st.codex.Line(line)
	} else {
		rd, status = parse.Claude(line)
	}
	switch status {
	case parse.Unknown:
		st.unknown++
		return
	case parse.Skipped:
		return
	}
	if rd.At.After(st.understood) {
		st.understood = rd.At
	}
	if rd.Key != 0 {
		if _, dup := st.seen[rd.Key]; dup {
			return
		}
		st.seen[rd.Key] = struct{}{}
	}
	for _, w := range rd.Windows {
		st.windows[w.Window] = w
		st.windowAt = rd.At
	}
	day := DayIn(rd.At, loc)
	if rd.Burn() == 0 && rd.CacheRead == 0 {
		return
	}
	k := rowKey{day: day, model: rd.Model, lane: rd.Lane}
	st.totals[k] = st.totals[k].Add(rd.Tokens)
}
