package connections

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// Categories are GladOS's 11 plus Core, in board order (§4.3).
var Categories = []string{
	"Core", "Communication", "Productivity", "CRM & Sales", "Developer", "Scheduling",
	"Finance", "Marketing", "Storage", "Knowledge", "AI & Automation", "Creative",
}

// The catalogue: 10 OAuth, 11 service and 48 catalogue-only entries (§4.3).
// This is the one source; catalog-gen writes web/src/api/catalog.gen.ts
// from it. Endpoints outside research/05 come from vendor docs and are
// pinned by the fixtures in testdata/checks.
var catalogue = []Entry{
	// ---- Core ----
	{Slug: "optimalengine", Name: "OptimalEngine", Tagline: "Memory, search and the knowledge graph", Category: "Core",
		Kind: KindService, Scope: ScopeInstall, Fake: "oe", Aliases: []string{"oe"}, Bringup: BringupRequired, Docs: "connections-optimalengine",
		Fields: []Field{
			{Name: "OPTIMAL_ENGINE_URL", Label: "Engine URL", Required: true, Pattern: `^https?://`},
			{Name: "OPTIMAL_BOOTSTRAP_KEY", Label: "Bootstrap key", Secret: true, Required: true},
			{Name: "workspace_key", Label: "Workspace key", Secret: true, Managed: true},
		},
		Check: "GET /api/health with the workspace's scoped key",
		Loss:  "Brain search, memory and the knowledge tree stop working."},
	{Slug: "miosa", Name: "Cloud computers", Tagline: "Computers and sandboxes agents run on", Category: "Core",
		Kind: KindService, Scope: ScopeInstall, Fake: "miosa", Bringup: BringupOptional, Docs: "connections-cloud-computers",
		Fields: []Field{
			{Name: "FOS_MIOSA_API_KEY", Label: "API key", Secret: true, Required: true},
			{Name: "MIOSA_BASE_URL", Label: "Base URL", Pattern: `^https?://`},
		},
		Check: "the credits balance call",
		Loss:  "Cloud computers stop starting and running work."},
	{Slug: "contentlab", Name: "Content Lab engine", Tagline: "Scrapes, analysis and the content radar", Category: "Core",
		Kind: KindService, Scope: ScopeInstall, Fake: "cintel", Aliases: []string{"cintel"}, Docs: "connections-content-lab",
		Fields: []Field{
			{Name: "CINTEL_URL", Label: "Service URL", Required: true, Pattern: `^https?://`},
			{Name: "CINTEL_INTERNAL_KEY", Label: "Internal key", Secret: true, Required: true},
		},
		Capabilities: []Capability{{ID: "apify", Label: "Apify"}, {ID: "gemini", Label: "Gemini"}},
		Check:        "GET /api/v1/health, then /api/v1/health/details with the internal key",
		Loss:         "Content Lab stops scraping and analysing posts."},
	{Slug: "llm", Name: "Model provider", Tagline: "The models agents, chat and Studio think with", Category: "Core",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Fake: "llm", Popular: true, Bringup: BringupRequired,
		Aliases: []string{"anthropic", "openai_compat"}, Docs: "connections-model-provider",
		Fields: []Field{
			{Name: "ANTHROPIC_API_KEY", Label: "Anthropic API key", Secret: true, Pattern: `^\S+$`},
			{Name: "LLM_GATEWAY_URL", Label: "Gateway URL", Pattern: `^https?://`},
			{Name: "LLM_GATEWAY_KEY", Label: "Gateway key", Secret: true},
		},
		Groups: [][]string{{"ANTHROPIC_API_KEY"}, {"LLM_GATEWAY_URL", "LLM_GATEWAY_KEY"}},
		Check:  "Anthropic GET /v1/models, or the gateway's GET /models (no tokens spent)",
		Loss:   "Agents, chat and Studio stop answering."},

	// ---- Service tools ----
	{Slug: "zernio", Name: "Zernio", Tagline: "Cross-platform posting", Category: "Marketing",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Fake: "zernio", Bringup: BringupOptional, Docs: "connections-zernio",
		Fields: []Field{{Name: "ZERNIO_API_KEY", Label: "API key", Secret: true, Required: true}},
		Loss:   "Studio stops posting through Zernio."},
	{Slug: "apify", Name: "Apify", Tagline: "Scrape posts and creators", Category: "Marketing",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Fake: "apify", Docs: "connections-apify",
		Fields: []Field{{Name: "APIFY_TOKEN", Label: "API token", Secret: true, Required: true}},
		Check:  "GET https://api.apify.com/v2/users/me",
		Loss:   "Scrapes that use this workspace's Apify account stop."},
	{Slug: "trakyo", Name: "Trakyo", Tagline: "Organic attribution", Category: "Marketing",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Docs: "connections-trakyo",
		Fields: []Field{
			{Name: "TRAKYO_API_KEY", Label: "API key", Secret: true, Required: true},
			{Name: "TRAKYO_ACCOUNT_ID", Label: "Account id"},
		},
		Loss: "Funnel stops reading attribution from Trakyo."},
	{Slug: "attio", Name: "Attio", Tagline: "CRM built on data", Category: "CRM & Sales",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Docs: "connections-attio",
		Fields: []Field{{Name: "ATTIO_API_KEY", Label: "API key", Secret: true, Required: true}},
		Check:  "GET https://api.attio.com/v2/self",
		Loss:   "Funnel stops reading and writing Attio records."},
	{Slug: "gohighlevel", Name: "GoHighLevel", Tagline: "Pipeline and contacts", Category: "CRM & Sales",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Aliases: []string{"ghl"}, Docs: "connections-gohighlevel",
		Fields: []Field{
			{Name: "GHL_API_KEY", Label: "API key", Secret: true, Required: true},
			{Name: "GHL_LOCATION_ID", Label: "Location id", Required: true},
		},
		Check: "GET /locations/{GHL_LOCATION_ID}",
		Loss:  "Funnel stops reading the GoHighLevel pipeline."},
	{Slug: "stripe", Name: "Stripe", Tagline: "Payments and invoices", Category: "Finance",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Fake: "stripe", Popular: true, Bringup: BringupOptional,
		Aliases: []string{"payments"}, Docs: "connections-stripe",
		Fields: []Field{
			{Name: "STRIPE_SECRET_KEY", Label: "Secret key", Secret: true, Required: true, Pattern: `^(sk|rk)_(live|test)_`},
			{Name: "STRIPE_WEBHOOK_SECRET", Label: "Webhook signing secret", Secret: true, NotChecked: true, Pattern: `^whsec_`},
		},
		Check: "GET https://api.stripe.com/v1/balance",
		Loss:  "Billing and revenue numbers stop updating."},
	{Slug: "manychat", Name: "ManyChat", Tagline: "Instagram DM automation", Category: "Communication",
		Kind: KindService, Scope: ScopeWorkspaceOrInstall, Docs: "connections-manychat",
		Fields: []Field{{Name: "MANYCHAT_API_KEY", Label: "API key", Secret: true, Required: true}},
		Check:  "GET https://api.manychat.com/fb/page/getInfo",
		Loss:   "Funnel stops reading ManyChat subscribers."},

	// ---- OAuth (per user, over the 9 registered upstream providers) ----
	{Slug: "gmail", Name: "Gmail", Tagline: "Send and read email", Category: "Communication",
		Kind: KindOAuth, Provider: "google", Scope: ScopeUser, Popular: true, Bringup: BringupOptional,
		Aliases: []string{"email"}, OAuthApp: "GOOGLE_CLIENT_ID", Docs: "connections-google",
		Capabilities: []Capability{
			{ID: "read", Label: "Read", Scope: "gmail.readonly|gmail.modify|mail.google.com"},
			{ID: "send", Label: "Send", Scope: "gmail.send|gmail.compose|gmail.modify|mail.google.com"},
		},
		Check: "Gmail users/me/profile",
		Loss:  "Gmail and Google Calendar disconnect for you, and agents stop reading your email."},
	{Slug: "googlecalendar", Name: "Google Calendar", Tagline: "Events and availability", Category: "Scheduling",
		Kind: KindOAuth, Provider: "google", Scope: ScopeUser, Popular: true, Aliases: []string{"calendar"},
		OAuthApp: "GOOGLE_CLIENT_ID", Docs: "connections-google",
		Capabilities: []Capability{{ID: "events", Label: "Events", Scope: "calendar"}},
		Check:        "Calendar users/me/calendarList?maxResults=1",
		Loss:         "Google Calendar and Gmail disconnect for you."},
	{Slug: "microsoft", Name: "Outlook", Tagline: "Mail and calendar", Category: "Communication",
		Kind: KindOAuth, Provider: "microsoft", Scope: ScopeUser, Aliases: []string{"outlook"}, OAuthApp: "MICROSOFT_CLIENT_ID",
		Docs:         "connections-microsoft",
		Capabilities: []Capability{{ID: "mail", Label: "Mail", Scope: "Mail."}, {ID: "calendar", Label: "Calendar", Scope: "Calendars."}},
		Check:        "Graph /v1.0/me",
		Loss:         "Outlook mail and calendar disconnect for you."},
	{Slug: "slack", Name: "Slack", Tagline: "Channels and DMs", Category: "Communication",
		Kind: KindOAuth, Provider: "slack", Scope: ScopeUser, Popular: true, OAuthApp: "SLACK_CLIENT_ID", Docs: "connections-slack",
		Check: "auth.test", Loss: "Slack disconnects for you."},
	{Slug: "notion", Name: "Notion", Tagline: "Docs and databases", Category: "Productivity",
		Kind: KindOAuth, Provider: "notion", Scope: ScopeUser, Popular: true, OAuthApp: "NOTION_CLIENT_ID", Docs: "connections-notion",
		Check: "/v1/users/me", Loss: "Notion disconnects for you."},
	{Slug: "linear", Name: "Linear", Tagline: "Issues and projects", Category: "Developer",
		Kind: KindOAuth, Provider: "linear", Scope: ScopeUser, OAuthApp: "LINEAR_CLIENT_ID", Docs: "connections-linear",
		Check: "GraphQL viewer { id }", Loss: "Linear disconnects for you."},
	{Slug: "hubspot", Name: "HubSpot", Tagline: "Contacts and deals", Category: "CRM & Sales",
		Kind: KindOAuth, Provider: "hubspot", Scope: ScopeUser, Popular: true, OAuthApp: "HUBSPOT_CLIENT_ID", Docs: "connections-hubspot",
		Check: "/account-info/v3/details", Loss: "HubSpot disconnects for you."},
	{Slug: "fathom", Name: "Fathom", Tagline: "Website analytics", Category: "Marketing",
		Kind: KindOAuth, Provider: "fathom", Scope: ScopeUser, Docs: "connections-fathom",
		Loss: "Fathom disconnects for you."},
	{Slug: "clickup", Name: "ClickUp", Tagline: "Docs, tasks and goals", Category: "Productivity",
		Kind: KindOAuth, Provider: "clickup", Scope: ScopeUser, OAuthApp: "CLICKUP_CLIENT_ID", Docs: "connections-clickup",
		Check: "/api/v2/user", Loss: "ClickUp disconnects for you."},
	{Slug: "airtable", Name: "Airtable", Tagline: "Bases and records", Category: "Productivity",
		Kind: KindOAuth, Provider: "airtable", Scope: ScopeUser, Popular: true, OAuthApp: "AIRTABLE_CLIENT_ID", Docs: "connections-airtable",
		Check: "/v0/meta/whoami", Loss: "Airtable disconnects for you."},

	// ---- Catalogue-only: listed, nothing to connect ----
	cat("whatsapp", "WhatsApp", "Messages and broadcasts", "Communication", false),
	cat("discord", "Discord", "Servers and channels", "Communication", false),
	cat("telegram", "Telegram", "Chats and bots", "Communication", false),
	cat("zoom", "Zoom", "Meetings and recordings", "Communication", true),
	cat("plaud", "Plaud", "Recorded meeting notes", "Communication", false),
	cat("googlesheets", "Google Sheets", "Read and write spreadsheets", "Productivity", false),
	cat("googledocs", "Google Docs", "Create and edit documents", "Productivity", false),
	cat("trello", "Trello", "Boards and cards", "Productivity", false),
	cat("coda", "Coda", "Docs that act like apps", "Productivity", false),
	cat("salesforce", "Salesforce", "Accounts and pipeline", "CRM & Sales", false),
	cat("zendesk", "Zendesk", "Tickets and support", "CRM & Sales", false),
	cat("intercom", "Intercom", "Chat and lifecycle", "CRM & Sales", false),
	cat("github", "GitHub", "Repos, issues and pull requests", "Developer", true),
	cat("jira", "Jira", "Boards and tickets", "Developer", false),
	cat("vercel", "Vercel", "Deploys and logs", "Developer", false),
	cat("sentry", "Sentry", "Errors and traces", "Developer", false),
	cat("gitlab", "GitLab", "Repos and pipelines", "Developer", false),
	cat("calendly", "Calendly", "Booking links", "Scheduling", false),
	cat("caldotcom", "Cal.com", "Open scheduling", "Scheduling", false),
	cat("googlemeet", "Google Meet", "Video calls", "Scheduling", false),
	cat("quickbooks", "QuickBooks", "Bookkeeping and P&L", "Finance", false),
	cat("xero", "Xero", "Accounting and bills", "Finance", false),
	cat("paypal", "PayPal", "Payments and payouts", "Finance", false),
	cat("wise", "Wise", "Multi-currency balances", "Finance", false),
	cat("plaid", "Plaid", "Bank connections", "Finance", false),
	cat("mailchimp", "Mailchimp", "Email campaigns", "Marketing", false),
	cat("googleanalytics", "Google Analytics", "Traffic and conversions", "Marketing", false),
	cat("meta", "Meta Ads", "Campaigns and audiences", "Marketing", false),
	cat("beehiiv", "beehiiv", "Newsletter and subscribers", "Marketing", false),
	cat("buffer", "Buffer", "Schedule social posts", "Marketing", false),
	cat("hootsuite", "Hootsuite", "Social management", "Marketing", false),
	cat("webinarjam", "WebinarJam", "Webinar registrants", "Marketing", false),
	cat("vidalytics", "Vidalytics", "Video hosting and analytics", "Marketing", false),
	cat("googledrive", "Google Drive", "Files and folders", "Storage", false),
	cat("dropbox", "Dropbox", "Sync and share", "Storage", false),
	cat("box", "Box", "Content cloud", "Storage", false),
	cat("onedrive", "OneDrive", "Microsoft files", "Storage", false),
	cat("obsidian", "Obsidian", "Markdown vault", "Knowledge", false),
	cat("openai", "OpenAI", "GPT models and embeddings", "AI & Automation", false),
	cat("zapier", "Zapier", "Automate anything", "AI & Automation", false),
	cat("make", "Make", "Visual workflows", "AI & Automation", false),
	cat("n8n", "n8n", "Self-hosted automation", "AI & Automation", false),
	cat("figma", "Figma", "Design and prototypes", "Creative", true),
	cat("canva", "Canva", "Templates and graphics", "Creative", false),
	cat("miro", "Miro", "Whiteboards and maps", "Creative", false),
	cat("loom", "Loom", "Screen recordings", "Creative", false),
	cat("typeform", "Typeform", "Forms and surveys", "Creative", false),
	cat("arcads", "Arcads", "Video ads", "Creative", false),
}

