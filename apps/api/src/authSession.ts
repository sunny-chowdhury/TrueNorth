import { NextFunction, Request, Response, Router } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { TokenVerifier } from './middleware/auth';
import { validate } from './middleware/validate';
import { UserRecord, UserRepo } from './repo/users';
import { AppError } from './utils/errors';
import { logger } from './utils/logger';

const COOKIE = '__Secure-tn_rt';
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1/auth' } as const;
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

const loginInput = z.object({
  body: z.object({
    code: z.string().min(1).max(2048),
    redirectUri: z.string().url().max(2048),
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    intent: z.enum(['buyer', 'realtor']).optional(),
  }).strict(),
});

const tokenResponse = z.object({
  access_token: z.string().min(1),
  id_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
});

const verifiedIdentity = z.object({
  sub: z.string().min(1),
  email: z.string().email(),
  email_verified: z.literal(true),
  name: z.string().optional(),
  nonce: z.string(),
  token_use: z.literal('id'),
});

export interface AuthSessionDependencies {
  origin: string;
  alternateOrigin?: string;
  clientId: string;
  clientSecret: string;
  domain: string;
  issuer: string;
  users: UserRepo;
  verify: TokenVerifier;
  verifyIdentity?: TokenVerifier;
  request?: typeof fetch;
}

function signinFailed() {
  return new AppError('The sign-in session is invalid or expired', 401, 'SIGNIN_FAILED');
}

function activeUser(user: UserRecord | null) {
  if (!user) throw signinFailed();
  if (user.status !== 'active') throw new AppError('Account is not active', 403, 'ACCOUNT_INACTIVE');
  const { userId, email, name, roles } = user;
  return { userId, email, name, roles };
}

export function authSessionRouter(deps: AuthSessionDependencies) {
  const router = Router();
  const request = deps.request ?? fetch;
  const jwks = createRemoteJWKSet(new URL(`${deps.issuer}/.well-known/jwks.json`));
  const verifyIdentity = deps.verifyIdentity ?? (async (token: string) => {
    const { payload } = await jwtVerify(token, jwks, { issuer: deps.issuer, audience: deps.clientId });
    return payload;
  });
  const authorization = `Basic ${Buffer.from(`${deps.clientId}:${deps.clientSecret}`).toString('base64')}`;

  const origins = new Set([deps.origin, deps.alternateOrigin].filter(Boolean));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const client = req.get('X-Requested-With');
    if (!origins.has(req.get('Origin')) || (client !== 'turnnorth' && client !== 'truenorth')) {
      return next(new AppError('Request origin is not allowed', 403, 'AUTH_ORIGIN'));
    }
    next();
  });

  async function cognito(path: 'token' | 'revoke', parameters: Record<string, string>) {
    try {
      return await request(`https://${deps.domain}/oauth2/${path}`, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: deps.clientId, ...parameters }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new AppError('Sign-in provider is temporarily unavailable', 502, 'AUTH_UNAVAILABLE');
    }
  }

  async function tokens(parameters: Record<string, string>) {
    const response = await cognito('token', parameters);
    if (response.status >= 500 || response.status === 429) {
      throw new AppError('Sign-in provider is temporarily unavailable', 502, 'AUTH_UNAVAILABLE');
    }
    if (!response.ok) throw signinFailed();
    const parsed = tokenResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new AppError('Unexpected sign-in provider response', 502, 'AUTH_UNAVAILABLE');
    return parsed.data;
  }

  async function webSubject(token: string) {
    const payload = await deps.verify(token).catch(() => { throw signinFailed(); });
    if (payload.client_id !== deps.clientId || !payload.sub) throw signinFailed();
    return payload.sub;
  }

  function sendSession(res: Response, token: z.infer<typeof tokenResponse>, user: ReturnType<typeof activeUser>) {
    if (token.refresh_token) {
      // A rotated token retains the original expiry at Cognito. The server rejects expired tokens.
      res.cookie(COOKIE, token.refresh_token, { ...COOKIE_OPTIONS, maxAge: THIRTY_DAYS });
    }
    res.json({ user, accessToken: token.access_token, expiresIn: token.expires_in });
  }

  router.post('/google', validate(loginInput), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { code, codeVerifier, redirectUri, nonce, intent } = req.body as z.infer<typeof loginInput>['body'];
      if (redirectUri !== `${req.get('Origin')}/auth/callback`) throw signinFailed();
      const token = await tokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier });
      const claims = await verifyIdentity(token.id_token).catch(() => { throw signinFailed(); });
      const identity = verifiedIdentity.safeParse(claims);
      const sub = await webSubject(token.access_token);
      if (!identity.success || sub !== identity.data.sub || nonce !== identity.data.nonce || !token.refresh_token) {
        throw signinFailed();
      }
      const { email, name } = identity.data;
      const requestedRole = intent === 'realtor' ? 'REALTOR' : intent === 'buyer' ? 'BUYER' : undefined;
      let user = await deps.users.findByCognitoSub(sub) ?? await deps.users.createFromIdToken({
        sub, email, name, initialRole: requestedRole ?? 'BUYER',
      });
      activeUser(user);
      if (requestedRole && !user.roles.includes(requestedRole)) {
        const otherRole = requestedRole === 'BUYER' ? 'REALTOR' : 'BUYER';
        const enabled = user.roles.includes(otherRole) && user.email === email.toLowerCase()
          ? await deps.users.enablePortalRole({ userId: user.userId, sub, email, role: requestedRole }) : null;
        if (!enabled) throw new AppError('This account could not open the requested portal', 403, 'PORTAL_ACCESS_UNAVAILABLE');
        user = enabled;
      }
      sendSession(res, token, activeUser(user));
    } catch (error) {
      next(error);
    }
  });

  router.post('/refresh', async (req, res, next) => {
    try {
      const refreshToken = req.cookies[COOKIE];
      if (typeof refreshToken !== 'string' || !refreshToken) throw signinFailed();
      const token = await tokens({ grant_type: 'refresh_token', refresh_token: refreshToken });
      const sub = await webSubject(token.access_token);
      sendSession(res, token, activeUser(await deps.users.findByCognitoSub(sub)));
    } catch (error) {
      if (error instanceof AppError && (error.statusCode === 401 || error.code === 'ACCOUNT_INACTIVE')) {
        res.clearCookie(COOKIE, COOKIE_OPTIONS);
      }
      next(error);
    }
  });

  router.post('/logout', async (req, res) => {
    const refreshToken = req.cookies[COOKIE];
    res.clearCookie(COOKIE, COOKIE_OPTIONS);
    if (typeof refreshToken === 'string' && refreshToken) {
      try {
        const response = await cognito('revoke', { token: refreshToken });
        if (!response.ok) logger.warn('Cognito rejected session revocation', { status: response.status });
      } catch {
        logger.warn('Cognito session revocation unavailable');
      }
    }
    res.sendStatus(204);
  });

  return router;
}
