// Package world is the demo workspace's one definition (W12 §3.7): a small AI
// automation and content studio called Pinecrest, deterministic from a seed
// and an as-of date. Every module's demo rows are projections of a World, so
// the same clients, agents, revenue and videos appear everywhere.
//
// Everything here is fictional: people, companies and handles come from the
// curated lists below, phone numbers from the 555-0100 to 555-0199 range set
// aside for fiction, and web and email domains from Domains. Generate fails
// when a name matches a deny-listed brand or a word the demo workspace must
// never show (Check). The package imports nothing from FounderOS, so every
// module's demo_seed.go can use it.
package world

import (
	"fmt"
	"math"
	"math/rand"
	"sort"
	"strings"
	"time"
)

// Version is the world's shape; a change that moves rows bumps it.
const Version = 1

// BusinessName is the demo business (D32, settled 2026-11-23).
const BusinessName = "Pinecrest"

// World is one generated business.
type World struct {
	Seed     int64
	AsOf     time.Time // midnight UTC of the world's "today"
	Business Business

	Departments []Department
	Agents      []Agent
	Schedules   []Schedule
	Tasks       []Task
	Runs        []Run
	Threads     []Thread

	Clients  []Client
	Contacts []Contact
	Leads    []Lead
	Deals    []Deal
	Revenue  []MonthRevenue

	Accounts []Account
	Posts    []Post // owned posts; each posted Studio edit is one of these
	Creators []Creator
	Ideas    []Idea

	Styles []Style
	Assets []Asset
	Shoots []Shoot
	Edits  []Edit

	Computers []Computer
	Sessions  []ComputeSession

	Docs   []Doc
	Skills []Skill

	Ledger  []LedgerEvent
	Budgets []Budget
	Plan    Plan

	Connections map[string]string // service slug -> account label
	Backups     Backups
	Recovery    Recovery
	OAuthApps   OAuthApps

	Today Today
}

// Business is the workspace profile.
type Business struct {
	Name        string
	Slug        string
	Tagline     string
	Description string
	Website     string
	Domain      string
	Email       string
	Phone       string
	Timezone    string
	Founded     time.Time
	Industry    string
	Offers      []string
	Audience    string
}

// Department is one seeded department, in sidebar order.
type Department struct {
	Key, Name, Slug string
	Position        int
}

// Agent is one of the 14 agents.
type Agent struct {
	Key, Slug, Name, Role, Department string
	Tier                              string // lead or member
	ReportsTo                         string // agent key, "" for the department head
	Charter, Instructions             string
	ModelRole                         string // agent, router, deep, cheap
	Character, Palette, Accessory     string // W05 avatar
	Computer                          string // computer key
	Tools                             []string
	Skills                            []string // skill slugs
	Voice                             string   // how its scripted replies sound
}

// Schedule is a recurring agent prompt.
type Schedule struct {
	Agent, Prompt, Cron string
}

// Task is an agent task; State is open, running, blocked or done.
type Task struct {
	Key, Agent, Title, State string
	Created                  time.Time
	Due                      *time.Time
	Client                   string // client key, if any
}

// Run is one past agent run.
type Run struct {
	Agent, Title, Status string // status ok or failed
	Started              time.Time
	Duration             time.Duration
	Steps                []RunStep
	TokensIn, TokensOut  int64
	CostCents            float64
	Model                string
	Deliverable          string // deliverable title, if it produced one
	Pending              bool   // the deliverable waits for review
}

// RunStep is one step of a run.
type RunStep struct {
	Kind, Summary string // tool or text
	Tool          string
}

// Thread is a chat thread with its history.
type Thread struct {
	Key      string
	Team     bool   // the team thread
	Agent    string // direct thread's agent
	Title    string
	Messages []Message
}

// Message is one chat message.
type Message struct {
	Role  string // user or assistant
	Agent string // assistant's agent key
	Text  string
	At    time.Time
}

// Client is one client company.
type Client struct {
	Key, Name, Domain, Industry, City string
	Since                             time.Time
	MonthlyCents                      int64
	Stage                             string // active, onboarding, paused
	Owner                             string // agent key that owns the account
}

// Contact is one person at a client.
type Contact struct {
	Key, Client, First, Last, Title, Email, Phone string
}

// Lead is one lead.
type Lead struct {
	Key, Name, Company, Email, Source, Channel, Stage string // channel organic, ads, crm
	Video                                             string // post key it came from, if any
	At                                                time.Time
}

// Deal is one won deal.
type Deal struct {
	Key, Client, Title, Channel string
	ValueCents                  int64
	Won                         time.Time
	Video                       string
}

// MonthRevenue is one month's revenue by channel.
type MonthRevenue struct {
	Month                            time.Time
	OrganicCents, AdsCents, CRMCents int64
}

// Total is the month's revenue.
func (m MonthRevenue) Total() int64 { return m.OrganicCents + m.AdsCents + m.CRMCents }

// Account is one owned social account.
type Account struct {
	Platform, Handle, Label string
	Followers               []FollowerPoint
}

// FollowerPoint is a weekly follower count.
type FollowerPoint struct {
	At    time.Time
	Count int
}

// Post is one owned post with its metric read.
type Post struct {
	Key, Platform, Title, Caption, Hook   string
	At                                    time.Time
	Views, Likes, Comments, Shares, Saves int
	Clicks, Visits, Forms, Bookings       int
	RevenueCents                          int64
	Edit                                  string // the Studio edit it was posted from
	Link                                  string // Trakyo link slug
	Breakout                              bool
}

// Creator is a tracked creator.
type Creator struct {
	Key, Handle, Name, Platform, Niche string
	Followers                          int
}

// Idea is a content idea.
type Idea struct {
	Key, Title, Hook, Pillar, Status string // status backlog, planned, filmed, posted
	At                               time.Time
	Day                              *time.Time // calendar day when planned
}

// Style is a generated Studio style (D23: never Brody's real ones).
type Style struct {
	Key, Slug, Name, Format, Aspect, Description string
	Versions                                     int
}

// Asset is a Studio library asset.
type Asset struct {
	Key, Kind, Name, License string // kind music, sfx, broll, logo, font, overlay
}

// Shoot is a footage shoot.
type Shoot struct {
	Key, Title, Location string
	At                   time.Time
	Clips                int
}

// Edit is a Studio edit; posted edits are the same videos as Posts.
type Edit struct {
	Key, Name, Format, Style, Shoot, Idea string
	Versions                              int
	Notes                                 []string
	State                                 string // posted, review, queued, running, draft
	At                                    time.Time
	Post                                  string // post key when posted
	DurationS                             int
}

// Computer is one compute machine; all are fakes in the demo workspace.
type Computer struct {
	Key, Name, Kind, Size, Status, Role, Agent string // kind cloud, sandbox, own_machine
	CentsPerHour                               int
}

// ComputeSession is one past compute session.
type ComputeSession struct {
	Computer string
	Started  time.Time
	Duration time.Duration
	Credits  float64
}

// Doc is one Brain document.
type Doc struct {
	Key, Title, Department, Kind, Client, Text string // kind sop, offer, brief, call, meeting
	At                                         time.Time
}

// Skill is one skill.
type Skill struct {
	Slug, Name, Domain, Group, Description, Body string
	Agents                                       []string
}

// LedgerEvent is one usage ledger event.
type LedgerEvent struct {
	At        time.Time
	Kind      string // llm or compute
	Agent     string
	Computer  string
	Model     string
	TokensIn  int64
	TokensOut int64
	Quantity  float64
	Unit      string
	CostCents float64
	Module    string
}

