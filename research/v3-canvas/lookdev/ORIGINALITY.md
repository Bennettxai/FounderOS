# Creature originality review (B-05)

Written 2026-12-11 for the P0 look-dev sheet. Spec: `spec/v3/workstreams/B-brain.md` §6.8 and B-05; guardrails from `research/v3-canvas/05-brain-and-creatures.md` §4.7.

## What could and couldn't be done

- **A reverse image search wasn't possible from the build.** The build agent's web search takes text only, so the 6 renders couldn't be uploaded to Google Lens or any image search. Instead, each render was described in words and searched as text on 2026-12-11. The results are below.
- **Before approval, Brody (or anyone with a browser) should run Google Lens on the 6 files in `originality/`.** It takes about two minutes, and this file is the place to record what it finds.
- Text search finds named characters and products well, but it can't find an unnamed image that merely looks alike. Treat the result as "no named lookalike found", not "no lookalike exists".

## The 6 renders

All six are crops from the sheet, so they're the exact pixels Brody is judging.

| # | File | What it shows |
|---|---|---|
| 1 | `originality/r1-sales-idle.png` | A Sales worker, idle: `^ ^` eyes, hollow ring (frame 08) |
| 2 | `originality/r2-finance-talking.png` | A Finance worker, talking: `^ ^` eyes, echo ring (frame 08) |
| 3 | `originality/r3-clients-asleep.png` | A Clients worker, asleep: `◡ ◡` eyes (frame 08) |
| 4 | `originality/r4-operations-working.png` | An Operations worker, working: flat eyes, the progress arc (frame 08) |
| 5 | `originality/r5-people-error.png` | A People worker, error: `> <` eyes, solid alert ring (frame 08) |
| 6 | `originality/r6-conductor-200.png` | The Conductor at 200 px: pearl body, department tick ring (frame 09) |

## The 6 searches (2026-12-11, text)

