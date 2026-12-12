package studio

import (
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"gopkg.in/yaml.v3"
)

// The contract fragment docs/founderos/openapi/studio.yaml is generated
// from the route table and the Go shapes (TestStudioContractFragment checks
// it; FOS_WRITE_CONTRACT=1 rewrites it), so routes and contract can't drift.

type schemaGen struct {
	schemas map[string]any
	seen    map[reflect.Type]string
}

var genericName = regexp.MustCompile(`^List\[(?:.*\.)?([A-Za-z0-9_]+)\]$`)

func (g *schemaGen) name(t reflect.Type) string {
	n := t.Name()
	if m := genericName.FindStringSubmatch(n); m != nil {
		return "StudioList" + m[1]
	}
	return "Studio" + n
}

var (
	timeType = reflect.TypeOf(time.Time{})
	uuidType = reflect.TypeOf(uuid.UUID{})
	rawType  = reflect.TypeOf(json.RawMessage{})
)

func nullable(s map[string]any) map[string]any {
	if ref, ok := s["$ref"]; ok {
		return map[string]any{"oneOf": []any{map[string]any{"$ref": ref}, map[string]any{"type": "null"}}}
	}
	if t, ok := s["type"].(string); ok {
		s["type"] = []any{t, "null"}
		return s
	}
	return s
}

func (g *schemaGen) of(t reflect.Type) map[string]any {
	if t == nil {
		return map[string]any{}
	}
	if t.Kind() == reflect.Pointer {
		return nullable(g.of(t.Elem()))
	}
	switch t {
	case timeType:
		return map[string]any{"type": "string", "format": "date-time"}
	case uuidType:
		return map[string]any{"type": "string", "format": "uuid"}
	case rawType:
		return map[string]any{}
	}
	switch t.Kind() {
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int32, reflect.Int64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.Slice, reflect.Array:
		return map[string]any{"type": "array", "items": g.of(t.Elem())}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": g.of(t.Elem())}
	case reflect.Interface:
		return map[string]any{}
	case reflect.Struct:
		if t.Name() == "" {
			return g.object(t)
		}
		name := g.name(t)
		if _, ok := g.seen[t]; !ok {
			g.seen[t] = name
			g.schemas[name] = map[string]any{}
			g.schemas[name] = g.object(t)
		}
		return map[string]any{"$ref": "#/components/schemas/" + name}
	}
	return map[string]any{}
}

func (g *schemaGen) object(t reflect.Type) map[string]any {
	props := map[string]any{}
	req := []string{}
	var walk func(t reflect.Type)
	walk = func(t reflect.Type) {
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if f.Anonymous && f.Type.Kind() == reflect.Struct {
				walk(f.Type)
				continue
			}
			if !f.IsExported() {
				continue
			}
			tag := f.Tag.Get("json")
			if tag == "-" {
				continue
			}
			name, opts, _ := strings.Cut(tag, ",")
			if name == "" {
				name = f.Name
			}
			props[name] = g.of(f.Type)
			if e := f.Tag.Get("enum"); e != "" {
				if sch, ok := props[name].(map[string]any); ok {
					vals := []any{}
					for _, v := range strings.Split(e, ",") {
						vals = append(vals, v)
					}
					switch t := sch["type"].(type) {
					case string:
						if t == "string" {
							sch["enum"] = vals
						}
					case []any:
						if len(t) == 2 && t[0] == "string" && t[1] == "null" {
							sch["enum"] = append(vals, nil)
						}
					}
				}
			}
			if !strings.Contains(opts, "omitempty") {
				req = append(req, name)
			}
		}
	}
	walk(t)
	out := map[string]any{"type": "object", "properties": props}
	if len(req) > 0 {
		sort.Strings(req)
		out["required"] = req
	}
	return out
}

var ginParam = regexp.MustCompile(`:([A-Za-z_]+)`)

