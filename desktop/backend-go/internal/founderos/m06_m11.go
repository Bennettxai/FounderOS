package founderos

import (
	"context"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	computetools "github.com/rhl/businessos-backend/internal/founderos/compute/tools"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
	usagetools "github.com/rhl/businessos-backend/internal/founderos/usage/tools"
)

// attachComputeUsage wires M06 and M11 to the modules they can't import:
// assigning a computer to an agent sets the agent's computer_id through
// M05's store (M06 §4.3), and billing replaces the Stripe placeholder (so it
// runs after fakes.Placeholders).
func attachComputeUsage(d *platform.Deps) {
	if c := compute.From(d); c != nil {
		c.SetAgentLink(func(ctx context.Context, agentID uuid.UUID, computerID *uuid.UUID) error {
			return agents.From(d).SetComputer(ctx, agentID, computerID)
		})
	}
	usage.AttachBilling(d)
}

// registerComputeUsageTools adds the M06 and M11 agent tools (M06 §7, M11 §7).
func registerComputeUsageTools(d *platform.Deps) {
	computetools.Register(d)
	usagetools.Register(d)
}