func cat(slug, name, tagline, category string, popular bool) Entry {
	return Entry{Slug: slug, Name: name, Tagline: tagline, Category: category, Kind: KindCatalogue, Scope: ScopeNone, Popular: popular}
}

var (
	bySlug  = map[string]*Entry{}
	aliases = map[string]string{}
)

var slugPattern = regexp.MustCompile(`^[a-z][a-z0-9]{1,31}$`)

func init() {
	for i := range catalogue {
		e := &catalogue[i]
		if !slugPattern.MatchString(e.Slug) {
			panic(fmt.Sprintf("connections: bad slug %q", e.Slug))
		}
		if _, dup := bySlug[e.Slug]; dup {
			panic("connections: duplicate slug " + e.Slug)
		}
		bySlug[e.Slug] = e
	}
	for i := range catalogue {
		for _, a := range catalogue[i].Aliases {
			if _, clash := bySlug[a]; clash {
				panic("connections: alias " + a + " is also a slug")
			}
			if _, dup := aliases[a]; dup {
				panic("connections: duplicate alias " + a)
			}
			aliases[a] = catalogue[i].Slug
		}
	}
}

// Catalogue returns every entry in catalogue order.
func Catalogue() []Entry { return append([]Entry(nil), catalogue...) }

// Aliases returns alias -> slug.
func Aliases() map[string]string {
	out := make(map[string]string, len(aliases))
	for k, v := range aliases {
		out[k] = v
	}
	return out
}

