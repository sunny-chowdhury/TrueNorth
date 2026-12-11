import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  BuyerListingActionState,
  ListingReaction,
  TourGate,
  TourRequest,
} from '../../../../packages/shared/src/listingActions';
import { listingTitle } from './ListingPresentation';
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
const confirmedDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const localTimeZone = confirmedDate.resolvedOptions().timeZone.replaceAll('_', ' ');
const FOLLOW_UP_LIMIT = 500;

function confirmTime(value: string) {
  const localTime = new Date(value);
  if (!Number.isFinite(localTime.getTime())) return undefined;
  const normalized = new Date(localTime.getTime() - localTime.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return normalized === value ? localTime.toISOString() : undefined;
}

function hasTourElapsed(tour: TourRequest) {
  return tour.status === 'scheduled' && tour.scheduledAt !== undefined && Date.parse(tour.scheduledAt) <= Date.now();
}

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

  async function recordFeedback(listingId: string, text: string) {
    await change(
      () => request<{ tour: TourRequest }>(
        listingPath(householdId, listingId) + '/tour/feedback', accessToken, 'BUYER', { method: 'PUT', body: { text } },
      ),
      (previous, { tour }) => ({ ...previous, tours: { ...previous.tours, [listingId]: tour } }),
    );
  }

  return { snapshot, loadError, refresh, react, requestTour, recordFeedback };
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
  const [editingFeedback, setEditingFeedback] = useState(false);
  const { snapshot } = actions;

  async function saveReaction(reaction: ListingReaction) {
    if (savingReaction) return;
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
        aria-disabled={savingReaction}
        onClick={() => void saveReaction(value)}
      >{label}</button>)}
    </div>
    {reactionFeedback && <p className={reactionFeedback.error ? 'listing-action-error' : 'portal-muted'} role={reactionFeedback.error ? 'alert' : 'status'}>{reactionFeedback.message}</p>}
    {tour ? <>
      <TourStatus tour={tour} buyer />
      {hasTourElapsed(tour) && <button type="button" className="portal-button" onClick={() => setEditingFeedback(true)}>
        {tour.buyerFeedback ? 'Edit tour feedback' : 'Share tour feedback'}
      </button>}
    </> : <>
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
    {editingFeedback && tour && <TourNoteDialog
      title="Tour feedback"
      label="What did you think of the home?"
      hint="Your Realtor can read your feedback."
      initialText={tour.buyerFeedback?.text}
      onClose={() => setEditingFeedback(false)}
      onSave={(text) => actions.recordFeedback(listing.listingId, text)}
    />}
  </div>;
}

