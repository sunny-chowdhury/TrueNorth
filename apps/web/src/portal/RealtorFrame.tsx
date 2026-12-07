import type { ReactNode } from 'react';
import { Columns3, MessageSquare, Sun, UserCircle } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { PortalBrand } from './PortalChrome';
import './realtor-workspace.css';

const destinations = [
  { path: '/realtor/today', label: 'Today', icon: Sun },
  { path: '/realtor/pipeline', label: 'Pipeline', icon: Columns3 },
  { path: '/realtor/messages', label: 'Messages', icon: MessageSquare },
] as const;

export function RealtorFrame({ children, className = '', count }: {
  children: ReactNode; className?: string; count?: number;
}) {
  const { pathname } = useLocation();
  const active = pathname.startsWith('/realtor/households/') ? '/realtor/pipeline' : pathname;

  return <div className="portal realtor-workspace">
    <a className="skip-link" href="#realtor-workspace-main">Skip to content</a>
    <aside className="workspace-rail">
      <PortalBrand to="/realtor/today" />
      <nav aria-label="Realtor navigation">
        {destinations.map(({ path, label, icon: Icon }) => <Link key={path} to={path}
          aria-current={active === path ? (pathname === path ? 'page' : 'location') : undefined}
          title={label}>
          <Icon size={18} aria-hidden="true" />
          <span className="workspace-nav-label">{label}</span>
          {label === 'Today' && Boolean(count) && <span className="workspace-count">{count}<span className="workspace-sr-only"> items</span></span>}
        </Link>)}
      </nav>
      <Link to="/account" className="workspace-account" title="Account">
        <UserCircle size={18} aria-hidden="true" /><span className="workspace-nav-label">Account</span>
      </Link>
    </aside>
    <main id="realtor-workspace-main" tabIndex={-1} className={`workspace-main ${className}`}>{children}</main>
  </div>;
}
