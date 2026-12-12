package settings

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// MaxLogoBytes is the logo upload limit (2 MB).
const MaxLogoBytes = 2 << 20

// logoTypes are the accepted sniffed types and their file names.
var logoTypes = map[string]string{"image/png": "logo.png", "image/jpeg": "logo.jpg", "image/webp": "logo.webp"}

// GetProfile is GET /settings/profile.
func (s *Service) GetProfile(ctx context.Context) (Profile, error) {
	ws := scope(ctx).WorkspaceID
	var p Profile
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		name, _, _, err := workspaceInfo(ctx, tx, ws)
		if err != nil {
			return err
		}
		p.Name = name
		row, found, err := getProfileRow(ctx, tx, ws)
		if err != nil || !found {
			return err
		}
		p.Tagline, p.Description, p.Website = row.Tagline, row.Description, row.Website
		tz := row.Timezone
		p.Timezone = &tz
		p.ProfileSource, p.ProfileConfirmedAt = row.ProfileSource, row.ProfileConfirmedAt
		if len(row.BusinessProfile) > 0 {
			if bp, err := ParseBusinessProfile(row.BusinessProfile); err == nil {
				p.BusinessProfile = &bp
			}
		}
		if row.LogoKey != nil {
			if st := s.store(); st != nil {
				if u, _, err := st.SignedURL(*row.LogoKey, storage.MaxSignedTTL); err == nil {
					p.LogoURL = &u
				}
			}
		}
		return nil
	})
	return p, err
}

// PutProfile is PUT /settings/profile (admin). The name is written to the
// upstream workspaces row, the rest to fos_workspace_profile.
func (s *Service) PutProfile(ctx context.Context, in ProfileInput) (Profile, error) {
	sc := scope(ctx)
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || utf8.RuneCountInString(n) > 255 {
			return Profile{}, platform.BadRequest("invalid_name", "The workspace name must be 1 to 255 characters.")
		}
		in.Name = &n
	}
	in.Tagline, in.Description, in.Website, in.Timezone = trimPtr(in.Tagline), trimPtr(in.Description), trimPtr(in.Website), trimPtr(in.Timezone)
	if in.Tagline != nil && utf8.RuneCountInString(*in.Tagline) > 120 {
		return Profile{}, platform.BadRequest("invalid_tagline", "The tagline can be at most 120 characters.")
	}
	if in.Description != nil && utf8.RuneCountInString(*in.Description) > 2000 {
		return Profile{}, platform.BadRequest("invalid_description", "The description can be at most 2,000 characters.")
	}
	if in.Website != nil {
		if err := validateWebsite(*in.Website); err != nil {
			return Profile{}, err
		}
	}
	if in.Timezone != nil {
		if err := validateTimezone(*in.Timezone); err != nil {
			return Profile{}, err
		}
	}
	var bp []byte
	if in.BusinessProfile != nil && string(*in.BusinessProfile) != "null" {
		parsed, err := ParseBusinessProfile(*in.BusinessProfile)
		if err != nil {
			return Profile{}, err
		}
		bp, _ = json.Marshal(parsed)
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if in.Name != nil {
			if err := renameWorkspace(ctx, tx, *in.Name); err != nil {
				return err
			}
		}
		row, found, err := getProfileRow(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		if !found {
			row.Timezone = "UTC"
		}
		// A JSON body sets every optional text field it names; an omitted
		// field keeps its value. "" clears.
		row.Tagline, row.Description, row.Website = keepOr(row.Tagline, in.Tagline, in.has("tagline")), keepOr(row.Description, in.Description, in.has("description")), keepOr(row.Website, in.Website, in.has("website"))
		if in.Timezone != nil {
			row.Timezone = *in.Timezone
		}
		if in.BusinessProfile != nil || in.present["business_profile"] {
			if bp == nil {
				row.BusinessProfile, row.ProfileSource, row.ProfileConfirmedAt = nil, nil, nil
			} else if !bytes.Equal(normJSON(row.BusinessProfile), normJSON(bp)) {
				now := s.now()
				row.BusinessProfile, row.ProfileSource, row.ProfileConfirmedAt = bp, strPtr("manual"), &now
			}
		}
		if err := putProfileRow(ctx, tx, sc.WorkspaceID, row, sc.UserID); err != nil {
			return err
		}
		s.forgetSetup(sc.WorkspaceID)
		return s.activity(ctx, tx, "profile_updated", "workspace", sc.WorkspaceID.String(), "Workspace profile updated", nil)
	})
	if err != nil {
		return Profile{}, err
	}
	return s.GetProfile(ctx)
}

// has reports whether the JSON body named a field (set by the handler).
func (in ProfileInput) has(field string) bool {
	switch field {
	case "tagline":
		return in.Tagline != nil || in.present["tagline"]
	case "description":
		return in.Description != nil || in.present["description"]
	case "website":
		return in.Website != nil || in.present["website"]
	}
	return false
}

func keepOr(cur, next *string, named bool) *string {
	if !named {
		return cur
	}
	return next
}

func normJSON(b []byte) []byte {
	if len(b) == 0 {
		return nil
	}
	var v any
	if json.Unmarshal(b, &v) != nil {
		return b
	}
	out, _ := json.Marshal(v)
	return out
}