func opID(method, prefix, p string) string {
	var b strings.Builder
	b.WriteString(prefix + strings.ToLower(method))
	for _, seg := range strings.Split(strings.Trim(p, "/"), "/") {
		seg = strings.TrimPrefix(seg, ":")
		for _, w := range strings.FieldsFunc(seg, func(r rune) bool { return r == '-' || r == '_' }) {
			b.WriteString(strings.ToUpper(w[:1]) + w[1:])
		}
	}
	return b.String()
}

func errRef(code int) map[string]any {
	switch code {
	case 400:
		return map[string]any{"$ref": "#/components/responses/BadRequest"}
	case 401:
		return map[string]any{"$ref": "#/components/responses/Unauthorized"}
	case 403:
		return map[string]any{"$ref": "#/components/responses/Forbidden"}
	case 404:
		return map[string]any{"$ref": "#/components/responses/NotFound"}
	case 409:
		return map[string]any{"$ref": "#/components/responses/Conflict"}
	case 503:
		return map[string]any{"$ref": "#/components/responses/NotConfigured"}
	}
	desc := map[int]string{412: "confirm_required: re-send with confirm true after showing the cost or loss line (error.message, error.detail)", 429: "Rate limited"}[code]
	return map[string]any{"description": desc, "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/Error"}}}}
}

