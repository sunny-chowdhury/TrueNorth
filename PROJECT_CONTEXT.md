# TurnNorth project context

Last updated December 6, 2026

TurnNorth is a workspace for Realtors and their buyers from search to close. Buyers can see where they are in the process, what they need to do next, and which homes their Realtor sent. Realtors can onboard a buyer, stay in touch, and move the Household through the next steps. The current demo follows that relationship from invitation through a confirmed tour.

## Start here

- The [functional spec](docs/specs/TurnNorth%20-%20Functional%20Spec.md) describes the personas, Buyer journey, Realtor Today, Pipeline, and demo scope. Start with §§4B, 5.9, and 6 for the Buyer portal.
- The [technical spec](docs/specs/TurnNorth%20-%20Technical%20Spec.md) defines authentication, Household access, API and data contracts, and the M0–M6 plan. Keep its §19 decision log current when a decision changes.
- The [deployment guide](docs/DEPLOY.md) covers AWS, GitHub Actions, Cognito, and optional SES delivery. [CLAUDE.md](CLAUDE.md) describes repository conventions.
- The sibling Sustain checkout at `../Sustain` is the reference for role-based sign-in, invitation UX, messaging, and AWS conventions. Its handoff is `../Sustain/PROJECT_CONTEXT.md`. TurnNorth uses separate Cognito, DynamoDB, and application resources.

## Release status

