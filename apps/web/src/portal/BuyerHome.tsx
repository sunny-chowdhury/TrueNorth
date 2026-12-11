import { useEffect, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DEFAULT_TEMPLATE, type StageDef } from '../../../../packages/shared/src/journey/template';
import { ListingPhoto, listingTitle } from './ListingPresentation';
import { rankBuyerListings, type BuyerListingSort } from '../../../../packages/shared/src/buyerListingMatches';
import type { ZillowFeedEntry } from '../../../../packages/shared/src/zillow';
import type { BuyerHousehold } from '../../../../packages/shared/src/householdOnboarding';
import { BuyerReadinessPanel, useBuyerReadiness } from './HouseholdReadiness';
import { BuyerDealSummary } from './DealWorkflow';
import { BuyerListingActions, useBuyerListingActions } from './ListingActions';
import { PortalBrand, PortalDialog } from './PortalChrome';

const stageDetails = [
  'Signed: E-sign disclosure, Terms',
  'Signed: Buyer Agency Agreement. Uploaded: Pre-approval.',
  'Nothing to sign. React to homes and request tours.',
  'You’ll sign: Purchase contract and any counteroffers.',
  'You’ll sign: Disclosure acknowledgment and repair request.',
  'Signed at title. We’ll track it here.',
  'Keys, and every document saved for you.',
];
const homes = [
  { id: '47th', price: 489000, facts: '4 bd · 3 ba · 2,140 sqft', street: '2918 N 47th Pl', city: 'Phoenix 85018', reason: 'Pool, single story, under $500k, like homes you loved', tone: 'sand', isNew: true, sentOrder: 3 },
  { id: 'saguaro', price: 515000, facts: '3 bd · 2 ba · 1,880 sqft', street: '7342 E Saguaro Vista Dr', city: 'Scottsdale 85255', reason: '3-car garage, mountain view, in your top zip', tone: 'sage', isNew: false, sentOrder: 1 },
  { id: 'willow', price: 462500, facts: '3 bd · 2.5 ba · 1,960 sqft', street: '1105 E Desert Willow Ln', city: 'Tempe 85284', reason: '5 of 6 must-haves, home office, big yard', tone: 'lavender', isNew: false, sentOrder: 2 },
] as const;
type HomeId = typeof homes[number]['id'];
type Reaction = 'Love' | 'Maybe' | 'Pass';
const reactions: Reaction[] = ['Love', 'Maybe', 'Pass'];
const listingSorts: readonly BuyerListingSort[] = ['Best matches', 'Newest'];
const sorts = ['Top picks', 'Newest', 'Price'] as const;
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const buyerNav = ['Home', 'Homes', 'Documents', 'Preferences', 'Messages'] as const;
type BuyerPanel = 'Documents' | 'Preferences' | 'Messages';
type BuyerDialog = { kind: BuyerPanel | 'Journey' | 'Tour' } | { kind: 'Stage'; stage: StageDef };

function Journey({ open, currentStage = 'search_tour', preview = false }: {
  open: (dialog: BuyerDialog) => void; currentStage?: StageDef['key']; preview?: boolean;
}) {
  const stages = DEFAULT_TEMPLATE.stages;
  const current = stages.findIndex((stage) => stage.key === currentStage);
  const progress = stages.map((stage, index) => (
    <li key={stage.key}>
      <button type="button" className={`portal-step ${index < current ? 'is-complete' : ''}`} aria-current={index === current ? 'step' : undefined} onClick={() => open({ kind: 'Stage', stage })}>
        {index < current && <Check size={15} aria-label="Completed" />}
        <span>{index === current && <small>You are here</small>}{stage.label}</span>
      </button>
      {preview && <p>{stageDetails[index]}</p>}
    </li>
  ));
  return <section className="portal-panel buyer-journey" aria-label="Your journey">
    <div className="portal-row portal-journey-heading">
      <h2 className="portal-label">Your journey · Step {current + 1} of {stages.length}</h2>
      <button type="button" className="portal-text-button" onClick={() => open({ kind: 'Journey' })}>See every step and document</button>
    </div>
    <ol className="portal-steps">{progress}</ol>
    <details className="portal-steps-mobile">
      <summary>
        <span>
          <strong>{stages[current]?.label}</strong><small>Step {current + 1} of {stages.length}</small>
          <progress value={current + 1} max={stages.length} aria-label="Journey progress" />
        </span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <ol>{progress}</ol>
    </details>
  </section>;
}

