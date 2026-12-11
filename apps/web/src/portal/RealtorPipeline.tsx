import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ExternalLink, Plus, Search } from 'lucide-react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { DEFAULT_TEMPLATE, type StageKey } from '../../../../packages/shared/src/journey/template';
import type { PipelineBuyer, RealtorBuyerWorkspace } from '../../../../packages/shared/src/realtorPipeline';
import { dealDateLabels } from '../../../../packages/shared/src/dealWorkflow';
import type { RealtorTodayState } from '../../../../packages/shared/src/realtorToday';
import { Messaging } from '../messaging/Messaging';
import { RealtorDealWorkspace } from './DealWorkflow';
import { RealtorReadiness } from './HouseholdReadiness';
import { RealtorTourRequests } from './ListingActions';
import { ListingPhoto, listingTitle } from './ListingPresentation';
import { SendHome } from './SendHome';
import { RealtorFrame } from './RealtorFrame';
import { deadlineTiming, todaySchedule } from './todayItems';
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

function LoadState({ error, retry, text }: { error: string; retry: () => void; text: string }) {
  return <div className="portal-panel pipeline-empty">
    {error ? <><p role="alert">{error}</p><button className="portal-button" type="button" onClick={retry}>Try again</button></>
      : <p role="status">{text}</p>}
  </div>;
}

