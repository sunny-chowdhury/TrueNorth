import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  dealDateKinds, dealDateLabels, dealStatusLabels, dealTaskLabels, dealTaskOwners, dealTasks, offerStatusChoices,
  type DealDateKind, type DealWorkspace, type OfferDeal, type StartOffer, type UpdateOffer,
} from '../../../../packages/shared/src/dealWorkflow';
import type { StageKey } from '../../../../packages/shared/src/journey/template';
import type { DealStatus } from '../../../../packages/shared/src/schemas';
import type { RealtorBuyerWorkspace } from '../../../../packages/shared/src/realtorPipeline';
import { ListingPhoto } from './ListingPresentation';
import { PortalDialog } from './PortalChrome';
import './deal-workflow.css';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const calendarDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const formatDate = (value: string) => calendarDay.format(new Date(value + 'T00:00:00.000Z'));
type PortalRole = 'buyer' | 'realtor';

async function request<T>(accessToken: string, householdId: string, role: PortalRole, options: RequestInit = {}, dealId?: string) {
  const path = `/api/v1/${role}/households/${encodeURIComponent(householdId)}/deals`;
  const response = await fetch(dealId ? `${path}/${encodeURIComponent(dealId)}` : path, {
    ...options, cache: 'no-store',
    headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': role.toUpperCase(),
      ...(options.body && { 'Content-Type': 'application/json' }) },
  });
  if (response.ok) return await response.json() as T;
  const body = await response.json().catch(() => null);
  throw new Error(response.status === 409 && typeof body?.error?.message === 'string'
    ? body.error.message : 'We couldn’t load or save this deal. Try again.');
}

function useDeals(accessToken: string, householdId: string, role: PortalRole) {
  const [state, setState] = useState<DealWorkspace>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function load() {
      if (reading || (role === 'buyer' && document.visibilityState === 'hidden')) return;
      reading = true;
      try {
        const result = await request<DealWorkspace>(accessToken, householdId, role, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setState(result);
          setError('');
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'We couldn’t load deals.');
      } finally {
        reading = false;
      }
    }
    void load();
    if (role === 'realtor') return () => controller.abort();
    const timer = window.setInterval(load, 12_000);
    document.addEventListener('visibilitychange', load);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', load); };
  }, [accessToken, householdId, role, reload]);
  return { state, setState, error, refresh: () => setReload((value) => value + 1) };
}

function DealDetails({ deal, showTasks = false }: { deal: OfferDeal; showTasks?: boolean }) {
  const dates = dealDateKinds.filter((kind) => deal.dates[kind]);
  return <>
    <div className="offer-summary"><strong>{deal.propertyAddress}</strong><span className="offer-status">{dealStatusLabels[deal.status]}</span></div>
    {deal.offerPrice && <p>Offer amount {money.format(deal.offerPrice)}</p>}
    {!showTasks && dates.length > 0 && <dl className="offer-dates">
      {dates.map((kind) => <div key={kind}><dt>{dealDateLabels[kind]}</dt>
        <dd><time dateTime={deal.dates[kind]}>{formatDate(deal.dates[kind]!)}</time></dd></div>)}
    </dl>}
  </>;
}

type TaskUpdate = NonNullable<UpdateOffer['task']>;

function DealChecklist({ deal, onChange, saving }: {
  deal: OfferDeal; onChange?: (task: TaskUpdate) => void; saving?: boolean;
}) {
  const tasks = dealTasks(deal);
  if (tasks.length === 0) return <p className="portal-muted">Inspection, financing, and closing tasks appear once their dates are set.</p>;
  return <section className="deal-checklist" aria-label="Under contract checklist">
    <h3>Under contract checklist</h3>
    <ul>{tasks.map(({ kind, owner, dueOn, completed }) => <li key={kind}>
      <div>
        <strong>{dealTaskLabels[kind]}</strong>
        <p className="portal-muted">Due <time dateTime={dueOn}>{formatDate(dueOn)}</time></p>
      </div>
      {onChange ? <label className="deal-task-owner">Owner
        <select value={owner} aria-label={`${dealTaskLabels[kind]} owner`} disabled={saving}
          onChange={(event) => {
            const selected = dealTaskOwners.find((option) => option === event.target.value);
            if (selected) onChange({ kind, owner: selected });
          }}>
          {dealTaskOwners.map((option) => <option key={option}>{option}</option>)}
        </select>
      </label> : <p className="portal-muted">Owner · {owner}</p>}
      <div className="deal-task-state">
        <span className={completed ? 'offer-status' : 'deal-task-pending'}>{completed ? 'Complete' : 'To do'}</span>
        {onChange && <button type="button" className="portal-button" disabled={saving}
          aria-label={completed ? `Reopen ${dealTaskLabels[kind]}` : `Mark ${dealTaskLabels[kind]} complete`}
          onClick={() => onChange({ kind, completed: !completed })}>{completed ? 'Reopen' : 'Mark complete'}</button>}
      </div>
    </li>)}</ul>
  </section>;
}

