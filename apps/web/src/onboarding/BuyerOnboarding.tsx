import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { buyerConsentVersion, type BuyerHousehold } from '../../../../packages/shared/src/householdOnboarding';
import { PortalBrand } from '../portal/PortalChrome';
import { authEnabled, beginSignIn, refreshSession, SessionError, signOut, type Session } from '../session';
import './buyer-onboarding.css';

type SearchPreferences = NonNullable<BuyerHousehold['onboarding']>['preferences'];

type HouseholdResult = { household: BuyerHousehold | null };
type Invitation = { status: string; realtorName: string };

class OnboardingError extends Error {
  constructor(readonly code: string) { super(code); }
}

async function request<T>(path: string, signal?: AbortSignal, session?: Session, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method, signal, cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: {
      ...(session && { Authorization: 'Bearer ' + session.accessToken, 'X-Active-Role': 'BUYER' }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new OnboardingError(result?.error?.code ?? 'UNAVAILABLE');
  return result;
}

function SetupPage({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => { document.title = title + ' | TrueNorth'; }, [title]);
  return <div className="portal buyer-setup">
    <header className="buyer-chrome"><PortalBrand to="/" /></header>
    <main className="portal-panel setup-card">
      <h1>{title}</h1>
      {children}
    </main>
  </div>;
}

export function BuyerInvitation({ token, session, onSession }: {
  token: string; session: Session | null; onSession: (session: Session | null) => void;
}) {
  const [invite, setInvite] = useState<Invitation>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(!session);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    const controller = new AbortController();
    request<Invitation>('/invites/' + encodeURIComponent(token), controller.signal).then((value) => { if (!controller.signal.aborted) setInvite(value); }, (failure) => {
      if (!controller.signal.aborted) setError(failure instanceof OnboardingError ? failure.code : 'UNAVAILABLE');
    });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (session) { setChecking(false); return; }
    let active = true;
    refreshSession().then(
      (value) => { if (active) onSession(value); },
      (failure) => { if (active && (!(failure instanceof SessionError) || !['expired', 'inactive'].includes(failure.reason))) setError('UNAVAILABLE'); },
    ).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [session, onSession]);

  async function continueWithGoogle() {
    setBusy(true);
    setError('');
    try { await beginSignIn('buyer', token); }
    catch { setError('UNAVAILABLE'); setBusy(false); }
  }

  async function switchAccount() {
    setBusy(true);
    try {
      await signOut(token);
      onSession(null);
    } catch { setError('UNAVAILABLE'); setBusy(false); }
  }

  async function accept() {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      await request<HouseholdResult>('/invites/' + encodeURIComponent(token) + '/accept', undefined, session, 'POST', {});
      navigate('/buyer/onboarding', { replace: true });
    } catch (failure) {
      setError(failure instanceof OnboardingError ? failure.code : 'UNAVAILABLE');
      setBusy(false);
    }
  }

  if (invite?.status === 'expired' || ['INVITE_INVALID', 'INVITE_EXPIRED', 'INVITE_REVOKED', 'INVITE_NOT_FOUND'].includes(error)) {
    return <SetupPage title="This invitation is no longer available">
      <p>Ask your Realtor to send you a new link.</p><Link to="/" className="portal-button">Back to TrueNorth</Link>
    </SetupPage>;
  }

  const canAccept = session?.user.roles.includes('BUYER');
  const mismatch = error === 'INVITE_EMAIL_MISMATCH';
  const alreadyPaired = error === 'BUYER_ALREADY_PAIRED';
  const acceptedByAnotherAccount = error === 'INVITE_ACCEPTED';
  return <SetupPage title="You’re invited to TrueNorth">
    {invite && <p>{invite.realtorName} invited you to set up your buyer workspace.</p>}
    {checking || (!invite && !error) ? <p role="status">Checking your invitation…</p> : null}
    {!checking && invite && <>
      {session && <p>Signed in as <strong>{session.user.email}</strong></p>}
      {mismatch && <p className="setup-error" role="alert">This Google account uses a different email address. Use the address that received the invitation.</p>}
      {alreadyPaired && <p role="alert">You’re already connected to a Realtor in TrueNorth.</p>}
      {acceptedByAnotherAccount && <p role="alert">This invitation has already been used. Ask your Realtor for help if you can’t open Buyer Home.</p>}
      {session && !canAccept && <p>Continue with Google using the invited email address to open Buyer access.</p>}
      {error && !mismatch && !alreadyPaired && !acceptedByAnotherAccount && <p className="setup-error" role="alert">We couldn’t continue. Please try again.</p>}
      <div className="setup-actions">
        {!canAccept && <button className="portal-button portal-button--primary" type="button" disabled={busy || !authEnabled} onClick={continueWithGoogle}>Continue with Google</button>}
        {canAccept && !mismatch && !alreadyPaired && !acceptedByAnotherAccount && <button className="portal-button portal-button--primary" type="button" disabled={busy} onClick={accept}>{busy ? 'Accepting…' : 'Accept invitation'}</button>}
        {session && !alreadyPaired && <button type="button" className="portal-button" disabled={busy} onClick={switchAccount}>Use a different Google account</button>}
        {alreadyPaired && <Link to="/buyer/home" className="portal-button portal-button--primary">Open Buyer Home</Link>}
      </div>
      {!canAccept && !authEnabled && <p>Google sign-in is currently unavailable.</p>}
    </>}
    {!invite && error && <p className="setup-error" role="alert">We couldn’t check this invitation. Refresh the page to try again.</p>}
  </SetupPage>;
}