| # | Render | Query | What came back | Verdict |
|---|---|---|---|---|
| 1 | r1 | `AI assistant mascot pastel sphere closed ^^ happy eyes kaomoji character` | Coverage of the 2026 AI mascot wave: Microsoft's Mico (a colour-changing blob), Meta's Jolly for Muse (a fuzzy ivory egg with arms and cheeks), OpenAI's Dots (blobby characters with accessories); kaomoji chat personas on Shapes; Samsung's AI Sphere (a projector device). None is a hard sphere with `^^` stroke eyes and a ring | No named lookalike |
| 2 | r2 | `glossy colored ball character two curved closed eyes no mouth floating ring underneath` | Generic stock 3D balls and emoji spheres (crying, smiling), a donut-shaped creature asset, pool toys. Nothing with closed stroke eyes, no mouth and a ring under it | No named lookalike |
| 3 | r6 | `white pearl sphere AI orb mascot with ^ ^ eyes ring of colored ticks` | Abstract AI orbs (Oris for Yalo, OpenAI's voice orb, Framer orb kits); a trademark filing for an iridescent sphere with black oval eyes and a smile; a note that GrokBot agents are shapes with big orb-like eyes. None has stroke eyes or a tick ring | No named lookalike. Oval eyes are already banned (§6.8) |
| 4 | r5 | `round blob mascot eyes "> <" wince expression sphere character game` | General writing on cartoon eye styles (TV Tropes) and indie blob games. `> <` is a common kaomoji wince, not one character's trademark | No named lookalike |
| 5 | r3 | `sleepy sphere character curved closed eyes ◡ ◡ orange ball mascot` | Orbi, the Las Vegas Sphere's yellow emoji (a full emoji face with a mouth), a sleepy figurine, Sony's Nemu bear. None is a mouthless sphere with `◡` strokes | No named lookalike. Orbi is an emoji face with a mouth; ours has none |
| 6 | r4 | `sphere agent avatars dot eyes AI agents dashboard spherical creatures 2026` | Nova Sphere (a hardware ball with a screen), OpenAI's Dots launch (round, blobby mascots with accessories and, by one report, diamond eyes), enterprise video avatars | Watch item: OpenAI's Dots (below) |

A seventh search checked OpenAI's Dots directly (`OpenAI Dots agent mascots design ...`): launched 2026-09-29, they're described as bubbly, blobby characters (a pear, cloud, bean, heart and frog, some in berets, glasses or bow ties). One report says the default is a green bean with diamond-shaped eyes. Ours differ on every guardrail: a hard sphere, never a blob; no accessories; stroke eyes; a ring. But the category ("cute agent mascot") is now crowded, which is exactly what Brody's "tactical, not cute" brief guards against.

## Against the guardrails (05 §4.7, B §6.8), by description

| Lookalike | Its traits | Ours | Clear? |
|---|---|---|---|
| MIOSA's Optimal mascot (adjacent product) | Dark glossy sphere, vertical white bar eyes, grey lower hemisphere like a visor | Light bodies (OKLCH L 0.74 to 0.82, never below 0.60), stroke eyes, one-tone body, no visor | Yes |
| Microsoft Copilot's Mico | A blob or flame face that changes colour with the conversation, glasses in study mode | A hard sphere; body colour never changes with state (checked on frame 08: one body per row across all 8 states); no accessories | Yes |
| Grok companions (Ani, Rudi, Valentine) | Anime and animal characters | No anime features, ears or tails | Yes |
| Kirby | Pink sphere, tall oval eyes, blush, arms, red feet | No limbs, feet or blush; stroke eyes; no pink family (Q-B-15's eight families on the default ground and accent) | Yes. Exception: under the Ember accent, `--chart-1` (Clients' family) lands at hue 21°, a coral; L-B-5's accent-independent tokens remove it |
| Super Star (Mario) | Yellow five-point star, tall black oval eyes | A sphere; no oval eyes | Yes |
| Pac-Man ghosts | Dome, wavy skirt, white sclera, blue pupils | No skirt or hem; no sclera and pupil | Yes |
| Susuwatari | Black fuzzy balls, white dot eyes | No fuzz, no black; the `• •` dots are ground-ink on a coloured body, only in needs_you | Yes |
| Voltorb, Boo, Puffles, Dragon Quest Slime, Jigglypuff | Banded two-tone sphere; white ghost with tongue; fur; teardrop with smile; pink with a curl | No band, tongue, mouth, fur, teardrop point or hair | Yes |
| OpenAI Dots (new since 05) | Blobby characters with accessories, diamond eyes on the default | A hard sphere, no accessories, stroke eyes, the ring | Yes |
| Meta Jolly (new since 05) | Fuzzy ivory egg, arms, rosy cheeks, small black eyes | No fur, no limbs, no cheeks; the pearl Conductor has stroke eyes and a tick ring | Yes |

**Signature traits, all three on every render:** the rounded-rectangle window highlight (upper left), the stroke eyes, and the ring under the body. One change from the spec, flagged for Brody: the eyes are drawn in the ground ink (near-black), not the light ink. §6.3 says light ink, but light strokes on these bodies measure 1.5:1 to 1.8:1 against the body, under §6.7's own 3:1 rule, and 1.09:1 on the pearl Conductor (invisible). Dark strokes measure about 10:1 to 12:1. The look-dev page keeps a switch (`eye ink`) to compare.

## Outcome

No named character or product matched any of the 6 renders by text search, and every guardrail holds. The reverse image search the spec asks for is still to run (above). B-05 is recorded as done with that exception noted, and Brody's approval (APPROVALS.md) is the gate.

Sources:
- [Fast Company: Big tech is cutewashing its AI agents](https://www.fastcompany.com/91620091/big-tech-is-cutewashing-its-ai-agents)
- [Fast Company: OpenAI's Dots, a crew of friendly mascots](https://www.fastcompany.com/91615068/openai-dots-agent-crew-of-friendly-mascots)
- [TechCrunch: OpenAI launches Dots, its bubbly agentic avatar](https://techcrunch.com/2026/09/29/openai-launches-dots-its-bubbly-agentic-avatar/)
- [Pasquale Pillitteri: Meta and OpenAI roll out cute mascots, Jolly and Dots](https://pasqualepillitteri.it/en/news/20242/meta-openai-cute-mascots-ai-agents-jolly-dots)
- [Fortune: Meta and OpenAI AI agent mascots](https://fortune.com/2026/10/02/meta-openai-ai-agent-mascots-jolly-dots-trust/)
- [Fast Company: Microsoft Mico](https://www.fastcompany.com/91427839/microsoft-mico-copilot-ai-assistant)
- [Justia: trademark serial 99806945](https://trademarks.justia.com/998/06/n-99806945.html)
- [Advertising Week: Meet Orbi, the Las Vegas Sphere emoji](https://advertisingweek.com/meet-orbi-the-iconic-las-vegas-sphere-emoji/)
- [TV Tropes: Googly Eyes](https://tvtropes.org/pmwiki/pmwiki.php/Main/GooglyEyes)
- [Product Hunt: Nova Sphere](https://www.producthunt.com/products/nova-sphere/reviews)
- [Yanko Design: Samsung AI Sphere, Milan 2026](https://www.yankodesign.com/2026/04/21/samsung-designs-milan-2026-ai-sphere-lifts-its-face-like-its-alive/amp/)
