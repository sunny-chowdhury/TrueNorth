import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CircleCheck, Compass, LoaderCircle } from 'lucide-react';
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { Brand } from './Brand';
import { Marketing, PhotoSlot } from './Marketing';
import { BuyerInvitation, BuyerWorkspace } from './onboarding/BuyerOnboarding';
import { RealtorInvites } from './onboarding/RealtorInvites';
import { BuyerHome, LiveBuyerHome } from './portal/BuyerHome';
import { BuyerReadinessRedirect, BuyerWorkspaceRoute, RealtorPipeline } from './portal/RealtorPipeline';
import { PortalMessages } from './portal/PortalMessages';
import { RealtorToday } from './portal/RealtorToday';
import { authEnabled, beginSignIn, finishSignIn, type Intent, refreshSession, type Session, SessionError, signOut, takeInviteAfterSignOut } from './session';
import './portal/portal.css';

const messages = {
  expired: 'Your sign-in session expired. Please try again.',
  cancelled: 'Sign-in was canceled. You can try again whenever you’re ready.',
  unavailable: 'We couldn’t sign you in. Please try again in a moment.',
  portalAccess: 'We couldn’t open this workspace for your Google account. Check the account you’re using or contact TurnNorth for help.',
  inactive: 'This account is inactive. Contact the person who invited you for help.',
};

const portals = {
  buyer: { path: '/buyer/home', role: 'BUYER', label: 'Buyer Home' },
  realtor: { path: '/realtor/today', role: 'REALTOR', label: 'Realtor Today' },
} as const;
const previewEnabled = import.meta.env.DEV || import.meta.env.VITE_APP_ENV === 'dev';

function Walkthrough() {
  return <>
    <nav className="portal-walkthrough" aria-label="Portal walkthrough">
      <strong>TurnNorth walkthrough</strong>
      <NavLink to="/preview/buyer">Buyer Home</NavLink>
      <NavLink to="/preview/realtor">Realtor Today</NavLink>
      <Link to="/">Marketing site</Link>
    </nav>
    <Outlet />
  </>;
}

function landing(session: Session, intent?: Intent) {
  if (intent && session.user.roles.includes(portals[intent].role)) return portals[intent].path;
  const available = Object.values(portals).filter(({ role }) => session.user.roles.includes(role));
  return available.length === 1 ? available[0]!.path : '/account';
}

function GoogleMark() {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 48 48"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.7h11a9.3 9.3 0 0 1-4.1 6.1v5h6.6c3.9-3.6 6.1-8.7 6.1-14.8Z"/><path fill="#34A853" d="M24 44c5.5 0 10.2-1.8 13.5-4.8l-6.6-5A12.4 12.4 0 0 1 24 36c-5.3 0-9.8-3.5-11.4-8.3H5.8v5.2A20.3 20.3 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.6 27.7a12.1 12.1 0 0 1 0-7.4v-5.2H5.8a20 20 0 0 0 0 17.8l6.8-5.2Z"/><path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3l5.8-5.7A19.5 19.5 0 0 0 24 4 20.3 20.3 0 0 0 5.8 15.1l6.8 5.2C14.2 15.5 18.7 12 24 12Z"/></svg>;
}

function AuthLayout({ children, title }: { children: ReactNode; title: string }) {
  useEffect(() => { document.title = `${title} | TurnNorth`; }, [title]);
  return <main className="auth-layout">
    <div className="auth-main">
      <header className="auth-header"><Brand /></header>
      <div className="auth-center">{children}</div>
      <footer className="auth-footer"><Link to="/"><ArrowLeft size={16} aria-hidden="true" /> Back to TurnNorth</Link></footer>
    </div>
    <aside className="auth-visual">
      <PhotoSlot asset="signin" position="Sign-in" />
      <div className="auth-visual-copy"><Compass size={37} strokeWidth={1.2} aria-hidden="true" /><p>A clearer path <em>home.</em></p><span>From search to close.</span></div>
    </aside>
  </main>;
}

