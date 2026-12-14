# dev environment. Applied by GitHub Actions (.github/workflows/deploy.yml).
# Backend bucket is passed at init: -backend-config="bucket=truenorth-tfstate-<account_id>"
terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.23"
    }
  }
  backend "s3" {
    key          = "envs/dev/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = { Project = "TrueNorth", Environment = "dev", ManagedBy = "Terraform" }
  }
}

variable "api_image" {
  type = string
}

variable "app_version" {
  type    = string
  default = "dev"
}

variable "google_client_id" {
  type    = string
  default = ""
}

variable "google_client_secret" {
  type      = string
  default   = ""
  sensitive = true
}

variable "alert_email" {
  type    = string
  default = ""
}

variable "extension_redirect_url" {
  type    = string
  default = ""
}

variable "invite_from_email" {
  type    = string
  default = ""
}

variable "invite_ses_identity" {
  type    = string
  default = ""
}

variable "app_hostname" {
  type    = string
  default = ""
}

variable "app_certificate_arn" {
  type    = string
  default = ""
}

module "app" {
  source                 = "../../modules/app"
  environment            = "dev"
  api_image              = var.api_image
  app_version            = var.app_version
  app_hostname           = var.app_hostname
  app_certificate_arn    = var.app_certificate_arn
  google_client_id       = var.google_client_id
  google_client_secret   = var.google_client_secret
  alert_email            = var.alert_email
  extension_redirect_url = var.extension_redirect_url
  invite_from_email      = var.invite_from_email
  invite_ses_identity    = var.invite_ses_identity
}

output "app" {
  value = module.app
}
