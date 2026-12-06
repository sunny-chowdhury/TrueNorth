import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  BuyerListingActionState,
  ListingReaction,
  TourGate,
  TourRequest,
} from '../../../../packages/shared/src/listingActions';
import type { ZillowFeedEntry } from '../../../../packages/shared/src/zillow';
import { PortalDialog } from './PortalChrome';
import './listing-actions.css';

const API = '/api/v1';
const POLL_INTERVAL = 12_000;
const REACTIONS: ReadonlyArray<{ value: ListingReaction; label: string }> = [
  { value: 'love', label: 'Love' },
  { value: 'maybe', label: 'Maybe' },
  { value: 'pass', label: 'Pass' },
];

const TOUR_STATUS = {
  requested: 'Tour requested',
  scheduled: 'Tour confirmed',
  declined: 'Tour declined',
};

const TOUR_GATE_MESSAGES: Record<Exclude<TourGate, { allowed: true }>['reason'], string> = {
  STAGE_TOO_EARLY: 'You can request a tour when you reach Search & Tour.',
  BUYER_AGREEMENT_REQUIRED: 'Your Realtor needs to record your signed Buyer Agency Agreement before you can request a tour.',
  TOURS_UNAVAILABLE: 'Tours are currently unavailable for this workspace.',
};

const requestedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

class ListingActionError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super('Listing action failed');
  }
}

async function request<T>(
  path: string,
  accessToken: string,
  role: 'BUYER' | 'REALTOR',
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(API + path, {
    method: options.method ?? 'GET',
    signal: options.signal,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Active-Role': role,
      ...(options.body && { 'Content-Type': 'application/json' }),
    },
    body: options.body && JSON.stringify(options.body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    throw new ListingActionError(response.status, payload?.error?.code);
  }
  return await response.json() as T;
}

function usePollingSnapshot<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [snapshot, setSnapshot] = useState<T>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const pendingChanges = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function load() {
      if (reading || pendingChanges.current > 0) return;
      reading = true;
      const version = generation.current;
      const isCurrent = () => !controller.signal.aborted && version === generation.current;
      try {
        const value = await read(controller.signal);
        if (isCurrent()) {
          setSnapshot(value);
          setLoadError(false);
        }
      } catch {
        if (isCurrent()) setLoadError(true);
      } finally {
        reading = false;
      }
    }

    void load();
    const timer = window.setInterval(load, POLL_INTERVAL);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [read, retry]);

  const refresh = () => setRetry((previous) => previous + 1);

  async function change<Result>(
    write: () => Promise<Result>,
    apply: (previous: T, result: Result) => T,
  ) {
    // A poll started before this write must never replace the saved result.
    generation.current += 1;
    pendingChanges.current += 1;
    try {
      const result = await write();
      setSnapshot((previous) => previous === undefined ? undefined : apply(previous, result));
      return result;
    } finally {
      pendingChanges.current -= 1;
    }
  }

  return { snapshot, loadError, refresh, change };
}

function listingPath(householdId: string, listingId: string) {
  return `/households/${encodeURIComponent(householdId)}/feed/${encodeURIComponent(listingId)}`;
}

export function useBuyerListingActions(accessToken: string, householdId: string) {
  const read = useCallback(
    (signal: AbortSignal) => request<BuyerListingActionState>(
      `/households/${encodeURIComponent(householdId)}/listing-actions`, accessToken, 'BUYER', { signal },
    ),
    [accessToken, householdId],
  );
  const { snapshot, loadError, refresh, change } = usePollingSnapshot(read);

  async function react(listingId: string, reaction: ListingReaction | null) {
    await change(
      () => request<{ reaction: ListingReaction | null }>(
        listingPath(householdId, listingId) + '/reaction', accessToken, 'BUYER', { method: 'PUT', body: { reaction } },
      ),
      (previous, result) => {
        const reactions = { ...previous.reactions };
        if (result.reaction) reactions[listingId] = result.reaction;
        else delete reactions[listingId];
        return { ...previous, reactions };
      },
    );
  }

  async function requestTour(listingId: string, requestedTime?: string) {
    try {
      await change(
        () => request<{ tour: TourRequest }>(
          listingPath(householdId, listingId) + '/tour', accessToken, 'BUYER', { method: 'POST', body: { requestedTime } },
        ),
        (previous, { tour }) => ({ ...previous, tours: { ...previous.tours, [listingId]: tour } }),
      );
    } catch (error) {
      if (error instanceof ListingActionError && (error.status === 404 || error.status === 409)) refresh();
      throw error;
    }
  }

  return { snapshot, loadError, refresh, react, requestTour };
}

