import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { HouseholdReadiness, ReadinessAction } from '../../../../packages/shared/src/householdReadiness';
import { PortalBrand, PortalDialog } from './PortalChrome';
import './household-readiness.css';

async function fetchReadiness(accessToken: string, householdId: string, role: 'BUYER' | 'REALTOR', options: RequestInit = {}) {
  const portal = role === 'BUYER' ? 'buyer' : 'realtor';
  const response = await fetch(`/api/v1/${portal}/households/${encodeURIComponent(householdId)}/readiness`, {
    ...options,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Active-Role': role,
      ...(options.body && { 'Content-Type': 'application/json' }),
    },
  });
  if (!response.ok) {
    if (response.status === 404) throw new Error('This Household checklist is unavailable.');
    if (response.status === 409) throw new Error('The checklist changed. Refresh it and try again.');
    throw new Error('We couldn’t reach the checklist. Please try again.');
  }
  const { readiness } = await response.json() as { readiness: HouseholdReadiness };
  return readiness;
}

export function useBuyerReadiness(accessToken: string, householdId: string) {
  const [readiness, setReadiness] = useState<HouseholdReadiness>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const data = await fetchReadiness(accessToken, householdId, 'BUYER', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setReadiness(data);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        loading = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 12_000);
    window.addEventListener('focus', load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [accessToken, householdId]);

  return { readiness, failed };
}

function Checklist({ readiness }: { readiness: HouseholdReadiness }) {
  const approvalStatus = readiness.preApproval?.status;
  return <ul className="readiness-items">
    <li>
      <strong>Buyer Agency Agreement</strong>
      <span className="readiness-status" data-complete={Boolean(readiness.buyerAgreement)}>
        {readiness.buyerAgreement ? 'Signed externally' : 'Waiting for confirmation'}
      </span>
    </li>
    <li>
      <strong>Pre-approval or proof of funds</strong>
      <span className="readiness-status" data-complete={Boolean(approvalStatus)}>
        {approvalStatus === 'provided' ? 'Received' : approvalStatus === 'waived' ? 'Waived for tours' : 'Waiting for confirmation'}
      </span>
    </li>
  </ul>;
}

export function BuyerReadinessPanel({ readiness, failed }: { readiness?: HouseholdReadiness; failed: boolean }) {
  if (!readiness && !failed) return <p role="status">Loading your Get Ready checklist…</p>;
  return <section className="portal-panel readiness-panel" aria-labelledby="buyer-readiness-title">
    <h2 id="buyer-readiness-title">{readiness?.tourAllowed ? 'You’re ready to tour' : 'Your Get Ready checklist'}</h2>
    {failed && <p role="status">We couldn’t refresh your checklist. We’ll try again shortly.</p>}
    {readiness && <>
      <Checklist readiness={readiness} />
      <p>{readiness.tourAllowed
        ? readiness.stageChangeReason ?? 'You can request a tour from a home in your feed.'
        : 'Your Realtor confirms these steps here once they’re complete. Message them if you need help.'}</p>
      {!readiness.tourAllowed && <Link to="/buyer/messages" className="portal-button">Message your Realtor</Link>}
    </>}
  </section>;
}

const recordCopy = {
  record_agreement: {
    label: 'Record signed agreement', title: 'Record a signed agreement?',
    detail: 'Confirm that the Buyer Agency Agreement was signed outside TrueNorth. Your buyer will see this step marked complete.',
  },
  record_preapproval: {
    label: 'Record pre-approval', title: 'Record pre-approval or proof of funds?',
    detail: 'Confirm that you’ve received the buyer’s pre-approval or proof of funds. The checklist saves the confirmation only.',
  },
  waive_preapproval: {
    label: 'Waive for tours', title: 'Waive pre-approval for tours?',
    detail: 'Confirm that this buyer can request tours before providing pre-approval or proof of funds. You can record it later when you receive it.',
  },
} satisfies Record<ReadinessAction, { label: string; title: string; detail: string }>;

export function RealtorReadiness({ accessToken }: { accessToken: string }) {
  const { householdId = '' } = useParams();
  const [readiness, setReadiness] = useState<HouseholdReadiness>();
  const [action, setAction] = useState<ReadinessAction>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => { document.title = 'Get Ready checklist | TrueNorth'; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setReadiness(undefined);
    void fetchReadiness(accessToken, householdId, 'REALTOR', { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setReadiness(data);
    }, (failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [accessToken, householdId, refresh]);

  async function record() {
    if (pending || !action) return;
    setPending(true);
    setError('');
    try {
      setReadiness(await fetchReadiness(accessToken, householdId, 'REALTOR', {
        method: 'PATCH', body: JSON.stringify({ action }),
      }));
      setAction(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'We couldn’t record that step. Please try again.');
    } finally {
      setPending(false);
    }
  }

  return <div className="portal">
    <header className="buyer-chrome">
      <PortalBrand to="/realtor/today" />
      <Link to="/realtor/invites">Back to Buyer invitations</Link>
      <Link className="buyer-account" to="/account">Account</Link>
    </header>
    <main className="portal-content buyer-main realtor-readiness">
      <div className="portal-intro">
        <p>{readiness?.displayName ?? 'Buyer workspace'}</p>
        <h1>Get Ready checklist</h1>
      </div>
      {!readiness && !error && <p role="status">Loading checklist…</p>}
      {!action && error && <div className="readiness-actions">
        <p role="alert">{error}</p>
        <button type="button" className="portal-button" onClick={() => setRefresh((value) => value + 1)}>Refresh checklist</button>
      </div>}
      {readiness && <section className="portal-panel readiness-panel" aria-label="Readiness steps">
        <Checklist readiness={readiness} />
        <p role="status">{readiness.tourAllowed
          ? 'This buyer can request tours.'
          : readiness.canRecord
            ? 'Once both steps are complete, TrueNorth moves the buyer to Search & Tour.'
            : 'This checklist is read-only until the buyer finishes setup and the journey is active.'}</p>
        {readiness.canRecord && <div className="readiness-actions">
          {!readiness.buyerAgreement &&
            <button type="button" className="portal-button portal-button--primary" onClick={() => setAction('record_agreement')}>{recordCopy.record_agreement.label}</button>}
          {readiness.preApproval?.status !== 'provided' &&
            <button type="button" className="portal-button portal-button--primary" onClick={() => setAction('record_preapproval')}>{recordCopy.record_preapproval.label}</button>}
          {!readiness.preApproval &&
            <button type="button" className="portal-button" onClick={() => setAction('waive_preapproval')}>{recordCopy.waive_preapproval.label}</button>}
        </div>}
      </section>}
    </main>
    {action && <PortalDialog title={recordCopy[action].title} onClose={() => { setAction(undefined); }}>
      <p>{recordCopy[action].detail}</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="portal-button portal-button--primary" disabled={pending} onClick={() => void record()}>
        {pending ? 'Saving…' : recordCopy[action].label}
      </button>
    </PortalDialog>}
  </div>;
}
