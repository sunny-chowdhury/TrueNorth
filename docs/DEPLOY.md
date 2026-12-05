# Deploying True North

## How it works

```
push to main → CI (build, test, terraform fmt/validate)
             → Deploy: build image truenorth-api:<sha> → ECR
                       → dev:  terraform apply (infra + api + worker) → SPA to S3 → invalidate → smoke test
                       → demo: same, gated by the "demo" environment
PR           → CI + terraform plan for dev in the job summary
feature-branch dispatch → build image → dev only
```

GitHub Actions authenticates to AWS with OIDC. No AWS keys are stored in GitHub.
The deploy role only trusts jobs running in the `dev` or `demo` GitHub environments
of this repo; fork PRs never get a token.
The bootstrap stack expects the immutable subject prefix exposed by
`gh api repos/sunny-chowdhury/TrueNorth/actions/oidc/customization/sub --jq .sub_claim_prefix`.
For a different repository, pass its exact prefix as `github_oidc_subject_prefix`.

## One-time setup

### 1. Bootstrap AWS (from your laptop, admin credentials)

Requires Terraform ≥ 1.10.

```bash
cd infra/bootstrap
terraform init
terraform apply
# If the account already has a GitHub OIDC provider:
#   terraform apply -var create_github_oidc_provider=false
```

Keep `infra/bootstrap/terraform.tfstate` somewhere safe (it's gitignored).
Check that the account has a **default VPC** in us-east-1 (`aws ec2 describe-vpcs --filters Name=is-default,Values=true`);
the worker runs in its public subnets to avoid NAT cost.

### 2. Configure the GitHub repo

Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Variable | `AWS_ACCOUNT_ID` | the 12-digit account id (turns the pipeline on) |
| Variable | `INVITE_FROM_EMAIL` | optional, sends Buyer invitation email through SES |
| Variable | `INVITE_SES_IDENTITY` | optional, verified SES domain if the sender is verified through a domain identity |
| Variable | `ALERT_EMAIL` | optional, for alarm emails |
| Secret | `GOOGLE_CLIENT_ID` | optional at first; Google sign-in is off until set |
| Secret | `GOOGLE_CLIENT_SECRET` | optional at first |

Settings → Environments: create `dev` and `demo`. On `demo`, add yourself as a required reviewer.

### 3. Deploy

Merge to `main` or run **Deploy** from the Actions tab. The `dev` job prints the
CloudFront URL; `/health` on it reaches the API. The first apply takes ~15–20 minutes (CloudFront + the Express-Mode ALB).

### 4. Turn on Google sign-in

1. Google Cloud Console → OAuth client (Web). Authorized redirect URI for each env:
   `https://<cognito_domain>/oauth2/idpresponse` (`cognito_domain` is in the deploy job's outputs).
2. Add `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` as repo secrets and re-run Deploy.

The development preview shares Sustain's Google OAuth client. Each TrueNorth environment
uses its own Cognito user pool, app client, and DynamoDB tables. The deployment passes
the public `VITE_COGNITO_DOMAIN` and `VITE_COGNITO_CLIENT_ID` to the web build using
Sustain's naming convention. It also passes `VITE_GOOGLE_SIGN_IN_ENABLED` based on
Terraform's Google configuration. Demo needs its own redirect URI before testing Google.

For local sign-in, copy the web and API `.env.example` files to their respective
`.env` files. Point the web variables and API Cognito variables at the same
TrueNorth pool and use `APP_ORIGIN=http://localhost:5173`. Keep the confidential app
client secret in the API environment. The local API also needs AWS credentials for its
configured TrueNorth main table.

### 5. Enable email for Buyer invitations

The copy-link and email-draft actions work without SES. To send directly from TrueNorth, set
`INVITE_FROM_EMAIL` to an address covered by an existing verified SES identity in the stack's AWS region.
If verification is at the domain level, set `INVITE_SES_IDENTITY` to that domain. Redeploy to grant
the API task permission to send from that address. The Realtor still gets a shareable link if sending fails.

## Not yet in the stack

WAF, Firehose/analytics, Scheduler, per-consumer queues, and the WebSocket table.
They land with the milestones that need them (spec §17).
