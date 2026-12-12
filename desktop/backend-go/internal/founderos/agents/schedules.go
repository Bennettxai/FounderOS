package agents

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/robfig/cron/v3"
)

// Schedules (§6.7) live in fos_agent_schedules; each enabled one is mirrored
// into one upstream scheduled_jobs row, so upstream's scheduler and job
// worker run them. The handler re-reads the schedule in its workspace and
// refuses a missing, disabled or changed one: a stale upstream row never
// runs anything.

// ScheduleJobType is the upstream job type of an agent schedule.
const ScheduleJobType = "fos.agent_schedule"

// SchedulerPausedAfter is how far behind upstream's scheduler may fall
// before the Schedules tab says it is paused.
var SchedulerPausedAfter = 5 * time.Minute

var cronParser = cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)

// ParseCron checks a 5-field cron expression and a timezone (400 bad_cron,
// 400 bad_timezone).
func ParseCron(expr, tz string) (cron.Schedule, *time.Location, error) {
	expr = strings.Join(strings.Fields(expr), " ")
	if len(strings.Fields(expr)) != 5 {
		return nil, nil, platform.BadRequest("bad_cron", "A schedule is 5 cron fields: minute, hour, day of month, month, day of week.")
	}
	sch, err := cronParser.Parse(expr)
	if err != nil {
		return nil, nil, platform.BadRequest("bad_cron", "That cron expression doesn't parse: "+strings.TrimPrefix(err.Error(), "failed to parse int from "))
	}
	if tz == "" {
		tz = "UTC"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil || strings.TrimSpace(tz) != tz {
		return nil, nil, platform.BadRequest("bad_timezone", fmt.Sprintf("%q isn't an IANA timezone (for example Europe/London).", tz))
	}
	return sch, loc, nil
}

// NextRuns are the next n run times after from, in UTC.
func NextRuns(sch cron.Schedule, loc *time.Location, from time.Time, n int) []time.Time {
	out := make([]time.Time, 0, n)
	t := from.In(loc)
	for i := 0; i < n; i++ {
		t = sch.Next(t)
		if t.IsZero() {
			break
		}
		out = append(out, t.UTC())
	}
	return out
}

var dayNames = []string{"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"}

// CronText is a plain-English reading of the common forms, else the fields.
func CronText(expr, tz string) string {
	f := strings.Fields(expr)
	if len(f) != 5 {
		return expr
	}
	m, h, dom, mon, dow := f[0], f[1], f[2], f[3], f[4]
	num := func(s string) (int, bool) {
		n, err := strconv.Atoi(s)
		return n, err == nil
	}
	at := ""
	mi, mok := num(m)
	hi, hok := num(h)
	if mok && hok {
		at = fmt.Sprintf("%02d:%02d", hi, mi)
	}
	where := ""
	if tz != "" && tz != "UTC" {
		where = " (" + tz + ")"
	} else {
		where = " (UTC)"
	}
	switch {
	case m == "*" && h == "*" && dom == "*" && mon == "*" && dow == "*":
		return "Every minute"
	case strings.HasPrefix(m, "*/") && h == "*" && dom == "*" && mon == "*" && dow == "*":
		return "Every " + strings.TrimPrefix(m, "*/") + " minutes"
	case mok && h == "*" && dom == "*" && mon == "*" && dow == "*":
		return fmt.Sprintf("Every hour at :%02d", mi)
	case mok && strings.HasPrefix(h, "*/") && dom == "*" && mon == "*" && dow == "*":
		return fmt.Sprintf("Every %s hours at :%02d", strings.TrimPrefix(h, "*/"), mi)
	case at != "" && dom == "*" && mon == "*" && dow == "*":
		return "Every day at " + at + where
	case at != "" && dom == "*" && mon == "*" && (dow == "1-5" || dow == "MON-FRI"):
		return "Every weekday at " + at + where
	case at != "" && dom == "*" && mon == "*":
		var days []string
		for _, d := range strings.Split(dow, ",") {
			n, ok := num(d)
			if !ok || n < 0 || n > 7 {
				days = nil
				break
			}
			days = append(days, dayNames[n%7])
		}
		if len(days) > 0 {
			return "Every " + strings.Join(days, ", ") + " at " + at + where
		}
	case at != "" && mon == "*" && dow == "*":
		if d, ok := num(dom); ok {
			return fmt.Sprintf("On day %d of every month at %s%s", d, at, where)
		}
	}
	return "Cron " + strings.Join(f, " ") + where
}

// PreviewCron is GET /agents/schedules/preview: the form's live reading.
func (s *Service) PreviewCron(expr, tz string) CronPreview {
	sch, loc, err := ParseCron(expr, tz)
	if err != nil {
		msg := platform.AsError(err).Message
		return CronPreview{Text: "", NextRuns: []time.Time{}, Error: &msg}
	}
	if tz == "" {
		tz = "UTC"
	}
	return CronPreview{Valid: true, Text: CronText(strings.Join(strings.Fields(expr), " "), tz), NextRuns: NextRuns(sch, loc, s.now(), 3)}
}

func (s *Service) decorateSchedule(sc *Schedule) {
	sc.CronText = CronText(sc.Cron, sc.Timezone)
	sc.NextRuns = []time.Time{}
	if !sc.Enabled {
		return
	}
	if sch, loc, err := ParseCron(sc.Cron, sc.Timezone); err == nil {
		sc.NextRuns = NextRuns(sch, loc, s.now(), 3)
	}
}

// CreateSchedule is POST /agents/schedules (manager).
func (s *Service) CreateSchedule(ctx context.Context, in ScheduleInput) (Schedule, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Schedule{}, platform.ErrNoScope
	}
	if in.AgentID == nil {
		return Schedule{}, platform.BadRequest("invalid_agent", "A schedule needs agent_id.")
	}
	n := Schedule{AgentID: *in.AgentID, TaskID: in.TaskID, Prompt: strings.TrimSpace(deref(in.Prompt)), Cron: strings.Join(strings.Fields(deref(in.Cron)), " "),
		Timezone: strings.TrimSpace(deref(in.Timezone)), Enabled: in.Enabled == nil || *in.Enabled, CreatedBy: sc.UserID}
	if n.CreatedBy == "" {
		_, n.CreatedBy = sc.ActorRef()
	}
	if n.Timezone == "" {
		n.Timezone = "UTC"
	}
	if err := validSchedule(n); err != nil {
		return Schedule{}, err
	}
	sch, loc, err := ParseCron(n.Cron, n.Timezone)
	if err != nil {
		return Schedule{}, err
	}
	var out Schedule
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, n.AgentID)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.BadRequest("unknown_agent", "That agent doesn't exist in this workspace.")
		} else if err != nil {
			return err
		}
		if a.State == StateArchived {
			return platform.Conflict("agent_archived", fmt.Sprintf("%s is archived.", a.Name))
		}
		if err := checkScheduleTask(ctx, tx, n); err != nil {
			return err
		}
		id, err := insertSchedule(ctx, tx, sc.WorkspaceID, n)
		if err != nil {
			return err
		}
		if n.Enabled {
			if next := NextRuns(sch, loc, s.now(), 1); len(next) == 1 {
				if _, err := mirrorSchedule(ctx, tx, id, next[0]); err != nil {
					return fmt.Errorf("mirror the schedule: %w", err)
				}
			}
		}
		if out, err = getSchedule(ctx, tx, id); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "schedule.created", SubjectKind: "agent_schedule",
			SubjectID: id.String(), Summary: fmt.Sprintf("%s got a schedule: %s.", a.Name, CronText(n.Cron, n.Timezone)),
			Data: map[string]any{"agent_id": a.ID}})
		return err
	})
	s.decorateSchedule(&out)
	return out, err
}

