# Oregon Trail — Funnel + Spend-Cap Spec

**Date:** 2026-05-30 · **Branch:** feat/paid-spend-cap · **Source:** /office-hours (goal = top-of-funnel for OSI)
**Supersedes:** `MONETIZATION_PLAN.md` (do not build the 3-rail paywall).

## The decision (why we're NOT monetizing the game)
Oregon Trail's job for OSI is **credibility + reach**, not direct revenue. Three reasons a paywall is the wrong build:
1. **Funnel math:** a paywall throttles reach, which is the only thing a top-of-funnel piece is good for.
2. **Audience mismatch:** a nostalgic free-game player is not a $100/mo poker-coaching customer or an AI-agency client. Charging them earns ~nothing.
3. **The one bridge that works regardless of which OSI product hits:** the game *proves* "OSI builds genuinely impressive AI products." That converts to the **agency** ("we build custom AI like this — hire us"), which is product-agnostic. The game is the portfolio piece; the agency monetizes the capability it demonstrates.

So the LLM cost is **marketing spend** (bounded, not recouped at the door), and the build is two small things below.

✅ **Premise resolved (2026-05-30):** OSI's agency leads come from **outbound prospecting** — searching the internet for local SMBs (HVAC/dental/law/med-spa) with bad sites, then cold-outreaching a teaser (per `web-agency-playbook.md`). That funnel and Oregon Trail's audience (nostalgic gamers) have **zero overlap** — the game is NOT an agency funnel and won't produce attributable leads. **Conclusion: minimize Oregon Trail.** Drop email capture entirely. Piece A (the CTA) is worth ~half a day only as cheap, harmless brand/credibility — expect zero leads from it. Piece B (spend-cap) is the one real task: bound the AI cost as a small brand expense. Agency revenue lever = the cold-outreach machine, a separate thread.

---

## Piece A — "Built by OSI" credibility CTA (the funnel, ~half a day)
Light frontend; no billing, no accounts, no server change.
- **End-of-run screen** (`public/scenes/arrival.js` / epitaph / share scenes): after a run ends, a tasteful card — *"Built by OSI. We build custom AI products like this one. [See our work →]"* linking to the OSI agency/portfolio site.
- **Persistent footer** on the title + game shell (`public/scenes/title.js`): small "Built by OSI" mark linking out. Non-intrusive (it's a credibility signal, not a banner ad).
- **Share scene** (`public/scenes/share.js` already exists): ensure the shared artifact (run story / leaderboard image) carries the "Built by OSI" mark — that's the viral surface that does the credibility work when a run gets shared.
- **Optional, only if the assignment says lead-gen is real:** a one-field email capture ("get your run's story / new games") → an OSI list. Skip if the answer is "this is brand, not lead-gen."
- Match the SNES/32-color aesthetic (`reference_oregon_trail_rendering`); no emoji/HTML chrome that breaks the pixel art. Keep copy in the game's voice.
- **Measure:** outbound CTA clicks + shares, not "conversions." For brand mode, the real metric is qualitative (prospects mentioning it).

## Piece B — Spend-cap (the one real eng task; bounds the marketing cost)
From the spend-guard audit, the current guard (per-IP, in-memory, fail-open, no global cap) does NOT protect the Anthropic bill — and as a free funnel, an unbounded bill is the actual risk. Fix it so the cost is a known, bounded marketing line. This is worker/concurrency/state → run it through eng review before merge.

**DECISION (2026-05-30): Option A — zero-state visibility, NOT a Durable Object.** The audit's DO global cap violates this repo's CLAUDE.md (no DB/server-state, no Workers Paid, zero-ops is a core value) and over-builds a game being minimized. So: the **hard ceiling stays the Anthropic account spend budget** (console), and the worker adds **zero-state spend visibility**.
- ✅ **SHIPPED + eng-reviewed (236 tests pass):** `anthropic.ts` token-prices every call (parses the `usage` block it used to discard, × Haiku 4.5 rates → `anthropicCostUsd`) and logs a structured `anthropic_spend` line **labeled by route** (canary/event/newspaper/epitaph/long_night), observable via `wrangler tail` / Logpush. Logs successful calls only (under-counts retries — fine for visibility).
- 🔸 **Ryan action = the actual ceiling:** in the Anthropic console, set a spend limit on the account/workspace that owns the key, and enable Anthropic's native spend-threshold email alert. That's the enforced backstop the worker deliberately doesn't replicate.
- ⏭️ **Optional follow-on (deferred):** a daily Telegram spend alert via the Anthropic Admin `cost_report` API — needs an admin key + shape verification. Worth it only if console email isn't enough; not built.

**Rejected DO design (kept for the record):**
1. **Global daily $ cap in a Durable Object** — single `global:YYYY-MM-DD` counter, **token-priced** (parse `usage.input_tokens`/`output_tokens` from the Anthropic response — currently discarded at `anthropic.ts:49-53` — × Haiku rates), **incremented atomically** in the DO, checked **before** every paid call. This replaces the "trust the Anthropic console budget" assumption (which isn't set/verified/tested) with an enforced invariant.
2. **Fail-CLOSED** — on any DO/spend-store error, serve the existing canned/fallback narrative (callers already handle `allowed:false`), never call Anthropic. A free game's safe failure mode is "canned content," not "spend anyway."
3. **Keep the per-IP guard (`paid-guard.ts`) in front** as the per-source throttle, but it's no longer the ceiling — the global DO cap is.
4. **Move the per-IP daily counter into the DO too** (today it's per-isolate in-memory at `paid-guard.ts:46`, so "60/IP/day" is really 60 × isolate-count). Optional but closes the multiplier.
5. **Cost accuracy:** count dollars, not requests; weight by actual tokens incl. retries (`callAnthropic` retries up to 3×).
6. **Alerting:** a daily-spend canary (extend the existing `runCanary`) that pages Telegram when daily $ crosses a threshold — so a runaway is visible, not silent.

**Tests:** global cap blocks at threshold (fail-closed → canned); atomic increment under concurrent requests (no overshoot); per-IP still throttles; DO-error → free fallback (never 500 the game, never call Anthropic); token-priced accounting matches a known usage payload.

**Out of scope:** accounts, Stripe, IAP, entitlement store — none of it. The game stays zero-customer-state.

---

## Recommended sequence
1. **Ryan:** the lead-source assignment (decides CTA ambition + whether email capture is worth it).
2. **Piece B (spend-cap)** — the genuine win; bounds the cost regardless of the funnel decision. Eng-review the DO/concurrency design, then implement.
3. **Piece A (CTA)** — half a day once the brand-vs-lead-gen question is answered.