type BuyerListingActionsState = ReturnType<typeof useBuyerListingActions>;

export function BuyerListingActions({
  listing,
  actions,
}: { listing: ZillowFeedEntry; actions: BuyerListingActionsState }) {
  const gateHintId = useId();
  const [savingReaction, setSavingReaction] = useState(false);
  const [reactionFeedback, setReactionFeedback] = useState<{ message: string; error: boolean }>();
  const [requestingTour, setRequestingTour] = useState(false);
  const { snapshot } = actions;

  async function saveReaction(reaction: ListingReaction) {
    const nextReaction = snapshot?.reactions[listing.listingId] === reaction ? null : reaction;
    setSavingReaction(true);
    setReactionFeedback(undefined);
    try {
      await actions.react(listing.listingId, nextReaction);
      setReactionFeedback({ message: nextReaction ? 'Reaction saved.' : 'Reaction removed.', error: false });
    } catch {
      setReactionFeedback({ message: 'We couldn’t save your reaction. Try again.', error: true });
    } finally {
      setSavingReaction(false);
    }
  }

  if (!snapshot) return null;
  const selected = snapshot.reactions[listing.listingId];
  const tour = snapshot.tours[listing.listingId];
  const gateHint = snapshot.gate.allowed ? undefined : TOUR_GATE_MESSAGES[snapshot.gate.reason];

  return <div className="listing-actions">
    <div className="buyer-reactions" role="group" aria-label={`React to property ${listing.propertyId}`} aria-busy={savingReaction}>
      {REACTIONS.map(({ value, label }) => <button
        className="portal-button"
        key={value}
        type="button"
        aria-pressed={selected === value}
        disabled={savingReaction}
        onClick={() => void saveReaction(value)}
      >{label}</button>)}
    </div>
    {reactionFeedback && <p className={reactionFeedback.error ? 'listing-action-error' : 'portal-muted'} role={reactionFeedback.error ? 'alert' : 'status'}>{reactionFeedback.message}</p>}
    {tour ? <TourStatus tour={tour} buyer /> : <>
      <button
        className="portal-button portal-button--primary"
        type="button"
        disabled={!snapshot.gate.allowed}
        aria-describedby={gateHint ? gateHintId : undefined}
        aria-label={`Request a tour for property ${listing.propertyId}`}
        onClick={() => setRequestingTour(true)}
      >Request a tour</button>
      {gateHint && <p className="portal-muted" id={gateHintId}>{gateHint}</p>}
    </>}
    {requestingTour && <BuyerTourDialog
      propertyId={listing.propertyId}
      onClose={() => setRequestingTour(false)}
      onRequest={(time) => actions.requestTour(listing.listingId, time)}
    />}
  </div>;
}

function TourStatus({ tour, buyer = false }: { tour: TourRequest; buyer?: boolean }) {
  return <div className="listing-tour-status">
    <strong>{TOUR_STATUS[tour.status]}</strong>
    {tour.requestedTime && <p>{buyer ? 'Your availability' : 'Buyer availability'}: {tour.requestedTime}</p>}
    {tour.response && <p>{buyer ? 'Realtor reply' : 'Your reply'}: {tour.response}</p>}
    {buyer && tour.status === 'requested' && <p>Your Realtor will reply here with an update.</p>}
  </div>;
}

