# Instrument look-dev: Brody's approval (B-06, D58)

P3 Instrument and creature work merges only after Brody approves this sheet. Prototype work goes on meanwhile, and any change he asks for lands before the P3 gate (SPEC D58). `scripts/fos/instrument/approval-check.mjs` reads the table below in the P3 gate. It fails while Status is PENDING, and passes only when Brody has approved, on an absolute date, the sheet whose sha256 is recorded here, with any changes he asked for done. A re-rendered sheet has a new hash, so it needs a fresh approval.

**What to look at:** `sheet.png` (all frames), `dive.mp4` (frame 5's rotate, dive and grow at 60 fps), and the single frames beside them at full size. `ORIGINALITY.md` has the lookalike review.

**Decisions this sheet asks for** (the build took a default for each; see the B-04 report):
1. Eye ink: the sheet draws the `^^` strokes in the ground ink (near-black), because light strokes fail §6.7's 3:1 rule on every body and vanish on the pearl Conductor. §6.3 says light ink.
2. Department families: under the default Ice accent, four of the kit's eight department tokens share one hue, so the coordinator ruled (2026-12-11) that the families must be distinct. The sheet uses eight Instrument family tokens spread over the hue circle (Q-B-15; legend in frames 01 and 08): the closest pair is 21° (Sales and Marketing), neighbouring sectors differ by 91° or more, and none is pink. L-B-5 asks the kit for eight evenly spaced ones.
3. Idle, asleep and disabled rings in ink-24 measure about 1.9:1 on the ground, under §6.7's 3:1 rule for rings. The sheet keeps §6.4's ink-24.

## Record

| Field | Value |
|---|---|
| Sheet | `research/v3-canvas/lookdev/sheet.png` |
| Sheet sha256 | `1f350f5fe234809ff09c8e120a20f29c19c4799fa3c01d0074d19c5e556e850c` |
| Rendered | 2026-12-11, headless Chrome, Apple M4 Pro (ANGLE Metal), 1440 × 900 at DPR 2 |
| Status | PENDING |
| Approved by |  |
| Date |  |
| Changes asked |  |
| Changes done |  |

To approve: set Status to `APPROVED`, Approved by to `Brody`, Date to the day (YYYY-MM-DD), and Changes asked to `none` or the list. When changes were asked, set Changes done to `yes` once they've landed and the sheet is re-rendered and re-approved.
