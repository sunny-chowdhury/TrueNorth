// Cognito JWT verification in-app (jose + JWKS), carried over from Sustain.
// M0 follow-up: roles from USER#/METADATA, X-Active-Role, assertHouseholdAccess (spec §3.3).
import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../utils/config';
import { AppError } from '../utils/errors';

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJwks() {
  if (!config.cognito.issuer) throw new Error('COGNITO_ISSUER is not set');
  jwks ??= createRemoteJWKSet(new URL(`${config.cognito.issuer}/.well-known/jwks.json`));
  return jwks;
}

export interface AuthenticatedRequest extends Request {
  auth?: { sub: string; email?: string; clientId: string };
}

export async function authenticate(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('No token provided', 401, 'UNAUTHORIZED');

    // Cognito access tokens carry client_id (not aud) and token_use=access.
    const { payload } = await jwtVerify(header.slice(7), getJwks(), { issuer: config.cognito.issuer });
    if (payload.token_use !== 'access' || payload.client_id !== config.cognito.clientId) {
      throw new AppError('Invalid token', 401, 'UNAUTHORIZED');
    }

    req.auth = {
      sub: payload.sub as string,
      email: payload.email as string | undefined,
      clientId: payload.client_id as string,
    };
    next();
  } catch (error) {
    next(error instanceof AppError ? error : new AppError('Invalid or expired token', 401, 'UNAUTHORIZED'));
  }
}