function buyerTourError(error: unknown) {
  if (error instanceof ListingActionError && error.code && Object.hasOwn(TOUR_GATE_MESSAGES, error.code)) {
    return TOUR_GATE_MESSAGES[error.code as keyof typeof TOUR_GATE_MESSAGES];
  }
  if (error instanceof ListingActionError && error.status === 404) return 'This home is no longer available in your feed.';
  return 'We couldn’t send your tour request. Please try again.';
}

function BuyerTourDialog({
  propertyId, onClose, onRequest,
}: { propertyId: string; onClose: () => void; onRequest: (time?: string) => Promise<void> }) {
  const [time, setTime] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onRequest(time.trim() || undefined);
      onClose();
    } catch (error) {
      setError(buyerTourError(error));
      setSaving(false);
    }
  }

  return <PortalDialog title={`Request a tour for property ${propertyId}`} onClose={onClose}>
    <form className="listing-action-form" onSubmit={(event) => void submit(event)}>
      <p>Your Realtor will see your request and reply here.</p>
      <label htmlFor="buyer-tour-availability">When are you free? <span className="portal-muted">(optional)</span></label>
      <textarea id="buyer-tour-availability" value={time} maxLength={300} rows={3}
        placeholder="For example, Saturday morning or Monday after 3 PM"
        disabled={saving} onChange={(event) => setTime(event.target.value)} />
      {error && <p className="listing-action-error" role="alert">{error}</p>}
      <div className="listing-action-form-buttons">
        <button className="portal-button portal-button--primary" type="submit" disabled={saving}>{saving ? 'Sending…' : 'Send tour request'}</button>
        <button className="portal-button" type="button" onClick={onClose}>Close</button>
      </div>
    </form>
  </PortalDialog>;
}

export function RealtorTourRequests({ accessToken, householdId }: { accessToken: string; householdId?: string }) {
  const headingId = useId();
  const read = useCallback(
    (signal: AbortSignal) => request<{ tours: TourRequest[] }>(
      householdId ? `/realtor/households/${encodeURIComponent(householdId)}/tours` : '/realtor/tours',
      accessToken, 'REALTOR', { signal },
    ),
    [accessToken, householdId],
  );
  const { snapshot, loadError, refresh, change } = usePollingSnapshot(read);
  const [selected, setSelected] = useState<TourRequest>();
  const open = snapshot?.tours.filter((tour) => tour.status === 'requested') ?? [];
  const answered = snapshot?.tours.filter((tour) => tour.status !== 'requested') ?? [];

  async function respond(tour: TourRequest, status: 'scheduled' | 'declined', response: string) {
    try {
      await change(
        () => request<{ tour: TourRequest }>(
          `/realtor/tours/${encodeURIComponent(tour.householdId)}/${encodeURIComponent(tour.listingId)}`,
          accessToken, 'REALTOR', { method: 'PATCH', body: { status, response } },
        ),
        (previous, result) => ({ tours: previous.tours.map((item) =>
          item.householdId === tour.householdId && item.listingId === tour.listingId ? result.tour : item,
        ) }),
      );
      setSelected(undefined);
    } catch (error) {
      if (error instanceof ListingActionError && (error.status === 404 || error.status === 409)) refresh();
      throw error;
    }
  }

  return <section className="portal-panel realtor-tour-requests" aria-labelledby={headingId} id="realtor-tour-requests">
    <h2 id={headingId}>Tour requests</h2>
    {loadError && <div className="listing-action-load-error">
      <p role="status">We couldn’t load the latest tour requests.</p>
      <button className="portal-button" type="button" onClick={refresh}>Try again</button>
    </div>}
    {!snapshot && !loadError && <p className="portal-muted" role="status">Loading tour requests…</p>}
    {snapshot && open.length === 0 && <p className="portal-muted">No tour requests waiting for a reply.</p>}
    {open.length > 0 && <TourRequestList tours={open} onRespond={setSelected} />}
    {answered.length > 0 && <details className="realtor-tour-history">
      <summary>Past replies</summary>
      <TourRequestList tours={answered} />
    </details>}
    {selected && <RealtorTourDialog tour={selected} onClose={() => setSelected(undefined)}
      onSubmit={(status, response) => respond(selected, status, response)} />}
  </section>;
}

