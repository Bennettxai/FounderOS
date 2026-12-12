// Package threads is M05's thread API for other modules (SPEC §8.1 R4):
//
//	threads.From(d).AppendSystemMessage(ctx, threadID, threads.SystemMessage{...})
//
// posts a system line (Studio's run progress) or a receipt (a change that
// happened) into a team or direct thread; it streams to every open dock at
// once. A direct thread is private to its owner, so a job or worker posting
// into one sets ForUserID to that owner (RLS still checks the thread).
package threads

import (
	"context"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SystemMessage is what a module posts (role system or receipt).
type SystemMessage = agents.SystemMessage

// Message is a stored thread message.
type Message = agents.Message

// Service is the thread API.
type Service struct{ s *agents.Service }

// From returns the thread API on d.
func From(d *platform.Deps) *Service { return &Service{s: agents.From(d)} }

// AppendSystemMessage posts msg into the thread (R4).
func (t *Service) AppendSystemMessage(ctx context.Context, threadID uuid.UUID, msg SystemMessage) (Message, error) {
	return t.s.AppendSystemMessage(ctx, threadID, msg)
}

// OpenDirect returns the caller's direct thread with an agent for a
// context key (M02: studio:t:<uuid>), existing or new.
func (t *Service) OpenDirect(ctx context.Context, agentID uuid.UUID, contextKey string) (agents.Thread, error) {
	k := contextKey
	th, _, err := t.s.OpenDirect(ctx, agentID, &k)
	return th, err
}
