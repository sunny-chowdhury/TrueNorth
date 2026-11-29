# Working in this repo

- **Specs are the source of truth.** `docs/specs/` holds the functional and technical specs; the technical spec's §19 Decision Log records every decision. When a change alters a decision, update the spec and add a log row in the same change.
- **Runtime:** ECS Fargate via ECS Express Mode. No Lambda anywhere (including Cognito triggers and async jobs). Async work goes EventBridge → SQS → the `worker` command of `apps/api`.
- **Data:** DynamoDB single table `truenorth-main-{env}` with GSI1 and GSI2. Build every key with `packages/shared/src/keys.ts`; never hand-write key strings in routes.
- **Household is the unit of work** (`HH#h`). A solo buyer is a household of one. API paths use `/households/:id`; UI copy says "Buyer".
- **Authorize on every resource.** Every route that takes a household id calls `assertHouseholdAccess` before touching data.
- **Fair housing:** ranking and matching use objective property features only. Never add demographic, school, crime or protected-class data, or free-text notes, as model features.
- **Tokens:** access token in memory only; refresh token in an httpOnly cookie. Never `localStorage` for tokens.
- **Tests:** `npm test` at the root. Pure logic (journey engine, listing identity, ranking, attention rules) lives in `packages/shared` with unit tests.
- **Fixtures and seeds:** fictional people and addresses only; no real client data.
