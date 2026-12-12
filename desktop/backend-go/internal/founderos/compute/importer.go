package compute

import (
	"context"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Import (M06-B16; the install operator only, W01-SEC-12c): cloud resources
// on the install's account that carry no workspace tag (no fos_workspace_id
// metadata and no fos-<full workspace UUID>- name) and aren't in this workspace's registry. Importing tags each
// one for this workspace and registers it.

// ImportItem is one importable resource.
type ImportItem struct {
	ProviderID string `json:"provider_id"`
	Kind       Kind   `json:"kind"`
	Name       string `json:"name"`
	Status     Status `json:"status"`
	StatusText string `json:"status_text"`
	Size       string `json:"size"`
	raw        string
}

// ImportList is GET /import.
type ImportList struct {
	Items  []ImportItem `json:"items"`
	Source Source       `json:"source"`
}

// nameTag is the name form of the workspace tag: fos-<the workspace's full
// UUID, 32 hex>-<slug> (ProviderName), for MIOSA resources whose metadata
// wasn't accepted. W01-SEC-12a (research 06 F-13): only the full UUID counts.
// The old 8-hex prefix (32 bits, so collisions across many workspaces) is no
// tag at all: such a resource is untagged, and a webhook about it is dropped.
var nameTag = regexp.MustCompile(`^fos-([0-9a-f]{32})-`)

// tagOf is a resource's workspace tag: the metadata, else the full UUID in
// the name. Empty when it has neither.
func tagOf(meta map[string]string, name string) string {
	if t := meta[miosa.WorkspaceTag]; t != "" {
		return t
	}
	if m := nameTag.FindStringSubmatch(name); m != nil {
		if id, err := uuid.Parse(m[1]); err == nil {
			return id.String()
		}
	}
	return ""
}

// tagMatches reports whether a tag names workspace ws (or is empty). Only
// an exact, full workspace id matches.
func tagMatches(tag, ws string) bool {
	return tag == "" || tag == ws
}

func (s *Service) importable(ctx context.Context) ([]ImportItem, error) {
	if !s.configured(ctx) {
		return nil, platform.NotConfigured("FounderOS Compute", SetupHref)
	}
	comps, err := s.client().ListComputers(ctx)
	if err != nil {
		return nil, providerError(err)
	}
	sbxs, err := s.client().ListSandboxes(ctx)
	if err != nil {
		return nil, providerError(err)
	}
	known := map[string]bool{}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT provider_id FROM fos_computers WHERE provider_id IS NOT NULL
			UNION SELECT unnest(provider_prev_ids) FROM fos_computers`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			known[id] = true
		}
		return rows.Err()
	}); err != nil {
		return nil, err
	}
	out := []ImportItem{}
	add := func(kind Kind, id, name, raw, size string, meta map[string]string) {
		if known[id] || tagOf(meta, name) != "" {
			return
		}
		st := MapProvider(kind, raw)
		if st == StatusGone {
			return
		}
		out = append(out, ImportItem{ProviderID: id, Kind: kind, Name: name, Status: st, StatusText: StatusText(st, &raw), Size: size, raw: raw})
	}
	for _, c := range comps {
		add(KindComputer, c.ID, c.Name, c.Status, c.Size, c.Metadata)
	}
	for _, sb := range sbxs {
		add(KindSandbox, sb.ID, sb.Name, sb.Status, sb.Size, sb.Metadata)
	}
	return out, nil
}

// ListImportable is GET /import.
func (s *Service) ListImportable(ctx context.Context, a Actor) (ImportList, error) {
	if err := s.operatorOnly(ctx, a); err != nil {
		return ImportList{}, err
	}
	items, err := s.importable(ctx)
	if err != nil {
		return ImportList{}, err
	}
	return ImportList{Items: items, Source: s.Source(ctx)}, nil
}

// operatorOnly lets only the install operator import (W01-SEC-12c, research
// 06 F-13): the install has one MIOSA account, so the import list is every
// untagged machine on it, whoever made it. A workspace owner who isn't the
// operator gets 403; agents and machines never import.
func (s *Service) operatorOnly(ctx context.Context, a Actor) error {
	refuse := platform.Forbidden("operator_required", "Only the person who set up this install can import machines from its MIOSA account.")
	if a.Kind != platform.ActorUser || a.ID == "" || !a.Role.AtLeast(platform.RoleOwner) {
		return refuse
	}
	var ok bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT fos_is_operator($1)`, a.ID).Scan(&ok)
	}); err != nil {
		return err
	}
	if !ok {
		return refuse
	}
	return nil
}

// Import is POST /import: tag each resource for this workspace, then
// register it.
func (s *Service) Import(ctx context.Context, a Actor, ids []string) ([]Computer, error) {
	if err := s.operatorOnly(ctx, a); err != nil {
		return nil, err
	}
	if len(ids) == 0 || len(ids) > 50 {
		return nil, platform.BadRequest("invalid_provider_ids", "Import 1 to 50 machines at a time.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	items, err := s.importable(ctx)
	if err != nil {
		return nil, err
	}
	byID := map[string]ImportItem{}
	for _, it := range items {
		byID[it.ProviderID] = it
	}
	for _, id := range ids {
		if _, ok := byID[id]; !ok {
			return nil, platform.BadRequest("invalid_provider_ids", "That machine can't be imported: it's tagged for a workspace or already in one.")
		}
	}
	out := []Computer{}
	for _, id := range ids {
		it := byID[id]
		meta := map[string]string{miosa.WorkspaceTag: sc.WorkspaceID.String()}
		var tagErr error
		if it.Kind == KindComputer {
			if cm, err := s.client().GetComputer(ctx, id); err == nil {
				for k, v := range cm.Metadata {
					if _, set := meta[k]; !set {
						meta[k] = v
					}
				}
			}
			_, tagErr = s.client().UpdateComputer(ctx, id, nil, meta)
		} else {
			_, tagErr = s.client().UpdateSandbox(ctx, id, meta)
		}
		if tagErr != nil {
			return out, providerError(tagErr)
		}
		name := strings.TrimSpace(it.Name)
		if name == "" {
			name = id
		}
		if r := []rune(name); len(r) > 60 {
			name = string(r[:60])
		}
		raw := it.raw
		var c *Computer
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			pid, pname := id, it.Name
			var size *string
			if _, ok := Sizes[it.Size]; ok {
				v := it.Size
				size = &v
			}
			var prov *string
			if raw != "" {
				prov = &raw
			}
			var err error
			c, err = insertComputer(ctx, tx, sc.WorkspaceID, newComputer{Kind: it.Kind, Name: name, ProviderID: &pid, ProviderName: &pname,
				Size: size, Status: it.Status, ProviderStat: prov, CreatedKind: actorKind(a), CreatedBy: a.ID}, s.now())
			if err != nil {
				return err
			}
			s.decorate(ctx, c)
			_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.created",
				SubjectKind: "computer", SubjectID: c.ID.String(), Summary: "Imported " + c.Name + " from the account.",
				Data: map[string]any{"computer": c}})
			return err
		})
		if err != nil {
			return out, err
		}
		if cur, err := s.trackOne(ctx, c.ID, "action"); err == nil {
			c = cur
		}
		s.rateOne(ctx, c)
		if cur, err := s.load(ctx, c.ID); err == nil {
			c = cur
		}
		out = append(out, *c)
	}
	return out, nil
}