// Resolve maps a slug or alias to its entry.
func Resolve(slug string) (*Entry, bool) {
	slug = strings.ToLower(strings.TrimSpace(slug))
	if s, ok := aliases[slug]; ok {
		slug = s
	}
	e, ok := bySlug[slug]
	return e, ok
}

// ResolveRef splits "entry.capability" (or a bare slug) and resolves it.
func ResolveRef(ref string) (*Entry, string, bool) {
	slug, capID, _ := strings.Cut(ref, ".")
	e, ok := Resolve(slug)
	if !ok {
		return nil, "", false
	}
	if capID != "" {
		if _, ok := e.Capability(capID); !ok {
			return nil, "", false
		}
	}
	return e, capID, true
}

// SetupHref is the Set up link for an entry (§5.6): /connections#<slug>.
func SetupHref(slug string) string {
	if e, ok := Resolve(slug); ok {
		slug = e.Slug
	}
	return "/connections#" + slug
}

// Connectable returns the slugs that can hold a credential, sorted.
func Connectable() []string {
	var out []string
	for _, e := range catalogue {
		if e.Connectable() {
			out = append(out, e.Slug)
		}
	}
	sort.Strings(out)
	return out
}

// categoryIndex orders categories for the board.
func categoryIndex(c string) int {
	for i, x := range Categories {
		if x == c {
			return i
		}
	}
	return len(Categories)
}