function SignIn({ intent }: { intent?: Intent }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const heading = intent === 'buyer' ? 'Buyer sign-in' : intent === 'realtor' ? 'Realtor sign-in' : 'Sign in to TurnNorth';
  async function continueWithGoogle() {
    setBusy(true);
    setFailed(false);
    try { await beginSignIn(intent); }
    catch { setFailed(true); setBusy(false); }
  }
  return <AuthLayout title={heading}>
    <p className="eyebrow">TurnNorth preview</p>
    <h1>{heading}</h1>
    <p className="auth-description">{intent === 'realtor' ? 'Continue with Google to open your Realtor workspace. You can use the same Google account if you already signed in as a buyer.' : 'Continue with Google to sign in or create a preview account.'}</p>
    <button type="button" className="button google-button" disabled={!authEnabled || busy} onClick={continueWithGoogle}>
      {busy ? <LoaderCircle className="spinner" size={20} aria-hidden="true" /> : <GoogleMark />}
      {busy ? 'Opening Google…' : 'Continue with Google'}
    </button>
    {!authEnabled && <p className="auth-status" role="status">Google sign-in is currently unavailable.</p>}
    {failed && <p className="auth-status" role="alert">{messages.unavailable}</p>}
    <div className="auth-help">
      {intent !== 'realtor' && <p>If you received an invitation, use the email address your Realtor invited.</p>}
      {intent !== 'buyer' && <Link to="/login/buyer">I’m a buyer</Link>}
      {intent !== 'realtor' && <Link to="/login/realtor">I’m a Realtor</Link>}
    </div>
  </AuthLayout>;
}