// Budget is a workspace or agent budget.
type Budget struct {
	Scope, Agent string // scope workspace or agent
	LimitCents   int64
	Period       string
}

// Backups is the business's backup routine, which Settings' setup checklist
// (and Home's) reads as its "Backups are running" step (master §12 CR28).
type Backups struct {
	Running bool
	Since   time.Time // when the owner marked the step done
}

// Recovery is where the business keeps its encryption key, which the setup
// checklist reads as its "Encryption key stored safely" step.
type Recovery struct {
	KeyStored bool
	Since     time.Time // when the owner marked the step done
}

// OAuthApps are the OAuth apps the business set up for the providers it
// signs in with (connection slugs), which the setup checklist reads as its
// "OAuth apps exist" step.
type OAuthApps struct {
	Providers []string
	Since     time.Time // when the owner marked the step done
}

// Plan is the billing plan with its invoices.
type Plan struct {
	Name, Status string
	Invoices     []Invoice
}

// Invoice is one paid invoice.
type Invoice struct {
	Number      string
	AmountCents int64
	At          time.Time
}

// Today is what waits right now.
type Today struct {
	Approvals     []Approval
	BlockedTask   string // task key
	Notifications []Notification
}

// Approval is one waiting approval.
type Approval struct {
	Kind, Agent, Title, Detail string
	EstimateCents              int64
}

// Notification is one recent notification.
type Notification struct {
	Title, Body string
	At          time.Time
}

// ---- curated lists ----

// Domains are the fictional web and email domains (W12 §3.7, §9 Q3), for
// Brody's review in research/v2/demo/WORLD.md.
var Domains = []string{
	"pinecrest.studio",
	"harborlinehomes.co", "fernhollowdental.com", "quarryroadfitness.co", "bluewillowlaw.com",
	"saltmarshcoffee.co", "northgaterealty.co", "copperleafspa.com", "tallowandoak.co",
	"meridianwellness.co", "brightwaterpt.com", "oakhavenvet.com", "cobaltcreekhvac.com",
	"juniperlanebakery.co", "lumenridgeoptics.com", "silverpinetutors.com", "redcedarroofing.co",
	"stonebridgeaccounting.co", "wildrosebridal.co", "ironwoodmovers.com", "maplecroftdesign.co",
	"seabrightdentistry.com", "hollowayplumbing.co", "goldenhourphoto.co", "riverbendchiro.com",
}

var clientSeeds = []struct{ name, industry, city string }{
	{"Harborline Homes", "Home building", "Boise"},
	{"Fern Hollow Dental", "Dental practice", "Asheville"},
	{"Quarry Road Fitness", "Fitness studio", "Bend"},
	{"Blue Willow Law", "Family law", "Savannah"},
	{"Saltmarsh Coffee", "Coffee roaster", "Charleston"},
	{"Northgate Realty", "Real estate", "Spokane"},
	{"Copperleaf Spa", "Day spa", "Scottsdale"},
	{"Tallow and Oak", "Furniture maker", "Portland"},
	{"Meridian Wellness", "Wellness clinic", "Tucson"},
	{"Brightwater Physical Therapy", "Physical therapy", "Madison"},
	{"Oak Haven Veterinary", "Veterinary clinic", "Fort Collins"},
	{"Cobalt Creek HVAC", "Heating and cooling", "Reno"},
	{"Juniper Lane Bakery", "Bakery", "Missoula"},
	{"Lumen Ridge Optics", "Optometry", "Ann Arbor"},
	{"Silver Pine Tutors", "Tutoring", "Raleigh"},
	{"Red Cedar Roofing", "Roofing", "Knoxville"},
	{"Stonebridge Accounting", "Accounting", "Omaha"},
	{"Wild Rose Bridal", "Bridal boutique", "Nashville"},
	{"Ironwood Movers", "Moving company", "Tulsa"},
	{"Maplecroft Design", "Interior design", "Burlington"},
	{"Seabright Dentistry", "Dental practice", "Santa Cruz"},
	{"Holloway Plumbing", "Plumbing", "Chattanooga"},
	{"Golden Hour Photo", "Photography studio", "Sacramento"},
	{"Riverbend Chiropractic", "Chiropractic", "Des Moines"},
}

var firstNames = []string{"Maya", "Owen", "Priya", "Lucas", "Hannah", "Diego", "Grace", "Elliot", "Nora", "Marcus",
	"Leah", "Theo", "Camila", "Wesley", "Ivy", "Rowan", "Sofia", "Caleb", "Jada", "Felix", "Audrey", "Isaac",
	"Mila", "Simon", "Tessa", "Julian", "Zoe", "Graham", "Elena", "Malik", "Paige"}
var lastNames = []string{"Albright", "Okafor", "Lindqvist", "Marlowe", "Castellano", "Whitfield", "Nakamura",
	"Brennan", "Delacroix", "Haverford", "Quintero", "Ashby", "Rourke", "Vasquez", "Thornbury", "Ellison",
	"Kowalczyk", "Pemberton", "Achterberg", "Moreau", "Sinclair", "Halvorsen", "Bellamy", "Ostrowski"}
var titles = []string{"Owner", "Founder", "Practice manager", "Marketing lead", "Operations manager", "General manager", "Office manager"}

// denyNames fail generation (W12 §3.7): Brody's brands, FounderOS itself as
// a client, and real companies the world must never name.
var denyNames = []string{"merydian", "exosoft", "agi academy", "the syndicate", "syndicate", "founderos", "brodyautomates",
	"glados", "miosa", "businessos", "anthropic", "openai", "google", "meta", "tesla", "apple", "amazon", "microsoft",
	"stripe", "hubspot", "salesforce", "shopify", "notion"}

// DenyWords are what the demo workspace never shows (W12 §3.13).
var DenyWords = []string{"demo", "sample", "fake", "stub", "fixture", "mock", "dummy", "placeholder", "lorem",
	"test mode", "fakes on", "not configured", "not set up", "example.com", ".invalid", ".test"}

// ---- generation ----

// Generate builds the world for seed as of asOf (any time that day, UTC).
func Generate(seed int64, asOf time.Time) (*World, error) {
	day := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 0, 0, 0, 0, time.UTC)
	g := &gen{r: rand.New(rand.NewSource(seed)), day: day}
	w := &World{Seed: seed, AsOf: day, Connections: map[string]string{}}
	g.business(w)
	g.departments(w)
	g.computers(w)
	g.agents(w)
	g.clients(w)
	g.content(w)
	g.studio(w)
	g.funnel(w)
	g.brain(w)
	g.work(w)
	g.usage(w)
	g.connections(w)
	g.backups(w)
	g.setup(w)
	g.today(w)
	if err := Check(w); err != nil {
		return nil, err
	}
	return w, nil
}

type gen struct {
	r   *rand.Rand
	day time.Time
}

func (g *gen) pick(xs []string) string { return xs[g.r.Intn(len(xs))] }
func (g *gen) between(a, b int) int    { return a + g.r.Intn(b-a+1) }

// past is a time n days before the world's today, during working hours.
func (g *gen) past(days int) time.Time {
	return g.day.AddDate(0, 0, -days).Add(time.Duration(g.between(8*60, 18*60)) * time.Minute)
}

