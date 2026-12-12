package funnel

import (
	"context"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// fieldsFor is the effective likelihood fields of one source: the saved
// list when the workspace saved one (an empty list means Not scored), else
// the source's default (Attio's five fields; none for GoHighLevel).
func fieldsFor(saved map[string][]LikelihoodField, source string) ([]LikelihoodField, bool) {
	if f, ok := saved[source]; ok {
		return f, false
	}
	if source == SourceAttio {
		return AttioDefaultFields, true
	}
	return nil, true
}

// mapConfigs is each CRM source's stage maps and likelihood fields. The
// sample world always uses the defaults (it reads nothing of the
// workspace's).
func (s *Service) mapConfigs(ctx context.Context, sample bool) (map[string]mapConfig, error) {
	out := map[string]mapConfig{}
	saved := map[string][]LikelihoodField{}
	var maps []stageMapRow
	if !sample && s.d.DB != nil {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			st, err := loadSettings(ctx, tx)
			if err != nil {
				return err
			}
			saved = st.fields
			maps, err = loadStageMaps(ctx, tx)
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	for _, src := range CRMSources {
		f, _ := fieldsFor(saved, src)
		cfg := mapConfig{maps: map[string]Stage{}, fields: f}
		for _, m := range maps {
			if m.source == src {
				cfg.maps[m.external] = m.stage
			}
		}
		out[src] = cfg
	}
	return out, nil
}

// Settings is the workspace's settings, with the stage maps: saved rows,
// then every external stage the sources report with the default rule that
// maps it.
func (s *Service) Settings(ctx context.Context) (Settings, error) {
	var st settingsRow
	var maps []stageMapRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if st, err = loadSettings(ctx, tx); err != nil {
			return err
		}
		maps, err = loadStageMaps(ctx, tx)
		return err
	})
	if err != nil {
		return Settings{}, err
	}
	out := Settings{SourceOrder: st.order, LikelihoodFields: map[string][]LikelihoodField{}, LikelihoodDefault: map[string]bool{},
		StageMaps: []StageMap{}, UpdatedAt: st.updatedAt, UpdatedBy: st.updatedBy}
	for _, src := range CRMSources {
		f, def := fieldsFor(st.fields, src)
		if f == nil {
			f = []LikelihoodField{}
		}
		out.LikelihoodFields[src], out.LikelihoodDefault[src] = f, def
	}
	have := map[string]bool{}
	for _, m := range maps {
		out.StageMaps = append(out.StageMaps, StageMap{Source: m.source, ExternalStage: m.external, Stage: m.stage, Rule: "saved"})
		have[m.source+"|"+m.external] = true
	}
	// The default rule for each stage the sources report (a failed or
	// unkeyed source adds none; Attio's default map always shows).
	reported := map[string][]string{SourceAttio: nil}
	if w, _ := s.world(ctx, false); w != nil {
		for k, v := range w.stages {
			reported[k] = v
		}
	}
	for name, stage := range AttioDefaultMap {
		if !have[SourceAttio+"|"+name] {
			out.StageMaps = append(out.StageMaps, StageMap{Source: SourceAttio, ExternalStage: name, Stage: stage, Rule: "attio_default"})
			have[SourceAttio+"|"+name] = true
		}
	}
	for _, src := range CRMSources {
		names := reported[src]
		for i, name := range names {
			if have[src+"|"+name] {
				continue
			}
			have[src+"|"+name] = true
			out.StageMaps = append(out.StageMaps, StageMap{Source: src, ExternalStage: name, Stage: PositionStage(i, len(names), name), Rule: "position"})
		}
	}
	sort.SliceStable(out.StageMaps, func(a, b int) bool {
		if out.StageMaps[a].Source != out.StageMaps[b].Source {
			return out.StageMaps[a].Source < out.StageMaps[b].Source
		}
		return out.StageMaps[a].ExternalStage < out.StageMaps[b].ExternalStage
	})
	return out, nil
}

var knownSources = map[string]bool{SourceAttio: true, SourceGHL: true, SourceBusinessCRM: true}

// PutSettings saves the source order, likelihood fields and stage maps
// (admin). An unknown stage is 400 unknown_stage.
func (s *Service) PutSettings(ctx context.Context, in SettingsInput) (Settings, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Settings{}, platform.ErrNoScope
	}
	if in.SourceOrder != nil {
		seen := map[string]bool{}
		for _, src := range in.SourceOrder {
			if !knownSources[src] || seen[src] {
				return Settings{}, platform.BadRequest("unknown_source", "source_order takes attio, gohighlevel and businessos_crm, each once.")
			}
			seen[src] = true
		}
	}
	for src, fields := range in.LikelihoodFields {
		if !knownSources[src] {
			return Settings{}, platform.BadRequest("unknown_source", "Likelihood fields are per source: attio, gohighlevel or businessos_crm.")
		}
		if len(fields) > 30 {
			return Settings{}, platform.BadRequest("invalid_fields", "At most 30 likelihood fields per source.")
		}
		for _, f := range fields {
			if strings.TrimSpace(f.Field) == "" || len(f.Field) > 100 || f.Weight < 0 || f.Weight > 80 {
				return Settings{}, platform.BadRequest("invalid_fields", "Each likelihood field needs a field slug (up to 100 characters) and a weight from 0 to 80.")
			}
		}
	}
	for _, m := range in.StageMaps {
		if !knownSources[m.Source] {
			return Settings{}, platform.BadRequest("unknown_source", "A stage map's source is attio, gohighlevel or businessos_crm.")
		}
		if l := len(strings.TrimSpace(m.ExternalStage)); l == 0 || l > 200 {
			return Settings{}, platform.BadRequest("invalid_stage_map", "A stage map names the source's stage (1 to 200 characters).")
		}
		if m.Stage != "" && !Stage(m.Stage).ValidMapTarget() {
			return Settings{}, platform.BadRequest("unknown_stage", "Stage must be first_touch, engaged, nurtured, opted_in, converted or excluded.")
		}
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := loadSettings(ctx, tx)
		if err != nil {
			return err
		}
		order, fields := cur.order, cur.fields
		if in.SourceOrder != nil {
			order = in.SourceOrder
		}
		for src, f := range in.LikelihoodFields {
			fields[src] = f
		}
		if err := saveSettings(ctx, tx, sc.WorkspaceID, order, fields, sc.UserID); err != nil {
			return err
		}
		for _, m := range in.StageMaps {
			if err := putStageMap(ctx, tx, sc.WorkspaceID, m.Source, strings.TrimSpace(m.ExternalStage), Stage(m.Stage), sc.UserID); err != nil {
				return err
			}
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicFunnel, Type: "settings.updated",
			SubjectKind: "funnel_settings", SubjectID: sc.WorkspaceID.String(), Summary: "Funnel settings saved.",
			Data: map[string]any{"stage_maps": len(in.StageMaps), "likelihood_sources": len(in.LikelihoodFields)}})
		return err
	})
	if err != nil {
		return Settings{}, err
	}
	return s.Settings(ctx)
}