function StageDetails({ stage }: { stage: StageDef }) {
  const owners = { BUYER: 'You', REALTOR: 'Your Realtor', LENDER: 'Lender', TITLE: 'Title or escrow' };
  return <>
    <p>{stage.summary}</p>
    <h3>You’ll sign</h3>
    {stage.youllSign.length ? <ul>{stage.youllSign.map((doc) => <li key={doc.name}><strong>{doc.name}.</strong> {doc.explainer}</li>)}</ul> : <p>Nothing to sign for this step.</p>}
    {stage.youllProvide.length > 0 && <>
      <h3>You’ll provide</h3><ul>{stage.youllProvide.map((doc) => <li key={doc.name}><strong>{doc.name}.</strong> {doc.explainer}</li>)}</ul>
    </>}
    {stage.tasks.some((task) => !task.realtorOnly) && <>
      <h3>Checklist</h3><ul>{stage.tasks.filter((task) => !task.realtorOnly).map((task) => <li key={task.id}>{task.title} · {owners[task.owner]}</li>)}</ul>
    </>}
  </>;
}

function JourneyOverview() {
  return <ol className="portal-dialog-list">{DEFAULT_TEMPLATE.stages.map((stage) => <li key={stage.key}><details><summary>{stage.label}</summary><StageDetails stage={stage} /></details></li>)}</ol>;
}