// ContractFragment renders docs/founderos/openapi/studio.yaml.
func (s *Service) ContractFragment() ([]byte, error) {
	g := &schemaGen{schemas: map[string]any{}, seen: map[reflect.Type]string{}}
	paths := map[string]map[string]any{}
	add := func(rt route, worker bool) {
		prefix, tag, opPrefix := "/api/v1/fos/studio", "Studio", "studio"
		if worker {
			prefix, tag, opPrefix = "/api/v1/fos-worker/studio", "Studio worker", "studioWorker"
		}
		full := prefix + ginParam.ReplaceAllString(rt.P, "{$1}")
		op := map[string]any{"tags": []string{tag}, "operationId": opID(rt.M, opPrefix, rt.P), "summary": rt.Sum, "x-action-class": string(rt.Class)}
		if rt.Desc != "" {
			op["description"] = rt.Desc
		}
		params := []any{}
		if worker {
			op["security"] = []any{map[string]any{"machineToken": []any{}}}
		} else {
			op["x-min-role"] = MinRole(rt.Act).String()
			op["security"] = []any{map[string]any{"sessionCookie": []any{}}}
			params = append(params, map[string]any{"$ref": "#/components/parameters/WorkspaceHeader"})
		}
		if rt.Idem {
			params = append(params, map[string]any{"$ref": "#/components/parameters/IdempotencyKey"})
		}
		for _, m := range ginParam.FindAllStringSubmatch(rt.P, -1) {
			sch := map[string]any{"type": "string", "format": "uuid"}
			switch m[1] {
			case "n":
				sch = map[string]any{"type": "integer", "minimum": 1}
			case "slug":
				sch = map[string]any{"type": "string"}
			}
			params = append(params, map[string]any{"name": m[1], "in": "path", "required": true, "schema": sch})
		}
		for _, q := range rt.Query {
			sch := map[string]any{"type": q.Type}
			if len(q.Enum) > 0 {
				sch["enum"] = q.Enum
			}
			p := map[string]any{"name": q.Name, "in": "query", "required": false, "schema": sch}
			if q.Desc != "" {
				p["description"] = q.Desc
			}
			params = append(params, p)
		}
		if rt.Raw == "text/event-stream" && !worker {
			params = append(params, map[string]any{"$ref": "#/components/parameters/LastEventIDHeader"})
		}
		op["parameters"] = params
		if rt.Body != nil && rt.M != "GET" {
			op["requestBody"] = map[string]any{"required": false, "content": map[string]any{"application/json": map[string]any{"schema": g.of(reflect.TypeOf(rt.Body))}}}
		}
		if strings.HasSuffix(rt.P, "/parts/:n") {
			op["requestBody"] = map[string]any{"required": true, "content": map[string]any{"application/octet-stream": map[string]any{"schema": map[string]any{"type": "string", "format": "binary"}}}}
		}
		status := rt.Status
		if status == 0 {
			status = 200
		}
		resp := map[string]any{}
		switch {
		case rt.Raw == "text/event-stream":
			events := []any{}
			for _, e := range rt.SSE {
				events = append(events, map[string]any{"event": e.Event, "schema": g.of(reflect.TypeOf(e.Data))})
			}
			op["x-sse-events"] = events
			resp["200"] = map[string]any{"description": "Event stream (heartbeat every 15 s)", "content": map[string]any{"text/event-stream": map[string]any{"schema": map[string]any{"type": "string"}}}}
		case rt.Raw == "text/csv":
			resp["200"] = map[string]any{"description": "CSV (RFC 4180) or xlsx", "content": map[string]any{
				"text/csv": map[string]any{"schema": map[string]any{"type": "string"}},
				"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": map[string]any{"schema": map[string]any{"type": "string", "format": "binary"}}}}
		case rt.Raw == "redirect":
			resp["302"] = map[string]any{"description": "Redirect to the signed bundle URL (15 min)"}
		case status == 204:
			resp["204"] = map[string]any{"description": "No content"}
		default:
			r := map[string]any{"description": "OK"}
			if rt.Resp != nil {
				r["content"] = map[string]any{"application/json": map[string]any{"schema": g.of(reflect.TypeOf(rt.Resp))}}
			}
			resp[fmt.Sprint(status)] = r
		}
		codes := map[int]bool{401: true, 404: true}
		if !worker {
			codes[403] = true
		}
		if rt.Body != nil && rt.M != "GET" {
			codes[400] = true
		}
		for _, c := range rt.Errs {
			codes[c] = true
		}
		for c := range codes {
			resp[fmt.Sprint(c)] = errRef(c)
		}
		op["responses"] = resp
		if paths[full] == nil {
			paths[full] = map[string]any{}
		}
		paths[full][strings.ToLower(rt.M)] = op
	}
	for _, rt := range s.Routes() {
		add(rt, false)
	}
	for _, rt := range s.WorkerRoutes() {
		add(rt, true)
	}
	for _, t := range []any{Ref{}, Note{}, Version{}, Run{}, ClaimPayload{}, ProgressInput{}} {
		g.of(reflect.TypeOf(t))
	}
	g.schemas["StudioTopicEvent"] = map[string]any{"type": "object", "description": "A §6.5 event on the studio topic: cards and the brief refetch on these. type is one of " +
		strings.Join(TopicEvents, ", ") + ".", "properties": map[string]any{"type": map[string]any{"type": "string", "enum": TopicEvents},
		"subject_id": map[string]any{"type": "string"}, "summary": map[string]any{"type": "string"}, "data": map[string]any{}}, "required": []string{"type", "subject_id", "summary"}}
	doc := map[string]any{
		"tags": []any{
			map[string]any{"name": "Studio", "description": "M02 Studio (chat first): the brief, threads, refs, actions, footage, edits and review, the queue, workers, the library, the calendar, posting and the team"},
			map[string]any{"name": "Studio worker", "description": "M02 worker protocol on M06 machine tokens (R2): poll, claim, progress, notes, uploads, versions, the index, skills"},
		},
		"paths":      paths,
		"components": map[string]any{"schemas": g.schemas},
	}
	b, err := yaml.Marshal(doc)
	if err != nil {
		return nil, err
	}
	head := "# Studio routes (spec/modules/M02-studio.md §5). Owner: M02. GENERATED from internal/founderos/studio/routes.go and types*.go\n" +
		"# by TestStudioContractFragment (FOS_WRITE_CONTRACT=1 go test ./internal/founderos/studio -run TestStudioContractFragment). Do not edit by hand.\n"
	return append([]byte(head), b...), nil
}

// TopicEvents are the studio topic's event types (§5.5).
var TopicEvents = []string{"job.queued", "job.claimed", "job.done", "job.failed", "job.cancelled", "run.question", "version.created", "note.created",
	"note.updated", "edit.stage", "worker.state", "footage.indexed", "dump.plan", "post_run.step", "entry.moved", "style.status", "rule.saved", "action.done", "thread.subject",
	"idea.saved", "edit.review_ready", "library.imported"}
