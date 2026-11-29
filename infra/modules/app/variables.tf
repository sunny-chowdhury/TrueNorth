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