func slugify(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	dash := false
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			dash = false
		default:
			if !dash && b.Len() > 0 {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	return strings.Trim(b.String(), "-")
}

func (g *gen) business(w *World) {
	w.Business = Business{
		Name: BusinessName, Slug: "pinecrest",
		Tagline:     "AI automation and content for service businesses",
		Description: "Pinecrest builds the automations and short-form content that keep local service businesses booked. A small team of people and agents runs lead follow-up, content production and reporting for 24 clients.",
		Website:     "https://pinecrest.studio", Domain: "pinecrest.studio", Email: "hello@pinecrest.studio",
		Phone: "(415) 555-0142", Timezone: "America/Los_Angeles", Founded: g.day.AddDate(-2, -1, 0),
		Industry: "Agency", Audience: "Owners of local service businesses with 5 to 50 staff",
		Offers: []string{"Lead follow-up automation", "Short-form content retainer", "Booking funnel build", "Monthly growth report"},
	}
}

func (g *gen) departments(w *World) {
	for i, n := range []string{"Leadership", "Sales", "Marketing", "Content", "Delivery", "Operations"} {
		w.Departments = append(w.Departments, Department{Key: slugify(n), Name: n, Slug: slugify(n), Position: i})
	}
}

func (g *gen) computers(w *World) {
	w.Computers = []Computer{
		{Key: "render-01", Name: "Render box", Kind: "cloud", Size: "large", Status: "running", Role: "studio_worker", Agent: "", CentsPerHour: 96},
		{Key: "ops-01", Name: "Ops desktop", Kind: "cloud", Size: "medium", Status: "stopped", Role: "agent", Agent: "atlas", CentsPerHour: 48},
		{Key: "scratch", Name: "Research sandbox", Kind: "sandbox", Size: "small", Status: "paused", Role: "agent", Agent: "sage", CentsPerHour: 12},
		{Key: "studio-mac", Name: "Studio Mac", Kind: "own_machine", Size: "", Status: "running", Role: "studio_worker", Agent: "", CentsPerHour: 0},
	}
}

var agentSeeds = []Agent{
	{Key: "atlas", Name: "Atlas", Role: "Chief of staff", Department: "leadership", Tier: "lead", ModelRole: "deep", Character: "orbit", Palette: "cat-8", Accessory: "headset", Computer: "ops-01",
		Charter: "Keep the week on track: plan priorities, chase blockers, and write the Monday brief.", Voice: "calm and organised"},
	{Key: "reed", Name: "Reed", Role: "Sales lead", Department: "sales", Tier: "lead", ReportsTo: "atlas", ModelRole: "agent", Character: "bolt", Palette: "cat-7", Accessory: "badge",
		Charter: "Qualify new leads within the hour and book discovery calls.", Voice: "direct and upbeat"},
	{Key: "lyra", Name: "Lyra", Role: "Follow-up specialist", Department: "sales", Tier: "member", ReportsTo: "reed", ModelRole: "cheap", Character: "pip", Palette: "cat-9", Accessory: "headset",
		Charter: "Follow up every quote and no-show until it's a yes or a clear no.", Voice: "warm and persistent"},
	{Key: "cass", Name: "Cass", Role: "Proposal writer", Department: "sales", Tier: "member", ReportsTo: "reed", ModelRole: "deep", Character: "quill", Palette: "cat-10", Accessory: "glasses",
		Charter: "Turn discovery notes into a clear proposal the same day.", Voice: "precise and friendly"},
	{Key: "mira", Name: "Mira", Role: "Marketing lead", Department: "marketing", Tier: "lead", ReportsTo: "atlas", ModelRole: "agent", Character: "fern", Palette: "cat-11", Accessory: "scarf",
		Charter: "Run the paid and organic plan, and report what's working every Friday.", Voice: "curious and numbers-first"},
	{Key: "beck", Name: "Beck", Role: "Ads analyst", Department: "marketing", Tier: "member", ReportsTo: "mira", ModelRole: "cheap", Character: "tock", Palette: "cat-8", Accessory: "cap",
		Charter: "Watch spend and cost per booking, and flag anything off by 20%.", Voice: "brief and exact"},
	{Key: "juno", Name: "Juno", Role: "Content lead", Department: "content", Tier: "lead", ReportsTo: "atlas", ModelRole: "agent", Character: "juno", Palette: "cat-7", Accessory: "glasses",
		Charter: "Own the content calendar, scripts and the breakout review.", Voice: "creative and decisive"},
	{Key: "pike", Name: "Pike", Role: "Scriptwriter", Department: "content", Tier: "member", ReportsTo: "juno", ModelRole: "deep", Character: "kit", Palette: "cat-9", Accessory: "headset",
		Charter: "Write hooks and scripts in each client's voice.", Voice: "punchy and playful"},
	{Key: "wren", Name: "Wren", Role: "Editor", Department: "content", Tier: "member", ReportsTo: "juno", ModelRole: "agent", Character: "nova", Palette: "cat-10", Accessory: "badge", Computer: "render-01",
		Charter: "Cut, caption and queue every edit for review.", Voice: "detail-minded"},
	{Key: "sage", Name: "Sage", Role: "Research analyst", Department: "content", Tier: "member", ReportsTo: "juno", ModelRole: "cheap", Character: "moss", Palette: "cat-11", Accessory: "glasses", Computer: "scratch",
		Charter: "Track creators and trends, and send three ideas each morning.", Voice: "thoughtful"},
	{Key: "orin", Name: "Orin", Role: "Delivery lead", Department: "delivery", Tier: "lead", ReportsTo: "atlas", ModelRole: "agent", Character: "ember", Palette: "cat-7", Accessory: "cap",
		Charter: "Ship every client build on time and keep handoffs clean.", Voice: "steady"},
	{Key: "tess", Name: "Tess", Role: "Automation builder", Department: "delivery", Tier: "member", ReportsTo: "orin", ModelRole: "deep", Character: "drift", Palette: "cat-8", Accessory: "scarf",
		Charter: "Build and test client automations before they go live.", Voice: "careful and clear"},
	{Key: "vale", Name: "Vale", Role: "Client success", Department: "delivery", Tier: "member", ReportsTo: "orin", ModelRole: "agent", Character: "pip", Palette: "cat-11", Accessory: "badge",
		Charter: "Send the monthly report and catch unhappy clients early.", Voice: "kind and candid"},
	{Key: "finn", Name: "Finn", Role: "Operations and finance", Department: "operations", Tier: "lead", ReportsTo: "atlas", ModelRole: "cheap", Character: "bolt", Palette: "cat-10", Accessory: "badge",
		Charter: "Invoices, renewals, spend and the books, every week.", Voice: "plain and exact"},
}

var toolsByDept = map[string][]string{
	"leadership": {"tasks_list", "tasks_create", "brain_search", "home_summary"},
	"sales":      {"brain_search", "funnel_leads", "tasks_create"},
	"marketing":  {"funnel_attribution", "usage_summary", "brain_search"},
	"content":    {"studio_ideas", "studio_edits", "lab_breakouts", "brain_search"},
	"delivery":   {"compute_list", "brain_search", "tasks_create"},
	"operations": {"usage_summary", "billing_status", "tasks_list"},
}

func (g *gen) agents(w *World) {
	for _, a := range agentSeeds {
		a.Slug = a.Key
		a.Tools = toolsByDept[a.Department]
		a.Instructions = "Work for Pinecrest's clients. Check the Brain before you answer, keep replies short, and ask before anything that sends, posts or spends."
		w.Agents = append(w.Agents, a)
	}
	w.Schedules = []Schedule{
		{Agent: "atlas", Prompt: "Write the Monday brief: last week's wins, this week's priorities and anything blocked.", Cron: "0 8 * * 1"},
		{Agent: "sage", Prompt: "Send three content ideas from this morning's creator breakouts.", Cron: "30 7 * * 1-5"},
		{Agent: "beck", Prompt: "Check yesterday's ad spend and cost per booking against the targets.", Cron: "0 9 * * 1-5"},
		{Agent: "vale", Prompt: "Draft the monthly report for each client due this week.", Cron: "0 10 * * 2"},
		{Agent: "finn", Prompt: "List unpaid invoices and renewals in the next 14 days.", Cron: "0 9 * * 5"},
		{Agent: "lyra", Prompt: "Follow up on quotes older than three days.", Cron: "0 11 * * 1-5"},
	}
}

func (g *gen) clients(w *World) {
	for i, c := range clientSeeds {
		key := slugify(c.name)
		since := g.day.AddDate(0, -g.between(1, 22), -g.between(0, 27))
		stage := "active"
		if i%11 == 7 {
			stage = "onboarding"
		} else if i%13 == 12 {
			stage = "paused"
		}
		owner := []string{"vale", "orin", "reed", "mira"}[i%4]
		w.Clients = append(w.Clients, Client{Key: key, Name: c.name, Domain: Domains[i+1], Industry: c.industry, City: c.city,
			Since: since, MonthlyCents: int64(g.between(18, 65)) * 10000, Stage: stage, Owner: owner})
	}
	n := 0
	for i, c := range w.Clients {
		k := 1
		if i < 31-len(w.Clients) {
			k = 2 // the seven oldest accounts have a second contact
		}
		for j := 0; j < k; j++ {
			first, last := firstNames[n%len(firstNames)], lastNames[(n*7+3)%len(lastNames)]
			n++
			w.Contacts = append(w.Contacts, Contact{Key: fmt.Sprintf("%s-%d", c.Key, j+1), Client: c.Key, First: first, Last: last,
				Title: titles[(i+j)%len(titles)], Email: strings.ToLower(first) + "@" + c.Domain, Phone: fmt.Sprintf("(555) 555-01%02d", n%100)})
		}
	}
}

var pillars = []string{"Behind the build", "Client win", "How it works", "Mistakes to avoid", "Tool teardown", "Before and after"}

var hooks = []string{
	"This dentist stopped losing 30 leads a month",
	"The 4-minute follow-up that books more calls",
	"We replaced a front desk script with this",
	"Why your reviews aren't turning into bookings",
	"The text message that saved a roofing company",
	"What we automate first for every new client",
	"Three numbers every service business should watch",
	"How a bakery doubled its catering orders",
	"Stop answering the same five questions by hand",
	"The missed-call text that pays for itself",
	"Your booking page is losing people here",
	"One spreadsheet we retired for good",
	"What a 9 a.m. lead and a 9 p.m. lead have in common",
	"The quote follow-up nobody sends",
	"How we film a month of content in one morning",
}

func (g *gen) content(w *World) {
	w.Accounts = []Account{
		{Platform: "instagram", Handle: "@pinecrest.studio", Label: "Pinecrest Studio"},
		{Platform: "tiktok", Handle: "@pinecreststudio", Label: "Pinecrest"},
		{Platform: "youtube", Handle: "@PinecrestStudio", Label: "Pinecrest Studio"},
	}
	base := map[string]int{"instagram": 8200, "tiktok": 5400, "youtube": 1900}
	growth := map[string]float64{"instagram": 0.018, "tiktok": 0.026, "youtube": 0.021}
	for i := range w.Accounts {
		a := &w.Accounts[i]
		for wk := 52; wk >= 0; wk-- {
			c := float64(base[a.Platform]) * math.Pow(1+growth[a.Platform], float64(52-wk))
			c *= 1 + (g.r.Float64()-0.5)*0.01
			a.Followers = append(a.Followers, FollowerPoint{At: g.day.AddDate(0, 0, -7*wk), Count: int(c)})
		}
	}
	plats := []string{"instagram", "tiktok", "youtube"}
	for i := 0; i < 90; i++ {
		days := 360 - i*4 + g.between(0, 2)
		if days < 1 {
			days = 1 + i%3
		}
		p := plats[i%3]
		hook := hooks[i%len(hooks)]
		views := int(float64(g.between(2200, 9000)) * (1 + float64(i)/60))
		breakout := i%17 == 5
		if breakout {
			views *= 6
		}
		clicks := views / g.between(55, 90)
		visits := clicks * 8 / 10
		forms := visits / g.between(9, 14)
		bookings := forms / 3
		w.Posts = append(w.Posts, Post{
			Key: fmt.Sprintf("post-%03d", i+1), Platform: p, Title: hook, Hook: hook,
			Caption: hook + ". Here's exactly how we set it up for a client, step by step.",
			At:      g.past(days), Views: views, Likes: views / g.between(18, 30), Comments: views / g.between(180, 320),
			Shares: views / g.between(120, 260), Saves: views / g.between(70, 140),
			Clicks: clicks, Visits: visits, Forms: forms, Bookings: bookings, RevenueCents: int64(bookings) * 45000,
			Link: fmt.Sprintf("pc-%03d", i+1), Breakout: breakout,
		})
	}
	sort.Slice(w.Posts, func(i, j int) bool { return w.Posts[i].At.Before(w.Posts[j].At) })
	creatorNames := []struct{ handle, name, niche, platform string }{
		{"@thelocalgrowthlab", "Dana Whitcombe", "Local marketing", "instagram"},
		{"@frontdeskfixes", "Ray Calloway", "Front desk systems", "tiktok"},
		{"@bookedsolidben", "Ben Arkwright", "Service business growth", "youtube"},
		{"@reviewsthatsell", "Lina Petrakis", "Reviews and reputation", "instagram"},
		{"@automateyourshop", "Gus Ferreira", "Small shop automation", "tiktok"},
		{"@dentalmarketingdaily", "Hope Mercer", "Dental marketing", "instagram"},
		{"@tradesmanbrand", "Cole Bannister", "Trades branding", "youtube"},
		{"@callbackqueen", "Tasha Greenleaf", "Sales follow-up", "tiktok"},
		{"@shortformsmb", "Arjun Malhotra", "Short-form for small business", "instagram"},
		{"@opsforowners", "Fiona Rasmussen", "Operations", "youtube"},
		{"@leadmagnetlab", "Quinn Abernathy", "Lead magnets", "instagram"},
		{"@salonsystems", "Bree Okonkwo", "Salon systems", "tiktok"},
	}
	for i, c := range creatorNames {
		w.Creators = append(w.Creators, Creator{Key: slugify(c.handle), Handle: c.handle, Name: c.name, Platform: c.platform, Niche: c.niche,
			Followers: g.between(40, 900)*1000 + i*137})
	}
	for i := 0; i < 30; i++ {
		st := []string{"backlog", "backlog", "planned", "filmed"}[i%4]
		idea := Idea{Key: fmt.Sprintf("idea-%02d", i+1), Title: hooks[(i*4+3)%len(hooks)] + " (" + pillars[i%len(pillars)] + ")",
			Hook: hooks[(i*4+3)%len(hooks)], Pillar: pillars[i%len(pillars)], Status: st, At: g.past(g.between(1, 40))}
		if st == "planned" {
			d := g.day.AddDate(0, 0, g.between(1, 28))
			idea.Day = &d
		}
		w.Ideas = append(w.Ideas, idea)
	}
}

func (g *gen) studio(w *World) {
	w.Styles = []Style{
		{Key: "clean-explainer", Name: "Clean explainer", Format: "short-form", Aspect: "9:16", Description: "Talking head with bold captions and one diagram per beat.", Versions: 4},
		{Key: "client-win", Name: "Client win", Format: "short-form", Aspect: "9:16", Description: "Before and after numbers on a quiet ground, ending on the client's quote.", Versions: 3},
		{Key: "screen-walkthrough", Name: "Screen walkthrough", Format: "short-form", Aspect: "9:16", Description: "Screen recording with zooms on each click and a narrated hook.", Versions: 5},
		{Key: "monthly-recap", Name: "Monthly recap", Format: "long-form", Aspect: "16:9", Description: "The month's results for a client, chaptered by channel.", Versions: 2},
		{Key: "quick-tip", Name: "Quick tip", Format: "short-form", Aspect: "9:16", Description: "One tip in 20 seconds with a hard cut on the payoff.", Versions: 3},
		{Key: "case-study", Name: "Case study", Format: "long-form", Aspect: "16:9", Description: "A client story from problem to result with screen proof.", Versions: 2},
	}
	for i := range w.Styles {
		w.Styles[i].Slug = w.Styles[i].Key
	}
	kinds := []struct{ kind, name, license string }{
		{"music", "Warm pulse", "Licensed, royalty free"}, {"music", "Morning drive", "Licensed, royalty free"},
		{"music", "Soft focus", "Licensed, royalty free"}, {"music", "Upbeat build", "Licensed, royalty free"},
		{"sfx", "Click", "Studio library"}, {"sfx", "Whoosh", "Studio library"}, {"sfx", "Pop", "Studio library"},
		{"sfx", "Swipe", "Studio library"}, {"sfx", "Riser", "Studio library"}, {"sfx", "Tick", "Studio library"},
		{"logo", "Pinecrest mark", "Owned"}, {"logo", "Pinecrest wordmark", "Owned"},
		{"overlay", "Lower third", "Owned"}, {"overlay", "Caption bar", "Owned"}, {"overlay", "Progress line", "Owned"},
	}
	for i := 0; i < 40; i++ {
		k := kinds[i%len(kinds)]
		name := k.name
		if i >= len(kinds) {
			name = fmt.Sprintf("%s %d", k.name, i/len(kinds)+1)
		}
		w.Assets = append(w.Assets, Asset{Key: fmt.Sprintf("asset-%02d", i+1), Kind: k.kind, Name: name, License: k.license})
	}
	locs := []string{"Pinecrest office", "Client site", "Desk setup", "Street", "Coffee shop"}
	for i := 0; i < 12; i++ {
		w.Shoots = append(w.Shoots, Shoot{Key: fmt.Sprintf("shoot-%02d", i+1), Title: fmt.Sprintf("%s batch %d", []string{"Hooks", "Client wins", "Walkthroughs", "Tips"}[i%4], i/4+1),
			Location: locs[i%len(locs)], At: g.past(330 - i*28), Clips: g.between(14, 40)})
	}
	// 60 edits: 45 posted (each one is a post), 15 still moving.
	posted := 0
	for i := 0; i < 60; i++ {
		e := Edit{Key: fmt.Sprintf("edit-%02d", i+1), Format: "short-form", Style: w.Styles[i%len(w.Styles)].Key,
			Shoot: w.Shoots[i%len(w.Shoots)].Key, Versions: g.between(1, 4), DurationS: g.between(24, 58)}
		if w.Styles[i%len(w.Styles)].Format == "long-form" {
			e.Format, e.DurationS = "long-form", g.between(420, 900)
		}
		if posted < 45 {
			p := &w.Posts[len(w.Posts)-90+posted*2]
			e.Name, e.State, e.At, e.Post = p.Title, "posted", p.At.Add(-26*time.Hour), p.Key
			p.Edit = e.Key
			posted++
		} else {
			left := []string{"running", "queued", "queued", "queued", "review", "review", "draft", "draft", "draft", "draft", "draft", "draft", "draft", "draft", "draft"}
			e.State = left[i-45]
			e.Name = w.Ideas[(i-45)%len(w.Ideas)].Hook
			e.Idea = w.Ideas[(i-45)%len(w.Ideas)].Key
			e.At = g.past(g.between(0, 6))
		}
		e.Notes = []string{"Tighten the first two seconds.", "Captions one line, never two.", "End on the booking number."}[:1+i%3]
		w.Edits = append(w.Edits, e)
	}
}

func (g *gen) funnel(w *World) {
	// Leads: 420 over 12 months, growing, split by channel; the organic ones
	// come from the posts' forms.
	var postLeads []string
	for _, p := range w.Posts {
		for k := 0; k < p.Forms && len(postLeads) < 200; k++ {
			postLeads = append(postLeads, p.Key)
		}
	}
	for i := 0; i < 420; i++ {
		days := 364 - (i*364)/420
		ch := []string{"organic", "ads", "crm"}[i%3]
		first, last := firstNames[(i*5)%len(firstNames)], lastNames[(i*11)%len(lastNames)]
		cl := clientSeeds[(i*7)%len(clientSeeds)]
		l := Lead{Key: fmt.Sprintf("lead-%03d", i+1), Name: first + " " + last, Company: cl.name + " (" + cl.city + ")",
			Email: strings.ToLower(first) + "." + strings.ToLower(last) + "@" + Domains[1+(i*7)%len(clientSeeds)], Channel: ch,
			Stage: []string{"new", "engaged", "booked", "won", "lost"}[i%5], At: g.past(days)}
		switch ch {
		case "organic":
			l.Source = "Instagram"
			if len(postLeads) > 0 {
				l.Video = postLeads[i%len(postLeads)]
			}
		case "ads":
			l.Source = "Paid social"
		default:
			l.Source = "Referral"
		}
		w.Leads = append(w.Leads, l)
	}
	// 38 won deals, the clients' first contracts plus expansions.
	for i := 0; i < 38; i++ {
		c := w.Clients[i%len(w.Clients)]
		won := c.Since
		title := "Retainer start"
		if i >= len(w.Clients) {
			won = c.Since.AddDate(0, g.between(1, 6), 0)
			if won.After(w.AsOf) {
				won = w.AsOf.AddDate(0, 0, -g.between(2, 40))
			}
			title = "Expansion: booking funnel"
		}
		ch := []string{"organic", "ads", "crm"}[i%3]
		d := Deal{Key: fmt.Sprintf("deal-%02d", i+1), Client: c.Key, Title: c.Name + ": " + title, Channel: ch,
			ValueCents: c.MonthlyCents * int64(g.between(3, 12)), Won: won}
		if ch == "organic" {
			d.Video = w.Posts[(i*5)%len(w.Posts)].Key
		}
		w.Deals = append(w.Deals, d)
	}
	// Revenue: the clients active each month plus the deals' one-off fees,
	// growing month by month.
	for m := 11; m >= 0; m-- {
		month := time.Date(w.AsOf.Year(), w.AsOf.Month(), 1, 0, 0, 0, 0, time.UTC).AddDate(0, -m, 0)
		end := month.AddDate(0, 1, 0)
		var org, ads, crm int64
		for _, d := range w.Deals {
			if !d.Won.Before(month) && d.Won.Before(end) {
				switch d.Channel { // the setup fee on top of the retainer
				case "organic":
					org += d.ValueCents / 12
				case "ads":
					ads += d.ValueCents / 12
				default:
					crm += d.ValueCents / 12
				}
			}
		}
		for i, c := range w.Clients {
			if c.Since.Before(end) && c.Stage != "paused" {
				switch i % 3 {
				case 0:
					org += c.MonthlyCents
				case 1:
					ads += c.MonthlyCents
				default:
					crm += c.MonthlyCents
				}
			}
		}
		w.Revenue = append(w.Revenue, MonthRevenue{Month: month, OrganicCents: org, AdsCents: ads, CRMCents: crm})
	}
}

var sopTitles = map[string][]string{
	"leadership": {"Weekly planning", "Hiring an agent", "Quarterly goals", "Pricing changes", "Client escalation"},
	"sales":      {"Lead qualification", "Discovery call script", "Proposal checklist", "Follow-up cadence", "Handling price questions", "Closing a retainer"},
	"marketing":  {"Ad account setup", "Weekly ad review", "Landing page checklist", "Monthly marketing report", "Budget changes"},
	"content":    {"Hook writing", "Filming day checklist", "Edit review", "Captions and posting", "Breakout review", "Content calendar"},
	"delivery":   {"Client onboarding", "Automation testing", "Go-live checklist", "Monthly client report", "Offboarding a client"},
	"operations": {"Invoicing", "Renewals", "Tool spend review", "Month-end close", "Contractor payments"},
}

func (g *gen) brain(w *World) {
	for _, dep := range w.Departments {
		for _, t := range sopTitles[dep.Key] {
			w.Docs = append(w.Docs, Doc{Key: "sop-" + slugify(t), Title: t, Department: dep.Name, Kind: "sop", At: g.past(g.between(20, 500)),
				Text: fmt.Sprintf("%s (%s)\n\nOwner: the %s lead.\n\n1. Check the Brain for the client's brief before you start.\n2. Do the work in the order below and note anything unusual.\n3. Ask before anything that sends, posts or spends.\n\nThe standard: done the same day, written so a new teammate could follow it.", t, dep.Name, strings.ToLower(dep.Name))})
		}
	}
	for _, o := range w.Business.Offers {
		w.Docs = append(w.Docs, Doc{Key: "offer-" + slugify(o), Title: "Offer: " + o, Department: "Sales", Kind: "offer", At: g.past(g.between(60, 400)),
			Text: o + "\n\nWho it's for: " + w.Business.Audience + ".\nWhat's included, the timeline, and the price range we quote."})
	}
	for _, c := range w.Clients {
		w.Docs = append(w.Docs, Doc{Key: "brief-" + c.Key, Title: "Client brief: " + c.Name, Department: "Delivery", Kind: "brief", Client: c.Key, At: c.Since.AddDate(0, 0, 2),
			Text: fmt.Sprintf("%s, a %s in %s. Client since %s.\n\nGoals: more booked appointments and fewer missed calls.\nVoice: friendly, local, no jargon.\nWebsite: https://%s\nAccount owner: %s.",
				c.Name, strings.ToLower(c.Industry), c.City, c.Since.Format("January 2006"), c.Domain, agentName(w, c.Owner))})
	}
	for _, d := range w.Deals {
		w.Docs = append(w.Docs, Doc{Key: "call-" + d.Key, Title: "Call notes: " + d.Title, Department: "Sales", Kind: "call", Client: d.Client, At: d.Won.AddDate(0, 0, -3),
			Text: "Discovery call. They want to stop losing leads after hours and get a steady flow of short videos. Agreed next step: proposal within 24 hours."})
	}
	for wk := 0; len(w.Docs) < 140; wk++ {
		at := g.day.AddDate(0, 0, -7*wk-((int(g.day.Weekday())+6)%7))
		w.Docs = append(w.Docs, Doc{Key: fmt.Sprintf("meeting-%02d", wk+1), Title: "Weekly meeting: " + at.Format("Jan 2"), Department: "Leadership", Kind: "meeting", At: at.Add(9 * time.Hour),
			Text: "Wins, numbers, blockers and the plan for the week. Revenue and bookings reviewed; content queue and client reports on track."})
	}
	domains := []string{"Sales", "Marketing", "Content", "Delivery", "Operations", "Leadership", "Research", "Reporting"}
	names := []string{"Qualify a lead", "Write a follow-up", "Draft a proposal", "Book a call", "Review ad spend", "Write a landing page",
		"Write a hook", "Script a short", "Review an edit", "Plan the calendar", "Onboard a client", "Test an automation",
		"Write the client report", "Send an invoice", "Chase a renewal", "Close the month", "Plan the week", "Write the Monday brief",
		"Track a creator", "Find a breakout", "Summarise a call", "Answer a pricing question", "Check cost per booking", "Set up tracking links",
		"Caption a video", "Pick music", "Brief an editor", "Write an SOP", "Spot an unhappy client", "Handle a refund",
		"Write a case study", "Plan a filming day", "Audit a booking page", "Set a budget", "Forecast revenue", "Review the funnel"}
	for i, n := range names {
		dom := domains[i%len(domains)]
		var owners []string
		for _, a := range w.Agents {
			if strings.EqualFold(a.Department, slugify(dom)) || (dom == "Research" && a.Key == "sage") || (dom == "Reporting" && (a.Key == "vale" || a.Key == "mira")) {
				owners = append(owners, a.Key)
			}
		}
		w.Skills = append(w.Skills, Skill{Slug: slugify(n), Name: n, Domain: dom, Group: dom, Description: n + " the way Pinecrest does it.",
			Body: "# " + n + "\n\nWhen to use it, the steps, and what good looks like.\n", Agents: owners})
	}
	for i := range w.Agents {
		for _, s := range w.Skills {
			for _, o := range s.Agents {
				if o == w.Agents[i].Key && len(w.Agents[i].Skills) < 4 {
					w.Agents[i].Skills = append(w.Agents[i].Skills, s.Slug)
				}
			}
		}
	}
}

func agentName(w *World, key string) string {
	for _, a := range w.Agents {
		if a.Key == key {
			return a.Name
		}
	}
	return key
}

var runTitles = map[string][]string{
	"atlas": {"Monday brief", "Priorities check", "Blocker sweep"},
	"reed":  {"Qualify new leads", "Book discovery calls"},
	"lyra":  {"Quote follow-ups", "No-show follow-ups"},
	"cass":  {"Proposal draft", "Proposal revision"},
	"mira":  {"Friday marketing report", "Channel review"},
	"beck":  {"Daily spend check", "Cost per booking check"},
	"juno":  {"Calendar plan", "Breakout review"},
	"pike":  {"Hook batch", "Script draft"},
	"wren":  {"Caption pass", "Edit queue check"},
	"sage":  {"Morning ideas", "Creator scan"},
	"orin":  {"Build status", "Handoff check"},
	"tess":  {"Automation test", "Go-live check"},
	"vale":  {"Client report draft", "Health check"},
	"finn":  {"Invoice run", "Renewals list"},
}

var modelFor = map[string]string{"deep": "claude-opus-5-5", "agent": "claude-sonnet-5-5", "router": "claude-haiku-5-5", "cheap": "claude-haiku-5-5"}

// ModelFor is the model an agent's model role uses.
func ModelFor(role string) string { return modelFor[role] }

func (g *gen) work(w *World) {
	// About 2,500 runs over 12 months, more as the business grew: the rate
	// rises evenly from none a year ago to about 14 a day now, so today and
	// this week have work in them.
	for i := 0; i < 2500; i++ {
		a := w.Agents[g.r.Intn(len(w.Agents))]
		days := int(364 * (1 - math.Sqrt(float64(i)/2500)))
		t := runTitles[a.Key][g.r.Intn(len(runTitles[a.Key]))]
		in, out := int64(g.between(2500, 18000)), int64(g.between(400, 2600))
		model := ModelFor(a.ModelRole)
		run := Run{Agent: a.Key, Title: t, Status: "ok", Started: g.past(days), Duration: time.Duration(g.between(20, 240)) * time.Second,
			TokensIn: in, TokensOut: out, Model: model, CostCents: costCents(model, in, out)}
		if i%41 == 13 {
			run.Status = "failed"
		}
		run.Steps = []RunStep{
			{Kind: "tool", Tool: a.Tools[0], Summary: "Read the latest " + strings.ToLower(t) + " inputs"},
			{Kind: "tool", Tool: "brain_search", Summary: "Checked the Brain for the client's brief"},
			{Kind: "text", Summary: "Wrote the " + strings.ToLower(t)},
		}
		w.Runs = append(w.Runs, run)
	}
	sort.Slice(w.Runs, func(i, j int) bool { return w.Runs[i].Started.Before(w.Runs[j].Started) })
	// 60 deliverables, the last 3 waiting for review.
	n := 0
	for i := len(w.Runs) - 1; i >= 0 && n < 60; i -= 37 {
		r := &w.Runs[i]
		if r.Status != "ok" {
			continue
		}
		r.Deliverable = r.Title + " for " + w.Clients[n%len(w.Clients)].Name
		r.Pending = n < 3
		n++
	}
	// 40 tasks.
	taskTitles := []string{"Send the onboarding pack", "Fix the booking form redirect", "Draft the March report", "Film the hook batch",
		"Review the new ad set", "Update the follow-up script", "Approve the caption pass", "Renew the scheduling tool",
		"Write the case study draft", "Test the missed-call text", "Move the Thursday call", "Chase the unpaid invoice"}
	for i := 0; i < 40; i++ {
		a := w.Agents[(i*3)%len(w.Agents)]
		st := []string{"done", "done", "done", "open", "running", "done", "open", "done"}[i%8]
		t := Task{Key: fmt.Sprintf("task-%02d", i+1), Agent: a.Key, Title: taskTitles[i%len(taskTitles)], State: st,
			Created: g.past(g.between(0, 60)), Client: w.Clients[i%len(w.Clients)].Key}
		if st == "open" {
			d := g.day.AddDate(0, 0, g.between(1, 9))
			t.Due = &d
		}
		w.Tasks = append(w.Tasks, t)
	}
	w.Tasks[5].State = "blocked"
	w.Tasks[5].Title = "Connect the client's calendar for go-live"
	// The team thread and 8 direct threads.
	team := Thread{Key: "team", Team: true, Title: "Team"}
	for i := 0; i < 12; i++ {
		a := w.Agents[(i*5)%len(w.Agents)]
		at := g.day.Add(-time.Duration(48-i*4) * time.Hour)
		team.Messages = append(team.Messages,
			Message{Role: "user", Text: []string{"Morning team, what's on fire today?", "Where are we on the Fern Hollow report?", "Can someone check yesterday's ad spend?", "Great work on the bakery video."}[i%4], At: at},
			Message{Role: "assistant", Agent: a.Key, Text: []string{"Nothing on fire. Two proposals go out before noon and the render queue is clear.",
				"Draft is done and waiting in review. I'll send it once you approve.", "Spend was 6% under plan and cost per booking held at $41.",
				"Thanks. It's at 48,000 views and three bookings so far."}[i%4], At: at.Add(2 * time.Minute)})
	}
	w.Threads = append(w.Threads, team)
	for i, k := range []string{"atlas", "reed", "mira", "juno", "wren", "orin", "vale", "finn"} {
		th := Thread{Key: "dm-" + k, Agent: k, Title: agentName(w, k)}
		at := g.day.Add(-time.Duration(30+i*6) * time.Hour)
		th.Messages = []Message{
			{Role: "user", Text: "What should I look at first today?", At: at},
			{Role: "assistant", Agent: k, Text: "Start with the three approvals waiting in Home. After that, the " + strings.ToLower(runTitles[k][0]) + " is ready for a look.", At: at.Add(time.Minute)},
		}
		w.Threads = append(w.Threads, th)
	}
}

// costCents prices a call at list prices per million tokens.
func costCents(model string, in, out int64) float64 {
	p := map[string][2]float64{"claude-opus-5-5": {1500, 7500}, "claude-sonnet-5-5": {300, 1500}, "claude-haiku-5-5": {80, 400}}[model]
	return math.Round((float64(in)*p[0]+float64(out)*p[1])/1e6*100) / 100
}

func (g *gen) usage(w *World) {
	for _, r := range w.Runs {
		w.Ledger = append(w.Ledger, LedgerEvent{At: r.Started.Add(r.Duration), Kind: "llm", Agent: r.Agent, Model: r.Model,
			TokensIn: r.TokensIn, TokensOut: r.TokensOut, Quantity: float64(r.TokensIn + r.TokensOut), Unit: "token", CostCents: r.CostCents, Module: "agents"})
	}
	for d := 364; d >= 0; d-- {
		for _, c := range w.Computers {
			if c.Kind == "own_machine" || (c.Status != "running" && d%3 != 0) {
				continue
			}
			hrs := float64(g.between(2, 9))
			at := g.past(d)
			w.Sessions = append(w.Sessions, ComputeSession{Computer: c.Key, Started: at, Duration: time.Duration(hrs * float64(time.Hour)), Credits: hrs * float64(c.CentsPerHour) / 100})
			w.Ledger = append(w.Ledger, LedgerEvent{At: at.Add(time.Duration(hrs * float64(time.Hour))), Kind: "compute", Computer: c.Key, Agent: c.Agent,
				Quantity: hrs, Unit: "hour", CostCents: hrs * float64(c.CentsPerHour), Module: "compute"})
		}
	}
	sort.Slice(w.Ledger, func(i, j int) bool { return w.Ledger[i].At.Before(w.Ledger[j].At) })
	w.Budgets = []Budget{
		{Scope: "workspace", LimitCents: 120000, Period: "month"},
		{Scope: "agent", Agent: "atlas", LimitCents: 25000, Period: "month"},
		{Scope: "agent", Agent: "pike", LimitCents: 18000, Period: "month"},
	}
	w.Plan = Plan{Name: "growth", Status: "active"}
	for m := 11; m >= 0; m-- {
		at := time.Date(w.AsOf.Year(), w.AsOf.Month(), 3, 15, 0, 0, 0, time.UTC).AddDate(0, -m, 0)
		if at.After(w.AsOf) {
			continue
		}
		w.Plan.Invoices = append(w.Plan.Invoices, Invoice{Number: fmt.Sprintf("PC-%d%02d-0%d", at.Year(), int(at.Month()), 1+m%3), AmountCents: 19900, At: at})
	}
}

func (g *gen) connections(w *World) {
	w.Connections = map[string]string{
		"gmail":           "hello@pinecrest.studio",
		"google_drive":    "Pinecrest shared drive",
		"google_calendar": "Pinecrest team calendar",
		"slack":           "pinecrest.slack.com",
		"attio":           "Pinecrest CRM",
		"trakyo":          "pinecrest.studio links",
		"zernio":          "3 accounts: Instagram, TikTok, YouTube",
		"apify":           "Pinecrest research",
		"stripe":          "Pinecrest Studio LLC",
		"llm":             "Claude (Opus, Sonnet, Haiku)",
		"anthropic":       "Claude (Opus, Sonnet, Haiku)",
		"oe":              "Pinecrest Brain",
		"optimalengine":   "Pinecrest Brain",
		"miosa":           "4 computers",
		"contentlab":      "12 creators tracked",
		"cintel":          "12 creators tracked",
		"glassjaw":        "Studio Mac and Render box",
		"worker":          "Studio Mac and Render box",
		"drive":           "Pinecrest shared drive",
		"notion":          "Pinecrest wiki",
		"_default":        "Pinecrest",
	}
}

// backups: running since the business's first month, set up with its
// services. No draw from the generator, so nothing else in the world moves.
func (g *gen) backups(w *World) {
	w.Backups = Backups{Running: true, Since: w.Business.Founded.AddDate(0, 0, 21).Add(10 * time.Hour)}
}

// setup: the encryption key went into the owner's password manager on day
// one, and the OAuth apps for the providers it signs in with (Google and
// Slack, the world's connections) were made with its services. No draw.
func (g *gen) setup(w *World) {
	w.Recovery = Recovery{KeyStored: true, Since: w.Business.Founded.AddDate(0, 0, 1).Add(16 * time.Hour)}
	w.OAuthApps = OAuthApps{Providers: []string{"google", "slack"}, Since: w.Business.Founded.AddDate(0, 0, 14).Add(11 * time.Hour)}
}

func (g *gen) today(w *World) {
	w.Today = Today{
		Approvals: []Approval{
			{Kind: "render", Agent: "wren", Title: "Render: " + w.Edits[47].Name, Detail: "Version 2 at 1080p on the Render box.", EstimateCents: 140},
			{Kind: "send", Agent: "vale", Title: "Send the monthly report to Fern Hollow Dental", Detail: "Email with the PDF report and three highlights.", EstimateCents: 0},
			{Kind: "computer", Agent: "atlas", Title: "Start the Ops desktop", Detail: "Medium cloud computer for about 2 hours.", EstimateCents: 96},
		},
		BlockedTask: w.Tasks[5].Key,
		Notifications: []Notification{
			{Title: "Breakout: " + w.Posts[len(w.Posts)-7].Title, Body: "Six times the usual views in 24 hours.", At: w.AsOf.Add(-5 * time.Hour)},
			{Title: "New booking from Instagram", Body: "A discovery call was booked from this week's video.", At: w.AsOf.Add(-9 * time.Hour)},
			{Title: "Render finished", Body: w.Edits[46].Name + " is ready for review.", At: w.AsOf.Add(-20 * time.Hour)},
		},
	}
}

// ---- checks ----

// Strings is every visible string in the world, for the deny checks.
func (w *World) Strings() []string {
	var out []string
	add := func(s ...string) { out = append(out, s...) }
	b := w.Business
	add(b.Name, b.Tagline, b.Description, b.Website, b.Email, b.Industry, b.Audience)
	add(b.Offers...)
	for _, d := range w.Departments {
		add(d.Name)
	}
	for _, a := range w.Agents {
		add(a.Name, a.Role, a.Charter, a.Instructions, a.Voice)
	}
	for _, s := range w.Schedules {
		add(s.Prompt)
	}
	for _, t := range w.Tasks {
		add(t.Title)
	}
	for _, th := range w.Threads {
		add(th.Title)
		for _, m := range th.Messages {
			add(m.Text)
		}
	}
	for _, c := range w.Clients {
		add(c.Name, c.Domain, c.Industry, c.City)
	}
	for _, c := range w.Contacts {
		add(c.First, c.Last, c.Title, c.Email, c.Phone)
	}
	for _, l := range w.Leads {
		add(l.Name, l.Company, l.Email, l.Source)
	}
	for _, d := range w.Deals {
		add(d.Title)
	}
	for _, a := range w.Accounts {
		add(a.Handle, a.Label)
	}
	for _, p := range w.Posts {
		add(p.Title, p.Caption, p.Hook)
	}
	for _, c := range w.Creators {
		add(c.Handle, c.Name, c.Niche)
	}
	for _, i := range w.Ideas {
		add(i.Title, i.Hook, i.Pillar)
	}
	for _, s := range w.Styles {
		add(s.Name, s.Description)
	}
	for _, a := range w.Assets {
		add(a.Name, a.License)
	}
	for _, s := range w.Shoots {
		add(s.Title, s.Location)
	}
	for _, e := range w.Edits {
		add(e.Name)
		add(e.Notes...)
	}
	for _, c := range w.Computers {
		add(c.Name)
	}
	for _, d := range w.Docs {
		add(d.Title, d.Text)
	}
	for _, s := range w.Skills {
		add(s.Name, s.Description, s.Body)
	}
	for _, v := range w.Connections {
		add(v)
	}
	for _, a := range w.Today.Approvals {
		add(a.Title, a.Detail)
	}
	for _, n := range w.Today.Notifications {
		add(n.Title, n.Body)
	}
	return out
}

// Check fails on a deny-listed brand, a deny word, a phone number outside
// the fiction range, or a domain not in Domains.
func Check(w *World) error {
	for _, s := range w.Strings() {
		low := strings.ToLower(s)
		for _, d := range DenyWords {
			if containsWord(low, d) {
				return fmt.Errorf("world: %q contains %q, which the workspace never shows", s, d)
			}
		}
		for _, d := range denyNames {
			if containsWord(low, d) {
				return fmt.Errorf("world: %q names %q, a real brand or company", s, d)
			}
		}
	}
	allowed := map[string]bool{}
	for _, d := range Domains {
		allowed[d] = true
	}
	for _, c := range w.Contacts {
		if !strings.HasPrefix(strings.TrimPrefix(c.Phone, "(555) "), "555-01") {
			return fmt.Errorf("world: phone %q is outside 555-0100 to 555-0199", c.Phone)
		}
		if at := strings.LastIndex(c.Email, "@"); at < 0 || !allowed[c.Email[at+1:]] {
			return fmt.Errorf("world: email %q is not on a listed fictional domain", c.Email)
		}
	}
	if !strings.HasPrefix(strings.TrimPrefix(w.Business.Phone, "(415) "), "555-01") {
		return fmt.Errorf("world: business phone %q is outside the fiction range", w.Business.Phone)
	}
	for _, c := range w.Clients {
		if !allowed[c.Domain] {
			return fmt.Errorf("world: client domain %q is not listed", c.Domain)
		}
	}
	return nil
}

// containsWord matches d in s at word edges (so "fake" matches "fake desk"
// but "demo" doesn't match "pandemonium"); phrases and dotted tails match
// as substrings.
func containsWord(s, d string) bool {
	if strings.ContainsAny(d, " .") {
		return strings.Contains(s, d)
	}
	for i := 0; ; {
		j := strings.Index(s[i:], d)
		if j < 0 {
			return false
		}
		j += i
		before := j == 0 || !isAlnum(s[j-1])
		after := j+len(d) >= len(s) || !isAlnum(s[j+len(d)])
		if before && after {
			return true
		}
		i = j + 1
	}
}

func isAlnum(b byte) bool { return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' }

// ContainsDenyWord reports the first deny word in s, for other checks.
func ContainsDenyWord(s string) (string, bool) {
	low := strings.ToLower(s)
	for _, d := range DenyWords {
		if containsWord(low, d) {
			return d, true
		}
	}
	return "", false
}

// ExternalLinks is every URL or domain the world can put on screen.
func (w *World) ExternalLinks() []string {
	out := []string{w.Business.Website, w.Business.Email}
	for _, c := range w.Clients {
		out = append(out, "https://"+c.Domain)
	}
	for _, c := range w.Contacts {
		out = append(out, c.Email)
	}
	for _, l := range w.Leads {
		out = append(out, l.Email)
	}
	return out
}

// Agent returns the agent with key.
func (w *World) Agent(key string) (Agent, bool) {
	for _, a := range w.Agents {
		if a.Key == key {
			return a, true
		}
	}
	return Agent{}, false
}

// PostByKey returns the post with key.
func (w *World) PostByKey(key string) (Post, bool) {
	for _, p := range w.Posts {
		if p.Key == key {
			return p, true
		}
	}
	return Post{}, false
}

// RevenueBetween sums revenue for months starting in [from, to).
func (w *World) RevenueBetween(from, to time.Time) int64 {
	var n int64
	for _, m := range w.Revenue {
		if !m.Month.Before(from) && m.Month.Before(to) {
			n += m.Total()
		}
	}
	return n
}

// AgentKeys lists the agents' keys (their slugs).
func (w *World) AgentKeys() []string {
	out := make([]string, len(w.Agents))
	for i, a := range w.Agents {
		out[i] = a.Key
	}
	return out
}
