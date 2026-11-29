# True North: Realtor & Home Buyer Portal. Functional Specification

**Version:** 0.3 (Draft, 2026-11-29: households, MVP scope, journey/pipeline/ranking/matching)
**Status:** For product validation
**Companion doc:** [[True North - Technical Spec]]
**Lineage:** Auth, role model and pairing model are intentionally the same as Sustain (Athlete→Buyer, Coach→Realtor, Care Team→Firm Agent, Admin→Admin).

---

## 1. Purpose

True North is a web portal where a **Realtor** and their **Home Buyer** work together in one place, **from search to close**. The Buyer always sees where they are in the buying process and what comes next; the Realtor always sees which of their clients needs them today. The Realtor curates homes and sends documents; the Buyer reviews homes, states what they want, signs documents, and talks to their Realtor. Over time the product learns what each Buyer responds to (4D) and which Realtor is strongest for which search (4E).

### 1.1 Buyer-facing capabilities (the four pillars)

1. **E-signature**: receive, review, and electronically sign documents.
2. **Listings feed**: a news-feed of homes the Realtor sends, collected by the Realtor with a browser extension.
3. **Preferences & criteria**: the Buyer states what they are looking for; the Realtor sees and can refine it.
4. **Messaging**: chat between Buyer and Realtor.

### 1.2 Non-goals (MVP)
- Not an MLS/IDX search engine. Buyers do not freely browse listings; the Realtor curates.
- No mortgage origination, no submitting offers to listing agents, and no running escrow/closing. True North **tracks** the journey through close (stages, Deals, key dates) and collects signatures, but the transaction itself happens with the listing agent, lender and title company.
- No native mobile apps (responsive web only; PWA later).
- No marketplace/finder for matching buyers to realtors (mirrors Sustain "Phase 2+" finder).

---

## 2. Personas & Cardinality

| Persona | Sustain analogue | Description |
|---|---|---|
| **Buyer** | Athlete | Person (or couple) looking to buy a home. Owns their preferences, signs documents, chats. |
| **Realtor** | Coach | Licensed agent. Primary coordinator and billing owner. Curates listings, sends documents, manages buyers. |
| **Firm Agent** | Care Team Member | Another agent/staff at the Realtor's firm (co-agent, transaction coordinator, assistant). Scoped access to a buyer. Post-MVP UI, but modeled from day one. |
| **Admin** | Admin | True North staff: users, pairings, firms, billing, audit, global templates. |

### 2.1 Cardinality rules
- **MVP: 1 Buyer ↔ 1 active Realtor.** A Realtor has many Buyers (1:N).
- **Designed for 1 Buyer ↔ X Realtors, all in one Firm.** The data model stores pairings as many-to-many and a Firm entity groups Realtors. A single config value (`maxActiveRealtorsPerBuyer`, default `1`) enforces the MVP limit, so raising it needs no migration.
- A Buyer cannot be paired with Realtors from **different firms** at the same time (it would break document and data-sharing boundaries).
- Within a Firm, one Realtor is the **Primary** (owns the relationship, receives billing attribution); others are **Secondary** with permission flags.
- **Households:** the Realtor works with a **Household**, not an individual. A solo buyer is a household of one; co-buyers (e.g., spouses) are members of the same Household and share its pairing, feed, preferences, documents and thread. Each member signs as themselves. Household is the core data unit from MVP; the add-a-co-buyer UI is Phase 2. UI copy continues to say "Buyer".

---

## 3. Roles, Permissions & Privacy Boundaries

### 3.1 Permission matrix (MVP)

| Capability | Buyer | Realtor (Primary) | Firm Agent | Admin |
|---|---|---|---|---|
| Sign in with Google | ✔ | ✔ | ✔ | ✔ |
| View own profile/preferences | ✔ | n/a | n/a | ✔ (support) |
| Edit preferences | ✔ | ✔ (suggest/edit, tracked) | ✔ if granted | – |
| Pin / send listings | – | ✔ | ✔ if granted | – |
| View & react to feed | ✔ | ✔ (sees reactions) | ✔ | view-as |
| Send documents for signature | – | ✔ | ✔ if granted | – |
| Sign documents | ✔ | countersign if required | – | – |
| Chat with Buyer | ✔ | ✔ | ✔ if granted | read-only via audited view-as |
| Invite Buyer | – | ✔ | – | ✔ |
| Manage pairings/firms | – | – | – | ✔ |
| Manage global templates | – | – | – | ✔ |
| Billing | – | ✔ (own) | – | ✔ |