Dev’s public hostname is [turnnorth.cloudninjapants.com](https://turnnorth.cloudninjapants.com/). Squarespace hosts its DNS records. An AWS Certificate Manager certificate in us-east-1 secures the CloudFront alias. The original CloudFront URL still works with existing invitations and sign-in links. The [First Look walkthrough](https://turnnorth.cloudninjapants.com/first-look-8f4c2d/index.html) uses fictional demo data and is available by direct link.

| Environment | What is available |
| --- | --- |
| [AWS dev preview](https://turnnorth.cloudninjapants.com/) | Marketing and Google sign-in, both portal landing pages, Buyer invitations and onboarding, same-account role switching and self-invites, messaging, manual Zillow listing delivery, Get Ready checklist and journey transition, Buyer reactions and tour requests, Realtor replies, the live Pipeline board, Buyer workspaces, the live Realtor Today queue, scheduled tour follow-up, the first Deal workflow, the refreshed Realtor workspace, manual listing sharing with addresses and approved photos, Buyer follow-up, Best matches, and the shared Under Contract checklist. The live API reports commit `31b0e8a`. [Deployment run](https://github.com/sunny-chowdhury/TrueNorth/actions/runs/49384825959) |
| GitHub Actions | Dispatch `Deploy` on `codex/marketing-and-login` for dev. Deployments from `main` can promote to the gated demo environment. Use `/health` through CloudFront to confirm the active API commit. [Deploy runs](https://github.com/sunny-chowdhury/TrueNorth/actions/workflows/deploy.yml) |

## Marketing, sign-in, and portal entry

- The supplied [TurnNorth wordmark](apps/web/src/assets/brand/turnnorth-wordmark.webp) is shared by the marketing, sign-in, and portal headers. Forest green `#14362c` is used for the portal sidebar, primary controls, and lettering on light surfaces. The sidebar wordmark uses warm ivory.
- The React marketing site serves `/`. Its homepage hero uses the fireplace living room, the Buyer section uses the people-at-home photo, and the sign-in panel uses the sunlit nook. Optimized production WebP files are in [the web photo assets](apps/web/src/assets/photos/README.md). The supplied originals are in the local `apps/web/public/hero-images` folder.
- Google sign-in starts at `/login`, `/login/buyer`, or `/login/realtor` and returns through `/auth/callback`. Explicit Buyer or Realtor sign-in lands in that portal. An existing verified Google account can add the other role by signing in through that portal. Its existing access and Household data are preserved. General sign-in sends dual-role users to `/account` to choose a portal. Use **Account** to switch between roles or sign out.
- The signed-in landing pages are `/buyer/home` and `/realtor/today`. The [dev walkthrough](https://d3291i4f4cvj53.cloudfront.net/preview) shows the original mockup-based experiences with fictional data, including sample documents, tours, attention items, and pipeline. The signed-in Realtor Today shows the Realtor’s live queue.
- Dev reuses Sustain’s Google OAuth client with its own Cognito pool and app clients. The web uses a server-side code exchange, PKCE, a verified ID token, an in-memory access token, and a rotating HttpOnly refresh cookie. Persisted user roles and the active portal role govern API access.

## Buyer invitations and Household setup

1. From **Realtor Today → Invite a buyer**, enter the Buyer’s Google email and optionally their name. This can be your own email for a same-account walkthrough. In dev, use **Copy invite link** or **Open email draft**. Automatic email is disabled in dev and requires a verified SES sender. Links expire after 14 days. **Create new link** replaces the previous link.
2. Open `/invite/:token`, sign in with the invited Google identity, and accept. TurnNorth matches the invited email to the account and creates the Household, Buyer membership, primary Realtor pairing, and initial **Get Started** journey in one transaction. The invite can be redeemed again by the same account without creating a duplicate Household.
3. Complete `/buyer/onboarding`. The Buyer records three versioned workspace acknowledgments for use, data storage, and sharing preferences, then enters one or more areas and optional budget, bedroom, and bathroom preferences. Completion saves the acknowledgments and preferences, records stage history, and moves the Household to **Get Ready**. Buyers without a Household land at `/buyer/waiting`.
4. In **Buyer invitations**, open **View preferences** on the accepted invite to see the Buyer’s choices. Access depends on completed setup, consent to share, and the active primary pairing. One Buyer Household per account is supported in this release.

## Messaging and Zillow listing delivery

- `/buyer/messages` and `/realtor/messages` use the inbox and thread flow adapted from Sustain. Text and emoji, pagination, read markers, and duplicate-send protection are persisted in DynamoDB. The UI polls every 12 seconds. Conversations are derived from authorized primary pairings and are available after onboarding.
- Same-account Households support both sides of a conversation. Message authorship, unread counts, and read receipts reflect the active Buyer or Realtor role even though both use the same account.
- The [Chrome extension](apps/extension/README.md) signs in the Realtor with Google and accepts manual entry of a Zillow listing URL, property ID, bedrooms, bathrooms, and square footage. It allows Zillow listing URLs and lists onboarded Buyers with active pairings. The selected Household receives the property in **Homes sent to you** on Buyer Home. The dev deploy publishes a configured unpacked Chrome artifact when its Cognito client is enabled.
- A Realtor can also open **Pipeline → Buyer → Send a home**. The web form takes a Zillow listing URL, the property address, home details, and an optional HTTPS photo URL the Realtor has permission to share. Both paths use the same pairing checks and deduplicate by property within the Household.
- Buyer Home and the Realtor’s **Homes** tab use the supplied address and photo. The Realtor’s **Deal** tab shows a banner when the offer address matches exactly one sent home with a photo, ignoring case and spacing. Older entries may lack either field. Zillow remains the outbound listing link.
- Buyer Home defaults to **Best matches** and offers **Newest**. Best matches uses the signed-in Buyer’s saved reactions, clearly identifiable preferred cities or ZIP codes, and bedroom and bathroom minimums. Cards explain available matches. Every sent home remains visible, and listings without a ranking difference use send time.
- The invitation and setup flow provides the pairing for messaging and listing delivery. The legacy `apps/api/scripts/seed-preview-pairing.ts` utility remains available for older dev fixtures.

## Get Ready, reactions, and tours

These features are live on dev.

### Get Ready checklist

1. A Realtor opens **Pipeline**, selects an onboarded Buyer, and uses the **Get Ready checklist** in Overview or Documents.
2. Use **Record signed agreement** to confirm that the Buyer Agency Agreement was signed externally. Then use **Record pre-approval** when pre-approval or proof of funds has been received, or **Waive for tours** to let the Buyer tour before providing it. A waiver does not count as receiving pre-approval. Record it as received later when it arrives.
3. The active primary Realtor’s confirmations store who recorded each step and when. Completing both requirements atomically advances the Household from **Get Ready** to **Search & Tour** and writes a stage-history event with the reason and the confirmations at the time. Buyer Home shows the checklist, current stage, and reason for the move. Confirmation records do not include document files. A Dropbox account is unnecessary for this milestone.

### Listing reactions and tour requests

1. On a Zillow listing sent to their Household, the Buyer can select **Love**, **Maybe**, or **Pass**, change the choice, or select it again to clear it. Reactions are saved per Buyer and listing. They are available during Get Ready.
2. **Request a tour** opens once the active Household journey reaches Search & Tour or later and has a recorded agreement. A paused journey blocks new requests. Buyers can optionally include availability. The current limit is one request per listing per Household.
3. The paired Realtor opens the pending tour from Realtor Today and chooses **Confirm a time** or **Decline**, with a written reply. The Buyer sees the resulting status and reply on the listing card. Replies and availability are in-app text. Calendar booking and external notifications are future work.

## Realtor Pipeline and Buyer workspace

Live on dev. The public walkthrough retains the sample pipeline summary.

- The shared Realtor navigation links Today, Pipeline, and Messages from signed-in Realtor screens and keeps Pipeline highlighted in Buyer detail. Cards come from the Realtor’s active primary pairings and are grouped by persisted stage, with separate buckets for paused journeys and legacy Households without a stage. Buyers enter the board when they accept their invitation. Cards show a real deadline, tour request, unread message, or readiness step when available. Empty stages use compact lanes.
- Open a card to reach `/realtor/households/:householdId`. **Overview** shows shared preferences and the Get Ready checklist. **Documents** shows the agreement and pre-approval confirmations. **Homes** lists Zillow properties sent by that Realtor, reactions from Household members, and scoped tour requests and replies. **Messages** opens the Household’s existing conversation.
- Checklist confirmations still use the same transaction and journey rules. Buyer detail updates its stage after the confirmation, and returning to Pipeline shows the card under Search & Tour. The old readiness bookmark redirects to Documents in Buyer detail.
- The signed-in Pipeline requires the Realtor role and an active primary pairing. Other Realtors cannot read the Buyer workspace or its tour requests or conversation. Pending setup shows the stage and status while preferences, listing details, and messages remain unavailable.

## Realtor Today and tour follow-up

- Signed-in Realtor Today derives the queue from current Household state. It features the earliest overdue or imminent deadline, lists incoming tour requests, unread messages, and Get Ready checklists, and groups upcoming Deal deadlines by date under Week ahead. Each item opens the relevant listing, conversation, or checklist in Buyer detail. Replying to a tour, reading a conversation, or advancing the checklist clears its item. The public walkthrough keeps the sample experience.
- **Buyer follow-up** groups activity by active Household. Cards explain pending tours, the latest buyer reply if it is still unanswered and within seven days, and distinct sent homes with current Love reactions recorded within seven days. They link to the tour, conversation, or sent homes using the existing workspace permissions.
- A Realtor confirmation includes the date and time plus a reply. Both portals display the confirmed time in the viewer’s local time zone. Old text-only confirmations can have a time added from the Buyer workspace.
- After the scheduled time, the Buyer can share feedback about the home. The Realtor can see it and record a private next step. The API applies Household and role checks to these actions and leaves the private note out of Buyer responses.

## Brand, offers, and dev demo buyers

- **TurnNorth** is the product name across the marketing site, Buyer and Realtor portals, invite emails, docs, and Chrome extension. The npm workspaces use `@turnnorth/*`. Existing AWS physical resource names, Cognito scopes, Chrome extension ID, and browser session identifiers retain their previous values for compatibility.
- In **Pipeline → Buyer → Deal**, choose **Make an offer** once the Household reaches Search & Tour. Enter the address, optional amount, and key dates. The app advances the Household to Make an Offer when an offer starts and to Under Contract when it is accepted. A lost offer returns the Household to Search & Tour and stays in offer history. Signing takes place externally.
- On an accepted offer, the inspection, financing, and closing dates become shared tasks. They default to Buyer, Lender, and Title ownership. The Realtor can change the owner, mark a task complete, or reopen it on the Deal tab. Buyer Home shows the same checklist. The task uses the date already saved on the deal.
- Today shows outstanding overdue Deal tasks and those due within seven days, plus applicable offer expirations. Each item links directly to the buyer’s Deal tab. Completing a task clears its deadline from Today. Reopening it restores the deadline if it falls in the same Today window.
- The dev-only `apps/api/scripts/seed-demo-buyers.ts --dev --apply <realtor-email>` seeder creates ten fictional, clearly labeled buyer Households for one existing Realtor. It includes sample readiness states, preferences, messages, listing reactions, tour requests and feedback, offers, and deadlines. Fixture identities use example.test addresses and do not have Google logins.

## Implementation map

| Area | Code and behavior |
| --- | --- |
| Web | React 18, TypeScript, Vite, and React Router in `apps/web`. [App.tsx](apps/web/src/App.tsx) owns guarded routes. [session.ts](apps/web/src/session.ts) owns the OAuth round trip. The feature UI lives in [onboarding](apps/web/src/onboarding/), [HouseholdReadiness.tsx](apps/web/src/portal/HouseholdReadiness.tsx), and [ListingActions.tsx](apps/web/src/portal/ListingActions.tsx). |
| API | Express under `/api/v1`, with `/health` at the root. [Household onboarding](apps/api/src/routes/householdOnboarding.ts), [readiness](apps/api/src/routes/householdReadiness.ts), and [listing actions](apps/api/src/routes/listingActions.ts) expose the core workflows. [Household access](apps/api/src/repo/householdAccess.ts) verifies Buyer membership and the primary Realtor’s active pairing for readiness and tour operations. |
| Persistence | DynamoDB stores users and roles, invitations, Household memberships and pairing locks, versioned onboarding data, journey and stage history, sent listing snapshots, per-Buyer reactions, and tour requests and replies. Messages use a separate DynamoDB table. |
| Shared code | [packages/shared](packages/shared/) owns DynamoDB keys, the seven-stage journey template and transition rules, the tour gate, listing identity, and cross-app types. |
| Infrastructure | Terraform manages CloudFront and S3 for the same-origin site, ECS Fargate Express Mode for the API, the ECS/SQS worker, DynamoDB, and Cognito. GitHub Actions deploys with OIDC. The extension uses a separate Cognito client and restricted API scope. |

### API entry points

All paths below are relative to `/api/v1`.

| Flow | Routes |
| --- | --- |
| Session | `POST /auth/google`, `POST /auth/refresh`, `POST /auth/logout`, `GET /users/me` |
| Invitations | `GET/POST /households/invites`, `POST /households/invites/:inviteId/resend`, `GET /households/invites/:inviteId/household`, `GET /invites/:token`, `POST /invites/:token/accept` |
| Buyer setup | `GET /buyer/household`, `PATCH /buyer/household/onboarding`, `GET /journey/template` |
| Messaging | `GET /threads`, `GET/POST /threads/:id/messages`, `POST /threads/:id/read` |
| Zillow | `GET /extension/buyers`, `POST /extension/listings`, `POST /realtor/listings`, `GET /buyer/feed` |
| Realtor Today | `GET /realtor/today`, with optional `include=follow-ups` |
| Realtor Pipeline | `GET /realtor/pipeline`, `GET /realtor/households/:householdId`, `GET /realtor/households/:householdId/tours`, `GET /threads/:id` |
| Readiness | `GET /buyer/households/:householdId/readiness`, `GET/PATCH /realtor/households/:householdId/readiness` |
| Reactions and tours | `GET /households/:householdId/listing-actions`, `PUT /households/:householdId/feed/:listingId/reaction`, `POST /households/:householdId/feed/:listingId/tour`, `GET /realtor/tours`, `PATCH /realtor/tours/:householdId/:listingId`, `PUT /households/:householdId/feed/:listingId/tour/feedback`, `PUT /realtor/tours/:householdId/:listingId/next-step` |

## Verification

- The deployed self-invite and dual-role release passed live API and sign-in entry-point checks. The browser walkthrough used simulated Google sign-in. The user confirmed that same-account sign-in and messaging work in dev.
- For the Get Ready and tour release, `npm run build`, `npm run typecheck`, and all 72 tests passed. Chrome exercised the checklist, persistent reactions, the locked and unlocked tour button, and Realtor confirmation through the local API with an in-memory DynamoDB fixture. [Workflow tests](apps/api/test/listingWorkflow.test.ts)
- Dev deployment smoke checks confirmed the new API commit at CloudFront. The deployed web bundle passed the checklist-to-confirmed-tour walkthrough against a local API fixture.
- To test on dev, use a fresh Household or one still at Get Ready. Send a Zillow home before recording checklist completion. Verify that the Buyer can react but cannot request a tour, then record the signed agreement and pre-approval or waiver. Request a tour as the Buyer and reply from Realtor Today. Both sides can use the same Google email.

- The Pipeline release passed all 73 tests and the deployed web bundle passed a Chrome walkthrough against a local API fixture, including message sending and moving a card to Search & Tour. CloudFront reported the new API commit after rollout.

- The Today and tour follow-up release passed the build, typecheck, and 75 tests. Chrome verified exact queue destinations, clearing all three item types, and the same confirmed tour time in both portals against a local API fixture through the deployed web bundle.

- The TurnNorth release passed a clean workspace install, build, typecheck, and all 75 tests. Chrome verified the deployed branding and Deal flow with a local API fixture. Dev seed verification found 10 labeled Households and 5 deadlines in the seven-day Today window.

## Next work

1. Extend the Deal workflow with contract tasks, contingency tracking, and closing milestones.
2. Add post-onboarding preference editing, Realtor-facing reaction summaries, and a richer listing model.
3. Extend the Buyer journey after Search & Tour with persisted tasks and history, due dates, and Deal milestones.
4. Add document storage and signing as a separate integration. Messaging attachments, event-driven notifications, and calendar integration remain follow-ups.

### Buyer rules to carry forward

- The seven stages are Get Started, Get Ready, Search & Tour, Make an Offer, Under Contract, Closing, and Home! Paused and Ended are relationship states. A lost Deal can return the Buyer to Search & Tour while retaining history.
- Preferences and the listing feed belong to the Household. Each signer and listing reaction belongs to an individual. Financial uploads are private by default. Draft listings and Realtor-private notes stay outside Buyer responses.
