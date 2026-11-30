# TrueNorth project context + roadmap (living doc)

Last updated November 29, 2026

This file is the **high-context handoff** for future contributors and agents: what TrueNorth is, what actually exists in code and in AWS, the decisions already made, what is still pending, the gotchas found so far, and the milestone plan. Start here, then read the specs.

TrueNorth is a workspace for Realtors and their buyers from search to close. Buyers should know their current stage, their next action, and what they will be asked to sign. Realtors should know which clients need them today and be able to manage the relationship from one workspace. The immediate goal is an end-to-end demo of that relationship, built by Sunny and Claude reusing Sustain patterns, to show a prospective backer.

## Start here

- [Functional spec](docs/specs/True%20North%20-%20Functional%20Spec.md) describes the personas, Buyer journey, Realtor Today and Pipeline, and demo scope. Start with §§4B, 5.9, and 6 for the Buyer portal.
- [Technical spec](docs/specs/True%20North%20-%20Technical%20Spec.md) defines authentication, household access, API and data contracts, and the M0–M6 plan. **§19 is the decision log**; keep it current when a decision changes.
- [Deployment guide](docs/DEPLOY.md) documents the AWS stack, GitHub Actions, and Cognito configuration. [CLAUDE.md](CLAUDE.md) summarizes repository conventions.
- Screen designs: the "True North — Buyer Journey & Realtor Today" design canvas (https://claude.ai/artifact/7v227ak7mWYyo9hRmn9eVg): Buyer home on desktop with the chevron tracker, Buyer home on a phone, and Realtor Today.
- Sustain's sibling checkout at `../Sustain` is the reference implementation for public-to-auth routing, multi-role accounts, invite acceptance, scoped messaging, and AWS conventions. Read `../Sustain/PROJECT_CONTEXT.md` for its handoff. TrueNorth uses its own real-estate domain model and AWS resources.
- The specs and this file are mirrored as docs in the "TrueNorth" Claude project. The repo copy wins if they differ.

## Where the code is

- **`codex/marketing-and-login` is the current dev release baseline.** It holds the web app, sign-in, portal prototypes, messaging and the extension, and is ahead of `main` by three commits. It has not been merged.
- **`main`** holds the earlier foundation: the monorepo, `packages/shared`, the API skeleton, Terraform and the deploy pipeline (PR #1).
- **`m0-foundation-deploy`** is an orphan, unmerged duplicate of M0 from a parallel session. Nothing on it is needed; proposed for deletion.

## What is live

- The [AWS dev preview](https://d3291i4f4cvj53.cloudfront.net/) serves the responsive React marketing site, general sign-in, [Buyer sign-in](https://d3291i4f4cvj53.cloudfront.net/login/buyer), and [Realtor sign-in](https://d3291i4f4cvj53.cloudfront.net/login/realtor). The marketing release ended successful sign-in at `/account`. The portal release routes eligible users to Buyer Home or Realtor Today and keeps `/account` available for account actions.
- The homepage hero uses the fireplace living room, the Buyer section uses the people-at-home photo, and the sign-in panel uses the sunlit nook. Production WebP assets live [under `apps/web/src/assets/photos`](apps/web/src/assets/photos/README.md). The supplied AVIF originals are in the local `apps/web/public/hero-images` folder.
- The [photo release](https://github.com/sunny-chowdhury/TrueNorth/actions/runs/46340376997) shipped commit `a65d35e`. See [Deploy runs](https://github.com/sunny-chowdhury/TrueNorth/actions/workflows/deploy.yml) for the current portal release.
- The marketing photo release passed the build and 49 tests. The live homepage, Buyer section, and sign-in image all loaded. The live Google flow was verified through sign-in, session restoration after reload, and sign-out during the sign-in release.
- `demo` has not been deployed. The Deploy workflow promotes to `demo` only from `main`, and `demo` needs its own Google callback setup.

## Portal release

- [Dev walkthrough](https://d3291i4f4cvj53.cloudfront.net/preview) switches between Buyer Home and Realtor Today with fictional data. It has no session or API access. The Buyer and Realtor landing pages follow the supplied desktop mockups and adapt to narrow screens.
- Signed-in routes are `/buyer/home` and `/realtor/today`. Buyer Home has an expandable journey and checklists, sample tour and reactions, listings, documents, and contact cards. Realtor Today has a week-ahead strip, a sample attention queue with snooze and undo, and a Pipeline summary. **Journey and attention state in these landing pages is illustrative**, not read from the Household.
- `/buyer/messages` and `/realtor/messages` use the adapted Sustain inbox and thread UI. Express and DynamoDB handle persisted text and emoji, pagination, read markers, and duplicate-send protection. The UI polls every 12 seconds. Conversations are derived from trusted primary pairings. File attachments, reference chips and email notifications are follow-ups.
- The [Chrome extension](apps/extension/README.md) lets a Realtor sign in with Google, paste a Zillow URL, enter the property ID, bedrooms, baths and square footage, choose an actively paired Buyer, and send the property. Real sends appear in **Homes sent to you** on the signed-in Buyer Home. The dev Deploy workflow packages a configured unpacked Chrome build when its Cognito client is enabled.
- To exercise persisted messages and listing delivery in dev, first sign in with two separate demo accounts, one Buyer and one Realtor. With AWS credentials for dev, run `npm run build --workspace=@truenorth/shared` and then `npx tsx apps/api/scripts/seed-preview-pairing.ts --dev <buyer-email> <realtor-email>`. The utility seeds a fictional Household. A full invite and pairing flow is future work.

## Implementation baseline

| Area | Current state |
| --- | --- |
| Web | `apps/web`, a React 18 + TypeScript/Vite SPA with React Router. `App.tsx` owns session restoration, authenticated role routing, and the dev walkthrough. `session.ts` owns the OAuth round-trip and session calls. `styles.css` defines the public site and sign-in styling. |
| Sessions | Cognito Google federation uses Sustain's Google OAuth client in dev. TrueNorth has its own Cognito pool, confidential app client, and data. Code exchange and ID token verification happen on the server. The browser keeps the access token in memory and receives a rotating HttpOnly refresh cookie. |
| API | `apps/api` has `/health`, `/api/v1/auth/google`, `/auth/refresh`, `/auth/logout` under that API prefix, plus authenticated `/api/v1/users/me` and `/api/v1/journey/template`. The template endpoint returns shared definitions. Messaging and Zillow capture use scoped access to persisted pairings. Persisted Household journey state and general Household resource authorization (`assertHouseholdAccess`) are upcoming. |
| Auth middleware | Verifies the Cognito **access** token (jose + JWKS), looks the user up by Cognito `sub` (GSI2 `COGNITO#<sub>`), takes roles from DynamoDB (never from token claims), picks the persona from `X-Active-Role`, and keeps `truenorth/extension`-scoped tokens off non-capture endpoints. Users are created by the login exchange from the ID token, never from an access token. |
| Worker | `apps/api/src/worker.ts` long-polls SQS and dispatches EventBridge events by `detail-type` through `src/consumers/registry.ts`. Only a test `system.ping` consumer exists. |
| Shared code | `packages/shared` owns the Zod schemas, DynamoDB key builders (`keys.ts`, used for every key), the seven-stage default journey template, transition rules and tour gate (`journey/engine.ts`), and listing identity (sha256 of normalized line1, unit and ZIP5, in pure JS so API, browser and extension agree). |
| Extension | `apps/extension`, a Chrome MV3 prototype with its own public Cognito client (PKCE) and `truenorth/extension` scope. Manual Zillow entry only; it does not parse pages yet. |
| Infrastructure | Terraform provisions CloudFront and S3 for the same-origin SPA (`/api/*` and `/health` to the API), ECS Fargate Express Mode for the API, an ECS SQS worker, DynamoDB (main with GSI1 + GSI2, messages, audit), Cognito (Essentials tier, no Lambda triggers), EventBridge → SQS with a DLQ alarm, KMS, and an uploads bucket with Object Lock. GitHub Actions deploys with OIDC. Branch dispatches deploy `dev`. `main` can promote to `demo`. |

Not in the stack yet (lands with the milestone that needs it): WAF, SES, Firehose/analytics, EventBridge Scheduler, per-consumer queues, the WebSocket connection table, a custom domain and certificate.

## Data model

The full entity catalog and access patterns are in tech spec §4.2. The shapes that matter most:

- **Household is the partition for everything client-related**: `HH#<id>`. A solo buyer is a household of one. Pairing, feed, preferences, notes, tours, vault, envelopes, journey, deals and threads hang off it. API paths use `/households/:id`; UI copy says "Buyer".
- Users: `USER#<id>` / `METADATA`; GSI1 `EMAIL#<email>`; GSI2 `COGNITO#<sub>`.
- Pairing: `HH#h` / `PAIRING#<realtorId>#<pairingId>` (history kept), a lock item `HH#h` / `ACTIVE#<realtorId>` while active, and `HH#h` / `PAIRING_STATE` (active count, firm, primary realtor, buyer-agreement envelope). Cardinality (`maxActiveRealtorsPerBuyer`, default 1) is enforced in a DynamoDB transaction.
- Feed: `HH#h` / `FEED#<listingHash>`; GSI2 `HH#h#SENT` is set **only when sent**, so drafts can't reach Buyers. Reactions are per person: `REACT#<listingHash>#<userId>`.
- Listings: `LISTING#<hash>` / `METADATA` with `sources[]`, alias items for URL lookups, and GSI1 `MLS#<id>` as a backup match. The Zillow prototype stores its own snapshot until the canonical listing model can resolve an address.
- Journey and Today: `HH#h` / `JOURNEY`, `STAGEEV#<ts>`, `TASK#…`, `DEAL#…`; Realtor-side `KEYDATE#…` and `ATTN#…`; Pipeline via GSI2 `REALTOR#r#STAGE`. None of these are written yet.

## Key decisions already made

All dated 2026-11-29; the full list with rationale is tech spec §19.

Product:
- Household as the unit of work; reactions per person; Realtor-private notes follow the household on reassignment.
- The **Firm** is always the billing owner (a solo Realtor is a firm of one), **$50 per seat per month**, unlimited households.
- The MVP is a demo build. Billing, virus scanning and the admin UI are deferred to Phase 1.5; e-sign runs in the provider's test mode.
- Capture is the Chrome extension (**ARMLS/Flexmls first**, then Zillow, plus a structured-data fallback) and an "Add by URL" manual form. The main photo is stored as a thumbnail with credit. No MLS data feed and no server-side scraping.
- **Tour gate**: "Request a tour" needs Search & Tour or later and a completed Buyer Agency Agreement.
- The seven-stage tracker, Deals with key dates, Realtor Today and Pipeline are all MVP.
- Feed ranking v0 (per household, explainable, objective features only, orders but never hides) is MVP; a cross-household model is Phase 2; in-firm Realtor–Buyer matching is Phase 3, with interaction and outcome events captured from day one.

Technical:
- **Runtime: ECS Fargate via ECS Express Mode. No Lambda anywhere**, including Cognito triggers and async jobs. (Sustain's App Runner closed to new customers on April 30, 2026; Lambda was rejected.)
- Sessions: access token in memory, refresh token in an HttpOnly `SameSite=Strict` cookie on one CloudFront origin, server-side code exchange with a confidential client; 15-minute access tokens; refresh rotation on.
- Messaging polls in the MVP; WebSockets later, authenticated with a single-use 30-second ticket.
- Listing identity excludes the URL; the feed sort key is the listing hash; invites are redeemed with `POST /invites/:token/accept`, not in a Cognito trigger.
- npm workspaces and vitest. Deploys through GitHub Actions + OIDC. Demo networking uses the default VPC's public subnets (no NAT). The Cognito client secret reaches the API through Secrets Manager to break a Terraform cycle.

## Pending decisions

### Open questions

Product and legal:
1. **Stage template and Arizona form names**: confirm stages, documents per stage, and names (Buyer-Broker agreement, BINSR, SPDS…) with a practicing Realtor; decide how to generalize per state.
2. **Listing capture legality**: photos, server-side refresh, Chrome Web Store wording. A one-page brief for counsel is planned but not written.
3. **E-sign provider**: Dropbox Sign is the default behind an adapter; pricing and test-mode limits not yet verified against Documenso and DocuSign.
4. **Fair-housing review** of ranking features and matching rules, and consent wording for using activity data.
5. **Matching data threshold**: how many closed deals per firm before recommendations are shown.
6. **Buyer self-signup without an invite**: allow (lands in "Waiting for your Realtor") or invite-only?
7. **State-specific forms**: does TrueNorth supply them, or only handle PDFs Realtors upload?
8. **Retention**: brokerage record-retention rules (default 7 years for signed documents); retention for messages, listings and inactive buyers.
9. **Multi-realtor future**: always the same firm (assumed), or could a buyer split across firms?
10. **Per-firm branding / white-label** in the MVP?
11. **SMS bridging** for messages, or in-portal only?

Engineering and operations:
12. **Merge plan for `codex/marketing-and-login`.** It is the live dev baseline but not on `main`, and `demo` only deploys from `main`.
13. **The GitHub repo is public.** Specs, pricing and the capture strategy are visible to anyone. Decide whether to make it private (the deploy roles are already safe for a public repo: fork PRs can't get OIDC tokens).
14. **Google OAuth client for TrueNorth.** Dev reuses Sustain's client, so Google's consent screen shows Sustain's app name and the two products share one Google project. A TrueNorth client is needed before anyone outside the team signs in.
15. **Custom domain** for the app (dev is on the default CloudFront URL).
16. **Extension direction**: the prototype is manual Zillow entry, while the spec calls for Flexmls first with page parsing. Decide whether the demo needs Flexmls.
17. **Delete the stray `m0-foundation-deploy` branch.**

### Defaults taken that need confirmation

- Cognito **Essentials** tier (per-user cost) to get refresh token rotation.
- 15-minute access tokens; a WebSocket ticket instead of a token in the URL.
- **Assistants are free seats**; Owners, Realtors and Firm Agents are paid.
- The billing entitlement check stubbed to "active" for the demo; e-sign test mode (signatures not binding).
- Default VPC public subnets for demo networking.

## Gotchas

- **Cognito access tokens have no `email` claim.** For Google users `username` looks like `google_1234…`. Never create or label users from an access token; use the ID token at login.
- **App Runner is closed to new customers** and frozen. Don't copy Sustain's `apprunner.tf` or `deploy.sh`.
- **Don't port Sustain's `AuthContext` or `AuthCallbackPage` as they are.** Sustain exchanges the code in the browser and keeps tokens in `localStorage`; TrueNorth deliberately does neither.
- **ECS Express Mode** needs terraform-provider-aws ≥ 6.23 and manages its own load balancer and subnets.
- **Terraform cycle** (Cognito callback URL → CloudFront → API origin → Cognito client) is broken by passing the client id and secret through Secrets Manager. On the very first apply the API tasks retry until the secret exists; the deploy smoke test is the readiness gate.
- **Object Lock** can only be enabled when a bucket is created, so `uploads` has had it from day one.
- **The messages table has a DynamoDB Stream enabled that nothing reads.** The spec has the API publish `MessageCreated` to EventBridge instead. Remove the stream or use it deliberately when WebSockets ship.
- **Resource names are `truenorth-<env>-<thing>`** (for example `truenorth-dev-main`), while the tech spec and `CLAUDE.md` say `truenorth-main-{env}`. The code is right; fix the docs when next touched.
- **Sustain's repo contains `infrastructure/AWSCLIV2.pkg` (about 53 MB).** It made a phone "Download ZIP" of Sustain arrive truncated. Worth deleting from Sustain.

## Roadmap

| # | Milestone | Done when | Status |
| --- | --- | --- | --- |
| M0 | Foundation | Monorepo, Terraform, Cognito + Google, server-side sessions, roles, SPA shell with role routing | **Done on the dev baseline** except `assertHouseholdAccess` |
| M1 | Households, pairing & journey | Firm of one; invite → accept → Household + Pairing; consents; preferences wizard; journey engine wired; live Buyer tracker | Engine, template and tour gate done in shared; tracker UI is illustrative; preview pairings are seeded by script |
| M2 | Capture, feed & ranking v0 | Canonical listing + dedupe; extension (Flexmls, Zillow, structured data); "Add by URL"; feed with per-person reactions; event capture; Top picks v0; Insights v0 | Listing identity in shared; Zillow manual-entry prototype sends to the feed |
| M3 | Messaging | REST, polling, unread email | Text messaging, read markers and polling live; attachments, chips and email pending |
| M4 | E-sign & tour gate | Provider adapter (test mode), upload, embedded sign, webhook, completion → vault; tour gate enforced | Gate logic in shared only |
| M5 | Realtor Today & Pipeline | Deals + key dates; attention engine; Today queue; Week ahead; Pipeline | UI prototype with sample data |
| M6 | Demo polish | Seed script; demo script passes end to end in Playwright; empty states; mobile check | Not started |

## Next milestone · Buyer portal

1. Extend the protected Buyer shell so post-auth routing depends on actual Household state. Redeem an invite through the server and show `/buyer/waiting` for a signed-in account without an active pairing. Gate onboarding on required consents and preferences. An existing preview account does not by itself establish a Household or pairing.
2. Implement the M1 Household, pairing, and journey path. Treat the Household as the data boundary, even for one Buyer. Authorize every Household resource on the API. Read template definitions from shared code and live stage, tasks, and history from the Household journey API.
3. Connect Buyer Home's tracker, next action, and supporting information to the Household journey. Add `/buyer/journey` and its stage view with ownership, status and due dates, plus "You'll sign" and "You'll provide." Preserve the compact 380 px tracker and desktop chevrons.
4. Continue M2 beyond the prototype Zillow feed with the canonical Listing model, reactions and ranking. Complete M3 messaging notifications and attachments, M4 e-sign and vault, and M5 Deals with dates and the live Realtor queue.

### Buyer rules to carry forward

- The seven stages are Get Started, Get Ready, Search & Tour, Make an Offer, Under Contract, Closing, and Home! Paused and Ended are separate relationship states. A lost Deal can return the Buyer to Search & Tour while retaining history.
- Requesting a tour requires Search & Tour or a later stage and a completed Buyer Agency Agreement. Get Ready advances when the agreement is complete and pre-approval is provided or the Realtor records a waiver.
- Preferences and feed belong to the Household. Each signer and each listing reaction belongs to an individual. Financial uploads are private by default. Draft listings and Realtor-private notes stay outside Buyer responses.
- The walkthrough uses fictional Buyer and Realtor fixtures. Real feed and messaging data is loaded only from signed-in routes with the matching role.

## Work log

- **November 29, 2026 · Specs workshopped (v0.1 → v0.3).** Household partition; per-person reactions; notes follow the buyer; pairing key with history and an active lock; refresh-cookie sessions; Firm billing at $50/seat; MVP demo scope; capture via the Flexmls/Zillow extension and Add by URL; tour gate; journey tracker, Deals, Today and Pipeline; ranking v0 and matching guardrails.
- **November 29 · Designs.** Three artboards on the design canvas (Buyer desktop with chevron tracker, Buyer phone, Realtor Today) using the fictional Alvarez household and Realtor Dana Reyes.
- **November 29 · Runtime switched to ECS Express Mode** after finding Sustain runs on App Runner. Spec rewritten for no Lambda.
- **November 29 · M0 foundation (`a21912a` on `main`).** Monorepo, `packages/shared` (schemas, keys, listing identity, journey engine, tour gate), API skeleton adapted from Sustain, worker, Dockerfile. Users are created only at login because access tokens carry no email.
- **November 29 · Infrastructure and deploy pipeline (PR #1, merged as `b53741a`).** Terraform app module and bootstrap, CI with PR plans, OIDC deploys from dev to demo, `docs/DEPLOY.md`.
- **November 29 · Marketing and Google sign-in (`708fe94`), photos (`a65d35e`), portal walkthrough and paired workspace prototypes (`dfd3ba8`)** on `codex/marketing-and-login`, deployed to dev: marketing site, Buyer and Realtor sign-in, server-side sessions, Buyer Home and Realtor Today prototypes, `/preview`, persisted text messaging, the Zillow capture extension and a pairing seed script.

## How to update this doc

When you ship something meaningful or settle a decision, add a work-log entry with the date, what changed, why it matters, and any new gotchas or TODOs. Move answered items out of "Pending decisions" and add a row to tech spec §19. Keep "Where the code is" and "What is live" honest: they are the first things the next person reads.
