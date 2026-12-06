import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, MailPlus } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { InvitedHousehold } from '../../../../packages/shared/src/householdOnboarding';
import { PortalBrand, PortalDialog } from '../portal/PortalChrome';
import './realtor-invites.css';

const invitesPath = '/api/v1/households/invites';
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

type Invite = {
  id: string;
  email: string;
  buyerName?: string;
  status: 'pending' | 'accepted' | 'expired';
  createdAt: string;
  expiresAt: string;
};

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

type InvitationResult = {
  invite: Invite;
  inviteUrl: string;
  delivery: 'sent' | 'unconfigured' | 'failed';
};

const inviteErrors: Record<string, string> = {
  INVITE_LIMIT: 'You’ve reached your invitation limit. Try again next hour.',
  INVITE_EXISTS: 'This buyer already has an invitation. You can find it under Invitations.',
  INVITE_COOLDOWN: 'You recently created a link for this buyer. Wait a moment before trying again.',
  INVITE_ACCEPTED: 'This buyer has already accepted the invitation.',
  VALIDATION_ERROR: 'Check the buyer’s name and email address, then try again.',
};

const deliveryMessages = {
  sent: 'We emailed the invitation. You can also share the link directly.',
  unconfigured: 'Copy the link or open an email draft to share the invitation with your buyer.',
  failed: 'The invitation is ready. Email delivery failed, so share the link directly or open an email draft.',
};

const inviteStatus = {
  pending: 'Waiting for buyer',
  accepted: 'Accepted',
  expired: 'Expired',
};

function formatExpiry(expiresAt: string) {
  const date = new Date(expiresAt);
  return Number.isNaN(date.getTime()) ? undefined : dateLabel.format(date);
}

