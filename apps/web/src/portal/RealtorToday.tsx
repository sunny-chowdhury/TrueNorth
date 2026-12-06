import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RealtorPipelineSummary } from './RealtorPipeline';
import { RealtorTourRequests } from './ListingActions';
import { PortalBrand, PortalDialog } from './PortalChrome';

const week = [
  { day: 'Today', item: 'Okafor · inspection ends', tone: 'urgent' },
  { day: 'Wed', item: 'Chen · appraisal due' },
  { day: 'Thu', item: 'Nothing due' },
  { day: 'Fri', item: 'Patel · financing deadline' },
  { day: 'Sat', item: 'Alvarez · tour 10:00' },
  { day: 'Sun', item: 'Nothing due' },
  { day: 'Mon', item: 'Brooks · closing', tone: 'closing' },
] as const;
const pipeline = [
  { stage: 'Get Started', count: 3 }, { stage: 'Get Ready', count: 5 }, { stage: 'Search & Tour', count: 12 },
  { stage: 'Make an Offer', count: 3 }, { stage: 'Under Contract', count: 4 }, { stage: 'Closing', count: 1 },
] as const;
const activeClients = pipeline.reduce((total, stage) => total + stage.count, 0);
const maxStage = Math.max(...pipeline.map(({ count }) => count));
const groups = [
  { id: 'deadlines', title: 'Deadlines', initiallyVisible: 2 },
  { id: 'waiting', title: 'Waiting on you', initiallyVisible: 2 },
  { id: 'signals', title: 'Hot signals', initiallyVisible: 1 },
  { id: 'buyer', title: 'Waiting on the buyer', initiallyVisible: 0 },
  { id: 'quiet', title: 'Going quiet', initiallyVisible: 0 },
] as const;
type GroupId = typeof groups[number]['id'];
type QueueItem = { id: string; group: GroupId; initials: string; color: string; title: string; stage: string; detail: string; action: string };
const queue: QueueItem[] = [
  { id: 'okafor', group: 'deadlines', initials: 'JO', color: 'blue', title: 'Okafor family · inspection period ends 5 pm today', stage: 'Under Contract', detail: 'Repair request pending Buyer signature', action: 'Send reminder' },
  { id: 'chen', group: 'deadlines', initials: 'LC', color: 'purple', title: 'Lin Chen · appraisal due tomorrow', stage: 'Under Contract', detail: 'Waiting for the lender to confirm the appointment', action: 'Open deal' },
  { id: 'alvarez', group: 'waiting', initials: 'MA', color: 'rust', title: 'Maria & Dev Alvarez · tour request', stage: 'Search & Tour', detail: '7342 E Saguaro Vista Dr · both loved it', action: 'Schedule' },
  { id: 'patel', group: 'waiting', initials: 'SP', color: 'green', title: 'Sam Patel · message unanswered 5 h', stage: 'Under Contract', detail: '“Do we need to lock our rate before Friday?”', action: 'Reply' },
  { id: 'rivera', group: 'waiting', initials: 'JR', color: 'blue', title: 'Jordan Rivera · reviewing a counteroffer', stage: 'Make an Offer', detail: 'Asked for help reviewing the updated offer', action: 'Review' },
  { id: 'brooks', group: 'signals', initials: 'TB', color: 'gold', title: 'Tyler Brooks · opened 1420 W Palo Verde 4 times', stage: 'Search & Tour', detail: 'Viewed the listing again this morning', action: 'Message' },
  { id: 'price', group: 'signals', initials: 'RP', color: 'green', title: 'Riley Price · loved two homes today', stage: 'Search & Tour', detail: 'Both had a single-story layout and a backyard', action: 'Message' },
  { id: 'reed', group: 'buyer', initials: 'AR', color: 'purple', title: 'Alex Reed · Buyer Agency Agreement pending', stage: 'Get Ready', detail: 'Sent two days ago', action: 'Open document' },
  { id: 'ross', group: 'buyer', initials: 'CR', color: 'gold', title: 'Casey Ross · pre-approval pending', stage: 'Get Ready', detail: 'Waiting for the financing upload', action: 'Message' },
  { id: 'kim', group: 'quiet', initials: 'JK', color: 'green', title: 'Jamie Kim · no recent activity', stage: 'Search & Tour', detail: 'Last active seven days ago', action: 'Message' },
  { id: 'ellis', group: 'quiet', initials: 'ME', color: 'blue', title: 'Morgan Ellis · preferences pending', stage: 'Get Started', detail: 'Joined last week', action: 'Message' },
];
const realtorNav = ['Today', 'Pipeline', 'Listings', 'Documents', 'Messages'] as const;
type RealtorPanel = Exclude<typeof realtorNav[number], 'Today'>;
type RealtorDialog = { panel: RealtorPanel } | { item: QueueItem };