function Callback({ onSignIn }: { onSignIn: (session: Session) => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const request = useRef<ReturnType<typeof finishSignIn>>();
  const [error, setError] = useState<SessionError>();
  useEffect(() => {
    let active = true;
    request.current ??= finishSignIn(location.search);
    request.current.then(({ session, intent, returnPath }) => {
      if (!active) return;
      onSignIn(session);
      navigate(returnPath ?? landing(session, intent), { replace: true });
    }, (failure: unknown) => {
      if (active) setError(failure instanceof SessionError ? failure : new SessionError('unavailable'));
    });
    return () => { active = false; };
  }, [location.search, navigate, onSignIn]);
  return <AuthLayout title={error ? 'Sign-in help' : 'Signing you in'}>
    {error ? <><h1>{error.reason === 'cancelled' ? 'Sign-in canceled' : 'Try signing in again'}</h1><p className="auth-description" role="alert">{messages[error.reason]}</p><Link className="button button-primary" to={error.returnPath ?? "/login"} replace>{error.returnPath?.startsWith("/invite/") ? "Back to invitation" : "Back to sign in"}</Link></>
      : <div role="status"><LoaderCircle className="spinner" size={29} aria-hidden="true" /><h1>Signing you in…</h1><p className="auth-description">We’re connecting your Google account to TurnNorth.</p></div>}
  </AuthLayout>;
}

function SessionBoundary({ session, onSession }: { session: Session | null; onSession: (value: Session | null) => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [failed, setFailed] = useState(false);
  const loginPath = pathname.startsWith('/buyer') ? '/login/buyer' : pathname.startsWith('/realtor') ? '/login/realtor' : '/login';
  useEffect(() => {
    let active = true;
    setFailed(false);
    function update() {
      refreshSession().then((value) => { if (active) onSession(value); }, (error: unknown) => {
        if (!active) return;
        if (error instanceof SessionError && (error.reason === 'expired' || error.reason === 'inactive')) {
          onSession(null);
          navigate(loginPath, { replace: true });
        } else setFailed(true);
      });
    }
    const timer = window.setTimeout(update, session ? Math.max(5, session.expiresIn - 60) * 1000 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [session, onSession, navigate, loginPath]);
  if (failed) return <AuthLayout title="Session unavailable"><h1>Session unavailable</h1><p className="auth-description" role="alert">{messages.unavailable}</p><Link className="button button-primary" to={loginPath} replace>Back to sign in</Link></AuthLayout>;
  if (session) return <Outlet context={session} />;
  return <AuthLayout title="Checking your session"><div role="status"><LoaderCircle className="spinner" size={29} aria-hidden="true" /><h1>Checking your session…</h1></div></AuthLayout>;
}

function PortalAccess({ intent, children }: { intent: Intent; children: (session: Session) => ReactNode }) {
  const session = useOutletContext<Session>();
  if (session.user.roles.includes(portals[intent].role)) return children(session);
  return <Navigate to={`/login/${intent}`} replace />;
}

function Account({ onSession }: { onSession: (value: Session | null) => void }) {
  const session = useOutletContext<Session>();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const [ending, setEnding] = useState(false);
  async function endSession() {
    setEnding(true);
    setFailed(false);
    try {
      await signOut();
      onSession(null);
      navigate('/', { replace: true });
    } catch {
      setEnding(false);
      setFailed(true);
    }
  }
  return <AuthLayout title="Account">
      <CircleCheck className="account-check" size={32} strokeWidth={1.7} aria-hidden="true" />
      <h1>You’re signed in.</h1>
      <p className="auth-description">Signed in as <strong>{session.user.email}</strong>.</p>
      <div className="actions">
        {Object.values(portals).filter(({ role }) => session.user.roles.includes(role)).map(({ path, label }) => <Link className="button button-primary" to={path} key={path}>{label}</Link>)}
        <button type="button" className="button button-outline" onClick={endSession} disabled={ending}>{ending ? 'Signing out…' : 'Sign out'}</button>
      </div>
      {failed && <p className="auth-status" role="alert">We couldn’t reach the sign-in service. Please try again.</p>}
  </AuthLayout>;
}

function InviteRoute({ session, onSession }: { session: Session | null; onSession: (session: Session | null) => void }) {
  const { token = '' } = useParams();
  return <BuyerInvitation key={token} token={token} session={session} onSession={onSession} />;
}

function MarketingEntry() {
  const navigate = useNavigate();
  useEffect(() => {
    const invitation = takeInviteAfterSignOut();
    if (invitation) navigate(invitation, { replace: true });
  }, [navigate]);
  return <Marketing />;
}

export function App() {
  const location = useLocation();
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => { if (!location.hash) window.scrollTo(0, 0); }, [location.pathname, location.hash]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('truenorth-session-events');
    channel.onmessage = (event) => {
      if (event.data === 'signed-out') setSession(null);
    };
    return () => channel.close();
  }, []);
  return <Routes>
    <Route path="/" element={<MarketingEntry />} />
    <Route path="/login" element={<SignIn key="general" />} />
    <Route path="/login/buyer" element={<SignIn key="buyer" intent="buyer" />} />
    <Route path="/login/realtor" element={<SignIn key="realtor" intent="realtor" />} />
    <Route path="/signup/realtor" element={<Navigate to="/login/realtor" replace />} />
    <Route path="/auth/callback" element={<Callback onSignIn={setSession} />} />
    <Route path="/invite/:token" element={<InviteRoute session={session} onSession={setSession} />} />
    {previewEnabled && <Route path="/preview" element={<Walkthrough />}>
      <Route index element={<Navigate to="/preview/buyer" replace />} />
      <Route path="buyer" element={<BuyerHome />} />
      <Route path="realtor" element={<RealtorToday preview />} />
    </Route>}
    <Route element={<SessionBoundary session={session} onSession={setSession} />}>
      <Route path="/account" element={<Account onSession={setSession} />} />
      <Route path="/buyer" element={<Navigate to={portals.buyer.path} replace />} />
      <Route path="/buyer/waiting" element={<PortalAccess intent="buyer">{(session) => <BuyerWorkspace key={`waiting:${session.user.userId}`} session={session} waiting />}</PortalAccess>} />
      <Route path="/buyer/onboarding" element={<PortalAccess intent="buyer">{(session) => <BuyerWorkspace key={`onboarding:${session.user.userId}`} session={session} setup />}</PortalAccess>} />
      <Route path="/buyer/home" element={<PortalAccess intent="buyer">{(session) => <BuyerWorkspace key={`home:${session.user.userId}`} session={session}>{(household) => <LiveBuyerHome accessToken={session.accessToken} household={household} />}</BuyerWorkspace>}</PortalAccess>} />
      <Route path="/buyer/messages" element={<PortalAccess intent="buyer">{(session) => <BuyerWorkspace key={`messages:${session.user.userId}`} session={session}>{() => <PortalMessages accessToken={session.accessToken} role="BUYER" />}</BuyerWorkspace>}</PortalAccess>} />
      <Route path="/realtor" element={<Navigate to={portals.realtor.path} replace />} />
      <Route path="/realtor/today" element={<PortalAccess intent="realtor">{({ accessToken, user }) => <RealtorToday accessToken={accessToken} name={user.name} />}</PortalAccess>} />
      <Route path="/realtor/pipeline" element={<PortalAccess intent="realtor">{({ accessToken }) => <RealtorPipeline accessToken={accessToken} />}</PortalAccess>} />
      <Route path="/realtor/households/:householdId" element={<PortalAccess intent="realtor">{({ accessToken }) => <BuyerWorkspaceRoute accessToken={accessToken} />}</PortalAccess>} />
      <Route path="/realtor/households/:householdId/readiness" element={<PortalAccess intent="realtor">{() => <BuyerReadinessRedirect />}</PortalAccess>} />
      <Route path="/realtor/invites" element={<PortalAccess intent="realtor">{({ accessToken }) => <RealtorInvites accessToken={accessToken} />}</PortalAccess>} />
      <Route path="/realtor/messages" element={<PortalAccess intent="realtor">{({ accessToken }) => <PortalMessages accessToken={accessToken} role="REALTOR" />}</PortalAccess>} />
    </Route>
    <Route path="*" element={<AuthLayout title="Page not found"><h1>Page not found</h1><p className="auth-description">Check the link or return to TurnNorth.</p><Link className="button button-primary" to="/">TurnNorth home</Link></AuthLayout>} />
  </Routes>;
}