func validSchedule(n Schedule) error {
	if utf8.RuneCountInString(n.Prompt) > 4000 {
		return platform.BadRequest("invalid_prompt", "Keep the prompt under 4,000 characters.")
	}
	if n.TaskID == nil && n.Prompt == "" {
		return platform.BadRequest("invalid_prompt", "A schedule needs a prompt or a task.")
	}
	return nil
}

func checkScheduleTask(ctx context.Context, tx pgx.Tx, n Schedule) error {
	if n.TaskID == nil {
		return nil
	}
	t, err := getTask(ctx, tx, *n.TaskID)
	if errors.Is(err, pgx.ErrNoRows) {
		return platform.BadRequest("unknown_task", "That task doesn't exist in this workspace.")
	} else if err != nil {
		return err
	}
	if t.AgentID == nil || *t.AgentID != n.AgentID {
		return platform.BadRequest("task_not_this_agent", "A scheduled task must belong to the schedule's agent.")
	}
	return nil
}

// UpdateSchedule is PATCH /agents/schedules/:id (manager). A change to what
// runs or when bumps the revision; disabling deletes the upstream mirror.
func (s *Service) UpdateSchedule(ctx context.Context, id uuid.UUID, in ScheduleInput) (Schedule, error) {
	var out Schedule
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := lockSchedule(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		next := cur
		if in.Prompt != nil {
			next.Prompt = strings.TrimSpace(*in.Prompt)
		}
		if in.Cron != nil {
			next.Cron = strings.Join(strings.Fields(*in.Cron), " ")
		}
		if in.Timezone != nil {
			next.Timezone = strings.TrimSpace(*in.Timezone)
			if next.Timezone == "" {
				next.Timezone = "UTC"
			}
		}
		if in.TaskID != nil {
			next.TaskID = in.TaskID
		}
		if in.Enabled != nil {
			next.Enabled = *in.Enabled
		}
		if in.AgentID != nil && *in.AgentID != cur.AgentID {
			return platform.BadRequest("agent_fixed", "A schedule keeps its agent; make a new schedule for another agent.")
		}
		if err := validSchedule(next); err != nil {
			return err
		}
		sch, loc, err := ParseCron(next.Cron, next.Timezone)
		if err != nil {
			return err
		}
		if err := checkScheduleTask(ctx, tx, next); err != nil {
			return err
		}
		if next.Enabled && cur.Agent != nil && cur.Agent.State == StateArchived {
			return platform.Conflict("agent_archived", fmt.Sprintf("%s is archived.", cur.Agent.Name))
		}
		bump := next.Prompt != cur.Prompt || next.Cron != cur.Cron || next.Timezone != cur.Timezone ||
			!sameUUID(next.TaskID, cur.TaskID) || next.Enabled != cur.Enabled
		if err := updateSchedule(ctx, tx, next, bump); err != nil {
			return err
		}
		if next.Enabled {
			if nx := NextRuns(sch, loc, s.now(), 1); len(nx) == 1 {
				if _, err := mirrorSchedule(ctx, tx, id, nx[0]); err != nil {
					return fmt.Errorf("mirror the schedule: %w", err)
				}
			}
		} else if err := unmirrorSchedule(ctx, tx, id); err != nil {
			return err
		}
		if out, err = getSchedule(ctx, tx, id); err != nil {
			return err
		}
		typ := "schedule.updated"
		if next.Enabled != cur.Enabled {
			typ = map[bool]string{true: "schedule.enabled", false: "schedule.disabled"}[next.Enabled]
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: typ, SubjectKind: "agent_schedule",
			SubjectID: id.String(), Summary: fmt.Sprintf("A schedule for %s changed: %s.", out.Agent.Name, CronText(out.Cron, out.Timezone)),
			Data: map[string]any{"agent_id": out.AgentID, "enabled": out.Enabled}})
		return err
	})
	s.decorateSchedule(&out)
	return out, err
}