export function BuyerDealSummary({ accessToken, householdId }: { accessToken: string; householdId: string }) {
  const { state } = useDeals(accessToken, householdId, 'buyer');
  const deal = state?.activeDeal;
  if (!deal) return null;
  const underContract = deal.status === 'accepted';
  return <section className="portal-panel offer-panel offer-buyer" aria-label={underContract ? 'Your deal' : 'Your offer'}>
    <h2>{underContract ? 'Your deal' : 'Your offer'}</h2>
    <DealDetails deal={deal} showTasks={underContract} />
    {underContract && <DealChecklist deal={deal} />}
  </section>;
}

export function RealtorDealWorkspace({ accessToken, householdId, paused, listings, onStage }: {
  accessToken: string; householdId: string; paused: boolean; listings: RealtorBuyerWorkspace['listings']; onStage: (stage: StageKey | null) => void;
}) {
  const { state, setState, error, refresh } = useDeals(accessToken, householdId, 'realtor');
  const [editor, setEditor] = useState<'start' | 'edit'>();
  const [current, setCurrent] = useState<OfferDeal>();
  const [saved, setSaved] = useState(false);
  const [taskSaving, setTaskSaving] = useState(false);
  const [taskError, setTaskError] = useState('');
  const [taskStatus, setTaskStatus] = useState('');
  const taskPending = useRef(false);
  const active = state?.activeDeal;
  const displayed = current && (!active || current.version > active.version) ? current : active;

  const normalize = (address: string) => address.trim().replace(/\s+/g, ' ').toLowerCase();
  const matchingHomes = displayed ? listings.filter(({ listing }) => listing.address
    && normalize(listing.address) === normalize(displayed.propertyAddress)) : [];
  const photoUrl = matchingHomes.length === 1 ? matchingHomes[0]?.listing.photoUrl : undefined;

  async function changeTask(task: TaskUpdate) {
    if (!displayed || taskPending.current) return;
    taskPending.current = true;
    setTaskSaving(true);
    setTaskError('');
    setTaskStatus('');
    try {
      const input: UpdateOffer = { version: displayed.version, task };
      const { deal } = await request<{ deal: OfferDeal }>(accessToken, householdId, 'realtor',
        { method: 'PATCH', body: JSON.stringify(input) }, displayed.dealId);
      setState((previous) => previous?.activeDeal?.dealId === deal.dealId ? { ...previous, activeDeal: deal } : previous);
      refresh();
      setTaskStatus(task.completed === true ? `${dealTaskLabels[task.kind]} marked complete.`
        : task.completed === false ? `${dealTaskLabels[task.kind]} reopened.` : `${dealTaskLabels[task.kind]} owner updated.`);
    } catch (error) {
      setTaskError(error instanceof Error ? error.message : 'We couldn’t update this task.');
      refresh();
    } finally {
      taskPending.current = false;
      setTaskSaving(false);
    }
  }

  async function save(payload: StartOffer | UpdateOffer) {
    setTaskStatus('');
    setTaskError('');
    const result = await request<{ deal: OfferDeal; stage: StageKey | null }>(accessToken, householdId, 'realtor',
      { method: editor === 'start' ? 'POST' : 'PATCH', body: JSON.stringify(payload) }, editor === 'edit' ? displayed?.dealId : undefined);
    // Re-read the active lock after a status change before showing another edit action.
    setCurrent(undefined);
    onStage(result.stage);
    setEditor(undefined);
    setSaved(true);
    refresh();
  }

  return <section id="deal" className="portal-panel offer-panel" aria-labelledby="deal-heading">
    <h2 id="deal-heading">Deal</h2>
    <p className="portal-muted">Track the offer and key dates here. Send and sign the agreement outside this workspace.</p>
    {error && <p role="alert">{error} <button type="button" className="portal-text-button" onClick={refresh}>Try again</button></p>}
    {!state && !error && <p role="status">Loading deal…</p>}
    {saved && <p role="status">Offer saved.</p>}
    {taskStatus && <p role="status">{taskStatus}</p>}
    {taskError && <p role="alert">{taskError}</p>}
    {displayed && <>
      {photoUrl && <ListingPhoto key={photoUrl} src={photoUrl} className="offer-banner" />}
      <DealDetails deal={displayed} showTasks={displayed.status === 'accepted'} />
      {displayed.status === 'accepted' && <DealChecklist deal={displayed} onChange={paused ? undefined : changeTask} saving={taskSaving} />}
    </>}
    {state && !displayed && <p>{state.canStartOffer ? 'There’s no active offer for this buyer.' : 'An offer can start in Search & Tour.'}</p>}
    {state?.canStartOffer && !paused && !displayed &&
      <button className="portal-button portal-button--primary" type="button" onClick={() => { setSaved(false); setEditor('start'); }}>Make an offer</button>}
    {displayed && !paused && offerStatusChoices(displayed.status).length > 0 &&
      <button className="portal-button portal-button--primary" type="button" disabled={taskSaving} onClick={() => { setSaved(false); setCurrent(displayed); setEditor('edit'); }}>Update offer</button>}
    {Boolean(state?.pastDeals.length) && <details>
      <summary>Past offers</summary>
      <ul className="offer-history">{state?.pastDeals.map((deal) => <li key={deal.dealId}><DealDetails deal={deal} /></li>)}</ul>
    </details>}
    {editor && <OfferEditor deal={editor === 'edit' ? displayed ?? undefined : undefined} listings={listings} onClose={() => setEditor(undefined)} onSave={save} />}
  </section>;
}

