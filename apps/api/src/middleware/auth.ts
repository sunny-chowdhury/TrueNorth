import { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, JWTPayload, jwtVerify } from 'jose';
import { UserRole } from '@turnnorth/shared';
import { AppError } from '../utils/errors';
import { UserRecord, UserRepo } from '../repo/users';

// Adapted from Sustain's middleware/auth.ts:
//  - verifies the Cognito *access* token (Authorization: Bearer), not the id token
//  - roles come from DynamoDB (USER#id / METADATA.roles), never from token claims
//  - active persona from X-Active-Role (was x-sustain-role), validated against the user's roles
//  - users are looked up by Cognito sub; they are created at login (POST /auth/google), never here
//  - extension tokens (truenorth/extension scope) are limited to capture endpoints

export interface AuthContext {
  user: UserRecord;
  activeRole: UserRole;
  scopes: string[];
  client: 'web' | 'extension';
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

export type TokenVerifier = (token: string) => Promise<JWTPayload>;

const EXTENSION_SCOPE = 'truenorth/extension';

export function cognitoVerifier(opts: { issuer: string; clientIds: string[]; extensionClientId?: string }): TokenVerifier {
  const jwks = createRemoteJWKSet(new URL(`${opts.issuer}/.well-known/jwks.json`));
  return async (token) => {
    const { payload } = await jwtVerify(token, jwks, { issuer: opts.issuer });
    // Cognito access tokens carry client_id (not aud) and token_use=access.
    if (payload.token_use !== 'access') throw new AppError('Access token required', 401, 'UNAUTHORIZED');
    if (!opts.clientIds.includes(payload.client_id as string)) throw new AppError('Unknown client', 401, 'UNAUTHORIZED');
    const hasExtensionScope = String(payload.scope ?? '').split(' ').includes(EXTENSION_SCOPE);
    if (hasExtensionScope !== (Boolean(opts.extensionClientId) && payload.client_id === opts.extensionClientId)) {
      throw new AppError('Invalid extension scope for this client', 403, 'EXTENSION_SCOPE');
    }
    return payload;
  };
}

export function authenticate(deps: { verify: TokenVerifier; users: UserRepo }) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header?.startsWith('Bearer ')) throw new AppError('No token provided', 401, 'UNAUTHORIZED');

      let payload: JWTPayload;
      try {
        payload = await deps.verify(header.slice(7));
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw new AppError('Invalid or expired token', 401, 'UNAUTHORIZED');
      }

      const sub = payload.sub;
      if (!sub) throw new AppError('Token is missing identity claims', 401, 'UNAUTHORIZED');

      const user = await deps.users.findByCognitoSub(sub);
      if (!user) throw new AppError('Sign-in not completed', 401, 'SIGNIN_INCOMPLETE');
      if (user.status !== 'active') throw new AppError('Account is not active', 403, 'ACCOUNT_INACTIVE');

      const requested = (req.headers['x-active-role'] as string | undefined)?.toUpperCase();
      const parsed = requested ? UserRole.safeParse(requested) : null;
      if (parsed && !parsed.success) throw new AppError('Unknown role', 400, 'BAD_ROLE');
      const activeRole = parsed?.success ? parsed.data : user.roles[0];
      if (!activeRole || !user.roles.includes(activeRole)) {
        throw new AppError(`No ${requested ?? 'active'} role on this account`, 403, 'ROLE_NOT_HELD');
      }

      const scopes = String(payload.scope ?? '').split(' ').filter(Boolean);
      req.auth = { user, activeRole, scopes, client: scopes.includes(EXTENSION_SCOPE) ? 'extension' : 'web' };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(new AppError('Not authenticated', 401, 'UNAUTHORIZED'));
    if (roles.length && !roles.includes(req.auth.activeRole)) return next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
    next();
  };
}

/** Extension tokens may only call capture endpoints (tech spec §7.2). Mount on every other router. */
export function webClientOnly(req: AuthedRequest, _res: Response, next: NextFunction) {
  if (req.auth?.client === 'extension') return next(new AppError('Not available to the extension', 403, 'EXTENSION_SCOPE'));
  next();
}