export function BuyerWorkspace({ session, setup, waiting, children }: {
  session: Session; setup?: boolean; waiting?: boolean; children?: (household: BuyerHousehold) => ReactNode;
}) {
  const [result, setResult] = useState<HouseholdResult>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    request<HouseholdResult>('/buyer/household', controller.signal, session).then((value) => { if (!controller.signal.aborted) setResult(value); }, () => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [session, attempt]);

  if (error) return <SetupPage title="We couldn’t open your workspace">
    <p>Check your connection and try again.</p><button type="button" className="portal-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
  </SetupPage>;
  if (!result) return <SetupPage title="Opening your workspace"><p role="status">One moment…</p></SetupPage>;
  if (!result.household && !waiting) return <Navigate to="/buyer/waiting" replace />;
  if (!result.household) return <SetupPage title="Waiting for your invitation">
    <p>Ask your Realtor for a TrueNorth invitation. Open the link they share with you to get started.</p>
    <Link className="portal-button" to="/account">View your account</Link>
  </SetupPage>;
  if (result.household.onboardingRequired) {
    if (setup) return <OnboardingForm session={session} household={result.household} />;
    return <Navigate to="/buyer/onboarding" replace />;
  }
  return setup || waiting ? <Navigate to="/buyer/home" replace /> : children?.(result.household);
}

