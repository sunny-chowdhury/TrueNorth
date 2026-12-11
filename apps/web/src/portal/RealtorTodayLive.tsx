import { useEffect, useState } from 'react';
import { ArrowRight, CalendarClock, CalendarDays, ClipboardCheck, Heart, MessageSquare, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { dealDateLabels } from '../../../../packages/shared/src/dealWorkflow';
import { followUpReason, type RealtorFollowUp, type RealtorTodayItem, type RealtorTodayState } from '../../../../packages/shared/src/realtorToday';
import { RealtorFrame } from './RealtorFrame';
import { deadlineTiming, formatDueDate, todaySchedule } from './todayItems';

const headingDate = new Intl.DateTimeFormat('en-US', {
  weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Phoenix',
});

function itemDetails(item: RealtorTodayItem) {
  const home = `/realtor/households/${encodeURIComponent(item.householdId)}`;
  switch (item.kind) {
    case 'deadline':
      return { detail: dealDateLabels[item.deadlineKind], link: home + '?view=deal', icon: CalendarClock };
    case 'tour': {
      const listing = encodeURIComponent(item.listingId);
      return { detail: `Tour requested · ${item.availability || `Property ${item.propertyId}`}`,
        link: `${home}?view=homes&tour=${listing}#tour-${listing}`, icon: CalendarDays };
    }
    case 'message':
      return { detail: `${item.unreadCount} unread ${item.unreadCount === 1 ? 'message' : 'messages'}`,
        link: home + '?view=messages', icon: MessageSquare };
    case 'readiness':
      return { detail: item.nextAction, link: home + '?view=documents#readiness', icon: ClipboardCheck };
  }
}

export function RealtorTodayLive({ accessToken, name }: { accessToken: string; name?: string }) {
  const [state, setState] = useState<RealtorTodayState>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => { document.title = 'Realtor Today | TurnNorth'; }, []);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const response = await fetch('/api/v1/realtor/today?include=follow-ups', {
          cache: 'no-store', signal: controller.signal,
          headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': 'REALTOR' },
        });
        if (!response.ok) throw new Error('Today request failed');
        const next = await response.json() as RealtorTodayState;
        if (!controller.signal.aborted) {
          setState(next);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        pending = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 12_000);
    document.addEventListener('visibilitychange', load);
    window.addEventListener('focus', load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('focus', load);
    };
  }, [accessToken, reload]);

  const items = state?.items;
  const followUps = state?.followUps ?? [];
  const followUpHouseholds = new Set(followUps.map(({ householdId }) => householdId));
  const coveredTasks = new Map<string, FollowUpTask[]>();
  for (const item of items ?? []) {
    if (!followUpHouseholds.has(item.householdId) || (item.kind !== 'tour' && item.kind !== 'message')) continue;
    const tasks = coveredTasks.get(item.householdId) ?? [];
    tasks.push(item);
    coveredTasks.set(item.householdId, tasks);
  }
  const taskCount = (items?.length ?? 0) + followUps.filter(({ householdId }) => !coveredTasks.has(householdId)).length;
  const now = new Date();
  const { today, tomorrow, deadlines, urgent } = todaySchedule(items ?? [], now);
  const priority = urgent[0];
  const queue = [...urgent.slice(1), ...(items ?? []).filter((item) =>
    item.kind !== 'deadline' && !((item.kind === 'tour' || item.kind === 'message') && followUpHouseholds.has(item.householdId)))];
  const upcoming = new Map<string, typeof deadlines>();
  for (const deadline of deadlines) {
    if (deadline.dueOn < today) continue;
    const sameDay = upcoming.get(deadline.dueOn) ?? [];
    sameDay.push(deadline);
    upcoming.set(deadline.dueOn, sameDay);
  }
  const firstName = name?.trim().split(/\s+/)[0];

  return <RealtorFrame className="today-live" count={taskCount}>
    <header className="workspace-masthead">
      <div>
        <p className="workspace-eyebrow">Today · {headingDate.format(now)}</p>
        <h1>{firstName ? `Welcome back, ${firstName}.` : 'Today'}</h1>
        {taskCount > 0 && <p className="portal-muted">{taskCount} {taskCount === 1 ? 'item' : 'items'} to review across your buyers</p>}
      </div>
      <Link to="/realtor/invites" className="portal-button workspace-action"><Plus size={17} aria-hidden="true" /> Invite a buyer</Link>
    </header>
    {failed && <div className="portal-panel realtor-side-card">
      <p role="status">We couldn’t refresh Today.</p>
      <button type="button" className="portal-button" onClick={() => setReload((value) => value + 1)}>Try again</button>
    </div>}
    {!items && !failed && <p role="status">Loading your queue…</p>}
    {state && taskCount === 0 && !failed && <section className="portal-panel realtor-side-card">
      <h2>You’re caught up</h2><p>Deal deadlines, tour requests, unread messages, and Get Ready checklists will appear here.</p>
    </section>}
    {priority && <section className="today-priority" aria-labelledby="today-priority-heading">
      <div>
        <p className="workspace-eyebrow">{deadlineTiming(priority.dueOn, today, tomorrow)}</p>
        <h2 id="today-priority-heading">{priority.buyerName}</h2>
        <p>{dealDateLabels[priority.deadlineKind]} · {priority.propertyAddress}</p>
      </div>
      <Link className="portal-button workspace-action" to={itemDetails(priority).link}>Open deal <ArrowRight size={16} aria-hidden="true" /></Link>
    </section>}
    {(queue.length > 0 || followUps.length > 0 || upcoming.size > 0) && <div className="today-layout">
      {(queue.length > 0 || followUps.length > 0) && <div className="today-attention">
        {queue.length > 0 && <section aria-labelledby="today-queue">
          <h2 id="today-queue">Needs your attention</h2>
          <ul className="today-queue">{queue.map((item) => {
            const { detail, link, icon: Icon } = itemDetails(item);
            return <li key={item.kind === 'deadline' ? `${link}:${item.deadlineKind}` : link}>
              <Link to={link} className="today-task">
                <span className={`today-task-icon${item.kind === 'deadline' ? ' today-task-icon--urgent' : ''}`}><Icon size={18} aria-hidden="true" /></span>
                <span><strong>{item.buyerName}</strong><small>{detail}{item.kind === 'deadline' && ` · ${deadlineTiming(item.dueOn, today, tomorrow)}`}</small></span>
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            </li>;
          })}</ul>
        </section>}
        {followUps.length > 0 && <section aria-labelledby="today-follow-up">
          <h2 id="today-follow-up">Buyer follow-up</h2>
          <ul className="today-follow-up-list">{followUps.map((signal) => <FollowUpCard key={signal.householdId}
            signal={signal} tasks={coveredTasks.get(signal.householdId) ?? []} />)}</ul>
        </section>}
      </div>}
      {upcoming.size > 0 && <section className="portal-panel today-week" aria-labelledby="today-week">
        <h2 id="today-week">Week ahead</h2>
        <ul>{[...upcoming].map(([dueOn, entries]) => <li key={dueOn}>
          <time dateTime={dueOn} className={dueOn <= tomorrow ? 'today-date-urgent' : undefined}>{formatDueDate(dueOn)}</time>
          <div>{entries.map((entry) => <Link key={`${entry.householdId}:${entry.deadlineKind}`} to={itemDetails(entry).link}>
            <strong>{entry.buyerName}</strong><small>{dealDateLabels[entry.deadlineKind]}</small>
          </Link>)}</div>
        </li>)}</ul>
      </section>}
    </div>}
  </RealtorFrame>;
}

