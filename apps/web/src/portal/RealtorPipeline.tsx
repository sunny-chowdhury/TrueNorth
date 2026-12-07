import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Search } from 'lucide-react';
import { Link, NavLink, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { DEFAULT_TEMPLATE, type StageKey } from '../../../../packages/shared/src/journey/template';
import type { PipelineBuyer, RealtorBuyerWorkspace } from '../../../../packages/shared/src/realtorPipeline';
import { Messaging } from '../messaging/Messaging';
import { RealtorDealWorkspace } from './DealWorkflow';
import { RealtorReadiness } from './HouseholdReadiness';
import { RealtorTourRequests } from './ListingActions';
import { PortalBrand } from './PortalChrome';
import './realtor-pipeline.css';

const lanes = [
  ...DEFAULT_TEMPLATE.stages.map(({ key, label }) => ({ key, label })),
  { key: 'paused', label: 'Paused' },
  { key: 'unassigned', label: 'Stage not set' },
] as const;
const tabs = ['Overview', 'Homes', 'Deal', 'Documents', 'Messages'] as const;
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const stageLabel = (stage: StageKey | null) => lanes.find(({ key }) => key === stage)?.label ?? 'Stage not set';
const laneFor = (buyer: PipelineBuyer) => buyer.paused ? 'paused' : buyer.stage ?? 'unassigned';

function useRealtorData<T>(accessToken: string, path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/v1/realtor' + path, {
      cache: 'no-store', signal: controller.signal,
      headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': 'REALTOR' },
    }).then(async (response) => {
      if (!response.ok) throw new Error(response.status === 404 ? 'This buyer workspace is unavailable.' : 'We couldn’t load this page.');
      const payload = await response.json() as T;
      if (!controller.signal.aborted) {
        setData(payload);
        setError('');
      }
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'We couldn’t load this page.');
    });
    return () => controller.abort();
  }, [accessToken, path, refresh]);
  return { data, setData, error, reload: () => setRefresh((value) => value + 1) };
}

function RealtorFrame({ children }: { children: ReactNode }) {
  return <div className="portal pipeline-portal">
    <a className="skip-link" href="#pipeline-main">Skip to content</a>
    <header className="buyer-chrome pipeline-chrome">
      <PortalBrand to="/realtor/today" />
      <nav aria-label="Realtor navigation" className="buyer-nav">
        <NavLink to="/realtor/today">Today</NavLink>
        <NavLink to="/realtor/pipeline">Pipeline</NavLink>
        <NavLink to="/realtor/messages">Messages</NavLink>
      </nav>
      <Link className="buyer-account" to="/account">Account</Link>
    </header>
    <main id="pipeline-main" className="pipeline-main">{children}</main>
  </div>;
}

function LoadState({ error, retry, text }: { error: string; retry: () => void; text: string }) {
  return <div className="portal-panel pipeline-empty">
    {error ? <><p role="alert">{error}</p><button className="portal-button" type="button" onClick={retry}>Try again</button></>
      : <p role="status">{text}</p>}
  </div>;
}

