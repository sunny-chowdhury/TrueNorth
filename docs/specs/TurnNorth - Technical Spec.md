# TurnNorth: Technical Specification

**Version:** 0.2 (Draft, data model revised 2026-11-29; see §19 Decision Log)
**Status:** For engineering review
**Companion doc:** [[TurnNorth - Functional Spec]]
**Baseline:** Reuses the Sustain codebase (Express API in a container, Cognito + Google, DynamoDB single-table, React SPA, Terraform) so auth, pairing and infra patterns carry over. **Runtime: Amazon ECS on Fargate via ECS Express Mode** (decided 2026-11-29; Sustain's App Runner is closed to new customers and frozen). **No Lambda.**

---

## 1. Summary of Decisions

| Area | Decision | Notes |
|---|---|---|
| Frontend | React 18 + TS + Vite, React Query, Zustand, React Router, shadcn/ui + Tailwind, RHF + Zod | Same as Sustain |
| Backend | Node 20 + Express in a container on **ECS Fargate (Express Mode)**: `api` service behind the Express-Mode ALB, `worker` service consuming SQS; Zod shared schemas | Express app and middleware reused from Sustain; App Runner replaced |
| Auth | Cognito User Pool, Google federation, custom `role` attr; JWT authorizer | Same as Sustain, plus multi-role and a PKCE flow for the extension |
| Data | DynamoDB single-table (`main`) + separate `messages`, `audit` tables | No timeseries table needed |
| Real-time | **MVP: REST polling (10–15 s).** Target: WebSockets on the `api` service through the ALB (§6) | Chat + feed/doc live updates |
| E-signature | **Third-party provider behind an adapter** (default: Dropbox Sign embedded signing; DocuSign/Documenso swappable) | Native implementation deferred |
| Extension | Chrome/Edge **Manifest V3**, TypeScript, built with Vite/CRXJS | Safari/Firefox later |
| Files | S3 + KMS, presigned URLs, ClamAV scan in the `worker` (Phase 1.5) | |
| Billing | Stripe subscriptions | |
| IaC / CI | Terraform, GitHub Actions | |
| Region | us-east-1 | |

Key difference from Sustain: journey/pipeline engine, event capture for ranking and future matching, no HIPAA scope; replaced with ESIGN/UETA evidence requirements, fair-housing guardrails, and firm-based tenancy.

---

## 2. System Architecture

```
 ┌──────────────┐   ┌────────────────────┐
 │ React SPA    │   │ Chrome/Edge MV3    │
 │ (3 personas) │   │ Extension (Realtor)│
 └──────┬───────┘   └─────────┬──────────┘
        │ HTTPS               │ HTTPS (Bearer JWT)
        ▼                     ▼
 ┌────────────────────────────────────────┐
 │ CloudFront (+WAF)  one origin domain    │
 └───────┬───────────────────┬─────────────┘
   static│                   │ /api/*
         ▼                   ▼
   S3 (SPA)        ALB (created by ECS Express Mode, HTTPS)
                           │
                           ▼
              ECS service `api` (Fargate, Express app)
              JWT verified in-app (jose + Cognito JWKS, as Sustain)
              domain modules: auth, users, pairings, firms, preferences,
              listings, feed, journey, deals, documents, signing,
              messages, notifications, events, admin
                           │
   ┌──────────┬────────────┼───────────────┬───────────────┬──────────────┐
   ▼          ▼            ▼               ▼               ▼              ▼
 DynamoDB   DynamoDB     DynamoDB        S3 uploads     Secrets Mgr    Firehose
 main       messages     audit           (KMS)          (Stripe, e-sign) → S3 analytics

 Async (no Lambda):
 api publishes domain events → EventBridge bus "truenorth-events"
   └─ rules → SQS queues (journey, attention, ranking, notify, signing) + DLQs
        → ECS service `worker` (same image, `node dist/worker.js`)
 EventBridge Scheduler → SQS: attention sweep (hourly), doc reminders,
   invite expiry, unread-message email, listing refresh (flagged off)
 Webhooks: Stripe, e-sign provider → ALB → api (signature-verified) → event
 Signing completion: worker job (fetch PDF + certificate → S3 Object Lock → vault → notify), idempotent
```

### 2.1 Principles
Managed containers (no servers to patch), event-driven, stateless APIs, defense in depth, least privilege, **authorize on every resource** (never trust the path/params), idempotent webhooks/commands, cost-conscious.

---

## 3. Auth, Roles & Pairing (shares Sustain's model)

### 3.1 Cognito
- User pool `truenorth-users-{env}`, email username attr, Google IdP, hosted UI domain, MFA optional (recommended for Realtor/Admin).
- Custom attribute `custom:roles` is **not** trusted for authorization on its own. It's a hint for the client. The **authoritative roles live in DynamoDB** (`USER#id / METADATA.roles[]`), loaded into request context by middleware (cached per task for 60 s). This supports multi-role users and instant revocation.
- Token validity: access/id **15 min**, refresh 30 days. Web app uses the **refresh-cookie pattern** (11.5): access token in memory only, refresh token in an httpOnly cookie. **Refresh token rotation** enabled on the web client (requires Cognito Essentials tier).

### 3.2 Pre-token-generation / post-confirmation triggers
- **No Cognito Lambda triggers.** The `USER#` item is created by the server-side login exchange (`POST /auth/google`), which holds the ID token and its verified email. Request middleware only looks users up by Cognito `sub` (GSI2 `COGNITO#sub`); Cognito access tokens carry no email claim, so users are never created from one. Invites are never consumed at sign-in (Cognito doesn't see the OAuth `state` param).
- **Invite redemption:** the SPA keeps the invite token in `sessionStorage` through the Google round-trip, then calls `POST /invites/:token/accept`. That handler creates the Household (if needed), the Member item and the Pairing in one TransactWrite (see 3.4).
- Default role: `BUYER` if invite present or no role; Realtor via the `/signup/realtor` entry (`state=realtor`), flagged `unverified`. `ADMIN` only set by existing Admin.

### 3.3 Authorization middleware (shared)
```ts
// Resolves: user, roles, activeRole (from header X-Active-Role, validated ∈ roles)
requireRole(...roles)
// Resource guards (all read DynamoDB; results cached per request)
assertHouseholdAccess(ctx, householdId, perm) // Household member | active Pairing realtor | firm agent w/ ACCESS grant | admin
assertEnvelopeAccess(ctx, envelopeId, mode) // signer | creator | firm agent w/ perm | admin
assertThreadAccess(ctx, threadId)        // participants only; admin only through view-as
```
`assertHouseholdAccess` rule set:
1. `HH#h / MEMBER#<ctx.userId>` exists → allow (with buyer-view filters).
2. Pairing exists with `status=active` and `realtorId = ctx.realtorId` → allow per pairing `permissions`.
3. Firm member with an `HH#h / ACCESS#<ctx.userId>` grant → allow per grant `permissions`.
4. Admin with a live `ViewAs` session (reason, TTL 30 min, read-only) → allow read.
5. Else 403 (and audit on denied cross-user attempts).

### 3.4 Households, pairing & cardinality enforcement
- **Household is the unit of work.** A Realtor pairs with a Household, not an individual. A solo buyer is a household of one. Each person keeps their own `USER#` item, consents, and signer identity; pairing, feed, preferences, notes, tours, vault and envelopes hang off `HH#h`. UI copy still says "Buyer".
- Config: `PLATFORM#CONFIG / maxActiveRealtorsPerBuyer = 1` (applies per Household; overridable per Firm and per Household by Admin). Effective max is resolved before the transaction.
- Accepting/creating an active pairing runs a **DynamoDB TransactWrite**:
  1. Put `HH#h / PAIRING#r#<pairingId>` (new record per pairing; ended pairings stay as history) **and** an active-lock item `HH#h / ACTIVE#r` (condition: `attribute_not_exists(PK)`) so the same Realtor can't hold two active pairings on one Household. The lock is deleted when the pairing ends, which lets the same Realtor re-pair later.
  2. Update `HH#h / PAIRING_STATE`: `SET activeCount = if_not_exists(activeCount, :0) + :1, firmId = :firmId` with condition `(attribute_not_exists(activeCount) OR activeCount < :max) AND (attribute_not_exists(firmId) OR firmId = :firmId)`.
  3. Update Realtor's `activeBuyerCount` (for billing/limits).
  Raising `max` from 1 to N requires **no schema change**.
- **Ending a pairing:** if `activeCount = 1`, guarded update (`condition activeCount = :1`) sets `activeCount = 0` and `REMOVE firmId, primaryRealtorId`; otherwise plain decrement (`condition activeCount > :1`). Same transaction marks the Pairing `ended` and deletes `ACTIVE#r`.
- **Primary designation:** exactly one `role=PRIMARY` per Household, enforced by `PAIRING_STATE.primaryRealtorId` with `attribute_not_exists(primaryRealtorId)` on set. (Replaces the separate `PRIMARY_PAIRING` item.)
- **Reassignment within a Firm:** Realtor-private notes (`RNOTE#`) **follow the Household** to the new Realtor; each note keeps its `authorId` and is shown with the author. Pairing, threads and envelopes from the prior Realtor are ended/read-only per policy; the Household re-consents to the new Realtor (FR-PAIR-5).
- **Permissions:** one `Permissions` type is used by both secondary Pairings and firm `ACCESS#` grants (see 4.4).

### 3.5 Invite flow
- `POST /pairings/invites` (Realtor): create `INVITE#<tokenHash>` item (store only SHA-256 hash of a 256-bit random token), `email`, `realtorId`, `firmId`, `expiresAt` (TTL 14 d), `status`, optional `householdId` (for adding a co-buyer to an existing Household, Phase 2).
- Email via SES with link `/invite/<token>`; single-use; consumed by `POST /invites/:token/accept` (3.2), which conditionally flips `status` from `pending` to `accepted` inside the pairing transaction.
- Email-mismatch (Google email ≠ invite email): invite goes to `needs_approval`; Realtor approves in UI.

---

## 4. Data Model (DynamoDB)

### 4.1 Tables
- `truenorth-main-{env}`: single table, PK/SK, GSI1, GSI2, TTL `expiresAt`, PITR, KMS CMK.
- `truenorth-messages-{env}`: append-only chat, PK/SK, TTL optional, PITR, KMS, **Streams on** (NEW_IMAGE).
- `truenorth-audit-{env}`: PK/SK, TTL (7 y), PITR, KMS.
- `truenorth-ws-{env}`: WebSocket connections (`PK=USER#id, SK=CONN#connId`, TTL 2 h; GSI by connId).

### 4.2 Main table entity catalog

| Entity | PK | SK | GSI1PK / GSI1SK | GSI2PK / GSI2SK | Key attributes |
|---|---|---|---|---|---|
| User | `USER#u` | `METADATA` | `EMAIL#e` / `USER#u` | `COGNITO#sub` / `USER#u` | name, email, roles[], status, cognitoSub |
| Household | `HH#h` | `PROFILE` | – | `FIRM#f` / `HH#h` | displayName, timezone, onboardingStep, createdBy |
| Household member | `HH#h` | `MEMBER#u` | `USER#u` / `HH#h` | – | memberRole (OWNER/CO_BUYER), canSign, consentVersion/At, joinedAt |
| Realtor profile | `REALTOR#r` | `PROFILE` | `USER#u` / `REALTOR#r` | `FIRM#f` / `REALTOR#r` | userId, firmId, license{state,number}, verified, bio, stripe fields |
| Firm | `FIRM#f` | `PROFILE` | – | – | name, logo, brokerageLicense, ownerIds, config overrides |
| Firm member | `FIRM#f` | `MEMBER#userId` | `USER#u` / `FIRM#f` | – | firmRole (OWNER/REALTOR/AGENT/ASSISTANT) |
| **Pairing** | `HH#h` | `PAIRING#r#<pairingId>` | `REALTOR#r` / `HH#h#<pairingId>` | `STATUS#s` / `PAIRING#createdAt` | pairingId, firmId, role (PRIMARY/SECONDARY), status, permissions{}, createdAt, acceptedAt, endedAt |
| Active-pairing lock | `HH#h` | `ACTIVE#r` | – | – | pairingId (exists only while active) |
| Pairing state | `HH#h` | `PAIRING_STATE` | – | – | activeCount, firmId, primaryRealtorId, buyerAgreementEnvelopeId |
| Firm access grant | `HH#h` | `ACCESS#u` | `USER#u` / `ACCESS#HH#h` | – | permissions{}, grantedBy, grantedAt, expiresAt? |
| Invite | `INVITE#tokenHash` | `METADATA` | `REALTOR#r` / `INVITE#createdAt` | – | email, realtorId, firmId, status, expiresAt(TTL) |
| Preferences (current) | `HH#h` | `PREFS#CURRENT` | – | – | version, criteria{}, updatedBy |
| Preferences (version) | `HH#h` | `PREFS#V#<000123>` | – | – | snapshot, diff, changedBy, changedAt |
| Preference proposal | `HH#h` | `PREFPROP#<ts>` | – | – | proposedBy, patch, status |
| Listing (canonical) | `LISTING#hash` | `METADATA` | `MLS#<mlsId>` / `LISTING#hash` (sparse) | – | normalized address, sources[]{host,url,capturedAt,capturedBy}, mlsId, facts, photos[], snapshot, lastCheckedAt, status |
| Listing alias | `LISTING#hash` | `ALIAS#<host>#<urlHash>` | `ALIAS#<host>#<urlHash>` / `LISTING#hash` | – | url (fast "already pinned from this URL" lookup) |
| Library pin | `REALTOR#r` | `PIN#<ts>#<listingHash>` | `LISTING#hash` / `REALTOR#r` | – | listingHash, tags[], privateNote, collectionIds |
| Feed item | `HH#h` | `FEED#<listingHash>` | `LISTING#hash` / `HH#h` | `HH#h#SENT` / `<sentAt>` (**sparse: set only when sent**) | sentBy, sentAt, note, status(draft/sent/archived), snapshot, priceAtSend, matchScore, viewedBy{userId: ts} |
| Reaction | `HH#h` | `REACT#<listingHash>#<u>` | – | – | userId, reaction, reason, updatedAt (**per person**) |
| Feed read pointer | `USER#u` | `FEEDREAD#HH#h` | – | – | lastSeenSentAt (drives "New" badge + unseen count) |
| Listing comment | `HH#h` | `FEEDC#<listingHash>#<ts>` | – | – | authorId, text |
| Tour request | `HH#h` | `TOUR#<ts>` | `REALTOR#r` / `TOUR#<ts>` | – | listingHash, status |
| Document template | `TEMPLATE#t` | `METADATA` | `SCOPE#GLOBAL\|FIRM#f\|REALTOR#r` / `TEMPLATE#t` | – | name, s3Key, provider templateId, fields, version, published |
| Envelope | `ENVELOPE#e` | `METADATA` | `HH#h` / `ENVELOPE#createdAt` | `REALTOR#r` / `ENVELOPE#createdAt` | status, title, docKind (BUYER_AGREEMENT \| OTHER), s3Key(original), finalS3Key, providerEnvelopeId, dueDate, createdBy, householdId, realtorId |
| Envelope signer | `ENVELOPE#e` | `SIGNER#<order>#<userId\|email>` | `USER#u` / `ENVELOPE#e` | – | role, status, viewedAt, signedAt, ip (hashed+raw per policy), providerSignerId |
| Envelope event | `ENVELOPE#e` | `EVENT#<ts>#<n>` | – | – | type, actor, metadata |
| Journey state | `HH#h` | `JOURNEY` | – | `REALTOR#r#STAGE` / `<stageOrder>#<enteredAt>#HH#h` | templateId, stage, enteredAt, activeDealId, paused |
| Stage event | `HH#h` | `STAGEEV#<ts>` | – | – | from, to, trigger (rule id or MANUAL), actorId, note |
| Checklist item | `HH#h` | `TASK#<stage>#<id>` | – | – | title, owner (BUYER/REALTOR/LENDER/TITLE), status, dueAt, linkedEnvelopeId/fileId, realtorOnly |
| Deal | `HH#h` | `DEAL#<dealId>` | `LISTING#hash` / `DEAL#HH#h` | – | listingHash, status, offerPrice, keyDates{acceptedAt, inspectionEnd, appraisalBy, financingBy, closeOfEscrow}, outcome, closedPrice |
| Key date | `REALTOR#r` | `KEYDATE#<date>#<dealId>#<kind>` | – | – | householdId, kind (denormalized from Deal for Today / Week ahead) |
| Attention item | `REALTOR#r` | `ATTN#<group>#<priority>#<id>` | – | – | householdId, kind, reason, action, status (open/snoozed/done), snoozeUntil (materialized by the attention consumer) |
| Stage template | `TEMPLATE#STAGES#<id>` | `METADATA` | `SCOPE#GLOBAL\|FIRM#f` / `STAGES#<id>` | – | stages[]{key, label, order, signDocs[], provideDocs[], tasks[], exitTriggers[], gates[]} |
| Ranking model (v0) | `HH#h` | `RANKMODEL` | – | – | featureWeights{}, nEvents, updatedAt, version |
| Vault file | `HH#h` | `VAULT#<fileId>` | – | – | kind (SIGNED/UPLOAD), s3Key, sharedWithRealtor, uploadedBy |
| Notification | `USER#u` | `NOTIF#<ts>#<id>` | – | – | type, payload, readAt, TTL 90 d |
| Notification prefs | `USER#u` | `NOTIFPREFS` | – | – | per-category settings |
| Realtor note | `HH#h` | `RNOTE#<ts>` | – | – | authorId, text (never returned to Buyer role: enforced in repo layer; follows the Household on reassignment) |
| Subscription | `FIRM#f` | `SUBSCRIPTION` | `STRIPE#cus` / `SUB` | – | stripe ids, status, period, seatQuantity, priceId |
| Feature catalog | `CATALOG#FEATURES` | `FEATURE#key` | – | – | label, category, active (Admin managed) |
| Config | `PLATFORM#CONFIG` | `METADATA` | – | – | maxActiveRealtorsPerBuyer, retention, flags |
| ViewAs session | `VIEWAS#s` | `METADATA` | – | – | adminId, targetUserId, reason, expiresAt(TTL) |

**Access patterns (primary):**
1. Household's pairings → `PK=HH#h, SK begins_with PAIRING#`.
2. Realtor's households → GSI1 `REALTOR#r, begins_with HH#`.
3. User's households (buyer side) → GSI1 `USER#u, begins_with HH#`.
4. Firm's realtors/households → GSI2 `FIRM#f`.
5. Buyer feed (newest first, **drafts excluded by construction**) → GSI2 `HH#h#SENT` (ScanIndexForward=false).
6. Realtor's full per-household view incl. drafts → `PK=HH#h, SK begins_with FEED#`.
7. Dedupe / bump → `GetItem HH#h / FEED#<hash>`; bump = single update of `sentAt`.
8. Unseen count for a person → GSI2 `HH#h#SENT` with `sentAt > FEEDREAD.lastSeenSentAt`.
9. Reactions for a listing → `PK=HH#h, SK begins_with REACT#<hash>#`.
10. Who has this listing → GSI1 `LISTING#hash`. Already captured from URL → GSI1 `ALIAS#host#urlHash`. MLS match → GSI1 `MLS#id`.
11. Household's envelopes → GSI1 `HH#h`; Realtor's → GSI2 `REALTOR#r`; Signer's pending → GSI1 `USER#u`.
12. Pending invites by realtor → GSI1 `REALTOR#r, begins_with INVITE#`.
13. Firm-agent grants for a user → GSI1 `USER#u, begins_with ACCESS#`.
14. Notifications → `USER#u, begins_with NOTIF#`.
15. Realtor Pipeline (board) → GSI2 `REALTOR#r#STAGE` (grouped client-side by stage; ≤ ~50 items per Realtor).
16. Realtor Today → `PK=REALTOR#r, SK begins_with ATTN#` (open items); Week ahead → `SK between KEYDATE#<today> and KEYDATE#<today+7>`.
17. Household's Deals → `PK=HH#h, SK begins_with DEAL#`; journey history → `begins_with STAGEEV#`.

### 4.3 Messages table
| PK | SK | Attributes |
|---|---|---|
| `THREAD#<threadId>` | `MSG#<ulid>` | senderId, text, attachments[], refs[{type:LISTING\|DOC,id}], createdAt, clientMsgId |
| `THREAD#<threadId>` | `META` | participants[], type (BUYER_REALTOR / BUYER_FIRM), householdId, lastMessageAt, preview |
| `USER#<u>` | `THREADREAD#<threadId>` | lastReadMsgId, readAt (per-user read pointer, cheaper than per-message readBy) |
| `HH#<h>` | `THREADIDX#<threadId>` | for listing a household's threads |

ThreadId = `hp_<householdId>_<pairingId>` for the primary thread; all Household members are participants. Idempotent send via `clientMsgId` (conditional put).

### 4.4 TypeScript shared types (excerpt)
```ts
export enum UserRole { BUYER='BUYER', REALTOR='REALTOR', FIRM_AGENT='FIRM_AGENT', ADMIN='ADMIN' }
export enum PairingStatus { INVITED='invited', ACTIVE='active', PAUSED='paused', ENDED='ended' }
export enum PairingRole { PRIMARY='PRIMARY', SECONDARY='SECONDARY' }
export enum EnvelopeStatus { DRAFT='draft', SENT='sent', VIEWED='viewed', PARTIAL='partially_signed',
  COMPLETED='completed', DECLINED='declined', VOIDED='voided', EXPIRED='expired' }
export enum Reaction { LOVE='love', MAYBE='maybe', PASS='pass' }

export interface Permissions {          // shared by secondary Pairings and firm ACCESS grants
  canView: boolean; canPinListings: boolean; canSendDocuments: boolean; canMessage: boolean;
  canViewFinancials: boolean; canEditPreferences: boolean;
}

export interface Household {
  householdId: string; displayName: string; firmId?: string; timezone: string;
  members: { userId: string; memberRole: 'OWNER'|'CO_BUYER'; canSign: boolean }[];
}

export interface Reaction {             // one per person per listing
  householdId: string; listingHash: string; userId: string;
  reaction: Reaction; reason?: 'price'|'location'|'layout'|'condition'|'other'; updatedAt: string;
}

export interface Pairing {
  pairingId: string; householdId: string; realtorId: string; firmId: string;
  role: PairingRole; status: PairingStatus;
  permissions: Permissions;
  createdAt: string; acceptedAt?: string; endedAt?: string; endedReason?: string;
}

export interface BuyerPreferences {
  version: number;
  budget: { min?: number; max?: number; targetMonthly?: number;
            downPayment?: number /* private */; preApprovalAmount?: number /* private */; };
  property: { types: PropertyType[]; bedsMin?: number; bathsMin?: number;
              sqft?: [number?, number?]; lot?: [number?, number?]; yearBuilt?: [number?, number?];
              newConstruction?: 'only'|'include'|'exclude' };
  location: { areas: { kind:'city'|'zip'|'neighborhood'; value:string; state?:string }[];
              commute?: { address:string; maxMinutes:number; mode:'drive'|'transit' }[] };
  features: Record<string /* catalog key */, 'must'|'nice'|'avoid'>;
  timeline: { moveInBy?: string; urgency?: 'asap'|'3mo'|'6mo'|'flexible'; currentSituation?: 'renting'|'owning'|'other' };
  notes?: string;                       // realtor-visible free text; excluded from matching
  sharing: { financialsSharedWithRealtor: boolean; realtorMayEditDirectly: boolean };
}

export interface Listing {
  hash: string;                         // sha256(normalized line1 + unit + zip); URL is NOT part of identity
  sources: { host: string; url: string; capturedAt: string; capturedBy: string }[];
  address: { line1: string; unit?: string; city: string; state: string; zip: string; lat?: number; lng?: number };
  facts: { price?: number; beds?: number; baths?: number; sqft?: number; lotSqft?: number;
           yearBuilt?: number; propertyType?: PropertyType; hoaMonthly?: number;
           status?: 'active'|'pending'|'sold'|'unknown'; mlsId?: string; features?: string[] };
  photos: { url: string; s3Key?: string; credit?: string }[];
  description?: string;
  lastCheckedAt?: string;
}
```

---

## 5. API Specification (v1)

Conventions follow Sustain: REST, `/api/v1`, JSON, cursor pagination (`limit`, `cursor`), Zod validation, error format `{ error: { code, message, details? } }`, `Idempotency-Key` header on POSTs that create/send (listings send, envelope send, message send, invite). Header `X-Active-Role` selects persona for multi-role users.

### 5.1 Auth & Users
```
GET   /health                        public
POST  /auth/google                   public   { code, redirectUri, codeVerifier, nonce, intent? } → server-side code exchange (confidential client); sets refresh cookie; returns access token + user
POST  /auth/refresh                  cookie   reads __Secure-tn_rt; returns new access token + user; rotates refresh cookie
POST  /auth/logout                   auth     Cognito RevokeToken + clear cookie
POST  /realtime/ticket               auth     single-use WebSocket ticket (30 s)
POST  /auth/extension/token          public   PKCE code exchange for extension (see 7.2)
GET   /users/me                      auth     → User + profiles + roles + pairing summary
PATCH /users/me                      auth
POST  /users/me/consents             auth     { type: TERMS|PRIVACY|ESIGN_DISCLOSURE|DATA_SHARING, version }
POST  /users/me/export               auth     data export job
DELETE /users/me                     auth     deletion request
```

### 5.2 Pairing, Firms
```
POST   /pairings/invites                    Realtor    { email, name, note? }
GET    /pairings/invites                    Realtor
POST   /pairings/invites/:id/resend|revoke  Realtor
POST   /pairings/invites/:id/approve        Realtor    (email mismatch)
GET    /invites/:token                      public     preview (realtor name, firm), no PII leak
POST   /invites/:token/accept               auth       redeem: creates Household/Member/Pairing in one transaction
GET    /households                          Realtor    list (cursor); filter status
GET    /households/:householdId                     Buyer self | Realtor | FirmAgent | Admin
GET    /households/:householdId/pairings        same
PATCH  /pairings/:pairingId                 Realtor(pause/permissions) | Buyer(end) | Admin
POST   /pairings/:pairingId/end             Buyer | Realtor | Admin
POST   /admin/pairings                      Admin      create/reassign { householdId, realtorId, role, override? }
GET    /firms/:firmId                       Firm member | Admin
PATCH  /firms/:firmId                       Firm owner | Admin
POST   /firms/:firmId/members               Firm owner  invite agent
DELETE /firms/:firmId/members/:userId       Firm owner | Admin
GET    /realtors/:realtorId/public          Buyer paired | Firm | Admin   (profile card)
```

### 5.3 Preferences
```
GET   /households/:householdId/preferences                 current
PUT   /households/:householdId/preferences                 Buyer (or Realtor if sharing.realtorMayEditDirectly); body = full doc + baseVersion (optimistic lock)
GET   /households/:householdId/preferences/versions        history w/ diffs
POST  /households/:householdId/preferences/proposals       Realtor → Buyer review
POST  /households/:householdId/preferences/proposals/:id/accept|reject   Buyer
GET   /catalog/features                            auth   (feature catalog)
```
Financial fields stripped from responses unless caller is Buyer self or `sharing.financialsSharedWithRealtor && canViewFinancials`.

### 5.4 Listings & Feed
```
POST  /listings/manual                   Realtor (web)   "Add by URL": { url, address, price?, beds?, baths?, sqft?, photoUrl? } → same normalize/hash path as extension; no server fetch
POST  /listings/parse-preview            Realtor (ext)   { url, extracted } → normalized listing + dedupe hash + existing pins
POST  /pins                              Realtor (ext)   { listing, tags?, privateNote?, householdIds?[], note?, send?: boolean }
                                                         → creates/updates canonical Listing, library pin, and (if householdIds) Feed items (draft or sent)
GET   /pins                              Realtor         library, filter tag/collection/buyer
PATCH /pins/:pinId        DELETE         Realtor
POST  /households/:householdId/feed/send         Realtor/Agent   { listingHashes[], note? } (Idempotency-Key)
GET   /households/:householdId/feed              Buyer | Realtor  filters: status, reaction, unseen; hides drafts from Buyer
GET   /households/:householdId/feed/:listingHash Buyer | Realtor  → detail (+ match breakdown)
POST  /households/:householdId/feed/:listingHash/seen      Buyer
PUT   /households/:householdId/feed/:listingHash/reaction  Buyer   { reaction, reason? }  (stored per calling user)
POST  /households/:householdId/feed/:listingHash/comments  Buyer | Realtor
POST  /households/:householdId/feed/:listingHash/tour-request Buyer   409 TOUR_GATE unless a completed envelope with docKind=BUYER_AGREEMENT exists (`PAIRING_STATE.buyerAgreementEnvelopeId` set by SigningCompletion)
POST  /households/:householdId/feed/:listingHash/unsend    Realtor
POST  /listings/:hash/refresh            Realtor         manual status refresh (rate limited)
POST  /events                            auth            batched interaction beacons (9.2)
```

### 5.5 Documents & Signing
```
GET   /templates                      Realtor (global + firm + personal)
POST  /templates                      Realtor/Admin     (upload to S3 via presign, register w/ provider)
POST  /files/presign                  auth              { purpose, fileName, contentType, size } → presigned POST
POST  /envelopes                      Realtor/Agent     { householdId, title, source:{templateId|fileId}, signers[], order, dueDate, message } → draft
GET   /envelopes/:id/editor-url       Realtor           embedded field-placement session (provider)
POST  /envelopes/:id/send             Realtor           (Idempotency-Key)
POST  /envelopes/:id/remind|void      Realtor
GET   /envelopes                      Realtor (all) | Buyer (mine) ; filters
GET   /envelopes/:id                  signer | creator | firm | admin
POST  /envelopes/:id/sign-session     Signer            → short-lived embedded signing URL (provider), recorded as VIEW event
POST  /envelopes/:id/decline          Signer            { reason }
GET   /envelopes/:id/download         participant       presigned GET (final or original); audited
GET   /households/:householdId/vault          Buyer | Realtor (shared only)
POST  /households/:householdId/vault          Buyer             register uploaded file { fileId, kind }
PATCH /households/:householdId/vault/:fileId  Buyer             { sharedWithRealtor }
POST  /webhooks/esign                 provider          HMAC-verified, idempotent
```

### 5.5A Journey, Deals, Pipeline, Today
```
GET   /households/:id/journey                 Buyer | Realtor   stage, template, checklist, key dates
POST  /households/:id/journey/move            Realtor           { toStage, note? }
PATCH /households/:id/tasks/:taskId           owner             { status }
GET   /households/:id/deals ; POST ...        Realtor           create Deal { listingHash, offerPrice? }
PATCH /households/:id/deals/:dealId           Realtor           status, keyDates, outcome
GET   /realtor/pipeline                       Realtor           households + stage + badges; filters
GET   /realtor/today                          Realtor           open ATTN items + week-ahead key dates
PATCH /realtor/today/:itemId                  Realtor           { status: done|snoozed|dismissed, snoozeUntil?, reason? }
GET   /households/:id/insights                Realtor           learned vs stated preferences (9.3)
```

### 5.6 Messaging
```
GET   /threads                         auth              list my threads (+unread)
GET   /threads/:id/messages            participant       cursor by ULID, newest first
POST  /threads/:id/messages            participant       { text, attachments?, refs?, clientMsgId }
POST  /threads/:id/read                participant       { lastReadMsgId }
GET   /threads/:id/search?q=           participant       (MVP: client-side over loaded + server prefix scan; OpenSearch later)
WSS   $connect / $disconnect / sendMessage / typing / ping   (see 6)
```

### 5.7 Notifications, Billing, Admin
```
GET /notifications ; POST /notifications/:id/read ; POST /notifications/read-all
GET/PUT /notifications/preferences
POST /billing/checkout-session | /billing/portal-session   Realtor/Firm owner
POST /webhooks/stripe
GET  /admin/users ; PATCH /admin/users/:id ; POST /admin/users/:id/force-reauth
POST /admin/view-as    { targetUserId, reason } → session (30 min, read-only)
GET  /admin/pairings ; /admin/firms ; /admin/verification ; POST /admin/verification/:realtorId/approve
POST /admin/templates (publish global) ; PUT /admin/catalog/features
GET  /admin/audit-logs ; GET /admin/metrics ; GET/PUT /admin/config
```

---

## 6. Real-Time (WebSocket)

- WebSockets served by the `api` service through the ALB (sticky sessions off; connection registry in `truenorth-ws`); client first calls `POST /realtime/ticket` (returns an opaque single-use ticket, stored hashed in `truenorth-ws` with 30 s TTL), then connects with `?ticket=`. the `api` WebSocket upgrade handler redeems the ticket (conditional delete) and writes `CONN#` item with userId + activeRole. No JWT ever appears in a URL or access log.
- Server → client events: `message.created`, `message.read`, `typing`, `feed.item.new`, `envelope.updated`, `notification.created`.
- Fan-out: after writing a message the `api` publishes `MessageCreated`; the `worker` looks up recipients' connections and pushes through the `api` instance holding the socket (via a small internal pub/sub on SQS or ElastiCache, decided when WebSockets ship). Non-delivered (no live connection) → create notification; EventBridge Scheduler one-shot at +15 min checks read pointer, and if still unread sends an email (SES).
- Client: reconnect with backoff; on reconnect, call `GET /threads/:id/messages?since=` to backfill. REST remains the source of truth; WebSocket is an optimization (so polling fallback every 30 s if WSS unavailable).
- Message size limit 8 KB text; rate limit 20 msgs/10 s per user.

---

## 7. Browser Extension

### 7.1 Architecture (MV3)
- **Manifest:** `permissions: ["activeTab","scripting","storage","identity"]`; `optional_host_permissions` for supported listing sites, requested on first use (minimizes install warning, aligns with store review). No `<all_urls>`.
- **Components:**
  - `service-worker` (background): auth/token handling, API calls, queueing.
  - `content-script` (injected on demand via `chrome.scripting.executeScript` when the user clicks the action): runs *extractors* and returns structured data.
  - `popup`/`side panel` (React): buyer picker, preview/edit, note, tags, Pin / Pin & Send.
  - `options` page: connection status, supported sites.
- **Realtor-initiated only:** extraction runs only on explicit click, on the page the Realtor is viewing. No background crawling, no bulk scraping.

### 7.2 Extension auth
- `chrome.identity.launchWebAuthFlow` to Cognito Hosted UI with **Authorization Code + PKCE** (public client `truenorth-extension-{env}`, redirect `https://<extId>.chromiumapp.org/`). 
- Tokens in `chrome.storage.session` (memory-only; cleared on browser close); refresh token in `chrome.storage.local` encrypted with a non-extractable WebCrypto key (best effort) or re-auth silently via `launchWebAuthFlow({interactive:false})`.
- API calls carry `Authorization: Bearer` and `X-Client: extension/<version>`. Extension tokens only allowed on pin/listing/buyer-list endpoints via a scope (`truenorth/extension`) enforced by the API: it cannot read messages or documents.
- Only users with Realtor/Firm-Agent role can authorize the extension.

### 7.3 Extraction pipeline
1. **Structured data:** parse `application/ld+json` (`RealEstateListing`, `Product`, `Offer`, `Residence`, `SingleFamilyResidence`, `Place`, `PostalAddress`), OpenGraph, `meta` tags.
2. **Site adapters** (pluggable modules keyed by hostname), MVP set: **ARMLS/Flexmls** (first; Realtor is a licensed MLS member) and **Zillow**, plus generic fallback; Redfin, Realtor.com, Homes.com, Trulia later; adapters read visible DOM and embedded page JSON where present. Adapters are versioned and **remotely updatable via a signed config** (the extension fetches adapter selector configs, not executable code, to comply with MV3 remote-code rules; logic stays in the bundle, selectors/mappings are data).
3. Normalization: address standardization (USPS-style casing/abbrev, unit extraction), numeric parsing, status mapping; compute `hash` from line1 + unit + zip.
4. `POST /listings/parse-preview` returns dedupe info (already pinned? already sent to this buyer?) and server-side validation (Zod).
5. Realtor reviews/edits → `POST /pins`.
- Photo handling: extension sends photo **URLs** only. The server creates a small thumbnail (e.g., 800 px) for stable display only if the legal position permits (flag `STORE_LISTING_THUMBNAILS`; default **on for hero image only**, others hotlinked), always with a source link/attribution. See Open Question 3.
- Telemetry: extractor success/failure per host (no page content) to prioritize adapter fixes.
- Distribution: Chrome Web Store (unlisted for beta), min-version enforcement via `/health` returning `minExtensionVersion`.

### 7.4 Server-side listing refresh
- Scheduled job (EventBridge, daily) re-fetches **only** URLs of listings currently in active feeds, respecting robots.txt, rate-limited per host, with a descriptive User-Agent; sites that block are marked `refresh=unsupported`. Failure → "Source unavailable" flag, not an error. This is optional/flagged (`ENABLE_SERVER_REFRESH`) pending legal review; fallback is extension-based refresh (Realtor opens the page and clicks Refresh).

---

## 8. Documents & E-signature

### 8.1 Provider abstraction
```ts
interface SigningProvider {
  createTemplate(file: Buffer, meta): Promise<{ providerTemplateId: string }>;
  createEnvelope(input: { fileOrTemplate, signers: Signer[], order, title, message, expiresAt, metadata }): Promise<{ providerEnvelopeId: string; signerIds: Record<string,string> }>;
  getEditorUrl(providerEnvelopeId, opts): Promise<{ url: string; expiresAt: string }>;   // field placement
  getEmbeddedSignUrl(providerEnvelopeId, signerId, opts): Promise<{ url: string; expiresAt: string }>;
  void(providerEnvelopeId, reason): Promise<void>;
  remind(providerEnvelopeId, signerId): Promise<void>;
  fetchCompleted(providerEnvelopeId): Promise<{ pdf: Buffer; certificate: Buffer }>;
  verifyWebhook(headers, rawBody): ParsedEvent;
}
```
Adapters: `dropboxsign` (default for MVP: simple API, embedded signing/templating), `docusign`, and later `native`. Provider credentials in Secrets Manager. Provider choice is per-environment config, so a swap doesn't alter the domain model.

### 8.2 Flow
1. Realtor uploads PDF (presigned S3 POST → `uploads/` prefix, content-type & ≤25 MB constraint, ClamAV job in the `worker` moves from `quarantine/` to `clean/`).
2. `POST /envelopes` (draft) → provider envelope created (draft) with signers.
3. Realtor opens embedded editor to place fields (or template pre-defines them).
4. `POST /envelopes/:id/send` (idempotent) → provider send; status `sent`; notifications to signers (our emails, branded; provider emails disabled where supported).
5. Buyer clicks → `POST /sign-session` returns a short-lived embedded URL; SPA opens it in an iframe/redirect, recording a `VIEWED` event.
6. Provider webhook → `/webhooks/esign` (HMAC verified; dedupe on event id) → update `Envelope`, `Signer`, `Event`; EventBridge `EnvelopeStatusChanged`.
7. On `completed`: the `worker`'s **SigningCompletion** job (idempotent, retried via SQS, DLQ on failure): fetch signed PDF + certificate → S3 `signed/` with **Object Lock (governance, retention per policy)** and SHA-256 recorded → create `VAULT#` entries for Buyer and Realtor → notify → set envelope `completed`.
8. Reminders/expiry via EventBridge Scheduler per envelope.

### 8.3 Legal/evidence requirements
- Capture ESIGN consent (`consents` API; version, timestamp, IP, UA) **before** first signing session.
- Keep per-signer event trail (sent, viewed, signed, declined) with timestamps and IP; included in certificate and our `EVENT#` items.
- Tamper-evident final doc (provider seal) plus our stored SHA-256 and Object Lock.
- Retention: default 7 years; configurable via `PLATFORM#CONFIG` / Firm override; legal hold flag.
- Locked once sent: no edits; changes = void + new envelope.

### 8.4 Why not build signing natively (MVP)
Native requires: signature capture, PDF field overlay, cryptographic sealing (PAdES), certificates, audit trail design, and a legal defensibility review. Provider cost per envelope is small relative to risk. The adapter keeps the door open for `native` later (e.g., with `pdf-lib` + KMS-held signing key).

---

## 9. Matching, Ranking & Journey Services

### 9.1 Match score (objective, annotate-only)
- Pure function `scoreListing(prefs, listing)` computed server-side at send time and on preference/listing change, stored as `matchScore` + `matchBreakdown`.
- Inputs: price within budget, beds/baths, sqft, property type, year built, location area membership (city/zip), feature tags present in `facts.features`.
- Output: `{ musts: {met, total, unmet:[…]}, nices: {met,total}, avoids: {hit:[…]}, unknown:[…] }` (unknown ≠ unmet).
- No free text and no neighborhood-demographic data (fair housing).

### 9.2 Interaction events (MVP, day one)
- Client batches beacons to `POST /events` (rate limited, max 50/batch): `feed.open`, `feed.dwell{ms}`, `gallery.view{index}`, `listing.revisit`, `source.click`, plus server-emitted `reaction.set`, `comment.created`, `tour.requested`, `stage.changed`, `deal.status_changed`, `envelope.completed`.
- Path: API → EventBridge `truenorth-events` → **Kinesis Data Firehose** → S3 `analytics/` (Parquet, partitioned by date/firm) → Glue catalog → Athena. Same events also feed the ranking and attention Lambdas.
- Event payloads carry IDs and objective listing features only; no message text, no free-text notes.

### 9.3 Feed ranking
- **v0 (MVP):** per-Household online logistic model. Features: objective listing attributes (binned price, price/sqft, beds, baths, sqft, lot, year, type, HOA, catalog features, zip one-hot). Labels: Love = 1, Pass = 0, Maybe = 0.5; implicit signals as weak positives (dwell > 20 s, ≥ 5 photos, revisit). Weights in `HH#h / RANKMODEL`, updated by the `worker` on each reaction event (L2-regularized SGD). Score = blend(α·model, (1−α)·matchScore) with α rising with `nEvents` (cold start = match score).
- **Explanations:** top 2–3 positive feature contributions rendered as plain language.
- **Serving:** `GET /households/:id/feed?sort=top` scores in the `api` service (≤ a few hundred items; no separate service).
- **Phase 2:** cross-Household model (gradient-boosted trees) trained in SageMaker from the Athena dataset, artifact in S3, inference in the `api` container; A/B by Household.
- **Guardrails:** feature allow-list enforced in code and tested; ranking never filters; personalization opt-out flag on the Household member.

### 9.4 Journey engine
- Stage templates (`TEMPLATE#STAGES#…`) define stages, docs, tasks, exit triggers and gates. MVP ships the global default only.
- The `worker`'s `journey` consumer subscribes to events (`consents.completed`, `envelope.completed` with `docKind`, `deal.status_changed`, `stage.manual`) and evaluates exit triggers; transitions write `JOURNEY`, `STAGEEV#`, seed the next stage's `TASK#` items, and notify the Buyer.
- Gates (e.g. tour gate) are checked in the API through `assertStageGate(household, gateKey)`.

### 9.5 Attention engine (Realtor Today)
- The `worker`'s `attention` consumer recomputes a Household's `ATTN#` items on relevant events (message created/read, envelope status, tour request, reaction, key date approaching) and on an hourly EventBridge Scheduler sweep (for time-based rules: quiet > 7 d, unsigned > 48 h, key date < 72 h).
- Rules are data (Firm-tunable thresholds in config); each item stores its human-readable `reason`.

### 9.6 Realtor–Buyer matching (Phase 3)
- Nightly Athena/Glue job builds Realtor fingerprints from Deals, stage events and interaction events; recommendations computed on request for a new Household's stated criteria only. Human chooses. Disparate-impact report job. Out of MVP; only the data capture (9.2) ships now.

---

## 10. Infrastructure (Terraform)

Module layout (adapted from Sustain's `infrastructure/`):
```
infra/
  modules/  network/ (VPC, 2 AZs, public + private subnets; NAT or VPC endpoints) ecr/ ecs-express-api/
            ecs-worker/ sqs/ eventbridge/ scheduler/ cognito/ dynamodb/ s3-uploads/ s3-static/
            cloudfront/ waf/ firehose/ ses/ kms/ secrets/ monitoring/
  envs/     dev/ demo/
```
- **Compute:** `aws_ecs_express_gateway_service` for `api` (Fargate, Express-Mode-managed ALB with HTTPS, health check `/health`, CPU-based autoscaling, min 1 task). `worker` is a plain ECS Fargate service (no load balancer) in the same cluster, scaled on SQS queue depth (min 1 in demo). One ECR repository, one image, two commands. Requires terraform-provider-aws ≥ 6.23.
- **Cognito:** user pool + **confidential** web client (server-side code exchange, 11.5) + extension public client (PKCE, no secret); Google IdP; Essentials tier for refresh token rotation. No Lambda triggers.
- **S3:** `static`, `uploads` (prefixes `quarantine/ clean/ signed/ templates/ listing-thumbs/`; KMS; versioning; lifecycle; Object Lock enabled at creation for `signed/`), `analytics`, `backups`.
- **DynamoDB:** 4 tables (main with **GSI1 + GSI2**; Sustain's main table has GSI1 only), PITR, KMS CMK, on-demand.
- **Messaging:** EventBridge bus `truenorth-events`; SQS queues per consumer with DLQs (maxReceiveCount 5); EventBridge Scheduler schedules targeting SQS.
- **WAF** on CloudFront: rate limits per IP (API 2000/5 min; auth endpoints stricter), AWS managed rule groups.
- **SES:** domain identity with DKIM/SPF/DMARC.
- **Secrets:** Stripe, e-sign provider API key + webhook secret, Cognito client secret; injected into task definitions as secrets.
- **Observability:** CloudWatch logs (structured JSON, winston as Sustain), Container Insights, alarms (ALB 5xx, task restarts, DDB throttles, DLQ depth > 0, webhook failures, signing-completion failures), SNS alerts.

### 10.1 Code organization (excerpt)
```
apps/api/src
  index.ts            Express app (from Sustain) + /health
  worker.ts           SQS poller: dispatches messages to consumers below
  routes/             auth users pairings invites firms preferences listings feed journey deals
                      envelopes templates vault threads notifications events billing admin catalog webhooks
  consumers/          journey attention ranking notify signing-completion scheduled
  middleware/         auth (jose, from Sustain) authz validate error idempotency audit
  repo/               DynamoDB access (from Sustain's utils/dynamodb.ts, extended for GSI2)
  providers/          esign ses stripe
```
Task sizes for the demo: `api` 0.5 vCPU / 1 GB, `worker` 0.25 vCPU / 0.5 GB. Container built with esbuild into a slim Node 20 image (Sustain's Dockerfile as the starting point).

---

## 11. Frontend

### 11.1 Structure
```
apps/web/src/
  app/ (router, providers)           features/auth, buyer/, realtor/, admin/, shared/
  features/buyer/   home, feed (HomeCard, ListingDetail, ReactionBar), documents (ToSign, Vault, SignFrame),
                    preferences (Wizard steps, Summary), messages (ThreadView), realtor-card
  features/realtor/ dashboard, buyers (workspace tabs), listings (library), documents (composer, templates), messages, firm, billing, extension-setup
  features/admin/   users, pairings, firms, templates, catalog, verification, billing, audit
packages/shared/    Zod schemas + TS types (used by API and web and extension)
apps/extension/     MV3 extension
```
### 11.2 Routing & guards
`ProtectedRoute` (authenticated) + `RoleGuard role=...`; role switcher updates `X-Active-Role` + route tree (`/buyer`, `/realtor`, `/admin`). Unpaired Buyer redirected to `/buyer/waiting`. Onboarding gate redirects until consents + required steps are complete.

### 11.3 State/data
React Query for server state (feed infinite query, optimistic reactions, optimistic message send with `clientMsgId`); Zustand for UI/WS connection state; a single `useRealtime()` hook that dispatches WebSocket events into React Query cache updates (`setQueryData`/`invalidate`).

### 11.4 Signing UX
Embedded provider iframe (CSP `frame-src` limited to provider domain) with a postMessage handler for `signed/declined/closed` → refetch envelope, navigate to the confirmation page. Mobile-friendly full-screen mode.

### 11.5 Token handling (decided: refresh-cookie pattern)
- **Single origin:** SPA and API share one domain; CloudFront routes `/api/*` to the Express-Mode ALB. No CORS for the web app.
- **Login:** SPA runs Authorization Code + PKCE against Cognito Hosted UI (Google), then posts `code` + `codeVerifier` to `POST /auth/google`. The API exchanges the code using a **confidential** Cognito client (secret in Secrets Manager), sets the refresh token as `__Secure-tn_rt` (`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`), and returns the access token and a verified user profile in the body.
- **In memory only:** access token lives in a JS variable (never localStorage/sessionStorage). API calls send `Authorization: Bearer`; the `api` verifies it in middleware (jose + Cognito JWKS, reused from Sustain).
- **Refresh:** `POST /auth/refresh` 60 s before expiry and when loading the account screen. CSRF defenses: `SameSite=Strict`, same-origin, required `X-Requested-With: turnnorth` header (legacy web bundles use `truenorth`), `Origin` check. Refresh token rotation on with a 30 s grace period; tabs use the Web Locks API where available to serialize refresh and logout requests.
- **Logout:** `POST /auth/logout` calls Cognito `RevokeToken` and clears the cookie; `BroadcastChannel` logs out all tabs.
- **Extension** is unaffected (PKCE public client, 7.2).
- **Residual risk:** XSS can still act *during* a live session but cannot exfiltrate a long-lived token. Mitigated by strict CSP (12).

---

## 12. Security & Compliance

- **Encryption:** TLS 1.2+, KMS CMKs for DDB/S3, S3 SSE-KMS, Secrets Manager.
- **Tenant isolation:** firm-scoped authorization in repository layer (every query includes the caller's authorized scope; no "get by id" without an access assertion). Automated tests for IDOR across buyers/firms.
- **Field-level protection:** `financial` fields and `Realtor notes` filtered in a central serializer by role.
- **Input safety:** Zod validation, output encoding, strict CSP, `frame-ancestors none` (except signing `frame-src`), file-type sniffing and AV scanning, filename sanitization.
- **Rate limiting:** WAF + per-user app limits (messages, refresh, remind, invites, parse-preview).
- **Extension security:** minimal permissions, no remote code, CSP default, store listing review, signed adapter config (Ed25519 signature checked in extension), scope-limited tokens.
- **Audit:** `truenorth-audit` entries for the events in FR-AUDIT; admin view-as and denied-access attempts included; 7-year TTL.
- **Privacy:** consent versioning, data export (async job → S3 presigned zip), deletion workflow (delete PII; retain signed legal documents per retention with legal-hold override and redact where law allows).
- **Fair housing:** fixed-schema preferences, no demographic enrichment, soft-warning phrase list for free text, annotate-only matching (see 9).
- **Compliance targets:** ESIGN/UETA, CCPA/CPRA; SOC 2 control mapping (later). AWS BAA not required (no PHI), but keep CloudTrail enabled.

---

## 13. Notifications
EventBridge → SQS → `worker` `notify` consumer: reads user prefs, writes `NOTIF#`, pushes via WebSocket, and sends email via SES (templated, i18n-ready). Digest job (hourly) for "daily digest" users batching feed items. All emails contain deep links, never document contents or message bodies by default.

---

## 14. Billing
**Decided 2026-11-29: the Firm is always the billing owner; pricing is per seat at $50/month.**
- **Firm of one:** a Realtor who signs up without joining a Firm gets an auto-created single-member Firm (`FIRM#f`, they are OWNER). One Stripe Customer per Firm, no Realtor-level billing path.
- **Seat:** each Firm member with `firmRole` OWNER, REALTOR or AGENT. ASSISTANT members are free *(default; confirm)*. No limit on households per seat.
- **Stripe:** one Product, one monthly Price ($50/seat); subscription `quantity` = seat count. Adding/removing a seat member updates quantity with proration (`proration_behavior=create_prorations`), driven by a `FirmMembershipChanged` event.
- **Moving firms:** when a Realtor joins a Firm that already pays, their firm-of-one subscription is cancelled (prorated credit) and they become a seat on the new Firm; data moves with them per pairing rules.
- Checkout for start, Billing Portal for management, webhook sync into `SUBSCRIPTION`. Entitlement middleware: `active|trialing` → full; otherwise read-only for the Firm's Realtors; Buyers unaffected.
- `activeBuyerCount` is still tracked per Realtor, so a "seat includes N households" tier can be added later with no schema change.

---

## 15. DevOps
- Monorepo (`apps/web`, `apps/api`, `apps/extension`, `packages/shared`, `infra`), npm workspaces (as Sustain).
- GitHub Actions: lint/typecheck/test → build → terraform plan (PR) → apply (main, env-gated) → deploy SPA to S3 + CloudFront invalidation; extension build artifact zipped and (manual gate) uploaded to Chrome Web Store.
- Environments: dev, staging, prod (separate AWS accounts recommended; or prefixed).
- Testing: Jest + Supertest (API), Playwright (e2e: invite→onboard→pin→send→react→sign→chat), contract tests for provider adapters with recorded fixtures, extractor tests against saved HTML fixtures per site, **authorization matrix tests** (role × resource × action).
- Config: `maxActiveRealtorsPerBuyer`, feature flags (`ENABLE_SERVER_REFRESH`, `STORE_LISTING_THUMBNAILS`, `ESIGN_PROVIDER`) via SSM Parameter Store / the config item.

---

## 16. Cost (rough, steady-state small scale)
Fixed floor from always-on containers: `api` + `worker` Fargate tasks (roughly $25–40/mo at demo sizes) and the ALB (roughly $16–25/mo); NAT gateway if used (~$32/mo; prefer VPC endpoints or public subnets with tight security groups for the demo). Pay-per-use: DDB on-demand, S3, CloudFront, SQS, EventBridge, Firehose. Other fixed-ish: KMS keys (~$3-5/mo), WAF (~$10-20/mo), Secrets (~$2/mo), Route 53. Largest variable costs: **e-sign provider per-envelope/subscription fee**, **Cognito Essentials tier** (per MAU; required for refresh token rotation), SES, and WebSocket connection minutes. Estimate < $100/mo infra at <500 users, excluding e-sign provider fees; validate with calculator once provider is chosen.

---

## 17. Implementation Milestones (decided 2026-11-29)

Builders: Sunny + Claude. Approach: fork Sustain (auth, pairing, infra, middleware, SPA shell) and adapt. Milestones are sized by scope, not calendar weeks. Environments for the demo: `dev` + `demo` only.

| # | Milestone | Done when |
|---|---|---|
| M0 | **Foundation from Sustain** | Monorepo forked; Terraform dev/demo; Cognito + Google; refresh-cookie auth (11.5); roles + `assertHouseholdAccess`; SPA shell with role routing. |
| M1 | **Households, pairing & journey** | Firm of one auto-created; invite → `POST /invites/:token/accept` → Household + Pairing; onboarding consents; preferences wizard; default stage template, journey engine, **Buyer stage tracker** (desktop + mobile). |
| M2 | **Capture, feed & ranking v0** | Listing model + hash/alias dedupe; extension (Flexmls, Zillow, JSON-LD fallback) with hero thumbnail to S3; "Add by URL" form; Buyer feed with per-person reactions, comments, match badge; **event capture pipeline**; **Top picks v0** with "why" line; Insights v0. |
| M3 | **Messaging** | Messages table, REST, 10–15 s polling, unread email via Scheduler. |
| M4 | **E-sign & tour gate** | Provider adapter (Dropbox Sign **test mode**), upload, embedded editor/sign, webhook, completion → vault; Buyer Agency Agreement flag gates Request a tour. |
| M5 | **Realtor Today & Pipeline** | Deals + key dates; attention engine + Today queue (done/snooze); Week ahead; Pipeline board + list with core filters; drag to change stage. |
| M6 | **Demo polish** | Seed script (firm, realtor, household, listings), demo script walkthrough passes end to end in Playwright, empty states, mobile layout check. |

**Deferred to Phase 1.5:** Stripe billing (entitlement middleware stubbed to `active`), ClamAV scanning (presign type/size constraints kept), WebSocket API (§6 stays as the target design), admin UI, firm/global templates, authorization-matrix test suite beyond the core resources.

## 18. Open Technical Questions
1. **E-sign provider selection** and per-envelope pricing at expected volumes; embedded signing licensing terms.
2. **Listing capture legality** (ToS, copyright, MLS rules) → determines photo storage, server-side refresh, and extension distribution wording.
3. ~~Token storage approach~~ **Resolved 2026-11-29:** refresh-cookie pattern (11.5).
4. ~~Domain for cookies/CORS~~ **Resolved 2026-11-29:** single domain, CloudFront path routing.
5. **Chat scale:** WebSocket API vs polling for MVP (WS recommended; polling-only is a viable cheaper v0).
6. **Address standardization/geocoding** source (e.g., Amazon Location Service vs third-party) for area matching and maps.
7. **Search:** DynamoDB-only for MVP vs OpenSearch Serverless later (cost floor is notable).
8. **Multi-region/DR:** PITR-only for MVP vs cross-region replication of signed docs.
9. **Retention policy values** per state/brokerage for signed docs and messages.
10. **Firm-level SSO / white-label** deferred but affects Cognito design (multiple IdPs).

---

## 19. Decision Log

| Date | Decision | Rationale |
|---|---|---|
| 2026-11-29 | **Household is the partition key** (`HH#h`) for pairing, feed, prefs, notes, tours, vault, envelopes, threads. Solo buyer = household of one. API uses `/households/:id`; UI says "Buyer". | Co-buyers were "modeled from day one" but keyed per buyer; changing partitions after launch is a migration. |
| 2026-11-29 | **Reactions are per person** (`REACT#<hash>#<userId>`). | Realtors learn from co-buyer disagreement (one loves, one passes). |
| 2026-11-29 | **Realtor-private notes follow the Household** on reassignment, with author shown. | Notes are about the client relationship, not the author. |
| 2026-11-29 | **Invite redeemed via `POST /invites/:token/accept`**, not the Cognito post-confirmation trigger. | Cognito triggers don't receive the OAuth `state` param. |
| 2026-11-29 | **Listing hash = normalized line1 + unit + zip**; `sources[]` array, URL alias items, MLS GSI fallback. | Same home on Zillow and Redfin must dedupe. |
| 2026-11-29 | **Feed SK = `FEED#<listingHash>`**, newest-first via sparse GSI2 `HH#h#SENT` set only on send. | Direct dedupe/bump lookups; drafts can't leak to Buyers by construction. |
| 2026-11-29 | **Single `Permissions` type** for secondary pairings and firm grants; `ACCESS#` grant entity added; `PRIMARY_PAIRING` folded into `PAIRING_STATE.primaryRealtorId`. | Removed spec inconsistencies. |
| 2026-11-29 | **Cardinality condition handles missing counter**; ending last pairing clears `firmId`/`primaryRealtorId`. | Original condition failed on first pairing and left a stale firm lock. |
| 2026-11-29 | **Pairing SK = `PAIRING#<realtorId>#<pairingId>`** plus an `ACTIVE#<realtorId>` lock item. | Re-pairing with the same Realtor after an end must work; full pairing history kept for audit. |
| 2026-11-29 | **Token storage = refresh-cookie pattern**: access token in memory, refresh token in httpOnly `SameSite=Strict` cookie on a single CloudFront origin; server-side code exchange. | Keeps the JWT authorizer as-is while removing long-lived tokens from JS reach (financial docs). Full BFF session deferred. |
| 2026-11-29 | **Access token 15 min; refresh rotation on (Cognito Essentials tier)** *(default taken; confirm tier cost)*. | Short blast radius; rotation detects stolen refresh tokens. |
| 2026-11-29 | **WebSocket auth via single-use 30 s ticket**, not JWT in query string *(default taken)*. | Keeps tokens out of URLs and access logs. |
| 2026-11-29 | **Billing owner = Firm, always**; solo Realtors get an auto-created firm of one. | Same "unit of one" pattern as Households; no Realtor-vs-Firm config path. |
| 2026-11-29 | **Pricing = $50 per seat per month**, unlimited households; seats = OWNER/REALTOR/AGENT (assistants free, *default; confirm*). | Simple for brokerages; doesn't penalize inviting more clients. |
| 2026-11-29 | **MVP = demo build by Sunny + Claude**, forking Sustain; milestones M0–M5 (§17). | Goal is a working end-to-end demo for a prospective backer. |
| 2026-11-29 | **Capture = extension (Flexmls first, Zillow) + "Add by URL" manual form**; no MLS data feed, no server-side fetch. Hero image stored as thumbnail with credit. | Simplest demonstrable path; MLS member capture is the most defensible source. |
| 2026-11-29 | **Tour gate in MVP**: Request a tour requires a completed Buyer Agency Agreement envelope. | Compliance hook that ties e-sign to the feed. |
| 2026-11-29 | **Messaging via polling in MVP**; WebSocket design kept as target. | Removes four moving parts from the demo. |
| 2026-11-29 | **Billing, AV scan, admin UI deferred to Phase 1.5**; e-sign in provider test mode *(defaults taken; confirm)*. | Not needed to demo the core loop. |
| 2026-11-29 | **Journey stages are first-class**: default 7-stage template, journey engine, Deals with key dates; stage tracker in MVP. | The Buyer must always know where they are, from search to close. |
| 2026-11-29 | **Realtor Today queue + Pipeline** in MVP, driven by a rules-based attention engine. | A Realtor with 20–30 clients needs "what needs me now", not a database. |
| 2026-11-29 | **Feed ranking v0 (per-Household, explainable) in MVP; cross-Household model Phase 2.** Ranking orders, never hides; objective features only. | Personalize from day one while staying inside fair-housing guardrails. |
| 2026-11-29 | **Interaction + outcome events captured from day one** (Firehose → S3 → Athena). | Ranking needs it now; Realtor–Buyer matching (Phase 3) needs the history. |
| 2026-11-29 | **Runtime = ECS Fargate via ECS Express Mode** (`api` behind its ALB, `worker` on SQS); **no Lambda anywhere**, including Cognito triggers and async jobs. Replaces App Runner (closed to new customers 2026-04-30) and the earlier Lambda plan. | Reuses Sustain's container-based Express app directly; avoids a frozen service; one image, two commands. |
| 2026-11-29 | **JWT verified in-app** (Sustain's jose middleware) instead of an API Gateway authorizer; Step Functions replaced by idempotent SQS-driven worker jobs; WebSockets (later) on the ALB. | Follows from the ECS choice. |
| 2026-11-29 | **npm workspaces** (as Sustain) instead of pnpm. | Less tooling change from Sustain. |
| 2026-11-29 | **Deploys via GitHub Actions + OIDC**: image `truenorth-api:<git sha>` (immutable ECR tags) → `terraform apply` per env (dev, then demo gated by a GitHub environment). One-time `infra/bootstrap` stack holds state bucket (S3 native locking), ECR and the deploy/plan roles. Demo envs share Sustain's AWS account. | No long-lived AWS keys; one apply ships infra and code together. |
| 2026-11-29 | **Demo networking = default VPC public subnets**, no NAT; Express Mode picks its own subnets. | Avoids ~$32/mo NAT per env (§16). |
| 2026-11-29 | **Cognito web client id/secret reach the API via Secrets Manager**, not plain env vars. | Breaks the Terraform cycle Cognito callback URL → CloudFront → API origin → Cognito client. |
| 2026-11-29 | **CloudFront routes `/health` and `/api/*` to the API**; SPA fallback is a CloudFront Function (not 403/404 error pages). | End-to-end smoke test after deploy; API 404s stay JSON. |
| 2026-11-29 | **Uploads bucket created with Object Lock enabled** (retention set per object under `signed/` later). | Object Lock can only be turned on at bucket creation (§8.2). |
| 2026-11-29 | **Marketing and Google sign-in preview** at `/`, `/login`, `/login/buyer`, `/login/realtor`, and `/account`; Cognito ID tokens stay server-side. Reuse Sustain’s Google OAuth client in dev with a separate TurnNorth user pool. | Delivers a working public entry point and authenticated account confirmation before the portal routes ship. |
| 2026-11-29 | **Portal preview and early integrations.** Buyer Home and Realtor Today use the supplied landing-page designs. AWS dev also exposes a fictional walkthrough at `/preview`. Scoped REST text messages and a manual Zillow capture extension use persisted active pairings. | Enables a walkthrough while Household onboarding, live journey/attention state, full listing capture, and messaging extras are built. |
| 2026-12-05 | **Buyer invite and setup.** A Realtor creates an email-bound 14-day link. Acceptance atomically creates membership, primary pairing and Get Started journey. The Buyer’s versioned acknowledgments and preferences advance the journey to Get Ready and enable scoped messaging and Zillow delivery. Existing pairings from the dev fixture remain usable. Use optional SES or copy the link for delivery. | Supports new Households without the dev seed script. |
| 2026-12-06 | **Get Ready and tour requests.** The active primary Realtor records an externally signed agreement and pre-approval or a waiver. The journey write records both the transition and its reason atomically. Buyer reactions apply to sent listings and are individual. Tour requests are Household-scoped and the initial release supports one per listing with an in-app Realtor response. | Completes the listing-to-tour workflow using recorded confirmations. |
