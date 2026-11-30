# ---------- Cognito (spec §3.1, §11.5). No Lambda triggers. ----------
resource "aws_cognito_user_pool" "main" {
  name                     = "${local.name}-users"
  user_pool_tier           = "ESSENTIALS" # needed for refresh token rotation
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "OPTIONAL"
  deletion_protection      = var.environment == "demo" ? "ACTIVE" : "INACTIVE"

  software_token_mfa_configuration {
    enabled = true
  }

  schema {
    name                = "roles"
    attribute_data_type = "String"
    mutable             = true
    string_attribute_constraints {
      min_length = 0
      max_length = 256
    }
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_domain" "main" {
  domain       = "${local.name}-${local.account_id}"
  user_pool_id = aws_cognito_user_pool.main.id
}

resource "aws_cognito_identity_provider" "google" {
  count         = local.google_on ? 1 : 0
  user_pool_id  = aws_cognito_user_pool.main.id
  provider_name = "Google"
  provider_type = "Google"

  provider_details = {
    client_id        = var.google_client_id
    client_secret    = var.google_client_secret
    authorize_scopes = "openid email profile"
  }

  attribute_mapping = {
    email          = "email"
    email_verified = "email_verified"
    name           = "name"
    picture        = "picture"
    username       = "sub"
  }
}

# Confidential web client: the API does the code exchange server-side (spec §11.5).
resource "aws_cognito_user_pool_client" "web" {
  name            = "${local.name}-web"
  user_pool_id    = aws_cognito_user_pool.main.id
  generate_secret = true

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = local.google_on ? ["Google"] : ["COGNITO"]
  callback_urls                        = ["${local.app_url}/auth/callback", "http://localhost:5173/auth/callback"]
  logout_urls                          = [local.app_url, "http://localhost:5173"]
  explicit_auth_flows                  = ["ALLOW_USER_SRP_AUTH"]

  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = 30
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 30
  }

  depends_on = [aws_cognito_identity_provider.google]
}

# The Chrome callback is specific to the installed extension ID.
locals {
  extension_enabled = local.google_on && var.extension_redirect_url != ""
}

resource "aws_cognito_resource_server" "extension" {
  count        = local.extension_enabled ? 1 : 0
  identifier   = "truenorth"
  name         = "TrueNorth API"
  user_pool_id = aws_cognito_user_pool.main.id

  scope {
    scope_name        = "extension"
    scope_description = "Send listings to actively paired Buyers"
  }
}

resource "aws_cognito_user_pool_client" "extension" {
  count           = local.extension_enabled ? 1 : 0
  name            = "${local.name}-extension"
  user_pool_id    = aws_cognito_user_pool.main.id
  generate_secret = false

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = aws_cognito_resource_server.extension[0].scope_identifiers
  supported_identity_providers         = ["Google"]
  callback_urls                        = [var.extension_redirect_url]
  explicit_auth_flows                  = []

  access_token_validity = 15
  token_validity_units {
    access_token = "minutes"
  }

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"

  depends_on = [aws_cognito_identity_provider.google]
}

# Client id + secret go through Secrets Manager so the API service only needs the
# secret's ARN. That breaks the cycle Cognito callback URL → CloudFront → API origin → Cognito.
resource "aws_secretsmanager_secret" "cognito_web" {
  name                    = "truenorth/${var.environment}/cognito-web-client"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "cognito_web" {
  secret_id = aws_secretsmanager_secret.cognito_web.id
  secret_string = jsonencode({
    clientId     = aws_cognito_user_pool_client.web.id
    clientSecret = aws_cognito_user_pool_client.web.client_secret
    appOrigin    = local.app_url
  })
}