### 3.2 Privacy boundaries (must-have)
- **Realtor-private notes** on a buyer or listing are never visible to the Buyer (analogue of Sustain's clinician-only thread).
- **Buyer-private data:** financial details uploaded by the Buyer (pre-approval letter, proof of funds) are visible only to the Realtor they are explicitly shared with; Buyer can revoke.
- **Cross-buyer isolation:** a Realtor can never see another Realtor's buyers unless in the same Firm AND granted access.
- **Visibility controls (Sustain "suppression" analogue):** Realtor can hide specific feed items from a Buyer (draft pins) until "Send".
- Every cross-user data access is written to the audit log.

### 3.3 Fair housing guardrails
- Preference fields are restricted to objective, property-related criteria (price, beds, baths, size, location areas, features, commute). **No protected-class attributes** (race, religion, familial status, etc.).
- Free-text preference notes are shown to the Realtor only as entered; the system does **not** use free text for automated matching/ranking.
- **Feed ranking (4D)** may learn from a Buyer's own behavior, but only over objective property features; it orders and never hides, and is explainable to the Buyer.
- **Realtor–Buyer matching (4E)** uses only the Buyer's stated objective search criteria and Realtor performance data; human decides; disparate-impact audits required.
- Neighborhood "quality" scoring (crime, schools) is out of scope in MVP to avoid steering risk.
- Admin-maintained blocked-phrase warning on free-text fields (soft warning, not block).
- Legal review required before launch, specifically including ranking and matching (see Open Questions).

---

## 4. Key User Journeys

### 4.1 Realtor onboarding
1. Signs in with Google → lands in realtor onboarding.
2. Completes profile: name, license number + state, brokerage/firm, photo, bio, phone.
3. Creates or joins a **Firm** (create new, or accept an invite from the Firm owner; Admin can attach). A Realtor who skips this gets an automatic one-person Firm.
4. Accepts Terms/consent; if their Firm doesn't already pay, starts the Firm's Stripe subscription ($50/seat/month; trial optional).
5. Installs the **browser extension** (guided; checks for connection).
6. Invites first Buyer.

### 4.2 Buyer invite & pairing
1. Realtor enters Buyer email + name (+ optional note) → system creates `Pairing(status=invited)` and sends an email with a single-use invite link (expires in 14 days).
2. Buyer opens link, signs in with Google (email must match the invite OR Buyer confirms a different Google email, which Admin/Realtor can approve).
3. Buyer completes onboarding: profile, consent (data sharing with the named Realtor/Firm, e-sign disclosure, terms, use of activity to personalize their feed), then preferences wizard. Buyer lands on Home with the stage tracker at **Get Started → Get Ready**.
4. Pairing becomes `active`; Realtor is notified.
5. Edge cases: invite expired → Realtor resends; Buyer already exists (paired elsewhere) → blocked per cardinality rule, Admin intervention; Buyer self-signs-up with no invite → lands in "Waiting for your Realtor" state; Realtor can claim by email, or Admin pairs.

### 4.3 Realtor pins and sends a listing
1. Realtor browses any listing site, opens a listing page.
2. Clicks the extension icon → panel shows parsed listing (address, price, beds/baths, sqft, photo, source URL), plus **Buyer picker** (single or multiple), note field, tags.
3. Realtor clicks **Pin** (saves to the Realtor's library, optionally attached to buyer as *draft*) or **Pin & Send** (appears in Buyer feed and triggers notification).
4. Buyer sees the item in the feed; can react (❤️ Love / 👍 Maybe / 👎 Pass with optional reason), comment, request a showing, or open the original source link.
5. Realtor sees reactions and comments on the pin; reactions feed back into suggested preference refinements ("Buyer passed on 3 homes with no garage. Add 'garage' as a must-have?").

### 4.4 Document signing
1. Realtor picks a Buyer → **Send document**: upload PDF, or choose from Firm/global template; choose signers (Buyer, co-buyer, Realtor countersign), signing order, due date, message.
2. Realtor places signature/initial/date/text fields (provider editor) and sends.
3. Buyer gets email + in-app notification, opens **Documents → To sign**, reviews, and signs (draw/type/upload signature, initials, fields).
4. Each party receives the completed PDF + certificate of completion; stored in the **Document Vault** for both.
5. Realtor can remind, void, or resend; Buyer can decline with a reason.

### 4.5 Preferences
1. Buyer completes wizard at onboarding; can edit any time.
2. Realtor sees a read view with change history, may propose edits (Buyer approves) or edit directly if Buyer allowed it.
3. Preferences are used to (a) show Realtor a **match indicator** on each pinned listing, (b) generate suggestions (never auto-send).

### 4.6 Messaging
Buyer opens **Messages** → 1:1 thread with Realtor. Text, attachments, listing/document references (link-chips), read receipts, unread badges, email fallback notification if unread after N minutes.

## 4A. Experience Principles

True North is only as successful as it is usable. Every screen is judged against these:

1. **Always show where you are.** A Buyer never has to wonder what stage they're in, what's next, or what they'll be asked to sign. A Realtor never has to wonder which client needs them today.
2. **One next action.** Every screen leads with a single primary action ("Sign your buyer agreement", "Reply to Maria"). Everything else is secondary.
3. **No surprises on documents.** Buyers see every document coming, in plain language, before it arrives.
4. **The Realtor's day, not the Realtor's database.** The Realtor's default view is a prioritized "what needs you" queue, not a list of records.
5. **Learn, don't nag.** The product gets smarter from what Buyers actually do, and explains why. No dark patterns, streaks or guilt.
6. **Mobile first for Buyers.** Most Buyers will live on their phone; the tracker, feed, signing and chat must be excellent at 380 px wide.

---

## 4B. The Buyer Journey: Search to Close

### 4B.1 Journey stages (default template)

Every Household is always in exactly one stage. Stages are a **Firm-configurable template**; the default is below (document names use Arizona/ARMLS examples and must be confirmed with a practicing Realtor, then generalized per state).

| # | Stage | What's happening | Buyer will sign | Buyer will upload / acknowledge | Typical exit trigger |
|---|---|---|---|---|---|
| 1 | **Get Started** | Account, consents, preferences | E-sign disclosure, Terms | – | Consents done + preferences ≥ minimum |
| 2 | **Get Ready** | Financing and representation | **Buyer Agency Agreement** | Pre-approval letter (or proof of funds), wire-fraud advisory | Buyer agreement completed (+ pre-approval uploaded, or Realtor override) |
| 3 | **Search & Tour** | Feed, reactions, tours | – | – | Realtor starts an offer on a listing |
| 4 | **Make an Offer** | Drafting, submitting, negotiating | Purchase contract, counteroffers / addenda, lead-based paint disclosure (pre-1978 homes) | Earnest money receipt | Offer accepted (→ 5) or not accepted (→ back to 3) |
| 5 | **Under Contract** | Inspection, appraisal, financing, title | Seller disclosure acknowledgment, inspection notice / repair request (AZ: BINSR), HOA document acknowledgment | Inspection report, appraisal, loan approval | Contingencies cleared (or deal cancelled → back to 3) |
| 6 | **Closing** | Final walkthrough, signing at title, funding | (Closing documents are signed at title/escrow, outside True North; tracked as checklist items) | Closing disclosure reviewed (checkbox) | Recording confirmed by Realtor |
| 7 | **Home!** | Keys, celebration, records | – | – | Terminal (vault stays available) |

Plus two off-track states shown alongside the tracker, not as stages: **Paused** (Buyer took a break) and **Ended** (pairing ended).

### 4B.2 Deals: offers are first-class

Stages 4–6 happen against a specific home. A **Deal** links a Household to one listing and carries: offer status (drafting / submitted / countered / accepted / not accepted / withdrawn / cancelled / closed), offer price, and **key dates** (acceptance, inspection period end, appraisal deadline, financing deadline, close of escrow). A Household can have several Deals over time (lost offers, a cancelled contract); only one is "active." Losing a Deal moves the Household back to Search & Tour with the history kept and a supportive message ("This one didn't work out. Your Realtor is on it. Here's what's new.").

True North **tracks** offers and contracts and collects signatures on them; it still does **not** submit offers to listing agents or run escrow (see 1.2).

### 4B.3 The stage tracker (Buyer)

The tracker is the first thing a Buyer sees on Home, and it appears in compact form on every Buyer screen.

- **Desktop:** a left-to-right row of arrow-shaped (chevron) steps. Completed steps show a check; the current step is highlighted and slightly larger; future steps are muted but readable. A loop-back arrow is drawn from Make an Offer to Search & Tour when a Deal was lost, so the Buyer sees it as a normal path, not a failure.
- **Mobile:** a compact bar ("Step 3 of 7 · Search & Tour") with a thin progress line; tap to expand into a swipeable horizontal strip of the same chevrons.
- **Under each step:** "You'll sign" (document names with a short plain-English explainer, e.g. "Buyer Agency Agreement: confirms [Realtor] represents you and how they're paid") and "You'll provide" (uploads).
- **Tap a step → stage detail:** a checklist of what happens in that stage, each item labeled with who owns it (**You**, **Your Realtor**, **Lender**, **Title/Escrow**), its status, and any due date. Buyer-owned items link straight to the action (sign, upload, review).
- **"What's next" card** directly under the tracker: one primary action and one sentence of context ("Sign your buyer agreement so you can start booking tours. Takes about 5 minutes.").
- **Key dates** (Under Contract): a mini timeline under the tracker with countdowns ("Inspection period ends in 3 days").
- **Celebrations:** a moment of delight on entering Under Contract and Home! (tasteful, skippable).

### 4B.4 How stages advance

- **Automatic triggers** move the stage when the data says so (consents done, buyer agreement completed, Deal marked accepted, close recorded). Each trigger is a rule in the stage template.
- **Realtor can always move a Household** forward or back manually, with an optional note. The Buyer is notified with a friendly, plain-language explanation.
- **Stage-gated actions:** "Request a tour" is enabled from Search & Tour onward and only with a completed Buyer Agency Agreement (FR-FEED-12). Future gates are configurable.
- Every stage change is recorded (who, when, from, to, trigger) and becomes training data for 4D.

### 4B.5 Buyer Home (revised)
Top to bottom: stage tracker → What's next card → New homes since last visit (from the feed) → Documents to sign → Unread messages → Your Realtor card. The preference completeness meter moves into Get Started's checklist.

---

## 4C. The Realtor Experience: 20–30 Clients at Once

A Realtor typically carries 20–30 active Households spread across every stage. The Realtor app has three ways in: **Today** (what needs me now), **Pipeline** (where everyone is), and the **Client workspace** (everything about one Household).

### 4C.1 Today (default landing)

A prioritized queue of items that need the Realtor, rebuilt continuously. Each item shows the client, why it's here, and **one primary action** that can be done inline.

| Group (in priority order) | Examples | Primary action |
|---|---|---|
| **Deadlines** | Inspection period ends in < 72 h; financing deadline tomorrow; document due today | Open deal / message client |
| **Waiting on you** | Tour request; message unanswered > 4 h; Buyer declined a document; preference change to review | Reply / schedule / review |
| **Hot signals** | Buyer loved 2+ homes today; reopened the same listing 3+ times; commented on a home | Message / suggest a tour |
| **Waiting on the Buyer** | Unsigned document > 48 h; pre-approval not uploaded in Get Ready | One-tap nudge (rate limited) |
| **Going quiet** | No Buyer activity for 7 days in Search & Tour; stuck in a stage longer than the firm norm | Check in / send new homes |

- Items can be **done**, **snoozed** (until tomorrow / a date), or **dismissed** with a reason.
- Every item has a **"Why is this here?"** line; priority rules are transparent and Firm-tunable.
- A **Week ahead** strip above the queue shows key dates across all clients for the next 7 days.
- **Morning brief email** (opt-in, Realtor's time zone): the top items and today's key dates.

### 4C.2 Pipeline

- **Board view:** one column per stage (matches the Buyer tracker exactly); one card per Household with name, price band and areas, days in stage, next key date, and attention badges (unread, unsigned, hot, quiet). Dragging a card to another column moves the stage (with confirmation and Buyer notification).
- **List view:** a sortable table of the same Households.
- **Filters** (combinable, on both views): stage; needs attention (any / type); days in stage; last Buyer activity; key date within N days; price range; area / zip; property type; pre-approved yes/no; tags; lead source.
- **Saved views** ("Under contract this week", "Quiet buyers", "Phoenix 85254"), plus search by name.
- **Stage counts** in each column header, with a small "avg days in stage" stat.

### 4C.3 Client workspace (revised from FR-RT-2)
Header shows **the same tracker the Buyer sees** plus Realtor-only checklist items and notes. Tabs: Overview, Listings (feed + per-person reactions), **Insights** (4D.5), Documents, Deals (offers and key dates), Messages, Preferences, Notes, Settings.

---

## 4D. Personalized Feed Ranking (ML)

### 4D.1 Goal
Help each Buyer find the right home faster and stay engaged, by ordering their feed according to what they actually respond to. Success metrics: time to first Love, Love rate on sent homes, tours per home sent, and time from Search & Tour to accepted offer.

### 4D.2 Behavior rules
- Default feed sort is **"Top picks for you"**; Buyers can switch to Newest or Price at any time, and can turn personalization off.
- **Ranking orders; it never hides.** Every home the Realtor sends stays in the feed.
- **Fresh sends are never buried:** new items always carry the New badge and appear in a "New since your last visit" strip at the top, whatever their rank.
- **Explainable:** each ranked card can show "Why this is near the top" in plain language ("3 beds, under $450k, has a pool: like homes you loved").
- **Co-buyers:** the Household ranking blends members' behavior; a per-person view comes later.

### 4D.3 Signals and features
- **Explicit signals:** reactions and reason chips, comments, tour requests, "Ask a question".
- **Implicit signals:** opening a listing, time on the detail page, photos viewed, revisits, clicking through to the source.
- **Cold start:** stated preferences (match score) until enough behavior exists.
- **Listing features used:** objective property attributes only: price, price per sqft, beds, baths, sqft, lot, year built, type, HOA, catalog features, area/zip as a category, and (later) commute time to the Buyer's stated addresses.
- **Never used:** demographic or census data, school ratings, crime data, any protected-class attribute or proxy, the Buyer's free-text notes, names or photos (fair housing, 3.3).

### 4D.4 Encouraging the Buyer (without manipulation)
- Gentle prompts tied to progress: "React to 3 new homes to sharpen your picks."
- Progress is shown through the stage tracker, not points or streaks.
- Notifications highlight top-ranked new sends ("Your Realtor sent 4 homes. 1 looks like a strong match.").

### 4D.5 Realtor Insights (learned vs. stated)
A Realtor-only panel per Household showing what the Buyer **actually** responds to next to what they **said** ("Says 4 beds; loves 3-bed homes with a pool under $450k in 85254"). Gaps become one-tap preference proposals to the Buyer and guide what the Realtor sends next.

### 4D.6 Phasing
- **MVP:** capture all interaction events from day one; v0 ranker per Household (simple, explainable weights learned from that Household's own reactions, blended with match score); Insights panel v0.
- **Phase 2:** cross-Household model trained offline on many Buyers' behavior (still objective listing features only), A/B tested against v0.
- **Phase 3:** suggest homes the Realtor hasn't sent yet (requires an MLS data feed).

---

## 4E. Realtor–Buyer Matching (Phase 3, data starts on day one)

### 4E.1 Goal
Inside a Firm, recommend which Realtor should take a new Buyer, based on who has a proven track record with the kind of home that Buyer is looking for (e.g. one Realtor consistently closes single-family homes under $500k in 85254).

### 4E.2 Realtor fingerprint
Built only from platform activity and outcomes:
- **Where and what they close:** zips/areas, price bands, property types, new construction vs. resale.
- **How they work:** homes sent per Buyer, Love rate on their sends, tours to offer, offer acceptance rate, median days per stage, median reply time, document turnaround.
- **Outcomes:** Search-to-close rate, post-close Buyer rating.
- **Capacity:** active Households now vs. their norm.
Realtors can see their own fingerprint.

### 4E.3 Matching rules
- **Buyer side uses stated, objective search criteria only:** areas, price band, property type, timeline, financing readiness. Never demographics, names, language, photos, household composition or any protected-class proxy.
- **Output:** a ranked shortlist of 2–3 Realtors with reasons ("Closed 6 homes in 85254 in this price band this year"). A Firm owner or the Buyer chooses; **no auto-assignment** in the first version.
- **Fairness to Realtors:** new Realtors get a fair share of leads (exploration), capacity caps prevent piling on top performers, and lead distribution is reported to the Firm owner.
- **Audit:** periodic disparate-impact review of recommendations and outcomes by area; legal review before launch.

### 4E.4 Data dependency
Matching needs real outcomes. That is why the MVP records stage changes, Deals and their outcomes, and interaction events from day one, even though matching ships in Phase 3.

---

## 5. Functional Requirements by Module

### 5.1 Authentication & Account (FR-AUTH)
- **FR-AUTH-1** Google OAuth login for all personas (via Cognito federation, same as Sustain).
- **FR-AUTH-2** Role assignment: Buyer by invite or default self-signup; Realtor via self-signup + (optional) Admin verification flag; Firm Agent by Firm invite; Admin by Admin only.
- **FR-AUTH-3** Realtor license verification: captured at onboarding; `verified` flag set by Admin (manual in MVP). Unverified Realtors may use the product but are marked as such to Admin.
- **FR-AUTH-4** Session management: token refresh, secure logout, 30-day refresh validity.
- **FR-AUTH-5** Account lifecycle: active, suspended, deactivated, deleted (Admin controlled; user can request deletion).
- **FR-AUTH-6** Multi-role: a user may hold more than one role (e.g., Realtor who is also a Buyer); a role switcher in the header selects the active context. (Same as Sustain.)
- **FR-AUTH-7** Optional MFA for Realtors/Admin.

### 5.2 Pairing & Firms (FR-PAIR)
- **FR-PAIR-1** Realtor can invite a Buyer by email; invite is single-use, expires in 14 days, can be revoked/resent.
- **FR-PAIR-2** Pairing statuses: `invited`, `active`, `paused`, `ended`.
- **FR-PAIR-3** Enforce `maxActiveRealtorsPerBuyer` (default 1) transactionally.
- **FR-PAIR-4** Ending a pairing: either party or Admin can end; Buyer data is retained for the Buyer; Realtor loses access immediately; documents already signed remain in both vaults per retention policy.
- **FR-PAIR-5** Reassign Buyer to another Realtor (Admin, or Firm owner within a Firm) with handoff summary; Buyer is notified and must re-consent to the new Realtor. Realtor-private notes **follow the Buyer** to the new Realtor, each labeled with its original author.
- **FR-PAIR-6** Firm entity: name, address, logo, brokerage license, owner(s). Firm owner can invite/remove Realtors and Firm Agents.
- **FR-PAIR-7** Per-Firm-Agent permissions on a Buyer: `canViewBuyer`, `canPinListings`, `canSendDocuments`, `canMessage`, `canViewFinancials`.

### 5.3 Listings Feed (FR-FEED)

**Realtor side**
- **FR-FEED-1** Browser extension (Chrome first, then Edge/Safari/Firefox) captures: source URL, address, price, beds, baths, sqft, lot size, year built, property type, HOA, status (active/pending/sold), primary photo + additional photo URLs, description, MLS number if present.
- **FR-FEED-2** Parser strategy: structured data (JSON-LD / OpenGraph) first, site-specific adapters second (MVP: ARMLS/Flexmls, then Zillow), manual edit fallback. The Realtor can correct any field before saving. **Add by URL** in the web app: paste a URL and complete a short manual form (no server-side scraping).
- **FR-FEED-3** Pin to **Library** (Realtor-private), then **Send** to one or many Buyers. "Pin & Send" is a single action.
- **FR-FEED-4** Dedupe: same listing (normalized address/MLS id/URL) for the same Buyer is not re-added; Realtor is told and may "bump" it instead.
- **FR-FEED-5** Realtor note per send (visible to Buyer) + private note (Realtor-only).
- **FR-FEED-6** Realtor web app has a **Listings** area: Library, per-Buyer feed view, edit/unsend/archive, bulk send, tags/collections (e.g., "Weekend tour").
- **FR-FEED-7** Match indicator: each listing shows how many of the Buyer's must-haves/nice-to-haves it satisfies (objective fields only; see 3.3).
- **FR-FEED-8** Status refresh: a scheduled job re-checks the source URL (best effort) to flag "price changed" or "no longer available"; Realtor can also manually refresh.

**Buyer side**
- **FR-FEED-9** Feed sorted **Top picks for you** by default (4D; Newest and Price available) with a "New since your last visit" strip, cards: hero photo, price, address, beds/baths/sqft, Realtor note, match badge, "New" badge. Filters: Unseen, Loved, Maybe, Passed, All ("Loved/Passed" = my reaction; "New" and Unseen are per person); sort by top picks/newest/price.
- **FR-FEED-10** Listing detail page: photo gallery, facts, Realtor note, map (static), link to original source (opens in new tab), reactions, comment thread per listing (visible to the Realtor).
- **FR-FEED-11** Reactions: Love / Maybe / Pass (+ optional reason chips: price, location, layout, condition, other). Reversible. **Per person:** each Household member reacts independently; the Realtor sees each member's reaction (e.g., "Maria ❤️ / Dev 👎 layout").
- **FR-FEED-12** Actions: **Request a tour**, **Ask a question** (jumps to Messages with listing chip). **Tour gate:** Request a tour is disabled until the Household has a *completed* envelope flagged as the Buyer Agency Agreement; the button explains why and links to the document (supports post-2024 NAR practice of a written buyer agreement before touring; confirm current rules with counsel).
- **FR-FEED-13** Buyer cannot add their own listings in MVP (Phase 2: "Suggest a home" link-submit that Realtor approves).
- **FR-FEED-14** Notifications: new-listing push in-app, email digest (immediate / daily / off, per Buyer setting).

### 5.4 Documents & E-signature (FR-DOC)
- **FR-DOC-1** Realtor can upload PDF (max 25 MB) or create from a template.
- **FR-DOC-2** Templates: **Global (Admin-provisioned)**, **Firm**, **Personal**. Admin can publish a global template to all Realtors (same idea as Sustain's global admin-provisioned questionnaire).
- **FR-DOC-3** Signers: Buyer(s), Realtor, optional external signer by email (e.g., spouse not on platform) in Phase 2. Signing order: parallel or sequential.
- **FR-DOC-4** Field types: signature, initials, date signed, text, checkbox, dropdown.
- **FR-DOC-5** Signing experience: review → consent to e-sign disclosure (once) → complete fields → finish. Works on mobile browsers. Save-and-resume for partially complete signing.
- **FR-DOC-6** Envelope statuses: `draft`, `sent`, `viewed`, `partially_signed`, `completed`, `declined`, `voided`, `expired`.
- **FR-DOC-7** Reminders: Realtor-configurable (default: 2 days, 5 days, due date); manual "remind now" rate-limited.
- **FR-DOC-8** Completion: final PDF with embedded signatures + **Certificate of Completion** (signer identities, timestamps, IPs, event trail) stored immutably; emailed to all parties.
- **FR-DOC-9** **Document Vault** (both personas): all documents by status (To sign / Waiting on others / Completed / Declined/Voided), searchable, downloadable.
- **FR-DOC-10** Buyer can upload supporting docs (pre-approval, ID, proof of funds) to a **Buyer Uploads** folder and choose to share with Realtor (default: not shared until chosen).
- **FR-DOC-11** Void/correct: Realtor can void an in-flight envelope; completed documents cannot be edited (a new envelope supersedes).
- **FR-DOC-12** Legal: ESIGN Act / UETA consent capture, per-signer intent-to-sign, tamper-evident sealed PDF, retention ≥ 7 years (configurable per state/brokerage).
- **FR-DOC-13** Provider strategy: MVP integrates a third-party e-signature provider behind an internal abstraction (see tech spec); the portal UI is branded True North and uses embedded signing.

### 5.5 Preferences & Criteria (FR-PREF)
- **FR-PREF-1** Wizard + editable profile, sections:
  - **Budget:** min/max price, target monthly payment (optional), down payment (optional, financial-private), pre-approval status/amount (financial-private).
  - **Property:** type (single-family, condo, townhome, multi-family, land), beds (min), baths (min), sqft range, lot size, year built range, stories, new construction vs resale.
  - **Location:** one or more areas (cities, zip codes, neighborhoods, or drawn map region in Phase 2), max commute to up to 2 addresses (Phase 2), proximity preferences (e.g., near transit).
  - **Features:** each tagged **Must-have / Nice-to-have / Don't want**: garage, parking spaces, pool, yard, basement, A/C, laundry in unit, office space, accessibility features, view, pets allowed, etc. Extensible list managed by Admin.
  - **Timeline:** target move-in date, urgency, lease end date (optional), currently renting/owning.
  - **Notes:** free text, shown to the Realtor only.
- **FR-PREF-2** **Versioning:** each save creates a version with who/when; Realtor can see "what changed".
- **FR-PREF-3** Realtor may *propose* changes (Buyer accepts/rejects) or, if the Buyer has allowed, edit directly (tracked and notified).
- **FR-PREF-4** Realtor sees a summary card per Buyer and can compare listings against it (FR-FEED-7).
- **FR-PREF-5** Suggestions from behavior (e.g., repeated Pass reason) shown to the Realtor as prompts, never auto-applied.
- **FR-PREF-6** Financial fields flagged private-by-default and visible to Realtor only if Buyer toggles share.
- **FR-PREF-7** Fair-housing constraints per 3.3.

### 5.6 Messaging (FR-MSG)
- **FR-MSG-1** 1:1 thread per active pairing (Buyer ↔ Primary Realtor). Optional Firm thread (Buyer + all permitted Firm Agents) when multi-agent is enabled.
- **FR-MSG-2** Text, emoji, attachments (images/PDF up to 10 MB, virus-scanned), link chips (listing, document) that deep-link.
- **FR-MSG-3** Delivery & read receipts, typing indicator (nice-to-have), unread counts in nav.
- **FR-MSG-4** Real-time delivery in-app; if unread after 15 minutes, send email notification with a "reply in portal" link (no message body in email by default, configurable).
- **FR-MSG-5** Search within thread.
- **FR-MSG-6** History persists after a pairing ends: Buyer retains read-only history of their thread; Realtor retains read-only per policy.
- **FR-MSG-7** Realtor-private notes live in a separate Notes area, not in the thread.
- **FR-MSG-8** Moderation: Admin can view threads only via audited, reason-required "view-as".

### 5.7 Notifications (FR-NOTIF)
- In-app notification center with read/unread.
- Email for: invite, new listing(s), document to sign / signed / declined, reminder, unread message.
- Preferences per user: immediate, daily digest, off, per category.
- (Later) SMS/push.

### 5.8 Realtor Today, Pipeline & Client Workspace (FR-RT)
- **FR-RT-1** **Today** is the Realtor's default landing: prioritized attention queue grouped as Deadlines, Waiting on you, Hot signals, Waiting on the Buyer, Going quiet (4C.1); each item has one inline primary action, a "why is this here" reason, and done / snooze / dismiss.
- **FR-RT-2** **Week ahead** strip of key dates across all clients; opt-in **morning brief** email.
- **FR-RT-3** **Pipeline** board (columns = journey stages) and list views with combinable filters (stage, attention type, days in stage, last activity, key date window, price, area/zip, type, pre-approved, tags, lead source), saved views, search, stage counts (4C.2).
- **FR-RT-4** Moving a card between columns changes the Household's stage (confirm + Buyer notification).
- **FR-RT-5** **Client workspace** shows the Buyer's tracker plus Realtor-only tasks; tabs Overview, Listings, Insights, Documents, Deals, Messages, Preferences, Notes, Settings (4C.3).
- **FR-RT-6** Activity timeline per Household (views, reactions, signatures, messages, stage changes).
- **FR-RT-7** Attention rules are transparent and tunable per Firm (thresholds such as "unanswered > 4 h", "quiet > 7 days").

### 5.9 Buyer Home & Journey (FR-BUY, FR-JRNY)
- **FR-BUY-1** Home: stage tracker → What's next card → New homes → Documents to sign → Unread messages → Your Realtor card (4B.5).
- **FR-BUY-2** Nav: Home, Homes (feed), Documents, Preferences, Messages, Profile/Settings. Compact tracker visible on every Buyer screen.
- **FR-JRNY-1** Every Household is in exactly one stage of its Firm's stage template (default: Get Started, Get Ready, Search & Tour, Make an Offer, Under Contract, Closing, Home!), plus Paused/Ended states.
- **FR-JRNY-2** Stage tracker: left-to-right chevrons on desktop; compact "Step n of 7" bar expanding to a swipeable strip on mobile; completed/current/future states; loop-back arrow after a lost Deal (4B.3).
- **FR-JRNY-3** Each stage lists **You'll sign** and **You'll provide** with plain-language explainers, and a checklist with owner (You / Your Realtor / Lender / Title), status and due date.
- **FR-JRNY-4** Stages advance by template triggers or by the Realtor manually (with note); Buyer is notified in plain language; every change is recorded.
- **FR-JRNY-5** **Deals:** a Household can have multiple Deals (one active), each tied to a listing with offer status, price and key dates; losing a Deal returns to Search & Tour with history.
- **FR-JRNY-6** Key-date countdowns appear under the tracker during Under Contract and drive Realtor Deadlines.
- **FR-JRNY-7** Stage templates (stages, documents, checklist items, triggers, gates) are Firm-configurable from a global default; MVP ships the default only.

### 5.9A Feed Ranking (FR-RANK)
- **FR-RANK-1** Default sort Top picks for you; Buyer can switch sort or turn personalization off.
- **FR-RANK-2** Ranking orders, never hides; fresh sends always surface in "New since your last visit".
- **FR-RANK-3** Plain-language "why this is near the top" per card.
- **FR-RANK-4** Signals: explicit (reactions, reasons, comments, tours) and implicit (opens, dwell, photos viewed, revisits, source clicks); cold start from preferences.
- **FR-RANK-5** Features limited to objective property attributes; excluded data per 4D.3.
- **FR-RANK-6** Realtor Insights panel: learned vs. stated preferences, with one-tap preference proposals (4D.5).
- **FR-RANK-7** All interaction events captured from MVP day one.

### 5.9B Realtor–Buyer Matching (FR-MATCH, Phase 3)
- **FR-MATCH-1** Realtor fingerprint from areas, price bands, types, working patterns, outcomes and capacity (4E.2); visible to the Realtor.
- **FR-MATCH-2** Recommend 2–3 Realtors in the Firm for a new Buyer with reasons; human chooses; no auto-assignment initially.
- **FR-MATCH-3** Buyer inputs limited to stated objective criteria; fairness to Realtors (exploration, capacity caps); disparate-impact audits; legal review.

### 5.10 Admin Platform (FR-ADM)
- **FR-ADM-1** Dashboard: users by role, active pairings, pending invites, documents sent/completed, signing turnaround, extension installs, MRR.
- **FR-ADM-2** Users: search, view, role change, suspend/deactivate/delete, force re-auth, "view-as" (read-only, audited, reason required).
- **FR-ADM-3** Pairings: create/end/reassign, resolve "why can't X see Y", enforce cardinality override with reason.
- **FR-ADM-4** Firms: create, edit, merge, assign owners.
- **FR-ADM-5** Global templates: upload/publish/unpublish document templates; manage preference feature catalog (the extensible feature list).
- **FR-ADM-6** Realtor verification queue (license check).
- **FR-ADM-7** Billing: Stripe subscription visibility, coupons, trial extensions, dunning status.
- **FR-ADM-8** Audit log viewer with filters and export.

### 5.11 Billing (FR-BILL)
- **FR-BILL-1** Monthly subscription is always charged to the **Firm**. A solo Realtor is a firm of one. Paid via Stripe Checkout + Billing Portal; only the Firm owner sees billing.
- **FR-BILL-2** **$50 per seat per month**, no limit on Buyers. Seats are Realtors and Firm Agents; assistants are free. Adding or removing a seat is prorated. Subscription lapse puts the Firm's Realtors in read-only; Buyers keep access to their own data, vault, and history.

### 5.12 Audit & Data (FR-AUDIT)
Audit: logins, role switches, pairing changes, listing sends, document events (create/send/view/sign/void/download), preference changes, admin actions, view-as sessions, data export/delete requests.
Data: Buyer can export their data (JSON + PDFs) and request deletion (subject to document retention).

---

## 6. Site Map

### Global
`/login`, `/auth/callback`, `/invite/:token`, `/onboarding`, `/profile`, `/settings` (notifications, privacy/consent, connected extension), `/notices` (terms, privacy, e-sign disclosure), `/help`

### Buyer (`/buyer/*`)
- `/buyer/home` (stage tracker + What's next)
- `/buyer/journey`, `/buyer/journey/:stage` (stage detail + checklist)
- `/buyer/homes`, `/buyer/homes/:listingId`
- `/buyer/documents` (tabs: To sign, Waiting, Completed, My uploads), `/buyer/documents/:envelopeId`, `/buyer/documents/:envelopeId/sign`
- `/buyer/preferences`
- `/buyer/messages`
- `/buyer/realtor` (Realtor profile + firm)

### Realtor (`/realtor/*`)
- `/realtor/today` (default)
- `/realtor/pipeline` (board / list, saved views)
- `/realtor/clients/:householdId` (tabs: Overview, Listings, Insights, Documents, Deals, Messages, Preferences, Notes, Settings)
- `/realtor/listings` (Library, Collections)
- `/realtor/documents` (all envelopes), `/realtor/documents/new`, `/realtor/templates`
- `/realtor/messages` (inbox across buyers)
- `/realtor/firm` (members, invites)
- `/realtor/billing`, `/realtor/profile`, `/realtor/extension` (install & status)

### Admin (`/admin/*`)
`/admin/dashboard`, `/admin/users`, `/admin/pairings`, `/admin/firms`, `/admin/templates`, `/admin/catalog`, `/admin/verification`, `/admin/billing`, `/admin/audit-logs`

---

## 7. System Behaviors Often Missed

- **Empty states:** Buyer with no listings sees "Your realtor will send homes here. Meanwhile, tell us what you're looking for," linking to Preferences.
- **Unsent drafts:** Pinned-but-unsent listings never appear to Buyers or in unread counts.
- **Listing link rot:** if a source URL fails, keep the snapshot (facts + stored photo thumbnails) and show a "Source unavailable" badge.
- **Snapshot vs live:** a pinned listing shows the data as of pin time plus a "last checked" timestamp; price changes show a diff chip.
- **Time zones:** all timestamps stored UTC; display in user time zone.
- **Concurrent edits to preferences:** last-write wins with version history; conflicts show a diff.
- **Realtor leaves firm / account suspended:** Buyers are put in "Reassignment needed" state; Admin/Firm owner notified; Buyer data intact.
- **Signature integrity:** an envelope's document is locked once sent; changes require void + resend.
- **Accessibility:** WCAG 2.1 AA, including the signing flow.
- **Copyright:** listing photos are displayed via stored thumbnails/hotlinks with attribution and source link; see Tech Spec for approach and open legal question.

---

## 8. Non-Functional Requirements (summary)
- **Availability** 99.9% target; **latency** p95 < 500 ms for API reads; messaging delivery < 2 s.
- **Security:** encryption in transit/at rest (KMS), least privilege IAM, WAF, rate limiting, per-resource authorization checks, tenant (firm) isolation.
- **Compliance posture:** not HIPAA. Treat as sensitive PII/financial data: ESIGN/UETA, CCPA/state privacy, GLBA-style safeguards for financial docs, SOC 2-aligned controls. Fair Housing review.
- **Scale target:** 0 → 10,000+ users without replatforming (serverless).
- **Browsers:** current Chrome, Safari, Edge, Firefox; extension Chrome/Edge MV3 first.

---

## 9. MVP vs Later

**Goal of the MVP (decided 2026-11-29):** a working, demonstrable product built by Sunny + Claude, heavily reusing Sustain code, to show a prospective backer. If it lands, fund and scale. Scope is therefore "the core loop, real and end to end," not "every feature, thin."

**Core loop:** Realtor invites Buyer → Buyer sets preferences → Buyer signs the buyer agreement (tracker moves to Search & Tour) → Realtor captures listings and sends them → feed ranks to the Buyer's taste → Buyer reacts and requests a tour → they message → Realtor starts a Deal and the tracker walks through to Home! — with the Realtor working all of it from Today and Pipeline.

**MVP (demo build):**
- Google sign-in; Buyer, Realtor, minimal Admin (seed scripts/CLI instead of a full admin UI).
- Firm of one for every Realtor; Households with one member in the UI.
- Invite + accept flow; onboarding consents; preferences wizard + edit (versions saved, no diff UI).
- **Listing capture:** Chrome extension with **ARMLS/Flexmls** adapter (first), **Zillow** adapter, and a generic JSON-LD/OpenGraph fallback. Captures facts + **hero image** (stored as a thumbnail with source credit/link). Plus **"Add by URL"** in the web app: paste a listing URL and fill a short form (address, price, beds, baths, sqft, optional photo URL). No MLS data feed.
- **Buyer journey:** default 7-stage template, stage tracker (desktop chevrons + mobile bar), stage checklists with "You'll sign / You'll provide", auto triggers + manual Realtor moves, **Deals with key dates**.
- **Realtor Today** queue (rules-based attention, done/snooze) + Week ahead strip; **Pipeline** board + list with core filters (stage, attention, days in stage, last activity, key dates).
- Feed with per-person reactions, comments, match badge, New/Unseen, **Top picks v0 ranking** + "why" line; **interaction event capture**; Insights panel v0.
- Messaging: 1:1 thread, attachments, **polling (10–15 s)**, email if unread.
- E-sign via provider in **test mode** for the demo: upload PDF, place fields, sign, completion → vault.
- **Tour gate:** "Request a tour" is enabled only after the Buyer Agency Agreement envelope is completed (see FR-FEED-12).
- Email + in-app notifications (immediate only).
- **Billing deferred** until funding: entitlement middleware present but always "active" *(default; confirm)*.

**Phase 1.5 (post-demo, pre-beta):** Stripe $50/seat, AV scanning, firm agent invites/permissions, templates (firm/global), WebSocket real-time, Redfin/Realtor.com adapters, admin UI, data export/deletion flows, legal review closure.

**Phase 2:** cross-Household ranking model + A/B, Firm-editable stage templates, morning brief email, full Pipeline filters and saved views, multi-agent per Buyer UI, co-buyers, external signers, map-based area drawing, commute criteria, tour scheduling & calendar sync, SMS/push, Buyer "suggest a home," Edge/Safari/Firefox extension, digest emails, saved-search auto-suggestions for Realtor, PWA/mobile.

**Phase 3:** **in-firm Realtor–Buyer matching (4E)**, realtor finder/marketplace, offer & transaction timeline, lender/inspector collaborators, MLS/IDX (RESO Web API) integrations.

## 10. Open Questions
1. ~~Billing owner~~ **Resolved 2026-11-29:** Firm is always the billing owner; $50/seat/month.
2. **E-sign build vs buy:** confirm using a provider (Dropbox Sign/DocuSign/Documenso) vs native implementation. Native is cheaper per envelope but carries legal/audit burden.
3. **State-specific forms:** will True North supply them (e.g., via zipForm/brokerage forms) or just handle whatever PDFs Realtors upload?
4. **Listing data/legal:** scraping listing pages and re-displaying photos may violate site ToS/copyright/MLS rules. Is the position "Realtor-initiated, user-side capture of pages they are viewing, storing a link and minimal facts"? Needs counsel.
5. **Buyer self-signup without invite:** allow, or invite-only?
6. **Brokerage compliance:** are there brokerage record-retention rules (varies by state, often 3–7 years) that set our retention defaults?
7. **Multi-realtor future:** will additional Realtors always be in the same Firm (assumed), or could a buyer split across firms?
8. **Branding:** per-firm white-labeling (logo/colors) in MVP?
9. **Messaging:** keep all comms in-portal only, or also SMS bridging?
10. **Data retention** for messages, listings, and inactive Buyers.
11. **Stage template:** confirm the default stages, documents per stage and Arizona form names with a practicing Realtor; decide how to generalize per state.
12. **Ranking & matching legal review:** fair-housing counsel sign-off on 4D features and 4E matching rules; consent wording for using activity data.
13. **Matching data threshold:** how many closed Deals per Firm before recommendations are trustworthy enough to show.
