import { z } from 'zod';

// Shared enums from Technical Spec §4.4. Domain types land with M1+.
export enum UserRole {
  BUYER = 'BUYER',
  REALTOR = 'REALTOR',
  FIRM_AGENT = 'FIRM_AGENT',
  ADMIN = 'ADMIN',
}

export const userRoleSchema = z.nativeEnum(UserRole);

export interface HealthResponse {
  status: 'healthy';
  service: 'api' | 'worker';
  env: string;
  version: string;
  timestamp: string;
}
