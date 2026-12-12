package contentlab

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"gopkg.in/yaml.v3"
)

// The contract fragment docs/founderos/openapi/contentlab.yaml is generated
// from the route table, the Go shapes and the fork's own component schemas
// (services/content-lab/openapi.internal.yaml), so the web's generated
// types carry the fork's view models exactly. TestContentLabContractFragment
// checks it; FOS_WRITE_CONTRACT=1 rewrites it.

// fromFork maps a Lab schema to the fork's component of the same shape.
var fromFork = map[string]string{
	"LabPageView": "PageView", "LabSheetView": "SheetView", "LabAskView": "AskView", "LabSetupView": "SetupView",
	"LabTodayPageView": "TodayPageView", "LabRadarPageView": "RadarPageView", "LabBreakoutsPageView": "BreakoutsPageView",
	"LabPlaybookPageView": "PlaybookPageView", "LabIdeasPageView": "IdeasPageView", "LabLedgerPageView": "LedgerPageView",
	"LabPostSheetView": "PostSheetView", "LabEventSheetView": "EventSheetView", "LabIdeaSheetView": "IdeaSheetView",
	"LabScriptSheetView": "ScriptSheetView", "LabTestSheetView": "TestSheetView", "LabNum": "Num",
	"LabSourceList": "SourceList", "LabSourceIn": "SourceIn", "LabSource": "Source", "LabBulkIn": "BulkIn", "LabBulkOut": "BulkOut",
	"LabSourcePatch": "SourcePatch", "LabSourceDeleted": "SourceDeleted", "LabExoIn": "ExoIn", "LabExoOut": "ExoOut",
	"LabIdeaState": "IdeaStateIn", "LabIdeaStateOut": "IdeaStateOut", "LabScriptPatch": "ScriptPatchIn", "LabRestore": "RestoreIn",
	"LabVersion": "VersionOut", "LabPredictionIn": "PredictionIn", "LabPredictionOut": "PredictionOut", "LabVoidIn": "VoidIn",
	"LabVoidOut": "VoidOut", "LabTestIn": "TestIn", "LabTestOut": "TestOut", "LabTestPatch": "TestPatch", "LabTestStateOut": "TestStateOut",
	"LabEventAction": "EventActionIn", "LabEventActionOut": "EventActionOut", "LabSchedule": "ScheduleList", "LabScheduleRow": "ScheduleRow",
	"LabScheduleIn": "ScheduleIn", "LabCreatorNetworkView": "CreatorNetworkView", "LabBreakoutChartView": "BreakoutChartView", "LabAudienceView": "AudienceView",
}

var goShapes = map[string]any{
	"LabStatus": Status{}, "LabPlan": Plan{}, "LabRunBody": RunBody{}, "LabRunStarted": RunStarted{}, "LabRunProgress": RunProgress{},
	"LabRun": Run{}, "LabIdeaBody": IdeaBody{}, "LabIdeaCreated": IdeaCreated{}, "LabGenerateResult": GenerateResult{}, "LabSent": Sent{},
	"LabScriptBody": scriptBody{}, "LabJudgeBody": judgeBody{}, "LabSpend": SpendView{}, "LabLinePatch": LinePatch{}, "LabLine": Line{},
}

var (
	timeT = reflect.TypeOf(time.Time{})
	uuidT = reflect.TypeOf(uuid.UUID{})
	rawT  = reflect.TypeOf(json.RawMessage{})
)

func schemaOf(t reflect.Type) map[string]any {
	if t.Kind() == reflect.Pointer {
		s := schemaOf(t.Elem())
		if ty, ok := s["type"].(string); ok {
			s["type"] = []any{ty, "null"}
		} else {
			s = map[string]any{"oneOf": []any{s, map[string]any{"type": "null"}}}
		}
		return s
	}
	switch t {
	case timeT:
		return map[string]any{"type": "string", "format": "date-time"}
	case uuidT:
		return map[string]any{"type": "string", "format": "uuid"}
	case rawT:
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
	case reflect.Slice:
		return map[string]any{"type": "array", "items": schemaOf(t.Elem())}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": schemaOf(t.Elem())}
	case reflect.Interface:
		return map[string]any{}
	case reflect.Struct:
		props := map[string]any{}
		var req []string
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			tag := f.Tag.Get("json")
			name := strings.Split(tag, ",")[0]
			if name == "-" || !f.IsExported() {
				continue
			}
			if name == "" {
				name = f.Name
			}
			props[name] = schemaOf(f.Type)
			if !strings.Contains(tag, "omitempty") {
				req = append(req, name)
			}
		}
		s := map[string]any{"type": "object", "properties": props}
		if len(req) > 0 {
			sort.Strings(req)
			s["required"] = req
		}
		return s
	}
	return map[string]any{}
}