type FollowUpTask = Extract<RealtorTodayItem, { kind: 'tour' | 'message' }>;

function FollowUpCard({ signal, tasks }: { signal: RealtorFollowUp; tasks: FollowUpTask[] }) {
  const path = `/realtor/households/${encodeURIComponent(signal.householdId)}`;
  const tours = tasks.filter((item) => item.kind === 'tour');
  const hasUnread = tasks.some((item) => item.kind === 'message');
  const showConversation = signal.recentBuyerReply || hasUnread;
  const Icon = tours.length ? CalendarDays : showConversation ? MessageSquare : Heart;
  const actions = [
    ...tours.map((tour, index) => ({
      link: itemDetails(tour).link,
      label: tours.length === 1 ? 'Review tour request' : `Review tour request ${index + 1}`,
    })),
    ...(showConversation ? [{ link: path + '?view=messages', label: signal.recentBuyerReply ? 'Reply to buyer' : 'Read messages' }] : []),
    ...(signal.recentLovedHomes ? [{ link: path + '?view=homes', label: 'Review loved homes' }] : []),
  ];

  return <li className="portal-panel today-follow-up-card">
    <span className="today-task-icon"><Icon size={18} aria-hidden="true" /></span>
    <div>
      <h3>{signal.buyerName}</h3>
      <p>{followUpReason(signal)}</p>
      <div className="today-follow-up-actions">{actions.map(({ link, label }, index) => <Link key={link} to={link}
        className={index === 0 ? 'portal-button today-follow-up-primary' : 'portal-text-button'}>
        {label}{index === 0 && <ArrowRight size={15} aria-hidden="true" />}
      </Link>)}</div>
    </div>
  </li>;
}