function OfferEditor({ deal, listings, onClose, onSave }: {
  deal?: OfferDeal; listings: RealtorBuyerWorkspace['listings']; onClose: () => void; onSave: (payload: StartOffer | UpdateOffer) => Promise<void>;
}) {
  const addresses = new Set(listings.flatMap(({ listing }) => listing.address ? [listing.address] : []));
  const [address, setAddress] = useState(deal?.propertyAddress ?? '');
  const [price, setPrice] = useState(deal?.offerPrice?.toString() ?? '');
  const [status, setStatus] = useState<DealStatus>(deal?.status ?? 'drafting');
  const [dates, setDates] = useState(deal?.dates ?? {});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const populatedDates = Object.fromEntries(Object.entries(dates).filter(([, value]) => value));
      if (deal) {
        await onSave({ version: deal.version, status, offerPrice: price ? Number(price) : null, dates: populatedDates });
      } else {
        requestId.current ??= crypto.randomUUID();
        await onSave({ requestId: requestId.current, propertyAddress: address.trim(),
          offerPrice: price ? Number(price) : undefined, dates: populatedDates });
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'We couldn’t save the offer.');
    } finally {
      setSaving(false);
    }
  }

  function dateField(kind: DealDateKind) {
    return <label key={kind}>{dealDateLabels[kind]}
      <input type="date" value={dates[kind] ?? ''} onChange={(event) => setDates((current) => ({ ...current, [kind]: event.target.value }))} />
    </label>;
  }

  return <PortalDialog title={deal ? 'Update offer' : 'Make an offer'} onClose={onClose}>
    <form className="offer-form" onSubmit={submit}>
      <p>{deal ? deal.propertyAddress : 'Add the property address to start tracking this offer.'}</p>
      <fieldset disabled={saving}>
        {!deal && <>
          <label>Property address<input required minLength={3} maxLength={200} list="sent-home-addresses" value={address} onChange={(event) => setAddress(event.target.value)} /></label>
          <datalist id="sent-home-addresses">{[...addresses].map((address) => <option value={address} key={address} />)}</datalist>
        </>}
        {deal && <label>Offer status<select value={status} onChange={(event) => setStatus(event.target.value as DealStatus)}>
          {[deal.status, ...offerStatusChoices(deal.status)].map((choice) => <option key={choice} value={choice}>{dealStatusLabels[choice]}</option>)}
        </select></label>}
        <label>Offer amount (optional)<input type="number" min={1} max={100_000_000} step={1} value={price} onChange={(event) => setPrice(event.target.value)} /></label>
        <div className="offer-date-fields">{dealDateKinds.map(dateField)}</div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="offer-actions">
        <button type="submit" className="portal-button portal-button--primary" disabled={saving}>{saving ? 'Saving…' : deal ? 'Save offer' : 'Start offer'}</button>
        <button type="button" className="portal-button" disabled={saving} onClick={onClose}>Cancel</button>
      </div>
    </form>
  </PortalDialog>;
}