export function LiveBuyerHome({ accessToken, household }: { accessToken: string; household: BuyerHousehold }) {
  const [sentListings, setSentListings] = useState<ZillowFeedEntry[]>();
  const [listingSort, setListingSort] = useState<BuyerListingSort>('Best matches');
  const [focusedListingOrder, setFocusedListingOrder] = useState<ReadonlyMap<string, number>>();
  const [feedError, setFeedError] = useState(false);
  const [journeyDialog, setJourneyDialog] = useState<BuyerDialog>();
  const preferences = household.onboarding?.preferences;
  const { readiness, failed: readinessFailed } = useBuyerReadiness(accessToken, household.householdId);
  const listingActions = useBuyerListingActions(accessToken, household.householdId);
  const journeyStage = readiness?.stage ?? household.stage;
  useEffect(() => { document.title = 'Buyer Home | TurnNorth'; }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function loadFeed() {
      try {
        const response = await fetch('/api/v1/buyer/feed', {
          headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': 'BUYER' },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Feed request failed');
        const { items } = await response.json() as { items: ZillowFeedEntry[] };
        if (!controller.signal.aborted) {
          setSentListings(items);
          setFeedError(false);
        }
      } catch {
        if (!controller.signal.aborted) setFeedError(true);
      }
    }
    void loadFeed();
    const timer = window.setInterval(loadFeed, 12_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [accessToken]);

  const listings = sentListings && rankBuyerListings(
    sentListings.filter((listing) => listing.householdId === household.householdId),
    preferences,
    listingActions.snapshot?.reactions,
    listingSort,
  );
  if (focusedListingOrder) {
    // Keep a buyer's place while they react, read, or request a tour.
    listings?.sort((a, b) => (focusedListingOrder.get(a.listing.listingId) ?? focusedListingOrder.size)
      - (focusedListingOrder.get(b.listing.listingId) ?? focusedListingOrder.size));
  }
  return <div className="portal buyer-portal">
    <a className="skip-link" href="#buyer-main">Skip to content</a>
    <header className="buyer-chrome">
      <PortalBrand to="/buyer/home" />
      <nav className="buyer-nav" aria-label="Buyer navigation">
        <Link to="/buyer/home" aria-current="page">Home</Link>
        <a href="#buyer-homes">Homes</a>
        {preferences && <a href="#buyer-preferences">Preferences</a>}
        <Link to="/buyer/messages">Messages</Link>
      </nav>
      <Link className="buyer-account" to="/account">Account</Link>
    </header>
    <main id="buyer-main" className="buyer-main portal-content">
      <div className="portal-intro">
        <p>Your buyer workspace</p>
        <h1>Welcome, {household.displayName}</h1>
      </div>
      {journeyStage && <Journey currentStage={journeyStage} open={setJourneyDialog} />}
      {journeyStage && <BuyerReadinessPanel readiness={readiness} failed={readinessFailed} />}
      <div className="buyer-columns">
        <section id="buyer-homes" className="buyer-homes" aria-labelledby="sent-homes-title">
          <div className="portal-row portal-feed-heading">
            <h2 id="sent-homes-title">Homes sent to you</h2>
            {Boolean(listings?.length) && <div className="portal-sort" aria-label="Sort homes" role="group">
              {listingSorts.map((option) => <button key={option} type="button" aria-pressed={listingSort === option}
                onClick={() => { setFocusedListingOrder(undefined); setListingSort(option); }}>{option}</button>)}
            </div>}
          </div>
          {feedError && <p role="status">We couldn’t refresh your homes. We’ll try again shortly.</p>}
          {listingActions.loadError && <div className="portal-panel buyer-side-card">
            <p role="status">We couldn’t refresh reactions and tour requests.</p>
            <button type="button" className="portal-button" onClick={listingActions.refresh}>Try again</button>
          </div>}
          {!listings && !feedError && <p role="status">Loading homes…</p>}
          {listings?.length === 0 && !feedError && <div className="portal-panel buyer-side-card"><p>Homes from {household.realtorName} will appear here.</p></div>}
          <div className="buyer-listings"
            onFocusCapture={() => {
              if (listingSort === 'Best matches' && !focusedListingOrder && listings) {
                setFocusedListingOrder(new Map(listings.map(({ listing }, index) => [listing.listingId, index])));
              }
            }}
            onBlurCapture={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedListingOrder(undefined);
            }}>
            {listings?.map(({ listing, reason }) => <article className="portal-panel buyer-listing" key={listing.listingId}>
              <ListingPhoto key={listing.photoUrl} src={listing.photoUrl} />
              <div className="buyer-listing-info">
                <h3>{listingTitle(listing)}</h3>
                <p>{listing.beds} bd · {listing.baths} ba · {listing.sqft.toLocaleString('en-US')} sqft</p>
                {listingSort === 'Best matches' && reason && <p className="buyer-listing-reason">{reason}</p>}
                <a className="buyer-source" href={listing.url} target="_blank" rel="noreferrer">View on Zillow</a>
                <BuyerListingActions listing={listing} actions={listingActions} />
              </div>
            </article>)}
          </div>
        </section>
        <aside className="buyer-sidebar" aria-label="Your Realtor, offer, and preferences">
          <BuyerDealSummary accessToken={accessToken} householdId={household.householdId} />
          <section className="portal-panel buyer-side-card buyer-realtor">
            <h2 className="portal-label">Your Realtor</h2>
            <p><strong>{household.realtorName}</strong></p>
            <Link to="/buyer/messages" className="portal-button">Message your Realtor</Link>
          </section>
          {preferences && <section id="buyer-preferences" className="portal-panel buyer-side-card">
            <h2 className="portal-label">Home preferences</h2>
            <dl className="portal-data">
              <dt>Areas</dt><dd>{preferences.locations.join(', ')}</dd>
              {preferences.budgetMin !== undefined && <><dt>Minimum budget</dt><dd>{currency.format(preferences.budgetMin)}</dd></>}
              {preferences.budgetMax !== undefined && <><dt>Maximum budget</dt><dd>{currency.format(preferences.budgetMax)}</dd></>}
              {preferences.bedsMin !== undefined && <><dt>Bedrooms</dt><dd>{preferences.bedsMin}+</dd></>}
              {preferences.bathsMin !== undefined && <><dt>Bathrooms</dt><dd>{preferences.bathsMin}+</dd></>}
            </dl>
          </section>}
        </aside>
      </div>
    </main>
    {journeyDialog && <PortalDialog title={journeyDialog.kind === 'Stage' ? journeyDialog.stage.label : 'Your journey'} onClose={() => setJourneyDialog(undefined)}>
      {journeyDialog.kind === 'Stage' ? <StageDetails stage={journeyDialog.stage} /> : <JourneyOverview />}
    </PortalDialog>}
  </div>;
}

export function BuyerHome() {
  const homePath = '/preview/buyer';
  const [dialog, setDialog] = useState<BuyerDialog>();
  const [sort, setSort] = useState<typeof sorts[number]>('Top picks');
  const [choices, setChoices] = useState<Partial<Record<HomeId, Reaction>>>({ saguaro: 'Love' });
  const [requestedTour, setRequestedTour] = useState(false);
  useEffect(() => { document.title = 'Buyer Home | TurnNorth'; }, []);

  const sorted = [...homes];
  if (sort === 'Newest') sorted.sort((a, b) => b.sentOrder - a.sentOrder);
  if (sort === 'Price') sorted.sort((a, b) => a.price - b.price);

  function changeReaction(id: HomeId, reaction: Reaction) {
    setChoices((previous) => ({ ...previous, [id]: previous[id] === reaction ? undefined : reaction }));
  }

  return <div className="portal buyer-portal">
    <a className="skip-link" href="#buyer-main">Skip to content</a>
    <header className="buyer-chrome">
      <PortalBrand to={homePath} />
      <nav aria-label="Buyer navigation" className="buyer-nav">
        {buyerNav.map((item) => {
          if (item === 'Home') return <Link to={homePath} aria-current="page" key={item}>{item}</Link>;
          if (item === 'Homes') return <a href="#buyer-homes" key={item}>{item}</a>;
          return <button key={item} type="button" onClick={() => setDialog({ kind: item })}>{item}</button>;
        })}
      </nav>
      <span className="buyer-account"><span className="portal-avatar">MA</span><span>Maria &amp; Dev</span></span>
    </header>
    <main id="buyer-main" className="buyer-main portal-content">
      <div className="portal-intro">
        <p>Good afternoon, Maria <span className="portal-sample">Sample data</span></p>
        <h1>You’re searching and touring. Nice progress.</h1>
      </div>
      <Journey open={setDialog} preview />
      <div className="buyer-columns">
        <div className="buyer-primary">
          <section className="buyer-next" aria-labelledby="buyer-next-title">
            <div>
              <p className="portal-label">What’s next</p>
              <h2 id="buyer-next-title">You both loved 7342 E Saguaro Vista Dr</h2>
              <p>{requestedTour ? 'Your sample tour request is ready to review.' : 'Ask Dana for a tour this weekend so you can take a closer look together.'}</p>
            </div>
            <button type="button" className="portal-button portal-button--orange" onClick={() => setDialog({ kind: 'Tour' })}>{requestedTour ? 'View tour request' : 'Request a tour'}</button>
          </section>
          <section id="buyer-homes" className="buyer-homes" aria-labelledby="buyer-homes-title">
            <div className="portal-row portal-feed-heading">
              <div><h2 id="buyer-homes-title">{sort === 'Top picks' ? 'Top picks for you' : sort === 'Newest' ? 'Newest homes' : 'Homes by price'}</h2><span>3 homes from Dana</span></div>
              <div className="portal-sort" aria-label="Sort listings" role="group">{sorts.map((option) => <button key={option} type="button" aria-pressed={sort === option} onClick={() => setSort(option)}>{option}</button>)}</div>
            </div>
            <div className="buyer-listings">{sorted.map((home) => <article className="portal-panel buyer-listing" key={home.id}>
              <div className={`buyer-listing-photo photo-tone-${home.tone}`}>
                <span>Listing photo</span>{home.isNew && <span className="buyer-new">New</span>}
              </div>
              <div className="buyer-listing-info">
                <h3>{currency.format(home.price)}</h3><p>{home.facts}</p><p className="portal-muted">{home.street}, {home.city}</p>
                <p className="buyer-listing-reason"><strong>Why it’s here:</strong> {home.reason}</p>
                {home.id === 'saguaro' && <div className="buyer-loved" aria-live="polite">{choices.saguaro === 'Love' && <button type="button" aria-pressed="true" aria-label="Remove Maria’s Love reaction" onClick={() => changeReaction('saguaro', 'Love')}>Maria loved</button>}<span>Dev loved</span></div>}
                {(home.id !== 'saguaro' || choices.saguaro !== 'Love') && <div className="buyer-reactions" role="group" aria-label={`React to ${home.street}`}>
                  {reactions.map((reaction) => <button key={reaction} type="button" className="portal-button" aria-pressed={choices[home.id] === reaction} onClick={() => changeReaction(home.id, reaction)}>{reaction}</button>)}
                </div>}
              </div>
            </article>)}</div>
          </section>
        </div>
        <aside className="buyer-sidebar" aria-label="Your Realtor, documents, and messages">
          <section className="portal-panel buyer-side-card buyer-realtor">
            <h2 className="portal-label">Your Realtor</h2>
            <div className="buyer-realtor-identity"><span className="portal-avatar portal-avatar--rust">DR</span><div><strong>Dana Reyes</strong><p className="portal-muted">Desert Ridge Realty</p></div></div>
            <button className="portal-button" type="button" onClick={() => setDialog({ kind: 'Messages' })}>Message Dana</button>
          </section>
          <section className="portal-panel buyer-side-card">
            <h2 className="portal-label">Documents</h2>
            <ul className="buyer-documents"><li><Check size={16} aria-hidden="true" /> Buyer Agency Agreement · signed Nov 18</li><li><Check size={16} aria-hidden="true" /> Pre-approval letter · shared with Dana</li></ul>
            <p className="buyer-document-next"><strong>Coming in Make an Offer:</strong> the purchase contract. Dana will walk you through it before you sign.</p>
          </section>
          <section className="portal-panel buyer-side-card">
            <h2 className="portal-label">Messages</h2>
            <p className="buyer-message"><strong>Dana:</strong> Sent you 3 in Arcadia. The 47th Pl one has the pool you two wanted.<small>12 min ago</small></p>
          </section>
        </aside>
      </div>
    </main>
    {dialog && <PortalDialog title={dialog.kind === 'Stage' ? dialog.stage.label : dialog.kind === 'Tour' ? 'Request a tour' : dialog.kind === 'Journey' ? 'Your journey' : dialog.kind} onClose={() => setDialog(undefined)}>
      {dialog.kind === 'Stage' && <StageDetails stage={dialog.stage} />}
      {dialog.kind === 'Journey' && <JourneyOverview />}
      {dialog.kind === 'Tour' && <>
        <p><strong>7342 E Saguaro Vista Dr</strong></p>
        <p>{requestedTour ? 'Your example tour request was recorded for this visit.' : 'Preview how you’ll ask Dana to arrange a tour for this home.'}</p>
        {!requestedTour && <button className="portal-button portal-button--primary" type="button" onClick={() => setRequestedTour(true)}>Preview tour request</button>}
      </>}
      {dialog.kind === 'Documents' && <ul><li>Buyer Agency Agreement · Signed</li><li>Pre-approval letter · Shared with Dana</li><li>Purchase contract · Coming in Make an Offer</li></ul>}
      {dialog.kind === 'Preferences' && <dl className="portal-data"><dt>Budget</dt><dd>Up to $525,000</dd><dt>Areas</dt><dd>Phoenix, Scottsdale, and Tempe</dd><dt>Must-haves</dt><dd>3 bedrooms, garage, and space for a home office</dd></dl>}
      {dialog.kind === 'Messages' && <><h3>Dana Reyes</h3><p>Sent you 3 in Arcadia. The 47th Pl one has the pool you two wanted.</p><p className="portal-muted">Example conversation</p></>}
    </PortalDialog>}
  </div>;
}
