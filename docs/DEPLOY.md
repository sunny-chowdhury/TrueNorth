# Deploying True North

## How it works

```
push to main → CI (build, test, terraform fmt/validate)
             → Deploy: build image truenorth-api:<sha> → ECR
                       → dev:  terraform apply (infra + api + worker) → SPA to S3 → invalidate → smoke test
                       → demo: same, gated by the "demo" environment
PR           → CI + terraform plan for dev in the job summary
```

GitHub Actions authenticates to AWS with OIDC. No AWS keys are stored in GitHub.
The deploy role only trusts jobs running in the `dev` or `demo` GitHub environments
of this repo; fork PRs never get a token.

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

## Not yet in the stack

WAF, SES, Firehose/analytics, Scheduler, per-consumer queues, WebSocket table, and
the refresh-cookie auth endpoints. They land with the milestones that need them (spec §17).