function TourRequestList({ tours, onRespond }: { tours: TourRequest[]; onRespond?: (tour: TourRequest) => void }) {
  return <ul className="realtor-tour-list">
    {tours.map((tour) => <li key={`${tour.householdId}:${tour.listingId}`}>
      <article className="realtor-tour-row">
        <div>
          <h3>{tour.buyerName} · Property {tour.listing.propertyId}</h3>
          <p className="portal-muted">Requested <time dateTime={tour.requestedAt}>{requestedDate.format(new Date(tour.requestedAt))}</time></p>
          {onRespond && tour.requestedTime && <p>Buyer availability: {tour.requestedTime}</p>}
          {!onRespond && <TourStatus tour={tour} />}
        </div>
        <div className="realtor-tour-controls">
          <a className="buyer-source" href={tour.listing.url} target="_blank" rel="noreferrer">View on Zillow</a>
          {onRespond && <button className="portal-button portal-button--primary" type="button" onClick={() => onRespond(tour)}
            aria-label={`Respond to ${tour.buyerName}’s tour request for property ${tour.listing.propertyId}`}>Respond</button>}
        </div>
      </article>
    </li>)}
  </ul>;
}

function RealtorTourDialog({
  tour, onClose, onSubmit,
}: { tour: TourRequest; onClose: () => void; onSubmit: (status: 'scheduled' | 'declined', response: string) => Promise<void> }) {
  const [status, setStatus] = useState<'scheduled' | 'declined'>('scheduled');
  const [reply, setReply] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reply.trim()) {
      setError('Enter a reply for your buyer.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await onSubmit(status, reply.trim());
    } catch (error) {
      const conflict = error instanceof ListingActionError && error.status === 409;
      const unavailable = error instanceof ListingActionError && error.status === 404;
      setError(conflict ? 'This request has already received a reply. Close this window to see the latest status.'
        : unavailable ? 'This request is no longer available.'
          : 'We couldn’t send your reply. Please try again.');
      setSaving(false);
    }
  }

  return <PortalDialog title={`Reply to ${tour.buyerName}`} onClose={onClose}>
    <form className="listing-action-form" onSubmit={(event) => void submit(event)}>
      <p>Property {tour.listing.propertyId}{tour.requestedTime && <> · Buyer availability: {tour.requestedTime}</>}</p>
      <fieldset disabled={saving}>
        <legend>Tour decision</legend>
        <label><input name="tour-decision" type="radio" checked={status === 'scheduled'} onChange={() => setStatus('scheduled')} /> Confirm a time</label>
        <label><input name="tour-decision" type="radio" checked={status === 'declined'} onChange={() => setStatus('declined')} /> Decline</label>
      </fieldset>
      <label htmlFor="realtor-tour-reply">Reply to buyer</label>
      <textarea id="realtor-tour-reply" value={reply} required maxLength={300} rows={3} disabled={saving}
        placeholder={status === 'scheduled' ? 'Include the date, time, and where to meet.' : 'Let your buyer know why and suggest a next step.'}
        onChange={(event) => setReply(event.target.value)} />
      {error && <p className="listing-action-error" role="alert">{error}</p>}
      <div className="listing-action-form-buttons">
        <button className="portal-button portal-button--primary" type="submit" disabled={saving}>{saving ? 'Sending…' : 'Send reply'}</button>
        <button className="portal-button" type="button" onClick={onClose}>Close</button>
      </div>
    </form>
  </PortalDialog>;
}