export function RealtorPipeline({ accessToken }: { accessToken: string }) {
  const { data, error, reload } = useRealtorData<{ buyers: PipelineBuyer[] }>(accessToken, '/pipeline');
  const [search, setSearch] = useState('');
  useEffect(() => { document.title = 'Pipeline | TurnNorth'; }, []);
  const visible = data?.buyers.filter((buyer) => buyer.displayName.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <RealtorFrame>
    <div className="pipeline-heading">
      <div><h1>Pipeline</h1>{data && <p className="portal-muted">{data.buyers.length} {data.buyers.length === 1 ? 'buyer household' : 'buyer households'}</p>}</div>
      <Link className="portal-button portal-button--primary" to="/realtor/invites">Invite a buyer</Link>
    </div>
    {!data ? <LoadState error={error} retry={reload} text="Loading your pipeline…" /> : data.buyers.length === 0
      ? <div className="portal-panel pipeline-empty"><h2>No buyers in your pipeline yet</h2><p>Buyers appear here after they accept your invitation.</p></div>
      : <>
        <label className="pipeline-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Find a buyer" placeholder="Find a buyer" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        {error && <LoadState error={error} retry={reload} text="" />}
        {visible?.length === 0 && <p role="status">No buyers match your search.</p>}
        <div className="pipeline-board" role="region" aria-label="Buyers grouped by journey stage" tabIndex={0}>
          {lanes.map(({ key, label }) => {
            const buyers = visible?.filter((buyer) => laneFor(buyer) === key) ?? [];
            if ((key === 'paused' || key === 'unassigned') && buyers.length === 0) return null;
            return <section className="pipeline-lane" key={key} aria-labelledby={`lane-${key}`}>
              <header><h2 id={`lane-${key}`}>{label}</h2><span>{buyers.length}</span></header>
              {!buyers.length && <p className="portal-muted">No buyers</p>}
              <ul>{buyers.map((buyer) => <li key={buyer.householdId}>
                <Link className="pipeline-card" to={`/realtor/households/${encodeURIComponent(buyer.householdId)}`}>
                  <strong>{buyer.displayName}</strong><ArrowRight size={16} aria-hidden="true" />
                  <span>{buyer.nextAction}</span>
                </Link>
              </li>)}</ul>
            </section>;
          })}
        </div>
      </>}
  </RealtorFrame>;
}

export function BuyerWorkspaceRoute({ accessToken }: { accessToken: string }) {
  const { householdId = '' } = useParams();
  return <RealtorBuyerDetail key={householdId} householdId={householdId} accessToken={accessToken} />;
}

export function BuyerReadinessRedirect() {
  const { householdId = '' } = useParams();
  return <Navigate replace to={`/realtor/households/${encodeURIComponent(householdId)}?view=documents`} />;
}

function RealtorBuyerDetail({ accessToken, householdId }: { accessToken: string; householdId: string }) {
  const [params] = useSearchParams();
  const tab = tabs.find((label) => label.toLowerCase() === params.get('view')) ?? 'Overview';
  const { data, setData, error, reload } = useRealtorData<{ buyer: RealtorBuyerWorkspace }>(accessToken, `/households/${encodeURIComponent(householdId)}`);
  const buyer = data?.buyer;
  const currentStage = buyer?.paused ? 'Paused' : stageLabel(buyer?.stage ?? null);
  useEffect(() => { document.title = `${buyer?.displayName ?? 'Buyer workspace'} | TurnNorth`; }, [buyer?.displayName]);
  return <RealtorFrame>
    <Link className="pipeline-back" to="/realtor/pipeline"><ArrowLeft size={17} aria-hidden="true" /> Pipeline</Link>
    {!buyer ? <LoadState error={error} retry={reload} text="Loading buyer workspace…" /> : <>
      <div className="pipeline-heading">
        <div><h1>{buyer.displayName}</h1><p className="pipeline-stage">{currentStage}</p></div>
        {!buyer.onboardingRequired && buyer.threadId && <Link className="portal-button" to="?view=messages">Message buyer</Link>}
      </div>
      {error && <LoadState error={error} retry={reload} text="" />}
      {buyer.onboardingRequired ? <div className="portal-panel pipeline-empty">
        <h2>Waiting for buyer setup</h2><p>The buyer accepted your invitation. Their details will appear after they finish onboarding.</p>
      </div> : <>
        <nav className="pipeline-tabs" aria-label="Buyer workspace">
          {tabs.map((label) => <Link key={label} to={label === 'Overview' ? '?' : `?view=${label.toLowerCase()}`}
            aria-current={label === tab ? 'page' : undefined} onClick={reload}>{label}</Link>)}
        </nav>
        {(tab === 'Overview' || tab === 'Documents') && <RealtorReadiness accessToken={accessToken} householdId={householdId}
          onRecorded={(updated) => setData((current) => current && { buyer: { ...current.buyer, stage: updated.stage } })} />}
        {tab === 'Overview' && <BuyerPreferences preferences={buyer.preferences} />}
        {tab === 'Deal' && <RealtorDealWorkspace accessToken={accessToken} householdId={householdId} paused={buyer.paused}
          onStage={(stage) => setData((current) => current && { buyer: { ...current.buyer, stage } })} />}
        {tab === 'Homes' && <>
          <SentHomes listings={buyer.listings} />
          <RealtorTourRequests accessToken={accessToken} householdId={householdId} focusedListingId={params.get('tour') ?? undefined} />
        </>}
        {tab === 'Messages' && (buyer.threadId
          ? <Messaging key={buyer.threadId} accessToken={accessToken} role="REALTOR" onlyThreadId={buyer.threadId} />
          : <div className="portal-panel pipeline-empty"><p>This buyer’s conversation is unavailable.</p></div>)}
      </>}
    </>}
  </RealtorFrame>;
}

function BuyerPreferences({ preferences }: { preferences: RealtorBuyerWorkspace['preferences'] }) {
  return <section className="portal-panel pipeline-content">
    <h2>Home preferences</h2>
    {!preferences ? <p className="portal-muted">This buyer hasn’t shared preferences.</p> : <dl className="portal-data">
      <dt>Areas</dt><dd>{preferences.locations.join(', ')}</dd>
      {preferences.budgetMin !== undefined && <><dt>Minimum budget</dt><dd>{money.format(preferences.budgetMin)}</dd></>}
      {preferences.budgetMax !== undefined && <><dt>Maximum budget</dt><dd>{money.format(preferences.budgetMax)}</dd></>}
      {preferences.bedsMin !== undefined && <><dt>Bedrooms</dt><dd>{preferences.bedsMin}+</dd></>}
      {preferences.bathsMin !== undefined && <><dt>Bathrooms</dt><dd>{preferences.bathsMin}+</dd></>}
    </dl>}
  </section>;
}

function SentHomes({ listings }: { listings: RealtorBuyerWorkspace['listings'] }) {
  return <section className="portal-panel pipeline-content">
    <h2>Homes sent to this buyer</h2>
    {!listings.length ? <p className="portal-muted">Homes sent from the TurnNorth Chrome extension will appear here.</p> : <ul className="workspace-listings">
      {listings.map(({ listing, reactions }) => <li key={listing.listingId}>
        <div><h3>Property {listing.propertyId}</h3><p className="portal-muted">
          {listing.beds} bd · {listing.baths} ba · {listing.sqft.toLocaleString()} sqft · Sent {date.format(new Date(listing.sentAt))}
        </p></div>
        <div className="workspace-reactions">
          {(['love', 'maybe', 'pass'] as const).map((reaction) => reactions[reaction]
            ? <span key={reaction}>{reaction} · {reactions[reaction]}</span> : null)}
          {Object.keys(reactions).length === 0 && <p className="portal-muted">No reactions yet</p>}
        </div>
        <a className="portal-button" href={listing.url} target="_blank" rel="noreferrer">View on Zillow <ExternalLink size={14} aria-hidden="true" /></a>
      </li>)}
    </ul>}
  </section>;
}

export function RealtorPipelineSummary({ accessToken }: { accessToken: string }) {
  const { data, error } = useRealtorData<{ buyers: PipelineBuyer[] }>(accessToken, '/pipeline');
  const stages = lanes.map(({ key, label }) => ({ key, label, count: data?.buyers.filter((buyer) => laneFor(buyer) === key).length ?? 0 }));
  const max = Math.max(1, ...stages.map(({ count }) => count));
  return <section className="portal-panel realtor-side-card">
    <h2 className="portal-label">Pipeline{data ? ` · ${data.buyers.length} ${data.buyers.length === 1 ? 'buyer' : 'buyers'}` : ''}</h2>
    {error && <p role="status">Pipeline counts are unavailable.</p>}
    {!data && !error && <p role="status">Loading pipeline…</p>}
    {data && <ul className="realtor-pipeline">{stages.filter(({ count }) => count > 0).map(({ key, label, count }) => <li key={key}>
      <span>{label}</span><span className="realtor-pipeline-bar" style={{ width: `${count / max * 100}%` }} aria-hidden="true" /><span>{count}</span>
    </li>)}</ul>}
    <Link className="portal-text-button" to="/realtor/pipeline">Open board view</Link>
  </section>;
}