function TourStatus({ tour, buyer = false }: { tour: TourRequest; buyer?: boolean }) {
  return <div className="listing-tour-status">
    <strong>{TOUR_STATUS[tour.status]}</strong>
    {tour.scheduledAt && <p className="listing-tour-time">
      <time dateTime={tour.scheduledAt}>{confirmedDate.format(new Date(tour.scheduledAt))}</time>
    </p>}
    {tour.requestedTime && <p>{buyer ? 'Your availability' : 'Buyer availability'}: {tour.requestedTime}</p>}
    {tour.response && <p>{buyer ? 'Realtor reply' : 'Your reply'}: {tour.response}</p>}
    {tour.buyerFeedback && <p><strong>{buyer ? 'Your feedback' : 'Buyer feedback'}:</strong> {tour.buyerFeedback.text}</p>}
    {!buyer && tour.realtorNextStep && <p><strong>Private next step:</strong> {tour.realtorNextStep.text}</p>}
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

export function RealtorTourRequests({
  accessToken, householdId, focusedListingId,
}: { accessToken: string; householdId?: string; focusedListingId?: string }) {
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
  const [editingNextStep, setEditingNextStep] = useState<TourRequest>();
  const open = snapshot?.tours.filter((tour) => tour.status === 'requested') ?? [];
  const confirmed = snapshot?.tours.filter((tour) => tour.status === 'scheduled') ?? [];
  const declined = snapshot?.tours.filter((tour) => tour.status === 'declined') ?? [];
  const focusedTourExists = Boolean(householdId && snapshot?.tours.some((tour) => tour.listingId === focusedListingId));

  useEffect(() => {
    if (!focusedListingId || !focusedTourExists) return;
    const item = document.getElementById(`tour-${focusedListingId}`);
    if (!item) return;
    const details = item.closest('details');
    if (details) details.open = true;
    const frame = window.requestAnimationFrame(() => {
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedListingId, focusedTourExists]);

  async function saveTour(tour: TourRequest, method: 'PATCH' | 'PUT', body: object, suffix = '') {
    try {
      await change(
        () => request<{ tour: TourRequest }>(
          `/realtor/tours/${encodeURIComponent(tour.householdId)}/${encodeURIComponent(tour.listingId)}${suffix}`,
          accessToken, 'REALTOR', { method, body },
        ),
        (previous, result) => ({ tours: previous.tours.map((item) =>
          item.householdId === tour.householdId && item.listingId === tour.listingId ? result.tour : item,
        ) }),
      );
    } catch (error) {
      if (error instanceof ListingActionError && (error.status === 404 || error.status === 409)) refresh();
      throw error;
    }
  }

  const listProps = { scoped: Boolean(householdId), focusedListingId };
  return <section className="portal-panel realtor-tour-requests" aria-labelledby={headingId} id="realtor-tour-requests">
    <h2 id={headingId}>Tour requests</h2>
    {loadError && <div className="listing-action-load-error">
      <p role="status">We couldn’t load the latest tour requests.</p>
      <button className="portal-button" type="button" onClick={refresh}>Try again</button>
    </div>}
    {!snapshot && !loadError && <p className="portal-muted" role="status">Loading tour requests…</p>}
    {snapshot && open.length === 0 && <p className="portal-muted">No tour requests waiting for a reply.</p>}
    {open.length > 0 && <TourRequestList {...listProps} tours={open} onRespond={setSelected} />}
    {confirmed.length > 0 && <div className="realtor-tour-history">
      <h3>Confirmed tours</h3>
      <TourRequestList {...listProps} tours={confirmed} onAddTime={setSelected} onNextStep={setEditingNextStep} />
    </div>}
    {declined.length > 0 && <details className="realtor-tour-history">
      <summary>Declined requests</summary>
      <TourRequestList {...listProps} tours={declined} />
    </details>}
    {selected && <RealtorTourDialog tour={selected} onClose={() => setSelected(undefined)}
      onSubmit={async (status, response, scheduledAt) => {
        await saveTour(selected, 'PATCH', { status, response, scheduledAt });
        setSelected(undefined);
      }} />}
    {editingNextStep && <TourNoteDialog
      title="Next step after the tour"
      label="What happens next?"
      hint="This is a private Realtor note."
      initialText={editingNextStep.realtorNextStep?.text}
      onClose={() => setEditingNextStep(undefined)}
      onSave={(text) => saveTour(editingNextStep, 'PUT', { text }, '/next-step')}
    />}
  </section>;
}

function TourNoteDialog({
  title, label, hint, initialText, onClose, onSave,
}: {
  title: string;
  label: string;
  hint: string;
  initialText?: string;
  onClose: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const fieldId = useId();
  const [text, setText] = useState(initialText ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (saving || !value) return;
    setSaving(true);
    setError('');
    try {
      await onSave(value);
      onClose();
    } catch (failure) {
      setError(failure instanceof ListingActionError && failure.code === 'TOUR_FOLLOW_UP_UNAVAILABLE'
        ? 'You can save this after the confirmed tour time.'
        : 'We couldn’t save this. Please try again.');
      setSaving(false);
    }
  }

  return <PortalDialog title={title} onClose={onClose}>
    <form className="listing-action-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={fieldId}>{label}</label>
      <p id={`${fieldId}-hint`} className="portal-muted">{hint}</p>
      <textarea id={fieldId} aria-describedby={`${fieldId}-hint`} value={text} maxLength={FOLLOW_UP_LIMIT}
        rows={4} required disabled={saving} onChange={(event) => setText(event.target.value)} />
      {error && <p className="listing-action-error" role="alert">{error}</p>}
      <div className="listing-action-form-buttons">
        <button className="portal-button portal-button--primary" type="submit" disabled={saving || !text.trim()}>{saving ? 'Saving…' : 'Save'}</button>
        <button className="portal-button" type="button" onClick={onClose}>Close</button>
      </div>
    </form>
  </PortalDialog>;
}

function TourRequestList({
  tours, onRespond, onAddTime, onNextStep, scoped, focusedListingId,
}: {
  tours: TourRequest[];
  onRespond?: (tour: TourRequest) => void;
  onAddTime?: (tour: TourRequest) => void;
  onNextStep?: (tour: TourRequest) => void;
  scoped: boolean;
  focusedListingId?: string;
}) {
  return <ul className="realtor-tour-list">
    {tours.map((tour) => <li
      key={`${tour.householdId}:${tour.listingId}`}
      id={scoped ? `tour-${tour.listingId}` : undefined}
      tabIndex={scoped ? -1 : undefined}
      data-focused={scoped && tour.listingId === focusedListingId ? 'true' : undefined}
    >
      <article className="realtor-tour-row">
        <div>
          <h3>{tour.buyerName} · {listingTitle(tour.listing)}</h3>
          <p className="portal-muted">Requested <time dateTime={tour.requestedAt}>{requestedDate.format(new Date(tour.requestedAt))}</time></p>
          {onRespond && tour.requestedTime && <p>Buyer availability: {tour.requestedTime}</p>}
          {!onRespond && <TourStatus tour={tour} />}
        </div>
        <div className="realtor-tour-controls">
          <a className="buyer-source" href={tour.listing.url} target="_blank" rel="noreferrer">View on Zillow</a>
          {onRespond && <button className="portal-button portal-button--primary" type="button" onClick={() => onRespond(tour)}
            aria-label={`Respond to ${tour.buyerName}’s tour request for property ${tour.listing.propertyId}`}>Respond</button>}
          {onAddTime && !tour.scheduledAt && <button className="portal-button" type="button" onClick={() => onAddTime(tour)}>
            Add tour time
          </button>}
          {onNextStep && hasTourElapsed(tour) && <button className="portal-button" type="button" onClick={() => onNextStep(tour)}>
            {tour.realtorNextStep ? 'Edit next step' : 'Record next step'}
          </button>}
        </div>
      </article>
    </li>)}
  </ul>;
}

function RealtorTourDialog({
  tour, onClose, onSubmit,
}: { tour: TourRequest; onClose: () => void; onSubmit: (status: 'scheduled' | 'declined', response: string, scheduledAt?: string) => Promise<void> }) {
  const legacy = tour.status === 'scheduled';
  const timeId = useId();
  const [status, setStatus] = useState<'scheduled' | 'declined'>('scheduled');
  const [time, setTime] = useState('');
  const [reply, setReply] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = legacy ? tour.response ?? '' : reply.trim();
    if (!response) {
      setError('Enter a reply for your buyer.');
      return;
    }
    const scheduledAt = status === 'scheduled' ? confirmTime(time) : undefined;
    if (status === 'scheduled' && !scheduledAt) {
      setError('Enter a valid date and time for the tour.');
      return;
    }
    if (!legacy && scheduledAt && Date.parse(scheduledAt) <= Date.now()) {
      setError('Choose a tour time in the future.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await onSubmit(status, response, scheduledAt);
    } catch (error) {
      const conflict = error instanceof ListingActionError && error.status === 409;
      const unavailable = error instanceof ListingActionError && error.status === 404;
      setError(error instanceof ListingActionError && error.code === 'TOUR_TIME_IN_PAST'
        ? 'Choose a tour time in the future.'
        : conflict ? 'This request was already updated. Close this window to see the latest status.'
        : unavailable ? 'This request is no longer available.'
          : 'We couldn’t send your reply. Please try again.');
      setSaving(false);
    }
  }

  return <PortalDialog title={legacy ? 'Add tour time' : `Reply to ${tour.buyerName}`} onClose={onClose}>
    <form className="listing-action-form" onSubmit={(event) => void submit(event)}>
      <p>{listingTitle(tour.listing)}{tour.requestedTime && <> · Buyer availability: {tour.requestedTime}</>}</p>
      {!legacy && <fieldset disabled={saving}>
        <legend>Tour decision</legend>
        <label><input name="tour-decision" type="radio" checked={status === 'scheduled'} onChange={() => setStatus('scheduled')} /> Confirm a time</label>
        <label><input name="tour-decision" type="radio" checked={status === 'declined'} onChange={() => setStatus('declined')} /> Decline</label>
      </fieldset>}
      {status === 'scheduled' && <>
        <label htmlFor={timeId}>Tour date and time</label>
        <input id={timeId} aria-describedby={`${timeId}-zone`} type="datetime-local" required value={time}
          disabled={saving} onChange={(event) => setTime(event.target.value)} />
        <p id={`${timeId}-zone`} className="portal-muted">Your time zone is {localTimeZone}.</p>
      </>}
      {legacy ? <p>Previous reply: {tour.response}</p> : <>
        <label htmlFor="realtor-tour-reply">Reply to buyer</label>
        <textarea id="realtor-tour-reply" value={reply} required maxLength={300} rows={3} disabled={saving}
          placeholder={status === 'scheduled' ? 'Tell your buyer where to meet.' : 'Let your buyer know why and suggest a next step.'}
          onChange={(event) => setReply(event.target.value)} />
      </>}
      {error && <p className="listing-action-error" role="alert">{error}</p>}
      <div className="listing-action-form-buttons">
        <button className="portal-button portal-button--primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : legacy ? 'Save tour time' : 'Send reply'}
        </button>
        <button className="portal-button" type="button" onClick={onClose}>Close</button>
      </div>
    </form>
  </PortalDialog>;
}
