# ---------- Compute (spec §10): api on ECS Express Mode, worker as a plain Fargate service ----------
resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/truenorth/${var.environment}/api"
  retention_in_days = 30
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/truenorth/${var.environment}/worker"
  retention_in_days = 30
}

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution role: pull image, write logs, inject secrets.
resource "aws_iam_role" "execution" {
  name               = "${local.name}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "execution_managed" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secrets" {
  name = "read-app-secrets"
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = [aws_secretsmanager_secret.cognito_web.arn]
    }]
  })
}

# Task role: what the app itself can touch. Least privilege per spec §2.1.
resource "aws_iam_role" "task" {
  name               = "${local.name}-ecs-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy" "task" {
  name = "app-access"
  role = aws_iam_role.task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid    = "DynamoDB"
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem",
          "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:BatchWriteItem",
          "dynamodb:TransactWriteItems", "dynamodb:TransactGetItems", "dynamodb:ConditionCheckItem"
        ]
        Resource = [
          aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/*",
          aws_dynamodb_table.messages.arn, aws_dynamodb_table.audit.arn
        ]
      },
      {
        Sid      = "Uploads"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.uploads.arn, "${aws_s3_bucket.uploads.arn}/*"]
      },
      {
        Sid      = "Kms"
        Effect   = "Allow"
        Action   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
        Resource = [aws_kms_key.data.arn]
      },
      {
        Sid      = "Events"
        Effect   = "Allow"
        Action   = ["events:PutEvents"]
        Resource = [aws_cloudwatch_event_bus.main.arn]
      },
      {
        Sid      = "WorkerQueue"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility", "sqs:GetQueueAttributes", "sqs:SendMessage"]
        Resource = [aws_sqs_queue.worker.arn]
      }
      ], var.invite_from_email == "" ? [] : [{
        Sid      = "SendBuyerInvitations"
        Effect   = "Allow"
        Action   = ["ses:SendEmail"]
        Resource = ["arn:aws:ses:${var.aws_region}:${local.account_id}:identity/${coalesce(var.invite_ses_identity, var.invite_from_email)}"]
        Condition = {
          StringEquals = { "ses:FromAddress" = var.invite_from_email }
        }
    }])
  })
}

# Infrastructure role: lets Express Mode manage the ALB, target groups, SGs, certs, scaling.
resource "aws_iam_role" "ecs_infrastructure" {
  name = "${local.name}-ecs-infrastructure"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_infrastructure" {
  role       = aws_iam_role.ecs_infrastructure.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSInfrastructureRoleforExpressGatewayServices"
}

locals {
  # Env contract read by apps/api (src/index.ts, src/worker.ts).
  app_env = {
    ALTERNATE_APP_ORIGIN        = var.app_hostname == "" ? "" : "https://${var.app_hostname}"
    NODE_ENV                    = "production"
    APP_ENV                     = var.environment
    APP_VERSION                 = var.app_version
    PORT                        = "4000"
    LOG_LEVEL                   = "info"
    AWS_REGION                  = var.aws_region
    TABLE_MAIN                  = aws_dynamodb_table.main.name
    TABLE_MESSAGES              = aws_dynamodb_table.messages.name
    TABLE_AUDIT                 = aws_dynamodb_table.audit.name
    S3_BUCKET_UPLOADS           = aws_s3_bucket.uploads.bucket
    EVENT_BUS_NAME              = aws_cloudwatch_event_bus.main.name
    WORKER_QUEUE_URLS           = aws_sqs_queue.worker.url
    INVITE_FROM_EMAIL           = var.invite_from_email
    MIN_EXTENSION_VERSION       = "0.0.0"
    COGNITO_USER_POOL_ID        = aws_cognito_user_pool.main.id
    COGNITO_ISSUER              = "https://cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.main.id}"
    COGNITO_DOMAIN              = "${aws_cognito_user_pool_domain.main.domain}.auth.${var.aws_region}.amazoncognito.com"
    COGNITO_EXTENSION_CLIENT_ID = one(aws_cognito_user_pool_client.extension[*].id) == null ? "" : one(aws_cognito_user_pool_client.extension[*].id)
  }
  app_secrets = {
    COGNITO_CLIENT_ID     = "${aws_secretsmanager_secret.cognito_web.arn}:clientId::"
    COGNITO_CLIENT_SECRET = "${aws_secretsmanager_secret.cognito_web.arn}:clientSecret::"
    APP_ORIGIN            = "${aws_secretsmanager_secret.cognito_web.arn}:appOrigin::"
  }
}

resource "aws_ecs_express_gateway_service" "api" {
  service_name            = "${local.name}-api"
  cluster                 = aws_ecs_cluster.main.name
  execution_role_arn      = aws_iam_role.execution.arn
  infrastructure_role_arn = aws_iam_role.ecs_infrastructure.arn
  task_role_arn           = aws_iam_role.task.arn
  cpu                     = var.api_cpu
  memory                  = var.api_memory
  health_check_path       = "/health"
  # false on purpose: on the very first apply the Cognito secret version is written
  # after CloudFront exists, so tasks retry until it does. The deploy job's smoke
  # test is the real readiness gate.
  wait_for_steady_state = false

  primary_container {
    image          = var.api_image
    container_port = 4000

    aws_logs_configuration {
      log_group         = aws_cloudwatch_log_group.api.name
      log_stream_prefix = "api"
    }

    dynamic "environment" {
      for_each = local.app_env
      content {
        name  = environment.key
        value = environment.value
      }
    }

    dynamic "secret" {
      for_each = local.app_secrets
      content {
        name       = secret.key
        value_from = secret.value
      }
    }
  }

  scaling_target {
    auto_scaling_metric       = "AVERAGE_CPU"
    auto_scaling_target_value = 60
    min_task_count            = 1
    max_task_count            = var.environment == "demo" ? 4 : 2
  }

  # Keep policies alive until the service has drained (provider docs note).
  depends_on = [
    aws_iam_role_policy_attachment.ecs_infrastructure,
    aws_iam_role_policy_attachment.execution_managed,
    aws_iam_role_policy.execution_secrets,
    aws_iam_role_policy.task,
  ]
}

# ---------- Worker: same image, different command, no load balancer ----------
resource "aws_security_group" "worker" {
  name        = "${local.name}-worker"
  description = "Worker tasks: egress only"
  vpc_id      = data.aws_vpc.selected.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${local.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.worker_cpu
  memory                   = var.worker_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([{
    name        = "worker"
    image       = var.api_image
    essential   = true
    command     = ["node", "apps/api/dist/worker.js"]
    environment = [for k, v in local.app_env : { name = k, value = v }]
    secrets     = [for k, v in local.app_secrets : { name = k, valueFrom = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.worker.name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "worker"
      }
    }
  }])
}

resource "aws_ecs_service" "worker" {
  name            = "${local.name}-worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = data.aws_subnets.selected.ids
    security_groups  = [aws_security_group.worker.id]
    assign_public_ip = true # public subnets, no NAT gateway (spec §16)
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  wait_for_steady_state = true

  # Not in the CloudFront chain, so the worker can wait for the secret value safely.
  depends_on = [
    aws_iam_role_policy.task,
    aws_iam_role_policy.execution_secrets,
    aws_secretsmanager_secret_version.cognito_web,
  ]
}

locals {
  # ingress_paths[*].endpoint is the Express-Mode ALB URL; CloudFront wants a bare host.
  api_endpoint = one([for p in aws_ecs_express_gateway_service.api.ingress_paths : p.endpoint if p.access_type == "PUBLIC"])
  api_host     = trimsuffix(replace(replace(local.api_endpoint, "https://", ""), "http://", ""), "/")
}