// ListSchedules is GET /agents/schedules, with whether the scheduler turns.
func (s *Service) ListSchedules(ctx context.Context, agent *uuid.UUID) (ScheduleList, error) {
	out := ScheduleList{Items: []Schedule{}, Worker: "unknown"}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		list, err := listSchedules(ctx, tx, agent)
		if err != nil {
			return err
		}
		for i := range list {
			s.decorateSchedule(&list[i])
		}
		if list != nil {
			out.Items = list
		}
		lag, err := schedulerLag(ctx, tx)
		if err != nil {
			s.d.Log.Warn("agents: scheduler lag", "err", err)
			return nil
		}
		switch {
		case lag == nil:
			out.Worker = "unknown"
		case time.Duration(*lag)*time.Second > SchedulerPausedAfter:
			out.Worker = "paused"
		default:
			out.Worker = "running"
		}
		return nil
	})
	return out, err
}

// ScheduleHandler is the fos.agent_schedule job for upstream's queue. It
// re-reads the schedule inside its workspace and refuses (an error, nothing
// runs) when it is missing, disabled, or changed since the job was queued.
func (s *Service) ScheduleHandler() func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
	return func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
		ws, err := uuid.Parse(fmt.Sprint(payload["workspace_id"]))
		if err != nil {
			return nil, fmt.Errorf("%s: bad workspace_id", ScheduleJobType)
		}
		id, err := uuid.Parse(fmt.Sprint(payload["schedule_id"]))
		if err != nil {
			return nil, fmt.Errorf("%s: bad schedule_id", ScheduleJobType)
		}
		rev := -1
		switch v := payload["revision"].(type) {
		case float64:
			rev = int(v)
		case int:
			rev = v
		case int64:
			rev = int(v)
		}
		run, err := s.RunSchedule(platform.JobScope(ctx, ws, ScheduleJobType), id, rev)
		if err != nil {
			return nil, err
		}
		return map[string]any{"run_id": run.ID, "schedule_id": id}, nil
	}
}

