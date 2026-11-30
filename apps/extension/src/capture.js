import { config } from './config.js';
import { normalizeListingUrl } from './input.js';

const scope = 'truenorth/extension';
const sessionKey = 'trueNorthExtensionSession';
const signedIn = document.getElementById('signed-in');
const signedOut = document.getElementById('signed-out');
const signIn = document.getElementById('sign-in');
const signOut = document.getElementById('sign-out');
const form = document.getElementById('capture');
const urlInput = document.getElementById('url');
const propertyInput = document.getElementById('property-id');
const buyerSelect = document.getElementById('buyer');
const manageBuyers = document.getElementById('manage-buyers');
const submit = document.getElementById('send');
const status = document.getElementById('status');
const error = document.getElementById('error');
const signup = document.getElementById('web-signup');
const configured = Boolean(config.cognitoDomain && config.clientId);
let expiryTimer;

signup.href = new URL('/login/realtor', config.apiOrigin).href;
manageBuyers.href = new URL('/realtor/today', config.apiOrigin).href;
signIn.disabled = !configured;
if (!configured) announce('Complete the extension setup before signing in.', true);

function announce(message = '', failed = false) {
  status.textContent = failed ? '' : message;
  error.textContent = failed ? message : '';
  error.hidden = !failed;
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomValue() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function authorizeRealtor() {
  const redirect = new URL(chrome.identity.getRedirectURL());
  const state = randomValue();
  const verifier = randomValue();
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const authorize = new URL(`https://${config.cognitoDomain}/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: redirect.href,
    identity_provider: 'Google',
    scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();

  const result = await chrome.identity.launchWebAuthFlow({ url: authorize.href, interactive: true });
  if (!result) throw new Error('Google sign-in was closed.');
  const callback = new URL(result);
  const code = callback.searchParams.get('code');
  if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.searchParams.get('state') !== state || !code) {
    throw new Error('Google sign-in could not be verified. Try again.');
  }

  const response = await fetch(`https://${config.cognitoDomain}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: config.clientId,
      redirect_uri: redirect.href, code, code_verifier: verifier,
    }),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Cognito could not complete sign-in. Try again.');
  const tokens = await response.json();
  if (typeof tokens.access_token !== 'string' || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
    throw new Error('Cognito did not return a valid session.');
  }
  return { token: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
}

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, token, body) {
  const response = await fetch(new URL(path, config.apiOrigin), {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Active-Role': 'REALTOR',
      'X-Client': `extension/${chrome.runtime.getManifest().version}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (response.ok) return response.json();
  const info = await response.json().catch(() => null);
  const messages = {
    SIGNIN_INCOMPLETE: 'Open TrueNorth Realtor sign-in to set up your profile first.',
    ROLE_NOT_HELD: 'This Google account does not have the TrueNorth Realtor role.',
    ACCOUNT_INACTIVE: 'This TrueNorth account is inactive.',
    NOT_FOUND: 'The Buyer is no longer available. Reopen the extension to refresh the list.',
    CONFLICT: 'This property is already in the selected Buyer’s feed.',
    VALIDATION_ERROR: 'Review the Zillow URL, property ID, and property details.',
  };
  const code = info?.error?.code;
  throw new RequestError(Object.hasOwn(messages, code) ? messages[code] : 'TrueNorth could not complete the request. Try again.', response.status);
}

async function loadSession() {
  const stored = (await chrome.storage.session.get(sessionKey))[sessionKey];
  if (stored?.expiresAt > Date.now()) return stored;
  await chrome.storage.session.remove(sessionKey);
}

async function clearSession(message = '') {
  clearTimeout(expiryTimer);
  await chrome.storage.session.remove(sessionKey);
  signedIn.hidden = true;
  signedOut.hidden = false;
  announce(message);
}

function showBuyers(session, buyers) {
  buyerSelect.replaceChildren(new Option(buyers.length ? 'Choose a Buyer' : 'No paired Buyers', ''));
  for (const { householdId, displayName } of buyers) buyerSelect.add(new Option(displayName, householdId));
  buyerSelect.disabled = !buyers.length;
  manageBuyers.hidden = Boolean(buyers.length);
  submit.disabled = true;
  signedIn.hidden = false;
  signedOut.hidden = true;
  announce(buyers.length ? '' : 'A Buyer appears here once they have an active pairing with you.');
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => void clearSession('Sign in again to send a listing.'), Math.max(0, session.expiresAt - Date.now()));
}

signIn.addEventListener('click', async () => {
  signIn.disabled = true;
  announce('Opening Google sign-in…');
  try {
    const session = await authorizeRealtor();
    const { buyers } = await api('/api/v1/extension/buyers', session.token);
    await chrome.storage.session.set({ [sessionKey]: session });
    showBuyers(session, buyers);
  } catch (failure) {
    announce(failure instanceof RequestError ? failure.message : 'Sign-in could not be completed. Check the extension setup and try again.', true);
  } finally {
    signIn.disabled = false;
  }
});
signOut.addEventListener('click', () => void clearSession('Signed out.'));
buyerSelect.addEventListener('change', () => { submit.disabled = !buyerSelect.value; });
urlInput.addEventListener('input', () => urlInput.setCustomValidity(''));
propertyInput.addEventListener('input', () => propertyInput.setCustomValidity(''));
urlInput.addEventListener('change', () => {
  const listing = normalizeListingUrl(urlInput.value);
  if (listing && !propertyInput.value) propertyInput.value = listing.propertyId;
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const parsed = normalizeListingUrl(urlInput.value);
  if (!parsed) {
    urlInput.setCustomValidity('Enter an HTTPS Zillow property detail URL.');
    urlInput.reportValidity();
    return;
  }
  if (parsed.propertyId !== propertyInput.value) {
    propertyInput.setCustomValidity('The property ID must match the listing URL.');
    propertyInput.reportValidity();
    return;
  }
  const data = new FormData(form);
  const selected = buyerSelect.selectedOptions[0]?.textContent;
  submit.disabled = true;
  announce('Sending the listing…');
  try {
    const session = await loadSession();
    if (!session) {
      await clearSession('Sign in again to send a listing.');
      return;
    }
    const result = await api('/api/v1/extension/listings', session.token, {
      householdId: data.get('householdId'),
      url: parsed.url,
      propertyId: parsed.propertyId,
      beds: Number(data.get('beds')),
      baths: Number(data.get('baths')),
      sqft: Number(data.get('sqft')),
    });
    form.reset();
    announce(result.alreadySent ? `This listing is already in ${selected}’s feed.` : `Listing sent to ${selected}’s feed.`);
  } catch (failure) {
    if (failure instanceof RequestError && [401, 403].includes(failure.status)) await clearSession();
    announce(failure instanceof RequestError ? failure.message : 'The listing could not be sent. Try again.', true);
  } finally {
    submit.disabled = !buyerSelect.value;
  }
});

async function restore() {
  if (!configured) return;
  try {
    const session = await loadSession();
    if (!session) return;
    const { buyers } = await api('/api/v1/extension/buyers', session.token);
    showBuyers(session, buyers);
  } catch (failure) {
    await clearSession();
    announce(failure instanceof RequestError ? failure.message : 'Your sign-in could not be restored. Try signing in again.', true);
  }
}
void restore();