export function RealtorPipeline({ accessToken }: { accessToken: string }) {
  const { data, error, reload } = useRealtorData<{ buyers: PipelineBuyer[] }>(accessToken, '/pipeline');
  const { data: todayData } = useRealtorData<RealtorTodayState>(accessToken, '/today');
  const [search, setSearch] = useState('');
  useEffect(() => { document.title = 'Pipeline | TurnNorth'; }, []);
  const visible = data?.buyers.filter((buyer) => buyer.displayName.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const { today, tomorrow, deadlines } = todaySchedule(todayData?.items ?? []);
  const signals = new Map<string, { label: string; urgent?: boolean }>();
  for (const item of [...deadlines, ...(todayData?.items ?? []).filter(({ kind }) => kind === 'tour' || kind === 'message')]) {
    if (signals.has(item.householdId)) continue;
    if (item.kind === 'deadline') signals.set(item.householdId, {
      label: `${dealDateLabels[item.deadlineKind]} · ${deadlineTiming(item.dueOn, today, tomorrow)}`,
      urgent: item.dueOn <= tomorrow,
    });
    if (item.kind === 'tour') signals.set(item.householdId, { label: 'Tour requested' });
    if (item.kind === 'message') signals.set(item.householdId, {
      label: `${item.unreadCount} unread ${item.unreadCount === 1 ? 'message' : 'messages'}`,
    });
  }
  return <RealtorFrame className="pipeline-main">
    <div className="pipeline-heading workspace-masthead">
      <div><h1>Pipeline</h1>{data && <p className="portal-muted">{data.buyers.length} {data.buyers.length === 1 ? 'buyer household' : 'buyer households'}</p>}</div>
      <Link className="portal-button workspace-action" to="/realtor/invites"><Plus size={17} aria-hidden="true" /> Invite a buyer</Link>
    </div>
    {!data ? <LoadState error={error} retry={reload} text="Loading your pipeline…" /> : data.buyers.length === 0
      ? <div className="portal-panel pipeline-empty"><h2>No buyers in your pipeline yet</h2><p>Buyers appear here after they accept your invitation.</p></div>
      : <>
        <label className="pipeline-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Find a buyer" placeholder="Find a buyer" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        {error && <LoadState error={error} retry={reload} text="" />}
        {visible?.length === 0 && <p role="status">No buyers match your search.</p>}
        {visible?.length !== 0 && <div className="pipeline-board" role="region" aria-label="Buyers grouped by journey stage" tabIndex={0}>
          {lanes.map(({ key, label }) => {
            const buyers = visible?.filter((buyer) => laneFor(buyer) === key) ?? [];
            const empty = buyers.length === 0;
            if (empty && (search.trim() || key === 'paused' || key === 'unassigned')) return null;
            return <section className={`pipeline-lane${empty ? ' pipeline-lane--empty' : ''}`} data-stage={key} key={key} aria-labelledby={`lane-${key}`}>
              <header><h2 id={`lane-${key}`}>{label}</h2><span aria-label={`${buyers.length} buyers`}>{buyers.length}</span></header>
              {!empty && <ul>{buyers.map((buyer) => {
                const initials = buyer.displayName.replace(/\s*\(Demo\)$/i, '').trim().split(/\s+/)
                  .filter((part) => /[\p{L}\p{N}]/u.test(part)).slice(0, 2)
                  .map((part) => Array.from(part)[0]).join('').toLocaleUpperCase();
                const signal = buyer.paused ? undefined : signals.get(buyer.householdId);
                const next = signal?.label ?? (buyer.nextAction === 'Open buyer workspace' ? undefined : buyer.nextAction);
                return <li key={buyer.householdId}>
                  <Link className="pipeline-card" to={`/realtor/households/${encodeURIComponent(buyer.householdId)}`}>
                    <span className="pipeline-card-top" aria-hidden="true"><span className="pipeline-monogram">{initials}</span><ArrowUpRight size={16} /></span>
                    <strong>{buyer.displayName}</strong>
                    {next && <span className={`pipeline-card-next${signal?.urgent ? ' pipeline-card-next--urgent' : ''}`}>{next}</span>}
                  </Link>
                </li>;
              })}</ul>}
            </section>;
          })}
        </div>}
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
  const [sendOpen, setSendOpen] = useState(false);
  const [sendStatus, setSendStatus] = useState('');
  const tab = tabs.find((label) => label.toLowerCase() === params.get('view')) ?? 'Overview';
  const { data, setData, error, reload } = useRealtorData<{ buyer: RealtorBuyerWorkspace }>(accessToken, `/households/${encodeURIComponent(householdId)}`);
  const buyer = data?.buyer;
  const currentStage = buyer?.paused ? 'Paused' : stageLabel(buyer?.stage ?? null);
  useEffect(() => { document.title = `${buyer?.displayName ?? 'Buyer workspace'} | TurnNorth`; }, [buyer?.displayName]);
  return <RealtorFrame className="pipeline-main">
    <Link className="pipeline-back" to="/realtor/pipeline"><ArrowLeft size={17} aria-hidden="true" /> Pipeline</Link>
    {!buyer ? <LoadState error={error} retry={reload} text="Loading buyer workspace…" /> : <>
      <div className="pipeline-heading">
        <div><h1>{buyer.displayName}</h1><p className="pipeline-stage">{currentStage}</p></div>
        {!buyer.onboardingRequired && <div className="listing-workspace-actions">
          <button className="portal-button portal-button--primary" type="button" onClick={() => { setSendStatus(''); setSendOpen(true); }}>
            <Plus size={17} aria-hidden="true" /> Send a home
          </button>
          {buyer.threadId && <Link className="portal-button" to="?view=messages">Message buyer</Link>}
        </div>}
      </div>
      {sendStatus && <p role="status">{sendStatus}</p>}
      {sendOpen && <SendHome accessToken={accessToken} householdId={householdId} buyerName={buyer.displayName}
        onClose={() => setSendOpen(false)} onSent={(item, alreadySent) => {
          setData((current) => {
            if (!current || current.buyer.listings.some(({ listing }) => listing.listingId === item.listingId)) return current;
            return { buyer: { ...current.buyer, listings: [{ listing: item, reactions: {} }, ...current.buyer.listings] } };
          });
          setSendOpen(false);
          setSendStatus(alreadySent ? 'This home is already in the buyer’s feed.' : 'Home added to the buyer’s feed.');
        }} />}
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
        {tab === 'Deal' && <RealtorDealWorkspace accessToken={accessToken} householdId={householdId} paused={buyer.paused} listings={buyer.listings}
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
    {!listings.length ? <p className="portal-muted">Homes you send to this buyer will appear here.</p> : <ul className="workspace-listings">
      {listings.map(({ listing, reactions }) => <li key={listing.listingId}>
        <ListingPhoto key={listing.photoUrl} src={listing.photoUrl} className="workspace-listing-image" />
        <div className="workspace-listing-title"><h3>{listingTitle(listing)}</h3><p className="portal-muted">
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