// ErrStaleSchedule is a queued schedule job that no longer matches its row.
var ErrStaleSchedule = errors.New("stale schedule")

// RunSchedule starts one scheduled run if the row still matches revision.
func (s *Service) RunSchedule(ctx context.Context, id uuid.UUID, revision int) (Run, error) {
	var run Run
	var a Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sch, err := lockSchedule(ctx, tx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("%w: schedule %s is gone", ErrStaleSchedule, id)
		} else if err != nil {
			return err
		}
		switch {
		case !sch.Enabled:
			return fmt.Errorf("%w: schedule %s is disabled", ErrStaleSchedule, id)
		case sch.revision != revision:
			return fmt.Errorf("%w: schedule %s changed (revision %d, job has %d)", ErrStaleSchedule, id, sch.revision, revision)
		}
		if a, err = getAgent(ctx, tx, sch.AgentID); err != nil {
			return err
		}
		if a.State != StateActive {
			return fmt.Errorf("%s is %s, so its schedule didn't run", a.Name, a.State)
		}
		if !s.modelConfigured(ctx) {
			return s.requireModel(ctx)
		}
		prompt := "Scheduled run: " + sch.Prompt
		if sch.TaskID != nil {
			t, err := getTask(ctx, tx, *sch.TaskID)
			if err == nil {
				prompt = taskPrompt(t)
				if sch.Prompt != "" {
					prompt += "\n" + sch.Prompt
				}
			}
		}
		if run, _, err = s.startWorkRun(ctx, tx, workRun{agent: a, kind: TriggerSchedule, prompt: prompt, schedule: &sch.ID, task: sch.TaskID}); err != nil {
			return err
		}
		if sch.TaskID != nil {
			if err := setTaskRun(ctx, tx, *sch.TaskID, run.ID, TaskDoing); err != nil {
				return err
			}
		}
		var next *time.Time
		if cs, loc, err := ParseCron(sch.Cron, sch.Timezone); err == nil {
			if nx := NextRuns(cs, loc, s.now(), 1); len(nx) == 1 {
				next = &nx[0]
			}
		}
		if err := setScheduleRun(ctx, tx, id, run.ID, s.now(), next); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "schedule.ran", SubjectKind: "agent_schedule",
			SubjectID: id.String(), Summary: fmt.Sprintf("%s's schedule started a run.", a.Name),
			Data: map[string]any{"agent_id": a.ID, "run_id": run.ID}})
		return err
	})
	return run, err
}