var ginParam = regexp.MustCompile(`:([A-Za-z_]+)`)

func errResp(code int) map[string]any {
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
	desc := map[int]string{412: "confirm_required, with the cost or loss sentence", 422: "The Lab refused (for example the grounding rule)", 502: "The Content Lab service failed, with its real error"}[code]
	return map[string]any{"description": desc, "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/Error"}}}}
}

// EventTypes is the §5.3 event list (topic contentlab and the run stream).
var EventTypes = []string{"run.queued", "run.started", "run.progress", "run.finished", "run.failed", "run.stopped", "run.refused", "measures.updated", "ideas.created", "script.saved", "prediction.frozen", "source.changed", "spend.line_thinned", "spend.line_capped", "service.state_changed", "handoff.sent"}

// ContractFragment builds contentlab.yaml from forkYAML (openapi.internal.yaml).
func ContractFragment(forkYAML []byte) ([]byte, error) {
	var fork struct {
		Components struct {
			Schemas map[string]any `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(forkYAML, &fork); err != nil {
		return nil, err
	}
	schemas := map[string]any{}
	for lab, name := range fromFork {
		s, ok := fork.Components.Schemas[name]
		if !ok {
			return nil, fmt.Errorf("fork schema %s missing", name)
		}
		schemas[lab] = s
	}
	for name, v := range goShapes {
		schemas[name] = schemaOf(reflect.TypeOf(v))
	}
	schemas["LabRunList"] = map[string]any{"type": "object", "required": []string{"items", "next_cursor"}, "properties": map[string]any{"items": map[string]any{"type": "array", "items": map[string]any{"$ref": "#/components/schemas/LabRun"}}, "next_cursor": map[string]any{"type": []any{"string", "null"}}}}
	schemas["LabRunStopped"] = map[string]any{"type": "object", "required": []string{"state"}, "properties": map[string]any{"state": map[string]any{"type": "string"}}}
	schemas["LabIdeaResult"] = map[string]any{"oneOf": []any{map[string]any{"$ref": "#/components/schemas/LabIdeaCreated"}, map[string]any{"$ref": "#/components/schemas/LabGenerateResult"}}}
	schemas["LabScriptWritten"] = map[string]any{"type": "object", "additionalProperties": true, "properties": map[string]any{"script_id": map[string]any{"type": []any{"string", "null"}}, "version": map[string]any{"type": []any{"integer", "null"}}, "run_id": map[string]any{"type": "string", "format": "uuid"}}}
	schemas["LabJudged"] = map[string]any{"type": "object", "additionalProperties": true, "properties": map[string]any{"lean": map[string]any{"type": "array", "items": map[string]any{}}, "run_id": map[string]any{"type": "string", "format": "uuid"}}}
	schemas["LabSetup"] = map[string]any{"type": "object", "required": []string{"view", "spend", "capabilities", "setup"}, "properties": map[string]any{
		"view": map[string]any{"$ref": "#/components/schemas/LabSetupView"}, "spend": map[string]any{"$ref": "#/components/schemas/LabSpend"},
		"capabilities": map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}}, "setup": map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}}}}

	paths := map[string]any{}
	for _, r := range routes() {
		full := "/api/v1/fos/lab" + ginParam.ReplaceAllString(r.P, "{$1}")
		params := []any{map[string]any{"$ref": "#/components/parameters/WorkspaceHeader"}}
		for _, m := range ginParam.FindAllStringSubmatch(r.P, -1) {
			params = append(params, map[string]any{"name": m[1], "in": "path", "required": true, "schema": map[string]any{"type": "string"}})
		}
		for _, q := range r.Query {
			params = append(params, map[string]any{"name": q, "in": "query", "required": false, "schema": map[string]any{"type": "string"}})
		}
		if r.Idem {
			params = append(params, map[string]any{"$ref": "#/components/parameters/IdempotencyKey"})
		}
		if r.SSE {
			params = append(params, map[string]any{"$ref": "#/components/parameters/LastEventIDHeader"})
		}
		status := r.Status
		if status == 0 {
			status = 200
		}
		ok := map[string]any{"description": "OK"}
		if r.Resp != "" {
			ok["content"] = map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/" + r.Resp}}}
		}
		if r.SSE {
			ok["content"] = map[string]any{"text/event-stream": map[string]any{"schema": map[string]any{"type": "string"}}}
		}
		responses := map[string]any{fmt.Sprint(status): ok}
		if r.M == "POST" && r.P == "/ideas" {
			responses["202"] = map[string]any{"description": "Generate finished", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/LabIdeaResult"}}}}
			responses["200"] = map[string]any{"description": "An open idea for this event and angle already exists", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/LabIdeaCreated"}}}}
		}
		if r.M == "POST" && r.P == "/ideas/:id/send-to-studio" {
			responses["200"] = map[string]any{"description": "Already sent: the same Studio idea", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/LabSent"}}}}
		}
		for _, c := range append([]int{400, 401, 403, 404}, r.Errs...) {
			responses[fmt.Sprint(c)] = errResp(c)
		}
		if r.M != "GET" {
			responses["409"] = errResp(409) // ?sample=1 writes are 409 sample_read_only
		}
		op := map[string]any{
			"tags": []string{"Content Lab"}, "operationId": opID(r.M, r.P), "summary": r.Sum,
			"x-action-class": string(r.Class), "x-min-role": r.Min.String(),
			"security": []any{map[string]any{"sessionCookie": []any{}}}, "parameters": params, "responses": responses,
		}
		if r.Body != "" {
			op["requestBody"] = map[string]any{"required": true, "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/" + r.Body}}}}
		}
		if r.SSE {
			var evs []any
			for _, e := range EventTypes {
				if strings.HasPrefix(e, "run.") {
					evs = append(evs, map[string]any{"event": e, "schema": map[string]any{"type": "object", "additionalProperties": map[string]any{}}})
				}
			}
			op["x-sse-events"] = evs
		}
		if r.M == "GET" && r.P == "/status" {
			// The contentlab topic on /api/v1/fos/events (§5.3, A02).
			var evs []any
			for _, e := range EventTypes {
				evs = append(evs, map[string]any{"event": e, "topic": "contentlab", "schema": map[string]any{"type": "object", "additionalProperties": map[string]any{}}})
			}
			op["x-topic-events"] = evs
		}
		item, _ := paths[full].(map[string]any)
		if item == nil {
			item = map[string]any{}
		}
		item[strings.ToLower(r.M)] = op
		paths[full] = item
	}
	doc := map[string]any{
		"tags":       []any{map[string]any{"name": "Content Lab", "description": "M03: the CINTEL fork's views, runs through the spend gate, generation through the llm layer, Send to Studio"}},
		"paths":      paths,
		"components": map[string]any{"schemas": schemas},
	}
	b, err := yaml.Marshal(doc)
	if err != nil {
		return nil, err
	}
	return append([]byte("# Content Lab routes (spec/modules/M03-content-lab.md §5.1). Owner: M03. GENERATED by contentlab.ContractFragment (FOS_WRITE_CONTRACT=1 go test ./internal/founderos/contentlab -run TestContentLabContractFragment); do not edit by hand.\n"), b...), nil
}

func opID(method, p string) string {
	clean := ginParam.ReplaceAllString(p, "by_$1")
	parts := strings.FieldsFunc(clean, func(r rune) bool { return r == '/' || r == '-' || r == '_' })
	out := "lab" + strings.Title(strings.ToLower(method))
	for _, x := range parts {
		out += strings.ToUpper(x[:1]) + x[1:]
	}
	return out
}

var _ = os.Getenv
