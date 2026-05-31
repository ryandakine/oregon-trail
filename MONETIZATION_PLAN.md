> ⛔ **SUPERSEDED 2026-05-30 — DO NOT BUILD.** Office-hours reframed the goal: Oregon Trail is **top-of-funnel / credibility for OSI**, not a product to paywall. Charging for a free game throttles the funnel and earns ~nothing (audience mismatch: nostalgic gamers aren't OSI buyers). The real work is a "Built by OSI" credibility CTA + bounding the AI cost as marketing spend. See `OREGON_TRAIL_FUNNEL_SPEC.md`. This monetization plan is kept only as a record of the multi-rail design (and the eng+Grok review that killed "unlimited AI").

---

# Plan: Oregon Trail Monetization — Free = AI-capped / Paid = Full AI (multi-rail) [SUPERSEDED]

**Date:** 2026-05-30 · **Repo:** oregon-trail · **Author:** Claude (Opus 4.8)
**Model (decided):** Free players get the current spend-guarded/capped AI experience; paying players get the full AI narrative.
**Rails (decided):** Web = **Stripe**, iOS = **Apple StoreKit**, Android = **Google Play Billing**. One unified entitlement (pay on any rail → entitled everywhere).
**Why this plan exists:** every other billing product in the portfolio (poker, MSBP, trainer, congress) shipped with the entitlement layer disconnected from billing. This builds the opposite: one entitlement source of truth, fed by all three rails, full lifecycle on each.

## Current architecture (the binding constraint)
- Cloudflare Worker with **no server-side persistence** — `wrangler.toml` has only `[[ratelimits]]`. No D1, KV, DO, R2.
- Game state is **client-side** (localStorage in `public/`). The product is marketed as "zero-server-state."
- **No accounts / auth.** Spend guard is per-IP (in-memory + CF rate-limit), with **no global cap** (see the spend-guard audit).
- ⟹ Monetization **requires introducing server state + identity for the first time.** That is the core architectural change, not the checkout button.

## Key decisions (recommendations — the review should pressure-test these)

### D1. Identity — REQUIRED for cross-rail entitlement
A purchase must follow the player across web/iOS/Android, but Apple/Google IAP are account-bound (Apple ID / Google account) and Stripe is email-bound. To unify, the player needs an identity in *our* system.
- **Recommend:** lightweight **email magic-link** account → short-lived JWT session. Minimal; no passwords. Purchases on any rail link their platform token to this account.
- **Backing store:** new **Cloudflare D1** binding.
- **Rejected:** per-platform independent unlocks (no cross-sync) — a web buyer wouldn't get it on iOS; double-charge + bad UX.

### D2. Cadence — subscription vs bounded one-time (OPEN — needs a call)
"Full AI" carries **ongoing per-play LLM cost**, so a flat one-time unlock loses money on heavy players.
- **Recommend:** **auto-renewable subscription** (Stripe recurring + Apple auto-renewable + Google subscription) — revenue tracks ongoing cost. Trade-off: the most lifecycle surface (the exact bugs we just fixed elsewhere), which this plan handles deliberately.
- **Alt A:** one-time unlock with a **bounded** entitlement (premium = Nx the free cap / N games) — simple lifecycle, caps cost exposure, caps upside.
- **Alt B:** consumable **AI credits** (buy N more AI games) — app-store-friendly (consumables), pure pay-per-cost, more friction.
- **Decision needed before implementation.** Lean subscription.

### D3. Entitlement = SINGLE source of truth (the portfolio lesson)
One D1 `entitlement` record per account: `account_id, paid(bool), status(active|past_due|cancelled|expired), expires_at, sources[]` (each source = rail + platform_txn_id + its own status). **Every** gate (the AI path) reads this one store — no per-feature flags, no in-memory sets. Entitlement = OR of any active source.

## Architecture
- **D1 schema:** `accounts`, `entitlement_sources` (one row per rail purchase), a derived/materialized `entitlement` view per account, `processed_events` (idempotency for all 3 notification streams).
- **Auth:** `/auth/magic-link` (issue), `/auth/verify` (consume → JWT). Stateless session.
- **Entitlement service:** `resolve(account) -> {paid, status, expires}`; the AI call path gates on it.
- **Gating + cost:** paid+active → lift the per-IP free cap to a **generous per-account cap**; free → current spend-guarded experience. **Prerequisite (Phase 0):** the global/per-account daily-$ spend cap from the spend-guard audit — without it, lifting caps for "paid" exposes an unbounded bill on a compromised/abusive paid account.

## The three rails — each with FULL lifecycle, all feeding the one store
- **Stripe (web):** Checkout (per D2) + customer portal + webhook handling `checkout.session.completed`, `customer.subscription.updated/deleted`, `invoice.payment_failed/succeeded`, `charge.refunded`. Idempotent, all events registered, gated on live status, tier/status synced from the retrieved subscription. (Reuse the poker-coach-pro patterns verbatim.)
- **Apple StoreKit (iOS):** StoreKit 2 purchase → server verifies the signed transaction via **App Store Server API**; subscribe to **App Store Server Notifications v2** (DID_RENEW, DID_FAIL_TO_RENEW, EXPIRED, REFUND, GRACE_PERIOD, DID_CHANGE_RENEWAL_STATUS) → update the entitlement source. Link `originalTransactionId` → account.
- **Google Play Billing (Android):** Play Billing Library subscription → server verifies the purchase token via **Play Developer API**; subscribe to **Real-Time Developer Notifications** (RTDN over Pub/Sub: RENEWED, CANCELED, REVOKED, ON_HOLD, GRACE_PERIOD) → update source. Handle `linkedPurchaseToken` for upgrades/re-subscribes. Capacitor plugin (apps are Capacitor/WKWebView per `APP_STORE_PLAN.md`).

## Cross-rail reconciliation
All three notification streams funnel into the one entitlement store keyed by account. A player may hold multiple active sources (bought web, restored iOS) → entitlement = OR of active. Cancel/refund on one rail revokes *that source* only; access persists if another is active. Refund/chargeback → revoke the source immediately.

## Test plan (every codepath → coverage)
| Area | Tests |
|---|---|
| Entitlement resolve | paid/active→full AI; past_due/expired/cancelled→free cap; free→cap; multi-source OR |
| Stripe | each webhook branch (provision/sync/recovery/refund) + idempotency |
| Apple | verify signed txn; each ASSNv2 type → correct entitlement transition |
| Google | verify token; each RTDN type → transition; linkedPurchaseToken upgrade |
| Cross-rail | web+iOS both active; cancel web → iOS keeps; refund revokes one source only |
| Gating + cost | free can't exceed cap; paid bypasses free cap; **global/per-account $ cap still bounds paid** |
| Identity | magic-link issue/verify; link purchase token → account; session expiry |

## Risks / edge cases
- **Zero-server-state shift:** introduces a server datastore → privacy policy, GDPR/erasure (an account-delete that cancels all 3 rails first — the lesson from poker), data retention. Must update `public/privacy.html`.
- **Apple anti-steering:** cannot steer iOS users to web Stripe checkout *inside the app* (App Review rejection). The app must offer StoreKit; web checkout is for web users only.
- **IAP verification complexity:** Apple/Google server-side verification + notification auth (JWS/Pub/Sub) is the bulk of the work and the easiest place to get entitlement wrong.
- **Cost exposure:** Phase 0 global cap is a hard prerequisite — "paid = full AI" without a per-account ceiling is an unbounded-bill risk.
- **Multi-rail = 3x lifecycle surface;** the unified store is what keeps it correct.

## Rollout (phased)
- **Phase 0:** global/per-account spend cap (from the spend-guard audit) — prerequisite to lifting caps for paid.
- **Phase 1:** D1 + magic-link identity + entitlement store + **Stripe (web)** with full lifecycle. Ship web monetization first (fastest, no app-review gate).
- **Phase 2:** Apple StoreKit + ASSNv2.
- **Phase 3:** Google Play Billing + RTDN.

## Review trail
| Reviewer | Status | Findings |
|---|---|---|
| Eng review | pending | — |
| Grok (money/state) | pending | — |
