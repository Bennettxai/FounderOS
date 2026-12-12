package settings

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// InviteLinkScheme is the link the New invite dialog shows (M12 Q3): it opens
// the desktop app pointed at this install's API, which routes it to /join.
const InviteLinkScheme = "founderos://join/"

// inviteTTLDays is FOS_INVITE_TTL_DAYS (default 7, at most 30).
func (s *Service) inviteTTLDays() int {
	if n, err := strconv.Atoi(strings.TrimSpace(s.env("FOS_INVITE_TTL_DAYS"))); err == nil && n >= 1 && n <= 30 {
		return n
	}
	return 7
}

// newInviteToken makes <workspace_id>.<secret>: 32 random bytes, base64url.
// Only sha256 of the secret bytes is stored.
func newInviteToken(ws uuid.UUID) (token string, hash []byte, err error) {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", nil, err
	}
	sum := sha256.Sum256(secret[:])
	return ws.String() + "." + base64.RawURLEncoding.EncodeToString(secret[:]), sum[:], nil
}

// parseInviteToken splits a token; ok false for anything malformed.
func parseInviteToken(token string) (uuid.UUID, []byte, bool) {
	token = strings.TrimSpace(token)
	if len(token) > 200 {
		return uuid.Nil, nil, false
	}
	wsPart, secPart, found := strings.Cut(token, ".")
	if !found {
		return uuid.Nil, nil, false
	}
	ws, err := uuid.Parse(wsPart)
	if err != nil || ws == uuid.Nil || ws.String() != wsPart {
		return uuid.Nil, nil, false
	}
	secret, err := base64.RawURLEncoding.DecodeString(secPart)
	if err != nil || len(secret) != 32 {
		return uuid.Nil, nil, false
	}
	sum := sha256.Sum256(secret)
	return ws, sum[:], true
}

func inviteState(r inviteRow, now time.Time) string {
	switch {
	case r.UsedAt != nil:
		return InviteUsed
	case r.RevokedAt != nil:
		return InviteRevoked
	case !now.Before(r.ExpiresAt):
		return InviteExpired
	}
	return InviteOpen
}

// CreateInvite is POST /settings/invites (manager+). The link is in this
// response only; the database keeps sha256 of its secret.
func (s *Service) CreateInvite(ctx context.Context, in InviteInput) (CreatedInvite, error) {
	sc := scope(ctx)
	role, ok := platform.ParseMemberRole(in.Role)
	if !ok {
		return CreatedInvite{}, platform.BadRequest("invalid_role", "Role must be admin, manager or member.")
	}
	if role == platform.RoleOwner {
		return CreatedInvite{}, platform.Forbidden("invite_role_ceiling", "Invites can't make owners. Ownership moves only by transfer.")
	}
	if role > sc.Role {
		return CreatedInvite{}, platform.Forbidden("role_above_own", fmt.Sprintf("You can't invite someone with a role above your own (%s).", sc.Role))
	}
	days := s.inviteTTLDays()
	if in.ExpiresInDays != nil {
		days = *in.ExpiresInDays
	}
	if days < 1 || days > 30 {
		return CreatedInvite{}, platform.BadRequest("invalid_expiry", "An invite lasts 1 to 30 days.")
	}
	var email *string
	if e := trimPtr(in.Email); e != nil {
		addr, err := mail.ParseAddress(*e)
		if err != nil || addr.Address != *e || len(*e) > 320 {
			return CreatedInvite{}, platform.BadRequest("invalid_email", "That email address doesn't look right.")
		}
		low := strings.ToLower(*e)
		email = &low
	}
	note := trimPtr(in.Note)
	if note != nil && len([]rune(*note)) > 200 {
		return CreatedInvite{}, platform.BadRequest("invalid_note", "The note can be at most 200 characters.")
	}
	token, hash, err := newInviteToken(sc.WorkspaceID)
	if err != nil {
		return CreatedInvite{}, platform.Internal(err)
	}
	now := s.now().Truncate(time.Second)
	exp := now.Add(time.Duration(days) * 24 * time.Hour)
	var id uuid.UUID
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		id, err = insertInvite(ctx, tx, sc.WorkspaceID, hash, role.String(), email, note, sc.UserID, now, exp)
		if err != nil {
			return err
		}
		return s.activity(ctx, tx, "invite_created", "invite", id.String(), fmt.Sprintf("Invite link created (%s, %d days)", role, days), map[string]any{"role": role.String(), "days": days})
	})
	if err != nil {
		return CreatedInvite{}, err
	}
	return CreatedInvite{ID: id, Link: InviteLinkScheme + token, ExpiresAt: exp}, nil
}

