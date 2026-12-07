import { useEffect, useState } from 'react';
import { CalendarClock, CalendarDays, ClipboardCheck, MessageSquare } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { dealDateLabels } from '../../../../packages/shared/src/dealWorkflow';
import type { RealtorTodayItem, RealtorTodayState } from '../../../../packages/shared/src/realtorToday';
import { PortalBrand } from './PortalChrome';
import { RealtorPipelineSummary } from './RealtorPipeline';

const deadlineDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const groups = [
  { kind: 'deadline', title: 'Deal deadlines', icon: CalendarClock },
  { kind: 'tour', title: 'Tour requests', icon: CalendarDays },
  { kind: 'message', title: 'Unread messages', icon: MessageSquare },
  { kind: 'readiness', title: 'Get Ready checklists', icon: ClipboardCheck },
] as const;

function itemDetails(item: RealtorTodayItem) {
  const home = `/realtor/households/${encodeURIComponent(item.householdId)}`;
  switch (item.kind) {
    case 'deadline': {
      const due = deadlineDate.format(new Date(item.dueOn + 'T00:00:00Z'));
      return { title: `${item.buyerName} · ${dealDateLabels[item.deadlineKind]}`,
        detail: `${item.overdue ? 'Overdue' : 'Due'} ${due} · ${item.propertyAddress}`,
        link: home + '?view=deal', action: 'Open deal' };
    }
    case 'tour': {
      const listing = encodeURIComponent(item.listingId);
      return { title: `${item.buyerName} · Property ${item.propertyId}`,
        detail: item.availability ? `Buyer available ${item.availability}` : 'Waiting for a tour reply',
        link: `${home}?view=homes&tour=${listing}#tour-${listing}`, action: 'Open tour request' };
    }
    case 'message':
      return { title: item.buyerName, detail: `${item.unreadCount} unread ${item.unreadCount === 1 ? 'message' : 'messages'}`,
        link: home + '?view=messages', action: 'Read messages' };
    case 'readiness':
      return { title: item.buyerName, detail: item.nextAction,
        link: home + '?view=documents#readiness', action: 'Open checklist' };
  }
}

export function RealtorTodayLive({ accessToken, name }: { accessToken: string; name?: string }) {
  const [items, setItems] = useState<RealtorTodayItem[]>();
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
        const response = await fetch('/api/v1/realtor/today', {
          cache: 'no-store', signal: controller.signal,
          headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': 'REALTOR' },
        });
        if (!response.ok) throw new Error('Today request failed');
        const { items } = await response.json() as RealtorTodayState;
        if (!controller.signal.aborted) {
          setItems(items);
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

  return <div className="portal realtor-portal">
    <a className="skip-link" href="#realtor-main">Skip to content</a>
    <aside className="realtor-chrome">
      <PortalBrand to="/realtor/today" />
      <nav aria-label="Realtor navigation" className="realtor-nav">
        <NavLink to="/realtor/today">Today{Boolean(items?.length) && <span className="portal-count">{items?.length}</span>}</NavLink>
        <NavLink to="/realtor/pipeline">Pipeline</NavLink>
        <NavLink to="/realtor/messages">Messages</NavLink>
      </nav>
      <Link className="realtor-account" to="/account">Account</Link>
    </aside>
    <main id="realtor-main" className="realtor-main portal-content">
      <div className="portal-intro realtor-intro">
        <div><h1>Today</h1>{name?.trim() && <p>{name.trim()}</p>}</div>
        <Link to="/realtor/invites" className="portal-button portal-button--primary">Invite a buyer</Link>
      </div>
      <div className="realtor-columns">
        <div className="realtor-queue" aria-label="Today’s queue">
          {failed && <div className="portal-panel realtor-side-card">
            <p role="status">We couldn’t refresh Today.</p>
            <button type="button" className="portal-button" onClick={() => setReload((value) => value + 1)}>Try again</button>
          </div>}
          {!items && !failed && <p role="status">Loading your queue…</p>}
          {items?.length === 0 && !failed && <section className="portal-panel realtor-side-card">
            <h2>You’re caught up</h2><p>Deal deadlines, tour requests, unread messages, and Get Ready checklists will appear here.</p>
          </section>}
          {groups.map(({ kind, title, icon: Icon }) => {
            const group = items?.filter((item) => item.kind === kind);
            if (!group?.length) return null;
            return <section className={`realtor-group realtor-group--${kind === 'deadline' ? 'deadlines' : 'waiting'}`} key={kind} aria-labelledby={`live-today-${kind}`}>
              <h2 id={`live-today-${kind}`}>{title} · {group.length}</h2>
              <div className="portal-panel realtor-group-items">
                {group.map((item) => {
                  const { title, detail, link, action } = itemDetails(item);
                  return <article className="realtor-item" key={item.kind === 'deadline' ? `${link}:${item.deadlineKind}` : link}>
                    <span className="portal-avatar"><Icon size={18} aria-hidden="true" /></span>
                    <div className="realtor-item-text"><h3>{title}</h3><p>{detail}</p></div>
                    <div className="realtor-item-actions">
                      <Link className="portal-button portal-button--primary" to={link} aria-label={`${action} for ${title}`}>{action}</Link>
                    </div>
                  </article>;
                })}
              </div>
            </section>;
          })}
        </div>
        <aside className="realtor-sidebar" aria-label="Pipeline">
          <RealtorPipelineSummary accessToken={accessToken} />
        </aside>
      </div>
    </main>
  </div>;
}
