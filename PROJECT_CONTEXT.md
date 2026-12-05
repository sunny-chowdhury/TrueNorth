# TrueNorth project context

Last updated December 5, 2026

TrueNorth is a workspace for Realtors and their buyers from search to close. Buyers should know their current stage, their next action, and what they will be asked to sign. Realtors should know which clients need them today and be able to manage the relationship from one workspace. The immediate goal is an end-to-end demo of that relationship.

## Start here

- [Functional spec](docs/specs/True%20North%20-%20Functional%20Spec.md) describes the personas, Buyer journey, Realtor Today and Pipeline, and demo scope. Start with §§4B, 5.9, and 6 for the Buyer portal.
- [Technical spec](docs/specs/True%20North%20-%20Technical%20Spec.md) defines authentication, household access, API and data contracts, and the M0–M6 plan. Keep its §19 decision log current when a decision changes.
- [Deployment guide](docs/DEPLOY.md) documents the AWS stack, GitHub Actions, and Cognito configuration. [CLAUDE.md](CLAUDE.md) summarizes repository conventions.
- Sustain's sibling checkout at `../Sustain` is the reference implementation for public-to-auth routing, multi-role accounts, invite acceptance, scoped messaging, and AWS conventions. Read `../Sustain/PROJECT_CONTEXT.md` for its handoff. TrueNorth uses its own real-estate domain model and AWS resources.

## What is live

