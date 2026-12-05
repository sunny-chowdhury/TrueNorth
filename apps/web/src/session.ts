export type Intent = 'buyer' | 'realtor';

export interface Session {
  accessToken: string;
  expiresIn: number;
  user: { userId: string; email: string; name?: string; roles: string[] };
}

interface OAuthAttempt {
  state: string;
  nonce: string;
  verifier: string;
  intent?: Intent;
  inviteToken?: string;
  createdAt: number;
}

const ATTEMPT_KEY = 'truenorth-oauth';
const INVITE_RESUME_KEY = 'truenorth-invite-resume';
const ATTEMPT_TTL = 10 * 60_000;

export function invitePath(token: unknown) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) ? '/invite/' + token : undefined;
}

export function takeInviteAfterSignOut() {
  const raw = sessionStorage.getItem(INVITE_RESUME_KEY);
  sessionStorage.removeItem(INVITE_RESUME_KEY);
  if (!raw) return;
  const { token, expiresAt } = JSON.parse(raw);
  if (Date.now() < expiresAt) return invitePath(token);
}
const COGNITO_DOMAIN = import.meta.env.VITE_COGNITO_DOMAIN;
const CLIENT_ID = import.meta.env.VITE_COGNITO_CLIENT_ID;
export const authEnabled = Boolean(COGNITO_DOMAIN && CLIENT_ID && import.meta.env.VITE_GOOGLE_SIGN_IN_ENABLED === 'true');

export class SessionError extends Error {
  constructor(public readonly reason: 'expired' | 'cancelled' | 'unavailable' | 'inactive' | 'realtorAccess', public readonly returnPath?: string) { super(reason); }
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomValue() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

const callbackUri = () => new URL('/auth/callback', window.location.origin).href;

export async function beginSignIn(intent?: Intent, inviteToken?: string) {
  if (!authEnabled) throw new SessionError('unavailable');
  const attempt: OAuthAttempt = { state: randomValue(), nonce: randomValue(), verifier: randomValue(), intent, inviteToken, createdAt: Date.now() };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.verifier));
  sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
  const authorize = new URL(`https://${COGNITO_DOMAIN}/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: callbackUri(),
    scope: 'openid email profile',
    identity_provider: 'Google',
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
    state: attempt.state,
    nonce: attempt.nonce,
  }).toString();
  window.location.assign(authorize);
}

async function callSession(endpoint: string, data?: object) {
  const response = await fetch(`/api/v1/auth/${endpoint}`, {
    method: 'POST',
    credentials: 'same-origin',
    referrerPolicy: 'origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'truenorth' },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401) throw new SessionError('expired');
  if (response.status === 403) {
    const code = (await response.json().catch(() => null))?.error?.code;
    if (code === 'ACCOUNT_INACTIVE') throw new SessionError('inactive');
    if (code === 'REALTOR_ACCESS_UNAVAILABLE') throw new SessionError('realtorAccess');
  }
  if (!response.ok) throw new SessionError('unavailable');
  return response;
}

export async function finishSignIn(search: string): Promise<{ session: Session; intent?: Intent; returnPath?: string }> {
  const query = new URLSearchParams(search);
  const raw = sessionStorage.getItem(ATTEMPT_KEY);
  sessionStorage.removeItem(ATTEMPT_KEY);
  window.history.replaceState(window.history.state, '', '/auth/callback');
  if (!raw) throw new SessionError('expired');
  const attempt = JSON.parse(raw) as OAuthAttempt;
  if (query.get('state') !== attempt.state || Date.now() - attempt.createdAt > ATTEMPT_TTL) throw new SessionError('expired');
  const returnPath = invitePath(attempt.inviteToken);
  const retryPath = returnPath ?? (attempt.intent && `/login/${attempt.intent}`);
  const error = query.get('error');
  if (error) throw new SessionError(error === 'access_denied' ? 'cancelled' : 'unavailable', retryPath);
  const code = query.get('code');
  if (!code) throw new SessionError('expired', retryPath);
  try {
    const response = await callSession('google', { code, redirectUri: callbackUri(), codeVerifier: attempt.verifier, nonce: attempt.nonce, intent: attempt.intent });
    return { session: await response.json() as Session, intent: attempt.intent, returnPath };
  } catch (failure) {
    throw new SessionError(failure instanceof SessionError ? failure.reason : 'unavailable', retryPath);
  }
}

function withSessionLock<T>(action: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request('truenorth-session', action) : action();
}

let pendingRefresh: Promise<Session> | undefined;
export function refreshSession(): Promise<Session> {
  pendingRefresh ??= withSessionLock(async () => (await callSession('refresh')).json())
    .finally(() => { pendingRefresh = undefined; });
  return pendingRefresh;
}

export async function signOut(inviteToken?: string) {
  await withSessionLock(async () => { await callSession('logout'); });
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('truenorth-session-events');
    channel.postMessage('signed-out');
    channel.close();
  }
  if (!authEnabled) return;
  if (invitePath(inviteToken)) {
    sessionStorage.setItem(INVITE_RESUME_KEY, JSON.stringify({ token: inviteToken, expiresAt: Date.now() + ATTEMPT_TTL }));
  }
  const logout = new URL(`https://${COGNITO_DOMAIN}/logout`);
  logout.search = new URLSearchParams({ client_id: CLIENT_ID, logout_uri: window.location.origin }).toString();
  window.location.assign(logout);
}
