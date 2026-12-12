# 08 WhatsApp chats in a canvas window (2026-12-11)

**Question.** Should FounderOS 2.3 show WhatsApp chats in a canvas window, and by which route: an unofficial bridge (whatsmeow), Composio's WhatsApp toolkit, or Meta's WhatsApp Business Cloud API? This is research item R-C3 in `spec/v3/workstreams/P-apps.md` §10.

**Short answer.** Only the unofficial bridge can show the operator's own personal chats, and WhatsApp's terms forbid it in plain words, with bans as the stated penalty. Composio cannot read personal chats and cannot even receive incoming messages. The Cloud API is the only permitted route, but what it shows is a business inbox for a dedicated number, not "my WhatsApp". The recommendation is in §8.

**Read first (local).** `spec/v3/workstreams/P-apps.md` §9 and §10, `research/v3-canvas/README.md`.

**Method.** Desk research only. No WhatsApp account was connected and no messages were read. Every web source was read on 2026-12-11 and is linked where it is used. GitHub facts (issue dates, titles, last commits) come from the GitHub API on the same day. Anything not confirmed from a source is marked unverified. Where a page renders in the browser only (WhatsApp Help Center, Meta's legal page), the quote was read through a fetch tool, not a raw download, and is marked so.

**What "personal chats" means here.** Brody's brief lists "whatsapp chats" among the windows a person uses in their workflow (README, brief of 2026-12-10). This write-up reads that as the operator's own WhatsApp account on their phone: one to one chats and groups, with history. A business inbox on a separate number is a different product, and the comparison keeps the two apart.

**Out of scope.** WhatsApp's "third-party chats" in Europe, under the Digital Markets Act, let users of other messaging apps chat with WhatsApp users who opt in ([Meta, November 2025](https://about.fb.com/news/2025/11/messaging-interoperability-whatsapp-enables-third-party-chats-for-users-in-europe/)). It is not one of the three routes, it is Europe only, and whether it could ever expose a user's existing WhatsApp chats to another app is unverified.

---

## Route A: Unofficial bridge (whatsmeow)

**What it is.** whatsmeow is "a Go library for the WhatsApp web multidevice API" ([README](https://github.com/tulir/whatsmeow)), licensed MPL-2.0, last commit 2026-12-09. It logs in as a linked device of a normal WhatsApp account, the way WhatsApp Web does, by reimplementing that client. The "WhatsApp Bridge" MCP server ([lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp), MIT, last commit 2025-07-13) wraps whatsmeow in a Go process and exposes it to an agent.

### 1. Terms of service

The consumer terms apply, because the bridge logs in to a consumer account. The [WhatsApp Terms of Service](https://www.whatsapp.com/legal/terms-of-service) (Effective Date: January 4, 2021, for users outside the European Region) say, under "Harm To WhatsApp Or Our Users":

> "You must not (or assist others to) directly, indirectly, through automated or other means, access, use, copy, adapt, modify, prepare derivative works based upon, distribute, license, sublicense, transfer, display, perform, or otherwise exploit our Services in impermissible or unauthorized manners, or in ways that burden, impair, or harm us, our Services, systems, our users, or others, including that you must not directly or through automated means: (a) reverse engineer, alter, modify, create derivative works from, decompile, or extract code from our Services; ... (c) gain or attempt to gain unauthorized access to our Services or systems; ... (i) create software or APIs that function substantially the same as our Services and offer them for use by third parties in an unauthorized manner"

Under "Legal And Acceptable Use", the same page bars uses that:

> "(e) involve sending illegal or impermissible communications such as bulk messaging, auto-messaging, auto-dialing, and the like; or (f) involve any non-personal use of our Services unless otherwise authorized by us."

On enforcement:

> "If you violate our Terms or policies, we may take action with respect to your account, including disabling or suspending your account and, if we do, you agree not to create another account without our permission."

The [EEA terms](https://www.whatsapp.com/legal/terms-of-service-eea) (effective August 17, 2026) carry the same list, word for word from "you must not directly or through automated means: (a) reverse engineer" onward.

WhatsApp's Help Center article [About unofficial WhatsApp apps](https://faq.whatsapp.com/1217634902127718) (read through a fetch tool) says: "Unofficial WhatsApp apps and websites are versions of WhatsApp developed by third-parties without WhatsApp's approval", that using them violates the Terms of Service, and that "Your WhatsApp account might also be temporarily or permanently banned".

**Reading.** whatsmeow is a third party client that WhatsApp has not approved, so it falls under "unofficial apps" as WhatsApp defines them. The terms also bar "assist[ing] others", which is what FounderOS would do by shipping a bridge to its operators. Neither repository's README carries a terms or ban warning ([whatsmeow](https://github.com/tulir/whatsmeow), [whatsapp-mcp](https://github.com/lharries/whatsapp-mcp)).

### 2. Ban risk for a personal number

The risk falls on the operator's own number, which is the number this route exists to read.

- **WhatsApp says so.** The Help Center quote above: temporary or permanent ban for unofficial apps ([FAQ](https://faq.whatsapp.com/1217634902127718)). Appeals go through "Request review" in the app, one number per appeal, and a ban without that option cannot be appealed ([About account bans](https://faq.whatsapp.com/465883178708358), read through a fetch tool).
- **Warnings on whatsmeow accounts.** Issue [#810](https://github.com/tulir/whatsmeow/issues/810), opened 2025-05-09, reports this in-app warning on accounts using whatsmeow: "Recent activity indicates that your account may be using unauthorized tools." and "Using third-party tools to send bulk messages is a violation of our Terms of Service and may result in your account being banned." The reporter says it appeared "even for clients that are not performing bulk messaging, but only replying to incoming messages" and that "in some cases, accounts have already been banned". A comment on 2025-05-10 says idle accounts still connected to whatsmeow got the warning too. A contributor called it "mostly a behavioral issue". The maintainer closed it as not planned on 2026-07-06. No cause or fix is confirmed in the thread.
- **Forced logouts.** Issue [#561](https://github.com/tulir/whatsmeow/issues/561), 2024-03-28: two numbers were logged out with "You have been logged out for using an unofficial app." It was closed as a duplicate of #810.
- **A longer history.** Issue titles on the tracker include "Keep getting banned" ([#14](https://github.com/tulir/whatsmeow/issues/14), 2021-11-03), "WhatsApp banned frequently" ([#396](https://github.com/tulir/whatsmeow/issues/396), 2023-06-02) and "Getting banned after sending five messages" ([#465](https://github.com/tulir/whatsmeow/issues/465), 2023-09-12). The details of each case are unverified.
- **Account level blocks on linked devices.** Intradyn, a competing archiving vendor, reports that from about 2025-09-17 to 2026-02-04 Meta blocked the WhatsApp accounts of a rival archiver's users "from creating" linked device sessions, after Meta flagged that vendor as an "unofficial app" ([Intradyn](https://www.intradyn.com/whatsapp-blocked-linked-device-archiving/)). The source has a commercial interest, and no Meta statement was found, so treat it as unverified.
- **How likely.** No public ban rate exists. The probability for a read-mostly personal account is unverified. The reports above show the risk is not limited to bulk senders.

### 3. What is stored and where

Everything sits on the machine that runs the bridge. Nothing passes through a third party other than WhatsApp's own servers.

- **Session keys.** whatsmeow's `sqlstore` keeps the device's `noise_key` and `identity_key`, Signal sessions, pre-keys, group sender keys, app state sync keys and contacts in SQL tables ([schema](https://github.com/tulir/whatsmeow/blob/main/store/sqlstore/upgrades/00-latest-schema.sql)). The schema stores them as plain `bytea` columns. That the library adds no encryption at rest is an inference from the schema, unverified beyond it. Whoever copies this database can likely act as that linked device (inference).
- **Message history.** The WhatsApp MCP bridge writes chats and messages to `whatsapp-bridge/store/messages.db` and the whatsmeow session to `whatsapp-bridge/store/whatsapp.db` ([main.go](https://github.com/lharries/whatsapp-mcp/blob/main/whatsapp-bridge/main.go)). Its README: "All your messages are stored locally in a SQLite database and only sent to an LLM (such as Claude) when the agent accesses them through tools (which you control)." ([README](https://github.com/lharries/whatsapp-mcp)).
- **Backfill.** whatsmeow emits a `HistorySync` event "when the phone has sent a blob of historical messages" ([events.go](https://github.com/tulir/whatsmeow/blob/main/types/events/events.go)). How much history the phone sends is unverified.
- **Media.** "By default, just the metadata of the media is stored in the local database." A `download_media` tool saves the file into a per-chat folder under `store/` ([README](https://github.com/lharries/whatsapp-mcp), [main.go](https://github.com/lharries/whatsapp-mcp/blob/main/whatsapp-bridge/main.go)).
- **Agent exposure.** The README warns: "the WhatsApp MCP is subject to the lethal trifecta. This means that project injection could lead to private data exfiltration." ([README](https://github.com/lharries/whatsapp-mcp)).

### 4. Can personal chats be read

Yes. This is the only route of the three that can. whatsmeow lists "Receiving messages", "Sending text and media to private chats and groups", group management, receipts, and reading app state such as contacts and pin or mute status ([README](https://github.com/tulir/whatsmeow)). The MCP README says it "connects to your **personal WhatsApp account** directly" ([README](https://github.com/lharries/whatsapp-mcp)). Limits: calls and broadcast lists are not implemented ([README](https://github.com/tulir/whatsmeow)), the account can link at most four devices, and the primary phone is still needed to link new ones ([Linked devices FAQ](https://faq.whatsapp.com/378279804439436), read through a fetch tool).

### 5. The 24-hour window and templates

Not applicable. The 24-hour customer service window and message templates are rules of the WhatsApp Business Platform ([Business Messaging Policy](https://whatsappbusiness.com/policy/)). A linked device on a consumer account sends the way the phone does, with no window and no templates. The consumer terms set a different limit instead: no "bulk messaging, auto-messaging, auto-dialing" ([Terms](https://www.whatsapp.com/legal/terms-of-service)), so an agent sending on its own is itself a terms problem.

### 6. Reliability

- **Relinking.** WhatsApp says: "We'll also automatically disconnect linked devices after 30 days of inactivity." ([Linked devices FAQ](https://faq.whatsapp.com/378279804439436), read through a fetch tool). The MCP README says: "After approximately 20 days, you will might need to re-authenticate." ([README](https://github.com/lharries/whatsapp-mcp)). Relinking needs the phone in hand to scan a QR code.
- **Protocol changes.** WhatsApp rejects clients it considers outdated with error 405. The whatsmeow tracker has "Client outdated (405)" reports dated 2023-07-01 ([#415](https://github.com/tulir/whatsmeow/issues/415)), 2024-05-27 ([#598](https://github.com/tulir/whatsmeow/issues/598)), 2025-05-28 ([#827](https://github.com/tulir/whatsmeow/issues/827)), 2025-09-23 ([#941](https://github.com/tulir/whatsmeow/issues/941)), 2025-12-09 ([#1031](https://github.com/tulir/whatsmeow/issues/1031)), 2025-12-19 ([#1040](https://github.com/tulir/whatsmeow/issues/1040)) and 2026-06-09 ([#1164](https://github.com/tulir/whatsmeow/issues/1164)). On #1040 the maintainer answered: "That version number corresponds to commits from August, so 4 months behind". On #1164 the reporter said every connection failed and that advertising the current web version still failed. A commenter said switching the platform value from WEB to MACOS worked for them. The maintainer closed it as "Can't reproduce". The pattern: a build that is a few months old stops connecting, and the fix is to update the library.
- **Maintenance.** whatsmeow is active (last commit 2026-12-09). The WhatsApp MCP bridge is not (last commit 2025-07-13), so shipping it as it stands would ship a whatsmeow pin from mid 2025 or older (which commit it pins is unverified).
- **Account level events.** A forced logout or a linked device block (see §2) ends the session with no warning and no recourse beyond an appeal.
- **No commitment.** There is no SLA or support channel for an unofficial client.

### 7. Cost

- **Software:** free. whatsmeow is MPL-2.0 and the MCP bridge is MIT ([whatsmeow](https://github.com/tulir/whatsmeow), [whatsapp-mcp](https://github.com/lharries/whatsapp-mcp)).
- **Messages:** no per-message fee. It is a consumer account.
- **Running cost:** one always-on process per account, local or on a server, plus upkeep to track protocol changes (§6). The hours are unverified.
- **Hidden cost:** the operator's personal number is the collateral (§2).

---

## Route B: Composio's WhatsApp toolkit

**What it is.** Composio (Sampark Inc) hosts tool integrations for AI agents. Its WhatsApp toolkit lists 127 tools and 1 trigger, with OAUTH2 and API_KEY auth and Composio-managed OAuth available ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)). It "Only supports WhatsApp Business accounts, not WhatsApp Personal accounts", and a connected account "needs to be backed by a WhatsApp Business Account (WABA)" (same page). Its tools take Meta's `waba_id` and `phone_number_id`, so it is a wrapper over Meta's WhatsApp Business Platform. In effect Route B is Route C with Composio in the middle.

### 1. Terms of service

Two sets of terms apply.

**Composio's own terms.** The [Composio Terms of Service](https://composio.dev/terms-of-service) (Effective Date: Oct 17, 2026) have no WhatsApp clause. Under "Restrictions on Use", you shall not:

> "Transmit any advertising or promotional material, including any “junk mail,” “chain letter,” “spam,” or any other similar solicitation."

The license grant reads:

> "Composio grants you a limited, non-exclusive, non-transferable, revocable license to access and use our platform for both personal and commercial purposes. This license does not include any resale or commercial use of the platform or its contents, any derivative use of the platform or its contents, or any use of data mining, robots, or similar data gathering and extraction tools."

The two sentences pull in different directions on commercial use. How they apply to an open source product that lets its operators connect Composio is unverified and needs a read by whoever signs.

**Meta's terms, passed through.** Composio's [vendor security review](https://docs.composio.dev/docs/security/vendor-security-review) says: "Features that use third-party providers are also governed by those providers' terms." So the Meta Terms for WhatsApp Business Platform and the WhatsApp Business Messaging Policy quoted under Route C §1 apply in full.

### 2. Ban risk for a personal number

Composio cannot connect a personal account at all ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)), so there is no unofficial client ban risk. To use a number, it must first become a business platform number. Meta says "Numbers already in use with WhatsApp cannot be registered unless they are deleted first" ([Business phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers/)). The other path, moving the number to the WhatsApp Business app and onboarding through a partner that supports coexistence, is described under Route C §2. Whether Composio supports coexistence onboarding is unverified; its docs do not mention it. Once on the platform, the number is under Meta's business enforcement (Route C §2).

### 3. What is stored and where

- **Credentials.** Composio Cloud is the default deployment, "where Composio hosts credential storage and execution" ([token custody](https://docs.composio.dev/docs/security/token-custody), as summarised in search results). Since its rebuild, stored OAuth tokens use envelope encryption with AWS KMS ([Composio, 2026-10-21](https://composio.dev/content/how-composio-rebuilt-credential-security-after-may-2026)).
- **Message content in logs.** Composio stores "By default, the request arguments and response data for each tool execution", and "Tool execution logs and trigger event logs are retained for up to one year" ([data retention](https://docs.composio.dev/docs/security/data-retention)). A sent message's text is a request argument, so it sits in Composio's logs for up to a year unless Zero Data Retention is on. ZDR "is available on paid plans and included on Enterprise, with coverage limits" and keeps metadata ([vendor security review](https://docs.composio.dev/docs/security/vendor-security-review)).
- **Hosting region.** Not stated in the docs read. Unverified.
- **Breach history.** "In May 2026, an attacker accessed internal Composio systems and compromised customer credentials." ([Composio, 2026-10-21](https://composio.dev/content/how-composio-rebuilt-credential-security-after-may-2026)).
- **At Meta.** Message content also sits at Meta for up to 30 days (Route C §3).
- **Media.** A "Download media" tool exists ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)). Where the downloaded file lands, and whether Composio keeps a copy, is unverified.

### 4. Can personal chats be read

No. The toolkit "Only supports WhatsApp Business accounts, not WhatsApp Personal accounts" ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)).

It cannot fill a chat window for a business number either:

- **No incoming messages.** The toolkit's only trigger is "Message Status Updated", and its own notes say: "This trigger will return empty results as WhatsApp does not support this operation." No trigger delivers incoming messages ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)).
- **No content history.** "Get WhatsApp Message History" "Returns a paginated list of messages with their delivery status information"; its fields are IDs and delivery events, with no message body (same page). No tool lists chats.

Receiving messages would need FounderOS's own Meta webhook, which is Route C.

### 5. The 24-hour window and templates

Applies in full, because the messages go through Meta's platform. Composio's docs: "WhatsApp has a 24-hour customer service window." and "Templates are required for marketing messages and messages sent outside the 24-hour window." The "Send message" tool notes the user "must have initiated a conversation with your business within the last 24 hours" ([toolkit docs](https://docs.composio.dev/toolkits/whatsapp)). Meta's rules are quoted under Route C §5.

### 6. Reliability

- **Two dependencies.** A send works only if both Composio and Meta are up.
- **Composio uptime.** Its [status page](https://status.composio.dev) showed Composio Platform 99.97% and Triggers 99.97% on 2026-12-11, over bars running from "90 days ago" to "Today" (the exact window is not stated).
- **No SLA** below Enterprise, which lists "Dedicated Slack channel and SLAs" ([pricing](https://composio.dev/pricing)).
- **No QR relinking.** Access is token based. When Composio-managed WhatsApp tokens expire or need reconnecting is unverified.
- **Protocol changes.** Meta changes its platform on a schedule (Route C §6). Composio has to follow, and the broken status trigger above shows the toolkit can trail the platform.
- **Security incident.** Composio reports leaked connections "representing about 0.3% of active connections" in the May 2026 breach (§3) ([Composio](https://composio.dev/content/how-composio-rebuilt-credential-security-after-may-2026)). Whether any WhatsApp connections were in the leaked set is unverified.

### 7. Cost

Composio, from its [pricing page](https://composio.dev/pricing) on 2026-12-11:

| Plan | Price | Tool calls |
|---|---|---|
| Free | $0, up to 3 members, "$2 in credits, one time" | 10,000 per month, then calls stop |
| Standard (marked "Coming soon") | $18 per seat per month | 10,000 per seat per month, "then $0.005 per call" |
| Enterprise | Custom | Custom |

Meta's per-message charges come on top, billed to the WhatsApp Business Account (Route C §7). Composio's pages do not mention any discount on Meta's rates (unverified).

---

## Route C: WhatsApp Business Cloud API

**What it is.** Meta's hosted API for the WhatsApp Business Platform. It needs a Meta business portfolio, an app, a WhatsApp Business Account, a registered business phone number, and a public HTTPS webhook to receive messages ([Business phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers/), [Create a webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/)).

### 1. Terms of service

This is the route Meta authorises. Two documents govern it.

**Meta Terms for WhatsApp Business Platform** ([link](https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform), "Last Modified: September 23, 2026", read through a fetch tool that returned short excerpts only; the full clause text is unverified):

- Section 4.7, AI Providers: providers of AI or machine learning technologies are "strictly prohibited from accessing or using the WhatsApp Business Platform" when those technologies are the primary functionality offered, as Meta determines. The clause took effect for all users on January 15, 2026, and Meta told TechCrunch it does not affect businesses that use AI to serve their own customers ([TechCrunch, 2025-10-18](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/)). A FounderOS agent answering on the operator's own business number fits the second case on that reading; the final call is Meta's.
- Section 5.4: "Meta does not provide an archiving service, storage service, or any backup functionality;" and "you are solely responsible for creating backups."

**WhatsApp Business Messaging Policy** ([link](https://whatsappbusiness.com/policy/), "Last updated: September 23, 2026"):

> "You may only contact people on WhatsApp if: (a) they have given you their mobile phone number or username; and (b) you have received opt-in permission from the recipient confirming that they wish to receive subsequent messages or calls from you."

> "You may reply to a user message without use of a Message Template as long as it’s within the 24-hour customer service window, which opens and resets with each user message. Outside the 24-hour customer service window, you may only send messages via approved Message Templates."

> "You may use automation when responding during the 24-hour window, but must also have available prompt, clear, and direct escalation paths."

> "You may not forward or otherwise share information from a customer chat with any other customer."

> "We may limit or remove your access to or use of WhatsApp for Business, or limit your ability to send messages, if you receive significant amounts of negative feedback, cause harm to WhatsApp or our users, violate or encourage others to violate our terms or policies, or to maintain a high quality experience on WhatsApp, as determined by us in our sole discretion."

The escalation rule matters for an agent-first window: an automated reply needs a human path behind it.

### 2. Ban risk for a personal number

The Cloud API does not run on a live personal account, so the risk is losing the personal account as it was, not a ban for the client.

- "Numbers already in use with WhatsApp cannot be registered unless they are deleted first." and "Registered numbers can still be used for everyday purposes, such as calling and text messages, but cannot be used with WhatsApp." ([Business phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers/)).
- For a personal number: "To use an existing WhatsApp phone number with Cloud API, you must either delete your WhatsApp account, or move the number to the WhatsApp Business app and then onboard to the platform using a partner who supports business app number onboarding." Deleting means "your existing messaging history will be lost" ([Migrate an existing number](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/migrate-existing-whatsapp-number-to-a-business-account/)).
- Moving a personal account to the WhatsApp Business app gives it access to "your chat history and media", but WhatsApp contacts created in the app are lost ([FAQ](https://faq.whatsapp.com/3059780464322392), read through a fetch tool). The account is then a business account.
- On the platform, enforcement follows the policy quoted in §1: negative feedback, harm or policy breaches can limit or remove access. A banned number must be unbanned through the appeal process before it can be registered ([Business phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers/)). No public rate of business number restrictions exists (unverified).

### 3. What is stored and where

- **At Meta.** "Cloud API messages at rest are encrypted. Messages have a maximum retention period of 30 days in order to provide the base features and functionality of the Cloud API service; for example, retransmissions." Identifiers are deleted "within 30 days of the last status update". Meta "acts as a data processor/service provider on behalf of the business" ([Data Privacy & Security](https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security/)). A local storage setting keeps data at rest in a chosen region, and a "No Storage" setting keeps data in transit for up to an hour without persisting it ([Local storage](https://developers.facebook.com/documentation/business-messaging/whatsapp/local-storage/), as quoted in search results).
- **History is FounderOS's job.** Meta keeps no archive (Terms §5.4 above). Every message the window shows must come from webhooks and be stored by FounderOS, for example in its own SQLite database.
- **Media.** "Media IDs returned by the API expire after 30 days. Media IDs in webhooks expire after 7 days." and "Media URLs expire after 5 minutes" ([Media](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media/)). FounderOS must download media soon after it arrives.
- **Secrets on the FounderOS side.** An access token for the app, kept through the existing credentials path. No Signal session keys live on the FounderOS side; that Meta's Cloud API holds the encryption endpoint is an inference, unverified.

### 4. Can personal chats be read

No, not the consumer app. The Cloud API sees messages sent to the registered business number, from registration on, delivered by webhook.

There is one partial exception, called coexistence ([Onboard WhatsApp Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/)):

- A number that is in the **WhatsApp Business app** can be connected to the Cloud API and keep working in the app. "WhatsApp keeps messaging history between both apps in sync."
- If the business approves sharing, history webhooks describe "all messages sent or received within 180 days of the time when the business was onboarded". For one to one chats, "All chat messages in the most recent 6 months can be synchronized."
- "Group chats will not be synchronized." Media IDs arrive only "for media messages sent within 14 days of onboarding".
- Requirements: "You must already be a Solution Partner or Tech Provider", the business app must be version 2.24.17 or higher, and Embedded Signup with session logging must be used. Throughput is fixed at 20 messages per second.

So a personal account could reach a canvas window only by first converting to a WhatsApp Business app account, and FounderOS would have to register as a Meta Tech Provider. Groups never come across. Whether an open source, self-hosted product can be a Tech Provider for each operator is unverified.

### 5. The 24-hour window and templates

Applies. Meta's pricing page:

> "When a WhatsApp user messages you or calls you, a 24-hour timer called a customer service window starts. If the user messages or calls you again before the timer expires, the timer resets to 24 hours. Businesses can only send non-template messages to users when this window is open. If it is not open, businesses can only send template messages to reach out to users." ([Pricing](https://developers.facebook.com/docs/whatsapp/pricing))

Templates must be approved, and "We have the right to review, approve, pause and reject any Message Template at any time" ([Business Messaging Policy](https://whatsappbusiness.com/policy/)). Opt-in is required before any outreach (§1). Under coexistence, "Messages sent from the WhatsApp Business app are not subject to the customer service window" ([coexistence docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/)).

For the window this means: the composer sends free text only while the window is open, and outside it can only pick an approved template.

### 6. Reliability

- **No QR relinking.** Access is by token. Whether a system user token expires is unverified.
- **Planned change, not breakage.** Meta changes pricing only on "January 1, April 1, July 1, and/or October 1", with notice ([Pricing](https://developers.facebook.com/docs/whatsapp/pricing)). Product versions are deprecated on a timetable: "Embedded Signup v2 and v3 were deprecated on October 15, 2026" ([coexistence docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/)).
- **Status, no SLA.** Meta runs a [status page](https://metastatus.com/whatsapp-business-api) and defines availability: "Cloud API is considered available unless it has been unable to send or receive messages for at least 10 consecutive minutes" ([API status page docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/api-status-page/)). That page states no SLA. Monthly figures could not be retrieved (unverified).
- **Outages.** Third-party trackers list 2026 Cloud API incidents, for example one of about 22 hours from March 6, 2026 ([isdown](https://isdown.app/status/meta/incidents/605746-outage-in-whatsapp-business-platform-cloud-api)). The tracker blocked a direct read, so this is unverified.
- **Webhook hosting.** "Your webhook endpoint server must have a valid TLS or SSL digital security certificate ... Self-signed certificates are not supported." ([Create a webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/)). An install that only listens on the local machine cannot receive messages without a public endpoint or a tunnel (inference). SPEC D40 says 2.2 is not hosted (README rulings).
- **Billing as a failure mode.** Without a payment method, Meta delivers service messages within the free tier "but not deliver them after the free tier has been used" ([Pricing](https://developers.facebook.com/docs/whatsapp/pricing)).

### 7. Cost

From Meta's [pricing page](https://developers.facebook.com/docs/whatsapp/pricing) and its USD rate card (effective October 1, 2026), read 2026-12-11:

- **Model.** Per message since July 1, 2025. Meta "only" charges "for messages from businesses to users" and does "not charge for messages from users to businesses". Only delivered messages are charged.
- **October 1, 2026 change.** Service messages (free-form replies) are charged again after "1,000 free service messages per month" per business phone number, with no roll-over. Utility templates sent inside an open window, free since July 1, 2025, are charged again.
- **Free entry point window.** No charge for marketing, utility, authentication or service messages while it is open.
- **Meta Business Agent** (Meta's own AI agent): "$2.00 USD per 1 million (M) tokens", about 4 to 5 cents per message by Meta's estimate. Not needed if FounderOS brings its own agent.

USD per delivered message, selected markets:

| Market | Marketing | Utility | Authentication | Service |
|---|---|---|---|---|
| North America | 0.0250 | 0.0034 | 0.0034 | 0.0034 |
| United Kingdom | 0.0635 | 0.0220 | 0.0220 | 0.0220 |
| Germany | 0.1365 | 0.0550 | 0.0550 | 0.0550 |
| India | 0.0118 | 0.0014 | 0.0014 | 0.0014 |
| Rest of Western Europe | 0.0592 | 0.0171 | 0.0171 | 0.0171 |

USD rate updates take effect January 1, 2027, with decreases for messages to India and Indonesia (same page).

**Worked example (arithmetic from the rate card, not a Meta figure).** One business number replying 3,000 times a month to North American users: the first 1,000 replies are free, then 2,000 × $0.0034 = $6.80 a month. Incoming messages cost nothing. Hosting the webhook is extra.

---

## Comparison

| | Route A: whatsmeow bridge | Route B: Composio toolkit | Route C: Cloud API |
|---|---|---|---|
| Allowed by the terms | No. Unofficial clients and automated access are barred, ban stated as penalty | Composio yes; Meta's business terms apply on top | Yes, the sanctioned route |
| Risk to a personal number | Real and unquantified: warnings, forced logouts, ban reports | Personal accounts not supported | Number must leave consumer WhatsApp (delete, or convert to Business app) |
| Personal one to one chats readable | Yes | No | No (6 months of 1:1 history only via coexistence from a Business app number, and only as a Tech Provider) |
| Group chats readable | Yes | No | No, "Group chats will not be synchronized" |
| Incoming messages reach the window | Yes, live | No inbound trigger | Yes, by webhook to a public HTTPS endpoint |
| Where data lives | Operator's machine: plain SQLite with session keys and history | Composio logs payloads up to 1 year by default, plus Meta up to 30 days | Meta up to 30 days, then only what FounderOS stores |
| 24-hour window and templates | Not applicable (consumer limits on auto-messaging instead) | Applies | Applies |
| Relinking | QR rescan; auto disconnect after 30 days idle, about 20 days per the MCP README | Token based (expiry unverified) | Token based (expiry unverified) |
| Protocol churn | 405 "Client outdated" reports in 2023, 2024, 2025 (four) and 2026 | Follows Meta; status trigger already broken | Versioned, quarterly pricing calendar, scheduled deprecations |
| Third parties in the data path | None beyond WhatsApp | Composio (breach in May 2026) and Meta | Meta |
| Cost | Free software; the number is the collateral | Composio plan plus Meta per-message rates | Meta per-message rates; replies $0.0034 in North America after 1,000 free |

---

## 8. Recommendation for 2.3

**Do not build a personal WhatsApp chat window in 2.3.** The only route that can show personal chats is Route A. The WhatsApp terms forbid it by name ("reverse engineer", "through automated or other means", "assist others to"), WhatsApp says unofficial apps can get the account temporarily or permanently banned, and whatsmeow users report warnings and bans even for reply-only and idle accounts. The account at risk is the operator's main number. A shipped bridge would also break every few months when WhatsApp rejects old clients. FounderOS's "honest or absent" rule rules out shipping it with the risk hidden, and shipping it with the risk shown still means FounderOS "assist[s] others" against the terms. An operator who runs a bridge on their own machine today carries that risk personally. That is their choice, not a product feature.

**Do not use Composio for the window.** It cannot read personal chats, it has no working trigger for incoming messages, and it adds a third party that logs message payloads for up to a year by default and had a credential breach in May 2026. It adds nothing a chat window needs that the Cloud API lacks.

**If 2.3 builds a WhatsApp window at all, build it on the Cloud API, named for what it is.** A "WhatsApp Business inbox" for a dedicated business number, not "your WhatsApp". It should ship only once FounderOS is hosted (webhooks need a public HTTPS endpoint with a real certificate, and D40 says 2.2 is not hosted). The work it implies:

1. A `whatsapp` connection in Setup: app ID, WABA ID, phone number ID and access token through the existing credentials path, with the *Not configured* badge and *Set up* link until it is filled.
2. A webhook route that verifies Meta's signature, stores every incoming message and status in FounderOS's own database (Meta keeps no archive), and downloads media at once (URLs live 5 minutes, webhook media IDs 7 days).
3. A window renderer that lists conversations from that store, and a composer that knows the 24-hour window: free text while it is open, an approved template picker when it is closed.
4. A human escalation path for any agent reply, as the Business Messaging Policy requires.
5. A cost line from the pricing data in status webhooks (free tier, then per message), so spend is visible. Whether it falls under the 2.1 spend gate is a call for the spec.
6. The `whatsapp` kind stays `reserved` until all of that exists. Its renderer line should then say what is true, for example that it is a business number inbox through Meta's Cloud API.

**Open questions for Brody, not assumed here.**

- Is a business inbox on a separate number worth a window at all, given it is not the personal chats the brief describes?
- Coexistence would bring up to 6 months of one to one history from a WhatsApp Business app number, without groups. It needs FounderOS to register as a Meta Tech Provider and the number to live in the Business app. Is that worth pursuing for 2.4?
- Which number would be used? A personal number has to be deleted from WhatsApp or converted to the Business app first (Route C §2).
