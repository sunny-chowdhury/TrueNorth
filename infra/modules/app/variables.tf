variable "environment" {
  description = "dev | demo"
  type        = string
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "api_image" {
  description = "Full ECR image URI with an immutable tag (git SHA), set by CI"
  type        = string
}

variable "app_version" {
  description = "Git SHA, surfaced by /health"
  type        = string
  default     = "dev"
}

variable "google_client_id" {
  description = "Google OAuth client id. Empty = Google sign-in disabled (infra still deploys)."
  type        = string
  default     = ""
}

variable "google_client_secret" {
  type      = string
  default   = ""
  sensitive = true
}

variable "extension_redirect_url" {
  description = "Exact Chrome identity callback for the unpacked extension. Empty disables the OAuth client."
  type        = string
  default     = ""

  validation {
    condition     = var.extension_redirect_url == "" || can(regex("^https://[a-p]{32}\\.chromiumapp\\.org/$", var.extension_redirect_url))
    error_message = "Use https://<32-character extension ID>.chromiumapp.org/."
  }
}

variable "alert_email" {
  description = "Optional email for alarms (confirm the SNS subscription email)"
  type        = string
  default     = ""
}

variable "api_cpu" {
  type    = string
  default = "512"
}

variable "api_memory" {
  type    = string
  default = "1024"
}

variable "worker_cpu" {
  type    = string
  default = "256"
}

variable "worker_memory" {
  type    = string
  default = "512"
}

variable "vpc_id" {
  description = "VPC for the worker. Empty = the account's default VPC (public subnets, no NAT cost)."
  type        = string
  default     = ""
}

variable "invite_from_email" {
  description = "Optional SES sender address for Buyer invitations."
  type        = string
  default     = ""
}

variable "invite_ses_identity" {
  description = "Verified SES domain or address for the invitation sender. Defaults to the sender address."
  type        = string
  default     = ""
}

variable "app_hostname" {
  type    = string
  default = ""
}

variable "app_certificate_arn" {
  type    = string
  default = ""
}