- The [AWS dev preview](https://d3291i4f4cvj53.cloudfront.net/) serves the responsive React marketing site, general sign-in, [Buyer sign-in](https://d3291i4f4cvj53.cloudfront.net/login/buyer), and [Realtor sign-in](https://d3291i4f4cvj53.cloudfront.net/login/realtor). The marketing release ended successful sign-in at `/account`. The portal release routes eligible users to Buyer Home or Realtor Today and keeps `/account` available for account actions.
- The homepage hero uses the fireplace living room, the Buyer section uses the people-at-home photo, and the sign-in panel uses the sunlit nook. Production WebP assets live [under `apps/web/src/assets/photos`](apps/web/src/assets/photos/README.md). The supplied AVIF originals are in the local `apps/web/public/hero-images` folder.
- The `codex/marketing-and-login` branch is the current dev release baseline. The [photo release](https://github.com/sunny-chowdhury/TrueNorth/actions/runs/46340376997) shipped commit `a65d35e`. See [Deploy runs](https://github.com/sunny-chowdhury/TrueNorth/actions/workflows/deploy.yml) for the current portal release. `main` holds the earlier infrastructure foundation.
- The marketing photo release passed the build and 49 tests. The live homepage, Buyer section, and sign-in image all loaded. The live Google flow was verified through sign-in, session restoration after reload, and sign-out during the sign-in release.

## Portal release

- [Dev walkthrough](https://d3291i4f4cvj53.cloudfront.net/preview) switches between Buyer Home and Realtor Today with fictional data. It has no session or API access. The Buyer and Realtor landing pages follow the supplied desktop mockups and adapt to narrow screens.
- Signed-in routes are `/buyer/home` and `/realtor/today`. Buyer Home has an expandable journey and checklists, sample tour and reactions, listings, documents, and contact cards. Realtor Today has a week-ahead strip, a sample attention queue with snooze and undo, and a Pipeline summary. Journey and attention state in these landing pages is illustrative.
- `/buyer/messages` and `/realtor/messages` use the adapted Sustain inbox and thread UI. Express and DynamoDB handle persisted text and emoji, pagination, read markers, and duplicate-send protection. The UI polls every 12 seconds. Conversations are derived from trusted primary pairings. File attachments, reference chips and email notifications are follow-ups.
- The [Chrome extension](apps/extension/README.md) lets a Realtor sign in with Google, paste a Zillow URL, enter the property ID, bedrooms, baths and square footage, choose an actively paired Buyer, and send the property. Real sends appear in **Homes sent to you** on the signed-in Buyer Home. The dev Deploy workflow packages a configured unpacked Chrome build when its Cognito client is enabled.
- To exercise persisted messages and listing delivery in dev, first sign in with two separate demo accounts, one Buyer and one Realtor. With AWS credentials for dev, run `npm run build --workspace=@truenorth/shared` and then `npx tsx apps/api/scripts/seed-preview-pairing.ts --dev <buyer-email> <realtor-email>`. The utility seeds a fictional Household for the existing dev release.

## Buyer invitations and Household setup

A verified Google account can access both portals. Choosing the other portal’s Google sign-in adds the corresponding role and preserves existing Household data. For a same-account walkthrough, create an invitation for your own email and use that account for Buyer setup. The Buyer account can have only one Household.

1. From Realtor Today, select **Invite a buyer**. Use the email the Buyer uses with Google. Share the invitation by email through a configured SES sender, or copy the link and send it directly. **Create new link** replaces the old link. Invitations expire after 14 days.
2. The Buyer opens the link, signs into Google, and accepts. The API ties the invite to the verified account email captured at registration. It creates the Household, Buyer membership, primary Realtor pairing, and Get Started journey together. A Buyer can have one Household in this release.
3. The Buyer records three versioned workspace acknowledgments and saves search areas and optional home preferences. The Household moves to Get Ready. The Realtor can view the preferences from the accepted invitation. This setup records workspace acknowledgments for this flow and does not perform real-estate document signing.
4. The paired Realtor and Buyer can exchange messages and use the Zillow capture feed with this Household. When both personas use the same account, messages, unread counts and read receipts follow the active portal. Before setup, the new Household cannot exchange messages or receive captures. Buyers without an invite land at `/buyer/waiting`. Seeded legacy pairings remain usable in dev.

## Implementation baseline

| Area | Current state |
| --- | --- |
| Web | `apps/web`, a React 18 + TypeScript/Vite SPA with React Router. `App.tsx` owns session restoration, authenticated role routing, and the dev walkthrough. `session.ts` owns the OAuth round-trip and session calls. `styles.css` defines the public site and sign-in styling. |
| Sessions | Cognito Google federation uses Sustain's Google OAuth client in dev. TrueNorth has its own Cognito pool, confidential app client, and data. Code exchange and ID token verification happen on the server. The browser keeps the access token in memory and receives a rotating HttpOnly refresh cookie. |
| API | `apps/api` has `/health`, `/api/v1/auth/google`, `/auth/refresh`, `/auth/logout` under that API prefix, plus authenticated `/api/v1/users/me` and `/api/v1/journey/template`. The template endpoint returns shared definitions. Messaging and Zillow capture use scoped access to persisted pairings. Invitations and setup persist initial stage, stage history, consent version and search preferences. The full journey transition and task APIs are upcoming. |
| Shared code | `packages/shared` owns the DynamoDB key builders, seven-stage default journey template, transition rules and tour gate, and listing identity. |
| Infrastructure | Terraform provisions CloudFront and S3 for the same-origin SPA, ECS Fargate Express Mode for the API, an ECS SQS worker, DynamoDB, and Cognito. GitHub Actions deploys with OIDC. Branch dispatches deploy `dev`. `main` can promote to `demo`, which has its own Google callback setup. |

## Next milestone · Buyer portal

1. Connect live Buyer Home to upcoming Household tasks, due dates, and next actions.
2. Implement the journey transitions after Get Ready and a Household-scoped `/buyer/journey` view with ownership, status and due dates, plus “You’ll sign” and “You’ll provide.”
3. Add post-onboarding preference editing and build the real Realtor Today and Pipeline from authorized Household state.
4. Continue M2 beyond the prototype Zillow feed with the canonical Listing model, reactions and ranking. Complete M3 messaging notifications and attachments, M4 e-sign and vault, and M5 Deals with dates and the live Realtor queue.

### Buyer rules to carry forward

- The seven stages are Get Started, Get Ready, Search & Tour, Make an Offer, Under Contract, Closing, and Home! Paused and Ended are separate relationship states. A lost Deal can return the Buyer to Search & Tour while retaining history.
- Requesting a tour requires Search & Tour or a later stage and a completed Buyer Agency Agreement. Get Ready advances when the agreement is complete and pre-approval is provided or the Realtor records a waiver.
- Preferences and feed belong to the Household. Each signer and each listing reaction belongs to an individual. Financial uploads are private by default. Draft listings and Realtor-private notes stay outside Buyer responses.
- The walkthrough uses fictional Buyer and Realtor fixtures. Real feed and messaging data is loaded only from signed-in routes with the matching role.