export function RealtorToday({ preview = false, accessToken }: { preview?: boolean; accessToken?: string }) {
  const homePath = preview ? '/preview/realtor' : '/realtor/today';
  const [dialog, setDialog] = useState<RealtorDialog>();
  const [expanded, setExpanded] = useState<Set<GroupId>>(() => new Set());
  const [snoozed, setSnoozed] = useState<string[]>([]);
  const items = queue.filter(({ id }) => !snoozed.includes(id));
  const showPipeline = () => setDialog({ panel: 'Pipeline' });
  useEffect(() => { document.title = 'Realtor Today | TrueNorth'; }, []);

  function toggleGroup(group: GroupId) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  return <div className="portal realtor-portal">
    <a className="skip-link" href="#realtor-main">Skip to content</a>
    <aside className="realtor-chrome">
      <PortalBrand to={homePath} />
      <nav aria-label="Realtor navigation" className="realtor-nav">
        {realtorNav.map((item) => {
          if (item === 'Today') return <Link key={item} to={homePath} aria-current="page">{item}<span className="portal-count">{items.length}</span></Link>;
          if (item === 'Pipeline' && !preview) return <Link key={item} to="/realtor/pipeline">{item}</Link>;
          if (item === 'Messages' && !preview) return <Link key={item} to="/realtor/messages">{item}</Link>;
          return <button key={item} type="button" onClick={() => setDialog({ panel: item })}>{item}</button>;
        })}
      </nav>
      {!preview && <Link className="realtor-account" to="/account">Account</Link>}
    </aside>
    <main id="realtor-main" className="realtor-main portal-content">
      <div className="portal-intro realtor-intro">
        <div><p>Tuesday, December 1 · {activeClients} active clients <span className="portal-sample">Sample data</span></p><h1>Good morning, Dana. {items.length} {items.length === 1 ? 'thing needs' : 'things need'} you today.</h1></div>
        <div className="portal-row">
          {preview ? <button type="button" className="portal-text-button" onClick={showPipeline}>Open Pipeline</button>
            : <Link className="portal-text-button" to="/realtor/pipeline">Open Pipeline</Link>}
          {!preview && <Link to="/realtor/invites" className="portal-button portal-button--primary">Invite a buyer</Link>}
        </div>
      </div>
      {!preview && accessToken && <RealtorTourRequests accessToken={accessToken} />}
      <section className="portal-panel realtor-week" aria-labelledby="realtor-week-title">
        <h2 id="realtor-week-title" className="portal-label">Week ahead · Key dates</h2>
        <ul>{week.map((data) => <li key={data.day} className={'tone' in data ? `week-${data.tone}` : undefined}><strong>{data.day}</strong><span>{data.item}</span></li>)}</ul>
      </section>
      <div className="realtor-columns">
        <div className="realtor-queue" aria-label="Today’s queue">
          {snoozed.length > 0 && <div className="portal-panel realtor-undo" role="status"><span>{snoozed.length} sample {snoozed.length === 1 ? 'item' : 'items'} snoozed</span><button className="portal-text-button" type="button" onClick={() => setSnoozed((previous) => previous.slice(0, -1))}>Undo last snooze</button></div>}
          {groups.map((group) => {
            const groupItems = items.filter((item) => item.group === group.id);
            const open = expanded.has(group.id);
            if (!groupItems.length || (!group.initiallyVisible && !open)) return null;
            const visible = open ? groupItems : groupItems.slice(0, group.initiallyVisible);
            const more = groupItems.length - visible.length;
            return <section className={`realtor-group realtor-group--${group.id}`} aria-labelledby={`today-${group.id}`} key={group.id}>
              <h2 id={`today-${group.id}`}><span aria-hidden="true" />{group.title} · {groupItems.length}</h2>
              <div className="portal-panel realtor-group-items">
                {visible.map((item) => <article className="realtor-item" key={item.id}>
                  <span className={`portal-avatar portal-avatar--${item.color}`}>{item.initials}</span>
                  <div className="realtor-item-text"><h3>{item.title}</h3><p><span>{item.stage}</span> {item.detail}</p></div>
                  <div className="realtor-item-actions">
                    <button className="portal-button portal-button--primary" type="button" onClick={() => setDialog({ item })}>{item.action}</button>
                    <button className="portal-button" type="button" aria-label={`Snooze ${item.title}`} onClick={() => setSnoozed((previous) => [...previous, item.id])}>Snooze</button>
                  </div>
                </article>)}
                {(more > 0 || (open && group.initiallyVisible > 0 && groupItems.length > group.initiallyVisible)) && <button type="button" className="portal-text-button realtor-show" onClick={() => toggleGroup(group.id)}>{open ? 'Show fewer' : `Show ${more} more`}</button>}
              </div>
            </section>;
          })}
          <div className="realtor-also"><span>Also today:</span>{groups.filter(({ initiallyVisible }) => !initiallyVisible).map((group) => <button type="button" key={group.id} aria-expanded={expanded.has(group.id)} aria-controls={expanded.has(group.id) && items.some(({ group: id }) => id === group.id) ? `today-${group.id}` : undefined} className="portal-text-button" onClick={() => toggleGroup(group.id)}>{group.title} · {items.filter(({ group: id }) => id === group.id).length}</button>)}</div>
        </div>
        <aside className="realtor-sidebar" aria-label="Pipeline and prioritization">
          {!preview && accessToken ? <RealtorPipelineSummary accessToken={accessToken} /> : <section className="portal-panel realtor-side-card">
            <h2 className="portal-label">Pipeline · {activeClients} clients</h2>
            <ul className="realtor-pipeline">{pipeline.map(({ stage, count }) => <li key={stage}><span>{stage}</span><span className="realtor-pipeline-bar" style={{ width: `${count / maxStage * 100}%` }} aria-hidden="true" /><span>{count}</span></li>)}</ul>
            <button className="portal-text-button" type="button" onClick={showPipeline}>Open board view</button>
          </section>}
          <section className="portal-panel realtor-side-card"><h2 className="portal-label">Why these items?</h2><p>Deadlines show key dates within 72 hours. Messages show after 4 hours unanswered. Repeat views or two loves in a day can surface as hot signals.</p></section>
        </aside>
      </div>
    </main>
    {dialog && <PortalDialog title={'item' in dialog ? dialog.item.action : dialog.panel} onClose={() => setDialog(undefined)}>
      {'item' in dialog ? <><h3>{dialog.item.title}</h3><p>{dialog.item.stage} · {dialog.item.detail}</p><p className="portal-muted">Sample queue item</p></> : dialog.panel === 'Pipeline' ? <><p>{activeClients} active clients by stage</p><dl className="portal-data">{pipeline.map(({ stage, count }) => <div key={stage}><dt>{stage}</dt><dd>{count}</dd></div>)}</dl></> : dialog.panel === 'Messages' ? <><h3>Sam Patel</h3><p>Do we need to lock our rate before Friday?</p><p className="portal-muted">Example conversation</p></> : <p>The {dialog.panel.toLowerCase()} workspace will open here as the portal is built.</p>}
    </PortalDialog>}
  </div>;
}
