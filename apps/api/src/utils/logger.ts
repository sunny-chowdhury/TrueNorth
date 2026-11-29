import winston from 'winston';

// Structured JSON to stdout; ECS ships it to CloudWatch Logs.
export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  defaultMeta: { env: process.env.APP_ENV || 'local' },
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  transports: [new winston.transports.Console()],
});