export function RealtorInvites({ accessToken }: { accessToken: string }) {
  const [buyerName, setBuyerName] = useState('');
  const [email, setEmail] = useState('');
  const [invites, setInvites] = useState<Invite[]>();
  const [result, setResult] = useState<InvitationResult>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [formError, setFormError] = useState('');
  const [listError, setListError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selectedInvite, setSelectedInvite] = useState<Invite>();
  const [sharedHousehold, setSharedHousehold] = useState<InvitedHousehold | null>();
  const sharedPreferences = sharedHousehold?.preferences;
  const [preferencesError, setPreferencesError] = useState(false);
  const copyField = useRef<HTMLInputElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const submission = useRef(false);

  const request = useCallback(async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
    const response = await fetch(path, {
      ...options,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Active-Role': 'REALTOR',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code: unknown = error?.error?.code;
      const friendly = typeof code === 'string' && Object.hasOwn(inviteErrors, code) ? inviteErrors[code] : undefined;
      const fallback = response.status === 401 || response.status === 403
        ? 'Your Realtor session may have expired. Sign in again and try once more.'
        : 'We couldn’t reach invitations. Please try again.';
      throw new Error(friendly ?? fallback);
    }
    return response.json() as Promise<T>;
  }, [accessToken]);

  useEffect(() => { document.title = 'Buyer invitations | TrueNorth'; }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError('');
    void request<{ invites: Invite[] }>(invitesPath, { signal: controller.signal }).then(({ invites: list }) => {
      if (!controller.signal.aborted) setInvites(list);
    }).catch(() => {
      if (!controller.signal.aborted) setListError('We couldn’t load invitations. Please try again.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [request, refresh]);

  useEffect(() => {
    if (!selectedInvite) return;
    const controller = new AbortController();
    void request<{ household: InvitedHousehold | null }>(`${invitesPath}/${encodeURIComponent(selectedInvite.id)}/household`, { signal: controller.signal })
      .then(({ household }) => {
        if (!controller.signal.aborted) setSharedHousehold(household);
      }, () => {
        if (!controller.signal.aborted) setPreferencesError(true);
      });
    return () => controller.abort();
  }, [request, selectedInvite]);

  function openPreferences(invite: Invite) {
    setSharedHousehold(undefined);
    setPreferencesError(false);
    setSelectedInvite(invite);
  }

  useEffect(() => {
    if (result) resultHeading.current?.focus();
  }, [result]);

  async function submit(action: 'create' | 'resend', invite?: Invite) {
    if (submission.current) return;
    submission.current = true;
    setBusy(invite?.id ?? 'create');
    setFormError('');
    setCopyStatus('');
    const path = invite ? `${invitesPath}/${encodeURIComponent(invite.id)}/resend` : invitesPath;
    try {
      const nextResult = await request<InvitationResult>(path, {
        method: 'POST',
        ...(action === 'create' ? { body: JSON.stringify({ email: email.trim(), buyerName: buyerName.trim() || undefined }) } : {}),
      });
      setResult(nextResult);
      if (action === 'create') {
        setEmail('');
        setBuyerName('');
      }
      setRefresh((value) => value + 1);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'We couldn’t create the invitation. Please try again.');
    } finally {
      submission.current = false;
      setBusy(undefined);
    }
  }

  function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (email.trim()) void submit('create');
  }

  async function copyLink() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.inviteUrl);
      setCopyStatus('Invite link copied.');
    } catch {
      copyField.current?.focus();
      copyField.current?.select();
      setCopyStatus('The link is selected. Use your browser’s copy command.');
    }
  }

  const draftEmail = result
    ? `mailto:${encodeURIComponent(result.invite.email).replace(/%40/g, '@')}?subject=${encodeURIComponent('Your TrueNorth invitation')}&body=${encodeURIComponent(`Hi${result.invite.buyerName ? ` ${result.invite.buyerName}` : ''},\n\nHere’s your link to join me on TrueNorth:\n${result.inviteUrl}\n\nOpen the link and sign in with your Google account to get started.`)}`
    : undefined;

  return <div className="portal realtor-invites">
    <a className="skip-link" href="#invitations-main">Skip to content</a>
    <header className="buyer-chrome realtor-invites-header">
      <PortalBrand to="/realtor/today" />
      <Link to="/realtor/today">Back to Realtor Today</Link>
    </header>
    <main className="realtor-invites-main" id="invitations-main">
      <div className="portal-intro realtor-invites-intro">
        <h1>Buyer invitations</h1>
        <p>Invite a buyer to your TrueNorth workspace. They’ll sign in and tell you what they’re looking for.</p>
      </div>
      {formError && <p className="realtor-invites-alert" role="alert">{formError}</p>}
      <div className="realtor-invites-grid">
        <section className="portal-panel realtor-invites-panel" aria-labelledby="invite-title">
          <h2 id="invite-title"><MailPlus size={21} aria-hidden="true" /> Invite a buyer</h2>
          {result && <section className="realtor-invites-success" aria-labelledby="invite-result-title">
            <h3 id="invite-result-title" ref={resultHeading} tabIndex={-1}><Check size={18} aria-hidden="true" /> Invitation ready</h3>
            <p>For <strong>{result.invite.email}</strong></p>
            <p>{deliveryMessages[result.delivery]}</p>
            <label htmlFor="realtor-invite-link">Invite link</label>
            <input id="realtor-invite-link" ref={copyField} type="url" readOnly value={result.inviteUrl} />
            <div className="realtor-invites-actions">
              <button type="button" className="portal-button portal-button--primary" onClick={() => void copyLink()}><Copy size={15} aria-hidden="true" /> Copy invite link</button>
              <a className="portal-button" href={draftEmail}>Open email draft</a>
            </div>
            {copyStatus && <p role="status">{copyStatus}</p>}
          </section>}
          <form className="realtor-invites-form" onSubmit={createInvite}>
            <label htmlFor="realtor-invite-name">Buyer’s name <span>Optional</span></label>
            <input id="realtor-invite-name" value={buyerName} onChange={(event) => setBuyerName(event.target.value)} maxLength={100} placeholder="First and last name" />
            <label htmlFor="realtor-invite-email">Email address</label>
            <input id="realtor-invite-email" type="email" inputMode="email" autoCapitalize="none" autoCorrect="off" aria-describedby="invite-email-instruction" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} placeholder="buyer@example.com" />
            <p id="invite-email-instruction">Use the email the buyer signs in with on Google. To try the Buyer portal yourself, enter your own Google email.</p>
            <button type="submit" className="portal-button portal-button--primary" disabled={Boolean(busy)}>{busy === 'create' ? 'Creating invitation…' : 'Create invitation'}</button>
            <p>Each invite is for one buyer and expires after 14 days.</p>
          </form>
        </section>
        <section className="portal-panel realtor-invites-panel" aria-labelledby="invitations-title" aria-busy={loading}>
          <h2 id="invitations-title">Invitations</h2>
          {loading && !invites && <p role="status">Loading invitations…</p>}
          {listError && <div role="alert" className="realtor-invites-list-error"><p>{listError}</p><button type="button" className="portal-text-button" onClick={() => setRefresh((value) => value + 1)}>Try again</button></div>}
          {!loading && !listError && invites?.length === 0 && <p>Your buyer invitations will appear here.</p>}
          {Boolean(invites?.length) && <ul className="realtor-invites-list">
            {invites?.map((invite) => {
              const expiry = formatExpiry(invite.expiresAt);
              return <li className="realtor-invites-item" key={invite.id}>
                <div className="realtor-invites-buyer">
                  <strong>{invite.buyerName || invite.email}</strong>
                  {invite.buyerName && <p>{invite.email}</p>}
                  {invite.status === 'pending' && expiry && <p>Expires {expiry}</p>}
                </div>
                <div className="realtor-invites-item-actions">
                  <span className={`realtor-invites-status realtor-invites-status--${invite.status}`}>{inviteStatus[invite.status]}</span>
                  {invite.status === 'accepted' ? <button type="button" className="portal-button" onClick={() => openPreferences(invite)}>View preferences</button> : <button type="button" className="portal-button" disabled={Boolean(busy)} aria-label={`Create a new invite link for ${invite.buyerName || invite.email}`} onClick={() => void submit('resend', invite)}>{busy === invite.id ? 'Creating new link…' : 'Create new link'}</button>}
                </div>
              </li>;
            })}
          </ul>}
          {invites?.some((invite) => invite.status === 'pending') && <p className="realtor-invites-note">Creating a new link replaces the previous link for that buyer.</p>}
        </section>
      </div>
    </main>
    {selectedInvite && <PortalDialog title="Buyer preferences" onClose={() => setSelectedInvite(undefined)}>
      <p><strong>{selectedInvite.buyerName || selectedInvite.email}</strong></p>
      {preferencesError && <p role="alert">We couldn’t load preferences. Close this window and try again.</p>}
      {sharedHousehold === undefined && !preferencesError && <p role="status">Loading preferences…</p>}
      {sharedHousehold === null && <p>Preferences will appear once your buyer finishes setup, while you’re paired with their Household.</p>}
      {sharedHousehold && <Link className="portal-button portal-button--primary" to={`/realtor/households/${encodeURIComponent(sharedHousehold.householdId)}/readiness`}>Open Get Ready checklist</Link>}
      {sharedPreferences && <dl className="portal-data">
        <dt>Areas</dt><dd>{sharedPreferences.locations.join(', ')}</dd>
        {sharedPreferences.budgetMin !== undefined && <><dt>Minimum budget</dt><dd>{currency.format(sharedPreferences.budgetMin)}</dd></>}
        {sharedPreferences.budgetMax !== undefined && <><dt>Maximum budget</dt><dd>{currency.format(sharedPreferences.budgetMax)}</dd></>}
        {sharedPreferences.bedsMin !== undefined && <><dt>Bedrooms</dt><dd>{sharedPreferences.bedsMin}+</dd></>}
        {sharedPreferences.bathsMin !== undefined && <><dt>Bathrooms</dt><dd>{sharedPreferences.bathsMin}+</dd></>}
      </dl>}
    </PortalDialog>}
  </div>;
}
