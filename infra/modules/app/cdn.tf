# ---------- One origin domain (spec §11.5): SPA from S3, /api/* to the Express-Mode ALB ----------
resource "aws_cloudfront_origin_access_control" "static" {
  name                              = "${local.name}-static"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# SPA fallback without hijacking API 403/404s: rewrite extension-less paths to /index.html.
resource "aws_cloudfront_function" "spa_rewrite" {
  name    = "${local.name}-spa-rewrite"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-EOT
    function handler(event) {
      var req = event.request;
      if (!req.uri.includes('.')) { req.uri = '/index.html'; }
      return req;
    }
  EOT
}

# Security headers for the SPA. Deploys invalidate /* so index.html is never stale.
resource "aws_cloudfront_response_headers_policy" "spa" {
  name = "${local.name}-spa-headers"

  security_headers_config {
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin"
      override        = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
  }
}

locals {
  cf_cache_optimized               = "658327ea-f89d-4fab-a63d-7e88639e58f6"
  cf_cache_disabled                = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
  cf_origin_all_viewer_except_host = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
}

resource "aws_cloudfront_distribution" "main" {
  aliases             = var.app_hostname == "" ? [] : [var.app_hostname]
  enabled             = true
  is_ipv6_enabled     = true
  comment             = "${local.name} web + api"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"

  origin {
    origin_id                = "static"
    domain_name              = aws_s3_bucket.static.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.static.id
  }

  origin {
    origin_id   = "api"
    domain_name = local.api_host
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  default_cache_behavior {
    target_origin_id           = "static"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.cf_cache_optimized
    response_headers_policy_id = aws_cloudfront_response_headers_policy.spa.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_rewrite.arn
    }
  }

  # /health is the API's root health route; exposing it lets deploys smoke-test end to end.
  ordered_cache_behavior {
    path_pattern             = "/health"
    target_origin_id         = "api"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = local.cf_cache_disabled
    origin_request_policy_id = local.cf_origin_all_viewer_except_host
  }

  # API: no caching, forward everything except Host (the ALB routes on its own hostname).
  ordered_cache_behavior {
    path_pattern             = "/api/*"
    target_origin_id         = "api"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = local.cf_cache_disabled
    origin_request_policy_id = local.cf_origin_all_viewer_except_host
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = var.app_hostname == ""
    acm_certificate_arn            = var.app_hostname == "" ? null : var.app_certificate_arn
    ssl_support_method             = var.app_hostname == "" ? null : "sni-only"
    minimum_protocol_version       = var.app_hostname == "" ? null : "TLSv1.2_2021"
  }

  lifecycle {
    precondition {
      condition     = var.app_hostname == "" || var.app_certificate_arn != ""
      error_message = "Set an issued ACM certificate when enabling the custom hostname."
    }
  }
}
