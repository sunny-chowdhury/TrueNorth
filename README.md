# True North

A web portal where a Realtor and their home buyers work together **from search to close**. The buyer always sees where they are in the journey and what they will sign next; the Realtor always sees which of their 20–30 clients needs them today.

- Project handoff: [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md)
- Functional spec: [`docs/specs/True North - Functional Spec.md`](docs/specs/True%20North%20-%20Functional%20Spec.md)
- Technical spec (with decision log in §19): [`docs/specs/True North - Technical Spec.md`](docs/specs/True%20North%20-%20Technical%20Spec.md)
- Screen designs: the "True North — Buyer Journey & Realtor Today" design canvas

## Repository layout

```
apps/
  api/          Express API + SQS worker (one container image, two commands) on ECS Fargate
  web/          React SPA with public marketing and Buyer/Realtor portal routes
  extension/    Chrome MV3 Zillow capture prototype
packages/
  shared/       Types, Zod schemas, DynamoDB key builders, listing identity, journey engine
infra/          Terraform (ECS Express Mode, DynamoDB, Cognito, CloudFront, SQS, EventBridge)
docs/specs/     Functional + technical specs
```

## Getting started

```bash
nvm use            # Node 20+
npm install
npm run build
npm test
```

Run the API locally:

```bash
cp apps/api/.env.example apps/api/.env   # fill in Cognito + table names
npm run dev --workspace=@truenorth/api
curl localhost:4000/health
```

Run the marketing and sign-in screens locally with `npm run dev --workspace=@truenorth/web`.
Vite serves them on `http://localhost:5173` and proxies `/api` to port 4000.
Google sign-in requires the configured Cognito client and API environment described in
[Deploying True North](docs/DEPLOY.md). The dev walkthrough at `/preview` uses sample data. Buyer Home and Realtor Today are role-protected outside the walkthrough.
Image filenames and placement are documented in [the photo placeholders](apps/web/src/assets/photos/README.md).

## Deploying

GitHub Actions deploys `main` to `dev`, then `demo`, using OIDC (no AWS keys in GitHub).
Dispatching Deploy on a feature branch publishes that branch to `dev` only.
One-time bootstrap and repo settings: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Milestones

| # | Milestone | Status |
|---|---|---|
| M0 | Foundation from Sustain (monorepo, auth, API skeleton, Terraform) | in progress |
| M1 | Households, pairing & journey (tracker) | |
| M2 | Capture, feed & ranking v0 | |
| M3 | Messaging (polling) | |
| M4 | E-sign & tour gate | |
| M5 | Realtor Today & Pipeline | |
| M6 | Demo polish | |

Lineage: the API skeleton, auth middleware and infrastructure patterns are adapted from Sustain.
