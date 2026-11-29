// All runtime config comes from env vars set by Terraform (infra/modules/app/ecs.tf).
export const config = {
  env: process.env.APP_ENV || 'local',
  version: process.env.APP_VERSION || 'dev',
  port: Number(process.env.PORT || 4000),
  region: process.env.AWS_REGION || 'us-east-1',
  tables: {
    main: process.env.DYNAMODB_TABLE_MAIN || '',
    messages: process.env.DYNAMODB_TABLE_MESSAGES || '',
    audit: process.env.DYNAMODB_TABLE_AUDIT || '',
  },
  uploadsBucket: process.env.S3_BUCKET_UPLOADS || '',
  eventBusName: process.env.EVENT_BUS_NAME || '',
  workerQueueUrl: process.env.WORKER_QUEUE_URL || '',
  cognito: {
    userPoolId: process.env.COGNITO_USER_POOL_ID || '',
    clientId: process.env.COGNITO_CLIENT_ID || '',
    issuer: process.env.COGNITO_ISSUER || '',
  },
};
