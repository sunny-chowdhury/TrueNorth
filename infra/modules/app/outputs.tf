output "app_url" {
  value = local.app_url
}

output "api_origin" {
  value = local.api_endpoint
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.main.id
}

output "static_bucket" {
  value = aws_s3_bucket.static.bucket
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.main.id
}

output "cognito_web_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "cognito_extension_client_id" {
  value = one(aws_cognito_user_pool_client.extension[*].id)
}

output "cognito_domain" {
  value = "${aws_cognito_user_pool_domain.main.domain}.auth.${var.aws_region}.amazoncognito.com"
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "event_bus_name" {
  value = aws_cloudwatch_event_bus.main.name
}

output "google_sign_in_enabled" {
  value = local.google_on
}