func validateWebsite(w string) error {
	bad := platform.BadRequest("invalid_website", "The website must be an https:// address, at most 200 characters.")
	if len(w) > 200 || !strings.HasPrefix(w, "https://") {
		return bad
	}
	u, err := url.Parse(w)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || strings.ContainsAny(u.Host, " \t") {
		return bad
	}
	return nil
}

func validateTimezone(tz string) error {
	if len(tz) > 64 || tz == "Local" {
		return platform.BadRequest("invalid_timezone", "Pick a timezone from the list (an IANA name like Europe/London).")
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return platform.BadRequest("invalid_timezone", "Pick a timezone from the list (an IANA name like Europe/London).")
	}
	return nil
}

// ParseBusinessProfile checks a business profile against §5.4 and drops
// unknown keys.
func ParseBusinessProfile(raw []byte) (BusinessProfile, error) {
	var bp BusinessProfile
	bad := func(msg string) error { return platform.BadRequest("invalid_business_profile", msg) }
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&bp); err != nil {
		return bp, bad("The business profile must be an object with summary, industry, offers, audience, tools_detected, suggested_departments and confidence.")
	}
	bp.Summary, bp.Industry, bp.Audience = strings.TrimSpace(bp.Summary), strings.TrimSpace(bp.Industry), strings.TrimSpace(bp.Audience)
	if bp.Summary == "" || utf8.RuneCountInString(bp.Summary) > 2000 {
		return bp, bad("The profile summary must be 1 to 2,000 characters.")
	}
	if utf8.RuneCountInString(bp.Industry) > 120 || utf8.RuneCountInString(bp.Audience) > 500 {
		return bp, bad("The industry can be at most 120 characters and the audience at most 500.")
	}
	clean := func(in []string, max, maxLen int, what string) ([]string, error) {
		out := []string{}
		seen := map[string]bool{}
		for _, v := range in {
			v = strings.TrimSpace(v)
			if v == "" || seen[strings.ToLower(v)] {
				continue
			}
			if utf8.RuneCountInString(v) > maxLen {
				return nil, bad(fmt.Sprintf("Each of %s can be at most %d characters.", what, maxLen))
			}
			seen[strings.ToLower(v)] = true
			out = append(out, v)
		}
		if len(out) > max {
			return nil, bad(fmt.Sprintf("There can be at most %d %s.", max, what))
		}
		return out, nil
	}
	var err error
	if bp.Offers, err = clean(bp.Offers, 20, 200, "offers"); err != nil {
		return bp, err
	}
	if bp.ToolsDetected, err = clean(bp.ToolsDetected, 40, 80, "detected tools"); err != nil {
		return bp, err
	}
	if bp.SuggestedDepartments, err = clean(bp.SuggestedDepartments, 8, 80, "suggested departments"); err != nil {
		return bp, err
	}
	switch bp.Confidence {
	case ConfidenceLow, ConfidenceMedium, ConfidenceHigh:
	default:
		return bp, bad("Confidence must be low, medium or high.")
	}
	return bp, nil
}

// UploadLogo is POST /settings/profile/logo: at most 2 MB, png, jpg or webp
// by sniffed type (the file name and declared type are ignored).
func (s *Service) UploadLogo(ctx context.Context, r io.Reader) (string, error) {
	sc := scope(ctx)
	st := s.store()
	if st == nil {
		return "", platform.NotConfigured("Media storage", "/settings/setup")
	}
	body, err := io.ReadAll(io.LimitReader(r, MaxLogoBytes+1))
	if err != nil {
		return "", platform.BadRequest("unreadable_file", "The file couldn't be read.")
	}
	if len(body) > MaxLogoBytes {
		return "", platform.Errf(http.StatusRequestEntityTooLarge, "file_too_large", "The logo can be at most 2 MB.")
	}
	if len(body) == 0 {
		return "", platform.BadRequest("empty_file", "The file is empty.")
	}
	name, ok := logoTypes[http.DetectContentType(body)]
	if !ok {
		return "", platform.BadRequest("unsupported_type", "The logo must be a PNG, JPG or WebP image.")
	}
	key, err := storage.Key(sc.WorkspaceID, "settings", "logo", name)
	if err != nil {
		return "", platform.Internal(err)
	}
	if _, err := st.Put(ctx, key, bytes.NewReader(body), storage.PutOptions{ContentType: strings.TrimSuffix(http.DetectContentType(body), "; charset=utf-8")}); err != nil {
		return "", platform.Internal(fmt.Errorf("store logo: %w", err))
	}
	var old *string
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		row, found, err := getProfileRow(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		if !found {
			row.Timezone = "UTC"
		}
		old = row.LogoKey
		row.LogoKey = &key
		if err := putProfileRow(ctx, tx, sc.WorkspaceID, row, sc.UserID); err != nil {
			return err
		}
		return s.activity(ctx, tx, "profile_updated", "workspace", sc.WorkspaceID.String(), "Workspace logo changed", nil)
	})
	if err != nil {
		return "", err
	}
	if old != nil && *old != key {
		if err := st.Delete(ctx, *old); err != nil && !errors.Is(err, storage.ErrNotFound) {
			s.d.Log.Warn("settings: old logo not deleted", "err", err)
		}
	}
	u, _, err := st.SignedURL(key, storage.MaxSignedTTL)
	if err != nil {
		return "", platform.NotConfigured("Media links (SECRET_KEY)", "/settings/setup")
	}
	return u, nil
}