function OnboardingForm({ session, household }: { session: Session; household: BuyerHousehold }) {
  const [step, setStep] = useState<'consent' | 'preferences' | 'done'>('consent');
  const [consents, setConsents] = useState({ terms: false, privacy: false, dataSharing: false });
  const [fields, setFields] = useState({ locations: '', budgetMin: '', budgetMax: '', bedsMin: '', bathsMin: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(step);

  useEffect(() => {
    if (previousStep.current !== step) stepHeading.current?.focus();
    previousStep.current = step;
  }, [step]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    const locations = [...new Set(fields.locations.split(',').map((value) => value.trim()).filter(Boolean))];
    if (locations.length < 1 || locations.length > 10 || locations.some((location) => location.length > 100)) {
      setError('Enter between 1 and 10 cities, neighborhoods, or ZIP codes, separated by commas.');
      return;
    }
    const preferences: SearchPreferences = {
      locations,
      budgetMin: fields.budgetMin ? Number(fields.budgetMin) : undefined,
      budgetMax: fields.budgetMax ? Number(fields.budgetMax) : undefined,
      bedsMin: fields.bedsMin ? Number(fields.bedsMin) : undefined,
      bathsMin: fields.bathsMin ? Number(fields.bathsMin) : undefined,
    };
    if (preferences.budgetMin !== undefined && preferences.budgetMax !== undefined && preferences.budgetMin > preferences.budgetMax) {
      setError('Enter a maximum budget that is at least as high as your minimum.');
      return;
    }
    setBusy(true);
    try {
      await request<HouseholdResult>('/buyer/household/onboarding', undefined, session, 'PATCH', { consentVersion: buyerConsentVersion, consents, preferences });
      setStep('done');
    } catch (failure) {
      setError(failure instanceof OnboardingError && failure.code === 'VALIDATION_ERROR'
        ? 'Review your search areas and price range, then try again.' : 'We couldn’t save your setup. Please try again.');
    } finally { setBusy(false); }
  }

  return <SetupPage title="Set up your buyer workspace">
    <p>{household.realtorName} will use your preferences to find homes to share with you.</p>
    {step === 'consent' && <form onSubmit={(event) => { event.preventDefault(); setStep('preferences'); }}>
      <p className="portal-label">Step 1 of 2</p>
      <h2 ref={stepHeading} tabIndex={-1}>How TrueNorth works</h2>
      <fieldset className="setup-checks">
        <legend className="setup-visually-hidden">Required acknowledgments</legend>
        <label><input type="checkbox" required checked={consents.terms} onChange={(e) => setConsents({ ...consents, terms: e.target.checked })} /> <span>I agree to use this workspace for my home search and messages with my Realtor.</span></label>
        <label><input type="checkbox" required checked={consents.privacy} onChange={(e) => setConsents({ ...consents, privacy: e.target.checked })} /> <span>I understand that TrueNorth stores my account details and the information I enter to run my workspace.</span></label>
        <label><input type="checkbox" required checked={consents.dataSharing} onChange={(e) => setConsents({ ...consents, dataSharing: e.target.checked })} /> <span>I agree to share my search preferences with {household.realtorName}.</span></label>
      </fieldset>
      <button type="submit" className="portal-button portal-button--primary">Continue to home preferences</button>
    </form>}
    {step === 'preferences' && <form onSubmit={save}>
      <p className="portal-label">Step 2 of 2</p>
      <h2 ref={stepHeading} tabIndex={-1}>What are you looking for?</h2>
      <label htmlFor="setup-locations">Where are you looking?</label>
      <input id="setup-locations" required maxLength={1009} value={fields.locations} onChange={(e) => setFields({ ...fields, locations: e.target.value })} aria-describedby="setup-locations-help" />
      <p className="portal-muted" id="setup-locations-help">Enter a city, neighborhood, or ZIP code. Separate multiple areas with commas.</p>
      <div className="setup-field-grid">
        <label>Minimum budget ($, optional)<input type="number" min="0" max="100000000" step="1" value={fields.budgetMin} onChange={(e) => setFields({ ...fields, budgetMin: e.target.value })} /></label>
        <label>Maximum budget ($, optional)<input type="number" min="1" max="100000000" step="1" value={fields.budgetMax} onChange={(e) => setFields({ ...fields, budgetMax: e.target.value })} /></label>
        <label>Bedrooms (optional)<input type="number" min="0" max="20" step="1" value={fields.bedsMin} onChange={(e) => setFields({ ...fields, bedsMin: e.target.value })} /></label>
        <label>Bathrooms (optional)<input type="number" min="0" max="20" step="0.5" value={fields.bathsMin} onChange={(e) => setFields({ ...fields, bathsMin: e.target.value })} /></label>
      </div>
      {error && <p className="setup-error" role="alert">{error}</p>}
      <div className="setup-actions">
        <button type="button" className="portal-button" disabled={busy} onClick={() => setStep('consent')}>Back</button>
        <button type="submit" className="portal-button portal-button--primary" disabled={busy}>{busy ? 'Saving…' : 'Save and finish'}</button>
      </div>
    </form>}
    {step === 'done' && <>
      <h2 ref={stepHeading} tabIndex={-1}>You’re all set</h2>
      <p>Your preferences are saved. When your Realtor sends you a home, you’ll see it in Buyer Home.</p>
      <div className="setup-actions">
        <Link to="/buyer/home" className="portal-button portal-button--primary" replace>Open Buyer Home</Link>
        {session.user.roles.includes('REALTOR') && <Link to="/realtor/today" className="portal-button" replace>Open Realtor Today</Link>}
      </div>
    </>}
  </SetupPage>;
}