// ListInvites is GET /settings/invites. Managers see only their own.
func (s *Service) ListInvites(ctx context.Context) ([]Invite, error) {
	sc := scope(ctx)
	onlyBy := ""
	if !sc.Role.AtLeast(platform.RoleAdmin) {
		onlyBy = sc.UserID
	}
	now := s.now()
	var out []Invite
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := listInvites(ctx, tx, sc.WorkspaceID, onlyBy)
		if err != nil {
			return err
		}
		ids := []string{}
		for _, r := range rows {
			ids = append(ids, r.CreatedBy)
		}
		names, err := userNames(ctx, tx, ids)
		if err != nil {
			return err
		}
		for _, r := range rows {
			v := Invite{ID: r.ID, Role: r.Role, Note: r.Note, CreatedByName: names[r.CreatedBy], CreatedAt: r.CreatedAt, ExpiresAt: r.ExpiresAt, State: inviteState(r, now)}
			if v.CreatedByName == "" {
				v.CreatedByName = "Former member"
			}
			if r.Email != nil {
				m := maskEmail(*r.Email)
				v.EmailMasked = &m
			}
			out = append(out, v)
		}
		return nil
	})
	return out, err
}

// RevokeInvite is DELETE /settings/invites/:id: admins, or the manager who
// made it. A used invite is a 409.
func (s *Service) RevokeInvite(ctx context.Context, id uuid.UUID) error {
	sc := scope(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := getInvite(ctx, tx, sc.WorkspaceID, id)
		if isNoRows(err) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		if !sc.Role.AtLeast(platform.RoleAdmin) && r.CreatedBy != sc.UserID {
			return platform.NotFound()
		}
		if r.UsedAt != nil {
			return platform.Conflict("invite_used", "This invite was already used. Remove the member instead.")
		}
		if r.RevokedAt != nil {
			return nil
		}
		if err := revokeInvite(ctx, tx, id, sc.UserID, s.now()); err != nil {
			return err
		}
		return s.activity(ctx, tx, "invite_revoked", "invite", id.String(), "Invite link revoked", nil)
	})
}

// errInviteDead is the one answer for every bad token (no oracle).
func errInviteDead() error { return platform.NotFound() }

// PeekInvite is POST /invites/peek (no session). Every bad case is the same
// 404, so the route can't be used to probe tokens or workspaces.
func (s *Service) PeekInvite(ctx context.Context, token string) (InvitePeek, error) {
	ws, hash, ok := parseInviteToken(token)
	if !ok || s.d.DB == nil {
		return InvitePeek{}, errInviteDead()
	}
	var out InvitePeek
	ctx = platform.JobScope(ctx, ws, "settings.invite_peek")
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := inviteByHash(ctx, tx, ws, hash, false)
		if err != nil {
			return errInviteDead()
		}
		if inviteState(r, s.now()) != InviteOpen {
			return errInviteDead()
		}
		name, _, _, err := workspaceInfo(ctx, tx, ws)
		if err != nil {
			return errInviteDead()
		}
		names, err := userNames(ctx, tx, []string{r.CreatedBy})
		if err != nil {
			return err
		}
		out = InvitePeek{WorkspaceName: name, Role: r.Role, InvitedByName: names[r.CreatedBy], ExpiresAt: r.ExpiresAt}
		if out.InvitedByName == "" {
			out.InvitedByName = "A former member"
		}
		if r.Email != nil {
			m := maskEmail(*r.Email)
			out.EmailHint = &m
		}
		return nil
	})
	if err != nil {
		if e := platform.AsError(err); e.Status == 404 {
			return InvitePeek{}, errInviteDead()
		}
		return InvitePeek{}, err
	}
	return out, nil
}

// RedeemInvite is POST /invites/redeem (session, no workspace header). It
// opens a transaction on the workspace the token claims, locks the invite
// row, checks it, adds the member and marks it used, so one token joins one
// person once.
func (s *Service) RedeemInvite(ctx context.Context, userID, userEmailAddr, token string) (uuid.UUID, error) {
	ws, hash, ok := parseInviteToken(token)
	if !ok || s.d.DB == nil {
		return uuid.Nil, errInviteDead()
	}
	ctx = platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: userID})
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := inviteByHash(ctx, tx, ws, hash, true)
		if err != nil {
			return errInviteDead()
		}
		if inviteState(r, s.now()) != InviteOpen {
			return errInviteDead()
		}
		if r.Email != nil && !strings.EqualFold(strings.TrimSpace(userEmailAddr), *r.Email) {
			return platform.Conflict("invite_email_mismatch",
				fmt.Sprintf("This invite is for %s. Sign in with that address.", maskEmail(*r.Email))).
				WithDetail(map[string]string{"email_hint": maskEmail(*r.Email)})
		}
		member, err := isMember(ctx, tx, ws, userID)
		if err != nil {
			return err
		}
		if member {
			return platform.Conflict("already_member", "You're already in this workspace.")
		}
		joined, err := joinWorkspace(ctx, tx, r.Role, r.CreatedBy)
		if err != nil {
			return err
		}
		if !joined {
			return platform.Conflict("already_member", "You're already in this workspace.")
		}
		if n, err := markInviteUsed(ctx, tx, r.ID, userID, s.now()); err != nil {
			return err
		} else if n != 1 {
			return errInviteDead()
		}
		return s.activity(ctx, tx, "invite_redeemed", "invite", r.ID.String(), "Someone joined with an invite link ("+r.Role+")", map[string]string{"role": r.Role})
	})
	if err != nil {
		return uuid.Nil, err
	}
	s.forgetSetup(ws)
	return ws, nil
}
